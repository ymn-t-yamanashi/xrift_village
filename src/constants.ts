/**
 * ワールドレイアウト定数
 *
 * 単位はメートル。原点 (0,0) がワールド中央、+x = 東、+z = 南。
 * 地形・水・植生・集落のすべてがこのレイアウトを参照する。
 * このファイルはチーム共通のコア定義。
 */

export const WORLD = {
  /** ワールドサイズ（1km平方） */
  size: 1000,
  half: 500,
  /** 決定論的乱数のシード */
  seed: 20261209,
} as const

/** 川: x≈0 附近を南北に蛇行する */
export const RIVER = {
  ampA: 46,
  freqA: 0.0072,
  phaseA: 0.4,
  ampB: 20,
  freqB: 0.0029,
  phaseB: 2.1,
  /** 水面の半幅（海岸線ではなく水際） */
  shoreHalfWidth: 13,
  /** 川底（谷底）の半幅 */
  bedHalfWidth: 26,
  /** 水面からの川底の深さ */
  bedDepth: 2.4,
  /** z=0 での水面標高 */
  waterBaseY: 0.8,
  /** 水面の傾き（北が高く南へ流れる） */
  waterDrop: 0.0012,
} as const

/** 田舎道: 東西方向、z = ROAD.z を走る */
export const ROAD = {
  z: 100,
  width: 5.5,
  /** 周辺の地面より高くする路盛りの高さ */
  embankment: 1.3,
  /** 路肩のブレード幅（片側） */
  shoulder: 9,
  /** 川を渡る橋のスパン（川中心からの半距離） */
  bridgeHalfSpan: 40,
} as const

/** 集落: 東岸の段丘（田園） */
export const VILLAGE = {
  cx: 240,
  cz: 30,
  /** 段丘の半径 */
  radius: 105,
  /** 段丘縁のブレード幅 */
  blend: 40,
  /** 段丘表面の標高 */
  padY: 5.5,
} as const

/** 祠: 集落を見下ろす東の丘上の小さな祠 */
export const SHRINE = {
  cx: 300,
  cz: -140,
} as const

/** スポーン地点: 集落入口の道脇 */
export const SPAWN = {
  x: 150,
  z: ROAD.z,
} as const

/** 太陽: 空のドームと directionalLight で共有（方位を一致させる） */
export const SUN = {
  /** 太陽の方角（正規化は利用側で行う）。高度およそ40度 */
  dir: [0.44, 0.66, 0.4] as readonly [number, number, number],
  color: '#fff3da',
  intensity: 2.4,
} as const

/** 空的颜色（ドーム・フォグ共通） */
export const SKY = {
  zenith: '#3a76c8',
  horizon: '#d7e6f2',
  /** 霧・シーンのベースカラーにも使う */
  fogDensity: 0.0016,
} as const

/** ワールド共通パレット（マテリアル色 の基準） */
export const PALETTE = {
  paddyMud: '#5a4c38',
  riverbed: '#4c463c',
  bankGrass: '#6f8f4e',
  lowlandGrass: '#7ba05b',
  fieldCrop: '#9db653',
  forestFloor: '#4a5d3a',
  rock: '#7d7a72',
  roadGravel: '#8d8578',
  villageDirt: '#96825f',
  cedarDark: '#2e4a33',
  cedarLight: '#3d5c40',
  broadleaf: '#5f8f4a',
  bamboo: '#7ba65a',
  riceStraw: '#c9b458',
  housePlaster: '#e8e0cd',
  houseWood: '#6b4a32',
  houseWoodDark: '#4a3524',
  roofTile: '#5a6672',
  roofThatch: '#a8894f',
  concrete: '#9a9a9a',
  stone: '#8a8578',
} as const
