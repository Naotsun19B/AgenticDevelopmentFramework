# workflow

設計 → 実装 → テスト → 完了処理を、プロジェクトの `.agents/workflow/` に置く文書で進めるパック。進み具合はチェックボックス（`tasks.md` / `checks.md`）で、判断は判断ログ（`decisions.md`）と ADR で、まだ決めていないこととこれからやることは台帳（`decisions-tbd.md` / `backlog.md`）と作業順（`work-order.md`）で管理する。会話ではなくファイルが状態を持つので、スキルの間で会話を空にしても続きから進められる。

旧 `.ai-work/` と PascalCase は読み書きとも維持する。配置と版は独立している。新規の状態文書は [文書形式](references/document-format.md) の v2 に従い、項目直下の `status` で判定する。版指定なしは v1 のまま扱う。

移行と復元（`--restore`）は既定でプレビューし、`--apply` で適用する。原典の内部構造を保持し、Git 除外・名前の衝突・リンク・外部参照を検査する。Git ではバックアップを Git 管理ディレクトリ内に保存する。詳しくは [移行と復元](references/document-format.md#明示的な移行) を参照。

## 1. 構成

| スキル | 内容 |
|---|---|
| `migrate` | 文書と外部参照の移行・復元、追加編集の競合検査、復元後の LFS 確認 |
| `init` | プロジェクトに `AGENTS.md` と `.agents/workflow/` の骨格を展開する |
| `discuss-draft` | 要求を整理して調査し、規模のルート（Full / Lite / Direct）を決めて最初の文書を作る |
| `finalize-draft` | ドラフトと回答を統合し、設計書（`architecture.md`）と振る舞い仕様書（`behavior.md`）を作る |
| `plan-tasks` / `plan-checks` | 設計書から、実装タスク（`tasks.md`）とテスト項目（`checks.md`）を作る |
| `implement` | lead として worker にタスクを委譲し、ビルドとスタイルを確かめながら実装する |
| `test` | `checks.md` に沿ってテストし、失敗は原因を調べてから直す |
| `sync-understanding` | 合意した内容と人の認識を、短い確認でそろえる |
| `make-report` | 完了処理（ADR への昇格、台帳と作業順の更新、中間文書の削除） |
| `quick-fix` | 小さな修正を、`notes.md` 1 枚で実装からテストまで 1 回で行う |
| `decide` | 未決事項（D-###）を、実装を伴わずに決めて ADR に固定する |
| `draft-spec` | 横断仕様（`.agents/workflow/specs/`）を起草・改訂する |
| `plan-work-order` | 作業順（`work-order.md`）を組む・組み直す |
| `status` | 進行中の機能の現在地を表示する（読み取りのみ） |
| `set-delegation` | 作業を外部の作業者へ渡すかを表示・変更する（§3） |
| `promote-memory` | エージェントのメモリ機能に溜まった知識を、承認されたものだけ長く読まれる場所へ移す（§4） |

- 役割: `task-planner`（`tasks.md` の作成）、`check-planner`（`checks.md` の作成）、`impl-worker`（担当タスクの実装と、判断の記録）。
- スクリプト: `decisions_registry.py`（台帳と作業順の読み書き。`work_order.py` と `markdown_regions.py` を使う）、`understanding_sync.py`（認識同期の記録）、`render_behavior_html.py`（`behavior.md` の HTML 化）、`delegation.py`（§3）、`memory_inventory.py`（§4）、`work_item_title.py`（セッションの題名。§6）、`core/ai-work-parser.js`（`.agents/workflow/` を読んで一覧にする。表示側の拡張が使う）。
- 参照文書（`references/`）: `round-model.md`（ラウンドの進め方、停止の基準、完了報告の書式）、`behavior-doc.md`（文書の役割と連鎖更新）、`understanding-sync.md`、`routes.md`（規模のルート）、`grilling.md`（質問の組み立て方）、`delegation.md`（§3）。`templates/` は `init` が展開するテンプレートで、`draft-spec` と `plan-work-order` も読む。

### Features の表示名

Paseo と VS Code の Features は `b-084-improve-ui` を `B-084-ImproveUI` と表示する。
フォルダ名、コマンドの引数、Q&A の照合には元の名前を使う。
略語や固有名詞を追加するときは [共通辞書](core/feature-names/words.json) に
`"ios": "iOS"` のようにハイフンで区切った小文字の単語と表示表記を追記し、対象の環境に再デプロイする。

## 2. このパックが置くファイル

| 場所 | 内容 |
|---|---|
| `<プロジェクト>/AGENTS.md` | プロジェクト指示ファイル（`init` が作る。既存の指示ファイルがあれば並置しない） |
| `<プロジェクト>/.agents/workflow/knowledge/` | 概要、用語、台帳（`decisions-tbd.md` / `backlog.md`）、作業順、アーカイブ |
| `<プロジェクト>/.agents/workflow/adrs/` | 決定の記録 |
| `<プロジェクト>/.agents/workflow/features/<機能名>/` | 進行中の機能の文書。完了処理で削除する |
| `<プロジェクト>/.agents/workflow/specs/` | 横断仕様（選んだプロジェクトだけ） |

外部への移譲の設定（§3）は、このパックではなく peer パックの設定ファイルに置かれる。

ユーザーデータ領域は、環境変数 `ADF_HOME` が指すディレクトリ。既定ではホームディレクトリの `.adf`。

台帳と `understanding.md` は、スクリプト経由でだけ書き換える（番号の採番と整合の検査をスクリプトが行うため）。

## 3. 外部への移譲

一部の作業は、いま動いているエージェントとは別のエージェント（外部の作業者）へ渡せる。渡すかどうかは利用者が決め、`set-delegation` スキルで変える。**何も設定していなければ、どの分野も渡さない。**

| 分野 | 渡す作業 |
|---|---|
| `build` | `implement` の、UE 以外のプロジェクトのビルド検証と最小修正 |
| `test` | `test` の、コマンド実行とコード確認の項目 |
| `fix` | `test` の、範囲が明確な 1〜2 ファイルの小修正 |

- 外部の作業者を選んで起動するのは peer パック（任意のパック）で、このパックは分野と方針だけを持つ。分野は peer パックの用途 `workflow-build` / `workflow-test` / `workflow-fix` に当たり、分野ごとに相手とオン・オフを持つ。`set self` で相手を外しても、オン・オフの組み合わせは残る。`set` は、3 つの用途の相手と、依頼元のハーネスごとの上書き（`byHarness.<ハーネス>.peer`）の相手を、peer パックの `set-routing` で 1 回に書き換える（上書きの相手が残ると、そのハーネスからは `set` が効かないため。上書きの「同じハーネスを許すか」は残す）。書いたあと、分野とハーネスごとに `worker` と同じ判定を `effective` の行に出し、指定と違う外部の作業者へ渡る分野が残れば `warning` の行を出して終了コード 1 で終わる。
- 判定は `delegation.py worker <分野> --host <ハーネス>` が行い、`external <名前>` と答えたときだけ渡す。外部の作業者は、既定では自分と同じ種類のエージェントからは使われない（peer パックの設定で分野ごとに許せる）。peer パックが無いとき・コマンドが見つからないとき・失敗したときは、自分の側で行う。
- 依頼は `delegation.py run <分野> ... --scope <パス>` で、実行パケット（Goal / Scope / Constraints / Steps（任意）/ Output Required）を標準入力で渡す。答えは、外部の作業者の最後の応答、依頼の前後で変わったファイルの要約（`--scope` の外の変更とコミットの有無を含む）、実行の記録の場所の 3 つ。手順と読み方は `references/delegation.md`。
- 外部の作業者は、peer パックの設定にある書き込みの引数で起動される。プロジェクトのフォルダの外へ書く作業は渡さない。外部の作業者が失敗したら、その作業を自分の側でやり直す。
- 起動するコマンドと引数（相手の定義）は peer パックの設定に書く。書き方は peer パックの README。
- レビューの第二意見（`discuss-draft` と `finalize-draft`）は、この設定ではなく code-review パックの設定（実体は peer パックの用途 `opinion-code-review`。設定に無い値は `opinion` を継ぐ）に従う。

## 4. メモリの昇格

エージェントのメモリ機能に保存された知識は、そのエージェントが、その PC で読むだけで、エージェントを替えると読まれない。
`promote-memory` スキルは、メモを 1 件ずつ分類して行き先の候補を付け、利用者が承認したものだけを移す。

| 分類 | 行き先 |
|---|---|
| 個人のルール（毎回守られないと困るもの） | `<ユーザーデータ領域>/knowledge/rules.md`。ある場面でだけ要るものは `knowledge/rules/<slug>.md` と、`rules.md` の「場面のルール」の 1 行 |
| 個人の教訓（必要なときに読めばよいもの） | `<ユーザーデータ領域>/knowledge/lessons/<カテゴリ>/<slug>.md` と、そのカテゴリの目次 `<カテゴリ>/index.md` の 1 行（ルートの索引 `lessons/index.md` にはカテゴリだけを書く） |
| プロジェクト固有 | そのプロジェクトの指示ファイルと `.agents/workflow/knowledge/`（いま開いているプロジェクトの分だけ書く） |
| エージェント固有のもの、利用者個人のこと（決まりでも教訓でもないもの） | そのまま |
| 古くなったもの、行き先にすでにあるもの | 削除 |

- `knowledge/` のルールと教訓の索引は、ADF のデプロイが、どのエージェントの指示ファイルにも出す（`docs/deploy.md` §4.3.1）。
- メモのある場所は、`memory_inventory.py` が、ランチャーの渡す環境変数 `ADF_MEMORY_DIRECTORIES` から知る（`docs/conventions.md` §6）。変数が無ければ、推測せずに終了コード 1 で終わる。
- 最初の一覧は、フォルダごとのファイルの数だけで、中を読まない。中を読むのは、利用者が対象に含めたフォルダだけ。業務に由来するプロジェクトのメモは、個人の知識へ上げない。
- 読めるメモの形: 先頭に front matter（`---` で挟んだ部分）を持つ Markdown。`name`、`description`、種類（`metadata.type` か `type`）を一覧に出す。front matter の無い Markdown（索引など）は、メモとして扱わない。Claude Code のメモリのフォルダで確かめた。

## 5. ほかのパックとの関係

このパックは単独で動く。次は、相手のパックが導入されているときだけ働く。

| 相手 | 使う場面 | 無いとき |
|---|---|---|
| code-review | 設計のレビュー（`design-critic` と第二意見） | 自己レビューで代える（第二意見の反証役 `adversarial-critic` も code-review パックの役割なので使えない） |
| peer | 作業の移譲（§3）。第二意見の外部のレビュアーも、code-review パック経由でこのパックが起動する | どの分野も自分の側で行う。第二意見は `adversarial-critic` が担う |
| code-style | 実装とテストのあとの、スタイルの機械判定と監査 | 判定を飛ばし、未検証と報告する |
| debugging | テストの失敗と、実装で 3 回失敗した箇所の原因の調査 | 同じ方針（直す前に原因を特定、3 回で打ち切り）で自分で調べる |
| git-workflow | 完了処理のあとのコミットの案内 | 案内だけが意味を持たなくなる |
| unreal-toolbox | UE プロジェクトのビルド、AutomationTest、エンジンソースの調査 | UE プロジェクトのビルド検証とテストを委譲できない |
| unreal-plugin-release | `versioning-policy.md` を読むスキルの案内 | 案内だけが意味を持たなくなる |

UE プロジェクトでエディタを操作する作業（`手段: UAIP` のタスク、UAIP を使うテスト項目）は、UAIP の MCP サーバーが接続されている場合だけ行う。

## 6. ハーネスによる違い

- ユーザーへの質問は、質問用のツールがあるハーネスではそのツールで、無いハーネスでは選択肢を応答の本文に示して回答を受ける。
- 完了報告の「次の推奨コマンド」は、そのハーネスでのスキルの呼び出し形で書かれる。会話を空にするコマンドは `/clear` と書いてあり、名前が違うハーネスでは読み替える。
- 役割 `impl-worker` と各スキルに許可するツールの一覧、役割の権限の扱いは、ハーネスの層（`harnesses/<harness>/overlays/workflow.json`）にある。
- **セッションの題名**: スキルの引数にある B-### / D-### や機能名を、セッションやエージェントの名前にする。題名を決めるのは `work_item_title.py` の 1 か所で、それを見せる側が呼ぶ。
  - 呼ぶ側は、ハーネスごとに違うスキルの呼び出しの書き方（`/workflow:decide`、`$workflow:decide`）を外し、スキル名と、その後ろの文字列だけを渡す。

    ```bash
    python work_item_title.py --skill=decide --cwd=<セッションの作業ディレクトリ> --arguments="D-034"
    ```

    答えは 1 行の JSON で、`{"title": "D-034"}` か、名前を変えないときの `{"title": null}`。番号の無い機能名は、その機能のフォルダ（`.agents/workflow/features/<機能名>/`）があるときだけ題名になる。
  - Claude Code では、プロンプトの送信時のフック（`harnesses/claude/extensions/workflow/`）が、Claude Code だけが持つ出力でセッションの題名にする。ほかのハーネスのセッションの題名は変わらない。
  - Paseo では、Paseo プラグイン `work-item-title`（`environments/paseo/plugins/work-item-title/`）が、どの種類のエージェントでも、エージェントの名前を変える。Claude Code のフックは Paseo のエージェントの名前を変えない（二重に変えないため）。プラグインを止めれば、Paseo の名前は変わらない。
- 次は Claude Code だけが持つ仕組みに頼るので、Claude Code の層（`harnesses/claude/extensions/workflow/`）にある。ほかのハーネスでは働かない。
  - **worker の文脈の見張り**: `impl-worker` の文脈が大きくなったら、区切りのよいところで引き継ぎを書いて返すよう知らせる。知らせが無いハーネスでは、worker は文脈の大きさを知らないまま続ける。
- 書き込み前の規約チェック（code-style パックの Claude Code 向けの拡張）が無いハーネスでは、規約を読まずに書いても止められない。そのため、スタイルの機械判定はどのハーネスでも省略しない手順にしてある。

## 7. テスト

```bash
python -m unittest discover -s plugins/workflow/tests
python -m unittest discover -s harnesses/claude/extensions/workflow/tests
```

どちらも、ハーネスも外部の作業者も起動せずに走る。`test_understanding_sync.py` は一時フォルダに Git リポジトリを作るので、`git` が要る。`test_delegation.py` は peer パックの代わりに偽のランチャーを一時フォルダに置き、`delegation.py` が渡す引数と標準入出力・終了コードの受け渡しを確かめる（相手の選択そのものは peer パックのテストが確かめる）。`set` のあとの `worker` だけは、このリポジトリの peer パックを一時のユーザーデータ領域（`ADF_HOME`）で実際に動かし、上書きが無いときとあるときに、分野とハーネスごとの答えが指定どおりになることを確かめる。
