/**
 * 集落のマテリアルキーとマージバケット定義
 *
 * 色はすべて PALETTE（constants.ts）由来。Village.tsx が
 * キー毎に 1 マテリアルを生成し、1 キー = 1 ドローコールになる。
 */

import { GeoBucket } from './geo'

export type MatKey =
  | 'stone'
  | 'wood'
  | 'woodDark'
  | 'plaster'
  | 'tile'
  | 'thatch'
  | 'straw'
  | 'bamboo'
  | 'concrete'
  | 'glass'

export const MATERIAL_KEYS: readonly MatKey[] = [
  'stone',
  'wood',
  'woodDark',
  'plaster',
  'tile',
  'thatch',
  'straw',
  'bamboo',
  'concrete',
  'glass',
]

export type Buckets = Record<MatKey, GeoBucket>

/** ワールド空間のbox collider（CuboidCollider として描画） */
export interface WorldBox {
  position: readonly [number, number, number]
  rotation: readonly [number, number, number]
  halfExtents: readonly [number, number, number]
}

export function createBuckets(): Buckets {
  const out = {} as Buckets
  for (const key of MATERIAL_KEYS) {
    out[key] = new GeoBucket()
  }
  return out
}
