---
name: setup-vscode
description: UE プロジェクトの VS Code ワークスペース（tasks / settings / extensions / editorconfig / .gitignore）をセットアップする。新規プロジェクトの初回セットアップと、既存プロジェクトの設定更新の両方に使う。
---

## 何をするか

このワークフローが所有する 4 ファイルを生成し、`.gitignore` を更新する。

| ファイル | 内容 |
|---|---|
| `.vscode/tasks.json` | ビルド / テスト / ログ / 再生成 / Verify の正規導線 |
| `.vscode/settings.json` | Explorer・検索の除外、IntelliSense の負荷調整 |
| `.vscode/extensions.json` | 推奨拡張（最小限）と clangd の除外指定 |
| `.editorconfig` | インデント規約（UE C++ と C# はタブ幅4、Python はスペース）。プロジェクトルートに置く |
| `.gitignore` | `.vscode/` の 3 ファイルだけを追跡し、UBT 生成物を除外するブロックを追記 |

**UnrealBuildTool はこの 4 ファイルを書かない**ため、独自設定を置いても再生成で消えない。
逆に `c_cpp_properties.json` / `compileCommands_*.json` / `<Project>.code-workspace` / `.ignore`
は UBT が生成するので追跡しない。

## 複数プロジェクト（ワークスペースモード）

`project_root` 直下に `.uproject` が無く、配下に UE プロジェクトがある場合（1 リポジトリに複数プロジェクト、
またはリポジトリのルートが `.uproject` より上にある場合）は自動でワークスペースモードになる。

- 配下のプロジェクトは git 管理下なら `git ls-files`（無視対象のコピーは拾わない）、git 外なら深さ 6 までの走査で探す
- 見つけた各プロジェクトにも通常のセットアップを行う（単独で開いても使える）。
  `.agents/unreal-toolbox/ue-project-cache.json` が無ければ作る
- ルートには `.vscode/` の 3 ファイル・`.editorconfig`・`.gitignore` のブロックを書く。
  `settings.json` の `unrealTaskBar.projects` にプロジェクト一覧を書く
- ルートの各タスクは `cwd` が `${command:unrealTaskBar.projectRoot}` になり、**ステータスバーで選択中のプロジェクト**で動く。
  選択は `unreal-task-bar` 拡張が持つので、この拡張が必須（ADF のデプロイで導入する）
- テストのプレフィックスとエンジン選択は選択中のプロジェクトの値を拡張が出す
- **IntelliSense はルートでも効く**。ルートに次の 2 つを生成する（どちらも絶対パスを含むので git 管理外）
  - `.vscode/c_cpp_properties.json` — 各プロジェクトの UBT 生成構成（`Win32` 以外）の `compileCommands` を 1 構成に並べる。
    cpptools はファイルごとに載っている方の引数を使うので、プロジェクトの切り替えは不要
  - `.vscode/UnrealBuildRules.sln` — 各プロジェクトの ModuleRules csproj をまとめ、`dotnet.defaultSolution` をこれに向ける
- 素材は各プロジェクトで UBT が生成したもの。未生成のプロジェクトは対象外になるので、初回は `--generate` を付ける
- **`Source/*.Target.cs` が無いプロジェクトは UBT が生成に失敗する**（ビルドは `Intermediate/Source/` の一時ターゲットで通るが、
  プロジェクトファイル生成はそれを見ない）。補完が要るなら `Source/` に正式なターゲットを置く
- 補完の対象は `--intellisense-projects <名前> ...` で絞れる（例: `--intellisense-projects MyProject`）。
  外したプロジェクトも選択肢とビルドボタンには残る。指定は `settings.json` の `intelliSense` に記録され、次に指定し直すまで保持される
- ルートの「UE: Regenerate Project Files」は、選択中のプロジェクトで `--generate` を実行したあとルートを再セットアップする
- ルートで開くと 2 プロジェクト分を同時に解析するため、cpptools のメモリ・CPU 負荷は単独で開くより大きい
- `--test-prefix` はワークスペースモードでは使えない。そのプロジェクトのフォルダで指定してから、ルートで再実行する
- プロジェクトを追加・移動したらルートで再実行する

## パラメータ

| パラメータ | 説明 | デフォルト |
|---|---|---|
| `project_root` | 対象プロジェクトのルート（`.uproject` が無ければ配下を探すワークスペースモード） | カレントディレクトリ |
| `--generate` | UBT `-VSCode` も実行して IntelliSense 構成を更新する（ワークスペースモードでは各プロジェクトで実行） | 実行しない |
| `--test-prefix` | Automation Test 名のプレフィックス（`UE: Run Automation Tests` の既定値）。単一プロジェクトのみ | 自動検出 |
| `--intellisense-projects` | ワークスペースモードで補完の対象にするプロジェクト名（複数可）。記録され再実行でも保持 | 前回の記録（初出は全部） |

## 手順

### 1. 実行

```bash
{{adf:run vscode-toolbox:scripts/setup_vscode.py}}
```

IntelliSense 構成も併せて更新する場合:

```bash
{{adf:run vscode-toolbox:scripts/setup_vscode.py}} --generate
```

前提として `.agents/unreal-toolbox/ue-project-cache.json` が必要。無ければ先に
`{{adf:skill unreal-toolbox:setup-project-cache}}` を実行する（ワークスペースモードでは各プロジェクトのキャッシュを自動で作る）。
以前の版が旧い場所の `.claude/ue-project-cache.json` に置いたキャッシュしか無いときは、このスクリプトが `setup_cache.py` を呼んで新しい場所へ移す。
生成するタスクは新しい場所を読み、無ければ旧い場所を読む。以前の版が生成したタスク（旧い場所だけを読む）も、旧い場所のキャッシュが残っている間は動く。旧い場所のキャッシュは、タスクを作り直すまで消されない。
ビルドとテストのタスクは unreal-toolbox パックのスクリプトをランチャー経由で呼ぶので、そのパックが導入されていないと、タスクは生成されるが実行時に失敗する。

### 2. 自動検出される値

- **エンジンバージョン** — `.agents/unreal-plugin-release/ue-plugin-cache.json`（無ければ旧い場所の `.claude/ue-plugin-cache.json`）の `engine_versions`、
  無ければ `.uproject` の `EngineAssociation`（数値の場合のみ）。
  GUID（ソースビルド）の場合は「エンジン選択」タスクを生成しない。
- **テストプレフィックス** — `IMPLEMENT_*_AUTOMATION_TEST` / `DEFINE_SPEC` の第2引数から集計する。
  `Source/` を `Plugins/` より優先する。
  **一度決まった値は再実行しても保持される**（`tasks.json` の既存値を読む）。
  サードパーティプラグインのテストが選ばれてしまった場合は `--test-prefix` で上書きする。

### 3. 結果報告

3 行以内で報告する。

- 検出されたエンジンバージョンとテストプレフィックス
- 書き出したファイル
- `--generate` を付けた場合は UBT の成否

## 注意事項

- **再実行は安全**。`.vscode/` の 3 ファイルは毎回上書きされ、`.gitignore` はマーカー間だけが差し替わる。
  `.editorconfig` はこのスクリプトが書いたもの（先頭行がヘッダー）だけを上書きし、プロジェクト既存のものは残す。
- **エンジンのソースツリーのルート**（`Engine/Build/Build.version` がある）では、`Engine/`・`Templates/`・`Samples/`・`FeaturePacks/`
  をプロジェクト探索から外す（エンジン付属の Programs を拾わないため）。EngineAssociation が空のネイティブプロジェクトは、
  キャッシュ作成時に親のエンジンツリーの UBT を使う。
- **git 外の Perforce ワークスペース**（祖先に `.p4ignore` などがある）では `.gitignore` を書かない。
- 手で `tasks.json` や `.editorconfig` を編集すると次回の実行で失われる。恒久的な変更は `setup_vscode.py` 側に入れる。
- 生成に失敗しても（`RulesError` 等）タスク自体は動作する。IntelliSense の精度だけが落ちる。
