---
name: sync-understanding
description: |
  設計段階で合意した内容と人間の認識をクイズでそろえ、違いがあれば過去の決定をおさらいする。実装が合意から外れていないかもテスト前に確かめる（Understanding Sync）。通常は implement の完了時と test の開始時・完了時に自動で行われるので、手動で呼ぶのは未回答の確認に答えるときだけ。
  トリガー: "sync-understanding", "認識同期", "理解確認に答える", "Understanding Sync"
---

先に `{{adf:reference workflow:document-format.md}}` を読む。以下の旧パス・書式例は論理名として扱い、実際の読み書きと検証には同文書の配置・版別の規則を優先する。

# Sync Understanding

**通常のフローではこのスキルを呼ぶ必要はない。** `implement` の完了処理と `test` の開始ゲート・完了処理が同じ手順を実行する。
このスキルは、未回答の `pending` や未解決の `needs-resolution` を test や make-report の前に片付けたいときの入口である。test ラウンド由来の追加の確認もここで答えられる。

1. 引数からプロジェクトルートと機能名を確定する（全操作は絶対パス）。`Notes.md` がある機能（Direct）は対象外なので、その旨を報告して終了する
2. `{{adf:reference workflow:understanding-sync.md}}` を読み、手順 S1〜S7 をそのまま実行する（中断した test 由来の分も拾うため `close` から始める）。その後 S0 の `gate` が `ok` ならその旨を報告して終了する（**処理済みのチェックポイントを再出題しない**）。`ok` でなければ S0 の分岐に従う
3. 結果を報告する: 処理した `R-###` と状態、補足した内容、差し戻しや決定へ回した内容（DEC / D-### / T-###）

````
【次の推奨コマンド】
```
/clear
<次のスキル> "<プロジェクトルート絶対パス>" <機能名>
```
````

次のスキルは通常 `{{adf:skill workflow:test}}`。解決経路が `implement` なら Full は `{{adf:skill workflow:plan-tasks}}`、Lite は `{{adf:skill workflow:implement}}`。解決経路が `decide` なら `{{adf:skill workflow:decide}} D-###`。
