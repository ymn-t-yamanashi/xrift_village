/**
 * インフラの配置（決定論的）
 *
 * すべての値は凍結コアAPI（heightfield）と固定シードから導出する。
 * Math.random は使わない。このモジュールは読み込み時に1回評価される。
 */

import { ROAD, VILLAGE, WORLD } from '../../constants'
import {
  getRiverCenterX,
  getRoadSurfaceY,
  getTerrainHeight,
  isRiverBridgeSpan,
} from '../../terrain/heightfield'
import { mulberry32 } from '../../terrain/noise'

const riverX = getRiverCenterX(ROAD.z)
const deckX0 = riverX - ROAD.bridgeHalfSpan - 6
const deckX1 = riverX + ROAD.bridgeHalfSpan + 6
const roadY0 = getRoadSurfaceY(deckX0)
const roadY1 = getRoadSurfaceY(deckX1)

export const BRIDGE_LAYOUT = {
  /** z=ROAD.z における川の中心 */
  riverX,
  deckX0,
  deckX1,
  length: deckX1 - deckX0,
  /** 路肩付きデッキ幅 */
  deckWidth: ROAD.width + 1.4,
  /** 中央のかまびさ（camber） */
  camber: 0.2,
  roadY0,
  roadY1,
}

/** 橋床表面標高（camber 込み）。両端は地形の路面と flush。 */
export function deckSurfaceY(x: number): number {
  const t = (x - BRIDGE_LAYOUT.deckX0) / BRIDGE_LAYOUT.length
  return roadY0 + (roadY1 - roadY0) * t + BRIDGE_LAYOUT.camber * Math.sin(Math.PI * t)
}

/** 電柱列の z 位置（道路の南側路肩） */
export const POLE_Z = ROAD.z + 3.2

export interface PoleSpec {
  x: number
  z: number
  baseY: number
  height: number
  wooden: boolean
}

function buildPoleXs(): number[] {
  const xs: number[] = []
  for (let x = -400; x <= 420; x += 35) xs.push(x)
  // 橋スパン内はスキップし、橋の両端に1本ずつ追加
  const kept = xs.filter((x) => !isRiverBridgeSpan(x))
  kept.push(deckX0 - 1.5, deckX1 + 1.5)
  kept.sort((a, b) => a - b)
  return kept
}

export const POLE_SPECS: readonly PoleSpec[] = (() => {
  const rand = mulberry32(WORLD.seed + 77)
  return buildPoleXs().map((x) => ({
    x,
    z: POLE_Z,
    baseY: getTerrainHeight(x, POLE_Z),
    height: 11.2 + rand() * 0.8,
    wooden: Math.abs(x - VILLAGE.cx) < VILLAGE.radius,
  }))
})()

/** 道路の低地点（カーブパイプ配置）。橋・アプローチゾーンは除外する。 */
export const CULVERT_XS: readonly number[] = (() => {
  const samples: { x: number; y: number }[] = []
  for (let x = -390; x <= 410; x += 6) {
    if (Math.abs(x - riverX) < 60) continue
    samples.push({ x, y: getRoadSurfaceY(x) })
  }
  const minima = samples.filter(
    (s, i) =>
      i >= 2 &&
      i <= samples.length - 3 &&
      s.y <= samples[i - 2].y - 0.03 &&
      s.y <= samples[i + 2].y - 0.03,
  )
  minima.sort((a, b) => a.y - b.y)
  const picked: number[] = []
  for (const m of minima) {
    if (picked.every((px) => Math.abs(px - m.x) > 60)) picked.push(m.x)
    if (picked.length === 3) break
  }
  return picked.sort((a, b) => a - b)
})()

/** 小さなバス停（集落付近の道脇） */
export const BUS_STOP = {
  x: 205,
  z: 104.5,
  baseY: getTerrainHeight(205, 104.5),
}
