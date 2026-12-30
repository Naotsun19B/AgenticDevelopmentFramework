# Workspace Bootstrap（`workspace-bootstrap` / Paseo プラグイン）

Paseo に新しく追加されたプロジェクトに対して、チャットを開始しなくてもサイドバーに表示されるようそのフォルダのワークスペースを自動作成し、Folders と Q&A パネルを自動で開く印を付与するプラグインです。

## 要件と導入

- **Paseo:** 0.18.1 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `workspace-bootstrap` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。自動オープン連携には `multi-root` と `features-panel` も導入します。

## 主な機能

- **ワークスペース自動作成:** 新規追加されたプロジェクトのうち、まだワークスペースがなく過去に処理していないものだけを対象にワークスペースを作成します。既存ワークスペースには影響しません。
- **パネル自動オープン連携:** 作成したワークスペースのメタデータに `open-on-create` の印を付与します。`features-panel` が Q&A パネルを先に開き、続いて `multi-root` が Folders パネルを前面に開きます（作成から 10 分を超えた印は開かずに破棄されます）。
