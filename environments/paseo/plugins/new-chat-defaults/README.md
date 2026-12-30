# New Chat Defaults（`new-chat-defaults` / Paseo プラグイン）

新規チャットの下書きを開いたときに、提供元ごとに選んだモードと思考の強さ（Effort）を初回だけ自動設定する Paseo プラグインです。設定後に手動で変更した値は保持されます。

## 要件と導入

- **Paseo:** 0.18.1 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `new-chat-defaults` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。設定画面を使う場合は `plugin-settings` も導入します。

## 主な機能

- **提供元ごとの既定適用:** **Plugin Settings → New Chat**（`~/.adf/config/new-chat-defaults.json`）で提供元ごとのモードと Effort を設定できます。「Paseo に任せる」を選ぶと変更しません。
- **未設定時の既定値:** Claude Code と Antigravity は `auto`、Codex は `auto-review`、Effort は `high` を適用します（対応するモデルのみ）。
- **他プラグインとの連携:** `workflow-routing` や `command-buttons` が workflow 工程用に開く新規チャットや、`features-panel` が参照チャットなしで開く新規チャットにも同じ既定設定が適用されます。
