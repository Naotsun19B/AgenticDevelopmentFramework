# auto-resume

API の一時的なエラーでエージェント側の再試行が尽き、ターンが止まったときに、少し待ってから作業を再開する。

3 つの部分に分かれている。

| 部分 | 持ち主 | 役割 |
|---|---|---|
| 失敗の報告 | このパックのフック（ハーネスが実行する） | ハーネスが失敗をどう呼んだか（`overloaded` など）を、セッションごとのファイルに書く |
| 判断と進行 | このパックの `core/` | どの失敗を再開するか、待ち時間、上限、文面。失敗と報告の突き合わせ、予約、取り消し |
| 実行 | 開発環境の接続層（今あるのは Paseo のプラグイン `auto-resume-status`） | ターンの失敗・開始・終了を進行役へ伝え、時計・ファイル・エージェントへの送信を貸す |

**接続層が無いセッションでは再開しない。** 単体の CLI で開いたセッションは、失敗の報告は書くが、それを読んで再開する相手がいない。
別の開発環境で再開させたいときは、その開発環境向けの接続層を足す（`core/resume-supervisor.ts` の `SupervisorPorts` を実装する）。

**ハーネスが失敗を報告しないセッションも再開しない。** 開発環境に届くのは「ターンが失敗した」ことと自由文だけで、
再試行で越えられる失敗かどうかを見分けるには足りない。失敗時のフックを持たないハーネス（Codex）は、今は対象外。

## 構成

| ファイル | 役割 |
|---|---|
| `hooks/hooks.json` | ターンの失敗時（`turn-failure`）に `scripts/report_failure.py` を実行する |
| `scripts/report_failure.py` | 失敗の報告を書く。14 日より古い報告を消す |
| `core/failure-report.ts` | 失敗の報告の置き場所・形・読み取り |
| `core/resume-policy.ts` | 失敗の見分け、待ち時間、1 時間あたりの回数、再開の文面 |
| `core/resume-settings.ts` | 調整できる値の置き場所と読み取り |
| `core/resume-controller.ts` | 1 つのセッションの、失敗と再開の状態遷移 |
| `core/resume-supervisor.ts` | 進行役。開発環境が貸す時計・ファイル・送信の上で、上の判断を動かす |
| `core/session-status.ts` | 状態ファイルの置き場所・形・読み書き |

`core/` は副作用のない関数と、貸されたものだけを使う進行役で、ハーネスも開発環境も無しでテストできる。

## 振る舞い

1. ターンが失敗すると、ハーネスのフックが報告を書き、開発環境が「失敗した」ことを進行役へ伝える。
   届く順序は問わない。進行役は報告を 5 秒まで待ち、時刻が 30 秒以内のものだけを、その失敗の報告として扱う
2. 報告が次に当たれば、再開を予約する

   | 判定 | 条件 |
   |---|---|
   | 再開する | `overloaded`、または詳細かエラー行が `529` / `overload` を含む |
   | 再開する | `server_error` |
   | 再開する | `unknown` で、詳細が `stall` / `idle timeout` / `ECONNREFUSED` / `ECONNRESET` を含む |
   | 再開しない | `rate_limit`（利用上限の扱いはエージェント自身に任せる）、認証・課金・リクエスト・モデル・出力上限などのエラー、上に当たらない `unknown` |

3. 待機（既定 60 → 180 → 600 秒）が明けたら、何が起きたかと、最後に完了した手順の次から再開することを書いたプロンプトを送る。
   「Continue from where you left off.」は使わない（送っても「No response requested.」で空振りしていたため）

## 取り消しと上限

- そのエージェントで新しいターンが始まる（人がプロンプトを送る、エージェントが自分から動く）、表示側からの取り消し、エージェントの終了・アーカイブで、予約を取り消す
- 待機が明けたときにターンが動いていれば送らない
- 連続 3 回で止める。ターンが回答で終わると連続回数は 0 に戻る
- 1 時間に 6 回を超えたら止める（障害が長引いたときの空回りを防ぐ）
- 接続層が止まる（開発環境のデーモンの再起動など）と、待機中の予約は失われる

## ファイル

どれもユーザーデータ領域（環境変数 `ADF_HOME`、無ければ `~/.adf`）に置く。

| 置き場所 | 中身 | 書く側 |
|---|---|---|
| `state/auto-resume/failures/<セッション ID>.json` | そのセッションの直近の失敗の報告（時刻、ハーネスの呼び名、詳細、ハーネス自身のエラー行）。エージェントの発言は入らない | フックのスクリプト |
| `state/auto-resume/sessions/<セッション ID>.json` | 再開の状態。`phase` は `waiting`（予約中、`due_at` に再開）・`gave_up`（上限で中止）・`idle` | 接続層（進行役が決めた内容） |
| `state/auto-resume/executor.log` | 進行役が見たこと・したことを 1 行ずつ（時刻、エージェント、出来事、短い詳細）。メッセージの本文は入らない | 接続層 |
| `config/auto-resume.json` | 調整できる値（下記） | 人 |

- 状態ファイルは、表示（ピル、通知）が読む。`streak_started_at` は連続の始まりの時刻で、同じ連続の間は変わらない（読む側はこれで通知を 1 回にする）
- 一度も失敗していないセッションは状態ファイルを作らない。`idle` は、待機中・中止のファイルを上書きするときだけ書く
- 古いファイルは、書く側が消す（報告はスクリプトが 14 日、状態ファイルは接続層が 14 日）

## 設定（`config/auto-resume.json`）

ファイルが無ければ既定値で動く。書かなかった値は既定のまま。範囲外や型の違う値は、その値だけ既定に戻る。変更は、次の失敗から反映される。

```json
{
  "enabled": true,
  "delaysSeconds": [60, 180, 600],
  "maxConsecutive": 3,
  "maxPerHour": 6
}
```

| キー | 既定 | 意味 |
|---|---|---|
| `enabled` | `true` | 再開を送るかどうか。`false` でも失敗は見て、ログに残す |
| `delaysSeconds` | `[60, 180, 600]` | 連続回数ごとの待機時間（秒。1〜86400）。最後の値を以降も使う |
| `maxConsecutive` | `3` | 連続再開の上限（1〜20） |
| `maxPerHour` | `6` | 1 時間あたりの再開の上限（1〜60） |

## テスト

```bash
# 判断、状態遷移、進行役、状態ファイルの形（リポジトリのルートで）
node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-policy.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-controller.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-supervisor.test.ts

# 失敗の報告
python -m unittest discover -s plugins/auto-resume/tests
```

フックが書く報告と、`core/` が読む報告は、同じ事例（`tests/failure-report-sample.json`）を両方のテストが使う。

実際の障害（529）は意図して起こせない。通しで確かめるときは、エージェントの API の向き先を、529 を返す模擬のサーバーへ変えたセッションを開発環境の上で開く。
