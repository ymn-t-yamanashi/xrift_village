/**
 * インフラ用ジオメトリ構築ユーティリティ
 *
 * 小さなジオメトリを1つの BufferGeometry にマージしてドローコールを削減する。
 * 橋床のような Y(x) プロファイルに沿った押し出しヘルパも提供する。
 * three コアにのみ依存する（three/examples/jsm は禁止）。
 */

import * as THREE from 'three'
import { addWorldUVs } from '../../utils/worlduv'

/** インフラテクスチャ密度: 0.5 UV/m（1タイル = 2m） */
const INFRA_UV_PER_M = 0.5

export interface GeoPart {
  geometry: THREE.BufferGeometry
  /** 頂点カラー（任意）。異なる色のパートを1メッシュにまとめる場合に使う */
  color?: THREE.ColorRepresentation
}

/**
 * パートを非インデックスの1ジオメトリ（position/normal, 任意で color）にマージする。
 * 入力のジオメトリは所有し、破棄する。
 */
export function mergeParts(parts: readonly GeoPart[]): THREE.BufferGeometry {
  const hasColor = parts.some((part) => part.color !== undefined)
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const tmpColor = new THREE.Color()

  for (const part of parts) {
    const flat = part.geometry.index !== null ? part.geometry.toNonIndexed() : part.geometry
    const pos = flat.getAttribute('position')
    const nrm = flat.getAttribute('normal')
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i))
      if (nrm) normals.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i))
      if (hasColor) {
        tmpColor.set(part.color ?? '#ffffff')
        colors.push(tmpColor.r, tmpColor.g, tmpColor.b)
      }
    }
    flat.dispose()
  }

  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  if (normals.length > 0) out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  if (hasColor) out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  addWorldUVs(out, INFRA_UV_PER_M)
  return out
}

export interface ProfileStation {
  x: number
  yTop: number
  yBottom: number
}

/**
 * stations（x, yTop, yBottom）に沿って矩形断面（z0..z1）を押し出す。
 * 平坦法線を持つ閉じた立体（上面/下面/両側面/両端キャップ）を生成する。
 */
export function buildProfileStrip(
  stations: readonly ProfileStation[],
  z0: number,
  z1: number,
): THREE.BufferGeometry {
  const positions: number[] = []
  const push = (x: number, y: number, z: number) => positions.push(x, y, z)

  for (let i = 0; i < stations.length - 1; i += 1) {
    const a = stations[i]
    const b = stations[i + 1]
    // 上面（+y）
    push(a.x, a.yTop, z0)
    push(a.x, a.yTop, z1)
    push(b.x, b.yTop, z1)
    push(a.x, a.yTop, z0)
    push(b.x, b.yTop, z1)
    push(b.x, b.yTop, z0)
    // 下面（-y）
    push(a.x, a.yBottom, z0)
    push(b.x, b.yBottom, z1)
    push(a.x, a.yBottom, z1)
    push(a.x, a.yBottom, z0)
    push(b.x, b.yBottom, z0)
    push(b.x, b.yBottom, z1)
    // -z 側面
    push(a.x, a.yTop, z0)
    push(b.x, b.yBottom, z0)
    push(a.x, a.yBottom, z0)
    push(a.x, a.yTop, z0)
    push(b.x, b.yTop, z0)
    push(b.x, b.yBottom, z0)
    // +z 側面
    push(a.x, a.yTop, z1)
    push(a.x, a.yBottom, z1)
    push(b.x, b.yBottom, z1)
    push(a.x, a.yTop, z1)
    push(b.x, b.yBottom, z1)
    push(b.x, b.yTop, z1)
  }

  const first = stations[0]
  const last = stations[stations.length - 1]
  // -x 端キャップ
  push(first.x, first.yTop, z0)
  push(first.x, first.yBottom, z1)
  push(first.x, first.yTop, z1)
  push(first.x, first.yTop, z0)
  push(first.x, first.yBottom, z0)
  push(first.x, first.yBottom, z1)
  // +x 端キャップ
  push(last.x, last.yTop, z0)
  push(last.x, last.yTop, z1)
  push(last.x, last.yBottom, z1)
  push(last.x, last.yTop, z0)
  push(last.x, last.yBottom, z1)
  push(last.x, last.yBottom, z0)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  addWorldUVs(geo, INFRA_UV_PER_M)
  return geo
}

/** 指定位置に移動（任意でY回転）した BoxGeometry を作る */
export function boxPart(
  size: readonly [number, number, number],
  position: readonly [number, number, number],
  rotationY = 0,
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(size[0], size[1], size[2])
  if (rotationY !== 0) geo.rotateY(rotationY)
  geo.translate(position[0], position[1], position[2])
  return geo
}

/**
 * 固定 collider 仕様（ワールド座標）。
 * halfExtents は半サイズ、rotation はオイラー角 [x, y, z]（ラジアン）。
 * Infrastructure.tsx が <CuboidCollider> として描画する。
 */
export interface FixedBoxColliderSpec {
  halfExtents: readonly [number, number, number]
  position: readonly [number, number, number]
  rotation?: readonly [number, number, number]
}
