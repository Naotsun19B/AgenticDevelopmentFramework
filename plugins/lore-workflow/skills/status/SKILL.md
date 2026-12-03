---
name: status
description: Lore（UEFN）作業コピーの状態（staged / 未 stage / リモートとの同期）と履歴（revision ごとの変更ファイル）を読み取り専用で表示する。
---

# Lore Status

## Step 1: 引数の解釈

| オプション | 意味 |
|---|---|
| `--scan` | ファイルシステムを走査し、エディタ外で変えたファイルも拾う（Lore の dirty 印を更新する。ファイル内容は変えない） |
| `--log [N]` | 履歴も表示する（既定 10 件） |
| `--files` | 履歴の各 revision で変わったファイルも出す（`--log` を含意） |
| `--no-auto` | エディタの `[Automatic Backup]` を履歴から隠す |

ユーザーが「履歴」「誰が何を変えた」と言ったら `--log`、「どのファイルが」なら `--files` を付ける。
「VS Code で編集した」「AI エージェントが書いた」ファイルが出ないときは `--scan` を提案する（勝手に付けない。Lore の管理情報を書き換えるため）。

## Step 2: 実行

```bash
{{adf:run lore-workflow:scripts/lore-status.sh}} [--scan] "REPO_PATH"
{{adf:run lore-workflow:scripts/lore-log.sh}} -n N [--files] [--no-auto] "REPO_PATH"
```

## Step 3: 報告

状態は次の形でまとめる（生の出力を全部貼らない）:

```
- 作業コピー: {root}（ブランチ {branch}、revision {N}）
- リモート: {in sync / ahead N / behind}
- staged: N 件 / 未 stage: N 件（主なパス）
- エディタ: 起動中 / 停止中
```

- `pending_merge: yes` → マージが保留中。エディタで解決するよう添える
- 未 stage があり、コミットしたいなら `{{adf:skill lore-workflow:commit}}` で stage から進められると添える
- 履歴は revision ごとに 1〜2 行。自動バックアップが続く区間は「r3〜r10: 自動バックアップ 8 件」のようにまとめてよい

## Verse のスタイル検査

フックを持つハーネスでは、セッション開始時にこのパックのフック（`scripts/hook_session_start.py`）がこの検査を実行する。対象は、`{{adf:skill code-style:init}}` で Verse の Profile（識別子が `/verse` で終わるもの）を選んだ Lore の作業コピーだけ。

- 前回の検査以降に内容が変わった `.verse`（人間がエディタからコミットしたもの、他の人の revision を sync したもの、未コミットの編集）を code-style の `check_style.py` で検査する。
- 指摘があればセッションの最初に報告される。error が残るファイルは、直るまで毎回報告される。
- 修正はユーザーが求めたときだけ行う。

ユーザーが「Verse の規約を確認して」「全部検査して」と言ったら、手動で実行する:

```bash
{{adf:run lore-workflow:scripts/verse_style_check.py}} [--all] "REPO_PATH"
```

`--all` は前回の結果に関係なくすべての `.verse` を検査する。検査の記録はユーザーデータ領域の `state/lore-workflow/verse-check/` にあり、作業コピーには書かない。
