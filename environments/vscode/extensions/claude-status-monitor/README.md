# Claude Status Monitor（`claude-status-monitor` / VS Code 拡張）

Anthropic / Claude Code の公式ステータスページと、Claude Code のフックが報告するローカルの 529（過負荷）シグナルを組み合わせてステータスバーに表示する VS Code 拡張機能です。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `common`
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **公式ステータス監視:** `service-status` の共通コアを使って `status.claude.com` を定期確認し、インシデント発生時は更新間隔を短縮してツールチップに詳細を表示します。
- **ローカル 529 検出:** ループバックポート（既定 `47821`、最初のウィンドウのみバインドし他ウィンドウへ共有）で Claude Code フックからの過負荷報告を受信し、公式ステータスページより早く障害の疑い（Suspected Issue）を表示します。フックの登録・解除はコマンドから行います（自身が追加した項目のみ操作）。

## コマンド・主な設定

- **コマンド:** `Claude Status: Refresh Now`、`Claude Status: Open Status Page`、`Claude Status: Enable Local 529 Detection`、`Claude Status: Disable Local 529 Detection`
- **主な設定:** `claudeStatus.pollInterval`、`claudeStatus.incidentPollInterval`、`claudeStatus.localDetection.enabled`、`claudeStatus.localDetection.port`、`claudeStatus.localDetection.failureTtlMinutes`

## 関連ドキュメント

詳細は [service-status パックの README](../../../../plugins/service-status/README.md) を参照してください。
