/**
 * 集落コンポーネント（民家 + 農機具 + 祠）
 *
 * すべてプロシージャル geometry（外部アセットなし）。
 * パーツは buildVillage でマテリアル毎に merge 済み → 9 draw call。
 * 接地は getTerrainHeight（凍結コアAPI）参照。shadow は全 mesh に
 * castShadow + receiveShadow。
 */

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { PALETTE } from '../constants'
import { buildVillage } from './village/buildVillage'
import { createVillageTextures } from './village/textures'
import { MATERIAL_KEYS, type MatKey } from './village/types'

const MAT_COLOR: Record<MatKey, string> = {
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

const MAT_ROUGHNESS: Record<MatKey, number> = {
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
    const out = {} as Record<MatKey, THREE.MeshStandardMaterial>
    for (const key of MATERIAL_KEYS) {
      const set = textures[key]
      const mat = new THREE.MeshStandardMaterial({
        color: MAT_COLOR[key],
        roughness: MAT_ROUGHNESS[key],
        metalness: 0,
        flatShading: true,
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
        textures[key].dispose()
      }
    }
  }, [build, materials, textures])

  return (
    <group name="village">
      {MATERIAL_KEYS.map((key) => {
        const geo = build.geometries[key]
        if (geo.getAttribute('position').count === 0) return null
        return <mesh key={key} geometry={geo} material={materials[key]} castShadow receiveShadow />
      })}
    </group>
  )
}
