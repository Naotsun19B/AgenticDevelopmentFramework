---
name: commit
description: Lore（UEFN）の staged 済み変更を分析し、コミットメッセージを作成してコミットする。push はしない。
---

# Lore Commit

コミット本体は **必ず** `{{adf:role lore-workflow:committer}}` をサブエージェントとして起動し、そこへ委譲する。
委譲前の言語確認と、staged が空だったときの stage の確認だけは自分で行う（committer はユーザーに質問できない）。

## 委譲前: コミット言語の確認

```bash
{{adf:run lore-workflow:scripts/lore-language.sh}} "<作業コピーのパス>"
```

（`<作業コピーのパス>` は、スキルに渡された引数 `{{adf:arguments}}`。空ならこの引数を省略して CWD を対象にする）

- `commit_language: en` / `ja` → `COMMIT_LANG` として控える
- `commit_language: unset ...` → {{adf:ask}} で確認する
  - 質問: 「この Lore リポジトリのコミットメッセージは何語で書きますか？（以後この設定を使います）」
  - 選択肢: `日本語` / `英語`（どちらも type 接頭辞 `feat:` 等は英語のまま、と説明に添える）
  - 回答を保存してから控える: `{{adf:run lore-workflow:scripts/lore-language.sh}} --set <en|ja> "<作業コピーのパス>"`
  - 保存先はユーザーデータ領域の `config/lore-workflow/commit-language.tsv`（Lore のリポジトリ ID ごと）。報告の末尾に変更方法（`{{adf:skill lore-workflow:init}} --commit-lang en|ja`）を添える
- スクリプトが失敗した（Lore の作業コピーではない、lore.exe が見つからない）→ その内容を報告して終了

## 委譲

- 役割: `{{adf:role lore-workflow:committer}}`
- 依頼文: "作業コピーのパス: <作業コピーのパス>\nコミット言語: <COMMIT_LANG>"

完了報告（メッセージ・revision・未 push であること）をそのままユーザーに伝える。

### 報告ごとの扱い

- `コミットするものがありません`（staged が空）:
  - 未 stage の一覧が空なら、そのまま伝える。エディタ外（VS Code や AI エージェントなど）で編集したファイルは Lore が気づいていないことがあるので、`{{adf:skill lore-workflow:status}} --scan` で拾えると添える
  - 未 stage の一覧があれば、{{adf:ask}} で「未 stage の変更 N 件を stage してコミットしますか？」と聞く。選択肢は `すべて stage する` / `stage しない`（一覧の主なパスを説明に入れる。個別に選びたい場合は「その他」で指定してもらう）
  - stage すると決まったら実行してから、同じ依頼文で committer を再起動する:
    ```bash
    {{adf:run lore-workflow:scripts/lore-stage.sh}} "<作業コピーのパス>" --all
    {{adf:run lore-workflow:scripts/lore-stage.sh}} "<作業コピーのパス>" -- "<ルート相対パス>" ...
    ```
- `判断保留`: committer の案を選択肢にして {{adf:ask}} で確認する（推奨案を先頭にして「(推奨)」を付ける）。「1 コミットにまとめる」なら、依頼文に `方針: 1 コミットにまとめる` を足して再起動する。「一部を外す」なら `lore unstage <パス>` を実行してから再起動する
- `言語未設定`: 上の言語確認の `unset` の手順で決めて保存し、再起動する
- 競合（終了コード 3）: コミットされていない。エディタの自動バックアップが先にコミットした可能性が高いので、`{{adf:skill lore-workflow:status}}` で状態を見てから改めて実行するよう伝える

## 注意事項

- push はしない。共有するには `{{adf:skill lore-workflow:push}}`
- UEFN エディタが起動していると、エディタが staged 状態を自動バックアップとして先にコミットすることがある
- 分割コミットはできない（Lore の staged 状態は 1 つだけ）。分けたい場合は stage する範囲を分けて、このスキルを複数回実行する
