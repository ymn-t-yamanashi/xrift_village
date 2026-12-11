/**
 * 村の汚し（weathering）
 *
 * merge 済み（ワールド空間・非インデックス）のジオメトリに、
 * マテリアルごとの経年汚しを頂点色として適用する。
 * 白基質 (1,1,1) × 乗数 から出発し、苔・錆・汚れ・灰化への mix のみを生成する。
 * 材质本来の PALETTE color は material 側で乗算されるため、ここは乗算しない。
 *
 * 方針は控えめ：乗数 0.82〜1.0、苔ブリンド ≤0.25、錆ブリンド ≤0.2。
 * すべて決定論的（シードは WORLD.seed 由来、Math.random 禁止）。
 */

import * as THREE from 'three'
import { getTerrainHeight } from '../../terrain/heightfield'
import { clamp, mix, sfbm2D, smoothstep, valueNoise2D } from '../../terrain/noise'
import { WORLD } from '../../constants'
import type { MatKey } from './types'

// ブリンド先の色（白基質へ mix する）
const MOSS_R = 0.34 // 苔（broadleaf 寄りだが暗め）
const MOSS_G = 0.44
const MOSS_B = 0.26
const RUST_R = 0.52 // 錆（橙茶）
const RUST_G = 0.34
const RUST_B = 0.2
const GRIME_R = 0.42 // 汚れ（褐灰）
const GRIME_G = 0.38
const GRIME_B = 0.32
const ASH_R = 0.6 // 灰化（木風化の低彩度グレー）
const ASH_G = 0.58
const ASH_B = 0.55

/** 材质名から WORLD.seed 由来の別シードを生成する（決定論的） */
function materialSeed(key: MatKey): number {
  let h = 0
  for (let i = 0; i < key.length; i++) {
    h = (Math.imul(h, 131) + key.charCodeAt(i)) | 0
  }
  return (WORLD.seed ^ Math.imul(h, 2654435761)) | 0
}

/**
 * merge 済みジオメトリに頂点色（汚し）を適用する（in-place）。
 * geo には position / normal / uv 属性があり、非インデックス、ワールド空間。
 * 'color' 属性（Float32BufferAttribute, itemSize=3, 値域[0,1]）を追加/上書きする。
 * glass の場合は何もしない（頂点色を追加しない）。
 */
export function applyWeathering(geo: THREE.BufferGeometry, key: MatKey): void {
  if (key === 'glass') return

  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute
  const nrmAttr = geo.getAttribute('normal') as THREE.BufferAttribute
  if (!posAttr || !nrmAttr) return

  const n = posAttr.count
  const pos = posAttr.array
  const nrm = nrmAttr.array
  const color = new Float32Array(n * 3)
  const seed = materialSeed(key)

  for (let i = 0; i < n; i++) {
    const i3 = i * 3
    const x = pos[i3]
    const y = pos[i3 + 1]
    const z = pos[i3 + 2]
    const ny = nrm[i3 + 1]
    const ground = getTerrainHeight(x, z)
    const h = y - ground // 地上高さ

    let mult = 1 // 白乗数
    let grime = 0 // 汚れへの mix 量
    let moss = 0 // 苔への mix 量
    let rust = 0 // 錆への mix 量
    let ash = 0 // 灰化（木）への mix 量

    switch (key) {
      case 'plaster': {
        // 漆喰壁：下端（h が小さい）ほど汚れで暗く＋うっすら黄褐。上Facingの低所のみ苔。
        const dirt = smoothstep(1.2, 0.0, h) * valueNoise2D(x * 1.2 + z * 0.5, y * 1.2, seed)
        mult = mix(1.0, 0.86, dirt)
        grime = dirt * 0.3
        moss = clamp(
          smoothstep(0.5, 0.75, ny) *
            smoothstep(0.8, 0.2, h) *
            valueNoise2D(x * 0.8, z * 0.8, seed ^ 0x51ab) *
            0.9,
          0,
          0.25,
        )
        break
      }
      case 'stone': {
        // 石垣：上Facing（ny>0.4）＋低所（h<0.9）＋ノイズ斑で苔。汚れは弱め。
        const patch = valueNoise2D(x * 1.4 + y * 0.6, z * 1.4, seed)
        moss = clamp(smoothstep(0.4, 0.6, ny) * smoothstep(0.9, 0.3, h) * patch * 0.9, 0, 0.22)
        const dirt = smoothstep(1.8, 0.0, h) * valueNoise2D(x * 0.6, z * 0.6, seed ^ 0x2f1d)
        mult = mix(1.0, 0.92, dirt * 0.5)
        grime = dirt * 0.18
        break
      }
      case 'tile': {
        // 瓦屋根：瓦の溝（ノイズで代用）への汚れ蓄積＋軒元寄りの若干の苔。錆はほぼなし。
        const groove = valueNoise2D((x + z) * 1.9, y * 0.7, seed)
        const dirt = smoothstep(0.62, 0.2, groove) * 0.6
        mult = mix(1.0, 0.9, dirt)
        grime = dirt * 0.35
        moss = clamp(
          smoothstep(0.55, 0.8, ny) *
            smoothstep(4.2, 2.4, h) *
            valueNoise2D(x * 0.7, z * 0.7, seed ^ 0x77c1) *
            0.5,
          0,
          0.16,
        )
        break
      }
      case 'thatch': {
        // 茅葺：房方向に引きのばした汚れモットル。苔は軒元（下）のみごく一部。
        const tuft = valueNoise2D(x * 0.9, (y + z) * 1.7, seed)
        const dirt = smoothstep(0.66, 0.24, tuft) * 0.65
        mult = mix(1.0, 0.88, dirt)
        grime = dirt * 0.4
        moss = clamp(smoothstep(4.0, 2.6, h) * valueNoise2D(x * 0.5, z * 0.5, seed ^ 0x33a7) * 0.4, 0, 0.12)
        break
      }
      case 'wood': {
        // 木：風化＝灰化（彩度を落としたグレーへ）。露出（上Facing）ほど強く、ノイズ斑でむらを出す。
        const patch = valueNoise2D(x * 1.6 + y * 0.5, z * 1.6, seed)
        const gray = clamp(patch * mix(0.45, 1.0, smoothstep(0.15, 0.55, ny)), 0, 1)
        mult = mix(1.0, 0.85, gray)
        ash = gray * 0.3
        break
      }
      case 'woodDark': {
        // 黒木：wood より強い灰化＋縦に引きのばした髭汚れ。
        const patch = valueNoise2D(x * 1.7 + y * 0.5, z * 1.7, seed)
        const gray = clamp(patch * mix(0.55, 1.0, smoothstep(0.15, 0.55, ny)), 0, 1)
        mult = mix(1.0, 0.82, gray)
        ash = gray * 0.4
        grime = smoothstep(0.6, 0.22, valueNoise2D(x * 2.2, y * 0.22, seed ^ 0x1be5)) * 0.35
        break
      }
      case 'concrete': {
        // コンクリート：上から垂れた錆 streak（sfbm を縦に引きのばし断続的）＋低所の苔斑。
        const s = sfbm2D(x * 1.2, y * 0.15, { octaves: 3, seed })
        rust = clamp(smoothstep(0.2, 0.6, s), 0, 0.18)
        moss = clamp(
          smoothstep(0.25, 0.6, ny) *
            smoothstep(1.1, 0.2, h) *
            valueNoise2D(x * 0.8, z * 0.8, seed ^ 0x64f3) *
            0.8,
          0,
          0.2,
        )
        const dirt = valueNoise2D(x * 0.5, z * 0.5, seed ^ 0x0a97)
        mult = mix(1.0, 0.9, dirt * 0.5)
        grime = dirt * 0.12
        break
      }
      case 'straw':
      case 'bamboo': {
        // わら俵・竹：軽い汚れモットルのみ。苔・錆はほぼなし。
        const dirt = smoothstep(0.62, 0.25, valueNoise2D(x * 1.5 + z * 0.7, y * 1.5, seed))
        mult = mix(1.0, 0.9, dirt * 0.7)
        grime = dirt * 0.22
        break
      }
      default:
        break
    }

    // 接地面汚し（全材质共通）: 基部へ跳ね上がる汚れ + 湿った苔
    const splash =
      smoothstep(0.55, 0.02, h) *
      (0.4 + 0.6 * valueNoise2D(x * 1.7 + z * 0.9, y * 2.1, seed ^ 0x5a17))
    if (splash > 0.001) {
      grime = clamp(grime + splash * 0.3, 0, 0.42)
      mult *= 1 - splash * 0.1
      if (key === 'stone' || key === 'concrete' || key === 'wood' || key === 'woodDark') {
        moss = clamp(
          moss +
            smoothstep(0.35, 0.0, h) *
              valueNoise2D(x * 0.9, z * 0.9, seed ^ 0x77aa) *
              0.14,
          0,
          0.25,
        )
      }
    }

    // 白基質 × mult から出発し、汚れ → 灰化 → 苔 → 錆 の順で mix する
    let r = mult
    let g = mult
    let b = mult
    if (grime > 0) {
      r = mix(r, GRIME_R, grime)
      g = mix(g, GRIME_G, grime)
      b = mix(b, GRIME_B, grime)
    }
    if (ash > 0) {
      r = mix(r, ASH_R, ash)
      g = mix(g, ASH_G, ash)
      b = mix(b, ASH_B, ash)
    }
    if (moss > 0) {
      r = mix(r, MOSS_R, moss)
      g = mix(g, MOSS_G, moss)
      b = mix(b, MOSS_B, moss)
    }
    if (rust > 0) {
      r = mix(r, RUST_R, rust)
      g = mix(g, RUST_G, rust)
      b = mix(b, RUST_B, rust)
    }
    // 全体的な古さ: 僅かに灰化（全材质の彩度を落とし経年感）
    r = mix(r, ASH_R, 0.05)
    g = mix(g, ASH_G, 0.05)
    b = mix(b, ASH_B, 0.05)

    color[i3] = clamp(r, 0, 1)
    color[i3 + 1] = clamp(g, 0, 1)
    color[i3 + 2] = clamp(b, 0, 1)
  }

  geo.setAttribute('color', new THREE.Float32BufferAttribute(color, 3))
}
