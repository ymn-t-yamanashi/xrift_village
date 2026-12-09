/**
 * 集落propsビルダー
 *
 * わら俵 / カカシ / 水飲みtrough / 干しrack / 石垣 / 金網フェンス / 竹垣。
 * 配置は手動リスト + seeded jitter（mulberry32 + 固定シード）。
 * 接地はすべて getTerrainHeight 参照（浮き禁止）。
 */

import * as THREE from 'three'
import { WORLD } from '../../constants'
import { getTerrainHeight } from '../../terrain/heightfield'
import { mulberry32 } from '../../terrain/noise'
import { segment, UNIT_BOX, UNIT_CYL8, UNIT_CYL12, worldBase, xform, type Xform } from './geo'
import type { Buckets, MatKey } from './types'

const SCRATCH = new THREE.Matrix4()

type Put = (
  key: MatKey,
  geo: THREE.BufferGeometry,
  px: number,
  py: number,
  pz: number,
  x?: Xform,
) => void

function makePut(buckets: Buckets, base: THREE.Matrix4): Put {
  return (key, geo, px, py, pz, x) => {
    SCRATCH.multiplyMatrices(base, xform(px, py, pz, x))
    buckets[key].add(geo, SCRATCH)
  }
}

/** 地面 y に接地したベース行列 */
function groundBase(x: number, z: number, ry: number): THREE.Matrix4 {
  return worldBase(x, getTerrainHeight(x, z), z, ry)
}

/** わら俵 3本（円柱、2本下 + 1本積み上げ）: 畑 (331,127) 付近 */
function buildStrawBales(buckets: Buckets, rand: () => number): void {
  const cx = 331
  const cz = 127
  const theta = 0.3 + (rand() - 0.5) * 0.6
  const perpX = -Math.sin(theta)
  const perpZ = Math.cos(theta)
  const spots: ReadonlyArray<readonly [number, number, number]> = [
    [cx - perpX * 0.62, cz - perpZ * 0.62, 0],
    [cx + perpX * 0.62, cz + perpZ * 0.62, 0],
    [cx, cz, 1],
  ]
  for (const [x, z, stack] of spots) {
    const y = getTerrainHeight(x, z) + 0.55 + stack * 0.88
    buckets.straw.add(
      UNIT_CYL12,
      xform(x, y, z, { ry: -theta, rz: Math.PI / 2, s: [1.1, 1.3, 1.1] }),
    )
  }
}

/** カカシ: 支柱 + 腕木 + 着衣 + 藁の頭 + 笠 */
function buildScarecrow(buckets: Buckets, x: number, z: number, ry: number): void {
  const put = makePut(buckets, groundBase(x, z, ry))
  put('woodDark', UNIT_BOX, 0, 0.9, 0, { s: [0.09, 1.9, 0.09] })
  put('woodDark', UNIT_BOX, 0, 1.32, 0, { s: [1.5, 0.08, 0.08] })
  put('wood', UNIT_BOX, 0, 1.0, 0, { s: [0.55, 0.75, 0.22] })
  put('wood', UNIT_BOX, -0.68, 1.1, 0, { s: [0.16, 0.52, 0.14] })
  put('wood', UNIT_BOX, 0.68, 1.1, 0, { s: [0.16, 0.52, 0.14] })
  put('straw', UNIT_BOX, -0.7, 0.86, 0, { s: [0.11, 0.14, 0.11] })
  put('straw', UNIT_BOX, 0.7, 0.86, 0, { s: [0.11, 0.14, 0.11] })
  put('straw', UNIT_CYL8, 0, 1.6, 0, { s: [0.32, 0.3, 0.32] })
  put('thatch', UNIT_CYL12, 0, 1.78, 0, { s: [0.7, 0.07, 0.7] })
}

/** 水飲み trough（木）: 台 + 側板 + 脚 */
function buildTrough(buckets: Buckets, x: number, z: number, ry: number): void {
  const put = makePut(buckets, groundBase(x, z, ry))
  put('wood', UNIT_BOX, 0, 0.25, 0, { s: [1.9, 0.12, 0.75] })
  put('wood', UNIT_BOX, 0, 0.48, 0.33, { s: [1.9, 0.36, 0.09] })
  put('wood', UNIT_BOX, 0, 0.48, -0.33, { s: [1.9, 0.36, 0.09] })
  put('wood', UNIT_BOX, 0.905, 0.48, 0, { s: [0.09, 0.36, 0.75] })
  put('wood', UNIT_BOX, -0.905, 0.48, 0, { s: [0.09, 0.36, 0.75] })
  for (const [ox, oz] of [
    [-0.72, -0.26],
    [0.72, -0.26],
    [-0.72, 0.26],
    [0.72, 0.26],
  ] as const) {
    put('woodDark', UNIT_BOX, ox, 0.09, oz, { s: [0.15, 0.22, 0.15] })
  }
}

/** 干しrack（家3隣）: 柱2 + 横木2 + 干し物 */
function buildDryingRack(buckets: Buckets, x: number, z: number, ry: number): void {
  const put = makePut(buckets, groundBase(x, z, ry))
  for (const sx of [1, -1]) {
    put('woodDark', UNIT_BOX, sx * 1.5, 1.15, 0, { s: [0.14, 2.3, 0.14] })
  }
  put('wood', UNIT_BOX, 0, 2.2, 0, { s: [3.4, 0.12, 0.12] })
  put('wood', UNIT_BOX, 0, 1.72, 0, { s: [3.1, 0.09, 0.09] })
  for (const hx of [-1.05, 0.1, 1.15]) {
    put('straw', UNIT_BOX, hx, 1.72, 0, { s: [0.55, 0.9, 0.07] })
  }
  for (const hx of [-0.5, 0.62]) {
    put('plaster', UNIT_BOX, hx, 1.8, 0, { s: [0.5, 0.78, 0.06] })
  }
}

/** 石垣: 本体石 + 冠石 + 突き出し石（rand は消費順が固定されること） */
function buildStoneWall(
  buckets: Buckets,
  ax: number, az: number, bx: number, bz: number,
  h: number,
  rand: () => number,
): void {
  const ya = getTerrainHeight(ax, az)
  const yb = getTerrainHeight(bx, bz)
  const dx = bx - ax
  const dz = bz - az
  const len = Math.hypot(dx, dz)
  const ry = Math.atan2(-dz, dx)
  const put = makePut(buckets, worldBase((ax + bx) / 2, (ya + yb) / 2, (az + bz) / 2, ry))
  put('stone', UNIT_BOX, 0, h / 2 - 0.3, 0, { s: [len, h, 0.5] })
  put('stone', UNIT_BOX, 0, h - 0.19, 0, { s: [len + 0.16, 0.22, 0.62] })
  const n = Math.max(2, Math.floor(len / 2.4))
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n
    const ox = (t - 0.5) * len
    const oy = h / 2 - 0.3 + (rand() - 0.5) * (h * 0.5)
    put('stone', UNIT_BOX, ox, oy, 0.27 + rand() * 0.03, {
      ry: (rand() - 0.5) * 0.3,
      s: [0.5 + rand() * 0.2, 0.3, 0.14],
    })
  }
}

/** 金網フェンス 1区画: コン柱 + 水平ワイヤー4本（柱は個別に接地） */
function buildWireFence(buckets: Buckets, ax: number, az: number, bx: number, bz: number): void {
  const dx = bx - ax
  const dz = bz - az
  const len = Math.hypot(dx, dz)
  const n = Math.max(2, Math.round(len / 2.6) + 1)
  const xs: number[] = []
  const zs: number[] = []
  const gs: number[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const x = ax + dx * t
    const z = az + dz * t
    const g = getTerrainHeight(x, z)
    xs.push(x)
    zs.push(z)
    gs.push(g)
    buckets.concrete.add(UNIT_BOX, xform(x, g + 0.62, z, { s: [0.13, 1.55, 0.13] }))
  }
  for (let i = 0; i < n - 1; i++) {
    for (const off of [0.38, 0.7, 1.02, 1.32]) {
      const m = segment(
        xs[i], gs[i] + off, zs[i],
        xs[i + 1], gs[i + 1] + off, zs[i + 1],
        [0.04, 0.04],
      )
      buckets.concrete.add(UNIT_BOX, m)
    }
  }
}

/** 竹垣: 竹柱（間隔0.42m）+ 横竹2本 */
function buildBambooFence(buckets: Buckets, ax: number, az: number, bx: number, bz: number): void {
  const dx = bx - ax
  const dz = bz - az
  const len = Math.hypot(dx, dz)
  const n = Math.max(2, Math.round(len / 0.42) + 1)
  const xs: number[] = []
  const zs: number[] = []
  const gs: number[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    const x = ax + dx * t
    const z = az + dz * t
    const g = getTerrainHeight(x, z)
    xs.push(x)
    zs.push(z)
    gs.push(g)
    buckets.bamboo.add(UNIT_CYL8, xform(x, g + 0.78, z, { s: [0.11, 1.72, 0.11] }))
  }
  for (let i = 0; i < n - 1; i++) {
    for (const off of [0.45, 1.25]) {
      const m = segment(
        xs[i], gs[i] + off, zs[i],
        xs[i + 1], gs[i + 1] + off, zs[i + 1],
        [0.07, 0.07],
      )
      buckets.bamboo.add(UNIT_BOX, m)
    }
  }
}

/** props 数（祠を除く） */
export const PROP_COUNT = 16

export function buildProps(buckets: Buckets): void {
  const rand = mulberry32(WORLD.seed + 2024)
  buildStrawBales(buckets, rand) // 3
  buildScarecrow(buckets, 300, 150, rand() * Math.PI * 2) // lowland 2
  buildScarecrow(buckets, 185, 145, rand() * Math.PI * 2)
  buildTrough(buckets, 247, 60, 0.5) // 集落の水飲み
  buildDryingRack(buckets, 239, 52.5, 0.3) // 家3（232,48）隣
  // 石垣: 家1の庭 + 段丘縁の家8の菜園（3辺）
  buildStoneWall(buckets, 210, 18, 226, 18, 0.95, rand)
  buildStoneWall(buckets, 310, 78, 332, 78, 1.05, rand)
  buildStoneWall(buckets, 332, 62, 332, 78, 1.05, rand)
  buildStoneWall(buckets, 310, 62, 310, 72, 1.05, rand)
  // 金網フェンス 3区画
  buildWireFence(buckets, 242, 87.5, 262, 87.5) // 道沿いの家7の庭
  buildWireFence(buckets, 326, 133, 340, 133) // わら俵の畑
  buildWireFence(buckets, 158, 86, 174, 86) // 集落入口（SPAWN 付近）
  // 竹垣 2軒（家4・家9）
  buildBambooFence(buckets, 263, 51, 273, 51)
  buildBambooFence(buckets, 325, 12, 325, 24)
}
