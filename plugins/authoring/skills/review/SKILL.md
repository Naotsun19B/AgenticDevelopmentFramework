---
name: review
description: |
  記事の原稿を、主張（intent-critic）・熱量と語り口（voice-critic）・可読性（editor）・事実と公開範囲（fact-checker）の 4 観点で独立にレビューする。Intent が無い原稿だけのレビューでは、原意への忠実性を判定不能とする。原稿を書き換えない。著者が記事ごとに許可したときだけ、peer で外部の第二意見も取る。
  トリガー: "記事をレビュー", "原稿を見て", "authoring review", "原稿の監査"
---

# Review

原稿が著者の意思を運んでいるか、読者に読める形かを、執筆者とは別のレビュアーに監査させる。**このスキルは原稿を書き換えない。** 書くのは `review.md`（work があるとき）だけ。

始める前に `{{adf:reference authoring:authoring-principles.md}}`、`{{adf:reference authoring:review-criteria.md}}`、`{{adf:reference authoring:formats.md}}`、`{{adf:reference authoring:work-handling.md}}` を読む。

## Step 1: 対象と種類を決める

{{adf:arguments}} から、work の ID か原稿のパス、範囲（全文か、章・段落）、外部レビューの依頼（`--external`、または「外部にも見せて」などの依頼）を読み取る。

| 対象 | 種類 | 書くもの |
|---|---|---|
| work で、却下でない Intent がある | `完全` | `review.md` と、レビューの記録 |
| work で、Intent が無い（既存の原稿から作った work など） | `原稿のみ` | `review.md` と、レビューの記録 |
| work の無い原稿のファイル | `原稿のみ` | **何も書かない**。結果は会話で報告する |

work のときは `{{adf:reference authoring:work-handling.md}}` に従って印を取り、`check <work-id> --stage review` を実行する。エラーがあればレビューせずに報告する。

## Step 2: 4 観点のレビュー（並列）

次の 4 つの役割を並列に起動する。どれも読み取り専用。

- `{{adf:role authoring:intent-critic}}`
- `{{adf:role authoring:voice-critic}}`
- `{{adf:role authoring:editor}}`
- `{{adf:role authoring:fact-checker}}`

依頼文に入れるのは、原稿の絶対パス、work のフォルダの絶対パス（無ければ「なし」）、Profile のパス（`profile-paths` で見て、あるものだけ）、範囲、fact-checker には外部の調べものの可否（素材に `非公開` が無いか著者が許したとき `可`、それ以外は `不可`）だけ。**ほかのレビュアーの結論、執筆者の自己評価、こちらの見立ては書かない**（独立性を保つため）。

役割を起動できないとき（そのハーネスや状況に仕組みが無い）は、4 つの観点を順に自分で行い、`実施: 自己レビュー` とする。報告で独立レビューではないと伝える。

## Step 3: 外部の第二意見（任意。Step 2 と並列）

外部のレビューは、著者が求めたときだけ行う。peer の設定があるだけでは許可とみなさない。work が無い原稿では行わない（許可を記録する場所が無いため）。

1. 相手を確かめる: `{{adf:run peer:scripts/peer.py}} choose --use opinion --mode read --host {{adf:harness}}`。出力が `external <名前>` でなければ（`none (...)`、peer パックが無くてコマンドが失敗した）、外部レビューは `未実施` として理由を報告に書き、Step 2 の結果だけで進める。
2. 許可を確かめる: `status <work-id>` の external の行を見る。`current` で相手が同じなら 3 へ。`none` か `stale`（Brief・Sources・Intent が許可の後に変わった）か相手が違うなら、`{{adf:ask}}` で著者に確かめる。質問には次を書く:
   - 相手の名前と、相手はその提供者へ内容を送ること。相手が記録（ログ）を残しうること。
   - 渡すファイルの候補（原稿だけ / 原稿と Intent / 原稿・Intent・Brief）。Sources は要約に非公開の情報が残りうるので、既定の候補に入れない。
   - 渡すのは一時フォルダへ写したファイルだけだが、相手が読み取り専用の範囲でほかのファイルを読める作りかは相手しだいで、この仕組みでは防げないこと。
   著者が許可したら `external grant <work-id> --peer <名前> --artifacts <種類,...> --statement "<著者の答えをそのまま>"`。許可しなければ `未実施`。
3. 渡す: `external stage <work-id>` で一時フォルダを作る（出力の `stage:` の行がフォルダ）。次をバックグラウンドで実行し、完了を待つ。

   ```bash
   {{adf:run peer:scripts/peer.py}} run --use opinion --mode read --host {{adf:harness}} --project-root "<stage のフォルダ>" --peer <名前> << 'PEER_PROMPT'
   <依頼文>
   PEER_PROMPT
   ```

   依頼文には、このフォルダのファイルだけを読むこと、4 観点（主張・熱量と語り口・可読性・事実と公開範囲）と重大度（BLOCKER / MAJOR / MINOR / SUGGESTION）の定義の要約（`{{adf:reference authoring:review-criteria.md}}` §1〜§3 から）、指摘ごとに箇所・該当表現・理由・修正案を返すこと、フォルダの外を読まず検索もしないこと、ファイルを作成・編集・削除しないことを書く。Step 2 の結果とこちらの見立ては書かない。
4. 終わったら `external clean "<stage のフォルダ>"` で片付ける（失敗しても片付ける）。
5. 結果の読み方は `{{adf:skill peer:ask}}` と同じ: 終了コードが 0 でない、`stopped after` がある、`(no last message; see output.log)` は失敗。`--- warning: the work tree changed ...` の節は指摘ではなく、そのまま著者に伝える。失敗は `外部: <名前>（失敗）` と記録の場所を書き、成功したことにしない。外部の結論で Step 2 のレビュアーの結論を置き換えない。

## Step 4: 統合して review.md を書く

1. 全レビュアーの指摘を合わせ、同じ内容は 1 つにまとめる。各指摘の「指摘元」にレビュアー（外部なら `外部: <名前>`）を書く。
2. ぶつかる指摘は `{{adf:reference authoring:review-criteria.md}}` §5 の順で解く。読みやすさのために確かめた主張を弱める案は採らず、原意を保つ別案を修正案にするか、著者の判断が要るとして `著者確認待ち` にする。
3. 評価の 5 軸を決める。種類が `原稿のみ` なら、主張と熱量の忠実性は `判定不能`。
4. work があるときは `review.md` を書く（`{{adf:reference authoring:formats.md}}` §8）。
   - すでに `review.md` があるとき（推敲の後の再レビュー）は、前の指摘の ID を変えずに、直っていれば `対応済み` に、直っていなければ `未対応` に戻す。著者が決めた `据え置き` はそのまま残す。新しい指摘は続きの番号で足す。
   - 指摘が 0 件でも、`## 確認した範囲` を書く。`## 良い点` に、推敲で残すべき箇所を書く。
5. `record-review <work-id>` で記録する。エラーなら直してから記録する。
6. 印を返す。

## Step 5: 報告

```
## 原稿のレビュー結果（<完全 / 原稿のみ>）

| 軸 | 評価 |
|---|---|
| 主張の忠実性 | ... |
| 熱量の忠実性 | ... |
| 可読性 | ... |
| 事実と根拠 | ... |
| 公開範囲 | ... |

実施: <レビュアー。自己レビューならそう書く> / 外部: <結果>

### BLOCKER
### MAJOR
### MINOR / SUGGESTION（要点だけ）
### 良い点
### 判定できなかったこと
```

- 重大度ごとに、ID・箇所・理由・修正案を書く。無い重大度は「なし」。
- 原稿のみのときは、原意への忠実性を確かめられないこと、確かめるには Intent が要ること（`{{adf:skill authoring:interview}}`）を書く。
- 次の工程: BLOCKER / MAJOR / `要修正` があれば `{{adf:skill authoring:revise}}`、無ければ承認（`{{adf:skill authoring:write}}` が承認と書き出しを受け持つ）。
