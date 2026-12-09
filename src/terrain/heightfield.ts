/**
 * 地形ハイトフィールド（凍結コアAPI）
 *
 * すべての地形の形は (x, z) の純関数で決まる。
 * 地形・水・植生・集落・インフラの各コンポーネントは配置や整形に
 * この API を参照すること。このファイルは編集禁止（チーム共通の契約）。
 * 不足がある場合は integrator（テックリード）に報告すること。
 *
 * 座標: 原点=ワールド中央、+x=東、+z=南、単位メートル。
 */

import { RIVER, ROAD, SPAWN, VILLAGE, WORLD } from '../constants'
import { clamp, mix, mulberry32, ridged2D, sfbm2D, smoothstep, valueNoise2D } from './noise'

export type Zone = 'river' | 'paddy' | 'village' | 'road' | 'lowland' | 'hill'

export interface PaddyPlot {
  /** 区画の外接長方形（メートル） */
  x0: number
  z0: number
  x1: number
  z1: number
  /** 田の表面標高 */
  level: number
  /** 水面標高（= level + 0.14） */
  waterY: number
}

/** 指定 z における川の中心線 x 座標 */
export function getRiverCenterX(z: number): number {
  return (
    RIVER.ampA * Math.sin(z * RIVER.freqA + RIVER.phaseA) +
    RIVER.ampB * Math.sin(z * RIVER.freqB + RIVER.phaseB)
  )
}

/** 指定 z における川の水面標高 */
export function getRiverWaterLevel(z: number): number {
  return RIVER.waterBaseY - z * RIVER.waterDrop
}

/** x が田舎道の川橋スパン内なら true（橋台・橋梁の配置判断に使用） */
export function isRiverBridgeSpan(x: number): boolean {
  return Math.abs(x - getRiverCenterX(ROAD.z)) < ROAD.bridgeHalfSpan
}

/**
 * 田舎道の路面標高（z = ROAD.z 沿い、x の関数）。
 * 橋の床面や電柱配置などの高さはこちらを参照。
 */
export function getRoadSurfaceY(x: number): number {
  return baseWithZones(x, ROAD.z) + ROAD.embankment
}

/** 基本地形（田んぼ・集落・道の特殊ゾーン適用前） */
function baseHeight(x: number, z: number): number {
  const riverX = getRiverCenterX(z)
  const d = Math.abs(x - riverX)
  const waterY = getRiverWaterLevel(z)

  // 谷の横断面: 川底 → 水際 → 河岸 → 谷底平野
  let h: number
  if (d <= 8) {
    const bedNoise = (valueNoise2D(x * 0.15, z * 0.15, WORLD.seed + 3) - 0.5) * 0.6
    h = waterY - RIVER.bedDepth + bedNoise
  } else if (d <= RIVER.shoreHalfWidth) {
    h = mix(waterY - RIVER.bedDepth, waterY, smoothstep(8, RIVER.shoreHalfWidth, d))
  } else if (d <= RIVER.bedHalfWidth) {
    h = mix(waterY, waterY + 3.2, smoothstep(RIVER.shoreHalfWidth, RIVER.bedHalfWidth, d))
  } else {
    h = waterY + 3.2 + (d - RIVER.bedHalfWidth) * 0.018
  }

  // 平野の緩やかな起伏（川付近では抑えて田んぼを平坦に）
  const plainMask = smoothstep(30, 110, d)
  const n1 = sfbm2D(x * 0.0042, z * 0.0042, { octaves: 4, seed: WORLD.seed + 11 }) * 2.0
  const n2 = sfbm2D(x * 0.0013, z * 0.0013, { octaves: 3, seed: WORLD.seed + 29 }) * 5.5
  h += (n1 + n2) * plainMask

  // 縁の山塊（川の缺口と道の鞍所で減衰させる）
  const edge = Math.max(Math.abs(x), Math.abs(z))
  let rf = smoothstep(330, 470, edge)
  rf *= smoothstep(30, 220, d)
  rf *= 0.3 + 0.7 * smoothstep(35, 105, Math.abs(z - ROAD.z))
  if (rf > 0.001) {
    const ridge = 18 + ridged2D(x * 0.0045, z * 0.0045, { octaves: 4, seed: WORLD.seed + 47 }) * 78
    h += rf * ridge
  }

  return h
}

/** 田んぼ区画をシード付きで生成（西岸約15区画＋東岸約4区画） */
function buildPaddyPlots(): PaddyPlot[] {
  const rand = mulberry32(WORLD.seed * 7 + 1)
  const plots: PaddyPlot[] = []

  const push = (x0: number, z0: number, x1: number, z1: number) => {
    const cx = (x0 + x1) / 2
    const cz = (z0 + z1) / 2
    const base = baseHeight(cx, cz)
    const waterY = getRiverWaterLevel(cz)
    let level = Math.round((base - 0.35) / 0.45) * 0.45
    level = clamp(level, waterY + 0.8, base - 0.05)
    plots.push({ x0, z0, x1, z1, level, waterY: level + 0.14 })
  }

  // 西岸の田んぼブロック（5列）
  const westRows: ReadonlyArray<readonly [number, number]> = [
    [-345, -250],
    [-238, -143],
    [-131, -30],
    [118, 213],
    [225, 330],
  ]
  for (const [z0, z1] of westRows) {
    let x = -398 + Math.floor(rand() * 12)
    while (x < -84) {
      const w = 62 + Math.floor(rand() * 55)
      const x1 = Math.min(x + w, -80)
      if (x1 - x >= 34) {
        push(x, z0 + Math.floor(rand() * 6), x1, z1 - Math.floor(rand() * 6))
      }
      x = x1 + 5 + Math.floor(rand() * 3)
    }
  }

  // 東南岸の田んぼブロック（集落の南側・2列）
  const eastRows: ReadonlyArray<readonly [number, number]> = [
    [218, 305],
    [315, 392],
  ]
  for (const [z0, z1] of eastRows) {
    let x = 122 + Math.floor(rand() * 12)
    while (x < 340) {
      const w = 60 + Math.floor(rand() * 50)
      const x1 = Math.min(x + w, 344)
      if (x1 - x >= 34) push(x, z0, x1, z1)
      x = x1 + 6 + Math.floor(rand() * 3)
    }
  }

  return plots
}

/** 田んぼ区画の定義（水・地形・植生が共有） */
export const PADDY_PLOTS: readonly PaddyPlot[] = buildPaddyPlots()

function findPlot(x: number, z: number): PaddyPlot | undefined {
  for (const p of PADDY_PLOTS) {
    if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) return p
  }
  return undefined
}

/** 田・集落まで適用済みだが道は適用前の高さが */
function baseWithZones(x: number, z: number): number {
  let h = baseHeight(x, z)

  // 田んぼ区画: 田の表面に平坦化、縁3mで土手へ遷移
  const plot = findPlot(x, z)
  if (plot) {
    const edgeDist = Math.min(x - plot.x0, plot.x1 - x, z - plot.z0, plot.z1 - z)
    h = mix(h, plot.level, smoothstep(0, 3, edgeDist))
  }

  // 集落の段丘
  const dv = Math.hypot(x - VILLAGE.cx, z - VILLAGE.cz)
  if (dv < VILLAGE.radius + VILLAGE.blend) {
    h = mix(h, VILLAGE.padY, 1 - smoothstep(VILLAGE.radius, VILLAGE.radius + VILLAGE.blend, dv))
  }

  return h
}

/** 指定 (x, z) での地形高さ（メートル） */
export function getTerrainHeight(x: number, z: number): number {
  let h = baseWithZones(x, z)

  // 田舎道の路盛り（橋スパン上では適用しない — 川がそのまま見える）
  const rz = Math.abs(z - ROAD.z)
  const roadOuter = ROAD.width / 2 + ROAD.shoulder
  if (rz < roadOuter && !isRiverBridgeSpan(x)) {
    const mask = 1 - smoothstep(ROAD.width / 2, roadOuter, rz)
    h = mix(h, baseWithZones(x, ROAD.z) + ROAD.embankment, mask)
  }

  return h
}

/** 地形の勾配（有限差分） [dh/dx, dh/dz] */
export function getTerrainGradient(x: number, z: number, eps = 1): [number, number] {
  const dx = (getTerrainHeight(x + eps, z) - getTerrainHeight(x - eps, z)) / (2 * eps)
  const dz = (getTerrainHeight(x, z + eps) - getTerrainHeight(x, z - eps)) / (2 * eps)
  return [dx, dz]
}

/** 傾斜（度） */
export function getSlopeDegrees(x: number, z: number, eps = 1.5): number {
  const [dx, dz] = getTerrainGradient(x, z, eps)
  return (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI
}

/** 配置判断用のゾーン分類 */
export function getZoneAt(x: number, z: number): Zone {
  const d = Math.abs(x - getRiverCenterX(z))
  if (d < RIVER.bedHalfWidth + 4) return 'river'
  if (findPlot(x, z)) return 'paddy'
  if (Math.hypot(x - VILLAGE.cx, z - VILLAGE.cz) < VILLAGE.radius) return 'village'
  if (Math.abs(z - ROAD.z) < ROAD.width / 2 + 2.5) return 'road'
  if (baseHeight(x, z) > 13 || getSlopeDegrees(x, z, 2) > 24) return 'hill'
  return 'lowland'
}

/** スポーン位置 [x, y, z] */
export function getSpawnPosition(): [number, number, number] {
  return [SPAWN.x, getTerrainHeight(SPAWN.x, SPAWN.z), SPAWN.z]
}
