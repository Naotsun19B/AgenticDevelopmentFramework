---
name: commit
description: staging 済みの変更を分析し、コミットメッセージを作成してコミットする。分割コミットにも対応。
---

# Commit

このスキルの処理は **必ず** `{{adf:role git-workflow:committer}}` をサブエージェントとして起動し、そこへ委譲すること。
自分で直接実行してはならない（下の言語確認だけは委譲前に自分で行う）。

## 委譲前: コミット言語の確認

committer はユーザーに質問できないため、言語が未設定なら先にここで決める。

```bash
{{adf:run git-workflow:scripts/commit-language.sh}} "<リポジトリパス>"
```

（`<リポジトリパス>` は、スキルに渡された引数 `{{adf:arguments}}`。空ならこの引数を省略して CWD を対象にする）

- `commit_language: en` / `ja` → その値を `COMMIT_LANG` として控える
- `commit_language: unset ...` → {{adf:ask}} で確認する
  - 質問: 「このリポジトリのコミットメッセージは何語で書きますか？（以後この設定を使います）」
  - 選択肢: `日本語` / `英語`（どちらも type 接頭辞 `feat:` 等は英語のまま、と説明に添える）
  - 回答を保存してから `COMMIT_LANG` として控える:
    ```bash
    {{adf:run git-workflow:scripts/commit-language.sh}} --set <en|ja> "<リポジトリパス>"
    ```
  - 保存先はリポジトリローカルの git config（`git-workflow.commitLanguage`）。報告の末尾に、保存したことと変更方法（`{{adf:skill git-workflow:init}} --commit-lang en|ja`）を添える
- 対象がリポジトリでない等でスクリプトが失敗した場合は、言語を決めずにそのまま委譲する（committer がエラーとして報告する）

## 委譲

サブエージェントの起動:

- 役割: `{{adf:role git-workflow:committer}}`
- 依頼文: "リポジトリパス: <リポジトリパス>\nコミット言語: <COMMIT_LANG>"

サブエージェントの完了報告（コミットメッセージと結果）をそのままユーザーに伝える。

報告の先頭が `判断保留` の場合、committer はコミットしていない。報告された候補案を選択肢にして
{{adf:ask}} でユーザーに確認する（推奨案を先頭にして「(推奨)」を付ける）。回答を受けたら、committer を次の依頼文で再起動する:

- 依頼文: "リポジトリパス: <リポジトリパス>\nコミット言語: <COMMIT_LANG>\n分割方針: <選ばれた案の内容（各コミットの type・要約・ファイル一覧）>"

報告の先頭が `言語未設定` の場合も committer はコミットしていない。上の「委譲前: コミット言語の確認」の `unset` の手順で言語を決めて保存し、同じ依頼文で再起動する。
