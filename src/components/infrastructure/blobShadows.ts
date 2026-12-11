/**
 * 接地 blob 影 v1（統合プラン D6）— C 所有の静的物のみ
 *
 * 対象: 電柱 / バス停 / 祠 / 橋詰ガードポスト（計 ~32 instanc = 1 ドローコール、
 * quad 2 tri ずつ ≈ 64 tri）。hero 木・実影ありの建物は除外（プラン既定）。
 *
 * 実装:
 * - 128² radial gradient（黒・中央 α0.4 → 縁 0）の単一 CanvasTexture
 * - PlaneGeometry(1,1) を XZ 平面へ回転した InstancedMesh（法線 align 配置）
 * - MeshBasicMaterial: transparent + depthWrite:false + polygonOffset
 *   + renderOrder:1 + fog:true（影は受光側へ乗るだけ・ライティング不要）
 * - 地形勾配 > 28%（tanθ、プラン 25–30% の中央値）の位置はスキップ
 *   （めり込み防止。plane は地形勾配から求めた法線に align するため gradient サンプルで配置）
 * - 電柱/バス停は QUALITY.infraPoleRange / infraBusStopRange（live）で
 *   count 圧縮（電柱カリングと同一 throttle・ヒステリシスなし）。
 *   祠・橋詰ポストは常時。QUALITY.blobShadow=false なら生成しない。
 */

import * as THREE from 'three'
import { ROAD, SHRINE } from '../../constants'
import { QUALITY } from '../../quality'
import { getTerrainGradient, getTerrainHeight } from '../../terrain/heightfield'
import { BRIDGE_LAYOUT, BUS_STOP, POLE_SPECS, deckSurfaceY } from './layout'

/** 勾配しきい値（gradient magnitude = tanθ）。0.28 ≈ 15.6° ≈ 28% */
const MAX_SLOPE = 0.28
/** 地面からの持ち上げ（m）。Z-fighting 防止の最小リフト */
const LIFT = 0.03

type BlobRangeKind = 'pole' | 'busStop' | 'always'

interface BlobEntry {
  x: number
  y: number
  z: number
  sizeX: number
  sizeZ: number
  rangeKind: BlobRangeKind
  /** 地形法線 align 済みの姿勢（平坦부는 unit quat） */
  quat: THREE.Quaternion
}

function makeRadialTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(0,0,0,0.4)')
  grad.addColorStop(0.55, 'rgba(0,0,0,0.22)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(canvas)
}

/** 傾いた地面にも plane を法線へ align（up → normalize(-gx, 1, -gz)） */
function alignQuat(gx: number, gz: number, out: THREE.Quaternion): THREE.Quaternion {
  const n = new THREE.Vector3(-gx, 1, -gz).normalize()
  return out.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n)
}

function collectEntries(): BlobEntry[] {
  const entries: BlobEntry[] = []
  const unit = new THREE.Quaternion()

  // 電柱（勾配スキップあり）
  for (const p of POLE_SPECS) {
    const [gx, gz] = getTerrainGradient(p.x, p.z, 3)
    if (Math.hypot(gx, gz) > MAX_SLOPE) continue
    entries.push({
      x: p.x,
      y: p.baseY + LIFT,
      z: p.z,
      sizeX: 1.5,
      sizeZ: 1.5,
      rangeKind: 'pole',
      quat: alignQuat(gx, gz, new THREE.Quaternion()),
    })
  }

  // バス停（勾配チェック）
  {
    const [gx, gz] = getTerrainGradient(BUS_STOP.x, BUS_STOP.z, 3)
    if (Math.hypot(gx, gz) <= MAX_SLOPE) {
      entries.push({
        x: BUS_STOP.x,
        y: BUS_STOP.baseY + LIFT,
        z: BUS_STOP.z,
        sizeX: 4.6,
        sizeZ: 3.0,
        rangeKind: 'busStop',
        quat: alignQuat(gx, gz, new THREE.Quaternion()),
      })
    }
  }

  // 祠（丘上。勾配急ならスキップ — 実影との二重込みを避ける）
  {
    const [gx, gz] = getTerrainGradient(SHRINE.cx, SHRINE.cz, 3)
    if (Math.hypot(gx, gz) <= MAX_SLOPE) {
      entries.push({
        x: SHRINE.cx,
        y: getTerrainHeight(SHRINE.cx, SHRINE.cz) + LIFT,
        z: SHRINE.cz,
        sizeX: 7,
        sizeZ: 7,
        rangeKind: 'always',
        quat: alignQuat(gx, gz, new THREE.Quaternion()),
      })
    }
  }

  // 橋詰ガードポスト（4 本・平坦なデッキ面 → gradient チェック不要）
  for (const endX of [BRIDGE_LAYOUT.deckX0 + 0.9, BRIDGE_LAYOUT.deckX1 - 0.9]) {
    const y = deckSurfaceY(endX) + LIFT
    for (const side of [-1, 1]) {
      entries.push({
        x: endX,
        y,
        z: ROAD.z + side * 3.05,
        sizeX: 0.7,
        sizeZ: 0.7,
        rangeKind: 'always',
        quat: unit,
      })
    }
  }

  return entries
}

export interface BlobShadows {
  mesh: THREE.InstancedMesh
  /** camera 距離カリング（電柱/バス停エントリの count 圧縮） */
  update(camX: number, camZ: number): void
  /** material / texture の破棄（geometry は Infrastructure 側の traverse で dispose 済み） */
  dispose(): void
}

export function createBlobShadows(): BlobShadows | null {
  if (!QUALITY.blobShadow) return null
  const entries = collectEntries()
  if (entries.length === 0) return null

  const geometry = new THREE.PlaneGeometry(1, 1)
  geometry.rotateX(-Math.PI / 2) // XZ 平面（法線 +Y）へ
  const texture = makeRadialTexture()
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    fog: true,
  })
  const mesh = new THREE.InstancedMesh(geometry, material, entries.length)
  mesh.name = 'blobShadows'
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.renderOrder = 1

  const pos = new THREE.Vector3()
  const scale = new THREE.Vector3()
  const matrix = new THREE.Matrix4()

  const writeInstance = (slot: number, entry: BlobEntry): void => {
    pos.set(entry.x, entry.y, entry.z)
    scale.set(entry.sizeX, 1, entry.sizeZ)
    matrix.compose(pos, entry.quat, scale)
    mesh.setMatrixAt(slot, matrix)
  }

  // 初期 packing は全エントリ
  for (let i = 0; i < entries.length; i += 1) writeInstance(i, entries[i])
  mesh.instanceMatrix.needsUpdate = true

  const update = (camX: number, camZ: number): void => {
    const poleR2 = QUALITY.infraPoleRange * QUALITY.infraPoleRange
    const busR2 = QUALITY.infraBusStopRange * QUALITY.infraBusStopRange
    let n = 0
    for (const e of entries) {
      if (e.rangeKind === 'pole') {
        const dx = e.x - camX
        const dz = e.z - camZ
        if (dx * dx + dz * dz > poleR2) continue
      } else if (e.rangeKind === 'busStop') {
        const dx = e.x - camX
        const dz = e.z - camZ
        if (dx * dx + dz * dz > busR2) continue
      }
      writeInstance(n, e)
      n += 1
    }
    mesh.count = n
    mesh.instanceMatrix.needsUpdate = true
  }

  const dispose = (): void => {
    material.dispose()
    texture.dispose()
  }

  return { mesh, update, dispose }
}
