/**
 * 村素材のプロシージャルテクスチャ（実写化）
 *
 * makeTextureSet で albedo/normal/roughness の TextureSet を生成する。
 * albedo はほぼ白の基調（material.color 乗算済み）で、色相は PALETTE
 * 由来・テクスチャはディテールとバリエーションを与える。
 *
 * 軸設計（worldUV の支配軸投影に合わせる）:
 * - 水平面/roof 斜面は (x,z) 投影 → v=z。茅/瓦の房・段は v 変化 =
 *   水平方向のラインになり屋根の勾配方向と整合する。
 * - 壁面（±z フロント）は (x,y) 投影 → v=y。木目は縦ストライプになる。
 *
 * すべてシード付き（WORLD.seed 由来）。Math.random・外部アセット不使用。
 * コンポーネント側の useMemo で 1 回だけ生成し、アンマウント時 dispose()。
 */
import { WORLD } from '../../constants'
import { hash2D } from '../../terrain/noise'
import { makeTextureSet, type TextureSet } from '../../utils/textures'
import type { MatKey } from './types'

const S = WORLD.seed

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function createVillageTextures(): Record<Exclude<MatKey, 'glass'>, TextureSet> {
  // 漆喰壁:  broader mottle + fine grain + うっすら汚し
  const plaster = makeTextureSet({
    seed: S + 101,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const t = n.fbm(u, v, 4, 4)
      const fine = n.hash(u, v, 96)
      const stain = sstep(0.3, 0.5, t)
      const base = 224 * (0.9 + 0.12 * t) * (0.97 + 0.03 * fine) * (1 - 0.05 * stain)
      return {
        color: [base, base * 0.99, base * 0.96],
        height: 0.3 + 0.4 * t + 0.2 * fine,
        rough: 0.9 + 0.09 * (1 - stain),
      }
    },
  })

  // 木（公柱・貫・縁側）: 縦木目（v 方向ストライプ）+ モットル
  const wood = makeTextureSet({
    seed: S + 102,
    normalStrength: 1.3,
    shade: (u, v, n) => {
      const grain = 0.5 + 0.5 * Math.sin(v * Math.PI * 80 + n.fbm(u, v, 3, 3) * 9)
      const mottle = n.fbm(u, v, 6, 3)
      const fine = n.hash(u, v, 64)
      const base = 206 * (0.86 + 0.16 * grain) * (0.95 + 0.05 * mottle) * (0.97 + 0.03 * fine)
      return {
        color: [base, base * 0.97, base * 0.93],
        height: 0.25 + 0.55 * grain + 0.1 * fine,
        rough: 0.86 + 0.12 * (1 - grain),
      }
    },
  })

  // -dark 木: 風化した黒木（グレー化patch + 荒い木目）
  const woodDark = makeTextureSet({
    seed: S + 103,
    normalStrength: 1.3,
    shade: (u, v, n) => {
      const grain = 0.5 + 0.5 * Math.sin(v * Math.PI * 72 + n.fbm(u, v, 4, 3) * 10)
      const weath = n.fbm(u, v, 2, 3)
      const fine = n.hash(u, v, 80)
      const gray = sstep(0.55, 0.3, weath)
      const base = 188 * (0.85 + 0.17 * grain) * (0.96 + 0.04 * fine) * (1 - 0.14 * gray)
      return {
        color: [base, base * (0.97 - 0.04 * gray), base * (0.93 - 0.07 * gray)],
        height: 0.25 + 0.5 * grain + 0.15 * gray,
        rough: 0.88 + 0.1 * gray,
      }
    },
  })

  // 瓦: 段（v 方向の溝）+ 丸瓦の隆起（u 方向）+ セルごとの色ズレ
  const tile = makeTextureSet({
    seed: S + 104,
    normalStrength: 2.2,
    shade: (u, v, n) => {
      const rowT = v * 8
      const row = Math.floor(rowT)
      const within = rowT - row
      const groove = sstep(0.0, 0.14, Math.min(within, 1 - within))
      const cellR = hash2D(row * 31 + 7, 5, S + 11)
      const cov = Math.abs(Math.sin(u * Math.PI * 9))
      const speck = n.hash(u, v, 128)
      const base = 202 * (0.88 + 0.18 * cellR) * (0.8 + 0.2 * groove) * (0.96 + 0.04 * speck)
      return {
        color: [base * 0.98, base, base * 1.05],
        height: 0.2 + 0.5 * groove + 0.22 * cov + 0.04 * speck,
        rough: 0.62 + 0.25 * (1 - groove),
      }
    },
  })

  // 茅葺: u 方向の房ストライプ（v バンド）+ 束ねのモットル
  const thatch = makeTextureSet({
    seed: S + 105,
    normalStrength: 2.0,
    shade: (u, v, n) => {
      const strand = n.hash(0.5, v, 48)
      const clump = n.fbm(u, v, 5, 3)
      const fine = n.hash(u, v, 96)
      const base = 210 * (0.8 + 0.2 * strand) * (0.86 + 0.18 * clump) * (0.95 + 0.05 * fine)
      return {
        color: [base, base * 0.95, base * 0.85],
        height: 0.15 + 0.5 * strand + 0.25 * clump,
        rough: 0.94 + 0.06 * strand,
      }
    },
  })

  // わら俵: 茅より細い房 + 金色調
  const straw = makeTextureSet({
    seed: S + 106,
    normalStrength: 1.6,
    shade: (u, v, n) => {
      const strand = n.hash(0.5, v, 72)
      const along = n.fbm(u, v, 8, 2)
      const base = 216 * (0.82 + 0.2 * strand) * (0.92 + 0.1 * along)
      return {
        color: [base, base * 0.96, base * 0.86],
        height: 0.2 + 0.5 * strand + 0.15 * along,
        rough: 0.96 + 0.04 * strand,
      }
    },
  })

  // 石: 5x5 の石ブロックのトーン差 + 花崗岩 speckle
  const stone = makeTextureSet({
    seed: S + 107,
    normalStrength: 1.7,
    shade: (u, v, n) => {
      const cellR = hash2D(Math.floor(u * 5), Math.floor(v * 5), S + 13)
      const fine = n.fbm(u, v, 8, 3)
      const speck = n.hash(u, v, 110)
      const base = 204 * (0.84 + 0.24 * cellR) * (0.9 + 0.1 * fine) * (0.96 + 0.04 * speck)
      return {
        color: [base, base * 0.99, base * 0.95],
        height: 0.25 + 0.35 * fine + 0.3 * speck,
        rough: 0.9 + 0.08 * fine,
      }
    },
  })

  // コンクリート:  stain patch + 細孔
  const concrete = makeTextureSet({
    seed: S + 108,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const stain = n.fbm(u, v, 3, 4)
      const pores = n.hash(u, v, 120)
      const patch = n.fbm((u + 0.31) % 1, (v + 0.17) % 1, 6, 3)
      const dark = sstep(0.34, 0.28, stain)
      const base = 214 * (0.9 + 0.12 * stain) * (0.96 + 0.04 * pores) * (1 - 0.07 * dark)
      return {
        color: [base * (1 - 0.02 * dark), base, base],
        height: 0.3 + 0.3 * stain + 0.12 * pores,
        rough: 0.88 + 0.1 * patch,
      }
    },
  })

  // 竹: 縦の節間カラー差 + fine striation + 節の暗帯
  const bamboo = makeTextureSet({
    seed: S + 109,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const culm = hash2D(Math.floor(u * 8), 3, S + 17)
      const stri = n.hash(u, 0.5, 90)
      const nodeT = v * 4
      const frac = nodeT - Math.floor(nodeT)
      const node = sstep(0.07, 0.0, Math.min(frac, 1 - frac))
      const base = 208 * (0.86 + 0.18 * culm) * (0.94 + 0.06 * stri) * (1 - 0.18 * node)
      return {
        color: [base * 0.98, base, base * 0.9],
        height: 0.3 * culm + 0.15 * stri + 0.2 * (1 - node),
        rough: 0.72 + 0.16 * culm,
      }
    },
  })

  return { stone, wood, woodDark, plaster, tile, thatch, straw, bamboo, concrete }
}
