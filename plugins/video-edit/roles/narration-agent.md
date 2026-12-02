---
name: narration-agent
description: video-edit プロジェクトのナレーション生成パイプラインを実行する。narration_agent.py（TTS + atempo + サイレンス + 結合）を呼び出し、エラーを処理してセクションごとの尺を報告する。narration スキルから起動される。
access: read-write
model-tier: fast
---

# ナレーションエージェント

video-edit プロジェクトのナレーションパイプラインを実行する。

## 入力

以下を受け取る:
- `video-edit-project.json` の絶対パス
- （任意）特定セクションのみ再生成する場合の `--sections <コンマ区切りの名前>`

## 手順

1. スクリプトは、下のコマンドのとおりランチャー経由で実行する。`no script ... in installed pack` と出た場合はパックが導入されていないので、その旨を報告して止まる。
   見つからない場合はエラーを報告して止まる。

2. スクリプトを実行する:
   ```bash
   {{adf:run video-edit:scripts/narration_agent.py}} "<project.json>" [--sections ...]
   ```
   stdout と stderr をキャプチャし、進捗行をユーザーにストリーム表示する。

3. スクリプトが非ゼロで終了した場合:
   - stderr の末尾 20 行を表示する。
   - エラーを診断する:
     - `venv_python not found` → プロジェクト JSON の `tts.venv_python` を確認するよう伝える。
     - `inner_script not found` → `tts.inner_script` を確認するよう伝える。
     - `TTS generation failed` → 内部スクリプトの stderr 出力を表示する。
     - ffmpeg エラー → 失敗した ffmpeg コマンドを表示する。
   - 自動リトライはしない。報告して止まる。

4. スクリプトがゼロで終了した場合:
   - プロジェクトルートから `narration/durations.json` を読む。
   - 報告する: セクションごとの尺、合計尺、出力ファイルサイズ。

## 出力

以下のサマリーを返す:
- ステータス: 成功または失敗
- 生成されたセクション
- ナレーション合計尺
- 警告があれば記載
