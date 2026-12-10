/**
 * ワールド全体構成: Inaka（田舎）
 *
 * 昼間の日本の田舎を 1km平方 で再現する。
 * - 地形: 川・田んぼ・段丘の集落・縁の山（頂点カラー、trimesh collider）
 * - 水: 川の流束 + 田んぼの湛水（シェーダ、計2ドローコール）
 * - 植生: スギ・広葉樹・竹・葦・草・イネ（インスタンス+風、6ドローコール）
 * - 集落: 民家・農具・祠・柵（手配置+シードジッタ）
 * - インフラ: 橋・電柱・電線・道路デテール
 * - 大気: 太陽光+影・フォグ・花粉・鳥
 * - 空: カメラ追従のスカイドーム（グラデーション+雲+太陽）
 */

import { SpawnPoint } from '@xrift/world-components'
import { Atmosphere } from './components/Atmosphere'
import { DaySkyDome } from './components/DaySkyDome'
import { GroundTraces } from './components/GroundTraces'
import { Infrastructure } from './components/Infrastructure'
import { Terrain } from './components/Terrain'
import { Vegetation } from './components/Vegetation'
import { Village } from './components/Village'
import { Water } from './components/Water'
import { getSpawnPosition } from './terrain/heightfield'

export interface WorldProps {
  position?: [number, number, number]
  scale?: number
}

export const World: React.FC<WorldProps> = ({ position = [0, 0, 0], scale = 1 }) => {
  return (
    <group position={position} scale={scale}>
      {/* 影map有効化は他素材のリコンパイルを招くため最初にマウント */}
      <Atmosphere />
      <DaySkyDome />
      <Terrain />
      <GroundTraces />
      <Water />
      <Vegetation />
      <Village />
      <Infrastructure />
      {/* 集落入口の道脇（東の集落方面を向く） */}
      <SpawnPoint position={getSpawnPosition()} yaw={270} />
    </group>
  )
}
