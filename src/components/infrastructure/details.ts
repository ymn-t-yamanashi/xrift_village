/**
 * 道路デテール（optional・budget内）
 *
 * - 小さなバス停1（集落付近、simple shelter・vertexColors で1ドローコール）
 * - 道路の低地点の carry pipe（culvert、merged で1ドローコール）
 *
 * バス停 mesh は name='busStop'（Infrastructure 側で QUALITY.infraBusStopRange
 * の距離カリングに使用）。culvert は対象外（常時表示・安価）。
 */

import * as THREE from 'three'
import { PALETTE, ROAD } from '../../constants'
import { getRoadSurfaceY } from '../../terrain/heightfield'
import { boxPart, mergeParts, type FixedBoxColliderSpec, type GeoPart } from './geometry'
import { BUS_STOP, CULVERT_XS } from './layout'
import { MAT } from './materials'

export function createRoadDetails(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'roadDetails'

  // --- バス停（simple shelter: 床スラブ + 柱2 + 背板 + ベンチ + 片流れ屋根） ---
  const { x, z, baseY } = BUS_STOP
  const slabTop = baseY + 0.14
  const stopParts: GeoPart[] = [
    { geometry: boxPart([3.6, 0.14, 2.0], [x, baseY + 0.07, z]), color: PALETTE.concrete },
    { geometry: boxPart([0.12, 2.36, 0.12], [x - 1.5, slabTop + 1.18, z + 0.8]), color: PALETTE.houseWood },
    { geometry: boxPart([0.12, 2.36, 0.12], [x + 1.5, slabTop + 1.18, z + 0.8]), color: PALETTE.houseWood },
    { geometry: boxPart([3.2, 0.9, 0.06], [x, baseY + 1.5, z + 0.82]), color: PALETTE.houseWoodDark },
    { geometry: boxPart([2.6, 0.09, 0.45], [x, baseY + 0.55, z + 0.5]), color: PALETTE.houseWood },
    { geometry: boxPart([0.1, 0.4, 0.4], [x - 1.1, baseY + 0.34, z + 0.5]), color: PALETTE.houseWoodDark },
    { geometry: boxPart([0.1, 0.4, 0.4], [x + 1.1, baseY + 0.34, z + 0.5]), color: PALETTE.houseWoodDark },
  ]
  const roof = new THREE.BoxGeometry(4.0, 0.1, 2.4)
  roof.rotateX(-0.06)
  roof.translate(x, baseY + 2.5, z + 0.1)
  stopParts.push({ geometry: roof, color: PALETTE.roofTile })
  const busStop = new THREE.Mesh(mergeParts(stopParts), MAT.detail)
  busStop.name = 'busStop'
  busStop.castShadow = true
  busStop.receiveShadow = true
  group.add(busStop)

  // --- carry pipe（道路の低地点・z 方向に埋設、両端が法面上に覗く） ---
  const culvertParts: GeoPart[] = CULVERT_XS.map((cx) => {
    const geo = new THREE.CylinderGeometry(0.3, 0.3, 16, 10)
    geo.rotateX(Math.PI / 2)
    geo.translate(cx, getRoadSurfaceY(cx) - 0.6, ROAD.z)
    return { geometry: geo }
  })
  const culverts = new THREE.Mesh(mergeParts(culvertParts), MAT.culvert)
  culverts.receiveShadow = true
  group.add(culverts)

  return group
}

/**
 * バス停の固定 collider 仕様（背板・屋根、ワールド座標）。
 * 描画ジオメトリ（details 上部）と同一のハーフサイズで塞ぐ。
 */
export function createBusStopColliderSpecs(): FixedBoxColliderSpec[] {
  const { x, z, baseY } = BUS_STOP
  return [
    // 背板
    { halfExtents: [1.6, 0.45, 0.03], position: [x, baseY + 1.5, z + 0.82] },
    // 片流れ屋根（描画と同じ -0.06rad の傾き）
    { halfExtents: [2.0, 0.05, 1.2], position: [x, baseY + 2.5, z + 0.1], rotation: [-0.06, 0, 0] },
  ]
}
