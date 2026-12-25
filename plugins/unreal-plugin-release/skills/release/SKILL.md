---
name: release
description: >
  build → zip-up → upload を一気通貫で実行する。全エンジンバージョンで build が成功するまで
  コード修正ループを回し、全成功してから zip-up と upload に進む。OneDrive 未認証なら upload は自動スキップする。
---

## 前提

- `{{adf:skill unreal-plugin-release:init}}` 実行済み（グローバル設定）
- `{{adf:skill unreal-plugin-release:setup}}` 実行済み（プロジェクト設定）
- OneDrive 連携を使う場合は `{{adf:skill unreal-plugin-release:auth-onedrive}}` 実行済み

## フロー全体像

```
0. Clang 事前ゲート（build_options.clang_pregate が off 以外のときのみ）
   └─ 最新（または全）バージョンを Clang でビルド → 失敗なら修正ループ → 成功
1. ビルドフェーズ（全バージョン × 修正ループ最大3回、MSVC）
   ├─ build 5.4 → 失敗なら修正 → 再 build → ... → 成功
   ├─ build 5.5 → 同上
   └─ build 5.6 → 同上
2. zip-up フェーズ（全バージョン）
3. upload フェーズ（OneDrive 認証ありの場合のみ）
4. 最終レポート
```

## 手順

### 0. uplugin Version 更新確認（必須）

ビルドフェーズに入る前に、`.uplugin` の `Version` / `VersionName` を更新済みかユーザーに確認する。

1. プロジェクト直下の `Plugins/*/<PluginName>.uplugin` を `Read` し、現在の `Version` と `VersionName` をユーザーに提示する
2. {{adf:ask}} で「この Version / VersionName のままリリースして良いか」を確認する
   - 「はい / そのままで OK」→ そのまま次のステップへ
   - 「いいえ / 更新が必要」→ 期待値（新しい `Version` / `VersionName`）をユーザーに聞き、`Edit` で uplugin を更新してから次のステップへ
3. 更新が必要な場合、`Version`（整数）と `VersionName`（表示用文字列）の両方を確認すること

このステップは **release スキル単独実行・他スキルからの委譲を問わず必ず最初に行う**。スキップしてはいけない。

### 1. 事前チェック

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} load
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} status
```

それぞれの結果から、ビルド対象バージョン一覧と OneDrive 認証可否を確定させる。

#### 1a. エンジンバージョン更新チェック（必須）

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} check-engine-versions
```

返却 JSON の `needs_update` が `true` の場合、インストール済みエンジンの最大バージョンがキャッシュの最大バージョンを上回っている。`missing_versions` に列挙された新バージョンをユーザーに提示し、{{adf:ask}} で以下を確認する。

- 質問: `インストール済みの新しい UE バージョン (<missing_versions>) が見つかりました。キャッシュに追加してリリース対象に含めますか？`
- 選択肢:
  - `追加する (Recommended)` → 下記コマンドでキャッシュ更新後、キャッシュを再 load して新しい `engine_versions` を取得
  - `このまま進める` → 既存の `engine_versions` のみでリリース

「追加する」を選んだ場合のみ:

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} add-engine-versions --versions <missing_versions カンマ区切り>
```

`needs_update` が `false` ならこのステップ全体をスキップ。新バージョン追加時はコード修正が必要なケースが多いため、追加直後のビルドフェーズで修正ループが発動する可能性をユーザーに明示しておく。

#### 1c. Clang 事前ゲート（`build_options.clang_pregate` が `off` 以外のときのみ）

MSVC（MSBuild）では出ないが marketplace/Fab の Clang `-Werror` ビルドでは出るエラー（`-Wundef` / `-Wcomment` / `-Wtrigraphs` / オーバーロード曖昧など）を、**通常ビルドの前に**検出するゲート。`load` した cache の `build_options.clang_pregate` を見て分岐する。

- `off`（既定）または未設定 → このステップ全体をスキップ（他プロジェクトは無影響）
- `newest` → `engine_versions` の最大バージョン1本だけを Clang でビルド
- `all` → 全バージョンを Clang でビルド

対象バージョンについて、通常ビルドと同じ修正ループ（最大3回）で回す。**`-Compiler=Clang` を渡すだけ**で、他は通常ビルドと同一:

```
for version in gate_versions:   # newest なら最大1つ、all なら全部
    attempt = 0
    while attempt < 3:
        attempt += 1
        gate_log = /tmp/ue-plugin-release/release-clanggate-<ts>-<version>-<attempt>.log
        python build_plugin.py --engine-version <version> --compiler Clang > $gate_log 2>&1
        if exit_code == 0:
            break
        # ログを分類して修正（{{adf:skill debugging:systematic-debugging}}）。Clang 固有パターンの当たり:
        #   - "'X' is not defined ... -Wundef"     → そのマクロを定義するヘッダを #include（順序依存）
        #   - "'/*' within block comment -Wcomment" → コメント中の "/*" を除去（glob は /uaip/... 表記）
        #   - "trigraph ignored -Wtrigraphs"        → "??"-列を "?\?" にエスケープ
        #   - "call to 'X' is ambiguous"            → 引数型を明示（例: FString(TEXT(...))）
    if attempt == 3 and still failing:
        STOP and report（zip-up 以降には進まない）
```

注意:
- **Clang/LLVM 未インストール環境ではゲートビルド自体がツールチェーンエラーで失敗する**。ログに `Clang` の toolchain 不在（例: `Unable to find ... clang`）が出た場合はコードエラーではないので修正ループを回さず、ユーザーに「Clang 未導入のためゲートをスキップして通常ビルドへ進むか」を確認する。
- ゲート成功後は、`clang_pregate=all` でも **通常（MSVC）ビルドフェーズ（手順2）は全バージョン改めて実行する**（配布物は MSVC ビルド）。ゲートはあくまで事前検証。

#### 1c-1. 既知の環境制約: リンク段階の `undefined symbol`（修正ループ対象外）

Installed Engine（Epic 公式配布の MSVC ビルド済みエンジン）に対して **プラグインだけを Clang でビルドする構成は、UE 側の設計上リンクが成立しない**既知の制約がある。ゲートログが以下の**両方**を満たす場合、これはプラグインのバグではなく環境制約なので、**修正ループを回さず即座に「コンパイル検証: 成功」として扱い、手順2（通常ビルド）へ進む**:

1. コンパイル段階に `-Werror` 由来のコンパイルエラー（`error:` 行のうち `lld-link:` を含まないもの）が **一件もない**
2. リンク段階のエラーが、以下のいずれかのシンボル（`Windows` 名前空間、`GetCurrentThreadId` / `QueryPerformanceCounter` / `InitializeCriticalSectionAndSpinCount` / `EnterCriticalSection` / `LeaveCriticalSection` / `DeleteCriticalSection`）に対する `lld-link: error: undefined symbol` のみで構成されている

検出コマンド例:
```bash
grep -c "error:" $gate_log                      # コンパイルエラー総数
grep "error:" $gate_log | grep -v "lld-link:"    # ↑からlld-link行を除いたもの（0件なら compile clean）
grep -oE "lld-link: error: undefined symbol:.*@Windows@@.*" $gate_log | sort -u
```

原因（要約。詳細はプロジェクト側 ADR を参照）: `Engine/Source/Runtime/Core/Public/Microsoft/MinimalWindowsApi.h` は `#ifdef __clang__` で `MINIMAL_WINDOWS_API` の定義を分岐する。MSVC 分岐は `extern "C"` で `kernel32.lib` に直結するが、Clang 分岐は `CORE_API`（`extern "C"` なし）を使うため C++ 名前マングリングが発生し、`Core.dll` がこのマングル済みシンボルをエクスポートしていることを前提にする。ところが `Engine/Source/Runtime/Core/Private/Microsoft/MinimalWindowsApi.cpp` の実装本体自体も `#ifdef __clang__` でガードされているため、**Core が MSVC でビルドされている限り（＝ Installed Engine は常にこう）、この実装は一切コンパイルされず `Core.dll` に含まれない**。結果、プラグイン側だけを Clang でビルドすると必ずこのリンクエラーになる。Fab 自身の Clang 検証環境がこの問題を踏んでいない（過去の Fab 指摘はすべてコンパイル時警告のみ）ことから、Fab はこの「Installed Engine + プラグインのみ Clang」という混在構成を取っていないと推測される。

つまりローカルの Clang 事前ゲートは **コンパイル段階（`-Wundef` / `-Wcomment` / `-Wtrigraphs` / `-Wrange-loop-construct` / オーバーロード曖昧など）の検証にのみ有効**であり、リンクまでの完全な成功を要求するのは誤り。上記パターンに一致するリンクエラーは「既知の環境制約によりリンク未検証」として最終レポートに明記し、修正ループやビルド失敗として扱わない。

### 2. ビルドフェーズ（修正ループ付き）

各バージョンについて順次以下を実行する。

```
for version in engine_versions:
    attempt = 0
    while attempt < 3:
        attempt += 1
        build_log = /tmp/ue-plugin-release/release-build-<ts>-<version>-<attempt>.log
        python build_plugin.py --engine-version <version> > $build_log 2>&1
        if exit_code == 0:
            break
        # {{adf:skill debugging:systematic-debugging}} の手順に従う
        # 1. ログから ERROR / fatal error 行を抽出
        # 2. データフローを遡って原因ファイルを特定（症状の出ている場所ではなく）
        # 3. 修正を適用
        # 4. 再ビルド（次のループ）
    if attempt == 3 and still failing:
        STOP and report
```

#### 修正ループの規約

- **3 回連続で失敗したら STOP** し、ユーザーに「修正失敗の構造的分析」を報告して中止する（zip-up 以降には進まない）
- ループ内で別バージョンに移らない。バージョン A の修正中に B のビルドは触らない
- 修正対象は `.cpp` / `.h` / `.Build.cs` のみ。`.uproject` / `.uplugin` を release スキル内で書き換える場合はユーザー承認を取る
- 修正したらコード変更内容を 1〜2 行で報告してから再ビルドへ
- バージョン固有のエラー（例: UE5.3 で deprecated API）は `#if UE_X_XX_OR_LATER` などのバージョン分岐で対応する
- 終了コード 70 / 71 は BuildPlugin 成功後の import 表検査の失敗（`{{adf:skill unreal-plugin-release:build}}` の手順 2a）。70（違反）は、依存を遅延モジュールへ移す・`.uplugin` の `LoadingPhase` や要求表を直すといった構造の修正になることが多く、`.uplugin` を書き換えるなら上記のとおりユーザー承認を取る。71（判定不能）はコードの誤りとは限らない（未帰属の import・要求表の未設定・読めない DLL）ので、`[OptionalImports]` の行で原因を確かめてから修正ループに入れるか判断する

### 3. 全バージョン成功確認

全バージョンが成功した段階で zip-up に進む。1 つでも失敗 (3 回ループ後) があれば停止して報告する。

### 4. zip-up フェーズ

```
for version in engine_versions:
    zip_log = /tmp/ue-plugin-release/release-zip-<ts>-<version>.log
    python zip_up_plugin.py --engine-version <version> --print-zip-path > $zip_log 2>&1
    if exit_code != 0:
        report failure and CONTINUE other versions (zip 失敗はコード問題ではないため修正ループしない)
```

zip 化失敗はリトライしない。原因（多くはディスク不足・UAT 内部エラー）をログから抽出してユーザー報告に含める。

### 5. upload フェーズ

OneDrive 認証ありの場合のみ、全 zip を一括アップロードする。

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_upload.py}} \
  --files <ALL_SUCCESSFUL_ZIPS> \
  --plugin-name "<PluginDisplayName>" \
  --packaged-plugins-dir "<PackagedDir>" \
  --conflict-behavior <ConflictBehavior> \
  --report-file /tmp/ue-plugin-release/release-upload-<ts>.json
```

認証なしの場合: 「OneDrive 未認証のため upload をスキップしました」と報告に明記する。

### 5b. アップロード成功後の cleanup（オプション）

`cloud_storage_options.cleanup_after_upload=true` かつ **全 zip がアップロード成功** した場合のみ、グローバル設定の作業ディレクトリ配下に作成されたプラグインフォルダ（`<work_dir>/<PluginName>/`）をまるごと削除する。

```bash
{{adf:run unreal-plugin-release:scripts/cleanup_built_plugins.py}}
```

（プロジェクトルートは cwd 既定。`--project-root` は渡さない）

部分失敗時は cleanup をスキップ（失敗 zip がローカルから消えるとリトライ手段が無くなるため）。OneDrive 未認証で upload を行わなかった場合も cleanup はスキップする。

### 6. 最終レポート

```
## リリース完了
**プラグイン**: MyPlugin v1.2.3

### Clang 事前ゲート（clang_pregate=newest/all の場合のみ表示）
- UE5.6: コンパイル検証 成功（既知の環境制約によりリンクは未検証。1c-1 参照）

### ビルド
- UE5.4: Succeeded (1 回目)
- UE5.5: Succeeded (2 回目、Foo.cpp の VarA → VarB 修正)
- UE5.6: Succeeded (1 回目)

### Zip
- UE5.4: <work_dir>/MyPlugin/PackagedPlugins/MyPlugin_5.4/MyPlugin1.2.3-UE5.4.zip
- UE5.5: <work_dir>/MyPlugin/PackagedPlugins/MyPlugin_5.5/MyPlugin1.2.3-UE5.5.zip
- UE5.6: <work_dir>/MyPlugin/PackagedPlugins/MyPlugin_5.6/MyPlugin1.2.3-UE5.6.zip

### OneDrive
- MyPlugin1.2.3-UE5.4.zip → https://1drv.ms/u/...
- MyPlugin1.2.3-UE5.5.zip → https://1drv.ms/u/...
- MyPlugin1.2.3-UE5.6.zip → https://1drv.ms/u/...
```

（OneDrive スキップ時は `### OneDrive` の代わりに `### OneDrive: スキップ（未認証）` と表示）

## 注意事項

- ビルド修正ループは `{{adf:skill debugging:systematic-debugging}}` の方針に従う（debugging パックが無ければ、ログから原因を特定してから直す）。3 回失敗で必ず STOP
- 修正で `.cpp` / `.h` を新規追加・リネーム・削除した場合、次の build 前に `{{adf:skill unreal-toolbox:regenerate-project}}` を実行する必要があるので、その実行もエージェントが判断して行う（unreal-toolbox パックが導入されていなければ、ユーザーに再生成を依頼する）
- 全バージョン成功してから zip-up 以降に進む。「5.4 だけ成功したから 5.4 を先に zip 化」のような部分処理は行わない
