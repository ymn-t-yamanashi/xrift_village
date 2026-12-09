/**
 * プロシージャル低ポリ植生ジオメトリ
 *
 * すべて単位高さ（y ∈ [0, 1]、根が原点）で作り、実寸法は
 * インスタンススケールで表現する（風シェーダの高さ比例たわみと
 * 整合させるため）。three.js のプリミティブと自作のリボン geometry のみ
 * を使い、外部アセットは使わない。乱数は mulberry32(WORLD.seed 由来)。
 *
 * スギ（Cryptomeria japonica）は実写化のため幹・樹冠の 2 geometry に
 * 分割する（Vegetation 側で InstancedMesh 2 つ＝draw call 2）:
 * - buildCedarTrunkGeometry: 背の高い直線的な taper の幹＋根張り。バーク
 *   テクスチャはマテリアル側（./textures）で当てる。
 * - buildCedarCrownGeometry: whorl ごとにノイズ変位させた垂れ下がる
 *   羽状の葉リボン＋tetra フィラー＋頂上のスパイク。細長い楕円-円錐
 *   輪郭（樹冠幅 ≈ 幹高の 20〜25%）、根元暗→先明・上明→下暗の頂点
 *   カラー。UV は斑紋テクスチャ用（リボン: u=長軸, v=幅）。
 *
 * 他種（広葉/竹/芦/草/イネ）は種ごとにパーツを頂点カラー付きで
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
  const tint = new THREE.Color()

  let offset = 0
  for (const { g, part, colors } of prepared) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const nor = g.getAttribute('normal') as THREE.BufferAttribute | null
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
 * スギの幹: 直線で高瘦な taper 筒＋根張りのこぶ。
 * y ∈ [0, 0.95]、root flare は底リングのみ拡大。UV は u=周方向,
 * v=高さ方向（バークテクスチャの repeat はテクスチャ側で設定済み）。
 */
export function buildCedarTrunkGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.006, 0.032, 0.95, 7, 3)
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
  return g
}

/**
 * スギの樹冠: whorl ごとの垂れ下がる羽状葉リボン＋フィラー。
 *
 * - 輪郭: prof(t) は Sin 系の細長い楕円-円錐。最大半径 R=0.17
 *   （instanceScale と合わせて樹冠幅 ≈ 樹高の 20〜25%）。
 * - 葉リボン: 軸から外側へ伸びて先が垂れる 4 分割の帯。幅・長さ・
 *   横流れをノイズ変位させ、whorl ごとに重なり隙間を作る。
 * - 頂点カラー: whorl tone（cedarDark↔cedarLight）、根元暗→先明、
 *   下 whorl 暗→上明、加えてランダムジッター。
 * - triangle 数: ≈ 700（模板予算 2k に対して余裕）。
 */
export function buildCedarCrownGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 13)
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

  // --- 垂れ下がる葉リボンの whorl ---
  const whorls = 11
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1)
    const y = y0 + t * (1 - y0 - 0.02)
    const r = Math.max(R * prof(t), 0.012)
    const tone = 0.12 + rand() * 0.42 // whorl ごとに青緑の明度差
    const shadeY = 0.64 + 0.52 * t // 下暗 → 上明
    const fronds = 5 + Math.floor(rand() * 4) // 5〜8
    const yaw0 = rand() * Math.PI * 2
    for (let f = 0; f < fronds; f++) {
      const yaw = yaw0 + (f / fronds) * Math.PI * 2 + (rand() - 0.5) * 0.8
      const cx = Math.cos(yaw)
      const sz = Math.sin(yaw)
      const tx = -sz // 水平接線（リボンの幅方向）
      const tz = cx
      const L = r * (0.8 + rand() * 0.45) // 葉房の長さ
      const W = L * (0.2 + rand() * 0.12) // 最大幅
      const segs = 4
      // 断面積を事前計算（外側へ伸びて先が垂れるパス＋ランダム変位）
      const ax: number[] = []
      const ay: number[] = []
      const az: number[] = []
      const aw: number[] = []
      for (let k = 0; k <= segs; k++) {
        const u = k / segs
        const d = L * Math.pow(u, 0.8) * (1 + (rand() - 0.5) * 0.14)
        const yo = L * (0.42 * u - Math.pow(u, 2.6)) + (rand() - 0.5) * 0.08 * L
        const to = (rand() - 0.5) * 0.4 * L * u
        const ww = W * Math.pow(1 - u * 0.92, 0.7) * (0.55 + 0.45 * rand())
        ax.push(cx * 0.012 + cx * d + tx * to)
        ay.push(y + yo)
        az.push(sz * 0.012 + sz * d + tz * to)
        aw.push(ww)
      }
      for (let k = 0; k < segs; k++) {
        const u0 = k / segs
        const u1 = (k + 1) / segs
        const s0 = (0.78 + 0.42 * u0) * (0.9 + rand() * 0.2)
        const s1 = (0.78 + 0.42 * u1) * (0.9 + rand() * 0.2)
        // クアド: (左k, 右k, 左k+1) と (右k, 右k+1, 左k+1)
        c.copy(dark).lerp(light, tone).multiplyScalar(shadeY * s0)
        const lr = c.r
        const lg = c.g
        const lb = c.b
        c.copy(dark).lerp(light, tone).multiplyScalar(shadeY * s1)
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
  }

  // --- tetra フィラー: whorl 間の隙間を塞ぐ影側の葉塊 ---
  const fillerGeo = new THREE.TetrahedronGeometry(1, 0)
  const fPos = fillerGeo.getAttribute('position') as THREE.BufferAttribute
  const fUv = fillerGeo.getAttribute('uv') as THREE.BufferAttribute | null
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const e = new THREE.Euler()
  const v = new THREE.Vector3()
  const sv = new THREE.Vector3()
  const pv = new THREE.Vector3()
  for (let i = 0; i < 22; i++) {
    const t = rand()
    const y = y0 + t * (0.95 - y0)
    const rr = R * prof(t) * (0.35 + rand() * 0.6)
    const yaw = rand() * Math.PI * 2
    const s = 0.03 + rand() * 0.04
    e.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI)
    q.setFromEuler(e)
    pv.set(Math.cos(yaw) * rr, y, Math.sin(yaw) * rr)
    sv.set(s, s * (1.2 + rand() * 0.6), s)
    m.compose(pv, q, sv)
    c
      .copy(dark)
      .lerp(light, 0.08 + rand() * 0.3)
      .multiplyScalar((0.58 + 0.42 * t) * (0.85 + rand() * 0.2))
    for (let f = 0; f < fPos.count; f += 3) {
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(fPos, f + k).applyMatrix4(m)
        push(
          v.x,
          v.y,
          v.z,
          c.r,
          c.g,
          c.b,
          fUv ? fUv.getX(f + k) : 0.5,
          fUv ? fUv.getY(f + k) : 0.5,
        )
      }
    }
  }
  fillerGeo.dispose()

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

/** 広葉樹: 幹 + ノイズ変位イコサヘドロン3個の樹冠（broadleaf 系） */
export function buildBroadleafGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 29)
  const trunk = new THREE.CylinderGeometry(0.014, 0.034, 0.52, 5)
  trunk.translate(0, 0.26, 0)
  const parts: PartSpec[] = [
    {
      geometry: trunk,
      color: PALETTE.houseWood,
      faceJitter: 0.1,
      gradient: { base: PALETTE.houseWoodDark, tip: PALETTE.houseWood, exponent: 1 },
    },
  ]
  const blobs = [
    { r: 0.3, x: 0, y: 0.66, z: 0 },
    { r: 0.2, x: 0.17, y: 0.52, z: 0.1 },
    { r: 0.17, x: -0.16, y: 0.8, z: -0.09 },
  ]
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const broad = new THREE.Color(PALETTE.broadleaf)
  blobs.forEach((b, bi) => {
    const g = new THREE.IcosahedronGeometry(b.r, 1)
    // 方向ベースのノイズ変位（重複頂点でも同じ値 → 割れなし）
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const n = v.clone().normalize()
      const d =
        1 +
        0.4 *
          (valueNoise2D(
            n.x * 3.1 + b.x * 7.3 + bi * 11,
            n.z * 3.1 + n.y * 2.3 + b.y * 5.1,
            WORLD.seed + 31,
          ) -
            0.5) *
          2
      pos.setXYZ(i, v.x * d, v.y * d * 0.92, v.z * d)
    }
    pos.needsUpdate = true
    g.translate(b.x, b.y, b.z)
    const seed2 = WORLD.seed + 77 + bi * 13
    const tmp = new THREE.Color()
    parts.push({
      geometry: g,
      color: PALETTE.broadleaf,
      faceJitter: 0.12,
      colorFn: (x, y, z) => {
        // 斑紋ノイズ + 上明・下暗（影側）
        const n = valueNoise2D(x * 9.3 + z * 4.1, y * 8.7 - z * 5.3, seed2)
        const h = THREE.MathUtils.clamp((y - 0.35) / 0.6, 0, 1)
        tmp
          .copy(broad)
          .lerp(fieldCrop, 0.12 + 0.5 * h * (0.45 + n))
          .lerp(forestFloor, 0.32 * (1 - h) * (0.4 + n))
        return tmp.multiplyScalar(0.8 + 0.4 * n)
      },
    })
  })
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

/** 草の房: 弧状ブレード5枚（lowlandGrass 根元暗 → 先明・黄緑） */
export function buildGrassTuftGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 83)
  const parts: PartSpec[] = []
  const blades = 5
  const lowland = new THREE.Color(PALETTE.lowlandGrass)
  const bank = new THREE.Color(PALETTE.bankGrass)
  const crop = new THREE.Color(PALETTE.fieldCrop)
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 1.1
    const b = lowland.clone().lerp(bank, rand()).multiplyScalar(0.62 + rand() * 0.16)
    const t = lowland.clone().lerp(crop, 0.35 + rand() * 0.35).multiplyScalar(1 + rand() * 0.2)
    parts.push({
      geometry: bladeGeometry(0.04 + rand() * 0.015, 0.85 + rand() * 0.15, 0.08, {
        segments: 2,
        curve: 0.24,
      }),
      color: b,
      faceJitter: 0.1,
      gradient: { base: b, tip: t, exponent: 1.15 },
      matrix: bladeMatrix(
        yaw,
        0.12 + rand() * 0.26,
        (rand() - 0.5) * 0.04,
        0,
        (rand() - 0.5) * 0.04,
      ),
    })
  }
  return mergeColoredParts(parts, rand)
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
