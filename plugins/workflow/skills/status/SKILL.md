---
name: status
description: |
  進行中機能の現在地を読み取り専用で表示する。Features の一覧、チェックボックス集計、直近の判断ログ、作業順（WorkOrder）の現在の段階、次の推奨コマンドを報告する。
  トリガー: "status", "現在地", "進捗確認", "どこまで進んだ"
---

先に `{{adf:reference workflow:document-format.md}}` を読む。以下の旧パス・書式例は論理名として扱い、実際の読み書きと検証には同文書の配置・版別の規則を優先する。

# Status

進行中の機能開発の現在地を報告する。**完全に読み取り専用** — このスキルは一切のファイルを作成・変更しない（チェックの補正もしない。それは implement / test の起動時リコンシリエーションの責務）。

## Step 1: 対象の解決

- 引数からプロジェクトルートを確定（無ければカレント）。機能名指定があればその機能のみ、無ければ `.ai-work/Features/` 配下の全機能を対象にする
- `.ai-work/` 自体が無い場合: 「workflow 未初期化のプロジェクトです」と報告し、`{{adf:skill workflow:init}}` を【次の推奨コマンド】の書式（Step 4 の末尾と同じ）で示して終了
- `Features/` が空/不在の場合: 進行中機能なしと報告し、`.ai-work/ADRs/` の件数と最新数件・`Knowledge/DecisionsTbd.md` の未決件数・`Knowledge/Backlog.md` の未着手件数（あれば）と、Step 2b の作業順・Step 2c の横断仕様だけ添えて終了。次の候補は作業順の次の一手を挙げる。`WorkOrder.md` が無いプロジェクトに限り、未着手の B-### のうち P0 / P1 のものを次の候補として挙げる。候補のコマンドは Step 4 の末尾と同じく【次の推奨コマンド】の書式で示す

## Step 2: 機能ごとの状態収集

先にプロジェクトルートで `{{adf:run workflow:scripts/documents.py}} status` を実行する。Features パネルと共通の集計で、機能ごとにルート種別、作業、確認、判断を返す。作業・確認は総数、完了、失敗、対象外と環境外の合計、手動待ち、保留、ID と状態の組の順。v2 はこの状態を使い、下記の本文検索は v1 だけに適用する。形式エラーは対象の文書と行を報告する。

各機能ディレクトリについて以下を集める（存在するものだけ。ファイル全文を読む必要はなく Grep 集計を優先する）:

- **ルート**: `{{adf:reference workflow:routes.md}}` §3 の判定順で Full / Lite / Direct を決める
- **存在ドキュメント**: Draft / Architecture / Behavior(+.html) / Tasks / Checks / Decisions / Journals / Notes の有無
- **Notes.md**（Direct）: `## 作業` 配下を Tasks、`## 確認` 配下を Checks と同じ規則で集計する。DEC は `## 判断` 配下の `### DEC-` 見出し。冒頭メタに `**仕様書**:` 行があれば、その機能は**横断仕様の起草**（`{{adf:skill workflow:draft-spec}}`）なので、仕様書のパスと冒頭の状態行（`> 状態:`）も集める
- **Tasks.md**: `- [x]` / `- [ ]` の件数（タスク T-### とゲート G-### を分けて集計）、未完 Phase、**未処理の要実装マーカー（`<!-- 要実装:`）の件数**
- **Checks.md**: チェック済み / 未実行 / `結果: Fail` を含む行 / `手動確認待ち` の件数、**未処理の要追補マーカー（`<!-- 要追補:`）の件数**、および終端状態の件数（`結果: 保留` / `結果: 対象外` / `結果: 環境外[` を分けて数える。**`環境外` は理由コード別に内訳を出す** — 「何が揃えば消えるのか」は件数の合計からは読めない）
- **Decisions.md**: 総 DEC 数と末尾 2〜3 件のタイトル
- **Understanding Sync**（Tasks.md がある Full / Lite）: `cd "<プロジェクトルート>" && {{adf:run workflow:scripts/understanding_sync.py}} gate <機能名>` の `status` と、チェックポイントの状態（読み取りのみ）
- **git**: `git log --oneline -5`（プロジェクト全体の直近動向として1回だけ）

## Step 2b: 作業順（`Knowledge/WorkOrder.md` がある場合）

プロジェクト全体の次の一手は作業順から読む。現在地は手で書かれた節からではなく、スクリプトで導出する（読み取りのみ）:

```bash
cd "<プロジェクトルート>" && {{adf:run workflow:scripts/decisions_registry.py}} work-order
```

出力の `current stage` が現在の段階、`next` がいま着手できる行（段階内で最初の未チェックの行と、`（並行可）` の行）、`->` がその行の推奨コマンド、`unplaced` が置き場所の決まっていない項目。
`-> in progress as ...` の行は、Step 2 で集めたその機能の次の一手を優先する。

あわせて `decisions_registry.py audit` を 1 回実行し、違反があれば報告に「※要リコンシリエーション」として件数と要点を載せる（`--fix` は付けない。このスキルは読み取り専用）。

## Step 2c: 横断仕様（`.ai-work/Specs/` がある場合）

`Specs/` 直下の `README.md` 以外の `*.md` を Glob で集め、それぞれの冒頭の状態行（`> 状態:` で始まる行）を Grep で読む（読み取りのみ）。

- 状態を「承認済み」「承認待ち」「その他」に分けて数え、仕様書ごとに 1 行（ファイル名と状態）で並べる
- README §5 の目次に載っているがファイルの無い仕様書は「未着手」として件数だけ数える（目次の表の `| 01 |` のような行の数と、ファイルの数の差。数え方が README の書式に合わなければ件数を出さず、その旨を書く）
- `Specs/` が無ければこの Step と報告の節を省く

## Step 3: 次の推奨コマンドの推定

機能ごとに、存在ドキュメントと集計から次の一手を推定する:

推奨コマンドは**すべて `<プロジェクトルート> <機能名>` の引数形式**で提示する（plan-tasks / plan-checks もこの形式を受ける）。

| 状態 | 推奨 |
|---|---|
| Draft のみ | `{{adf:skill workflow:finalize-draft}}`（未確定事項は finalize-draft の質問セッションが回収する） |
| Architecture / Behavior あり、Tasks なし | `{{adf:skill workflow:plan-tasks}}`（Checks も無ければ `{{adf:skill workflow:plan-checks}}` も） |
| Tasks.md に要実装マーカー（`<!-- 要実装:`）が残っている | `{{adf:skill workflow:plan-tasks}}`（テストラウンドが差し戻した実装作業が未反映） |
| Checks.md に要追補マーカー（`<!-- 要追補:`）が残っている | `{{adf:skill workflow:plan-checks}}`（実装ラウンドが依頼したテスト追補が未反映） |
| Tasks に未完タスクあり | `{{adf:skill workflow:implement}}` |
| Tasks 全完了、Understanding Sync の `gate` が `ok` でない | `{{adf:skill workflow:sync-understanding}}`（`{{adf:skill workflow:test}}` の開始ゲートでも処理される） |
| Tasks 全完了、Checks に未実行 / Fail あり | `{{adf:skill workflow:test}}` |
| Tasks / Checks とも全完了（手動確認待ちのみ含む） | `{{adf:skill workflow:make-report}}` |

表は**上から順に判定**する（両方のマーカーが残っている場合は `{{adf:skill workflow:plan-tasks}}` を先に提示し、`{{adf:skill workflow:plan-checks}}` は次の一手として添える）。

Lite / Direct は上の表の代わりに次で判定する:

| ルート | 状態 | 推奨 |
|---|---|---|
| Lite | Tasks に未完タスクあり、または Tasks 全完了で Checks.md が無い（implement が最後に作る） | `{{adf:skill workflow:implement}}` |
| Lite | Understanding Sync の `gate` が `ok` でない | `{{adf:skill workflow:sync-understanding}}`（`{{adf:skill workflow:test}}` の開始ゲートでも処理される） |
| Lite | Checks に未実行 / Fail あり | `{{adf:skill workflow:test}}` |
| Lite | Tasks / Checks とも全完了 | `{{adf:skill workflow:make-report}}` |
| Direct（`**仕様書**:` 行あり） | `## 作業` か `## 確認` に未完了あり | `{{adf:skill workflow:draft-spec}}` |
| Direct | `## 作業` か `## 確認` に未完了あり | `{{adf:skill workflow:quick-fix}}` |
| Direct | 両方とも全完了 | `{{adf:skill workflow:make-report}}` |

## Step 4: 報告

````
## Workflow Status: <プロジェクト名>

### <機能名>（Lite / Direct のときは「（Lite）」のように添える）
- ドキュメント: Draft ✓ / Architecture ✓ / Behavior ✓ / Tasks ✓ / Checks —
- 実装: 7/10 タスク完了（Phase 2 進行中、ゲート 1/3）※未処理の要実装マーカーがあれば「要実装マーカー N 件」を添える
- テスト: 12 項目中 Pass 8 / Fail 1 / 未実行 2 / 手動確認待ち 1
- 認識同期: R-002 pending（R-001 completed）※Understanding.md が無ければ行ごと省く
- 直近の判断: DEC-014 <タイトル> / DEC-013 <タイトル>
- 次の一手: {{adf:skill workflow:implement}} <ルート> <機能名>

（機能が複数あれば繰り返し）

### プロジェクト全体
- 直近コミット: <git log 要約>
- 未決事項（DecisionsTbd）: 未決 N 件（P0: n / P1: n / P2: n）※ファイルがあれば
- 未着手の作業（Backlog）: N 件（P0: n / P1: n / P2: n / P3: n）※ファイルがあれば

### 作業順（WorkOrder.md があれば）
- 現在の段階: <段階名>（n / m 完了）
- 次の一手: <行> → <推奨コマンド>（並行可の行があれば続けて挙げる）
- 未配置: N 件（1 件以上なら `{{adf:skill workflow:plan-work-order}}` で配置を勧める）

### 横断仕様（Specs/ があれば）
- 承認済み n / 承認待ち n / その他 n（目次にあって未着手 n）
- <ファイル名>: <状態行>（仕様書ごとに 1 行）

【次の推奨コマンド】
```
<いちばん先に進めるべき次の一手のコマンド 1 つ。引数は実際の値>
```
【ほかの候補】
```
<ほかの機能や作業順の次の一手のコマンド。1 行 1 候補。無ければ見出しごと省く>
```
````

報告の最後には、上のとおり【次の推奨コマンド】のコードブロックを置く（書式は `{{adf:reference workflow:round-model.md}}`「次の推奨コマンドの書式」）。「次の一手」の行に書いたコマンドを、ブロックの外で勧めて終えない。

- 推奨は、作業順（WorkOrder.md）があればその次の一手、無ければ進行中の機能のうち最も進んでいるものの次の一手にする
- 引数は Step 3 の形式（`"<プロジェクトルート>" <機能名>`）で、実際の値を書く
- `/clear` を 1 行目に付けるかは `{{adf:reference workflow:round-model.md}}`「スキル間の /clear」の条件で決める
- 勧める次の一手が無ければ（進行中の機能も作業順の行も無い）、見出しを書かない

## 禁止事項

- ファイルの作成・編集・削除（Write / Edit は allowed-tools からも外してある）
- チェックボックスや結果行の「修正」（気づいた不整合は報告に「※要リコンシリエーション」として記載するだけに留める）
