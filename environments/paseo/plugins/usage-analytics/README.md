# Usage Analytics（Paseo プラグイン）

[English](README.en.md)

選択中のホスト上で ADF の `usage-analytics` CLI を実行し、Claude Code・Codex・Antigravity の利用量集計、週次枠の消費予測、および Development Wrapped を Paseo の画面に表示するプラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **導入:** ADF の導入設定（`~/.adf/config/deploy.json`）で `packs` に `usage-analytics`、`environments.paseo.plugins` に `usage-analytics` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **ログ取り込み:** 画面上部の **Import Logs**（全件確認）と **Import New Logs**（差分取り込み）からローカル履歴を取り込みます。ホストごとに 15 分間隔の自動差分取り込みも切り替えられます。
- **利用量集計・フィルター:** 期間、モデル、プロジェクト、表示通貨（USD / JPY / EUR / GBP）で絞り込み、CSV / JSON / PNG などで書き出せます。表示言語は Paseo の言語設定（日本語 / 英語）に追従します。
- **週次枠の消費と上限到達予測:** `provider-status` が収集した週次使用率履歴（`state/usage-analytics/quota-history.json`）をもとに、直近 12 週間の 100% 換算トークン比較と今週の推移を表示します。
- **Development Wrapped:** 年別・期間別のレポート生成、公開用（**Public report**）と個人用の切り替え、オフライン HTML の書き出し、保存済みレポートの一覧・再出力・削除を行えます。
- **プロジェクト公開設定:** **Analytics → Projects & Sharing** から公開レポートに含めるプロジェクト（`share_projects`）を切り替えられます。

## 詳細ドキュメント

設定ファイル（`config/usage-analytics.json`）、CLI コマンド、重み推定や集計仕様の詳細は [Usage Analytics パックの README](../../../../plugins/usage-analytics/README.md) を参照してください。
