/**
 * 集落 全体アセンブリ
 *
 * 民家 → props → 祠 の順にパーツを蓄積し、マテリアル毎に
 * 単一の BufferGeometry へマージする（draw call 最小化）。
 * 接地はすべて getTerrainHeight 参照。
 */

import * as THREE from 'three'
import { getTerrainHeight } from '../../terrain/heightfield'
import { buildHouse } from './house'
import { buildHouseSpecs } from './layout'
import { buildProps, PROP_COUNT } from './props'
import { buildShrine } from './shrine'
import { createBuckets, MATERIAL_KEYS, type Buckets, type MatKey } from './types'

export interface VillageBuild {
  geometries: Record<MatKey, THREE.BufferGeometry>
  triangles: number
  houseCount: number
  propCount: number
}

/** 基壇上から地面まで（0.35m 埋め込みで接地を確保） */
const PAD_SINK = 0.55

export function buildVillage(): VillageBuild {
  const buckets: Buckets = createBuckets()
  const specs = buildHouseSpecs()

  const q = new THREE.Quaternion()
  const e = new THREE.Euler()
  const v = new THREE.Vector3()
  const one = new THREE.Vector3(1, 1, 1)
  for (const spec of specs) {
    const y = getTerrainHeight(spec.x, spec.z)
    e.set(0, spec.rotY, 0)
    q.setFromEuler(e)
    v.set(spec.x, y + PAD_SINK, spec.z)
    const base = new THREE.Matrix4().compose(v, q, one)
    buildHouse(spec, buckets, base)
  }

  buildProps(buckets)
  buildShrine(buckets)

  const geometries = {} as Record<MatKey, THREE.BufferGeometry>
  let triangles = 0
  for (const key of MATERIAL_KEYS) {
    geometries[key] = buckets[key].build()
    triangles += buckets[key].triangles
  }

  return {
    geometries,
    triangles,
    houseCount: specs.length,
    propCount: PROP_COUNT + 1,
  }
}
