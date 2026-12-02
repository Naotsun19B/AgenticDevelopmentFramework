---
name: screenplay
description: 現在の video-edit プロジェクトのナレーション台本を管理する
---

現在の video-edit プロジェクトのナレーション台本を管理する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

---

## モード

### A — 一括編集（テキストファイル書き出し）

トリガー: `{{adf:arguments}}` に `--bulk` が含まれる、またはユーザーが一括確認を求めている。

1. 以下の形式で `script-review.txt` を書き出す:
   ```
   # [section_name]

   セクションのテキスト
   （セクション間は空行）

   # [next_section]

   次のセクションのテキスト
   ```
2. ユーザーに伝える: "`script-review.txt` を編集したら `{{adf:skill video-edit:screenplay}} --import` を実行して再インポートしてください。"
3. ここで終了する。

### B — 一括編集後の再インポート

トリガー: `{{adf:arguments}}` に `--import` が含まれる。

1. `script-review.txt` を読む。
2. `# [name]` ブロックごとにセクションへパースする。
3. テキストが変わったセクションをそれぞれ dirty に設定する。
4. `video-edit-project.json` の `script.sections` を更新する。
5. ダーティ伝播を実行する（後述）。
6. 変更されたセクションを報告する。

### C — 対話編集（デフォルト）

トリガー: 特別な引数なし、またはユーザーが特定の変更を指示している。

1. 現在の台本をセクション名とともに一覧表示する。
2. セクションが一つも存在しない場合はドラフトモードに入る:
   - 動画の内容についてユーザーに質問する。
   - セクション構成を提案する（hook / メインセクション / demo / safety / cta など）。
   - プロジェクトのコンテキストをもとに各セクションのテキストを下書きする。
   - 保存前にユーザーに確認する。
3. 部分的な変更の場合: チャット内で編集し、差分を表示してから確認を求める。
4. `video-edit-project.json` の `script.sections` を更新する。
5. ダーティ伝播を実行する（後述）。

---

## ダーティ伝播

スクリプトを変更した後:
- `state.screenplay = "done"` に設定する
- テキストが変わった各セクションについて `dirty[]` に追加する: `"narration"`、`"segments"`、`"build"`、および `subtitles` 内の全言語キー（例: `"subtitle_en"`、`"subtitle_ja"`）
- `dirty[]` の重複を除去する

再実行が必要な下流ステップを報告する。

---

## BGM ゾーン割り当て

`script.sections` の各セクションには `bgm_zone` フィールドが必要。デフォルト:
- `"hook"` → `"narr"`
- デモ関連セクション → `"demo"`
- `"safety"` → `"safety"`
- `"cta"` → `"cta"`
- それ以外 → `"narr"`

新しいセクションを追加する際は自動でゾーンを割り当てるが、ユーザーに確認を求める。

## セクションスキーマ

```json
{
  "name": "hook",
  "text": "...",
  "bgm_zone": "narr"
}
```
