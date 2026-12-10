/**
 * 植生: スギ・広葉樹・竹林・芦/葦・芝生・イネ
 *
 * - 木はすべてプロシージャルテクスチャを当てる（幹=バーク、樹冠=斑紋）。
 *   スギの樹冠は歩行スライン距離で LOD 分割（near=高詳細 / far=低詳細）
 *   し、幹＋樹冠near＋樹冠far で draw call 3。広葉樹は幹・樹冠で 2。
 *   竹/芦/草/イネは種ごとに 1つ。合計 9 ドローコール ≤ 10 予算。
 * - テクスチャは makeTextureSet でプロシージャル生成を 1 回だけ
 *   （./vegetation/textures、useMemo）、アンマウント時 dispose。
 * - 配置は決定論的（seeded rejection sampling + jittered grid、
 *   ./vegetation/layout 参照）。毎フレームの CPU 処理は uTime の
 *   ユニフォーム更新のみ。
 * - 風は共有 wind ユニフォーム（../shaders/wind）+ インスタンスごとの
 *   aPhase 属性で頂点シェーダたわみ。幹・樹冠は同じ WindShape を
 *   使うため同一の変位場となり離れない。木は castShadow、草・芦は影なし。
 *   樹冠・広葉樹は加えて高周数の葉房 flutter（part.flutter）で葉の
 *   ざわめきを再現する。
 * - instanceMatrix は StaticDrawUsage（配置は読み込み時に一度だけ）。
 */
import { useFrame } from '@react-three/fiber'
import { CylinderCollider, RigidBody } from '@react-three/rapier'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { ROAD, SPAWN } from '../constants'
import { applyWind, createWindUniforms, type WindShape, type WindUniforms } from '../shaders/wind'
import {
  buildBambooGeometry,
  buildBroadleafCrownGeometry,
  buildBroadleafTrunkGeometry,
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
  villageEdgeDistance,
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
  /** 風のたわみに重ねる高周数の葉房 flutter（葉のざわめき。amp はメートル） */
  flutter?: { amp: number; speed: number }
}

interface SpeciesSpec {
  name: string
  build: () => Placement[]
  parts: readonly MeshPartSpec[]
  /** LOD 分割: 歩行スラインから nearDist メートル以内のインスタンスは
 *  near geometry、それ以外は far geometry（樹冠の密細表現用） */
  lod?: {
    nearDist: number
    near: MeshPartSpec
    far: MeshPartSpec
  }
}

/** 卓越風: 北西→南東（ワールド xz） */
const WIND_DIR: readonly [number, number] = [0.906, 0.423]

/** スギ: 幹・樹冠で同一形状（同一の変位場を共有） */
const CEDAR_WIND: WindShape = { amp: 0.16, speed: 1.05, bendExp: 2.6, dir: WIND_DIR }

/** 広葉樹: 幹・樹冠で同一形状（同一の変位場を共有） */
const BROADLEAF_WIND: WindShape = { amp: 0.24, speed: 1.25, bendExp: 2.2, dir: WIND_DIR }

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
    ],
    lod: {
      nearDist: 90,
      near: {
        name: 'cedar-crown-near',
        buildGeometry: () => buildCedarCrownGeometry('near'),
        wind: CEDAR_WIND,
        flatShading: true,
        doubleSided: true,
        castShadow: true,
        texture: 'foliage',
        flutter: { amp: 0.03, speed: 2.2 },
      },
      far: {
        name: 'cedar-crown-far',
        buildGeometry: () => buildCedarCrownGeometry('far'),
        wind: CEDAR_WIND,
        flatShading: true,
        doubleSided: true,
        castShadow: true,
        texture: 'foliage',
        flutter: { amp: 0.03, speed: 2.2 },
      },
    },
  },
  {
    name: 'broadleaf',
    build: buildBroadleafLayout,
    parts: [
      {
        name: 'broadleaf-trunk',
        buildGeometry: buildBroadleafTrunkGeometry,
        wind: BROADLEAF_WIND,
        flatShading: false,
        doubleSided: false,
        castShadow: true,
        texture: 'bark',
      },
    ],
    // 樹冠 LOD: near=全枝先葉房＋葉カード（高精細）/ far=本枝先のみ
    lod: {
      nearDist: 42,
      near: {
        name: 'broadleaf-crown-near',
        buildGeometry: () => buildBroadleafCrownGeometry('near'),
        wind: BROADLEAF_WIND,
        flutter: { amp: 0.03, speed: 2.6 },
        flatShading: true,
        doubleSided: true,
        castShadow: true,
        texture: 'foliage',
      },
      far: {
        name: 'broadleaf-crown-far',
        buildGeometry: () => buildBroadleafCrownGeometry('far'),
        wind: BROADLEAF_WIND,
        flutter: { amp: 0.03, speed: 2.6 },
        flatShading: true,
        doubleSided: false,
        castShadow: true,
        texture: 'foliage',
      },
    },
  },
  {
    name: 'bamboo',
    build: buildBambooLayout,
    parts: [
      {
        name: 'bamboo',
        buildGeometry: buildBambooGeometry,
        wind: { amp: 0.36, speed: 1.4, bendExp: 1.8, dir: WIND_DIR },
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
        wind: { amp: 0.075, speed: 2.9, bendExp: 1.25, dir: WIND_DIR },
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
        wind: { amp: 0.26, speed: 2.0, bendExp: 1.5, dir: WIND_DIR },
        flatShading: false,
        doubleSided: true,
        castShadow: false,
      },
    ],
  },
]

/** 歩行スライン（道路中心線/集落縁/spawn）からの距離 — LOD の距離指標 */
function spineDistance(x: number, z: number): number {
  return Math.min(
    Math.abs(z - ROAD.z),
    villageEdgeDistance(x, z),
    Math.hypot(x - SPAWN.x, z - SPAWN.z),
  )
}

/** 幹 collider（すり抜け防止）spec */
interface TreeCollider {
  x: number
  y: number
  z: number
  halfH: number
  r: number
}

/**
 * 幹 collider 一覧: 広葉樹は全本、スギは集落中心/spawn/道路回廊
 * （〜130m/80m）内のみ。合計 ≤ 600（物理性能上限）。ground+2.2m まで。
 */
function buildTreeColliders(
  broadleaf: readonly Placement[],
  cedar: readonly Placement[],
): TreeCollider[] {
  const out: TreeCollider[] = []
  for (const p of broadleaf) {
    out.push({
      x: p.x,
      y: p.y + 1.1,
      z: p.z,
      halfH: 1.1,
      r: Math.max(0.15, 0.05 * p.scaleXZ),
    })
  }
  const near: Placement[] = []
  for (const p of cedar) {
    if (
      villageEdgeDistance(p.x, p.z) <= 130 ||
      Math.hypot(p.x - SPAWN.x, p.z - SPAWN.z) <= 130 ||
      Math.abs(p.z - ROAD.z) <= 80
    ) {
      near.push(p)
    }
  }
  near.sort((a, b) => spineDistance(a.x, a.z) - spineDistance(b.x, b.z))
  for (const p of near.slice(0, Math.max(0, 600 - out.length))) {
    out.push({
      x: p.x,
      y: p.y + 1.1,
      z: p.z,
      halfH: 1.1,
      r: Math.max(0.13, 0.034 * p.scaleXZ),
    })
  }
  return out
}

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
  if (part.flutter) {
    // 葉房 flutter: 風注入の onBeforeCompile にチェーンし、高周数の微小
    // 変位を足す（mvPosition は instanceMatrix 適用後のワールド xz）
    const prevCompile = material.onBeforeCompile
    const f = part.flutter
    material.onBeforeCompile = (shader, renderer) => {
      prevCompile(shader, renderer)
      shader.uniforms.uFlutterAmp = { value: f.amp }
      shader.uniforms.uFlutterSpeed = { value: f.speed }
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uFlutterAmp;\nuniform float uFlutterSpeed;',
        )
        .replace(
          'mvPosition = modelViewMatrix * mvPosition;',
          /* glsl */ `
        {
          float fy = clamp( transformed.y, 0.0, 1.0 );
          float fl = sin( uTime * uFlutterSpeed + aPhase * 1.7 + transformed.y * 9.0 ) * 0.6
                   + sin( uTime * uFlutterSpeed * 1.83 + aPhase * 0.9 + transformed.x * 14.0 ) * 0.4;
          mvPosition.x += fl * uFlutterAmp * fy;
          mvPosition.z += fl * uFlutterAmp * 0.7 * fy;
        }
        mvPosition = modelViewMatrix * mvPosition;`,
        )
    }
    material.customProgramCacheKey = () => `xrift-wind-${part.name}-flutter`
  }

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

  const { meshes, colliders } = useMemo(() => {
    const built: THREE.InstancedMesh[] = []
    let broadleafPlacements: Placement[] = []
    let cedarPlacements: Placement[] = []
    for (const spec of SPECIES) {
      const placements = spec.build()
      if (spec.name === 'broadleaf') broadleafPlacements = placements
      if (spec.name === 'cedar') cedarPlacements = placements
      if (placements.length === 0) continue
      for (const part of spec.parts) {
        built.push(buildPartMesh(placements, part, wind, textures))
      }
      if (spec.lod) {
        const near: Placement[] = []
        const far: Placement[] = []
        for (const p of placements) {
          if (spineDistance(p.x, p.z) <= spec.lod.nearDist) near.push(p)
          else far.push(p)
        }
        if (near.length > 0) built.push(buildPartMesh(near, spec.lod.near, wind, textures))
        if (far.length > 0) built.push(buildPartMesh(far, spec.lod.far, wind, textures))
      }
    }
    return {
      meshes: built,
      colliders: buildTreeColliders(broadleafPlacements, cedarPlacements),
    }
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
      {/* 幹 collider: 歩行時のすり抜け（木へのめり込み/通過）防止 */}
      <RigidBody type="fixed" colliders={false}>
        {colliders.map((c, i) => (
          <CylinderCollider key={i} args={[c.halfH, c.r]} position={[c.x, c.y, c.z]} />
        ))}
      </RigidBody>
    </group>
  )
}
