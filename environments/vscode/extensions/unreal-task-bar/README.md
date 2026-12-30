# Unreal Task Bar（`unreal-task-bar` / VS Code 拡張）

Unreal Engine ワークスペースのエディタタイトルバーに、ビルド・ビルド停止・ビルド＆起動・エディタ起動・AutomationTest 実行・プロジェクトファイル再生成のボタンを表示する VS Code 拡張機能です。複数プロジェクトを含むワークスペースでのプロジェクト切り替えにも対応します。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `ue`
- **前提:** プロジェクトの `.vscode/tasks.json`（`vscode-toolbox` の `setup-vscode` で生成）および `unreal-toolbox` パック
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **タイトルバー操作ボタン:** UE ワークスペースを開いている間、エディタタイトルバーにビルド（実行中は停止ボタンに切替）、ビルド＆エディタ起動、エディタ起動、AutomationTest、プロジェクトファイル再生成のボタンを表示します。
- **複数プロジェクトの選択:** `unrealTaskBar.projects` が設定されたワークスペースではステータスバーから対象プロジェクトを切り替えられ、各タスクが選択中のプロジェクトルートで実行されます。
- **安全なビルド停止:** 停止ボタンは `unreal-toolbox` の `stop_build.py` をランチャー経由で実行します。

## 主なコマンド

- `UE: Select Project`
- `UE: Build Editor` / `UE: Stop Build`
- `UE: Build and Launch Editor` / `UE: Launch Editor`
- `UE: Run Automation Tests`
- `UE: Regenerate Project Files (VS Code)`
- `UE: Verify (Build, Tests, Git)`
- `UE: Show Log (tail)` / `UE: Show Task Bar Diagnostics`

## 関連ドキュメント

- ワークスペースのセットアップ: [vscode-toolbox の README](../../packs/vscode-toolbox/README.md)
- ビルド・テストの実行基盤: [unreal-toolbox パックの README](../../../../plugins/unreal-toolbox/README.md)
