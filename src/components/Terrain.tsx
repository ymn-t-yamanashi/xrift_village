/**
 * 地形メッシュ（描画 + 物理）— チャンク化版（統合計画 T1 / D4）
 *
 * - 描画: 1km² を 200m × 5×5 = 25 チャンクへ分割。
 *   - L2 base（16seg/チャンクを連結した単一メッシュ）: 常時表示・穴ゼロ。
 *     castShadow は外す（影パスの三角形を削る。影の caster は L0 のみ）。
 *   - L0（50seg）: camera 距離 QUALITY.terrainL0Range 以内（復元 0.8×）。
 *   - L1（25seg）: camera 距離 QUALITY.terrainL1Range 以内（復元 0.8×）。
 *   チャンク距離は AABB クランプ、LOD はヒステリシス付き（./terrain/chunks）。
 *   base と L0/L1 の重なり面は polygonOffset（material clone）で Z-fighting を回避。
 * - 遅延生成: chunkGenBudgetMs/フレームの予算内で行単位の time-slicing。
 *   camera 距離の近い未生成チャンクから順に構築（起動時はスポーン近傍が先）。
 * - テクスチャ: ./terrain/detail のプロシージャルセット（Q3-B: size は
 *   QUALITY.texScale 乗数、aniso は QUALITY.aniso 上限）。UV はワールド整列。
 * - 物理: 既存の trimesh collider（128seg）を無変更で維持。
 * - <Physics>（@react-three/rapier）の内でマウントすること。
 *
 * フェード復元について: 不透明マテリアルのクロスフェードは描画順コストがある
 * ため v1 では不採用。geometry 差の小さいティア + 0.8×ヒステリシス + フォグ +
 * 近傍優先生成で pop-in を抑える（chunks.ts 冒頭コメント参照）。
 */

import { Fragment, useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { RigidBody, TrimeshCollider } from '@react-three/rapier'

import { QUALITY } from '../quality'
import { buildTerrainCollider } from './terrain/collider'
import {
  L0_SEGMENTS,
  L1_SEGMENTS,
  advanceChunkBuild,
  buildBaseGeometry,
  chunkDistance,
  createChunkBuildState,
  createChunkGeometry,
  createChunkIndex,
  enumerateChunkCells,
  nextChunkLevel,
  type ChunkBuildState,
  type ChunkCell,
} from './terrain/chunks'
import { createGroundDetailSet } from './terrain/detail'

/** 物理colliderの分割数（128 → 16,641頂点 / 32,768三角形・無変更） */
const COLLIDER_SEGMENTS = 128

interface ChunkSlot {
  cell: ChunkCell
  l0: ChunkBuildState
  l1: ChunkBuildState
  l0Mesh: THREE.Mesh | null
  l1Mesh: THREE.Mesh | null
  /** 現在の LOD（-1=base のみ）。ヒステリシス状態 */
  level: number
}

interface TerrainAssets {
  cells: ChunkCell[]
  slots: ChunkSlot[]
  collider: ReturnType<typeof buildTerrainCollider>
  detail: ReturnType<typeof createGroundDetailSet>
  baseGeometry: THREE.BufferGeometry
  baseMaterial: THREE.MeshStandardMaterial
  /** L0/L1 共用（polygonOffset 付き clone）。同一テクスチャを共有する */
  lodMaterial: THREE.MeshStandardMaterial
}

export function Terrain() {
  const gl = useThree((s) => s.gl)

  const assets = useMemo<TerrainAssets>(() => {
    const cells = enumerateChunkCells()
    const detail = createGroundDetailSet()
    const collider = buildTerrainCollider(COLLIDER_SEGMENTS)

    // base（L2）は常時表示のためマウント時に同期構築（穴ゼロ）。
    // 旧単一メッシュ（66k頂点）の ~1/9 工作量。
    const baseGeometry = buildBaseGeometry(cells)
    const baseMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detail.map,
      // normalMap は品質ティアで off にできる（low）。本体テクスチャは生成されるまま
      normalMap: QUALITY.normalMapOn ? detail.normalMap : undefined,
      roughnessMap: detail.roughnessMap,
      roughness: 1,
      metalness: 0,
    })
    // 草の房・土の凹凸は控えめに（強すぎるとノイズになる）
    baseMaterial.normalScale.set(0.8, 0.8)

    // L0/L1 用 clone: base との重なり面での Z-fighting を polygonOffset で回避
    const lodMaterial = baseMaterial.clone()
    lodMaterial.polygonOffset = true
    lodMaterial.polygonOffsetFactor = -1
    lodMaterial.polygonOffsetUnits = -1

    const indexL0 = createChunkIndex(L0_SEGMENTS)
    const indexL1 = createChunkIndex(L1_SEGMENTS)

    const slots: ChunkSlot[] = cells.map((cell) => {
      const cg0 = createChunkGeometry(L0_SEGMENTS)
      cg0.geometry.setIndex(indexL0)
      const cg1 = createChunkGeometry(L1_SEGMENTS)
      cg1.geometry.setIndex(indexL1)
      return {
        cell,
        l0: createChunkBuildState(cg0),
        l1: createChunkBuildState(cg1),
        l0Mesh: null,
        l1Mesh: null,
        level: -1,
      }
    })

    return { cells, slots, collider, detail, baseGeometry, baseMaterial, lodMaterial }
  }, [])

  // 異方性フィルタリング（mount-frozen: QUALITY.aniso を上限に、GPU 能力でクランプ）
  useEffect(() => {
    const aniso = Math.min(QUALITY.aniso, gl.capabilities.getMaxAnisotropy())
    assets.detail.map.anisotropy = aniso
    assets.detail.normalMap.anisotropy = aniso
    assets.detail.roughnessMap.anisotropy = aniso
  }, [gl, assets])

  // useMemo 生成のアセットはアンマウント時に破棄する
  useEffect(
    () => () => {
      for (const s of assets.slots) {
        s.l0.cg.geometry.dispose()
        s.l1.cg.geometry.dispose()
      }
      assets.baseGeometry.dispose()
      assets.baseMaterial.dispose()
      assets.lodMaterial.dispose()
      assets.detail.dispose()
    },
    [assets],
  )

  useFrame((state) => {
    const { slots } = assets
    const cam = state.camera.position

    // 1) 遅延生成: 予算内に「camera 距離が近い未生成チャンク」から行単位で構築
    const deadline = performance.now() + Math.max(0, QUALITY.chunkGenBudgetMs)
    for (;;) {
      let bestState: ChunkBuildState | null = null
      let bestCell: ChunkCell | null = null
      let bestDist = Infinity
      for (const s of slots) {
        const d = chunkDistance(s.cell, cam.x, cam.z)
        if (!s.l0.done && d < bestDist) {
          bestDist = d
          bestState = s.l0
          bestCell = s.cell
        }
        if (!s.l1.done && d < bestDist) {
          bestDist = d
          bestState = s.l1
          bestCell = s.cell
        }
      }
      if (!bestState || !bestCell) break
      const filled = advanceChunkBuild(bestState, bestCell, Number.POSITIVE_INFINITY, deadline)
      if (filled === 0) break // 予算が初行の前に尽きた
      if (!bestState.done) break // 構築中チャンクは次フレームで再開
    }

    // 2) LOD 可視化（ヒステリシス付き）+ 影 caster 設定（live: terrainShadowCaster）
    const r0 = QUALITY.terrainL0Range
    const r1 = QUALITY.terrainL1Range
    const caster = QUALITY.terrainShadowCaster
    for (const s of slots) {
      const d = chunkDistance(s.cell, cam.x, cam.z)
      s.level = nextChunkLevel(s.level, d, r0, r1)
      if (s.l0Mesh) {
        const v = s.level === 0 && s.l0.done
        if (s.l0Mesh.visible !== v) s.l0Mesh.visible = v
        if (s.l0Mesh.castShadow !== caster) s.l0Mesh.castShadow = caster
      }
      if (s.l1Mesh) {
        const v = s.level === 1 && s.l1.done
        if (s.l1Mesh.visible !== v) s.l1Mesh.visible = v
      }
    }
  })

  return (
    <RigidBody type="fixed" colliders={false}>
      <TrimeshCollider args={[assets.collider.vertices, assets.collider.indices]} friction={0.85} />
      {/* base（L2）: 常時表示。影の caster には含めない */}
      <mesh geometry={assets.baseGeometry} material={assets.baseMaterial} receiveShadow />
      {assets.slots.map((s) => (
        <Fragment key={`${s.cell.ix}-${s.cell.iz}`}>
          <mesh
            ref={(m) => {
              s.l0Mesh = m
            }}
            geometry={s.l0.cg.geometry}
            material={assets.lodMaterial}
            receiveShadow
            visible={false}
          />
          <mesh
            ref={(m) => {
              s.l1Mesh = m
            }}
            geometry={s.l1.cg.geometry}
            material={assets.lodMaterial}
            receiveShadow
            visible={false}
          />
        </Fragment>
      ))}
    </RigidBody>
  )
}
