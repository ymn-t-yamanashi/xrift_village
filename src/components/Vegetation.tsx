/**
 * 植生: スギヒーロー＋高密度の森＋広葉樹＋竹林＋芦/葦＋芝生(2テンダ)＋イネ
 *
 * - 木はすべてプロシージャルテクスチャを当てる（幹=バーク、樹冠=斑紋、
 *   広葉樹 near=葉テクスチャの葉カード alphaTest、スギ near=針葉テクスチャ
 *   の針葉カード alphaTest、竹=縦繊維テクスチャ）。ヒーロー スギの樹冠は
 *   歩行スライン距離で LOD 分割（near/far）＋ 100m 空間チャンク分割で
 *   frustum culling を有効化（チャンク外は描画スキップ）。
 * - 高密度の森（縁の山塊＋hill、約6.4万本 ≈ スギ100倍）は 50m チャンク
 *   ＋チャンク中心距離で 3 段 LOD: ≤140m=針葉カード約640枚＋バーク幹、
 *   140〜240m=簡易スギ(36三角形)、>240m=コーン(7三角形)。チャンクご
 *   に 4 mesh を持ち（時間的に排他）、frustum culling＋0.2s スロットル
 *   の距離可視更新で描画。
 * - 芝生 約92万房（15倍）: tier0=歩行スライン 0.48m 密カーペット
 *   （可視 ≤150m、100m チャンク）、tier1=全面 1.15m アンダーレイ
 *   （常時可視、200m チャンク、frustum culling）。4枚ブレード8三角形。
 * - Shared の geometry/material は part ごとに 1 セット（チャンク mesh
 *   で共有）、アンマウント時 1 回だけ dispose。チャンク mesh は
 *   instanceMatrix/instanceColor を所有。
 * - 木 collider: 広葉樹・ヒーロー スギは CylinderCollider、森は歩行
 *   スライン ≤160m の六角柱を 1 つの trimesh にマージ（≤1.5万本）。
 * - 風: 共有 wind ユニフォーム。ヒーロー（広葉樹・スギ）とチャンク
 *   mesh は空間位相（mvPosition 由来）で、竹・芦・葦・イネは aPhase
 *   属性でばらつかせる。
 */
import { useFrame } from '@react-three/fiber'
import { CylinderCollider, RigidBody, TrimeshCollider } from '@react-three/rapier'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { ROAD, SPAWN, WORLD } from '../constants'
import { applyWind, createWindUniforms, type WindShape, type WindUniforms } from '../shaders/wind'
import {
  buildBambooGeometry,
  buildBroadleafCrownGeometry,
  buildBroadleafFarLeafCardsGeometry,
  buildBroadleafLeafCardsGeometry,
  buildBroadleafTrunkGeometry,
  buildCedarConeGeometry,
  buildCedarCrownGeometry,
  buildCedarNeedleCardsGeometry,
  buildCedarSimpleGeometry,
  buildCedarTrunkGeometry,
  buildForestCedarCardsGeometry,
  buildGrassTuftQuadGeometry,
  buildRiceTuftGeometry,
  buildReedGeometry,
} from './vegetation/geometry'
import {
  buildBambooLayout,
  buildBroadleafLayout,
  buildForestLayout,
  buildGrassLayout,
  buildRiceLayout,
  buildReedLayout,
  cedarHeroes,
  villageEdgeDistance,
  type Placement,
} from './vegetation/layout'
import { createVegetationTextures, type VegetationTextures } from './vegetation/textures'

/** 種の 1 パーティ = InstancedMesh 1つ（または共有リソース 1 セット） */
interface MeshPartSpec {
  /** mesh 名（species 内で一意） */
  name: string
  buildGeometry: () => THREE.BufferGeometry
  wind: WindShape
  flatShading: boolean
  doubleSided: boolean
  castShadow: boolean
  /** プロシージャルテクスチャの割り当て（未指定 = 頂点カラーのみ） */
  texture?: 'bark' | 'foliage' | 'leaf' | 'needle' | 'bamboo'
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
    /** near 配置で追加描画するメッシュ（広葉樹の葉カード等） */
    nearExtra?: readonly MeshPartSpec[]
    far: MeshPartSpec
    /** far 配置で追加描画するメッシュ（広葉樹の低詳細幹等） */
    farExtra?: readonly MeshPartSpec[]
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
    build: cedarHeroes,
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
    // 幹・樹冠 LOD: near=内部ダーク小房＋針葉カード約8700枚（樹冠表面は
    // 針葉カード全面） / far=層状葉房 whorl 16段（外輪垂れ＋内輪立ち・
    // 块フィラーなし）＋頂上スパイク。カードの wind・flutter は樹冠と
    // 同一パラメタ（たわみが一致し乖離しない）。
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
      nearExtra: [
        {
          name: 'cedar-needles-near',
          buildGeometry: buildCedarNeedleCardsGeometry,
          wind: CEDAR_WIND,
          // flutter は crown-near と同一パラメタ（たわみが一致しカードが
          // 樹冠・幹から乖離しない）
          flutter: { amp: 0.03, speed: 2.2 },
          flatShading: false,
          doubleSided: true,
          castShadow: true,
          texture: 'needle',
        },
      ],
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
    parts: [],
    // 幹・樹冠 LOD: near=3段湾曲枝（高精細）＋葉カード約22000枚（樹冠表面は
    // 葉カード全面・内部は暗色小房） / far=2段湾曲枝＋枝に沿った葉カード
    // 約3300枚（bentSegmentPoint アンカー一致）＋内部ダーク小房（表面塊なし）。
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
      nearExtra: [
        {
          name: 'broadleaf-trunk-near',
          buildGeometry: () => buildBroadleafTrunkGeometry('near'),
          wind: BROADLEAF_WIND,
          flatShading: false,
          doubleSided: false,
          castShadow: true,
          texture: 'bark',
        },
        {
          name: 'broadleaf-leaves-near',
          buildGeometry: buildBroadleafLeafCardsGeometry,
          wind: BROADLEAF_WIND,
          // flutter は crown-near と同一パラメタ（たわみが一致し葉房から
          // カードが乖離しない）
          flutter: { amp: 0.03, speed: 2.6 },
          flatShading: false,
          doubleSided: true,
          castShadow: true,
          texture: 'leaf',
        },
      ],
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
      farExtra: [
        {
          name: 'broadleaf-trunk-far',
          buildGeometry: () => buildBroadleafTrunkGeometry('far'),
          wind: BROADLEAF_WIND,
          flatShading: false,
          doubleSided: false,
          castShadow: true,
          texture: 'bark',
        },
        {
          name: 'broadleaf-leaves-far',
          buildGeometry: buildBroadleafFarLeafCardsGeometry,
          wind: BROADLEAF_WIND,
          // flutter は crown-far と同一パラメタ（たわみが一致しカードが
          // 葉房から乖離しない）
          flutter: { amp: 0.03, speed: 2.6 },
          flatShading: false,
          doubleSided: true,
          castShadow: false,
          texture: 'leaf',
        },
      ],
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
        texture: 'bamboo',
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

/** 芝生（高密度チャンクフィールド用、4枚ブレード） */
const GRASS_PART: MeshPartSpec = {
  name: 'grass-quad',
  buildGeometry: buildGrassTuftQuadGeometry,
  wind: { amp: 0.075, speed: 2.9, bendExp: 1.25, dir: WIND_DIR },
  flatShading: false,
  doubleSided: true,
  castShadow: false,
}

/** 森スギ 近帯（チャンク中心 ≤140m）: 針葉カード約640枚（ヒーローと同一
 *  テクスチャ・輝度補正）。flutter もヒーロー針葉と同一パラメタ。 */
const FOREST_CARD_PART: MeshPartSpec = {
  name: 'forest-card',
  buildGeometry: buildForestCedarCardsGeometry,
  wind: CEDAR_WIND,
  flutter: { amp: 0.03, speed: 2.2 },
  flatShading: false,
  doubleSided: true,
  castShadow: false,
  texture: 'needle',
}

/** 森スギ 近帯の幹: ヒーロー スギと同一のバークテクスチャ幹 */
const FOREST_CARD_TRUNK_PART: MeshPartSpec = {
  name: 'forest-card-trunk',
  buildGeometry: buildCedarTrunkGeometry,
  wind: CEDAR_WIND,
  flatShading: false,
  doubleSided: false,
  castShadow: false,
  texture: 'bark',
}

/** 森スギ 中帯（140〜240m）: 簡易木 36 三角形 */
const FOREST_SIMPLE_PART: MeshPartSpec = {
  name: 'forest-simple',
  buildGeometry: buildCedarSimpleGeometry,
  wind: CEDAR_WIND,
  flatShading: true,
  doubleSided: true,
  castShadow: false,
}

/** 森スギ 遠景（>240m）: コーン 7 三角形 */
const FOREST_CONE_PART: MeshPartSpec = {
  name: 'forest-cone',
  buildGeometry: buildCedarConeGeometry,
  wind: CEDAR_WIND,
  flatShading: true,
  doubleSided: true,
  castShadow: false,
}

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
 * 幹 collider 一覧: 広葉樹は全本、ヒーロー スギは集落中心/spawn/道路回廊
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

/**
 * 森の幹 collider: 歩行スライン ≤160m の森スギを六角柱プリズム
 * （側面12＋上面ファン6＝18三角形/本、13頂点）として 1 つの
 * trimesh にマージ。上限 1.5 万本（距離が近い順）。
 */
function buildForestTrimesh(
  forest: readonly Placement[],
): { vertices: Float32Array; indices: Uint32Array } | null {
  const near: Placement[] = []
  for (const p of forest) {
    if (spineDistance(p.x, p.z) <= 160) near.push(p)
  }
  if (near.length === 0) return null
  if (near.length > 15000) {
    near.sort((a, b) => spineDistance(a.x, a.z) - spineDistance(b.x, b.z))
    near.length = 15000
  }
  const vertices = new Float32Array(near.length * 13 * 3)
  const indices = new Uint32Array(near.length * 18 * 3)
  let vo = 0
  let io = 0
  for (let i = 0; i < near.length; i++) {
    const p = near[i]
    const r = Math.max(0.12, 0.03 * p.scaleXZ)
    const h = Math.min(2.4, Math.max(1.2, 0.35 * p.scaleY))
    const yBase = p.y - 0.05
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2
      const cx = Math.cos(a) * r
      const cz = Math.sin(a) * r
      // 底辺 k / 上辺 6+k / 上面中央 12（底は開いて地形に沈める）
      vertices[vo++] = p.x + cx
      vertices[vo++] = yBase
      vertices[vo++] = p.z + cz
      vertices[vo++] = p.x + cx
      vertices[vo++] = yBase + h
      vertices[vo++] = p.z + cz
    }
    vertices[vo++] = p.x
    vertices[vo++] = yBase + h
    vertices[vo++] = p.z
    const b = i * 13
    for (let k = 0; k < 6; k++) {
      const k2 = (k + 1) % 6
      // 側面（法線外向き）
      indices[io++] = b + k
      indices[io++] = b + 6 + k2
      indices[io++] = b + k2
      indices[io++] = b + k
      indices[io++] = b + 6 + k
      indices[io++] = b + 6 + k2
    }
    for (let k = 0; k < 6; k++) {
      const k2 = (k + 1) % 6
      // 上面ファン（+y 向き）
      indices[io++] = b + 12
      indices[io++] = b + 6 + k2
      indices[io++] = b + 6 + k
    }
  }
  return { vertices, indices }
}

/** チャンクフィールドで共有する geometry＋material（part ごとに 1 セット） */
interface PartResources {
  geo: THREE.BufferGeometry
  mat: THREE.Material
}

function createPartResources(
  part: MeshPartSpec,
  wind: WindUniforms,
  textures: VegetationTextures,
): PartResources {
  const geo = part.buildGeometry()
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
  } else if (part.texture === 'leaf') {
    // 葉カード: 単葉テクスチャの alpha 切り抜き（transparent なし + alphaTest）
    material.map = textures.leaf
    material.alphaTest = 0.45
    material.roughness = 0.85
  } else if (part.texture === 'needle') {
    // 針葉カード: 針葉スプレーテクスチャの alpha 切り抜き
    material.map = textures.needle
    material.alphaTest = 0.5
    material.roughness = 0.88
  } else if (part.texture === 'bamboo') {
    // 竹: 細い縦繊維テクスチャ（ほぼ白基調、色調は頂点カラー）
    material.map = textures.bamboo
    material.roughness = 0.72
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
  return { geo, mat: material }
}

/** インスタンス行列＋色の書き込み（ヒーロー/チャンク共用） */
function fillInstances(mesh: THREE.InstancedMesh, placements: readonly Placement[]): void {
  const matrix = new THREE.Matrix4()
  const quaternion = new THREE.Quaternion()
  const euler = new THREE.Euler()
  const position = new THREE.Vector3()
  const scale = new THREE.Vector3()
  const tint = new THREE.Color()
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i]
    euler.set(0, p.rotY, 0)
    quaternion.setFromEuler(euler)
    position.set(p.x, p.y, p.z)
    scale.set(p.scaleXZ, p.scaleY, p.scaleXZ)
    matrix.compose(position, quaternion, scale)
    mesh.setMatrixAt(i, matrix)
    tint.setScalar(p.tint)
    mesh.setColorAt(i, tint)
  }
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
}

function buildPartMesh(
  placements: readonly Placement[],
  part: MeshPartSpec,
  wind: WindUniforms,
  textures: VegetationTextures,
): THREE.InstancedMesh {
  const { geo: geometry, mat: material } = createPartResources(part, wind, textures)
  const mesh = new THREE.InstancedMesh(geometry, material, placements.length)
  fillInstances(mesh, placements)
  // 風シェーダが参照するインスタンスごとの位相属性（竹・芦・葦・イネのみ。
  // ヒーローとチャンク mesh は共有 geometry のため aPhase を持たず、
  // 空間位相でばらつかせる）
  const phase = new Float32Array(placements.length)
  for (let i = 0; i < placements.length; i++) phase[i] = placements[i].phase
  geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1))

  mesh.name = part.name
  mesh.castShadow = part.castShadow
  mesh.receiveShadow = true
  // インスタンスはワールド全体に散布されるため単位ジオメトリの
  // バウンディング球ではカリングできない（always visible）。
  mesh.frustumCulled = false
  return mesh
}

/** チャンクフィールドのグループ（共有リソース＋距離レンジ＋フィルタ） */
interface FieldGroupSpec {
  name: string
  res: PartResources
  castShadow: boolean
  receiveShadow: boolean
  /** チャンク中心距離 [min, max] メートル（max=Infinity で常時可視） */
  range: readonly [number, number]
  filter?: (p: Placement) => boolean
}

interface ChunkEntry {
  mesh: THREE.InstancedMesh
  min: number
  max: number
}

interface ChunkRecord {
  centerX: number
  centerZ: number
  entries: ChunkEntry[]
}

/**
 * 高密度配置をチャンク単位に分割して InstancedMesh 群を作る。
 * 各チャンク mesh は frustumCulled（boundingSphere はインスタンス込み）で、
 * 距離レンジは useFrame のスロットル更新で visible を切り替える。
 */
function buildChunkField(
  placements: readonly Placement[],
  groups: readonly FieldGroupSpec[],
  chunkSize: number,
): { meshes: THREE.InstancedMesh[]; chunks: ChunkRecord[] } {
  const meshes: THREE.InstancedMesh[] = []
  const chunks: ChunkRecord[] = []
  const n = Math.ceil(WORLD.size / chunkSize)
  const buckets: Placement[][] = Array.from({ length: n * n }, () => [])
  for (const p of placements) {
    const qx = Math.min(n - 1, Math.max(0, Math.floor((p.x + WORLD.half) / chunkSize)))
    const qz = Math.min(n - 1, Math.max(0, Math.floor((p.z + WORLD.half) / chunkSize)))
    buckets[qz * n + qx].push(p)
  }
  for (let qz = 0; qz < n; qz++) {
    for (let qx = 0; qx < n; qx++) {
      const list = buckets[qz * n + qx]
      if (list.length === 0) continue
      const centerX = -WORLD.half + (qx + 0.5) * chunkSize
      const centerZ = -WORLD.half + (qz + 0.5) * chunkSize
      const entries: ChunkEntry[] = []
      for (const g of groups) {
        const sel = g.filter ? list.filter(g.filter) : list
        if (sel.length === 0) continue
        const mesh = new THREE.InstancedMesh(g.res.geo, g.res.mat, sel.length)
        fillInstances(mesh, sel)
        mesh.castShadow = g.castShadow
        mesh.receiveShadow = g.receiveShadow
        mesh.name = `${g.name}-${qx}-${qz}`
        mesh.computeBoundingSphere()
        if (mesh.boundingSphere) mesh.boundingSphere.radius += 0.8
        meshes.push(mesh)
        entries.push({ mesh, min: g.range[0], max: g.range[1] })
      }
      if (entries.length > 0) chunks.push({ centerX, centerZ, entries })
    }
  }
  return { meshes, chunks }
}

/** ヒーロー木（広葉樹・スギ）の空間チャンクサイズ（m）。
 *  チャンク毎の InstancedMesh＋boundingSphere で frustum culling を
 *  有効化し、視界外のチャンクを描画しない（LOD 帯分割は従来どおり）。 */
const HERO_CHUNK_SIZE = 100

export function Vegetation() {
  const wind = useMemo(createWindUniforms, [])
  const textures = useMemo(createVegetationTextures, [])
  const visTimer = useRef(1)

  const built = useMemo(() => {
    const heroMeshes: THREE.InstancedMesh[] = []
    const heroChunkRes: PartResources[] = []
    const heroChunkMeshes: THREE.InstancedMesh[] = []
    let broadleafPlacements: Placement[] = []
    let cedarPlacements: Placement[] = []
    for (const spec of SPECIES) {
      const placements = spec.build()
      if (spec.name === 'broadleaf') broadleafPlacements = placements
      if (spec.name === 'cedar') cedarPlacements = placements
      if (placements.length === 0) continue
      if (spec.lod) {
        // ヒーローは空間チャンク分割し、チャンク毎の boundingSphere で
        // frustum culling を有効化する（従来はワールド全体散布のため
        // frustumCulled=false で常に全本描画だった）。LOD 帯分割
        // （歩行スライン距離）は変更なし。共有 geometry に aPhase を
        // 持たせないため風は空間位相にフォールバック（芝生・森と同一）。
        const lod = spec.lod
        const nearSet = new Set<Placement>()
        let hasFar = false
        for (const p of placements) {
          if (spineDistance(p.x, p.z) <= lod.nearDist) nearSet.add(p)
          else hasFar = true
        }
        const isNear = (p: Placement) => nearSet.has(p)
        const isFar = (p: Placement) => !nearSet.has(p)
        const groups: FieldGroupSpec[] = []
        const addGroup = (part: MeshPartSpec, filter?: (p: Placement) => boolean) => {
          const res = createPartResources(part, wind, textures)
          heroChunkRes.push(res)
          groups.push({
            name: part.name,
            res,
            castShadow: part.castShadow,
            receiveShadow: true,
            range: [0, Infinity],
            filter,
          })
        }
        for (const part of spec.parts) addGroup(part)
        if (nearSet.size > 0) {
          addGroup(lod.near, isNear)
          for (const np of lod.nearExtra ?? []) addGroup(np, isNear)
        }
        if (hasFar) {
          addGroup(lod.far, isFar)
          for (const fp of lod.farExtra ?? []) addGroup(fp, isFar)
        }
        heroChunkMeshes.push(...buildChunkField(placements, groups, HERO_CHUNK_SIZE).meshes)
      } else {
        for (const part of spec.parts) {
          heroMeshes.push(buildPartMesh(placements, part, wind, textures))
        }
      }
    }

    // 高密度フィールドの共有リソース（芝生・森2段）
    const grassRes = createPartResources(GRASS_PART, wind, textures)
    const forestCardRes = createPartResources(FOREST_CARD_PART, wind, textures)
    const forestCardTrunkRes = createPartResources(FOREST_CARD_TRUNK_PART, wind, textures)
    const forestSimpleRes = createPartResources(FOREST_SIMPLE_PART, wind, textures)
    const forestConeRes = createPartResources(FOREST_CONE_PART, wind, textures)

    const grass = buildGrassLayout()
    const grassA = buildChunkField(
      grass,
      [
        {
          name: 'grass-a',
          res: grassRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, 150],
          filter: (p) => p.tier === 0,
        },
      ],
      100,
    )
    const grassB = buildChunkField(
      grass,
      [
        {
          name: 'grass-b',
          res: grassRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, Infinity],
          filter: (p) => p.tier === 1,
        },
      ],
      200,
    )
    const forest = buildForestLayout()
    const forestField = buildChunkField(
      forest,
      [
        {
          name: 'forest-card',
          res: forestCardRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, 140],
        },
        {
          name: 'forest-card-trunk',
          res: forestCardTrunkRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, 140],
        },
        {
          name: 'forest-simple',
          res: forestSimpleRes,
          castShadow: false,
          receiveShadow: true,
          range: [140, 240],
        },
        {
          name: 'forest-cone',
          res: forestConeRes,
          castShadow: false,
          receiveShadow: false,
          range: [240, Infinity],
        },
      ],
      50,
    )

    return {
      heroMeshes,
      chunkMeshes: [
        ...heroChunkMeshes,
        ...grassA.meshes,
        ...grassB.meshes,
        ...forestField.meshes,
      ],
      chunks: [...grassA.chunks, ...grassB.chunks, ...forestField.chunks],
      colliders: buildTreeColliders(broadleafPlacements, cedarPlacements),
      forestTrimesh: buildForestTrimesh(forest),
      shared: [
        ...heroChunkRes,
        grassRes,
        forestCardRes,
        forestCardTrunkRes,
        forestSimpleRes,
        forestConeRes,
      ] as PartResources[],
    }
  }, [wind, textures])

  // 毎フレーム: uTime 更新。0.2s スロットルでチャンク距離可視を更新。
  useFrame((state, delta) => {
    wind.uTime.value = state.clock.elapsedTime
    visTimer.current += delta
    if (visTimer.current < 0.2) return
    visTimer.current = 0
    const cam = state.camera.position
    for (const chunk of built.chunks) {
      const d = Math.hypot(cam.x - chunk.centerX, cam.z - chunk.centerZ)
      for (const e of chunk.entries) {
        e.mesh.visible = d >= e.min && d <= e.max
      }
    }
  })

  useEffect(() => {
    return () => {
      for (const mesh of built.heroMeshes) {
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
        mesh.dispose()
      }
      // チャンク mesh は instance バッファのみ所有（geo/mat は shared）
      for (const mesh of built.chunkMeshes) mesh.dispose()
      for (const res of built.shared) {
        res.geo.dispose()
        res.mat.dispose()
      }
      textures.dispose()
    }
  }, [built, textures])

  return (
    <group name="vegetation">
      {built.heroMeshes.map((mesh) => (
        <primitive key={mesh.name} object={mesh} />
      ))}
      {built.chunkMeshes.map((mesh) => (
        <primitive key={mesh.name} object={mesh} />
      ))}
      {/* 幹 collider: 歩行時のすり抜け（木へのめり込み/通過）防止 */}
      <RigidBody type="fixed" colliders={false}>
        {built.colliders.map((c, i) => (
          <CylinderCollider key={i} args={[c.halfH, c.r]} position={[c.x, c.y, c.z]} />
        ))}
        {built.forestTrimesh && (
          <TrimeshCollider
            args={[built.forestTrimesh.vertices, built.forestTrimesh.indices]}
            friction={0.9}
          />
        )}
      </RigidBody>
    </group>
  )
}
