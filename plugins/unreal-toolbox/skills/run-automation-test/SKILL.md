---
name: run-automation-test
description: UEプロジェクトのAutomationTestを実行し、結果を報告する
---

## Paseo での実行状況

通常のスクリプトは実行元を自動で記録する。worktree や一時環境でも `PASEO_WORKSPACE_ID` と `PASEO_AGENT_CWD` を引き継ぐ。直接コマンドが必要な場合は対象の作業ディレクトリから `{{adf:run unreal-toolbox:scripts/task_watch.py}} test` の後に実行ファイルと引数を続ける。通常のスクリプトを二重に包まない。

## パラメータ

| パラメータ | 説明 | デフォルト |
|-----------|------|-----------|
| `engine_version` | 使用するエンジンバージョン（例: `5.4`, `5.5`）。複数指定可。省略時はキャッシュのバージョン | キャッシュ値 |
| `tests` | テスト名パターン（`+` または `,` 区切り。前方一致）。例: `MyProject.Tests.Foo` | なし |
| `filter` | テストフィルタ（`Smoke` / `Stress` / `Engine` / `Editor` / `Product` / `Perf` / `Negative`） | なし |
| `all` | 全テスト実行 | false |
| `null_rhi` | `-NullRHI`（ヘッドレス。非グラフィックテスト向け） | false |
| `extra_args` | `UnrealEditor-Cmd` のコマンド行の末尾へそのまま足す起動引数（繰り返し可）。`--extra-arg=<引数>` の形で渡す。`-` で始まる値は `=` 連結が必須 | なし |

`tests` / `filter` / `all` のうちいずれか1つを指定する。複数指定時はエラー。

## 手順

### 1. テスト範囲の判定

ユーザーの指示から実行範囲を判定する:

| 指示例 | 指定方法 |
|-------|---------|
| 「全テストを実行」「all test」 | `--all` |
| 「Smokeテストを実行」 | `--filter Smoke` |
| 「MyProject.Tests.Foo を実行」 | `--test MyProject.Tests.Foo` |
| 「Foo と Bar のテストを実行」 | `--test Foo --test Bar` または `--test Foo,Bar` |

範囲が不明な場合はユーザーに確認する。**勝手に `--all` で実行しない**（全テストは時間がかかるため）。

### 2. コマンドの組み立て

基本コマンド:
```bash
{{adf:run unreal-toolbox:scripts/automation_test.py}} [OPTIONS] > Saved/UnrealToolbox/automation-test.log 2>&1
```

出力は固定名のログファイル `Saved/UnrealToolbox/automation-test.log` へリダイレクトする（テスト出力で context が圧迫されるため）。
ファイル名に `$(date ...)` などの実行時展開を入れない・`tee` を使わない（権限の確認が静的に検証できないコマンドになり、承認で止まることがある）。
`Saved/UnrealToolbox/` が無ければ、先に `mkdir -p Saved/UnrealToolbox` を別コマンドで実行する。
複数エンジンバージョンではバージョンごとに固定名を分ける（例: `automation-test-5.5.log`）。終了コードはツールの結果から読む。

`[OPTIONS]` 例:

```bash
# 特定テスト
--test MyProject.Tests.Foo

# 複数テスト
--test MyProject.Tests.Foo --test MyProject.Tests.Bar

# フィルタ
--filter Smoke

# 全テスト
--all

# エンジンバージョン指定 + 非グラフィック
--engine-version 5.5 --filter Smoke --null-rhi

# 追加の起動引数（コマンド行の末尾へ順に足される）
--test MyProject.Tests.Foo --extra-arg=-my-flag --extra-arg=-Other=1
```

`automation_test.py` が `.agents/unreal-toolbox/ue-project-cache.json` を自動で読み込み（なければ `setup_cache.py` で生成）、
`UnrealEditor-Cmd.exe`（または `UE4Editor-Cmd.exe`）を直接呼び出す。
レポートは `<project>/Saved/Automation/Report-<timestamp>/index.json` に出力される。

### 3. 結果報告

スクリプトの末尾に集計が出力される（`Total / Passed / Failed / Skipped`）。
ログファイルの末尾30〜80行を Read で確認して、以下の形式で報告:

**成功時（EXIT_CODE=0）:**
```
## テスト結果: 成功
**プロジェクト**: {プロジェクト名}
**エンジンバージョン**: {使用バージョン（指定時のみ）}
**Total / Passed**: {total} / {passed}
**レポート**: {report_dir}/index.json
```

**失敗時（EXIT_CODE=1）:**
```
## テスト結果: 失敗
**Total / Passed / Failed**: {total} / {passed} / {failed}

### 失敗したテスト
- {テスト名1}
  - {エラーメッセージ要約}
- {テスト名2}
  - ...

**レポート**: {report_dir}/index.json
```

**タイムアウト（EXIT_CODE=124）:**
```
## テスト結果: タイムアウト
```

複数エンジンバージョン指定時はバージョンごとに繰り返し、まとめて表で報告する。

## 注意事項

- 全テスト実行（`--all`）は時間がかかる。明示的に指示された場合のみ使う
- レポートの `index.json` は UTF-8 BOM 付きのことがあるためスクリプト側で処理済み
- 指定エンジンバージョンが未インストールの場合はスクリプトがエラー終了する
- 失敗テストの自動修正は **行わない**（テストの修正は実装方針の判断が必要なため）。失敗内容を報告し、ユーザーの判断を仰ぐ
