/**
 * 決定論的ノイズ・乱数ユーティリティ
 *
 * すべての関数は同じ入力に対して常に同じ結果を返す（シード付き）。
 * Math.random は使用しない。外部依存なし。
 */

/** 32bit整数ハッシュ → [0,1) */
export function hash2D(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)

/** バリューノイズ [0,1] */
export function valueNoise2D(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = fade(x - ix)
  const fy = fade(y - iy)
  const a = hash2D(ix, iy, seed)
  const b = hash2D(ix + 1, iy, seed)
  const c = hash2D(ix, iy + 1, seed)
  const d = hash2D(ix + 1, iy + 1, seed)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

export interface FbmOptions {
  octaves?: number
  seed?: number
  lacunarity?: number
  gain?: number
}

/** フラクタルブラウン運動 [0,1] */
export function fbm2D(
  x: number,
  y: number,
  { octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5 }: FbmOptions = {},
): number {
  let amp = 1
  let freq = 1
  let sum = 0
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq, seed + i * 1013)
    norm += amp
    amp *= gain
    freq *= lacunarity
  }
  return sum / norm
}

/** 符号付き fbm [-1,1] */
export function sfbm2D(x: number, y: number, options: FbmOptions = {}): number {
  return (fbm2D(x, y, options) - 0.5) * 2
}

/** リッジ多層(fractal) [0,1]（尾根ノイズ） */
export function ridged2D(x: number, y: number, { octaves = 4, seed = 0 }: FbmOptions = {}): number {
  let amp = 1
  let freq = 1
  let sum = 0
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise2D(x * freq, y * freq, seed + i * 7717) * 2 - 1)
    sum += amp * n * n
    norm += amp
    amp *= 0.5
    freq *= 2.01
  }
  return sum / norm
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x))
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** シード付き PRNG（mulberry32） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
