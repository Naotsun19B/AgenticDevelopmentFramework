# video-edit

台本 → TTS のナレーション → 映像の切り出し → 最終動画のビルド → 字幕 → 公開の準備までを、1 つのプロジェクトファイル（`video-edit-project.json`）で管理する、動画編集のパック。各段の状態と、再実行が要る段（dirty）をプロジェクトファイルが持つので、台本を直したあとに、どこからやり直せばよいかが分かる。

映像と音声の処理は ffmpeg で行う。ナレーションの TTS は、パックの外にある TTS の環境を呼ぶ（§4）。ナレーションを付けないプロジェクトも作れる。

## 1. 構成

| スキル | 内容 |
|---|---|
| `init` | カレントディレクトリに、フォルダの骨格と `video-edit-project.json` を作る。ナレーションの有無、書き出し解像度、TTS の設定を聞く |
| `screenplay` | ナレーションの台本（セクションの並び）を作る・直す。対話での編集（既定）、テキストファイルへの書き出し（`--bulk`）と読み戻し（`--import`） |
| `footage-guide` | 台本から、セクションごとに撮るべき映像と素材の長さの目安を書いた撮影ガイドを作る |
| `narration` | セクションごとに TTS で音声を作り、速度を整えて 1 本の音声に結合する。役割 `narration-agent` に委譲する |
| `cut` | 素材の動画からセグメントを切り出して速度を合わせ、無音の 1 本の映像に結合する。役割 `segment-agent` に委譲する |
| `build` | タイトルカード、映像、エンドカード、ナレーション、BGM を合わせて最終動画を書き出す。役割 `build-agent` に委譲する |
| `subtitle` | 言語ごとに SRT の字幕を作る。手で翻訳する言語は、編集用のテキストを書き出して読み戻す。役割 `subtitle-agent` に委譲する |
| `upload-prep` | YouTube などへの公開用の下書き（タイトル案、説明文、チャプター、タグ、サムネイル、基本設定）を作る |
| `status` | 各段の状態、dirty の一覧、設定の要約、次の手を表示する（読み取りのみ） |

| 役割 | 内容 |
|---|---|
| `narration-agent` | `narration_agent.py` を実行し、セクションごとの尺を報告する |
| `segment-agent` | `segment_agent.py` を実行し、切り出したセグメントの数と合計の尺を報告する |
| `build-agent` | `build_agent.py` を実行し、出力ファイル、尺、サイズ、音声トラックの有無を報告する |
| `subtitle-agent` | `subtitle_agent.py` を実行し、出力ファイルとキューの数を報告する |

- 役割はどれも、スクリプトをランチャー経由（`{{adf:run video-edit:scripts/...}}`）で 1 回実行し、失敗したらエラーの種類ごとの原因を示して止まる。自動でやり直さない。
- 役割の定義は `access: read-write`、`model-tier: fast`。

| スクリプト | 役目 |
|---|---|
| `narration_agent.py` | TTS の呼び出し、`atempo` による速度の調整、セクション間の無音の挿入、結合、尺の記録（`durations.json`） |
| `segment_agent.py` | セグメントの切り出しと速度の調整（`setpts`）、静止画カードの描画、ストリームコピーでの結合 |
| `build_agent.py` | タイトルカードとエンドカードの描画、映像の結合、BGM の EQ と区間ごとの音量、ナレーションの遅延、書き出し解像度への再エンコード、ラウドネスの正規化、最終の多重化 |
| `subtitle_agent.py` | SRT の生成と、手で翻訳するための編集用テキストの生成 |

台本の編集、撮影ガイド、手で翻訳した字幕の読み戻し、公開用の下書きは、スクリプトを使わずにスキルが行う。

## 2. 流れ

### 2.1 ナレーションあり（既定）

```
init → screenplay → footage-guide → narration → cut → build → subtitle → upload-prep
```

| 段 | 前提 | 主な出力 |
|---|---|---|
| `screenplay` | なし | `script.sections`（`name`、`text`、`bgm_zone`。字幕だけ別の表記にするなら `subtitle_text`） |
| `footage-guide` | `screenplay` が済んでいる | `footage-guide.md` |
| `narration` | `screenplay` が済んでいる。`tts.venv_python` と `tts.inner_script` が設定してある | `narration/narration.wav`、`narration/durations.json` |
| `cut` | `narration` が済んでいる | `segments/<name>.mp4`、`work/main_video_silent.mp4` |
| `build` | `cut` と `narration` が済んでいる | `output/<プロジェクト名>-final.mp4` |
| `subtitle` | `narration` が済んでいる | `output/<lang>.srt` |
| `upload-prep` | なし（チャプターの時刻は `durations.json` と `cards` から計算する） | `upload-draft.txt` |

- セグメントの出力の尺は、`target_duration` があればそれ、無ければ `section` のナレーションの尺（最後のセクション以外は無音の間を足す）で決まる。速度は `(end - start) / target_duration`。
- 字幕のキューは、セクションのテキストを段落か 2 行ごとに分け、セクションの尺を文字数の比で配る。

### 2.2 ナレーションなし（`narration_enabled: false`）

```
init → cut → build → subtitle
```

- 各セグメントの尺は、セグメントの `target_duration` だけで決まる。
- 字幕は、セグメントの `caption` を 1 キューとし、そのセグメントの実際の尺を占める。`caption` の無いセグメントは時間だけ進む。
- BGM の区間ごとの音量は、セグメントの `bgm_zone` から決まる。BGM のファイルが無ければ、音声トラックを持たない動画を書き出す（`build` はここで BGM を聞かない）。

### 2.3 セグメント

`segments[]` には、映像のカットと静止画のカードを混ぜて並べられる。並び順がそのまま時間の並びになる。

- 映像のカットは `start` / `end`（秒）を持つ。素材は、セグメントの `source` があればそれ、無ければプロジェクトの `source_video`。複数の素材から編集できる。
- カードは `card`（画像）と `target_duration` を持ち、映像と同じフレームサイズへ、縦横比を保って余白を黒で埋めて合わせる。
- 相対パスは、プロジェクトのルートからたどる。
- 結合はストリームコピーで行うので、**すべての素材のフレームサイズがそろっている必要がある**。そろっていなければ、切り出しの前にエラーで止まる。
- カードだけのプロジェクトは作れない（フレームサイズの基準が無いため）。

### 2.4 状態と dirty

プロジェクトファイルの `state` が各段の状態（`pending` / `done`。字幕は言語ごとの `subtitle_<lang>` で、`review` もある）を、`dirty[]` が再実行の要る段を持つ。

| きっかけ | `dirty[]` に足すもの |
|---|---|
| 台本のテキストが変わった（`screenplay`） | `narration`、`segments`、`build`、全言語の `subtitle_<lang>` |
| ナレーションの尺が変わった（`narration`） | `segments`、`build`、全言語の `subtitle_<lang>` |
| セグメントを作り直した（`cut`） | `build` |

- 各段は、済んだら自分の名前を `dirty[]` から外す。
- `narration` は、`raw/` に音声が無いセクションだけを TTS にかける（`--force` で全部）。`cut` は、出力が無いセグメントだけを作る（`--force` で全部）。ただし `dirty[]` に `segments` があれば、`segment_agent.py` はすべてのセグメントを作り直す。
- 字幕だけを別の表記にする `subtitle_text` は TTS へ渡さないので、直しても音声の作り直しは要らない。

## 3. このパックが置くファイル

すべてプロジェクトのフォルダ（`init` を実行したカレントディレクトリ）に置く。ユーザーデータ領域には何も置かず、秘密情報も扱わない。

| ファイル | 内容 |
|---|---|
| `video-edit-project.json` | プロジェクトの設定と状態。台本、セグメント、TTS、BGM、カード、字幕の言語、公開用の情報、出力先のパス |
| `script-review.txt` | 台本の一括編集用のテキスト（`screenplay --bulk`） |
| `footage-guide.md` | 撮影ガイド |
| `narration/raw/<name>.wav` | TTS の出力（セクションごと） |
| `narration/sections/<name>.wav` | 速度を整えたセクションの音声と、無音の `_silence.wav` |
| `narration/narration.wav`、`narration/durations.json` | 結合したナレーションと、セクションごとの尺・無音の長さ・合計 |
| `segments/<name>.mp4`、`segments/concat.txt` | 切り出したセグメントと、結合の一覧 |
| `work/` | 途中のファイル（無音の本編、カードの映像、結合した映像、処理した BGM、遅らせたナレーション、ミックスした音声など） |
| `output/<プロジェクト名>-final.mp4` | 最終動画（プロジェクト名の空白は `_` に置き換える） |
| `output/<lang>.srt` | 字幕。`subtitle_agent.py` が書くものは UTF-8 の BOM 付き。手で翻訳する言語は、スキルが編集用テキストから書く |
| `subtitle-<lang>-review.txt` | 手で翻訳する言語の編集用テキスト（名前は `subtitles[].review_file` で変えられる） |
| `upload-draft.txt` | 公開用の下書き |

- フォルダ名とファイル名の多くは、プロジェクトファイルの `paths` で変えられる。
- TTS のモデルのキャッシュは `tts.cache_dir` に置く（無ければ `narration/raw/.cache`）。

### 3.1 プロジェクトファイルの主な設定

| キー | 内容 |
|---|---|
| `narration_enabled` | ナレーションを付けるか（既定 `true`） |
| `output.width` / `output.height` | 書き出し解像度。片方だけならもう一方を縦横比から決める。無ければ素材の解像度のまま |
| `output.crf` / `output.preset` | 再エンコードの品質（既定 23 / `slow`） |
| `output.loudness_lufs` / `output.true_peak_db` | ラウドネスの正規化の目標（`true_peak_db` の既定は -1.5）。`loudness_lufs` があるときだけ、測ってから補正する 2 回の処理をする。線形の補正にならなかったときは警告を出す |
| `tts.atempo` / `tts.silence_gap_s` | ナレーションの速度（既定 0.85）と、セクション間の無音（既定 0.5 秒） |
| `bgm.file` / `bgm.eq` / `bgm.zones` / `bgm.ramp_s` | BGM のファイル、EQ のフィルター、区間の種類ごとの音量、音量を変えるときの時間 |
| `cards.title` / `cards.end` | 先頭と末尾のカードの画像と秒数。タイトルの画像が無ければ黒の画面になる。途中に挟むカードは `segments[]` に書く |
| `subtitles[]` | 字幕の言語と、自動（`auto`）か手で翻訳するか（`manual`） |
| `upload` | 公開先と、説明文に載せる名前やリンク |

`init` が書くひな形にない `output.loudness_lufs` と `output.true_peak_db` は、`build_agent.py` だけが読む。

## 4. 前提のツール

| ツール | 使う場面 |
|---|---|
| Python | スクリプトの実行（ランチャー経由） |
| `ffmpeg` / `ffprobe` | すべての映像と音声の処理と、尺・フレームサイズの取得。`PATH` から名前で呼ぶ。映像は `libx264`、最終の音声は AAC で書き出す |
| TTS の環境 | ナレーションの生成。パックには含まれない（下記） |

TTS は、利用者が用意した Python の仮想環境と、その中で動く「内部スクリプト」を、プロジェクトファイルの `tts` に書いて使う。

- 既定のエンジンとモデルは VoxCPM2（`tts.engine: voxcpm2`、`tts.model: openbmb/VoxCPM2`）。
- `narration_agent.py` は、`tts.venv_python` で `tts.inner_script` を起動し、セクションの一覧・声のデザインのプロンプト（`tts.voice_prompt` のファイルの中身）・出力先・キャッシュ先・モデル名を JSON で標準入力へ渡す。内部スクリプトは、出力先へ `<name>.wav` を書き、結果の JSON（`status` と、セクションごとの `results`）を標準出力へ返す。標準エラーの `BATCH_` で始まる行は進み具合として表示する。
- 起動するときの作業ディレクトリは内部スクリプトの 2 つ上のフォルダ、`PYTHONPATH` はその下の `src`。Hugging Face のキャッシュは `tts.cache_dir` の下に向ける。時間の上限は 30 分。
- 子プロセスの `PATH` には、`tts.venv_python` のあるフォルダと、Windows のフォルダ（`SystemRoot`）とその `System32` だけを置く。この組み方は Windows を前提にしている。
- VoxCPM2 のトークナイザが受け付けない記号（em ダッシュ、en ダッシュ、曲線のダブルクォート、左のシングルクォート）は、TTS へ渡す直前に置き換える。プロジェクトの台本は書き換えないので、字幕には元の表記が残る。

## 5. ハーネスによる違い

- スキルに事前に許可するツールの一覧と引数のヒント、役割に許可するツール（どれも `Bash`、`Read`）は、ハーネスの層（`harnesses/<harness>/overlays/video-edit.json`）にある。いまは Claude Code の層にだけある。
- スキルが尋ねる質問（`init` の設定、`cut` の素材のパス、`build` のカードと BGM のパス、`upload-prep` の不足情報など）は、質問用のツールがあるハーネスではそのツールで、無いハーネスでは応答の本文で尋ねる。
- スキルと役割の本文にあるスキル・役割・スクリプトの参照（`{{adf:skill ...}}`、`{{adf:role ...}}`、`{{adf:run ...}}`）は、導入のときにそのハーネスの呼び出し方に置き換わる。スクリプトの呼び出しは、どのハーネスでも同じランチャーのコマンドになる。
- スクリプトが出すエラーの文の中の案内（`Run /video-edit:narration first` など）は、Claude Code の呼び出し方で書かれている。

## 6. テスト

このパックには自動テストが無い（`tests/` が無い）。

実際に確かめたことと、まだ確かめていないことは `docs/features.md` §7.2 にある。動画の生成そのものと、Codex での動作は、まだ確かめていない。
