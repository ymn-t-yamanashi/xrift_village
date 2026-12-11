/**
 * 電柱列 + 電線
 *
 * 道路沿い（z = ROAD.z + 3.2）に ~35m 間隔、橋スパン内はスキップして
 * 橋の両端に1本ずつ。柱は getTerrainHeight で接地、集落内は木柱 variation。
 * 電線は隣接柱間の catenary（たわみ 0.85〜1.15m）2回路を全部で1つの
 * merged geometry にまとめる（=1ドローコール）。
 *
 * 距離カリング（plan W1）: 柱/腕金/絶縁体の InstancedMesh は
 * camera 距離で QUALITY.infraPoleRange（live）以内のものだけを残し
 * count を圧縮する（距離ソートのプレフィックス選択と等価・ヒステリシスなし）。
 * 電線は単一 merged mesh のため対象外（plan §0-7 参照）。橋は常時表示。
 */

import * as THREE from 'three'
import { WORLD } from '../../constants'
import { QUALITY } from '../../quality'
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

export interface PoleLine {
  group: THREE.Group
  /** camera 距離カリング（count 圧縮）。移動しきい値付きで呼び出し側から throttle する */
  update(camX: number, camZ: number): void
}

export function createPoleLine(): PoleLine {
  const group = new THREE.Group()
  group.name = 'poleLine'
  const specs = POLE_SPECS

  const matrix = new THREE.Matrix4()
  const quat = new THREE.Quaternion()
  const pos = new THREE.Vector3()
  const scale = new THREE.Vector3()

  // --- per-instance の行列/色を事前計算（update での再 packing に使用） ---
  const shaftMats: THREE.Matrix4[] = []
  const shaftCols: THREE.Color[] = []
  const armMats: THREE.Matrix4[] = []
  const armCols: THREE.Color[] = []
  const insMats: THREE.Matrix4[] = []
  specs.forEach((p) => {
    pos.set(p.x, p.baseY + p.height / 2, p.z)
    const girth = p.wooden ? 0.82 : 1
    scale.set(girth, p.height, girth)
    shaftMats.push(matrix.compose(pos, quat, scale).clone())
    shaftCols.push(new THREE.Color(p.wooden ? '#5d4630' : '#b9bcbf'))
    const armColor = p.wooden ? '#4a3524' : '#75797d'
    for (let k = 0; k < 2; k += 1) {
      pos.set(p.x, armY(p, CIRCUITS[k].drop), p.z)
      scale.set(1, 1, 1)
      armMats.push(matrix.compose(pos, quat, scale).clone())
      armCols.push(new THREE.Color(armColor))
      const c = CIRCUITS[k]
      pos.set(p.x, armY(p, c.drop) + 0.14, p.z + c.zOff)
      insMats.push(matrix.compose(pos, quat, scale).clone())
    }
  })

  // --- 柱本体（InstancedMesh, instanceColor で混凝土/木を区別） ---
  const shafts = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.115, 0.16, 1, 8),
    MAT.pole,
    specs.length,
  )
  for (let i = 0; i < specs.length; i += 1) {
    shafts.setMatrixAt(i, shaftMats[i])
    shafts.setColorAt(i, shaftCols[i])
  }
  shafts.instanceMatrix.needsUpdate = true
  if (shafts.instanceColor) shafts.instanceColor.needsUpdate = true
  shafts.castShadow = true
  shafts.receiveShadow = true
  shafts.frustumCulled = false
  group.add(shafts)

  // --- 腕金（柱ごとに2段） ---
  const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, 0.12, ARM_SPAN), MAT.pole, specs.length * 2)
  for (let i = 0; i < specs.length * 2; i += 1) {
    arms.setMatrixAt(i, armMats[i])
    arms.setColorAt(i, armCols[i])
  }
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
  for (let i = 0; i < specs.length * 2; i += 1) {
    insulators.setMatrixAt(i, insMats[i])
  }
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

  // --- 距離カリング: range 内の柱だけを先頭詰めして count 圧縮 ---
  const update = (camX: number, camZ: number): void => {
    const range = QUALITY.infraPoleRange
    const r2 = range * range
    let n = 0
    for (let i = 0; i < specs.length; i += 1) {
      const p = specs[i]
      const dx = p.x - camX
      const dz = p.z - camZ
      if (dx * dx + dz * dz > r2) continue
      shafts.setMatrixAt(n, shaftMats[i])
      shafts.setColorAt(n, shaftCols[i])
      arms.setMatrixAt(n * 2, armMats[i * 2])
      arms.setMatrixAt(n * 2 + 1, armMats[i * 2 + 1])
      arms.setColorAt(n * 2, armCols[i * 2])
      arms.setColorAt(n * 2 + 1, armCols[i * 2 + 1])
      insulators.setMatrixAt(n * 2, insMats[i * 2])
      insulators.setMatrixAt(n * 2 + 1, insMats[i * 2 + 1])
      n += 1
    }
    shafts.count = n
    arms.count = n * 2
    insulators.count = n * 2
    shafts.instanceMatrix.needsUpdate = true
    if (shafts.instanceColor) shafts.instanceColor.needsUpdate = true
    arms.instanceMatrix.needsUpdate = true
    if (arms.instanceColor) arms.instanceColor.needsUpdate = true
    insulators.instanceMatrix.needsUpdate = true
  }

  return { group, update }
}
