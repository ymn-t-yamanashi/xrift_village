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
 * - 芝生は土（道路/集落）・川底・田んぼを除く全地面を一面に覆う
 *   （歩行スライン周辺は密、他は疏の 2 段グリッド。短く揃えた芝生。
 *   雑草は置かない）。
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

/** 芝生: 土（道路/集落）・川底・田んぼを除く全地面を一面に、72〜84k 房。
 *  歩行スライン（道路中心線/集落縁/spawn）周辺は 1.35m の密グリッド、
 *  他は 5m の疏グリッド。短く揃えた芝生（雑草なし）。 */
export function buildGrassLayout(): Placement[] {
  const rand = mulberry32(WORLD.seed * 31 + 505)
  const out: Placement[] = []
  const target = 72000 + Math.floor(rand() * 12000)
  const half = WORLD.half - 6

  /** 1 箇所を配置: 土・川・田んぼ除外・緩傾斜・水面上。短く揃える（雑草なし） */
  const tryPlace = (x: number, z: number): void => {
    if (out.length >= target) return
    const zone = getZoneAt(x, z)
    if (zone === 'road' || zone === 'village' || zone === 'river' || zone === 'paddy') return
    if (getSlopeDegrees(x, z) > 28) return
    const y = getTerrainHeight(x, z)
    if (y < getRiverWaterLevel(z) - 0.05) return
    out.push({
      x,
      y,
      z,
      rotY: rand() * TAU,
      scaleXZ: 0.9 + rand() * 0.4,
      scaleY: 0.14 + rand() * 0.09,
      phase: rand() * TAU,
      tint: 0.94 + rand() * 0.12,
    })
  }

  // ① 歩行スライン周辺の密なカーペット: 1.35m グリッド
  const stepDense = 1.35
  const denseAt = (x: number, z: number): void => {
    if (x < -half || x > half || z < -half || z > half) return
    tryPlace(x + (rand() - 0.5) * stepDense, z + (rand() - 0.5) * stepDense)
  }
  // 道路肩: |z−ROAD.z| ≤ 26 の帯（全区間）
  for (let x = -half; x <= half; x += stepDense) {
    for (let dz = -26; dz <= 26; dz += stepDense) {
      denseAt(x, ROAD.z + dz)
    }
  }
  // 集落縁: 段丘縁から 26m 以内
  const spanV = VILLAGE.radius + 26
  for (let gx = -spanV; gx <= spanV; gx += stepDense) {
    for (let gz = -spanV; gz <= spanV; gz += stepDense) {
      const x = VILLAGE.cx + gx
      const z = VILLAGE.cz + gz
      if (villageEdgeDistance(x, z) > 26) continue
      denseAt(x, z)
    }
  }
  // spawn 周辺: r ≤ 26
  for (let gx = -26; gx <= 26; gx += stepDense) {
    for (let gz = -26; gz <= 26; gz += stepDense) {
      const x = SPAWN.x + gx
      const z = SPAWN.z + gz
      if (spawnDistance(x, z) > 26) continue
      denseAt(x, z)
    }
  }
  // 川岸: 川底の外側両岸（d ∈ [30, 44]）
  for (let z = -half; z <= half; z += stepDense) {
    const cx = getRiverCenterX(z)
    for (const side of [-1, 1]) {
      for (let d = 30; d <= 44; d += stepDense) {
        denseAt(cx + side * d, z)
      }
    }
  }

  // ② それ以外の全地面を疏に覆う: 5m グリッド（密な領域はスキップ）
  const stepFar = 5
  for (let x = -half; x <= half && out.length < target; x += stepFar) {
    for (let z = -half; z <= half && out.length < target; z += stepFar) {
      const px = x + (rand() - 0.5) * stepFar
      const pz = z + (rand() - 0.5) * stepFar
      const spine = Math.min(
        Math.abs(pz - ROAD.z),
        villageEdgeDistance(px, pz),
        spawnDistance(px, pz),
      )
      const dRiver = riverDistance(px, pz)
      if (spine <= 27 || (dRiver >= 28 && dRiver <= 46)) continue
      tryPlace(px, pz)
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
