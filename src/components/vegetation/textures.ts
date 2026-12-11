/**
 * 植生用プロシージャルテクスチャ
 *
 * makeTextureSet（../../utils/textures）で albedo / normal / roughness の
 * テクスチャセットを生成する。すべてシード付き（WORLD.seed 由来）で
 * Math.random・外部アセットは使わない。
 *
 * - bark: スギの赤茶系樹皮。u 方向高周波 × v 方向低周波のセルノイズで
 *   縦方向の繊維ストライプ＋はがれ plate ＋亀裂を表現する。
 * - foliage: 樹冠の斑紋（albedo のみ・Q4: 未使用 normal/roughness の
 *   生成廃止）。頂点カラーに掛けるほぼ白〜黄緑のモットル
 *   （平均輝度高め）で、遠景でも色調が崩れない。
 * - leaf: 広葉樹の単葉（卵形＋鋸歯＋羽状脈＋葉柄）。Canvas 2D のパス
 *   描画で葉の外側を透明にし、alphaTest マテリアルで切り抜く（near LOD
 *   の葉カード用）。ほぼ白基調＝色調は頂点カラー側が担う。
 * - needle: スギの針葉（扇状スプレー＋錐形葉＋小枝）。Canvas 2D のパス
 *   描画でスプレーの外側を透明にし、alphaTest マテリアルで切り抜く
 *   （near LOD の針葉カード用）。leaf と同様ほぼ白基調＝色調は頂点カラー側。
 * - bamboo: 竹の culm・葉の細い縦繊維＋乾季の黄化斑。ほぼ白基調（色調は
 *   頂点カラー側）、シームレス（vnoise の独立周期）。
 *
 * 生成はコンポーネント側の useMemo で 1 回だけ行い、アンマウント時は
 * dispose() を呼ぶこと（サイズは QUALITY.texScale で階層: low=0.5、
 * ミップマップは自動）。
 */
import * as THREE from 'three'
import { PALETTE, WORLD } from '../../constants'
import { QUALITY } from '../../quality'
import { hash2D, mulberry32 } from '../../terrain/noise'
import {
  createNoiseField,
  makeTextureSet,
  type TextureSet,
} from '../../utils/textures'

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

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * 広葉樹の単葉（卵形＋鋸歯＋羽状脈＋葉柄）を 1 枚描く。
 * Canvas 2D パス描画、葉の外側は透明（alphaTest で切り抜く）。
 * ほぼ白〜黄緑の基調（頂点カラーで葉ごとの色調を変える）。
 * Canvas 上端＝葉先（CanvasTexture flipY 既定で v=1 が葉先）。
 */
function createLeafTexture(seed: number, size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const rand = mulberry32(seed)

  const cx = size / 2
  const baseY = size * 0.9 // 葉の根元（葉柄の取り付き）
  const tipY = size * 0.05 // 葉先（Canvas 上端 = v=1）
  const len = baseY - tipY
  const maxHalf = size * 0.31

  /** 半幅プロファイル: t≈0.4 で最大・根元は心形・鋸歯・僅かな非対称 */
  const halfWidth = (t: number, side: number): number => {
    const s = Math.sin(Math.PI * Math.pow(t, 0.68))
    const cordate = 1 + 0.18 * sstep(0.16, 0, t)
    const teeth = 1 + 0.05 * Math.abs(Math.sin(t * Math.PI * 30 + side * 1.7))
    const asym = 1 + 0.04 * Math.sin(t * 8.7 + side * 5.3)
    return maxHalf * s * cordate * teeth * asym
  }

  const traceOutline = (): void => {
    ctx.beginPath()
    const n = 180
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const x = cx - halfWidth(t, 0)
      const y = baseY - t * len
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    for (let i = n; i >= 0; i--) {
      const t = i / n
      ctx.lineTo(cx + halfWidth(t, 1), baseY - t * len)
    }
    ctx.closePath()
  }

  // 葉身の塗り（先明る→根元やや暗）
  const grad = ctx.createLinearGradient(0, tipY, 0, baseY)
  grad.addColorStop(0, '#ccd9b0')
  grad.addColorStop(0.45, '#b5c997')
  grad.addColorStop(1, '#94ac78')
  traceOutline()
  ctx.fillStyle = grad
  ctx.fill()

  // 斑紋＋側脈＋主脈（葉の内側にクリップ）
  ctx.save()
  traceOutline()
  ctx.clip()
  for (let i = 0; i < 16; i++) {
    const t = 0.1 + rand() * 0.85
    const y = baseY - t * len
    const x = cx + (rand() * 2 - 1) * halfWidth(t, 0) * 0.85
    const rad = size * (0.03 + rand() * 0.07)
    const a = 0.05 + rand() * 0.08
    const g2 = ctx.createRadialGradient(x, y, 0, x, y, rad)
    g2.addColorStop(0, rand() > 0.5 ? `rgba(96,118,70,${a})` : `rgba(216,228,182,${a})`)
    g2.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = g2
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2)
  }
  // 側脈: 主脈から縁へ弧形に抜ける（陰のライン + 明のライン）
  const pairs = 7
  for (let i = 0; i < pairs; i++) {
    const t0 = 0.08 + (i / pairs) * 0.74 + rand() * 0.02
    const y0 = baseY - t0 * len
    for (const side of [-1, 1] as const) {
      const tEnd = Math.min(t0 + 0.13, 0.97)
      const yEnd = baseY - tEnd * len
      const xEnd = cx + side * halfWidth(tEnd, side > 0 ? 1 : 0) * 0.92
      const xMid = cx + side * halfWidth(t0 + 0.06, side > 0 ? 1 : 0) * 0.5
      const yMid = baseY - (t0 + 0.05) * len
      ctx.beginPath()
      ctx.moveTo(cx, y0 + 1.6)
      ctx.quadraticCurveTo(xMid, yMid + 1.6, xEnd, yEnd + 1.6)
      ctx.strokeStyle = 'rgba(88,110,64,0.3)'
      ctx.lineWidth = 1.4
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(cx, y0)
      ctx.quadraticCurveTo(xMid, yMid, xEnd, yEnd)
      ctx.strokeStyle = 'rgba(228,238,200,0.8)'
      ctx.lineWidth = 2.4 - i * 0.18
      ctx.stroke()
    }
  }
  // 主脈（中央の太い明線 + 陰）
  ctx.beginPath()
  ctx.moveTo(cx, baseY)
  ctx.quadraticCurveTo(cx + size * 0.01, (baseY + tipY) / 2, cx, tipY + 4)
  ctx.strokeStyle = 'rgba(230,240,204,0.9)'
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(cx + 2.2, baseY)
  ctx.quadraticCurveTo(cx + size * 0.01 + 2.2, (baseY + tipY) / 2, cx + 1.6, tipY + 8)
  ctx.strokeStyle = 'rgba(90,112,66,0.3)'
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.restore()

  // 縁の定義（輪郭を暗緑でなぞる）
  traceOutline()
  ctx.strokeStyle = 'rgba(70,92,50,0.45)'
  ctx.lineWidth = 2
  ctx.stroke()

  // 葉柄
  ctx.beginPath()
  ctx.moveTo(cx, baseY - 2)
  ctx.lineTo(cx - size * 0.005, size * 0.985)
  ctx.strokeStyle = '#8a7a4e'
  ctx.lineWidth = 5
  ctx.lineCap = 'round'
  ctx.stroke()

  // 虫食い斑（暗い点）
  for (let i = 0; i < 3; i++) {
    const t = 0.2 + rand() * 0.6
    const x = cx + (rand() * 2 - 1) * halfWidth(t, 0) * 0.7
    const y = baseY - t * len
    ctx.beginPath()
    ctx.arc(x, y, 1.5 + rand() * 3, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(96,84,48,0.55)'
    ctx.fill()
  }
  // 小穴 1〜2（destination-out → alphaTest で抜ける）
  for (let i = 0; i < 2; i++) {
    const t = 0.25 + rand() * 0.5
    const x = cx + (rand() * 2 - 1) * halfWidth(t, 0) * 0.6
    const y = baseY - t * len
    ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath()
    ctx.arc(x, y, 2 + rand() * 3.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.anisotropy = Math.min(4, QUALITY.aniso)
  return tex
}

/**
 * スギの針葉スプレー（錐形葉の扇状スプレー＋小枝）を 1 枚描く。
 * Canvas 2D パス描画、スプレーの外側は透明（alphaTest で切り抜く）。
 * 構造: 不透明な扇_underlay（密度の担保）＋縁の鋸牙状の針先＋明暗の針
 * ストロール（詳細）。ほぼ白〜黄緑の基調（頂点カラーで葉ごとの色調を
 * 変える）。Canvas 上端＝スプレー先（CanvasTexture flipY 既定で v=1 が先）。
 */
function createNeedleTexture(seed: number, size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const rand = mulberry32(seed)

  const cx = size / 2
  const baseY = size * 0.96 // スプレーの根元（取り付き）
  const len = size * 0.9 // 最長針の長さ
  const spread = 1.02 // 扇開き半角（rad ≈ 58°）

  // 針の方向・長さ（共有: underlay 縁と針ストロールで揃える）
  const nNeedles = 52
  const needles: Array<{ a: number; L: number; bow: number }> = []
  for (let i = 0; i < nNeedles; i++) {
    const f = i / (nNeedles - 1)
    const a = (f - 0.5) * 2 * spread + (rand() - 0.5) * 0.1
    const L = len * (0.52 + 0.48 * Math.cos(a * 0.72)) * (0.84 + rand() * 0.3)
    needles.push({ a, L, bow: (rand() - 0.5) * 0.2 * L })
  }

  // --- 1) 扇 underlay: 根元で融合した不透明の塊（密度の土台） ---
  // 縁は針先まで達する鋸牙状ポリライン（半径を針ごとに同期）
  ctx.beginPath()
  ctx.moveTo(cx - size * 0.03, baseY)
  for (const nd of needles) {
    const rMid = nd.L * 0.62 // 中間は針先より内側（塊）
    const mx = cx + Math.sin(nd.a) * rMid
    const my = baseY - Math.cos(nd.a) * rMid
    ctx.lineTo(mx, my)
    const tx = cx + Math.sin(nd.a) * nd.L * 0.92
    const ty = baseY - Math.cos(nd.a) * nd.L * 0.92
    ctx.lineTo(tx, ty) // 鋸牙の先
  }
  ctx.lineTo(cx + size * 0.03, baseY)
  ctx.closePath()
  const under = ctx.createLinearGradient(0, baseY, 0, baseY - len)
  under.addColorStop(0, '#c3cfa6')
  under.addColorStop(0.5, '#d4deba')
  under.addColorStop(1, '#e4ead2')
  ctx.fillStyle = under
  ctx.fill()

  // --- 2) 針ストロール: underlay の上に明暗の線（質感の詳細） ---
  for (let i = 0; i < nNeedles; i++) {
    const nd = needles[i]
    const tx = cx + Math.sin(nd.a) * nd.L
    const ty = baseY - Math.cos(nd.a) * nd.L
    const mx = cx + Math.sin(nd.a) * nd.L * 0.55 + Math.cos(nd.a) * nd.bow
    const my = baseY - Math.cos(nd.a) * nd.L * 0.55 + Math.sin(nd.a) * nd.bow
    // 中心明 → 縁暗
    const edge = Math.abs(i / (nNeedles - 1) - 0.5) * 2
    const l = 0.5 + 0.5 * (1 - edge) * (0.7 + rand() * 0.6)
    const r = Math.round(200 + 50 * l)
    const g = Math.round(210 + 42 * l)
    const b = Math.round(168 + 56 * l)
    ctx.beginPath()
    ctx.moveTo(cx, baseY)
    ctx.quadraticCurveTo(mx, my, tx, ty)
    ctx.strokeStyle = `rgba(${r},${g},${b},${(0.75 + rand() * 0.25).toFixed(2)})`
    ctx.lineWidth = 1.8 + rand() * 2.4
    ctx.lineCap = 'round'
    ctx.stroke()
    // 小針（羽毛状）: 主針に沿って短い枝葉
    const qbez = (s: number): [number, number] => {
      const w0 = (1 - s) * (1 - s)
      const w1 = 2 * (1 - s) * s
      const w2 = s * s
      return [w0 * cx + w1 * mx + w2 * tx, w0 * baseY + w1 * my + w2 * ty]
    }
    const extras = 2 + Math.floor(rand() * 2)
    for (let k = 0; k < extras; k++) {
      const s = 0.4 + 0.45 * rand()
      const [px, py] = qbez(s)
      const a2 = nd.a + (rand() - 0.5) * 1.1
      const L2 = nd.L * (0.16 + rand() * 0.16)
      ctx.beginPath()
      ctx.moveTo(px, py)
      ctx.lineTo(px + Math.sin(a2) * L2, py - Math.cos(a2) * L2)
      ctx.strokeStyle = 'rgba(216,230,190,0.85)'
      ctx.lineWidth = 1.2 + rand() * 1.0
      ctx.stroke()
    }
  }

  // --- 3) 根元の茎 ---
  ctx.beginPath()
  ctx.moveTo(cx, size * 0.995)
  ctx.lineTo(cx, baseY - len * 0.3)
  ctx.strokeStyle = 'rgba(146,146,106,0.95)'
  ctx.lineWidth = 5
  ctx.lineCap = 'round'
  ctx.stroke()

  // --- 4) 根元の影（暗いオリーブの短い針） ---
  for (let i = 0; i < 8; i++) {
    const a = (rand() - 0.5) * 1.2
    const L = len * (0.12 + rand() * 0.22)
    ctx.beginPath()
    ctx.moveTo(cx, baseY)
    ctx.lineTo(cx + Math.sin(a) * L, baseY - Math.cos(a) * L)
    ctx.strokeStyle = 'rgba(92,106,68,0.55)'
    ctx.lineWidth = 2.2 + rand() * 2
    ctx.stroke()
  }

  // --- 5) 虫食い斑（暗い点） ---
  for (let i = 0; i < 3; i++) {
    const s = 0.3 + rand() * 0.5
    const x = cx + (rand() * 2 - 1) * size * 0.18
    const y = baseY - s * len * 0.7
    ctx.beginPath()
    ctx.arc(x, y, 1.5 + rand() * 3, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(118,102,58,0.5)'
    ctx.fill()
  }
  // --- 6) 小穴 2〜3（destination-out → alphaTest で抜ける） ---
  for (let i = 0; i < 3; i++) {
    const x = cx + (rand() * 2 - 1) * size * 0.22
    const y = baseY - (0.4 + rand() * 0.45) * len
    ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath()
    ctx.arc(x, y, 2 + rand() * 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.anisotropy = Math.min(4, QUALITY.aniso)
  return tex
}

/**
 * 竹の culm・葉テクスチャ: 細い縦繊維＋斑＋乾季の黄化斑。ほぼ白基調
 * （色調は頂点カラーが担う）。vnoise の独立周期で u/v シームレス。
 */
function createBambooTexture(seed: number, size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const img = ctx.createImageData(size, size)
  const d = img.data
  /** 古さ: 枯れ草（straw drying） */
  const straw = { r: 172, g: 156, b: 104 }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size
      const v = y / size
      const fiber = streakFbm(u, v, 30, 2, seed) // 主縦繊維
      const fine = streakFbm(u + 0.37, v + 0.11, 64, 5, seed + 1) // 細繊維
      const mottle = vnoise(u, v, 7, 7, seed + 2) // culm 斑
      const dry = sstep(0.55, 0.8, vnoise(u + 0.21, v + 0.43, 3, 4, seed + 3)) // 黄化斑
      let lum = 0.84 + 0.16 * fiber + 0.08 * (fine - 0.5) + 0.06 * (mottle - 0.5)
      lum = Math.min(1.08, Math.max(0.7, lum))
      let r = lum * 236
      let g = lum * 244
      let b = lum * 220
      // 古さ: 乾季の黄化（straw）を斑入りで
      r += (straw.r - r) * dry * 0.3
      g += (straw.g - g) * dry * 0.3
      b += (straw.b - b) * dry * 0.3
      const o = (y * size + x) * 4
      d[o] = r
      d[o + 1] = g
      d[o + 2] = b
      d[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(2, 3)
  tex.anisotropy = Math.min(4, QUALITY.aniso)
  return tex
}

/**
 * 樹冠斑紋（albedo のみ・Q4）: 頂点カラーに掛けるほぼ白〜黄緑のモットル。
 * 旧 makeTextureSet シェードと同一のノイズ場・数式（createNoiseField(seed)、
 * u/v=(x+0.5)/size サンプリング）で見た目は不変。normal/roughness は
 * 未使用だったため生成しない（VRAM −0.7MB＋CPU 短縮）。
 */
function createFoliageTexture(
  seed: number,
  size: number,
  straw: { r: number; g: number; b: number },
): THREE.CanvasTexture {
  const n = createNoiseField(seed)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const img = ctx.createImageData(size, size)
  const d = img.data
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size
      const v = (y + 0.5) / size
      const m = n.fbm(u, v, 20, 3) // 葉房の斑紋
      const sp = n.hash(u, v, 64) // 針先の微細 speckle
      const lum = 0.8 + 0.28 * m + 0.1 * (sp - 0.5)
      // 古さ: 枯れ色（straw）の混ざり＋全体的に少し暗く
      const dry = 0.1 + 0.16 * n.fbm(u + 0.41, v + 0.13, 7, 3)
      let r = lum * 228
      let g = lum * 242
      let b = lum * 216
      r += (straw.r - r) * dry
      g += (straw.g - g) * dry
      b += (straw.b - b) * dry
      const o = (y * size + x) * 4
      d[o] = r * 0.97
      d[o + 1] = g * 0.97
      d[o + 2] = b * 0.97
      d[o + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

export interface VegetationTextures {
  /** スギ幹: 縦繊維の樹皮 */
  bark: TextureSet
  /** 樹冠斑紋（頂点カラーに掛ける・albedo のみ/Q4） */
  foliage: THREE.CanvasTexture
  /** 広葉樹の葉カード: 単葉テクスチャ（alpha 切り抜き・ほぼ白基調） */
  leaf: THREE.CanvasTexture
  /** スギの針葉カード: 針葉スプレーテクスチャ（alpha 切り抜き・ほぼ白基調） */
  needle: THREE.CanvasTexture
  /** 竹の culm・葉: 細い縦繊維＋黄化斑（ほぼ白基調） */
  bamboo: THREE.CanvasTexture
  dispose(): void
}

/** スギの樹皮・樹葉テクスチャを生成する（1回だけ呼ぶこと） */
export function createVegetationTextures(): VegetationTextures {
  const seed = WORLD.seed

  // --- bark: 赤茶系の縦繊維 ---
  const barkDark = new THREE.Color(PALETTE.houseWoodDark)
  const barkLight = new THREE.Color(PALETTE.houseWood)
  /** 古さ: 樹皮の銀白色風化（weathered silvering） */
  const barkSilver = new THREE.Color('#8a8578')
  /** 古さ: 枯れ葉（straw drying） */
  const strawDry = { r: 172, g: 156, b: 104 }
  const barkC = new THREE.Color()
  const barkSet = makeTextureSet({
    size: Math.round(256 * QUALITY.texScale),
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
      // 古さ: 縦ストライクに従って銀白色に風化（古い樹皮）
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
    tex.anisotropy = Math.min(4, QUALITY.aniso)
  }

  // --- foliage: 樹冠の斑紋（albedo のみ・Q4: normal/roughness 生成廃止。
  //     使用確認は .map のみ。シード/数式は旧 shade と同一で外観不変） ---
  const foliageTex = createFoliageTexture(
    seed + 97,
    Math.round(256 * QUALITY.texScale),
    strawDry,
  )

  // --- leaf: 広葉樹の単葉（alphaTest 切り抜き、ほぼ白基調） ---
  const leafTex = createLeafTexture(seed + 113, Math.round(512 * QUALITY.texScale))

  // --- needle: スギの針葉スプレー（alphaTest 切り抜き、ほぼ白基調） ---
  const needleTex = createNeedleTexture(seed + 137, Math.round(512 * QUALITY.texScale))

  // --- bamboo: 竹の縦繊維（ほぼ白基調、頂点カラーに重ねる） ---
  const bambooTex = createBambooTexture(seed + 151, Math.round(256 * QUALITY.texScale))

  return {
    bark: barkSet,
    foliage: foliageTex,
    leaf: leafTex,
    needle: needleTex,
    bamboo: bambooTex,
    dispose() {
      barkSet.dispose()
      foliageTex.dispose()
      leafTex.dispose()
      needleTex.dispose()
      bambooTex.dispose()
    },
  }
}
