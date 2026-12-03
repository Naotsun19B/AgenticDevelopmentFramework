---
name: build
description: >
  プロジェクト設定（.agents/unreal-plugin-release/ue-plugin-cache.json）に登録された全エンジンバージョンで
  RunUAT BuildPlugin を実行し、成功したパッケージの DLL import 表を検査して、各バージョンの成否を報告する。
  ビルドエラーの自動修正は行わない（修正ループが必要な場合は release スキルを使用）。
---

## パラメータ

| パラメータ | 説明 | デフォルト |
|-----------|------|-----------|
| `engine_versions` | ビルド対象のエンジンバージョン（カンマ区切り、例: `5.4,5.5`） | キャッシュの `engine_versions` 全件 |

## 手順

### 1. プロジェクトキャッシュ確認

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} load
```

`error: cache not found` なら `{{adf:skill unreal-plugin-release:setup}}` の実行を【次の推奨コマンド】の書式で案内して終了する。
ユーザーから `engine_versions` 指定があれば優先、なければキャッシュの `engine_versions` を使う。

### 1.5. エンジンバージョン更新チェック（必須）

ユーザーから明示的に `engine_versions` 指定がない場合のみ実行する（指定がある場合はスキップ）。

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} check-engine-versions
```

返却 JSON の `needs_update` が `true` の場合、インストール済みエンジンの最大バージョンがキャッシュの最大バージョンを上回っている。`missing_versions` に列挙された新バージョンをユーザーに提示し、{{adf:ask}} で以下を確認する。

- 質問: `インストール済みの新しい UE バージョン (<missing_versions>) が見つかりました。キャッシュに追加してビルド対象に含めますか？`
- 選択肢:
  - `追加する (Recommended)` → 下記コマンドでキャッシュ更新後、Step 1 を再 load して新しい `engine_versions` を取得
  - `このまま進める` → 既存の `engine_versions` のみでビルド

「追加する」を選んだ場合のみ:

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} add-engine-versions --versions <missing_versions カンマ区切り>
```

`needs_update` が `false` ならこのステップ全体をスキップ。

### 2. 各バージョンで順次ビルド実行

バージョンごとに個別のログファイルを使う。

```bash
{{adf:run unreal-plugin-release:scripts/build_plugin.py}} \
  --engine-version <VERSION>
```

エディタを除いてゲーム向けターゲットだけを確かめたいとき（ランタイムのモジュールの include の漏れを、エディタの定義なしで見るなど）は、`--no-host-platform` を足す。
プロジェクト設定（`.agents/unreal-plugin-release/ue-plugin-cache.json`）は書き換えず、その回だけ `-NoHostPlatform` で RunUAT を呼ぶ。

- 出力先は `PrebuiltPlugins/<EngineVersion>-NoHostPlatform/` になり、zip-up が読む `PrebuiltPlugins/<EngineVersion>/`（前回のエディタ込みのパッケージ）は上書きしない
- import 表の検査は `[OptionalImports] SKIPPED: built without the host platform ... NOT checked` と出して飛ばす。ゲーム向けターゲットはモジュールを静的にリンクし、読める dll が無いため。**報告では「import 検査: エディタ無しのビルドのためスキップ」と書き、「通過」と書かない**
- キャッシュの `no_host_platform: true` で常にエディタを除いているプロジェクトでは、出力先は変わらない（検査のスキップは同じ）

**タイムスタンプ付きのログファイルを作らないこと。** `"...$(date ...)"` は実行時にパスが
決まるため権限の確認が検証できず、実行のたびに承認が求められて作業が止まることがある。
出力はそのまま標準出力へ流してよい。

スクリプトは内部で PowerShell 経由で RunUAT.bat を呼び出す（スペース込みパスを正しく扱うため）。
RunUAT が失敗したときは、その終了コードがそのまま伝播される。

#### 2a. import 表の検査（ブロッキング。build_plugin.py が自動で実行する）

BuildPlugin が成功すると、`build_plugin.py` は続けて `scripts/check_optional_imports.py` をパッケージ出力に対して実行する。
**この検査が通らなければ、そのバージョンのビルドは失敗として扱う**（BuildPlugin 自体が成功していても）。

検査の内容:

- `.uplugin` のモジュールを `LoadingPhase: None`（遅延）とそれ以外（常時読み込み）に分け、各モジュールの DLL（`Binaries/Win64/*.modules` から解決）の import 表を読む
- 常時読み込みのモジュールが「無効になり得る」プラグイン（`.uplugin` の `Plugins` に `Optional` 無しの `Enabled: true` で宣言されていないもの。`EnabledByDefault` のエンジンプラグインも含む）や、自身の遅延モジュールを import していたら違反
- 遅延モジュールは、要求表（`requirements`）の `RequiredPlugins`（`DependsOnModules` 先を含む）に無いプラグインを import していたら違反
- 所属を引けない import があれば判定不能（fail-closed）。走査 DLL 数 0 も判定不能
- 遅延モジュールが無いプラグインでも、常時読み込みのモジュールについての検査は行う（出力に `NOTE no deferred modules` が出る）

設定（`.agents/unreal-plugin-release/ue-plugin-cache.json` の `build_options.optional_import_check`。省略時は有効・要求表なし）:

```json
"build_options": {
  "optional_import_check": {
    "enabled": true,
    "requirements": "Plugins/<Name>/Source/.../IntegrationTable.cpp",
    "extra_requirements": ["Tools/.../ExtraRequirements.json"]
  }
}
```

- `requirements` は、遅延モジュールがあるプラグインでだけ必要。プロジェクトルート相対のパスで、JSON（`{"Modules": {"<Module>": {"RequiredPlugins": [...], "DependsOnModules": [...]}}}`）か、1 行 1 エントリの C++ 初期化子テーブル（先頭 3 フィールドがモジュール名・必要プラグイン・依存モジュール）を受け付ける。詳細は `check_optional_imports.py` の docstring
- `extra_requirements`（省略可）は、`requirements` の表とは別に行を足すファイルの一覧（`--extra-requirements` に渡る）。形式は `requirements` と同じ。表のローダーに読み込ませたくない遅延モジュールの行を、表の外で宣言するために使う。同じモジュールが 2 つのファイルにあるとエラー、ファイルが無い・読めない・行が 0 件なら判定不能
- **決まった場所の追加 requirements は、指定しなくても読まれる**: `<プロジェクトルート>/Config/UnrealPluginRelease/ExtraImportRequirements.json`。リポジトリに入れる正本で、`.agents/unreal-plugin-release/` のキャッシュ（git 管理外）に頼らないので、別の作業ツリーや別の機械でも同じ判定になる。プラグインの外なので BuildPlugin のパッケージには入らない。あれば `Auto-loaded extra requirements: <パス>` と出力され、無ければ何も変わらない。`extra_requirements` で同じファイルを明示しても二重読みにはならない（実パスで除く）。形式は `extra_requirements` と同じ
- `enabled: false` にすると検査をスキップする。その場合も `[OptionalImports] SKIPPED ... NOT checked` と出力されるので、**報告では「検査済み」と書かず「import 検査: 無効化によりスキップ」と明記する**

`build_plugin.py` の終了コード:

| 終了コード | 意味 |
|---|---|
| 0 | BuildPlugin 成功、かつ import 検査が通過（または明示的に無効化） |
| 70 | BuildPlugin 成功、import 検査で違反あり（`[OptionalImports] VIOLATION` 行を報告する） |
| 71 | BuildPlugin 成功、import 検査が判定不能（`UNATTRIBUTED` / `PROBLEM` / `ERROR` 行を報告する） |
| その他 | RunUAT の終了コード（BuildPlugin 自体の失敗） |

70 / 71 は RunUAT の終了コード（`ExitCode` 列挙）と重ならない値にしてある。

検査だけを単独で回し直すとき（ビルドはやり直さない）:

```bash
{{adf:run unreal-plugin-release:scripts/check_optional_imports.py}} \
  --plugin-root "<パッケージ出力ディレクトリ>" --engine-version <VERSION> \
  --project-root . [--requirements "<requirements のパス>"] \
  [--extra-requirements "<追加の requirements のパス>" ...]
# 決まった場所の追加 requirements は --project-root から自動で読まれる
```

`--requirements` を省くと、作業ディレクトリの `.agents/unreal-plugin-release/ue-plugin-cache.json`（無ければ旧い場所の `.claude/ue-plugin-cache.json`）の `build_options.optional_import_check.requirements` が使われ、`Requirements (from ...)` の行に出る（ビルドが渡す表と同じ）。プロジェクトルートから実行すれば指定は要らない。

### 3. 結果報告

バージョンごとに以下を 1 行で報告する。import 検査の結果（走査 DLL 数・違反数）も併記する。

```
- UE5.4: Succeeded (import check: PASS, scanned 12 DLLs)
- UE5.5: Failed → <エラー要約 1〜2 行>
- UE5.6: Failed (import check) → UAIPFoo -> UnrealEditor-Niagara.dll (Niagara): always-loaded module imports a plugin that may be disabled
```

失敗したバージョンがあれば、ログから ERROR / error: 行を抽出して報告する。

```bash
grep -E "ERROR|error:|fatal error" "$LOG_FILE" | head -20
```

import 検査で失敗したとき（終了コード 70 / 71）は、代わりに検査の行を抽出する。

```bash
grep -E "^\[OptionalImports\] (Scanned|VIOLATION|UNATTRIBUTED|PROBLEM|ERROR|SKIPPED|Result|BUILD FAILED)" "$LOG_FILE"
```

### 4. 補足

- ビルド出力は `<work_directory>/<FriendlyName>/PrebuiltPlugins/<EngineVersion>/` に展開される（`--no-host-platform` の回は `<EngineVersion>-NoHostPlatform/`）
- StrictIncludes は UE5.3 では自動的に無効化される（UE5.3 のエンジンコード側にインクルードエラーがあるため）
- ビルド失敗時のコード修正は行わない。修正ループが必要な場合は `{{adf:skill unreal-plugin-release:release}}` を使う
- import 検査の失敗（70 / 71）は、BuildPlugin の成果物を消さずに残す。検査だけを直して再実行できる（上の単独実行コマンド）

## 注意事項

- 全バージョンを並列実行はしない（複数 UAT プロセスが Engine の Intermediate を取り合うため）
- `--engine-version` に未インストールのバージョンを渡すとスクリプトがエラーで終了する
