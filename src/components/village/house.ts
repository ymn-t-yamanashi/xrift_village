/**
 * 民家ビルダー
 *
 * ローカル座標: 原点=石垣基壇上（床面）、+z=前面（玄関・障子・縁側側）。
 * base 行列（ terrain 高さ + yaw）でワールド配置する。
 * 構成: 石垣基壇 / 木骨壁（柱・貫）/ 漆喰 / 障子 / 縁側 / 大きな軒 / 瓦または茅葺。
 * 1軒あたり約600-1000三角形。
 */

import * as THREE from 'three'
import { GABLE_TRI, UNIT_BOX, xform, type Xform } from './geo'
import type { HouseSpec } from './layout'
import type { Buckets, MatKey } from './types'

const SCRATCH = new THREE.Matrix4()

export function buildHouse(spec: HouseSpec, buckets: Buckets, base: THREE.Matrix4): void {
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

  const doorX = spec.shoji ? 0 : w / 5
  const zf = d / 2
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
  put('stone', UNIT_BOX, 0, -0.45, 0, { s: [w + 1.5, 0.9, d + 1.5] })
  put('stone', UNIT_BOX, 0, -0.07, 0, { s: [w + 1.72, 0.14, d + 1.72] })
  for (const fx of [-0.3, -0.1, 0.13, 0.33]) {
    put('stone', UNIT_BOX, w * fx, -0.3, zf + 0.78, { s: [0.62, 0.34, 0.2] })
  }

  // ── 敷居 + 漆喰壁
  put('woodDark', UNIT_BOX, 0, 0.08, 0, { s: [w + 0.34, 0.16, d + 0.34] })
  put('plaster', UNIT_BOX, 0, wallH / 2, 0, { s: [w - 0.08, wallH, d - 0.08] })

  // ── 木骨（corner + 中間柱）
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
    put('woodDark', UNIT_BOX, ox, postH / 2, oz, { s: [0.26, postH, 0.26] })
  }

  // ── 貫（水平帯）3段
  for (const y of [1.05, wallH - 0.42]) {
    put('wood', UNIT_BOX, 0, y, zf + 0.03, { s: [w + 0.3, 0.15, 0.13] })
    put('wood', UNIT_BOX, 0, y, -(zf + 0.03), { s: [w + 0.3, 0.15, 0.13] })
    put('wood', UNIT_BOX, w / 2 + 0.03, y, 0, { s: [0.13, 0.15, d + 0.3] })
    put('wood', UNIT_BOX, -(w / 2 + 0.03), y, 0, { s: [0.13, 0.15, d + 0.3] })
  }
  put('wood', UNIT_BOX, 0, 2.05, zf + 0.03, { s: [w + 0.3, 0.12, 0.12] })
  put('wood', UNIT_BOX, 0, 2.05, -(zf + 0.03), { s: [w + 0.3, 0.12, 0.12] })

  // ── 妻壁三角形 + 妻の通気口
  const gableH = ridgeH - wallH - 0.05
  for (const gx of [w / 2 - 0.09, -(w / 2 - 0.09)]) {
    put('plaster', GABLE_TRI, gx, wallH, 0, { s: [0.18, gableH, d * 0.98] })
    put('woodDark', UNIT_BOX, gx + (gx > 0 ? 0.1 : -0.1), wallH + gableH * 0.32, 0, {
      s: [0.07, 0.34, 0.55],
    })
  }

  // ── 屋根（切妻・大きな軒）
  put(roofKey, UNIT_BOX, 0, midY, run / 2, { rx: alpha, s: [roofW, thick, slant] })
  put(roofKey, UNIT_BOX, 0, midY, -(run / 2), { rx: -alpha, s: [roofW, thick, slant] })
  if (roof === 'tile') {
    // 棟（2段）+ 瓦の段差表現
    put('tile', UNIT_BOX, 0, ridgeH + 0.08, 0, { s: [roofW + 0.1, 0.16, 0.34] })
    put('tile', UNIT_BOX, 0, ridgeH + 0.22, 0, { s: [w + 0.2, 0.14, 0.22] })
    for (const t of [0.45, 0.75]) {
      const cy = ridgeH - rise * t + Math.cos(alpha) * 0.1
      const cz = run * t + Math.sin(alpha) * 0.1
      put('tile', UNIT_BOX, 0, cy, cz, { rx: alpha, s: [roofW, 0.07, 0.3] })
      put('tile', UNIT_BOX, 0, cy, -cz, { rx: -alpha, s: [roofW, 0.07, 0.3] })
    }
  } else {
    // 茅葺: 厚い屋根 + 丸い棟
    put('thatch', UNIT_BOX, 0, ridgeH + 0.16, 0, { s: [roofW + 0.2, 0.44, 0.62] })
    put('thatch', UNIT_BOX, 0, ridgeH + 0.44, 0, { s: [w + 0.4, 0.26, 0.36] })
  }
  // 軒天・桁 + 破風板
  for (const sz of [1, -1]) {
    put('wood', UNIT_BOX, 0, eaveY - thick / 2 - 0.03, sz * (run - 0.06), { s: [roofW, 0.12, 0.1] })
    put('wood', UNIT_BOX, 0, eaveY - 0.18, sz * (run - 0.3), { s: [roofW - 0.3, 0.12, 0.12] })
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

  // ── 障子（前面）または戸
  if (spec.shoji) {
    const shW = Math.min(w - 1.4, 3.6)
    const panelH = 1.9
    const panelY = 0.18 + panelH / 2
    const panelW = shW / 3
    for (let i = 0; i < 3; i++) {
      put('plaster', UNIT_BOX, -shW / 2 + panelW * (i + 0.5), panelY, zf, {
        s: [panelW - 0.07, panelH, 0.05],
      })
    }
    for (let i = 0; i <= 3; i++) {
      put('woodDark', UNIT_BOX, -shW / 2 + panelW * i, panelY, zf + 0.03, {
        s: [0.08, panelH + 0.12, 0.1],
      })
    }
    put('woodDark', UNIT_BOX, 0, panelY + panelH / 2 + 0.08, zf + 0.03, { s: [shW + 0.16, 0.1, 0.1] })
    put('woodDark', UNIT_BOX, 0, panelY - panelH / 2 - 0.08, zf + 0.03, { s: [shW + 0.16, 0.1, 0.1] })
  } else {
    put('woodDark', UNIT_BOX, doorX, 1.15, zf + 0.02, { s: [0.95, 1.98, 0.07] })
    put('wood', UNIT_BOX, doorX, 2.28, zf + 0.05, { s: [1.15, 0.12, 0.1] })
  }

  // ── 側面の窓
  for (const sx of [1, -1]) {
    put('woodDark', UNIT_BOX, sx * (w / 2 + 0.01), 1.75, d / 6, { s: [0.08, 0.85, 1.15] })
    put('plaster', UNIT_BOX, sx * (w / 2 + 0.04), 1.75, d / 6, { s: [0.05, 0.7, 1.0] })
  }

  // ── 縁側 + 手すり
  if (spec.engawa) {
    const ew = w * 0.86
    put('wood', UNIT_BOX, 0, -0.03, zf + 0.68, { s: [ew, 0.1, 1.25] })
    put('woodDark', UNIT_BOX, 0, -0.16, zf + 1.18, { s: [ew, 0.12, 0.12] })
    for (const ox of [-ew * 0.4, 0, ew * 0.4]) {
      put('woodDark', UNIT_BOX, ox, -0.32, zf + 1.18, { s: [0.12, 0.55, 0.12] })
    }
  }
  if (spec.railing) {
    const ew = w * 0.86
    const rz = zf + 1.24
    put('woodDark', UNIT_BOX, 0, 0.52, rz, { s: [ew, 0.07, 0.09] })
    for (const ox of [-ew * 0.42, -ew * 0.14, ew * 0.14, ew * 0.42]) {
      put('woodDark', UNIT_BOX, ox, 0.27, rz, { s: [0.06, 0.5, 0.06] })
    }
  }

  // ── 玄関の石段
  const stepZ = spec.engawa ? zf + 1.62 : zf + 0.95
  put('stone', UNIT_BOX, doorX, -0.27, stepZ, { s: [1.1, 0.18, 0.45] })
  put('stone', UNIT_BOX, doorX, -0.49, stepZ + 0.4, { s: [1.1, 0.18, 0.45] })
}
