/**
 * 地面の痕迹: 車のわだち＋獣の足跡
 *
 * - わだち: 田舎道の車輪2本分（zz=±1.25m）の暗いわだち帯。橋スパンを
 *   除き地形に沿ってドレープ（2.5m 間隔・z 方向 5 行）。プロシージャル
 *   canvas テクスチャ（わだち帯＋タイヤトレッド＋泥土はね＋摩耗変化）。
 * - 足跡: 丘・岸辺をうろうろする獣の偶蹄足跡 18 本道（約 2k 印、
 *   InstancedMesh）。左右交互の perp オフセット＋ノイズで蛇行。
 * - すべて決定論的（mulberry32 + valueNoise2D、Math.random 不使用）。
 */
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { ROAD, WORLD } from '../constants'
import {
  getRiverCenterX,
  getRiverWaterLevel,
  getTerrainHeight,
} from '../terrain/heightfield'
import { mulberry32, valueNoise2D } from '../terrain/noise'
import {
  ensureGrid,
  gridBilinearHeight,
  gridSlopeAt,
  gridZoneAt,
} from './vegetation/placementGrid'

/** わだち帯の full width（m）。車輪は zz=±1.25 */
const RUT_WIDTH = 7.6

/**
 * わだちストリップのジオメトリ: 橋スパンを除く 2 区間を地形にドレープ。
 * uv.u = x/2（テクスチャ 2m 繰り返し）、uv.v = (zz+3.8)/7.6。
 */
function buildRutGeometry(): THREE.BufferGeometry {
  const bridgeX = getRiverCenterX(ROAD.z)
  const span = ROAD.bridgeHalfSpan
  const ranges: ReadonlyArray<readonly [number, number]> = [
    [-WORLD.half + 2, bridgeX - span - 1],
    [bridgeX + span + 1, WORLD.half - 2],
  ]
  const rows = [-3.8, -1.9, 0, 1.9, 3.8]
  const nr = rows.length
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  let base = 0
  for (const [x0, x1] of ranges) {
    const xs: number[] = []
    for (let x = x0; x < x1 - 0.001; x += 2.5) xs.push(x)
    xs.push(x1)
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i]
      for (let j = 0; j < nr; j++) {
        const zz = rows[j]
        positions.push(x, getTerrainHeight(x, ROAD.z + zz) + 0.04, ROAD.z + zz)
        uvs.push(x / 2, (zz + 3.8) / RUT_WIDTH)
      }
    }
    for (let i = 0; i < xs.length - 1; i++) {
      for (let j = 0; j < nr - 1; j++) {
        const a = base + i * nr + j
        const b = a + nr
        // 法線 +y 向き（巻き順）
        indices.push(a, a + 1, b, a + 1, b + 1, b)
      }
    }
    base += xs.length * nr
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

/** わだちテクスチャ（512×128、2m×7.6m を表す） */
function createRutTexture(): THREE.CanvasTexture {
  const w = 512
  const h = 128
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
  ctx.clearRect(0, 0, w, h)
  const rand = mulberry32(WORLD.seed * 31 + 909)
  // 車輪 centers: zz=±1.25 → v=(zz+3.8)/7.6
  const centersV = [(1.25 + 3.8) / RUT_WIDTH, (-1.25 + 3.8) / RUT_WIDTH]
  const corePx = (0.42 / RUT_WIDTH) * h // コア半幅 0.42m
  const softPx = corePx * 2.8
  for (const cv of centersV) {
    const yPx = cv * h
    const y0 = Math.max(0, Math.floor(yPx - softPx))
    const y1 = Math.min(h - 1, Math.ceil(yPx + softPx))
    for (let y = y0; y <= y1; y++) {
      const dy = Math.abs(y - yPx)
      for (let x = 0; x < w; x++) {
        // 摩耗の変化（u 方向ノイズ）
        const wear = 0.5 + 0.5 * valueNoise2D(x * 0.03, y * 0.11, WORLD.seed + 910)
        const core = Math.max(0, 1 - dy / corePx)
        const edge = Math.max(0, 1 - dy / softPx)
        let a = core * 0.8 * wear + edge * edge * 0.14
        if (a <= 0.004) continue
        // 泥土はね（ディザ）
        if (rand() < 0.07) a *= 0.35
        const shade = 0.7 + 0.6 * rand()
        ctx.fillStyle = `rgba(${Math.round(58 * shade)},${Math.round(50 * shade)},${Math.round(
          40 * shade,
        )},${a.toFixed(3)})`
        ctx.fillRect(x, y, 1, 1)
      }
    }
  }
  // タイヤトレッド: 5〜10cm ごとの暗い横 streak
  for (const cv of centersV) {
    const yPx = cv * h
    let x = 0
    while (x < w) {
      const a = 0.2 + rand() * 0.3
      ctx.fillStyle = `rgba(36,30,24,${a.toFixed(3)})`
      ctx.fillRect(x, yPx - corePx * 0.85, 2, corePx * 1.7)
      x += 13 + Math.floor(rand() * 12)
    }
  }
  // 路肩への泥土はね（まばら）
  for (let i = 0; i < 900; i++) {
    const x = Math.floor(rand() * w)
    const y = Math.floor(rand() * h)
    const a = 0.04 + rand() * 0.1
    const s = 1 + Math.floor(rand() * 2)
    ctx.fillStyle = `rgba(62,53,42,${a.toFixed(3)})`
    ctx.fillRect(x, y, s, s)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** 獣の足跡テクスチャ（64×64、偶蹄 2 葉、つま先は canvas 上＝+v） */
function createFootprintTexture(): THREE.CanvasTexture {
  const s = 64
  const canvas = document.createElement('canvas')
  canvas.width = s
  canvas.height = s
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
  ctx.clearRect(0, 0, s, s)
  const rand = mulberry32(WORLD.seed * 31 + 911)
  const lobe = (cx: number, cy: number, lw: number, lh: number, tilt: number): void => {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(tilt)
    ctx.beginPath()
    ctx.moveTo(0, -lh / 2)
    ctx.quadraticCurveTo(lw / 2, -lh / 6, lw * 0.42, lh * 0.3)
    ctx.quadraticCurveTo(lw * 0.3, lh / 2, 0, lh / 2)
    ctx.quadraticCurveTo(-lw * 0.3, lh / 2, -lw * 0.42, lh * 0.3)
    ctx.quadraticCurveTo(-lw / 2, -lh / 6, 0, -lh / 2)
    ctx.closePath()
    const g = ctx.createRadialGradient(0, lh * 0.1, 1, 0, lh * 0.1, lh * 0.62)
    g.addColorStop(0, 'rgba(42,35,27,0.88)')
    g.addColorStop(0.6, 'rgba(46,38,30,0.62)')
    g.addColorStop(1, 'rgba(46,38,30,0.05)')
    ctx.fillStyle = g
    ctx.fill()
    ctx.restore()
  }
  lobe(s * 0.35, s * 0.5, s * 0.3, s * 0.66, 0.14)
  lobe(s * 0.65, s * 0.5, s * 0.3, s * 0.66, -0.14)
  for (let i = 0; i < 26; i++) {
    const x = s * 0.2 + rand() * s * 0.6
    const y = s * 0.15 + rand() * s * 0.7
    const a = 0.08 + rand() * 0.16
    ctx.fillStyle = `rgba(50,42,32,${a.toFixed(3)})`
    ctx.fillRect(x, y, 1, 1)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

interface FootPrint {
  x: number
  y: number
  z: number
  rotY: number
  tint: number
}

/** 獣の足跡 18 本道: 丘・岸辺開始→ノイズ蛇行→左右交互オフセット */
function buildFootprints(): FootPrint[] {
  ensureGrid()
  const rand = mulberry32(WORLD.seed * 31 + 777)
  const out: FootPrint[] = []
  const TRAILS = 18
  for (let t = 0; t < TRAILS; t++) {
    let sx = 0
    let sz = 0
    let ok = false
    for (let attempt = 0; attempt < 80 && !ok; attempt++) {
      sx = (rand() - 0.5) * 940
      sz = (rand() - 0.5) * 940
      const zone = gridZoneAt(sx, sz)
      if (zone === 'paddy' || zone === 'road' || zone === 'village') continue
      ok = true
    }
    if (!ok) continue
    let heading = rand() * Math.PI * 2
    let x = sx
    let z = sz
    let side = rand() < 0.5 ? 1 : -1
    const steps = 70 + Math.floor(rand() * 100)
    for (let s = 0; s < steps; s++) {
      heading += (valueNoise2D(s * 0.13, t * 7.3, WORLD.seed + 778) - 0.5) * 0.9
      const hx = Math.sin(heading)
      const hz = Math.cos(heading)
      const off = side * 0.085
      side = -side
      const px = x + hx * 0.42 + hz * off
      const pz = z + hz * 0.42 - hx * off
      x += hx * 0.42
      z += hz * 0.42
      if (Math.abs(px) > 492 || Math.abs(pz) > 492) continue
      const zone = gridZoneAt(px, pz)
      if (zone === 'paddy' || zone === 'river') continue
      if (gridSlopeAt(px, pz) > 30) continue
      if (gridBilinearHeight(px, pz) < getRiverWaterLevel(pz) - 0.05) continue
      out.push({
        x: px,
        y: gridBilinearHeight(px, pz) + 0.012,
        z: pz,
        rotY: Math.atan2(-hx, -hz),
        tint: 0.8 + rand() * 0.4,
      })
    }
  }
  return out
}

export function GroundTraces() {
  const gl = useThree((s) => s.gl)

  const built = useMemo(() => {
    const rutTex = createRutTexture()
    const rutGeo = buildRutGeometry()
    const rutMat = new THREE.MeshStandardMaterial({
      map: rutTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.95,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    const rutMesh = new THREE.Mesh(rutGeo, rutMat)
    rutMesh.name = 'ground-ruts'
    rutMesh.receiveShadow = true

    const footTex = createFootprintTexture()
    const footGeo = new THREE.PlaneGeometry(0.16, 0.24)
    footGeo.rotateX(-Math.PI / 2)
    const footMat = new THREE.MeshStandardMaterial({
      map: footTex,
      transparent: true,
      depthWrite: false,
      roughness: 1,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    const prints = buildFootprints()
    const footMesh = new THREE.InstancedMesh(footGeo, footMat, Math.max(1, prints.length))
    const matrix = new THREE.Matrix4()
    const quaternion = new THREE.Quaternion()
    const euler = new THREE.Euler()
    const position = new THREE.Vector3()
    const scale = new THREE.Vector3(1, 1, 1)
    const tint = new THREE.Color()
    for (let i = 0; i < prints.length; i++) {
      const p = prints[i]
      euler.set(0, p.rotY, 0)
      quaternion.setFromEuler(euler)
      position.set(p.x, p.y, p.z)
      matrix.compose(position, quaternion, scale)
      footMesh.setMatrixAt(i, matrix)
      tint.setScalar(p.tint)
      footMesh.setColorAt(i, tint)
    }
    footMesh.count = prints.length
    footMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
    footMesh.instanceMatrix.needsUpdate = true
    if (footMesh.instanceColor) footMesh.instanceColor.needsUpdate = true
    footMesh.name = 'ground-footprints'
    footMesh.receiveShadow = true
    footMesh.frustumCulled = false
    return { rutMesh, footMesh, rutTex }
  }, [])

  // 斜め視点でのミップのちらつき抑制（道路方向のテクスチャ）
  useEffect(() => {
    const aniso = Math.min(4, gl.capabilities.getMaxAnisotropy())
    built.rutTex.anisotropy = aniso
    built.rutTex.needsUpdate = true
  }, [gl, built])

  useEffect(() => {
    return () => {
      built.rutMesh.geometry.dispose()
      ;(built.rutMesh.material as THREE.Material).dispose()
      built.rutTex.dispose()
      built.footMesh.geometry.dispose()
      ;(built.footMesh.material as THREE.Material).dispose()
      ;(built.footMesh.material as THREE.MeshStandardMaterial).map?.dispose()
      built.footMesh.dispose()
    }
  }, [built])

  return (
    <group name="ground-traces">
      <primitive object={built.rutMesh} />
      <primitive object={built.footMesh} />
    </group>
  )
}
