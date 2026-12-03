---
name: init
description: カレントディレクトリに新しい video-edit プロジェクトを初期化する
---

カレントディレクトリに新しい video-edit プロジェクトを初期化する。

## 手順

1. カレントディレクトリに `video-edit-project.json` が既に存在する場合は警告してから止まる。

2. 以下の情報を会話で収集する（`{{adf:arguments}}` に含まれていれば省略してよい）:
   - プロジェクト名
   - ソース動画のパス（省略可。後から `{{adf:skill video-edit:cut}}` で設定できる。
     **複数素材から編集する場合は設定せず**、セグメントごとに `source` を書く）
   - **ナレーションを付けるか**（`narration_enabled`）
   - **書き出し解像度**（決まっているなら `output.width` / `output.height`。未定なら null のまま）
   - TTS 設定（`narration_enabled` が `false` なら**まるごと省略する**）:
     - `venv_python`: TTS venv 内の Python 実行ファイルのパス
     - `inner_script`: TTS バッチ処理の内部スクリプトのパス
     - `voice_prompt`: 音声デザインプロンプトファイルのパス（省略可）
     - `cache_dir`: TTS モデルキャッシュディレクトリのパス

   `narration_enabled` が `false` のとき、尺はナレーションではなく各セグメントの
   `target_duration` で決まり、字幕はセグメントの `caption` から作られ、
   BGM が無ければ音声トラックを持たない動画になる。

3. カレントディレクトリ以下に次のディレクトリ構造を作成する:
   ```
   narration/raw/
   narration/sections/
   segments/
   work/
   output/
   ```

4. 以下の構造で `video-edit-project.json` を書き込む:

```json
{
  "_version": 1,
  "project": {
    "name": "<プロジェクト名>",
    "root_dir": "<カレントディレクトリの絶対パス>"
  },
  "state": {
    "screenplay": "pending",
    "footage_guide": "pending",
    "narration": "pending",
    "segments": "pending",
    "build": "pending",
    "upload_prep": "pending"
  },
  "dirty": [],
  "narration_enabled": true,
  "output": {"width": null, "height": null, "crf": 23, "preset": "slow"},
  "tts": {
    "engine": "voxcpm2",
    "venv_python": "<venv_python>",
    "inner_script": "<inner_script>",
    "model": "openbmb/VoxCPM2",
    "voice_prompt": "<voice_prompt または null>",
    "cache_dir": "<cache_dir>",
    "atempo": 0.85,
    "silence_gap_s": 0.5
  },
  "script": {
    "sections": []
  },
  "source_video": "<source_video または null>",
  "segments": [],
  "bgm": {
    "file": null,
    "eq": "highpass=f=100,equalizer=f=300:width_type=o:width=2:g=-3",
    "zones": {
      "intro": 0.50,
      "narr": 0.10,
      "demo": 0.13,
      "safety": 0.063,
      "cta": 0.126,
      "end": 0.40
    },
    "ramp_s": 2.0
  },
  "cards": {
    "title": {"image": null, "duration_s": 3.0},
    "end":   {"image": null, "duration_s": 10.0}
  },
  "subtitles": [],
  "upload": {
    "platform": "youtube",
    "product_name": null,
    "fab_url": null,
    "docs_url": null,
    "demo_url": null,
    "extra_links": {}
  },
  "paths": {
    "narration_raw_dir":      "narration/raw",
    "narration_sections_dir": "narration/sections",
    "narration_wav":          "narration/narration.wav",
    "durations_json":         "narration/durations.json",
    "segments_dir":           "segments",
    "work_dir":               "work",
    "output_dir":             "output",
    "script_review":          "script-review.txt",
    "footage_guide":          "footage-guide.md",
    "upload_draft":           "upload-draft.txt"
  }
}
```

5. 作成内容を報告し、次のステップとして `{{adf:skill video-edit:screenplay}}` を【次の推奨コマンド】の書式で提案する。
