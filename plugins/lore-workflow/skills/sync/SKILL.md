---
name: sync
description: Lore（UEFN）作業コピーをリモートの最新（または指定 revision）に同期する。必ず dry-run で内容を見せ、ユーザーの承認を得てから実行する。
---

# Lore Sync

## Step 1: dry-run

```bash
{{adf:run lore-workflow:scripts/lore-sync.sh}} --dry-run "REPO_PATH" [REVISION]
```

revision を省略するとブランチの最新。`@12`、`@LATEST`、signature なども渡せる。

- 「Already on ... latest revision」→ 同期済み。そう報告して終了
- 変更があれば、取り込まれる内容（変わるファイル・件数）をまとめる

## Step 2: 承認

{{adf:ask}} で確認する。**承認なしに Step 3 へ進まない。**

- 質問: 「{revision} に同期しますか？（N ファイルが変わります）」
- 選択肢: `同期する` / `やめる`
- `editor: running` のときは、説明に「UEFN エディタを閉じてから同期してください（開いたまま同期するとエディタが古い内容を保存し直すおそれがあります）」と書く

## Step 3: 実行

```bash
{{adf:run lore-workflow:scripts/lore-sync.sh}} "REPO_PATH" [REVISION]
```

- 終了コード 6: エディタが起動中で拒否された。エディタを閉じてもらい、もう一度承認を得てから実行する。ユーザーが明示的に「開いたままでいい」と言った場合だけ `--allow-editor` を付ける
- 終了コード 1: lore のエラー。出力をそのまま報告する（ローカルの変更とぶつかった等）

## 注意事項

- `--reset` / `--force` は使わない（ローカルの変更を捨てる操作は、このスキルでは行わない）
- 未 push のローカルコミットがある状態でも sync はできるが、どう扱われるかは lore の出力に従って報告する
