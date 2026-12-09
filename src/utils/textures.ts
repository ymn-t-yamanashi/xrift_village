/**
 * プロシージャルテクスチャ生成ユーティリティ（Canvas ベース）
 *
 * チーム共通: ピクセルごとの shade コールバックから
 * albedo / normal / roughness のテクスチャセットを生成する。
 *
 * - ノイズはタイル可能（周期格子 → シームレスに反復）。
 * - すべてシード付き（Math.random 禁止）。外部アセットは使わない。
 * - map は SRGBColorSpace、normal/roughness はデータテクスチャ
 *   （カラースペース変換なし）。ミップマップは自動。
 * - generation は 1 回だけ行うこと（モジュールレベル or useMemo）。
 *   アンマウント時は dispose() を呼ぶ。
 *
 * 使い方:
 *   const set = makeTextureSet({
 *     size: 256,
 *     seed: 42,
 *     shade: (u, v, n) => ({
 *       color: [r, g, b],       // 0-255
 *       height: h,              // 0-1（既定: 輝度）
 *       rough: 0.9,             // 0-1（既定: 1）
 *     }),
 *   })
 *   material.map = set.map
 *   material.normalMap = set.normalMap
 *   material.roughnessMap = set.roughnessMap
 *   set.map.repeat.set(4, 4)    // タイル数（利用側で設定）
 *
 * ノイズの freq は整数 ≥1。u,v ∈ [0,1) が 1 タイル分。
 */
import * as THREE from 'three'
import { hash2D } from '../terrain/noise'

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)

const wrapInt = (i: number, p: number) => ((i % p) + p) % p

/** タイル可能なノイズ場（u,v ∈ [0,1) → freq 周期の格子） */
export interface NoiseField {
  /** バリューノイズ [0,1]。freq は整数 ≥1 */
  noise(u: number, v: number, freq: number): number
  /** fbm [0,1]。オクターブごとに freq*2（整数のまま → シームレス維持） */
  fbm(u: number, v: number, freq: number, octaves?: number): number
  /** セルハッシュ [0,1): 粒状（speckle）表現用 */
  hash(u: number, v: number, freq: number): number
}

export function createNoiseField(seed = 0): NoiseField {
  const noise = (u: number, v: number, freq: number): number => {
    const f = Math.max(1, Math.round(freq))
    const x = u * f
    const y = v * f
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const fx = fade(x - ix)
    const fy = fade(y - iy)
    const x0 = wrapInt(ix, f)
    const x1 = wrapInt(ix + 1, f)
    const y0 = wrapInt(iy, f)
    const y1 = wrapInt(iy + 1, f)
    const a = hash2D(x0, y0, seed)
    const b = hash2D(x1, y0, seed)
    const c = hash2D(x0, y1, seed)
    const d = hash2D(x1, y1, seed)
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
  }

  const fbm = (u: number, v: number, freq: number, octaves = 4): number => {
    let amp = 0.5
    let sum = 0
    let norm = 0
    let f = Math.max(1, Math.round(freq))
    const oct = Math.max(1, Math.round(octaves))
    for (let i = 0; i < oct; i++) {
      sum += amp * noise(u, v, f)
      norm += amp
      amp *= 0.5
      f *= 2
    }
    return sum / norm
  }

  const hash = (u: number, v: number, freq: number): number => {
    const f = Math.max(1, Math.round(freq))
    return hash2D(Math.floor(u * f), Math.floor(v * f), seed ^ 0x9e3779b9)
  }

  return { noise, fbm, hash }
}

/** shade コールバックの出力 */
export interface ShadeOutput {
  /** sRGB バイト値 0-255 */
  color: readonly [number, number, number]
  /** ノーマルマップ用の高さ 0-1（既定: 輝度） */
  height?: number
  /** ラフネス 0-1（既定: 1） */
  rough?: number
}

export interface TextureSet {
  map: THREE.CanvasTexture
  normalMap: THREE.CanvasTexture
  roughnessMap: THREE.CanvasTexture
  dispose(): void
}

/**
 * albedo / normal / roughness のTextureSetを生成する。
 * normalStrength: Sobel勾配のスケール（既定 2）。凹凸が逆に見える場合
 * は material.normalScale で調整する。
 */
export function makeTextureSet(opts: {
  size?: number
  seed?: number
  shade: (u: number, v: number, n: NoiseField) => ShadeOutput
  normalStrength?: number
}): TextureSet {
  const size = opts.size ?? 256
  const seed = opts.seed ?? 0
  const strength = opts.normalStrength ?? 2
  const field = createNoiseField(seed)

  const albedoCanvas = document.createElement('canvas')
  const normalCanvas = document.createElement('canvas')
  const roughCanvas = document.createElement('canvas')
  for (const c of [albedoCanvas, normalCanvas, roughCanvas]) {
    c.width = size
    c.height = size
  }

  const albedoData = new Uint8ClampedArray(new ArrayBuffer(size * size * 4))
  const roughData = new Uint8ClampedArray(new ArrayBuffer(size * size * 4))
  const normalData = new Uint8ClampedArray(new ArrayBuffer(size * size * 4))
  const height = new Float32Array(size * size)

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      const out = opts.shade((x + 0.5) / size, v, field)
      const [r, g, b] = out.color
      const o = i * 4
      albedoData[o] = r
      albedoData[o + 1] = g
      albedoData[o + 2] = b
      albedoData[o + 3] = 255
      height[i] = out.height ?? (0.299 * r + 0.587 * g + 0.114 * b) / 255
      const rr = Math.round((out.rough ?? 1) * 255)
      roughData[o] = rr
      roughData[o + 1] = rr
      roughData[o + 2] = rr
      roughData[o + 3] = 255
    }
  }

  // 中央差分で法線へ。Canvas の y は下向き、CanvasTexture は flipY 既定のため
  // v 上向きに変換して (−dx, +dy_canvas, 1) をエンコードする。
  const at = (x: number, y: number) => height[wrapInt(y, size) * size + wrapInt(x, size)]
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1)
      const o = (y * size + x) * 4
      normalData[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255)
      normalData[o + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255)
      normalData[o + 2] = Math.round((inv * 0.5 + 0.5) * 255)
      normalData[o + 3] = 255
    }
  }

  const put = (canvas: HTMLCanvasElement, data: Uint8ClampedArray<ArrayBuffer>) => {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d context unavailable')
    ctx.putImageData(new ImageData(data, size, size), 0, 0)
  }
  put(albedoCanvas, albedoData)
  put(normalCanvas, normalData)
  put(roughCanvas, roughData)

  const map = new THREE.CanvasTexture(albedoCanvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.wrapT = THREE.RepeatWrapping
  const normalMap = new THREE.CanvasTexture(normalCanvas)
  normalMap.wrapS = THREE.RepeatWrapping
  normalMap.wrapT = THREE.RepeatWrapping
  const roughnessMap = new THREE.CanvasTexture(roughCanvas)
  roughnessMap.wrapS = THREE.RepeatWrapping
  roughnessMap.wrapT = THREE.RepeatWrapping

  return {
    map,
    normalMap,
    roughnessMap,
    dispose() {
      map.dispose()
      normalMap.dispose()
      roughnessMap.dispose()
    },
  }
}
