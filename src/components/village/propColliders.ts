/**
 * props の collider spec（ワールド box）
 *
 * props.ts の配置（手動リスト）に対応する当たり判定を導出する。
 * すべて getTerrainHeight 参照・決定論的（rand 消費なし）。
 * フェンス系は区間をサンプリングして地形高低の範囲をカバーする。
 */

import { getTerrainHeight } from '../../terrain/heightfield'
import type { WorldBox } from './types'

function box(
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
): WorldBox {
  return {
    position: [cx, cy, cz],
    rotation: [0, 0, 0],
    halfExtents: [hx, hy, hz],
  }
}

/** 区間 (ax,az)-(bx,bz) の地形高 min/max をサンプリング */
function groundRange(
  ax: number, az: number, bx: number, bz: number,
): { minG: number; maxG: number } {
  const len = Math.hypot(bx - ax, bz - az)
  const n = Math.max(2, Math.ceil(len / 2))
  let minG = Number.POSITIVE_INFINITY
  let maxG = Number.NEGATIVE_INFINITY
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const g = getTerrainHeight(ax + (bx - ax) * t, az + (bz - az) * t)
    if (g < minG) minG = g
    if (g > maxG) maxG = g
  }
  return { minG, maxG }
}

/** 石垣 1本: 本体 local y ∈ [−0.3, h−0.08]（props.ts と同一形状） */
function stoneWallBox(
  ax: number, az: number, bx: number, bz: number, h: number,
): WorldBox {
  const ya = getTerrainHeight(ax, az)
  const yb = getTerrainHeight(bx, bz)
  const cy = (ya + yb) / 2 + (h - 0.38) / 2
  const hy = (h + 0.22) / 2
  const len = Math.hypot(bx - ax, bz - az)
  if (Math.abs(bx - ax) >= Math.abs(bz - az)) {
    return box((ax + bx) / 2, cy, (az + bz) / 2, len / 2, hy, 0.31)
  }
  return box((ax + bx) / 2, cy, (az + bz) / 2, 0.31, hy, len / 2)
}

/** フェンス 1区画: 地形範囲 + 支柱高さぶん塞ぐ薄い box */
function fenceBox(
  ax: number, az: number, bx: number, bz: number, topAboveGround: number,
): WorldBox {
  const { minG, maxG } = groundRange(ax, az, bx, bz)
  const y0 = minG - 0.1
  const y1 = maxG + topAboveGround
  const len = Math.hypot(bx - ax, bz - az)
  if (Math.abs(bx - ax) >= Math.abs(bz - az)) {
    return box((ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2, len / 2, (y1 - y0) / 2, 0.09)
  }
  return box((ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2, 0.09, (y1 - y0) / 2, len / 2)
}

export function createPropColliderSpecs(): WorldBox[] {
  const out: WorldBox[] = []
  const g = (x: number, z: number): number => getTerrainHeight(x, z)

  // わら俵（331,127）クラスタ: 下2+上1（上面≈g+2.0）
  out.push(box(331, g(331, 127) + 1.0, 127, 1.35, 1.0, 1.35))

  // カカシ ×2（支柱のみ・腕木は頭上）
  out.push(box(300, g(300, 150) + 0.95, 150, 0.25, 0.95, 0.25))
  out.push(box(185, g(185, 145) + 0.95, 145, 0.25, 0.95, 0.25))

  // 水飲み trough（247,60・ry=0.5 だが外形は概ね軸整列でカバー）
  out.push(box(247, g(247, 60) + 0.33, 60, 0.98, 0.33, 0.45))

  // 干し rack（239,52.5・ry=0.3）: 柱 2 本のみ（横木は頭上 2.2）
  {
    const ry = 0.3
    const cy = g(239, 52.5) + 1.15
    const ox = 1.5 * Math.cos(ry)
    const oz = -1.5 * Math.sin(ry)
    out.push(box(239 + ox, cy, 52.5 + oz, 0.12, 1.15, 0.12))
    out.push(box(239 - ox, cy, 52.5 - oz, 0.12, 1.15, 0.12))
  }

  // 石垣 ×4（家1の庭 + 家8の菜園3辺）
  out.push(stoneWallBox(210, 18, 226, 18, 0.95))
  out.push(stoneWallBox(310, 78, 332, 78, 1.05))
  out.push(stoneWallBox(332, 62, 332, 78, 1.05))
  out.push(stoneWallBox(310, 62, 310, 72, 1.05))

  // 金網フェンス ×3（支柱上面≈g+1.4、ワイヤー≈g+1.34）
  out.push(fenceBox(242, 87.5, 262, 87.5, 1.45))
  out.push(fenceBox(326, 133, 340, 133, 1.45))
  out.push(fenceBox(158, 86, 174, 86, 1.45))

  // 竹垣 ×2（竹柱上面≈g+1.64）
  out.push(fenceBox(263, 51, 273, 51, 1.7))
  out.push(fenceBox(325, 12, 325, 24, 1.7))

  return out
}
