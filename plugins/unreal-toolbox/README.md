# unreal-toolbox

Unreal Engine の C++ プロジェクトを対象にした開発支援のパック。ビルドの検証、AutomationTest の実行、エンジンソースの調査、API の変更履歴の調査、Clang 向けの静的検査、プロジェクトファイルの再生成を扱う。

Windows と、Epic Games Launcher で導入したエンジン（Windows Registry に登録されるもの）を前提にしている。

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
| `lint_clang_source_issues.py` | Clang 向けの静的検査 |
| `pack_calls.py` | ほかのパックのスクリプトの呼び出しと、セッションの識別（§4） |

`rules/` には、スキルを呼ばなくてもどのセッションも読むルールがある。

| ルール | 内容 |
|---|---|
| `ue-development.md` | 真実のソースの優先順、生成ディレクトリ、ビルドと再生成が必須になる変更 |
| `source-exploration.md` | エンジンのソースの調査を役割 `source-explorer` へ委譲する基準と、依頼の粒度 |
| `msvc-linking.md` | DLL エクスポートの不備によるリンクエラーを防ぐ書き方 |

## 2. このパックが置くファイル

### 2.1 プロジェクトのキャッシュ

`<プロジェクト>/.claude/ue-project-cache.json`。`.uproject` と UnrealBuildTool の所在、ビルドターゲット、ビルド後フック（`post_build_hooks`）を持つ。無ければ `build.py` と `automation_test.py` が自動で作る。

フォルダ名は特定のハーネスに由来するが、このファイルはプロジェクトの側にあり、エディタのタスク、ADE のプラグイン、session-coordination のフックなど、このパックの外からも読まれている。場所を変えるなら読む側すべてと同時に変える必要があるので、いまはこの場所のままにしている。

### 2.2 PC 全体で共有する設定

ユーザーデータ領域（環境変数 `ADF_HOME` が指すディレクトリ。既定ではホームディレクトリの `.adf`）の `config/unreal-toolbox.json`。

| キー | 内容 |
|---|---|
| `ue_git_repo` | Unreal Engine の Git リポジトリのローカルパス。あれば `api_since_finder.py` はタグから全版を調べる。無ければ導入済みの版だけを調べる |

### 2.3 ビルドの状態（ほかのツールが読む契約）

`build.py` は、プロジェクトの `Saved/UnrealToolbox/` に固定名のファイルを書く。パスが変わらないので、読む側は実行時にパスを組み立てなくてよい。エディタの拡張や ADE のプラグインがこれを読んで進み具合を表示するので、名前と意味を変えるときは読む側も合わせる。

| ファイル | 内容 |
|---|---|
| `last-build.json` | ビルドの結果。`state`（`running` / `completed`）、`exit_code`、`succeeded`、`errors`、`warning_count`、`log_tail`、`log_path`、開始時刻と所要時間。別のビルドがエンジンを使っている間は `engine_wait`（待ちの開始、20 秒ごとの更新時刻、保持者の用途・期限・進み具合）を持ち、コンパイルが始まると `build_started_at` と `engine_wait_seconds` に置き換わる。`notify`（真偽値）は、終了を通知してほしいビルドかどうか（下記） |
| `last-build.log` | ビルドの全文ログ |
| `build-progress.json` | UnrealBuildTool が最後に出した `[done/total]` の行。2 秒ごとに書き換わる |
| `stop-request.json` | ビルドを止める依頼。`{"pid": <build.py の pid>}` が書かれると、`build.py` がビルドを終わらせ、結果に `cancelled` を記録する。書くのは `stop_build.py`（下記） |
| `notify-request.json` | 走っているビルドに相乗りした `--notify` 付きの `build.py` が、そのビルドに終了の通知を頼む依頼。`{"pid": <走っているビルドの pid>}` が書かれると、そのビルドが次に記録を書くとき（遅くとも終了時）に `notify` を `true` に上げる |

`state` が `completed` でない結果は、成否の根拠にしない。前回のビルドの結果が残っているだけのことがある。

**終了の通知（`notify`）。** `build.py --notify` で始めたビルドは、記録に `notify: true` を残す。付けなければ `false`。終了を通知する側（Paseo の `unreal-build`）は、`notify` が `true` の記録だけを通知する。項目の無い古い記録も通知しない。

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

## 6. テスト

```bash
python -m unittest discover -s plugins/unreal-toolbox/tests
```

- `tests/scenarios/` は、コンパイラやエディタだけを差し替えて実物のスクリプトを動かすシナリオで、`tests/test_unreal_toolbox.py` が隔離した環境で 1 本ずつ実行する。
- ビルドの順番待ちと、テスト実行のリースのシナリオは、リポジトリにあるランチャーと session-coordination を一時的なユーザーデータ領域へ置いて、実物どうしで動かす。このパックだけを取り出した状態では、その 2 本は飛ばされる。
- `tests/test_stop_build.py` は、ビルドの代わりに実物のプロセスを 1 つ立てて、`stop_build.py` の 4 つの結果と、それぞれが記録に残すもの（取り消しの記録に `notify` が残ることを含む）を確かめる。
- 実際のエンジンでのビルドとテストは、このテストには含まれない。
