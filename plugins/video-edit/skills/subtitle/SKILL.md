---
name: subtitle
description: 現在の video-edit プロジェクトの字幕ファイルを生成する
---

現在の video-edit プロジェクトの字幕ファイルを生成する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

尺情報の出どころは `narration_enabled` で変わる:

| `narration_enabled` | キューの出どころ | 事前に必要なもの |
|---|---|---|
| `true`（既定） | `script.sections[].text` を分割し、ナレーション尺に配分する | `state.narration == "done"`。違うなら `{{adf:skill video-edit:narration}}` を先に実行するよう伝えて止まる |
| `false` | **セグメントの `caption`** を 1 キューとし、そのセグメントの実尺を占める | `state.segments == "done"`。違うなら `{{adf:skill video-edit:cut}}` を先に実行するよう伝えて止まる |

`false` の場合、`caption` を持たないセグメント（幕間カードなど）は字幕を持たず、時間だけ進む。

### 読み上げ表記と字幕表記を分ける — `subtitle_text`

**ナレーション台本は TTS に正しく読ませるため数字を綴りで書く**（`one point two point zero` /
`ninety-four` / `nine point three milliseconds`）。これをそのまま字幕に出すと読みづらい。

セクションに `subtitle_text` があれば、字幕はそちらを使う（無ければ `text`）。
`text` は TTS 入力のまま変えないので、**字幕だけ直しても音声の再生成は要らない**。

```json
{
  "name": "cta",
  "text": "Create it. Then measure it. That's UAIP one point two point zero, available now on Fab.",
  "subtitle_text": "Create it. Then measure it. That's UAIP v1.2.0, available now on Fab."
}
```

- 変換するのは**基数**（`94` / `81` / `5,000` / `9.3`）。
  `one step at a time` や `four fifths` のような慣用表現は綴りのまま残す方が読みやすい
- 差し替え後は `{{adf:skill video-edit:subtitle}}` を回し直すだけでよい（尺は変わらないので `cut` / `build` は不要）

---

## 字幕言語の設定

プロジェクト JSON の `subtitles` が空の場合、どの言語を生成するかユーザーに確認する:
- 言語ごとに: 台本テキストから自動生成するか、手動翻訳するか確認する。
- `subtitles[]` にエントリを追加する:
  ```json
  {"lang": "en", "mode": "auto"}
  {"lang": "ja", "mode": "manual", "review_file": "subtitle-ja-review.txt"}
  ```

---

## 言語ごとのモード

### auto モード

台本テキストとナレーション尺から直接 SRT を生成する。
この言語で `{{adf:role video-edit:subtitle-agent}}` に委譲する。

### manual モード

1. `{{adf:arguments}}` に `--import <lang>`（例: `--import ja`）が含まれる場合:
   - その言語のレビュー用 txt ファイルを読む。
   - セクションヘッダー（`# [name]` 行）を除去する。
   - クリーンな SRT ファイルを `output/<lang>.srt` に書き出す。
   - その言語の `video-edit-project.json` ステートを更新する。
   - 終了する。

2. それ以外（初回実行）:
   - `--mode review --lang <lang>` で `{{adf:role video-edit:subtitle-agent}}` に委譲する。
   - エージェントが自動生成タイミングとプレースホルダーテキスト付きのレビュー用 txt を書き出す。
   - ユーザーに伝える: "`<review_file>` に翻訳テキストを記入してから
     `{{adf:skill video-edit:subtitle}} --import <lang>` を実行してください。"

---

## 再インポートのショートカット

`{{adf:arguments}}` が `--import <lang>` の場合:
- その言語のレビュー用 txt を読む（パスは `subtitles[lang].review_file` から取得）。
- SRT に変換する（`# [section]` ヘッダーを除去し、キュー番号とタイムスタンプはそのまま残す）。
- `output/<lang>.srt` に書き出す。
- ステートを更新する。

---

## 完了

全設定言語の処理が終わったら:
- 各言語の完了ステートを `video-edit-project.json` に設定する。
- 出力ファイルのパスを報告する。
