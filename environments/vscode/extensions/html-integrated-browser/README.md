# HTML in Integrated Browser（`html-integrated-browser` / VS Code 拡張）

`.html` および `.htm` ファイルを、テキストエディタではなく VS Code の統合ブラウザで既定表示するためのカスタムエディタ拡張機能です。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `common`
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **統合ブラウザでの既定オープン:** `*.html` / `*.htm` に対してカスタムエディタ `Integrated Browser`（`Naotsun.htmlIntegratedBrowser`）を既定優先度で登録します。テキストとして編集したい場合は VS Code の「アプリケーションから開く（Reopen Editor With...）」からテキストエディタを選択できます。
