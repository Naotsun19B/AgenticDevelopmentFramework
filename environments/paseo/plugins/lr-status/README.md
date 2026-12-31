# Lightweight Router Status（`lr-status` / Paseo プラグイン）

`lightweight-router` パックのターン終了ガードおよびルーティング判定の直近結果を、チャットの入力欄上のピルに表示する Paseo プラグインです。表示のみを行い、差し戻しや判定自体はハーネス側のフックまたは拡張モジュールが担います。

## 要件と導入

- **Paseo:** 0.23.0 以降
- **対象エージェント:** Claude Code、Codex、Antigravity
- **導入:** `~/.adf/config/deploy.json` の `packs` に `lightweight-router`、`environments.paseo.plugins` に `lr-status` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **判定結果の表示:** セッションごとの状態ファイルを監視し、ターン終了ガードの通過・差し戻しや推奨コマンド書式の検査結果、ルーティング判定を入力欄上のピルに表示します。

## 関連ドキュメント

ガード条件・判定係・設定の詳細は [lightweight-router パックの README](../../../../plugins/lightweight-router/README.md) を参照してください。
