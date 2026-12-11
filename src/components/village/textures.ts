/**
 * 村素材のプロシージャルテクスチャ（実写化＋古さ）
 *
 * makeTextureSet で albedo/normal/roughness の TextureSet を生成する。
 * albedo はほぼ白の基調（material.color 乗算済み）で、色相は PALETTE
 * 由来・テクスチャはディテールとバリエーションを与える。
 *
 * 古さの表現（テクスチャレベル、すべてノイズ由来・シード付き）:
 * - 漆喰壁: large stain（煤・雨 Dirt）＋縦の雨 streak＋細裂け＋はがれ
 *   （下地の土壁が露出）＋全体的な灰化
 * - 木: 銀白色風化 patch＋縦の暗 streak＋木目の裂痕（check）＋汚れの
 *    stacking＋全体に暗く
 * - 瓦: 瓦ごとの色ズレ（替え瓦・風化差）＋溝の苔＋地衣＋煤＋かけら
 *   （陶器の素地が露出）
 * - 茅葺: 苔・藻＋銀白色風化＋雨 Dirt＋腐れ patch
 * - 石: 継ぎ目の苔＋地衣＋濡れた暗 patch
 * - コンクリート: 亀裂＋stain＋苔＋雨 streak
 *
 * 軸設計（worldUV の支配軸投影に合わせる）:
 * - 水平面/roof 斜面は (x,z) 投影 → v=z。茅/瓦の房・段は v 変化 =
 *   水平方向のラインになり屋根の勾配方向と整合する。
 * - 壁面（±z フロント）は (x,y) 投影 → v=y。雨 streak は v 方向（壁の
 *   縦＝重力方向）に走り、木目は縦ストライプになる。
 *
 * すべてシード付き（WORLD.seed 由来）。Math.random・外部アセット不使用。
 * コンポーネント側の useMemo で 1 回だけ生成し、アンマウント時 dispose()。
 *
 * 品質ティア（plan W7/Q3-C）: size は QUALITY.texScale 乗数（low=0.5 → 128²）、
 * aniso は QUALITY.aniso を全マップに設定（three が GPU max に clamp）。
 * normalMap のマテリアル載せ外しは Village.tsx 側（QUALITY.normalMapOn）。
 */
import { WORLD } from '../../constants'
import { QUALITY } from '../../quality'
import { hash2D } from '../../terrain/noise'
import { makeTextureSet, type TextureSet } from '../../utils/textures'
import type { MatKey } from './types'

const S = WORLD.seed
/** makeTextureSet の size（mount-frozen: QUALITY.texScale） */
const TEX_SIZE = Math.max(64, Math.round(256 * QUALITY.texScale))

/** 全マップへ aniso を設定（アップロード時に GPU max へ clamp される） */
function applyAniso(sets: readonly TextureSet[]): void {
  for (const set of sets) {
    set.map.anisotropy = QUALITY.aniso
    set.normalMap.anisotropy = QUALITY.aniso
    set.roughnessMap.anisotropy = QUALITY.aniso
  }
}

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
const wrapInt = (i: number, p: number) => ((i % p) + p) % p

/** u/v とも独立周期（整数 ≥1）のシームレス・バリューノイズ */
function vnoise(u: number, v: number, fu: number, fv: number, seed: number): number {
  const x = u * fu
  const y = v * fv
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const x0 = wrapInt(ix, fu)
  const x1 = wrapInt(ix + 1, fu)
  const y0 = wrapInt(iy, fv)
  const y1 = wrapInt(iy + 1, fv)
  const a = hash2D(x0, y0, seed)
  const b = hash2D(x1, y0, seed)
  const c = hash2D(x0, y1, seed)
  const d = hash2D(x1, y1, seed)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

/** 縦の雨 streak（u 方向に細い列 × v 方向に連続 → 壁を伝う筋） */
function rainStreak(u: number, v: number, seed: number): number {
  return vnoise(u, v, 24, 3, seed) * 0.62 + vnoise(u + 0.37, v + 0.11, 52, 6, seed + 17) * 0.38
}

/** ノイズが 0.48 を横切る細い暗い裂け線（height も沈める） */
const crackMask = (f: number, w: number): number => 1 - sstep(0, w, Math.abs(f - 0.48))

export function createVillageTextures(): Record<Exclude<MatKey, 'glass'>, TextureSet> {
  // 漆喰壁: 古家（stain・雨 streak・細裂け・はがれ露出・灰化）
  const plaster = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 101,
    normalStrength: 1.2,
    shade: (u, v, n) => {
      const t = n.fbm(u, v, 4, 4)
      const fine = n.hash(u, v, 96)
      // 煤・ Dirt の large stain
      const stain = sstep(0.34, 0.62, n.fbm(u + 0.21, v + 0.53, 3, 3))
      // 縦の雨 streak（軒下などからの伝い水）
      const streakDark = sstep(0.62, 0.3, rainStreak(u, v, S + 211)) * 0.55
      // 細裂け
      const crack = crackMask(n.fbm(u + 0.77, v + 0.31, 6, 3), 0.022)
      // はがれ（下地の土壁露出 + 縁の暗い縁）
      const pf = n.fbm(u + 0.13, v + 0.89, 4, 2)
      const peel = sstep(0.68, 0.76, pf)
      const peelEdge = sstep(0.62, 0.68, pf) * (1 - peel)
      let r = 224 * (0.9 + 0.12 * t) * (0.97 + 0.03 * fine)
      let g = r * 0.99
      let b = r * 0.96
      r *= 1 - 0.16 * stain
      g *= 1 - 0.15 * stain
      b *= 1 - 0.17 * stain
      const sd = 1 - 0.2 * streakDark
      r *= sd
      g *= sd
      b *= sd * 1.02
      const cd = 1 - 0.42 * crack
      r *= cd
      g *= cd
      b *= cd
      // はがれ部: 土壁（暗い茶灰）
      r += (152 - r) * peel
      g += (140 - g) * peel
      b += (120 - b) * peel
      r *= 1 - 0.2 * peelEdge
      g *= 1 - 0.2 * peelEdge
      b *= 1 - 0.2 * peelEdge
      // 全体的な灰化
      r *= 0.94
      g *= 0.93
      b *= 0.92
      return {
        color: [r, g, b],
        height: 0.3 + 0.4 * t + 0.2 * fine - 0.4 * crack - 0.18 * peel + 0.1 * peelEdge,
        rough: Math.min(1, 0.88 + 0.09 * (1 - stain) + 0.07 * peel + 0.04 * crack),
      }
    },
  })

  // 木（公柱・貫・縁側）: 古木（銀白色風化・縦 streak・木目 check・汚れ）
  const wood = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 102,
    normalStrength: 1.5,
    shade: (u, v, n) => {
      const grain = 0.5 + 0.5 * Math.sin(v * Math.PI * 80 + n.fbm(u, v, 3, 3) * 9)
      const mottle = n.fbm(u, v, 6, 3)
      const fine = n.hash(u, v, 64)
      // 銀白色風化 patch
      const gray = sstep(0.58, 0.34, n.fbm(u + 0.43, v + 0.27, 3, 2))
      // 縦の暗 streak
      const streakDark = sstep(0.66, 0.34, rainStreak(u + 0.61, v + 0.19, S + 213))
      // 木目の裂痕（v 方向に伸びる細い線）
      const chk = crackMask(vnoise(u, v, 34, 2, S + 214), 0.05)
      // 汚れの stacking
      const grime = sstep(0.55, 0.85, n.fbm(u + 0.59, v + 0.41, 5, 3))
      const base = 206 * (0.86 + 0.16 * grain) * (0.95 + 0.05 * mottle) * (0.97 + 0.03 * fine)
      let r = base
      let g = base * 0.97
      let b = base * 0.93
      r += (172 - r) * gray * 0.6
      g += (171 - g) * gray * 0.6
      b += (166 - b) * gray * 0.6
      const sd = 1 - 0.24 * streakDark
      r *= sd
      g *= sd
      b *= sd
      r *= 1 - 0.26 * grime
      g *= 1 - 0.3 * grime
      b *= 1 - 0.33 * grime
      const cd = 1 - 0.4 * chk
      r *= cd
      g *= cd
      b *= cd
      r *= 0.95
      g *= 0.94
      b *= 0.92
      return {
        color: [r, g, b],
        height: 0.25 + 0.55 * grain + 0.1 * fine - 0.35 * chk - 0.12 * streakDark,
        rough: 0.86 + 0.12 * (1 - grain) + 0.04 * gray + 0.03 * grime,
      }
    },
  })

  // -dark 木: 古く黒ずんだ木（灰化 patch + streak + check + 汚れ）
  const woodDark = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 103,
    normalStrength: 1.5,
    shade: (u, v, n) => {
      const grain = 0.5 + 0.5 * Math.sin(v * Math.PI * 72 + n.fbm(u, v, 4, 3) * 10)
      const weath = n.fbm(u, v, 2, 3)
      const fine = n.hash(u, v, 80)
      const gray = sstep(0.55, 0.3, weath)
      const streakDark = sstep(0.64, 0.32, rainStreak(u + 0.17, v + 0.71, S + 215))
      const chk = crackMask(vnoise(u, v, 28, 2, S + 216), 0.05)
      const grime = sstep(0.5, 0.82, n.fbm(u + 0.59, v + 0.41, 5, 3))
      const base = 188 * (0.85 + 0.17 * grain) * (0.96 + 0.04 * fine) * (1 - 0.14 * gray)
      let r = base
      let g = base * (0.97 - 0.04 * gray)
      let b = base * (0.93 - 0.07 * gray)
      const sd = 1 - 0.22 * streakDark
      r *= sd
      g *= sd
      b *= sd
      r *= 1 - 0.26 * grime
      g *= 1 - 0.3 * grime
      b *= 1 - 0.33 * grime
      const cd = 1 - 0.35 * chk
      r *= cd
      g *= cd
      b *= cd
      r *= 0.93
      g *= 0.92
      b *= 0.9
      return {
        color: [r, g, b],
        height: 0.25 + 0.5 * grain + 0.15 * gray - 0.3 * chk - 0.1 * streakDark,
        rough: 0.88 + 0.1 * gray + 0.04 * grime,
      }
    },
  })

  // 瓦: 段 + 丸瓦の隆起 + 古瓦（替え瓦の色ズレ・溝の苔・地衣・煤・かけら）
  const tile = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 104,
    normalStrength: 2.4,
    shade: (u, v, n) => {
      const rowT = v * 8
      const row = Math.floor(rowT)
      const within = rowT - row
      const groove = sstep(0.0, 0.14, Math.min(within, 1 - within))
      const cellR = hash2D(row * 31 + 7, 5, S + 11)
      const cov = Math.abs(Math.sin(u * Math.PI * 9))
      const speck = n.hash(u, v, 128)
      // 瓦ごとのトーン（替え瓦・風化度の差）
      const tileTone = hash2D(row * 9 + Math.floor(u * 9), 41, S + 19)
      // 溝の苔（へこみに溜まる）
      const moss = sstep(0.5, 0.15, groove) * sstep(0.35, 0.75, n.fbm(u + 0.71, v + 0.37, 6, 3))
      // 地衣（黄緑の spot）
      const lichen = sstep(0.62, 0.78, n.fbm(u + 0.29, v + 0.83, 9, 3)) * (0.4 + 0.6 * speck)
      // 煤・雨 Dirt
      const soot = sstep(0.4, 0.75, n.fbm(u + 0.53, v + 0.11, 3, 4))
      // かけら（陶器の素地が露出）
      const chip = sstep(0.8, 0.88, n.hash(u, v, 48)) * sstep(0.55, 0.3, n.fbm(u + 0.19, v + 0.67, 5, 2))
      const base = 202 * (0.78 + 0.34 * tileTone) * (0.8 + 0.2 * groove) * (0.96 + 0.04 * speck)
      let r = base * (0.9 + 0.14 * cellR)
      let g = base
      let b = base * (1.0 + 0.1 * cellR)
      r *= 1 - 0.22 * soot
      g *= 1 - 0.22 * soot
      b *= 1 - 0.2 * soot
      // 苔: 緑ずらす
      r += (96 - r) * moss * 0.8
      g += (128 - g) * moss * 0.8
      b += (72 - b) * moss * 0.8
      // 地衣
      r += (168 - r) * lichen * 0.5
      g += (170 - g) * lichen * 0.5
      b += (96 - b) * lichen * 0.5
      // かけら: 素地（テラコッタ）
      r += (178 - r) * chip * 0.85
      g += (120 - g) * chip * 0.85
      b += (92 - b) * chip * 0.85
      r *= 0.95
      g *= 0.95
      b *= 0.95
      return {
        color: [r, g, b],
        height: 0.2 + 0.5 * groove + 0.22 * cov + 0.04 * speck - 0.06 * moss + 0.1 * chip,
        rough: Math.min(1, 0.62 + 0.25 * (1 - groove) + 0.18 * moss),
      }
    },
  })

  // 茅葺: 古茅（苔・藻 + 銀白色風化 + 雨 Dirt + 腐れ patch）
  const thatch = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 105,
    normalStrength: 2.0,
    shade: (u, v, n) => {
      const strand = n.hash(0.5, v, 48)
      const clump = n.fbm(u, v, 5, 3)
      const fine = n.hash(u, v, 96)
      const moss = sstep(0.45, 0.8, n.fbm(u + 0.67, v + 0.23, 4, 3))
      const silver = sstep(0.55, 0.3, n.fbm(u + 0.31, v + 0.77, 6, 2))
      const streakDark = sstep(0.6, 0.3, rainStreak(u + 0.49, v + 0.13, S + 217))
      const rot = sstep(0.68, 0.82, n.fbm(u + 0.83, v + 0.47, 3, 3))
      const base = 210 * (0.8 + 0.2 * strand) * (0.86 + 0.18 * clump) * (0.95 + 0.05 * fine)
      let r = base
      let g = base * 0.95
      let b = base * 0.85
      r += (150 - r) * moss * 0.55
      g += (158 - g) * moss * 0.55
      b += (96 - b) * moss * 0.55
      r += (168 - r) * silver * 0.4
      g += (166 - g) * silver * 0.4
      b += (158 - b) * silver * 0.4
      const sd = 1 - 0.18 * streakDark
      r *= sd
      g *= sd
      b *= sd
      r *= 1 - 0.3 * rot
      g *= 1 - 0.32 * rot
      b *= 1 - 0.3 * rot
      r *= 0.92
      g *= 0.9
      b *= 0.86
      return {
        color: [r, g, b],
        height: 0.15 + 0.5 * strand + 0.25 * clump - 0.12 * rot,
        rough: 0.94 + 0.06 * strand,
      }
    },
  })

  // わら俵: 古わら（灰化 + 汚れ）
  const straw = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 106,
    normalStrength: 1.6,
    shade: (u, v, n) => {
      const strand = n.hash(0.5, v, 72)
      const along = n.fbm(u, v, 8, 2)
      const age = sstep(0.52, 0.3, n.fbm(u + 0.23, v + 0.61, 4, 2))
      const grime = sstep(0.62, 0.88, n.fbm(u + 0.79, v + 0.29, 5, 3))
      const base = 216 * (0.82 + 0.2 * strand) * (0.92 + 0.1 * along)
      let r = base
      let g = base * 0.96
      let b = base * 0.86
      r += (160 - r) * age * 0.4
      g += (152 - g) * age * 0.4
      b += (120 - b) * age * 0.4
      r *= 1 - 0.22 * grime
      g *= 1 - 0.24 * grime
      b *= 1 - 0.24 * grime
      r *= 0.95
      g *= 0.94
      b *= 0.9
      return {
        color: [r, g, b],
        height: 0.2 + 0.5 * strand + 0.15 * along,
        rough: 0.96 + 0.04 * strand,
      }
    },
  })

  // 石: 石垣（継ぎ目の苔 + 地衣 + 濡れた暗 patch）
  const stone = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 107,
    normalStrength: 1.9,
    shade: (u, v, n) => {
      const cu = Math.floor(u * 5)
      const cv = Math.floor(v * 5)
      const cellR = hash2D(cu, cv, S + 13)
      const fine = n.fbm(u, v, 8, 3)
      const speck = n.hash(u, v, 110)
      // 継ぎ目（セル境界）への苔
      const fu = u * 5 - cu
      const fv = v * 5 - cv
      const edge = Math.min(fu, 1 - fu, fv, 1 - fv)
      const joint = sstep(0.09, 0.02, edge)
      const moss = joint * sstep(0.3, 0.7, n.fbm(u + 0.41, v + 0.59, 7, 3))
      // 地衣 spot
      const lichen = sstep(0.66, 0.8, n.fbm(u + 0.17, v + 0.87, 10, 3)) * (0.5 + 0.5 * speck)
      // 濡れた暗 patch
      const wet = sstep(0.42, 0.72, n.fbm(u + 0.59, v + 0.13, 3, 3))
      const base = 204 * (0.84 + 0.24 * cellR) * (0.9 + 0.1 * fine) * (0.96 + 0.04 * speck)
      let r = base
      let g = base * 0.99
      let b = base * 0.95
      r *= 1 - 0.16 * wet
      g *= 1 - 0.16 * wet
      b *= 1 - 0.14 * wet
      r += (104 - r) * moss * 0.7
      g += (126 - g) * moss * 0.7
      b += (78 - b) * moss * 0.7
      r += (162 - r) * lichen * 0.45
      g += (166 - g) * lichen * 0.45
      b += (104 - b) * lichen * 0.45
      r *= 0.95
      g *= 0.95
      b *= 0.94
      return {
        color: [r, g, b],
        height: 0.25 + 0.35 * fine + 0.3 * speck - 0.14 * joint,
        rough: Math.min(1, 0.9 + 0.08 * fine + 0.05 * moss),
      }
    },
  })

  // コンクリート: 老朽化（亀裂 + stain + 苔 + 雨 streak）
  const concrete = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 108,
    normalStrength: 1.2,
    shade: (u, v, n) => {
      const stain = n.fbm(u, v, 3, 4)
      const pores = n.hash(u, v, 120)
      const patch = n.fbm((u + 0.31) % 1, (v + 0.17) % 1, 6, 3)
      const dark = sstep(0.34, 0.28, stain)
      const crack = crackMask(n.fbm(u + 0.73, v + 0.29, 5, 3), 0.02)
      const moss = sstep(0.55, 0.8, n.fbm(u + 0.37, v + 0.61, 4, 3))
      const streakDark = sstep(0.62, 0.32, rainStreak(u + 0.11, v + 0.57, S + 219))
      const base = 214 * (0.9 + 0.12 * stain) * (0.96 + 0.04 * pores) * (1 - 0.07 * dark)
      let r = base * (1 - 0.02 * dark)
      let g = base
      let b = base
      const cd = 1 - 0.45 * crack
      r *= cd
      g *= cd
      b *= cd
      const sd = 1 - 0.16 * streakDark
      r *= sd
      g *= sd
      b *= sd
      r += (110 - r) * moss * 0.5
      g += (130 - g) * moss * 0.5
      b += (82 - b) * moss * 0.5
      r *= 0.95
      g *= 0.95
      b *= 0.95
      return {
        color: [r, g, b],
        height: 0.3 + 0.3 * stain + 0.12 * pores - 0.35 * crack,
        rough: Math.min(1, 0.88 + 0.1 * patch + 0.05 * moss),
      }
    },
  })

  // 竹: 古竹（銀白色風化 patch + 全体的に暗く）
  const bamboo = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 109,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const culm = hash2D(Math.floor(u * 8), 3, S + 17)
      const stri = n.hash(u, 0.5, 90)
      const nodeT = v * 4
      const frac = nodeT - Math.floor(nodeT)
      const node = sstep(0.07, 0.0, Math.min(frac, 1 - frac))
      const gray = sstep(0.55, 0.3, n.fbm(u + 0.47, v + 0.21, 3, 2))
      const base = 208 * (0.86 + 0.18 * culm) * (0.94 + 0.06 * stri) * (1 - 0.18 * node)
      let r = base * 0.98
      let g = base
      let b = base * 0.9
      r += (166 - r) * gray * 0.45
      g += (168 - g) * gray * 0.45
      b += (160 - b) * gray * 0.45
      r *= 0.95
      g *= 0.94
      b *= 0.92
      return {
        color: [r, g, b],
        height: 0.3 * culm + 0.15 * stri + 0.2 * (1 - node),
        rough: Math.min(1, 0.72 + 0.16 * culm + 0.06 * gray),
      }
    },
  })

  const out: Record<Exclude<MatKey, 'glass'>, TextureSet> = {
    stone,
    wood,
    woodDark,
    plaster,
    tile,
    thatch,
    straw,
    bamboo,
    concrete,
  }
  applyAniso(Object.values(out))
  return out
}
