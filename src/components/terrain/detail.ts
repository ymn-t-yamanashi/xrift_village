/**
 * 地面ディテールテクスチャセット（実写化）
 *
 * 地形の頂点カラーに multiply される、ほぼ中性のディテールセット。
 * - albedo: 有機的な斑模様（多オクターブ fbm）+ 微細 speckle + 暗い草の房。
 *   平均は白附近（頂点カラーを過度に暗くしない）。僅かな暖色/寒色の振れ。
 * - height: 草の房・土の凹凸（中周波 fbm + 微細粒）→ ノーマルマップ用。
 * - rough: 0.82-1.0 の変化（土や砂利は粗く、草茂みは滑らか）。
 *
 * 1タイル = DETAIL_TILE_M メートル。Terrain.tsx が UV をワールドスケールに
 * 書き換えて使う（repeat は (1,1) のまま）。
 */
import { WORLD } from '../../constants'
import { QUALITY } from '../../quality'
import { makeTextureSet, type TextureSet } from '../../utils/textures'

/** 1タイルの広さ（メートル） */
export const DETAIL_TILE_M = 5

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)

/** smoothstep（ローカル、ノイズモジュールに依存しない） */
const ss = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/**
 * 地面ディテールセットを生成する（呼び出し側で dispose すること）。
 * Q3-B: size は QUALITY.texScale 乗数（high/mid 512² / low 256²）。
 * texScale は mount-frozen のためマウント時の 1 回生成でよい。
 * 本体 utils/textures.ts は変更しない（呼び出し側でのみ制御）。
 */
export function createGroundDetailSet(): TextureSet {
  return makeTextureSet({
    size: Math.max(128, Math.round(512 * QUALITY.texScale)),
    seed: WORLD.seed + 401,
    normalStrength: 1.6,
    shade: (u, v, n) => {
      //  largenesscale 斑（土と草の境界の大きなうねり）
      const macro = n.fbm(u, v, 3, 4)
      //  草の房・ clustered 塊
      const meso = n.fbm(u, v, 9, 4)
      //  微細な起伏
      const fine = n.fbm(u, v, 24, 2)
      //  粒状 speckle（砂・草種・小石）
      const speck = n.hash(u, v, 160)
      const speck2 = n.hash(u + 0.37, v + 0.61, 256)
      //  暗い草の房
      const tuft = ss(0.55, 0.8, n.fbm(u, v, 14, 3))

      //  ベースはほぼ白（平均 ~246/255）。頂点カラーが乗算される
      const l =
        246 +
        (macro - 0.5) * 30 +
        (meso - 0.5) * 26 +
        (fine - 0.5) * 14 +
        (speck - 0.5) * 20 +
        (speck2 - 0.5) * 10
      const warm = (macro - 0.5) * 9
      const r = l + warm - tuft * 7
      const g = l - tuft * 3
      const b = l - warm * 0.6 + tuft * 3

      //  高さ: 草の房の隆起 + 微細粒（normal map 用）
      const height = clamp01(
        0.4 + (meso - 0.5) * 0.72 + (fine - 0.5) * 0.34 + (speck - 0.5) * 0.1 - tuft * 0.14,
      )

      //  ラフネス: 草が茂る所は滑らか、素土・砂利は粗い
      const rough = clamp01(0.84 + (1 - meso) * 0.12 + (speck - 0.5) * 0.05)

      return { color: [r, g, b], height, rough }
    },
  })
}
