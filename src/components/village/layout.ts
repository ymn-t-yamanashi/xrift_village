/**
 * 集落の民家配置（手動リスト + seeded jitter）
 *
 * 構図:
 * - 段丘中央 (240,26 広場) に cluster 5軒（広場方面へ向く）
 * - 道沿い (|z-100|>12) に 2軒（道路方面へ向く）
 * - 段丘縁に 2軒（南の田んぼ方面へ向く）
 * jitter は mulberry32 + 固定シードで決定論的。
 */

import { WORLD } from '../../constants'
import { mulberry32 } from '../../terrain/noise'

export type RoofKind = 'tile' | 'thatch'

export interface HouseSpec {
  x: number
  z: number
  rotY: number
  w: number
  d: number
  wallH: number
  ridgeH: number
  overhang: number
  roof: RoofKind
  shoji: boolean
  engawa: boolean
  railing: boolean
}

interface BaseHouse {
  x: number
  z: number
  /** 玄関が向く先（local +z の方向） */
  faceX: number
  faceZ: number
  w: number
  d: number
  wallH: number
  ridgeH: number
  overhang: number
  roof: RoofKind
  shoji: boolean
  engawa: boolean
  railing: boolean
}

const BASE_HOUSES: readonly BaseHouse[] = [
  // ── 段丘中央 cluster（(240,26) の広場方面へ向く）
  { x: 218, z: 8, faceX: 240, faceZ: 26, w: 6.4, d: 8.0, wallH: 2.95, ridgeH: 5.8, overhang: 1.15, roof: 'tile', shoji: true, engawa: true, railing: true },
  { x: 258, z: 14, faceX: 240, faceZ: 26, w: 5.2, d: 6.4, wallH: 2.8, ridgeH: 5.2, overhang: 1.2, roof: 'thatch', shoji: false, engawa: true, railing: false },
  { x: 232, z: 48, faceX: 240, faceZ: 26, w: 5.8, d: 7.0, wallH: 2.85, ridgeH: 5.5, overhang: 1.1, roof: 'tile', shoji: true, engawa: true, railing: false },
  { x: 268, z: 44, faceX: 240, faceZ: 26, w: 4.8, d: 6.0, wallH: 2.75, ridgeH: 5.0, overhang: 1.25, roof: 'thatch', shoji: false, engawa: false, railing: false },
  { x: 200, z: 40, faceX: 240, faceZ: 26, w: 5.4, d: 6.6, wallH: 2.8, ridgeH: 5.3, overhang: 1.15, roof: 'tile', shoji: true, engawa: true, railing: false },
  // ── 道沿い（|z-100|>12、道路 (z=100) 方面へ向く）
  { x: 196, z: 78, faceX: 196, faceZ: 100, w: 6.0, d: 7.4, wallH: 2.9, ridgeH: 5.6, overhang: 1.2, roof: 'tile', shoji: true, engawa: false, railing: false },
  { x: 250, z: 82, faceX: 250, faceZ: 100, w: 5.0, d: 6.2, wallH: 2.75, ridgeH: 5.1, overhang: 1.25, roof: 'thatch', shoji: false, engawa: true, railing: false },
  // ── 段丘縁（南の田んぼ方面へ向く）
  { x: 320, z: 55, faceX: 320, faceZ: 260, w: 5.6, d: 6.8, wallH: 2.8, ridgeH: 5.4, overhang: 1.15, roof: 'tile', shoji: true, engawa: true, railing: true },
  { x: 332, z: 18, faceX: 352, faceZ: 260, w: 4.6, d: 5.8, wallH: 2.7, ridgeH: 4.9, overhang: 1.3, roof: 'thatch', shoji: false, engawa: false, railing: false },
]

export function buildHouseSpecs(): HouseSpec[] {
  const rand = mulberry32(WORLD.seed + 777)
  return BASE_HOUSES.map((b) => {
    const jx = (rand() - 0.5) * 2.4
    const jz = (rand() - 0.5) * 2.4
    const jr = (rand() - 0.5) * 0.22
    const js = 0.96 + rand() * 0.08
    return {
      x: b.x + jx,
      z: b.z + jz,
      rotY: Math.atan2(b.faceX - b.x, b.faceZ - b.z) + jr,
      w: b.w * js,
      d: b.d * js,
      wallH: b.wallH,
      ridgeH: b.ridgeH,
      overhang: b.overhang,
      roof: b.roof,
      shoji: b.shoji,
      engawa: b.engawa,
      railing: b.railing,
    }
  })
}
