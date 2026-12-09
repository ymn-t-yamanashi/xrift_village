/**
 * 足元の土埃 — 土の地面（砂利道・集落の土）を歩いたときに舞う土埃
 *
 * 担当範囲:
 * - 毎フレームカメラのワールド座標から水平速度を差分で求める。土の
 *   ゾーン（road/village）上で速さが閾値を超えると足元に土埃を放出。
 *   放出率は速度比例（上限 MAX_RATE/s）。
 * - THREE.Points + 自作 ShaderMaterial（粒子ごとの size/alpha）、プール
 *   POOL 個、1 ドローコール。スプライトは gl_PointCoord のソフトな放射
 *   グラデーション（テクスチャ不使用・外部アセットなし）。
 * - 乱数は mulberry32(WORLD.seed 由来)で決定論的。Math.random は不使用。
 * - アンマウント時 geometry/material を dispose。
 */
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { WORLD } from '../constants'
import { getTerrainHeight, getZoneAt } from '../terrain/heightfield'
import { mulberry32 } from '../terrain/noise'

/** 粒子プール数 */
const POOL = 180
/** この速度（m/s）未満では放出しない */
const MIN_SPEED = 1.0
/** 放出率的上限（個/秒） */
const MAX_RATE = 50
/** 落下・減速（もったりした土埃） */
const GRAVITY = 0.35
const DRAG = 1.8
/** 土埃色（roadGravel と villageDirt の間の暖灰） */
const DUST_COLOR = '#a5947c'

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uDpr;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4( position, 1.0 );
  float dist = max( -mv.z, 0.1 );
  gl_PointSize = clamp( aSize * uDpr * ( 700.0 / dist ), 1.0, 120.0 * uDpr );
  gl_Position = projectionMatrix * mv;
}
`

const fragmentShader = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length( c ) * 2.0;
  if ( d > 1.0 ) discard;
  float falloff = 1.0 - d;
  falloff *= falloff;
  gl_FragColor = vec4( uColor, falloff * vAlpha );
}
`

export function FootDust() {
  const gl = useThree((s) => s.gl)

  const assets = useMemo(() => {
    const geometry = new THREE.BufferGeometry()
    const position = new Float32Array(POOL * 3)
    for (let i = 0; i < POOL; i++) position[i * 3 + 1] = -9999
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
    geometry.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(POOL), 1))
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(POOL), 1))
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uDpr: { value: 1 },
        uColor: { value: new THREE.Color(DUST_COLOR) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    })
    const points = new THREE.Points(geometry, material)
    points.name = 'foot-dust'
    // 粒子はカメラ追尾で散らばるため単位ジオメトリのバウンディング球では
    // カリングできない（always visible）。
    points.frustumCulled = false
    return { geometry, material, points }
  }, [])

  const sim = useMemo(() => {
    const rand = mulberry32(WORLD.seed + 919)
    return {
      rand,
      velocities: new Float32Array(POOL * 3),
      baseSize: new Float32Array(POOL),
      age: new Float32Array(POOL),
      life: new Float32Array(POOL),
      cursor: 0,
      spawnAcc: 0,
      prev: new THREE.Vector3(),
      hasPrev: false,
      camPos: new THREE.Vector3(),
    }
  }, [])

  useFrame((state, delta) => {
    const dt = Math.min(Math.max(delta, 1e-4), 0.05)
    const cam = (gl.xr.isPresenting ? gl.xr.getCamera() : state.camera) as THREE.PerspectiveCamera
    cam.updateMatrixWorld()
    const p = sim.camPos.setFromMatrixPosition(cam.matrixWorld)

    // 水平速度（m/s）: 前フレームとの差分から
    let speed = 0
    if (sim.hasPrev) {
      speed = Math.hypot(p.x - sim.prev.x, p.z - sim.prev.z) / dt
    }
    sim.prev.copy(p)
    sim.hasPrev = true

    const posAttr = assets.geometry.getAttribute('position') as THREE.BufferAttribute
    const sizeAttr = assets.geometry.getAttribute('aSize') as THREE.BufferAttribute
    const alphaAttr = assets.geometry.getAttribute('aAlpha') as THREE.BufferAttribute
    const pos = posAttr.array as Float32Array
    const sizes = sizeAttr.array as Float32Array
    const alphas = alphaAttr.array as Float32Array
    const vel = sim.velocities

    // 既存粒子: 積分（ドラッグ＋缓慢な落下）と フェード
    for (let i = 0; i < POOL; i++) {
      if (sim.life[i] <= 0) continue
      sim.age[i] += dt
      if (sim.age[i] >= sim.life[i]) {
        sim.life[i] = 0
        alphas[i] = 0
        pos[i * 3 + 1] = -9999
        continue
      }
      const t = sim.age[i] / sim.life[i]
      const drag = Math.max(0, 1 - DRAG * dt)
      vel[i * 3] *= drag
      vel[i * 3 + 1] = vel[i * 3 + 1] * drag - GRAVITY * dt
      vel[i * 3 + 2] *= drag
      pos[i * 3] += vel[i * 3] * dt
      pos[i * 3 + 1] += vel[i * 3 + 1] * dt
      pos[i * 3 + 2] += vel[i * 3 + 2] * dt
      sizes[i] = sim.baseSize[i] * (1 + 0.9 * t)
      alphas[i] = Math.sin(Math.PI * t) * 0.42
    }

    // 放出: 土のゾーン（砂利道・集落）上で移動中のみ
    const zone = getZoneAt(p.x, p.z)
    if (speed > MIN_SPEED && (zone === 'road' || zone === 'village')) {
      sim.spawnAcc += Math.min(speed * 10, MAX_RATE) * dt
      const groundY = getTerrainHeight(p.x, p.z)
      while (sim.spawnAcc >= 1) {
        sim.spawnAcc -= 1
        let slot = -1
        for (let k = 0; k < POOL; k++) {
          const i = (sim.cursor + k) % POOL
          if (sim.life[i] <= 0) {
            slot = i
            sim.cursor = (i + 1) % POOL
            break
          }
        }
        if (slot < 0) break
        const r = sim.rand
        const ang = r() * Math.PI * 2
        const lateral = 0.1 + r() * 0.25
        vel[slot * 3] = Math.cos(ang) * lateral
        vel[slot * 3 + 1] = 0.25 + r() * 0.35
        vel[slot * 3 + 2] = Math.sin(ang) * lateral
        pos[slot * 3] = p.x + (r() - 0.5) * 0.25
        pos[slot * 3 + 1] = groundY + 0.03 + r() * 0.05
        pos[slot * 3 + 2] = p.z + (r() - 0.5) * 0.25
        sim.baseSize[slot] = 0.05 + r() * 0.05
        sizes[slot] = sim.baseSize[slot]
        alphas[slot] = 0
        sim.age[slot] = 0
        sim.life[slot] = 0.8 + r() * 0.6
      }
    } else {
      sim.spawnAcc = 0
    }

    posAttr.needsUpdate = true
    sizeAttr.needsUpdate = true
    alphaAttr.needsUpdate = true
    assets.material.uniforms.uDpr.value = gl.getPixelRatio()
  })

  useEffect(() => {
    return () => {
      assets.geometry.dispose()
      assets.material.dispose()
    }
  }, [assets])

  return <primitive object={assets.points} />
}
