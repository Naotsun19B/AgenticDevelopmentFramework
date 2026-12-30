# MCP Status（`mcp-status` / Paseo プラグイン）

選択中のチャットが読み込む MCP サーバーの一覧と接続状態を入力欄上のピルから確認し、有効・無効の切り替えや再接続・監視下サーバーの再起動を行える Paseo プラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **対象エージェント:** Claude Code、Codex、Antigravity（各ハーネスの設定からサーバー一覧を読み取ります）
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `mcp-status` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **MCP ピルとポップオーバー:** 各エージェントの入力欄上に MCP ピルを追加し、ポップオーバーで設定済みサーバー、公開ツール名、接続可否（`initialize` / HTTP / SSE の確認結果）を表示します。
- **個別チェックと有効化切替:** サーバー単位で接続確認や有効・無効の切り替えを行えます。
- **再接続と再起動:** セッションのリロードによる再接続や、`mcp-supervisor` 配下の stdio MCP サーバーの再起動に対応します。

## 関連ドキュメント

- 接続確認ロジックの詳細: [mcp-status パックの README](../../../../plugins/mcp-status/README.md)
- stdio サーバーの再起動: [mcp-supervisor パックの README](../../../../plugins/mcp-supervisor/README.md)
