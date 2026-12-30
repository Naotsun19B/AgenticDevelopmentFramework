# Unreal Build Progress（`unreal-build-progress` / VS Code 拡張）

`unreal-toolbox` が出力するビルド状態ファイルを監視し、実行中の Unreal Engine ビルドを VS Code のステータスバーに進捗バー表示する拡張機能です。クリックするとビルドログの末尾を追跡できます。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `ue`
- **前提:** `unreal-toolbox` パックによるビルド状態ファイル（`core/build-status.js` で読み取り）
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **進捗バー表示:** ビルドの進捗率・経過・待機状態（他ビルドによるエンジンリース待ち）・停止／異常終了をステータスバーに表示します。オプションで通知トーストのプログレスバー表示も有効化できます。
- **ログ追跡:** ステータスバーのクリックまたはコマンドからビルドログの末尾表示・ログファイルオープンを行えます。

## コマンド・主な設定

- **コマンド:** `UE Build: Show Log`、`UE Build: Open Log File`、`UE Build: Refresh Now`
- **主な設定:** `unrealBuildProgress.pollSeconds`、`unrealBuildProgress.barWidth`、`unrealBuildProgress.alignment`、`unrealBuildProgress.showTarget`、`unrealBuildProgress.showNotification`、`unrealBuildProgress.keepResultSeconds`、`unrealBuildProgress.staleAfterMinutes`、`unrealBuildProgress.stalledAfterMinutes`

## 関連ドキュメント

ビルドスクリプトの詳細は [unreal-toolbox パックの README](../../../../plugins/unreal-toolbox/README.md) を参照してください。
