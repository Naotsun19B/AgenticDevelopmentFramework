# Plugin Settings（`plugin-settings` / Paseo プラグイン）

ADF が Paseo に追加した各機能の設定を 1 つの設定画面に集約するプラグインです。サイドバー上部の行から開き、左のカテゴリ一覧と右の詳細ペインで各項目を編集できます。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `plugin-settings` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 扱える設定カテゴリ

- **Agents:**
  - **Peer Routing:** 依頼元ハーネス × 分野ごとの第二意見先（`peer` の `opinion` / `opinion-*`）。Paseo で利用可能なプロバイダーを候補に自動追加します。
  - **Delegation:** 作業依頼先（`peer` の `work`）。
  - **Workflow:** スキルごとの使用モデル（`~/.adf/config/workflow-routing.json`）と移譲先（`workflow-*`）。
- **Coordination:**
  - **Session Leases:** `session-coordination` が管理する全リポジトリ・共有資源のリースと稼働セッションを定期更新で一覧表示し、確認付きで手動解放できます。
- **Paseo:**
  - **New Chat**（`~/.adf/config/new-chat-defaults.json`）
  - **Question Assist**（`~/.adf/config/question-assist.json`）
  - **Command Buttons**（`~/.adf/config/command-buttons.json`）
  - **Features**（`~/.adf/config/features-panel.json`）
  - **Folders**（`~/.adf/config/folders.json`）
  - **Provider Status**（`~/.adf/config/provider-status.json`）
  - **TODO**（`~/.adf/config/todo.json`）
  - **Android Downloads**（Android 端末上の保存先フォルダ）

`peer` の設定は `peer.py`、リース操作は `coord.py` をランチャー経由で呼び出し、正本ファイルを直接書き換えずに安全に更新します。
