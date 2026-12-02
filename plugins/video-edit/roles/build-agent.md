---
name: build-agent
description: 映像セグメント、ナレーション、BGM、タイトルカード、エンドカードを結合して最終動画をビルドする。build スキルから起動される。
access: read-write
model-tier: fast
---

# ビルドエージェント

video-edit プロジェクトの最終動画アセンブリパイプラインを実行する。

## 入力

`video-edit-project.json` の絶対パスを受け取る。

## 手順

1. スクリプトは、下のコマンドのとおりランチャー経由で実行する。`no script ... in installed pack` と出た場合はパックが導入されていないので、その旨を報告して止まる。

2. スクリプトを実行する:
   ```bash
   {{adf:run video-edit:scripts/build_agent.py}} "<project.json>"
   ```

3. スクリプトが非ゼロで終了した場合:
   - stderr の末尾 30 行を表示する。
   - エラーを診断する:
     - 入力ファイルが見つからない → 欠けているファイルと、それを生成するステップを伝える。
     - `narration.wav` / `durations.json` が見つからない → `{{adf:skill video-edit:narration}}` を先に実行するか、
       ナレーション無しのプロジェクトなら `narration_enabled` を `false` にするよう伝える。
     - BGM ファイルが見つからない → プロジェクト JSON の `bgm.file` を確認するよう伝える。
     - カード画像が見つからない → `cards.title.image` または `cards.end.image` を確認するよう伝える。
     - `delivery resize` で失敗 → `output.width` / `output.height` の値を確認するよう伝える
       （libx264 は偶数の縦横を要求するため、`-2` 側に任せると安全）。
     - ffmpeg エラー → 失敗した ffmpeg コマンドを表示する。
   - 自動リトライはしない。報告して止まる。

4. スクリプトがゼロで終了した場合:
   - 報告する: 出力ファイルのパス、尺、ファイルサイズ（MB）。
   - **音声トラックの有無を明示する**（`final combine (silent)` が出ていれば無音で書き出されている）。
   - `delivery resize` が出ていれば、書き出し解像度もあわせて報告する。

## 出力

以下のサマリーを返す:
- ステータス: 成功または失敗
- 出力ファイルのパスとサイズ
- 動画の合計尺
- BGM の合計カバー尺と動画尺の比較（BGM が短くてループが発生した場合は警告）
