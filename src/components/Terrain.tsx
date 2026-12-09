/**
 * 地形メッシュ（描画 + 物理）
 *
 * - 描画: PlaneGeometry(1000, 1000, 256, 256) をXZ面に回転し、各頂点を
 *   getTerrainHeight で変位。頂点カラー（PALETTE + fbmノイズの斑染め）付きの
 *   単一Mesh（1ドローコール）。roughness 0.95、onBeforeCompile で微細な
 *   グレイン変化を追加（テクスチャ不使用の軽量ノイズ）。
 * - 物理: 減衰版（128セグメント / ~32k三角形）の非メッシュ格子から生成した
 *   trimesh を TrimeshCollider として <RigidBody type="fixed" colliders={false}>
 *   に添える（colliderメッシュは描画しない）。
 * - <Physics>（@react-three/rapier）の内でマウントすること。
 */

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { RigidBody, TrimeshCollider } from '@react-three/rapier'

import { WORLD } from '../constants'
import { getTerrainHeight } from '../terrain/heightfield'
import { buildTerrainCollider } from './terrain/collider'
import { paintTerrainVertex, type Rgb } from './terrain/paint'

/** 描画メッシュの分割数（256 → 66,049頂点 / 131,072三角形） */
const VISUAL_SEGMENTS = 256
/** 物理colliderの分割数（128 → 16,641頂点 / 32,768三角形） */
const COLLIDER_SEGMENTS = 128

/** テクスチャ不使用の軽量なハッシュノイズ（GLSL） */
const GRAIN_NOISE_GLSL = /* glsl */ `
float tHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float tNoise21(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(tHash21(i), tHash21(i + vec2(1.0, 0.0)), f.x),
    mix(tHash21(i + vec2(0.0, 1.0)), tHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`

function buildTerrainGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(WORLD.size, WORLD.size, VISUAL_SEGMENTS, VISUAL_SEGMENTS)
  geo.rotateX(-Math.PI / 2) // XY平面 → XZ平面（法線 +y 上向き）

  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const colors = new Float32Array(pos.count * 3)
  const rgb: Rgb = { r: 0, g: 0, b: 0 }
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const y = getTerrainHeight(x, z)
    pos.setY(i, y)
    paintTerrainVertex(x, z, y, rgb)
    colors[i * 3] = rgb.r
    colors[i * 3 + 1] = rgb.g
    colors[i * 3 + 2] = rgb.b
  }
  pos.needsUpdate = true
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  return geo
}

function createTerrainMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
  })
  // world空間の微細ノイズで地面の単調さを防ぐ（軽量・テクスチャなし）
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvTerrainPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vTerrainPos;\n${GRAIN_NOISE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float terrainGrain = tNoise21(vTerrainPos.xz * 2.7) * 0.62 + tNoise21(vTerrainPos.xz * 8.9) * 0.38;
diffuseColor.rgb *= 0.93 + 0.14 * terrainGrain;`,
      )
  }
  // onBeforeCompile を使う場合のプログラムキャッシュ衝突を回避
  mat.customProgramCacheKey = () => 'xrift-terrain-grain-v1'
  return mat
}

export function Terrain() {
  const geometry = useMemo(buildTerrainGeometry, [])
  const material = useMemo(createTerrainMaterial, [])
  const collider = useMemo(() => buildTerrainCollider(COLLIDER_SEGMENTS), [])

  // useMemo 生成のアセットはアンマウント時に破棄する
  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
    },
    [geometry, material],
  )

  return (
    <RigidBody type="fixed" colliders={false}>
      <TrimeshCollider args={[collider.vertices, collider.indices]} friction={0.85} />
      <mesh geometry={geometry} material={material} castShadow receiveShadow />
    </RigidBody>
  )
}
