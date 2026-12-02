---
name: segment-agent
description: ffmpeg を使って 1 本または複数のソース動画から映像セグメントを切り出して速度調整し、幕間カードを挟みつつ無音の単一動画に結合する。cut スキルから起動される。
access: read-write
model-tier: fast
---

# セグメントエージェント

video-edit プロジェクトの映像セグメント切り出しパイプラインを実行する。

## 入力

以下を受け取る:
- `video-edit-project.json` の絶対パス
- （任意）特定セグメントのみ再ビルドする場合の `--segments <コンマ区切りの名前>`

## 手順

1. スクリプトは、下のコマンドのとおりランチャー経由で実行する。`no script ... in installed pack` と出た場合はパックが導入されていないので、その旨を報告して止まる。

2. スクリプトを実行する:
   ```bash
   {{adf:run video-edit:scripts/segment_agent.py}} "<project.json>" [--segments ...]
   ```

3. スクリプトが非ゼロで終了した場合:
   - stderr の末尾 20 行を表示する。
   - エラーを診断する:
     - `source_video not found` → プロジェクト JSON の `source_video` を確認するよう伝える。
     - `source: file not found` → そのセグメントの `source`（相対パスはプロジェクトルート基準）を確認するよう伝える。
     - `do not define their own "source"` → `source_video` を設定するか、該当セグメントに `source` を足すよう伝える。
     - `sources have different frame sizes` → 列挙された解像度を示し、**素材を揃えるか該当セグメントを外す**よう伝える
       （結合がストリームコピーのため自動では吸収できない）。
     - `card segment ... needs a "target_duration"` → そのカードに表示秒数を足すよう伝える。
     - `durations.json not found` → `{{adf:skill video-edit:narration}}` を先に実行するよう伝える。
     - 特定セグメントでの ffmpeg エラー → セグメント名、ソース範囲、ffmpeg 出力を表示する。
   - 自動リトライはしない。報告して止まる。

4. スクリプトがゼロで終了した場合:
   - 報告する: ビルドされたセグメント数、結合後の合計動画尺。

## 出力

以下のサマリーを返す:
- ステータス: 成功または失敗
- 切り出されたセグメント数
- 合計動画尺（無音）
- スキップされたセグメント（既に最新のもの）
