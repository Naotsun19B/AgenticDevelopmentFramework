# Code Style Diagnostics（`code-style-diagnostics` / VS Code 拡張）

ファイルの開封時・保存時に `code-style` パックの機械判定スクリプト（`check_style.py`）を実行し、指摘を VS Code の問題パネル（Problems）に表示する拡張機能です。人が書いたコードもエージェントと同じコードスタイル規約で検査できます。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `common`
- **前提:** `code-style` パックが導入されており、対象プロジェクトに規約キャッシュ（`.agents/code-style/`）が展開されていること。
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **自動検査と問題パネル表示:** 対象拡張子（既定は `.verse`。C++、`.Build.cs` / `.Target.cs`、Python 等も設定で追加可能）のファイルを開いたとき・保存したときにランチャー経由で `check_style.py` を実行し、違反箇所を波線と問題パネルに表示します。
- **手動チェックとログ表示:** コマンドから開いているファイルの即時検査や実行ログの確認を行えます。

## コマンド・主な設定

- **コマンド:** `Code Style: Check Current File`、`Code Style: Show Log`
- **主な設定:** `codeStyleDiagnostics.suffixes`、`codeStyleDiagnostics.pythonPath`、`codeStyleDiagnostics.checkerPath`、`codeStyleDiagnostics.checkOnOpen`

## 関連ドキュメント

規約の展開・判定仕様は [code-style パックの README](../../../../plugins/code-style/README.md) を参照してください。
