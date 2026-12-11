/**
 * 大気シェーダモジュール（昼の空中粒子: pollen / 綿毛 / 種）
 *
 * - Points 用ソフト放射グラデーションスプライト（normal blending, alpha 控えめ）
 * - uCamPos + mod によるカメラ相対 box 内ラップ（毎フレームの CPU 位置更新なし）
 * - 風のドリフトと sin wobble は GPU 側で time から評価
 * - 太陽側（カメラと太陽の間に粒子があるとき）で sparkle / 若干暖色
 * - 新規依存・Worker・three/examples・外部アセット不使用。RNG は mulberry32（固定シード）
 */

import * as THREE from 'three'
import { QUALITY } from '../quality'

/** 粒子数のフォールバック既定値（実数値は QUALITY.particleCount が供給） */
export const PARTICLE_COUNT = 1200
/** カメラ相対のラップ box 一辺（メートル） */
export const PARTICLE_BOX_SIZE = 120

const particleVertexShader = /* glsl */ `
uniform float uTime;
uniform vec3 uCamPos;
uniform float uBoxSize;
uniform float uDpr;
uniform vec3 uSunDir;

attribute float aSeed;
attribute float aSize;

varying float vGlow;
varying float vTwinkle;
varying float vDist;

const float TAU = 6.283185307179586;

void main() {
  // 浮動小数精度を維持するため時間を wrap（ドリフトは mod でラップされるので見た目は連続）
  float t = mod(uTime, 600.0);
  float s1 = fract(aSeed * 12.9898);
  float s2 = fract(aSeed * 78.233);

  vec3 p = position;

  // 風ドリフト（卓越風 +x / やや +z 方向、粒子ごとに速度差）
  float drift = 0.4 + 0.9 * s1;
  p.x += t * 0.55 * drift;
  p.z += t * 0.22 * drift;

  // わラメ（上下 + 横方向のゆっくりしたサイン波）
  p.y += sin(t * (0.35 + 0.5 * s2) + aSeed * TAU) * 1.8;
  p.x += sin(t * (0.8 + 0.6 * s2) + aSeed * TAU * 2.7) * 0.9;
  p.z += cos(t * (0.6 + 0.5 * s1) + aSeed * TAU * 4.1) * 0.9;

  // カメラ位置基準の box 内へラップ（軸ごとの mod）
  float h = uBoxSize * 0.5;
  vec3 rel = mod(p - uCamPos + h, uBoxSize) - h;
  vec3 world = uCamPos + rel;

  vec4 mv = modelViewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mv;

  float dist = max(-mv.z, 0.1);
  vDist = dist;
  gl_PointSize = clamp(aSize * uDpr * (30.0 / dist), 1.0, 22.0 * uDpr);

  // 太陽側 sparkle: 粒子がカメラと太陽の間にあるほど強く
  float towardSun = max(dot(normalize(world - uCamPos), uSunDir), 0.0);
  float tw = 0.5 + 0.5 * sin(t * (1.1 + 2.4 * s1) + aSeed * 91.7);
  vTwinkle = tw;
  vGlow = pow(towardSun, 7.0) * (0.35 + 0.65 * tw);
}
`

const particleFragmentShader = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uSunColor;
uniform float uOpacity;

varying float vGlow;
varying float vTwinkle;
varying float vDist;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  if (d > 1.0) discard;

  // ソフトな放射グラデーション
  float falloff = 1.0 - d;
  falloff *= falloff;

  float nearFade = smoothstep(1.2, 5.0, vDist);
  float farFade = 1.0 - smoothstep(40.0, 58.0, vDist);

  float alpha = uOpacity * falloff * nearFade * farFade;
  alpha *= 0.55 + 0.45 * vTwinkle;
  alpha *= 0.8 + 1.4 * vGlow;

  vec3 col = mix(uColor, uSunColor, clamp(vGlow, 0.0, 1.0) * 0.7);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.6));
}
`

export type AirParticleUniforms = {
  uTime: { value: number }
  uCamPos: { value: THREE.Vector3 }
  uBoxSize: { value: number }
  uDpr: { value: number }
  uSunDir: { value: THREE.Vector3 }
  uColor: { value: THREE.Color }
  uSunColor: { value: THREE.Color }
  uOpacity: { value: number }
}

export interface AirParticleAssets {
  geometry: THREE.BufferGeometry
  material: THREE.ShaderMaterial
  uniforms: AirParticleUniforms
}

/** mulberry32 決定論的乱数生成器（0..1、固定シード） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 空中粒子の geometry / material / uniforms を生成。
 * position は origin 中心の box 内にランダム（初フレームでカメラ相対へラップされる）。
 */
export function createAirParticleAssets(
  seed: number,
  sunDir: THREE.Vector3,
  sunColor: string,
): AirParticleAssets {
  const rand = mulberry32(seed)
  // 粒子数は品質ティア依存（mount-frozen）
  const count = Math.max(1, Math.round(QUALITY.particleCount))
  const positions = new Float32Array(count * 3)
  const seeds = new Float32Array(count)
  const sizes = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rand() - 0.5) * PARTICLE_BOX_SIZE
    positions[i * 3 + 1] = (rand() - 0.5) * PARTICLE_BOX_SIZE
    positions[i * 3 + 2] = (rand() - 0.5) * PARTICLE_BOX_SIZE
    seeds[i] = rand()
    sizes[i] = 0.55 + rand() * 1.15
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1))
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))

  const uniforms: AirParticleUniforms = {
    uTime: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    uBoxSize: { value: PARTICLE_BOX_SIZE },
    uDpr: { value: 1 },
    uSunDir: { value: sunDir.clone().normalize() },
    uColor: { value: new THREE.Color('#fdf6e8') },
    uSunColor: { value: new THREE.Color(sunColor) },
    uOpacity: { value: 0.5 },
  }

  const material = new THREE.ShaderMaterial({
    vertexShader: particleVertexShader,
    fragmentShader: particleFragmentShader,
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  })

  return { geometry, material, uniforms }
}
