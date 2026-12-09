/**
 * 電柱列 + 電線
 *
 * 道路沿い（z = ROAD.z + 3.2）に ~35m 間隔、橋スパン内はスキップして
 * 橋の両端に1本ずつ。柱は getTerrainHeight で接地、集落内は木柱 variation。
 * 電線は隣接柱間の catenary（たわみ 0.85〜1.15m）2回路を全部で1つの
 * merged geometry にまとめる（=1ドローコール）。
 */

import * as THREE from 'three'
import { WORLD } from '../../constants'
import { mulberry32 } from '../../terrain/noise'
import { mergeParts, type GeoPart } from './geometry'
import { POLE_SPECS, type PoleSpec } from './layout'
import { MAT } from './materials'

const ARM_SPAN = 2.7
const CIRCUIT_OFFSET = 1.05
const UPPER_ARM_DROP = 0.7
const LOWER_ARM_DROP = 1.9
/** 腕金上面からの導線高さ（絶縁体上面に導線が載る） */
const WIRE_RISE = 0.22
const WIRE_SAMPLES = 13

const CIRCUITS = [
  { drop: UPPER_ARM_DROP, zOff: -CIRCUIT_OFFSET },
  { drop: LOWER_ARM_DROP, zOff: CIRCUIT_OFFSET },
] as const

function poleTopY(p: PoleSpec): number {
  return p.baseY + p.height
}

function armY(p: PoleSpec, drop: number): number {
  return poleTopY(p) - drop
}

export function createPoleLine(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'poleLine'
  const specs = POLE_SPECS

  const matrix = new THREE.Matrix4()
  const quat = new THREE.Quaternion()
  const pos = new THREE.Vector3()
  const scale = new THREE.Vector3()
  const color = new THREE.Color()

  // --- 柱本体（InstancedMesh, instanceColor で混凝土/木を区別） ---
  const shafts = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.115, 0.16, 1, 8),
    MAT.pole,
    specs.length,
  )
  specs.forEach((p, i) => {
    pos.set(p.x, p.baseY + p.height / 2, p.z)
    const girth = p.wooden ? 0.82 : 1
    scale.set(girth, p.height, girth)
    matrix.compose(pos, quat, scale)
    shafts.setMatrixAt(i, matrix)
    color.set(p.wooden ? '#5d4630' : '#b9bcbf')
    shafts.setColorAt(i, color)
  })
  shafts.instanceMatrix.needsUpdate = true
  if (shafts.instanceColor) shafts.instanceColor.needsUpdate = true
  shafts.castShadow = true
  shafts.receiveShadow = true
  shafts.frustumCulled = false
  group.add(shafts)

  // --- 腕金（柱ごとに2段） ---
  const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, 0.12, ARM_SPAN), MAT.pole, specs.length * 2)
  specs.forEach((p, i) => {
    const armColor = p.wooden ? '#4a3524' : '#75797d'
    for (let k = 0; k < 2; k += 1) {
      pos.set(p.x, armY(p, CIRCUITS[k].drop), p.z)
      scale.set(1, 1, 1)
      matrix.compose(pos, quat, scale)
      arms.setMatrixAt(i * 2 + k, matrix)
      color.set(armColor)
      arms.setColorAt(i * 2 + k, color)
    }
  })
  arms.instanceMatrix.needsUpdate = true
  if (arms.instanceColor) arms.instanceColor.needsUpdate = true
  arms.castShadow = true
  arms.frustumCulled = false
  group.add(arms)

  // --- 絶縁体（回路ごとに1つ、腕金上面） ---
  const insulators = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.045, 0.055, 0.16, 6),
    MAT.insulator,
    specs.length * 2,
  )
  specs.forEach((p, i) => {
    for (let k = 0; k < 2; k += 1) {
      const c = CIRCUITS[k]
      pos.set(p.x, armY(p, c.drop) + 0.14, p.z + c.zOff)
      scale.set(1, 1, 1)
      matrix.compose(pos, quat, scale)
      insulators.setMatrixAt(i * 2 + k, matrix)
    }
  })
  insulators.instanceMatrix.needsUpdate = true
  insulators.castShadow = true
  insulators.frustumCulled = false
  group.add(insulators)

  // --- 電線（全線を1つの merged geometry に） ---
  const rand = mulberry32(WORLD.seed + 991)
  const wireParts: GeoPart[] = []
  for (let i = 0; i < specs.length - 1; i += 1) {
    const a = specs[i]
    const b = specs[i + 1]
    const sag = 0.85 + rand() * 0.3
    for (const c of CIRCUITS) {
      const yA = armY(a, c.drop) + WIRE_RISE
      const yB = armY(b, c.drop) + WIRE_RISE
      const z = a.z + c.zOff
      const points: THREE.Vector3[] = []
      for (let s = 0; s < WIRE_SAMPLES; s += 1) {
        const t = s / (WIRE_SAMPLES - 1)
        const x = a.x + (b.x - a.x) * t
        const y = yA + (yB - yA) * t - sag * 4 * t * (1 - t)
        points.push(new THREE.Vector3(x, y, z))
      }
      const curve = new THREE.CatmullRomCurve3(points)
      wireParts.push({ geometry: new THREE.TubeGeometry(curve, 12, 0.032, 3, false) })
    }
  }
  const wires = new THREE.Mesh(mergeParts(wireParts), MAT.wire)
  wires.name = 'wires'
  group.add(wires)

  return group
}
