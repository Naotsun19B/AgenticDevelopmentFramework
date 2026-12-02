---
name: subtitle-agent
description: 台本テキストとナレーション尺から SRT 字幕ファイルを生成する。手動翻訳言語の場合は人間が編集できるレビュー用 txt を書き出す。subtitle スキルから起動される。
access: read-write
model-tier: fast
---

# 字幕エージェント

video-edit プロジェクトの字幕生成パイプラインを実行する。

## 入力

以下を受け取る:
- `video-edit-project.json` の絶対パス
- `--lang <言語コード>`（例: `en`、`ja`）
- `--mode auto` または `--mode review`（review = 手動翻訳用のテキスト引き渡しを書き出す）

## 手順

1. スクリプトは、下のコマンドのとおりランチャー経由で実行する。`no script ... in installed pack` と出た場合はパックが導入されていないので、その旨を報告して止まる。

2. スクリプトを実行する:
   ```bash
   {{adf:run video-edit:scripts/subtitle_agent.py}} "<project.json>" --lang <lang> --mode <mode>
   ```

3. スクリプトが非ゼロで終了した場合:
   - stderr を表示する。
   - 診断する:
     - `durations.json not found` → `{{adf:skill video-edit:narration}}` を先に実行するか、
       ナレーション無しのプロジェクトなら `narration_enabled` を `false` にするよう伝える。
     - `run {{adf:skill video-edit:cut}} before generating subtitles` → セグメントが未切り出し。
       `{{adf:skill video-edit:cut}}` を先に実行するよう伝える。
     - `no segment carries a "caption"` → `narration_enabled: false` のプロジェクトで
       セグメントに `caption` が 1 つも無い。字幕にする文言を `caption` へ入れるよう伝える。
     - セクションテキストの欠落 → 尺情報にはあるがスクリプトにテキストがないセクション。
   - 報告して止まる。

4. スクリプトがゼロで終了した場合:
   - `--mode auto` の場合: 出力 SRT のパスとキュー数を報告する。
   - `--mode review` の場合: レビュー用 txt のパスを報告し、編集後に
     `{{adf:skill video-edit:subtitle}} --import <lang>` を実行するよう伝える。

## 出力

以下を返す:
- ステータス: 成功または失敗
- 出力ファイルのパス
- 生成されたキュー数
- セクション数とタイミングサマリー
