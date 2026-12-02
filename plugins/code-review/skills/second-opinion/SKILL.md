---
name: second-opinion
description: |
  レビューの第二意見を誰が出すか（このパックの反証役 adversarial-critic か、外部のレビュアーか）を表示・変更する。引数なしなら現在の設定を表示する。
  トリガー: "第二意見の設定", "second-opinion", "外部のレビュアーを使う", "第二意見を反証役に戻す"
---

# Second Opinion

`{{adf:skill code-review:review-code}}` と `{{adf:skill code-review:review-design}}` が第二意見を誰に頼むかを、表示または変更する。
設定は利用者ごとに 1 つで、どのプロジェクト・どのエージェントから実行しても同じ設定を読む。

## Step 1: 引数の解釈

{{adf:arguments}} を次のように解釈する。

| 引数 | 動作 |
|---|---|
| なし | 現在の設定を表示する（Step 2） |
| `role` | 第二意見を反証役 adversarial-critic に戻す（Step 3） |
| 外部のレビュアーの名前（例: `codex`） | 第二意見をその外部のレビュアーに任せる（Step 3） |

どれにも当たらない場合は、Step 2 の表示を見せたうえで、選べる名前をユーザーに伝える。

## Step 2: 表示

```bash
{{adf:run code-review:scripts/second_opinion.py}} status
```

出力の `provider` が現在の設定、`reviewer` の行が選べる外部のレビュアーと、そのコマンドが使えるかどうか。

## Step 3: 変更

```bash
{{adf:run code-review:scripts/second_opinion.py}} set <role または外部のレビュアーの名前>
```

変更後の状態が表示されるので、そのまま報告する。

## 補足

- 外部のレビュアーは、自分自身と同じ種類のエージェントからは使われない（自分に聞いても第二意見にならないため）。その場合と、外部のレビュアーのコマンドが見つからない場合は、設定に関わらず adversarial-critic が担う。
- 外部のレビュアーは別プロセスとして起動され、プロジェクトを読み取り専用で読む。
