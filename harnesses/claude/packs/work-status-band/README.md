# work-status-band

入力欄のすぐ上の帯に 1 行で、作業の状況を、トークンを使わずに表示する、Claude Code の拡張モジュール。ターミナルとデスクトップで表示される。
Claude Code の画面に描くものなので、Claude Code に結び付くパックとして置いている。

```text
UE ▓▓▓▓▓░░░░░ 51% [612/1180] Compile Foo.cpp · 4m12s │ 5h ● 44% →17:30  7d ● 71% →10/6 │ cx 5h ● 12% (stale)
```

**VS Code では動かない。** VS Code の Claude Code のパネルにはこの帯が無く、利用量はステータスバー（VS Code の拡張 `ai-usage-status`）に出ているため。
セッションの描画先に、ターミナルかデスクトップが 1 つも無い間は、ファイルの監視・利用量の取得・トーストをすべて止める。
描画先は、起動時と、クライアントの接続・切断のたびに確かめる（VS Code やデスクトップは、起動の後から接続してくる）。

## 表示するもの

| 部分 | 情報源 | 表示 |
|---|---|---|
| UE ビルド | `<プロジェクト>/Saved/UnrealToolbox/last-build.json` と `build-progress.json`、`last-build.log` の更新時刻（`unreal-toolbox` パックの `build.py` が書く） | 実行中はバーと `[done/total] action`、経過時間。別のビルドがエンジンを使っている間は「waiting for engine」と保持者の進み具合。進捗もログも 10 分動かなければ（進捗の行が出る前でも）「no progress」、240 分を超えたら「process may have died」。完了後は成功・失敗（エラー数、ビルド後フックの失敗）・取り消しを `keepResultSeconds` の間だけ出す |
| Claude の利用量 | ユーザーデータ領域の `state/usage/claude.json`（無ければ Claude Code のステータスラインのキャッシュ） | 5h / 7d の使用率とリセット時刻。30 分より古い値は暗くして `(stale)` を付ける |
| Codex の利用量 | ユーザーデータ領域の `state/usage/codex.json` | 同上（`cx` の後ろ）。自分では取得しない |

ビルドの状態の読み取りは、`unreal-toolbox` パックの `core/build-status.js` を取り込んで使う。Paseo の `unreal-build` と VS Code の拡張 `unreal-build-progress` も同じものを取り込むので、同じ記録は同じ状態になる（判定の基準は `unreal-toolbox` の README §2.4）。
拡張モジュールには `build.py` のプロセスを確かめる手段が無いため、書き手が生きているかは「不明」として渡す。プロセスが消えたビルドは、ほかの表示のように「interrupted」にはならず、ログが止まって 10 分で「no progress」、240 分で「process may have died」になる。

出すものが無いときは何も描かない。このセッションで実行中を見ていたビルドが終わると、トーストで成功・失敗・取り消しを知らせる。`/status-band` は、直近のビルドをどの状態として表示しているかも出す。

## 利用量の取得

デスクトップだけで作業していると、VS Code の拡張もステータスラインも動かず、キャッシュが古くなる。
そのため、Claude のキャッシュが 3 分より古いときは、このモジュールが利用量を取得して、キャッシュに書き戻す。

- 認証は、エンジンが付ける。認証情報のファイルは読まない
- VS Code の拡張（`ai-usage-status`）と同じ申告の手順に従う。取得の前に `claimedAt` を書き、ほかの取得者の申告が 60 秒以内なら取得しない。
  429 は `Retry-After` の秒数、それ以外の失敗は 5 分、`blockedUntil` で待つ
- 書き込むファイルは、このキャッシュだけ

## コマンド

`/status-band`: セッションの描画先と、監視が動いているか、帯の現在の文字列、各情報源のパス、最後に読んだ時刻とエラー、直近のビルドのエラー行（先頭 5 行）を表示する。

## 設定

| キー | 既定 | 意味 |
|---|---|---|
| `showBuild` | `true` | ビルドの部分を出すか |
| `showUsage` | `true` | 利用量の部分を出すか |
| `keepResultSeconds` | `120` | 終わったビルドを出し続ける秒数 |
| `fetchUsage` | `true` | キャッシュが古いとき自分で取得するか |
| `toastOnBuildEnd` | `true` | ビルドの終了をトーストで知らせるか |

## テスト

生成したプラグインのフォルダで実行する。

```bash
claude plugin test .
```
