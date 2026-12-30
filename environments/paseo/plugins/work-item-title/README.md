# Work Item Title（`work-item-title` / Paseo プラグイン）

`/workflow:<スキル>`（Codex では `$workflow:<スキル>`、Antigravity では `/workflow-<スキル>`）の引数に含まれる作業番号（`B-###` / `D-###` や既存機能名）を、Paseo 上のエージェント名へ自動設定するサーバー側プラグインです。

## 要件と導入

- **Paseo:** 0.18.1 以降
- **対象エージェント:** 全プロバイダー対応
- **導入:** `~/.adf/config/deploy.json` の `packs` に `workflow`、`environments.paseo.plugins` に `work-item-title` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **エージェント名の自動設定:** メッセージ先頭の workflow スキル呼び出しを検知し、`workflow` パックの `work_item_title.py` をランチャー経由で実行して題名を決定します。
- **手動名の保護:** 利用者が手動で付けたエージェント名を過去のメッセージから上書きすることはありません。Paseo 既定の名前をそのまま使いたい場合は本プラグインを無効化してください。

## 関連ドキュメント

作業番号とワークフローの詳細は [workflow パックの README](../../../../plugins/workflow/README.md) を参照してください。
