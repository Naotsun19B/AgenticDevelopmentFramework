# auto-resume

API の一時的なエラーでエージェント側の再試行が尽き、ターンが止まったときに、少し待ってから作業を再開する。

パックの共通部分は、再開の**判断**（どのエラーを再開するか、待ち時間、上限、再開の文面）と、状況を表示側へ伝える**状態ファイル**の形を持つ。
エラーを受け取って実際に再開を送る部分は、ハーネスごとの拡張が持つ（今あるのは Claude Code の拡張だけ）。

## 構成

| ファイル | 役割 |
|---|---|
| `core/resume-policy.ts` | エラーの見分け、待ち時間、1 時間あたりの回数、再開の文面。副作用のない関数だけ |
| `core/session-status.ts` | 状態ファイルの置き場所・形・読み書き |
| `scripts/prune_sessions.py` | 長く書かれていないセッションの状態ファイルを消す |
| `harnesses/claude/extensions/auto-resume/` | Claude Code の拡張モジュール。エラーの検知、タイマー、再開の送信、コマンド、状態ファイルの書き込み |

## 振る舞い

1. エラーの種別と、ターンがエラーで終わったことを組にする。届く順序は問わない（30 秒以内なら組にする）。サブエージェントのエラーと、人による中断は対象にしない
2. 種別が次に当たれば再開を予約し、知らせる

   | 判定 | 条件 |
   |---|---|
   | 再開する | `overloaded`、または詳細が `529` / `overload` を含む |
   | 再開する | `server_error` |
   | 再開する | `unknown` で、詳細が `stall` / `idle timeout` / `ECONNREFUSED` / `ECONNRESET` を含む |
   | 再開しない | `rate_limit`（利用上限の扱いはエージェント自身に任せる）、認証・課金・リクエスト・モデル・出力上限などのエラー、上に当たらない `unknown` |

3. 待機（既定 60 → 180 → 600 秒）が明けたら、何が起きたかと、最後に完了した手順の次から再開することを書いたプロンプトを送る。
   「Continue from where you left off.」は使わない（送っても「No response requested.」で空振りしていたため）

## 取り消しと上限

- 人がプロンプトを送る、`/auto-resume cancel`、`/auto-resume off`、セッションの終了で予約を取り消す
- 連続 3 回で止める。ターンが回答で終わると連続回数は 0 に戻る
- 1 時間に 6 回を超えたら止める（障害が長引いたときの空回りを防ぐ）

## 状態ファイル

エージェントの画面の外にある表示（例: Paseo のピルと通知）のために、予約・中止の状態をセッションごとのファイルへ書く。

- 場所: ユーザーデータ領域の `state/auto-resume/sessions/<セッション ID>.json`（既定は `~/.adf/state/auto-resume/sessions/`）
- `phase` は `waiting`（予約中、`due_at` に再開）・`gave_up`（上限で中止）・`idle`
- `streak_started_at` は連続の始まりの時刻で、同じ連続の間は変わらない（読む側はこれで通知を 1 回にする）
- 一度も失敗していないセッションはファイルを作らない。`idle` は待機中・中止のファイルを上書きするときだけ書く

ファイルの持ち主は、再開を実行する側（ハーネスの拡張）。表示側は読むだけで、書き換えも削除もしない。
14 日書かれていないファイルは `scripts/prune_sessions.py` が消す。書く側が、そのセッションで最初に状態を書いたときに 1 回だけ、ランチャー経由で実行する。

```bash
python ~/.adf/bin/adf_launch.py auto-resume scripts/prune_sessions.py
# {"removed": 0}
```

## コマンド（Claude Code の拡張）

| コマンド | 内容 |
|---|---|
| `/auto-resume` | 予約の有無、連続回数、1 時間の回数、直近 10 件の判断 |
| `/auto-resume cancel` | 予約を取り消す |
| `/auto-resume on` / `off` | このセッションでの有効・無効 |

## 設定（Claude Code の拡張）

| キー | 既定 | 意味 |
|---|---|---|
| `enabled` | `true` | 有効・無効 |
| `delaysSeconds` | `"60,180,600"` | 連続回数ごとの待機時間（秒、カンマ区切り。最後の値を以降も使う） |
| `maxConsecutive` | `3` | 連続再開の上限 |
| `maxPerHour` | `6` | 1 時間あたりの再開の上限 |
| `toast` | `true` | 予約・取り消し・中止をトーストで知らせるか |

## テスト

```bash
# 判断と状態ファイルの形（リポジトリのルートで）
node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-policy.test.ts

# 状態ファイルの片付け
python -m unittest discover -s plugins/auto-resume/tests

# Claude Code の拡張（生成したプラグインのフォルダで）
claude plugin test .
```

529 は意図して起こせないため、実機では `/auto-resume` の履歴で再開の成否を確認する。
