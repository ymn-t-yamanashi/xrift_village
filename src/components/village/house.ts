/**
 * 民家ビルダー（中空構造・内装・ガラス窓・開けっ放し戸・当たり判定収集）
 *
 * ローカル座標: 原点=石垣基壇上（床面 y=0）、+z=前面（玄関・障子・縁側側）。
 * base 行列（terrain 高さ + yaw）でワールド配置する。
 *
 * 構成:
 *  - 石垣基壇 / 敷居 / 木骨（柱・貫）
 *  - 中空の壁（前面は開口部＝障子または戸、側面にガラス窓、背面は蔽）
 *  - 内部: 木地板 / 天井 / 露出梁 / 家具（seeded 決定論）
 *  - 障子（3枚・右に寄せて左 1/3 を開けっ放し）または戸（片開き・外へ約105°開）
 *  - 大きな軒 / 瓦または茅葺 / 縁側 / 手すり / 石段
 *
 * colliders が渡されると、家ローカル座標のabox（床・壁・階段・縁側・家具）を蓄積する。
 * Village.tsx がこれをワールド化して <CuboidCollider> として描画する。
 */

import * as THREE from 'three'
import { WORLD } from '../../constants'
import { mulberry32 } from '../../terrain/noise'
import { GABLE_TRI, UNIT_BOX, UNIT_CYL12, xform, type Xform } from './geo'
import type { HouseSpec } from './layout'
import type { Buckets, MatKey } from './types'

const SCRATCH = new THREE.Matrix4()

/** 家ローカル座標の当たり判定 box（中心 + ハーフサイズ） */
export interface LocalBox {
  cx: number
  cy: number
  cz: number
  hx: number
  hy: number
  hz: number
}

const WALL_T = 0.16 // 壁厚
const FLOOR_Y = 0.16 // 敷居上面＝室内床面

export function buildHouse(
  spec: HouseSpec,
  buckets: Buckets,
  base: THREE.Matrix4,
  colliders?: LocalBox[],
): void {
  const { w, d, wallH, ridgeH, overhang, roof } = spec
  const put = (
    key: MatKey,
    geo: THREE.BufferGeometry,
    px: number,
    py: number,
    pz: number,
    x?: Xform,
  ): void => {
    SCRATCH.multiplyMatrices(base, xform(px, py, pz, x))
    buckets[key].add(geo, SCRATCH)
  }
  const box = (key: MatKey, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void => {
    put(key, UNIT_BOX, cx, cy, cz, { s: [sx, sy, sz] })
  }
  const cbox = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void => {
    if (!colliders) return
    colliders.push({ cx, cy, cz, hx: sx / 2, hy: sy / 2, hz: sz / 2 })
  }

  const xHalf = w / 2 - 0.04 // 壁外FACE ±x
  const zHalf = d / 2 - 0.04 // 壁外FACE ±z
  const zf = d / 2
  const doorX = spec.shoji ? 0 : w / 5
  const gableOv = 0.45
  const roofW = w + 2 * gableOv
  const run = zf + overhang
  const eaveY = wallH + 0.02
  const rise = ridgeH - eaveY
  const slant = Math.hypot(run, rise)
  const alpha = Math.atan2(rise, run)
  const thick = roof === 'tile' ? 0.16 : 0.5
  const roofKey: MatKey = roof === 'tile' ? 'tile' : 'thatch'
  const midY = (ridgeH + eaveY) / 2

  // ── 石垣基壇（2段）+ 突き出し石
  box('stone', 0, -0.45, 0, w + 1.5, 0.9, d + 1.5)
  box('stone', 0, -0.07, 0, w + 1.72, 0.14, d + 1.72)
  for (const fx of [-0.3, -0.1, 0.13, 0.33]) {
    box('stone', w * fx, -0.3, zf + 0.78, 0.62, 0.34, 0.2)
  }
  // 基坛 collider（apron 上面 y=0 / 敷居・床 上面 y=0.16）
  cbox(0, -0.45, 0, w + 1.72, 0.9, d + 1.72)
  cbox(0, 0.01, 0, w + 0.34, 0.3, d + 0.34)

  // ── 敷居 + 木骨（corner + 中間柱）
  box('woodDark', 0, 0.08, 0, w + 0.34, 0.16, d + 0.34)
  const postH = wallH + 0.3
  const pxo = w / 2 - 0.13
  const pzo = zf - 0.13
  const postSpots: ReadonlyArray<readonly [number, number]> = [
    [pxo, pzo], [-pxo, pzo], [pxo, -pzo], [-pxo, -pzo],
    [pxo, 0], [-pxo, 0],
    [w / 4, pzo], [-w / 4, pzo],
    [w / 4, -pzo], [-w / 4, -pzo],
  ]
  for (const [ox, oz] of postSpots) {
    box('woodDark', ox, postH / 2, oz, 0.26, postH, 0.26)
  }

  // ── 貫（水平帯）3段
  for (const y of [1.05, wallH - 0.42]) {
    box('wood', 0, y, zf + 0.03, w + 0.3, 0.15, 0.13)
    box('wood', 0, y, -(zf + 0.03), w + 0.3, 0.15, 0.13)
    box('wood', w / 2 + 0.03, y, 0, 0.13, 0.15, d + 0.3)
    box('wood', -(w / 2 + 0.03), y, 0, 0.13, 0.15, d + 0.3)
  }
  box('wood', 0, 2.05, zf + 0.03, w + 0.3, 0.12, 0.12)
  box('wood', 0, 2.05, -(zf + 0.03), w + 0.3, 0.12, 0.12)

  // ══════════════════════════════════════════
  // 中空の壁（前面開口 / 側面ガラス窓 / 背面蔽）
  // ══════════════════════════════════════════
  const frontZc = zHalf - WALL_T / 2 // 前面壁 center z
  const backZc = -(zHalf - WALL_T / 2)
  const sideXc = xHalf - WALL_T / 2

  // ── 背面（蔽・無開口）collider + geometry
  box('plaster', 0, wallH / 2, backZc, w - 0.08, wallH, WALL_T)
  cbox(0, wallH / 2, backZc, w - 0.08, wallH, WALL_T)

  // ── 前面壁（開口部の周りを蔽で埋め、開口は通し）
  if (spec.shoji) {
    const shW = Math.min(w - 1.4, 3.6)
    const ox0 = -shW / 2
    const ox1 = shW / 2
    const oy0 = 0.18
    const oy1 = 2.08
    // 左ピエール
    const lw = ox0 - -xHalf
    box('plaster', (-xHalf + ox0) / 2, wallH / 2, frontZc, lw, wallH, WALL_T)
    cbox((-xHalf + ox0) / 2, wallH / 2, frontZc, lw, wallH, WALL_T)
    // 右ピエール
    const rw = xHalf - ox1
    box('plaster', (ox1 + xHalf) / 2, wallH / 2, frontZc, rw, wallH, WALL_T)
    cbox((ox1 + xHalf) / 2, wallH / 2, frontZc, rw, wallH, WALL_T)
    // 腰Wall（開けっ放しの左 1/ の下は床まで、右 2/3 の下は膝墙）
    const coveredX0 = ox1 - 2 * (shW / 3) // 障子が重なる右 2/3 の左端
    const sillW = ox1 - coveredX0
    box('plaster', coveredX0 + sillW / 2, oy0 / 2, frontZc, sillW, oy0, WALL_T)
    cbox(coveredX0 + sillW / 2, oy0 / 2, frontZc, sillW, oy0, WALL_T)
    // 障子パネル collider（和紙+框；左 1/3 の開き部は通し）
    cbox(coveredX0 + sillW / 2, (oy0 + oy1) / 2, frontZc, sillW, oy1 - oy0, 0.12)
    // 庇（header）
    box('plaster', 0, (oy1 + wallH) / 2, frontZc, shW, wallH - oy1, WALL_T)
    cbox(0, (oy1 + wallH) / 2, frontZc, shW, wallH - oy1, WALL_T)
    // 障子（3枚・右に寄せて左 1/3 を開けっ放し）
    buildShoji(spec, buckets, put, w, d, shW, oy0, oy1)
  } else {
    const dw = 1.05
    const dh = 2.05
    const ox0 = doorX - dw / 2
    const ox1 = doorX + dw / 2
    // 左ピエール
    const lw = ox0 - -xHalf
    box('plaster', (-xHalf + ox0) / 2, wallH / 2, frontZc, lw, wallH, WALL_T)
    cbox((-xHalf + ox0) / 2, wallH / 2, frontZc, lw, wallH, WALL_T)
    // 右ピエール
    const rw = xHalf - ox1
    box('plaster', (ox1 + xHalf) / 2, wallH / 2, frontZc, rw, wallH, WALL_T)
    cbox((ox1 + xHalf) / 2, wallH / 2, frontZc, rw, wallH, WALL_T)
    // 庇（header）
    box('plaster', doorX, (dh + wallH) / 2, frontZc, dw, wallH - dh, WALL_T)
    cbox(doorX, (dh + wallH) / 2, frontZc, dw, wallH - dh, WALL_T)
    // 戸框（jambs + lintel）
    box('woodDark', ox0 - 0.04, dh / 2, frontZc + 0.02, 0.08, dh, WALL_T + 0.04)
    box('woodDark', ox1 + 0.04, dh / 2, frontZc + 0.02, 0.08, dh, WALL_T + 0.04)
    box('woodDark', doorX, dh + 0.05, frontZc + 0.02, dw + 0.16, 0.1, WALL_T + 0.04)
    // 戸（片開き・外へ約105°開けっ放し）
    buildOpenDoor(put, doorX, dw, dh, zHalf)
  }

  // ── 側面壁（ガラス窓開口）
  for (const sx of [1, -1]) {
    const xc = sx * sideXc
    const oz0 = d / 6 - 0.575
    const oz1 = d / 6 + 0.575
    const oy0 = 1.325
    const oy1 = 2.175
    const zMin = -(zHalf - WALL_T)
    const zMax = zHalf - WALL_T
    // 手前ピエール
    const fw = zMax - oz1
    box('plaster', xc, wallH / 2, (oz1 + zMax) / 2, WALL_T, wallH, fw)
    cbox(xc, wallH / 2, (oz1 + zMax) / 2, WALL_T, wallH, fw)
    // 奥ピエール
    const bw = oz0 - zMin
    box('plaster', xc, wallH / 2, (zMin + oz0) / 2, WALL_T, wallH, bw)
    cbox(xc, wallH / 2, (zMin + oz0) / 2, WALL_T, wallH, bw)
    // 腰Wall + 庇
    box('plaster', xc, oy0 / 2, (oz0 + oz1) / 2, WALL_T, oy0, oz1 - oz0)
    cbox(xc, oy0 / 2, (oz0 + oz1) / 2, WALL_T, oy0, oz1 - oz0)
    box('plaster', xc, (oy1 + wallH) / 2, (oz0 + oz1) / 2, WALL_T, wallH - oy1, oz1 - oz0)
    cbox(xc, (oy1 + wallH) / 2, (oz0 + oz1) / 2, WALL_T, wallH - oy1, oz1 - oz0)
    // ガラス窓（reveal + glass + muntins + 外框）
    buildSideWindow(put, xc, sx, d / 6, 1.75, oz0, oz1, oy0, oy1, w)
  }

  // ── 内部（床 / 天井 / 梁 / 家具）
  buildInterior(spec, buckets, put, cbox, w, d, wallH)

  // ── 妻壁三角形 + 妻の通気口
  const gableH = ridgeH - wallH - 0.05
  for (const gx of [w / 2 - 0.09, -(w / 2 - 0.09)]) {
    put('plaster', GABLE_TRI, gx, wallH, 0, { s: [0.18, gableH, d * 0.98] })
    box('woodDark', gx + (gx > 0 ? 0.1 : -0.1), wallH + gableH * 0.32, 0, 0.07, 0.34, 0.55)
  }

  // ── 屋根（切妻・大きな軒）
  put(roofKey, UNIT_BOX, 0, midY, run / 2, { rx: alpha, s: [roofW, thick, slant] })
  put(roofKey, UNIT_BOX, 0, midY, -(run / 2), { rx: -alpha, s: [roofW, thick, slant] })
  if (roof === 'tile') {
    box('tile', 0, ridgeH + 0.08, 0, roofW + 0.1, 0.16, 0.34)
    box('tile', 0, ridgeH + 0.22, 0, w + 0.2, 0.14, 0.22)
    for (const t of [0.45, 0.75]) {
      const cy = ridgeH - rise * t + Math.cos(alpha) * 0.1
      const cz = run * t + Math.sin(alpha) * 0.1
      put('tile', UNIT_BOX, 0, cy, cz, { rx: alpha, s: [roofW, 0.07, 0.3] })
      put('tile', UNIT_BOX, 0, cy, -cz, { rx: -alpha, s: [roofW, 0.07, 0.3] })
    }
  } else {
    box('thatch', 0, ridgeH + 0.16, 0, roofW + 0.2, 0.44, 0.62)
    box('thatch', 0, ridgeH + 0.44, 0, w + 0.4, 0.26, 0.36)
  }
  // 軒天・桁 + 破風板
  for (const sz of [1, -1]) {
    box('wood', 0, eaveY - thick / 2 - 0.03, sz * (run - 0.06), roofW, 0.12, 0.1)
    box('wood', 0, eaveY - 0.18, sz * (run - 0.3), roofW - 0.3, 0.12, 0.12)
  }
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      put('woodDark', UNIT_BOX, sx * (w / 2 + gableOv - 0.05), midY, sz * (run / 2), {
        rx: sz > 0 ? alpha : -alpha,
        s: [0.1, 0.2, slant],
      })
    }
  }

  // ── 玄関上の小庇
  const hisW = spec.shoji ? Math.min(w - 0.6, 4.2) : 1.9
  put(roofKey, UNIT_BOX, doorX, 2.62, zf + 0.34, { rx: 0.3, s: [hisW, 0.09, 0.8] })

  // ── 縁側 + 手すり
  if (spec.engawa) {
    const ew = w * 0.86
    box('wood', 0, -0.03, zf + 0.68, ew, 0.1, 1.25)
    box('woodDark', 0, -0.16, zf + 1.18, ew, 0.12, 0.12)
    for (const ox of [-ew * 0.4, 0, ew * 0.4]) {
      box('woodDark', ox, -0.32, zf + 1.18, 0.12, 0.55, 0.12)
    }
    // 縁側床 collider（上面 y≈0.02）
    cbox(0, -0.03, zf + 0.68, ew, 0.12, 1.25)
  }
  if (spec.railing) {
    const ew = w * 0.86
    const rz = zf + 1.24
    box('woodDark', 0, 0.52, rz, ew, 0.07, 0.09)
    for (const ox of [-ew * 0.42, -ew * 0.14, ew * 0.14, ew * 0.42]) {
      box('woodDark', ox, 0.27, rz, 0.06, 0.5, 0.06)
    }
  }

  // ── 玄関の石段 + collider
  const stepZ = spec.engawa ? zf + 1.62 : zf + 0.95
  box('stone', doorX, -0.27, stepZ, 1.1, 0.18, 0.45)
  box('stone', doorX, -0.49, stepZ + 0.4, 1.1, 0.18, 0.45)
  cbox(doorX, -0.27, stepZ, 1.1, 0.18, 0.45)
  cbox(doorX, -0.49, stepZ + 0.4, 1.1, 0.18, 0.45)
}

// ══════════════════════════════════════════
// 障子（3枚・右 stacked・左 1/3 open）
// ══════════════════════════════════════════
type Put = (key: MatKey, geo: THREE.BufferGeometry, px: number, py: number, pz: number, x?: Xform) => void

function buildShoji(
  spec: HouseSpec,
  _buckets: Buckets,
  put: Put,
  _w: number,
  d: number,
  shW: number,
  oy0: number,
  oy1: number,
): void {
  const panelH = oy1 - oy0
  const panelY = oy0 + panelH / 2
  const panelW = shW / 3
  const zf = d / 2
  // 3枚を右に寄せて重なる（左 1/3 が開いた玄関）
  const centers = [
    shW / 2 - panelW * 0.5,
    shW / 2 - panelW * 1.5,
    shW / 2 - panelW * 1.5, // 3枚目は2枚目の後ろのトラック
  ]
  for (let i = 0; i < 3; i++) {
    const cx = centers[i]
    const cz = zf - 0.06 - i * 0.035 // トラックごとの z OFFSET
    // 和紙
    put('plaster', UNIT_BOX, cx, panelY, cz, { s: [panelW - 0.05, panelH - 0.04, 0.02] })
    // 框（4辺）
    put('woodDark', UNIT_BOX, cx, panelY + panelH / 2 - 0.03, cz, { s: [panelW - 0.02, 0.06, 0.05] })
    put('woodDark', UNIT_BOX, cx, panelY - panelH / 2 + 0.03, cz, { s: [panelW - 0.02, 0.06, 0.05] })
    put('woodDark', UNIT_BOX, cx - panelW / 2 + 0.03, panelY, cz, { s: [0.06, panelH, 0.05] })
    put('woodDark', UNIT_BOX, cx + panelW / 2 - 0.03, panelY, cz, { s: [0.06, panelH, 0.05] })
    // 組子（横 2・縦 2）
    for (const hy of [-0.3, 0.3]) {
      put('woodDark', UNIT_BOX, cx, panelY + hy * panelH * 0.5, cz, { s: [panelW - 0.06, 0.03, 0.04] })
    }
    for (const vx of [-0.28, 0.28]) {
      put('woodDark', UNIT_BOX, cx + vx * panelW, panelY, cz, { s: [0.03, panelH - 0.06, 0.04] })
    }
  }
  // 障子的上・下レール（開口いっぱい）
  put('woodDark', UNIT_BOX, 0, oy1 + 0.06, zf - 0.08, { s: [shW + 0.1, 0.09, 0.12] })
  put('woodDark', UNIT_BOX, 0, oy0 - 0.02, zf - 0.08, { s: [shW + 0.1, 0.08, 0.12] })
  // 開けっ放しの左 1/3 は collider を設けない（通り抜け）→ buildHouse 側で腰Wall のみ
  void spec
}

// ══════════════════════════════════════════
// 戸（片開き・外へ約105°）
// ══════════════════════════════════════════
function buildOpenDoor(put: Put, doorX: number, dw: number, dh: number, zHalf: number): void {
  const theta = -1.85 // 外（+z）へ開く
  const dirX = Math.cos(theta)
  const dirZ = -Math.sin(theta)
  const hingeX = doorX - dw / 2
  const leafH = dh - 0.15
  const leafY = FLOOR_Y + leafH / 2
  const cx = hingeX + dirX * (dw / 2 - 0.02)
  const cz = zHalf + dirZ * (dw / 2 - 0.02)
  // 戸板
  put('woodDark', UNIT_BOX, cx, leafY, cz, { ry: theta, s: [dw - 0.04, leafH, 0.05] })
  // 戸の横枚（2）
  for (const hy of [-0.5, 0.5]) {
    const ry2 = leafY + hy * leafH * 0.4
    put('wood', UNIT_BOX, cx, ry2, cz, { ry: theta, s: [dw - 0.1, 0.09, 0.06] })
  }
  // 取手
  put('wood', UNIT_BOX, cx + dirX * (dw / 2 - 0.14), leafY, cz + dirZ * (dw / 2 - 0.14), {
    ry: theta,
    s: [0.05, 0.16, 0.05],
  })
}

// ══════════════════════════════════════════
// 側面ガラス窓
// ══════════════════════════════════════════
function buildSideWindow(
  put: Put,
  xc: number,
  sx: number,
  _wz: number,
  _wy: number,
  oz0: number,
  oz1: number,
  oy0: number,
  oy1: number,
  _w: number,
): void {
  const outerX = sx * (Math.abs(xc) + 0.02)
  const glassX = xc
  const midZ = (oz0 + oz1) / 2
  const midY = (oy0 + oy1) / 2
  const winW = oz1 - oz0
  const winH = oy1 - oy0
  // 内側の reveal（暗い奥）
  put('woodDark', UNIT_BOX, xc - sx * 0.06, midY, midZ, { s: [0.04, winH + 0.06, winW + 0.06] })
  // ガラス（屈折 material は Village 側で glass key）
  put('glass', UNIT_BOX, glassX, midY, midZ, { s: [0.02, winH - 0.02, winW - 0.02] })
  // 组子（.cross）
  put('woodDark', UNIT_BOX, glassX + sx * 0.02, midY, midZ, { s: [0.03, winH - 0.04, 0.035] })
  put('woodDark', UNIT_BOX, glassX + sx * 0.02, midY, midZ, { s: [0.03, 0.035, winW - 0.04] })
  // 外框（4辺）
  put('woodDark', UNIT_BOX, outerX, oy1 + 0.03, midZ, { s: [0.06, 0.06, winW + 0.12] })
  put('woodDark', UNIT_BOX, outerX, oy0 - 0.03, midZ, { s: [0.06, 0.06, winW + 0.12] })
  put('woodDark', UNIT_BOX, outerX, midY, oz0 - 0.03, { s: [0.06, winH + 0.12, 0.06] })
  put('woodDark', UNIT_BOX, outerX, midY, oz1 + 0.03, { s: [0.06, winH + 0.12, 0.06] })
  // 雨戸さん（上部の通気）
  put('woodDark', UNIT_BOX, outerX, oy1 + 0.12, midZ, { s: [0.05, 0.1, winW + 0.1] })
}

// ══════════════════════════════════════════
// 内部（床 / 天井 / 梁 / 家具・seeded）
// ══════════════════════════════════════════
type Cbox = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => void

function buildInterior(
  spec: HouseSpec,
  _buckets: Buckets,
  put: Put,
  cbox: Cbox,
  w: number,
  d: number,
  wallH: number,
): void {
  const rand = mulberry32(WORLD.seed + Math.round(spec.x * 31 + spec.z * 17))
  const innerW = w - 0.4
  const innerD = d - 0.4
  const ix = w / 2 - 0.2 // 内壁 ±x
  const iz = d / 2 - 0.2 // 内壁 ±z
  const box = (key: MatKey, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void =>
    put(key, UNIT_BOX, cx, cy, cz, { s: [sx, sy, sz] })
  const cyl = (key: MatKey, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void =>
    put(key, UNIT_CYL12, cx, cy, cz, { s: [sx, sy, sz] })

  // 木地板 / 天井 board / 露出梁 + 母屋
  box('wood', 0, FLOOR_Y + 0.012, 0, innerW, 0.025, innerD)
  box('wood', 0, wallH - 0.04, 0, innerW, 0.03, innerD)
  for (const bz of [-d / 4, 0, d / 4]) {
    box('woodDark', 0, wallH - 0.14, bz, innerW - 0.1, 0.14, 0.12)
  }
  box('woodDark', 0, wallH - 0.02, 0, 0.14, 0.1, innerD)

  // 箪笥（背面・左）
  const tansuX = -ix + 0.55
  const tansuZ = -iz + 0.35
  box('woodDark', tansuX, FLOOR_Y + 0.5, tansuZ, 0.9, 1.0, 0.45)
  box('wood', tansuX, FLOOR_Y + 0.72, tansuZ + 0.23, 0.82, 0.04, 0.03)
  cbox(tansuX, FLOOR_Y + 0.5, tansuZ, 0.9, 1.0, 0.45)

  // 囲炉裏（中央・床 Flush）
  const iroriX = (rand() - 0.5) * (innerW * 0.3)
  const iroriZ = -iz * 0.1 + (rand() - 0.5) * 0.6
  box('stone', iroriX, FLOOR_Y + 0.005, iroriZ, 0.95, 0.03, 0.95)
  box('woodDark', iroriX, FLOOR_Y + 0.02, iroriZ, 0.85, 0.05, 0.85)

  // 矮卓（中心手前）+ 脚 4
  const tableX = (rand() - 0.5) * (innerW * 0.25)
  const tableZ = -iz * 0.45 + (rand() - 0.5) * 0.5
  box('wood', tableX, FLOOR_Y + 0.28, tableZ, 0.9, 0.06, 0.6)
  for (const [lx, lz] of [[-0.4, -0.25], [0.4, -0.25], [-0.4, 0.25], [0.4, 0.25]] as const) {
    box('woodDark', tableX + lx, FLOOR_Y + 0.13, tableZ + lz, 0.06, 0.26, 0.06)
  }
  cbox(tableX, FLOOR_Y + 0.16, tableZ, 0.9, 0.32, 0.6)

  // 竈（背面・右角）
  const kamoX = ix - 0.5
  const kamoZ = -iz + 0.45
  cyl('stone', kamoX, FLOOR_Y + 0.26, kamoZ, 0.56, 0.52, 0.56)
  box('woodDark', kamoX, FLOOR_Y + 0.54, kamoZ, 0.5, 0.06, 0.5)
  cbox(kamoX, FLOOR_Y + 0.26, kamoZ, 0.56, 0.52, 0.56)

  // 押入れ（側面・seeded で左右）
  if (rand() > 0.35) {
    const side = rand() > 0.5 ? 1 : -1
    const oshiX = side * (ix - 0.3)
    const oshiZ = (rand() - 0.5) * (innerD * 0.4)
    box('wood', oshiX, FLOOR_Y + 0.85, oshiZ, 0.5, 1.7, 1.3)
    box('woodDark', oshiX - side * 0.26, FLOOR_Y + 0.85, oshiZ, 0.04, 1.6, 1.2)
    cbox(oshiX, FLOOR_Y + 0.85, oshiZ, 0.5, 1.7, 1.3)
  }
  // 床の間棚（背面Wall・2段）
  if (rand() > 0.4) {
    const shelfX = (rand() - 0.5) * (innerW * 0.4)
    box('woodDark', shelfX, FLOOR_Y + 1.35, -iz + 0.18, 1.1, 0.05, 0.3)
    box('woodDark', shelfX, FLOOR_Y + 1.05, -iz + 0.18, 1.1, 0.05, 0.3)
  }
  // 布団（corner・seeded）
  if (rand() > 0.5) {
    const fx = (rand() > 0.5 ? 1 : -1) * (ix - 0.6)
    const fz = -iz * 0.6
    box('plaster', fx, FLOOR_Y + 0.05, fz, 0.95, 0.1, 1.85)
  }
}
