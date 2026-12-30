# Peer Message View（`peer-message-view` / Paseo プラグイン）

セッション間メッセージ送信のツール呼び出し行を、生の入力・結果 JSON ではなく「宛先・本文冒頭・配達結果」として見やすく描き直す Paseo プラグインです。描画のみを変更し、履歴データ自体は変更しません。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **対象エージェント:** Claude Code（`SendMessage`）、Antigravity（`send_message`）
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `peer-message-view` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **メッセージ行の要約表示:** タイムライン上のメッセージ送信行から宛先、本文の先頭行、配達成否を抽出し、専用レイアウトで表示します。

## 関連ドキュメント

要約ロジックの詳細は [peer-message-view パックの README](../../../../plugins/peer-message-view/README.md) を参照してください。
