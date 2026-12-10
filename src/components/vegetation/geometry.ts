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
 * - buildCedarCrownGeometry(detail): whorl ごとにノイズ変位させた垂れ
 *   下がる羽状の葉リボン＋tetra フィラー＋頂上のスパイク。'near' は
 *   高詳細（whorl 22×葉房 8〜11×segs 5＋フィラー 56）、'far' は低詳細。
 *   Vegetation 側が歩行スラインからの距離で LOD 分割する。細長い楕円-
 *   円錐輪郭（樹冠幅 ≈ 幹高の 20〜25%）、根元暗→先明・上明→下暗の頂点
 *   カラー。UV は斑紋テクスチャ用（リボン: u=長軸, v=幅）。
 *
 * 広葉樹も幹（バークテクスチャ）／樹冠（foliage＋頂点カラー）に分割し、
 * 枝配置は broadleafBranchSpecs() を共有して葉房を枝先に一致させる。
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
 * スギの樹冠: whorl ごとの垂れ下がる羽状葉リボン＋フィラー。
 *
 * - 輪郭: prof(t) は Sin 系の細長い楕円-円錐。最大半径 R=0.17
 *   （instanceScale と合わせて樹冠幅 ≈ 樹高の 20〜25%）。
 * - 葉リボン: 軸から外側へ伸びて先が垂れる 4 分割の帯。幅・長さ・
 *   横流れをノイズ変位させ、whorl ごとに重なり隙間を作る。
 * - 頂点カラー: whorl tone（cedarDark↔cedarLight）、根元暗→先明、
 *   下 whorl 暗→上明、加えてランダムジッター。
 * - triangle 数: 'near' ≈ 2.3k / 'far' ≈ 950（歩行スライン距離で LOD 分割）。
 */
export function buildCedarCrownGeometry(detail: 'near' | 'far'): THREE.BufferGeometry {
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
  const whorls = detail === 'near' ? 22 : 14
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1)
    const y = y0 + t * (1 - y0 - 0.02)
    const r = Math.max(R * prof(t), 0.012)
    const tone = 0.12 + rand() * 0.42 // whorl ごとに青緑の明度差
    const shadeY = 0.64 + 0.52 * t // 下暗 → 上明
    const fronds = (detail === 'near' ? 8 : 6) + Math.floor(rand() * 4) // near 8〜11 / far 6〜9
    const yaw0 = rand() * Math.PI * 2
    for (let f = 0; f < fronds; f++) {
      const yaw = yaw0 + (f / fronds) * Math.PI * 2 + (rand() - 0.5) * 0.8
      const cx = Math.cos(yaw)
      const sz = Math.sin(yaw)
      const tx = -sz // 水平接線（リボンの幅方向）
      const tz = cx
      const L = r * (0.85 + rand() * 0.5) // 葉房の長さ
      const W = L * (0.26 + rand() * 0.14) // 最大幅（葉房を明確にするため広め）
      const segs = detail === 'near' ? 5 : 4
      // 断面積を事前計算（外側へ伸びて先が垂れるパス＋ランダム変位）
      const ax: number[] = []
      const ay: number[] = []
      const az: number[] = []
      const aw: number[] = []
      for (let k = 0; k <= segs; k++) {
        const u = k / segs
        const d = L * Math.pow(u, 0.8) * (1 + (rand() - 0.5) * 0.14)
        const yo = L * (0.36 * u - Math.pow(u, 2.4)) + (rand() - 0.5) * 0.08 * L
        const to = (rand() - 0.5) * 0.4 * L * u
        const saw = k % 2 === 0 ? 1.12 : 0.88 // 葉房の縁を鋸牙状に
        const ww = W * Math.pow(1 - u * 0.97, 0.7) * (0.55 + 0.45 * rand()) * saw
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
  for (let i = 0; i < (detail === 'near' ? 56 : 26); i++) {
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

/** 広葉樹の细小枝（本枝上的 child。t は本枝上の取り付き位置 0〜1） */
interface BroadleafTwig {
  t: number
  /** 本枝 yaw からの偏移（ラジアン） */
  dYaw: number
  /** 本枝仰角からの偏移（ラジアン） */
  dEl: number
  /** 本枝長に対する長さ比 */
  lenF: number
}

/** 広葉樹の枝配置（幹と樹冠で共有: 樹冠の葉房を枝先に一致させるため） */
interface BroadleafBranch {
  yaw: number
  yBase: number
  el: number
  len: number
  twigs: BroadleafTwig[]
}

function broadleafBranchSpecs(): BroadleafBranch[] {
  const rand = mulberry32(WORLD.seed * 977 + 31)
  const out: BroadleafBranch[] = []
  const branches = 15
  for (let i = 0; i < branches; i++) {
    const f = i / (branches - 1) // 下→上 0〜1
    const twigs: BroadleafTwig[] = []
    const twigCount = 3 + Math.floor(rand() * 2) // 3〜4
    for (let t = 0; t < twigCount; t++) {
      twigs.push({
        t: 0.45 + (t / twigCount) * 0.5 + rand() * 0.06,
        dYaw: (rand() - 0.5) * 1.5,
        dEl: 0.18 + rand() * 0.3,
        lenF: 0.42 + rand() * 0.22,
      })
    }
    out.push({
      yaw: (i / branches) * Math.PI * 2 + (rand() - 0.5) * 0.8,
      yBase: 0.28 + f * 0.26 + (rand() - 0.5) * 0.04,
      // 下枝ほど horizontal（垂れ気味）、上枝ほど直立
      el: 0.5 + rand() * 0.42 + f * 0.28,
      len: 0.15 + rand() * 0.13,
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

/** 细小枝の方向（本枝の yaw/el に偏移を足す。幹と樹冠で同一式） */
function twigDirection(b: BroadleafBranch, tw: BroadleafTwig, out: THREE.Vector3): THREE.Vector3 {
  const yaw = b.yaw + tw.dYaw
  const el = Math.min(b.el + tw.dEl, 1.45)
  return out.set(
    Math.cos(yaw) * Math.cos(el),
    Math.sin(el),
    Math.sin(yaw) * Math.cos(el),
  )
}

/** 本枝の先（樹冠の大葉房のアンカー。幹の枝先と一致） */
function broadleafMainTips(): THREE.Vector3[] {
  const dir = new THREE.Vector3()
  return broadleafBranchSpecs().map((b) => {
    branchDirection(b, dir)
    const reach = b.len + 0.015
    return new THREE.Vector3(dir.x * reach, b.yBase + dir.y * reach, dir.z * reach)
  })
}

/** 细小枝の先（樹冠の小结晶葉房のアンカー。幹の枝先と一致） */
function broadleafTwigTips(): THREE.Vector3[] {
  const dir = new THREE.Vector3()
  const tdir = new THREE.Vector3()
  const out: THREE.Vector3[] = []
  for (const b of broadleafBranchSpecs()) {
    branchDirection(b, dir)
    for (const tw of b.twigs) {
      twigDirection(b, tw, tdir)
      const attach = b.len * tw.t
      const reach = b.len * tw.lenF * 0.9
      out.push(
        new THREE.Vector3(
          dir.x * attach + tdir.x * reach,
          b.yBase + dir.y * attach + tdir.y * reach,
          dir.z * attach + tdir.z * reach,
        ),
      )
    }
  }
  return out
}

/**
 * 広葉樹の幹: taper 筒（根張り＋僅かな湾曲）＋本枝 15 本＋各本枝に
 * 细小枝 3〜4 本（バークテクスチャ、UV マージ）。枝先は樹冠の葉房
 * アンカー（broadleafMainTips/broadleafTwigTips）と一致する。
 */
export function buildBroadleafTrunkGeometry(): THREE.BufferGeometry {
  const parts: UVPartSpec[] = []
  const trunk = new THREE.CylinderGeometry(0.014, 0.05, 0.6, 9, 4)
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
  const dir = new THREE.Vector3()
  const tdir = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const q2 = new THREE.Quaternion()
  const base = new THREE.Vector3()
  const attach = new THREE.Vector3()
  const one = new THREE.Vector3(1, 1, 1)
  const m = new THREE.Matrix4()
  const m2 = new THREE.Matrix4()
  for (const b of broadleafBranchSpecs()) {
    branchDirection(b, dir)
    q.setFromUnitVectors(up, dir)
    // 幹の湾曲偏移（頂点置換と同一式）を枝の根取り点に反映
    base.set(
      0.016 * Math.sin((b.yBase / 0.6) * Math.PI * 0.9),
      b.yBase,
      0.008 * Math.sin((b.yBase / 0.6) * Math.PI * 0.55),
    )
    const branch = new THREE.CylinderGeometry(0.0035, 0.0105, b.len, 5, 1, true)
    branch.translate(0, b.len / 2, 0)
    m.compose(base, q, one)
    parts.push({ geometry: branch, matrix: m })
    for (const tw of b.twigs) {
      twigDirection(b, tw, tdir)
      q2.setFromUnitVectors(up, tdir)
      attach.copy(base).addScaledVector(dir, b.len * tw.t)
      const tLen = b.len * tw.lenF
      const twig = new THREE.CylinderGeometry(0.0016, 0.0042, tLen, 4, 1, true)
      twig.translate(0, tLen / 2, 0)
      m2.compose(attach, q2, one)
      parts.push({ geometry: twig, matrix: m2 })
    }
  }
  return mergeUVParts(parts)
}

/**
 * 広葉樹の樹冠（葉房のみ）: ノイズ変位イコサヘドロン葉房
 * （foliage＋頂点カラー、UV 付き）。'near' は本枝先・细小枝先の全
 * アンカーに葉房、'far' は本枝先＋頂のみの低詳細。葉カード（葉テクス
 * スチャの alphaTest メッシュ）は buildBroadleafLeafCardsGeometry が
 * 担う。葉房アンカーは幹の枝先（broadleafMainTips/broadleafTwigTips）
 * と一致。
 */
export function buildBroadleafCrownGeometry(detail: 'near' | 'far'): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 29)
  const parts: PartSpec[] = []
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const broad = new THREE.Color(PALETTE.broadleaf)
  const tmp = new THREE.Color()
  /** ノイズ変位イコサヘドロン葉房（斑紋 + 上明・下暗） */
  const cluster = (x: number, y: number, z: number, r: number, seed2: number, lv = 1) => {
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
        const h = THREE.MathUtils.clamp((py - 0.35) / 0.6, 0, 1)
        tmp
          .copy(broad)
          .lerp(fieldCrop, 0.12 + 0.5 * h * (0.45 + n))
          .lerp(forestFloor, 0.34 * (1 - h) * (0.4 + n))
        return tmp.multiplyScalar(0.78 + 0.44 * n)
      },
    })
  }

  // 本枝先の葉房（大房）
  const mains = broadleafMainTips()
  for (let i = 0; i < mains.length; i++) {
    const p = mains[i]
    cluster(p.x, p.y, p.z, 0.085 + rand() * 0.05, WORLD.seed + 77 + i * 13, 1)
  }
  // 樹冠のてっぺん
  cluster(0.01, 0.76, -0.01, 0.16, WORLD.seed + 77 + 91, 1)

  if (detail === 'near') {
    // 细小枝先の葉房（小结晶）— 葉の密度を上げる主役
    const twigs = broadleafTwigTips()
    for (let i = 0; i < twigs.length; i++) {
      const p = twigs[i]
      cluster(p.x, p.y, p.z, 0.045 + rand() * 0.03, WORLD.seed + 191 + i * 7, 0)
    }
    // 葉リボンカードは buildBroadleafLeafCardsGeometry へ移動
    // （葉テクスチャ alphaTest の別パーツとして Vegetation が描画）
  }

  // 中間フィラー（輪郭を破綻させる小房）
  const fillers = detail === 'near' ? 7 : 5
  for (let f = 0; f < fillers; f++) {
    const yaw = rand() * Math.PI * 2
    const rr = 0.05 + rand() * 0.1
    cluster(
      Math.cos(yaw) * rr,
      0.5 + rand() * 0.22,
      Math.sin(yaw) * rr,
      0.05 + rand() * 0.04,
      WORLD.seed + 300 + f * 7,
      0,
    )
  }
  return mergeColoredParts(parts, rand)
}

/**
 * 広葉樹の葉カード（near LOD 専用）: 葉テクスチャ（alphaTest 切り抜き）
 * の葉型カード 約700枚。细小枝先・本枝先・樹冠頂をアンカーに放射状
 * ファンを組ませ、枝沿いに疎な葉を足す。カードごとに頂点カラーで
 * 個別ティント（明緑／黄化／葉面裏の暗色）。UV は葉全体を覆う
 * （bladeGeometry の PlaneGeometry 0〜1、v=1 が葉先）。
 */
export function buildBroadleafLeafCardsGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 191)
  const parts: PartSpec[] = []
  const broad = new THREE.Color(PALETTE.broadleaf)
  const fieldCrop = new THREE.Color(PALETTE.fieldCrop)
  const forestFloor = new THREE.Color(PALETTE.forestFloor)
  const specs = broadleafBranchSpecs()
  const c = new THREE.Color()

  const addCard = (
    x: number,
    y: number,
    z: number,
    yaw: number,
    tilt: number,
    w: number,
    h: number,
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
    const card = bladeGeometry(w, h, 0.97, { segments: 2, curve: 0.3 })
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
  ): void => {
    const yaw0 = rand() * Math.PI * 2
    for (let i = 0; i < count; i++) {
      const yaw = yaw0 + (i / count) * Math.PI * 2 + (rand() - 0.5) * 1.1
      const tilt = -0.55 - rand() * tiltSpread
      const w = wMin + rand() * (wMax - wMin)
      const h = w * (1.4 + rand() * 0.4)
      addCard(
        px + (rand() - 0.5) * 0.035,
        py + (rand() - 0.5) * 0.03,
        pz + (rand() - 0.5) * 0.035,
        yaw,
        tilt,
        w,
        h,
      )
    }
  }

  // 细小枝先（葉カードの本体）
  for (const p of broadleafTwigTips()) {
    fan(p.x, p.y, p.z, 7 + Math.floor(rand() * 5), 0.022, 0.034, 0.9)
  }
  // 本枝先（大きい葉房）
  for (const p of broadleafMainTips()) {
    fan(p.x, p.y, p.z, 5 + Math.floor(rand() * 4), 0.028, 0.042, 1.0)
  }
  // 樹冠のてっぺん
  fan(0.01, 0.78, -0.01, 8, 0.03, 0.044, 1.1)
  // 枝に沿った疎な葉（隙間埋め。幹の湾曲偏移は頂点置換と同一式）
  const dir = new THREE.Vector3()
  for (let i = 0; i < 48; i++) {
    const b = specs[Math.floor(rand() * specs.length)]
    branchDirection(b, dir)
    const attach = b.len * (0.45 + rand() * 0.5)
    const bx = 0.016 * Math.sin((b.yBase / 0.6) * Math.PI * 0.9) + dir.x * attach
    const bz = 0.008 * Math.sin((b.yBase / 0.6) * Math.PI * 0.55) + dir.z * attach
    const by = b.yBase + dir.y * attach
    fan(bx, by, bz, 2 + Math.floor(rand() * 2), 0.02, 0.03, 0.8)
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
export function buildCedarSimpleGeometry(): THREE.BufferGeometry {
  const dark = new THREE.Color(PALETTE.cedarDark)
  const mid = new THREE.Color(PALETTE.cedarLight)
  const parts: PartSpec[] = []

  // 幹: 6辺の開き円柱（y 0〜0.55）
  const trunk = new THREE.CylinderGeometry(0.014, 0.034, 0.55, 6, 1, true)
  trunk.translate(0, 0.275, 0)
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

  // 樹冠: 3段のコーン（y 0.26〜1.00）
  const tiers: ReadonlyArray<readonly [number, number, number]> = [
    [0.165, 0.4, 0.26],
    [0.125, 0.36, 0.5],
    [0.075, 0.32, 0.68],
  ]
  tiers.forEach(([r, h, y], i) => {
    const cone = new THREE.ConeGeometry(r, h, 8, 1, true)
    cone.translate(0, y + h / 2, 0)
    parts.push({
      geometry: cone,
      color: 0,
      faceJitter: 0.14,
      gradient: {
        base: dark.clone().multiplyScalar(0.78 + i * 0.1),
        tip: mid.clone().lerp(dark, 0.3 - i * 0.12),
        exponent: 1,
      },
    })
  })
  return mergeColoredParts(parts, mulberry32(WORLD.seed * 977 + 29))
}

/**
 * スギの超ローポリコーン（森林の遠景 LOD、7三角形）: 240m 以遠では
 * 輪郭だけ見せ、三角形予算を最小化する。頂点カラーは根元暗→先明。
 */
export function buildCedarConeGeometry(): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(0.17, 1.0, 7, 1, true)
  g.translate(0, 0.5, 0)
  const pos = g.getAttribute('position') as THREE.BufferAttribute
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
