/**
 * 地形メッシュ（描画 + 物理）— 実写化アップグレード版
 *
 * - 描画: PlaneGeometry(1000, 1000, 256, 256) をXZ面に回転し、各頂点を
 *   getTerrainHeight で変位。頂点カラー（zone別PALETTE + fbm斑染め +
 *   疑似AO/乾季斑）に、ワールドスケールUV（1タイル≈5m）のディテール
 *   テクスチャ（albedo/normal/roughness）を乗算して単一Meshで描画
 *   （1ドローコール）。
 * - テクスチャ: ./terrain/detail のプロシージャル512²セット。アнизオ
 *   トロピーは gl.capabilities に応じて最大4（斜め視点のちらつき対策）。
 * - 物理: 減衰版（128セグメント / ~32k三角形）の非メッシュ格子から生成した
 *   trimesh を TrimeshCollider として <RigidBody type="fixed" colliders={false}>
 *   に添える（colliderメッシュは描画しない）。ハイトフィールドは凍結API。
 * - <Physics>（@react-three/rapier）の内でマウントすること。
 */

import { useEffect, useMemo } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { RigidBody, TrimeshCollider } from '@react-three/rapier'

import { WORLD } from '../constants'
import { getTerrainHeight } from '../terrain/heightfield'
import { buildTerrainCollider } from './terrain/collider'
import { createGroundDetailSet, DETAIL_TILE_M } from './terrain/detail'
import { paintTerrainVertex, type Rgb } from './terrain/paint'

/** 描画メッシュの分割数（256 → 66,049頂点 / 131,072三角形） */
const VISUAL_SEGMENTS = 256
/** 物理colliderの分割数（128 → 16,641頂点 / 32,768三角形） */
const COLLIDER_SEGMENTS = 128

function buildTerrainGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(WORLD.size, WORLD.size, VISUAL_SEGMENTS, VISUAL_SEGMENTS)
  geo.rotateX(-Math.PI / 2) // XY平面 → XZ平面（法線 +y 上向き）

  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const colors = new Float32Array(pos.count * 3)
  const rgb: Rgb = { r: 0, g: 0, b: 0 }
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const y = getTerrainHeight(x, z)
    pos.setY(i, y)
    paintTerrainVertex(x, z, y, rgb)
    colors[i * 3] = rgb.r
    colors[i * 3 + 1] = rgb.g
    colors[i * 3 + 2] = rgb.b
  }
  pos.needsUpdate = true
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))

  // UV をワールドスケールへ: 1タイル = DETAIL_TILE_M メートル
  // （テクスチャは RepeatWrapping のまま、repeat=(1,1)）
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  const uvScale = WORLD.size / DETAIL_TILE_M
  for (let i = 0; i < uv.count; i++) {
    uv.setX(i, uv.getX(i) * uvScale)
    uv.setY(i, uv.getY(i) * uvScale)
  }
  uv.needsUpdate = true

  geo.computeVertexNormals()
  return geo
}

function createTerrainMaterial(detail: ReturnType<typeof createGroundDetailSet>): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: detail.map,
    normalMap: detail.normalMap,
    roughnessMap: detail.roughnessMap,
    roughness: 1,
    metalness: 0,
  })
  // 草の房・土の凹凸は控えめに（強すぎるとノイズになる）
  mat.normalScale.set(0.8, 0.8)
  return mat
}

export function Terrain() {
  const gl = useThree((s) => s.gl)
  const geometry = useMemo(buildTerrainGeometry, [])
  const detail = useMemo(createGroundDetailSet, [])
  const material = useMemo(() => createTerrainMaterial(detail), [detail])
  const collider = useMemo(() => buildTerrainCollider(COLLIDER_SEGMENTS), [])

  // 異方性（anisotropic）フィルタリング（斜め視点でのミップのちらつき抑制）
  useEffect(() => {
    const aniso = Math.min(4, gl.capabilities.getMaxAnisotropy())
    detail.map.anisotropy = aniso
    detail.normalMap.anisotropy = aniso
    detail.roughnessMap.anisotropy = aniso
  }, [gl, detail])

  // useMemo 生成のアセットはアンマウント時に破棄する
  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
      detail.dispose()
    },
    [geometry, material, detail],
  )

  return (
    <RigidBody type="fixed" colliders={false}>
      <TrimeshCollider args={[collider.vertices, collider.indices]} friction={0.85} />
      <mesh geometry={geometry} material={material} castShadow receiveShadow />
    </RigidBody>
  )
}
