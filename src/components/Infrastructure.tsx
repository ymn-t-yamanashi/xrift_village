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
 * 物理 collider（描画なし・collider のみ、1つの固定 RigidBody にまとめる）:
 *   橋 deck + パラペット（deckSurfaceY 曲線追従の分割 box）、
 *   バス停（背板・屋根）、電柱（各柱 CylinderCollider）。
 * deck collider 上面は歩行面（deckSurfaceY + 道路表面メッシュの lift）に一致。
 */

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { CuboidCollider, CylinderCollider, RigidBody } from '@react-three/rapier'
import { createBridge, createBridgeColliderSpecs } from './infrastructure/bridge'
import { createBusStopColliderSpecs, createRoadDetails } from './infrastructure/details'
import { POLE_SPECS } from './infrastructure/layout'
import { createPoleLine } from './infrastructure/poles'

/** collider 仕様（描画ジオメトリと同一座標・決定論的） */
const BRIDGE_COLLIDERS = createBridgeColliderSpecs()
const BUS_STOP_COLLIDERS = createBusStopColliderSpecs()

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

  return (
    <>
      <primitive object={root} />
      <RigidBody type="fixed" colliders={false}>
        {/* 橋: deck + パラペット（ワールド座標の分割 box） */}
        {BRIDGE_COLLIDERS.map((c, i) => (
          <CuboidCollider
            key={`bridge-${i}`}
            args={[c.halfExtents[0], c.halfExtents[1], c.halfExtents[2]]}
            position={[c.position[0], c.position[1], c.position[2]]}
            rotation={c.rotation ? [c.rotation[0], c.rotation[1], c.rotation[2]] : [0, 0, 0]}
            friction={0.9}
          />
        ))}
        {/* バス停: 背板 + 屋根 */}
        {BUS_STOP_COLLIDERS.map((c, i) => (
          <CuboidCollider
            key={`busStop-${i}`}
            args={[c.halfExtents[0], c.halfExtents[1], c.halfExtents[2]]}
            position={[c.position[0], c.position[1], c.position[2]]}
            rotation={c.rotation ? [c.rotation[0], c.rotation[1], c.rotation[2]] : [0, 0, 0]}
            friction={0.8}
          />
        ))}
        {/* 電柱: 柱ごとに細い円柱 collider */}
        {POLE_SPECS.map((p, i) => (
          <CylinderCollider
            key={`pole-${i}`}
            args={[p.height / 2, 0.14]}
            position={[p.x, p.baseY + p.height / 2, p.z]}
            friction={0.8}
          />
        ))}
      </RigidBody>
    </>
  )
}
