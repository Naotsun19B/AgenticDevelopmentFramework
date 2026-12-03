---
name: narration
description: 現在の video-edit プロジェクトの TTS ナレーション音声を生成する
---

現在の video-edit プロジェクトの TTS ナレーション音声を生成する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。
`state.screenplay != "done"` の場合は `{{adf:skill video-edit:screenplay}}` を先に実行するよう伝えて止まる。
`tts.venv_python` または `tts.inner_script` が null の場合は TTS 設定を記入するよう伝えて止まる。
`narration_enabled` が `false` のプロジェクトでは、このスキルは実行しない（尺はセグメントの
`target_duration` が決める）。

---

## 台本テキストの文字制約（VoxCPM2）

**トークナイザが受け付けない文字がある。** 該当文字を含むセクションで
`ValueError: Tokenization failed: TextEncodeInput must be Union[...]` が出て、
**そのセクション以降が生成されない**。

`narration_agent.py` の `sanitize_for_tts()` が TTS へ渡す直前に置換するので、
**台本側で気を付ける必要はない**（プロジェクトの `script.sections[].text` は書き換えないため、
字幕には元の表記がそのまま残る）。下表は 2026-09-23 に 1 文字クラスずつ実測した結果。

| 文字 | 判定 | 置換先 |
|---|---|---|
| em ダッシュ `—` U+2014 | **拒否** | `,` |
| en ダッシュ `–` U+2013 | **拒否** | `,` |
| 曲線ダブルクォート `“ ”` U+201C/U+201D | **拒否** | `"` |
| 左シングルクォート `‘` U+2018 | 拒否（同クラス） | `'` |
| 曲線アポストロフィ `’` U+2019 | 通る | 置換しない |
| 三点リーダ `…` U+2026 | 通る | 置換しない |
| ASCII ハイフン `-` | 通る | 置換しない |

新しい記号で落ちた場合は、**推測で置換表を広げず**、1 文字クラスずつ通して確かめてから追加する。

---

## 手順

1. 再生成が必要なセクションを特定する:
   - `{{adf:arguments}}` に `--force` が含まれる場合: 全セクション。
   - それ以外: `dirty[]` 内の `"narration"` に対応するセクション、および
     `narration/raw/<name>.wav` が存在しないセクション。

2. 再生成対象の各セクションについて:
   - `narration/raw/<name>.wav` が存在すれば削除する。
   - `narration/sections/<name>.wav` が存在すれば削除する。

3. dirty または存在しないセクションがある場合、`narration/narration.wav` も削除する。

4. 再生成するセクションを報告し、`{{adf:role video-edit:narration-agent}}` エージェントに委譲する:
   - `video-edit-project.json` の絶対パス
   - 一部のみ再生成する場合は `--sections <コンマ区切りの名前>`

5. エージェント完了後、`narration/durations.json` を読んで報告する:
   - セクションごとの尺
   - ナレーション全体の合計尺

6. `video-edit-project.json` を更新する:
   - `state.narration = "done"` に設定する
   - `dirty[]` から `"narration"` を削除する
   - 前回実行から尺が変わった場合: `"segments"`、`"build"`、および全字幕言語キーを `dirty[]` に追加する

7. 次のステップとして `{{adf:skill video-edit:cut}}` を【次の推奨コマンド】の書式で提案する。
