/**
 * 植生: スギヒーロー＋高密度の森＋広葉樹＋竹林＋芦/葦＋芝生(2テンダ)＋イネ
 *
 * - 木はすべてプロシージャルテクスチャを当てる（幹=バーク、樹冠=斑紋、
 *   広葉樹 near=葉テクスチャの葉カード alphaTest、スギ near=針葉テクスチャ
 *   の針葉カード alphaTest、竹=縦繊維テクスチャ）。ヒーロー スギの樹冠は
 *   歩行スライン距離で LOD 分割（near/far）＋ 100m 空間チャンク分割で
 *   frustum culling を有効化（チャンク外は描画スキップ）。
 * - 高密度の森（縁の山塊＋hill、約6.4万本 ≈ スギ100倍）は 50m チャンク
 *   ＋チャンク中心距離で LOD: impostor ベイク成功後は ≤50m=針葉カード
 *   約640枚＋バーク幹（復元 0.85×ヒステリシス）、>50m=オクタヘドラル
 *   インポスター（cull 600m）。ベイク失敗時は従来 3 段（≤80m=カード/
 *   80〜240m=簡易スギ36tri/>240m=コーン7tri）を温存。チャンクごとに
 *   4 mesh を持ち（時間的に排他）、frustum culling＋0.2s スロットル
 *   の距離可視更新で描画。
 * - オクタヘドラル インポスター（AGENTS ノート準拠）: アトラス2種
 *   （スギ/広葉、2048²・low 1024²）。マウント時フレーム分割ベイク
 *   （16視点/フレーム、完了まで count=0）、readback 被覆検査通過後の
 *   み旧 path を切替（失敗時 warn1回＋旧 path 温存）。ヒーロー far 帯
 *   （スギ >90m/広葉 >42m）も impostor へ切替。メンバーシップは
 *   swap-pop インデックス圧縮＋near/far/impostor カウンター分離＋
 *   ヒステリシス 0.85×。
 * - 芝生 約92万房（15倍）: tier0=歩行スライン 0.48m 密カーペット
 *   （可視 ≤150m、100m チャンク）、tier1=全面 1.15m アンダーレイ
 *   （可視 ≤220m・low 160m、200m チャンク、frustum culling、復元
 *   0.8×）。low は grassStride=2 で tier1 房数半分。4枚ブレード8三角形。
 * - Shared の geometry/material は part ごとに 1 セット（チャンク mesh
 *   で共有）、アンマウント時 1 回だけ dispose。チャンク mesh は
 *   instanceMatrix/instanceColor を所有。
 * - 木 collider: 広葉樹・ヒーロー スギは CylinderCollider、森は歩行
 *   スライン ≤160m の六角柱を 1 つの trimesh にマージ（≤1.5万本）。
 * - 竹・芦・葦・イネはチャンク化（200m）で frustum culling を有効化。
 * - 風: 共有 wind ユニフォーム。全植生は空間位相（mvPosition 由来、
 *   共有 geometry は aPhase を持たず定数 0 読込）。突風が空間を伝わる。
 */
import { useFrame, useThree } from '@react-three/fiber'
import { CylinderCollider, RigidBody, TrimeshCollider } from '@react-three/rapier'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { ROAD, SPAWN, WORLD } from '../constants'
import { QUALITY } from '../quality'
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
  createBaker,
  type BakeResult,
  type BakeSource,
  type BakeSourcePart,
} from './vegetation/impostor/bake'
import { SwapPopField } from './vegetation/impostor/field'
import {
  createImpostorMaterial,
  createImpostorUniforms,
  type ImpostorUniformSet,
} from './vegetation/impostor/material'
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
    // 塊フィラーなし）＋頂上スパイク。カードの wind・flutter は樹冠と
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

/** 森スギ 近帯（チャンク中心 ≤80m）: 針葉カード約640枚（ヒーローと同一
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

/** 森スギ 中帯（80〜240m）: 簡易木 36 三角形 */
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
    // Q3-A: normalMapOn=false（low/Quest）ではノーマルマップを載せない
    if (QUALITY.normalMapOn) {
      material.normalMap = textures.bark.normalMap
      material.normalScale = new THREE.Vector2(0.85, 0.85)
    }
    material.roughnessMap = textures.bark.roughnessMap
  } else if (part.texture === 'foliage') {
    // Q4: foliage は albedo のみ（CanvasTexture・normal/roughness 生成廃止）
    material.map = textures.foliage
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

/** チャンクフィールドのグループ（共有リソース＋距離レンジ＋フィルタ） */
interface FieldGroupSpec {
  name: string
  res: PartResources
  castShadow: boolean
  receiveShadow: boolean
  /** チャンク中心距離 [min, max] メートル（max=Infinity で常時可視） */
  range: readonly [number, number]
  filter?: (p: Placement) => boolean
  /** エントリ別ヒステリシス復元係数（既定 1=ステートレス） */
  recover?: number
  /** エントリ別 live max 距離（grass tier1 / 森 impostor 帯等） */
  maxOf?: () => number
}

interface ChunkEntry {
  mesh: THREE.InstancedMesh
  min: number
  max: number
  /** ヒステリシス: hi = visible ? max : max*recover（草 0.8/impostor 0.85） */
  recover: number
  /** live max 距離の供給関数（毎更新で評価） */
  maxOf?: () => number
  /** false = impostor ベイク成功後の旧 path 無効化（温存フラグ） */
  enabled: boolean
  /** 現在の可視状態（ヒステリシス記憶） */
  visible: boolean
  /** エントリ名（forest-card 検索等） */
  name: string
}

interface ChunkRecord {
  centerX: number
  centerZ: number
  entries: ChunkEntry[]
  /** チャンク内の配置 index（trackTrees 時のみ・森 impostor 同期用） */
  trees: number[]
}

/**
 * 高密度配置をチャンク単位に分割して InstancedMesh 群を作る。
 * 各チャンク mesh は frustumCulled（boundingSphere はインスタンス込み）で、
 * 距離レンジは useFrame のスロットル更新で visible を切り替える。
 * trackTrees 時、チャンク毎の配置 index も記録する（森 impostor の
 * メンバーシップ切替用）。
 */
function buildChunkField(
  placements: readonly Placement[],
  groups: readonly FieldGroupSpec[],
  chunkSize: number,
  trackTrees = false,
): { meshes: THREE.InstancedMesh[]; chunks: ChunkRecord[] } {
  const meshes: THREE.InstancedMesh[] = []
  const chunks: ChunkRecord[] = []
  const n = Math.ceil(WORLD.size / chunkSize)
  const buckets: number[][] = Array.from({ length: n * n }, () => [])
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i]
    const qx = Math.min(n - 1, Math.max(0, Math.floor((p.x + WORLD.half) / chunkSize)))
    const qz = Math.min(n - 1, Math.max(0, Math.floor((p.z + WORLD.half) / chunkSize)))
    buckets[qz * n + qx].push(i)
  }
  for (let qz = 0; qz < n; qz++) {
    for (let qx = 0; qx < n; qx++) {
      const idxs = buckets[qz * n + qx]
      if (idxs.length === 0) continue
      const centerX = -WORLD.half + (qx + 0.5) * chunkSize
      const centerZ = -WORLD.half + (qz + 0.5) * chunkSize
      const entries: ChunkEntry[] = []
      for (const g of groups) {
        const sel = g.filter
          ? idxs.map((i) => placements[i]).filter(g.filter)
          : idxs.map((i) => placements[i])
        if (sel.length === 0) continue
        const mesh = new THREE.InstancedMesh(g.res.geo, g.res.mat, sel.length)
        fillInstances(mesh, sel)
        mesh.castShadow = g.castShadow
        mesh.receiveShadow = g.receiveShadow
        mesh.name = `${g.name}-${qx}-${qz}`
        mesh.computeBoundingSphere()
        if (mesh.boundingSphere) mesh.boundingSphere.radius += 0.8
        meshes.push(mesh)
        entries.push({
          mesh,
          min: g.range[0],
          max: g.range[1],
          recover: g.recover ?? 1,
          maxOf: g.maxOf,
          enabled: true,
          visible: false,
          name: g.name,
        })
      }
      if (entries.length > 0) {
        chunks.push({ centerX, centerZ, entries, trees: trackTrees ? idxs : [] })
      }
    }
  }
  return { meshes, chunks }
}

/** ヒーロー木（広葉樹・スギ）の空間チャンクサイズ（m）。
 *  チャンク毎の InstancedMesh＋boundingSphere で frustum culling を
 *  有効化し、視界外のチャンクを描画しない（LOD 帯分割は従来どおり）。 */
const HERO_CHUNK_SIZE = 100

/** impostor 入/出ヒステリシス係数（AGENTS ノート 5.6 / プラン §3） */
const IMPOSTOR_RECOVER = 0.85

/** 竹・芦・葦・イネ等のチャンクサイズ（m）（Q2: frustum culling 有効化） */
const FIELD_CHUNK_SIZE = 200

/** ヒーロー種のバンド別インスタンス フィールド（T3: near/far 切替） */
interface HeroPartField {
  band: 'all' | 'near' | 'far'
  field: SwapPopField
}

/** ヒーロー種ランタイム（レガシー chunks ＋ partFields ＋ impostor） */
interface HeroSpeciesRuntime {
  name: string
  placements: readonly Placement[]
  /** 木毎: true=near 帯（spine ≤ nearDist の静的分割・変更なし） */
  nearBand: boolean[]
  partFields: HeroPartField[]
  impField: SwapPopField
  /** 木毎 impostor 状態（ヒステリシス記憶） */
  impState: boolean[]
  /** 旧 path のチャンク（ベイク成功フラグ背後で温存） */
  chunkRecords: ChunkRecord[]
  /** true=impostor アクティブ（旧 chunks 無効化済み） */
  active: boolean
}

interface ImpostorExtras {
  plane: THREE.PlaneGeometry
  materials: THREE.MeshBasicMaterial[]
  sets: ImpostorUniformSet[]
}

interface BuiltVegetation {
  chunkMeshes: THREE.InstancedMesh[]
  chunks: ChunkRecord[]
  heroRuntimes: HeroSpeciesRuntime[]
  impostorMeshes: THREE.InstancedMesh[]
  forestChunks: ChunkRecord[]
  forestNearEntries: ChunkEntry[]
  forestFarEntries: ChunkEntry[]
  forestCardEntries: (ChunkEntry | undefined)[]
  forestImpOn: boolean[]
  forestImpField: SwapPopField
  forestActive: boolean
  colliders: TreeCollider[]
  forestTrimesh: { vertices: Float32Array; indices: Uint32Array } | null
  shared: PartResources[]
  bakeSources: BakeSource[]
  impExtras: ImpostorExtras
}

/**
 * チャンク可視更新（0.2s スロットル共有・Q1: エントリ別ヒステリシス）。
 * hi = visible ? max : max*recover — 可視エントリは max で隠し、非可視は
 * recover×max で復元（デッドバンド振動を防止）。min 境界はステートレス
 * （d >= min、連続帯のギャップ防止）。森 impostor アクティブ時はチャンク
 * 毎にカード⇄impostor を切替、ヒーロー種は木毎の near/far/impostor
 * メンバーシップを同期する。
 */
function updateVegetationVisibility(
  built: BuiltVegetation,
  camX: number,
  camZ: number,
): void {
  for (const chunk of built.chunks) {
    const d = Math.hypot(camX - chunk.centerX, camZ - chunk.centerZ)
    for (const e of chunk.entries) {
      if (!e.enabled) {
        e.mesh.visible = false
        e.visible = false
        continue
      }
      const max = e.maxOf ? e.maxOf() : e.max
      const hi = e.visible ? max : max * e.recover
      e.visible = d >= e.min && d <= hi
      e.mesh.visible = e.visible
    }
  }
  if (built.forestActive) {
    let dirty = false
    for (let ci = 0; ci < built.forestChunks.length; ci++) {
      const rec = built.forestChunks[ci]
      const d = Math.hypot(camX - rec.centerX, camZ - rec.centerZ)
      const card = built.forestCardEntries[ci]
      const want =
        !(card !== undefined && card.visible) && d <= QUALITY.impostorCullRange
      if (want !== built.forestImpOn[ci]) {
        built.forestImpOn[ci] = want
        built.forestImpField.syncBatch(rec.trees, want)
        dirty = true
      }
    }
    if (dirty) built.forestImpField.flush()
  }
  for (const rt of built.heroRuntimes) {
    if (rt.active) syncHeroSpecies(rt, camX, camZ)
  }
}

/**
 * ヒーロー種の木毎メンバーシップ切替（T3）: near/far 実 geometry ⇄
 * impostor（camera 距離・ヒステリシス 0.85×・cull=impostorCullRange）。
 * nearBand（spine 静的分割）は変更なし。入距離は live の
 * QUALITY.impostorCedarIn / impostorBroadleafIn。
 */
function syncHeroSpecies(rt: HeroSpeciesRuntime, camX: number, camZ: number): void {
  const tin =
    rt.name === 'cedar' ? QUALITY.impostorCedarIn : QUALITY.impostorBroadleafIn
  const tout = tin * IMPOSTOR_RECOVER
  const cull = QUALITY.impostorCullRange
  let dirty = false
  for (let i = 0; i < rt.placements.length; i++) {
    const p = rt.placements[i]
    const d = Math.hypot(camX - p.x, camZ - p.z)
    const imp = rt.impState[i] ? d > tout : d > tin
    const on = d <= cull
    const real = !imp && on
    if (real) {
      for (const pf of rt.partFields) {
        const want =
          pf.band === 'all' ||
          (pf.band === 'near' ? rt.nearBand[i] : !rt.nearBand[i])
        if (pf.field.sync(i, want)) dirty = true
      }
    } else {
      for (const pf of rt.partFields) {
        if (pf.field.sync(i, false)) dirty = true
      }
    }
    if (rt.impField.sync(i, imp && on)) dirty = true
    rt.impState[i] = imp
  }
  if (dirty) {
    for (const pf of rt.partFields) pf.field.flush()
    rt.impField.flush()
  }
}

/**
 * ベイク結果の適用（B1 フォールバック）: 成功時のみ impostor path へ
 * 切替 — 森カード帯を impostorForestIn ＋復元 0.85× に縮小、simple/cone
 * を無効化（enabled フラグ背後で温存）、ヒーロー旧 chunks を無効化。
 * 失敗時は旧 path を温存（warn は bake.ts 内で1回）。
 */
function applyBakeResults(
  built: BuiltVegetation,
  results: readonly BakeResult[],
  applied: Set<string>,
  camX: number,
  camZ: number,
): boolean {
  let changed = false
  for (const res of results) {
    if (applied.has(res.name)) continue
    applied.add(res.name)
    if (!res.ok) continue
    if (res.name === 'cedar') {
      for (const e of built.forestNearEntries) {
        e.recover = IMPOSTOR_RECOVER
        e.maxOf = () => QUALITY.impostorForestIn
      }
      for (const e of built.forestFarEntries) e.enabled = false
      built.forestActive = true
      changed = true
    }
    const rt = built.heroRuntimes.find((r) => r.name === res.name)
    if (rt) {
      for (const rec of rt.chunkRecords) {
        for (const e of rec.entries) e.enabled = false
      }
      rt.active = true
      changed = true
    }
  }
  if (changed) updateVegetationVisibility(built, camX, camZ)
  return changed
}

export function Vegetation() {
  const wind = useMemo(createWindUniforms, [])
  const textures = useMemo(createVegetationTextures, [])
  const gl = useThree((s) => s.gl)
  const visTimer = useRef(1)
  const bakeHandled = useRef(false)
  const appliedBakes = useRef(new Set<string>())

  const built = useMemo((): BuiltVegetation => {
    const chunkMeshes: THREE.InstancedMesh[] = []
    const chunks: ChunkRecord[] = []
    const sharedRes: PartResources[] = []
    const heroRuntimes: HeroSpeciesRuntime[] = []
    const impostorMeshes: THREE.InstancedMesh[] = []
    const impPlane = new THREE.PlaneGeometry(1, 1)
    const cedarSet = createImpostorUniforms()
    const broadSet = createImpostorUniforms()
    const matCedar = createImpostorMaterial('cedar', cedarSet)
    const matBroad = createImpostorMaterial('broadleaf', broadSet)
    // impostor mesh: count=0 開始（5.3）・swap-pop フィールド（5.5）・
    // 影オフ（ベイク済みビルボードは影を持たせない）
    const makeImpMesh = (
      name: string,
      mat: THREE.MeshBasicMaterial,
      cap: number,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(impPlane, mat, cap)
      mesh.count = 0
      mesh.visible = false
      mesh.castShadow = false
      mesh.receiveShadow = false
      mesh.frustumCulled = true
      mesh.name = name
      impostorMeshes.push(mesh)
      return mesh
    }
    let broadleafPlacements: Placement[] = []
    let cedarPlacements: Placement[] = []
    for (const spec of SPECIES) {
      const placements = spec.build()
      if (spec.name === 'broadleaf') broadleafPlacements = placements
      if (spec.name === 'cedar') cedarPlacements = placements
      if (placements.length === 0) continue
      if (spec.lod) {
        // ヒーロー: 旧チャンク path（ベイク成功フラグ背後で温存）＋
        // partFields（near/far バンド別メンバー）＋ impostor field（T3）。
        // spine 分割（nearBand）と風は空間位相（変更なし）。
        const lod = spec.lod
        const nearSet = new Set<Placement>()
        let hasFar = false
        for (const p of placements) {
          if (spineDistance(p.x, p.z) <= lod.nearDist) nearSet.add(p)
          else hasFar = true
        }
        const isNear = (p: Placement) => nearSet.has(p)
        const isFar = (p: Placement) => !nearSet.has(p)
        // 共有リソースはキャッシュ（旧 chunks と partFields で共有）
        const resCache = new Map<string, PartResources>()
        const getRes = (part: MeshPartSpec): PartResources => {
          let res = resCache.get(part.name)
          if (!res) {
            res = createPartResources(part, wind, textures)
            resCache.set(part.name, res)
            sharedRes.push(res)
          }
          return res
        }
        const groups: FieldGroupSpec[] = []
        const addGroup = (part: MeshPartSpec, filter?: (p: Placement) => boolean) => {
          groups.push({
            name: part.name,
            res: getRes(part),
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
        const fallback = buildChunkField(placements, groups, HERO_CHUNK_SIZE)
        chunkMeshes.push(...fallback.meshes)
        chunks.push(...fallback.chunks)
        // band 別メンバー field（count=0 開始・swap-pop・boundingSphere に
        // pad 2m: 単位ジオメトリ＋風変位ぶんのカリング誤除去防止）
        const partFields: HeroPartField[] = []
        const addPartField = (
          part: MeshPartSpec,
          band: 'all' | 'near' | 'far',
          cap: number,
        ): void => {
          if (cap <= 0) return
          const res = getRes(part)
          const mesh = new THREE.InstancedMesh(res.geo, res.mat, cap)
          mesh.count = 0
          mesh.visible = false
          mesh.castShadow = part.castShadow
          mesh.receiveShadow = true
          mesh.frustumCulled = true
          mesh.name = `${part.name}-pf`
          chunkMeshes.push(mesh)
          partFields.push({ band, field: new SwapPopField(mesh, placements, 2) })
        }
        for (const part of spec.parts) addPartField(part, 'all', placements.length)
        if (nearSet.size > 0) {
          addPartField(lod.near, 'near', nearSet.size)
          for (const np of lod.nearExtra ?? []) addPartField(np, 'near', nearSet.size)
        }
        if (hasFar) {
          const farCap = placements.length - nearSet.size
          addPartField(lod.far, 'far', farCap)
          for (const fp of lod.farExtra ?? []) addPartField(fp, 'far', farCap)
        }
        const impMesh = makeImpMesh(
          `imp-${spec.name}`,
          spec.name === 'cedar' ? matCedar : matBroad,
          placements.length,
        )
        // pad 16m: シェーダ側ビルボード拡張（uHalfXZ/uHalfY×scale）ぶん
        const impField = new SwapPopField(impMesh, placements, 16)
        heroRuntimes.push({
          name: spec.name,
          placements,
          nearBand: placements.map((p) => nearSet.has(p)),
          partFields,
          impField,
          impState: placements.map(() => false),
          chunkRecords: fallback.chunks,
          active: false,
        })
      } else {
        // Q2: 竹・芦・葦・イネ → チャンク化（200m）で frustum culling を
        // 有効化。風は空間位相採用（共有 geometry に aPhase を持たせない
        // →定数 0 読込→空間位相。草/森と整合・buildPartMesh 廃止）。
        for (const part of spec.parts) {
          const res = createPartResources(part, wind, textures)
          sharedRes.push(res)
          const field = buildChunkField(
            placements,
            [
              {
                name: part.name,
                res,
                castShadow: part.castShadow,
                receiveShadow: true,
                range: [0, Infinity],
              },
            ],
            FIELD_CHUNK_SIZE,
          )
          chunkMeshes.push(...field.meshes)
          chunks.push(...field.chunks)
        }
      }
    }

    // 高密度フィールドの共有リソース（芝生・森）
    const grassRes = createPartResources(GRASS_PART, wind, textures)
    const forestCardRes = createPartResources(FOREST_CARD_PART, wind, textures)
    const forestCardTrunkRes = createPartResources(FOREST_CARD_TRUNK_PART, wind, textures)
    const forestSimpleRes = createPartResources(FOREST_SIMPLE_PART, wind, textures)
    const forestConeRes = createPartResources(FOREST_CONE_PART, wind, textures)
    sharedRes.push(
      grassRes,
      forestCardRes,
      forestCardTrunkRes,
      forestSimpleRes,
      forestConeRes,
    )

    // Q1: 草 tier1 可視 400m → QUALITY.grassTier1Range（220/220/160、復元
    // 0.8×）。grassStride（mount-frozen）: low で tier1 房数半分。
    const grassAll = buildGrassLayout()
    const grass =
      QUALITY.grassStride > 1
        ? grassAll.filter((p, i) => p.tier !== 1 || i % QUALITY.grassStride === 0)
        : grassAll
    const grassA = buildChunkField(
      grass,
      [
        {
          name: 'grass-a',
          res: grassRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, 150],
          recover: 0.8,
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
          range: [0, QUALITY.grassTier1Range],
          recover: 0.8,
          maxOf: () => QUALITY.grassTier1Range,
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
          range: [0, 80],
        },
        {
          name: 'forest-card-trunk',
          res: forestCardTrunkRes,
          castShadow: false,
          receiveShadow: true,
          range: [0, 80],
        },
        {
          name: 'forest-simple',
          res: forestSimpleRes,
          castShadow: false,
          receiveShadow: true,
          range: [80, 240],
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
      true,
    )
    const forestChunks = forestField.chunks
    // 森 impostor 同期用エントリ索引（T2）: card 帯=近帯・simple/cone=遠帯
    const forestCardEntries: (ChunkEntry | undefined)[] = forestChunks.map((rec) =>
      rec.entries.find((e) => e.name === 'forest-card'),
    )
    const forestNearEntries: ChunkEntry[] = []
    const forestFarEntries: ChunkEntry[] = []
    for (const rec of forestChunks) {
      for (const e of rec.entries) {
        if (e.name === 'forest-card' || e.name === 'forest-card-trunk') {
          forestNearEntries.push(e)
        } else {
          forestFarEntries.push(e)
        }
      }
    }
    const forestImpMesh = makeImpMesh('imp-forest', matCedar, forest.length)
    const forestImpField = new SwapPopField(forestImpMesh, forest, 16)

    // ベイクソース（T2/T3）: スギ=幹＋near 樹冠＋near 針葉カード、広葉=
    // near 幹＋near 樹冠＋near 葉カード。geometry は呼び出し側所有
    // （アンマウント時 dispose）。uvScale はマテリアル repeat と一致。
    const barkUv: readonly [number, number] = [
      textures.bark.map.repeat.x,
      textures.bark.map.repeat.y,
    ]
    const mkPart = (
      buildGeometry: () => THREE.BufferGeometry,
      map: THREE.Texture,
      alphaCut: number,
      uvScale: readonly [number, number],
    ): BakeSourcePart | null => {
      try {
        return { geometry: buildGeometry(), map, alphaCut, uvScale }
      } catch {
        return null
      }
    }
    const cedarParts: BakeSourcePart[] = []
    const broadParts: BakeSourcePart[] = []
    const cedarTrunk = mkPart(buildCedarTrunkGeometry, textures.bark.map, 0, barkUv)
    if (cedarTrunk) cedarParts.push(cedarTrunk)
    const cedarCrown = mkPart(
      () => buildCedarCrownGeometry('near'),
      textures.foliage,
      0,
      [1, 1],
    )
    if (cedarCrown) cedarParts.push(cedarCrown)
    const cedarNeedles = mkPart(buildCedarNeedleCardsGeometry, textures.needle, 0.5, [1, 1])
    if (cedarNeedles) cedarParts.push(cedarNeedles)
    const broadTrunk = mkPart(
      () => buildBroadleafTrunkGeometry('near'),
      textures.bark.map,
      0,
      barkUv,
    )
    if (broadTrunk) broadParts.push(broadTrunk)
    const broadCrown = mkPart(
      () => buildBroadleafCrownGeometry('near'),
      textures.foliage,
      0,
      [1, 1],
    )
    if (broadCrown) broadParts.push(broadCrown)
    const broadLeaves = mkPart(
      buildBroadleafLeafCardsGeometry,
      textures.leaf,
      0.45,
      [1, 1],
    )
    if (broadLeaves) broadParts.push(broadLeaves)
    const bakeSources: BakeSource[] = []
    if (cedarParts.length > 0) {
      bakeSources.push({ name: 'cedar', parts: cedarParts, uniforms: cedarSet.uniforms })
    }
    if (broadParts.length > 0) {
      bakeSources.push({
        name: 'broadleaf',
        parts: broadParts,
        uniforms: broadSet.uniforms,
      })
    }

    return {
      chunkMeshes,
      chunks: [
        ...chunks,
        ...grassA.chunks,
        ...grassB.chunks,
        ...forestChunks,
      ],
      heroRuntimes,
      impostorMeshes,
      forestChunks,
      forestNearEntries,
      forestFarEntries,
      forestCardEntries,
      forestImpOn: forestChunks.map(() => false),
      forestImpField,
      forestActive: false,
      colliders: buildTreeColliders(broadleafPlacements, cedarPlacements),
      forestTrimesh: buildForestTrimesh(forest),
      shared: sharedRes,
      bakeSources,
      impExtras: {
        plane: impPlane,
        materials: [matCedar, matBroad],
        sets: [cedarSet, broadSet],
      },
    }
  }, [wind, textures])

  const baker = useMemo(
    () =>
      createBaker({
        renderer: gl,
        sources: built.bakeSources,
        atlasSize: QUALITY.impostorAtlasSize,
      }),
    [gl, built],
  )

  // 毎フレーム: uTime 更新＋フレーム分割ベイクキュー（完了まで count=0）。
  // 0.2s スロットルでチャンク距離可視＋impostor メンバーシップを更新。
  useFrame((state, delta) => {
    wind.uTime.value = state.clock.elapsedTime
    if (!bakeHandled.current) {
      if (baker.active) {
        baker.step()
      } else {
        const cam = state.camera.position
        const changed = applyBakeResults(
          built,
          baker.results(),
          appliedBakes.current,
          cam.x,
          cam.z,
        )
        // impostor 切替で影のメンバーシップが変わるため、手動影マップを再ベイク
        if (changed) gl.shadowMap.needsUpdate = true
        bakeHandled.current = true
      }
    }
    visTimer.current += delta
    if (visTimer.current < 0.2) return
    visTimer.current = 0
    const cam = state.camera.position
    updateVegetationVisibility(built, cam.x, cam.z)
  })

  useEffect(() => {
    return () => {
      baker.dispose()
      for (const src of built.bakeSources) {
        for (const part of src.parts) part.geometry.dispose()
      }
      // チャンク/partField/impostor mesh は instance バッファのみ所有
      // （geo/mat は shared/impExtras）
      for (const mesh of built.chunkMeshes) mesh.dispose()
      for (const mesh of built.impostorMeshes) mesh.dispose()
      for (const res of built.shared) {
        res.geo.dispose()
        res.mat.dispose()
      }
      built.impExtras.plane.dispose()
      for (const m of built.impExtras.materials) m.dispose()
      for (const s of built.impExtras.sets) {
        s.placeholder.dispose()
        if (s.uniforms.uAtlas.value !== s.placeholder) {
          s.uniforms.uAtlas.value.dispose()
        }
      }
      textures.dispose()
    }
  }, [built, textures, baker])

  return (
    <group name="vegetation">
      {built.chunkMeshes.map((mesh) => (
        <primitive key={mesh.name} object={mesh} />
      ))}
      {built.impostorMeshes.map((mesh) => (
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
