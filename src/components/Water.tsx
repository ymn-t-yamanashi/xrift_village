/**
 * 水コンポーネント（川リボン + 田んぼの水）— 計 2 ドローコール
 *
 * - 川: z=-500..500 を 8m 間隔でサンプリングし、各点で
 *   x=getRiverCenterX(z) の両側 shoreHalfWidth+0.7（河岸にわずかに埋める）
 *   へ Quad ストリップ。y=getRiverWaterLevel(z)。単一 BufferGeometry。
 *   uv.x=0..1（左岸→右岸、中心で深い）、uv.y=進行方向 0..1。
 * - 田んぼ: PADDY_PLOTS 各図形を縁から 1.2m インセットの Quad、
 *   y=plot.waterY。全 plot を 1 つの Geometry にマージ。
 * - 共有カスタム ShaderMaterial を 2 インスタンス（川=流れる、田=静か）。
 *   uniforms.uTime は useFrame 1回で更新。
 * - 第2 normal 層の距離ゲーティング（plan W3）: camera 距離が
 *   QUALITY.waterDetailRange（live）超でスキップ、0.8× まで近付くと復元
 *   （ヒステリシス）。QUALITY.waterNormalLayers < 2（low）なら常にスキップ。
 * - 物理なし・影なし。アンマウントで geometry/material を dispose。
 */

import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { PALETTE, RIVER } from '../constants'
import { QUALITY } from '../quality'
import { getRiverCenterX, getRiverWaterLevel, PADDY_PLOTS } from '../terrain/heightfield'
import { createWaterMaterial } from '../shaders/water'

/** 川の半幅（水際 + 河岸への埋め込み 0.7m） */
const RIVER_HALF_WIDTH = RIVER.shoreHalfWidth + 0.7
/** 川のサンプリング間隔（m）と範囲 */
const RIVER_STEP = 8
const RIVER_Z_MIN = -500
const RIVER_Z_MAX = 500
/** 田んぼの縁インセット（m） */
const PADDY_INSET = 1.2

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

/** 川の中心線サンプル（モジュールロード時 1 回・距離判定に使用） */
const RIVER_CENTER_SAMPLES: ReadonlyArray<readonly [number, number]> = (() => {
  const pts: Array<[number, number]> = []
  for (let z = RIVER_Z_MIN; z <= RIVER_Z_MAX; z += RIVER_STEP) {
    pts.push([getRiverCenterX(z), z])
  }
  return pts
})()

/** 田んぼ群のcentroid（距離判定のアンカー） */
const PADDY_CENTROID: readonly [number, number] = (() => {
  let sx = 0
  let sz = 0
  for (const plot of PADDY_PLOTS) {
    sx += (plot.x0 + plot.x1) / 2
    sz += (plot.z0 + plot.z1) / 2
  }
  const n = Math.max(1, PADDY_PLOTS.length)
  return [sx / n, sz / n]
})()

/**
 * 川のリボン geometry（単一 BufferGeometry = 1 ドローコール）。
 * 各サンプル行に左岸/右岸の 2 頂点、行間で Quad（三角形2つ）で繋ぐ。
 */
function buildRiverGeometry(): THREE.BufferGeometry {
  const rows = Math.floor((RIVER_Z_MAX - RIVER_Z_MIN) / RIVER_STEP) + 1
  const positions = new Float32Array(rows * 2 * 3)
  const uvs = new Float32Array(rows * 2 * 2)
  const indices = new Uint32Array((rows - 1) * 6)

  for (let i = 0; i < rows; i++) {
    const z = RIVER_Z_MIN + i * RIVER_STEP
    const centerX = getRiverCenterX(z)
    const y = getRiverWaterLevel(z)
    const left = i * 2
    const right = left + 1
    positions.set([centerX - RIVER_HALF_WIDTH, y, z], left * 3)
    positions.set([centerX + RIVER_HALF_WIDTH, y, z], right * 3)
    uvs.set([0, i / (rows - 1)], left * 2)
    uvs.set([1, i / (rows - 1)], right * 2)
  }

  let idx = 0
  for (let i = 0; i < rows - 1; i++) {
    const leftA = i * 2
    const rightA = leftA + 1
    const leftB = leftA + 2
    const rightB = leftA + 3
    indices.set([leftA, leftB, rightA, rightA, leftB, rightB], idx)
    idx += 6
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * 田んぼの geometry（全 plot を単一 BufferGeometry にマージ = 1 ドローコール）。
 * 各 plot を縁から PADDY_INSET インセットした矩形 Quad、y=plot.waterY。
 * uv は plot ごとに 0..1（縁フェード用）。
 */
function buildPaddyGeometry(): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  let vertexOffset = 0

  for (const plot of PADDY_PLOTS) {
    const x0 = plot.x0 + PADDY_INSET
    const x1 = plot.x1 - PADDY_INSET
    const z0 = plot.z0 + PADDY_INSET
    const z1 = plot.z1 - PADDY_INSET
    if (x1 <= x0 || z1 <= z0) continue
    const y = plot.waterY
    positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1)
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1)
    indices.push(
      vertexOffset, vertexOffset + 2, vertexOffset + 1,
      vertexOffset, vertexOffset + 3, vertexOffset + 2,
    )
    vertexOffset += 4
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  return geometry
}

export function Water() {
  const gl = useThree((s) => s.gl)
  const riverGeometry = useMemo(() => buildRiverGeometry(), [])
  const paddyGeometry = useMemo(() => buildPaddyGeometry(), [])

  const riverMaterial = useMemo(
    () =>
      createWaterMaterial({
        // 浅瀬=緑がかった茶（川底×岸草）、深場=青
        shallowColor: new THREE.Color(PALETTE.riverbed).lerp(new THREE.Color(PALETTE.bankGrass), 0.45),
        deepColor: new THREE.Color('#1c4a68'),
        flowDir: [0, 1], // 南（+z）下流へ流れる
        flowSpeed: 1.2,
        waveAmp: 2.2,
        fadeWidth: 0.035,
        river: true,
      }),
    [],
  )

  const paddyMaterial = useMemo(
    () =>
      createWaterMaterial({
        // 薄い緑（田の藻・若苗）〜空反射のミラー
        shallowColor: new THREE.Color(PALETTE.fieldCrop).lerp(new THREE.Color(PALETTE.lowlandGrass), 0.45),
        deepColor: new THREE.Color('#3f7a5a'),
        flowDir: [0.4, 1], // 微弱うねり
        flowSpeed: 0.1,
        waveAmp: 0.25,
        fadeWidth: 0.04,
        river: false,
      }),
    [],
  )

  const camPos = useMemo(() => new THREE.Vector3(), [])
  const riverDetailOn = useRef(true)
  const paddyDetailOn = useRef(true)

  // uniforms.uTime を useFrame 1回で両インスタンスへ更新。
  // 併せて第2 normal 層の距離ゲーティング（ヒステリシス: off >range /
  // on ≤range×0.8）を material ごとに評価する。
  useFrame((state) => {
    const t = state.clock.elapsedTime
    riverMaterial.uniforms.uTime.value = t
    paddyMaterial.uniforms.uTime.value = t

    cameraWorldPosition(gl, state.camera, camPos)
    const range = QUALITY.waterDetailRange
    const restore = range * 0.8
    const layersOn = QUALITY.waterNormalLayers >= 2

    let riverDistSq = Number.POSITIVE_INFINITY
    for (const [rx, rz] of RIVER_CENTER_SAMPLES) {
      const dx = camPos.x - rx
      const dz = camPos.z - rz
      const d = dx * dx + dz * dz
      if (d < riverDistSq) riverDistSq = d
    }
    const riverDist = Math.sqrt(riverDistSq)
    if (riverDetailOn.current) {
      if (riverDist > range) riverDetailOn.current = false
    } else if (riverDist <= restore) {
      riverDetailOn.current = true
    }
    riverMaterial.uniforms.uLayer2.value = layersOn && riverDetailOn.current ? 1 : 0

    const pdx = camPos.x - PADDY_CENTROID[0]
    const pdz = camPos.z - PADDY_CENTROID[1]
    const paddyDist = Math.hypot(pdx, pdz)
    if (paddyDetailOn.current) {
      if (paddyDist > range) paddyDetailOn.current = false
    } else if (paddyDist <= restore) {
      paddyDetailOn.current = true
    }
    paddyMaterial.uniforms.uLayer2.value = layersOn && paddyDetailOn.current ? 1 : 0
  })

  // アンマウント時に geometry / material を dispose
  useEffect(() => {
    return () => {
      riverGeometry.dispose()
      paddyGeometry.dispose()
      riverMaterial.dispose()
      paddyMaterial.dispose()
    }
  }, [riverGeometry, paddyGeometry, riverMaterial, paddyMaterial])

  return (
    <group>
      <mesh geometry={riverGeometry} material={riverMaterial} renderOrder={2} />
      <mesh geometry={paddyGeometry} material={paddyMaterial} renderOrder={2} />
    </group>
  )
}
