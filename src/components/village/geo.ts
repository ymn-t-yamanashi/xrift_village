/**
 * 集落ジオメトリユーティリティ
 *
 * 共有ユニット geometry + 軽量マージバケット。
 * パーツ geometry をマテリアル毎に 1 つの BufferGeometry へ合并し、
 * ドローコールを最小化する。サードパーティアドオンは不使用。
 */

import * as THREE from 'three'
import { addWorldUVs } from '../../utils/worlduv'

export type Vec3 = readonly [number, number, number]

export interface Xform {
  rx?: number
  ry?: number
  rz?: number
  s?: Vec3
}

const UNIT_SCALE: Vec3 = [1, 1, 1]

/** 村テクスチャ密度: 0.5 UV/m（1タイル = 2m） */
export const VILLAGE_UV_PER_M = 0.5

const _euler = new THREE.Euler()
const _quat = new THREE.Quaternion()
const _pos = new THREE.Vector3()
const _scale = new THREE.Vector3()

/** 共有ユニット geometry（全パーツでスケーリングして再利用） */
export const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1)
export const UNIT_CYL12 = new THREE.CylinderGeometry(0.5, 0.5, 1, 12)
export const UNIT_CYL8 = new THREE.CylinderGeometry(0.5, 0.5, 1, 8)

function triGeometry(vertices: readonly number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices.slice(), 3))
  g.computeVertexNormals()
  return g
}

/**
 * 妻壁三角形（ユニット）: 底 y=0・z∈[-0.5,0.5]、頂点 (0,1,0)、x∈[-0.5,0.5]。
 * (厚み, 妻の高さ, 奥行き) にスケーリングして家の ±x 端に置く。
 */
export const GABLE_TRI = triGeometry([
  // +x 面
  0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 1, 0,
  // -x 面
  -0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 1, 0,
  // 底
  -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5,
  -0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5,
  // +z 斜面
  -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0,
  -0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0,
  // -z 斜面
  0.5, 0, -0.5, -0.5, 0, -0.5, -0.5, 1, 0,
  0.5, 0, -0.5, -0.5, 1, 0, 0.5, 1, 0,
])

/**
 * ピラミッド屋根（ユニット）: 底面 1×1 を y=0 の XZ 平面に、頂点 (0,1,0)。
 * 祠の入母屋屋根と石灯籠の笠に使う。
 */
export const PYRAMID = triGeometry([
  0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, 0,
  0.5, 0, 0.5, 0.5, 0, -0.5, 0, 1, 0,
  -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0,
  -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0,
  -0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5,
  -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5,
])

/** 位置・回転・スケールを合成して Matrix4 を返す */
export function xform(px: number, py: number, pz: number, x: Xform = {}): THREE.Matrix4 {
  _euler.set(x.rx ?? 0, x.ry ?? 0, x.rz ?? 0, 'YXZ')
  _quat.setFromEuler(_euler)
  _pos.set(px, py, pz)
  const s = x.s ?? UNIT_SCALE
  _scale.set(s[0], s[1], s[2])
  return new THREE.Matrix4().compose(_pos, _quat, _scale)
}

/** 2点 a→b を結ぶセグメント行列（長軸 = ローカルX、傾斜含む、断面 cross=[高さ,奥行き]） */
export function segment(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cross: readonly [number, number],
): THREE.Matrix4 {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const len = Math.hypot(dx, dy, dz)
  const ry = Math.atan2(-dz, dx)
  const rz = Math.atan2(dy, Math.hypot(dx, dz))
  return xform((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, { ry, rz, s: [len, cross[0], cross[1]] })
}

/** 地面 y・yaw でワールド配置のベース行列を返す */
export function worldBase(x: number, y: number, z: number, ry: number): THREE.Matrix4 {
  _euler.set(0, ry, 0)
  _quat.setFromEuler(_euler)
  _pos.set(x, y, z)
  _scale.set(1, 1, 1)
  return new THREE.Matrix4().compose(_pos, _quat, _scale)
}

/**
 * マージバケット: add() で変換済み geometry の頂点/法線を蓄積し、
 * build() で単一の非インデックス BufferGeometry にする。
 */
export class GeoBucket {
  private readonly pos: number[] = []
  private readonly nrm: number[] = []
  /** 追加された三角形数（集計用） */
  triangles = 0

  add(src: THREE.BufferGeometry, m?: THREE.Matrix4): void {
    const g = src.index !== null ? src.toNonIndexed() : src.clone()
    if (m) g.applyMatrix4(m)
    const p = g.getAttribute('position') as THREE.BufferAttribute
    const n = g.getAttribute('normal') as THREE.BufferAttribute
    const pa = p.array as ArrayLike<number>
    const na = n.array as ArrayLike<number>
    for (let i = 0; i < pa.length; i++) {
      this.pos.push(pa[i])
      this.nrm.push(na[i])
    }
    this.triangles += p.count / 3
    g.dispose()
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3))
    addWorldUVs(g, VILLAGE_UV_PER_M)
    g.computeBoundingSphere()
    return g
  }
}
