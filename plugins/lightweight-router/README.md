# lightweight-router

主モデルが担っている判断のうち、**閉じた軽い判断**を小さな判定係へ切り出す。役割は 3 つ。

1. **ターン終了ガード**: 応答の最終文が質問・宣言で終わっていて、そのままではセッションが止まってしまう場合に、停止をブロックする
2. **次の手の書式の検査**: 次に実行するコマンドを勧める応答が、command-buttons パックの書式（`【次の推奨コマンド】`）に沿っていなければ、停止を 1 回差し戻す。判定係は使わない
3. **ルーティング判定**: 次の一手の候補と、ツール結果の分類。既定は shadow（判定して記録・表示するだけで、モデルが見るものを変えない）

パックの共通部分（`core/`）が持つのは、**ターン終了ガードの判定**（最終文の切り出し、正規表現による判定、判定係の答えの検証、最終的な判定）、
**判定係への問い合わせ方**（要求と応答の形、ローカルの判定係、プロンプト）、**調整できる値**、判定の状況を表示側へ伝える**状態ファイル**の形。
どれもハーネスに触れない関数で、ハーネスも判定係のサーバーも無しでテストできる。

ハーネスの拡張が持つのは、イベントの配線、実際の送信（モデルの呼び出し、HTTP、タイマー）、停止の差し戻しとその文面、記録、コマンド。
ルーティング判定は、今は Claude Code の拡張がすべて持つ。
Codex と Antigravity では、停止フック（`scripts/native-stop-guard.ts`）がターン終了ガードと次の手の書式の検査を行う（下の「Codex と Antigravity の停止フック」）。

## 構成

| ファイル | 役割 |
|---|---|
| `core/turn-ending.ts` | ターン終了の判定。最終文の切り出し、正規表現、判定係の答えの検証、差し戻すかどうか |
| `core/closing-classifier.ts` | 判定係との契約（要求・応答・失敗の形）と、問い合わせの手順（`classifyClosing`）。送信はホストが渡す関数で行う |
| `core/closing-prompt.ts` | 一般のモデルに最終文の種類を尋ねるプロンプト |
| `core/local-classifier.ts` | PC 上の小型モデルの判定係。自己申告の確信度ではなく、ラベルの先頭トークンの確率を使う |
| `core/guard-settings.ts` | 調整できる値の読み取りと、設定ファイルへの書き戻し |
| `core/session-status.ts` | 状態ファイルの置き場所・形・読み書き |
| `scripts/prune_sessions.py` | 長く書かれていないセッションの状態ファイルを消す |
| `scripts/native-stop-guard.ts` | Codex と Antigravity の停止フック。`core/` の判定と command-buttons の書式の検査を呼び、差し戻しと状態ファイルの書き込みを行う |
| `hooks/hooks.json` | 停止フックの定義。Claude Code では拡張モジュールが同じことをするので、Codex と Antigravity にだけ生成する |
| `harnesses/claude/extensions/lightweight-router/hooks/register.ts` | Claude Code の拡張モジュール。エンジンに触れる唯一のファイル（イベントの配線、判定係への送信、記録の読み書き、コマンド） |
| `harnesses/claude/extensions/lightweight-router/lib/` | ルーティングの入力の組み立て・判定係ごとの変換・結果の検証・集計と、差し戻しの文面。副作用のない関数だけ |

判定係は差し替えられる（`lib/providers.ts`）。`haiku`（既定）、`local`（PC 上の小型モデル。既定では localhost の Ollama へ送り、ターン終了ガードだけを判定する）、`jev`（差し込み口のみ）。

## 守っていること

- 権限は増やさない。ツール呼び出しの許可・拒否には関わらない
- 主モデルとサブエージェントのモデルは変えない
- 判定の失敗（タイムアウト、不正な応答）はすべて「主モデルに任せる」に落ち、セッションを止めない。ターン終了ガードは、判定係が使えないとき正規表現で判定する
- 1 回の停止で差し戻すのは 1 回。差し戻したあとのやり直しの応答は検査しない（差し戻しの繰り返しで止まれなくなるのを避ける）。
  同じ停止をほかのパックの終了時のガード（応答の言語など）も差し戻すときは、両方の理由を 1 つの答えにまとめて返す
- **正規表現は日本語の文末を見る**（「〜ますか」「〜します」など）。日本語以外の応答で正規表現が拾うのは、文末の疑問符だけ。
  それ以外の質問・宣言は、判定係のラベルが下限を超えたときだけ差し戻しになる
- 判定係へ渡すのは、上限を付けた抜粋だけ。API キーなどは伏せ字にする。会話の全文、環境変数、ファイルの本文は渡さない

## モード

| モード | 判定 | モデルへの影響 |
|---|---|---|
| `off` | しない | なし |
| `shadow`（既定） | 非同期に判定 | なし。状態表示と記録のみ |
| `advisory` | 同期で判定（最大 5 秒） | 主モデル以外を勧める判定で、確信度が 0.80 以上のときだけ、短い補足を 1 つ付ける |

ターン終了ガードは、モードとは独立にオン・オフする。

## 次の手の書式の検査

書式と判定は command-buttons パックが持つ（`rules/next-commands.md` と `core/command-lines.ts` の `checkRecommendation`）。
この拡張は、その判定をターンの終わりに呼び、結果に応じて差し戻す。判定は決まった規則だけで行い、判定係は使わない。

| 検査 | いつ見るか | 差し戻す応答 |
|---|---|---|
| ブロックの崩れ | 毎ターン | 見出しの別表記（`## 次の推奨コマンド` など）、見出しの重複、見出しの直後にコードブロックが無い、閉じていない、コマンドでない行、空のブロック、`【ほかの候補】` だけ・推奨より前にある |
| 文だけの勧め | プラグインのスキルを実行したターンだけ | 見出しを書かず、文やインラインコードで今のセッションのプラグインのコマンドを勧めた |

- 差し戻しは 1 回の停止につき 1 回で、ターン終了ガードと同じ答えにまとめる
- **書式どおりのブロックで終わる応答は、「宣言」では差し戻さない**（最終文はブロックの前の文で判定する）。「質問」で終わるときは、質問をやめてブロックで終えるよう差し戻す
- ターン終了ガードの差し戻しの文面は、ブロックがあったなら書き直した応答の最後にそのまま残し、勧めたコマンドを自分で実行しないよう求める
- 動かし方は `guardOptions.nextCommands` で選ぶ（下の表）。ターン終了ガードのオン・オフとは独立している
- 記録は検査の結果（種類・差し戻したか・スキルのターンか）と時刻だけで、応答の本文は残さない。`/lr-guard` が集計を出し、`/lr-guard reset` が消す

## Codex と Antigravity の停止フック

Claude Code の拡張と同じ `core/` の判定を、停止フックから呼ぶ。設定ファイル（`config/lightweight-router.json`）の `guard`・`provider`・`guardOptions` も同じものを読む。

| 検査 | Codex | Antigravity |
|---|---|---|
| 次の手の書式の崩れ | 差し戻す（`guardOptions.nextCommands`） | 同じ |
| 宣言で終わった応答 | 差し戻す。停止フックの入力に背景の処理の情報が無いので、背景の処理を待つ宣言も 1 回差し戻されうる | 差し戻す。背景の処理が動いている（`fullyIdle` が偽）ときは差し戻さない |
| 質問で終わった応答 | 質問ツールで聞き直すよう 1 回差し戻す。停止フックにはツール一覧が届かないため、使えない場合は本文での再質問を許す | 背景の処理が動いていなければ、質問ツールで聞き直すよう差し戻す |
| 文だけの勧め | 検査しない（スキルを実行したターンかを、停止フックからは知れない） | 同じ |

- 書式どおりのブロックで終わる応答は、ブロックの前の文で判定し、宣言では差し戻さない
- 判定係が `local` なら、文末の判定にローカルの判定係を使い、使えなければ正規表現で判定する。`haiku` と `jev` は Claude Code の拡張の中にしか無いので、正規表現で判定する
- 差し戻したあとのやり直し（`stop_hook_active`）は検査しない
- 結果は状態ファイルの `guard` に書き、Paseo の `lr-status` のピルに出る。判定の記録（`/lr-guard` の集計）とルーティング判定は無い
- Codex では、利用者が Codex の画面でフックの信頼を承認するまで動かない

## コマンド（Claude Code の拡張）

| コマンド | 内容 |
|---|---|
| `/lr-status` | モード、判定係、有効なワークフロー、直近の判定 |
| `/lr-mode off\|shadow\|advisory` | モードの変更 |
| `/lr-provider haiku\|jev\|local` | 判定係の変更 |
| `/lr-stats` / `/lr-reset-stats` | 呼び出し数・レイテンシ・一致率などの集計と、その消去 |
| `/lr-last` | 直近の判定の詳細 |
| `/lr-guard` / `/lr-guard on\|off\|reset` | ターン終了ガードと次の手の書式の検査の記録、ガードの切り替え、記録の消去 |

## 設定と状態の置き場所

どちらもユーザーデータ領域（環境変数 `ADF_HOME`、無ければ `~/.adf`）に置く。

| 置き場所 | 中身 | 書く側 |
|---|---|---|
| `config/lightweight-router.json` | `{ mode, provider, guard }` と、任意の `guardOptions`。起動元（ターミナル、デスクトップ、エディタ）が違っても同じ値になるよう、1 つのファイルで共有する | コマンド（`guardOptions` は人が編集する） |
| `state/lightweight-router/sessions/<セッション ID>.json` | そのセッションの直近の状態（待機中の行、ルーティングの判定、ターン終了の判定） | 拡張モジュール |

状態ファイルは、エージェントの画面の外にある表示（例: Paseo のピル）が読む。表示側は読むだけで、書き換えも削除もしない。
14 日書かれていないファイルは `scripts/prune_sessions.py` が消す。拡張モジュールが、セッションごとに 1 回、古いファイルがあるときだけランチャー経由で実行する。

### ターン終了ガードの調整（`guardOptions`）

設定ファイルに `guardOptions` を書くと、次の値を変えられる。書かなかった値は既定のまま。範囲外や型の違う値は、その値だけ既定に戻る。
コマンドがファイルを書き直しても、既定と違う値は残る。変更は、次のプロンプトから反映される。

```json
{
  "mode": "shadow",
  "provider": "local",
  "guard": true,
  "guardOptions": {
    "timeoutMs": 4000,
    "nextCommands": "block",
    "confidenceMin": 0.6,
    "local": {
      "url": "http://127.0.0.1:11434/api/chat",
      "model": "qwen3.5:2b",
      "keepAlive": "30m",
      "labelProbabilityMin": 0.8
    }
  }
}
```

| キー | 既定 | 意味 |
|---|---|---|
| `nextCommands` | `block` | 次の手の書式の検査。`off`（しない）、`record`（記録だけ）、`block`（記録して差し戻す） |
| `timeoutMs` | `4000` | 判定係を待つ上限（500〜30000）。超えたら正規表現で判定する |
| `confidenceMin` | `0.6` | 自分の下限を持たない判定係（`haiku`）のラベルを採用する、確信度の下限 |
| `local.url` | localhost の Ollama | ローカルの判定係の送信先。**最終文と、その前の 1 文がここへ送られる。** 別のホストを指すと、その文が PC の外へ出る |
| `local.model` | `qwen3.5:2b` | 尋ねるモデル |
| `local.keepAlive` | `30m` | サーバーがモデルを読み込んだままにする時間 |
| `local.labelProbabilityMin` | `0.8` | ローカルの判定係のラベルを採用する、確率の下限。下回ると正規表現で判定する |

判定の記録（集計の元）は、ハーネスがプラグインごとに持つ保存領域に置く。ラベル・数値・短いアクション名だけを残し、プロンプトや出力の本文は残さない
（ターン終了ガードで判定係と正規表現が食い違った行だけ、見直しのために最終文を残す）。

## テスト

```bash
# ターン終了の判定、判定係、調整できる値、状態ファイルの形（リポジトリのルートで）
node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/turn-ending.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/closing-classifier.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/local-classifier.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/guard-settings.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/session-status.test.ts

# 状態ファイルの片付け
python -m unittest discover -s plugins/lightweight-router/tests

# Codex と Antigravity の停止フック（配布物の実行用ファイルを組み立てて動かす）
python -m unittest tests.deploy.test_native_hooks

# Claude Code の拡張（生成したプラグインのフォルダで）
claude plugin test .
```
