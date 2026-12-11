/**
 * 水面共有シェーダ（川・田んぼ共通、ShaderMaterial を 2 インスタンス）
 *
 * 特徴:
 * - 2層スクロールノイズによる流れる normal（川は +z 下流へ、田は微弱うねり）
 * - Fresnel 空反射（SKY.zenith / SKY.horizon）+ SUN.dir 太陽スペキュラ
 * - 深さ発色: 浅瀬=緑がかった茶、深場=青。川は uv.x の横幅で中心が深く、
 *   田は一定の薄さ（uFlatDepth）
 * - micro sparkle: シェーダ内ハッシュによる固定疑似乱数（Math.random 不使用）
 * - 縁フェード: uv ベース。川は両岸（uv.x）のみ、田は四辺すべて
 *
 * THREE.ShaderMaterial は position / uv / cameraPosition / modelMatrix 等を
 * prefix で宣言済みのため再宣言しない。GLSL1 記法は three（r183, WebGL2）が
 * 自動で ES 3.0 へ変換する。tonemapping / colorspace は組込み chunk で
 * シーンの他マテリアルと色空間を整合させる。
 */

import * as THREE from 'three'
import { SKY, SUN } from '../constants'

export const WATER_VERTEX_SHADER = /* glsl */ `
precision highp float;

varying vec3 vWorldPos;
varying vec2 vUv;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`

export const WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec2 uFlowDir;
uniform float uFlowSpeed;
uniform float uWaveAmp;
uniform float uUvDepth;
uniform float uFlatDepth;
uniform float uReflect;
uniform float uShininess;
uniform float uOpacity;
uniform float uFadeWidth;
uniform float uRiverFade;
uniform float uLayer2;

varying vec3 vWorldPos;
varying vec2 vUv;

// 決定論的ハッシュ（seed 固定の疑似乱数、外部乱数不使用）
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 2層スクロールノイズ height field。uLayer2=0（遠景 / waterNormalLayers<2）では
// 第2層の vnoise をスキップし、残った layer1 を振幅正規化して normal 強度を
// 保つ（ALU 約 -40%・遠景での visual 差は最小）。
// ドリフトを引くことで、模様は uFlowDir 方向（川は +z = 下流）へ進む。
float waterHeight(vec2 p) {
  vec2 drift = uFlowDir * (uFlowSpeed * uTime);
  float layer1 = vnoise(p * 0.28 - drift);
  if (uLayer2 > 0.5) {
    float layer2 = vnoise(p * 0.95 - drift * 1.9 + vec2(uTime * 0.04, -uTime * 0.02));
    return layer1 * 0.62 + layer2 * 0.38;
  }
  return layer1 / 0.62;
}

// 層2次の有限差分で normal を得る（幾何 normal 不使用）
vec3 waterNormal(vec2 p) {
  const float e = 0.28;
  float h0 = waterHeight(p);
  float hx = waterHeight(p + vec2(e, 0.0));
  float hz = waterHeight(p + vec2(0.0, e));
  float amp = uWaveAmp * 0.38;
  return normalize(vec3((h0 - hx) * amp / e, 1.0, (h0 - hz) * amp / e));
}

void main() {
  vec3 N = waterNormal(vWorldPos.xz);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  // Fresnel 空反射 — 田んぼのミラー感の核（視角が浅いほど空を映す）
  vec3 R = reflect(-V, N);
  vec3 skyRefl = mix(uHorizon, uZenith, pow(clamp(R.y, 0.0, 1.0), 0.72));
  float fresnel = uReflect + (1.0 - uReflect) * pow(1.0 - max(dot(N, V), 0.0), 5.0);

  // 深さ発色: 川=uv.x 横幅プロファイル（中心1・岸0）、田=一定の薄さ
  float uvDepth = 1.0 - abs(vUv.x - 0.5) * 2.0;
  float depth01 = pow(clamp(mix(uFlatDepth, uvDepth, uUvDepth), 0.0, 1.0), 0.8);
  vec3 body = mix(uShallowColor, uDeepColor, depth01);

  // 太陽スペキュラ（鋭い光点 + 太阳光路のグリッター）
  vec3 H = normalize(L + V);
  float specTight = pow(max(dot(N, H), 0.0), uShininess);
  float specPath = pow(max(dot(R, L), 0.0), 90.0);

  // micro sparkle（セルハッシュ + 位相オフセット。遠景はフェードし aliasing 抑止）
  vec2 cellPos = vWorldPos.xz * 3.2;
  vec2 cellId = floor(cellPos);
  float rnd = hash21(cellId);
  float twinkle = 0.5 + 0.5 * sin(uTime * (1.5 + rnd * 5.0) + rnd * 43.0);
  float spot = 1.0 - smoothstep(0.05, 0.4, length(fract(cellPos) - 0.5));
  float camDist = length(cameraPosition - vWorldPos);
  float distFade = 1.0 - smoothstep(50.0, 140.0, camDist);
  float sunFace = clamp(dot(N, L) * 0.6 + 0.4, 0.0, 1.0);
  float sparkle = step(0.988, rnd) * twinkle * spot * distFade * sunFace;

  vec3 color = mix(body, skyRefl, fresnel);
  color += uSunColor * (specTight * 2.2 + specPath * 0.55);
  color += uSunColor * sparkle * 1.4;

  // 縁フェード（uv 0..1）。川は両岸（x）のみ、田は四辺すべて（土手へ溶ける）
  float edgeX = smoothstep(0.0, uFadeWidth, vUv.x) * smoothstep(0.0, uFadeWidth, 1.0 - vUv.x);
  float edgeZ = smoothstep(0.0, uFadeWidth, vUv.y) * smoothstep(0.0, uFadeWidth, 1.0 - vUv.y);
  float edge = mix(edgeX * edgeZ, edgeX, uRiverFade);

  gl_FragColor = vec4(color, uOpacity * edge);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

export interface WaterMaterialOptions {
  /** 浅瀬的颜色 */
  shallowColor: THREE.Color
  /** 深場的颜色 */
  deepColor: THREE.Color
  /** ノイズスクロール方向（xz平面・内部で正規化） */
  flowDir: readonly [number, number]
  /** スクロール速度 */
  flowSpeed: number
  /** 波的振幅（normal 摂動の強さ。田は小さく静か） */
  waveAmp: number
  /** 縁フェード幅（uv 0..1 正規化） */
  fadeWidth: number
  /** true=川（uv横幅で深さ・両岸のみフェード）/ false=田（一定の薄さ・四辺フェード） */
  river: boolean
}

/**
 * 水面マテリアル生成。同一シェーダソースのインスタンスを川・田それぞれに
 * 1 つずつ作る（計 2 ドローコール）。uTime は呼び出し側 useFrame で更新。
 */
export function createWaterMaterial(options: WaterMaterialOptions): THREE.ShaderMaterial {
  const flowDir = new THREE.Vector2(options.flowDir[0], options.flowDir[1])
  if (flowDir.lengthSq() > 0) flowDir.normalize()
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uZenith: { value: new THREE.Color(SKY.zenith) },
      uHorizon: { value: new THREE.Color(SKY.horizon) },
      uSunDir: { value: new THREE.Vector3(SUN.dir[0], SUN.dir[1], SUN.dir[2]).normalize() },
      uSunColor: { value: new THREE.Color(SUN.color) },
      uShallowColor: { value: options.shallowColor.clone() },
      uDeepColor: { value: options.deepColor.clone() },
      uFlowDir: { value: flowDir },
      uFlowSpeed: { value: options.flowSpeed },
      uWaveAmp: { value: options.waveAmp },
      uUvDepth: { value: options.river ? 1 : 0 },
      uFlatDepth: { value: options.river ? 0 : 0.16 },
      uReflect: { value: options.river ? 0.03 : 0.07 },
      uShininess: { value: options.river ? 260 : 420 },
      uOpacity: { value: 0.85 },
      uFadeWidth: { value: options.fadeWidth },
      uRiverFade: { value: options.river ? 1 : 0 },
      // 第2 normal 層の有効フラグ（0/1）。Water.tsx が距離・ティアで制御
      uLayer2: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}
