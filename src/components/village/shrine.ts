/**
 * 祠ビルダー（SHRINE (300,-140) の丘上）
 *
 * getTerrainHeight / getTerrainGradient で地形高さと downslope 方向を
 * サンプリングし、入口（鳥居・石段）を downslope 方面へ向ける。
 * 構成: 石基 + 方丈 + 入母屋 roof + tiny torii + 石灯籠2 + 石段。
 * _landmark として視認可能な規模（hand-limited）。
 */

import * as THREE from 'three'
import { SHRINE, VILLAGE } from '../../constants'
import { getTerrainGradient, getTerrainHeight } from '../../terrain/heightfield'
import { PYRAMID, UNIT_BOX, UNIT_CYL8, worldBase, xform, type Xform } from './geo'
import type { Buckets, MatKey, WorldBox } from './types'

const SCRATCH = new THREE.Matrix4()

/** downslope 方向 → yaw（local +z =  downhilll） */
function shrineFacing(): number {
  const cx = SHRINE.cx
  const cz = SHRINE.cz
  const groundY = getTerrainHeight(cx, cz)
  let bestX = 0
  let bestZ = -1
  let bestY = Number.POSITIVE_INFINITY
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    const dx = Math.sin(a)
    const dz = Math.cos(a)
    const y = getTerrainHeight(cx + dx * 20, cz + dz * 20)
    if (y < bestY) {
      bestY = y
      bestX = dx
      bestZ = dz
    }
  }
  if (groundY - bestY < 0.05) {
    const [gx, gz] = getTerrainGradient(cx, cz, 3)
    if (Math.hypot(gx, gz) > 1e-4) {
      bestX = -gx
      bestZ = -gz
    } else {
      bestX = VILLAGE.cx - cx
      bestZ = VILLAGE.cz - cz
    }
  }
  const len = Math.hypot(bestX, bestZ) || 1
  return Math.atan2(bestX / len, bestZ / len)
}

export function buildShrine(buckets: Buckets): void {
  const cx = SHRINE.cx
  const cz = SHRINE.cz
  const groundY = getTerrainHeight(cx, cz)
  const base = worldBase(cx, groundY, cz, shrineFacing())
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

  // ── 石基（2段）+ 床
  put('stone', UNIT_BOX, 0, 0.2, 0, { s: [5.0, 1.2, 5.0] })
  put('stone', UNIT_BOX, 0, 0.98, 0, { s: [4.2, 0.36, 4.2] })
  put('wood', UNIT_BOX, 0, 1.22, 0, { s: [4.0, 0.12, 4.0] })

  // ── 社（方丈）
  put('plaster', UNIT_BOX, 0, 2.33, 0, { s: [2.9, 2.1, 2.9] })
  for (const [ox, oz] of [
    [1.45, 1.45],
    [-1.45, 1.45],
    [1.45, -1.45],
    [-1.45, -1.45],
  ] as const) {
    put('woodDark', UNIT_BOX, ox, 2.43, oz, { s: [0.2, 2.3, 0.2] })
  }
  put('wood', UNIT_BOX, 0, 3.2, 1.48, { s: [3.06, 0.13, 0.11] })
  put('wood', UNIT_BOX, 0, 3.2, -1.48, { s: [3.06, 0.13, 0.11] })
  put('wood', UNIT_BOX, 1.48, 3.2, 0, { s: [0.11, 0.13, 3.06] })
  put('wood', UNIT_BOX, -1.48, 3.2, 0, { s: [0.11, 0.13, 3.06] })
  put('woodDark', UNIT_BOX, 0, 2.155, 1.49, { s: [1.05, 1.75, 0.08] })
  put('wood', UNIT_BOX, 0, 2.5, 1.53, { s: [0.95, 0.06, 0.05] })
  for (const sx of [1, -1]) {
    put('woodDark', UNIT_BOX, sx * 1.49, 2.5, 0, { s: [0.07, 0.72, 0.95] })
    put('plaster', UNIT_BOX, sx * 1.52, 2.5, 0, { s: [0.05, 0.56, 0.78] })
  }

  // ── 入母屋 roof + 桁 + 宝頂
  put('tile', PYRAMID, 0, 3.38, 0, { s: [4.5, 1.5, 4.5] })
  put('woodDark', UNIT_BOX, 0, 3.36, 2.25, { s: [4.5, 0.12, 0.1] })
  put('woodDark', UNIT_BOX, 0, 3.36, -2.25, { s: [4.5, 0.12, 0.1] })
  put('woodDark', UNIT_BOX, 2.25, 3.36, 0, { s: [0.1, 0.12, 4.5] })
  put('woodDark', UNIT_BOX, -2.25, 3.36, 0, { s: [0.1, 0.12, 4.5] })
  put('stone', UNIT_BOX, 0, 4.92, 0, { s: [0.34, 0.12, 0.34] })
  put('woodDark', UNIT_BOX, 0, 5.08, 0, { s: [0.16, 0.36, 0.16] })

  // ── 石段（downslope へ下る）+ 飛石
  put('stone', UNIT_BOX, 0, 0.62, 2.72, { s: [2.0, 0.24, 0.55] })
  put('stone', UNIT_BOX, 0, 0.38, 3.22, { s: [2.0, 0.24, 0.55] })
  put('stone', UNIT_BOX, 0, 0.14, 3.72, { s: [2.0, 0.24, 0.55] })
  put('stone', UNIT_BOX, 0, -0.1, 4.22, { s: [2.0, 0.24, 0.55] })
  put('stone', UNIT_BOX, 0.12, -0.02, 4.95, { s: [0.8, 0.14, 0.55] })
  put('stone', UNIT_BOX, -0.18, -0.02, 5.6, { s: [0.8, 0.14, 0.55] })

  // ── tiny torii
  put('woodDark', UNIT_CYL8, 0.9, 1.22, 6.4, { s: [0.2, 2.6, 0.2] })
  put('woodDark', UNIT_CYL8, -0.9, 1.22, 6.4, { s: [0.2, 2.6, 0.2] })
  put('woodDark', UNIT_BOX, 0, 2.6, 6.4, { s: [2.7, 0.17, 0.26] })
  put('woodDark', UNIT_BOX, 0, 2.44, 6.4, { s: [2.5, 0.13, 0.21] })
  put('woodDark', UNIT_BOX, 0, 1.98, 6.4, { s: [2.1, 0.14, 0.18] })
  put('woodDark', UNIT_BOX, 0, 2.2, 6.4, { s: [0.13, 0.34, 0.13] })

  // ── 石灯籠 ×2
  for (const sx of [1, -1]) {
    const lx = sx * 1.75
    const lz = 4.9
    put('stone', UNIT_BOX, lx, 0.08, lz, { s: [0.56, 0.22, 0.56] })
    put('stone', UNIT_CYL8, lx, 0.49, lz, { s: [0.19, 0.6, 0.19] })
    put('stone', UNIT_BOX, lx, 0.855, lz, { s: [0.48, 0.13, 0.48] })
    put('stone', UNIT_BOX, lx, 1.1, lz, { s: [0.38, 0.36, 0.38] })
    put('stone', PYRAMID, lx, 1.28, lz, { s: [0.66, 0.28, 0.66] })
    put('stone', UNIT_BOX, lx, 1.6, lz, { s: [0.1, 0.15, 0.1] })
  }
}

/**
 * 祠の collider spec（ワールド box）
 *
 * buildShrine と同じ base（groundY + shrineFacing）でローカル box を
 * ワールド化する。対象: 石基+社（まとめて 1 box）/ 鳥居柱×2 / 石灯籠×2 /
 * 石段×4 / 飛石×2。屋根は到達不能な高さにあるため対象外。
 */
export function createShrineColliderSpecs(): WorldBox[] {
  const cx = SHRINE.cx
  const cz = SHRINE.cz
  const groundY = getTerrainHeight(cx, cz)
  const facing = shrineFacing()
  const base = worldBase(cx, groundY, cz, facing)
  const out: WorldBox[] = []
  const push = (
    lx: number, ly: number, lz: number,
    hx: number, hy: number, hz: number,
  ): void => {
    const p = new THREE.Vector3(lx, ly, lz).applyMatrix4(base)
    out.push({
      position: [p.x, p.y, p.z],
      rotation: [0, facing, 0],
      halfExtents: [hx, hy, hz],
    })
  }
  // 石基（2段）+ 床 + 社本体（local y −0.4..3.38 を一括カバー）
  push(0, 1.49, 0, 2.5, 1.89, 2.5)
  // 鳥居柱 ×2
  push(0.9, 1.22, 6.4, 0.14, 1.3, 0.14)
  push(-0.9, 1.22, 6.4, 0.14, 1.3, 0.14)
  // 石灯籠 ×2
  push(1.75, 0.8, 4.9, 0.34, 0.8, 0.34)
  push(-1.75, 0.8, 4.9, 0.34, 0.8, 0.34)
  // 石段 ×4 + 飛石 ×2
  push(0, 0.62, 2.72, 1.0, 0.12, 0.28)
  push(0, 0.38, 3.22, 1.0, 0.12, 0.28)
  push(0, 0.14, 3.72, 1.0, 0.12, 0.28)
  push(0, -0.1, 4.22, 1.0, 0.12, 0.28)
  push(0.12, -0.02, 4.95, 0.4, 0.07, 0.28)
  push(-0.18, -0.02, 5.6, 0.4, 0.07, 0.28)
  return out
}
