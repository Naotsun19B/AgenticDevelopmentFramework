---
name: push
description: Lore（UEFN）のローカルコミットをリモート（Epic のサーバー）へ push する。出ていく revision と dry-run の結果を見せ、ユーザーの承認を得てから実行する。
---

# Lore Push

push は Epic のサーバーへ内容を送る外向きの操作。**毎回、実行直前にユーザーの承認を取る**（過去の承認は使い回さない）。

## Step 1: dry-run

```bash
{{adf:run lore-workflow:scripts/lore-push.sh}} --dry-run "REPO_PATH"
```

- `=== OUTGOING ===` が `(none)` で、lore が「already pushed」と言う → push するものはない。そう報告して終了
- 出ていく revision があれば一覧にする

送る前に、出ていく revision に**除外したはずのファイル**（`.agents/`、`.claude/`、`.mcp.json` など）が入っていないかを確かめる:

```bash
{{adf:run lore-workflow:scripts/lore-log.sh}} -n N --files "REPO_PATH"
```

（N は出ていく revision の数）。入っていたら、その旨を承認の質問の説明に必ず書く。

## Step 2: 承認

{{adf:ask}} で確認する。

- 質問: 「次の N 件の revision を Lore のリモートへ push しますか？」（ブランチ名を入れる）
- 選択肢: `push する` / `やめる`
- 説明に、出ていく revision の要約（番号とメッセージ 1 行目）を書く

## Step 3: 実行

```bash
{{adf:run lore-workflow:scripts/lore-push.sh}} "REPO_PATH"
```

結果（成功 / lore のエラー）をそのまま報告する。リモートが先に進んでいて拒否された場合は、`{{adf:skill lore-workflow:sync}}` で取り込んでから再度 push するよう伝える（`--force` / `--fast-forward-merge` は使わない）。
