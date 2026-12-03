---
name: init
description: UEFN の Lore 作業コピーを lore-workflow 用に整える。.loreignore に .git と AI ツール類（.agents / .claude / code-style の生成物 / .mcp.json など）の除外を追記し、コミットメッセージの言語（英語 / 日本語）を設定する。
---

# Lore Init

Lore の作業コピー（UEFN プロジェクト）を、このパックと AI エージェントのツールを併用できる状態にする。
**Lore リポジトリ自体は作らない**（UEFN がプロジェクト作成時に作って紐付ける）。

## Step 1: 引数の解釈

{{adf:arguments}} をオプションとパスに分ける。パスが無ければ CWD（作業コピー内のどのディレクトリでもよい）。

| オプション | 意味 |
|---|---|
| `--commit-lang en\|ja` | コミットメッセージの言語。ユーザーが「英語で」「日本語で」と言ったらこれとして扱う |

## Step 2: コミット言語の決定

`--commit-lang` が無いときだけ確認する。

```bash
{{adf:run lore-workflow:scripts/lore-language.sh}} "REPO_PATH"
```

- `en` / `ja` → 設定済み。聞かずに残す
- `unset ...` → {{adf:ask}} で「この Lore リポジトリのコミットメッセージは何語で書きますか？」と聞き（選択肢 `日本語` / `英語`。どちらも type 接頭辞は英語のまま）、回答を `--commit-lang` に足す

## Step 3: スクリプト実行

```bash
{{adf:run lore-workflow:scripts/init-lore.sh}} [--commit-lang en|ja] "REPO_PATH"
```

処理内容:
- `.loreignore` が無ければ、UEFN 標準のテンプレート + ツール類の除外ブロックで作る
- あれば、ツール類の除外ブロックのうち**無い行だけ**を末尾に追記する（行単位の重複除去。改行コードは既存ファイルに合わせる）
  - 追記するもの: `.git` / `.agents` / `.claude` / `.codex` / `.ai-work` / `.mcp.json` / `AGENTS.md` / `CLAUDE.md` / `**/__pycache__` / `**/*.pyc` / `**/node_modules`
  - Lore の ignore には否定（`!`）が無いので `.agents` と `.claude` は丸ごと除外する。パックがプロジェクトに置くファイル（`.agents/<パック>/`。code-style の生成物と overrides を含む）も、以前の版が旧い場所の `.claude` の下に置いたものも、Lore には入らない
- 今の revision がすでに追跡している、除外対象のパスを `tracked_ignored:` として列挙する（**除外しても Lore からは消えない**）
- lore.exe は Fortnite 同梱版を優先して探し、見つけたパスをユーザーデータ領域の `config/lore-workflow/config` に保存する

出力（`key: value`）:

| キー | 値 |
|---|---|
| `root` / `repository_id` / `lore` | 作業コピーのルート、Lore リポジトリ ID、使った lore.exe |
| `loreignore` | `created` / `appended` / `unchanged` |
| `added_lines` | 追記した行数（`appended` 時のみ） |
| `tracked_ignored` | 追跡済みなのに除外対象のパス（1 件 1 行、最大 50 件。超過分は `tracked_ignored_more`） |
| `commit_language` | `en` / `ja` / `unset` |
| `editor` | `running` / `not-running` |

## Step 4: 結果報告

```
Lore 作業コピーを整えました。

- 対象: {root}（リポジトリ {repository_id}）
- .loreignore: {created / appended (+N 行) / unchanged}
- コミット言語: {英語 / 日本語}
- lore.exe: {lore}
```

続けて、該当するものだけ報告する:

- `tracked_ignored` がある → そのパスは**すでに Lore に入っていて、push 済みなら Epic のサーバーにもある**。`.loreignore` は今後の追加を止めるだけ。履歴からも消すには `lore file obliterate`（取り消せない破壊的操作）が要るが、**自分では実行せず**、パスを示してユーザーの判断を仰ぐ
- `editor: running` → `.loreignore` の変更は、エディタを再起動するまで反映されないことがある

## 注意事項

- `.loreignore` 自体は Lore で共有されるプロジェクト設定。共同編集者がいる場合は、除外の追加が全員に効く
- コミット言語はユーザーデータ領域の `config/lore-workflow/commit-language.tsv` にリポジトリ ID ごとに保存する（`.lore/` には書かない）
