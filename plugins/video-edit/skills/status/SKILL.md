---
name: status
description: 現在の video-edit プロジェクトの状態を一覧表示する
---

現在の video-edit プロジェクトの状態を一覧表示する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

---

## 表示内容

以下の形式でプロジェクトの現在状態を報告する。

### ステップ状態

| ステップ | 状態 | 備考 |
|---|---|---|
| screenplay | done / pending | セクション数 |
| footage_guide | done / pending | — |
| narration | done / pending | 合計尺（durations.json が存在する場合） |
| segments | done / pending | セグメント数 |
| build | done / pending | 出力ファイルが存在するか |
| upload_prep | done / pending | — |
| subtitle_<lang> | done / review / pending | 設定済みの各言語 |

### Dirty フラグ

`dirty[]` が空でない場合、再実行が必要なステップを列挙する:
```
⚠ 以下のステップが dirty（再実行が必要）です:
  - narration: toolset セクションのテキストが変更された
  - segments
  - build
  - subtitle_ja
```

`dirty[]` が空の場合は "✓ すべてのステップが最新です" と表示する。

### 設定サマリー

- プロジェクト名と root_dir
- source_video（設定済み / 未設定）
- TTS: venv_python と inner_script が設定済みか
- BGM: ファイルが設定済みか
- タイトルカード / エンドカード: 画像が設定済みか
- 字幕: 設定済みの言語一覧

### 次のアクション

現在の状態から推奨される次のコマンドを1〜2個提案する。
