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
]

export type Buckets = Record<MatKey, GeoBucket>

export function createBuckets(): Buckets {
  const out = {} as Buckets
  for (const key of MATERIAL_KEYS) {
    out[key] = new GeoBucket()
  }
  return out
}
