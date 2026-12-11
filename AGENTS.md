# XRift World Template - AI ガイド

## 詳細な API ドキュメントの取得

詳細な API リファレンス・コードテンプレート・型定義は以下のコマンドで取得できます：

```bash
npx skills add WebXR-JP/xrift-skills
```

---

## 最重要ルール（必ず守ること）

1. **アセット読み込みは必ず `useXRift()` の `baseUrl` を使用**
2. **アセットファイルは `public/` ディレクトリに配置**
3. **`baseUrl` は末尾に `/` を含むため、`${baseUrl}path` で結合**（`${baseUrl}/path` は NG）

```typescript
// ✅ 正しい
const { baseUrl } = useXRift()
const model = useGLTF(`${baseUrl}robot.glb`)

// ❌ 間違い
const model = useGLTF('/robot.glb')           // 絶対パス NG
const model = useGLTF(`${baseUrl}/robot.glb`) // 余分な / NG
```

---

## shared 依存として利用可能なパッケージ

Module Federation により、以下のパッケージはワールドチャンクにインライン化されず shared チャンクとして分離されます：

- `react`, `react-dom`, `react/jsx-runtime`, `react-dom/client`
- `three`
- `three/addons/loaders/GLTFLoader.js`, `three/addons/loaders/DRACOLoader.js`, `three/addons/loaders/KTX2Loader.js`（サブパス単位のみ。バレル全体やその他のアドオンは対象外）
- `@react-three/fiber`, `@react-three/drei`, `@react-three/rapier`
- `@react-three/uikit`, `@pmndrs/uikit`
- `@xrift/world-components`

**Three.js アドオンについて**: DRACOLoader 等の Three.js アドオンは `three/addons/loaders/xxx.js` のサブパスで import してください（`three/addons` バレル全体は shared 対象外）。`three/examples/jsm` からの直接 import はワールドチャンクにインライン化され、`@xrift/code-security` で `new Worker()` が critical 違反として検出される場合があります。

```typescript
// ✅ 正しい（shared チャンクとして分離される）
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'

// ❌ 間違い（インライン化されセキュリティ違反の可能性）
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
```

---

## プロジェクト概要

- **用途**: XRiftプラットフォーム用WebXRワールド
- **技術**: React Three Fiber + Rapier物理エンジン + Module Federation
- **動作**: CDNにアップロード後、フロントエンドから動的ロード

---

## プロジェクト構造

```
xrift-world-template/
├── public/              # アセットファイル（直接配置、サブディレクトリ不要）
├── src/
│   ├── components/      # 3Dコンポーネント
│   ├── World.tsx        # メインワールドコンポーネント
│   ├── dev.tsx          # 開発用エントリーポイント
│   ├── index.tsx        # 本番用エクスポート
│   └── constants.ts     # 定数定義
├── .triplex/            # Triplex（3Dエディタ）設定
├── xrift.json           # XRift CLI設定
├── vite.config.ts       # ビルド設定（Module Federation）
└── package.json
```

---

## コマンドリファレンス

```bash
# 開発
npm run dev        # 開発サーバー起動 (http://localhost:5173)
npm run build      # 本番ビルド
npm run typecheck  # 型チェック

# XRift CLI
xrift login        # 認証
xrift create world # 新規ワールドプロジェクト作成
xrift upload       # アップロード（xrift.json から自動判定）
xrift whoami       # ログインユーザー確認
xrift logout       # ログアウト
```

---

## 実装例の参照先

このテンプレートは最小構成のため、実装例は以下のみです。その他のコンポーネント（VideoPlayer、Interactable等）の使い方は [XRift ドキュメント](https://docs.xrift.net) を参照してください。

- **Skybox**: `src/components/Skybox/index.tsx`
- **メインワールド**: `src/World.tsx`

---

## three.js でオクタヘドラル・インポスターを実装する（実装ノート）

※ 大量配置の木・岩・建物などの impostor 化や距離 LOD を実装・最適化するとき（植生の重さ対策など）は本節を参照。

Openworld 系ゲームで話題になった GTA 6 の植生描画に触発されて、WebGL（three.js）で
**Octahedral Impostor（八面体インポスター）** を実装したときの知見まとめ。
実際に動く実装は [agargaro/octahedral-impostor](https://github.com/agargaro/octahedral-impostor)（MIT）を
参考にした。この記事はその手法と、**実際に踏んだ落とし穴**を一般化して書き下ろしたもの。

対象: three.js（WebGL2）+ インスタンシングで、木・岩・建物などの大量配置を描く人

---

### 1. 技法の概要

高ポリゴンのオブジェクトを、**八面体上の多数の視点から事前レンダリングしたアトラス**に焼く。
実行時はポリゴン2枚のカメラFacing板で描き、視線方向に応じて**最も近い複数ビューを重み付きブレンド**する。

```
高ポリ木（数千 tri）
  → 事前ベイク: hemi-octahedron 上の 8×8 = 64 視点をアトラス化
  → 実行時: 2 tri の板 × 3スプライトブレンド
```

単純ビルボード（常にカメラを向く1枚板）との違い:

| | 単純ビルボード | オクタヘドラル |
|---|---|---|
| 角度を変えたとき | 常に同じ形 | シルエット・パララックスが視点に応じて変化 |
| 三角形数 | 2 | 2 |
| 向きの自由度 | ヨーのみが自然 | 球全体（ピッチも）をカバーできる |

葉のような solid 色の塊（葉クラスタカード・ローポリの球）はベイクとの相性が非常によい。

### 2. 全体像

```
【ベイク（マウント時に1回）】
  対象オブジェクト（幹＋枝＋葉 など）の boundingSphere を計算
  → hemi-octahedron の格子方向ごとに正射影レンダリング
  → アトラス（RT テクスチャ）を得る
  → impostorTransform = scale(半径×2) + translate(中心) を記録

【実行時】
  実ジオメトリ: 近距離のみ描く（遠いものは非表示化）
  impostor:     遠距離を PlaneGeometry(1,1) × InstancedMesh で描く
                インスタンス行列は実ジオメトリと同じ T·R·S
                シェーダ内で視線→八面体UV→最近接3スプライトをブレンド
```

ポイントは3つ:

1. **ベイクは「見た目のまま」焼く** — unlit なら頂点カラー/テクスチャ色がそのままアトラスに入る
2. **impostor のインスタンス行列は実ジオメトリと同一にする** — ベイク時の中心・スケールは
   `impostorTransform` 側が吸収するので、インスタンスはオブジェクトの置かれ方そのもの
3. **LOD は「距離」で切り替え、実ジオメトリ側はインデックス圧縮で描画数を減らす**（後述）

### 3. ベイクの要点

#### 3.1 正射影で焼く

各視点は OrthographicCamera で。frustum は ±(boundingSphere半径)、位置は中心から
半径×cameraFactor だけ離す。**cameraFactor を 1 未満にするとカメラ平面が物体を切る**ので
1.0（デフォルト）が無難。边缘の切れは気になるならテクスチャ側でマージンを持つ。

#### 3.2 hemi-octahedron で十分

木や岩は下から見ることがほぼないので、上半球だけ焼く hemi-octahedron で十分。
真下からのビューがない分、解像度を実質倍々使える。上から見るユースケース（ドローン視点等）は
full octahedral を実装する。

#### 3.3 MRT（アルbedo + 法線/深度）

元実装は MRT で法線・深度も焼き、impostor 側で再照明する。ただし:

- **unlit impostor なら法線アトラスは不要**（後述の落とし穴でも触れる）。
  単一アタッチメントにすると VRAM 約半分、ベイクも速い
- 法線を使う（リット impostor）なら `lights_pars_begin` の標準パイプラインに乗せられる

#### 3.4 ミップマップ

`generateMipmaps: true` + `LinearMipmapLinearFilter`（アルbedo側）。
アトラスは距離が遠いほど低 mip をサンプリングする。ここで**アルファのミップフェード**という
落とし穴がある（→ 5章）。

### 4. 描画シェーダの仕組み

impostor 用マテリアルは通常の `MeshBasicMaterial` などに対して `onBeforeCompile` で
シェーダチャンクを注入する形が扱いやすい。

- **頂点**: `#include <project_vertex>` を置換
  - カメラ位置を impostor ローカル空間に逆変換（`inverse(transformedInstanceMatrix * modelMatrix)`）
  - 視線方向を八面体エンコード → 格子座標
  - 最近接 3 スプライトの方向を決定 → それぞれの平面へ板を射影した UV を計算
- **フラグメント**: `#include <map_fragment>` を置換
  - 3 スプライトを重み付き合成 → `diffuseColor *= blendedColor`

`InstancedMesh` で使う場合、`USE_INSTANCING` は three が自動で定義するので、
チャンク側は `instanceMatrix` の有無だけ分岐すればよい。
**インスタンスの Y回転を含めても正しく billboard される**（カメラ方向の逆変換に
instanceMatrix が含まれるため）。

### 5. 実際に踏んだ落とし穴（重要度順）

#### 5.1 ベイクシェーダがコンパイル失敗しても画面は静かなまま枯れ木になる

症状: 遠くの木が「枝だけ」で描かれる。

原因: ベイク override マテリアルで `USE_MAP` を定義したまま `#include <uv_vertex>` を残していた。
`uv_vertex` は `USE_MAP` 時に `MAP_UV`（組み込みパイプラインの define）と `mapTransform` を要求するが、
自作 ShaderMaterial では未定義 → **ベイク用プログラムがコンパイルエラー** → 一部のメッシュだけ
アトラスに焼かれていなかった。

教訓:

- **インポスターが部分的に欠ける/枯れ木化するなら、まずベイクシェーダのコンパイルエラーを疑う**
- ベイクの失敗は画面上に警告が出ない。コンソールの `THREE.WebGLProgram: Shader Error` を必ず見る
- 自前の ShaderMaterial で組み込み chunk（`uv_vertex` など）を使うときは、
  その chunk が要求する define 一式まで解決できるか確認する。
  解決できないなら chunk を使わず独自 varying で直接扱うほうが安全

#### 5.2 アルファのミップフェードで「葉だけ」消える

症状: 遠い木の葉（cutout 部分）だけが透明になり、幹・枝だけ残る。

仕組み: cutout 素材の被覆率が低い（例: 葉 26% / 背景 74%）と、ミップレベルが下がるほど
アルファは「葉と透明部の平均」に向かう → impostor の discard 閾値（`alphaClamp`）を割り、
**葉部分だけ丸ごと破棄**される。solid な部分は α=1 なので残る。

対策:

- ベイク元のテクスチャ/頂点カラーの**被覆率を 70% 以上**に設計する（葉を大きく・重ねる・不透明度を上げる）
- `alphaClamp` を下げる（0.4 → 0.25 など）。合成後に α を 1 に戻す前提なら破綻しない
- AAA が alpha-to-coverage や dilate を使うのはまさにこの問題

教訓: **cutout 素材をアトラス化するときは「ミップ平均アルファ > discard閾値」を設計時に保証する。**

#### 5.3 LOD のインスタンス管理ミスで「ゴミ」が原点/画面中央に出る

症状: 謎の木（ゴミ）がワールド中心に1本立つ。

原因: LOD で impostor 用と実ジオメトリ用の**インスタンス書き込みカウンターを共有**していた。
遠い/近いが交互に来ると片方のスロットが未書き込み（ゼロ行列）のまま描画対象に入る。
`InstancedMesh` の instanceMatrix は**ゼロ初期化**（単位行列ではない）で、
ゼロ行列 × impostor の特殊な頂点シェーダ = 退化/NaN 頂点 → GPU によっては
不定な位置にゴミが描かれる。

対策:

- 書き込みカウンターを用途ごとに必ず分離する
- **マウント直後は `mesh.count = 0` で始める**（LOD 初回実行前の未書き込み描画を防止）
- 「書いたスロット数 = count」を厳密に保つ

教訓: `InstancedMesh` の未書き込みスロットは「ゼロ行列の何か」として描かれ得る。
count を動的に変える方式では、描画範囲 [0, count) の全スロットを同一パスで書き切る。

#### 5.4 ColorSpace の三重苦

- RT への書き込み: three は**RT テクスチャの色空間**から出力エンコードを決める
  （`LinearSRGBColorSpace` なら恒等写像 → ベイク値はそのまま保存）
- サンプリング: テクスチャの色空間マーキングで GPU がデコードするか決まる。
  **手動 `texture()` サンプリングではデコードも手動**になる
- 出力: three が sRGB にエンコードする

つまり unlit 表示色を扱うなら「保存=生値 → サンプル後=手動 sRGB デコード →
出力=three がエンコード」の **1 往復に揃える**のが整合ポイント。
どこかで二重エンコード/二重デコードされると色が洗い飛ばされる。
（ライト付き impostor で normalDepth アトラスを焼く場合も同様に往復を設計する）

#### 5.5 「スケール0で潰して隠す」は遠回りに重い

遠いインスタンスをスケール0に潰す方式は、見た目上消えても
**頂点シェーダは縮退三角形に対して全頂点分走る**。数百インスタンス × 数百頂点の
無駄な VS 実行は旧モバイルGPU/iGPU で効いてくる。

対策: **インデックス圧縮** — 近いものだけをインスタンスバッファの先頭に詰め替えて
`mesh.count` を減らす。頂点シェーダ自体が走らなくなる。

（さらにやるなら BatchedMesh の per-instance frustum culling で「距離」に加えて
視錐台外も完全スキップできる。ただしカウンター管理の教訓は同じく当てはまる）

#### 5.6 LOD 切り替えはヒステリシスを入れる

境界距離で「出たり消えたり」するのを防ぐため、
「impostor への切替は D で、戻りは D×0.85」のように**往復で閾値を変える**。
行列の再構築は far セットが変化したときだけにする
（`instanceMatrix.needsUpdate` を毎フレーム立てない）。

### 6. チューニングの指針

| パラメータ | 目安 | 効く場面 |
|---|---|---|
| `spritesPerSide`（視点数） | 8（64視点）〜16 | 視点の滑らかさ。ベイク時間と VRAM が比例 |
| `textureSize` | 512〜1024 | 切り替え直後の鮮明さとテクスチャ帯域のトレードオフ。遠景主体なら 512 でも十分 |
| `alphaClamp` | 0.25〜0.4 | cutout 素材の生存閾値。素材の被覆率とセットで調整 |
| 切り替え距離 | fog があればその中間あたり | fog がある世界では、完全に霞む距離より手前で impostor に渡すのが目立たない |
| バリエーション数 | 数個〜十数個 | ベイク回数・ドローコールが比例。impostor は安いのでバリエーションを増やしやすい |

### 7. パフォーマンスの考え方

- **先にソースジオメトリを軽くする**: 葉を「クラスタカード（cutout 板）」にすると
  高ポリの木より近距離も軽く、ベイク品質も上がる（impostor は焼くだけ）
- impostor 側は 2 tri なので、**ドローコールは本数ではなくバリエーション数に比例**する
- それでも残る無駄: 実ジオメトリ側の視錐台外インスタンス（→ BatchedMesh で解決）
- 計測は `renderer.info.render.calls` / `triangles`（または DevTools の各種ツール）で。
  FPS だけ見て最適化すると外す

### 8. クレジット

- 実装にあたり [agargaro/octahedral-impostor](https://github.com/agargaro/octahedral-impostor)（MIT, © Andrea Gargaro）を
  参考にした。元実装は法線再照明・parallax 対応を持つ完全なもの。本記事の unlit 前提の簡略化は
  「遠景用に色が合えばよい」ユースケースの話
- 手法の元ネタ: Shaderbits の Octahedral Impostors 記事（数式の詳解はこちらが一番よい）、
  および GTA 6 の植生描画をめぐる各種技術解析の議論

---

## パフォーマンス最適化ルール（距離別LOD・プラットフォーム別品質）

### 基本方針
- **手前はリッチ、遠方（見えない・わからない場所）は徹底的に削る**を徹底する。
- 遠景まで等品質で描ききろうとすると、それだけで負荷が嵩む。LOD・インポスター化（前節ノード参照）とあわせ、距離ごとの表示方針を必ず設計する。
- 負荷の見積もりはAIに出させて目安とし、最終判断は実機での体感で行う。**ミドルクラスPCとスマホ/Questの両方で確認**する。

### 土地・オブジェクトのブロック化と距離カリング
- 土地もブロック（チャンク）化し、一定距離以遠は非表示にする。
- ブロックを細かくしすぎると管理負荷が逆に上がるため、目視と負荷計測を含めて粒度を調整する。
- 表示の復元は突然現れる（pop-in）のを避けるため**フェード**で行う。
- 表示復元は対象ごとに距離帯を分割して段階化する。復元順序は以下の通り:
  1. **土地**: 最も遠い距離まで表示
  2. **木などやや大きい物**: 土地の少し手前
  3. **影・草・分かりにくい小さいディテール**: さらに手前

### プラットフォーム別簡易版（スマホ / Quest）
- 視認距離をさらに縮め、表示オブジェクト数も減らす簡易版を用意する。
- テクスチャは半減などに縮小し、ノーマルマップはオフにする選択肢を持つ。
- 品質段階の分割はAIに依頼して分けてもらう。

### 半透明の扱い（カットオフ）
- 究極形として**半透明をやめる**手がある: カットオフ（閾値より下を非表示にする0/1の半透明表示）は取り扱い上不透明になり、負荷が減る。
- 輪郭が多少ガタツクが、「じっくり見ない・テクスチャ抜けは困る」場面では有効。描画順の不具合も回避できる。
- ただし**カットアウトはモバイルGPUではTransparentより重くなるケースがある**ため、実測で判断する。

### 設置面の演出（体感品質を上げる施策）
- 物が置いてある床に影がない、暗くなるはずの部分が暗くない、という状態は非常目立つ。
- 対応は単純な板ポリの影でもよい。動かない物なら接地際に暗さを足す**AO（アンビエントオクルージョン）**を入れるだけでも大きく違う。
