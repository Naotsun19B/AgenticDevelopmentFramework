---
name: second-opinion
description: |
  レビューの第二意見を誰が出すか（このパックの反証役 adversarial-critic か、外部のレビュアーか）を表示・変更する。引数なしなら現在の設定を表示する。
  トリガー: "第二意見の設定", "second-opinion", "外部のレビュアーを使う", "第二意見を反証役に戻す"
---

# Second Opinion

`{{adf:skill code-review:review-code}}` と `{{adf:skill code-review:review-design}}` が第二意見を誰に頼むかを、表示または変更する。
外部のレビュアーを選んで起動するのは peer パックで、この設定は peer パックの設定に、用途 `opinion-code-review`（コードと設計のレビューの第二意見）の相手として保存される。この用途に設定が無い値は、一般の第二意見の用途 `opinion`（`{{adf:skill peer:ask}}` が使う）の値を継ぐ。ここでの変更は、レビューの第二意見だけに効き、`opinion` は変えない。設定は利用者ごとに 1 つで、どのプロジェクト・どのエージェントから実行しても同じ設定を読む。

## Step 1: 引数の解釈

{{adf:arguments}} を次のように解釈する。

| 引数 | 動作 |
|---|---|
| なし | 現在の設定を表示する（Step 2） |
| `role` | 第二意見を反証役 adversarial-critic に戻す（用途 `opinion-code-review` の相手を「相手なし」にする。`opinion` に相手がいても反証役になる。Step 3） |
| `default` | レビューの第二意見を、一般の第二意見 `opinion` と同じ相手に戻す（`opinion-code-review` の相手を外して継ぐ。Step 3） |
| 外部のレビュアーの名前（peer パックの設定に定義した相手の名前。例: `codex`） | 第二意見をその外部のレビュアーに任せる（Step 3） |

どれにも当たらない場合は、Step 2 の表示を見せたうえで、選べる名前をユーザーに伝える。

## Step 2: 表示

```bash
{{adf:run code-review:scripts/second_opinion.py}} status
```

最初の行が第二意見の扱い、続く行が peer パックの状態（設定ファイルの場所、相手ごとに使えるか、用途ごとの相手）。用途 `opinion-code-review` の相手が現在の設定で（行が無いか、`as opinion` と出る値は `opinion` から継いでいる）、相手が無ければ adversarial-critic が担う。peer パックが導入されていなければ、その旨と、第二意見は常に adversarial-critic が担うことが表示される。

## Step 3: 変更

```bash
{{adf:run code-review:scripts/second_opinion.py}} set <role または外部のレビュアーの名前>
```

変更は、どのハーネスから頼んだレビューの第二意見にも効く（`opinion` にハーネスごとの上書きがあっても、レビューで指定した相手が優先する）。`opinion-code-review` で依頼元のハーネスごとに相手を上書きしていた場合は、その上書きの相手も外す（`removed` の行に出る）。`default` のときは、各ハーネスで `opinion` が選ぶ相手が `effective` の行に出て、`warning` にはならない。

変更後の状態に続いて、ハーネスごとに実際に第二意見を出す相手が `effective` の行に出るので、状態とあわせて報告する。`role (...)` は、指定した相手の代わりに adversarial-critic が担うことを表し、括弧の中が理由（頼んだハーネスが相手と同じ、など）。

終了コード 1 は、設定は書いたが、指定と違う外部のレビュアーが選ばれるハーネスが残っていることを表す（`warning` の行）。そのハーネスと、状態の `from` の行をそのまま伝え、peer パックの設定（`{{adf:skill peer:settings}}`）で確かめるよう案内する。

終了コード 2 は変更できなかったことを表す（peer パックの設定に無い名前、peer パックが導入されていない、設定ファイルがまだ無い、設定ファイルが読めない（壊れた設定は上書きしない）など）。エラー文をそのまま伝え、選べる名前は Step 2 の表示から示す。設定ファイルがまだ無いときは、peer パックの設定（`{{adf:skill peer:settings}}`）で最初の設定を書き出してから、もう一度変更する。

## 補足

- 外部のレビュアーは、既定では自分自身と同じ種類のエージェントからは使われない（自分に聞いても第二意見にならないため）。その場合と、外部のレビュアーのコマンドが見つからない場合、peer パックが無い場合は、設定に関わらず adversarial-critic が担う。
- 外部のレビュアーは別プロセスとして、相手の定義にある読み取りの引数で起動され、プロジェクトを読み取り専用で読む。
- 相手の定義（起動するコマンドと引数）の追加・変更と、同じ種類のエージェントを許すかどうかは、peer パックの設定で行う（`{{adf:skill peer:settings}}`）。
