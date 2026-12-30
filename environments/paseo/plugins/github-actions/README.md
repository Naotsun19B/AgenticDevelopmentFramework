# GitHub Actions（`github-actions` / Paseo プラグイン）

GitHub CLI（`gh`）を使って Paseo から GitHub Actions のワークフローを手動実行し、直近の実行履歴・ジョブ進捗・ログを確認できるプラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **前提:** デーモンを動かす環境で Git と GitHub CLI が利用でき、`gh auth login` で認証済みであること。`origin` が github.com を指し、直下の `.github/workflows/` にワークフロー YAML があるリポジトリが対象です。
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `github-actions` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。ハーネスへのパック登録は不要です。

## 主な機能

- **ワークフローの手動実行（Run）:** ヘッダーの **GitHub Actions** メニューからワークフローを選び、ブランチ名・タグ名と任意の入力値（JSON）を指定して `workflow_dispatch` を実行します。
- **履歴とログの確認（Logs）:** 直近 30 件の実行からジョブとステップの状態、完了後のログ末尾（最大 32,000 文字）を確認でき、各実行の GitHub ページも開けます。
- **ワークスペース行の進捗表示:** 実行中のワークフローを優先して 1 件表示し、バッジを押すと GitHub ページを開きます（実行中・表示中は約 15 秒、待機中は約 90 秒間隔で更新）。

## 関連ドキュメント

詳細は [github-actions パックの README](../../../../plugins/github-actions/README.md) を参照してください。
