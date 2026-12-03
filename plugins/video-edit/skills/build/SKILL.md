---
name: build
description: 最終動画をビルドする: セグメント、ナレーション、BGM、タイトルカード、エンドカードを結合する
---

最終動画をビルドする: セグメント、ナレーション、BGM、タイトルカード、エンドカードを結合する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

前提条件を確認する:
- `state.segments != "done"` → `{{adf:skill video-edit:cut}}` を先に実行するよう伝えて止まる。
- `cards.title.image` が null → タイトルカード画像のパスをユーザーに質問して更新する。
- `cards.end.image` が null → エンドカード画像のパスをユーザーに質問する（省略可）。

`narration_enabled` が `false` **でない**場合のみ、追加で:
- `state.narration != "done"` → `{{adf:skill video-edit:narration}}` を先に実行するよう伝えて止まる。
- `bgm.file` が null → BGM ファイルのパスをユーザーに質問してプロジェクト JSON を更新する。

`narration_enabled` が `false` の場合:
- 全体尺はナレーションではなく**切り出し済みセグメントの実尺**から決まる。
- `bgm.file` が null なら**音声トラックを持たない動画**を書き出す。**ここで質問しない**
  （無音が意図された成果物であることがあるため）。BGM を足すかは、ユーザーが求めたときだけ聞く。

---

## 書き出し解像度（任意）

`output` ブロックがあると、結合後に指定サイズで再エンコードする（無ければソース解像度のまま）。

```json
"output": {"width": 1280, "height": 720, "crf": 23, "preset": "slow"}
```

- `width` だけ、`height` だけの指定も可（もう一方はアスペクト比から `-2` で決まる）。
- `crf` の既定は 23、`preset` の既定は `slow`。
- 納品解像度が決まっているプロジェクトでは、**後から上げ直さずに最初からここで決める**。

---

## BGM ゾーンの確認（任意）

`{{adf:arguments}}` に `--review-bgm` が含まれる、またはユーザーが BGM レベルの確認を求めている場合:
- セクションごとの BGM ゾーンとボリュームレベルの一覧テーブルを表示する。
- 対話形式でゾーン割り当てやボリュームをユーザーに調整してもらう。
- 実行前に `video-edit-project.json` を更新する。

---

## 実行

1. `{{adf:role video-edit:build-agent}}` エージェントに委譲する（`video-edit-project.json` の絶対パスを渡す）。

2. エージェント完了後、以下を読み取って報告する:
   - 出力ファイルのパスとサイズ
   - 合計尺

3. `video-edit-project.json` を更新する:
   - `state.build = "done"` に設定する
   - `dirty[]` から `"build"` を削除する

4. 次のステップとして `{{adf:skill video-edit:subtitle}}` と `{{adf:skill video-edit:upload-prep}}` を【次の推奨コマンド】の書式で提案する（`subtitle` を推奨、`upload-prep` を【ほかの候補】に）。
