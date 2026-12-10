/**
 * 配置用グリッドキャッシュ（4m格子）
 *
 * 高密度の草・木の配置（数十万候補）で getTerrainHeight / getZoneAt /
 * getSlopeDegrees を候補ごとに呼ぶと秒単位の遅くなるため、ワールド全体を
 * 4m 格子で 1 回だけ事前計算して共有する。
 *
 * - height: セル中心の正確な地形高さ（getTerrainHeight）。
 * - slope:  4近傍差分の傾斜（度）。微地形を平滑化するが配置判定に十分。
 * - zone:   getZoneAt と同じ優先順位（river > paddy > village > road > hill > lowland）
 *           を安価に再導出したもの。
 * - 草の y はバイリニア補間（滑らかな地形では誤差数cm、草は0.025m沈める）。
 * - 木は採用後に getTerrainHeight で正確な y を得る（山岳の高精細ノイズ
 *   をバイリニアが誤差を持つため）。
 *
 * 決定論的（ノイズ/ハイトフィールドは純関数）。Math.random 不使用。
 */
import { RIVER, ROAD, SPAWN, VILLAGE } from '../../constants'
import {
  PADDY_PLOTS,
  getRiverCenterX,
  getTerrainHeight,
  type Zone,
} from '../../terrain/heightfield'

/** 格子セルサイズ（メートル） */
export const GRID_CELL_M = 4
/** 格子の一辺（セル数。-500..500 を 4m 刻み → 251） */
export const GRID_COLS = Math.round(1000 / GRID_CELL_M) + 1

const ZONE_RIVER = 0
const ZONE_PADDY = 1
const ZONE_VILLAGE = 2
const ZONE_ROAD = 3
const ZONE_HILL = 4
const ZONE_LOWLAND = 5

const ZONE_CODES: readonly Zone[] = [
  'river',
  'paddy',
  'village',
  'road',
  'hill',
  'lowland',
]

let gridHeightData: Float32Array | null = null
let gridSlopeData: Float32Array | null = null
let gridZoneData: Uint8Array | null = null

function inPlot(x: number, z: number): boolean {
  for (const p of PADDY_PLOTS) {
    if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) return true
  }
  return false
}

/** グリッドを構築（初回呼び出し時のみ実行、以降はキャッシュ） */
export function ensureGrid(): void {
  if (gridHeightData) return
  const n = GRID_COLS * GRID_COLS
  const hs = new Float32Array(n)
  // パス1: セル中心の高さ
  for (let iz = 0; iz < GRID_COLS; iz++) {
    const z = -500 + iz * GRID_CELL_M
    for (let ix = 0; ix < GRID_COLS; ix++) {
      const x = -500 + ix * GRID_CELL_M
      hs[iz * GRID_COLS + ix] = getTerrainHeight(x, z)
    }
  }
  // パス2: 近傍差分の傾斜 + ゾーン導出
  const slopes = new Float32Array(n)
  const zones = new Uint8Array(n)
  const cell = GRID_CELL_M
  for (let iz = 0; iz < GRID_COLS; iz++) {
    for (let ix = 0; ix < GRID_COLS; ix++) {
      const i = iz * GRID_COLS + ix
      const x = -500 + ix * cell
      const z = -500 + iz * cell
      const h = hs[i]
      const ixW = ix > 0 ? ix - 1 : ix
      const ixE = ix < GRID_COLS - 1 ? ix + 1 : ix
      const izS = iz > 0 ? iz - 1 : iz
      const izN = iz < GRID_COLS - 1 ? iz + 1 : iz
      const dx =
        (hs[iz * GRID_COLS + ixE] - hs[iz * GRID_COLS + ixW]) /
        ((ixE - ixW) * cell)
      const dz =
        (hs[izN * GRID_COLS + ix] - hs[izS * GRID_COLS + ix]) /
        ((izN - izS) * cell)
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI
      slopes[i] = slope

      const d = Math.abs(x - getRiverCenterX(z))
      let zone: number
      if (d < RIVER.bedHalfWidth + 4) zone = ZONE_RIVER
      else if (inPlot(x, z)) zone = ZONE_PADDY
      else if (Math.hypot(x - VILLAGE.cx, z - VILLAGE.cz) < VILLAGE.radius)
        zone = ZONE_VILLAGE
      else if (Math.abs(z - ROAD.z) < ROAD.width / 2 + 2.5) zone = ZONE_ROAD
      else if (h > 13 || slope > 24) zone = ZONE_HILL
      else zone = ZONE_LOWLAND
      zones[i] = zone
    }
  }
  gridHeightData = hs
  gridSlopeData = slopes
  gridZoneData = zones
}

function clampCol(v: number): number {
  return v < 0 ? 0 : v > GRID_COLS - 1 ? GRID_COLS - 1 : v
}

/** バイリニア補間の地形高さ（草の接地などに使用） */
export function gridBilinearHeight(x: number, z: number): number {
  ensureGrid()
  const hs = gridHeightData as Float32Array
  const gx = (x + 500) / GRID_CELL_M
  const gz = (z + 500) / GRID_CELL_M
  const ix = clampCol(Math.floor(gx))
  const iz = clampCol(Math.floor(gz))
  const ixe = clampCol(ix + 1)
  const ize = clampCol(iz + 1)
  const fx = Math.min(1, Math.max(0, gx - ix))
  const fz = Math.min(1, Math.max(0, gz - iz))
  const h00 = hs[iz * GRID_COLS + ix]
  const h10 = hs[iz * GRID_COLS + ixe]
  const h01 = hs[ize * GRID_COLS + ix]
  const h11 = hs[ize * GRID_COLS + ixe]
  return (
    h00 + (h10 - h00) * fx + (h01 - h00) * fz + (h11 - h10 - h01 + h00) * fx * fz
  )
}

/** 最近傍セルのゾーン（配置除外判定） */
export function gridZoneAt(x: number, z: number): Zone {
  ensureGrid()
  const ix = clampCol(Math.round((x + 500) / GRID_CELL_M))
  const iz = clampCol(Math.round((z + 500) / GRID_CELL_M))
  return ZONE_CODES[gridZoneData![iz * GRID_COLS + ix]]
}

/** 最近傍セルの傾斜（度） */
export function gridSlopeAt(x: number, z: number): number {
  ensureGrid()
  const ix = clampCol(Math.round((x + 500) / GRID_CELL_M))
  const iz = clampCol(Math.round((z + 500) / GRID_CELL_M))
  return gridSlopeData![iz * GRID_COLS + ix]
}

/** スポーンからの距離（配置除外） */
export function gridSpawnDistance(x: number, z: number): number {
  return Math.hypot(x - SPAWN.x, z - SPAWN.z)
}
