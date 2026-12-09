# Inaka（田舎）

川と田んぼ、杉の森と田舎道が広がる、日本の田舎を再現した 1km平方 の WebXR ワールド（XRift）。すべて手続き的に生成され、外部アセットは使用しません。

## 構成

- **地形** (`src/components/Terrain.tsx`): 256² メッシュ + 頂点カラー、非表示 trimesh collider（Rapier）
- **水** (`src/components/Water.tsx`): 川の流束と田んぼの湛水、カスタムシェーダ（計2ドローコール）
- **植生** (`src/components/Vegetation.tsx`): スギ・広葉樹・竹・葦・草・イネをインスタンス描画 + GPU 風（6ドローコール）
- **集落** (`src/components/Village.tsx`): 民家・農具・祠・柵
- **インフラ** (`src/components/Infrastructure.tsx`): 川橋・電柱列・電線・バス停
- **大気** (`src/components/Atmosphere.tsx`): 太陽光+追従影・FogExp2・花粉・鳥
- **空** (`src/components/DaySkyDome.tsx`): カメラ追従ドーム（グラデーション+流れ雲+太陽面）

レイアウトの単一情報源は `src/constants.ts`、地形関数は `src/terrain/heightfield.ts`（決定論的ノイズ、固定シード）。

## 開発

```bash
npm install
npm run dev      # http://localhost:5173
npm run typecheck
npm run build
```

`xrift.json` の `camera.far` は 2000（スカイドーム半径 1600 のため）。

## アップロード

```bash
xrift upload
```
