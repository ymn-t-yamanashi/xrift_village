/**
 * Impostor ランタイムマテリアル（AGENTS ノート §4/§5.4 準拠）
 *
 * MeshBasicMaterial(fog:true, alphaTest:0.25) + onBeforeCompile 注入:
 * - vertex: #include <project_vertex> 置換 → 2tri のカメラFacing板。視線方向
 *   で hemi-octahedron 64視点の最近接3スプライトを選び重み付き合成 UV を作る。
 * - fragment: #include <map_fragment> 置換 → 3スプライトを premultiplied で
 *   重み合成（αは合成後1に復元 → alphatest_fragment で 0.25 discard）。
 *   後続 color_fragment で instanceColor tint が rgb に乗る（alpha 不変）。
 * - ColorSpace 1往復（5.4）: アトラス=NoColorSpace（linear 生値・手動デコード
 *   しない。r183 は SRGB ソースをハードデコード済）→ 出力は three の sRGB
 *   エンコードに依存。フォグは colorspace 後（display 空間）で実マテリアルと整合。
 * - instancing は three 自動（USE_INSTANCING / USE_INSTANCING_COLOR）。
 *   インスタンス行列は実ジオメトリと同一の T・R・S（ノート §2 ポイント2）。
 * - ユニフォームは参照共有（applyWind の uTime 共有と同じパターン）: ベイク
 *   完了時に uAtlas/uCenterLocal 等を書き換えると即反映される。
 */
import * as THREE from 'three'

/** アトラス1辺のスプライト数（視点数 = この2乗） */
export const IMPOSTOR_SPRITES_PER_SIDE = 8
export const IMPOSTOR_VIEW_COUNT = IMPOSTOR_SPRITES_PER_SIDE * IMPOSTOR_SPRITES_PER_SIDE
/** ランタイムの alpha discard 閾値（5.2: 被覆率＋dilate 前提の 0.25） */
export const IMPOSTOR_ALPHA_CLAMP = 0.25

export interface ImpostorUniforms {
  uAtlas: { value: THREE.Texture }
  /** ベイク済みジオメトリの boundingSphere 中心（canonical/unscaled space） */
  uCenterLocal: { value: THREE.Vector3 }
  /** boundingBox の xz 半幅・高さ半分（canonical space） */
  uHalfXZ: { value: number }
  uHalfY: { value: number }
  /** 正射影 frustum 半径（ベイク時 cameraFactor=1.0 × margin） */
  uFrustum: { value: number }
  uSpritesPerSide: { value: number }
  /** 視点ごとの八面体方向（normalize 済） */
  uViewDir: { value: THREE.Vector3[] }
  /** 視点ごとのスプライト右/上（ベイクカメラの world  basis） */
  uSpriteRight: { value: THREE.Vector3[] }
  uSpriteUp: { value: THREE.Vector3[] }
}

export interface ImpostorUniformSet {
  uniforms: ImpostorUniforms
  /** ベイク完了までの透明プレースホルダ（mesh count=0 のため不描画） */
  placeholder: THREE.DataTexture
}

export function createImpostorUniforms(): ImpostorUniformSet {
  const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
  placeholder.colorSpace = THREE.NoColorSpace
  placeholder.needsUpdate = true
  const dirs = (): THREE.Vector3[] =>
    Array.from({ length: IMPOSTOR_VIEW_COUNT }, () => new THREE.Vector3(0, 1, 0))
  const uniforms: ImpostorUniforms = {
    uAtlas: { value: placeholder },
    uCenterLocal: { value: new THREE.Vector3(0, 0.5, 0) },
    uHalfXZ: { value: 0.5 },
    uHalfY: { value: 0.5 },
    uFrustum: { value: 1 },
    uSpritesPerSide: { value: IMPOSTOR_SPRITES_PER_SIDE },
    uViewDir: { value: dirs() },
    uSpriteRight: { value: dirs() },
    uSpriteUp: { value: dirs() },
  }
  return { uniforms, placeholder }
}

const IMPOSTOR_VS_DECL = /* glsl */ `
#define XR_IMPOSTOR_VIEWS ${IMPOSTOR_VIEW_COUNT}
uniform vec3 uCenterLocal;
uniform float uHalfXZ;
uniform float uHalfY;
uniform float uFrustum;
uniform float uSpritesPerSide;
uniform vec3 uViewDir[XR_IMPOSTOR_VIEWS];
uniform vec3 uSpriteRight[XR_IMPOSTOR_VIEWS];
uniform vec3 uSpriteUp[XR_IMPOSTOR_VIEWS];
varying vec2 vImpUv0;
varying vec2 vImpUv1;
varying vec2 vImpUv2;
varying vec3 vImpWeight;
`

const IMPOSTOR_FS_DECL = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vImpUv0;
varying vec2 vImpUv1;
varying vec2 vImpUv2;
varying vec3 vImpWeight;
`

// project_vertex 置換: mvPosition は fog_vertex/logdepthbuf/clipping が参照するため
// 両分岐で必ず宣言する。重みは w=1/((1-dot)^2+eps) 正規化（ノート §1 の
// 「最も近い複数ビューを重み付きブレンド」）。B1/B2 未充填時は重み 0 →
// ゴミ UV（アトラス中心）のサンプリング.contribution を 0 にマスクする。
const IMPOSTOR_PROJECT_VERTEX = /* glsl */ `
#ifdef USE_INSTANCING
  mat4 xrIm = instanceMatrix;
  vec3 xrT = xrIm[3].xyz;
  float xrSx = max(length(xrIm[0].xyz), 1e-4);
  float xrSy = max(length(xrIm[1].xyz), 1e-4);
  float xrSz = max(length(xrIm[2].xyz), 1e-4);
  vec3 xrCenterL = xrT + uCenterLocal * vec3(xrSx, xrSy, xrSz);
  vec3 xrCenterW = (modelMatrix * vec4(xrCenterL, 1.0)).xyz;
  vec3 xrV = cameraPosition - xrCenterW;
  vec3 xrD = xrV / max(length(xrV), 1e-4);
  xrD.y = max(xrD.y, 0.02);
  xrD = normalize(xrD);
  vec3 xrCamRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 xrCamUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float xrHw = uHalfXZ * xrSx * 1.02;
  float xrHh = uHalfY * xrSy * 1.02;
  vec3 xrWOff = xrCamRight * (position.x * 2.0 * xrHw) + xrCamUp * (position.y * 2.0 * xrHh);
  vec3 xrL = xrWOff / vec3(xrSx, xrSy, xrSz);
  int xrB0 = -1;
  int xrB1 = -1;
  int xrB2 = -1;
  float xrB0d = -2.0;
  float xrB1d = -2.0;
  float xrB2d = -2.0;
  for (int k = 0; k < XR_IMPOSTOR_VIEWS; k++) {
    float d = dot(xrD, uViewDir[k]);
    if (d > xrB2d) {
      if (d > xrB1d) {
        if (d > xrB0d) {
          xrB2d = xrB1d; xrB2 = xrB1;
          xrB1d = xrB0d; xrB1 = xrB0;
          xrB0d = d; xrB0 = k;
        } else {
          xrB2d = xrB1d; xrB2 = xrB1;
          xrB1d = d; xrB1 = k;
        }
      } else {
        xrB2d = d; xrB2 = k;
      }
    }
  }
  float xrW0 = 1.0 / ((1.0 - max(xrB0d, 0.0)) * (1.0 - max(xrB0d, 0.0)) + 1e-4);
  float xrW1 = 0.0;
  float xrW2 = 0.0;
  if (xrB1 >= 0) {
    xrW1 = 1.0 / ((1.0 - max(xrB1d, 0.0)) * (1.0 - max(xrB1d, 0.0)) + 1e-4);
  }
  if (xrB2 >= 0) {
    xrW2 = 1.0 / ((1.0 - max(xrB2d, 0.0)) * (1.0 - max(xrB2d, 0.0)) + 1e-4);
  }
  float xrWS = max(xrW0 + xrW1 + xrW2, 1e-6);
  vImpWeight = vec3(xrW0 / xrWS, xrW1 / xrWS, xrW2 / xrWS);
  vec4 mvPosition = viewMatrix * vec4(xrCenterW + xrWOff, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  vImpUv0 = vec2(0.5);
  vImpUv1 = vec2(0.5);
  vImpUv2 = vec2(0.5);
  for (int k = 0; k < XR_IMPOSTOR_VIEWS; k++) {
    vec2 xrSo = vec2(dot(xrL, uSpriteRight[k]), dot(xrL, uSpriteUp[k]));
    vec2 xrUv = clamp(0.5 + xrSo / (2.0 * uFrustum), 0.0, 1.0);
    vec2 xrCell = vec2(mod(float(k), uSpritesPerSide), floor(float(k) / uSpritesPerSide));
    vec2 xrAuv = (xrCell + xrUv) / uSpritesPerSide;
    if (k == xrB0) vImpUv0 = xrAuv;
    else if (k == xrB1) vImpUv1 = xrAuv;
    else if (k == xrB2) vImpUv2 = xrAuv;
  }
#else
  vImpUv0 = vec2(0.5);
  vImpUv1 = vec2(0.5);
  vImpUv2 = vec2(0.5);
  vImpWeight = vec3(1.0, 0.0, 0.0);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
#endif
`

// map_fragment 置換: premultiplied 重み合成 → α を1に復元（straight α）。
// 全スプライト透明なら α=0 → alphatest_fragment（0.25）で discard される。
const IMPOSTOR_MAP_FRAGMENT = /* glsl */ `
vec4 xrT0 = texture2D(uAtlas, vImpUv0);
vec4 xrT1 = texture2D(uAtlas, vImpUv1);
vec4 xrT2 = texture2D(uAtlas, vImpUv2);
vec4 xrBl = vec4(0.0);
xrBl += vec4(xrT0.rgb * xrT0.a, xrT0.a) * vImpWeight.x;
xrBl += vec4(xrT1.rgb * xrT1.a, xrT1.a) * vImpWeight.y;
xrBl += vec4(xrT2.rgb * xrT2.a, xrT2.a) * vImpWeight.z;
diffuseColor.rgb = xrBl.rgb / max(xrBl.a, 1e-4);
diffuseColor.a = xrBl.a;
`

/**
 * impostor 用マテリアルを生成する。set は createImpostorUniforms の戻り値を
 * 共有し、ベイク側が完后に uniforms を書き換える（参照共有で即反映）。
 */
export function createImpostorMaterial(
  name: string,
  set: ImpostorUniformSet,
): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    fog: true,
    alphaTest: IMPOSTOR_ALPHA_CLAMP,
    side: THREE.FrontSide,
  })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, set.uniforms)
    if (!shader.vertexShader.includes('#include <project_vertex>')) {
      console.error(`[impostor] "${name}": project_vertex chunk missing — impostor shader broken`)
    }
    if (!shader.fragmentShader.includes('#include <map_fragment>')) {
      console.error(`[impostor] "${name}": map_fragment chunk missing — impostor shader broken`)
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${IMPOSTOR_VS_DECL}`)
      .replace('#include <project_vertex>', IMPOSTOR_PROJECT_VERTEX)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${IMPOSTOR_FS_DECL}`)
      .replace('#include <map_fragment>', IMPOSTOR_MAP_FRAGMENT)
  }
  material.customProgramCacheKey = () => `xrift-impostor-${name}`
  return material
}
