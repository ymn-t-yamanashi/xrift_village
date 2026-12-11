/**
 * オクタヘドラル・インポスターのベイク（AGENTS ノート §2/§3/§5 準拠）
 *
 * マウント時フレーム分割で hemi-octahedron 64視点（16視点/フレーム）を焼く。
 * 完了まで呼び出し側は impostor mesh count=0（ノート 5.3）。各視点は正射影
 * （cameraFactor=1.0、ノート §3.1）。「見た目のまま」を自作 ShaderMaterial で
 * 焼く — 組み込み chunk は不使用（ノート 5.1: ベイクシェーダのコンパイル
 * 失敗は画面に静かなため、readback 被覆検査で失敗を検知する）。
 *
 * ライティング = hemisphere(0.5) + sun(2.4)×N・L に 1/π（BRDF_Lambert の
 * RECIPROCAL_PI。three の lights は intensity に π スケール無）を乗じる。
 * ソーステクスチャは SRGBColorSpace → r183 がハードデコード（SRGB8_ALPHA8）
 * するため全計算 linear・手動デコード不要（ノート 5.4 / plan R1-M2）。
 * RT=LinearSRGBColorSpace（書き込み=恒等）→ アトラス DataTexture=
 * NoColorSpace（サンプリング=デコード無）→ 出力は three の sRGB エンコード
 * 依存で「保存=生値 → サンプル=生値 → 出力=エンコード」の 1往復。
 *
 * ベイク後 2パス分離型 dilate（9タップ/パス）で不透明色を透明部へ広げ、
 * ミップアルファの葉消えを緩和（ノート 5.2）＋ runtime alphaClamp 0.25。
 *
 * 失敗検知（plan R1-B1）: try/catch は JS エラーのみ。シェーダコンパイル
 * 失敗は console.error のみ → readRenderTargetPixels で最水平3セルの被覆
 * 検査り、全ゼロなら失敗扱いで旧 path を温存。console.warn 1回＋
 * window.__xriftVegBake デバッグフック。
 *
 * 制約: Worker/OffscreenCanvas 禁止（code-security）→ メインスレッド
 * フレーム分割。three core のみ（addons 新規 import 禁止）。
 */
import * as THREE from 'three'
import { PALETTE, SKY, SUN } from '../../../constants'
import {
  IMPOSTOR_SPRITES_PER_SIDE,
  IMPOSTOR_VIEW_COUNT,
  type ImpostorUniforms,
} from './material'

/** hemisphere light intensity（Atmosphere.tsx の hemisphereLight=0.5 と整合。
 *  非 export のため値を重複。Atmosphere 側を変更したら同期のこと） */
const BAKE_HEMI_INTENSITY = 0.5
/** 1フレームあたり焼く視点数（メインスレッド分割でフレーム停滞を回避） */
const VIEWS_PER_FRAME = 16

/** hemi-octahedron 64視点方向（4象限×16サブサンプル）。
 *  cellIdx=配列順、col=idx%8、row=floor(idx/8)（row は下起点: GL フレーム
 *  バッファ原点と DataTexture flipY=false に整合）。 */
function buildViewDirs(): THREE.Vector3[] {
  const subs: Array<readonly [number, number]> = []
  for (let i = 0; i <= 3; i++) {
    for (let j = 0; j <= 3 - i; j++) {
      subs.push([(3 * i + 1) / 12, (3 * j + 1) / 12])
    }
  }
  for (let i = 0; i <= 2; i++) {
    for (let j = 0; j <= 2 - i; j++) {
      subs.push([(3 * i + 2) / 12, (3 * j + 2) / 12])
    }
  }
  const out: THREE.Vector3[] = []
  for (const su of [-1, 1]) {
    for (const sv of [-1, 1]) {
      for (const [u, v] of subs) {
        const fx = su * u
        const fz = sv * v
        const fy = 1 - Math.abs(fx) - Math.abs(fz)
        out.push(new THREE.Vector3(fx, fy, fz).normalize())
      }
    }
  }
  return out
}

const VIEWS: readonly THREE.Vector3[] = buildViewDirs()

/** 被覆検査セル（|d.y| 昇順先頭3 = 最水平ビュー → 樹冠シルエット最大） */
const CHECK_CELLS: readonly number[] = (() => {
  const order = VIEWS.map((v, i) => ({ i, ay: Math.abs(v.y) }))
  order.sort((a, b) => a.ay - b.ay)
  return order.slice(0, 3).map((e) => e.i)
})()

/** ベイク VS: 組み込み chunk 不使用（5.1）。custom attribute bakeColor のみ。 */
const BAKE_VS = /* glsl */ `
attribute vec3 bakeColor;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vBakeColor;
void main() {
  vUv = uv;
  vNormalW = normalize((modelMatrix * vec4(normal, 0.0)).xyz);
  vBakeColor = bakeColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

/** ベイク FS: unlit・1/π 込み。gl_FragColor は r183 の macro 変換で合法。 */
const BAKE_FS = /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uUvScale;
uniform float uAlphaCut;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uHemiIntensity;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vBakeColor;
void main() {
  vec4 tex = texture2D(uMap, vUv * uUvScale);
  if (tex.a < uAlphaCut) discard;
  vec3 n = normalize(vNormalW);
  if (!gl_FrontFacing) n = -n;
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 hemi = mix(uGroundColor, uSkyColor, 0.5 + 0.5 * n.y);
  vec3 light = (hemi * uHemiIntensity + uSunColor * uSunIntensity * ndl) * 0.3183098861837907;
  gl_FragColor = vec4(clamp(vBakeColor * tex.rgb * light, 0.0, 1.0), 1.0);
}
`

/** dilate VS: full-screen quad（clip space 直行） */
const DILATE_VS = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

/** dilate FS: セル内 9タップ・最優アルファ（真の分離型: uDir で軸切替） */
const DILATE_FS = /* glsl */ `
uniform sampler2D uSrc;
uniform vec2 uDir;
uniform float uTapStep;
uniform float uCells;
varying vec2 vUv;
void main() {
  vec2 cellF = vUv * uCells;
  vec2 cell = floor(cellF);
  vec2 local = cellF - cell;
  vec4 best = vec4(0.0);
  float bestA = -1.0;
  for (int k = -4; k <= 4; k++) {
    vec2 lp = clamp(local + uDir * uTapStep * float(k), 0.0, 0.99997);
    vec4 t = texture2D(uSrc, (cell + lp) / uCells);
    if (t.a > bestA) {
      bestA = t.a;
      best = t;
    }
  }
  gl_FragColor = best;
}
`

/** ベイクソースの1 part（geometry は借用 — 呼び出し側が所有・dispose） */
export interface BakeSourcePart {
  geometry: THREE.BufferGeometry
  map: THREE.Texture
  alphaCut: number
  uvScale: readonly [number, number]
}

export interface BakeSource {
  name: string
  parts: readonly BakeSourcePart[]
  /** ベイク成功時に書き戻すユニフォーム（runtime マテリアルと参照共有） */
  uniforms: ImpostorUniforms
}

export interface BakeResult {
  name: string
  ok: boolean
  /** 成功時のみ DataTexture（呼び出し側が所有・アンマウント時 dispose） */
  atlas: THREE.DataTexture | null
  /** セル毎被覆率（α>8 率・64セル） */
  coverage: number[]
}

export interface Baker {
  /** 未完了（step() が species 毎に finishes するまで true） */
  readonly active: boolean
  /** 1フレーム分進める。inactive になるまで毎フレーム呼ぶ */
  step(): void
  results(): readonly BakeResult[]
  dispose(): void
}

/**
 * ベイク用適応: position/normal/uv を保証し bakeColor を付加
 * （頂点カラー→白。描画側の vertexColors 設定と整合: bark=mergeUVParts
 * （color 無）→白、crown/cards=mergeColoredParts（color 有）→geometry color）。
 */
function adaptGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const base = geo.index !== null ? geo.toNonIndexed() : geo
  if (!base.getAttribute('position')) {
    if (base !== geo) base.dispose()
    throw new Error('adaptGeometry: missing position attribute')
  }
  const out = base.clone()
  if (base !== geo) base.dispose()
  const count = (out.getAttribute('position') as THREE.BufferAttribute).count
  if (!out.getAttribute('normal')) {
    const n = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) n[i * 3 + 1] = 1
    out.setAttribute('normal', new THREE.BufferAttribute(n, 3))
  }
  if (!out.getAttribute('uv')) {
    out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2))
  }
  const color = out.getAttribute('color')
  const bakeColor = new Float32Array(count * 3)
  if (color) {
    for (let i = 0; i < count; i++) {
      bakeColor[i * 3] = color.getX(i)
      bakeColor[i * 3 + 1] = color.getY(i)
      bakeColor[i * 3 + 2] = color.getZ(i)
    }
  } else {
    bakeColor.fill(1)
  }
  out.setAttribute('bakeColor', new THREE.BufferAttribute(bakeColor, 3))
  return out
}

interface SpeciesBake {
  source: BakeSource
  scene: THREE.Scene
  ownedGeos: THREE.BufferGeometry[]
  ownedMats: THREE.Material[]
  center: THREE.Vector3
  radius: number
  halfXZ: number
  halfY: number
  frustum: number
  rt: THREE.WebGLRenderTarget
  cam: THREE.OrthographicCamera
  viewIdx: number
  phase: 'views' | 'dilate' | 'read'
  dilatePass: number
  failed: boolean
  finished: boolean
}

interface RendererState {
  rt: THREE.WebGLRenderTarget | null
  scissorTest: boolean
  viewport: THREE.Vector4
  clearColor: THREE.Color
  clearAlpha: number
}

/** ベイク失敗のデバッグフック（headless-safe: window ガード） */
function reportBakeDebug(name: string, status: string, coverage: number[]): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as {
    __xriftVegBake?: Record<string, { status: string; coverage: number[] }>
  }
  if (!w.__xriftVegBake) w.__xriftVegBake = {}
  w.__xriftVegBake[name] = { status, coverage }
}

export function createBaker(opts: {
  renderer: THREE.WebGLRenderer
  sources: readonly BakeSource[]
  atlasSize: number
}): Baker {
  const { renderer, sources, atlasSize } = opts
  const cellSize = Math.floor(atlasSize / IMPOSTOR_SPRITES_PER_SIDE)

  // dilate 共用リソース（2パス分離型: pass0 縦 / pass1 横）
  const dilateGeo = new THREE.PlaneGeometry(2, 2)
  const dilateMat = new THREE.ShaderMaterial({
    vertexShader: DILATE_VS,
    fragmentShader: DILATE_FS,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uSrc: { value: null },
      uDir: { value: new THREE.Vector2(0, 1) },
      uTapStep: { value: 1 / cellSize },
      uCells: { value: IMPOSTOR_SPRITES_PER_SIDE },
    },
  })
  const dilateMesh = new THREE.Mesh(dilateGeo, dilateMat)
  dilateMesh.frustumCulled = false
  const dilateScene = new THREE.Scene()
  dilateScene.add(dilateMesh)
  const dilateCam = new THREE.Camera()

  const scratchRT = new THREE.WebGLRenderTarget(atlasSize, atlasSize, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  })
  scratchRT.texture.colorSpace = THREE.LinearSRGBColorSpace

  const scratchPos = new THREE.Vector3()
  const scratchUp = new THREE.Vector3()
  const sunDir = new THREE.Vector3(SUN.dir[0], SUN.dir[1], SUN.dir[2]).normalize()
  const sunColor = new THREE.Color(SUN.color)
  const skyColor = new THREE.Color(SKY.horizon)
  const groundColor = new THREE.Color(PALETTE.lowlandGrass)

  const resultsList: BakeResult[] = []
  const states: SpeciesBake[] = []

  function buildSpecies(source: BakeSource): SpeciesBake {
    const scene = new THREE.Scene()
    const ownedGeos: THREE.BufferGeometry[] = []
    const ownedMats: THREE.Material[] = []
    const box = new THREE.Box3()
    try {
      for (const part of source.parts) {
        const geo = adaptGeometry(part.geometry)
        geo.computeBoundingBox()
        if (!geo.boundingBox || geo.boundingBox.isEmpty()) {
          geo.dispose()
          throw new Error(`bake source "${source.name}": empty bounding box`)
        }
        box.union(geo.boundingBox)
        const mat = new THREE.ShaderMaterial({
          vertexShader: BAKE_VS,
          fragmentShader: BAKE_FS,
          side: THREE.DoubleSide,
          uniforms: {
            uMap: { value: part.map },
            uUvScale: { value: new THREE.Vector2(part.uvScale[0], part.uvScale[1]) },
            uAlphaCut: { value: part.alphaCut },
            uSunDir: { value: sunDir },
            uSunColor: { value: sunColor },
            uSunIntensity: { value: SUN.intensity },
            uSkyColor: { value: skyColor },
            uGroundColor: { value: groundColor },
            uHemiIntensity: { value: BAKE_HEMI_INTENSITY },
          },
        })
        const mesh = new THREE.Mesh(geo, mat)
        mesh.frustumCulled = false
        scene.add(mesh)
        ownedGeos.push(geo)
        ownedMats.push(mat)
      }
    } catch (err) {
      for (const g of ownedGeos) g.dispose()
      for (const m of ownedMats) m.dispose()
      scene.clear()
      throw err
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const size = box.getSize(new THREE.Vector3())
    const radius = Math.max(1e-3, sphere.radius)
    const frustum = radius * 1.08
    const rt = new THREE.WebGLRenderTarget(atlasSize, atlasSize, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
    })
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace
    const cam = new THREE.OrthographicCamera(
      -frustum,
      frustum,
      frustum,
      -frustum,
      -0.25 * radius,
      3.25 * radius,
    )
    return {
      source,
      scene,
      ownedGeos,
      ownedMats,
      center: sphere.center.clone(),
      radius,
      halfXZ: Math.max(size.x, size.z) / 2,
      halfY: size.y / 2,
      frustum,
      rt,
      cam,
      viewIdx: 0,
      phase: 'views',
      dilatePass: 0,
      failed: false,
      finished: false,
    }
  }

  for (const source of sources) {
    if (source.parts.length === 0) {
      resultsList.push({ name: source.name, ok: false, atlas: null, coverage: [] })
      reportBakeDebug(source.name, 'no-parts', [])
      continue
    }
    try {
      states.push(buildSpecies(source))
    } catch (err) {
      console.warn(`[impostor] bake setup failed for "${source.name}" — keeping legacy path`, err)
      resultsList.push({ name: source.name, ok: false, atlas: null, coverage: [] })
      reportBakeDebug(source.name, 'setup-fail', [])
    }
  }
  let activeFlag = states.length > 0
  let speciesIdx = 0

  function saveRenderer(): RendererState {
    return {
      rt: renderer.getRenderTarget(),
      scissorTest: renderer.getScissorTest(),
      viewport: renderer.getViewport(new THREE.Vector4()),
      clearColor: renderer.getClearColor(new THREE.Color()),
      clearAlpha: renderer.getClearAlpha(),
    }
  }

  function restoreRenderer(s: RendererState): void {
    renderer.setScissorTest(s.scissorTest)
    renderer.setViewport(s.viewport)
    renderer.setRenderTarget(s.rt)
    renderer.setClearColor(s.clearColor, s.clearAlpha)
  }

  function stepViews(st: SpeciesBake): void {
    // restoreRenderer が毎スライスRT/クリアを戻すため、各スライス先頭で再設定する
    // （16視点以降がアプリのRTへ描画されず、クリアアルファ>0でも背景が不透明化しない）
    renderer.setRenderTarget(st.rt)
    renderer.setClearColor(0x000000, 0)
    const end = Math.min(st.viewIdx + VIEWS_PER_FRAME, IMPOSTOR_VIEW_COUNT)
    for (; st.viewIdx < end; st.viewIdx++) {
      const idx = st.viewIdx
      const d = VIEWS[idx]
      scratchPos.copy(d).multiplyScalar(st.radius).add(st.center)
      if (Math.abs(d.y) > 0.99) scratchUp.set(0, 0, -1)
      else scratchUp.set(0, 1, 0)
      st.cam.position.copy(scratchPos)
      st.cam.up.copy(scratchUp)
      st.cam.lookAt(st.center)
      st.cam.updateMatrixWorld()
      const e = st.cam.matrixWorld.elements
      st.source.uniforms.uSpriteRight.value[idx].set(e[0], e[1], e[2])
      st.source.uniforms.uSpriteUp.value[idx].set(e[4], e[5], e[6])
      st.source.uniforms.uViewDir.value[idx].copy(d)
      const col = idx % IMPOSTOR_SPRITES_PER_SIDE
      const row = Math.floor(idx / IMPOSTOR_SPRITES_PER_SIDE)
      renderer.setViewport(col * cellSize, row * cellSize, cellSize, cellSize)
      renderer.setScissor(col * cellSize, row * cellSize, cellSize, cellSize)
      renderer.setScissorTest(true)
      renderer.render(st.scene, st.cam)
    }
    if (st.viewIdx >= IMPOSTOR_VIEW_COUNT) st.phase = 'dilate'
  }

  function stepDilate(st: SpeciesBake): void {
    const pass = st.dilatePass
    dilateMat.uniforms.uSrc.value = pass === 0 ? st.rt.texture : scratchRT.texture
    dilateMat.uniforms.uDir.value.set(pass === 0 ? 0 : 1, pass === 0 ? 1 : 0)
    const target = pass === 0 ? scratchRT : st.rt
    renderer.setRenderTarget(target)
    renderer.setScissorTest(false)
    renderer.setViewport(0, 0, atlasSize, atlasSize)
    renderer.render(dilateScene, dilateCam)
    st.dilatePass++
    if (st.dilatePass >= 2) st.phase = 'read'
  }

  function readAtlas(st: SpeciesBake): BakeResult {
    const buf = new Uint8Array(atlasSize * atlasSize * 4)
    renderer.readRenderTargetPixels(st.rt, 0, 0, atlasSize, atlasSize, buf)
    const coverage: number[] = []
    const stride = 4
    for (let cell = 0; cell < IMPOSTOR_VIEW_COUNT; cell++) {
      const col = (cell % IMPOSTOR_SPRITES_PER_SIDE) * cellSize
      const row = Math.floor(cell / IMPOSTOR_SPRITES_PER_SIDE) * cellSize
      let hit = 0
      let total = 0
      for (let y = 0; y < cellSize; y += stride) {
        for (let x = 0; x < cellSize; x += stride) {
          total++
          if (buf[((row + y) * atlasSize + (col + x)) * 4 + 3] > 8) hit++
        }
      }
      coverage.push(total > 0 ? hit / total : 0)
    }
    let ok = false
    for (const cell of CHECK_CELLS) {
      const cx = (cell % IMPOSTOR_SPRITES_PER_SIDE) * cellSize + Math.floor(cellSize / 2)
      const cy = Math.floor(cell / IMPOSTOR_SPRITES_PER_SIDE) * cellSize + Math.floor(cellSize / 2)
      const half = Math.min(32, Math.floor(cellSize / 2) - 2)
      for (let y = cy - half; y <= cy + half && !ok; y += 2) {
        for (let x = cx - half; x <= cx + half; x += 2) {
          if (buf[(y * atlasSize + x) * 4 + 3] > 8) {
            ok = true
            break
          }
        }
      }
      if (ok) break
    }
    if (!ok) {
      return { name: st.source.name, ok: false, atlas: null, coverage }
    }
    const atlas = new THREE.DataTexture(
      buf,
      atlasSize,
      atlasSize,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    )
    atlas.colorSpace = THREE.NoColorSpace
    atlas.generateMipmaps = true
    atlas.minFilter = THREE.LinearMipmapLinearFilter
    atlas.magFilter = THREE.LinearFilter
    atlas.wrapS = THREE.ClampToEdgeWrapping
    atlas.wrapT = THREE.ClampToEdgeWrapping
    atlas.needsUpdate = true
    return { name: st.source.name, ok: true, atlas, coverage }
  }

  /** 種ベイクの終始（never-throw: read は内部 catch）。結果を push し rt を破棄 */
  function finishSpecies(st: SpeciesBake): void {
    if (st.finished) return
    st.finished = true
    let result: BakeResult
    if (!st.failed) {
      try {
        result = readAtlas(st)
      } catch (err) {
        console.warn(
          `[impostor] bake readback failed for "${st.source.name}" — keeping legacy path`,
          err,
        )
        result = { name: st.source.name, ok: false, atlas: null, coverage: [] }
      }
    } else {
      result = { name: st.source.name, ok: false, atlas: null, coverage: [] }
    }
    if (result.ok && result.atlas) {
      const u = st.source.uniforms
      u.uAtlas.value = result.atlas
      u.uCenterLocal.value.copy(st.center)
      u.uHalfXZ.value = st.halfXZ
      u.uHalfY.value = st.halfY
      u.uFrustum.value = st.frustum
      resultsList.push(result)
      reportBakeDebug(st.source.name, 'ok', result.coverage)
    } else {
      if (result.atlas) result.atlas.dispose()
      resultsList.push({
        name: st.source.name,
        ok: false,
        atlas: null,
        coverage: result.coverage,
      })
      console.warn(
        `[impostor] bake verification failed for "${st.source.name}" — keeping legacy path ` +
          '(check THREE.WebGLProgram shader errors / window.__xriftVegBake)',
      )
      reportBakeDebug(st.source.name, 'fail', result.coverage)
    }
    st.rt.dispose()
  }

  function step(): void {
    if (!activeFlag || speciesIdx >= states.length) {
      activeFlag = false
      return
    }
    const st = states[speciesIdx]
    const saved = saveRenderer()
    try {
      if (st.phase === 'views') stepViews(st)
      else if (st.phase === 'dilate') stepDilate(st)
      else {
        // 種完了時のみ次種へ進む（無条件進行は部分ベイクで resultsList を空にする）
        finishSpecies(st)
        speciesIdx++
      }
    } catch (err) {
      console.warn(`[impostor] bake step error for "${st.source.name}" — keeping legacy path`, err)
      st.failed = true
      finishSpecies(st)
      speciesIdx++
    } finally {
      restoreRenderer(saved)
    }
    if (speciesIdx >= states.length) activeFlag = false
  }

  function results(): readonly BakeResult[] {
    return resultsList
  }

  function dispose(): void {
    for (const st of states) {
      for (const g of st.ownedGeos) g.dispose()
      for (const m of st.ownedMats) m.dispose()
      st.scene.clear()
      if (!st.finished) st.rt.dispose()
    }
    states.length = 0
    resultsList.length = 0
    dilateGeo.dispose()
    dilateMat.dispose()
    dilateScene.clear()
    scratchRT.dispose()
    activeFlag = false
  }

  return {
    get active() {
      return activeFlag
    },
    step,
    results,
    dispose,
  }
}
