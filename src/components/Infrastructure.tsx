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
 *
 * 距離カリング（plan W1/W6）: 電柱（InstancedMesh count 圧縮）・バス停・
 * blob 影は camera 移動 >0.5m で throttle 更新（ QUALITY.infraPoleRange /
 * infraBusStopRange、live）。collider は常に有効（カリング影響なし）。
 * 電線・culvert・橋は常時表示（プラン変更 7 参照）。
 */

import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { CuboidCollider, CylinderCollider, RigidBody } from '@react-three/rapier'
import { QUALITY } from '../quality'
import { createBridge, createBridgeColliderSpecs } from './infrastructure/bridge'
import { createBlobShadows } from './infrastructure/blobShadows'
import { createBusStopColliderSpecs, createRoadDetails } from './infrastructure/details'
import { BUS_STOP, POLE_SPECS } from './infrastructure/layout'
import { createPoleLine } from './infrastructure/poles'

/** collider 仕様（描画ジオメトリと同一座標・決定論的） */
const BRIDGE_COLLIDERS = createBridgeColliderSpecs()
const BUS_STOP_COLLIDERS = createBusStopColliderSpecs()

/** カメラのワールド座標（XR 表示中は XR camera を使う） */
function cameraWorldPosition(
  gl: THREE.WebGLRenderer,
  fallbackCamera: THREE.Camera,
  out: THREE.Vector3,
): THREE.Vector3 {
  if (gl.xr.isPresenting) {
    const xrCamera = gl.xr.getCamera()
    xrCamera.updateMatrixWorld()
    return out.setFromMatrixPosition(xrCamera.matrixWorld)
  }
  return out.setFromMatrixPosition(fallbackCamera.matrixWorld)
}

export const Infrastructure = () => {
  const gl = useThree((s) => s.gl)
  const root = useMemo(() => {
    const group = new THREE.Group()
    group.name = 'infrastructure'
    group.add(createBridge())
    const poleLine = createPoleLine()
    group.add(poleLine.group)
    const details = createRoadDetails()
    group.add(details)
    const busStop = details.getObjectByName('busStop')
    const blobs = createBlobShadows()
    if (blobs) group.add(blobs.mesh)
    return { group, poleLine, busStop, blobs }
  }, [])

  useEffect(() => {
    return () => {
      root.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose()
      })
      root.blobs?.dispose()
    }
  }, [root])

  // 距離カリングの throttle: 初回 + camera 移動 >0.5m のみ更新
  const camPos = useMemo(() => new THREE.Vector3(), [])
  const lastCam = useMemo(() => new THREE.Vector3(), [])
  const camInit = useRef(false)
  useFrame((state) => {
    cameraWorldPosition(gl, state.camera, camPos)
    if (camInit.current && camPos.distanceTo(lastCam) < 0.5) return
    camInit.current = true
    lastCam.copy(camPos)
    root.poleLine.update(camPos.x, camPos.z)
    root.blobs?.update(camPos.x, camPos.z)
    if (root.busStop) {
      const dx = camPos.x - BUS_STOP.x
      const dz = camPos.z - BUS_STOP.z
      const r = QUALITY.infraBusStopRange
      root.busStop.visible = dx * dx + dz * dz <= r * r
    }
  })

  return (
    <>
      <primitive object={root.group} />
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
