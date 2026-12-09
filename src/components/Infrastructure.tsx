/**
 * Infrastructure（川橋・電柱列・電線・道路デテール）
 *
 * プロシージャル + PALETTE 色、外部アセットなし。すべて決定論的
 * （heightfield API + mulberry32 固定シード）。接地は heightfield 参照。
 *
 * ドローコール内訳（合計9・budget 30 以内）:
 *   橋: concrete / roadSurface / stone の3
 *   電柱: shafts / arms / insulators の InstancedMesh 3
 *   電線: 全線 merged の1
 *   デテール: バス停1 + culvert1 の2
 *
 * 物理 collider は持たない（地形が支える）。deck は歩ける高さにある。
 */

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { createBridge } from './infrastructure/bridge'
import { createRoadDetails } from './infrastructure/details'
import { createPoleLine } from './infrastructure/poles'

export const Infrastructure = () => {
  const root = useMemo(() => {
    const group = new THREE.Group()
    group.name = 'infrastructure'
    group.add(createBridge())
    group.add(createPoleLine())
    group.add(createRoadDetails())
    return group
  }, [])

  useEffect(() => {
    return () => {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose()
      })
    }
  }, [root])

  return <primitive object={root} />
}
