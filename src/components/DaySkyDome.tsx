/**
 * 昼空のスカイドーム
 *
 * カメラに追従する大規模な球。 zenith→horizon のグラデーション、
 * 太陽面と後光、FBMノイズによる流れ雲をカスタムシェーダで描画する。
 * オクターブ数（SKY_OCTAVES define）と球分割は QUALITY ティア依存
 * （mount-frozen: skyOctaves / skySegments）。
 * 半径 1600m は xrift.json の camera.far (2000m) の範囲に収まる。
 */

import * as THREE from 'three'
import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { SKY, SUN } from '../constants'
import { QUALITY } from '../quality'

const DOME_RADIUS = 1600

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uTime;
varying vec3 vDir;

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < SKY_OCTAVES; i++) {
    v += amp * vnoise(p);
    p = p * 2.03 + vec2(11.3, 7.7);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;

  //  zenith -> horizon のグラデーション
  float t = pow(clamp(h, 0.0, 1.0), 0.55);
  vec3 col = mix(uHorizon, uZenith, t);

  //  地平線付近の白っぽい霞の帯
  float haze = 1.0 - smoothstep(0.0, 0.16, abs(h));
  col = mix(col, mix(uHorizon, vec3(1.0), 0.35), haze * 0.55);

  //  雲: 高い筋雲 + 低い積雲の2レイヤー
  if (h > 0.015) {
    vec2 cuv = dir.xz / (h + 0.18);
    float high = fbm(cuv * 0.55 + vec2(uTime * 0.010, uTime * 0.004) + 3.7);
    float cirrus = smoothstep(0.55, 0.85, high) * 0.35 * smoothstep(0.015, 0.12, h);

    float low = fbm(cuv * 1.35 + vec2(uTime * 0.022, uTime * -0.008) + 17.3);
    float dens = smoothstep(0.50, 0.72, low) * smoothstep(0.015, 0.20, h);
    vec3 cloudCol = mix(vec3(0.80, 0.84, 0.90), vec3(1.0), smoothstep(0.50, 0.90, low));
    col = mix(col, cloudCol, clamp(dens + cirrus, 0.0, 1.0) * 0.85);
  }

  //  太陽面と後光
  float sunCos = dot(dir, uSunDir);
  float disc = smoothstep(0.99988, 0.99994, sunCos);
  float glow = pow(max(sunCos, 0.0), 350.0) * 0.55
    + pow(max(sunCos, 0.0), 24.0) * 0.10
    + pow(max(sunCos, 0.0), 5.0) * 0.035;
  col += uSunColor * (disc * 3.0 + glow);

  //  地平線より下は沈んだ霞色へ
  float below = smoothstep(0.0, 0.10, -h);
  col = mix(col, uHorizon * 0.82, below);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

export const DaySkyDome: React.FC = () => {
  const meshRef = useRef<THREE.Mesh>(null)

  const material = useMemo(() => {
    const sunDir = new THREE.Vector3(...SUN.dir).normalize()
    return new THREE.ShaderMaterial({
      // オクターブ数（compile-time定数。mount-frozen）
      defines: { SKY_OCTAVES: QUALITY.skyOctaves },
      uniforms: {
        uZenith: { value: new THREE.Color(SKY.zenith) },
        uHorizon: { value: new THREE.Color(SKY.horizon) },
        uSunDir: { value: sunDir },
        uSunColor: { value: new THREE.Color(SUN.color) },
        uTime: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    })
  }, [])

  useFrame((state) => {
    material.uniforms.uTime.value = state.clock.elapsedTime
    if (meshRef.current) {
      meshRef.current.position.copy(state.camera.position)
    }
  })

  return (
    <mesh ref={meshRef} renderOrder={-1000} frustumCulled={false}>
      <sphereGeometry
        args={[DOME_RADIUS, QUALITY.skySegments[0], QUALITY.skySegments[1]]}
      />
      <primitive object={material} attach="material" />
    </mesh>
  )
}
