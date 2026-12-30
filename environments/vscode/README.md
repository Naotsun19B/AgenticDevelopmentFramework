# VS Code environment

ADF が VS Code 向けに提供する拡張機能、プロファイルレイヤー、および VS Code 連携パックの配置場所です。導入対象は `~/.adf/config/deploy.json` の `environments.vscode` で選択し、`deploy/adf_deploy.py apply` で配備します（[デプロイ手順](../../docs/deploy.md)）。

## 拡張機能一覧（`extensions/`）

| 拡張機能 | レイヤー | 概要 |
|---|---|---|
| [ai-usage-status](extensions/ai-usage-status/README.md) | `common` | Claude Code と Codex の利用量（レート制限使用率）をステータスバーに表示します |
| [ai-work-features-panel](extensions/ai-work-features-panel/README.md) | `common` | `.agents/workflow/features`（旧 `.ai-work/Features`）の進捗・判断数・仕様リンク・Q&A を一覧表示します |
| [claude-status-monitor](extensions/claude-status-monitor/README.md) | `common` | Anthropic / Claude Code の公式ステータスとローカル 529 検出をステータスバーに表示します |
| [code-style-diagnostics](extensions/code-style-diagnostics/README.md) | `common` | ファイル保存時・開封時に `code-style` の機械判定を実行し、問題パネルに指摘を表示します |
| [html-integrated-browser](extensions/html-integrated-browser/README.md) | `common` | `.html` / `.htm` ファイルをテキストエディタではなく VS Code 統合ブラウザで開きます |
| [unreal-build-progress](extensions/unreal-build-progress/README.md) | `ue` | 実行中の UE ビルドの進捗バーをステータスバーに表示し、クリックでログを追跡します |
| [unreal-cpp-syntax](extensions/unreal-cpp-syntax/README.md) | `ue` | UE のリフレクションマクロと指定子を C++ 文法に注入してシンタックスハイライトします |
| [unreal-task-bar](extensions/unreal-task-bar/README.md) | `ue` | エディタタイトルバーに UE のビルド・停止・起動・テスト・再生成ボタンを表示します |

## パック（`packs/`）

| パック | 概要 |
|---|---|
| [vscode-toolbox](packs/vscode-toolbox/README.md) | UE プロジェクトの VS Code ワークスペース（タスク・設定・推奨拡張・`.editorconfig`・`.gitignore`）をセットアップするスキルを提供します |

## その他のディレクトリ

- `profiles/`: `common` / `ue` のレイヤーごとに配備する拡張一覧を定義します（設定・キーバインド自体は配布しません）
- `shared/`: 複数拡張で取り込む共有モジュール
- `tests/`: VS Code 拡張・セットアップの検証テスト（[テスト手順](tests/README.md)）
- `tools/`: アイコンフォント生成および配備用スクリプト
