# Workflow Routing（`workflow-routing` / Paseo プラグイン）

`workflow` パックの各スキルを、**Plugin Settings → Workflow** で設定したモデル・提供元で実行できるようにする Paseo プラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `workflow-routing` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。設定画面を使う場合は `plugin-settings` も導入します。

## 主な機能

- **送信前のモデル自動切替:** 入力欄が `/workflow:<スキル>`（`$workflow:` / `/workflow-` も可）で始まり、そのスキルに同一提供元の別モデルが設定されている場合、送信前にモデルを切り替えて入力欄下に行き先（`Workflow: implement → <モデル>`）を表示します。同じ文面につき 1 回のみ切り替え、手動変更したモデルは上書きしません。
- **別提供元への引き継ぎ:** 新規チャット入力欄では提供元も自動で切り替えます。実行中チャットで別の提供元が設定されている場合は **Run in new \<提供者\> chat** ボタンを表示し、クリックすると同じワークスペースにその提供元・モデルで新規チャットを開いてスキルを渡します（記法を変換し、モードは `new-chat-defaults` の既定を適用）。
- **設定の自動反映:** `~/.adf/config/workflow-routing.json` をデーモンが 2 秒ごとに監視し、変更を自動で反映します。
