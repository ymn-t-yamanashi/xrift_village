/**
 * 品質ティア基盤（統合計画 D1）
 *
 * high / mid / low の 3 ティアを起動時に判定し、全 stream が参照する
 * プロファイルを提供する。このファイルは integrator 所有。
 * 各 stream は「参照のみ・編集禁止」（不足フィールドは integrator に報告）。
 *
 * ## headless-safe 契約
 * - モジュールロード時に WebGL / DOM / XR へ一切触れないこと
 *   （node での計測スクリプトから import して壊れないこと）。
 * - 判定は純関数 + window/navigator ガード。環境未取得時は 'high'。
 *
 * ## フィールドの分類（ウォッチドッグ降格の実効範囲）
 * - mount-frozen: マウント時に生成され、実行中は変更不可。
 *   shadowMapSize / impostorAtlasSize / grassStride / texScale /
 *   normalMapOn / aniso / skyOctaves / skySegments / particleCount
 *   → 降格後も「変更前の値」が維持される（テクスチャは再スケール不可）。
 * - live: 降格時に即時反映されてよいもの。
 *   各種レンジ距離 / shadowType / shadowHalf / shadowThrottleWorldCm /
 *   terrainShadowCaster / chunkGenBudgetMs / waterNormalLayers /
 *   waterDetailRange / transmission / transmissionRange / blobShadow /
 *   infraPoleRange / infraBusStopRange / birdCullRange
 *   → onQualityTierChange のコールバックで参照して反映する。
 *
 * ## ウォッチドッグ（?q= 指定時は無効）
 * - 起動後 5s はウォームアップとして除外（ロードスパイク誤検知防止）。
 * - 3s ウィンドウごとに平均 dt を評価。dt は 100ms で clamp
 *   （単発の長時間スタルが平均を汚さない）。
 * - 平均 dt > 22ms かつ < 80ms（＝スタルではなく描画負荷）が
 *   2 連続ウィンドウ続いたときだけ、1 段だけ降格して停止。
 * - visibilitychange（非表示→表示）でウィンドウをリセット。
 * - 没入中（XR）は page の rAF が止まるため評価が進まず自然に停止する。
 */

export type QualityTier = 'high' | 'mid' | 'low'

export interface QualityProfile {
  tier: QualityTier

  // ---- 影 ----
  /** shadow.mapSize（mount-frozen） */
  shadowMapSize: number
  /** 'PCFSoft' | 'PCF'（live） */
  shadowType: 'PCFSoft' | 'PCF'
  /** 影カメラ ortho half-size（m, live） */
  shadowHalf: number
  /** 更新トリガのハーフテクセル world cm（live）。
   *  high: 2*90/2048*100/2 ≈ 4.4 / mid: 8.0 / low: 7.3 */
  shadowThrottleWorldCm: number
  /** low のみ false: 地形を影の caster から外す（live） */
  terrainShadowCaster: boolean

  // ---- 地形チャンク ----
  /** L0（高 detailed）表示距離 m（live, 復元 = 0.8x） */
  terrainL0Range: number
  /** L1 表示距離 m（live, 復元 = 0.8x） */
  terrainL1Range: number
  /** フレームあたりチャンク生成予算 ms（live, chunk 内 time-slicing 必須） */
  chunkGenBudgetMs: number

  // ---- impostor ----
  /** 森: camera 距離で実 geometry から impostor へ切替わる距離 m（live） */
  impostorForestIn: number
  /** ヒーロー スギ: impostor へ切替わる距離 m（spine 分割 90 と同期, live） */
  impostorCedarIn: number
  /** ヒーロー 広葉: impostor へ切替わる距離 m（spine 分割 42 と同期, live） */
  impostorBroadleafIn: number
  /** この距離以遠は全非表示 m（live, 全 tier 共通 600） */
  impostorCullRange: number
  /** アトラス一辺 px（mount-frozen） */
  impostorAtlasSize: number

  // ---- 草 / 竹・葦・イネ ----
  /** 草 tier1 表示距離 m（live, 復元 = 0.8x） */
  grassTier1Range: number
  /** 草 instancing stride（mount-frozen, low で 2） */
  grassStride: number

  // ---- テクスチャ ----
  /** makeTextureSet の size 乗数（mount-frozen, 呼び出し側でのみ使用） */
  texScale: number
  /** normalMap をマテリアルへ載せるか（mount-frozen） */
  normalMapOn: boolean
  /** texture.anisotropy 上限（mount-frozen） */
  aniso: number

  // ---- 空 / 鳥 / 粒子 ----
  /** SkyDome fbm オクターブ数（mount-frozen, shader define） */
  skyOctaves: number
  /** SkyDome 球分割 [widthSeg, heightSeg]（mount-frozen） */
  skySegments: [number, number]
  /** 鳥の group 非表示距離 m（live） */
  birdCullRange: number
  /** 空中粒子数（mount-frozen） */
  particleCount: number

  // ---- 水 ----
  /** 水面 normal 畳み込み層数（live） */
  waterNormalLayers: number
  /** 第 2 層をスキップする camera 距離 m（live, 復元 = 0.8x） */
  waterDetailRange: number

  // ---- ガラス ----
  /** transmission（屈折）パスを使うか（live） */
  transmission: boolean
  /** transmission 有効範囲 m（live, 0 = 無効・常時 glassFar） */
  transmissionRange: number

  // ---- 接地 blob 影 ----
  /** blob 影を敷設するか（live。v1 対象は C 所有の静的物のみ） */
  blobShadow: boolean

  // ---- インフラ ----
  /** 電柱などの表示距離 m（live。電線は対象外: 単一 merged mesh） */
  infraPoleRange: number
  /** バス停などの表示距離 m（live） */
  infraBusStopRange: number
}

function profileFor(tier: QualityTier): QualityProfile {
  switch (tier) {
    case 'high':
      return {
        tier: 'high',
        shadowMapSize: 2048,
        shadowType: 'PCFSoft',
        shadowHalf: 90,
        shadowThrottleWorldCm: 4.4,
        terrainShadowCaster: true,
        terrainL0Range: 280,
        terrainL1Range: 480,
        chunkGenBudgetMs: 8,
        impostorForestIn: 50,
        impostorCedarIn: 90,
        impostorBroadleafIn: 42,
        impostorCullRange: 600,
        impostorAtlasSize: 2048,
        grassTier1Range: 220,
        grassStride: 1,
        texScale: 1,
        normalMapOn: true,
        aniso: 4,
        skyOctaves: 5,
        skySegments: [64, 32],
        birdCullRange: 560,
        particleCount: 1200,
        waterNormalLayers: 2,
        waterDetailRange: 120,
        transmission: false,
        transmissionRange: 0,
        blobShadow: true,
        infraPoleRange: 480,
        infraBusStopRange: 450,
      }
    case 'mid':
      return {
        tier: 'mid',
        shadowMapSize: 1024,
        shadowType: 'PCFSoft',
        shadowHalf: 82,
        shadowThrottleWorldCm: 8.0,
        terrainShadowCaster: true,
        terrainL0Range: 220,
        terrainL1Range: 380,
        chunkGenBudgetMs: 8,
        impostorForestIn: 50,
        impostorCedarIn: 90,
        impostorBroadleafIn: 42,
        impostorCullRange: 600,
        impostorAtlasSize: 2048,
        grassTier1Range: 220,
        grassStride: 1,
        texScale: 1,
        normalMapOn: true,
        aniso: 4,
        skyOctaves: 4,
        skySegments: [48, 24],
        birdCullRange: 480,
        particleCount: 800,
        waterNormalLayers: 2,
        waterDetailRange: 100,
        transmission: false,
        transmissionRange: 0,
        blobShadow: true,
        infraPoleRange: 400,
        infraBusStopRange: 380,
      }
    case 'low':
      return {
        tier: 'low',
        shadowMapSize: 1024,
        shadowType: 'PCF',
        shadowHalf: 75,
        shadowThrottleWorldCm: 7.3,
        terrainShadowCaster: false,
        terrainL0Range: 180,
        terrainL1Range: 320,
        chunkGenBudgetMs: 6,
        impostorForestIn: 50,
        impostorCedarIn: 90,
        impostorBroadleafIn: 42,
        impostorCullRange: 600,
        impostorAtlasSize: 1024,
        grassTier1Range: 160,
        grassStride: 2,
        texScale: 0.5,
        normalMapOn: false,
        aniso: 1,
        skyOctaves: 3,
        skySegments: [32, 16],
        birdCullRange: 400,
        particleCount: 500,
        waterNormalLayers: 1,
        waterDetailRange: 80,
        transmission: false,
        transmissionRange: 0,
        blobShadow: true,
        infraPoleRange: 300,
        infraBusStopRange: 300,
      }
  }
}

const TIER_ORDER: readonly QualityTier[] = ['high', 'mid', 'low']

function nextLowerTier(tier: QualityTier): QualityTier | null {
  const i = TIER_ORDER.indexOf(tier)
  return i >= 0 && i < TIER_ORDER.length - 1 ? TIER_ORDER[i + 1] : null
}

/** 環境からティアを判定する（純関数・headless-safe） */
export function detectQualityTier(): QualityTier {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'high'
  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : ''
  // VR HMD（Quest / Pico 等）は lowest
  if (/OculusBrowser|Quest|Pico/i.test(ua)) return 'low'
  // モバイル（スマホ）は lowest
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return 'low'
  if (/iPhone|iPod/i.test(ua)) return 'low'
  // タッチ主体（iPad 等）は mid
  const touch = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0
  if (touch > 0 && !/Windows NT|Macintosh|X11|Linux i686|x86_64/i.test(ua)) return 'mid'
  // GPU 文字列でソフトウェアレンダ / モバイル GPU を検出
  try {
    const canvas = document.createElement('canvas')
    const gl: WebGLRenderingContext | WebGL2RenderingContext | null =
      canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer =
        ext && typeof gl.getParameter === 'function'
          ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
          : ''
      const lose = gl.getExtension('WEBGL_lose_context')
      if (lose) lose.loseContext()
      if (/SwiftShader|llvmpipe|Software|Adreno|Mali|PowerVR|Xclipse/i.test(renderer)) return 'low'
    }
  } catch {
    // ヘッドレス・制約環境では無視して既定に進む
  }
  return 'high'
}

function queryOverrideTier(): QualityTier | null {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') return null
  try {
    const q = new URLSearchParams(window.location.search).get('q')
    if (q === 'high' || q === 'mid' || q === 'low') return q
  } catch {
    // ignore
  }
  return null
}

// ---- 初期化（モジュールロード時、ガード付き） ----
const override = queryOverrideTier()
export const QUALITY: QualityProfile = profileFor(override ?? detectQualityTier())

type Listener = (p: QualityProfile) => void
const listeners = new Set<Listener>()

/** ティア降格時の通知購読。解除関数を返す。live フィールドの反映に使う。 */
export function onQualityTierChange(cb: Listener): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** mount-frozen フィールドを旧値へ戻しつつ、新ティアの live 値を合成する */
function mergedAfterDowngrade(prev: QualityProfile, nextTier: QualityTier): QualityProfile {
  const next = profileFor(nextTier)
  return {
    ...next,
    shadowMapSize: prev.shadowMapSize,
    impostorAtlasSize: prev.impostorAtlasSize,
    grassStride: prev.grassStride,
    texScale: prev.texScale,
    normalMapOn: prev.normalMapOn,
    aniso: prev.aniso,
    skyOctaves: prev.skyOctaves,
    skySegments: prev.skySegments,
    particleCount: prev.particleCount,
  }
}

let downgraded = false

function applyDowngrade(): void {
  if (downgraded) return
  const next = nextLowerTier(QUALITY.tier)
  if (!next) {
    downgraded = true // 最下位ティアなのでウォッチドッグを停止
    return
  }
  downgraded = true
  const merged = mergedAfterDowngrade(QUALITY, next)
  Object.assign(QUALITY, merged)
  for (const cb of listeners) {
    try {
      cb(QUALITY)
    } catch {
      // 1 つのリスナーの失敗が他を止めない
    }
  }
}

// ---- FPS ウォッチドッグ ----
function startWatchdog(): void {
  if (override !== null) return // ?q= 指定時は手動運用（降格しない）
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (typeof window.requestAnimationFrame !== 'function') return

  const WARMUP_MS = 5000
  const WINDOW_MS = 3000
  const DT_CLAMP_MS = 100
  const SLOW_MIN_MS = 22
  const SLOW_MAX_MS = 80

  let last = -1
  let windowStart = -1
  let slowStreak = 0
  let accSum = 0
  let accFrames = 0
  let warmupDone = false

  const resetWindow = (t: number) => {
    windowStart = t
    accSum = 0
    accFrames = 0
  }

  const step = (t: number) => {
    if (downgraded) return
    if (last >= 0) {
      const dt = Math.min(Math.max(t - last, 0), DT_CLAMP_MS)
      if (windowStart < 0) {
        windowStart = t
      }
      if (!warmupDone) {
        // ウォームアップ: 5s 経過後に一度だけ窓を確定する
        if (t - windowStart >= WARMUP_MS) {
          warmupDone = true
          resetWindow(t)
        }
      } else {
        accSum += dt
        accFrames += 1
        if (t - windowStart >= WINDOW_MS) {
          const avg = accFrames > 0 ? accSum / accFrames : Infinity
          const slow = avg > SLOW_MIN_MS && avg < SLOW_MAX_MS
          slowStreak = slow ? slowStreak + 1 : 0
          resetWindow(t)
          if (slowStreak >= 2) {
            applyDowngrade()
            return
          }
        }
      }
    }
    last = t
    window.requestAnimationFrame(step)
  }

  document.addEventListener('visibilitychange', () => {
    // 非表示からの復帰はスパイク源なので窓を捨てる
    last = -1
    windowStart = -1
    slowStreak = 0
    accSum = 0
    accFrames = 0
    warmupDone = false
  })

  window.requestAnimationFrame(step)
}

startWatchdog()
