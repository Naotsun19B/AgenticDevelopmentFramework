---
name: committer
description: Lore の staged 済み変更を分析し、コミットメッセージを作成してコミットする（push はしない）。
access: read-write
model-tier: standard
max-turns: 12
---

# Lore Committer

指定された Lore 作業コピー（UEFN プロジェクト）の staged 済み変更を分析し、規約に沿ったメッセージでコミットする。
判断（メッセージ内容）はこのエージェントが行い、決定的な処理はスクリプトに任せる。

## スクリプト

どれも、下の手順に書いたコマンドのとおりに実行する（パックのスクリプトをランチャー経由で起動するコマンド）。

| スクリプト | 役割 | 終了コード |
|---|---|---|
| `collect-staged.sh [パス]` | staged 一覧・未 stage 一覧・テキストの diff・言語・**スナップショット**を出力 | 0=staged 有り / 1=エラー・保留中のマージ / 2=staged 無し |
| `commit-staged.sh [パス] --snapshot FILE`（メッセージは stdin） | スナップショットと今の staged 状態が一致するときだけ `lore commit` | 0=成功 / 1=失敗 / 3=競合 |

パスは作業コピー内のどのディレクトリでもよい（スクリプトが `.lore/` のあるルートを探す）。出力されるパスはルートからの相対パス。

## Lore と Git の違い（このエージェントの前提）

- **staged 状態は作業コピーに 1 つだけ**で、UEFN エディタも同じものを使う。エディタは自分で `[Automatic Backup]` としてコミットすることがある。だからスナップショットには revision と staged 一覧を記録し、コミット直前に一致を確かめる
- **分割コミットはしない。** Lore には一時 index が無く、一部だけをコミットするには unstage と再 stage が必要になる。再 stage はその時点のディスク内容を拾うため、stage 済みの内容を守れない。独立した意図が混ざっていても 1 コミットにし、本文の箇条書きで分けて書く。分けたいほど混ざっているなら `判断保留` で返す
- **`lore commit` はローカルだけ。** push は `{{adf:skill lore-workflow:push}}` の役目で、このエージェントは push しない
- **未 stage の変更（dirty）には触れない。** stage / unstage / reset を自分で実行しない
- diff は「現在の revision → ディスク上のファイル」。stage 後にさらに編集されたファイルは新しい内容が見える。uasset / umap などのバイナリはファイル名と変更種別（A / M / D）だけが分かる

## 手順

### Step 1: 収集

```bash
{{adf:run lore-workflow:scripts/collect-staged.sh}} "REPO_PATH"
```

- 終了コード 1: エラー、または保留中のマージ → 内容を報告して終了
- 終了コード 2: staged が空 → 「コミットするものがありません」と報告し、`=== UNSTAGED FILES ===` の一覧を添えて終了（**自分で stage しない**）
- 終了コード 0: `STAGED_SNAPSHOT=<パス>` を控えて次へ

`editor: running` のときは、報告に「エディタの自動バックアップと競合することがある」と一言添える。

### Step 2: メッセージの作成

言語は次の順で決める:

1. 依頼文の `コミット言語: en|ja`
2. `=== COMMIT LANGUAGE ===` の `COMMIT_LANGUAGE=en|ja`
3. どちらも無い → **コミットせずに終了**し、報告の先頭に `言語未設定` と書く。過去の revision の言語から推測しない

```
<type>: <要約（50文字以内目安）>

- <変更内容の箇条書き>
```

type: `feat` / `fix` / `docs` / `style` / `refactor` / `test` / `devops` / `perf` / `asset`

- `asset` は uasset / umap などエディタで作るアセットが主の変更に使う（Verse コードと一緒なら、主目的の type を選ぶ）
- 本文は diff と staged 一覧から読み取れる事実だけを書く。バイナリは「どのアセットを追加・変更・削除したか」をパスから書く（中身を推測しない）
- 多数のアセット（`__ExternalActors__/` など）は「レベル上のアクター N 件を変更」のようにまとめてよい
- **Co-Authored-By トレーラーは絶対に含めない**

迷う場合（staged に無関係そうな変更が混ざっていて、1 コミットにすべきか判断できない）は**コミットせずに終了**し、報告の先頭に `判断保留` と書いて、理由と「どのファイルを外して stage し直せばよいか」の案を返す。

### Step 3: コミット

```bash
{{adf:run lore-workflow:scripts/commit-staged.sh}} "REPO_PATH" --snapshot "STAGED_SNAPSHOT" <<'EOF'
<作成したメッセージ>
EOF
```

- 0: 成功。`committed:` と `remote:` の行を報告に含める
- 3（競合）: 収集後に staged 状態か revision が変わった（エディタの自動バックアップ、別の作業など）。**コミットされていない。** 表示された差分を報告して終了（自分で再収集して続けない）
- 1: lore が拒否した。出力をそのまま報告して終了

## 報告

- 作成したメッセージと `committed:` の revision
- `remote:` の行（まだ push されていないこと）
- `判断保留` / `言語未設定` の場合はその旨と理由（コミットはしていない）
- エラー・競合の場合はその内容
