/**
 * 大気・照明（昼光）— 名前付きエクスポート `Atmosphere`（props なし）
 *
 * 担当範囲:
 * - ライト: hemisphereLight（空=SKY.horizon / 地=PALETTE.lowlandGrass / 0.5）
 *   + directionalLight 太陽（SUN.color / SUN.intensity、物理ライト基準・ACESFilmic 想定）
 * - 影: gl.shadowMap = PCFSoftShadowMap、orthographic ±90m / 2048 / near1 far600、
 *   light と light.target をカメラに追従（target は scene に追加）
 * - 霧: scene.fog = FogExp2(SKY.horizon 近似, SKY.fogDensity)（遠景の山が霞む程度）
 * - 空中粒子: ~1200 Points / 1 ドローコール、カメラ相対 120m box ラップ（GPU のみ）
 * - 鳥: 8 羽の低ポリシルエット、南東の縁の山上方を群れ旋回（8 ドローコール）
 * - 足元の土埃: 土の地面（道路・集落）を歩いたときに舞う Points（./FootDust、
 *   1 ドローコール）
 * - post-process なし（VR performance 優先）
 *
 * integrator 向け:
 * - <Canvas> 内（World 配下どこでも）に <Atmosphere /> を マウントする。props 不要。
 * - shadowMap の有効化/種別と scene.fog は useEffect で設定し、アンマウントで復元する。
 *   後から他チームの material を生成しても.shadowMap 変更はリコンパイルを招くため、
 *   可能なら Canvas の最初の子としてマウントすること。
 * - tone mapping は ACESFilmicToneMapping を想定（Canvas/DevEnvironment 側で設定）。
 * - 鳥の旋回中心は src/components/Atmosphere.tsx 冒頭の FLOCK_CENTER（南東縁の山）。
 */

import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useBeforePhysicsStep } from '@react-three/rapier'
import * as THREE from 'three'
import { PALETTE, SKY, SUN, WORLD } from '../constants'
import { createAirParticleAssets, mulberry32 } from '../shaders/atmosphere'
import { FootDust } from './FootDust'

/**
 * 低FPSでのトンネル貫通防止: DevEnvironment は timeStep="vary" のため、
 * FPS が極端に低いと1ステップの変位がCapsuleコライダより大きくなり、
 * プレイヤーが地形(trimesh)を貫通して落下する。動かない剛体(PLAYERのみ)
 * にCCDを有効化し、スイップ検証で貫通を防ぐ。
 */
function PhysicsCcdGuard() {
  useBeforePhysicsStep((world) => {
    world.forEachRigidBody((rb) => {
      if (rb.isDynamic() && !rb.isCcdEnabled()) rb.enableCcd(true)
    })
  })
  return null
}

/** 太陽の方角（directionalLight と粒子 sparkle で共有、正規化済み） */
const SUN_DIR = new THREE.Vector3(SUN.dir[0], SUN.dir[1], SUN.dir[2]).normalize()

/** ライトをカメラから離す距離（影カメラの near/far 設計に合わせる） */
const LIGHT_DIST = 250
const SHADOW_HALF = 90
const SHADOW_NEAR = 1
const SHADOW_FAR = 600
const SHADOW_MAP_SIZE = 2048
const HEMISPHERE_INTENSITY = 0.5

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

// ---------------------------------------------------------------- ライト・影

function SunLight() {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const lightRef = useRef<THREE.DirectionalLight>(null)
  const target = useMemo(() => new THREE.Object3D(), [])

  // shadowMap 設定（アンマウントで復元）
  useEffect(() => {
    const prevEnabled = gl.shadowMap.enabled
    const prevType = gl.shadowMap.type
    gl.shadowMap.enabled = true
    gl.shadowMap.type = THREE.PCFSoftShadowMap
    return () => {
      gl.shadowMap.enabled = prevEnabled
      gl.shadowMap.type = prevType
    }
  }, [gl])

  // light.target を scene に追加（行列更新は scene graph に載せる）
  useEffect(() => {
    scene.add(target)
    return () => {
      scene.remove(target)
    }
  }, [scene, target])

  // ライトと target をカメラに追従（影のrangeはカメラ周辺 ±90m をカバー）
  useFrame((state) => {
    const light = lightRef.current
    if (!light) return
    cameraWorldPosition(gl, state.camera, light.position).addScaledVector(SUN_DIR, LIGHT_DIST)
    cameraWorldPosition(gl, state.camera, target.position)
    target.updateMatrixWorld()
  })

  return (
    <>
      <hemisphereLight
        color={SKY.horizon}
        groundColor={PALETTE.lowlandGrass}
        intensity={HEMISPHERE_INTENSITY}
      />
      <directionalLight
        ref={lightRef}
        target={target}
        color={SUN.color}
        intensity={SUN.intensity}
        castShadow
        shadow-mapSize-width={SHADOW_MAP_SIZE}
        shadow-mapSize-height={SHADOW_MAP_SIZE}
        shadow-camera-left={-SHADOW_HALF}
        shadow-camera-right={SHADOW_HALF}
        shadow-camera-top={SHADOW_HALF}
        shadow-camera-bottom={-SHADOW_HALF}
        shadow-camera-near={SHADOW_NEAR}
        shadow-camera-far={SHADOW_FAR}
        shadow-bias={-0.0002}
        shadow-normalBias={0.6}
      />
    </>
  )
}

// ---------------------------------------------------------------- 霧

function FogLayer() {
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const prevFog = scene.fog
    // 古さの霞: density を上げ暖灰へ mix（遠景が溶け、経年感が出る）
    const fogColor = new THREE.Color(SKY.horizon).lerp(new THREE.Color('#e8dfc8'), 0.3)
    scene.fog = new THREE.FogExp2(fogColor, SKY.fogDensity * 1.625)
    return () => {
      scene.fog = prevFog
    }
  }, [scene])
  return null
}

// ---------------------------------------------------------------- 空中粒子

function AirParticles() {
  const gl = useThree((s) => s.gl)
  const assets = useMemo(
    () => createAirParticleAssets(WORLD.seed + 101, SUN_DIR, SUN.color),
    [],
  )

  useEffect(() => {
    return () => {
      assets.geometry.dispose()
      assets.material.dispose()
    }
  }, [assets])

  // 毎フレームは uniform 更新のみ（粒子位置の CPU 更新なし）
  useFrame((state) => {
    const u = assets.uniforms
    u.uTime.value = state.clock.elapsedTime
    cameraWorldPosition(gl, state.camera, u.uCamPos.value)
    u.uDpr.value = gl.getPixelRatio()
  })

  return (
    <points
      geometry={assets.geometry}
      material={assets.material}
      frustumCulled={false}
      renderOrder={2}
    />
  )
}

// ---------------------------------------------------------------- 鳥

const BIRD_COUNT = 8
/** 旋回中心 (x, z): 南東の縁の山块の上（集落から ~260m、雾で slightly 霞む距離） */
const FLOCK_CENTER_X = 385
const FLOCK_CENTER_Z = 250

/** 翼の回転支点（bird ローカル座標、左右対称） */
const WING_PIVOT_X = 0.06
const WING_PIVOT_Y = 0.02
const WING_PIVOT_Z = 0.08

interface BirdParams {
  radius: number
  angularSpeed: number
  phase: number
  altitude: number
  bobAmplitude: number
  bobSpeed: number
  bobPhase: number
  flapSpeed: number
  flapPhase: number
  flapAmplitude: number
  scale: number
  bank: number
}

interface BirdRig {
  geometry: THREE.BufferGeometry
  restPositions: Float32Array
  /** 翼の頂点 index（flap 対象） */
  wingVertices: number[]
  /** wingVertices に対応する左右 (+1: x>0 / -1: x<0) */
  wingSides: number[]
  params: BirdParams
}

/**
 * 低ポリ鳥のテンプレート geometry。
 * ローカル座標: +Z = 進行方向、+Y = 上、翼は ±X に広がる（対称形）。
 * 体 = 縦ひれ + 横ひれの 2 枚（どの方向から見ても silhouette になる）、
 * 翼 = 各 2 三角。翼頂点は per-bird クローン上で CPU により flapping 変形する。
 */
function buildBirdTemplate(): THREE.BufferGeometry {
  const vertices: number[] = []
  const indices: number[] = []
  // 体: 0 nose / 1 tail / 2 top / 3 bottom / 4 +x / 5 -x
  vertices.push(
    0, 0, 0.55,
    0, 0, -0.5,
    0, 0.09, 0.0,
    0, -0.07, 0.0,
    0.09, 0, 0.05,
    -0.09, 0, 0.05,
  )
  indices.push(0, 2, 1, 0, 1, 3) // 縦ひれ
  indices.push(0, 4, 1, 0, 1, 5) // 横ひれ
  // 翼（右 +x: 6..9 / 左 -x: 10..13）— shoulder / mid / tip / trailing
  vertices.push(
    WING_PIVOT_X, WING_PIVOT_Y, WING_PIVOT_Z,
    0.55, 0.035, 0.05,
    1.0, 0.06, -0.16,
    0.5, 0.0, -0.3,
    -WING_PIVOT_X, WING_PIVOT_Y, WING_PIVOT_Z,
    -0.55, 0.035, 0.05,
    -1.0, 0.06, -0.16,
    -0.5, 0.0, -0.3,
  )
  indices.push(6, 7, 8, 6, 8, 9)
  indices.push(10, 12, 11, 10, 13, 12)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices), 3))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  // flap 変形で翼端が sphere からはみ出さないよう余裕を持たせる
  if (geometry.boundingSphere) geometry.boundingSphere.radius *= 1.8
  return geometry
}

function BirdFlock() {
  const meshRefs = useRef<Array<THREE.Mesh | null>>([])
  const dummy = useMemo(() => new THREE.Object3D(), [])

  const { rigs, material, template } = useMemo(() => {
    const rand = mulberry32(WORLD.seed + 777)
    const template = buildBirdTemplate()
    const rigs: BirdRig[] = []
    for (let i = 0; i < BIRD_COUNT; i++) {
      const geometry = template.clone()
      const positionAttribute = geometry.getAttribute('position') as THREE.BufferAttribute
      rigs.push({
        geometry,
        restPositions: Float32Array.from(positionAttribute.array as Float32Array),
        wingVertices: [6, 7, 8, 9, 10, 11, 12, 13],
        wingSides: [1, 1, 1, 1, -1, -1, -1, -1],
        params: {
          radius: 55 + rand() * 60,
          angularSpeed: 0.045 + rand() * 0.05,
          phase: rand() * Math.PI * 2,
          altitude: 84 + rand() * 26,
          bobAmplitude: 2.5 + rand() * 4,
          bobSpeed: 0.3 + rand() * 0.5,
          bobPhase: rand() * Math.PI * 2,
          flapSpeed: 5.5 + rand() * 3.5,
          flapPhase: rand() * Math.PI * 2,
          flapAmplitude: 0.65 + rand() * 0.35,
          scale: 0.85 + rand() * 0.5,
          bank: 0.3 + rand() * 0.25,
        },
      })
    }
    // dark silhouette（ライティングの影響なし、fog は従属）
    const material = new THREE.MeshBasicMaterial({
      color: '#252a2e',
      side: THREE.DoubleSide,
    })
    return { rigs, material, template }
  }, [])

  useEffect(() => {
    return () => {
      template.dispose()
      for (const rig of rigs) rig.geometry.dispose()
      material.dispose()
    }
  }, [rigs, material, template])

  // CPU animation: ~8 オブジェクトの旋回 + 翼頂点の flap 変形のみ
  useFrame((state) => {
    const t = state.clock.elapsedTime
    for (let i = 0; i < rigs.length; i++) {
      const mesh = meshRefs.current[i]
      if (!mesh) continue
      const rig = rigs[i]
      const p = rig.params

      const angle = p.phase + t * p.angularSpeed
      const px = FLOCK_CENTER_X + Math.cos(angle) * p.radius
      const pz = FLOCK_CENTER_Z + Math.sin(angle) * p.radius
      const py = p.altitude + Math.sin(t * p.bobSpeed + p.bobPhase) * p.bobAmplitude
      mesh.position.set(px, py, pz)
      mesh.scale.setScalar(p.scale)

      // 進行方向（円軌道の接線方向の先看得点）を向いて旋回し、ターン方向 into に bank
      const aheadAngle = angle + 0.08
      dummy.position.set(px, py, pz)
      dummy.lookAt(
        FLOCK_CENTER_X + Math.cos(aheadAngle) * p.radius,
        py,
        FLOCK_CENTER_Z + Math.sin(aheadAngle) * p.radius,
      )
      dummy.rotateZ(p.bank + 0.12 * Math.sin(t * 0.6 + p.phase))
      mesh.quaternion.copy(dummy.quaternion)

      // 翼 flap: 支点まわりの Z 軸回転（左右対称にもち上がる）
      const theta = Math.sin(t * p.flapSpeed + p.flapPhase) * p.flapAmplitude
      const cosT = Math.cos(theta)
      const sinT = Math.sin(theta)
      const positionAttribute = rig.geometry.getAttribute('position') as THREE.BufferAttribute
      const array = positionAttribute.array as Float32Array
      const rest = rig.restPositions
      for (let k = 0; k < rig.wingVertices.length; k++) {
        const vi = rig.wingVertices[k]
        const side = rig.wingSides[k]
        const pivotX = side * WING_PIVOT_X
        const ox = rest[vi * 3] - pivotX
        const oy = rest[vi * 3 + 1] - WING_PIVOT_Y
        const oz = rest[vi * 3 + 2] - WING_PIVOT_Z
        const s = side * sinT
        array[vi * 3] = pivotX + ox * cosT - oy * s
        array[vi * 3 + 1] = WING_PIVOT_Y + ox * s + oy * cosT
        array[vi * 3 + 2] = WING_PIVOT_Z + oz
      }
      positionAttribute.needsUpdate = true
    }
  })

  return (
    <group>
      {rigs.map((rig, i) => (
        <mesh
          key={i}
          ref={(mesh) => {
            meshRefs.current[i] = mesh
          }}
          geometry={rig.geometry}
          material={material}
          frustumCulled={false}
        />
      ))}
    </group>
  )
}

// ---------------------------------------------------------------- 公開コンポーネント

/**
 * 大気・照明一式（昼光）。props なし。Canvas 内どこでもマウント可能。
 */
export function Atmosphere() {
  return (
    <>
      <SunLight />
      <FogLayer />
      <AirParticles />
      <BirdFlock />
      <FootDust />
      <PhysicsCcdGuard />
    </>
  )
}
