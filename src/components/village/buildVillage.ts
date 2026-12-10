/**
 * 集落 全体アセンブリ
 *
 * 民家 → props → 祠 の順にパーツを蓄積し、マテリアル毎に
 * 単一の BufferGeometry へマージする（draw call 最小化）。
 * 接地はすべて getTerrainHeight 参照。merge 後に汚し（weathering）を
 * 頂点色として適用し、家・祠・props の collider（ワールド box）を返す。
 */

import * as THREE from 'three'
import { getTerrainHeight } from '../../terrain/heightfield'
import { buildHouse, type LocalBox } from './house'
import { buildHouseSpecs } from './layout'
import { createPropColliderSpecs } from './propColliders'
import { buildProps, PROP_COUNT } from './props'
import { buildShrine, createShrineColliderSpecs } from './shrine'
import { createBuckets, MATERIAL_KEYS, type Buckets, type MatKey, type WorldBox } from './types'
import { applyWeathering } from './weathering'

export interface VillageBuild {
  geometries: Record<MatKey, THREE.BufferGeometry>
  triangles: number
  houseCount: number
  propCount: number
  colliders: WorldBox[]
}

/** 基壇上から地面まで（0.35m 埋め込みで接地を確保） */
const PAD_SINK = 0.55

export function buildVillage(): VillageBuild {
  const buckets: Buckets = createBuckets()
  const specs = buildHouseSpecs()
  const colliders: WorldBox[] = []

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
    const houseBoxes: LocalBox[] = []
    buildHouse(spec, buckets, base, houseBoxes)
    for (const b of houseBoxes) {
      const wp = new THREE.Vector3(b.cx, b.cy, b.cz).applyMatrix4(base)
      colliders.push({
        position: [wp.x, wp.y, wp.z],
        rotation: [0, spec.rotY, 0],
        halfExtents: [b.hx, b.hy, b.hz],
      })
    }
  }

  buildProps(buckets)
  buildShrine(buckets)
  colliders.push(...createShrineColliderSpecs())
  colliders.push(...createPropColliderSpecs())

  const geometries = {} as Record<MatKey, THREE.BufferGeometry>
  let triangles = 0
  for (const key of MATERIAL_KEYS) {
    geometries[key] = buckets[key].build()
    triangles += buckets[key].triangles
    if (key !== 'glass') applyWeathering(geometries[key], key)
  }

  return {
    geometries,
    triangles,
    houseCount: specs.length,
    propCount: PROP_COUNT + 1,
    colliders,
  }
}
