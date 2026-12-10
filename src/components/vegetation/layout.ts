/**
 * 植生配置（決定論的）
 *
 * seeded rejection sampling（mulberry32 + WORLD.seed 由来の固定シード）と
 * jittered grid で間隔を確保する。Math.random は使用しない。
 * すべての位置は getTerrainHeight で接地させる（浮き・めり込み禁止）。
 *
 * 規則（getZoneAt / getSlopeDegrees 参照）:
 * - 木（スギ・広葉・竹）は paddy/village/road/river ゾーンと
 *   SPAWN から 12m 以内を回避。スギは傾斜 ≤ 35°、広葉は ≤ 22°。
 * - スギは 'hill' ゾーン＋縁の山塊（|x| or |z| > 380）に密度配置し、
 *   world edge を木で隐して空と溶け合わせる。
 * - 広葉樹は lowland・川沿い（centerline から 100m 以内）・
 *   集落 outskirts（段丘縁から 70m 以内）。
 * - 竹は集落または川のそばに 1〜2 クラスタ。
 * - 芦/葦は川岸の帯（centerline 距離 d ∈ [shoreHalfWidth, +10]）。
 * - 芝生は 2 テンダ約 92 万房（tier0=歩行スライン 0.48m 密カーペット、
 *   tier1=全面 1.15m アンダーレイ）。土・川底・田んぼは除外。
 *   雑草は置かない。
 * - 森スギは縁の山塊＋hill ゾーンに約 6.4 万本（ヒーローの 100 倍）を
 *   2m グリッドで配置し、world edge を木で隐して空と溶け合わせる。
 * - イネは lowland の field（paddy/village/road/river を回避）に畝状に配置。
 */
import { RIVER, ROAD, SPAWN, VILLAGE, WORLD } from '../../constants'
import {
  getRiverCenterX,
  getRiverWaterLevel,
  getTerrainHeight,
  getSlopeDegrees,
  getZoneAt,
  type Zone,
} from '../../terrain/heightfield'
import { mulberry32, valueNoise2D } from '../../terrain/noise'
import {
  ensureGrid,
  gridBilinearHeight,
  gridSpawnDistance,
  gridSlopeAt,
  gridZoneAt,
} from './placementGrid'

export interface Placement {
  x: number
  y: number
  z: number
  /** Y軸回転（ラジアン） */
  rotY: number
  /** xz スケール */
  scaleXZ: number
  /** y スケール（実高さ・メートル） */
  scaleY: number
  /** 風の位相（ラジアン） */
  phase: number
  /** インスタンス色の明度バリエーション */
  tint: number
  /** 芝生などの密度テンダ（0=歩行スライン密、1=全面アンダーレ伊） */
  tier?: number
}

const TAU = Math.PI * 2

function isBlockedTreeZone(zone: Zone): boolean {
  return zone === 'paddy' || zone === 'village' || zone === 'road' || zone === 'river'
}

export function spawnDistance(x: number, z: number): number {
  return Math.hypot(x - SPAWN.x, z - SPAWN.z)
}

function riverDistance(x: number, z: number): number {
  return Math.abs(x - getRiverCenterX(z))
}

export function villageEdgeDistance(x: number, z: number): number {
  return Math.max(0, Math.hypot(x - VILLAGE.cx, z - VILLAGE.cz) - VILLAGE.radius)
}

/** スギ: 'hill' ゾーン＋縁の山塊。合計 500〜700 本、傾斜 ≤ 35° */
export function buildCedarLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 101)
  const candidates: Array<{ x: number; z: number; y: number; key: number }> = []
  const step = 9
  const half = WORLD.half - 8
  for (let gx = -half; gx <= half; gx += step) {
    for (let gz = -half; gz <= half; gz += step) {
      const x = gx + (rand() - 0.5) * step * 0.9
      const z = gz + (rand() - 0.5) * step * 0.9
      const edge = Math.abs(x) > 380 || Math.abs(z) > 380
      const zone = getZoneAt(x, z)
      if (!edge && zone !== 'hill') continue
      if (isBlockedTreeZone(zone)) continue
      if (spawnDistance(x, z) < 12) continue
      if (getSlopeDegrees(x, z) > 35) continue
      const y = getTerrainHeight(x, z)
      // 縁の山塊を優先して隐しを厚くする（key が小さいほど採用）
      const key = rand() / (edge ? 2.6 : 1)
      candidates.push({ x, z, y, key })
    }
  }
  candidates.sort((a, b) => a.key - b.key)
  const target = 560 + Math.floor(rand() * 90)
  const out: Placement[] = []
  for (const c of candidates) {
    if (out.length >= target) break
    const h = 6 + rand() * 6
    out.push({
      x: c.x,
      y: c.y,
      z: c.z,
      rotY: rand() * TAU,
      scaleXZ: h * (0.5 + rand() * 0.12),
      scaleY: h,
      phase: rand() * TAU,
      tint: 0.88 + rand() * 0.24,
    })
  }
  return out
}

/** ヒーロー スギ（詳細 LOD）のキャッシュ — buildForestLayout と共有し 1 回だけ生成 */
let cedarHeroesCache: Placement[] | null = null
export function cedarHeroes(): Placement[] {
  if (!cedarHeroesCache) cedarHeroesCache = buildCedarLayout()
  return cedarHeroesCache
}

/** 森スギの採用確率（ノード監査で 6〜6.8 万本にチューニング済み） */
const FOREST_ACCEPT = 0.88

/**
 * 森スギ（高密度 LOD 用）: 縁の山塊＋hill ゾーンを 2m グリッドで埋め、
 * 6 万本級のスギの森を作る。ヒーロー スギ（buildCedarLayout）とは
 * 2m セル単位で排他。傾斜 ≤ 32°、spawn/集落/道路/川/田んぼは除外。
 * y は正確な getTerrainHeight（山岳の微地形はバイリニア誤差が大きい）。
 */
export function buildForestLayout(): Placement[] {
  ensureGrid()
  const rand = mulberry32(WORLD.seed * 31 + 707)
  const step = 2
  const half = WORLD.half - 8
  const key = (ix: number, iz: number): number => iz * 1024 + ix
  // ヒーロー スギの占有セル（周辺 3×3 を確保して重なりを防ぐ）
  const blocked = new Set<number>()
  for (const h of cedarHeroes()) {
    const ix = Math.round((h.x + WORLD.half) / step)
    const iz = Math.round((h.z + WORLD.half) / step)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) blocked.add(key(ix + dx, iz + dz))
    }
  }
  const out: Placement[] = []
  for (let gx = -half; gx <= half; gx += step) {
    for (let gz = -half; gz <= half; gz += step) {
      const x = gx + (rand() - 0.5) * step * 0.9
      const z = gz + (rand() - 0.5) * step * 0.9
      const edge = Math.abs(x) > 380 || Math.abs(z) > 380
      const zone = gridZoneAt(x, z)
      if (!edge && zone !== 'hill') continue
      if (zone === 'paddy' || zone === 'village' || zone === 'road' || zone === 'river') continue
      if (gridSpawnDistance(x, z) < 12) continue
      if (gridSlopeAt(x, z) > 32) continue
      const ix = Math.round((x + WORLD.half) / step)
      const iz = Math.round((z + WORLD.half) / step)
      if (blocked.has(key(ix, iz))) continue
      if (rand() > FOREST_ACCEPT) continue
      const y = getTerrainHeight(x, z)
      const h = 5.5 + rand() * 5.5
      out.push({
        x,
        y,
        z,
        rotY: rand() * TAU,
        scaleXZ: h * (0.46 + rand() * 0.1),
        scaleY: h,
        phase: rand() * TAU,
        tint: 0.86 + rand() * 0.26,
      })
    }
  }
  return out
}

/** 広葉樹: lowland・川沿い・集落 outskirts。150〜250 本、傾斜 ≤ 22° */
export function buildBroadleafLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 202)
  const candidates: Array<{ x: number; z: number; y: number; key: number }> = []
  const step = 13
  const half = WORLD.half - 10
  for (let gx = -half; gx <= half; gx += step) {
    for (let gz = -half; gz <= half; gz += step) {
      const x = gx + (rand() - 0.5) * step * 0.9
      const z = gz + (rand() - 0.5) * step * 0.9
      if (getZoneAt(x, z) !== 'lowland') continue
      if (spawnDistance(x, z) < 12) continue
      if (getSlopeDegrees(x, z) > 22) continue
      const dRiver = riverDistance(x, z)
      const dVillage = villageEdgeDistance(x, z)
      if (dRiver > 100 && dVillage > 70) continue
      const y = getTerrainHeight(x, z)
      // 川沿いをやや優先する
      const key = rand() / (dRiver < 45 ? 1.8 : 1)
      candidates.push({ x, z, y, key })
    }
  }
  candidates.sort((a, b) => a.key - b.key)
  const target = 190 + Math.floor(rand() * 50)
  const out: Placement[] = []
  for (const c of candidates) {
    if (out.length >= target) break
    const h = 5 + rand() * 4
    out.push({
      x: c.x,
      y: c.y,
      z: c.z,
      rotY: rand() * TAU,
      scaleXZ: h * (0.7 + rand() * 0.15),
      scaleY: h,
      phase: rand() * TAU,
      tint: 0.88 + rand() * 0.24,
    })
  }
  return out
}

/** 竹林: 集落または川のそば 1〜2 クラスタ、合計 120〜200 茎 */
export function buildBambooLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 303)
  const centers: Array<{ x: number; z: number }> = []

  // クラスタ1: 集落の段丘縁の外側
  for (let attempt = 0; attempt < 32 && centers.length < 1; attempt++) {
    const angle = rand() * TAU
    const dist = 115 + rand() * 55
    const x = VILLAGE.cx + Math.cos(angle) * dist
    const z = VILLAGE.cz + Math.sin(angle) * dist
    if (Math.abs(x) > WORLD.half - 10 || Math.abs(z) > WORLD.half - 10) continue
    if (isBlockedTreeZone(getZoneAt(x, z))) continue
    if (getSlopeDegrees(x, z) > 25) continue
    centers.push({ x, z })
  }
  // クラスタ2: 川のそば（谷底平野）
  for (let attempt = 0; attempt < 32 && centers.length < 2; attempt++) {
    const z = -320 + rand() * 640
    const side = rand() < 0.5 ? -1 : 1
    const x = getRiverCenterX(z) + side * (34 + rand() * 26)
    if (isBlockedTreeZone(getZoneAt(x, z))) continue
    if (getSlopeDegrees(x, z) > 25) continue
    centers.push({ x, z })
  }

  const quotas = centers.length === 2 ? [95, 85] : centers.length === 1 ? [160] : []
  const out: Placement[] = []
  centers.forEach((center, ci) => {
    const radius = 8 + rand() * 4
    const quota = quotas[ci]
    const step = 1.15
    let planted = 0
    for (let gx = -radius; gx <= radius && planted < quota; gx += step) {
      for (let gz = -radius; gz <= radius && planted < quota; gz += step) {
        const x = center.x + gx + (rand() - 0.5) * step * 0.8
        const z = center.z + gz + (rand() - 0.5) * step * 0.8
        const dist = Math.hypot(x - center.x, z - center.z)
        if (dist > radius) continue
        const falloff = 0.85 * (1 - (dist / radius) ** 2) + 0.15
        if (rand() > falloff) continue
        if (isBlockedTreeZone(getZoneAt(x, z))) continue
        if (getSlopeDegrees(x, z) > 30) continue
        if (spawnDistance(x, z) < 12) continue
        const y = getTerrainHeight(x, z)
        const h = 5 + rand() * 3
        out.push({
          x,
          y,
          z,
          rotY: rand() * TAU,
          scaleXZ: 1.6 + rand() * 0.9,
          scaleY: h,
          phase: rand() * TAU,
          tint: 0.9 + rand() * 0.2,
        })
        planted++
      }
    }
  })
  return out
}

/** 芦/葦: 川岸の帯 d ∈ [shoreHalfWidth, shoreHalfWidth+10]、1500〜3000 茎 */
export function buildReedLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 404)
  const out: Placement[] = []
  const target = 2100 + Math.floor(rand() * 500)
  const dMin = RIVER.shoreHalfWidth + 0.4
  const dMax = RIVER.shoreHalfWidth + 9.6
  let z = -WORLD.half + 24
  while (z < WORLD.half - 24 && out.length < target) {
    // noise でまとまり（茂み）を作る
    const patch = valueNoise2D(z * 0.045, 7.7, WORLD.seed + 5)
    const stems =
      rand() < 0.3 + 0.7 * patch
        ? 1 + (rand() < 0.55 ? 1 : 0) + (rand() < 0.25 ? 1 : 0)
        : 0
    for (let s = 0; s < stems && out.length < target; s++) {
      const side = rand() < 0.5 ? -1 : 1
      const d = dMin + rand() * (dMax - dMin)
      const zz = z + (rand() - 0.5) * 1.4
      const x = getRiverCenterX(zz) + side * d
      const y = getTerrainHeight(x, zz)
      if (y < getRiverWaterLevel(zz) - 0.05) continue
      const h = 1.5 + rand()
      out.push({
        x,
        y,
        z: zz,
        rotY: rand() * TAU,
        scaleXZ: 0.9 + rand() * 0.5,
        scaleY: h,
        phase: rand() * TAU,
        tint: 0.9 + rand() * 0.2,
      })
    }
    z += 0.42 + rand() * 0.34
  }
  return out
}

/** 歩行スライン距離（草の密领域判定）: 道路/spawn/集落縁＋川岸帯 */
function spineAffinity(x: number, z: number): number {
  let a = Math.min(
    Math.abs(z - ROAD.z),
    villageEdgeDistance(x, z),
    spawnDistance(x, z),
  )
  const dRiver = riverDistance(x, z)
  if (dRiver > 26 && dRiver < 48) a = Math.min(a, Math.abs(dRiver - 37))
  return a
}

/**
 * 芝生（2 テンダ、約 92 万房）:
 * - tier 0（密）: 歩行スライン（道路肩帯/集落縁 r≤160/川岸両側）を
 *   0.48m グリッドで敷き詰め、足元の芝生カーペットを作る。
 * - tier 1（全面アンダーレイ）: 全地面を ~1.15m グリッドで覆う。
 * 除外: 土（道路/集落）・川底・田んぼ・急傾斜・水面下。
 * y は 4m グリッドのバイリニア補間 −0.025m（沈め配置）。
 */
export function buildGrassLayout(): Placement[] {
  ensureGrid()
  const rand = mulberry32(WORLD.seed * 31 + 505)
  const out: Placement[] = []
  const half = WORLD.half - 6

  /** 配置適格: 土・川・田んぼ除外、緩傾斜、水面上 */
  const eligible = (x: number, z: number): boolean => {
    const zone = gridZoneAt(x, z)
    if (zone === 'road' || zone === 'village' || zone === 'river' || zone === 'paddy') return false
    if (gridSlopeAt(x, z) > 26) return false
    return gridBilinearHeight(x, z) >= getRiverWaterLevel(z) - 0.05
  }

  const pushTuft = (x: number, z: number, tier: number): void => {
    out.push({
      x,
      y: gridBilinearHeight(x, z) - 0.025,
      z,
      rotY: rand() * TAU,
      scaleXZ: 0.9 + rand() * 0.4,
      scaleY: 0.14 + rand() * 0.09,
      phase: rand() * TAU,
      tint: 0.92 + rand() * 0.14,
      tier,
    })
  }

  // ① tier 0: 0.48m 密グリッド（歩行スライン）
  const stepA = 0.48
  // 道路肩の帯: 全 x、z ∈ ROAD.z ± 55
  for (let x = -half; x <= half; x += stepA) {
    for (let z = ROAD.z - 55; z <= ROAD.z + 55; z += stepA) {
      const px = x + (rand() - 0.5) * stepA
      const pz = z + (rand() - 0.5) * stepA
      if (eligible(px, pz)) pushTuft(px, pz, 0)
    }
  }
  // 集落周辺: r ≤ 165 の箱（道路帯内の z は①でカバー済みなのでスキップ）
  for (let x = VILLAGE.cx - 165; x <= VILLAGE.cx + 165; x += stepA) {
    for (let z = VILLAGE.cz - 165; z <= VILLAGE.cz + 165; z += stepA) {
      const px = x + (rand() - 0.5) * stepA
      const pz = z + (rand() - 0.5) * stepA
      if (pz > ROAD.z - 56 && pz < ROAD.z + 56) continue
      if (spineAffinity(px, pz) > 55) continue
      if (eligible(px, pz)) pushTuft(px, pz, 0)
    }
  }
  // 川岸両側: d ∈ [30,46]（道路帯内の z はスキップ）
  for (let z = -half; z <= half; z += stepA) {
    if (z > ROAD.z - 56 && z < ROAD.z + 56) continue
    const cx = getRiverCenterX(z)
    for (let d = 30; d <= 46; d += stepA) {
      for (const side of [-1, 1]) {
        const px = cx + side * d + (rand() - 0.5) * stepA
        const pz = z + (rand() - 0.5) * stepA
        if (eligible(px, pz)) pushTuft(px, pz, 0)
      }
    }
  }

  // ② tier 1: 全地面のアンダーレイ ~1.15m グリッド
  const stepB = 1.15
  for (let x = -half; x <= half; x += stepB) {
    for (let z = -half; z <= half; z += stepB) {
      const px = x + (rand() - 0.5) * stepB
      const pz = z + (rand() - 0.5) * stepB
      if (eligible(px, pz)) pushTuft(px, pz, 1)
    }
  }
  return out
}

/** イネ（オプション）: lowland の field に畝状、paddy/village/road/river 回避、5〜8k */
export function buildRiceLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 606)
  const out: Placement[] = []
  const target = 5800 + Math.floor(rand() * 1600)
  const step = 7.5
  const half = WORLD.half - 12
  for (let gx = -half; gx <= half; gx += step) {
    for (let gz = -half; gz <= half; gz += step) {
      if (out.length >= target) return out
      const x0 = gx + rand() * 3
      const z0 = gz + rand() * 3
      if (getZoneAt(x0, z0) !== 'lowland') continue
      if (getSlopeDegrees(x0, z0) > 14) continue
      const alongZ = valueNoise2D(x0 * 0.011, z0 * 0.011, WORLD.seed + 13) > 0.55
      const length = 9 + rand() * 13
      const spacing = 0.6 + rand() * 0.25
      let t = 0
      let misses = 0
      while (t < length) {
        const x = alongZ ? x0 + (rand() - 0.5) * 0.2 : x0 + t
        const z = alongZ ? z0 + t : z0 + (rand() - 0.5) * 0.2
        if (getZoneAt(x, z) !== 'lowland') {
          misses++
          if (misses > 8) break
        } else {
          misses = 0
          const y = getTerrainHeight(x, z)
          const h = 0.75 + rand() * 0.45
          out.push({
            x,
            y,
            z,
            rotY: rand() * TAU,
            scaleXZ: 0.9 + rand() * 0.4,
            scaleY: h,
            phase: rand() * TAU,
            tint: 0.9 + rand() * 0.2,
          })
          if (out.length >= target) return out
        }
        t += spacing
      }
    }
  }
  return out
}
