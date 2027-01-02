# 機能対応表

ADF が持つ機能を配置層ごとに整理し、どのハーネス（Claude Code、Codex、Antigravity、Muse）および開発環境（Paseo、VS Code、Muse）で利用できるかをまとめています。Antigravity への配布と Paseo での対応範囲は §6.5〜§6.6、主要 3 ハーネスでの動作早見表は §6.7、Muse の対応範囲と制約は §6.8、検証結果は §7.6〜§7.7 に記載しています。
記述規約は [conventions.md](conventions.md)、導入の仕組みは [deploy.md](deploy.md)、各パックの詳細はそれぞれの `README.md` を参照してください。

## 1. 読み方

### 1.1 仕組みの語

| 用語 | 意味 | 規約 |
|---|---|---|
| スキル | エージェントが手順書として読み込む `SKILL.md` | [conventions.md §3](conventions.md#3-スキル) |
| 役割 | サブエージェントの定義 | [conventions.md §4](conventions.md#4-役割) |
| フック | ハーネスが決まったタイミングで実行するスクリプト。中立形式で定義し、ハーネスごとの定義は自動生成されます | [conventions.md §5](conventions.md#5-フック) |
| ルール | スキルを呼び出さなくても、どのセッションでも最初から読み込まれる指示 | [conventions.md §2.4](conventions.md#24-ルール) |
| `core/` | 表示側（拡張モジュール、Paseo プラグイン、VS Code 拡張）が複製して使う、ハーネスにも開発環境にも依存しないモジュール | [conventions.md §2.5](conventions.md#25-表示側へ埋め込むモジュールcore) |
| 拡張モジュール | Claude Code がエンジン内で読み込む TypeScript モジュール。ツール呼び出しやターン終了への介入や、画面への帯・ペイン・行の描画が行えます。正本は `harnesses/claude/extensions/<pack>/` | [conventions.md §3.3](conventions.md#33-ハーネス固有の拡張) |
| Paseo プラグイン | Paseo のデーモンおよび画面上で動作するプラグイン | [conventions.md §8.1](conventions.md#81-paseo) |
| VS Code 拡張 | VS Code の拡張機能 | [conventions.md §8.2](conventions.md#82-vs-code) |

### 1.2 表の記号

| 記号 | 意味 |
|---|---|
| ○ | その対象向けに生成され、利用できます |
| △ | 一部のみ利用できます（欠ける内容を同じ欄に記載します） |
| － | その対象にはありません |

- 「Claude Code」「Codex」列は、各ハーネス向けプラグインに含まれる機能を表します。スキル・役割・フック・ルールはハーネスのセッション内で動作するため、単体 CLI・Paseo 上のエージェント・VS Code 内のセッションのいずれでも同じものが使われます。
- 「Paseo」「VS Code」列は、その開発環境に表示や操作を担うプラグイン・拡張があるかを表します。
- どのハーネス向けに何が生成されるかは、`python deploy/adf_deploy.py generate --output <フォルダ>` の出力で確認できます。非対応のため除外されたフックや省略された役割属性は、実行結果に名前が表示されます。

現在の正本からは、Claude Code 向けに 23 個、Codex 向けに 18 個のプラグインが生成されます。

## 2. 共通パック（`plugins/`）

### 2.1 対応表

| パック | 概要 | 仕組み | Claude Code | Codex | Paseo | VS Code |
|---|---|---|---|---|---|---|
| `agent-guards` | エージェントの既知の失敗をその場で防ぎます（推測したパスへの待機、応答・質問の言語崩れ、圧縮直後の言語再掲、委譲報告に引きずられた言語変化） | フック 8（うち 3 は Codex・Antigravity 専用）、`core/`（言語判定）、拡張モジュール（言語ロック） | ○ | △ フック 7。質問言語ガードはなし。言語ロックはフックで実施（バックグラウンドのサブエージェント完了通知には注記を追加不可。§6.2） | － | － |
| `authoring` | 著者が伝えたいこと（主張・熱量・確信度・公開範囲）を Author Intent として記録し、それを仕様として記事を構成・執筆・推敲します。4 観点の独立レビューで意図が薄まっていないかを確認し、外部レビューは記事ごとに著者が許可した場合のみ `peer` の用途 `opinion-writing`（未設定時は `opinion` を継承）で実施します | スキル 7、役割 4、スクリプト | ○ | ○ | － | － |
| `auto-resume` | API の一時エラーで停止したターンを少し待ってから、利用上限で停止したターンは上限リセット後に自動再開します。チャットの予約投稿にも対応します | フック 1（失敗報告）、`core/`（再開判断・予約投稿・進行管理）、ハーネス層の提供者プロファイル、Paseo プラグイン（実行役） | △ 失敗報告の書き出しのみ。実際の再開は実行役のある開発環境上でのみ動作します | － プラグインにならない | ○ `auto-resume-status`（実行役、ピル、通知） | － |
| `code-review` | 設計書やコードを多観点でレビューします。第二意見は反証役のサブエージェントまたは外部レビュアー（`peer` の用途 `opinion-code-review`。未設定時は `opinion` を継承）から選択できます | スキル 3、役割 2、スクリプト | ○ | ○ | － | － |
| `code-style` | コードスタイルの Profile をプロジェクトに展開し、実装・監査・修正・更新提案で同じ規約を適用します | スキル 4、役割 3、ルール 1、スクリプト（機械判定、Codex・Antigravity の書き込み時強制）、`core/`（規約・パッチ読み取り、指摘整形）、フック 3（Codex・Antigravity）、機械判定と対になる Profile 5（読み取り専用参照）、拡張モジュール（書き込み時強制） | ○ | ○ 書き込み時の強制はフックで実施（§6.2） | － | ○ `code-style-diagnostics` |
| `command-buttons` | 次の手を示す書式（`【次の推奨コマンド】`）を定め、その書式で推奨されたコマンドを押せるボタンとして表示します | ルール 1、`core/`（書式・コマンド行の解析、書式崩れ判定）、拡張モジュール、Paseo プラグイン | ○ | △ ルールのみ | ○ `command-buttons`（Codex・Antigravity は §6.6） | － |
| `debugging` | バグ・テストやビルドの失敗・予期しない挙動の原因を、直す前に突き止めます（観測の確認、再現と対照、誤りの場所の判定、仮説の検証）。UE 固有の入口は `unreal-toolbox` の参照文書にあります | スキル 1 | ○ | ○ | － | － |
| `dotdir-autosync` | Git 管理している設定フォルダをターン終了時に自動でコミット・push します。秘密情報や実行時出力はコミット前に除外します | フック 1、スクリプト | ○ | ○ | － | － |
| `git-workflow` | stage 済みの変更のみを対象としたコミット、リポジトリ初期化、GitHub の issue / PR 操作を支援します | スキル 5、役割 1、スクリプト | ○ | ○ | － | － |
| `github-actions` | GitHub Actions のワークフローを検出し、手動実行や履歴・進捗・ログの取得を行います | `core/` のみ | － | － | ○ `github-actions` | － |
| `media-player` | 動画・音声のプレビュー、読み込み条件、再生速度を管理します | `core/` のみ | － | － | ○ `media-player` | － |
| `todo` | TODO、添付ファイル、タグ、期日、通知状態を管理します | `core/` のみ | － | － | ○ `todo-panel`、`plugin-settings` | － |
| `lightweight-router` | ターン終了ガード（質問や宣言で終わってセッションが止まるのを差し戻し）、推奨コマンド書式の検査（崩れたブロックや文のみの推奨を差し戻し）、ルーティング判定（記録と表示のみ）を行います | `core/`（判定、判定係との契約、設定、状態ファイル）、スクリプト（片付け、Codex・Antigravity の停止フック）、フック 1（Codex・Antigravity）、拡張モジュール | ○ | △ 停止フックによるターン終了ガードと推奨コマンド書式の検査。ルーティング判定はなし（§6.2） | ○ `lr-status`（表示のみ。Codex・Antigravity は §6.6） | － |
| `lore-workflow` | UEFN の Lore 作業フロー（除外設定、コミット、状態確認、sync / push、Git 書き出し）と Verse のスタイル検査を行います | スキル 6、役割 1、フック 1、スクリプト | ○ | ○ | － | － |
| `mcp-status` | MCP サーバーへの接続確認（`initialize` 送信、HTTP / SSE 確認）を行います。確認対象はハーネス層のモジュールが各ハーネスの設定から読み取ります（§4.4） | `core/` のみ | － プラグインにならない | － プラグインにならない | ○ `mcp-status` | － |
| `mcp-supervisor` | stdio の MCP サーバーを無加工で中継し、セッション内から再起動できるようにします（開発環境専用） | スキル 1、スクリプト | ○ | ○ | － | － |
| `peer` | 別のエージェント（または任意の CLI）を別プロセスで起動し、第二意見（読み取り専用）や作業（プロジェクトへの書き込み）を依頼します。相手と用途ごとの既定は利用者設定で決め、依頼元ハーネスごとに相手や同一ハーネス許可を上書きできます。`code-review` の第二意見や `workflow` の移譲もこれを利用します | スキル 3、スクリプト | ○ | ○ | ○ `plugin-settings`（Plugin Settings の Peer Routing・Delegation・Workflow の移譲。正本は利用者設定） | － |
| `peer-message-view` | セッション間メッセージ送信の行を、宛先・本文・配達結果として見やすく描き直します | `core/`（要約）、拡張モジュール、Paseo プラグイン | ○ | － プラグインにならない | ○ `peer-message-view`（Claude と Antigravity。Claude は選択可能） | － |
| `question-assist` | エージェントの質問を検査し、背景情報を示すペインの表示や質問・回答の記録を行います | `core/`（検査、参照抽出、解説プロンプト、Q&A ログ、回答読み取り）、スクリプト（Antigravity の質問検査）、フック 1（Antigravity 専用）、拡張モジュール、Paseo プラグイン | ○ | － プラグインにならない | ○ `question-assist`（解説モデル設定タブを含む）、`features-panel` の Q&A | ○ `ai-work-features-panel` が Q&A ログを参照 |
| `service-status` | モデル提供元の障害状況（公式ステータスページおよびローカルで観測した過負荷）を監視します。確認先や対象コンポーネントは提供元ごとの定義（`core/providers/`。現在は Claude と Codex）に記述します | `core/` のみ | － プラグインにならない（過負荷検出は VS Code 拡張が Claude Code 設定へフックを登録し表示側が受信。Paseo は登録を読むのみ。§4.4） | － | ○ `provider-status` | ○ `claude-status-monitor`（Claude 定義のみ使用） |
| `session-coordination` | 同じリポジトリでのリース、エンジン窓、Paseo 内の伝言・受領確認・返信 | スキル 4、フック 5、スクリプト、拡張モジュール | ○ | △ スキルとフック。Claude 固有の通知照合はなし | ○ `message` は Paseo CLI を使用。`plugin-settings` でリース一覧と手動解放 | － |
| `unreal-plugin-release` | UE プラグインの複数エンジンバージョンでのビルド、zip 化、アップロード、バージョン更新を行います | スキル 8、スクリプト | ○ | ○ | － | － |
| `unreal-toolbox` | UE 開発を支援します（ビルド、AutomationTest、エンジンソース調査、API 履歴、Clang 向け静的解析、プロジェクトファイル再生成） | スキル 8、役割 4、ルール 3、Codex 向けルール 2（§2.3）、スクリプト、`core/`（ビルド状態読み取り） | ○ | ○ Codex 向けルール 2 が追加されます | ○ `unreal-tasks` | ○ `unreal-build-progress`、`unreal-task-bar` |
| `video-edit` | 台本作成から公開準備までの動画編集パイプラインを支援します | スキル 9、役割 4、スクリプト | ○ | ○ | － | － |
| `workflow` | 設計・実装・テスト・完了処理を、プロジェクトの `.agents/workflow/`（旧 `.ai-work/`）の文書で進めます。メモリの昇格も含みます | スキル 17、役割 3、スクリプト（題名決定の `work_item_title.py` を含む）、参照文書、Claude Code 向けフック 2（§4.2） | ○ | △ スキルと役割。Codex 自身のセッション題名と worker のコンテキスト監視はなし | ○ `features-panel`、`work-item-title`（全エージェントで名前を作業番号に設定）、`workflow-routing`（スキルごとに設定したモデルへ切替） | ○ `ai-work-features-panel` |

- 「プラグインにならない」パックは、そのハーネスのエージェントが利用できる要素（スキル・役割・フック・ルール・ハーネス向け拡張）を 1 つも持ちません（[conventions.md §3.6](conventions.md#36-プラグインにならないパック)）。`scripts/` はプラグインになるかどうかにかかわらず、ランチャーから実行できる場所へ導入されます。
- スキルから行う質問には、Claude Code・Codex ともに質問ツールを使用します。Codex でツールが使えない場合は本文で尋ねます（§6.1）。

### 2.2 フック

| パック | フック | タイミング | Claude Code | Codex |
|---|---|---|---|---|
| `agent-guards` | `wait-loop-guard` | シェルコマンド実行前 | ○ | ○ |
| `agent-guards` | `question-language-guard` | 質問ツール実行前 | ○ | － 生成されません（質問ツールをフックから観測できないため） |
| `agent-guards` | `reply-language-guard` | ターン終了時 | ○ | ○ |
| `agent-guards` | `reply-language-reminder` | セッション開始時（圧縮直後のみ動作） | ○ | ○ |
| `agent-guards` | `person-language-record` | プロンプト送信時（利用者の言語を記憶し、日本語セッションでコマンドのみの発言なら日本語応答の注記を追加） | － 拡張モジュールの言語ロックが同等処理を実施 | ○ Antigravity にも生成されます（モデル呼び出し前イベントで新しい入力ごとに 1 回） |
| `agent-guards` | `subagent-language-request` | サブエージェント開始時（利用者が日本語なら報告を日本語で書くようコンテキストに追加） | － 同上 | ○ |
| `agent-guards` | `subagent-report-note` | サブエージェントの報告を受け取るツール実行後（日本語セッションで報告が英語なら長文注記、それ以外は短文注記を追加） | － 同上 | ○ Codex は待機ツール（`wait_agent`）。Antigravity にも生成されます（結果が渡らないため常に短文注記） |
| `code-style` | `rules-before-write` | ファイル編集前（規約を読む前の初回書き込みを 1 回拒否して規約ファイルを提示） | － 拡張モジュールが同等処理を実施 | ○ Antigravity にも生成されます |
| `code-style` | `check-after-write` | ファイル編集後（変更行の指摘をコンテキストに追加） | － 同上 | ○ Antigravity にも生成されます |
| `code-style` | `rules-after-compaction` | セッション開始時（圧縮および `/clear` 後に規約読了記録を消去） | － 同上 | ○ |
| `lightweight-router` | `native-stop-guard` | ターン終了時（宣言・質問で終わった応答と崩れた推奨コマンド書式を差し戻し） | － 拡張モジュールが同等処理を実施 | ○ Antigravity にも生成されます |
| `question-assist` | `native-question-check` | 質問ツール実行前（情報不足の質問を 1 回差し戻し） | － 拡張モジュールが同等処理を実施 | － Antigravity 専用（Codex は質問ツールをフックから観測できないため） |
| `auto-resume` | `failure-report` | ターン失敗時 | ○ | － 生成されません（イベント非対応） |
| `dotdir-autosync` | `sync-on-stop` | ターン終了時 | ○ | ○ |
| `lore-workflow` | `verse-style-check` | セッション開始時 | ○ | ○ |
| `session-coordination` | `shell-guard` | シェルコマンド実行前 | ○ | ○ |
| `session-coordination` | `editor-lease` | エディタ操作 MCP サーバーのツール実行前 | ○ | ○ |
| `session-coordination` | `edit-record` | ファイル編集後 | ○ | ○ |
| `session-coordination` | `index-release` | シェルコマンド実行後（素の `git commit` で index が空になった際に git index リースを返却） | ○ | ○ |
| `session-coordination` | `lease-release` | セッション終了時（会話クリアを含む） | ○ | △ 登録されます。会話クリア・新規会話開始時に発火するか、入力形式が同一かは未確認です |

- Claude Code では、フック定義はプラグインに同梱されます。
- Codex では、フックは利用者のフック定義（`~/.codex/hooks.json`）に 1 件ずつ登録されます。**利用者が Codex の画面で信頼を承認するまでフックは実行されません**（[deploy.md §6](deploy.md#6-codex-のフックについて)）。
- Antigravity では、フックは `~/.gemini/config/hooks.json` に ADF の名前付きグループとして有効（`"enabled": true`）で登録されます。Antigravity にはフックの信頼承認の仕組みがないため承認不要で、新しいセッションから有効になります。フックが失敗してもログに記録されるだけで処理は続行され、画面にエラーは表示されません。

### 2.3 ルール

| パック | ルール | 内容 |
|---|---|---|
| `code-style` | `code-style.md` | ソースコードを書く前にプロジェクトの規約キャッシュを確認します |
| `unreal-toolbox` | `ue-development.md` | 真実のソースの優先順、生成ディレクトリ、ビルド・再生成が必須となる変更 |
| `unreal-toolbox` | `source-exploration.md` | エンジンソース調査をサブエージェント役割へ委譲する基準 |
| `unreal-toolbox` | `msvc-linking.md` | DLL エクスポート不備によるリンクエラーを防ぐ記述法 |

Claude Code・Codex の双方に出力されます。Claude Code には読み込み行として、Codex には本文として指示ファイルの管理ブロックへ書き込まれます（[deploy.md §4.3](deploy.md#43-指示ファイルの管理ブロック)）。

特定のハーネスでのみ必要なルールは、そのハーネスの拡張がパックに追加します（[conventions.md §3.3](conventions.md#33-ハーネス固有の拡張)）。パックをそのハーネスへ導入したときだけ、そのハーネスの管理ブロックに出力されます。

| パック | ハーネス | ルール（`harnesses/<harness>/extensions/<pack>/rules/`） | 内容 |
|---|---|---|---|
| `unreal-toolbox` | Codex | `ue-build-sandbox.md` | UBT がワークスペース外へ書き込むため、既定の `workspace-write` サンドボックスではビルドが失敗します。ビルドと AutomationTest 実行時のみサンドボックスを外して起動します |
| `unreal-toolbox` | Codex | `uaip-guides.md` | UAIP（ADF 外の製品）の手引きが導入されていれば、UAIP ツール使用前に索引を読みます。未導入なら無視します |

## 3. 単体スキル（`skills/`）

パックにしないスキルの置き場所です。現在の正本にはありません（`systematic-debugging` は `debugging` パックへ移しました）。追加した場合は、各ハーネスの `skills/<skill>/` へ配置されます（[deploy.md §4](deploy.md#4-適用で起きること)）。現在、単体スキル向けの overlay はありません。

## 4. ハーネス固有の層（`harnesses/`）

### 4.1 Claude Code に結び付くパック（`harnesses/claude/packs/`）

Claude Code の画面描画に特化したパックです。Codex 向けには生成されません。

| パック | 概要 | 仕組み | 描画される画面 |
|---|---|---|---|
| `subagent-monitor` | 動作中のサブエージェントを入力欄上の帯とペインに表示します。観測のみでモデルの送受信には介入しません | 拡張モジュール | 帯は VS Code の Claude Code パネルのみ。ペインはどの画面でも開けます |
| `work-status-band` | 入力欄上の 1 行に UE ビルドの進捗・結果と利用量を表示します。利用量キャッシュが古ければ再取得します | 拡張モジュール（`unreal-toolbox` の `core/build-status.js` を取り込み） | ターミナルとデスクトップ。VS Code パネルでは動作しません（利用量は VS Code 拡張 `ai-usage-status` が表示します） |

### 4.2 Claude Code 向けの拡張（`harnesses/claude/extensions/`）

共通パック（またはハーネス固有パック）に対し、Claude Code 環境でのみ追加される機能です。

| 対象パック | 追加される機能 | 仕組み | 取り込む `core/` |
|---|---|---|---|
| `agent-guards` | 言語ロック。委譲依頼に報告言語の指定を追加し、英語の報告が返った際に応答言語を維持する注記を付けます（拒否は行いません） | 拡張モジュール、設定項目 3 | `agent-guards` |
| `code-style` | 書き込み時の規約強制。規約を読む前の初回書き込みを 1 回拒否して規約ファイルを示し、書き込み後に変更行の指摘を返します | 拡張モジュール（ツール呼び出し介入）、設定項目 3 | なし |
| `command-buttons` | コマンドボタンの描画・実行、帯が保持する推奨コマンドの維持と消去 | 拡張モジュール（描画） | `command-buttons` |
| `lightweight-router` | ターン終了の差し戻し、推奨コマンド書式の差し戻し、判定係への送信、ルーティング判定、記録、コマンド | 拡張モジュール（ターン終了介入） | `lightweight-router` |
| `peer-message-view` | メッセージ送信行の描き直し | 拡張モジュール（描画） | `peer-message-view` |
| `question-assist` | 質問検査（情報不足なら 1 回差し戻し）、背景ペイン、Q&A ログ書き込み、コマンド | 拡張モジュール（質問ツール介入・描画）、設定項目 5 | `question-assist` |
| `session-coordination` | 他セッションから届いたエンジン窓通知を窓の記録と照合し、回答してよい旨の注記を追加します | 拡張モジュール | なし |
| `subagent-monitor` | §4.1 の本体 | 拡張モジュール（描画） | なし |
| `work-status-band` | §4.1 の本体 | 拡張モジュール（描画）、設定項目 5 | `unreal-toolbox`（`build-status.js`） |
| `workflow` | セッション題名（作業番号を Claude Code のセッション名に設定。題名はパックの `work_item_title.py` が決定し、Paseo のエージェント名は変えません）と、worker のコンテキスト監視（肥大化前に引き継ぎを促進） | Claude Code 形式のフック 2（プロンプト送信時、ツール実行後）。拡張モジュールではありません | なし |

### 4.3 overlay（`harnesses/claude/overlays/`）

Claude Code のみが解釈する frontmatter やマニフェスト追加キーを定義します。現在 18 個のパックに用意されています。

| 追加内容 | 例 | 対象パック |
|---|---|---|
| スキルの frontmatter | 使用可能ツールの限定、引数ヒント、明示起動のみ許可、別コンテキストでの役割実行指定 | `authoring`、`code-review`、`code-style`、`git-workflow`、`lore-workflow`、`mcp-supervisor`、`peer`、`session-coordination`、`unreal-plugin-release`、`unreal-toolbox`、`video-edit`、`vscode-toolbox`、`workflow` |
| 役割の frontmatter | 使用可能ツール一覧、権限モード | `authoring`、`code-style`、`git-workflow`、`lore-workflow`、`unreal-toolbox`、`video-edit`、`workflow` |
| マニフェストの設定項目 | プラグイン設定画面に表示される項目 | `agent-guards`、`code-style`、`question-assist`、`work-status-band` |
| マニフェストの型定義・表示名 | 拡張モジュールの状態型、短い表示名 | `command-buttons`、`peer-message-view`、`question-assist`、`session-coordination`、`unreal-plugin-release`、`unreal-toolbox` |

現在 Codex 向けの overlay はありません。Codex 向けの拡張は `unreal-toolbox` に Codex 向けルール 2 本（§2.3）を追加するもののみです（`harnesses/codex/extensions/unreal-toolbox/rules/`）。`harnesses/codex/` にはその他に `harness.json` と §4.4 の `core/` があります。

### 4.4 表示側へ埋め込む、ハーネス固有のモジュール（`harnesses/<harness>/core/`）

| モジュール | 概要 | 利用元 |
|---|---|---|
| `claude/core/service-status/local/hookInstaller.js` | 過負荷応答をローカル検出するためのフックを Claude Code の利用者設定へ追加・削除します（自身が追加した項目のみ操作します） | VS Code の `claude-status-monitor`（追加・削除）、Paseo の `provider-status`（登録有無の参照のみ） |
| `claude/core/mcp-status/claude-servers.ts` | Claude Code の設定（利用者・プロジェクト・プラグインの MCP 定義と承認・拒否）から確認対象の MCP サーバー一覧を作成します | Paseo の `mcp-status` |
| `codex/core/mcp-status/codex-servers.ts`、`codex-toml.ts` | Codex の `config.toml` から MCP サーバー一覧を作成します（TOML 部分パーサーを含む） | Paseo の `mcp-status` |
| `<harness>/core/auto-resume/provider-profile.ts` | 提供元ごとの自動再開判断の材料を提供します | Paseo の `auto-resume-status` |

### 4.5 ハーネスの事実（`harness.json`）

パックのスクリプトがハーネスについて知る必要のある情報は、ここに記述された内容がランチャー経由で環境変数として渡されます（[deploy.md §5.1](deploy.md#51-スクリプトへ渡すハーネスの事実)）。

| 項目 | Claude Code | Codex |
|---|---|---|
| エージェントプロセスの実行ファイル名 | ○ | ○ |
| シェルツールへ自身の PID を伝える環境変数 | ○ | － 未定義 |
| 起動したプロセスへセッション識別子を伝える環境変数 | ○ | ○ `CODEX_SESSION_ID`（フックの `session_id` と同値。v0.174.0 の実装で確認済み） |
| 稼働中セッションごとの記録フォルダ | ○ | － 未定義 |
| メモリのフォルダ | ○ | ○ |

未定義の項目に依存する機能が Codex でどう動作するかは §6.2 を参照してください。

## 5. 開発環境の層（`environments/`）

### 5.1 Paseo プラグイン（`environments/paseo/plugins/`）

| プラグイン | 概要 | 取り込むもの | 対象 |
|---|---|---|---|
| `unreal-code-graph` | [Code Graph](paseo-code-graph.md) で索引を登録し、ワークスペースや右サイドバーで閲覧して、確認したシンボルを未送信下書きへ追記します。端末間の検索履歴・最後の位置共有や回答の引用カードからの復帰にも対応します | 共有コード `chat-starter`・`provider-aliases`・`new-chat-defaults`・`graph-citations` | ネイティブ画面表示には `UCG_EMBED_DATA_ONLY=1` 対応の UCG v0.2.0 以降、GUI 登録には Windows デーモンが必要 |
| `auto-resume-status` | 失敗したターンを待機してから再開する実行役（利用上限時はデーモンから取得した使用量のリセットまで待機します）。予約投稿（入力欄の時計ボタン、`/schedule`、予約ピル）にも対応し、予約中・中止の状態を入力欄上のピルと通知で示します。待機中の再開と予約投稿はデーモン再起動後も復元されます。使用量は、`copilot-quotas` が報告している間は Paseo 標準の Copilot 情報源を除いて読み取ります | `auto-resume` の `core/`、各ハーネスの `core/auto-resume/provider-profile.ts`、共有コード `replaced-usage-sources` | 一時エラー再開: 失敗を報告するハーネス（現在は Claude Code のみ）。利用上限再開: Paseo が使用量を把握できる提供元。予約投稿: 全エージェント |
| `command-buttons` | 確定した返信の推奨コマンドを専用のコードブロックで表示し、推奨はブロック全体、ほかの候補は各行の右側中央に実行とコピーのアイコンを置きます。推奨は順次送信し、ほかの候補は個別に選べます。過去の返信からも再実行できます。送信行に `workflow` スキルが含まれる場合は、送信前に Plugin Settings > Workflow でそのスキルに設定されたモデルへチャットを切り替えます（最初の `workflow` スキルの設定で切り替え、それより前の行も同じモデルで実行されます）。設定された提供元が現在のチャットと異なる場合は、同じワークスペースにその提供元・モデルで新規チャットを開いてスキルを渡します（`/clear` は省略し提供元の記法に変換。`/clear` とスキル以外にも行がある候補は現在のチャットでそのまま送信）。Clear ピルの 2 回目入力待ち秒数は Plugin Settings > Command Buttons で設定します（`~/.adf/config/command-buttons.json` に保存。旧 Paseo ホスト設定の値はファイル未作成時に 1 回だけ引き継ぎます） | `command-buttons` の `core/`、共有コード `command-buttons-settings`・`workflow-routing` | Claude・Codex・Antigravity エージェント |
| `copilot-quotas` | GitHub Copilot の利用枠を使用量情報源（`copilot-quotas`）として Paseo に追加します。プランに上限がある枠（含まれるクレジット、インライン補完、premium request）のみを表示し、対象外や無制限の枠は表示しません。Paseo 標準の Copilot 情報源は premium request 枠のみを読むため Free プランを使い切りと誤表示しますが、標準情報源は停止できないため別 ID で追加し、`provider-status` が標準の代わりに表示します。トークンは Copilot CLI と同じ優先順の環境変数（`COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`）、なければ `gh auth token` から毎回取得します | 情報源アイコン: Paseo 同梱の Copilot アイコン（`local:paseo/copilot-quotas/icon.svg`。利用者が Paseo の `resources/builtin-plugins/copilot-usage-source/icon.svg` を配置）。未配置時は共有コード `usage-source-icons` の簡易アイコンを使用 | Copilot の利用枠 |
| `features-panel` | ワークスペースの workflow 文書（機能、人の対応待ち項目、作業順）を表示します。ワークスペースのタブと Explorer（サイドパネル）のどちらにも置け、コマンドセンターから開けます（すでに開いている場合はその場所のまま表示）。Q&A ログ検索パネルも備えます。項目や文書をクリックしたときの開き先は Plugin Settings > Features で選択します（`~/.adf/config/features-panel.json`）。既定は Paseo のファイルタブで、対象行がある場合はソース表示でその項目のまとまりを選択した状態で開き、行指定のない文書はプレビューで開きます（見出しは次の同等以上の見出し前まで、リスト項目は次の同等項目・見出し前までを選択。1 行項目は選択せずカーソルを配置）。もう 1 つは文書タブで、レンダリング済み文書を先頭から表示し上部リンクからファイルタブでも開けます。`workspace-bootstrap` が作成したワークスペースでは Q&A パネルを Explorer に自動で開きます | `workflow` の `core/ai-work-parser.js`、`question-assist` の `core/`、共有コード `question-background`・`open-on-create`・`file-tab`・`features-panel-settings` | `.ai-work` 表示はハーネス非依存。Q&A は `question-assist` のログがあるとき |
| `github-actions` | GitHub Actions メニューでワークフローごとに Run と Logs を開き、ワークスペース行にジョブの進捗と結果を表示します（[設定と使い方](../plugins/github-actions/README.md)） | `github-actions` の `core/` | GitHub CLI で認証した github.com のリポジトリ |
| `lr-status` | ターン終了ガードおよびルーティングの直近の判定結果を入力欄上のピルに表示します | `lightweight-router` の `core/session-status.ts` | Claude エージェント |
| `media-player` | Explorer から動画・音声を開きます。再生速度変更、ループ、大容量ファイルの読み込み確認に対応し、現在のフレームをファイルパス・時刻とともに新規または既存チャットの下書きに追加できます（[使い方](../plugins/media-player/README.md)） | `media-player` の `core/`、共有コード `chat-starter`・`provider-aliases`・`new-chat-defaults` | ハーネス非依存 |
| `mcp-status` | ワークスペースの MCP サーバー一覧と接続可否を表示し、再接続を実行できます | `mcp-status` の `core/`、Claude と Codex の `core/mcp-status/`（§4.4） | Claude Code と Codex エージェント（それぞれの設定を参照） |
| `multi-root` | ワークスペースフォルダと追加フォルダを 1 つのツリーに表示します。ファイルクリックで Paseo のファイルタブを開きます（ワークスペース外も可）。Git 状態に応じて色分けし、アイコン右下にバッジを重ねます（新規・未追跡は緑の `+`、変更は黄の点、競合は赤の `!`、無視ファイルはバッジなしで薄灰色）。フォルダは配下の強い状態（競合 > 変更 > 新規）を引き継ぎます。状態はデーモンがリポジトリごとに `git status --ignored=matching` で取得し、前回結果を返しつつ所要時間に応じた間隔で再取得します（初回は 0.5 秒待ち、間に合わなければ色なしで表示して次回反映）。バッジの大きさとはみ出しは Plugin Settings > Folders で調整できます（`~/.adf/config/folders.json`、2 秒間隔で変更を監視）。右クリック（スマートフォンでは長押し）で Paseo の Files と同じ順序・訳語のコンテキストメニューを表示し、新規作成・名前変更（Git 追跡ファイルは `git mv`）・複製・完全削除・パスコピー・チャット添付・既定アプリ/エディタ起動・ダウンロード（64 MB まで）などを行えます。入力欄の添付検索にも「Folders」を追加します。`workspace-bootstrap` が作成したワークスペースでは Folders パネルを Explorer に自動で開き前面に表示します | 共有コード `open-on-create`・`file-tab`・`folders-settings` | ハーネス非依存 |
| `new-chat-defaults` | 新規チャットの下書きに、モードと思考の強さ（Effort）を初回のみ自動設定します。提供元ごとの設定は Plugin Settings > New Chat で選択します（`~/.adf/config/new-chat-defaults.json`、下書きを開くたびに読み込み）。「Paseo に任せる」選択時は変更しません。未選択時の既定は Claude と Antigravity が `auto`、Codex が `auto-review`、Effort は `high` です（その他は Paseo 任せ）。`workflow-routing`・`command-buttons` が workflow 工程用に開くチャットも同じモードで開始し、`features-panel` が参照チャットなしで開くチャットも同じモードと Effort で開始します | 共有コード `new-chat-defaults` | 新規チャット |
| `peer-message-view` | メッセージ送信ツール呼び出しの行を、宛先・本文・配達結果として描き直します | `peer-message-view` の `core/summary.ts` | Claude エージェント |
| `paseo-updater` | Paseo の新しい安定版をサイドバーで知らせ、選んだ AI のチャットで隔離環境での検査と修正を始めます。合格すると、全チャットが止まったときに Paseo の外のスクリプト（`environments/paseo/updater/`）が本番を切り替え、失敗したら元の版に戻します（Windows 専用、`~/.adf/config/paseo-updater.json`） |
| `plugin-settings` | サイドバー上部から開く 1 画面に、ADF が Paseo に追加した各機能の設定を集約します（左にカテゴリ、右に詳細）。Agents: Peer Routing（依頼元ハーネス × 分野ごとの第二意見先、`peer` の `opinion` / `opinion-*`）、Delegation（`peer` の `work`）、Workflow（スキルごとのモデル `~/.adf/config/workflow-routing.json` と移譲の `workflow-*`）。`peer` 関連の 3 項目は Paseo で利用可能なプロバイダーを候補に自動追加します。Coordination: Session Leases（全リポジトリ・共有資源のリースと稼働セッションを数秒ごとに更新し手動解放が可能。保持者が稼働中なら確認時に警告）。Paseo: New Chat、Question Assist、Command Buttons、Features、Folders、Provider Status（各 `~/.adf/config/` ファイル）。`peer` は `peer.py routing` / `set-routing`、リースは `coord.py overview` / `evict` 経由で操作しファイルを直接書き換えません | 共有コード `provider-status-settings`・`command-buttons-settings`・`features-panel-settings`・`folders-settings`・`new-chat-defaults`・`workflow-routing`・`question-background` の `model-setting-file.ts`、`question-assist` の `core/`（スクリプトはランチャー経由で実行） | ハーネス非依存 |
| `todo-panel` | サイドバーの TODO とワークスペースの Open TODO から一覧を開きます。ファイルのコピー・リンク、プロジェクト・カテゴリタグ、期日通知に対応し、Plugin Settings の TODO でもコピー先やカテゴリを編集できます（[使い方](../plugins/todo/README.md)） | `todo` の `core/`、共有コード `todo`・`file-tab` | ハーネス非依存 |
| `provider-status` | 連携している提供元ごとに、サイドバー下部へ 1 行ずつ利用枠ゲージと障害状況を表示します。提供元が利用量報告に現れると行が登録され、Settings > Sidebar から提供元ごとに表示を切り替えられます（`<提供元> status`）。障害状況は状態ドットで示し、異常時のみ状態名と経過時間を併記します。クリックすると利用枠と公式障害情報の詳細が開きます。5 時間枠と週枠は上下に並び、縦線で期間経過率を表示します（リセット日時は Paseo の表示言語に追従）。GitHub Copilot は月間 Credits を表示します。Plugin Settings > Provider Status で Claude の Fable 週枠・Copilot の Inline 月枠の表示、およびプロバイダーごとの更新通知・自動更新を設定できます（`~/.adf/config/provider-status.json`、2 秒間隔で監視。更新通知・自動更新は既定オフで、有効時は起動時・設定変更時・1 時間ごとに確認。更新通知はサイドバーのカードで示し、ボタンから更新できます）。`copilot-quotas` が報告している間は Paseo 標準の Copilot 情報源を非表示にします | `service-status` の `core/`、§4.4 のモジュール、共有コード `replaced-usage-sources` | 開発環境全体（障害状況は `service-status` に定義がある Claude・Codex・GitHub Copilot のみ） |
| `question-assist` | エージェントが質問で待機している間、質問の背景（直前の説明、参照先 `.ai-work` 項目、要求時のみ生成する解説、追加質問）を表示します。回答済みの質問行は、問ごとの見出し・質問・選択した回答と説明・メモとして描き直します（他の選択肢は折りたたみ）。解説や追加質問に使うモデルは Plugin Settings > Question Assist で選択できます（`~/.adf/config/question-assist.json` に保存。Claude Code の拡張モジュールも同じファイルを参照します） | `question-assist` の `core/`、`workflow` の `core/ai-work-parser.js`、共有コード `question-background` | Claude エージェント |
| `unreal-tasks` | 入れ子の UE プロジェクトや Git worktree を検出し、ビルドと AutomationTest の進捗・結果を実行元ワークスペースに複数行で表示します。通知を要求したビルド（メニュー・VS Code タスク・`build.py --notify` 開始分）の完了時に通知します（エージェントによるビルドは `--notify` 付きの場合のみ通知）。ビルド・エディタ起動・テスト実行・停止メニューを備えます | `unreal-toolbox` の `core/build-status.js`（スクリプトはランチャー経由で実行） | ハーネス非依存 |
| `work-item-title` | `/workflow:<スキル>`（Codex では `$workflow:<スキル>`）の引数に含まれる作業番号（B-### / D-###）をエージェント名に設定します。題名は `workflow` の `work_item_title.py` が決定します。人が手動で付けた名前を過去メッセージから上書きすることはありません | なし（スクリプトはランチャー経由で実行） | ハーネス非依存 |
| `workflow-routing` | 入力欄が `/workflow:<スキル>`（`$workflow:` / `/workflow-` も可）で始まり、Plugin Settings > Workflow でそのスキルに同一提供元の別モデルが設定されている場合、送信前にモデルを切り替えて行き先（`Workflow: implement → <モデル>`）を小さく表示します。切り替えは同じ文面につき 1 回のみで、手動変更したモデルは上書きしません。提供元に拒否された場合は入力欄に表示します。新規チャット入力欄では提供元も切り替えます。実行中チャットで設定の提供元が異なる場合は入力欄に「Run in new <提供者> chat」ボタンを出し、クリックすると同じワークスペースにその提供元・モデルで新規チャットを開いてスキルを渡します（記法変換し、モードは `new-chat-defaults` の提供元既定を適用、元入力欄はクリア）。設定は `~/.adf/config/workflow-routing.json` をデーモンが 2 秒ごとに監視して反映します | 共有コード `workflow-routing` | ハーネス非依存 |
| `workspace-bootstrap` | 新規追加したプロジェクトに対してそのフォルダのワークスペースを作成し、Folders と Q&A パネルを自動で開く印をメタデータに付与します | 共有コード `open-on-create` の `marks.ts` | ハーネス非依存 |

- `environments/paseo/shared/question-background/`: `features-panel` と `question-assist` が使用する共有コードです。
- `environments/paseo/shared/replaced-usage-sources/`: ADF が独自情報源で置き換える使用量情報源の対応表です（現在は Paseo 標準の `copilot` を `copilot-quotas` で置換）。使用量報告を読むプラグイン（`provider-status`、`auto-resume-status`）はこれを取り込み、置き換え先が報告している間は置き換え元を除外します。
- `environments/paseo/shared/usage-source-icons/`: ADF が追加する使用量情報源の代替アイコンです。Paseo は登録したアイコンファイルが存在しない情報源をエラーにするため、`local:` 資産がない PC でも必ず配置します。
- `environments/paseo/shared/open-on-create/`: `workspace-bootstrap` が付与する印のキーと、`multi-root`・`features-panel` が印を検知して自身のパネルを開く処理です。パネルごとに別のキー（`adf.open-on-create.<パネル>`）を使用し、受信側が印を消してから開きます。Q&A を先、Folders を後に開くことで Folders が前面に出ます。作成から 10 分を超えた印は開かずに破棄します。
- `environments/paseo/shared/file-tab/`: ファイルを Paseo のファイルタブで開く処理です。プラグイン API にファイル専用の呼び出しはありませんが、ワークスペースレイアウトの `open` で Paseo 自身のパネル（`paseo/file`、値は `path` と 1 始まりの `lineStart` / `lineEnd`）を開けます（SDK 型定義にはなく、アプリ実装から確認）。Paseo はタブを `path` 文字列のみで識別するため（エクスプローラーは相対パス、リンクは絶対パス）、同一ファイルのタブがすでに開いている場合は既存タブの `path` 表記に合わせて前面表示します。`multi-root` と `features-panel` が取り込みます。
- `environments/paseo/shared/features-panel-settings/`: Features と Q&A パネルの設定（文書の開き先: `file-tab` / `document-tab`）の選択肢・検証（`settings.ts`）と `~/.adf/config/features-panel.json` の読み書き・監視（`store.ts`）です。`features-panel` と Plugin Settings が取り込みます。
- `environments/paseo/shared/folders-settings/`: Folders パネルの設定（Git 状態バッジの大きさとはみ出し）の範囲・既定値・検証（`settings.ts`）と `~/.adf/config/folders.json` の読み書き・監視（`store.ts`、未知キーを保持し一時ファイルから置換）です。`multi-root` と Plugin Settings が取り込みます。
- `environments/paseo/shared/command-buttons-settings/`: `command-buttons` の設定（Clear ピルの 2 回目待ち秒数）の範囲・既定値・検証（`settings.ts`）と `~/.adf/config/command-buttons.json` の読み書き（`store.ts`、未知キーを保持し一時ファイルから置換）です。`command-buttons` と Plugin Settings が取り込みます。
- `environments/paseo/shared/new-chat-defaults/`: 新規チャットのモード・Effort の提供元別既定値と読み取り（`settings.ts`）、および `~/.adf/config/new-chat-defaults.json` の読み書き（`store.ts`、未知キーを保持し一時ファイルから置換）です。Paseo 自身の既定（Antigravity では確認なしにすべて許可する `full-access`）を使わないよう、`new-chat-defaults`・`workflow-routing`・`command-buttons`・`features-panel`・Plugin Settings が取り込みます。
- `environments/paseo/shared/workflow-routing/`: `workflow` のスキル別モデル設定の解釈（`routing.ts`: スキル呼び出し解析、提供元別記法、モデル切替か新規チャットかの判定）と `~/.adf/config/workflow-routing.json` の読み書き・監視（`store.ts`）です。`workflow-routing`・`command-buttons`・Plugin Settings が取り込みます。

#### Paseo の暫定パッチ（`environments/paseo/patches/`）

[パッチ一覧](../environments/paseo/patches/README.md) では、本家向けの差分を機能単位で管理し、ADF で使用する統合版をプロバイダー単位で管理しています。ビルドして明示的に選択したプラグインのみを配布します。

[codex-custom](../environments/paseo/patches/codex-custom/README.md) は、[タブを閉じたときの履歴保持](../environments/paseo/patches/codex-tab-close/README.md) と [スレッド切り替え](../environments/paseo/patches/codex-clear/README.md) に対応します。ADF のプラグイン ID は既存の `codex-tab-close` のままです。`command-buttons` のクリアボタンと推奨コマンド先頭の `/clear` は、タブを維持したまま Codex のコンテキストをリセットします。旧 ID のチャットは更新前に `codex-custom` へ移行してください。

[antigravity-custom](../environments/paseo/patches/antigravity-custom/README.md) は、`agy` が返す Windows パスを復元して [Import session の履歴照合](../environments/paseo/patches/antigravity-history/README.md) に利用します。クリアボタンと推奨コマンド先頭の `/clear` で、同じタブのまま [新しいセッションへ切り替えられます](../environments/paseo/patches/antigravity-clear/README.md)。

New Chat と Workflow は標準 ID で設定を共有します。新規チャットは利用可能な統合版 → 標準版 → 旧版の順に選択し、既存チャットには元の ID で送信します。`provider-status` は標準版が無効でも Codex の利用枠・障害情報・CLI 更新設定を参照し、更新確認を 1 回にまとめます。

### 5.2 VS Code 拡張（`environments/vscode/extensions/`）

| 拡張 | 概要 | 取り込むもの・呼ぶもの | レイヤー |
|---|---|---|---|
| `ai-usage-status` | Claude Code と Codex の利用量をステータスバーに表示します。取得値は `~/.adf/state/usage/` に保存し `work-status-band` と共有します | ロゴフォント（`local:`。未配置時は製品名テキストで表示） | `common` |
| `ai-work-features-panel` | `.agents/workflow/features`（旧 `.ai-work/Features`）の機能ごとに、タスク・チェック進捗、判断数、振る舞い仕様書リンク、Q&A 記録を 1 パネルに表示します | `workflow` の `core/ai-work-parser.js` | `common` |
| `claude-status-monitor` | モデル提供元の障害状況をステータスバーに表示します | `service-status` の `core/`、§4.4 のモジュール | `common` |
| `code-style-diagnostics` | ファイル保存のたびにコードスタイルの機械判定を実行し、指摘を問題パネルに表示します。人が書いたコードもエージェントと同じ規約で検査できます | `code-style` の `check_style.py` をランチャー経由で実行 | `common` |
| `html-integrated-browser` | HTML ファイルをテキストエディタではなく統合ブラウザで開きます | なし | `common` |
| `unreal-build-progress` | 実行中の UE ビルドをステータスバーに進捗バー表示し、クリックでログを追跡します | `unreal-toolbox` の `core/build-status.js`（`.mjs` として取り込み動的 `import()` で読み込み） | `ue` |
| `unreal-task-bar` | エディタのタイトルバーに UE のビルド・テスト・再生成ボタンを表示します（ビルド中は停止ボタンに変化） | 停止は `unreal-toolbox` の `stop_build.py` をランチャー経由で実行。起動はプロジェクトの `tasks.json` のタスク | `ue` |
| `unreal-cpp-syntax` | UE のリフレクションマクロと指定子をシンタックスハイライトします | なし（文法定義のみ） | `ue` |

### 5.3 VS Code のプロファイルと、VS Code に結び付くパック

| 対象 | 概要 | 利用できる場所 |
|---|---|---|
| プロファイルのレイヤー `common` / `ue`（`environments/vscode/profiles/`） | 導入する拡張一覧のみを持ち、指定した VS Code プロファイルへ拡張を配備します。設定とキーバインドは配布しません（拡張に必要な設定は各拡張のマニフェストで宣言します）。利用者自身の設定・キーバインドを配備したい場合は `~/.adf/config/vscode/<レイヤー名>/` に配置します（[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)） | VS Code |
| パック `vscode-toolbox`（`environments/vscode/packs/`） | スキル `setup-vscode` を提供し、UE プロジェクトの VS Code ワークスペース（タスク、設定、推奨拡張、editorconfig、`.gitignore`）をセットアップします | Claude Code と Codex の両方に生成されます |

### 5.4 Muse パネル（`environments/muse/panels/`）

Muse アプリにはプラグインを登録する仕組みがないため、パネルは表示機能そのものではなく、エージェントが利用者の依頼に応じてスペース・ウィジェット・スケジュールを作成するための素材一式です。配備先は `dist/muse/environment/<id>/` であり、配置しただけでは画面に何も表示されません。

| パネル | 概要 | 必要なパック |
|---|---|---|
| `authoring` | `authoring` パックの work 進捗（題名・工程・承認状態）をウィジェット・非公開スペース・定期確認の素材から表示できるようにします。原稿本文は表示素材へコピーしません。対象プロジェクトのルートを指定し、そこを作業ディレクトリとして `list` / `status` を実行します | `authoring`（マニフェストの `packs`。選択ファイルでパックと `muse` ハーネスの明示が必要です） |

素材中の `{{adf:python}}` と `{{adf:launcher}}` は、配備時にこの PC の Python 起動コマンドと `ADF_HOME` 配下のランチャーパスへ置換されます。

## 6. ハーネスごとの違いと、その理由

ここに記載した差異は、Claude Code 2.1.332、Codex 0.173.0、Paseo 0.18.2 の時点で確認した内容です。ハーネスのバージョンアップに応じて見直します。

### 6.1 同じ機能を、別の形で生成しているもの

機能自体は両方に備わっており、生成物の形式のみが異なります。正本は 1 つで、差異はデプロイツールが吸収します。

| 項目 | Claude Code | Codex | 理由 |
|---|---|---|---|
| スキルの呼び名 | `/<pack>:<skill>` | `$<pack>:<skill>` | 各ハーネスの明示的起動の書式 |
| スキルへ渡された引数 | 変数として展開されます | 「スキル起動時に渡された引数」という語句に置換されます | Codex は本文中の変数を展開しないため |
| ユーザーへの質問 | 質問ツール | 利用可能な質問ツールを優先し、使えない場合は選択肢を本文に提示します（説明が文書末尾に 1 回付与されます） | Codex のセッション形態によって使えるツールが異なるため |
| 役割 | プラグイン内のエージェント定義 | プラグイン外のカスタムエージェント（`~/.codex/agents/<pack>-<role>.toml`） | Codex プラグインはエージェント定義を同梱できないため |
| フック | プラグインに同梱 | 利用者のフック定義へ登録。初回に利用者が信頼を承認します | Codex は同梱フックの信頼をプラグイン全体と結び付けるため、スキルを 1 つ直しただけでフックが停止してしまうため |
| ルールと利用者の知識 | 生成したファイルを読み込む行 | 本文そのもの（ただし教訓の索引はファイルパスを指す 1 行で、作業前にセッションが読み込みます）。全文読まれますが、プロジェクトの `AGENTS.md` と合わせて `project_doc_max_bytes`（既定 32 KiB）を超えると毎回警告が出ます（v0.174.0 で確認。[deploy.md §4.3](deploy.md#43-指示ファイルの管理ブロック)） | Codex は指示ファイルから別ファイルを読み込む記法を持たないため |
| 更新の反映 | 生成フォルダをその場で読み込み、次のセッションから有効 | 独自キャッシュへ複製するため、バージョン変更のたびに入れ直します | 各ハーネスのプラグイン管理方式の違い |

フックが拒否や差し戻しを伝える手段は、どちらのハーネスでも標準出力の JSON に統一しています。Windows 版 Codex では終了コードによる拒否が機能しないためです（[conventions.md §5.1](conventions.md#51-スクリプトの契約シェルコマンドの実行前)）。

### 6.2 Claude Code 固有の機能と、他のハーネスでの対応範囲

| 機能 | Codex・Antigravity での挙動 | 共通化していない理由 | 再開の条件 |
|---|---|---|---|
| 質問の言語ガード（`agent-guards`） | Codex では応答本文の質問を応答言語ガードで検査します。Antigravity ではネイティブの質問を実行前フックで検査します | Codex における質問ツールの実行前フックが未確認のため | Codex の質問ツール実行前にフックが発火すること |
| 質問の検査・背景ペイン・Q&A ログ（`question-assist`） | Codex と Antigravity では、Paseo が質問イベントを受け取った際にペインとログを利用できます。Codex は通常質問の回答行も整形します。Antigravity は質問ツール実行前フック（`native-question-check`）が同じ基準で 1 回差し戻します（選択肢に説明欄がないため、必要な情報は選択肢文に含めさせます）。Codex には質問の事前検査はありません | Codex における質問ツールの実行前フックが未確認のため | Codex の質問ツール実行前にフックが発火すること |
| ターン失敗の報告（`auto-resume`） | 生成されません。Codex セッションは一時エラーでは自動再開されません（利用上限停止時は使用量から判定して再開します） | Codex は API エラー停止時にフックを実行せず、開発環境に届くのも「失敗」と自由文のみのため、再試行可能な失敗か判別できないため（自由文からの推定は採用していません） | Codex に失敗時フックが追加されるか、開発環境が失敗種別を渡すようになること |
| 書き込み時の規約強制（`code-style`） | 編集ツール前後のフック（`native-write-guard.ts`）が同等の判定を行います。規約対象ファイルへの初回書き込みを規約ファイルごと・セッションごと（サブエージェントは個別）に 1 回拒否して規約ファイルを示し、書き込み後に変更行の指摘をコンテキストに追加します。Codex は圧縮と `/clear` 後に記録を消去します。Antigravity はツール後フックでコンテキスト追加ができないため、アダプターが指摘を預かり次のモデル呼び出し前フック（`adf-context-bridge`）で渡します | 拡張モジュールと異なり、モデルが規約ファイルを実際に読んだかまでは追跡しません（初回拒否で提示するのみ）。Antigravity には圧縮後イベントがないため記録を消去できません | 実際の Codex・Antigravity セッションでの発火確認 |
| ターン終了ガード（`lightweight-router`） | 双方で停止フックが推奨コマンド書式崩れや文末の質問・宣言を 1 回差し戻します（末尾推奨ブロック直前では質問のみ差し戻し）。Antigravity ではバックグラウンド処理中の質問・宣言を許可します。Paseo の `lr-status` に判定を表示します | Codex ではバックグラウンド処理待機中の宣言や質問ツール非対応時の質問も 1 回差し戻される場合があります | Codex の停止フックにバックグラウンド処理や質問ツール利用可否の情報が渡ること |
| ルーティング判定（`lightweight-router`） | 非対応 | すべて Claude Code 拡張モジュール内に実装されており、既定動作は記録と表示のみのため | §8.2 を参照 |
| 言語ロック（`agent-guards`） | フックで実装します。Codex はプロンプト送信フックで利用者言語を記憶してコマンドのみの発言に注記を追加し、サブエージェント開始フックで日本語報告を指示し、`wait_agent` 後のフックで報告に注記を追加します（英語報告なら長文注記）。Antigravity はモデル呼び出し前イベントでコマンドのみの発言に注記を追加し、サブエージェントツール後に短文注記を追加します（次のモデル呼び出しで到達。日本語報告の事前指示はなし）。応答言語ガードフックは双方で動作します | Codex はバックグラウンド完了通知をフック経由せず履歴に入れるため注記を追加できません（`wait_agent` で受け取った報告のみ可）。Antigravity はサブエージェント開始イベントがなく、ツール入力書き換え（`overwrite`）は `allow` と組でしか返せず CLI の権限判断をバイパスしてしまうため使えません。ツール後フックに結果が渡らないため報告言語も判別できません | Codex でサブエージェント完了通知時にフックが走ること。Antigravity で権限判断を変えずに入力を書き換えられるか、サブエージェント開始イベントが追加されること |
| 画面描画機能（`command-buttons`、`peer-message-view`、`question-assist` ペイン、`subagent-monitor`、`work-status-band`） | 非対応 | Claude Code 画面への描画機構に依存しており、Codex には画面描画の拡張機構がないため。判定・整形ロジックは `core/` にあり、Paseo では Paseo プラグインが同じ `core/` で描画します（§6.3） | Codex に画面描画の拡張点が追加されること |
| エンジン窓通知への応答（`session-coordination`） | 非対応（リースとフックは動作します） | セッション間メッセージと、届いた通知を窓の記録と照合して注記する仕組みが必要で、いずれも Claude Code 固有のため | Codex にセッション間メッセージとプロンプトへのコンテキスト追加拡張点が備わること |
| リース保持者の宛先名と `peers`（`session-coordination`） | 名前は表示されず、`peers` は空になります | ハーネスが稼働セッションごとの記録ファイルを出力する仕組みに依存していますが、Codex では `harness.json` に未記載であり、記録形式も Claude Code に合わせているため | Codex が同種の記録を持ち、形式差を吸収する層を実装すること |
| セッション題名と worker コンテキスト監視（`workflow`） | 題名は Paseo 上なら `work-item-title` がエージェント名に設定します（単体 CLI では非対応）。コンテキスト監視は非対応 | 題名決定ロジックはパックスクリプト側にあり、反映はハーネス出力（Claude Code の `sessionTitle`）または開発環境側（Paseo のエージェント名変更）で行います。監視は Claude Code のセッション記録形式を読むためです | 単体 CLI の題名は Codex にセッション題名変更の拡張点ができること。監視は各ハーネスで worker のコンテキストサイズを取得する方法を確認すること |
| overlay の frontmatter（使用ツール限定、明示起動のみ許可など） | 無効（Codex 向けスキルは標準 frontmatter のみを持ちます） | Codex がこれらの属性を解釈しないため | Codex に対応する属性が追加された際に Codex 向け overlay を用意すること |
| 過負荷の検出（`service-status`） | 非対応（公式ステータスページの監視はハーネス非依存で動作します） | VS Code 拡張が Claude Code 設定へフックを登録して受信する構成であり、Codex には失敗時フックがないため | Codex に失敗時フックが追加されること |

### 6.3 役割の属性

| 属性 | Claude Code | Codex |
|---|---|---|
| `access: read-only` | 読み取り系ツールのみを渡します（overlay でツール指定がある場合はそちらを優先） | 読み取り専用サンドボックスを指定します。**親セッションがサンドボックスなしで動いている場合は強制されません。** 読み取り専用を前提とする役割は指示文にも「書き込まない」と明記してください |
| `model-tier` | モデルの段階に対応します | 省略されます（対応する仕組みがないため） |
| `max-turns` | ターン数の上限になります | 省略されます（対応する仕組みがないため） |

### 6.4 開発環境ごとの違い

| 違い | 内容 | 理由 |
|---|---|---|
| Paseo は Claude Code 拡張モジュールの描画を表示しません | コマンドボタン、メッセージ行、質問の背景、ターン終了判定は、同じ `core/` を取り込んだ Paseo プラグインが描画します。サブエージェント帯と作業状況帯に相当するものは Paseo にはありません（ビルドは `unreal-tasks`、利用量は `provider-status` が表示します） | 拡張モジュールの描画は Claude Code 自身の UI 向けのため |
| Paseo プラグインはハーネスから届く情報を使用します | `command-buttons`、`lr-status`、`peer-message-view`、`question-assist`、`new-chat-defaults` の Codex・Antigravity 対応は §6.6 を参照してください | コマンド一覧、質問イベント、停止フック入力、エージェント間メッセージの形式がハーネスごとに異なるため |
| 自動再開の実行役は Paseo にのみ存在します | 単体 CLI や VS Code 内のセッションは失敗報告を書き出すだけで自動再開はしません | 実行役は待機とエージェント送信が可能な層に 1 か所だけ置く方針のため（ハーネス側にも残すと二重再開が起こり得ます）。別環境で対応するには接続層を追加します（[plugins/auto-resume/README.md](../plugins/auto-resume/README.md)） |
| ガード処理は Paseo プラグインでは行えません | 待機先・言語・リースのガードやターン終了ガードは、ハーネスのフックと拡張モジュールに配置しています | Paseo プラグインはツール実行前後・プロンプト送信・ターン終了へ同期的に介入できないため（§8.3） |
| VS Code の Claude Code パネルでは描画位置が異なります | コマンドボタンは返答下ではなく入力欄上の帯に表示されます。作業状況帯は表示されず、サブエージェント帯はこのパネルでのみ表示されます | UI ごとに拡張モジュールが描画できる領域が異なるため |

### 6.5 Antigravity CLI と Paseo の Gemini セッション

配布対象の `harnesses` に `antigravity` を追加すると、共通パックのスキル・役割・参照資料・ルールおよび変換可能なフックを利用できます。Paseo はデーモンのユーザー環境に導入された `agy` を起動します。パックのスキルは `/workflow-status` のように `/<pack>-<skill>`、単体スキルは元の名前で呼び出します。共通ルールと利用者の知識は `~/.gemini/AGENTS.md` に配布されます。

| 機能 | Antigravity の対応 |
|---|---|
| 共通パック | スキル、ランチャー経由のスクリプト、参照資料、共通ルール、利用者の知識 |
| 役割 | ネイティブのカスタムエージェント。読み取り専用の役割はファイル編集ツールを含めず、検索・列挙用のシェル実行をサンドボックス（`commandExecutionPolicy: sandbox`）で許可します。読み書きの役割は編集・シェル実行・サブエージェント委譲を含むツール一覧と `commandExecutionPolicy: auto` を明示します。`max-turns` は割り当て先がありません |
| フック | シェル・編集・質問・MCP の実行前、編集・シェル・サブエージェントの実行後、会話開始、ターン停止を変換します。プロンプト送信イベントがないため、プロンプトフックはモデル呼び出し前（`PreInvocation`）に登録し、利用者の直近入力（`lastUserInput`）が前回と異なる場合のみ実行します（同一入力を連続送信した場合は 2 回目発火しません）。`PreToolUse` は拒否時のみ出力し、それ以外は CLI の権限判断に委ねます。質問ツールの質問（JSON 文字列）は共通フック形式（質問・複数選択・選択肢一覧）へ変換して渡します。ツール前後フックが追加したコンテキストは直接返せないため、アダプターが会話ごとに保持し、次のモデル呼び出し前フック `adf-context-bridge` が `injectSteps` で渡します。セッション終了時のリース解放と圧縮直後の言語リマインダーは非対応です |
| ハーネス固有の拡張 | Claude Code 固有の画面とフックモジュールは Claude Code でのみ動作します。Paseo 側の対応は §6.6 を参照してください |

### 6.6 Paseo での Codex と Antigravity の対応

| 機能 | Codex | Antigravity |
|---|---|---|
| LR ガード | 停止フックで推奨コマンド書式と実行宣言終わりの応答を検査し、チャットの LR ピルに判定を表示します（フックは利用者の承認後に動作） | 同じピルに判定を表示します。質問ツールで聞くべき文末でも差し戻します。バックグラウンド処理動作中は宣言終わりを許可します |
| QA アシスト | Paseo が質問イベントを受け取ると背景・参照・解説 UI と Q&A ログを利用でき、通常質問の回答行も整形します。表示前の事前検査はありません（§6.2） | Paseo が質問イベントを受け取ると背景・参照・解説 UI と Q&A ログを利用できます。表示前に質問ツール実行前フックが検査して 1 回差し戻します |
| 推奨コマンド | `$pack:skill` 候補を、エージェントが公開したコマンド一覧で確認して実行します | セッションのコマンド一覧と ADF 配布記録の両方にあるパックスキル・単体スキルを実行できます |
| Clear ピル | 2 回クリックすると Codex (Custom) では同一チャットで履歴を残したまま新スレッドへ切り替えます。標準版では同じワークスペース・モデルで新規チャットを開きます | Antigravity (Custom) では同一チャットで履歴を残したまま新セッションへ切り替えます。標準版では同じワークスペース・モデルで新規チャットを開きます |
| workflow 画面連携 | Features パネルの新規チャットで `$workflow:…` を入力し、作業番号を題名にできます | `/workflow-…` で同じ操作ができます |
| 新規チャット | `auto-review`、モデル対応時は High | `auto`（編集と安全なコマンドは自動許可、元に戻せない操作の前のみ確認）、モデル対応時は High |
| エージェント間メッセージ | Paseo の標準表示 | `send_message` の宛先・本文を専用行で表示します |
| MCP 状態 | Codex の設定を読み取ります | グローバル・ワークスペース設定の stdio / HTTP サーバーを表示します。Antigravity 管理の認証およびプラグイン同梱サーバーは `/mcp` で確認します |
| 利用量と再開 | 既存の使用量集計と利用枠に基づく自動再開 | Gemini の `5h`・`Weekly`、CLI モデル呼び出しごとのトークン集計、停止フックが報告した既知の一時エラーからの自動再開 |

ネイティブフック（`lightweight-router` の `native-stop-guard.ts`、`code-style` の `native-write-guard.ts`、`question-assist` の `native-question-check.ts`）は、ランチャーが配布済み実行ファイルを Node で実行します。`build_runtime_artifacts` はスクリプトの相対 import に合わせて各パックの `core/` から必要なモジュールを配布先の `core/` に配置します（一覧は `generators.py` の `_RUNTIME_CORE_MODULES`）。`lightweight-router` が使用する `command-buttons/core/command-lines.ts` の正本は `command-buttons` にあり、単独配布時にも複製されます。`core/` モジュールは拡張子なしで import されるため、ランチャーは `.ts` 実行時に拡張子のない相対指定を `.ts` へ解決するフックを Node に渡します。ネイティブフックをテストする際は生成済みの実行ファイルを使用します（`tests/deploy/test_native_hooks.py`）。

### 6.7 ハーネスごとに動くもの（早見表）

3 つのハーネスで何が動作するかを機能ごとにまとめています。Claude Code 2.1.332、Codex 0.174.0、Antigravity CLI（`agy`）1.5.25、Paseo 0.19.2 時点の情報です。理由や詳細は §6.2〜§6.6、検証状況は §7 を参照してください（Codex は実セッション 1 回で一部を確認済み。Antigravity で追加したフックは実セッション未確認です）。

記号: ○ は Claude Code と同様に動作、△ は一部のみ動作、－ は非対応です。

#### スキル・役割・ルール

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| パックのスキル（`workflow`、`code-review`、`git-workflow`、`authoring`、`unreal-toolbox` など） | ○ `/pack:skill` | ○ `$pack:skill`（質問ツール非対応時のみ本文で質問） | ○ `/pack-skill` |
| 役割（サブエージェント） | ○ | △ `model-tier`・`max-turns` 非対応。親がサンドボックスなしだと読み取り専用が強制されません | △ `max-turns` 非対応 |
| 共通ルールと利用者の知識 | ○ | ○ | ○ |

#### ガード（フックと拡張モジュール）

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| 推測したパスへの待機・私的フォルダへのアクセス防止 | ○ | ○ | ○ |
| 応答の言語ガード | ○ | ○ | ○ |
| 圧縮直後の言語再掲 | ○ | ○ | － イベント非対応 |
| 質問の言語ガード | ○ | － 質問ツール実行前フック未確認 | ○ |
| 言語ロック: サブエージェントに日本語報告を依頼 | ○ | ○ | － |
| 言語ロック: 報告への注記追加 | ○ | △ `wait_agent` で受け取った報告のみ（バックグラウンド完了通知には追加不可） | △ 常に短文注記（報告本文を読めないため） |
| 言語ロック: コマンドのみの発言への注記 | ○ | ○ | ○ |
| ターン終了ガード: 宣言終わりの応答を差し戻し | ○ | △ バックグラウンド処理を検知できないため待機中も 1 回差し戻される場合あり | ○ |
| ターン終了ガード: 本文の質問を質問ツールへ差し戻し | ○ | ○ ツールがなければ再回答は本文で可 | ○ |
| 推奨コマンド書式の検査: ブロック崩れ | ○ | ○ | ○ |
| 推奨コマンド書式の検査: 文のみで推奨したコマンド | ○ | － | － |
| ルーティング判定（記録と表示のみ） | ○ | － | － |
| 質問の検査（情報不足なら 1 回差し戻し） | ○ | － | ○ 選択肢の文面で判断材料を確認 |
| 書き込み時の規約強制 | ○ | △ 規約を実際に読んだかまでは未追跡 | △ 同じく未追跡。指摘は次のモデル呼び出しで到達。圧縮でリセットされません |
| リース（ビルド・git index・エディタ） | ○ | ○ | ○ |
| セッション終了時のリース解放 | ○ | △ 登録済み。`/clear` での発火は未確認 | － イベント非対応 |
| エンジン窓通知への応答、リース保持者の宛先名 | ○ | － | － |
| 設定フォルダの自動同期（`dotdir-autosync`） | ○ | ○ | ○ |
| Verse のスタイル検査（セッション開始時） | ○ | ○ | ○ |
| フックの承認 | 不要（プラグイン同梱） | 必要（Codex の画面で信頼を承認） | 不要 |

#### Paseo の上で使えるもの

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| LR ピル（ターン終了ガードの判定） | ○ | ○ | ○ |
| QA アシスト（質問の背景・解説・Q&A ログ） | ○ | ○ 回答済み質問行も整形します | ○ |
| 推奨コマンドの実行ボタン | ○ | ○ | ○ |
| Clear ピル | ○ 同一チャットで `/clear` | △ 履歴を残したまま新規チャットを開く | △ 同じ |
| `workflow` との連携（作業番号を題名に設定） | ○ | ○ | ○ |
| 新規チャットの既定（モード・思考の強さ） | ○ | ○ | ○ |
| エージェント間メッセージの表示 | ○ | △ Paseo 標準表示 | ○ 専用行 |
| MCP の状態 | ○ | ○ | △ Antigravity 管理の認証およびプラグイン同梱サーバーは `/mcp` で確認 |
| 一時エラーからの自動再開 | ○ | － 失敗時フックなし | ○ 停止フックが報告した既知エラー |
| 利用上限からの自動再開、予約投稿 | ○ | ○ | ○ |
| 利用量と稼働状況の表示 | ○ | ○ | ○ |

#### Claude Code だけのもの

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Claude Code 画面への描画（コマンドボタン、質問ペイン、サブエージェント帯、作業状況帯、メッセージ行） | ○ | － | － |
| 単体 CLI でのセッション題名 | ○ | － | － |
| worker のコンテキストサイズ監視 | ○ | － | － |
| 過負荷の検出 | ○ | － | － |

Codex と Antigravity で共通する機能は、Paseo 上であれば §6.6 の表示で利用できます。

### 6.8 Muse の対応範囲と制約

Muse はハーネスと開発環境を兼ねます。選択ファイルで `muse` を明示した場合にのみ配備され、`init` の初期選択には含まれません（ルートがホームディレクトリそのものであり、`~/workspace` の存在だけでは Muse の導入を意味しないため、未導入 PC の `~/AGENTS.md` や `~/workspace/custom-skills/` を変更対象にしないようにしています）。

| 機能 | Muse の対応 |
|---|---|
| 共通パックのスキル | ○ `~/workspace/custom-skills/adf_<pack>_<skill>/`（`SKILL.md` と `skill.yaml`）に生成され、配置先から自動認識されます（登録手順は不要）。名前変換で別スキルと衝突する場合（パック `a-b` の `c` とパック `a` の `b-c`、単体スキルとの衝突を含む）や、同梱ファイルに生成物と同名の `skill.yaml` がある場合は、元のスキルを明示して生成が停止します |
| 単体スキル | ○ `~/workspace/custom-skills/adf_<skill>/` |
| ユーザーへの質問 | △ 選択肢 UI（`muse.create_options`）。選択肢はユーザーがそのまま送信できる短い返信文にします |
| 役割（サブエージェント） | △ 名前で起動できる登録手段がないため、指示文ファイル（`dist/muse/marketplace/plugins/<pack>/agents/<role>.md`）として出力し、親エージェントがサブエージェントへ本文を渡します。`access: read-only` は指示であってサンドボックス強制ではありません。`model-tier`・`max-turns` は目安として本文に残ります |
| 共通ルールと利用者の知識 | ○ `~/AGENTS.md` の管理ブロックへ本文そのものを出力します（Codex と同様）。パックを増やすと毎回の会話コンテキストを圧迫します |
| フック | － 登録手段がないため、ツール指定のないもの（全ツール対象の `before-tool`、ターン終了の `stop`）も含めて一切生成しません。生成時の `note` に省略したフック名が表示されます |
| 開発環境（表示） | △ パネル（§5.4）は素材のみです。アプリへの登録や常駐表示はできず、スペース・ウィジェット・スケジュールはエージェントが依頼時に作成します |

## 7. 確かめた範囲

### 7.1 語の意味

| 用語 | 意味 |
|---|---|
| 実測 | 実際のハーネスのセッション・開発環境・外部ツール（UE、Git、Lore）を動かして結果を確認しました |
| 自動テスト | ハーネスも開発環境も起動しないテスト、または生成したプラグインに対する Claude Code の検査コマンド（`claude plugin validate` / `claude plugin test`）のみで確認しました |
| 未確認 | まだ確認していません（理由が分かっているものは併記しています） |
| 記録なし | 確認したかどうかの記録が見つかりませんでした |

- 実測はすべて Windows PC 1 台で行っています。他の OS での動作はすべての機能で未確認です。
- 「新しいセッション」は導入後に開いたセッションを指します。多くは依頼を 1 つ渡して終了する非対話セッションで確認しているため、対話が必要な機能（質問ツール、コンテキスト圧縮、画面表示）は未確認に含まれます。
- 「画面での確認」は利用者が Paseo（PC およびスマートフォン）と VS Code の画面を操作して確認したものです（2026-12-03〜04）。Paseo 上のエージェントは Claude Code で確認しました。Claude Code 単体の画面（拡張モジュールが描画する帯・ペイン・ボタン）は含みません。
- Codex のフックはいずれも `~/.codex/hooks.json` への登録までを確認しています。**実際の Codex セッションでの実行はすべてのフックで未確認です**（利用者による信頼承認が必要です）。

### 7.2 共通パックと単体スキル

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| `agent-guards` | Claude Code の新セッションで、推測したパスへの待機拒否、応答言語ガードの差し戻し、言語ロックコマンドの応答を確認 | 質問言語ガード、圧縮直後の再掲、言語判定（Python と TypeScript で同一事例集を実行）、言語ロック拡張モジュール | 質問言語ガードと再掲の実セッション動作、Codex の 3 フック、実際の Codex セッション記録が想定形式と一致するか、言語ロックが報告へ注記を追加する動作（記録なし） |
| `auto-resume` | Paseo 上のエージェントを 529 を返す模擬サーバーへ向け、失敗 → 予約 → 待機 → 再開送信 → 新ターン完了、新ターン開始による取消、連続 3 回後の中止、設定オフ時の抑止、429（`rate_limit`）で使用量未枯渇時の短時間待機再開、プラグイン再読み込み後の復元と送信を確認 | 再開判断、状態遷移、進行管理、失敗報告、エージェント終了時の予約消去、利用上限判定（報告 × 使用量）、リセットまでの待機、予約投稿の時刻解釈・優先・再試行・上限 | 実際の API 過負荷時の動作（模擬サーバーとハーネスのエラー分類語が異なる可能性あり）、実際の利用上限リセット待ち経路、再開待ちピル・取消ボタン・通知の画面表示（予約投稿画面は §7.4 の `auto-resume-status`） |
| `code-review` | Claude Code の新セッションで `review-code` → 第二意見判定 → 役割 `design-critic` 起動 → 規定形式の出力、外部レビュアー起動失敗時の経路を確認。Codex でスキル・役割の一覧表示と第二意見判定が役割を返すことを確認 | `peer` パックのラッパー（応答の読み替え、`peer` 未導入時の役割フォールバック） | 外部レビュアーが第二意見を返す経路、`review-design`、Codex でのレビュー完走 |
| `code-style` | 実プロジェクト数件での機械判定と規約キャッシュ再生成（差分なし）。Claude Code の新セッションで初回書き込み拒否 → 規約読み込み → 書き込み後の指摘、`review` → 役割 `reviewer` → ランチャー経由判定 → 規定形式の報告を確認 | 書き込み時強制の拡張モジュール、パックのテスト | `init`・`fix`・`curate` の対話、Codex での動作 |
| `command-buttons` | Claude Code での拡張モジュール読み込みと検証まで | 書式・コマンド行解析、書式崩れ判定、拡張モジュール（帯の保持と消去）、Paseo のブロックの分割と履歴の照合・再選択 | Claude Code と Paseo の実画面でのボタン表示・実行、スマートフォンでの表示、デーモン再起動後の履歴からの実行 |
| `dotdir-autosync` | Claude Code の新セッションのターン終了でコミット・push・ログ出力・git index リース取得を確認 | 実 Git を一時フォルダで動かすテスト（設定、2 ガード、手順、ログ、読めないファイル） | Codex フック、Git プロセス稼働中チェックの実動作 |
| `git-workflow` | ランチャー経由での初期化・コミット言語スクリプト動作。Claude Code の新セッションで `commit` → 役割 `committer` → コミット作成（一時リポジトリ）を確認 | シェルスクリプトのテスト | `issue-reply`・`review-pr`・`triage-issue`（GitHub 投稿を伴う）、`init` の対話、Codex での動作、Windows 以外での動作（インタープリタ明示のため実行ビット非依存） |
| `lightweight-router` | Claude Code の新セッションでターン終了のローカル判定係問い合わせ、記録・状態ファイル出力、ガード集計コマンド応答、応答言語ガードと同時差し戻し時に両理由が 1 回で届くことを確認。画面確認（Paseo）: `lr-status` ピル表示、スキル実行ターンで文のみの推奨コマンドが 1 回差し戻されてブロックで書き直され `/lr-guard` に集計されることを確認 | `core/`（判定、判定係契約、ローカル判定係、設定値、状態ファイル）、拡張モジュール（停止〜記録の結合テスト）、状態ファイル片付け | `guardOptions` の実設定ファイル動作、判定係 `haiku` 経路の実セッション動作、ローカル判定係の確率下限（既定 0.8）の妥当性、ルーティング判定精度 |
| `lore-workflow` | 実 Lore 作業コピーでコミット言語読み取り・状態表示（読み取りのみ）・Verse 検査（ランチャー → `code-style`）を確認。Claude Code の新セッションでスキル 6 読み込みとセッション開始フックによるコンテキスト追加を確認 | パックのテスト | `commit`・`sync`・`push`・`export-git` の実 Lore 実行、`init` の対話、Codex での動作 |
| `mcp-status` | 画面確認（Paseo）: ピルへのセッション MCP サーバー一覧・接続可否表示と再読み込みボタンによる再接続を確認 | 接続確認（stdio / HTTP / SSE の模擬サーバー）、Claude Code と Codex の設定からの一覧生成（TOML 部分パーサー含む） | Paseo 上の Codex エージェントでの一覧（画面確認は Claude エージェントで実施） |
| `mcp-supervisor` | Claude Code の新セッションで `restart-server` → ランチャー経由の監視役による自セッション特定 → 再起動でのサーバープロセス入れ替えを確認 | 直結と監視役越しで応答がバイト単位で一致すること | Codex でのセッション特定 |
| `peer` | Claude Code セッションから一時 Git プロジェクトで相手（Codex / Claude Code）× 読み取り / 書き込みの 4 通り（読み取りは変更なし、書き込みは依頼範囲の修正と範囲外ファイルの報告）、中断依頼の次回クローズ、読み取り依頼で意図的に書き込みを頼んだ際に Codex が `--sandbox read-only` で拒否することを確認 | 相手選択、設定読み書きと雛形、起動・記録・無出力停止・最終応答抽出（模擬相手）、作業差分要約（実 Git）、作業依頼間リース、依頼元ハーネス別上書き、振り分け JSON 読み書き（不正変更の拒否）、`peer-settings` サーバー側の読み書き | 読み取り依頼の Claude Code が書き込みを試みた際に起動引数で止まるか（意図的に頼んでも計画モード指示でツール呼び出し前に断ったため権限層未到達）、Codex セッションから Claude Code を相手にする経路、相手内で ADF フックが動くか、`peer-settings` の画面表示・操作 |
| `peer-message-view` | Claude Code での拡張モジュール読み込みと検証まで。画面確認（Paseo）: メッセージ送信行の宛先・本文冒頭・配達結果表示を確認 | 要約ロジック、拡張モジュール | Claude Code 画面での行表示 |
| `question-assist` | Claude Code での拡張モジュール読み込みと検証まで。画面確認（Paseo）: 質問待機中ピル、前置き・参照 `.ai-work` 項目表示、`haiku` 解説生成と Q&A ログ保存、回答済み質問行の描き直しとチャット再オープン後の維持を確認 | 質問検査、参照抽出、Q&A ログ読み書き、回答解析（2 種の前置き、複数選択、自由入力、メモ、不正形式）、解説モデル設定読み書き（不正時は `haiku`）、拡張モジュール | Claude Code 画面でのペイン表示、Paseo 設定タブの表示・操作、`haiku` 以外での実解説、実セッションでの質問差し戻し、質問検査と質問言語ガードの適用順、解説プロンプト（`explain-prompt.ts`）と表示整形（`text-layout.ts`）のテスト（未作成） |
| `service-status` | Paseo の `provider-status` 読み込み・稼働と VS Code の `claude-status-monitor` 導入まで。実際の `status.claude.com`、`status.openai.com`、`www.githubstatus.com`、`status.cloud.google.com` を `core/` で取得できることを確認。画面確認: Paseo サイドバーと VS Code ステータスバーで同じ状態が表示されることを確認 | `core/`、VS Code 拡張の回帰チェック（状態集約、過負荷規則、設定フック追加・削除、受信経路） | 実際の過負荷検出 |
| `session-coordination` | Claude Code の新セッションで他セッションが git index リース保持中に `git add` が拒否されること、編集後の最終編集時刻記録、`status` の保持者表示、UE ビルド中のビルド・エンジンリース保持と返却、Paseo 上の Claude Code で UE エディタ操作セッションを `/clear` した際のリース返却（`events.log` に `retire`）と次セッションの即時操作を確認。画面確認（Paseo）: `session-leases` 一覧の表示・更新 | 複数セッションの CLI シナリオ（リース、8 セッション同時取得、シェルフック、素の `git commit` 後返却、エディタフック、エンジン窓、セッション終了返却、一覧・手動解放）、Windows PID 生死判定、エンジン窓拡張モジュール | Plugin Settings > Session Leases からの解放、Codex フック（会話クリア・新規会話時の発火含む）、Codex シェル経由スクリプトへのセッション識別子受け渡し、エディタフック・通常セッション終了フック・素の `git commit` 後フックの実セッション発火、2 セッション以上でのエンジン窓通し、staging〜commit のリース受け渡し、実 UE ビルド同士の待ち合わせ |
| `unreal-plugin-release` | ランチャー経由でのプラグインビルド成功（import 表検査含む）とエンジンリース保持・返却。Claude Code の新セッションでスキル 8 読み込みと `build`・`upload` の初期手順を確認 | パックのテスト（設定・トークン配置、伏せ字表示、エンジンリース含む） | zip 化、サインイン・アップロード、`release` 修正ループ、`bump-version`、`setup` / `init` 対話、複数エンジン版ビルド、Codex での動作 |
| `unreal-toolbox` | 一時プロジェクトでのランチャー経由ビルド成功と AutomationTest 実行。Claude Code の新セッションでスキル 8・役割 4 読み込み、両ハーネスでルール 3 本の読み込み、実プラグインプロジェクトで Paseo / VS Code 画面からエージェントのビルドを停止するとエージェント側にも中止として伝わることを確認（画面からのビルドは §7.4） | 別セッションのビルド待ち合わせと結果引き継ぎ、ビルド停止（実プロセス起動）、ビルド状態読み取り | 役割 `builder` によるビルド完走、エディタ起動元ゲート（確認不可時の中止経路のみ確認）、プロジェクトファイル再生成、Codex での動作、実作業でのルール遵守、Codex 向けルール 2 本の新セッション読み込み |
| `video-edit` | Claude Code の新セッションで `status` 読み込みと、役割 `build-agent` がランチャー経由でスクリプトを実行すること（存在しないプロジェクトを渡してエラー終了まで）を確認 | なし（パックにテストなし） | 動画生成そのもの、Codex での動作 |
| `workflow` | 一時プロジェクトの Claude Code 新セッションで `init` → `status` → `quick-fix`（文書作成・実装・検証・テスト・完了報告）、外部作業者起動を確認。Codex 新セッションでスキル表示と `status` の Codex 記法案内を確認。`promote-memory` は手順どおり 1 回手動実行 | パックのテスト（台帳、作業順、認識同期、移譲、メモリ一覧、題名判定）、Claude Code 向けフック 2 スクリプト、Paseo の `work-item-title` | `discuss-draft`〜`make-report` の通し、Paseo 上での `work-item-title` による名前変更、役割 3 本の実セッション起動、認識同期、`decide`・`draft-spec`・`plan-work-order`、フック 2 本の実セッション発火、UE プロジェクト動作、Codex での `promote-memory` 表示 |
| `debugging` | Claude Code の新セッションで、スキル名を指定しない依頼からの呼び出し、原因の質問ではコードを変えないこと、テスト側の誤りの判定と修正を小さな題材で確認。Codex への導入を確認 | 正本の検査と生成 | Codex・Antigravity のセッションでの使用、UE の参照文書を使った調査、workflow のラウンドからの呼び出し |

### 7.3 ハーネス固有の層

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| `subagent-monitor` | Claude Code での読み込みと検証まで | 拡張モジュール | 帯とペインの表示 |
| `work-status-band` | Claude Code での読み込みと検証まで | 拡張モジュール | 帯の表示、ビルド終了トースト、利用量取得 |
| `harnesses/claude/core/service-status` | 記録なし | VS Code 拡張の回帰チェックでサンドボックス設定ファイルへの追加・削除を確認 | 実設定ファイルへの登録 |
| overlay | Claude Code が生成プラグインのスキル・役割を認識すること、別コンテキストでの役割実行指定（`code-style` の `review`）を確認 | デプロイのテスト | 設定画面から設定項目を変更したときの動作（記録なし） |
| Codex 向けの生成 | 隔離設定フォルダでスキルが `<pack>:<skill>` として読まれ役割が一覧表示されること、実環境新セッションで `workflow` スキルが見えること、親がサンドボックスなしだと読み取り専用役割が強制されないことを確認 | デプロイのテスト | Paseo 上の Codex エージェントでのフック発火（Codex をアプリサーバー起動し模擬モデル提供元に向けた発火は実測済み） |

§4.2 の拡張は対象パックの行（§7.2）に含めています。

### 7.4 開発環境の層

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| Paseo プラグイン（15 個すべて） | 生成物からの読み込みと `running` 状態、型チェック、4 個（`features-panel`、`question-assist`、`unreal-tasks`、`workspace-bootstrap`）の変更 → 型チェック → 再読み込み経路を確認。画面確認: 13 個（`session-leases` と `peer-settings` を除く）が設定一覧でエラーなく有効で主な表示・操作が動作（各パック行および下表参照）、`claude-status`・`usage-status` サイドバー行、`new-chat-defaults` 既定値、`features-panel` の Features / Q&A パネル、`multi-root` の Folders パネル、`workspace-bootstrap` のプロジェクト追加、スマートフォンでのサイドバー行・ピル表示を確認 | デプロイのテスト（取り込み、型チェック、読み込み、削除） | Plugin Settings > Session Leases からの解放、`peer-settings` 画面、`question-assist` 設定タブ、スマートフォンでの `command-buttons` 小窓 |
| `workflow-routing` と `command-buttons` の工程切替 | なし | 設定解釈・記法変換・切替/新規チャット判定（`routing.ts`）、入力欄・コマンドの実行ボタン押下判定、`command-buttons` 設定検査・読み書き、生成物の型チェック | 実 Paseo での動作全般（入力欄切替・表示、新規チャットボタン、コマンドの実行ボタン押下での切替・新規チャット、設定ファイル監視反映、旧ホスト設定引き継ぎ、切替モデルが Claude の `/clear` 後も残るか） |
| `auto-resume-status` | 実行役動作（§7.2 の `auto-resume`）。画面確認: 時計ボタンと予約画面、`/schedule`、予約ピルと個別取消、作業中予約の扱い（ターン終了待ち / 割り込み）、分割画面での宛先、利用上限リセット時刻選択、スマートフォンでの時計画面を確認 | － | 失敗後の再開待ちピル・取消ボタン・通知 |
| `unreal-tasks` | ランチャー経由でのビルド停止スクリプト応答。画面確認: メニューからのビルド開始、ワークスペース行バッジの進捗表示と完了通知、別 worktree・一時環境との同時実行および結果・停止・詳細・ログ末尾表示、エージェントビルドの `--notify` 条件付き通知、VS Code 開始ビルドの Paseo からの停止（および逆）を確認 | 記録の `notify` 書き込み（`--notify` 有無、相乗り引き上げ、取消）と通知判定（`unreal-toolbox` のテスト） | － |
| VS Code 拡張（8 本すべて） | 生成物からのパッケージ化・指定プロファイルへの導入・バージョン一覧表示を確認。画面確認: ウィンドウ再読み込み後に 8 本すべてエラーなく起動し、利用量・稼働状況・ロゴ表示、リフレクションマクロの色分け、保存時コードスタイル指摘、HTML 統合ブラウザ、ビルドボタン・進捗・停止、`tasks.json` ビルド、複数 UE プロジェクト選択、Features パネルの動作を確認 | 生成後配置に対する回帰チェック（`environments/vscode/tests/`）のうち認証・実プロジェクト不要な 5 本（対象内訳は記録なし） | `ai-usage-status` の共有キャッシュ読み書き（認証情報を読むため未実行） |
| プロファイルの配備 | 設定とキーバインドのキー単位・規則単位での配備、再実行時の差分なしを確認 | デプロイのテスト | － |
| `vscode-toolbox`（`setup-vscode`） | 両ハーネスへの導入を確認 | なし（パックにテストなし。生成プロジェクトファイル検査は実プロジェクトが必要で実行記録なし） | 新セッションでのスキル実行 |

### 7.5 デプロイと、横断の仕組み

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| 適用・再実行・取り外し・ロールバック | 隔離設定フォルダで適用 → 再実行差分なし → 1 パック削除時の該当要素のみ削除 → ロールバック → 全削除、および実環境への適用を確認 | デプロイのテスト | 2 つのデプロイを同時実行した場合の動作（排他制御なし） |
| ルールの管理ブロック | 両ハーネスの新セッションがルール 4 本の内容を回答でき、スキル・役割名が各ハーネスの呼び名になっていることを確認 | デプロイのテスト（ハーネス拡張ルールがそのハーネスのみに出力され、パック削除で消えること） | 実作業でルールが遵守されるか |
| 利用者の知識の管理ブロック | 両ハーネスの新セッションがルールと教訓索引を読んでいることを確認（Codex に索引本文を写していた時点） | デプロイのテスト（Claude Code は読み込み行、Codex / Copilot CLI は索引参照 1 行、Codex 指示ファイルサイズ通知） | Codex / Copilot CLI の新セッションが参照 1 行に従って作業前に索引を読むか |
| ランチャー | 各パックの実測がランチャー経由で動作 | デプロイのテスト | Windows 以外の OS |
| Claude Code が共有スキルフォルダ（`.agents/skills`）を読まないこと | － | － | セッション未確認（実行ファイルの静的確認と公式文書読解のみ）。単体スキルを各ハーネスの配置先へ置く根拠になっています |

### 7.6 Antigravity と Paseo での追加対応

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| Antigravity の権限判断 | Windows の `agy` 1.5.25 を ACP で起動し無害なシェルコマンドを実行。フックなし・出力なし・`ask` では承認要求が届き、`deny` では承認要求なしで拒否されることを確認 | ADF アダプターは拒否時のみ出力し、対象外 MCP サーバー呼び出しでは出力しないこと | 記憶済みの常時許可がある接続、Paseo の MCP 承認画面での挙動 |
| Antigravity のルールと言語ガード | `agy` 1.5.25 の一時プロファイルで、グローバル `AGENTS.md` にのみ置いた識別子をモデルが回答すること、実セッション記録でスラッシュコマンドに英語メタデータが付くことを確認 | 記録・フック入力から利用者の文のみを判定対象とし、コマンドのみなら既定の日本語にすること | 修正後の言語ガードによる実セッションでの差し戻し |
| Codex・Antigravity のネイティブフック（ターン終了ガード、書き込み時規約強制、Antigravity 質問検査、サブエージェント報告言語依頼） | Codex 0.174.0 の非対話セッション（フック信頼承認後、一時プロジェクト）で、規約対象ファイルへの初回書き込み拒否と記録、書き込み後の指摘、宣言終わり応答の差し戻し（判定係 `local` で状態ファイル `guard` に `declare` 記録）と書き直し応答の通過、利用者言語の記録を確認 | 配布実行ファイルを Node で動かし各ハーネス入力形式を与えるテスト（`tests/deploy/test_native_hooks.py`）、Antigravity アダプターの質問変換・コンテキスト預かり受け渡し、報告言語依頼フック | Codex のサブエージェント開始フックと報告注記（`wait_agent` 後）、コマンドのみ発言の注記、圧縮後のやり直し、Paseo 上の Codex での発火、実 Antigravity セッションでの発火、Antigravity `PreInvocation` の `injectSteps` がモデルに届くこと（文書記述のみ確認） |
| Paseo の Codex・Antigravity 対応 | － | Antigravity 配布の新規パック・単体スキル検出、両ハーネスの workflow コマンドと題名、Codex 質問回答整形、Antigravity の MCP 設定と使用量・再開判定、LR ガード実行ファイル生成 | 両ハーネスでの §6.6 画面操作および自動再開の一連動作 |

### 7.7 Muse での追加対応

| 機能 | 実測で確認したこと | 自動テストのみで確認したこと | 未確認のこと |
|---|---|---|---|
| Muse ハーネス・パネルの配備 | Linux VM で `authoring` パックとパネルを配備し、生成スキル 7 本がスキル検索で見つかること、ランチャー経由で `authoring` スクリプトが動作することを確認 | デプロイのテスト（生成、初期選択に Muse を含めないこと、パネル依存検証、スキル名衝突と `skill.yaml` 上書き防止、フックの `note`、隔離環境での適用・取り外し） | Muse アプリでの実読み込みとスキル実行（Windows では隔離環境で配備・取り外し・ランチャー実行を確認済み） |

## 8. ADF に入れていないもの

### 8.1 対象外と決めたもの

| 種類 | 理由 | 代わりの置き場所 |
|---|---|---|
| 個人の業務に結び付くパック（業務時間記録など） | 業務固有の名称を含み公開に適さないため | 利用者の個人環境 |
| コードスタイルの Profile のうち機械判定と対にならないもの（アセット、UEFN、TypeScript）、Verse の Profile、Profile 持ち主の `INIT.md` | 機械判定と結び付かないものは同梱しなくても公開物の検査と整合が保てます。Verse の Profile は Epic の「Verse Code Style Guide」に基づく規則が多く再配布条件を確認できないため除外しています。`INIT.md` は個人用 Copyright 手順を含みます。機械判定と対になる 5 つ（`common`、`cpp`、`unreal-cpp`、`unreal-build-rules`、`python`）は個人・プロジェクト固有語を除いて `adf/*` として `code-style` に同梱しています（読み取り専用、自動選択なし） | 利用者が指定する場所（既定は `~/.adf/code-style/profiles`、変更は `~/.adf/config/code-style.json` の `profilesRoot`） |
| 別製品のリポジトリが正本のもの（エディタ操作 MCP 連携プラグイン、その結果を描画する拡張モジュール、その手引き） | 正本を二重管理しないため（各製品が自身の展開手順を持ちます） | 各製品のリポジトリ（ADF 側は未導入でも成立する任意依存として記述します） |
| 利用者の知識とメモリ | 個人固有の情報のため | 知識は `~/.adf/knowledge/`（[deploy.md §4.3.1](deploy.md#431-利用者の知識knowledge-ブロック)）。メモリは各ハーネス既定の場所のまま、`workflow` の `promote-memory` で承認済みのものだけ昇格させます |
| 認証情報とトークン | 機密情報のため | `~/.adf/secrets/`（設定とは別ファイルに保存） |
| 利用者個人の決まりごと（応答言語、コミット規約、権限運用、承認コマンドの避け方など） | 個人の好み・運用でありパック共通のルールではないため | 指示ファイルの管理ブロック外、または全ハーネス共有なら `~/.adf/knowledge/rules.md` |
| 出典とライセンスを確認できない単体スキル | 公開リポジトリに含められないため | － |
| 再配布条件を確認できない資産（他ツール配布スキル、開発環境同梱スキル、エディタテーマ写し、他社ロゴ、会話記録抜粋を含む評価データ） | 再配布不可または条件不明のため | ロゴフォントのみ利用者が `~/.adf/assets/` に配置すれば VS Code 拡張が `local:` で取り込みます |
| 共有メモリの保存基盤（全エージェントが読み書きする共有ファイル、MCP メモリサーバー） | 同時更新や誤った知見の拡散を防げず、常駐仕組みも増えるため | 昇格経路のみ提供（`promote-memory`） |
| 特定ハーネスから別の特定ハーネス CLI へ任意作業を渡すスキル | ハーネスの組み合わせ数だけスキルが増えるため | `peer` の `ask`（読み取り）と `delegate`（書き込み）。相手は利用者設定で決め、レビュー第二意見や workflow 移譲も同じ設定を共有します。Paseo 上で継続対話したい場合は Paseo のスキルが適しています |
| Claude Code のステータスライン・利用量集計スクリプト、ターン停止・権限要求時の OS 通知スクリプト | 現在使用していないため | 利用量は VS Code 拡張 `ai-usage-status` と `work-status-band`、通知は開発環境（Paseo）が担います |

### 8.2 保留しているもの

| 種類 | 現在の状態 | 再開の条件 |
|---|---|---|
| ルーティング判定のローカル化（`lightweight-router`） | Claude Code 拡張モジュール内にあり、既定は記録と表示のみ。判定係を `local` にしてもローカル判定されるのはターン終了ガードだけです | 判定をローカル判定係へ移し、実際の精度を測定すること |
| ローカル判定係の確率下限の見直し | 既定 0.8 のまま（設定 `guardOptions` で変更可能） | 正解ラベル付きデータセットを用意できること |
| 残っている二重実装（タスク起動、Features 表示用導出、コマンド絞り込み、利用量取得手順） | Paseo と VS Code、または VS Code と拡張モジュールが別々に実装を持っています | 構成方針は確定済みで公開後に実装予定です（タスク起動は UE 知識をパックスクリプトへ移行、Features はパーサー判定を出力へ移し `workflow` の `core/` へ切り出し、コマンド絞り込みは据え置きで §8.3 へ移動、利用量は新パック `usage` の `core/` にキャッシュ形式・評価を移し Paseo も取り込み） |
| エディタ起動元確認ゲートの一本化（`unreal-toolbox`） | スキル `build` と役割 `builder` で未保存アセット時の挙動が異なります（確認 / 中止） | 公開後に実装予定。手順を `references/editor-gate.md` に集約し、実エディタで検証すること |

### 8.3 相手側の制約で進められないもの

| 種類 | 制約 | 現在の対処 |
|---|---|---|
| ガード処理を Paseo 側へ置くこと | Paseo プラグインはツール実行前後・プロンプト送信・ターン終了へ同期的に介入できません | ガードはハーネスのフックと拡張モジュールに配置し、Paseo は表示のみ担います |
| Codex セッションの一時エラーからの自動再開 | Codex に失敗時フックがなく、Paseo に届く失敗も種別のない自由文のみです（利用上限は使用量から判定できるため再開可能） | 一時エラーの自動再開は Codex 対象外としています（§6.2） |
| `provider-status`、`work-item-title` | 利用量報告の読み取りとエージェント名変更が公開プラグイン API にありません | プラグインがデーモンへ独自クライアントで接続しています。公開 API が提供されたら置き換えます（`mcp-status` の再読み込みは公開 API へ置換済み） |
| `multi-root` | フォルダ選択ダイアログが公開プラグイン API にありません | デスクトップアプリ上の非公開入口を使用しています。公開 API が提供されたら置き換えます |
| `multi-root` の右クリックメニュー | プラグイン UI にメニュー部品がなく、「エクスプローラーで表示」「既定アプリで開く」「エディタで開く」や Files の作成・改名・複製・削除のデーモン呼び出し、Files の訳語も公開されていません | メニューは自前描画し、表示・既定アプリ・エディタはデスクトップアプリの非公開入口（`paseoDesktop.editor`）と保存キー（`@paseo:preferred-editor:...`）を参照しています（Paseo 更新で変わったら追従。別 PC デーモン時は失敗通知）。ファイル操作はデーモン側で同等仕様を再実装し、訳語は日英を同梱しています。公開 API が提供されたら置き換えます |
| `multi-root` の「チャットに追加」と添付検索 | プラグインからファイルそのものを添付する API がなく、添付検索にもワークスペース情報が渡りません | 「Folders」添付種別（ルートからの相対パスと本文）としてアクティブなエージェント入力欄に追加します（作成中チャットでは非表示）。検索は Folders パネルを開いている全ワークスペースルートから `.git` と `node_modules` を除き最大 50 件返します（1.5 秒または 5 万項目で打ち切り）。本体 API 対応時に置き換えます |
| ファイルタブを開く処理（`multi-root`、`features-panel`） | ファイルを開く専用 API がなく、`paseo/file` パネルのパラメータ（`path`、`lineStart`、`lineEnd`）は SDK 型定義に載っていません | アプリ実装から確認したパラメータで開いています（共有コード `file-tab`）。1 行指定では選択にならずカーソル配置のみのため、`features-panel` の 1 行項目は選択されません。本体対応時に置き換えます |
| Explorer の既定タブ（`workspace-bootstrap`、`multi-root`、`features-panel`） | 既定タブ（Files / Changes）が本体直書きで、既定タブ指定やタブを閉じる API、ワークスペース開封検知手段がありません | `workspace-bootstrap` 作成ワークスペースにのみ Folders と Q&A を追加で開きます（計 4 タブ、Folders 前面）。既存ワークスペースは変更しません。本体への要望が通れば置き換えます |
| `features-panel` の次の手ボタン | 新規エージェント下書きタブ（`paseo/draft`）を開く API や下書き入力欄への外部操作 API がありません | ボタン押下でプロンプトなしのエージェントを作成してタブを開き、入力欄にコマンドをセットします（送信は人が Enter）。設定は同ワークスペースの直近エージェントに合わせ、なければ Claude 既定（Auto・High）を使用します。押下時点でエージェントが作られるため送信せず閉じると空エージェントが残ります（横の小ボタンでコピー可）。下書き API が提供されたら置き換えます |
| Codex の質問ツール | 停止フックでは質問ツールの利用可否が判別できません | セッションで使える質問ツールを優先し、使えない場合は本文で質問します（§6.1） |
| 拡張モジュールからのファイル削除 | 拡張モジュールが利用できるファイル操作に削除がありません | 古い状態ファイルの片付けはパックスクリプトをランチャー経由で実行します（[conventions.md §8.5](conventions.md#85-状態の持ち主)） |

### 8.4 入れていないが、理由の記録が無いもの

次の項目は ADF に含まれていません。入れないと決めた記録も、今後追加する予定の記録も見つかっていません（記録なし）。

- 拡張モジュールとフックの書き方をまとめたハーネス固有の技術文書

## 9. この文書の保ち方

- パック・プラグイン・拡張を追加または削除した際は、§2〜§5 の表をあわせて更新してください。Claude Code と Codex の列は `generate` の結果（プラグイン一覧と除外フック名）と突き合わせます。
- ハーネス側に仕組みがない機能を追加した場合は、§6.2 に「共通化していない理由」と「再開の条件」を追記してください。
- §7 では、実際に動作確認したことだけを「実測」に移してください。自動テストが通っただけのものは実測欄に書かないでください。
- ハーネスや開発環境のバージョンを上げた際は、§6 と §8.3 に記載した制約が引き続き成り立つか見直してください。
