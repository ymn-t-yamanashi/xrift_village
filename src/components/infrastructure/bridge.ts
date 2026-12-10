/**
 * 川橋（コンクリート箱桁橋・田舎の象徴）
 *
 * z = ROAD.z で川を渡る。デッキ両端は地形の路面（getRoadSurfaceY）と flush、
 * 中央に +0.2m の camber。橋台は河岸（スパン端）に載せ、岸斜面上に壁式橋脚を置く。
 * ドローコール: concrete / roadSurface / stone の3つ。
 */

import * as THREE from 'three'
import { ROAD } from '../../constants'
import { getTerrainHeight } from '../../terrain/heightfield'
import {
  boxPart,
  buildProfileStrip,
  mergeParts,
  type FixedBoxColliderSpec,
  type GeoPart,
  type ProfileStation,
} from './geometry'
import { BRIDGE_LAYOUT, deckSurfaceY } from './layout'
import { MAT } from './materials'

const STATION_COUNT = 36
const SLAB_THICKNESS = 0.35
const GIRDER_DEPTH = 0.9
const BARRIER_HEIGHT = 1.1
const BARRIER_THICKNESS = 0.32
const ROAD_HALF = ROAD.width / 2
const DECK_HALF = BRIDGE_LAYOUT.deckWidth / 2

function stationsWith(top: (y: number) => number, bottom: (y: number) => number): ProfileStation[] {
  const out: ProfileStation[] = []
  for (let i = 0; i <= STATION_COUNT; i += 1) {
    const x = BRIDGE_LAYOUT.deckX0 + (BRIDGE_LAYOUT.length * i) / STATION_COUNT
    const y = deckSurfaceY(x)
    out.push({ x, yTop: top(y), yBottom: bottom(y) })
  }
  return out
}

export function createBridge(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'riverBridge'

  // --- コンクリート: 床版 + 箱桁 + パラペット + キャップ + 橋脚 + 橋詰ポスト ---
  const girderTop = (y: number) => y - SLAB_THICKNESS
  const girderBottom = (y: number) => y - SLAB_THICKNESS - GIRDER_DEPTH
  const concreteParts: GeoPart[] = [
    // 床版（deckWidth 全体）
    {
      geometry: buildProfileStrip(
        stationsWith((y) => y, (y) => y - SLAB_THICKNESS),
        ROAD.z - DECK_HALF,
        ROAD.z + DECK_HALF,
      ),
    },
    // 箱桁（両側・パラペット直下）
    {
      geometry: buildProfileStrip(
        stationsWith(girderTop, girderBottom),
        ROAD.z + 2.875,
        ROAD.z + 3.425,
      ),
    },
    {
      geometry: buildProfileStrip(
        stationsWith(girderTop, girderBottom),
        ROAD.z - 3.425,
        ROAD.z - 2.875,
      ),
    },
    // パラペット（ コンクリート barrier, 両側）
    {
      geometry: buildProfileStrip(
        stationsWith((y) => y + BARRIER_HEIGHT, (y) => y - 0.05),
        ROAD.z + DECK_HALF - BARRIER_THICKNESS,
        ROAD.z + DECK_HALF,
      ),
    },
    {
      geometry: buildProfileStrip(
        stationsWith((y) => y + BARRIER_HEIGHT, (y) => y - 0.05),
        ROAD.z - DECK_HALF,
        ROAD.z - DECK_HALF + BARRIER_THICKNESS,
      ),
    },
    // パラペット冠（わずかな張り出し）
    {
      geometry: buildProfileStrip(
        stationsWith((y) => y + BARRIER_HEIGHT + 0.08, (y) => y + BARRIER_HEIGHT),
        ROAD.z + DECK_HALF - BARRIER_THICKNESS - 0.04,
        ROAD.z + DECK_HALF + 0.04,
      ),
    },
    {
      geometry: buildProfileStrip(
        stationsWith((y) => y + BARRIER_HEIGHT + 0.08, (y) => y + BARRIER_HEIGHT),
        ROAD.z - DECK_HALF - 0.04,
        ROAD.z - DECK_HALF + BARRIER_THICKNESS + 0.04,
      ),
    },
  ]

  // 壁式橋脚（水面帯の手前の岸斜面上、riverX ± 20）
  for (const side of [-1, 1]) {
    const px = BRIDGE_LAYOUT.riverX + side * 20
    const top = girderBottom(deckSurfaceY(px)) + 0.06
    const bottom = getTerrainHeight(px, ROAD.z) - 1.2
    concreteParts.push({
      geometry: boxPart([1.1, top - bottom, 6.8], [px, (top + bottom) / 2, ROAD.z]),
    })
  }

  // 橋詰のガードポスト（デッキ両端・路肩上、4本）
  for (const endX of [BRIDGE_LAYOUT.deckX0 + 0.9, BRIDGE_LAYOUT.deckX1 - 0.9]) {
    const y = deckSurfaceY(endX)
    for (const side of [-1, 1]) {
      concreteParts.push({
        geometry: boxPart([0.16, 0.85, 0.16], [endX, y + 0.425, ROAD.z + side * 3.05]),
      })
    }
  }

  const concrete = new THREE.Mesh(mergeParts(concreteParts), MAT.concrete)
  concrete.castShadow = true
  concrete.receiveShadow = true
  group.add(concrete)

  // --- 道路表面（deck を道として読める色、roadGravel） ---
  const roadSurface = new THREE.Mesh(
    mergeParts([
      {
        geometry: buildProfileStrip(
          stationsWith((y) => y + 0.03, (y) => y - 0.06),
          ROAD.z - ROAD_HALF,
          ROAD.z + ROAD_HALF,
        ),
      },
    ]),
    MAT.road,
  )
  roadSurface.castShadow = true
  roadSurface.receiveShadow = true
  group.add(roadSurface)

  // --- 石: 橋台 + 翼壁 ---
  const stoneParts: GeoPart[] = []
  for (const side of [-1, 1]) {
    const xA = BRIDGE_LAYOUT.riverX + side * ROAD.bridgeHalfSpan
    const top = girderBottom(deckSurfaceY(xA)) + 0.06
    // 橋台周りの地形サンプルの最小値を支持面にする（スパン境界の浮動小数境界を避ける）
    let minTerrain = Infinity
    for (const dx of [-1.5, 0, 1.5]) {
      for (const dz of [-4, 0, 4]) {
        minTerrain = Math.min(minTerrain, getTerrainHeight(xA + dx, ROAD.z + dz))
      }
    }
    const bottom = minTerrain - 1.2
    stoneParts.push({
      geometry: boxPart([3.2, top - bottom, 8.4], [xA, (top + bottom) / 2, ROAD.z]),
    })

    // 翼壁（橋台の川側コーナーに2枚、岸へ延びる）
    const wingTop = top - 0.1
    for (const wingSide of [-1, 1]) {
      const wx = xA - side * 2.2
      const wz = ROAD.z + wingSide * 3.7
      const wingBottom = Math.min(bottom, getTerrainHeight(wx, wz) - 0.8)
      stoneParts.push({
        geometry: boxPart(
          [2.8, wingTop - wingBottom, 0.3],
          [wx, (wingTop + wingBottom) / 2, wz],
          -side * wingSide * 0.55,
        ),
      })
    }
  }
  const stone = new THREE.Mesh(mergeParts(stoneParts), MAT.stone)
  stone.castShadow = true
  stone.receiveShadow = true
  group.add(stone)

  return group
}

// --- collider（すり抜け防止） ---
/** deck を分割するセグメント数（曲線への弦近似。継ぎ目に段差が出ないよう rotating box） */
const DECK_COLLIDER_SEGMENTS = 12
/** 歩行面は道路表面メッシュ上面（deck + 0.03）に一致させる */
const DECK_LIFT = 0.03
/** deck collider の厚み半分（床版+箱桁+Safety margin） */
const DECK_HALF_Y = 0.65
/** パラペット上面（冠込み）は deck + BARRIER_HEIGHT + 0.08 */
const BARRIER_TOP = BARRIER_HEIGHT + 0.08

/**
 * 橋の固定 collider 仕様（ワールド座標）。
 * - deck: deckSurfaceY の曲線に沿う弦近似 rotating box × DECK_COLLIDER_SEGMENTS
 *   上面 = 歩行面（deckSurfaceY + 0.03）
 * - パラペット: deck と同じ分割で両側 × DECK_COLLIDER_SEGMENTS
 * 隣接セグメントは半長手 +0.05m 重ねて継ぎ目の隙間を塞ぐ。
 */
export function createBridgeColliderSpecs(): FixedBoxColliderSpec[] {
  const specs: FixedBoxColliderSpec[] = []
  const { deckX0, length } = BRIDGE_LAYOUT
  const segDx = length / DECK_COLLIDER_SEGMENTS
  const barrierHalfY = (BARRIER_TOP + 0.05) / 2
  for (let i = 0; i < DECK_COLLIDER_SEGMENTS; i += 1) {
    const x0 = deckX0 + segDx * i
    const x1 = x0 + segDx
    const y0 = deckSurfaceY(x0)
    const y1 = deckSurfaceY(x1)
    const theta = Math.atan2(y1 - y0, x1 - x0)
    const halfX = Math.hypot(x1 - x0, y1 - y0) / 2 + 0.05
    const midX = (x0 + x1) / 2
    const midY = (y0 + y1) / 2
    // deck（上面が歩行面になるよう中心を半厚ぶん下げる）
    specs.push({
      halfExtents: [halfX, DECK_HALF_Y, DECK_HALF],
      position: [midX + DECK_HALF_Y * Math.sin(theta), midY + DECK_LIFT - DECK_HALF_Y * Math.cos(theta), ROAD.z],
      rotation: [0, 0, theta],
    })
    // パラペット（上面が冠の上面、下面は床版内にめり込ませて継ぎ目を塞ぐ）
    for (const side of [-1, 1]) {
      specs.push({
        halfExtents: [halfX, barrierHalfY, BARRIER_THICKNESS / 2 + 0.04],
        position: [
          midX + barrierHalfY * Math.sin(theta),
          midY + DECK_LIFT + BARRIER_TOP - barrierHalfY * Math.cos(theta),
          ROAD.z + side * (DECK_HALF - BARRIER_THICKNESS / 2),
        ],
        rotation: [0, 0, theta],
      })
    }
  }
  return specs
}
