/**
 * インフラ共通マテリアル（PALETTE 基準・プロシージャル、外部テクスチャ禁止）
 *
 * モジュールレベルの共有インスタンス。破棄はInfrastructure.tsx側では行わない。
 * normalMap は QUALITY.normalMapOn（mount-frozen）でゲーティング（plan W7）。
 */

import * as THREE from 'three'
import { PALETTE } from '../../constants'
import { QUALITY } from '../../quality'
import { createInfraTextures } from './textures'

const TEX = createInfraTextures()

const wire = (mat: THREE.MeshStandardMaterial, set: ReturnType<typeof createInfraTextures>['concrete']): void => {
  mat.map = set.map
  if (QUALITY.normalMapOn) mat.normalMap = set.normalMap
  mat.roughnessMap = set.roughnessMap
}

export const MAT = {
  /** 橋のコンクリート（床版・箱桁・barrier・橋脚） */
  concrete: new THREE.MeshStandardMaterial({
    color: PALETTE.concrete,
    roughness: 0.92,
    metalness: 0.02,
  }),
  /** 橋床の道路表面 */
  road: new THREE.MeshStandardMaterial({
    color: PALETTE.roadGravel,
    roughness: 1,
    metalness: 0,
  }),
  /** 橋台・翼壁（石） */
  stone: new THREE.MeshStandardMaterial({
    color: PALETTE.stone,
    roughness: 1,
    metalness: 0,
  }),
  /** 電柱・腕金（instanceColor で色分け: 混凝土柱/木柱） */
  pole: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.05 }),
  /** 絶縁体 */
  insulator: new THREE.MeshStandardMaterial({ color: '#c9cec0', roughness: 0.4, metalness: 0.1 }),
  /** 電線 */
  wire: new THREE.MeshStandardMaterial({ color: '#23252a', roughness: 0.55, metalness: 0.35 }),
  /** 道路デテール（vertexColors: バス停など） */
  detail: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.02 }),
  /** カーブパイプ */
  culvert: new THREE.MeshStandardMaterial({ color: '#8f8d86', roughness: 1, metalness: 0 }),
}

wire(MAT.concrete, TEX.concrete)
wire(MAT.road, TEX.road)
wire(MAT.stone, TEX.stone)
wire(MAT.culvert, TEX.concrete)
wire(MAT.pole, TEX.pole)
wire(MAT.insulator, TEX.insulator)

// 電柱・絶縁体は InstancedMesh のネイティブ UV（0..1）を使う。
// 柱は背が高いので縦 4 反復でテクセル密度を上げる（腕金は tiny なので無視できる）。
for (const tex of [TEX.pole.map, TEX.pole.normalMap, TEX.pole.roughnessMap]) {
  tex.repeat.set(1, 4)
}
