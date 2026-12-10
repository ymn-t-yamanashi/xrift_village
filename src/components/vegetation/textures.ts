/**
 * 植生用プロシージャルテクスチャ
 *
 * makeTextureSet（../../utils/textures）で albedo / normal / roughness の
 * テクスチャセットを生成する。すべてシード付き（WORLD.seed 由来）で
 * Math.random・外部アセットは使わない。
 *
 * - bark: スギの赤茶系樹皮。u 方向高周波 × v 方向低周波のセルノイズで
 *   縦方向の繊維ストライプ＋はがれ plate ＋亀裂を表現する。
 * - foliage: 樹冠の斑紋。頂点カラーに掛けるほぼ白〜黄緑のモットル
 *   （平均輝度高め）で、遠景でも色調が崩れない。
 *
 * 生成はコンポーネント側の useMemo で 1 回だけ行い、アンマウント時は
 * dispose() を呼ぶこと（サイズ 256、ミップマップは自動）。
 */
import * as THREE from 'three'
import { PALETTE, WORLD } from '../../constants'
import { hash2D } from '../../terrain/noise'
import { makeTextureSet, type TextureSet } from '../../utils/textures'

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

/** 縦方向に伸びた fbm（u 高周波 × v 低周波 → 縦繊維） */
function streakFbm(u: number, v: number, fu: number, fv: number, seed: number, octaves = 3): number {
  let amp = 0.5
  let sum = 0
  let norm = 0
  let fU = fu
  let fV = fv
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise(u, v, fU, fV, seed + i * 131)
    norm += amp
    amp *= 0.5
    fU *= 2
    fV *= 2
  }
  return sum / norm
}

export interface VegetationTextures {
  /** スギ幹: 縦繊維の樹皮 */
  bark: TextureSet
  /** 樹冠斑紋（頂点カラーに掛ける） */
  foliage: TextureSet
  dispose(): void
}

/** スギの樹皮・樹葉テクスチャを生成する（1回だけ呼ぶこと） */
export function createVegetationTextures(): VegetationTextures {
  const seed = WORLD.seed

  // --- bark: 赤茶系の縦繊維 ---
  const barkDark = new THREE.Color(PALETTE.houseWoodDark)
  const barkLight = new THREE.Color(PALETTE.houseWood)
  /** 古さ: 樹皮の銀白色风化（weathered silvering） */
  const barkSilver = new THREE.Color('#8a8578')
  /** 古さ: 枯れ葉（straw drying） */
  const strawDry = { r: 172, g: 156, b: 104 }
  const barkC = new THREE.Color()
  const barkSet = makeTextureSet({
    size: 256,
    seed: seed + 71,
    normalStrength: 2.6,
    shade: (u, v) => {
      const fiber = streakFbm(u, v, 20, 3, seed + 71) // 主繊維
      const fine = streakFbm(u + 0.31, v + 0.17, 44, 7, seed + 72) // 細繊維
      const plate = vnoise(u, v, 5, 2, seed + 73) // はがれ plate
      const t = fiber * 0.55 + fine * 0.25 + plate * 0.2
      // 亀裂: 繊維の低い谷を暗くする
      const crack = t < 0.32 ? 0.5 + 0.5 * (t / 0.32) : 1
      barkC
        .copy(barkDark)
        .lerp(barkLight, THREE.MathUtils.clamp(t * 1.3, 0, 1))
        .multiplyScalar(crack * (0.88 + 0.24 * plate))
      // 古さ: 縦ストライクに従って銀白色に风化（古い樹皮）
      const silver = 0.1 + 0.18 * streakFbm(u + 0.53, v + 0.29, 8, 2, seed + 74)
      barkC.lerp(barkSilver, silver)
      // 赤み寄せる（スギの赤茶樹皮）
      barkC.r = Math.min(1, barkC.r * 1.14)
      barkC.g *= 0.96
      barkC.b *= 0.86
      return {
        color: [barkC.r * 255, barkC.g * 255, barkC.b * 255],
        height: t * crack,
        rough: 0.86 + 0.1 * (1 - t),
      }
    },
  })
  for (const tex of [barkSet.map, barkSet.normalMap, barkSet.roughnessMap]) {
    tex.repeat.set(2, 4)
  }

  // --- foliage: 樹冠の斑紋（ほぼ白系、頂点カラーを主役に） ---
  const foliageSet = makeTextureSet({
    size: 256,
    seed: seed + 97,
    normalStrength: 1,
    shade: (u, v, n) => {
      const m = n.fbm(u, v, 20, 3) // 葉房の斑紋
      const sp = n.hash(u, v, 64) // 針先の微細 speckle
      const lum = 0.8 + 0.28 * m + 0.1 * (sp - 0.5)
      // 古さ: 枯れ色（straw）の混ざり＋全体的に少し暗く
      const dry = 0.1 + 0.16 * n.fbm(u + 0.41, v + 0.13, 7, 3)
      let r = lum * 228
      let g = lum * 242
      let b = lum * 216
      r += (strawDry.r - r) * dry
      g += (strawDry.g - g) * dry
      b += (strawDry.b - b) * dry
      return {
        color: [r * 0.97, g * 0.97, b * 0.97],
        rough: 0.92 + 0.06 * sp,
      }
    },
  })

  return {
    bark: barkSet,
    foliage: foliageSet,
    dispose() {
      barkSet.dispose()
      foliageSet.dispose()
    },
  }
}
