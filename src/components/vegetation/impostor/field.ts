/**
 * Swap-pop インスタンスフィールド（AGENTS ノート 5.3/5.5 準拠）
 *
 * - 書き込みカウンターは mesh ごと（=this クラス1インスタンス1カウンター）に
 *   分離し、near/far・impostor 間で共有しない（5.3）。
 * - コンストラクタで mesh.count=0 / visible=false（初回 LOD 実行前の未書き
 *   スロット描画を防止。instanceMatrix はゼロ初期化であり単位行列ではない）。
 * - 遠方インスタンスはスケール0潰しではなくインデックス圧縮で隠す（5.5）:
 *   末尾スロットを孔へ swap-pop して count を減らす → [count, cap) は頂点
 *   シェーダ自体が走らない。
 * - flush() はメンバーシップ変化時のみ instanceMatrix/instanceColor の
 *   needsUpdate を立て、boundingSphere 再計算（+padRadius）と
 *   visible=count>0 を行う（5.6: 毎フレーム再構築しない）。
 */
import * as THREE from 'three'
import type { Placement } from '../layout'

export class SwapPopField {
  readonly mesh: THREE.InstancedMesh
  private readonly placements: readonly Placement[]
  private readonly cap: number
  /** placement id → slot（-1=不在）。slot 空間は id 空間と別（5.3） */
  private readonly slotOf: Int32Array
  /** slot → placement id（-1=空き） */
  private readonly idOf: Int32Array
  private readonly m4 = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly eu = new THREE.Euler()
  private readonly vPos = new THREE.Vector3()
  private readonly vScl = new THREE.Vector3()
  private readonly col = new THREE.Color()
  private dirty = false
  private readonly padRadius: number

  constructor(mesh: THREE.InstancedMesh, placements: readonly Placement[], padRadius = 0) {
    this.mesh = mesh
    this.placements = placements
    this.cap = mesh.instanceMatrix.count
    this.padRadius = padRadius
    this.slotOf = new Int32Array(placements.length).fill(-1)
    this.idOf = new Int32Array(this.cap).fill(-1)
    const ic =
      mesh.instanceColor ??
      new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3)
    mesh.instanceColor = ic
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    ic.setUsage(THREE.DynamicDrawUsage)
    mesh.count = 0
    mesh.visible = false
  }

  /** id を末尾スロットへ追加。変化時 true */
  add(id: number): boolean {
    if (id < 0 || id >= this.placements.length) return false
    if (this.slotOf[id] >= 0) return false
    if (this.mesh.count >= this.cap) return false
    const p = this.placements[id]
    this.eu.set(0, p.rotY, 0)
    this.q.setFromEuler(this.eu)
    this.vPos.set(p.x, p.y, p.z)
    this.vScl.set(p.scaleXZ, p.scaleY, p.scaleXZ)
    this.m4.compose(this.vPos, this.q, this.vScl)
    const slot = this.mesh.count
    this.mesh.setMatrixAt(slot, this.m4)
    this.col.setScalar(p.tint)
    const c = this.mesh.instanceColor
    if (c) c.setXYZ(slot, this.col.r, this.col.g, this.col.b)
    this.slotOf[id] = slot
    this.idOf[slot] = id
    this.mesh.count = slot + 1
    this.dirty = true
    return true
  }

  /** id を末尾 swap-pop で除去。変化時 true */
  remove(id: number): boolean {
    if (id < 0 || id >= this.placements.length) return false
    const slot = this.slotOf[id]
    if (slot < 0) return false
    const last = this.mesh.count - 1
    if (slot !== last) {
      this.mesh.getMatrixAt(last, this.m4)
      this.mesh.setMatrixAt(slot, this.m4)
      const moved = this.idOf[last]
      const c = this.mesh.instanceColor
      if (c && moved >= 0) c.setXYZ(slot, c.getX(last), c.getY(last), c.getZ(last))
      if (moved >= 0) {
        this.idOf[slot] = moved
        this.slotOf[moved] = slot
      }
    }
    this.idOf[last] = -1
    this.slotOf[id] = -1
    this.mesh.count = last
    this.dirty = true
    return true
  }

  /** 期待メンバーシップへ同期。変化時 true */
  sync(id: number, want: boolean): boolean {
    const has = this.slotOf[id] >= 0
    if (want === has) return false
    return want ? this.add(id) : this.remove(id)
  }

  /** 一括同期（変化した本数を返す） */
  syncBatch(ids: readonly number[], want: boolean): number {
    let changed = 0
    for (let i = 0; i < ids.length; i++) {
      if (this.sync(ids[i], want)) changed++
    }
    return changed
  }

  /** dirty 時のみ GPU バッファ更新＋可視化 */
  flush(): void {
    if (!this.dirty) return
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    this.mesh.computeBoundingSphere()
    if (this.mesh.boundingSphere) this.mesh.boundingSphere.radius += this.padRadius
    this.mesh.visible = this.mesh.count > 0
    this.dirty = false
  }
}
