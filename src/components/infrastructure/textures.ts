/**
 * インフラ素材のプロシージャルテクスチャ（実写化）
 *
 * 橋・カーブパイプ・橋台stone・道路表面・電柱・絶縁体の albedo/normal/roughness セット。
 * albedo はほぼ白基調（material.color 乗算）。シードは WORLD.seed 由来、
 * Math.random・外部アセット不使用。錆・苔は控えめな汚し（古さの表現）。
 * モジュールレベルで 1 回だけ生成し、MAT と同様に破棄しない（アプリ生存中共有）。
 *
 * 品質ティア（plan W7/Q3-C）: size は QUALITY.texScale 乗数（low=0.5 → 128²）、
 * aniso は QUALITY.aniso を全マップに設定。normalMap の載せ外しは
 * materials.ts 側（QUALITY.normalMapOn）。
 */
import { WORLD } from '../../constants'
import { QUALITY } from '../../quality'
import { makeTextureSet, type TextureSet } from '../../utils/textures'

const S = WORLD.seed
/** makeTextureSet の size（mount-frozen: QUALITY.texScale） */
const TEX_SIZE = Math.max(64, Math.round(256 * QUALITY.texScale))

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface InfraTextures {
  concrete: TextureSet
  road: TextureSet
  stone: TextureSet
  pole: TextureSet
  insulator: TextureSet
}

export function createInfraTextures(): InfraTextures {
  // 橋コンクリート: 打継ぎの汚し + 細孔 + 大域的な stain + 錆 streak + 苔斑
  const concrete = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 201,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const stain = n.fbm(u, v, 3, 4)
      const pores = n.hash(u, v, 120)
      const drip = sstep(0.62, 0.75, n.fbm((u * 3) % 1, v, 24, 2))
      const dark = sstep(0.34, 0.28, stain)
      // 錆: 金物・打継ぎ由来の縦の筋（列ハッシュ + 縦方向の fbm で かすかに）
      const rustStreak = sstep(0.8, 0.9, n.hash(u, 0.01, 36)) * sstep(0.35, 0.75, n.fbm(u, v, 5, 3))
      // 苔: 水辺のコンクリートに付く緑斑（全体に薄く散らして近似）
      const moss = sstep(0.6, 0.75, n.fbm((u + 0.7) % 1, (v + 0.2) % 1, 5, 3)) * sstep(0.45, 0.6, n.noise(u, v, 14))
      const base =
        214 *
        (0.9 + 0.12 * stain) *
        (0.96 + 0.04 * pores) *
        (1 - 0.08 * dark) *
        (1 - 0.05 * drip) *
        (1 - 0.06 * rustStreak) *
        (1 - 0.05 * moss)
      return {
        color: [
          base * (1 + 0.1 * rustStreak - 0.02 * moss),
          base * (1 - 0.03 * rustStreak + 0.02 * moss),
          base * (1 - 0.16 * rustStreak - 0.08 * moss),
        ],
        height: 0.3 + 0.3 * stain + 0.12 * pores + 0.1 * rustStreak,
        rough: 0.88 + 0.1 * stain + 0.02 * rustStreak + 0.02 * moss,
      }
    },
  })

  // 道路表面（砂利）: 砂利粒 + 中規模 pebble + 粉塵
  const road = makeTextureSet({
    size: TEX_SIZE,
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

  // 橋台・翼壁の石: ブロックトーン + 花崗岩 speckle + 水污渍 + 苔斑
  const stone = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 203,
    normalStrength: 1.8,
    shade: (u, v, n) => {
      const cellR = n.noise(u, v, 5)
      const fine = n.fbm(u, v, 8, 3)
      const speck = n.hash(u, v, 110)
      const wet = sstep(0.68, 0.8, n.fbm(u, (v + 0.4) % 1, 3, 3))
      // 苔: 橋台まわり（水辺）の緑斑
      const moss = sstep(0.58, 0.72, n.fbm((u + 0.3) % 1, (v + 0.6) % 1, 6, 3)) * sstep(0.4, 0.55, n.noise((u + 0.5) % 1, v, 16))
      const base =
        204 *
        (0.84 + 0.24 * cellR) *
        (0.9 + 0.1 * fine) *
        (0.96 + 0.04 * speck) *
        (1 - 0.1 * wet) *
        (1 - 0.05 * moss)
      return {
        color: [
          base * (1 - 0.03 * wet - 0.06 * moss),
          base * (1 - 0.02 * wet + 0.03 * moss),
          base * (1 - 0.06 * wet - 0.1 * moss),
        ],
        height: 0.25 + 0.35 * fine + 0.3 * speck + 0.12 * moss,
        rough: 0.9 + 0.08 * fine - 0.15 * wet + 0.06 * moss,
      }
    },
  })

  // 電柱・腕金: 縦の風化 streak + かすかな錆（instanceColor の混凝土/木 区別は維持、
  // albedo はほぼ白基調なので乗算で色分けが壊れない）
  const pole = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 204,
    normalStrength: 1.2,
    shade: (u, v, n) => {
      const grain = n.fbm(u, v, 6, 3)
      const streak = sstep(0.55, 0.85, n.hash(u, 0.01, 20)) * sstep(0.3, 0.7, n.fbm((u + 0.2) % 1, v, 4, 3))
      const speck = sstep(0.88, 0.97, n.hash(u, v, 80))
      const base = 216 * (0.9 + 0.1 * grain) * (1 - 0.1 * streak) * (1 - 0.12 * speck)
      return {
        color: [
          base * (1 + 0.06 * streak + 0.14 * speck),
          base * (1 - 0.02 * streak),
          base * (1 - 0.1 * streak - 0.2 * speck),
        ],
        height: 0.35 + 0.25 * grain + 0.15 * streak,
        rough: 0.9 + 0.1 * grain,
      }
    },
  })

  // 絶縁体: 磁器表面の僅かな汚れと錆じみ（小さい部品なので極めて控えめ）
  const insulator = makeTextureSet({
    size: TEX_SIZE,
    seed: S + 205,
    normalStrength: 1.0,
    shade: (u, v, n) => {
      const grime = n.fbm(u, v, 5, 3)
      const rust = sstep(0.82, 0.94, n.hash(u, v, 60)) * sstep(0.5, 0.8, grime)
      const base = 218 * (0.93 + 0.07 * grime) * (1 - 0.1 * rust)
      return {
        color: [base * (1 + 0.12 * rust), base * (1 - 0.02 * rust), base * (1 - 0.18 * rust)],
        height: 0.4 + 0.2 * grime + 0.2 * rust,
        rough: 0.82 + 0.18 * rust,
      }
    },
  })

  const out: InfraTextures = { concrete, road, stone, pole, insulator }
  for (const set of Object.values(out)) {
    set.map.anisotropy = QUALITY.aniso
    set.normalMap.anisotropy = QUALITY.aniso
    set.roughnessMap.anisotropy = QUALITY.aniso
  }
  return out
}
