/**
 * 植生: スギ・広葉樹・竹林・芦/葦・草の房・イネ
 *
 * - スギのみ幹・樹冠の 2 InstancedMesh（バーク/斑紋テクスチャを各自に
 *   当ててる、draw call 2）。他種は種ごとに InstancedMesh 1つ。
 *   合計 7 ドローコール ≤ 10 予算。
 * - テクスチャは makeTextureSet でプロシージャル生成を 1 回だけ
 *   （./vegetation/textures、useMemo）、アンマウント時 dispose。
 * - 配置は決定論的（seeded rejection sampling + jittered grid、
 *   ./vegetation/layout 参照）。毎フレームの CPU 処理は uTime の
 *   ユニフォーム更新のみ。
 * - 風は共有 wind ユニフォーム（../shaders/wind）+ インスタンスごとの
 *   aPhase 属性で頂点シェーダたわみ。幹・樹冠は同じ WindShape を
 *   使うため同一の変位場となり離れない。木は castShadow、草・芦は影なし。
 * - instanceMatrix は StaticDrawUsage（配置は読み込み時に一度だけ）。
 */
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { applyWind, createWindUniforms, type WindShape, type WindUniforms } from '../shaders/wind'
import {
  buildBambooGeometry,
  buildBroadleafGeometry,
  buildCedarCrownGeometry,
  buildCedarTrunkGeometry,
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
import { createVegetationTextures, type VegetationTextures } from './vegetation/textures'

/** 種の 1 パーティ = InstancedMesh 1つ */
interface MeshPartSpec {
  /** mesh 名（species 内で一意） */
  name: string
  buildGeometry: () => THREE.BufferGeometry
  wind: WindShape
  flatShading: boolean
  doubleSided: boolean
  castShadow: boolean
  /** プロシージャルテクスチャの割り当て（未指定 = 頂点カラーのみ） */
  texture?: 'bark' | 'foliage'
}

interface SpeciesSpec {
  name: string
  build: () => Placement[]
  parts: readonly MeshPartSpec[]
}

/** 卓越風: 北西→南東（ワールド xz） */
const WIND_DIR: readonly [number, number] = [0.906, 0.423]

/** スギ: 幹・樹冠で同一形状（同一の変位場を共有） */
const CEDAR_WIND: WindShape = { amp: 0.1, speed: 0.9, bendExp: 2.6, dir: WIND_DIR }

const SPECIES: readonly SpeciesSpec[] = [
  {
    name: 'cedar',
    build: buildCedarLayout,
    parts: [
      {
        name: 'cedar-trunk',
        buildGeometry: buildCedarTrunkGeometry,
        wind: CEDAR_WIND,
        flatShading: false,
        doubleSided: false,
        castShadow: true,
        texture: 'bark',
      },
      {
        name: 'cedar-crown',
        buildGeometry: buildCedarCrownGeometry,
        wind: CEDAR_WIND,
        flatShading: true,
        doubleSided: true,
        castShadow: true,
        texture: 'foliage',
      },
    ],
  },
  {
    name: 'broadleaf',
    build: buildBroadleafLayout,
    parts: [
      {
        name: 'broadleaf',
        buildGeometry: buildBroadleafGeometry,
        wind: { amp: 0.16, speed: 1.1, bendExp: 2.2, dir: WIND_DIR },
        flatShading: true,
        doubleSided: false,
        castShadow: true,
      },
    ],
  },
  {
    name: 'bamboo',
    build: buildBambooLayout,
    parts: [
      {
        name: 'bamboo',
        buildGeometry: buildBambooGeometry,
        wind: { amp: 0.3, speed: 1.4, bendExp: 1.8, dir: WIND_DIR },
        flatShading: true,
        doubleSided: false,
        castShadow: true,
      },
    ],
  },
  {
    name: 'reed',
    build: buildReedLayout,
    parts: [
      {
        name: 'reed',
        buildGeometry: buildReedGeometry,
        wind: { amp: 0.38, speed: 1.8, bendExp: 1.6, dir: WIND_DIR },
        flatShading: false,
        doubleSided: true,
        castShadow: false,
      },
    ],
  },
  {
    name: 'grass',
    build: buildGrassLayout,
    parts: [
      {
        name: 'grass',
        buildGeometry: buildGrassTuftGeometry,
        wind: { amp: 0.16, speed: 2.4, bendExp: 1.4, dir: WIND_DIR },
        flatShading: false,
        doubleSided: true,
        castShadow: false,
      },
    ],
  },
  {
    name: 'rice',
    build: buildRiceLayout,
    parts: [
      {
        name: 'rice',
        buildGeometry: buildRiceTuftGeometry,
        wind: { amp: 0.22, speed: 2.0, bendExp: 1.5, dir: WIND_DIR },
        flatShading: false,
        doubleSided: true,
        castShadow: false,
      },
    ],
  },
]

function buildPartMesh(
  placements: readonly Placement[],
  part: MeshPartSpec,
  wind: WindUniforms,
  textures: VegetationTextures,
): THREE.InstancedMesh {
  const geometry = part.buildGeometry()
  const material = new THREE.MeshStandardMaterial({
    vertexColors: part.texture !== 'bark',
    roughness: part.texture === 'bark' ? 1 : 0.93,
    metalness: 0,
    flatShading: part.flatShading,
    side: part.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  })
  if (part.texture === 'bark') {
    material.map = textures.bark.map
    material.normalMap = textures.bark.normalMap
    material.roughnessMap = textures.bark.roughnessMap
    material.normalScale = new THREE.Vector2(0.85, 0.85)
  } else if (part.texture === 'foliage') {
    material.map = textures.foliage.map
  }
  applyWind(material, wind, part.wind, `xrift-wind-${part.name}`)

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

  mesh.name = part.name
  mesh.castShadow = part.castShadow
  mesh.receiveShadow = true
  // インスタンスはワールド全体に散布されるため単位ジオメトリの
  // バウンディング球ではカリングできない（always visible）。
  mesh.frustumCulled = false
  return mesh
}

export function Vegetation() {
  const wind = useMemo(createWindUniforms, [])
  const textures = useMemo(createVegetationTextures, [])

  const meshes = useMemo(() => {
    const built: THREE.InstancedMesh[] = []
    for (const spec of SPECIES) {
      const placements = spec.build()
      if (placements.length === 0) continue
      for (const part of spec.parts) {
        built.push(buildPartMesh(placements, part, wind, textures))
      }
    }
    return built
  }, [wind, textures])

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
      textures.dispose()
    }
  }, [meshes, textures])

  return (
    <group name="vegetation">
      {meshes.map((mesh) => (
        <primitive key={mesh.name} object={mesh} />
      ))}
    </group>
  )
}
