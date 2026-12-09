/**
 * プロシージャル低ポリ植生ジオメトリ
 *
 * すべて単位高さ（y ∈ [0, 1]、根が原点）で作り、実寸法は
 * インスタンススケールで表現する（風シェーダの高さ比例たわみと
 * 整合させるため）。種ごとにパーツを頂点カラー付きで1ジオメトリへ
 * マージし、種 = InstancedMesh 1つ = 1ドローコールにする。
 * three.js のプリミティブのみを使用し、外部アセットは使わない。
 */
import * as THREE from 'three'
import { PALETTE, WORLD } from '../../constants'
import { mulberry32 } from '../../terrain/noise'

type Rand = () => number

interface PartSpec {
  geometry: THREE.BufferGeometry
  color: THREE.ColorRepresentation
  /** フェイス単位の明度ジッター（0〜1、0 = なし） */
  faceJitter?: number
  matrix?: THREE.Matrix4
}

/** 複数パーツを頂点カラー付きの非インデックスジオメトリへマージする */
export function mergeColoredParts(parts: readonly PartSpec[], rand: Rand): THREE.BufferGeometry {
  let total = 0
  const prepared = parts.map((part) => {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone()
    if (part.matrix) g.applyMatrix4(part.matrix)
    total += g.getAttribute('position').count
    return { g, part }
  })

  const position = new Float32Array(total * 3)
  const normal = new Float32Array(total * 3)
  const color = new Float32Array(total * 3)
  const tint = new THREE.Color()

  let offset = 0
  for (const { g, part } of prepared) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute
    const nor = g.getAttribute('normal') as THREE.BufferAttribute | null
    const count = pos.count
    const jitter = part.faceJitter ?? 0
    for (let face = 0; face < count; face += 3) {
      const shade = jitter > 0 ? 1 + (rand() - 0.5) * jitter : 1
      tint.set(part.color).multiplyScalar(shade)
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
        color[o] = tint.r
        color[o + 1] = tint.g
        color[o + 2] = tint.b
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

/** 先細の葉（根が原点、+y 方向。上端を tapper 倍に狭めた平面） */
function bladeGeometry(width: number, height: number, taper: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, height, 1, 1)
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 0) pos.setX(i, pos.getX(i) * taper)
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

/** スギ: 細身の針葉樹。幹 + 3段の円錐（cedarDark → cedarLight） */
export function buildCedarGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 11)
  const trunk = new THREE.CylinderGeometry(0.03, 0.07, 0.42, 5)
  trunk.translate(0, 0.21, 0)
  const coneLow = new THREE.ConeGeometry(0.34, 0.46, 6)
  coneLow.translate(0, 0.42, 0)
  const coneMid = new THREE.ConeGeometry(0.24, 0.4, 6)
  coneMid.translate(0, 0.62, 0)
  const coneTop = new THREE.ConeGeometry(0.14, 0.36, 6)
  coneTop.translate(0, 0.82, 0)
  const mid = new THREE.Color(PALETTE.cedarDark).lerp(new THREE.Color(PALETTE.cedarLight), 0.5)
  return mergeColoredParts(
    [
      { geometry: trunk, color: PALETTE.houseWoodDark, faceJitter: 0.1 },
      { geometry: coneLow, color: PALETTE.cedarDark, faceJitter: 0.16 },
      { geometry: coneMid, color: mid, faceJitter: 0.16 },
      { geometry: coneTop, color: PALETTE.cedarLight, faceJitter: 0.16 },
    ],
    rand,
  )
}

/** 広葉樹: 幹 + イコサヘドロン3個の樹冠（broadleaf） */
export function buildBroadleafGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 29)
  const trunk = new THREE.CylinderGeometry(0.04, 0.07, 0.55, 5)
  trunk.translate(0, 0.27, 0)
  const crownMain = new THREE.IcosahedronGeometry(0.3, 0)
  crownMain.translate(0, 0.64, 0)
  const crownSide = new THREE.IcosahedronGeometry(0.2, 0)
  crownSide.translate(0.17, 0.52, 0.1)
  const crownTop = new THREE.IcosahedronGeometry(0.17, 0)
  crownTop.translate(-0.16, 0.78, -0.09)
  const light = new THREE.Color(PALETTE.broadleaf).lerp(new THREE.Color(PALETTE.fieldCrop), 0.4)
  const shade = new THREE.Color(PALETTE.broadleaf).lerp(new THREE.Color(PALETTE.forestFloor), 0.35)
  return mergeColoredParts(
    [
      { geometry: trunk, color: PALETTE.houseWood, faceJitter: 0.1 },
      { geometry: crownMain, color: PALETTE.broadleaf, faceJitter: 0.2 },
      { geometry: crownSide, color: light, faceJitter: 0.2 },
      { geometry: crownTop, color: shade, faceJitter: 0.2 },
    ],
    rand,
  )
}

/** 竹の茎: 細い culm + 節 + 上部の葉3枚（bamboo） */
export function buildBambooGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 47)
  const culm = new THREE.CylinderGeometry(0.02, 0.03, 1, 4)
  culm.translate(0, 0.5, 0)
  const parts: PartSpec[] = [{ geometry: culm, color: PALETTE.bamboo, faceJitter: 0.08 }]
  const leafColor = new THREE.Color(PALETTE.bamboo).lerp(new THREE.Color(PALETTE.fieldCrop), 0.45)
  for (let i = 0; i < 3; i++) {
    const yaw = rand() * Math.PI * 2
    const y = 0.6 + rand() * 0.32
    parts.push({
      geometry: bladeGeometry(0.13, 0.34, 0.12),
      color: leafColor,
      faceJitter: 0.12,
      matrix: bladeMatrix(yaw, 1.05 + rand() * 0.35, Math.cos(yaw) * 0.02, y, Math.sin(yaw) * 0.02),
    })
  }
  return mergeColoredParts(parts, rand)
}

/** 芦/葦の1茎: 交差する3枚のブレード + 穗（bankGrass系 → riceStraw） */
export function buildReedGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 67)
  const parts: PartSpec[] = []
  for (let i = 0; i < 3; i++) {
    const yaw = (i / 3) * Math.PI * 2 + rand() * 0.8
    const tone = new THREE.Color(PALETTE.bankGrass).lerp(new THREE.Color(PALETTE.fieldCrop), rand())
    parts.push({
      geometry: bladeGeometry(0.05, 0.82, 0.22),
      color: tone,
      faceJitter: 0.1,
      matrix: bladeMatrix(yaw, 0.1 + rand() * 0.22, 0, 0, 0),
    })
  }
  const head = new THREE.ConeGeometry(0.035, 0.24, 4)
  head.translate(0, 0.93, 0)
  parts.push({ geometry: head, color: PALETTE.riceStraw, faceJitter: 0.12 })
  return mergeColoredParts(parts, rand)
}

/** 草の房: 4枚の交差ブレード（lowlandGrass ↔ bankGrass） */
export function buildGrassTuftGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 83)
  const parts: PartSpec[] = []
  const blades = 4
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.9
    const tone = new THREE.Color(PALETTE.lowlandGrass).lerp(new THREE.Color(PALETTE.bankGrass), rand())
    parts.push({
      geometry: bladeGeometry(0.06, 1, 0.12),
      color: tone,
      faceJitter: 0.14,
      matrix: bladeMatrix(yaw, 0.16 + rand() * 0.26, 0, 0, 0),
    })
  }
  return mergeColoredParts(parts, rand)
}

/** イネの房: 5枚のブレード（fieldCrop 緑 ↔ riceStraw 黄） */
export function buildRiceTuftGeometry(): THREE.BufferGeometry {
  const rand = mulberry32(WORLD.seed * 977 + 101)
  const parts: PartSpec[] = []
  const blades = 5
  const green = new THREE.Color(PALETTE.fieldCrop)
  const straw = new THREE.Color(PALETTE.riceStraw)
  for (let i = 0; i < blades; i++) {
    const yaw = (i / blades) * Math.PI * 2 + (rand() - 0.5) * 0.7
    const tone =
      rand() < 0.3
        ? green.clone().lerp(straw, 0.55 + rand() * 0.3)
        : green.clone().lerp(straw, rand() * 0.25)
    parts.push({
      geometry: bladeGeometry(0.045, 1, 0.1),
      color: tone,
      faceJitter: 0.1,
      matrix: bladeMatrix(yaw, 0.1 + rand() * 0.2, 0, 0, 0),
    })
  }
  return mergeColoredParts(parts, rand)
}
