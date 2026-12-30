# unreal-toolbox

Unreal Engine の C++ プロジェクトを対象にした開発支援のパック。ビルドの検証、AutomationTest の実行、エンジンソースの調査、API の変更履歴の調査、Clang 向けの静的検査、プロジェクトファイルの再生成を扱う。

Windows と、Epic Games Launcher で導入したエンジン（Windows Registry に登録されるもの）を前提にしている。

C++ のシンボル探索と両調査担当は [UnrealCodeGraph の任意連携](references/unreal-code-graph.md) に対応する。[setup-code-graph](skills/setup-code-graph/SKILL.md) でプロジェクト専用 MCP と接続中の索引更新を設定する。[展開・再測定の手順](../../docs/unreal-code-graph.md)、[Paseo で Code Graph を開く](../../docs/paseo-code-graph.md)、および [UnrealCodeGraph 本体](https://github.com/Naotsun19B/UnrealCodeGraph/blob/master/README_JP.md) も参照。調査中は読み取り専用。実機テストは環境変数 `ADF_TEST_UCG` に実行ファイルの絶対パスを指定してパックの unittest を実行する。合成データは一時ディレクトリ内で作成する。

## 1. 構成

| 種類 | 名前 | 内容 |
|---|---|---|
| スキル | `build` | プロジェクトをビルドし、成否・エラー・警告を報告する |
| スキル | `run-automation-test` | AutomationTest を実行し、結果を報告する |
| スキル | `explore-source` | エンジンソースを調査する（役割 `source-explorer` として行う） |
| スキル | `trace-api-history` | API がどの版で追加・削除・非推奨化されたかを調べる（役割 `api-history-explorer` として行う） |
| スキル | `lint-clang` | MSVC では通り Clang の `-Werror` では落ちる書き方を検出する |
| スキル | `regenerate-project` | プロジェクトファイルを再生成する |
| スキル | `setup-project-cache` | プロジェクトのキャッシュを作る・更新する |
| スキル | `setup-global-cache` | PC 全体で共有する設定を登録する |
| スキル | `setup-code-graph` | UnrealCodeGraph の索引、プロジェクト専用 MCP、接続中の自動更新、Paseo の Code Graph をセットアップする |
| 役割 | `builder` | ビルドし、失敗したら原因を分類して、ソース起因のエラーは 3 回まで直す（書き込みあり） |
| 役割 | `automation-test-runner` | テストを実行し、失敗を分類して報告する |
| 役割 | `source-explorer` | エンジンソースを読み、事実を報告する（読み取り専用） |
| 役割 | `api-history-explorer` | API の変更履歴を調べる（読み取り専用） |

スクリプトは `scripts/` にある。スキルと役割は、どのハーネスでもランチャー経由で呼ぶ。

| スクリプト | 役目 |
|---|---|
| `build.py` | UnrealBuildTool の起動、エンジンの切り替えに伴う生成コードの掃除、結果ファイルの記録、ビルド後フック |
| `automation_test.py` | `UnrealEditor-Cmd` でのテスト実行と、レポートの集計 |
| `setup_cache.py` | プロジェクトのキャッシュの作成（`.uproject` と UnrealBuildTool の所在） |
| `regenerate_project.py` | プロジェクトファイルの再生成と、`.ai-work` のドキュメントのソリューションへの追加 |
| `api_since_finder.py` | API の変更履歴の検索（エンジンの Git リポジトリ、または導入済みの版） |
| `unreal_code_graph.py` | 設定済みの UnrealCodeGraph への問い合わせと要確認項目の判定 |
| `lint_clang_source_issues.py` | Clang 向けの静的検査 |
| `pack_calls.py` | ほかのパックのスクリプトの呼び出しと、セッションの識別（§4） |

`core/build-status.js` は、ビルドを表示するものが取り込む、ビルドの状態の読み取り（§2.4）。

`rules/` には、スキルを呼ばなくてもどのセッションも読むルールがある。

| ルール | 内容 |
|---|---|
| `ue-development.md` | 真実のソースの優先順、生成ディレクトリ、ビルドと再生成が必須になる変更 |
| `source-exploration.md` | エンジンのソースの調査を役割 `source-explorer` へ委譲する基準と、依頼の粒度 |
| `msvc-linking.md` | DLL エクスポートの不備によるリンクエラーを防ぐ書き方 |

`references/debugging.md` は、UE の失敗を症状から引く入口（最初に疑うこと、確かめ方、必ず落ちる形にする方法）。debugging パックのスキルが読む。

## 2. このパックが置くファイル

### 2.1 プロジェクトのキャッシュ

`<プロジェクト>/.agents/unreal-toolbox/ue-project-cache.json`。`.uproject` と UnrealBuildTool の所在、ビルドターゲット、ビルド後フック（`post_build_hooks`）を持つ。無ければ `build.py` と `automation_test.py` が自動で作る。

このファイルは、エディタのタスク、開発環境（Paseo）のプラグイン、session-coordination のフックなど、このパックの外からも読まれる。以前の版は旧い場所の `.claude/ue-project-cache.json` に置いていたので、読む側はどれも、新しい場所に無ければ旧い場所を読む。

旧い場所のものは `setup_cache.py`（`build.py` と `automation_test.py` も呼ぶ）が新しい場所へ移す。新しい場所にすでにあれば、旧い場所のものを消す。ただし、以前の版の VS Code のタスク（`.vscode/tasks.json`）が旧い場所を名指ししている間は、移さずに写し、旧い場所のものを残す。`/vscode-toolbox:setup-vscode` でタスクを作り直すと、次の移行で旧い場所のものが消える。

#### エンジン別にビルド生成物を保持する

既定はオフ。複数の UE を往復するプロジェクトでは、`.agents/unreal-toolbox/ue-project-cache.json` の既存項目を残して次の設定を加える。

```json
{
  "build_storage": {
    "enabled": true
  }
}
```

PC 共通の `config/unreal-toolbox.json` に `"build_storage_root": "D:/Epic Games/UEBuildStorage"` を追加すると、その直下にプロジェクトフォルダ名で保存する。同名の別プロジェクトによる使用は拒否する。共通設定だけでは保持は有効にならない。

プロジェクト側の `build_storage.path` があればそれを優先する。絶対パスかプロジェクト基準の相対パスを指定できる。従来どおり、その下にプロジェクトの絶対パスのハッシュでフォルダを作る。どちらも未指定なら `Saved/UnrealToolbox/BuildStorage` 以下を使う。

同一ボリュームでは名前変更で移動する。別ボリュームでは一時コピーを作り、相対パス・更新時刻・SHA-256 を照合してから元を削除する。コピー中は両方のドライブに生成物が存在する。更新時刻を保持できない保存先やリンクを含む生成物では検証を中止する。

通常どおり `build.py --engine-version 5.7` などでビルドする。エンジンの場所と `Engine/Build/Build.version` ごとに初回は通常ビルドし、次回は前回の生成物を元のパスに戻してから UBT を実行する。再コンパイルの範囲は UBT が決める。初めて有効にした時点の中間生成物は `original-` で始まる別枠に退避する。

- 対象はプロジェクトと `Plugins` 下の `Source` に cpp があるプラグイン。`Intermediate/Build` はフォルダごと、`Binaries/<Platform>` 直下の DLL、PDB、EXE、target、modules、lib、exp はビルド中に作成または更新されたものだけを移動する。判定にはサイズと更新時刻を使う。
- 全ターゲットでエディタを閉じ、ビルドはこのスクリプトに統一する。切り替え中に停止したら同じ設定で再実行する。両側に同じファイルがある場合は上書きせず停止する。保管先が外部でも、移動記録の `Saved/UnrealToolbox/storage.json` は残す。
- `build.py --list-build-storage` で保存先、識別子、バイト数を確認する。`build.py --delete-build-storage KEY` は一覧の識別子を指定して退避中の一件を削除する。使用中の版は削除できない。
- 退避分がある状態で保管先を変更したら、ビルドを開始する前に `build.py --migrate-build-storage` を実行する。移行中に停止したら同じ設定で再実行する。
- `enabled` を false にすると現行の生成物をそのまま使い、従来のエンジン変更時の掃除に戻る。退避分は自動削除しない。再有効化時に退避分と既存のバイナリが衝突する場合は、対象を確認してから不要な退避分を削除する。

### 2.2 PC 全体で共有する設定

ユーザーデータ領域（環境変数 `ADF_HOME` が指すディレクトリ。既定ではホームディレクトリの `.adf`）の `config/unreal-toolbox.json`。

| キー | 内容 |
|---|---|
| `ue_git_repo` | Unreal Engine の Git リポジトリのローカルパス。あれば `api_since_finder.py` はタグから全版を調べる。無ければ導入済みの版だけを調べる |
| `build_storage_root` | 生成物の保持を有効にしたプロジェクトの保管先ルート（絶対パス） |

### 2.3 ビルドの状態（ほかのツールが読む契約）

`build.py` は、プロジェクトの `Saved/UnrealToolbox/` に固定名のファイルを書く。パスが変わらないので、読む側は実行時にパスを組み立てなくてよい。エディタの拡張や 開発環境（Paseo）のプラグインがこれを読んで進み具合を表示するので、名前と意味を変えるときは読む側も合わせる。

| ファイル | 内容 |
|---|---|
| `last-build.json` | ビルドの結果。`state`（`running` / `completed`）、`exit_code`、`succeeded`、`errors`、`warning_count`、`log_tail`、`log_path`、開始時刻と所要時間。別のビルドがエンジンを使っている間は `engine_wait`（待ちの開始、20 秒ごとの更新時刻、保持者の用途・期限・進み具合）を持ち、コンパイルが始まると `build_started_at` と `engine_wait_seconds` に置き換わる。`notify`（真偽値）は、終了を通知してほしいビルドかどうか（下記） |
| `last-build.log` | ビルドの全文ログ |
| `build-progress.json` | UnrealBuildTool が最後に出した `[done/total]` の行。2 秒ごとに書き換わる |
| `stop-request.json` | ビルドを止める依頼。`{"pid": <build.py の pid>}` が書かれると、`build.py` がビルドを終わらせ、結果に `cancelled` を記録する。書くのは `stop_build.py`（下記） |
| `notify-request.json` | 走っているビルドに相乗りした `--notify` 付きの `build.py` が、そのビルドに終了の通知を頼む依頼。`{"pid": <走っているビルドの pid>}` が書かれると、そのビルドが次に記録を書くとき（遅くとも終了時）に `notify` を `true` に上げる |

`state` が `completed` でない結果は、成否の根拠にしない。前回のビルドの結果が残っているだけのことがある。

**終了の通知（`notify`）。** `build.py --notify` で始めたビルドは、記録に `notify: true` を残す。付けなければ `false`。終了を通知する側（Paseo の `unreal-tasks`）は、`notify` が `true` の記録だけを通知する。項目の無い古い記録も通知しない。

- 人が始めるビルド（Paseo のメニュー、`vscode-toolbox` が作る VS Code のタスク）は `--notify` を付ける。エージェントは、利用者に「終わったら通知して」と頼まれたときだけ付ける。
- `notify` は `params_hash` に入れない。そのため、人が始めたビルドもエージェントのビルドの結果を引き取れるし、その逆もできる。
- 相乗りしたビルドが `--notify` 付きなら、走っているビルドの記録の `notify` を `true` に上げる（`false` へは下げない）。記録を書くのは走っているビルドだけなので、相乗りした側は `notify-request.json` で頼む。頼むのは、そのビルドが自分の最後の編集より後に始まり、結果を引き取れる場合だけ。
- 取り消しの記録（`stop_build.py` がプロセスを終わらせた場合も、停止の依頼を読んだ `build.py` が自分で終えた場合も）にも `notify` は残る。
- Claude Code の `work-status-band` のトーストは `notify` を見ず、これまでどおり見ていたビルドの終了で出る。

これらのファイルを書くのは、このパックのスクリプトだけにする。読む側は書き換えない。
ビルドを止めたいときは、プロジェクトのルートで `stop_build.py` を実行する。

```bash
python "$HOME/.adf/bin/adf_launch.py" unreal-toolbox scripts/stop_build.py --started-at <記録の started_at> [--force] [--requested-by <名前>]
```

1 行の JSON（`{"outcome": "..."}`）を出す。

| `outcome` | 意味 |
|---|---|
| `not-running` | その開始時刻のビルドは、生きたプロセスでは動いていない |
| `requested` | リースを持つ（ほかのセッションが待っているかもしれない）ビルドなので、`stop-request.json` で止めるよう頼んだ。数秒で自分から終わり、リースを返す |
| `needs-force` | リースを持つが、停止の依頼を読まない古い `build.py` が始めたビルド。`--force` でしか止められない |
| `ended` | プロセスツリーを終わらせ、結果に `cancelled` を記録した。リースを持たないビルドと、`--force` を付けたときの動き |

`--force` でリースを持つビルドを止めると、リースは期限切れまで残る（ほかのセッションのビルドが最大 20 分待つ）。

### 2.4 ビルドの状態の読み方（表示側の契約）

§2.3 のファイルから「ビルドがいまどういう状態か」を決めるのは、`core/build-status.js` だけにする。
ビルドを表示するもの（Claude Code の `work-status-band`、Paseo の `unreal-tasks`、VS Code の `unreal-build-progress`）は、これを `imports.json` で取り込んで使い、状態を自分では決めない。
同じ記録は、どの表示でも同じ状態になる。

- ES モジュールの JavaScript で、型は JSDoc に書く。帯と Paseo は名前つきで import する。CommonJS の VS Code 拡張は `.mjs` の名前で取り込み、動的な `import()` で読む。
- 表示側が受け持つのは、ファイルを読むことと、下の「観測」を集めること（プロセスの確認、ファイルの更新時刻）だけ。

**観測（表示側が渡すもの）**

| 観測 | 中身 | 渡せないとき |
|---|---|---|
| 書き手が生きているか | 記録の `pid` のプロセスがあるか。`isWriterAlive(pid, probe)` に、プロセスを確かめる関数（Node なら `process.kill(pid, 0)`）を渡して求める。`EPERM` は生きている扱い | **不明**として渡す。帯（Claude Code の拡張モジュール）にはプロセスを確かめる手段が無いので、常に不明。`pid` の無い記録（古い `build.py` のもの）も不明 |
| 最後に動いた時刻 | `last-build.log` の更新時刻 | 無いものとして扱う（コンパイルの開始から数える） |
| 記録が変わった時刻 | `last-build.json` の更新時刻 | 死んだビルドを表示し続け、経過時間も数え続ける |

**状態**

| 状態 | 条件 |
|---|---|
| `succeeded` | `completed` で `succeeded: true` |
| `cancelled` | `completed` で `cancelled: true`（`stop_build.py` と `build.py` が書く）。止めたビルドは、コードの失敗としては扱わない |
| `failed` | それ以外の `completed`。`failure_stage` が `post_build_hook` なら、ビルド後フックの失敗として区別する |
| `interrupted` | `running` で、書き手が死んでいると分かった（エンジンの待ちの間も含む） |
| `waiting` | `running` で `engine_wait` があり、その鼓動（`updated_at`）が上限より新しい。上限は `heartbeat_seconds` の 6 拍分で、3 分より短くしない。鼓動が読めなければ、待ちとして信じる |
| `abandoned` | `running` で、コンパイルの開始（`build_started_at`、無ければ `started_at`）から 240 分を超えた（`build.py` 自身の上限）。生きている `pid` でも、ビルドが死んだあとに別のプロセスへ使い回されていることがあるため。待ちの間は、鼓動が止まっているときだけ当てはめる |
| `stalled` | `running` で、待ちの鼓動が止まった。または待ちではなく、最後に動いた時刻から 10 分以上たった |
| `running` | それ以外の `running` |

判定の順は、`completed` → 書き手が死んでいる → 待ち → 年齢（`abandoned`） → 沈黙（`stalled`）。

- **最後に動いた時刻**は、コンパイルの開始、今回のビルドの進捗（`build-progress.json` の `updated_at`）、ログの更新時刻のうち、最も新しいもの。
  **進捗の行がまだ出ていないビルドも、同じ規則で `stalled` になる。** 別のビルドが UnrealBuildTool の mutex を持っているとき、記録は `running`、プロセスは生きていて、`[n/m]` の行が出ないまま止まる。
  経過時間では区別できない（UnrealHeaderTool や makefile の確認で、正常でも数分黙ることがある）ので、ログが動いているかで区別する。
- **不明は疑う理由にしない。** 書き手が不明なら、時間の規則（`stalled`、`abandoned`）だけで判定する。プロセスが消えたビルドは、帯では `interrupted` にならず、ログが止まって 10 分で `stalled`、240 分で `abandoned` になる。
- 待ちの間のログは前回のビルドのもので、伸びないのが正常。待ちは鼓動で判定し、ログの時刻は使わない。
- 10 分と 240 分は既定値。VS Code の拡張は設定（`stalledAfterMinutes`、`staleAfterMinutes`）で変えられる。既定値はこの契約と同じにする。
- 終わったビルド（`interrupted`、`abandoned` を含む）を**いつまで表示するか**は、表示側が決める。帯は終了から 120 秒、Paseo は 1 時間（死んだビルドは記録が変わった時刻から）、VS Code は設定（既定は次のビルドまで）。

`tests/build-status-cases.js` が、どの表示も同じ状態にしなければならない記録の表を持つ。core のテストと、3 つの表示のテストが、それぞれ自分の読み方（ファイルの読み取り、プロセスの確認、時計）でこの表を通す。
プロセスを確かめられない帯は、書き手が死んでいる記録だけ、別の期待値（`expectedWithoutProcessCheck`）で確かめる。

## 3. 使い方

```bash
python "$HOME/.adf/bin/adf_launch.py" unreal-toolbox scripts/build.py [--engine-version 5.6] [--target-type Game --configuration Shipping] [--notify]
python "$HOME/.adf/bin/adf_launch.py" unreal-toolbox scripts/automation_test.py --test <パターン>
python "$HOME/.adf/bin/adf_launch.py" unreal-toolbox scripts/regenerate_project.py
```

スキルと役割の本文では、このコマンドを `{{adf:run unreal-toolbox:scripts/<スクリプト>}}` と書く。どのスクリプトも、UE プロジェクトのルートをカレントディレクトリにして実行する。オプションは各スクリプトの冒頭の説明にある。

エディタのタスクやほかのツールから呼ぶときも、スクリプトのパスではなくランチャーを呼ぶ。ランチャーを通さずに実行しても動くが、その場合は §4 のほかのパックとの連携が働かない。

## 4. ほかのパックとの関係

このパックは単独で動く。次の 2 つは、相手のパックが導入されているときだけ働く。

| 相手 | 使う場面 | 無いとき |
|---|---|---|
| session-coordination | ビルドとテストの前に「build」のリースを取り、同じ作業ツリーで別のセッションがバイナリを置き換えないようにする。同じエンジンを使う別プロジェクトのビルドとは「engine-build」のリースで順番を守る。走っているビルドが自分の変更を含んでいれば、その結果を引き取る | 何も取らずに、これまでどおり実行する |
| vscode-toolbox | VS Code 用のプロジェクトファイルを再生成したあと、ワークスペースの設定を復元する | 警告を出して、その部分だけ飛ばす |

- 相手のスクリプトは、ランチャーに名前で頼む（`pack_calls.py`）。相手がどこに導入されているかを、このパックは知らない。導入されているかどうかは、ランチャーの `--locate` で確かめる。
- ランチャーの所在は、ランチャーが環境変数 `ADF_LAUNCHER` で渡す。ランチャーを通さずに起動したスクリプトには相手を呼ぶ手段が無いので、連携なしで動く。
- セッションの識別子は、ランチャーが名前を挙げた環境変数（`ADF_SESSION_ID_VARIABLES`、`ADF_SESSION_PID_VARIABLES`）から読む。session-coordination のフックと同じ順で読むので、同じセッションのビルドとフックは同じ識別子になる。どれも無いとき（エディタのタスクや素のシェルから起動したとき）は、そのプロセスの間だけ通用する識別子を自分で作り、リースの取得と解放で同じものを使う。
- 連携はすべて「使えなければ使わない」で、連携が取れないことを理由にビルドやテストを止めない。

## 5. ハーネスによる違い

- 役割 `builder` は、ビルド前にエディタが起動しているかを確かめ、UAIP の MCP ツール（`uaip_get_editor_status`、`uaip_execute`）が使えるときだけ、自分のセッションが管理するエディタを安全に止める。そのツールを役割に許可する設定は、ハーネスの層（`harnesses/<harness>/overlays/unreal-toolbox.json`）にある。ツールが使えないハーネスでは、エディタが起動していればビルドを始めずに報告する。
- 役割 `source-explorer` と `api-history-explorer` は読み取り専用だが、ハーネスによっては強制されない。指示文にも「編集しない」と書いてある。
- スキル `explore-source` と `trace-api-history` を役割のサブエージェントとして直接起動する設定（Claude Code の `context: fork`）は overlay にある。その設定が無いハーネスでは、本文の指示に従って役割を起動する。
- Codex の既定のサンドボックス（`workspace-write`）の中では、UnrealBuildTool がワークスペースの外へ書き込めず、ビルドが何も出力せずに失敗する。ビルドと Automation Test のときだけサンドボックスを外して起動する、というルールを、ハーネスの層（`harnesses/codex/extensions/unreal-toolbox/rules/`）が Codex にだけ出す。UAIP の手引きの場所を示すルールも、同じ場所から Codex にだけ出る。

## 6. テスト

```bash
python -m unittest discover -s plugins/unreal-toolbox/tests
node --test plugins/unreal-toolbox/tests/build-status.test.ts
```

- `build-status.test.ts` は、`core/build-status.js` の判定と、§2.4 の記録の表を確かめる。表示側でも同じ表を通す（Paseo は `environments/paseo/tests/unreal-build-files.test.ts`、VS Code は `environments/vscode/tests/verify_build_progress.js`、帯は生成したプラグインのフォルダでの `claude plugin test .`）。

- `tests/scenarios/` は、コンパイラやエディタだけを差し替えて実物のスクリプトを動かすシナリオで、`tests/test_unreal_toolbox.py` が隔離した環境で 1 本ずつ実行する。
- ビルドの順番待ちと、テスト実行のリースのシナリオは、リポジトリにあるランチャーと session-coordination を一時的なユーザーデータ領域へ置いて、実物どうしで動かす。このパックだけを取り出した状態では、その 2 本は飛ばされる。
- `tests/test_stop_build.py` は、ビルドの代わりに実物のプロセスを 1 つ立てて、`stop_build.py` の 4 つの結果と、それぞれが記録に残すもの（取り消しの記録に `notify` が残ることを含む）を確かめる。
- 実際のエンジンでのビルドとテストは、このテストには含まれない。
