---
name: cut
description: ソース動画から映像セグメントを切り出し、速度調整する
---

ソース動画から映像セグメントを切り出し、速度調整する。
**複数の素材から切り出せる**（セグメントごとに `source` を指定する）。
**静止画カードを幕間に挟める**（`card` を持つセグメント）。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

`narration_enabled` が `false`（ナレーション無しのプロジェクト）**でない**場合のみ、
`state.narration != "done"` なら `{{adf:skill video-edit:narration}}` を先に実行するよう伝えて止まる。
`false` のときはナレーション尺が存在しないので、**各セグメントが `target_duration` を持つ**必要がある。

---

## ソース動画の確認

`source_video` は**全セグメント共通の既定ソース**であり、必須ではない。
セグメント側の `source` が指定されていればそちらが優先される。

プロジェクト JSON の `source_video` が null で、**かつ `source` を持たない映像セグメントがある**場合のみ:
- 収録済みソース動画のパスをユーザーに質問する。
- `video-edit-project.json` の `source_video` を更新する。

複数素材から編集する場合は `source_video` を null のままにし、各セグメントに `source` を書く。

---

## セグメント定義

プロジェクト JSON の `segments` が空の場合、セグメント定義モードに入る:

1. 台本セクションとそのナレーション尺（`narration/durations.json` より）を表示する。
2. ユーザーに説明する: 各台本セクションには1つ以上の映像セグメントが必要で、
   合計のターゲット尺が `section_dur + silence_gap_s`（最終セクションを除く）になるようにする。
3. ユーザーにソース動画を確認してタイムスタンプを入力してもらう。
   以下の形式を受け付ける:
   - 対話形式: "hook_graph: 18:10 から 18:30"
   - 一括テキスト: `segments-input.txt` に
     `name | start_sec | end_sec | section | target_duration (任意) | source (任意)` 形式で記入してもらう
4. 同一セクションに複数セグメントが割り当てられる場合、`target_duration` を省略すると
   正しく処理できないためユーザーに警告する。
5. パース済みのセグメントを `video-edit-project.json` に書き込む。

`segments` が既に存在する場合は現在のセグメント一覧を表示し、更新が必要かどうか確認する。

### セグメントの 2 種類

`segments[]` は**映像カット**と**カード**を混在させられる。並び順がそのままタイムラインになる。

**映像カット**:

```json
{"name": "a1", "start": 330.0, "end": 334.0, "target_duration": 2.0,
 "source": "2026-09-22 19-29-00.mp4"}
```

| フィールド | 必須 | 意味 |
|---|---|---|
| `start` / `end` | ○ | ソース内の切り出し区間（秒） |
| `source` | — | この 1 カットのソース。**相対パスはプロジェクトルート基準**。省略時は `source_video` |
| `target_duration` | △ | 出力尺（秒）。速度は `(end - start) / target_duration` で決まる。省略時は `section` のナレーション尺 |
| `section` | △ | 台本セクション名。`target_duration` を省略する場合に要る |
| `caption` | — | このカットに重ねる字幕。`narration_enabled: false` のとき `{{adf:skill video-edit:subtitle}}` がこれを 1 キューとして使う |
| `bgm_zone` | — | このカットの BGM ゾーン名。`narration_enabled: false` のとき `{{adf:skill video-edit:build}}` がこれを使う |

**カード**（幕間テロップ・タイトル差し込み）:

```json
{"name": "bridge", "card": "cards/bridge.png", "target_duration": 1.5}
```

| フィールド | 必須 | 意味 |
|---|---|---|
| `card` | ○ | 静止画のパス。**相対パスはプロジェクトルート基準** |
| `target_duration` | ○ | 表示秒数（`section` からも解決できるが、幕間は明示する方が確実） |

- カードは**映像と同じフレームサイズへ自動で合わせる**（アスペクト比を保って余白は黒）。
- `cards.title` / `cards.end`（`{{adf:skill video-edit:build}}`）は**先頭と末尾**専用。
  **タイムラインの途中に挟むカードはこちら**を使う。

### 制約

- **全ソースのフレームサイズが一致している必要がある。** 結合はストリームコピーで行うため、
  食い違うとエージェントが着手前にエラーで止まる（壊れたファイルを作らない）。
- カードだけのプロジェクトは作れない（フレームサイズの基準が無いため）。映像カットを 1 つ以上含める。

---

## 実行

1. 再ビルドが必要なセグメントを特定する:
   - `{{adf:arguments}}` に `--force` が含まれる場合: 全セグメント。
   - それ以外: `dirty[]` 内の `"segments"` に対応するセグメント、および
     `segments/<name>.mp4` が存在しないセグメント。

2. `{{adf:role video-edit:segment-agent}}` エージェントに委譲する:
   - `video-edit-project.json` の絶対パス
   - 一部のみ再ビルドする場合は `--segments <コンマ区切りの名前>`

3. エージェント完了後、`video-edit-project.json` を更新する:
   - `state.segments = "done"` に設定する
   - `dirty[]` から `"segments"` を削除する
   - `dirty[]` に `"build"` を追加する

4. 次のステップとして `{{adf:skill video-edit:build}}` を【次の推奨コマンド】の書式で提案する。
