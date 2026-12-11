/**
 * 地形頂点カラー
 *
 * ゾーン（田・川・道・集落・丘・低地）と標高・傾斜から頂点色を決定し、
 * fbmノイズで斑染めする。色は PALETTE 基準（THREE.Color が sRGB→線形作業空間変換）。
 * heightfield.ts の判定値（川の半幅・道の幅など）をそのまま参照する。
 */

import * as THREE from 'three'

import { PALETTE, RIVER, ROAD, VILLAGE, WORLD } from '../../constants'
import {
  PADDY_PLOTS,
  getRiverCenterX,
  getRiverWaterLevel,
  getSlopeDegrees,
  isRiverBridgeSpan,
} from '../../terrain/heightfield'
import { fbm2D, sfbm2D, smoothstep } from '../../terrain/noise'
import { buildHouseSpecs } from '../village/layout'

/** RGB出力先（線形空間） */
export interface Rgb {
  r: number
  g: number
  b: number
}

const toRgb = (hex: string): Rgb => {
  const c = new THREE.Color(hex)
  return { r: c.r, g: c.g, b: c.b }
}

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => ({
  r: a.r + (b.r - a.r) * t,
  g: a.g + (b.g - a.g) * t,
  b: a.b + (b.b - a.b) * t,
})

const PADDY_MUD = toRgb(PALETTE.paddyMud)
const RIVERBED = toRgb(PALETTE.riverbed)
const BANK_GRASS = toRgb(PALETTE.bankGrass)
const LOWLAND_GRASS = toRgb(PALETTE.lowlandGrass)
const FIELD_CROP = toRgb(PALETTE.fieldCrop)
const FOREST_FLOOR = toRgb(PALETTE.forestFloor)
const ROCK = toRgb(PALETTE.rock)
const ROAD_GRAVEL = toRgb(PALETTE.roadGravel)
const VILLAGE_DIRT = toRgb(PALETTE.villageDirt)

/** 河岸の砂利・砂色（paletteに砂色がないため川底と砂利の中間） */
const BANK_SAND = mixRgb(RIVERBED, ROAD_GRAVEL, 0.45)
/** 田の藻緑（河岸草を暗くした緑） */
const ALGAE = mixRgb(BANK_GRASS, FOREST_FLOOR, 0.4)
/** 路肩の土色（集落土と田泥の中間） */
const SHOULDER_DIRT = mixRgb(VILLAGE_DIRT, PADDY_MUD, 0.35)
/** 乾季の黄緑斑（低地草 + 藁色の低濃度混合）— 実写化 */
const DRY_GRASS = mixRgb(LOWLAND_GRASS, toRgb(PALETTE.riceStraw), 0.3)
/** 森の落ち葉（forestFloor + 藁色の混合）— 実写化 */
const LITTER = mixRgb(FOREST_FLOOR, toRgb(PALETTE.riceStraw), 0.22)
/** 古い地面のトーン（灰olive。全体的な古さのmix先） */
const AGED_TONE = toRgb('#6f6a58')
/** 轍の濡れ泥（わだちの暗色） */
const RUT_MUD = toRgb('#4a4136')
/** 建物のまわりの踏み固め土（apron） */
const APRON_DIRT = mixRgb(VILLAGE_DIRT, toRgb('#5d4c38'), 0.4)
/** 水際の濡れ泥（川縁・田の縁） */
const WET_MUD = mixRgb(RIVERBED, toRgb('#3c3a2e'), 0.45)
/** 森の湿った苔（林床のダークグリーン斑） */
const MOSS_DARK = mixRgb(FOREST_FLOOR, toRgb('#39482e'), 0.55)

/** 建物の座標（接地面汚し: 家まわりの踏み固め土 apron に使用） */
const HOUSES = buildHouseSpecs()

/** 川底の平坦部（heightfield.baseHeight の d<=8 判定に合わせる） */
const BED_FLAT_D = 8
/** 河岸 砂→草 遷移の終点 */
const BANK_GRASS_D = RIVER.bedHalfWidth - 2
/** 川コリドーの終点（getZoneAt の river 判定 d<bedHalfWidth+4 に合わせる） */
const RIVER_ZONE_D = RIVER.bedHalfWidth + 4

/** スクラッチ（頂点ごとに再利用し確保しない） */
const BASE: Rgb = { r: 0, g: 0, b: 0 }
const TMP: Rgb = { r: 0, g: 0, b: 0 }
const GRAVEL: Rgb = { r: 0, g: 0, b: 0 }
const RIVER_C: Rgb = { r: 0, g: 0, b: 0 }
const PADDY_C: Rgb = { r: 0, g: 0, b: 0 }

function blend(out: Rgb, a: Rgb, b: Rgb, t: number): void {
  out.r = a.r + (b.r - a.r) * t
  out.g = a.g + (b.g - a.g) * t
  out.b = a.b + (b.b - a.b) * t
}

function scaleRgb(c: Rgb, f: number): void {
  c.r *= f
  c.g *= f
  c.b *= f
}

/** 高地の基礎色: 集落段丘 / 丘（森の床・岩） / 低地（草・農作物の斑） */
function paintUpland(x: number, z: number, y: number, out: Rgb): void {
  const dv = Math.hypot(x - VILLAGE.cx, z - VILLAGE.cz)
  const villageT = 1 - smoothstep(VILLAGE.radius, VILLAGE.radius + 25, dv)
  if (villageT >= 0.999) {
    // 集落内部: villageDirt（微ノイズ）
    out.r = VILLAGE_DIRT.r
    out.g = VILLAGE_DIRT.g
    out.b = VILLAGE_DIRT.b
    scaleRgb(out, 0.9 + 0.2 * fbm2D(x * 0.09, z * 0.09, { octaves: 2, seed: WORLD.seed + 61 }))
    return
  }

  const slope = getSlopeDegrees(x, z)

  // 低地ベース: 草 + fieldCropの斑
  const patch = smoothstep(
    0.52,
    0.7,
    fbm2D(x * 0.015, z * 0.015, { octaves: 3, seed: WORLD.seed + 37 }),
  )
  blend(out, LOWLAND_GRASS, FIELD_CROP, patch * 0.8)

  // 乾季の黄緑斑（実写化: 均一な緑を避ける）
  const dry = smoothstep(
    0.52,
    0.74,
    fbm2D(x * 0.021 + 31.7, z * 0.021 - 11.3, { octaves: 3, seed: WORLD.seed + 89 }),
  )
  if (dry > 0.001) blend(out, out, DRY_GRASS, dry * 0.62)

  // 丘化: 標高・傾斜で forestFloor へ遷移
  const hillT = Math.max(smoothstep(10, 16, y), smoothstep(20, 28, slope))
  if (hillT > 0.001) blend(out, out, FOREST_FLOOR, hillT)

  // 傾斜面の疑似AO（尾根は明るく、斜面は僅かに暗く）
  scaleRgb(out, 1 - 0.14 * smoothstep(8, 26, slope))

  // 森床の落ち葉斑（実写化）
  if (hillT > 0.3) {
    const litter = smoothstep(0.5, 0.75, fbm2D(x * 0.4, z * 0.4, { octaves: 2, seed: WORLD.seed + 97 }))
    if (litter > 0.001) blend(out, out, LITTER, litter * hillT * 0.4)
  }

  // 林床の湿った苔斑（古さ: 森の床を単一色にしない）
  if (hillT > 0.3) {
    const mossPatch = smoothstep(
      0.52,
      0.74,
      fbm2D(x * 0.031 + 77.3, z * 0.031 - 12.9, { octaves: 3, seed: WORLD.seed + 111 }),
    )
    if (mossPatch > 0.001) {
      blend(out, out, MOSS_DARK, mossPatch * hillT * 0.55)
      scaleRgb(out, 1 - 0.09 * mossPatch * hillT)
    }
  }

  // 急傾斜(>30°)と高標高(>60m)で rock 混合
  const rockT = Math.max(smoothstep(29, 33, slope), 0.7 * smoothstep(58, 85, y))
  if (rockT > 0.001) blend(out, out, ROCK, rockT)

  scaleRgb(out, 0.9 + 0.2 * fbm2D(x * 0.1, z * 0.1, { octaves: 2, seed: WORLD.seed + 43 }))

  // 集落段丘の縁（土色はテラス縁より少し内側まで残す）
  if (villageT > 0.001) {
    TMP.r = VILLAGE_DIRT.r
    TMP.g = VILLAGE_DIRT.g
    TMP.b = VILLAGE_DIRT.b
    scaleRgb(TMP, 0.9 + 0.2 * fbm2D(x * 0.09, z * 0.09, { octaves: 2, seed: WORLD.seed + 61 }))
    blend(out, out, TMP, villageT)
  }

  // 建物の接地面: 家のまわりを踏み固めた土の apron（汚れ・暗め）
  for (const hse of HOUSES) {
    const ex = Math.max(0, Math.abs(x - hse.x) - (hse.w / 2 + hse.overhang))
    const ez = Math.max(0, Math.abs(z - hse.z) - (hse.d / 2 + hse.overhang))
    if (ex > 3 || ez > 3) continue
    const dd = Math.hypot(ex, ez)
    const apron = 1 - smoothstep(0.3, 2.6, dd)
    if (apron > 0.001) {
      const grit = 0.55 + 0.45 * fbm2D(x * 0.8 + 13.1, z * 0.8 - 7.7, { octaves: 2, seed: WORLD.seed + 127 })
      blend(out, out, APRON_DIRT, apron * grit * 0.62)
      scaleRgb(out, 1 - 0.12 * apron * grit)
    }
  }
}

/** 川コリドー: 川底（水下）→ 浅瀬の砂 → 河岸草（d = 川中心からの距離） */
function paintRiver(x: number, z: number, d: number, out: Rgb): void {
  if (d <= BED_FLAT_D) {
    // 川底: 暗く、砂利のノイズ + 中規模の石斑（実写化）
    out.r = RIVERBED.r
    out.g = RIVERBED.g
    out.b = RIVERBED.b
    scaleRgb(out, 0.85 + 0.3 * fbm2D(x * 0.35, z * 0.35, { octaves: 2, seed: WORLD.seed + 17 }))
    scaleRgb(out, 0.92 + 0.16 * fbm2D(x * 1.1, z * 1.1, { octaves: 2, seed: WORLD.seed + 95 }))
    return
  }
  blend(out, RIVERBED, BANK_SAND, smoothstep(BED_FLAT_D, RIVER.shoreHalfWidth, d))
  blend(out, out, BANK_GRASS, smoothstep(RIVER.shoreHalfWidth, BANK_GRASS_D, d))
  scaleRgb(out, 0.9 + 0.2 * fbm2D(x * 0.2, z * 0.2, { octaves: 3, seed: WORLD.seed + 19 }))
}

/** 路面: roadGravel + 轍の微ノイズ。zz = 道中心からの符号付き距離 */
function paintRoadGravel(x: number, z: number, zz: number, out: Rgb): void {
  const rz = Math.abs(zz)
  out.r = ROAD_GRAVEL.r
  out.g = ROAD_GRAVEL.g
  out.b = ROAD_GRAVEL.b
  // 砂利の微細な粒子感
  scaleRgb(out, 0.9 + 0.2 * fbm2D(x * 0.9, z * 0.9, { octaves: 2, seed: WORLD.seed + 7 }))
  // 高周波の粒 contrast（実写化）
  scaleRgb(out, 0.95 + 0.1 * fbm2D(x * 2.3, z * 2.3, { octaves: 1, seed: WORLD.seed + 93 }))

  // 轍: 2本の平行な轍（ノイズで揺らめかせる）。区間ごとに磨耗強度が違う。
  const wear = 0.68 + 0.32 * fbm2D(x * 0.021 + 5.3, 2.2, { octaves: 2, seed: WORLD.seed + 139 })
  const rutFade = (1 - smoothstep(2.6, 3.6, rz)) * wear
  if (rutFade > 0.001) {
    const j1 = sfbm2D(x * 0.33, 3.7, { octaves: 2, seed: WORLD.seed + 73 }) * 0.4
    const j2 = sfbm2D(x * 0.31, 9.1, { octaves: 2, seed: WORLD.seed + 79 }) * 0.4
    const d1 = Math.abs(zz - 1.25 + j1)
    const d2 = Math.abs(zz + 1.25 + j2)
    const band = Math.max(
      1 - smoothstep(0.4, 0.95, d1),
      1 - smoothstep(0.4, 0.95, d2),
    )
    // 轍の底: 濡れ泥へ mix + 暗く
    if (band > 0.001) {
      blend(out, out, RUT_MUD, band * rutFade * 0.5)
      scaleRgb(out, 1 - 0.3 * band * rutFade)
      // 轍内の longitudinal 泥筋（x 方向に引きのばしたノイズ）
      const streak = smoothstep(
        0.42,
        0.72,
        sfbm2D(x * 0.09, zz * 1.6, { octaves: 2, seed: WORLD.seed + 149 }),
      )
      scaleRgb(out, 1 - 0.14 * streak * band * rutFade)
    }
    // 轍の縁の盛土（押し上げた土の明るい縁）
    const berm = Math.max(
      1 - smoothstep(0.18, 0.5, Math.abs(d1 - 1.05)),
      1 - smoothstep(0.18, 0.5, Math.abs(d2 - 1.05)),
    )
    scaleRgb(out, 1 + 0.07 * berm * rutFade)
  }

  // 路肩の磨耗帯（車がはみ出す轨迹: rz≈4 に暗い摩耗斑、ノイズで断続）
  const shoulderBand = 1 - smoothstep(0.1, 0.75, Math.abs(rz - 4.0))
  if (shoulderBand > 0.001) {
    const broken = smoothstep(0.35, 0.62, fbm2D(x * 0.16 + 21.7, 8.8, { octaves: 2, seed: WORLD.seed + 151 }))
    scaleRgb(out, 1 - 0.16 * shoulderBand * broken)
    blend(out, out, SHOULDER_DIRT, shoulderBand * broken * 0.4)
  }
}

/**
 * 地形の1頂点の色を out に書き込む。
 * 優先: 道コリドー > 田 > 川コリドー > 高地（集落/丘/低地）、全体をfbm斑染め。
 * 橋スパン上では道的な塗装修正を行わない（川がそのまま見える。橋は別チーム）。
 */
export function paintTerrainVertex(x: number, z: number, y: number, out: Rgb): void {
  const d = Math.abs(x - getRiverCenterX(z))
  const zz = z - ROAD.z
  const rz = Math.abs(zz)
  const roadOuter = ROAD.width / 2 + ROAD.shoulder

  // 高地の基礎色（路肩・川縁のブレンドにも共有）
  paintUpland(x, z, y, BASE)

  if (!isRiverBridgeSpan(x) && rz < roadOuter) {
    // 田舎道: 砂利路面 → 土の路肩 → 周辺の地へ遷移
    paintRoadGravel(x, z, zz, GRAVEL)
    blend(TMP, GRAVEL, SHOULDER_DIRT, smoothstep(3.2, 5.0, rz))
    scaleRgb(TMP, 0.88 + 0.24 * fbm2D(x * 0.5, z * 0.5, { octaves: 2, seed: WORLD.seed + 67 }))
    blend(out, TMP, BASE, smoothstep(8.5, roadOuter, rz))
  } else {
    // 田んぼ: 濡れた泥 + 藻の斑（縁2mは土手として周辺色へ遷移）
    for (const p of PADDY_PLOTS) {
      if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) {
        const edgeDist = Math.min(x - p.x0, p.x1 - x, z - p.z0, p.z1 - z)
        const w = smoothstep(0, 2.2, edgeDist)
        if (w > 0.001) {
          const algae = smoothstep(
            0.56,
            0.74,
            fbm2D(x * 0.055, z * 0.055, { octaves: 3, seed: WORLD.seed + 23 }),
          )
          blend(PADDY_C, PADDY_MUD, ALGAE, algae * 0.85)
          scaleRgb(
            PADDY_C,
            0.9 + 0.2 * fbm2D(x * 0.16, z * 0.16, { octaves: 2, seed: WORLD.seed + 27 }),
          )
          // 水の流れの筋（x方向にelongated ノイズ、実写化）
          const streak = smoothstep(0.45, 0.75, fbm2D(x * 0.5, z * 0.07, { octaves: 2, seed: WORLD.seed + 91 }))
          scaleRgb(PADDY_C, 1 - 0.1 * streak)
          // 田の縁（土手）: 濡れ泥の暗く湿った帯
          const wetEdge = 1 - smoothstep(0.0, 1.1, edgeDist)
          if (wetEdge > 0.001) {
            blend(PADDY_C, PADDY_C, WET_MUD, wetEdge * 0.4)
            scaleRgb(PADDY_C, 1 - 0.2 * wetEdge)
          }
          blend(out, out, PADDY_C, w)
        }
        break
      }
    }
    // 川コリドー（d 24..30 で高地の色へフェード）
    if (d < RIVER_ZONE_D) {
      paintRiver(x, z, d, RIVER_C)
      blend(out, out, RIVER_C, 1 - smoothstep(BANK_GRASS_D, RIVER_ZONE_D, d))
      // 水際の濡れ泥（水面直上〜+0.8m の湿った帯。接地面の汚し）
      const waterY = getRiverWaterLevel(z)
      const wet = 1 - smoothstep(waterY + 0.1, waterY + 0.8, y)
      if (wet > 0.001) {
        blend(out, out, WET_MUD, wet * 0.5)
        scaleRgb(out, 1 - 0.1 * wet)
      }
    }
  }

  // 全体のごく弱い斑染め（単色の色あせを防止。古さのために強化）
  scaleRgb(out, 0.9 + 0.18 * fbm2D(x * 0.045, z * 0.045, { octaves: 3, seed: WORLD.seed + 5 }))

  // 全体的な古さ: 大規模斑で灰oliveトーンへ mix（彩度を落とし経年感）
  const age = 0.04 + 0.07 * fbm2D(x * 0.006 + 3.1, z * 0.006 - 5.7, { octaves: 2, seed: WORLD.seed + 131 })
  blend(out, out, AGED_TONE, age)
}
