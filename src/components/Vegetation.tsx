/**
 * 植生: スギ・広葉樹・竹林・芦/葦・草の房・イネ
 *
 * - 種ごとに InstancedMesh 1つ（計 6 ドローコール ≤ 8 予算）。
 *   頂点カラーで幹・葉・穗を1ジオメトリに統合しているため種ごとに
 *   マテリアルは 1 つで足りる。
 * - 配置は決定論的（seeded rejection sampling + jittered grid、
 *   ./vegetation/layout 参照）。毎フレームの CPU 処理は uTime の
 *   ユニフォーム更新のみ。
 * - 風は共有 wind ユニフォーム（../shaders/wind）+ インスタンスごとの
 *   aPhase 属性で頂点シェーダたわみ。木は castShadow、草・芦は影なし。
 * - instanceMatrix は StaticDrawUsage（配置は読み込み時に一度だけ）。
 */
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { applyWind, createWindUniforms, type WindShape, type WindUniforms } from '../shaders/wind'
import {
  buildBambooGeometry,
  buildBroadleafGeometry,
  buildCedarGeometry,
  buildGrassTuftGeometry,
  buildRiceTuftGeometry,
  buildReedGeometry,
} from './vegetation/geometry'
import {
  buildBambooLayout,
  buildBroadleafLayout,
  buildCedarLayout,
  buildGrassLayout,
  buildRiceLayout,
  buildReedLayout,
  type Placement,
} from './vegetation/layout'

interface SpeciesSpec {
  name: string
  build: () => Placement[]
  buildGeometry: () => THREE.BufferGeometry
  wind: WindShape
  flatShading: boolean
  doubleSided: boolean
  castShadow: boolean
}

/** 卓越風: 北西→南東（ワールド xz） */
const WIND_DIR: readonly [number, number] = [0.906, 0.423]

const SPECIES: readonly SpeciesSpec[] = [
  {
    name: 'cedar',
    build: buildCedarLayout,
    buildGeometry: buildCedarGeometry,
    wind: { amp: 0.1, speed: 0.9, bendExp: 2.6, dir: WIND_DIR },
    flatShading: true,
    doubleSided: false,
    castShadow: true,
  },
  {
    name: 'broadleaf',
    build: buildBroadleafLayout,
    buildGeometry: buildBroadleafGeometry,
    wind: { amp: 0.16, speed: 1.1, bendExp: 2.2, dir: WIND_DIR },
    flatShading: true,
    doubleSided: false,
    castShadow: true,
  },
  {
    name: 'bamboo',
    build: buildBambooLayout,
    buildGeometry: buildBambooGeometry,
    wind: { amp: 0.3, speed: 1.4, bendExp: 1.8, dir: WIND_DIR },
    flatShading: true,
    doubleSided: false,
    castShadow: true,
  },
  {
    name: 'reed',
    build: buildReedLayout,
    buildGeometry: buildReedGeometry,
    wind: { amp: 0.38, speed: 1.8, bendExp: 1.6, dir: WIND_DIR },
    flatShading: false,
    doubleSided: true,
    castShadow: false,
  },
  {
    name: 'grass',
    build: buildGrassLayout,
    buildGeometry: buildGrassTuftGeometry,
    wind: { amp: 0.16, speed: 2.4, bendExp: 1.4, dir: WIND_DIR },
    flatShading: false,
    doubleSided: true,
    castShadow: false,
  },
  {
    name: 'rice',
    build: buildRiceLayout,
    buildGeometry: buildRiceTuftGeometry,
    wind: { amp: 0.22, speed: 2.0, bendExp: 1.5, dir: WIND_DIR },
    flatShading: false,
    doubleSided: true,
    castShadow: false,
  },
]

function buildSpeciesMesh(spec: SpeciesSpec, wind: WindUniforms): THREE.InstancedMesh | null {
  const placements = spec.build()
  if (placements.length === 0) return null

  const geometry = spec.buildGeometry()
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.93,
    metalness: 0,
    flatShading: spec.flatShading,
    side: spec.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  })
  applyWind(material, wind, spec.wind, `xrift-wind-${spec.name}`)

  const mesh = new THREE.InstancedMesh(geometry, material, placements.length)
  const matrix = new THREE.Matrix4()
  const quaternion = new THREE.Quaternion()
  const euler = new THREE.Euler()
  const position = new THREE.Vector3()
  const scale = new THREE.Vector3()
  const tint = new THREE.Color()
  const phase = new Float32Array(placements.length)

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i]
    euler.set(0, p.rotY, 0)
    quaternion.setFromEuler(euler)
    position.set(p.x, p.y, p.z)
    scale.set(p.scaleXZ, p.scaleY, p.scaleXZ)
    matrix.compose(position, quaternion, scale)
    mesh.setMatrixAt(i, matrix)
    phase[i] = p.phase
    tint.setScalar(p.tint)
    mesh.setColorAt(i, tint)
  }

  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  // 風シェーダが参照するインスタンスごとの位相属性
  geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1))

  mesh.name = spec.name
  mesh.castShadow = spec.castShadow
  mesh.receiveShadow = true
  // インスタンスはワールド全体に散布されるため単位ジオメトリの
  // バウンディング球ではカリングできない（always visible）。
  mesh.frustumCulled = false
  return mesh
}

export function Vegetation() {
  const wind = useMemo(createWindUniforms, [])

  const meshes = useMemo(() => {
    const built: THREE.InstancedMesh[] = []
    for (const spec of SPECIES) {
      const mesh = buildSpeciesMesh(spec, wind)
      if (mesh) built.push(mesh)
    }
    return built
  }, [wind])

  // 毎フレームはユーフォーム更新のみ（CPU ループなし）
  useFrame((state) => {
    wind.uTime.value = state.clock.elapsedTime
  })

  useEffect(() => {
    return () => {
      for (const mesh of meshes) {
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
        mesh.dispose()
      }
    }
  }, [meshes])

  return (
    <group name="vegetation">
      {meshes.map((mesh) => (
        <primitive key={mesh.name} object={mesh} />
      ))}
    </group>
  )
}
