/**
 * 物理collider用 trimesh データ
 *
 * 減衰版（128セグメント / 32,768三角形）の格子を getTerrainHeight で変位させ、
 * position / index 配列を取り出す。メッシュとして描画せず（非表示）、
 * TrimeshCollider の args に渡す。
 * 巻き順（三角形の面方向）は PlaneGeometry + rotateX(-π/2) と同一で、法線は +y。
 */

import { WORLD } from '../../constants'
import { getTerrainHeight } from '../../terrain/heightfield'

export interface TrimeshData {
  vertices: Float32Array
  indices: Uint32Array
}

/** segments: 1辺の分割数（128 → 129×129頂点 / 32,768三角形） */
export function buildTerrainCollider(segments: number): TrimeshData {
  const n = segments + 1
  const step = WORLD.size / segments
  const vertices = new Float32Array(n * n * 3)
  let p = 0
  for (let iz = 0; iz < n; iz++) {
    const z = -WORLD.half + iz * step
    for (let ix = 0; ix < n; ix++) {
      const x = -WORLD.half + ix * step
      vertices[p++] = x
      vertices[p++] = getTerrainHeight(x, z)
      vertices[p++] = z
    }
  }

  const indices = new Uint32Array(segments * segments * 6)
  let t = 0
  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * n + ix
      // PlaneGeometry と同じ分割: (a, a+n, a+1) と (a+n, a+n+1, a+1)
      indices[t++] = a
      indices[t++] = a + n
      indices[t++] = a + 1
      indices[t++] = a + n
      indices[t++] = a + n + 1
      indices[t++] = a + 1
    }
  }

  return { vertices, indices }
}
