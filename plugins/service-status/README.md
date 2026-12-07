# service-status

モデル提供元の障害状況を監視し、表示用の文面を作る。
2 つの信号を使う: 公式のステータスページと、手元で観測した過負荷の応答（Claude Code のフックが知らせる 529 など）。公式の障害が出ていればそれを示し、まだ出ていないあいだは手元の観測で「障害の疑い」を示す。

パックが持つのは、ページの読み取り、1 つの状態への集約、手元の観測の数え方、表示の文面だけ（`core/`）。Claude Code の設定へフックを足し引きする部分はハーネスの層に置く。
`core/` だけのパックなので、どのハーネスのプラグインにもならない。表示側が取り込んで使う。

## 構成

| ファイル | 役割 |
|---|---|
| `core/providers/` | 提供元ごとの定義（確認先の URL と読み方、どの部分が関係するか、人が開くページ、手元の検出の有無）。いまは Claude、Codex、GitHub Copilot、Gemini |
| `core/status/statusClient.js` | ステータスページの文書を読む。続けて失敗した回数と、最後に読めた内容を持つ |
| `core/status/feeds.js`、`statusParser.js` | 文書の形ごとの読み取り。欠けた値・型の違う値は例外にせず既定の値にする |
| `core/status/officialState.js` | 読み取った内容を、関係する部分だけで 1 つの状態に集約し、代表の障害を選ぶ |
| `core/status/statusTypes.js` | コンポーネントの状態と障害の影響度の重さ、終わった障害の状態 |
| `core/local/localTypes.js` | 失敗したターンが提供元の側の問題の証拠になるかの規則 |
| `core/local/localHealthTracker.js` | 手元の失敗をセッションごとに数え、まとめを作る |
| `core/local/hookServer.js` | フックの送り先になるループバックの受け口と、どの窓が受け口を持つかの調停 |
| `core/state/stateCoordinator.js` | 公式と手元の 2 つの信号から、表示する状態を決める |
| `core/state/displayState.js` | 表示の状態ごとの名前、アイコン、色 |
| `core/ui/tooltipBuilder.js` | 詳細の文面（Markdown）を作る。ネットワークから来た文字列はエスケープする |
| `core/ui/elapsedFormatter.js` | 経過時間（`08m`、`1h 07m`、`2d 03h`）と時刻の文面 |
| `core/util/timers.js` | 周期を途中で変えられる繰り返しのタイマーと、1 回だけのタイマー |
| `harnesses/claude/core/service-status/local/hookInstaller.js` | Claude Code の利用者の設定（`settings.json`）へ、フックを足し引きする。自分が足した項目（ループバックの受け口の URL）だけを触る。コメントを含む設定ファイルには書かない |

ハーネスの層のモジュールは、取り込む側がパックの `core/` と同じフォルダの `local/` へ重ねる前提で書いてあり、`./hookServer` を隣のファイルとして参照する。

## 表示される場所

| 表示側 | 使う提供元 | 表示 |
|---|---|---|
| Paseo の `provider-status`（`environments/paseo/plugins/provider-status/`） | 定義のある提供元すべて（利用量の報告に現れたもの） | サイドバーの提供元ごとの行に状態を出し、詳細に文面とステータスページへのリンクを出す。Claude Code の設定にフックがあるかは読むが、足し引きはしない |
| VS Code の `claude-status-monitor`（`environments/vscode/extensions/claude-status-monitor/`） | Claude だけ | ステータスバーの右に状態と経過時間を出し、ツールチップに文面を出す。押すとステータスページを開く。フックの足し引きはコマンド（`Enable Local 529 Detection` / `Disable Local 529 Detection`）で行う |

どちらも、取り込みの定義（`imports.json`）でパックの `core/` とハーネスの層の `hookInstaller.js` を `vendored-modules/service-status/` へ複製する。
ページを読む間隔は表示側が決める。どちらも既定は平常時 60 秒、障害のあいだ 30 秒（VS Code では設定で変えられる）。受け口のポートも表示側が渡し、どちらも既定は 47821。

## 提供元の定義

| 提供元 | 確認先 | 関係する部分 | 手元の検出 |
|---|---|---|---|
| Claude | `status.claude.com` の `summary.json`（コンポーネント、障害、メンテナンスをまとめて読む） | コンポーネント `Claude Code` と、名前に `Claude API` を含むもの。claude.ai などの障害は関係しないものとして扱う | あり |
| Codex | `status.openai.com` の `incidents.json`（障害の一覧だけを読む） | 一覧の障害はコンポーネントを持たないので、障害の名前に `codex`、`responses`、`api` の語を含むもの | 無い（失敗を知らせるフックが無い） |
| GitHub Copilot | `www.githubstatus.com` の `summary.json`（GitHub 全体のページ） | コンポーネント `Copilot` と、`Copilot ` で始まるもの（モデルごとの障害が載る `Copilot AI Model Providers`）。コンポーネントを持たない障害は、名前に `copilot` の語を含むもの。Actions などの障害は関係しないものとして扱う | 無い（Copilot CLI には失敗を知らせるフックが無い） |
| Gemini | `status.cloud.google.com` の `incidents.json`（Google Cloud Service Health の障害一覧） | 製品 `Gemini on Agent Platform`（旧 `Vertex Gemini API`）、`Google Antigravity for enterprises`、`Gemini Code Assist`。製品を持たない障害は、名前に `gemini`・`antigravity` の語を含むもの。BigQuery などの障害は関係しないものとして扱う | 無い（失敗を知らせるフックが無い） |

提供元を足すときは `core/providers/` に定義を足す。どの読み方にも当たらない形のページなら、`core/status/feeds.js` に読み取りも足す。

## 公式の状態の集約

| 項目 | 決まり |
|---|---|
| 読み取り | https だけ。10 秒で打ち切り、転送は 5 回まで、本文は 1 MB まで |
| 終わった障害 | 状態が `resolved`、`postmortem`、`completed` の障害は無視する |
| 重さ | 関係するコンポーネントの状態の最も重いもの。コンポーネントを持たない障害は、影響度（`minor` → 劣化、`major` → 一部停止、`critical` → 全面停止）を重さとする。知らない状態の値は正常と同じに扱う |
| 代表の障害 | 重さ、影響度、開始の古さの順で選ぶ。経過時間は代表の障害の開始から測る |
| 関係しない障害 | 状態には効かせず、詳細の文面に「Elsewhere on the status page」として名前を出す |

## 表示の状態

| 状態 | 表示名 | いつ |
|---|---|---|
| `checking` | Checking | まだ一度も読めていない（失敗が 2 回まで） |
| `operational` | Operational | 関係する部分に障害もメンテナンスも無い |
| `suspected_issue` | Suspected Issue | 公式の障害は無いが、手元で過負荷を観測している |
| `degraded_performance` | Degraded Performance | 関係する部分の最も重い状態が劣化 |
| `partial_outage` | Partial Outage | 同じく一部停止 |
| `major_outage` | Major Outage | 同じく全面停止 |
| `monitoring` | Monitoring | コンポーネントは戻ったが、関係する障害がまだ閉じていない |
| `maintenance` | Maintenance | 関係する部分のメンテナンスが進行中 |
| `unknown` | Status Unknown | ページの読み取りに 3 回続けて失敗した。1 〜 2 回の失敗では、最後に読めた内容を出し続ける |

`checking`、`operational`、`unknown` 以外は経過時間を添える。

2 つの信号の優先は、公式の障害 > 手元の障害の疑い > 正常。公式の障害が出たら、手元で先に観測していても、経過時間は公式の開始から測る（詳細の文面には両方の時刻を並べる）。

## 手元の過負荷の検出（Claude だけ）

Claude Code のフックが、ターンの失敗・成功・セッションの終わりを受け口へ POST する。

| フックのイベント | 扱い |
|---|---|
| `StopFailure`（matcher `overloaded\|server_error`） | 失敗。下の規則で証拠になるかを決める |
| `Stop` | そのセッションの失敗を消す |
| `SessionEnd` | そのセッションの失敗を消す |

| 失敗の種類 | 扱い |
|---|---|
| `rate_limit`、`authentication_failed`、`oauth_org_not_allowed`、`billing_error`、`invalid_request`、`model_not_found`、`max_output_tokens` | 無視する（利用者の側の事情で、提供元の障害の証拠にならない）。詳細の文に `529` があっても同じ |
| `overloaded`、またはほかの種類で詳細の文に `529` か `overload` を含むもの | すぐに障害の疑いとする |
| `server_error` | 120 秒のうちに 2 回そろったら障害の疑いとする（最初の 1 回の時刻から数える） |
| そのほか | 無視する |

成功も終わりも知らせないセッションの失敗は、最後の失敗から一定時間（既定 15 分）で消える。何も保存しない。

### 受け口

| 項目 | 決まり |
|---|---|
| 待ち受け | `127.0.0.1` だけ（外のマシンからは届かない） |
| `POST /v1/claude-hook` | フックの送り先。先に 204 を返してから中身を処理する（フックの待ち時間は 1 秒）。256 KB を超える本文は 413 |
| `GET /health` | 受け口の持ち主がこのモジュールかを確かめるための応答 |
| `GET /v1/state` | 手元の観測のまとめ。セッションの識別子は含めない |
| 持ち主の調停 | 最初にポートを取った窓（VS Code の窓、Paseo のデーモン）が持ち主になって数える。ほかは `/health` で同じモジュールと確かめたうえで、`/v1/state` を 5 秒ごとに読んで同じ内容を出す。持ち主が消えたら次に試した窓が引き継ぐ（15 秒ごとに再試行） |
| ポートを別のプログラムが使っている | 手元の検出は働かず、詳細の文面にその旨を出す |

## テスト

```bash
# core/ だけ（リポジトリのルートで）
node --test plugins/service-status/tests/core.test.js

# VS Code 拡張として取り込んだ形（フックの足し引きと、受け口への通しを含む）
cd environments/vscode/tests
node verify_claude_status.js
```

`core.test.js` は、公式の状態の集約、提供元の定義と読み方、経過時間の文面、手元の失敗の規則、セッションごとの数え方、2 つの信号の優先、詳細の文面を、用意した文書で確かめる。ネットワークも表示側も使わない。
`verify_claude_status.js` は、デプロイと同じ配置を一時フォルダに作って拡張を読み込む。フックの足し引きは一時フォルダの設定ファイルに対して行い、利用者の実際の設定は読まない。受け口への通しはループバックだけを使う。
