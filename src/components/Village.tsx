/**
 * 集落コンポーネント（民家 + 農機具 + 祠）
 *
 * すべてプロシージャル geometry（外部アセットなし）。
 * パーツは buildVillage でマテリアル毎に merge 済み → 10 draw call。
 * 接地は getTerrainHeight（凍結コアAPI）参照。shadow は全 mesh に
 * castShadow + receiveShadow（ガラスは屈折のため影対象外）。
 *
 * - 汚し（苔・錆・脏・灰化）は weathering.ts が頂点色として焼き込み、
 *   solid material は vertexColors: true で乗算する。
 * - ガラス窓は MeshPhysicalMaterial の transmission + IOR による
 *   屈折（RTX 相当の画面空间屈折）。
 * - collider: 家・祠・props のワールド box を固定 RigidBody に描画。
 */

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { CuboidCollider, RigidBody } from '@react-three/rapier'
import { PALETTE } from '../constants'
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
        normalMap: set.normalMap,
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

  return (
    <group name="village">
      {MATERIAL_KEYS.map((key) => {
        const geo = build.geometries[key]
        if (geo.getAttribute('position').count === 0) return null
        const isGlass = key === 'glass'
        return (
          <mesh
            key={key}
            geometry={geo}
            material={materials[key]}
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
