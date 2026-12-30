# Unreal Tasks（`unreal-tasks` / Paseo プラグイン）

Unreal Engine プロジェクト（入れ子構成や Git worktree を含む）を検出し、ビルドや AutomationTest の進捗・結果を実行元ワークスペースに表示するとともに、ビルド・エディタ起動・テスト・停止メニューを提供する Paseo プラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **対象環境:** Windows 上の Unreal Engine プロジェクト
- **導入:** `~/.adf/config/deploy.json` の `packs` に `unreal-toolbox`、`environments.paseo.plugins` に `unreal-tasks` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **進捗と結果の表示:** `unreal-toolbox` が出力するビルド状態（`core/build-status.js`）を読み取り、ビルドと AutomationTest の進捗・結果を実行元ワークスペースに複数行で表示します。
- **ログタブ**　ワークスペース名の下にある進捗・結果の行を押すと、その実行のタブが開きます。同じ行を押すと開いているタブに戻ります。ログの末尾から上にスクロールすると自動追従が止まり、末尾に戻ると再開します。通常ビルドは最新の最大 60 行、監視対象のコマンドは記録された範囲を表示します。
- **タスク実行メニュー**　Unreal Engine メニューからビルド、エディタ起動、AutomationTest 実行、クリーン、タスクの停止を操作できます。進捗率やテスト件数が変わってもメニューは更新しません。
- **完了通知:** メニュー・VS Code タスク・`build.py --notify` など通知を要求したビルドの完了時に通知を送ります（エージェントによる通常ビルドでは通知しません）。

## 関連ドキュメント

ビルドスクリプトやキャッシュ設定の詳細は [unreal-toolbox パックの README](../../../../plugins/unreal-toolbox/README.md) を参照してください。
