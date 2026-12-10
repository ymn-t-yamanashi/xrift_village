/**
 * プロシージャル低ポリ植生ジオメトリ
 *
 * すべて単位高さ（y ∈ [0, 1]、根が原点）で作り、実寸法は
 * インスタンススケールで表現する（風シェーダの高さ比例たわみと
 * 整合させるため）。three.js のプリミティブと自作のリボン geometry のみ
 * を使い、外部アセットは使わない。乱数は mulberry32(WORLD.seed 由来)。
 *
 * スギ（Cryptomeria japonica）は実写化のため幹・樹冠の 2 geometry に
 * 分割する（Vegetation 側で幹 1＋樹冠 LOD 2＝draw call 3）:
 * - buildCedarTrunkGeometry: 背の高い直線的な taper の幹＋根張り＋目視
 *   可能な枝 14〜18 本（先がやや垂れる taper 円柱）。バークテクスチャは
 *   マテリアル側（./textures）で当てる。
 * - buildCedarCrownGeometry(detail): 'near' は樹冠内部の很小的ダーク房
 *   のみ（表面の針葉は buildCedarNeedleCardsGeometry の針葉カードが全面
 *   担当 — 粗い低ポリ塊を表面に出さない）、'far' は whorl ごとの垂れ下がる
 *   羽状の葉リボン＋tetra フィラー＋頂上のスパイク。Vegetation 側が歩行
 *   スラインからの距離で LOD 分割する。細長い楕円-円錐輪郭（樹冠幅 ≈ 幹高
 *   の 20〜25%）、根元暗→先明・上明→下暗の頂点カラー。
 * - buildCedarNeedleCardsGeometry: 針葉テクスチャ（alphaTest）のスプレー
 *   カード 約8800枚 — 円錐 whorl 分散＋樹冠体積フィル（風 CEDAR_WIND）。
 *
 * 広葉樹は 3 段再帰の枝（本枝 22→二次枝 5〜6→三次枝 3〜4、各セグメント
 * に横流れ＋重力垂れの湾曲）を幹（バークテクスチャ）／樹冠（foliage 葉房）
 * ／葉カード（葉テクスチャ alphaTest）に分割。枝配置は broadleafBranchSpecs()
 * を共有して葉房・葉カードのアンカーを枝先に一致させる。
 * 他種（竹/芦/草/イネ）は種ごとにパーツを頂点カラー付きで
 * 1 geometry へマージし、種 = InstancedMesh 1つ = 1ドローコールを維持。
 * 実写化の方針:
 * - ブレードは弧形状（segment 分割＋curve）で微妙に不規則化。
 * - 頂点カラーは根元暗→先明の階調（PartSpec.gradient）＋ノイズ斑紋
 *   （colorFn）。
 */
import * as THREE from 'three'
import { PALETTE, WORLD } from '../../constants'
import { mulberry32, valueNoise2D } from '../../terrain/noise'

type Rand = () => number

interface PartSpec {
  geometry: THREE.BufferGeometry
  color: THREE.ColorRepresentation
  /** フェイス単位の明度ジッター（0〜1、0 = なし） */
  faceJitter?: number
  matrix?: THREE.Matrix4
  /** 頂点カラー勾配: ソース geometry ローカル y の正規化 t で base→tip */
  gradient?: { base: THREE.ColorRepresentation; tip: THREE.ColorRepresentation; exponent?: number }
  /** 頂点カラーコールバック（gradient / color より優先） */
  colorFn?: (x: number, y: number, z: number) => THREE.Color
}

/** 複数パーツを頂点カラー付きの非インデックスジオメトリへマージする */
export function mergeColoredParts(parts: readonly PartSpec[], rand: Rand): THREE.BufferGeometry {
  let total = 0
  const prepared = parts.map((part) => {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone()
    // 頂点カラーは行列適用前のローカル座標で計算する（ブレードは
    // 傾斜前、つまり「茎に沿った」階調にするため）
    let colors: Float32Array | null = null
    const grad = part.gradient
    if (grad || part.colorFn) {
      const pos = g.getAttribute('position') as THREE.BufferAttribute
      g.computeBoundingBox()
      const minY = g.boundingBox ? g.boundingBox.min.y : 0
      const span = g.boundingBox ? Math.max(g.boundingBox.max.y - minY, 1e-6) : 1
      colors = new Float32Array(pos.count * 3)
      const base = grad ? new THREE.Color(grad.base) : null
      const tip = grad ? new THREE.Color(grad.tip) : null
      const exp = grad?.exponent ?? 1
      const tmp = new THREE.Color()
      for (let i = 0; i < pos.count; i++) {
        if (grad && base && tip) {
          const t = Math.pow(
            THREE.MathUtils.clamp((pos.getY(i) - minY) / span, 0, 1),
            exp,
          )
          tmp.copy(base).lerp(tip, t)
        } else if (part.colorFn) {
          tmp.copy(part.colorFn(pos.getX(i), pos.getY(i), pos.getZ(i)))
        }
        colors[i * 3] = tmp.r
        colors[i * 3 + 1] = tmp.g
        colors[i * 3 + 2] = tmp.b
      }
    }
    if (part.matrix) g.applyMatrix4(part.matrix)
    total += g.getAttribute('position').count
    return { g, part, colors }
  })

  const position = new Float32Array(total * 3)
  const normal = new Float32Array(total * 3)
  const color = new Float32Array(total * 3)
  const uv = new Float32Array(total * 2)
  const tint = new THREE.Color()

  let offset = 0
  for (const { g, part, colors } of prepared) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const nor = g.getAttribute('normal') as THREE.BufferAttribute | null
    const uva = g.getAttribute('uv') as THREE.BufferAttribute | null
    const count = pos.count
    const jitter = part.faceJitter ?? 0
    for (let face = 0; face < count; face += 3) {
      const shade = jitter > 0 ? 1 + (rand() - 0.5) * jitter : 1
      if (!colors) tint.set(part.color).multiplyScalar(shade)
      for (let v = face; v < face + 3; v++) {
        const o = (offset + v) * 3
        position[o] = pos.getX(v)
        position[o + 1] = pos.getY(v)
        position[o + 2] = pos.getZ(v)
        if (nor) {
          normal[o] = nor.getX(v)
          normal[o + 1] = nor.getY(v)
          normal[o + 2] = nor.getZ(v)
        } else {
          normal[o + 1] = 1
        }
        const o2 = (offset + v) * 2
        if (uva) {
          uv[o2] = uva.getX(v)
          uv[o2 + 1] = uva.getY(v)
        }
        if (colors) {
          color[o] = colors[v * 3] * shade
          color[o + 1] = colors[v * 3 + 1] * shade
          color[o + 2] = colors[v * 3 + 2] * shade
        } else {
          color[o] = tint.r
          color[o + 1] = tint.g
          color[o + 2] = tint.b
        }
      }
    }
    offset += count
  }

  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(position, 3))
  out.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  out.setAttribute('color', new THREE.BufferAttribute(color, 3))
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return out
}

interface UVPartSpec {
  geometry: THREE.BufferGeometry
  matrix?: THREE.Matrix4
}

/** 複数パーツを UV 付きのまま非インデックスジオメトリへマージする（バーク等のテクスチャ用） */
function mergeUVParts(parts: readonly UVPartSpec[]): THREE.BufferGeometry {
  let total = 0
  const prepared = parts.map((part) => {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone()
    if (part.matrix) g.applyMatrix4(part.matrix)
    total += g.getAttribute('position').count
    return g
  })
  const position = new Float32Array(total * 3)
  const normal = new Float32Array(total * 3)
  const uv = new Float32Array(total * 2)
  let offset = 0
  for (const g of prepared) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const nor = g.getAttribute('normal') as THREE.BufferAttribute | null
    const u = g.getAttribute('uv') as THREE.BufferAttribute | null
    const count = pos.count
    for (let v = 0; v < count; v++) {
      const o3 = (offset + v) * 3
      const o2 = (offset + v) * 2
      position[o3] = pos.getX(v)
      position[o3 + 1] = pos.getY(v)
      position[o3 + 2] = pos.getZ(v)
      if (nor) {
        normal[o3] = nor.getX(v)
        normal[o3 + 1] = nor.getY(v)
        normal[o3 + 2] = nor.getZ(v)
      } else {
        normal[o3 + 1] = 1
      }
      if (u) {
        uv[o2] = u.getX(v)
        uv[o2 + 1] = u.getY(v)
      }
    }
    offset += count
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(position, 3))
  out.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return out
}

/**
 * 先細の葉ブレード（根が原点、+y 方向）。
 * segments 分割＋curve で外側へ弧状にたわませ、単なる平面より
 * 有機的な形状にする。taper: 上端の幅倍率。
 */
function bladeGeometry(
  width: number,
  height: number,
  taper: number,
  opts?: { segments?: number; curve?: number },
): THREE.BufferGeometry {
  const segs = Math.max(1, Math.round(opts?.segments ?? 1))
  const curve = opts?.curve ?? 0
  const g = new THREE.PlaneGeometry(width, height, 1, segs)
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) + height / 2) / height // 根元 0 → 先端 1
    pos.setX(i, pos.getX(i) * (1 - (1 - taper) * t))
    if (curve > 0) pos.setZ(i, pos.getZ(i) + curve * height * t * t)
  }
  pos.needsUpdate = true
  g.translate(0, height / 2, 0)
  return g
}

/** 葉の変換: yaw → 外側への傾き(tilt) → 取り付き点へ平行移動 */
function bladeMatrix(yaw: number, tilt: number, x: number, y: number, z: number): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeRotationY(yaw)
  m.multiply(new THREE.Matrix4().makeRotationX(tilt))
  m.setPosition(x, y, z)
  return m
}

/**
 * スギの幹: 直線で高瘦な taper 筒＋根張りのこぶ＋目視可能な枝。
 * y ∈ [0, 0.95]、root flare は底リングのみ拡大。枝は y 0.3〜0.8 から
 * 外側へ放射し、先がやや垂れる。UV は u=周方向, v=高さ方向（バーク
 * テクスチャの repeat はテクスチャ側で設定済み）。
 */
export function buildCedarTrunkGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 17)
  const g = new THREE.CylinderGeometry(0.006, 0.032, 0.95, 9, 5)
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) < -0.46) {
      // 最下行のみ根張り（2段目は y≈-0.158 でかからない）
      pos.setX(i, pos.getX(i) * 1.3)
      pos.setZ(i, pos.getZ(i) * 1.3)
    }
  }
  pos.needsUpdate = true
  g.translate(0, 0.475, 0)

  // 目視可能な枝: 根は幹の軸に埋め込み、外側へ放射して先がやや垂れる
  const parts: UVPartSpec[] = [{ geometry: g }]
  const branchCount = 14 + Math.floor(rand() * 5) // 14〜18
  for (let i = 0; i < branchCount; i++) {
    const y = 0.3 + (i / (branchCount - 1)) * 0.5 + (rand() - 0.5) * 0.05
    const yaw = rand() * Math.PI * 2
    const len = 0.06 + rand() * 0.08
    const rBase = 0.0055 - (y - 0.3) * 0.005 // 下ほど太い
    // 垂直からの傾き 100〜118°（水平よりやや下＝垂れ）
    const theta = 1.75 + rand() * 0.32
    const branch = new THREE.CylinderGeometry(0.0015, rBase, len, 5, 1, true)
    branch.translate(0, len / 2, 0)
    const m = new THREE.Matrix4().makeRotationY(yaw)
    m.multiply(new THREE.Matrix4().makeRotationZ(theta))
    m.setPosition(0, y, 0)
    parts.push({ geometry: branch, matrix: m })
  }
  return mergeUVParts(parts)
}

/**
 * スギの樹冠: 'near' は樹冠内部の很小的ダーク房のみ（樹冠表面の針葉は
 * buildCedarNeedleCardsGeometry の針葉カードが全面担当 — 粗い低ポリ塊を
 * 表面に出さない）。'far' は whorl ごとの外輪垂れ葉房＋内輪立ち葉房＋
 * 頂上のスパイク（層状の葉房の塊として読める — 块フィラーは無い）。
 *
 * - 輪郭: prof(t) は Sin 系の細長い楕円-円錐。最大半径 R=0.17
 *   （instanceScale と合わせて樹冠幅 ≈ 樹高の 20〜25%）。
 * - 葉房（far）: 軸から外側へ伸びて先が垂れる 4 分割の帯（外輪）と
 *   上向きの短い帯（内輪・影葉）。幅・長さ・横流れをノイズ変位させ、
 *   whorl ごとに重なり隙間を葉で埋める。
 * - 頂点カラー: whorl tone（cedarDark↔cedarLight）、根元暗→先明、
 *   下 whorl 暗→上明、加えてランダムジッター。
 * - triangle 数: 'near' ≈ 280 / 'far' ≈ 1480（歩行スライン距離で LOD 分割）。
 */
export function buildCedarCrownGeometry(detail: 'near' | 'far'): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 13)
  if (detail === 'near') {
    // near: 樹冠内部の很小的ダーク房 14 個のみ（表面針葉は針葉カード）
    const parts: PartSpec[] = []
    const darkC = new THREE.Color(PALETTE.cedarDark)
    const lightC = new THREE.Color(PALETTE.cedarLight)
    const floorC = new THREE.Color(PALETTE.forestFloor)
    const tmp = new THREE.Color()
    for (let i = 0; i < 14; i++) {
      const t = 0.28 + rand() * 0.55
      const y = 0.16 + t * 0.82
      const rMax = Math.max(
        0.17 * Math.pow(Math.max(0, Math.sin(Math.PI * (0.16 + 0.84 * t))), 1.05) * (1 - 0.1 * t),
        0.012,
      )
      const yaw = rand() * Math.PI * 2
      const rr = rMax * (0.25 + rand() * 0.4) // 内部（半径比）
      const rad = 0.015 + rand() * 0.013
      const g = new THREE.IcosahedronGeometry(rad, 0)
      // 方向ベースのノイズ変位（重複頂点でも同じ値 → 割れなし）
      const posAttr = g.getAttribute('position') as THREE.BufferAttribute
      const v = new THREE.Vector3()
      const seedD = WORLD.seed + 977 + i * 31
      for (let k = 0; k < posAttr.count; k++) {
        v.fromBufferAttribute(posAttr, k)
        const n = v.clone().normalize()
        const d =
          1 +
          0.45 *
            (valueNoise2D(
              n.x * 3.1 + yaw * 7.3 + i * 0.37,
              n.z * 3.1 + n.y * 2.3 + y * 5.1,
              seedD,
            ) -
              0.5) *
            2
        posAttr.setXYZ(k, v.x * d, v.y * d * 0.92, v.z * d)
      }
      posAttr.needsUpdate = true
      g.translate(Math.cos(yaw) * rr, y, Math.sin(yaw) * rr)
      const seedC = WORLD.seed + 989 + i * 17
      parts.push({
        geometry: g,
        color: PALETTE.cedarDark,
        faceJitter: 0.14,
        colorFn: (px, py, pz) => {
          const n = valueNoise2D(px * 9.3 + pz * 4.1, py * 8.7 - pz * 5.3, seedC)
          return tmp
            .copy(darkC)
            .lerp(lightC, 0.06 + 0.2 * n)
            .lerp(floorC, 0.25 * (1 - n))
            .multiplyScalar(0.5 + 0.34 * n)
        },
      })
    }
    return mergeColoredParts(parts, rand)
  }
  const pos: number[] = []
  const col: number[] = []
  const uvs: number[] = []
  const dark = new THREE.Color(PALETTE.cedarDark)
  const light = new THREE.Color(PALETTE.cedarLight)
  const c = new THREE.Color()

  const push = (x: number, y: number, z: number, r: number, g: number, b: number, u: number, v: number) => {
    pos.push(x, y, z)
    col.push(r, g, b)
    uvs.push(u, v)
  }

  const y0 = 0.16
  const R = 0.17
  // 細長い楕円-円錐のプロファイル: t=0 で裾、t≈0.35 で最大、t=1 で尖り。
  // sin が t=1 付近で微小負値（浮動小数）になり得るため max(0) でガード
  // （pow(負, 小数) は NaN になる）。
  const prof = (t: number) =>
    Math.pow(Math.max(0, Math.sin(Math.PI * (0.16 + 0.84 * t))), 1.05) * (1 - 0.1 * t)

  /**
   * 葉房1本: 根取り点 r0（半径オフセット）から (cx,sz) 方向へ伸び、
   * droopA·u − u^droopB の弧でたわむ鋸牙縁クアドストリップ。外輪は
   * droopB 大（強い垂れ）、内輪は droopB 小（上向き）で whorl 間の隙間を
   * 葉で埋める（旧 tetra 塊フィラーの置換 — 块の貼り出しを出さない）。
   */
  const emitFrond = (
    r0: number,
    cx: number,
    sz: number,
    tx: number,
    tz: number,
    y: number,
    L: number,
    W: number,
    segs: number,
    droopA: number,
    droopB: number,
    tone: number,
    shadeMul: number,
  ) => {
    const ax: number[] = []
    const ay: number[] = []
    const az: number[] = []
    const aw: number[] = []
    for (let k = 0; k <= segs; k++) {
      const u = k / segs
      const d = L * Math.pow(u, 0.8) * (1 + (rand() - 0.5) * 0.14)
      const yo = L * (droopA * u - Math.pow(u, droopB)) + (rand() - 0.5) * 0.08 * L
      const to = (rand() - 0.5) * 0.4 * L * u
      const saw = k % 2 === 0 ? 1.12 : 0.88 // 葉房の縁を鋸牙状に
      const ww = W * Math.pow(1 - u * 0.97, 0.7) * (0.55 + 0.45 * rand()) * saw
      ax.push(cx * r0 + cx * d + tx * to)
      ay.push(y + yo)
      az.push(sz * r0 + sz * d + tz * to)
      aw.push(ww)
    }
    for (let k = 0; k < segs; k++) {
      const u0 = k / segs
      const u1 = (k + 1) / segs
      const s0 = (0.78 + 0.42 * u0) * (0.9 + rand() * 0.2) * shadeMul
      const s1 = (0.78 + 0.42 * u1) * (0.9 + rand() * 0.2) * shadeMul
      c.copy(dark).lerp(light, tone).multiplyScalar(s0)
      const lr = c.r
      const lg = c.g
      const lb = c.b
      c.copy(dark).lerp(light, tone).multiplyScalar(s1)
      const nr = c.r
      const ng = c.g
      const nb = c.b
      push(ax[k] - tx * aw[k], ay[k], az[k] - tz * aw[k], lr, lg, lb, u0, 0)
      push(ax[k] + tx * aw[k], ay[k], az[k] + tz * aw[k], lr, lg, lb, u0, 1)
      push(ax[k + 1] - tx * aw[k + 1], ay[k + 1], az[k + 1] - tz * aw[k + 1], nr, ng, nb, u1, 0)
      push(ax[k] + tx * aw[k], ay[k], az[k] + tz * aw[k], lr, lg, lb, u0, 1)
      push(ax[k + 1] + tx * aw[k + 1], ay[k + 1], az[k + 1] + tz * aw[k + 1], nr, ng, nb, u1, 1)
      push(ax[k + 1] - tx * aw[k + 1], ay[k + 1], az[k + 1] - tz * aw[k + 1], nr, ng, nb, u1, 0)
    }
  }

  // --- 垂れ下がる葉房の whorl（far: 16段 × 外輪7〜10＋内輪3〜5） ---
  const whorls = 16
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1)
    const y = y0 + t * (1 - y0 - 0.02)
    const r = Math.max(R * prof(t), 0.012) * (0.9 + rand() * 0.2) // whorl ごとに半径差
    const tone = 0.12 + rand() * 0.42 // whorl ごとに青緑の明度差
    const shadeY = 0.64 + 0.52 * t // 下暗 → 上明
    const yaw0 = rand() * Math.PI * 2
    // 外輪: 外側へ垂れる長い葉房（樹冠の質量）
    const fronds = 7 + Math.floor(rand() * 4) // far 7〜10
    for (let f = 0; f < fronds; f++) {
      const yaw = yaw0 + (f / fronds) * Math.PI * 2 + (rand() - 0.5) * 0.8
      const cx = Math.cos(yaw)
      const sz = Math.sin(yaw)
      const L = r * (0.9 + rand() * 0.6) // 葉房の長さ
      const W = L * (0.3 + rand() * 0.16) // 最大幅（葉房を明確にするため広め）
      emitFrond(0.012, cx, sz, -sz, cx, y, L, W, 4, 0.36, 2.4, tone, shadeY)
    }
    // 内輪: 上向きの短い葉房（whorl 間の隙間を葉で埋める影葉）
    const inner = 3 + Math.floor(rand() * 3) // 3〜5
    for (let f = 0; f < inner; f++) {
      const yaw = yaw0 + rand() * Math.PI * 2
      const cx = Math.cos(yaw)
      const sz = Math.sin(yaw)
      const L = r * (0.5 + rand() * 0.3)
      const W = L * (0.34 + rand() * 0.14)
      emitFrond(
        r * (0.2 + rand() * 0.3),
        cx,
        sz,
        -sz,
        cx,
        y,
        L,
        W,
        3,
        0.55,
        1.5,
        tone * 0.55,
        shadeY * 0.82,
      )
    }
  }

  // --- 頂上のスパイク（樹冠の先細りを閉じる） ---
  // ConeGeometry は index 付きなので三角形の soup に展開してから読む
  const spikeIndexed = new THREE.ConeGeometry(0.016, 0.1, 4)
  spikeIndexed.translate(0, 0.93, 0)
  const spike = spikeIndexed.toNonIndexed()
  spikeIndexed.dispose()
  const sPos = spike.getAttribute('position') as THREE.BufferAttribute
  const sUv = spike.getAttribute('uv') as THREE.BufferAttribute
  c.copy(dark).lerp(light, 0.55).multiplyScalar(1.02)
  for (let f = 0; f < sPos.count; f += 3) {
    for (let k = 0; k < 3; k++) {
      push(
        sPos.getX(f + k),
        sPos.getY(f + k),
        sPos.getZ(f + k),
        c.r,
        c.g,
        c.b,
        sUv.getX(f + k),
        sUv.getY(f + k),
      )
    }
  }
  spike.dispose()

  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  out.computeVertexNormals()
  return out
}

/**
 * スギの針葉カード（near LOD 専用）: 針葉スプレーテクスチャ（alphaTest
 * 切り抜き）のスプレーカード 約8700枚 — near の樹冠葉はすべてこちら
 * （表面に粗い低ポリ塊を出さない）。円錐 whorl 分散＋樹冠体積フィル:
 * - whorl 輪 46段 ×（外輪 15〜20枚＋内輪 5〜8枚）: 外輪は通常色、内輪は
 *   影葉で輪郭内の隙間を埋める
 * - 樹冠体積フィル 7500枚（半径比 0.22〜1.0: 外殻 65% が隙間を閉じ、
 *   内部 35% は暗色の影葉で奥行きを出す）
 * - 頂上ファン 24枚＋幹上部の疎な埋め 120枚
 * カードは小さく（幅 0.015〜0.030、樹高 9m で 約6〜18cm）高密度。扇状
 * スプレーは先広（taper>1）、CEDAR_WIND＋flutter は樹冠と同一パラメタ
 * （たわみが一致してカードが幹・枝から乖離しない）。UV はスプレー全体を
 * 覆う（bladeGeometry の PlaneGeometry 0〜1、v=1 が針葉先）。
 */
export function buildCedarNeedleCardsGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 311)
  const parts: PartSpec[] = []
  const dark = new THREE.Color(PALETTE.cedarDark)
  const light = new THREE.Color(PALETTE.cedarLight)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const c = new THREE.Color()

  // 樹冠プロファイル（buildCedarCrownGeometry と同一）
  const y0 = 0.16
  const R = 0.17
  const prof = (t: number) =>
    Math.pow(Math.max(0, Math.sin(Math.PI * (0.16 + 0.84 * t))), 1.05) * (1 - 0.1 * t)
  const ringY = (t: number) => y0 + t * (1 - y0 - 0.02)
  const ringR = (t: number) => Math.max(R * prof(t), 0.012)

  // dark: 0=表面針葉（通常ティント）→ 1=内部の影葉（暗緑）
  const addCard = (
    x: number,
    y: number,
    z: number,
    yaw: number,
    tilt: number,
    w: number,
    h: number,
    t: number,
    darkAmt = 0,
  ): void => {
    const tone = THREE.MathUtils.clamp(0.24 + 0.46 * t + (rand() - 0.5) * 0.24, 0, 1)
    c.copy(dark).lerp(light, tone)
    // 針葉テクスチャのアルベドが高いため頂点カラーで潰れず、
    // 陽当り針葉の明るさを乗算で補正する（内部影葉は darkAmt で抑える）
    c.multiplyScalar((2.6 + 1.9 * t) * (0.92 + 0.16 * rand()))
    if (darkAmt > 0) {
      c.lerp(forestFloor, 0.22 + 0.28 * darkAmt).multiplyScalar(1 - 0.3 * darkAmt)
    }
    const card = bladeGeometry(w, h, 1.15, { segments: 2, curve: 0.25 })
    parts.push({
      geometry: card,
      matrix: bladeMatrix(yaw, tilt, x, y, z),
      color: c.clone(),
      faceJitter: 0.12,
    })
  }

  /** 半径方向 outer 向け yaw（bladeMatrix 規約: tilt<0 で外側へ垂れる） */
  const outwardYaw = (phi: number) => Math.atan2(-Math.cos(phi), -Math.sin(phi))

  // whorl 輪: 46段の円環（外輪＋内輪の影葉）
  const whorls = 46
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1)
    const y = ringY(t)
    const r = ringR(t)
    const yaw0 = rand() * Math.PI * 2
    const outerN = 17 + Math.floor(rand() * 7)
    for (let i = 0; i < outerN; i++) {
      const phi = yaw0 + (i / outerN) * Math.PI * 2 + (rand() - 0.5) * 0.5
      const rr = r * (0.78 + rand() * 0.26)
      const wCard = 0.019 + rand() * 0.014
      addCard(
        Math.cos(phi) * rr,
        y + (rand() - 0.5) * 0.016,
        Math.sin(phi) * rr,
        outwardYaw(phi) + (rand() - 0.5) * 1.0,
        -0.35 - rand() * 0.75,
        wCard,
        wCard * (1.0 + rand() * 0.5),
        t,
      )
    }
    const innerN = 6 + Math.floor(rand() * 4)
    for (let i = 0; i < innerN; i++) {
      const phi = yaw0 + rand() * Math.PI * 2
      const rr = r * (0.4 + rand() * 0.35)
      const wCard = 0.017 + rand() * 0.012
      addCard(
        Math.cos(phi) * rr,
        y + (rand() - 0.5) * 0.02,
        Math.sin(phi) * rr,
        outwardYaw(phi) + (rand() - 0.5) * 1.4,
        -0.5 - rand() * 0.9,
        wCard,
        wCard * (1.0 + rand() * 0.5),
        t,
        0.45 + rand() * 0.3,
      )
    }
  }

  // 樹冠体積フィル: 円錐内に分散（外殻 65% が隙間を閉じ、内部 35% は影葉）
  for (let i = 0; i < 8200; i++) {
    const t = 0.04 + rand() * 0.93
    const r = ringR(t)
    const outer = rand() > 0.35
    const u = outer ? 0.62 + 0.38 * rand() : 0.22 + 0.4 * rand()
    const phi = rand() * Math.PI * 2
    const rr = r * u
    const wCard = 0.017 + rand() * (outer ? 0.012 : 0.01)
    addCard(
      Math.cos(phi) * rr,
      ringY(t) + (rand() - 0.5) * 0.05,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.2,
      -0.3 - rand() * 1.1,
      wCard,
      wCard * (1.0 + rand() * 0.5),
      t,
      outer ? 0 : 0.7 + rand() * 0.3,
    )
  }

  // 頂上ファン（樹冠の先細りを閉じる）
  for (let i = 0; i < 28; i++) {
    const phi = rand() * Math.PI * 2
    const rr = 0.005 + rand() * 0.03
    const wCard = 0.016 + rand() * 0.012
    addCard(
      Math.cos(phi) * rr,
      0.88 + rand() * 0.12,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.0,
      -0.15 - rand() * 0.55,
      wCard,
      wCard * (1.1 + rand() * 0.5),
      1,
    )
  }

  // 幹上部の疎な埋め（枝まわりの隙間）
  for (let i = 0; i < 150; i++) {
    const phi = rand() * Math.PI * 2
    const rr = 0.05 + rand() * 0.1
    const wCard = 0.015 + rand() * 0.012
    addCard(
      Math.cos(phi) * rr,
      0.28 + rand() * 0.35,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.2,
      -0.4 - rand() * 0.9,
      wCard,
      wCard * (1.0 + rand() * 0.5),
      0.3 + rand() * 0.3,
    )
  }
  return mergeColoredParts(parts, rand)
}

/**
 * 森スギの針葉カード（軽量 LOD）: ヒーロー スギと同一の樹冠プロファイル・
 * 輝度補正で、カード数は約 1/14（約640枚 ≈ 2,560三角形）。森の近帯
 * （チャンク中心 ≤140m）で本＋バーク幹として描画し、140〜240m は簡易
 * スギ、>240m はコーンに切り替わる。
 */
export function buildForestCedarCardsGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 613)
  const parts: PartSpec[] = []
  const dark = new THREE.Color(PALETTE.cedarDark)
  const light = new THREE.Color(PALETTE.cedarLight)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const c = new THREE.Color()

  // 樹冠プロファイル（buildCedarCrownGeometry／ヒーロー針葉カードと同一）
  const y0 = 0.16
  const R = 0.17
  const prof = (t: number) =>
    Math.pow(Math.max(0, Math.sin(Math.PI * (0.16 + 0.84 * t))), 1.05) * (1 - 0.1 * t)
  const ringY = (t: number) => y0 + t * (1 - y0 - 0.02)
  const ringR = (t: number) => Math.max(R * prof(t), 0.012)

  // dark: 0=表面針葉（通常ティント）→ 1=内部の影葉（暗緑）
  const addCard = (
    x: number,
    y: number,
    z: number,
    yaw: number,
    tilt: number,
    w: number,
    h: number,
    t: number,
    darkAmt = 0,
  ): void => {
    const tone = THREE.MathUtils.clamp(0.24 + 0.46 * t + (rand() - 0.5) * 0.24, 0, 1)
    c.copy(dark).lerp(light, tone)
    // 針葉テクスチャのアルベドが高いため頂点カラーで潰れず、
    // 陽当り針葉の明るさを乗算で補正する（内部影葉は darkAmt で抑える）
    c.multiplyScalar((2.6 + 1.9 * t) * (0.92 + 0.16 * rand()))
    if (darkAmt > 0) {
      c.lerp(forestFloor, 0.22 + 0.28 * darkAmt).multiplyScalar(1 - 0.3 * darkAmt)
    }
    const card = bladeGeometry(w, h, 1.15, { segments: 2, curve: 0.25 })
    parts.push({
      geometry: card,
      matrix: bladeMatrix(yaw, tilt, x, y, z),
      color: c.clone(),
      faceJitter: 0.12,
    })
  }

  /** 半径方向 outer 向け yaw（bladeMatrix 規約: tilt<0 で外側へ垂れる） */
  const outwardYaw = (phi: number) => Math.atan2(-Math.cos(phi), -Math.sin(phi))

  // whorl 輪: 32段の円環（外輪＋内輪の影葉）。カード幅はヒーローより
  // 約20%大きくして、枚数減を隙間なしで補う
  const whorls = 32
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1)
    const y = ringY(t)
    const r = ringR(t)
    const yaw0 = rand() * Math.PI * 2
    const outerN = 7 + Math.floor(rand() * 3)
    for (let i = 0; i < outerN; i++) {
      const phi = yaw0 + (i / outerN) * Math.PI * 2 + (rand() - 0.5) * 0.5
      const rr = r * (0.78 + rand() * 0.26)
      const wCard = 0.024 + rand() * 0.016
      addCard(
        Math.cos(phi) * rr,
        y + (rand() - 0.5) * 0.016,
        Math.sin(phi) * rr,
        outwardYaw(phi) + (rand() - 0.5) * 1.0,
        -0.35 - rand() * 0.75,
        wCard,
        wCard * (1.0 + rand() * 0.5),
        t,
      )
    }
    const innerN = 2 + Math.floor(rand() * 3)
    for (let i = 0; i < innerN; i++) {
      const phi = yaw0 + rand() * Math.PI * 2
      const rr = r * (0.4 + rand() * 0.35)
      const wCard = 0.022 + rand() * 0.014
      addCard(
        Math.cos(phi) * rr,
        y + (rand() - 0.5) * 0.02,
        Math.sin(phi) * rr,
        outwardYaw(phi) + (rand() - 0.5) * 1.4,
        -0.5 - rand() * 0.9,
        wCard,
        wCard * (1.0 + rand() * 0.5),
        t,
        0.45 + rand() * 0.3,
      )
    }
  }

  // 樹冠体積フィル: 円錐内に分散（外殻 72% が隙間を閉じ、内部 28% は影葉）
  for (let i = 0; i < 260; i++) {
    const t = 0.04 + rand() * 0.93
    const r = ringR(t)
    const outer = rand() > 0.28
    const u = outer ? 0.62 + 0.38 * rand() : 0.22 + 0.4 * rand()
    const phi = rand() * Math.PI * 2
    const rr = r * u
    const wCard = 0.022 + rand() * (outer ? 0.014 : 0.012)
    addCard(
      Math.cos(phi) * rr,
      ringY(t) + (rand() - 0.5) * 0.05,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.2,
      -0.3 - rand() * 1.1,
      wCard,
      wCard * (1.0 + rand() * 0.5),
      t,
      outer ? 0 : 0.7 + rand() * 0.3,
    )
  }

  // 頂上ファン（樹冠の先細りを閉じる）
  for (let i = 0; i < 10; i++) {
    const phi = rand() * Math.PI * 2
    const rr = 0.005 + rand() * 0.03
    const wCard = 0.02 + rand() * 0.014
    addCard(
      Math.cos(phi) * rr,
      0.88 + rand() * 0.12,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.0,
      -0.15 - rand() * 0.55,
      wCard,
      wCard * (1.1 + rand() * 0.5),
      1,
    )
  }

  // 幹上部の疎な埋め（枝まわりの隙間）
  for (let i = 0; i < 18; i++) {
    const phi = rand() * Math.PI * 2
    const rr = 0.05 + rand() * 0.1
    const wCard = 0.019 + rand() * 0.014
    addCard(
      Math.cos(phi) * rr,
      0.28 + rand() * 0.35,
      Math.sin(phi) * rr,
      outwardYaw(phi) + (rand() - 0.5) * 1.2,
      -0.4 - rand() * 0.9,
      wCard,
      wCard * (1.0 + rand() * 0.5),
      0.3 + rand() * 0.3,
    )
  }
  return mergeColoredParts(parts, rand)
}

/** 広葉樹の tertiary 枝（3次分岐。t は二次枝上の取り付き位置 0〜1） */
interface BroadleafSubTwig {
  t: number
  /** 二次枝 yaw からの偏移（ラジアン） */
  dYaw: number
  /** 二次枝仰角からの偏移（ラジアン） */
  dEl: number
  /** 二次枝長に対する長さ比 */
  lenF: number
}

/** 広葉樹の二次枝（本枝の child。t は本枝上の取り付き位置 0〜1） */
interface BroadleafTwig {
  t: number
  /** 本枝 yaw からの偏移（ラジアン） */
  dYaw: number
  /** 本枝仰角からの偏移（ラジアン） */
  dEl: number
  /** 本枝長に対する長さ比 */
  lenF: number
  /** 三次枝（各二次枝に 3〜4 本） */
  subs: BroadleafSubTwig[]
}

/** 広葉樹の枝配置（幹・樹冠・葉カードで共有: アンカーを枝先に一致させるため） */
interface BroadleafBranch {
  yaw: number
  yBase: number
  el: number
  len: number
  twigs: BroadleafTwig[]
}

/**
 * 3 段再帰の枝配置: 本枝 22 本 × 二次枝 5〜6 本 × 三次枝 3〜4 本
 * （合計 約570 セグメント）。下枝ほど horizontal（垂れ気味）、上枝ほど直立。
 */
function broadleafBranchSpecs(): BroadleafBranch[] {
  const rand = mulberry32(WORLD.seed * 977 + 31)
  const out: BroadleafBranch[] = []
  const branches = 22
  for (let i = 0; i < branches; i++) {
    const f = i / (branches - 1) // 下→上 0〜1
    const twigs: BroadleafTwig[] = []
    const twigCount = 5 + Math.floor(rand() * 2) // 5〜6
    for (let t = 0; t < twigCount; t++) {
      const subs: BroadleafSubTwig[] = []
      const subCount = 3 + Math.floor(rand() * 2) // 3〜4
      for (let s = 0; s < subCount; s++) {
        subs.push({
          t: 0.38 + (s / subCount) * 0.56 + rand() * 0.07,
          dYaw: (rand() - 0.5) * 1.7,
          dEl: 0.08 + rand() * 0.34,
          lenF: 0.44 + rand() * 0.26,
        })
      }
      twigs.push({
        t: 0.4 + (t / twigCount) * 0.54 + rand() * 0.06,
        dYaw: (rand() - 0.5) * 1.6,
        dEl: 0.16 + rand() * 0.3,
        lenF: 0.42 + rand() * 0.22,
        subs,
      })
    }
    out.push({
      yaw: (i / branches) * Math.PI * 2 + (rand() - 0.5) * 0.7,
      yBase: 0.26 + f * 0.3 + (rand() - 0.5) * 0.04,
      el: 0.5 + rand() * 0.42 + f * 0.3,
      len: 0.15 + rand() * 0.14,
      twigs,
    })
  }
  return out
}

function branchDirection(b: BroadleafBranch, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    Math.cos(b.yaw) * Math.cos(b.el),
    Math.sin(b.el),
    Math.sin(b.yaw) * Math.cos(b.el),
  )
}

function anglesToDirection(yaw: number, el: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    Math.cos(yaw) * Math.cos(el),
    Math.sin(el),
    Math.sin(yaw) * Math.cos(el),
  )
}

/** 二次枝の yaw/el（本枝への偏移を足す。幹と葉カードで同一式） */
function twigAngles(b: BroadleafBranch, tw: BroadleafTwig): { yaw: number; el: number } {
  return { yaw: b.yaw + tw.dYaw, el: Math.min(b.el + tw.dEl, 1.45) }
}

/** 三次枝の yaw/el（二次枝への偏移を足す） */
function subTwigAngles(
  b: BroadleafBranch,
  tw: BroadleafTwig,
  s: BroadleafSubTwig,
): { yaw: number; el: number } {
  const ta = twigAngles(b, tw)
  return { yaw: ta.yaw + s.dYaw, el: Math.min(ta.el + s.dEl, 1.5) }
}

/**
 * 枝セグメント（根取り点＋方向＋長さ＋湾曲パラメータ＋階層）。幹ジオメトリ・
 * 樹冠葉房・葉カードは同一のフラットリスト（broadleafSegments）を参照し、
 * 湾曲後の枝先とアンカーが完全一致する（bentSegmentPoint）。
 */
interface BranchSegment {
  attach: THREE.Vector3
  dir: THREE.Vector3
  yaw: number
  len: number
  /** t² 比例の湾曲量 */
  bendAmt: number
  /** 横流れの方向 yaw（ラジアン） */
  bendYaw: number
  /** 0=本枝 1=二次枝 2=三次枝 */
  level: 0 | 1 | 2
  /** フラットリスト内の位置（湾曲パラメータのハッシュ基準） */
  idx: number
}

/** セグメント index＋salt の決定論ハッシュ（湾曲パラメータ。幹と葉カードで同一値） */
function segHash(idx: number, salt: number): number {
  let x =
    (Math.imul(idx + 1, 2654435761) ^
      Math.imul(WORLD.seed | 0, 977) ^
      Math.imul(salt + 7, 40503)) >>> 0
  x = Math.imul(x ^ (x >>> 16), 2246822507) >>> 0
  x = (x + Math.imul(x ^ (x >>> 13), 3266489917)) >>> 0
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

/** 幹の湾曲偏移（頂点置換と同一式。枝の根取り点に反映する） */
function trunkCurveOffset(yBase: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    0.016 * Math.sin((yBase / 0.6) * Math.PI * 0.9),
    yBase,
    0.008 * Math.sin((yBase / 0.6) * Math.PI * 0.55),
  )
}

/**
 * 全枝セグメントのフラットリスト（本枝→二次枝→三次枝、約570本）。湾曲
 * パラメータはセグメント index のハッシュから導出し、幹ジオメトリと葉
 * カード・樹冠が同一リストを共有して枝先とアンカーを完全一致させる。
 * includeSubs=false は三次枝を省略（far LOD 用）。
 */
function broadleafSegments(includeSubs: boolean): BranchSegment[] {
  const out: BranchSegment[] = []
  const dir = new THREE.Vector3()
  const tdir = new THREE.Vector3()
  const sdir = new THREE.Vector3()
  const base = new THREE.Vector3()
  const attach = new THREE.Vector3()
  for (const b of broadleafBranchSpecs()) {
    branchDirection(b, dir)
    // 幹の湾曲偏移（頂点置換と同一式）を根取り点に反映
    trunkCurveOffset(b.yBase, base)
    const bIdx = out.length
    out.push({
      attach: base.clone(),
      dir: dir.clone(),
      yaw: b.yaw,
      len: b.len,
      bendAmt: 0.18 + segHash(bIdx, 1) * 0.22,
      bendYaw: segHash(bIdx, 2) * Math.PI * 2,
      level: 0,
      idx: bIdx,
    })
    const main = out[bIdx]
    for (const tw of b.twigs) {
      const ta = twigAngles(b, tw)
      anglesToDirection(ta.yaw, ta.el, tdir)
      // 根取り点は湾曲後の本枝上（bentSegmentPoint と同一式: t² 横流れ＋垂れ）
      const mk = main.len * main.bendAmt * tw.t * tw.t
      attach.set(
        base.x + dir.x * main.len * tw.t + Math.cos(main.bendYaw) * 0.45 * mk,
        base.y + dir.y * main.len * tw.t - 0.75 * mk,
        base.z + dir.z * main.len * tw.t + Math.sin(main.bendYaw) * 0.45 * mk,
      )
      const tLen = b.len * tw.lenF
      const tIdx = out.length
      out.push({
        attach: attach.clone(),
        dir: tdir.clone(),
        yaw: ta.yaw,
        len: tLen,
        bendAmt: 0.12 + segHash(tIdx, 3) * 0.18,
        bendYaw: segHash(tIdx, 4) * Math.PI * 2,
        level: 1,
        idx: tIdx,
      })
      if (!includeSubs) continue
      const twig = out[tIdx]
      for (const s of tw.subs) {
        const sa = subTwigAngles(b, tw, s)
        anglesToDirection(sa.yaw, sa.el, sdir)
        // 根取り点は湾曲後の二次枝上（同一式）
        const sk = twig.len * twig.bendAmt * s.t * s.t
        attach.copy(twig.attach).addScaledVector(tdir, twig.len * s.t)
        attach.x += Math.cos(twig.bendYaw) * 0.45 * sk
        attach.y -= 0.75 * sk
        attach.z += Math.sin(twig.bendYaw) * 0.45 * sk
        const sIdx = out.length
        out.push({
          attach: attach.clone(),
          dir: sdir.clone(),
          yaw: sa.yaw,
          len: tLen * s.lenF,
          bendAmt: 0.1 + segHash(sIdx, 5) * 0.15,
          bendYaw: segHash(sIdx, 6) * Math.PI * 2,
          level: 2,
          idx: sIdx,
        })
      }
    }
  }
  return out
}

/**
 * 湾曲済み枝セグメント上の位置（ワールド空間）。bendSegment は local 空間
 * で湾曲するが、q・qInv が相殺しワールド変位 =
 * (cos(bendYaw)·0.45, −0.75, sin(bendYaw)·0.45)·len·bendAmt·t² となるため、
 * ジオメトリの頂点置換と完全一致する。葉カード・樹冠はこれで湾曲後の枝に
 * アンカーを置く。
 */
function bentSegmentPoint(s: BranchSegment, t: number, out: THREE.Vector3): THREE.Vector3 {
  const k = s.len * s.bendAmt * t * t
  return out.set(
    s.attach.x + s.dir.x * s.len * t + Math.cos(s.bendYaw) * 0.45 * k,
    s.attach.y + s.dir.y * s.len * t - 0.75 * k,
    s.attach.z + s.dir.z * s.len * t + Math.sin(s.bendYaw) * 0.45 * k,
  )
}

/** 本枝の先（樹冠葉房のアンカー。bent=true で湾曲後の位置） */
function broadleafMainTips(bent: boolean): THREE.Vector3[] {
  const out = new THREE.Vector3()
  const tips: THREE.Vector3[] = []
  for (const s of broadleafSegments(false)) {
    if (s.level !== 0) continue
    tips.push(
      bent
        ? bentSegmentPoint(s, 1, out).clone()
        : s.attach.clone().addScaledVector(s.dir, s.len),
    )
  }
  return tips
}

/**
 * +y 向きの円柱（根が原点・長さ len）を湾曲させる: t² 比例の横流れ＋
 * 重力垂れ（ワールド -Y を q の逆変換で local 空間に変換）。枝・枝条を
 * 完全な直線ではなく有機的な弧にする。
 */
function bendSegment(
  g: THREE.BufferGeometry,
  len: number,
  q: THREE.Quaternion,
  bendAmt: number,
  bendYaw: number,
): void {
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  const qInv = new THREE.Quaternion().copy(q).invert()
  const droop = new THREE.Vector3(0, -0.75, 0).applyQuaternion(qInv)
  const lateral = new THREE.Vector3(
    Math.cos(bendYaw) * 0.45,
    0,
    Math.sin(bendYaw) * 0.45,
  ).applyQuaternion(qInv)
  const mix = droop.add(lateral)
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i)
    const t = THREE.MathUtils.clamp(v.y / len, 0, 1)
    v.addScaledVector(mix, t * t * len * bendAmt)
    pos.setXYZ(i, v.x, v.y, v.z)
  }
  pos.needsUpdate = true
  g.computeVertexNormals()
}

/**
 * 広葉樹の幹: taper 筒（根張り＋僅かな湾曲）＋ 3 段再帰の枝（本枝 22 →
 * 二次枝 5〜6 → 三次枝 3〜4、約570セグメント）。各セグメントは taper
 * 円柱＋t² 湾曲＋重力垂れ（バークテクスチャ、UV マージ）。枝先は樹冠の
 * 葉房・葉カードのアンカーと完全一致（共有リスト＋bentSegmentPoint）。
 * 'near' = 3段湾曲（高精細）／'far' = 2段湾曲枝（低詳細・三次枝なし）。
 */
export function buildBroadleafTrunkGeometry(detail: 'near' | 'far'): THREE.BufferGeometry {
  const parts: UVPartSpec[] = []
  const near = detail === 'near'
  const trunk = new THREE.CylinderGeometry(0.013, 0.052, 0.6, near ? 11 : 8, near ? 6 : 3)
  const pos = trunk.getAttribute('position') as THREE.BufferAttribute
  // 僅かな湾曲（t 比例の sin 偏移）＋根張り（最下行のみ拡大）
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i)
    const t = THREE.MathUtils.clamp(v.y / 0.6 + 0.5, 0, 1)
    v.x += Math.sin(t * Math.PI * 0.9) * 0.016
    v.z += Math.sin(t * Math.PI * 0.55) * 0.008
    if (v.y < -0.28) {
      v.x *= 1.5
      v.z *= 1.5
    }
    pos.setXYZ(i, v.x, v.y, v.z)
  }
  pos.needsUpdate = true
  trunk.translate(0, 0.3, 0)
  trunk.computeVertexNormals()
  parts.push({ geometry: trunk })

  const up = new THREE.Vector3(0, 1, 0)
  const q = new THREE.Quaternion()
  const one = new THREE.Vector3(1, 1, 1)
  // フラットリスト（near は三次枝込み）。湾曲パラメータは index ハッシュ
  // 由来 → 葉カード（bentSegmentPoint）と枝先が完全一致
  for (const s of broadleafSegments(near)) {
    q.setFromUnitVectors(up, s.dir)
    const rBase = s.level === 0 ? 0.0092 : s.level === 1 ? 0.004 : 0.0021
    const rTip = s.level === 0 ? 0.0026 : s.level === 1 ? 0.0013 : 0.0006
    const radial = s.level === 0 ? (near ? 6 : 5) : s.level === 1 ? (near ? 5 : 4) : 4
    // 高さ分割は 2 以上（1 分割では湾曲が全体傾きになり弧にならない）
    const heightSeg = s.level === 0 ? 3 : s.level === 1 ? 2 : 1
    const g = new THREE.CylinderGeometry(rTip, rBase, s.len, radial, heightSeg, true)
    g.translate(0, s.len / 2, 0)
    bendSegment(g, s.len, q, s.bendAmt, s.bendYaw)
    parts.push({ geometry: g, matrix: new THREE.Matrix4().compose(s.attach, q, one) })
  }
  return mergeUVParts(parts)
}

/**
 * 広葉樹の樹冠: ノイズ変位イコサヘドロン葉房（foliage＋頂点カラー、UV 付き）。
 * 'near' は樹冠内部の奥深い小房（暗色・shadow/depth 表現）のみで、表面の
 * 葉房は buildBroadleafLeafCardsGeometry の葉カードが全面担当（粗い低ポリ
 * 塊が表面に出ない）。'far' も樹冠内部の很小的ダーク房のみ（表面葉房は
 * 湾曲枝＋buildBroadleafFarLeafCardsGeometry の葉カードが担当）。
 */
export function buildBroadleafCrownGeometry(detail: 'near' | 'far'): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 29)
  const parts: PartSpec[] = []
  const near = detail === 'near'
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const broad = new THREE.Color(PALETTE.broadleaf)
  const tmp = new THREE.Color()
  /** ノイズ変位イコサヘドロン葉房（斑紋 + 上明・下暗。dark=1 で内部影の暗色） */
  const cluster = (x: number, y: number, z: number, r: number, seed2: number, lv = 1, dark = 0) => {
    const g = new THREE.IcosahedronGeometry(r, lv)
    // 方向ベースのノイズ変位（重複頂点でも同じ値 → 割れなし）
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const n = v.clone().normalize()
      const d =
        1 +
        0.5 *
          (valueNoise2D(
            n.x * 3.1 + x * 7.3 + seed2 * 0.01,
            n.z * 3.1 + n.y * 2.3 + y * 5.1,
            seed2,
          ) -
            0.5) *
          2
      pos.setXYZ(i, v.x * d, v.y * d * 0.92, v.z * d)
    }
    pos.needsUpdate = true
    g.translate(x, y, z)
    parts.push({
      geometry: g,
      color: PALETTE.broadleaf,
      faceJitter: 0.14,
      colorFn: (px, py, pz) => {
        // 斑紋ノイズ + 上明・下暗（影側）
        const n = valueNoise2D(px * 9.3 + pz * 4.1, py * 8.7 - pz * 5.3, seed2)
        if (dark > 0) {
          // 内部の影房: 暗く（葉カードの隙間からのぞく奥の葉のみ）
          tmp
            .copy(broad)
            .lerp(forestFloor, 0.4 + 0.35 * n)
            .multiplyScalar((0.78 + 0.44 * n) * (1 - 0.58 * dark))
          return tmp
        }
        const h = THREE.MathUtils.clamp((py - 0.35) / 0.6, 0, 1)
        tmp
          .copy(broad)
          .lerp(fieldCrop, 0.12 + 0.5 * h * (0.45 + n))
          .lerp(forestFloor, 0.34 * (1 - h) * (0.4 + n))
        return tmp.multiplyScalar(0.78 + 0.44 * n)
      },
    })
  }

  if (near) {
    // near: 樹冠内部の很小的ダーク房 12 個のみ（表面葉房は葉カード）
    for (let i = 0; i < 12; i++) {
      const yaw = rand() * Math.PI * 2
      const u = 0.18 + rand() * 0.32 // 半径比（内部）
      cluster(
        0.01 + Math.cos(yaw) * 0.34 * u,
        0.45 + rand() * 0.3,
        Math.sin(yaw) * 0.34 * u,
        0.022 + rand() * 0.014,
        WORLD.seed + 400 + i * 11,
        1,
        1,
      )
    }
  } else {
    // far: 樹冠内部の很小的ダーク房のみ（表面の葉房は湾曲枝＋葉カードが
    // 全面担当 — 表面に粗い低ポリ塊を出さず「葉房の貼り付け」を無くす）
    for (let i = 0; i < 10; i++) {
      const yaw = rand() * Math.PI * 2
      const u = 0.2 + rand() * 0.3
      cluster(
        0.01 + Math.cos(yaw) * 0.34 * u,
        0.45 + rand() * 0.32,
        Math.sin(yaw) * 0.34 * u,
        0.026 + rand() * 0.016,
        WORLD.seed + 77 + i * 13,
        0,
        1,
      )
    }
  }
  return mergeColoredParts(parts, rand)
}

/**
 * 広葉樹の葉カード（near LOD 専用）: 葉テクスチャ（alphaTest 切り抜き）の
 * 葉型カード 約22000枚 — near の樹冠葉はすべてこちら（表面に粗い低ポリ
 * 塊を出さない）。3段再帰の湾曲済み枝への分散＋樹冠の体積フィル:
 * - 三次枝（約420本）: 沿長 8枚＋先ファン 16〜24枚（葉カードの本体）
 * - 二次枝（約120本）: 沿長 5枚＋先ファン 14〜20枚
 * - 本枝先（22）: ファン 20〜28枚（大葉房）＋樹冠頂ファン 22枚
 * - 本枝に沿った疎な葉 130anchor（隙間埋め）
 * - 樹冠体積フィル 6800枚（楕円半径比 0.2〜1.0: 外殻 70% が隙間を閉じ、
 *   内部 30% は暗色の影葉で奥行きを出す）
 * ファン位置の jitter は小さく（0.009〜0.018）葉を枝に密 attaching させ
 * 「浮き葉」を防ぐ。体積フィルの外殻半径比は 0.55〜1.0 に下げて枝と樹冠
 * 表面の隙間を埋める。
 * 葉は小さく（幅 0.012〜0.026、樹高 7m で 約8〜18cm）高密度。個別ティント
 * （明緑／黄化／葉面裏の暗色、内部葉は暗緑）。UV は葉全体を覆う
 * （bladeGeometry の PlaneGeometry 0〜1、v=1 が葉先）。
 */
export function buildBroadleafLeafCardsGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 191)
  const parts: PartSpec[] = []
  const broad = new THREE.Color(PALETTE.broadleaf)
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const c = new THREE.Color()

  // dark: 0=表面葉（通常ティント）→ 1=内部の影葉（暗緑）
  const addCard = (
    x: number,
    y: number,
    z: number,
    yaw: number,
    tilt: number,
    w: number,
    h: number,
    dark = 0,
  ): void => {
    const roll = rand()
    c.copy(broad)
    if (roll > 0.86) {
      c.lerp(fieldCrop, 0.5 + rand() * 0.35) // 黄化した葉
    } else if (roll < 0.22) {
      c.lerp(forestFloor, 0.2 + rand() * 0.3) // 葉面裏／影側
    } else {
      c.lerp(fieldCrop, rand() * 0.3)
    }
    c.multiplyScalar(0.85 + rand() * 0.35)
    if (dark > 0) {
      c.lerp(forestFloor, 0.3 + 0.35 * dark).multiplyScalar(1 - 0.45 * dark)
    }
    const card = bladeGeometry(w, h, 0.92, { segments: 2, curve: 0.32 })
    parts.push({
      geometry: card,
      matrix: bladeMatrix(yaw, tilt, x, y, z),
      color: c.clone(),
      faceJitter: 0.12,
    })
  }

  /** アンカー周囲の放射状ファン（yaw 全方向・外側へたれ・位置を微小にずらす） */
  const fan = (
    px: number,
    py: number,
    pz: number,
    count: number,
    wMin: number,
    wMax: number,
    tiltSpread: number,
    jitter: number,
    yawCenter?: number,
    dark = 0,
  ): void => {
    const yaw0 = yawCenter ?? rand() * Math.PI * 2
    for (let i = 0; i < count; i++) {
      const yaw = yaw0 + (i / count) * Math.PI * 2 + (rand() - 0.5) * 1.1
      const tilt = -0.55 - rand() * tiltSpread
      const w = wMin + rand() * (wMax - wMin)
      const h = w * (1.4 + rand() * 0.35)
      addCard(
        px + (rand() - 0.5) * jitter,
        py + (rand() - 0.5) * jitter * 0.8,
        pz + (rand() - 0.5) * jitter,
        yaw,
        tilt,
        w,
        h,
        dark,
      )
    }
  }

  /** 湾曲済み枝セグメントに沿った葉（位置=bentSegmentPoint。幹と完全一致） */
  const alongSegment = (
    s: BranchSegment,
    ts: readonly number[],
    yawSpread: number,
    wMin: number,
    wMax: number,
  ): void => {
    const p = new THREE.Vector3()
    for (const t of ts) {
      bentSegmentPoint(s, t, p)
      const yaw = s.yaw + (rand() - 0.5) * yawSpread
      const w = wMin + rand() * (wMax - wMin)
      addCard(
        p.x + (rand() - 0.5) * 0.008,
        p.y + (rand() - 0.5) * 0.006,
        p.z + (rand() - 0.5) * 0.008,
        yaw,
        -0.8 - rand() * 0.7,
        w,
        w * (1.4 + rand() * 0.35),
      )
    }
  }

  // 3段の全セグメントを 1 周（階層別に分散。位置は幹ジオメトリと一致）
  const tip = new THREE.Vector3()
  for (const s of broadleafSegments(true)) {
    if (s.level === 2) {
      alongSegment(
        s,
        [
          0.15 + rand() * 0.04,
          0.28 + rand() * 0.04,
          0.41 + rand() * 0.04,
          0.54 + rand() * 0.04,
          0.67 + rand() * 0.04,
          0.8 + rand() * 0.04,
          0.9 + rand() * 0.04,
          0.97 + rand() * 0.03,
        ],
        2.6,
        0.012,
        0.02,
      )
      bentSegmentPoint(s, 1, tip)
      fan(tip.x, tip.y, tip.z, 16 + Math.floor(rand() * 9), 0.013, 0.022, 1.0, 0.009, s.yaw)
    } else if (s.level === 1) {
      alongSegment(
        s,
        [
          0.35 + rand() * 0.06,
          0.5 + rand() * 0.06,
          0.65 + rand() * 0.06,
          0.8 + rand() * 0.05,
          0.95 + rand() * 0.04,
        ],
        2.2,
        0.013,
        0.022,
      )
      bentSegmentPoint(s, 1, tip)
      fan(tip.x, tip.y, tip.z, 14 + Math.floor(rand() * 7), 0.014, 0.024, 1.0, 0.01, s.yaw)
    }
  }
  // 本枝先（大きい葉房）
  for (const p of broadleafMainTips(true)) {
    fan(p.x, p.y, p.z, 20 + Math.floor(rand() * 9), 0.016, 0.026, 1.0, 0.012)
  }
  // 樹冠のてっぺん
  fan(0.01, 0.9, -0.01, 22, 0.018, 0.026, 1.1, 0.018)
  // 本枝に沿った疎な葉（隙間埋め）
  const branchSegs = broadleafSegments(false).filter((s) => s.level === 0)
  for (let i = 0; i < 130; i++) {
    const s = branchSegs[Math.floor(rand() * branchSegs.length)]
    const t = 0.45 + rand() * 0.5
    bentSegmentPoint(s, t, tip)
    fan(
      tip.x,
      tip.y,
      tip.z,
      3 + Math.floor(rand() * 2),
      0.012,
      0.02,
      0.9,
      0.01,
      s.yaw + (rand() - 0.5) * 1.2,
    )
  }
  // 樹冠の体積フィル: 楕円内に分散（外殻 70% が隙間を閉じ、内部 30% は影葉）
  const CX = 0.01
  const CY = 0.62
  const R = 0.34
  const RY = 0.33
  for (let i = 0; i < 6800; i++) {
    const z0 = rand() * 2 - 1 // 球方向の y 成分
    const phi = rand() * Math.PI * 2
    const sr = Math.sqrt(Math.max(0, 1 - z0 * z0))
    const dx = sr * Math.cos(phi)
    const dz = sr * Math.sin(phi)
    const outer = rand() > 0.3 // 70% 外殻 / 30% 内部
    const u = outer ? 0.55 + 0.45 * rand() : 0.2 + 0.42 * rand()
    const yaw = Math.atan2(dz, dx) + (rand() - 0.5) * 1.2
    const w = 0.012 + rand() * (outer ? 0.009 : 0.008)
    addCard(
      CX + dx * R * u,
      CY + z0 * RY * u,
      dz * R * u,
      yaw,
      -0.4 - rand() * 1.0,
      w,
      w * (1.4 + rand() * 0.35),
      outer ? 0 : 0.75 + rand() * 0.25,
    )
  }
  return mergeColoredParts(parts, rand)
}

/**
 * 広葉樹 far LOD の葉カード: 約3300枚（各2三角形）— 樹冠の葉房を枝構造
 * から育てる: 湾曲済み枝セグメント（本枝22＋二次枝約120、アンカーは
 * bentSegmentPoint で幹ジオメトリと完全一致）への沿長配置＋先ファン＋
 * 疏らな樹冠シェル。表面への「塊の貼り付け」や直線 shells は無い。
 * 風・flutter は near と同一パラメタ（たわみが一致しカードが枝から乖離しない）。
 */
export function buildBroadleafFarLeafCardsGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 193)
  const parts: PartSpec[] = []
  const broad = new THREE.Color(PALETTE.broadleaf)
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const c = new THREE.Color()

  // dark: 0=表面葉（通常ティント）→ 1=内部の影葉（暗緑）
  const addCard = (
    x: number,
    y: number,
    z: number,
    yaw: number,
    tilt: number,
    w: number,
    h: number,
    dark = 0,
  ): void => {
    const roll = rand()
    c.copy(broad)
    if (roll > 0.86) {
      c.lerp(fieldCrop, 0.5 + rand() * 0.35) // 黄化した葉
    } else if (roll < 0.22) {
      c.lerp(forestFloor, 0.2 + rand() * 0.3) // 葉面裏／影側
    } else {
      c.lerp(fieldCrop, rand() * 0.3)
    }
    c.multiplyScalar(0.85 + rand() * 0.35)
    if (dark > 0) {
      c.lerp(forestFloor, 0.3 + 0.35 * dark).multiplyScalar(1 - 0.45 * dark)
    }
    // far 用の低ポリカード: segments 1（2三角形）
    const card = bladeGeometry(w, h, 0.92, { segments: 1, curve: 0.3 })
    parts.push({
      geometry: card,
      matrix: bladeMatrix(yaw, tilt, x, y, z),
      color: c.clone(),
      faceJitter: 0.12,
    })
  }

  /** アンカー周囲の放射状ファン（jitter 小＝葉を枝に密 attaching） */
  const fan = (
    px: number,
    py: number,
    pz: number,
    count: number,
    wMin: number,
    wMax: number,
    tiltSpread: number,
    jitter: number,
    yawCenter?: number,
  ): void => {
    const yaw0 = yawCenter ?? rand() * Math.PI * 2
    for (let i = 0; i < count; i++) {
      const yaw = yaw0 + (i / count) * Math.PI * 2 + (rand() - 0.5) * 1.1
      const tilt = -0.55 - rand() * tiltSpread
      const w = wMin + rand() * (wMax - wMin)
      addCard(
        px + (rand() - 0.5) * jitter,
        py + (rand() - 0.5) * jitter * 0.8,
        pz + (rand() - 0.5) * jitter,
        yaw,
        tilt,
        w,
        w * (1.4 + rand() * 0.35),
      )
    }
  }

  // 枝への沿長葉＋先ファン（位置＝湾曲枝上。bentSegmentPoint で幹と一致）
  const p = new THREE.Vector3()
  for (const s of broadleafSegments(false)) {
    const main = s.level === 0
    const alongN = main ? 16 + Math.floor(rand() * 7) : 7 + Math.floor(rand() * 4)
    const t0 = main ? 0.22 : 0.18
    const t1 = main ? 1.0 : 0.98
    for (let i = 0; i < alongN; i++) {
      const t = t0 + (i / (alongN - 1)) * (t1 - t0) + (rand() - 0.5) * 0.05
      bentSegmentPoint(s, t, p)
      const yaw = s.yaw + (rand() - 0.5) * 2.6
      const w = (main ? 0.034 : 0.03) + rand() * 0.016
      addCard(
        p.x + (rand() - 0.5) * 0.012,
        p.y + (rand() - 0.5) * 0.01,
        p.z + (rand() - 0.5) * 0.012,
        yaw,
        -0.5 - rand() * 1.1,
        w,
        w * (1.4 + rand() * 0.35),
      )
    }
    bentSegmentPoint(s, 1, p)
    fan(
      p.x,
      p.y,
      p.z,
      main ? 10 + Math.floor(rand() * 5) : 6 + Math.floor(rand() * 4),
      main ? 0.036 : 0.032,
      main ? 0.058 : 0.05,
      1.0,
      0.016,
      s.yaw,
    )
  }
  // 樹冠のてっぺん
  fan(0.01, 0.88, -0.01, 26, 0.034, 0.056, 1.1, 0.02)
  // 疏らな樹冠シェル（楕円半径比 0.55〜1.0: 75% 外殻が枝間の隙間を閉じ、
  // 25% 内部は暗色の影葉で奥行きを出す）
  const CX = 0.01
  const CY = 0.62
  const R = 0.34
  const RY = 0.33
  for (let i = 0; i < 650; i++) {
    const z0 = rand() * 2 - 1 // 球方向の y 成分
    const phi = rand() * Math.PI * 2
    const sr = Math.sqrt(Math.max(0, 1 - z0 * z0))
    const dx = sr * Math.cos(phi)
    const dz = sr * Math.sin(phi)
    const outer = rand() > 0.25
    const u = outer ? 0.55 + 0.45 * rand() : 0.25 + 0.35 * rand()
    const yaw = Math.atan2(dz, dx) + (rand() - 0.5) * 1.2
    const w = 0.03 + rand() * (outer ? 0.024 : 0.016)
    addCard(
      CX + dx * R * u,
      CY + z0 * RY * u,
      dz * R * u,
      yaw,
      -0.4 - rand() * 1.0,
      w,
      w * (1.4 + rand() * 0.35),
      outer ? 0 : 0.7 + rand() * 0.3,
    )
  }
  return mergeColoredParts(parts, rand)
}

/** 竹: 節のある culm + 上部の垂れ葉9枚（bamboo） */
export function buildBambooGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 47)
  const culmTop = 0.014
  const culmBottom = 0.022
  const culm = new THREE.CylinderGeometry(culmTop, culmBottom, 1, 5, 1, true)
  culm.translate(0, 0.5, 0)
  const culmBase = new THREE.Color(PALETTE.bamboo).lerp(new THREE.Color(PALETTE.bankGrass), 0.4)
  const culmTip = new THREE.Color(PALETTE.bamboo).lerp(new THREE.Color(PALETTE.fieldCrop), 0.35)
  const parts: PartSpec[] = [
    {
      geometry: culm,
      color: PALETTE.bamboo,
      faceJitter: 0.06,
      gradient: { base: culmBase, tip: culmTip, exponent: 1.2 },
    },
  ]
  // 節: culm より やや太い短リング
  const nodeColor = new THREE.Color(PALETTE.bamboo).multiplyScalar(0.82)
  for (const ny of [0.16, 0.36, 0.56, 0.76]) {
    const rNode = culmBottom + (culmTop - culmBottom) * ny + 0.0045
    const node = new THREE.CylinderGeometry(rNode, rNode, 0.016, 5)
    node.translate(0, ny, 0)
    parts.push({ geometry: node, color: nodeColor, faceJitter: 0.05 })
  }
  // 葉: 弧形状の lanceolate、上半分に散在
  const leafBase = new THREE.Color(PALETTE.bamboo).lerp(new THREE.Color(PALETTE.fieldCrop), 0.2)
  const leafTip = new THREE.Color(PALETTE.bamboo).lerp(new THREE.Color(PALETTE.fieldCrop), 0.6)
  for (let i = 0; i < 9; i++) {
    const yaw = rand() * Math.PI * 2
    const y = 0.52 + rand() * 0.42
    parts.push({
      geometry: bladeGeometry(0.075, 0.24 + rand() * 0.1, 0.1, { segments: 2, curve: 0.34 }),
      color: leafBase,
      faceJitter: 0.1,
      gradient: { base: leafBase, tip: leafTip, exponent: 1 },
      matrix: bladeMatrix(yaw, 0.85 + rand() * 0.7, Math.cos(yaw) * 0.02, y, Math.sin(yaw) * 0.02),
    })
  }
  return mergeColoredParts(parts, rand)
}

/** 芦/葦の1茎: 弧状のブレード4枚 + 穗（bankGrass 根元 → riceStraw 先） */
export function buildReedGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 67)
  const parts: PartSpec[] = []
  const base = new THREE.Color(PALETTE.bankGrass)
  const tip = new THREE.Color(PALETTE.fieldCrop)
  const white = new THREE.Color(0xffffff)
  for (let i = 0; i < 4; i++) {
    const yaw = (i / 4) * Math.PI * 2 + rand() * 0.9
    const b = base.clone().lerp(tip, rand() * 0.35).multiplyScalar(0.72 + rand() * 0.14)
    const t = tip.clone().lerp(new THREE.Color(PALETTE.riceStraw), 0.2 + rand() * 0.3)
    parts.push({
      geometry: bladeGeometry(0.045, 0.78 + rand() * 0.12, 0.18, { segments: 2, curve: 0.24 }),
      color: b,
      faceJitter: 0.08,
      gradient: { base: b, tip: t, exponent: 1.1 },
      matrix: bladeMatrix(yaw, 0.08 + rand() * 0.24, 0, 0, 0),
    })
  }
  const head = new THREE.ConeGeometry(0.03, 0.22, 4)
  head.translate(0, 0.9, 0)
  const straw = new THREE.Color(PALETTE.riceStraw)
  parts.push({
    geometry: head,
    color: PALETTE.riceStraw,
    faceJitter: 0.14,
    gradient: {
      base: straw.clone().multiplyScalar(0.72),
      tip: straw.clone().lerp(white, 0.22),
      exponent: 1,
    },
  })
  return mergeColoredParts(parts, rand)
}

/** 芝生の房: 短く揃ったブレード8枚（lowlandGrass 根元暗 → 先明）。雑草ではなく芝生 */
export function buildGrassTuftGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 83)
  const parts: PartSpec[] = []
  const blades = 8
  const lowland = new THREE.Color(PALETTE.lowlandGrass)
  const bank = new THREE.Color(PALETTE.bankGrass)
  const crop = new THREE.Color(PALETTE.fieldCrop)
  const aged = new THREE.Color('#6d7355')
  const deadTip = new THREE.Color('#a2905e')
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.7
    const b = lowland.clone().lerp(bank, rand() * 0.5).lerp(aged, 0.2 + rand() * 0.2).multiplyScalar(0.52 + rand() * 0.12)
    const t = lowland.clone().lerp(crop, 0.3 + rand() * 0.3).lerp(deadTip, 0.18 + rand() * 0.16).multiplyScalar(0.98 + rand() * 0.14)
    parts.push({
      geometry: bladeGeometry(0.022 + rand() * 0.008, 0.7 + rand() * 0.35, 0.15, {
        segments: 1,
        curve: 0.25,
      }),
      color: b,
      faceJitter: 0.08,
      gradient: { base: b, tip: t, exponent: 1.1 },
      matrix: bladeMatrix(
        yaw,
        0.26 + rand() * 0.36,
        (rand() - 0.5) * 0.05,
        0,
        (rand() - 0.5) * 0.05,
      ),
    })
  }
  return mergeColoredParts(parts, rand)
}

/**
 * 芝生の房（4枚ブレード = 8三角形、古さ対応の灰olive×枯草先）。
 * 高密度フィールド（chuck culling 付き）の A/B 両テンダで共有する。
 * 8枚房より blades を増やしても三角形/房 が8に抑え、高密度化を可能にする。
 */
export function buildGrassTuftQuadGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 87)
  const parts: PartSpec[] = []
  const blades = 4
  const lowland = new THREE.Color(PALETTE.lowlandGrass)
  const bank = new THREE.Color(PALETTE.bankGrass)
  const crop = new THREE.Color(PALETTE.fieldCrop)
  const aged = new THREE.Color('#6d7355')
  const deadTip = new THREE.Color('#a2905e')
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.9
    const b = lowland.clone().lerp(bank, rand() * 0.5).lerp(aged, 0.22 + rand() * 0.2).multiplyScalar(0.52 + rand() * 0.12)
    const t = lowland.clone().lerp(crop, 0.25 + rand() * 0.25).lerp(deadTip, 0.2 + rand() * 0.2).multiplyScalar(0.98 + rand() * 0.14)
    parts.push({
      geometry: bladeGeometry(0.026 + rand() * 0.01, 0.72 + rand() * 0.33, 0.15, {
        segments: 1,
        curve: 0.25,
      }),
      color: b,
      faceJitter: 0.08,
      gradient: { base: b, tip: t, exponent: 1.1 },
      matrix: bladeMatrix(
        yaw,
        0.26 + rand() * 0.36,
        (rand() - 0.5) * 0.05,
        0,
        (rand() - 0.5) * 0.05,
      ),
    })
  }
  return mergeColoredParts(parts, rand)
}

/**
 * スギの簡易木（森の高密度用 LOD、約36三角形）: 開き円柱の幹 + 3段の
 * 開きコーンの樹冠 + 頂点カラー（根元暗→先明）。風シェーダは単位高さ
 * 規約のまま動作する。240m 級の距離帯で詳細LODの代わりに使う。
 */
/**
 * 簡易スギの一段葉房コーン（8三角形）: 底縁が長短交互の半径（鋸牙）＋
 * 顶・半径のジッター — 140〜240m で滑らかな円錐ではなく層状のスギ葉房
 * として読める。非 index・uv 付き（頂点カラーは gradient で与える）。
 */
function jaggedTierGeometry(r: number, h: number, rand: () => number): THREE.BufferGeometry {
  const sides = 8
  const radii: number[] = []
  for (let i = 0; i < sides; i++) {
    // 偶数頂点=長-edge、奇数頂点=短-edge（鋸牙の歯）
    radii.push((i % 2 === 0 ? 0.88 + rand() * 0.24 : 0.5 + rand() * 0.34) * r)
  }
  const apexX = (rand() - 0.5) * r * 0.24
  const apexZ = (rand() - 0.5) * r * 0.24
  const pos: number[] = []
  const uvs: number[] = []
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2
    const a1 = ((i + 1) / sides) * Math.PI * 2
    const j = (i + 1) % sides
    pos.push(
      Math.cos(a0) * radii[i],
      -h / 2,
      Math.sin(a0) * radii[i],
      Math.cos(a1) * radii[j],
      -h / 2,
      Math.sin(a1) * radii[j],
      apexX,
      h / 2,
      apexZ,
    )
    uvs.push(i / sides, 0, (i + 1) / sides, 0, 0.5, 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  g.computeVertexNormals()
  return g
}

/**
 * 森スギ 中帯（140〜240m）の簡易木（約52三角形）: 幹＋5段の鋸牙縁コーン
 * （層状の葉房。下段広→上段狭、段ごとに半径・顶ジッター）。
 */
export function buildCedarSimpleGeometry(): THREE.BufferGeometry {
  const dark = new THREE.Color(PALETTE.cedarDark)
  const mid = new THREE.Color(PALETTE.cedarLight)
  const rand = mulberry32(WORLD.seed * 977 + 29)
  const parts: PartSpec[] = []

  // 幹: 6辺の開き円柱（y 0〜0.52）
  const trunk = new THREE.CylinderGeometry(0.013, 0.032, 0.52, 6, 1, true)
  trunk.translate(0, 0.26, 0)
  parts.push({
    geometry: trunk,
    color: 0x5a4632,
    faceJitter: 0.1,
    gradient: {
      base: new THREE.Color('#4c3b2a'),
      tip: new THREE.Color('#6e5540'),
      exponent: 1,
    },
  })

  // 樹冠: 5段の鋸牙葉房コーン（y 0.18〜1.06）
  const tiers: ReadonlyArray<readonly [number, number, number]> = [
    [0.175, 0.32, 0.18],
    [0.14, 0.3, 0.38],
    [0.105, 0.28, 0.56],
    [0.072, 0.26, 0.72],
    [0.042, 0.2, 0.86],
  ]
  tiers.forEach(([r, h, y], i) => {
    const tier = jaggedTierGeometry(r, h, rand)
    tier.translate(0, y + h / 2, 0)
    parts.push({
      geometry: tier,
      color: 0,
      faceJitter: 0.14,
      gradient: {
        base: dark.clone().multiplyScalar(0.78 + i * 0.1),
        tip: mid.clone().lerp(dark, 0.3 - i * 0.12),
        exponent: 1,
      },
    })
  })
  return mergeColoredParts(parts, rand)
}

/**
 * スギの超ローポリコーン（森林の遠景 LOD、7三角形、>240m）: 輪郭だけ
 * 見せ、三角形予算を最小化する。底リングは面ごとに半径・高さジッター
 * （i % sides でシーム一致→割れなし）で完全コーンを崩し、不規則な
 * シルエットにする。頂点カラーは根元暗→先明。
 */
export function buildCedarConeGeometry(): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(0.17, 1.0, 7, 1, true)
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  const rand = mulberry32(WORLD.seed * 977 + 47)
  const sides = 7
  const jit: number[] = []
  const dy: number[] = []
  for (let i = 0; i < sides; i++) {
    jit.push(0.76 + rand() * 0.48)
    dy.push((rand() - 0.5) * 0.09)
  }
  // 頂点リングは共通オフセット（fan を割らない）
  const apexX = (rand() - 0.5) * 0.03
  const apexZ = (rand() - 0.5) * 0.03
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0) {
      pos.setX(i, pos.getX(i) + apexX)
      pos.setZ(i, pos.getZ(i) + apexZ)
    } else {
      const s = jit[i % sides]
      pos.setX(i, pos.getX(i) * s)
      pos.setZ(i, pos.getZ(i) * s)
      pos.setY(i, pos.getY(i) + dy[i % sides])
    }
  }
  pos.needsUpdate = true
  g.translate(0, 0.5, 0)
  const colors = new Float32Array(pos.count * 3)
  const dark = new THREE.Color(PALETTE.cedarDark)
  const light = new THREE.Color(PALETTE.cedarLight)
  const c = new THREE.Color()
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp(pos.getY(i), 0, 1)
    c.copy(dark).lerp(light, 0.22 + 0.6 * t)
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return g
}

/** イネの房: 弧状ブレード5枚 + 黄金の穗2本（fieldCrop ↔ riceStraw） */
export function buildRiceTuftGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 101)
  const parts: PartSpec[] = []
  const blades = 5
  const green = new THREE.Color(PALETTE.fieldCrop)
  const straw = new THREE.Color(PALETTE.riceStraw)
  const white = new THREE.Color(0xffffff)
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.8
    const ripe = rand() < 0.35
    const b = green.clone().multiplyScalar(ripe ? 0.7 : 0.58)
    const t = ripe
      ? straw.clone().lerp(green, 0.08 + rand() * 0.2)
      : green.clone().lerp(straw, 0.25 + rand() * 0.3)
    parts.push({
      geometry: bladeGeometry(0.04 + rand() * 0.015, 0.86 + rand() * 0.14, 0.1, {
        segments: 2,
        curve: 0.22,
      }),
      color: b,
      faceJitter: 0.08,
      gradient: { base: b, tip: t, exponent: 1.1 },
      matrix: bladeMatrix(yaw, 0.08 + rand() * 0.22, 0, 0, 0),
    })
  }
  // 穗: 上寄りから外側へ垂れる金色の cone
  for (let i = 0; i < 2; i++) {
    const yaw = rand() * Math.PI * 2
    const head = new THREE.ConeGeometry(0.018, 0.15, 4)
    head.translate(0, 0.075, 0)
    parts.push({
      geometry: head,
      color: PALETTE.riceStraw,
      faceJitter: 0.12,
      gradient: {
        base: straw.clone().multiplyScalar(0.78),
        tip: straw.clone().lerp(white, 0.18),
        exponent: 1,
      },
      matrix: bladeMatrix(yaw, 0.55 + rand() * 0.5, Math.cos(yaw) * 0.02, 0.76 + rand() * 0.06, Math.sin(yaw) * 0.02),
    })
  }
  return mergeColoredParts(parts, rand)
}
