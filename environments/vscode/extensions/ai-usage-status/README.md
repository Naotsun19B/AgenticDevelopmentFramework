# AI Usage Status（`ai-usage-status` / VS Code 拡張）

Claude Code と Codex のレート制限利用量を VS Code のステータスバーに表示する拡張機能です。取得した利用量キャッシュは `~/.adf/state/usage/` に保存し、Claude Code 向けパック `work-status-band` と共有します。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `common`
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。ロゴアイコンフォント（`local:vscode/ai-usage-status/icons/ai-usage.woff`）が未配置の場合は製品名テキストで表示します。

## 主な機能

- **ステータスバー表示:** Claude Code（5 時間枠・7 日枠）と Codex の利用量およびリセット時刻を表示します。リセット時刻の表示形式（`clock` / `relative` / `off`）を選択できます。
- **API 取得とローカルフォールバック:** 各ツールがローカルに保持する OAuth トークンで利用量 API を参照します（全ウィンドウで結果を共有）。`aiUsageStatus.useApi` をオフにすると、Codex はローカルの rollout 記録へフォールバックします。
- **詳細パネル:** ステータスバーのクリックまたはコマンド `AI Usage: Show Details` から、スキル・サブエージェント・プラグイン・MCP サーバー別の内訳を確認できます。

## コマンド・主な設定

- **コマンド:** `AI Usage: Refresh Now`、`AI Usage: Show Details`
- **主な設定:** `aiUsageStatus.refreshSeconds`、`aiUsageStatus.useApi`、`aiUsageStatus.apiIntervalSeconds`、`aiUsageStatus.showClaude`、`aiUsageStatus.showCodex`、`aiUsageStatus.resetTimeStyle`、`aiUsageStatus.attributionRows`、`aiUsageStatus.stalenessMinutes`
