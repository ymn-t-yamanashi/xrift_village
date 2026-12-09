/**
 * ワールドスケールUV生成ユーティリティ
 *
 * UVを持たない（または持ちたくない）マージ済みジオメトリに対して、
 * 三角形ごとに面法線の支配軸平面へ投影し、ワールドサイズに比例した
 * UVを生成する。これによりパーツ大小かわらずテクセル密度が一致する。
 *
 * - 非インデックス geometry 用（3頂点=1三角形）。
 * - uv属性は上書きされる。
 * - 決定論的（ノイズ不使用）。
 */
import * as THREE from 'three'

/**
 * 非インデックス BufferGeometry に uv 属性を追加する。
 * uvPerM: 1 meters あたりの UV ユニット数（例 0.5 → 2m で1タイル）。
 */
export function addWorldUVs(geo: THREE.BufferGeometry, uvPerM: number): void {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!posAttr) return
  const count = posAttr.count
  const uv = new Float32Array(count * 2)
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const e1 = new THREE.Vector3()
  const e2 = new THREE.Vector3()
  const n = new THREE.Vector3()
  for (let i = 0; i + 2 < count; i += 3) {
    a.fromBufferAttribute(posAttr, i)
    b.fromBufferAttribute(posAttr, i + 1)
    c.fromBufferAttribute(posAttr, i + 2)
    e1.subVectors(b, a)
    e2.subVectors(c, a)
    n.crossVectors(e1, e2)
    const ax = Math.abs(n.x)
    const ay = Math.abs(n.y)
    const az = Math.abs(n.z)
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? a : k === 1 ? b : c
      const o = (i + k) * 2
      if (ay >= ax && ay >= az) {
        uv[o] = p.x * uvPerM
        uv[o + 1] = p.z * uvPerM
      } else if (ax >= az) {
        uv[o] = p.z * uvPerM
        uv[o + 1] = p.y * uvPerM
      } else {
        uv[o] = p.x * uvPerM
        uv[o + 1] = p.y * uvPerM
      }
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
}
