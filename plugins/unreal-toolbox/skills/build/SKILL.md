---
name: build
description: UEプロジェクトをビルドし、成否・エラー・警告を報告する。ビルド前に UAIP 管理下のエディタが起動していれば安全にシャットダウンする
---

## Paseo での実行状況

通常のスクリプトは実行元を自動で記録する。worktree や一時環境でも `PASEO_WORKSPACE_ID` と `PASEO_AGENT_CWD` を引き継ぐ。直接コマンドが必要な場合は対象の作業ディレクトリから `{{adf:run unreal-toolbox:scripts/task_watch.py}} build` の後に実行ファイルと引数を続ける。通常のスクリプトを二重に包まない。

## パラメータ

| パラメータ | 説明 | デフォルト |
|-----------|------|-----------|
| `engine_version` | 使用するエンジンバージョン（例: `5.4`, `5.5`）。複数指定可（例: `5.4 と 5.5`）。省略時はキャッシュのバージョンを使用 | キャッシュ値 |
| `configuration` | ビルド構成。`Debug` / `DebugGame` / `Development` / `Test` / `Shipping`（大文字小文字は問わない）→ `--configuration` | `Development` |
| `target_type` | ターゲット種別。`Editor` / `Game` / `Client` / `Server` → `--target-type`。名前はプロジェクト名から導出（`Game` → `<Project>`、`Editor` → `<Project>Editor`） | `Editor` |
| `target` | ターゲット名を直接指定（`Source/**/<名前>.Target.cs`）→ `--target`。`target_type` とは同時に指定できない | キャッシュの `build_target`、無ければ `<Project>Editor` |
| `platform` | ターゲットプラットフォーム → `--platform` | `Win64` |
| `ubt_args` | UBT へそのまま渡す追加引数 → `--ubt-arg=<引数>`（複数回可）。例: `--ubt-arg=-NoPCH` | なし |
| `strict_includes` | `-StrictIncludes` フラグの有効/無効 → 無効化は `--no-strict-includes` | 有効 |
| `clean_generated` | UHT 生成コード（`Intermediate/Build/.../Inc`）をビルド前に削除する | 自動判定（エンジン変更時のみ削除） |
| `notify` | ビルドの終了を Paseo の通知で知らせる → `--notify`。**利用者が「終わったら通知して」と頼んだときだけ**付ける | 付けない |

**ユーザーの言葉からの対応付け:**

- 「Shipping でビルド」「Shipping 構成で」→ `--target-type Game --configuration Shipping`。
  **エディタターゲットは `Debug` / `DebugGame` / `Development` しか持たない**ため、`Test` / `Shipping` を指定されたらゲームターゲットを選ぶ
  （エディタターゲットのまま渡すと `build.py` が終了コード 2 で拒否する）
- 「サーバー」「専用サーバー」→ `--target-type Server`、「クライアント」→ `--target-type Client`
- ターゲット名の候補は `Source/**/*.Target.cs` のファイル名。存在しない名前を渡すと `build.py` が候補一覧を出して終了コード 2 で止まる
- 「終わったら通知して」「終わったら知らせて」→ `--notify`。Paseo は、記録に `notify: true` があるビルドの終了だけを通知する
  （画面のメニューや VS Code のタスクから始めたビルドは自分で付ける）。**頼まれていないのに付けない。** エージェントのビルドを毎回通知しないための既定である。
  複数バージョンを順にビルドするときは、利用者が待っている最後の 1 回に付ける
- プロジェクトキャッシュの `build_storage.enabled` が true の場合は全ターゲットで手順 0 が必要。版ごとの生成物は自動で切り替わる。
- 保管容量の確認は `{{adf:run unreal-toolbox:scripts/build.py}} --list-build-storage`。個別削除を依頼された場合だけ、一覧で対象を特定し同じスクリプトの `--delete-build-storage` に退避中の識別子を渡す。どちらもビルドは実行しない。

## 手順

### ビルド中のソース変更

`last-build.json` の `sources_changed_during_build` が 1 以上なら、コンパイルの終了コードが 0 でもテストや起動へ進まず、編集が落ち着いてから再ビルドする。
`.cpp` だけの変更も対象。コンパイルが成功しても `failure_stage: "sources_changed"`、`succeeded: false` となり、ビルド後フックを実行しない。失敗・停止時も検査し、元の失敗段階を残す。他のセッションは変更を検出した結果を採用しない。
`objects_invalidated` は変更したソースに依存し、その更新以降に完成したため削除した obj の数。
`dependencies_unreadable` または `object_removal_failures` が正なら無効化を保証できないので、対象をクリーンビルドする。

### 0. エディタ起動チェック（ビルド前の必須ゲート）

起動中のエディタは DLL をロックしており、ビルドがリンク段階で失敗する。**エディタターゲットを**ビルドするときは開始前に必ず確認する
（ゲーム / クライアント / サーバーターゲットで生成物の保持がオフなら「1. コマンドの組み立て」へ）:

```bash
tasklist //FI "IMAGENAME eq UnrealEditor.exe" //NH | grep -c UnrealEditor.exe; echo "tasklist_exit=$PIPESTATUS"
```

> **Git Bash では `/` で始まる引数（`/FI`、`/NH`、`cmd.exe` の `/c` など）が MSYS にパスへ書き換えられる**
> （`/FI` → `C:/Program Files/Git/FI`）。Windows コマンドのスイッチは **`//FI` のように `/` を重ねて書く**。
> 書き換えられた tasklist はエラー（exit 1）で終わるだけで、`2>/dev/null` や `|| echo 0` を付けると
> 「起動中のエディタは 0 件」と区別できなくなる（実測: 起動中の `explorer.exe` を探しても 0 になった）。
> **stderr を捨てない・`|| echo 0` を付けない。**

出力は 2 行。1 行目が件数（数字 1 行）、2 行目が tasklist 自身の終了コード（`$PIPESTATUS` はパイプ先頭の終了コード）。

- **判定できなかった** → `tasklist_exit=` が `0` 以外、または出力に `ERROR:` を含む。件数の行は `0` でも**信用しない**。
  **ビルドに進まず中止**し、tasklist の出力をそのまま添えて「エディタの起動確認ができなかった」と報告する
- **0 件**（`0` / `tasklist_exit=0`）→ そのまま「1. コマンドの組み立て」へ。
  なお 0 件のとき `grep -c` 自体は exit 1 を返すが、これは「一致なし」の意味で正常（コマンド全体の終了コードは最後の `echo` のものなので見なくてよい）
- **1 件以上**（`tasklist_exit=0`）→ **どのプロジェクトのエディタか**をコマンドラインで特定する:

```bash
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Csv -NoTypeInformation"
```

出力は CSV で、1 行 = 1 プロセス（`"ProcessId","CommandLine"`）。このプロジェクトの行の `ProcessId` は、停止後のポーリングで使うので控えておく。

出力に**このプロジェクトの `.uproject` を含む行が無い** → 別プロジェクトのエディタであり、この DLL はロックされていない。そのままビルドへ（**`taskkill` 等での強制終了は絶対にしない**）。

**このプロジェクトのエディタが起動している場合**、次は**所有者の判定**:

1. **`uaip_get_editor_status` で確認する**（ブリッジが直接応答し、エディタを自動起動しない）。
   **確認目的で `uaip_execute` を呼んではならない** — 初回の `uaip_execute` はエディタを自動起動してしまい、逆効果になる
2. **自セッションのブリッジが管理している**（status が起動中と答え、自ブリッジが起動主）場合のみ、操作してよい:
   - `uaip_execute(CommandName="UAIP.Editor.Observation.DumpEditorState")` で **dirty（未保存資産）を確認**する
   - **dirty あり** → シャットダウンしない。未保存資産の一覧を提示し、保存 / 破棄 / ビルド中止をユーザーに確認する（未保存の作業を黙って失わせない）
   - **dirty なし** → `uaip_execute(CommandName="UAIP.Editor.Workspace.ShutdownEditor")` を実行し、`tasklist` ポーリング（5 秒間隔・最大 60 秒）でプロセス終了を確認してからビルドへ進む。
     ポーリングは次の 1 回のブロックする呼び出しで行う（`<PID>` は上の PowerShell で控えた `ProcessId` に置き換える。
     別プロジェクトのエディタが残っていても判定がずれないよう、イメージ名ではなく PID で絞る）:

     ```bash
     SECONDS=0
     while :; do
       tasklist //FI "PID eq <PID>" //NH | grep -c UnrealEditor.exe
       t=$PIPESTATUS g=$?
       if [ "$t" != 0 ]; then echo "UNKNOWN: tasklist failed (exit $t)"; break; fi
       if [ "$g" != 0 ]; then echo "EXITED"; break; fi
       if [ "$SECONDS" -ge 60 ]; then echo "STILL_RUNNING after 60s"; break; fi
       sleep 5
     done
     ```

     - 最終行が `EXITED` → ビルドへ進む
     - `UNKNOWN: ...`（tasklist 自体が失敗。直前に `ERROR:` が出ている）→ 終了を確認できていない。**ビルドは開始せず中止**し、出力を添えて報告する
     - `STILL_RUNNING after 60s` → **ビルドは開始せず中止**し、「停止を要求したが 60 秒以内に終了しなかった」と報告する（強制終了はしない）
3. **所有者が自セッションでない**（status は未起動と答える＝別セッションのブリッジが起動した、またはユーザーの手動起動）場合、**エディタへの一切の操作を禁止**する。シャットダウンはもちろん、`uaip_execute` による状態取得も行わない（他セッションの作業に割り込むため）。**ビルドは開始せず中止**し、ユーザーに報告する: 「このプロジェクトのエディタが別セッション（または手動起動）の管理下にあるためビルドできません。所有セッション側での停止、またはエディタを閉じてからの再実行が必要です」

**UAIP MCP が使えない場合**（このプロジェクトのエディタが起動しているのに操作手段が無い）: 所有者判定も安全な停止もできないので、ビルドは開始せず「エディタを閉じてから再実行してください」と報告して中止する。

シャットダウンした場合は報告に明記する: 「自セッション管理下のエディタを停止してからビルドした。エディタは次の UAIP コマンド実行時に自動で再起動される」。

### 1. コマンドの組み立て

**バックグラウンドで起動し、自分で待ち切る。** シェルツールには実行時間の上限（10 分のことが多い）があり、
クリーンビルドはそれを超えうる（実測 19 分）。ただし**起動して通知を待つ形でターンを終えてはならない**——
通知で起こされる保証は無く、ビルドは走っているのに誰も結果を見ない状態になる。

待機は `state` が `running` でなくなるまで、**1 回 10 分以内のブロックする呼び出しを繰り返す**。
**上限は時間ではなく進捗で決める**（ビルドは 50 分以上かかることがある）。待機のたびに `Saved/UnrealToolbox/last-build.log` のサイズと mtime を確認し、
伸びている限り待ち続ける。2 回連続で伸びていなければ停滞と判断して待機をやめ、状況を報告する（プロセスは勝手に落とさない）。

**`last-build.json` に `engine_wait` があるうちは停滞ではなくエンジン待ち**（別のビルドがエンジンのリースを持っていて、コンパイルはまだ始まっていない）。
この間のログは前回のビルドのもので伸びない。ログの代わりに `engine_wait.updated_at`（20 秒ごとに更新）が進んでいるかで判断し、
進んでいる限り待ち続ける。空振りのたびに保持者（`holder_purpose` / `holder_project_root`）・リースの有効期限（`holder_expires_at`）・
保持者の進捗（`holder_progress` の done/total）を一言で報告する。`engine_wait` が消えて `build_started_at` が入った時点からは、上のログの判定に戻る。

```bash
until [ -s Saved/UnrealToolbox/last-build.json ] && \
      ! grep -q '"state": *"running"' Saved/UnrealToolbox/last-build.json; do sleep 20; done
```

待ちの間に他の作業を始めない。数秒ごとに `tail` / `ps` を撃つ刻んだポーリングもしない（トークンを浪費する）。

基本コマンド（strict includes は常に有効）:
```bash
{{adf:run unreal-toolbox:scripts/build.py}}
```

エンジンバージョン指定あり（例: `5.4`）:
```bash
{{adf:run unreal-toolbox:scripts/build.py}} --engine-version 5.4
```

ゲームターゲットを Shipping でビルド:
```bash
{{adf:run unreal-toolbox:scripts/build.py}} --target-type Game --configuration Shipping
```

利用者に「終わったら通知して」と頼まれたとき:
```bash
{{adf:run unreal-toolbox:scripts/build.py}} --notify
```

複数バージョンを指定された場合は、バージョンごとに順番に実行する:
```bash
{{adf:run unreal-toolbox:scripts/build.py}} --engine-version 5.4
{{adf:run unreal-toolbox:scripts/build.py}} --engine-version 5.5
```

**ログファイルへリダイレクトしないこと。** `LOG_FILE="...$(date ...)"` や `| tee "$LOG_FILE"` は
権限の確認が静的に検証できない形（コマンド置換 + cd を含む複合コマンドのリダイレクト）
であり、承認で作業が止まることがある。
全文のログは `build.py` が自分で `Saved/UnrealToolbox/last-build.log` に書くので、リダイレクトは不要。

`build.py` が `.agents/unreal-toolbox/ue-project-cache.json` を自動で読み込み（存在しなければ `setup_cache.py` で自動生成）、
Build.bat を PowerShell 経由で呼び出す（スペースを含むパスを正しく処理）。

### 1.1 ビルド後フック（`post_build_hooks`）

`.agents/unreal-toolbox/ue-project-cache.json` に `post_build_hooks` を書くと、**ビルド成功後**にプロジェクトルートから
コマンドを実行できる（例: 静的監査スクリプト）。ビルドが失敗した場合、または `build.py` が
ビルド開始前に中止した場合（エディタ起動中・排他待ちのタイムアウト等）はフックを一切実行しない。

```json
{
  "post_build_hooks": [
    {
      "name": "audit_binaries",
      "command": ["{python}", "Tools/Audit/audit_binaries.py", "--engine-root", "{engine_root}"],
      "blocking": true,
      "timeout_seconds": 120
    }
  ]
}
```

| フィールド | 必須 | 意味 |
|---|---|---|
| `command` | ✓ | argv のリスト（シェル文字列ではない）。空でない、文字列だけのリスト。プロジェクトルートを cwd として実行する |
| `blocking` | - | `true` / `false`（JSON の真偽値）。既定 `false`。`true` のとき、そのフックの非 0 終了・タイムアウト・実行不能（実行ファイル / スクリプトが無い）は**ビルド全体を失敗として報告する**。実行不能を黙ってスキップすることは無い |
| `name` | - | 結果表示用の名前。省略時は `command[0]` のベース名 |
| `timeout_seconds` | - | 正の数（秒）。既定 300 秒 |

**書式が壊れたエントリは捨てずに失敗させる。** 次のどれかに当たるエントリはフックを実行せず、
**blocking なフック失敗と同じ扱い**（`succeeded: false` / `failure_stage: "post_build_hook"`）にする。
「設定が壊れているとガードごと消えてビルドが成功する」状態を作らないため。

- `command` が無い・空・リストでない・文字列以外の要素を含む
- `timeout_seconds` が正の数でない（`0`・負数・文字列・`true`・`null`）
- `blocking` が真偽値でない（`"false"` や `0` も不可）
- エントリがオブジェクトでない
- `post_build_hooks` 自体がリストでない（オブジェクト・文字列・`null`）、または `.agents/unreal-toolbox/ue-project-cache.json` が JSON として読めない

例外は、エントリに **`"blocking": false` と真偽値で明記されている場合だけ**で、そのときは警告に留まる
（ビルドの成否は変えないが、結果には `warning` として必ず残る）。`blocking` を省略した壊れたエントリは失敗になる。

壊れたエントリの結果は `invalid_config: true`、`error` が `invalid configuration: ...` で始まり、
コンソールには `=== POST-BUILD HOOK CONFIGURATION INVALID ... ===` が出る（フックが実行されて非 0 を返した場合の
`=== POST-BUILD HOOK FAILED ... ===` とは別の表示）。後述の未知のプレースホルダも同じく `invalid_config: true` になる。
`post_build_hooks` キーが無い、または空リスト `[]` の場合だけが「フック無し」。

`command` の各要素にはプレースホルダを書ける。今回のビルドが実際に使った値に置換される。

| プレースホルダ | 置換される値 |
|---|---|
| `{engine_root}` | 今回のビルドが使うエンジンの `Engine` ディレクトリ（`/` 区切り。`--engine-version` 指定時はそのエンジン） |
| `{project_root}` | プロジェクトルート（`/` 区切り） |
| `{python}` | `build.py` を動かしているインタプリタ自身のパス（`sys.executable`）。PATH 上の `python` に頼らない |

1 つの `.agents/unreal-toolbox/ue-project-cache.json` は複数のエンジンバージョンで使い回される
（例: 5.7 と 5.8 を切り替えるプロジェクト）ため、エンジンパスをフック側に決め打ちさせないための仕組み。
1 つの要素の中に複数書いてもよく（`--root={project_root}/Plugins`）、置換後の値が再展開されることは無い。

上記以外の `{...}` トークンは**設定ミスとして扱い、そのフックを実行せずに失敗させる**（リテラル文字列のまま渡さない）。
blocking なら失敗、non-blocking なら警告になる。`{engine-root}` / `{ENGINE_ROOT}` / `{Engine.Root}` のような
綴り違いもこれに当たる。空白・引用符・`:`・`,` を含む波括弧（JSON リテラル `{"a": 1}` など）と空の `{}` は
プレースホルダとみなさず、そのまま渡す。

複数指定した場合は宣言順に**すべて**実行する（先頭が blocking で失敗しても後続は止めない）。
一時的に無効化したい場合は `python build.py --no-post-build-hooks` を渡す。

#### フックだけを実行する（`--post-build-hooks-only`）

ビルドを待たずにフックの設定・プレースホルダ・終了コードだけを確かめたい場合は
`python build.py --post-build-hooks-only` を渡す。**既存のバイナリに対してフックを走らせるだけ**で、コンパイルは行わない。

- エンジンはビルドと同じ手順で解決する（`--engine-version` も効く）。`{engine_root}` は同じ引数でビルドした場合と一致する
- エディタ起動チェック・ビルドリースの取得は行わず、`last-build.json` も書き換えない（存在しないビルドの結果を残さないため）
- 終了コードは「コンパイル成功後にフックを実行した場合」と同じ（blocking なフックの失敗はその終了コード、実行不能・タイムアウト・プレースホルダ不正・壊れたエントリは 1、それ以外は 0）
- `post_build_hooks` キーが無い（または空リスト）なら `No hooks configured` と表示して 0 で終わる
- フックは設定されているが**有効なものが 1 件も無い**場合は、壊れたエントリがすべて `"blocking": false` でも 0 以外で終わる
  （`=== NO VALID POST-BUILD HOOKS ... ===`）。フックを確かめるためのモードで「何も実行できなかった」を成功にしない
- `--no-post-build-hooks` とは同時に指定できない（引数エラーで終了コード 2）
- 別セッションがビルド中だとバイナリが書き換え途中の場合がある。そのときの失敗はフック側の問題とは限らない

結果は `last-build.json` の `post_build_hooks` 配列に、フックごとの `command` / `blocking` / `exit_code` /
`duration_seconds` / `outcome`（`passed` / `warning` / `failed`）/ `error` / `invalid_config` として記録される。
blocking なフックが失敗したときは `succeeded: false` になり、コンパイル失敗と区別するため
`failure_stage` が `"post_build_hook"`（コンパイル失敗時は `"compile"`）になる。詳細は §3。

### 2. エンジンを跨ぐビルド（UHT 生成コードの削除）

**エンジンバージョンを切り替えてビルドする場合、UHT が生成した `*.gen.cpp` / `*.generated.h` を必ず削除してからビルドする。**

`build.py` はこれを自動で行う（手動操作は不要）。前回ビルドと今回のエンジンが異なると判定した場合のみ、
以下の 2 箇所（およびプラグインごとの同等パス）を削除してからビルドする:

- `<Project>/Intermediate/Build/<Platform>/<Env>/Inc`
- `<Project>/Plugins/<Plugin>/Intermediate/Build/<Platform>/<Env>/Inc`

削除したパスは標準出力にログとして出る。エンジンが変わっていなければ削除は起きず、増分ビルドのまま。

**なぜ必要か:**

- UBT は**エンジンが変わっても生成コードを作り直さない**。5.7 でビルドした状態のまま 5.8 でビルドすると、
  ソースが正しくても数百アクション走った末に `*.gen.cpp` で `C2664` / `C2440` が大量発生する
  （5.7 の UHT が出したコードを 5.8 の `UECodeGen_Private` に対してコンパイルするため）
- さらに危険なのは**逆方向**で、この手順を抜かすと「片方のエンジンの生成コードをもう片方でコンパイルした結果」を
  成功と誤認しうる。**バージョン間互換の検証そのものが無意味になる**

**判定方法（重要）:**

前回ビルドのエンジンは `Binaries/<Platform>/<Target>.target` の `Version`（`MajorVersion` / `MinorVersion` /
`BranchName`）から読む。**ビルドログの grep でエンジンを判定してはならない**（理由は「注意事項」参照）。
`.target` が無い場合（初回ビルド）は「不明」として扱い、削除せずに進む。

**手動で削除したい場合**（別のビルド経路を使った後、CI、判定が効かない場面）:

```bash
{{adf:run unreal-toolbox:scripts/build.py}} --engine-version 5.7 --clean-generated
```

自動判定を抑止したい場合は `--no-auto-clean` を渡す。

### 3. 結果の読み取りと報告

待機ブロックで `state` が `running` でなくなったら、スクロールバックではなく**固定名の結果ファイル**を読む。

```bash
cat Saved/UnrealToolbox/last-build.json
```

- `state` が `completed` のときだけ成否を報告してよい。`running` は「まだ走っている、
  またはプロセスが死んだ」であり、前回の結果が残っているだけの可能性がある
- 合否は `succeeded`、失敗した段階は `failure_stage`、コンパイルの終了コードは `exit_code`、エラーは `errors`、警告数は `warning_count`
- 詳細が要るときだけ `log_path`（`Saved/UnrealToolbox/last-build.log`）を Read する

以下を 5 行以内で報告する:

- 成否（Succeeded / Failed）
- エラーがある場合: エラー全文
- 警告件数と要約（ある場合）

複数バージョンビルドの場合はバージョンごとの成否をまとめて報告する。

## 注意事項

- `-StrictIncludes` は常時有効。間接インクルードへの依存はビルドエラーになる
- エンジンバージョンの検索順: Windows Registry → 既知インストールパス（`%ProgramFiles%/Epic Games/` と、`Epic Games` フォルダを持つ各ドライブ直下）
- 指定バージョンがインストールされていない場合はエラーを報告して終了する
- **どのエンジンでビルドされたかをビルドログから判定してはならない。** エンジンの絶対パスは警告・エラー行にしか
  現れず（UBT 起動行も相対パス）、**エラーゼロで完走したビルドのログには `UE_5.7` のような文字列が一切出ない**。
  ログに出ないことを「そのバージョンでビルドしていない」と解釈すると誤った結論になる。
  判定は必ず `Binaries/<Platform>/<Target>.target` の `Version` を読むこと
