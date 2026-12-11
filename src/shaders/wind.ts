/**
 * 共有風シェーダ（頂点変位）
 *
 * 全ての植生マテリアルが同じ uTime ユニフォームを共有し、
 * MeshStandardMaterial の onBeforeCompile で頂点シェーダに
 * 「高さ比例のたわみ + sin合成のガスト」を注入する。
 * ライティング／影はマテリアルを維持するためそのまま機能する。
 *
 * 規約:
 * - 植生ジオメトリはすべて「単位高さ」(y ∈ [0, 1])、根が原点。
 *   実寸法はインスタンススケールで表現する。
 * - たわみは instanceMatrix 適用後のワールド(xz)空間で加える。
 *   InstancedMesh 自身は単位変換（原点配置）を前提とする。
 * - インスタンスごとの位相: ジオメトリの aPhase 属性は optional（存在
 *   しなければ定数 0 読込 → 空間位相のみへフォールバック）。現行の全
 *   植生ジオメトリは aPhase を持たない（竹・芦・葦・イネも Q2 チャンク
 *   化で空間位相を採用、草/森と整合）。突風が空間を伝わるようにする。
 */
import * as THREE from 'three'

export interface WindUniforms {
  /** 時刻（秒）。useFrame で1回だけ更新する */
  uTime: { value: number }
}

export function createWindUniforms(): WindUniforms {
  return { uTime: { value: 0 } }
}

export interface WindShape {
  /** 頂点の最大たわみ振幅（メートル） */
  amp: number
  /** 基本角振動数（rad/s） */
  speed: number
  /** 高さ比例の指数（大きいほど頂上寄りに曲がる） */
  bendExp: number
  /** 風の方向（ワールド xz 成分。正規化不要） */
  dir: readonly [number, number]
}

const WIND_DECL = /* glsl */ `
uniform float uTime;
uniform float uAmp;
uniform float uSpeed;
uniform float uBendExp;
uniform vec2 uWindDir;
attribute float aPhase;
`

const WIND_BEND = /* glsl */ `
{
  float height01 = clamp( transformed.y, 0.0, 1.0 );
  float bend = pow( height01, uBendExp );
  float phase = aPhase;
  #ifdef USE_INSTANCING
    phase += mvPosition.x * 0.041 + mvPosition.z * 0.057;
  #endif
  float gust = 0.62
    + 0.38 * sin( uTime * 0.37 + phase * 0.23 ) * sin( uTime * 0.149 + 2.0 + phase * 0.11 );
  float swayX = sin( uTime * uSpeed + phase ) * 0.7
    + sin( uTime * uSpeed * 2.17 + phase * 1.31 + 1.7 ) * 0.3;
  float swayZ = cos( uTime * uSpeed * 0.79 + phase * 0.87 ) * 0.45;
  mvPosition.xz += uWindDir * ( vec2( swayX, swayZ ) * bend * uAmp * gust );
}
`

/**
 * MeshStandardMaterial に風たわみを注入する。
 * uTime は呼び出し側で共有し、毎フレーム1回だけ更新する。
 */
export function applyWind(
  material: THREE.MeshStandardMaterial,
  wind: WindUniforms,
  shape: WindShape,
  cacheKey: string,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind.uTime
    shader.uniforms.uAmp = { value: shape.amp }
    shader.uniforms.uSpeed = { value: shape.speed }
    shader.uniforms.uBendExp = { value: shape.bendExp }
    shader.uniforms.uWindDir = { value: new THREE.Vector2(shape.dir[0], shape.dir[1]) }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_DECL}`)
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          mvPosition = batchingMatrix * mvPosition;
        #endif
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        ${WIND_BEND}
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
        `,
      )
  }
  material.customProgramCacheKey = () => cacheKey
}
