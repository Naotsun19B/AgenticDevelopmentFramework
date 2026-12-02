---
name: plantuml-verify
description: PlantUMLコード（または .puml 等のファイル）の構文エラーを検出し、レンダリング結果のURLを返す。PlantUML図の検証・エラー確認・表示確認を求められたときに使う。
---

# PlantUML 検証スキル

PlantUMLコードの構文エラーを検出し、レンダリング結果のURLを提供する。

## 入力の判定

{{adf:arguments}} を確認する：
- **ファイルパス**（`.puml`, `.pu`, `.plantuml`, `.txt` 等の拡張子、またはスラッシュ・バックスラッシュを含む）→ そのファイルを読み込む
- **PlantUMLコードのテキスト**（`@startuml` 等を含む）→ そのまま使用
- **引数なし** → ユーザーにコードまたはファイルパスの提供を求める

## 実行手順

### 1. コードの取得

ファイルパスが渡された場合は、そのファイルを読み込む。

### 2. レンダリングURLの生成

**方法A: plantuml MCP サーバーが利用可能な場合**（推奨）

plantuml MCP サーバーの `generate_plantuml_diagram` ツールを呼び出す：
- `content`: PlantUMLコード全体
- `format`: `"svg"`（エラーテキストの検出がしやすい）

ツールがない場合は方法Bへ。

**方法B: フォールバック（同梱スクリプトでエンコード）**

このスキルのディレクトリ（この `SKILL.md` が置かれているフォルダ）にある `scripts/encode_plantuml.js` を Node.js で実行してURLを生成する。

```bash
# PlantUMLコードがファイルにある場合
node "<このスキルのディレクトリ>/scripts/encode_plantuml.js" "<.pumlファイルのパス>"

# PlantUMLコードがテキストで渡された場合（標準入力から渡す）
node "<このスキルのディレクトリ>/scripts/encode_plantuml.js" - << 'PLANTUML_SOURCE'
@startuml
...
@enduml
PLANTUML_SOURCE
```

出力は `SVG: <URL>` と `PNG: <URL>` の2行。

### 3. エラーの検出

生成されたSVG URLの内容を取得し、レスポンス内容を確認する。

取得したSVGコンテンツを確認し、以下のキーワードを探す：
- `Syntax Error` — 構文エラー
- `Error` — 一般的なエラー
- `cannot parse` — パース失敗
- `unknown` — 不明な要素
- `<text` タグ内のエラーメッセージ

SVGに `<svg` タグが正常に含まれており、エラーキーワードがなければ **成功**。

### 4. 結果の報告

以下の形式で報告する：

```
【PlantUML検証結果】

ステータス: ✓ 成功 / ✗ エラー検出

SVG URL: https://www.plantuml.com/plantuml/svg/...
PNG URL: https://www.plantuml.com/plantuml/png/...

（エラーがある場合）
エラー内容:
  - <検出したエラーメッセージ>
  - 該当箇所: <コードのどの部分か>

（成功の場合）
レンダリング確認: ブラウザでURLを開くと図が表示されます。
```

## 注意事項

- plantuml MCP サーバーが未設定の場合、同梱スクリプトによるフォールバックを使用する
- plantuml MCP サーバーを使う場合は、`npx plantuml-mcp-server`（環境変数 `PLANTUML_SERVER_URL=https://www.plantuml.com/plantuml`）を、利用しているハーネスの MCP 設定に登録する
- PlantUMLサーバーへのネットワークアクセスが必要（`https://www.plantuml.com`）
- ローカルのプライベートな図を検証する場合は、ローカルPlantUMLサーバーの使用を検討すること
