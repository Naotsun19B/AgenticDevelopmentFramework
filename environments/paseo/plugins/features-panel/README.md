# Features Panel（`features-panel` / Paseo プラグイン）

ワークスペースの workflow 文書（`.agents/workflow/` / 旧 `.ai-work/` の機能一覧、人の対応待ち項目、作業順）と、`question-assist` の Q&A ログ検索パネルを Paseo に追加するプラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `features-panel` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **Features パネル:** ワークスペースのタブと Explorer（サイドパネル）のどちらにも開けます。ヘッダーボタンはスマートフォン幅（600 未満）では Explorer、それ以外はタブに開きます。機能ごとのタスク・チェック進捗、判断ログ、未決事項・バックログ、作業順を最新状態で一覧表示します。
- **文書の開き先設定:** 項目や文書をクリックしたときの開き先は **Plugin Settings → Features**（`~/.adf/config/features-panel.json`）で選択できます。既定は Paseo のファイルタブ（行指定があれば該当箇所を選択してソース表示、行指定なしはプレビュー表示）、もう 1 つはレンダリング済み文書タブです。
- **Q&A ログ検索パネル:** `question-assist` が記録した Q&A ログを Explorer から検索・閲覧できます（workflow フォルダがないプロジェクトでも利用可能）。`workspace-bootstrap` が作成したワークスペースでは自動で開きます。
- **新規チャット起動:** 項目から直接チャットを開く場合、参照チャットがなければ `new-chat-defaults` の既定モードと Effort を適用します。

## 関連ドキュメント

- workflow の文書構造: [workflow パックの README](../../../../plugins/workflow/README.md)
- Q&A ログの仕様: [question-assist パックの README](../../../../plugins/question-assist/README.md)
