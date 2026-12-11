/**
 * 地形チャンク構築（統合計画 T1 / D4）— Stream B 所有
 *
 * 1km² の地形を 200m × 5×5 = 25 チャンクへ分割し、距離別の LOD を提供する。
 *
 * - L0 = 50seg / チャンク（ QUALITY.terrainL0Range に表示、復元 0.8× ）
 * - L1 = 25seg / チャンク（ QUALITY.terrainL1Range に表示、復元 0.8× ）
 * - L2 = base 統合メッシュ（16seg/チャンクを 25 個連結。常時表示・穴ゼロ）
 *
 * 実装上の要点:
 * - 高さは getTerrainHeight、法線は getTerrainGradient（純関数の有限差分）
 *   から計算する。computeVertexNormals を使わないためチャンク境界の法線
 *   シームが発生しない（共有辺の頂点は必ず同一の法線になる）。
 * - index は Uint16（チャンク最大頂点 51×51 = 2,601 < 65,536）。
 *   同一 seg の index はチャンク間で共有し、GPU バッファも 1 つにする。
 * - UV はワールド整列（ (x+half)/DETAIL_TILE_M ）でチャンク跨ぎのタイル
 *   目地を揃える。RepeatWrapping の detailed テクスチャは repeat (1,1)。
 * - 遅延生成は行（iy）単位で分割する。呼び出し側が deadline（ms）を渡し
 *   行ごとに超過を判定する（chunkGenBudgetMs / フレーム、chunk 内 time-slicing）。
 * - headless-safe: モジュールロード時に WebGL / DOM へ触れない。
 *
 * 注意（フェードについて）: AGENTS の「復元はフェード」に対し、不透明マテリアルの
 * クロスフェードは transparent パスと描画順コストを抱えるため v1 では不採用。
 * 代替として (a) ティア間のgeometry差が小さい、(b) 0.8×ヒステリシス、
 * (c) 遠景はフォグで隠れる、(d) スポーン近傍優先生成、で pop-in を抑える。
 */

import * as THREE from 'three'

import { WORLD } from '../../constants'
import { getTerrainGradient, getTerrainHeight } from '../../terrain/heightfield'
import { DETAIL_TILE_M } from './detail'
import { paintTerrainVertex, type Rgb } from './paint'

/** チャンク 1辺（m） */
export const CHUNK_SIZE = 200
/** 1辺のチャンク数（5×5 = 25） */
export const CHUNKS_PER_SIDE = WORLD.size / CHUNK_SIZE
/** L0（高詳細）の分割数 / チャンク */
export const L0_SEGMENTS = 50
/** L1（中詳細）の分割数 / チャンク */
export const L1_SEGMENTS = 25
/** L2 base（常時表示の統合メッシュ）の分割数 / チャンク */
export const L2_SEGMENTS = 16
/** LOD 復元のヒステリシス係数（プラン §3: 土地 0.8×） */
export const LOD_RESTORE = 0.8

export interface ChunkCell {
  ix: number
  iz: number
  /** XZ 境界（ワールド m） */
  x0: number
  z0: number
  x1: number
  z1: number
  centerX: number
  centerZ: number
}

/** 25 チャンクのセル一覧（iz 優先の行優先順） */
export function enumerateChunkCells(): ChunkCell[] {
  const cells: ChunkCell[] = []
  const n = Math.round(CHUNKS_PER_SIDE)
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const x0 = -WORLD.half + ix * CHUNK_SIZE
      const z0 = -WORLD.half + iz * CHUNK_SIZE
      cells.push({
        ix,
        iz,
        x0,
        z0,
        x1: x0 + CHUNK_SIZE,
        z1: z0 + CHUNK_SIZE,
        centerX: x0 + CHUNK_SIZE / 2,
        centerZ: z0 + CHUNK_SIZE / 2,
      })
    }
  }
  return cells
}

/** camera 点からチャンク AABB（XZ）へのクランプ距離 m */
export function chunkDistance(cell: ChunkCell, x: number, z: number): number {
  const dx = Math.max(cell.x0 - x, 0, x - cell.x1)
  const dz = Math.max(cell.z0 - z, 0, z - cell.z1)
  return Math.hypot(dx, dz)
}

/**
 * LOD 選択（シュミットトリガ）。
 * cur が表示中なら range まで維持、非表示なら 0.8×range までで復元する。
 * 戻り値: 0=L0 / 1=L1 / -1=base のみ。
 */
export function nextChunkLevel(cur: number, dist: number, r0: number, r1: number): number {
  if (cur === 0 ? dist <= r0 : dist <= r0 * LOD_RESTORE) return 0
  if (cur === 1 ? dist <= r1 : dist <= r1 * LOD_RESTORE) return 1
  return -1
}

/** 進行中のチャンク構築状態（行カーソル） */
export interface ChunkGeometry {
  geometry: THREE.BufferGeometry
  positions: THREE.BufferAttribute
  colors: THREE.BufferAttribute
  normals: THREE.BufferAttribute
  uvs: THREE.BufferAttribute
  seg: number
}

export interface ChunkBuildState {
  cg: ChunkGeometry
  /** 次に埋める行（iy）。seg を超えたら完了 */
  row: number
  done: boolean
}

const scratchRgb: Rgb = { r: 0, g: 0, b: 0 }

/** 空のチャンク geometry（full-size の attribute を事前確保）を生成する */
export function createChunkGeometry(seg: number): ChunkGeometry {
  const geometry = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, seg, seg)
  geometry.rotateX(-Math.PI / 2) // XY → XZ（巻き順・法線 +y は collider.ts と同一）
  const positions = geometry.getAttribute('position') as THREE.BufferAttribute
  const count = positions.count
  const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  const normals = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  const uvs = new THREE.BufferAttribute(new Float32Array(count * 2), 2)
  geometry.setAttribute('color', colors)
  geometry.setAttribute('normal', normals)
  geometry.setAttribute('uv', uvs)
  return { geometry, positions, colors, normals, uvs, seg }
}

/**
 * seg 用の index テンプレ（Uint16）。PlaneGeometry と同一の分割・巻き順。
 * 同一 seg のチャンク間でこの attribute を共有できる（GPU バッファ 1 つ）。
 */
export function createChunkIndex(seg: number): THREE.BufferAttribute {
  const n = seg + 1
  const indices = new Uint16Array(seg * seg * 6)
  let t = 0
  for (let iz = 0; iz < seg; iz++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iz * n + ix
      // PlaneGeometry: (a, a+n, a+1) と (a+n, a+n+1, a+1)
      indices[t++] = a
      indices[t++] = a + n
      indices[t++] = a + 1
      indices[t++] = a + n
      indices[t++] = a + n + 1
      indices[t++] = a + 1
    }
  }
  return new THREE.BufferAttribute(indices, 1)
}

/**
 * 行 iy の頂点をワールド座標・頂点カラー・勾配法線・ワールドUV で埋める。
 * 各頂点は 1 回だけ書かれること（row カーソルは単調増加）。
 */
export function fillChunkRow(cg: ChunkGeometry, offsetX: number, offsetZ: number, iy: number): void {
  const { colors, normals, uvs, positions, seg } = cg
  const n = seg + 1
  const start = iy * n
  const step = CHUNK_SIZE / seg
  const half = CHUNK_SIZE / 2
  for (let k = 0; k < n; k++) {
    const i = start + k
    // ローカル座標は (ix, iy) から解析的に求める（PlaneGeometry + rotateX(-π/2) と同一）。
    // attribute の現値に依存しないため、同一行の書き換えでも安全（冪等）。
    const wx = k * step - half + offsetX
    const wz = iy * step - half + offsetZ
    const y = getTerrainHeight(wx, wz)
    positions.setXYZ(i, wx, y, wz)
    paintTerrainVertex(wx, wz, y, scratchRgb)
    colors.setXYZ(i, scratchRgb.r, scratchRgb.g, scratchRgb.b)
    // 法線 = 勾配の有限差分（純関数 → チャンク境界のシームなし）
    const [gx, gz] = getTerrainGradient(wx, wz)
    const inv = 1 / Math.hypot(gx, 1, gz)
    normals.setXYZ(i, -gx * inv, inv, -gz * inv)
    // UV: ワールド整列（1タイル = DETAIL_TILE_M メートル）
    uvs.setXY(i, (wx + WORLD.half) / DETAIL_TILE_M, (wz + WORLD.half) / DETAIL_TILE_M)
  }
}

/** チャンク構築の完了処理（GPU アップロード指定 + バウンディング球） */
export function finalizeChunk(cg: ChunkGeometry): void {
  cg.positions.needsUpdate = true
  cg.colors.needsUpdate = true
  cg.normals.needsUpdate = true
  cg.uvs.needsUpdate = true
  cg.geometry.computeBoundingSphere()
}

export function createChunkBuildState(cg: ChunkGeometry): ChunkBuildState {
  return { cg, row: 0, done: false }
}

/**
 * 行単位で構築を進める。deadlineMs（performance.now 基準）を超える直前に
 * 打ち切る。完了時は finalizeChunk を呼ぶ。埋めた行数を返す。
 */
export function advanceChunkBuild(
  st: ChunkBuildState,
  cell: ChunkCell,
  maxRows: number,
  deadlineMs: number,
): number {
  let filled = 0
  while (st.row <= st.cg.seg && filled < maxRows) {
    fillChunkRow(st.cg, cell.centerX, cell.centerZ, st.row)
    st.row += 1
    filled += 1
    if (performance.now() > deadlineMs) break
  }
  if (st.row > st.cg.seg) {
    st.done = true
    finalizeChunk(st.cg)
  }
  return filled
}

/**
 * L2 base: 全チャンク（16seg）を 1 つの geometry へ連結する（同期構築・常時表示）。
 * 頂点はチャンク単位で複製（境界の重複は許容）。index は Uint16（全体 7,225 頂点）。
 */
export function buildBaseGeometry(cells: ChunkCell[]): THREE.BufferGeometry {
  const seg = L2_SEGMENTS
  const n = seg + 1
  const per = n * n
  const cellCount = cells.length
  const positions = new Float32Array(cellCount * per * 3)
  const colors = new Float32Array(cellCount * per * 3)
  const normals = new Float32Array(cellCount * per * 3)
  const uvs = new Float32Array(cellCount * per * 2)
  const indices = new Uint16Array(cellCount * seg * seg * 6)

  let vOff = 0
  let iOff = 0
  let vBase = 0
  for (const cell of cells) {
    const cg = createChunkGeometry(seg)
    for (let iy = 0; iy <= seg; iy++) {
      fillChunkRow(cg, cell.centerX, cell.centerZ, iy)
    }
    positions.set(cg.positions.array as Float32Array, vOff * 3)
    colors.set(cg.colors.array as Float32Array, vOff * 3)
    normals.set(cg.normals.array as Float32Array, vOff * 3)
    uvs.set(cg.uvs.array as Float32Array, vOff * 2)
    for (let iz = 0; iz < seg; iz++) {
      for (let ix = 0; ix < seg; ix++) {
        const a = vBase + iz * n + ix
        indices[iOff++] = a
        indices[iOff++] = a + n
        indices[iOff++] = a + 1
        indices[iOff++] = a + n
        indices[iOff++] = a + n + 1
        indices[iOff++] = a + 1
      }
    }
    vOff += per
    vBase += per
    cg.geometry.dispose() // GPU 未アップロードの一時 geometry
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeBoundingSphere()
  return geometry
}
