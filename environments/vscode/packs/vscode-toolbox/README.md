# vscode-toolbox（VS Code 連携パック）

Unreal Engine プロジェクトを VS Code で快適に開発するためのワークスペース設定一式を生成・更新する ADF パックです。Claude Code・Codex・Antigravity の各ハーネス向けにスキル `setup-vscode` を提供します。

## 導入

`~/.adf/config/deploy.json` の `packs` に `vscode-toolbox` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。生成されるビルド・テストタスクは `unreal-toolbox` のスクリプトをランチャー経由で呼び出すため、`unreal-toolbox` パックの併用を前提としています。複数プロジェクトの切り替えには VS Code 拡張 [unreal-task-bar](../../extensions/unreal-task-bar/README.md) を使用します。

## 提供するスキル

### `setup-vscode`

`scripts/setup_vscode.py` を実行し、対象プロジェクト（または複数 UE プロジェクトを束ねるワークスペースルート）に次のファイルを生成・更新します。

| ファイル | 内容 |
|---|---|
| `.vscode/tasks.json` | ビルド、テスト、ログ確認、プロジェクト再生成、Verify の標準タスク |
| `.vscode/settings.json` | Explorer・検索の除外設定、IntelliSense の負荷調整（ワークスペースモードでは `unrealTaskBar.projects` も設定） |
| `.vscode/extensions.json` | 推奨拡張と clangd の除外指定 |
| `.editorconfig` | UE C++・C#・Python 向けのインデント規約（既存独自ファイルは上書きしません） |
| `.gitignore` | `.vscode/` の追跡対象 3 ファイル以外および UBT 生成物を除外するマーカー付きブロックを追記 |

- **ワークスペースモード:** ルート直下に `.uproject` がなく配下に UE プロジェクトがある場合は自動でワークスペースモードになり、各プロジェクトのセットアップに加えてルート用の `c_cpp_properties.json` と `UnrealBuildRules.sln` も生成します（`--generate` で UBT `-VSCode` を同時実行可能）。
- **安全な再実行:** 再実行してもユーザー独自の `.gitignore` 記述やテストプレフィックス設定は保持されます。詳細は [skills/setup-vscode/SKILL.md](skills/setup-vscode/SKILL.md) を参照してください。
