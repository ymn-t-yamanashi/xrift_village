/**
 * 集落コンポーネント（民家 + 農機具 + 祠）
 *
 * すべてプロシージャル geometry（外部アセットなし）。
 * パーツは buildVillage でマテリアル毎に merge 済み → 10 draw call。
 * 接地は getTerrainHeight（凍結コアAPI）参照。shadow は全 mesh に
 * castShadow + receiveShadow（ガラスは屈折のため影対象外）。
 *
 * - 汚し（苔・錆・汚れ・灰化）は weathering.ts が頂点色として焼き込み、
 *   solid material は vertexColors: true で乗算する。
 * - ガラス窓は MeshPhysicalMaterial の transmission + IOR による
 *   屈折（RTX 相当の画面空間屈折）。伝送パスのコスト対策として、集落
 *   中心から 130m 以内は transmission、140m 以遠は単純透明 + envMap
 *   へ切り替える（130-140m は現状維持のヒステリシス）。さらに
 *   transmission RT 解像度を 0.5 に半減する。
 * - collider: 家・祠・props のワールド box を固定 RigidBody に描画。
 */

import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { CuboidCollider, RigidBody } from '@react-three/rapier'
import { PALETTE, SKY, VILLAGE } from '../constants'
import { QUALITY } from '../quality'
import { buildVillage } from './village/buildVillage'
import { createVillageTextures } from './village/textures'
import { MATERIAL_KEYS, type MatKey } from './village/types'

/** glass 以外の solid key（テクスチャ・頂点色あり） */
type SolidMatKey = Exclude<MatKey, 'glass'>

const MAT_COLOR: Record<SolidMatKey, string> = {
  stone: PALETTE.stone,
  wood: PALETTE.houseWood,
  woodDark: PALETTE.houseWoodDark,
  plaster: PALETTE.housePlaster,
  tile: PALETTE.roofTile,
  thatch: PALETTE.roofThatch,
  straw: PALETTE.riceStraw,
  bamboo: PALETTE.bamboo,
  concrete: PALETTE.concrete,
}

const MAT_ROUGHNESS: Record<SolidMatKey, number> = {
  stone: 0.95,
  wood: 0.9,
  woodDark: 0.88,
  plaster: 0.96,
  tile: 0.72,
  thatch: 1.0,
  straw: 1.0,
  bamboo: 0.8,
  concrete: 0.9,
}

/** 遠景の単純透明ガラス用 envMap（空→地平→地面の等座標グラデーション） */
function makeGradientEnvMap(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 32
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const grad = ctx.createLinearGradient(0, 0, 0, 32)
  grad.addColorStop(0, SKY.zenith)
  grad.addColorStop(0.45, SKY.horizon)
  grad.addColorStop(0.55, '#8a7a5c')
  grad.addColorStop(1, '#6d6248')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 64, 32)
  const tex = new THREE.CanvasTexture(canvas)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function Village() {
  const build = useMemo(() => buildVillage(), [])
  const textures = useMemo(() => createVillageTextures(), [])

  const materials = useMemo(() => {
    const out = {} as Record<MatKey, THREE.Material>
    for (const key of MATERIAL_KEYS) {
      if (key === 'glass') {
        // 屈折ガラス（RTX 相当）: transmission + IOR + thickness
        out[key] = new THREE.MeshPhysicalMaterial({
          color: '#dfeee9',
          metalness: 0,
          roughness: 0.08,
          transmission: 1,
          ior: 1.52,
          thickness: 0.06,
        })
        continue
      }
      const set = textures[key]
      const mat = new THREE.MeshStandardMaterial({
        color: MAT_COLOR[key],
        roughness: MAT_ROUGHNESS[key],
        metalness: 0,
        flatShading: true,
        vertexColors: true,
        map: set.map,
        // normalMap は品質ティアで off にできる（low）。本体テクスチャは生成されるまま
        normalMap: QUALITY.normalMapOn ? set.normalMap : undefined,
        roughnessMap: set.roughnessMap,
      })
      mat.normalScale.set(0.9, 0.9)
      out[key] = mat
    }
    return out
  }, [textures])

  useEffect(() => {
    return () => {
      for (const key of MATERIAL_KEYS) {
        build.geometries[key].dispose()
        materials[key].dispose()
        if (key !== 'glass') textures[key].dispose()
      }
    }
  }, [build, materials, textures])

  // 屈折 RT の解像度を 0.5 に半減（パスコストは面積比例で約 -75%）
  const gl = useThree((s) => s.gl)
  useEffect(() => {
    gl.transmissionResolutionScale = 0.5
  }, [gl])

  // 距離ゲーティング用: 集落から遠い間は屈折パスを走らせない
  const glassFarTex = useMemo(() => makeGradientEnvMap(), [])
  const glassFar = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: '#dfeee9',
        metalness: 0,
        roughness: 0.08,
        ior: 1.52,
        transparent: true,
        opacity: 0.28,
        clearcoat: 1,
        clearcoatRoughness: 0.05,
        envMap: glassFarTex,
        envMapIntensity: 1,
        depthWrite: false,
      }),
    [glassFarTex],
  )
  useEffect(() => {
    return () => {
      glassFar.dispose()
      glassFarTex.dispose()
    }
  }, [glassFar, glassFarTex])

  const glassMeshRef = useRef<THREE.Mesh>(null)
  // transmission 有効判定（live）。range=0（low）なら常時 glassFar。
  // high/mid: range=130 → 既存の 130m/140m ヒステリシスを維持。
  const transmissionOn = QUALITY.transmission && QUALITY.transmissionRange > 0
  const useTransmissionRef = useRef(transmissionOn)
  // ヒステリシス: 集落中心まで ≥max(range+10, 140)m で単純透明、≤range m で屈折へ戻す
  useFrame((state) => {
    const mesh = glassMeshRef.current
    if (!mesh) return
    const range = QUALITY.transmissionRange
    if (!QUALITY.transmission || range <= 0) {
      // 無効ティア: 常に単純透明（降格時の live 反映もここを通る）
      if (useTransmissionRef.current) {
        useTransmissionRef.current = false
        mesh.material = glassFar
      }
      return
    }
    const dx = state.camera.position.x - VILLAGE.cx
    const dz = state.camera.position.z - VILLAGE.cz
    const dist = Math.hypot(dx, dz)
    if (useTransmissionRef.current && dist >= Math.max(range + 10, 140)) {
      useTransmissionRef.current = false
      mesh.material = glassFar
    } else if (!useTransmissionRef.current && dist <= range) {
      useTransmissionRef.current = true
      mesh.material = materials.glass
    }
  })

  return (
    <group name="village">
      {MATERIAL_KEYS.map((key) => {
        const geo = build.geometries[key]
        if (geo.getAttribute('position').count === 0) return null
        const isGlass = key === 'glass'
        return (
          <mesh
            key={key}
            ref={isGlass ? glassMeshRef : undefined}
            geometry={geo}
            material={isGlass && !transmissionOn ? glassFar : materials[key]}
            castShadow={!isGlass}
            receiveShadow={!isGlass}
          />
        )
      })}
      <RigidBody type="fixed" colliders={false}>
        {build.colliders.map((b, i) => (
          <CuboidCollider
            key={i}
            args={[b.halfExtents[0], b.halfExtents[1], b.halfExtents[2]]}
            position={[b.position[0], b.position[1], b.position[2]]}
            rotation={[b.rotation[0], b.rotation[1], b.rotation[2]]}
            friction={0.8}
          />
        ))}
      </RigidBody>
    </group>
  )
}
