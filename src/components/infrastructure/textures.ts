/**
 * インフラ素材のプロシージャルテクスチャ（実写化）
 *
 * 橋・カーブパイプ・橋台stone・道路表面の albedo/normal/roughness セット。
 * albedo はほぼ白基調（material.color 乗算）。シードは WORLD.seed 由来、
 * Math.random・外部アセット不使用。モジュールレベルで 1 回だけ生成し、
 * MAT と同様に破棄しない（アプリ生存中共有）。
 */
import { WORLD } from '../../constants'
import { makeTextureSet, type TextureSet } from '../../utils/textures'

const S = WORLD.seed

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface InfraTextures {
  concrete: TextureSet
  road: TextureSet
  stone: TextureSet
}

export function createInfraTextures(): InfraTextures {
  // 橋コンクリート: 打継ぎの汚し + 細孔 + 大域的な stain
  const concrete = makeTextureSet({
    seed: S + 201,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const stain = n.fbm(u, v, 3, 4)
      const pores = n.hash(u, v, 120)
      const drip = sstep(0.62, 0.75, n.fbm((u * 3) % 1, v, 24, 2))
      const dark = sstep(0.34, 0.28, stain)
      const base = 214 * (0.9 + 0.12 * stain) * (0.96 + 0.04 * pores) * (1 - 0.08 * dark) * (1 - 0.05 * drip)
      return {
        color: [base, base * (1 - 0.01 * drip), base],
        height: 0.3 + 0.3 * stain + 0.12 * pores,
        rough: 0.88 + 0.1 * stain,
      }
    },
  })

  // 道路表面（砂利）: 砂利粒 + 中規模 pebble + 粉塵
  const road = makeTextureSet({
    seed: S + 202,
    normalStrength: 2.4,
    shade: (u, v, n) => {
      const grit = n.hash(u, v, 140)
      const pebble = n.noise(u, v, 24)
      const dust = n.fbm(u, v, 4, 3)
      const wear = sstep(0.35, 0.65, n.fbm((u + 0.5) % 1, v, 2, 2))
      const base = 208 * (0.84 + 0.18 * grit) * (0.88 + 0.16 * pebble) * (0.95 + 0.05 * dust) * (1 - 0.05 * wear)
      return {
        color: [base, base * 0.99, base * 0.96],
        height: 0.2 + 0.45 * grit + 0.25 * pebble,
        rough: 0.94 + 0.06 * grit,
      }
    },
  })

  // 橋台・翼壁の石: ブロックトーン + 花崗岩 speckle + 水污渍
  const stone = makeTextureSet({
    seed: S + 203,
    normalStrength: 1.8,
    shade: (u, v, n) => {
      const cellR = n.noise(u, v, 5)
      const fine = n.fbm(u, v, 8, 3)
      const speck = n.hash(u, v, 110)
      const wet = sstep(0.68, 0.8, n.fbm(u, (v + 0.4) % 1, 3, 3))
      const base = 204 * (0.84 + 0.24 * cellR) * (0.9 + 0.1 * fine) * (0.96 + 0.04 * speck) * (1 - 0.1 * wet)
      return {
        color: [base * (1 - 0.03 * wet), base * (1 - 0.02 * wet), base * (1 - 0.06 * wet)],
        height: 0.25 + 0.35 * fine + 0.3 * speck,
        rough: 0.9 + 0.08 * fine - 0.15 * wet,
      }
    },
  })

  return { concrete, road, stone }
}
