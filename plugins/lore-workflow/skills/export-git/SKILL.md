---
name: export-git
description: Lore（UEFN）の履歴を revision ごとになぞって Git リポジトリを作る（GitHub で公開したくなったとき用）。作者・日時・メッセージを引き継ぎ、再実行すると続きから追加する。push はしない。
---

# Lore → Git Export

Lore の作業コピーの履歴（今のブランチの系譜）を、1 revision = 1 コミットで Git リポジトリに書き出す。
Lore 側は**読むだけ**（作業コピーを sync したり書き換えたりしない）。

## Step 1: 引数の解釈と確認

| オプション | 意味 |
|---|---|
| `--dest DIR` | 書き出し先。**Lore の作業コピーの外**でなければならない（Lore がプロジェクト内の `.git` を消すことがあるため）。無ければ作る |
| `--author "Name <email>"` | 全コミットの作者をこれにする（GitHub のアカウントに紐付けたいとき） |
| `--email NAME=EMAIL` | Lore の作者名ごとのメールアドレス（複数可）。指定が無い作者は `<名前>@users.noreply.lore.invalid` |
| `--squash-auto` | 連続する `[Automatic Backup]` を 1 コミットにまとめる |
| `--lfs` | `*.uasset` / `*.umap` を Git LFS で保存する（新規の書き出し時のみ。Git LFS と `git lfs install` が必要） |
| `--exclude PATTERN` | 追加で除外する（`name` / `**/name` / `**/*.ext`。複数可） |
| `--no-default-excludes` | 既定の除外（`.agents` `.claude` `.codex` `.ai-work` `.mcp.json` `AGENTS.md` `CLAUDE.md` `__pycache__` `*.pyc` `node_modules` `.git`）を外す |
| `--limit N` | 今回は N コミットまで（大きいプロジェクトを分けて書き出すとき） |

`--dest` が無ければ、{{adf:ask}} で書き出し先を確認する。推奨はプロジェクトの隣（例: `<Fortnite Projects>/<名前>-git`）。
GitHub で公開するつもりなら、`--author` と `--squash-auto` を付けるかも同じ質問でまとめて聞く（作者のメールアドレスは**推測しない**。ユーザーに書いてもらう）。

## Step 2: dry-run

```bash
{{adf:run lore-workflow:scripts/export-git.sh}} --dest "DEST" --dry-run [オプション] "REPO_PATH"
```

`commits_planned` と `plan:` の先頭数件を見せる。件数が多い（数百以上）ときは、時間がかかること（初回はファイルを全部書く）を添える。

## Step 3: 実行

```bash
{{adf:run lore-workflow:scripts/export-git.sh}} --dest "DEST" [オプション] "REPO_PATH"
```

長くかかるときはバックグラウンドで実行する（進捗は stderr に `[n/N] rX: ...` で出る）。

再実行すると、HEAD の `Lore-Revision:` トレーラーの続きから追加する（`mode: resume`）。最新まで書き出し済みなら `mode: up-to-date`。

## Step 4: 報告

```
Lore の履歴を Git に書き出しました。

- 書き出し先: {dest}
- コミット: {commits_written} 件（最後: {last_revision}）
- 作者: {Lore の作者名 / --author の値}
```

続けて、該当するものだけ報告する:

- `excluded_path` → Lore には入っているが Git には入れなかったパス。**Lore 側にも残っている**ことを添える（`{{adf:skill lore-workflow:init}}` の `tracked_ignored` と同じ扱い）
- `large_file` → 50 MB 超のファイル。GitHub は 100 MB を超えるファイルを LFS 無しでは受け付けない。`--lfs` を付けずに書き出したなら、新しい書き出し先に `--lfs` 付きでやり直す案を示す
- 公開する場合の次の手順（`.gitignore` は `{{adf:skill git-workflow:init}}` で入れられる。リモートの追加と push は、ユーザーが明示的に頼んだときだけ、push 先を確認してから行う）

## 注意事項

- push はしない。GitHub の作成・push はこのスキルの範囲外
- 書き出し先の Git に、このスキル以外のコミットや未コミットの変更があると止まる（続きから追加できなくなるため）。公開用に手を入れたいなら、書き出し用とは別のブランチや clone で行う
- Lore の revision が持つのは作者名だけで、メールアドレスは無い
