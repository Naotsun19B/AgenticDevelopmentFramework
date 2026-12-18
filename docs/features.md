# 機能対応表

ADF が持つ機能を、置き場所の層ごとに並べ、どのハーネス（Claude Code、Codex、Antigravity、Muse）と開発環境（Paseo、VS Code、Muse）で使えるかをまとめる。Antigravity の配布と Paseo での対応範囲は §6.5〜§6.6、3 つのハーネスで何が動くかの早見表は §6.7、Muse の対応範囲と制約は §6.8、検証結果は §7.6〜§7.7 に記載する。
書き方の決まりは `conventions.md`、導入のしかたは `deploy.md`、個々のパックの詳しい説明は各パックの `README.md` にある。

## 1. 読み方

### 1.1 仕組みの語

| 語 | 意味 | 規約 |
|---|---|---|
| スキル | エージェントが手順として読む `SKILL.md` | `conventions.md` §3 |
| 役割 | サブエージェントの定義 | §4 |
| フック | ハーネスが決まった時点で実行するスクリプト。中立の形で定義し、ハーネスごとの定義は生成される | §5 |
| ルール | スキルを呼ばなくても、どのセッションも最初から読む指示 | §2.4 |
| `core/` | 表示側（拡張モジュール、Paseo プラグイン、VS Code 拡張）が複製して使う、ハーネスにも開発環境にも触れないモジュール | §2.5 |
| 拡張モジュール | Claude Code がエンジンの中で読み込む TypeScript のモジュール。ツール呼び出しやターンの終了を横取りでき、画面に帯・ペイン・行を描ける。正本は `harnesses/claude/extensions/<pack>/` | §3.3 |
| Paseo プラグイン | Paseo のデーモンと画面で動くプラグイン | §8.1 |
| VS Code 拡張 | VS Code の拡張 | §8.2 |

### 1.2 表の記号

| 記号 | 意味 |
|---|---|
| ○ | その対象向けに生成され、使える |
| △ | 一部だけ使える（何が欠けるかを同じ欄に書く） |
| － | その対象には無い |

- 「Claude Code」「Codex」の列は、そのハーネス向けのプラグインに何が入るかを表す。スキル・役割・フック・ルールは、ハーネスのセッションの中で動くので、単体の CLI でも、Paseo の上のエージェントでも、VS Code の中のセッションでも同じものが使われる。
- 「Paseo」「VS Code」の列は、その開発環境に、表示や操作を受け持つプラグイン・拡張があるかを表す。
- 何がどのハーネス向けに生成されるかは、`python deploy/adf_deploy.py generate --output <フォルダ>` の結果で確かめられる。ハーネスに対応するものが無くて外したフックと、落とした役割の属性は、実行結果に名前が出る。

いまの正本からは、Claude Code 向けに 22 個、Codex 向けに 16 個のプラグインが生成される。

## 2. 共通パック（`plugins/`）

### 2.1 対応表

| パック | 何をするか | 仕組み | Claude Code | Codex | Paseo | VS Code |
|---|---|---|---|---|---|---|
| `agent-guards` | エージェントの既知の失敗をその場で止める（推測したパスへの待機、応答と質問の言語、圧縮の直後の言語の再掲、委譲の報告に引きずられた言語の変化） | フック 8（うち 3 は Codex・Antigravity だけ）、`core/`（言語の判定）、拡張モジュール（言語ロック） | ○ | △ フック 7。質問の言語のガードは無い。言語ロックはフックで行う（背景のサブエージェントの完了の通知には注記を足せない。§6.2） | － | － |
| `authoring` | 著者が伝えたいこと（主張・熱量・確信度・公開範囲）を Author Intent として記録し、それを仕様として記事を構成・執筆・推敲する。4 観点の独立レビューで意図が薄まっていないかを確かめ、外部のレビューは著者が記事ごとに許可したときだけ `peer` の用途 `opinion-writing`（設定に無い値は `opinion` を継ぐ）で行う | スキル 7、役割 4、スクリプト | ○ | ○ | － | － |
| `auto-resume` | API の一時的なエラーで止まったターンを少し待ってから、利用上限で止まったターンを上限のリセット後に再開する。チャットの予約投稿 | フック 1（失敗の報告）、`core/`（再開の判断・予約投稿・進行役）、ハーネスの層の提供者プロファイル、Paseo プラグイン（実行役） | △ 失敗の報告を書くだけ。再開は、実行役のある開発環境の上でだけ起きる | － プラグインにならない | ○ `auto-resume-status`（実行役、ピル、通知） | － |
| `code-review` | 設計書とコードの多観点レビュー。第二意見を、反証役の役割か外部のレビュアー（`peer` の用途 `opinion-code-review`。設定に無い値は `opinion` を継ぐ）から選ぶ | スキル 3、役割 2、スクリプト | ○ | ○ | － | － |
| `code-style` | コードスタイルの Profile をプロジェクトへ展開し、実装・監査・修正・更新提案を同じ規約で行う | スキル 4、役割 3、ルール 1、スクリプト（機械判定、Codex・Antigravity の書き込み時の強制）、`core/`（規約のファイルとパッチの読み取り、指摘の整形）、フック 3（Codex・Antigravity）、機械判定と対になる Profile 5（読み取り専用の参照）、拡張モジュール（書き込み時の強制） | ○ | ○ 書き込み時の強制はフックで行う（§6.2） | － | ○ `code-style-diagnostics` |
| `command-buttons` | 次の手を示す書式（`【次の推奨コマンド】`）を決め、その書式で勧められたコマンドを、押せるボタンにする | ルール 1、`core/`（書式とコマンドの行の読み取り、書式の崩れの判定）、拡張モジュール、Paseo プラグイン | ○ | △ ルールだけ | ○ `command-buttons`（Codex・Antigravity は §6.6） | － |
| `dotdir-autosync` | Git で管理している設定フォルダを、ターンの終了時に自動でコミット・push する。秘密情報と実行時の出力はコミットの前に外す | フック 1、スクリプト | ○ | ○ | － | － |
| `git-workflow` | staged の内容だけのコミット、リポジトリの初期化、GitHub の issue と PR の操作 | スキル 5、役割 1、スクリプト | ○ | ○ | － | － |
| `github-actions` | GitHub Actions のワークフローを検出し、手動実行と履歴・進捗・ログの取得を行う | `core/` だけ | － | － | ○ `github-actions` | － |
| `media-player` | 動画・音声のプレビュー、読み込み条件と再生速度 | `core/` だけ | － | － | ○ `media-player` | － |
| `todo` | TODO、添付、タグ、期日と通知状態の管理 | `core/` だけ | － | － | ○ `todo-panel`、`plugin-settings` | － |
| `lightweight-router` | ターン終了ガード（質問や宣言で終わってセッションが止まるのを差し戻す）、次の手の書式の検査（崩れたブロックや文だけの勧めを差し戻す）と、ルーティング判定（記録と表示だけ） | `core/`（判定、判定係との契約、設定、状態ファイル）、スクリプト（片付け、Codex・Antigravity の停止フック）、フック 1（Codex・Antigravity）、拡張モジュール | ○ | △ 停止フックのターン終了ガードと次の手の書式の検査。ルーティング判定は無い（§6.2） | ○ `lr-status`（表示だけ。Codex・Antigravity は §6.6） | － |
| `lore-workflow` | UEFN の Lore の作業フロー（除外設定、コミット、状態、sync / push、Git への書き出し）と、Verse のスタイル検査 | スキル 6、役割 1、フック 1、スクリプト | ○ | ○ | － | － |
| `mcp-status` | MCP サーバーへの接続の確認（initialize の送信、HTTP / SSE の確認）。確認する対象は、ハーネスの層のモジュールが各ハーネスの設定から読む（§4.4） | `core/` だけ | － プラグインにならない | － プラグインにならない | ○ `mcp-status` | － |
| `mcp-supervisor` | stdio の MCP サーバーを無加工で中継し、セッションの中から再起動できるようにする（開発環境専用） | スキル 1、スクリプト | ○ | ○ | － | － |
| `peer` | 別のエージェント（または任意の CLI）を別プロセスで起動し、第二意見（読み取り専用）や作業（プロジェクトの中への書き込み）を頼む。相手と用途ごとの既定は利用者の設定で決め、依頼元のハーネスごとに相手と同じハーネスの許可を上書きできる。`code-review` の第二意見と `workflow` の移譲もこれを使う | スキル 3、スクリプト | ○ | ○ | ○ `plugin-settings`（Plugin Settings の Peer Routing・Delegation・Workflow の移譲。正本は利用者の設定） | － |
| `peer-message-view` | セッション間メッセージの送信の行を、宛先・本文・配達の結果として描き直す | `core/`（要約）、拡張モジュール、Paseo プラグイン | ○ | － プラグインにならない | ○ `peer-message-view`（Claude のエージェントだけ） | － |
| `question-assist` | エージェントの質問を検査し、質問の背景を示すペインを出し、質問と回答を記録する | `core/`（検査、参照の抽出、解説のプロンプト、Q&A ログ、回答の読み取り）、スクリプト（Antigravity の質問の検査）、フック 1（Antigravity だけ）、拡張モジュール、Paseo プラグイン | ○ | － プラグインにならない | ○ `question-assist`（解説のモデルの設定のタブを含む）、`features-panel` の Q&A | ○ `ai-work-features-panel` が Q&A ログを読む |
| `service-status` | モデル提供元の障害状況（公式のステータスページと、手元で観測した過負荷）を監視する。確認先と、どの部分が関係するかは提供元ごとの定義（`core/providers/`。いまは Claude と Codex）に書く | `core/` だけ | － プラグインにならない（過負荷の検出は、VS Code 拡張が Claude Code の設定へフックを登録し、表示側が受け取る。Paseo は登録を読むだけ。§4.4） | － | ○ `provider-status` | ○ `claude-status-monitor`（Claude の定義だけを使う） |
| `session-coordination` | 同じリポジトリを複数のセッションが触るときの協調（ビルド・git index・エディタのリース、エンジン窓） | スキル 3、フック 5、スクリプト、拡張モジュール（エンジン窓の通知への応答） | ○ | △ スキルとフック。エンジン窓の通知への応答と、保持者の宛先名の表示は無い | ○ `plugin-settings`（Plugin Settings の Session Leases: リースの一覧と、人による解放） | － |
| `unreal-plugin-release` | UE プラグインの複数エンジン版でのビルド、zip 化、アップロード、版の更新 | スキル 8、スクリプト | ○ | ○ | － | － |
| `unreal-toolbox` | UE の開発支援（ビルド、AutomationTest、エンジンソースの調査、API の履歴、Clang 向けの検査、プロジェクトファイルの再生成） | スキル 8、役割 4、ルール 3、Codex 向けのルール 2（§2.3）、スクリプト、`core/`（ビルドの状態の読み取り） | ○ | ○ Codex 向けのルール 2 が足される | ○ `unreal-tasks` | ○ `unreal-build-progress`、`unreal-task-bar` |
| `video-edit` | 台本から公開準備までの動画編集のパイプライン | スキル 9、役割 4、スクリプト | ○ | ○ | － | － |
| `workflow` | 設計 → 実装 → テスト → 完了処理を、プロジェクトの `.agents/workflow/`（旧 `.ai-work/`）の文書で進める。メモリの昇格を含む | スキル 17、役割 3、スクリプト（題名を決める `work_item_title.py` を含む）、参照文書、Claude Code 向けのフック 2（§4.2） | ○ | △ スキルと役割。セッションの題名（Codex 自身の）と、worker の文脈の見張りは無い | ○ `features-panel`、`work-item-title`（どのエージェントでも名前を作業の番号にする）、`workflow-routing`（スキルごとに設定したモデルへ切り替える） | ○ `ai-work-features-panel` |

- 「プラグインにならない」パックは、そのハーネスのエージェントが使えるもの（スキル、役割、フック、ルール、そのハーネス向けの拡張）を 1 つも持たない（`conventions.md` §3.6）。`scripts/` は、プラグインになるかどうかに関わらず、ランチャーから実行できる場所へ導入される。
- スキルが尋ねる質問は、Claude Code と Codex で質問ツールを使う。Codex でツールが使えないときは本文で尋ねる（§6.1）。

### 2.2 フック

| パック | フック | いつ | Claude Code | Codex |
|---|---|---|---|---|
| `agent-guards` | `wait-loop-guard` | シェルコマンドの実行前 | ○ | ○ |
| `agent-guards` | `question-language-guard` | 質問ツールの実行前 | ○ | － 生成されない（質問ツールをフックから見える形で持たない） |
| `agent-guards` | `reply-language-guard` | ターンの終了時 | ○ | ○ |
| `agent-guards` | `reply-language-reminder` | セッションの開始（圧縮の直後だけ働く） | ○ | ○ |
| `agent-guards` | `person-language-record` | プロンプトの送信（利用者の文の言語を覚え、日本語のセッションでコマンドだけの発言なら、応答は日本語でという注記を足す） | － 拡張モジュールの言語ロックが同じことをする | ○ Antigravity にも出る（モデル呼び出しの前のイベントで、利用者の新しい入力ごとに 1 回） |
| `agent-guards` | `subagent-language-request` | サブエージェントの開始（利用者が日本語なら、報告を日本語で書くよう文脈に足す） | － 同上 | ○ |
| `agent-guards` | `subagent-report-note` | サブエージェントの報告を受け取るツールの後（日本語のセッションで、報告が英語なら長い注記、それ以外なら短い注記を足す） | － 同上 | ○ Codex はサブエージェントを待つツール（`wait_agent`）。Antigravity にも出る（結果がフックに渡らないので、いつも短い注記） |
| `code-style` | `rules-before-write` | ファイル編集の前（規約を読む前の最初の書き込みを 1 回拒否し、規約のファイルを示す） | － 拡張モジュールが同じことをする | ○ Antigravity にも出る |
| `code-style` | `check-after-write` | ファイル編集の後（書いた行の指摘を文脈に足す） | － 同上 | ○ Antigravity にも出る |
| `code-style` | `rules-after-compaction` | セッションの開始（圧縮と `/clear` の後に、読んだ規約の記録を消す） | － 同上 | ○ |
| `lightweight-router` | `native-stop-guard` | ターンの終了時（宣言・質問で終わった応答と、崩れた次の手の書式を差し戻す） | － 拡張モジュールが同じことをする | ○ Antigravity にも出る |
| `question-assist` | `native-question-check` | 質問ツールの実行前（足りない質問を 1 回差し戻す） | － 拡張モジュールが同じことをする | － Antigravity だけ（Codex は質問ツールをフックから見える形で持たない） |
| `auto-resume` | `failure-report` | ターンの失敗時 | ○ | － 生成されない（イベントが無い） |
| `dotdir-autosync` | `sync-on-stop` | ターンの終了時 | ○ | ○ |
| `lore-workflow` | `verse-style-check` | セッションの開始 | ○ | ○ |
| `session-coordination` | `shell-guard` | シェルコマンドの実行前 | ○ | ○ |
| `session-coordination` | `editor-lease` | エディタを操作する MCP サーバーのツールの実行前 | ○ | ○ |
| `session-coordination` | `edit-record` | ファイル編集の後 | ○ | ○ |
| `session-coordination` | `index-release` | シェルコマンドの実行後（素の `git commit` で index が空になったとき、git index のリースを返す） | ○ | ○ |
| `session-coordination` | `lease-release` | セッションの終了（会話を消したときを含む） | ○ | △ 登録される。会話を消したとき・新しい会話を始めたときに走るか、入力の形が同じかは未確認 |

- Claude Code では、フックの定義がプラグインに同梱される。
- Codex では、フックは利用者のフック定義（`~/.codex/hooks.json`）へ 1 件ずつ登録される。**利用者が Codex の画面で信頼を承認するまで、そのフックは実行されない**（`deploy.md` §6）。
- Antigravity では、フックは `~/.gemini/config/hooks.json` に ADF の名前付きグループとして、有効（`"enabled": true`）で登録される。Antigravity にはフックの信頼を承認する仕組みが無く、承認は要らない。新しいセッションから効く。フックが失敗しても、Antigravity は記録だけ残して先へ進み、画面にエラーを出さない。

### 2.3 ルール

| パック | ルール | 内容 |
|---|---|---|
| `code-style` | `code-style.md` | ソースを書く前に、プロジェクトの規約のキャッシュを確かめる |
| `unreal-toolbox` | `ue-development.md` | 真実のソースの優先順、生成ディレクトリ、ビルドと再生成が必須になる変更 |
| `unreal-toolbox` | `source-exploration.md` | エンジンのソースの調査を役割へ委譲する基準 |
| `unreal-toolbox` | `msvc-linking.md` | DLL エクスポートの不備によるリンクエラーを防ぐ書き方 |

どちらのハーネスにも出る。Claude Code へは読み込む行として、Codex へは本文として、指示ファイルの管理ブロックへ書かれる（`deploy.md` §4.3）。

1 つのハーネスでだけ要るルールは、そのハーネスの拡張がパックへ足す（`conventions.md` §3.3）。パックをそのハーネスへ導入するときだけ、そのハーネスのブロックに出る。

| パック | ハーネス | ルール（`harnesses/<harness>/extensions/<pack>/rules/`） | 内容 |
|---|---|---|---|
| `unreal-toolbox` | Codex | `ue-build-sandbox.md` | UBT がワークスペースの外へ書き込むので、既定の `workspace-write` のサンドボックスではビルドが失敗する。ビルドと Automation Test のときだけ、サンドボックスを外して起動する |
| `unreal-toolbox` | Codex | `uaip-guides.md` | UAIP（ADF の外の製品）の手引きが導入されていれば、UAIP のツールを使う前にその索引を読む。無ければ無視する |

## 3. 単体スキル（`skills/`）

| スキル | 何をするか | Claude Code | Codex |
|---|---|---|---|
| `systematic-debugging` | バグ・テストの失敗・予期しない挙動に、修正の前に原因を調べる手順で当たる。第三者の成果物で、出典とライセンスは `ORIGIN.md` と `LICENSE.txt` にある | ○ | ○ |

各ハーネスの `skills/<skill>/` へ置かれる（`deploy.md` §4）。単体スキル向けの overlay は、いまは 1 つも無い。

## 4. ハーネス固有の層（`harnesses/`）

### 4.1 Claude Code に結び付くパック（`harnesses/claude/packs/`）

Claude Code の画面に描くだけのパック。Codex 向けには生成されない。

| パック | 何をするか | 仕組み | 描かれる画面 |
|---|---|---|---|
| `subagent-monitor` | 動いているサブエージェントを、入力欄の上の帯とペインに表示する。観測するだけで、モデルの送受信は変えない | 拡張モジュール | 帯は VS Code の Claude Code のパネルだけ。ペインはどの画面でも開ける |
| `work-status-band` | 入力欄の上の 1 行に、UE ビルドの進み具合と結果、利用量を表示する。利用量のキャッシュが古ければ取得する | 拡張モジュール。`unreal-toolbox` の `core/build-status.js` を取り込む | ターミナルとデスクトップ。VS Code のパネルでは動かない（利用量は VS Code 拡張 `ai-usage-status` が出す） |

### 4.2 Claude Code 向けの拡張（`harnesses/claude/extensions/`）

共通パック（またはハーネスに結び付くパック）へ、Claude Code でだけ足される部分。

| 対象のパック | 足されるもの | 仕組み | 取り込む `core/` |
|---|---|---|---|
| `agent-guards` | 言語ロック。委譲の依頼に報告の言語の指定を足し、英語の報告が返ったときに、応答の言語を保つ注記を足す。何も拒否しない | 拡張モジュール、設定項目 3 | `agent-guards` |
| `code-style` | 書き込み時の強制。規約を読む前の最初の書き込みを 1 回拒否して規約のファイルを示し、書き込みのあとに、書いた行の指摘を返す | 拡張モジュール（ツール呼び出しの横取り）、設定項目 3 | なし |
| `command-buttons` | コマンドのボタンの描画と実行、帯が持つ勧めの保持と消去 | 拡張モジュール（描画） | `command-buttons` |
| `lightweight-router` | ターン終了の差し戻し、次の手の書式の差し戻し、判定係への送信、ルーティング判定、記録、コマンド | 拡張モジュール（ターンの終了の横取り） | `lightweight-router` |
| `peer-message-view` | メッセージ送信の行の描き直し | 拡張モジュール（描画） | `peer-message-view` |
| `question-assist` | 質問の検査（足りなければ 1 回差し戻す）、文脈のペイン、Q&A ログの書き込み、コマンド | 拡張モジュール（質問ツールの横取り、描画）、設定項目 5 | `question-assist` |
| `session-coordination` | ほかのセッションから届いたエンジン窓の通知を窓の記録と照合し、答えてよいという注記を足す | 拡張モジュール | なし |
| `subagent-monitor` | §4.1 の本体 | 拡張モジュール（描画） | なし |
| `work-status-band` | §4.1 の本体 | 拡張モジュール（描画）、設定項目 5 | `unreal-toolbox`（`build-status.js`） |
| `workflow` | セッションの題名（作業の番号を Claude Code のセッション名にする。題名はパックの `work_item_title.py` が決める。Paseo のエージェント名は変えない）と、worker の文脈の見張り（大きくなりすぎる前に引き継ぎを促す） | Claude Code の書き方のフック 2（プロンプトの送信時、ツール実行の後）。拡張モジュールではない | なし |

### 4.3 overlay（`harnesses/claude/overlays/`）

Claude Code だけが解釈する frontmatter と、マニフェストへ足すキーを持つ。18 個のパックにある。

| 足すもの | 例 | 持つパック |
|---|---|---|
| スキルの frontmatter | 使えるツールの限定、引数のヒント、明示の起動だけに限る指定、別の文脈で役割として実行する指定 | `authoring`、`code-review`、`code-style`、`git-workflow`、`lore-workflow`、`mcp-supervisor`、`peer`、`session-coordination`、`unreal-plugin-release`、`unreal-toolbox`、`video-edit`、`vscode-toolbox`、`workflow` |
| 役割の frontmatter | 使えるツールの一覧、権限のモード | `authoring`、`code-style`、`git-workflow`、`lore-workflow`、`unreal-toolbox`、`video-edit`、`workflow` |
| マニフェストの設定項目 | プラグインの設定画面に出る項目 | `agent-guards`、`code-style`、`question-assist`、`work-status-band` |
| マニフェストの型定義・表示名 | 拡張モジュールの状態の型、短い表示名 | `command-buttons`、`peer-message-view`、`question-assist`、`session-coordination`、`unreal-plugin-release`、`unreal-toolbox` |

Codex 向けの overlay は、いまは 1 つも無い。Codex 向けの拡張は、`unreal-toolbox` へ Codex 向けのルール 2 本（§2.3）を足すものだけ（`harnesses/codex/extensions/unreal-toolbox/rules/`）。`harnesses/codex/` には、ほかに `harness.json` と、§4.4 の `core/` がある。

### 4.4 表示側へ埋め込む、ハーネス固有のモジュール（`harnesses/<harness>/core/`）

| モジュール | 何をするか | 使う側 |
|---|---|---|
| `claude/core/service-status/local/hookInstaller.js` | 過負荷の応答を手元で検出するためのフックを、Claude Code の利用者の設定へ足し引きする。自分が足した項目だけを触る | VS Code の `claude-status-monitor`（足し引き）、Paseo の `provider-status`（登録があるかを読むだけ） |
| `claude/core/mcp-status/claude-servers.ts` | Claude Code の設定（利用者・プロジェクト・プラグインの MCP の定義と、承認・拒否）から、確認する MCP サーバーの一覧を作る | Paseo の `mcp-status` |
| `codex/core/mcp-status/codex-servers.ts`、`codex-toml.ts` | Codex の `config.toml` から MCP サーバーの一覧を作る（TOML の部分パーサーを含む） | Paseo の `mcp-status` |
| `<harness>/core/auto-resume/provider-profile.ts` | 提供者ごとの再開の判断の材料 | Paseo の `auto-resume-status` |

### 4.5 ハーネスの事実（`harness.json`）

パックのスクリプトがハーネスについて知る必要があることは、ここに書いたものがランチャーから環境変数で渡る（`deploy.md` §5.1）。

| 事実 | Claude Code | Codex |
|---|---|---|
| エージェントのプロセスの実行ファイル名 | ○ | ○ |
| シェルツールへ自分の PID を伝える環境変数 | ○ | － 書いていない |
| 起動したプロセスへセッションの識別子を伝える環境変数 | ○ | ○ `CODEX_SESSION_ID`（フックの `session_id` と同じ値。v0.174.0 の実装で確かめた） |
| 稼働中のセッションごとの記録のフォルダ | ○ | － 書いていない |
| メモリのフォルダ | ○ | ○ |

書いていない事実に頼る機能が Codex でどうなるかは §6.2。

## 5. 開発環境の層（`environments/`）

### 5.1 Paseo プラグイン（`environments/paseo/plugins/`）

| プラグイン | 何をするか | 取り込むもの | 対象 |
|---|---|---|---|
| `auto-resume-status` | 失敗したターンを待ってから再開する実行役（利用上限は、デーモンから読んだそのエージェントの使用量のリセットまで待つ）。予約投稿（入力欄の時計のボタン、`/schedule`、予約のピル）。予約中と中止の状態を入力欄の上のピルに出し、通知を送る。待機中の再開と予約投稿は、デーモンの再起動のあとに戻す。使用量は、`copilot-quotas` が報告している間、Paseo 標準の Copilot の情報源を除いて読む | `auto-resume` の `core/`、各ハーネスの `core/auto-resume/provider-profile.ts`、共有コード `replaced-usage-sources` | 一時的なエラーの再開: ハーネスが失敗を報告するエージェント（いまは Claude Code だけ）。利用上限の再開: Paseo が使用量を知っている提供者。予約投稿: すべてのエージェント |
| `command-buttons` | 書式どおりに勧めた直近の返答のコマンドを、入力欄の上のピルに出す。押すと順に送る。候補が 2 つ以上なら、ピルが小窓を開く。送る行に `workflow` のスキルがあれば、送る前に、Plugin Settings > Workflow でそのスキルに設定したモデルへチャットを切り替える（最初の `workflow` のスキルの設定で切り替え、その前の行も切り替えたモデルで走る）。設定の提供者がチャットと違えば、同じワークスペースにその提供者とモデルの新しいチャットを開いてスキルを渡す（`/clear` は省き、提供者の記法に読み替える。`/clear` とスキルのほかに行がある候補は、渡さずに今のチャットで送る）。クリアのピルの 2 回目を待つ秒数は Plugin Settings > Command Buttons で選ぶ（`~/.adf/config/command-buttons.json` に保存。以前の Paseo のホストの設定の値は、ファイルが無いときに 1 回だけ書き写す） | `command-buttons` の `core/`、共有コード `command-buttons-settings`・`workflow-routing` | Claude のエージェント |
| `copilot-quotas` | GitHub Copilot の利用枠を、使用量の情報源（`copilot-quotas`）として Paseo に足す。プランが上限を設けている枠（含まれるクレジット、インライン補完、premium request）だけを出し、プランが与えていない枠と無制限の枠は出さない。Paseo 標準の Copilot の情報源は premium request の枠だけを読むので、その枠を持たない Free のプランを使い切りと表示する。標準の情報源は止められないため、別の ID で足し、`provider-status` が標準の方の代わりに表示する。トークンは、Copilot CLI と同じ順の環境変数（`COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`）、無ければ `gh auth token` から、読むたびに取る | 情報源のアイコン: Paseo に同梱の Copilot のアイコン（`local:paseo/copilot-quotas/icon.svg`。利用者が Paseo の `resources/builtin-plugins/copilot-usage-source/icon.svg` を置く）。無ければ共有コード `usage-source-icons` の簡単なアイコン | Copilot の利用枠 |
| `features-panel` | ワークスペースの workflow 文書（機能、人の対応を待つ項目、作業順）を表示する。Q&A ログを検索するパネルも持つ。項目や文書を押したときの開き先は Plugin Settings > Features で選ぶ（`~/.adf/config/features-panel.json`）。既定は Paseo のファイルタブで、項目の行があればソース表示でその項目を選択した状態で開き、行が無い文書はプレビューで開く。選択するのは、デーモンが文書を読んで求めた項目のまとまり（見出しは次の同じか浅い見出しの前まで、リストの項目は次の同じか浅い項目か見出しの前まで）。1 行で終わる項目は選択せず、その行にカーソルを置く。もう 1 つは文書のタブで、描画した文書を先頭から出し、上のリンクからファイルタブで開ける（項目があれば同じように選択する）。`workspace-bootstrap` が作ったワークスペースでは、Q&A のパネルを Explorer に自動で開く | `workflow` の `core/ai-work-parser.js`、`question-assist` の `core/`、共有コード `question-background`・`open-on-create`・`file-tab`・`features-panel-settings` | `.ai-work` の表示はハーネスに依らない。Q&A は `question-assist` のログがあるとき |
| `github-actions` | GitHub Actions メニューでワークフローごとに Run と Logs を開く。ワークスペース行にジョブの進捗と結果を表示する。[設定と使い方](../plugins/github-actions/README.md) | `github-actions` の `core/` | GitHub CLI で認証した github.com のリポジトリ |
| `lr-status` | ターン終了とルーティングの直近の判定を、入力欄の上のピルに出す | `lightweight-router` の `core/session-status.ts` | Claude のエージェント |
| `media-player` | Explorer から動画・音声を開く。速度変更、ループ、大容量ファイルの読み込み確認に対応。現在のフレームを動画のパス・時刻とともに、新規または既存のチャットの下書きに追加できる。[使い方](../plugins/media-player/README.md) | `media-player` の `core/`、共有の `chat-starter`、`provider-aliases`、`new-chat-defaults` | ハーネスに依らない |
| `mcp-status` | ワークスペースの MCP サーバーと接続の可否を一覧し、再接続する | `mcp-status` の `core/`、Claude と Codex の `core/mcp-status/`（§4.4） | Claude Code と Codex のエージェント（それぞれの設定を読む） |
| `multi-root` | ワークスペースのフォルダと、追加したほかのフォルダを 1 つのツリーに出す。ファイルを押すと Paseo のファイルタブで開く（ワークスペースの外のファイルも）。Git の状態で名前に色を付け、アイコンの右下に印を重ねる（新規・未追跡は緑の「+」、変更は黄の点、競合は赤の「!」。無視したものは印を付けずに灰色で薄く）。フォルダは中にある状態のうち強いもの（競合 > 変更 > 新規）を引き継ぐ。状態は、デーモンがリポジトリごとに `git status --ignored=matching` を読み、前の結果を返しながら、かかった時間に応じた間隔で読み直す（大きなリポジトリほど間隔が長い）。最初の読み取りは 0.5 秒だけ待ち、間に合わなければ色なしで出して、次の読み直しで色を付ける。印の大きさとはみ出しは Plugin Settings > Folders で選ぶ（`~/.adf/config/folders.json`。ファイルの変化を 2 秒ごとに見て、開いているパネルに届ける）。ファイル・フォルダ・ルートを右クリックすると（スマートフォンでは長押し）、Paseo の Files と同じメニューを、同じ並びと Files の訳語で出す。フォルダには「新規ファイル」「新規フォルダ」「フォルダを折りたたむ」（開いているとき）「エディタで開く」、ファイルには「横に開く」「既定のアプリで開く」「ダウンロード」「チャットに追加」、両方に「パスをコピー」「相対パスをコピー」「エクスプローラーで表示」「名前を変更」「複製」「削除」。ルートには名前の変更・複製・削除と相対パスを出さない。新規と名前の変更はツリーの中に名前の欄を出し、Enter か欄の外を押すと決まり、Esc か空の名前でやめる。作ったファイルはタブで開く。名前の変更は Git が追跡するものなら `git mv` で行い、複製は「名前 copy」「名前 copy 2」…と名付ける。削除は確かめてから完全に消す（ごみ箱へは移さない）。変更はデーモンがルートの中だけで行い（リンクでルートの外を指すものも断る）、ルートそのものは変えない。相対パスはその項目が入っているルートからのパス。「チャットに追加」は、前に出ているエージェントの入力欄に添付として付ける。入力欄の添付の選び方にも「Folders」を足し、Folders のパネルを開いているワークスペースのルートからファイルを検索して付けられる。エディタは Paseo が覚えている既定のエディタ（無ければ最初に見つかったもの）。表示・既定のアプリ・エディタはデスクトップアプリでだけ出し、ダウンロードはルートの中の 64 MB までのファイルをデーモンが読んで保存する。`workspace-bootstrap` が作ったワークスペースでは、Folders のパネルを Explorer に自動で開き、前に出す | 共有コード `open-on-create`・`file-tab`・`folders-settings` | ハーネスに依らない |
| `new-chat-defaults` | 新しいチャットの下書きに、モードと思考の強さ（Effort）を 1 回だけ設定する。提供者ごとに Plugin Settings > New Chat で選ぶ（`~/.adf/config/new-chat-defaults.json`。下書きを開くたびに読む）。「Paseo に任せる」を選んだものは変えない。選ばなければ、Claude と Antigravity は `auto`、Codex は `auto-review` で、Effort は `high`。ほかの提供者は Paseo に任せる。workflow の工程のために `workflow-routing`・`command-buttons` が開くチャットも同じモードで始め、`features-panel` が手本にするチャットなしで開くチャットは同じモードと Effort で始める | 共有コード `new-chat-defaults` | 新しいチャット |
| `peer-message-view` | メッセージ送信のツール呼び出しの行を、宛先・本文・配達の結果として描き直す | `peer-message-view` の `core/summary.ts` | Claude のエージェント |
| `plugin-settings` | サイドバーの上の行から開く 1 画面に、ADF が Paseo に足した機能の設定をまとめる（エディタの環境設定のように、左にカテゴリ、右にその中身）。Agents: Peer Routing（依頼元のハーネス × 分野ごとの第二意見の求め先。`peer` の `opinion` / `opinion-*`）、Delegation（`peer` の `work`）、Workflow（`workflow` のスキルごとのモデル = `~/.adf/config/workflow-routing.json` と、移譲の `workflow-*`）。`peer` の 3 つは、Paseo で使えるプロバイダーを依頼元と相手の候補に自動で加える。Coordination: Session Leases（全リポジトリと共有資源のリースと稼働中のセッションを数秒ごとに読み直し、人が 1 つのリースを解放できる。保持者が生きていれば確認の段で警告する）。Paseo: New Chat（提供者ごとの新しいチャットのモードと Effort）、Question Assist、Command Buttons、Features（文書の開き先）、Folders（Git の状態の印の大きさとはみ出し）、Provider Status（それぞれ `~/.adf/config/` のファイル）。`peer` は `peer.py routing` / `set-routing`、リースは `coord.py overview` / `evict` を呼び、ファイルを直接書かない。ほかのファイルは各プラグインが自分で読み直す | 共有コード `provider-status-settings`・`command-buttons-settings`・`features-panel-settings`・`folders-settings`・`new-chat-defaults`・`workflow-routing`・`question-background` の `model-setting-file.ts`、`question-assist` の `core/`。スクリプトはランチャー経由で呼ぶ | ハーネスに依らない |
| `todo-panel` | サイドバーの TODO とワークスペースの Open TODO から一覧を開く。ファイルのコピーとリンク、プロジェクト・カテゴリのタグ、期日の通知に対応。Plugin Settings の TODO でもコピー先とカテゴリを編集できる。[使い方](../plugins/todo/README.md) | `todo` の `core/`、共有の `todo` と `file-tab` | ハーネスに依らない |
| `provider-status` | 連携している提供元ごとに、サイドバーの下へ 1 行ずつ、利用枠のゲージと障害状況を出す。行は提供元が利用量の報告に現れたときに登録され、Settings > Sidebar で提供元ごとに表示を切り替えられる（`<提供元> status`）。障害状況は状態の丸で示し、正常でないときだけ状態名と経過時間を添える。押すと、その提供元の利用枠と公式の障害情報を開く。5 時間枠と週枠は上下に並び、各段の縦線が期間の経過率を示す。リセット日時は Paseo の表示言語に従う。GitHub Copilot は月間の Credits を表示する。Plugin Settings > Provider Status で、Claude の Fable の週枠と GitHub Copilot の Inline の月枠の表示、および有効なプロバイダーごとの更新通知・自動更新を選べる（`~/.adf/config/provider-status.json` に保存。ファイルの変化を 2 秒ごとに見て、行を描き直す）。更新通知と自動更新は初期状態では両方オフ。どちらかをオンにすると、起動時・更新設定の変更時・1 時間ごとに Paseo 経由で確認する。通知は同じ更新についてプラグインの起動中に 1 回。自動更新は Paseo からインストールできる場合だけ実行する。`copilot-quotas` が報告している間は、Paseo 標準の Copilot の情報源を出さない | `service-status` の `core/`、§4.4 のモジュール、共有コード `replaced-usage-sources` | 開発環境の全体。障害状況は、`service-status` に定義のある提供元（Claude、Codex、GitHub Copilot）だけ |
| `question-assist` | エージェントが質問で待っている間、質問の背景（直前の説明、参照先の `.ai-work` の項目、求めたときだけ作る解説、追加の質問）を出す。答え終わった質問の行を、問ごとの見出し・質問・選んだ答えとその説明・メモとして描き直す（ほかの選択肢は畳む）。解説と追加の質問に使うモデルを、Plugin Settings > Question Assist で選べる（`~/.adf/config/question-assist.json` に保存。Claude Code の拡張モジュールも同じファイルを読む） | `question-assist` の `core/`、`workflow` の `core/ai-work-parser.js`、共有コード `question-background` | Claude のエージェント |
| `unreal-tasks` | 入れ子の UE プロジェクトや Git worktree を検出し、ビルドと Automation Test の進捗・結果を実行元のワークスペースに複数行で表示する。通知を求めたビルド（メニューや VS Code のタスクから始めたビルドと、`build.py --notify` で始めたビルド）の終了を通知する。エージェントのビルドは、頼まれて `--notify` を付けたときだけ通知する。ビルド・エディタの起動・テストの実行・停止のメニューを持つ | `unreal-toolbox` の `core/build-status.js`。スクリプトはランチャー経由で呼ぶ | ハーネスに依らない |
| `work-item-title` | `/workflow:<スキル>`（Codex では `$workflow:<スキル>`）の引数にある作業の番号（B-### / D-###）を、エージェントの名前にする。題名は `workflow` の `work_item_title.py` が決める。人が付けた名前を、前のメッセージから付け直すことはしない | なし。スクリプトはランチャー経由で呼ぶ | ハーネスに依らない |
| `workflow-routing` | 入力欄の文が `/workflow:<スキル>`（`$workflow:` / `/workflow-` も）で始まり、Plugin Settings > Workflow でそのスキルに同じ提供者の別のモデルを設定していれば、送る前に入力欄のモデルを切り替え、入力欄に行き先（`Workflow: implement → <モデル>`）を小さく出す。切り替えは同じ文のうちは 1 回だけで、あとで人が選び直したモデルは戻さない。提供者に拒まれたら、入力欄にそう出す。新しいチャットの入力欄では提供者も切り替える。実行中のチャットは提供者を変えられないので、設定の提供者が違えば、入力欄に「Run in new <提供者> chat」のボタンを出し、押すと同じワークスペースにその提供者とモデルの新しいチャットを開いてスキルを渡し（提供者の記法に読み替え、モードは `new-chat-defaults` と同じ提供者ごとの既定にする）、元の入力欄を空にする。設定は `~/.adf/config/workflow-routing.json` をデーモンが 2 秒ごとに見て、変われば届ける | 共有コード `workflow-routing` | ハーネスに依らない |
| `workspace-bootstrap` | 新しく足したプロジェクトに、そのフォルダのワークスペースを作る。作ったワークスペースのメタデータに、Folders と Q&A のパネルを開く印を付ける | 共有コード `open-on-create` の `marks.ts` | ハーネスに依らない |

`environments/paseo/shared/question-background/` は、`features-panel` と `question-assist` が使う共有コード。
`environments/paseo/shared/replaced-usage-sources/` は、ADF が自前の情報源で置き換える使用量の情報源の対応表（いまは Paseo 標準の `copilot` を `copilot-quotas` で置き換える）。デーモンの使用量の報告を読むプラグイン（`provider-status`、`auto-resume-status`）は、どれもこれを取り込み、置き換え先が報告している間は置き換え元の報告を除く。
`environments/paseo/shared/usage-source-icons/` は、ADF が足す使用量の情報源のアイコンの代わり。Paseo は、登録したアイコンのファイルが無い情報源をエラーにするので、`local:` の資産が無い PC でも必ず置く。
`environments/paseo/shared/open-on-create/` は、`workspace-bootstrap` が付ける印のキーと、`multi-root` と `features-panel` が印を見て自分のパネルを開く処理。印はパネルごとに別のキー（`adf.open-on-create.<パネル>`）で、受け取った側が印を消してから開く。Q&A を先に、Folders を後に開くので、Folders が前に出る。作ってから 10 分を過ぎた印は、開かずに消す。
`environments/paseo/shared/file-tab/` は、ファイルを Paseo のファイルタブで開く処理。プラグインの API にファイル用の呼び出しは無いが、ワークスペースのレイアウトの `open` は Paseo 自身のパネルを `paseo/...` の名前で開けるので、ファイルタブ（`paseo/file`。値は `path` と、1 始まりの `lineStart` / `lineEnd`）を開く。この値は SDK の型定義に載っておらず、Paseo のアプリの実装から読んだもの。Paseo はファイルタブを `path` の文字列だけで見分け、エクスプローラーはワークスペースからの相対パス、リンクは絶対パスで開く。そのため、同じファイルのタブがすでに開いていれば（パスの書き方が違っても）、そのタブの `path` の書き方で開き、新しいタブを足さずにそのタブを前に出す。`multi-root` と `features-panel` が取り込む。
`environments/paseo/shared/features-panel-settings/` は、Features と Q&A のパネルの設定（文書の開き先: `file-tab` か `document-tab`）の選択肢と検査（`settings.ts`。画面でも使える）と、`~/.adf/config/features-panel.json` の読み書きと変化の見張り（`store.ts`。デーモン側）。`features-panel` と Plugin Settings が取り込む。
`environments/paseo/shared/folders-settings/` は、Folders のパネルの設定（Git の状態の印の大きさとはみ出し）の上限・下限・既定と検査（`settings.ts`。画面でも使える）と、`~/.adf/config/folders.json` の読み書きと変化の見張り（`store.ts`。デーモン側。知らないキーを残し、一時ファイルから置き換える）。`multi-root` と Plugin Settings が取り込む。
`environments/paseo/shared/command-buttons-settings/` は、`command-buttons` の設定（クリアのピルの 2 回目を待つ秒数）の上限・下限・既定と検査（`settings.ts`。画面でも使える）と、`~/.adf/config/command-buttons.json` の読み書き（`store.ts`。デーモン側。知らないキーを残し、一時ファイルから置き換える）。`command-buttons` と Plugin Settings が取り込む。
`environments/paseo/shared/new-chat-defaults/` は、新しいチャットを始めるモードと Effort の提供者ごとの既定と、保存した文書の読み取り（`settings.ts`。画面でも使える）と、`~/.adf/config/new-chat-defaults.json` の読み書き（`store.ts`。デーモン側。知らないキーを残し、一時ファイルから置き換える）。Paseo 自体の既定（Antigravity は確かめずに何でも許す `full-access`）を使わないよう、`new-chat-defaults`・`workflow-routing`・`command-buttons`・`features-panel` が取り込む。Plugin Settings も取り込む。
`environments/paseo/shared/workflow-routing/` は、`workflow` のスキルごとのモデルの設定の解釈（`routing.ts`。スキルの呼び出しの読み取り、提供者ごとの記法、切り替えか新しいチャットかの判定）と、`~/.adf/config/workflow-routing.json` の読み書きと変化の見張り（`store.ts`。デーモン側）。`workflow-routing`・`command-buttons`・Plugin Settings が取り込む。

#### Paseo の暫定パッチ（`environments/paseo/patches/`）

[パッチ一覧](../environments/paseo/patches/README.md) では、本家向けの差分を機能ごとに、ADF で使う統合版をプロバイダーごとに管理する。ビルドして明示的に選んだプラグインだけを配る。

[codex-custom](../environments/paseo/patches/codex-custom/README.md) は、[タブを閉じたときの履歴保持](../environments/paseo/patches/codex-tab-close/README.md) と [スレッド切り替え](../environments/paseo/patches/codex-clear/README.md) に対応する。ADF のプラグイン ID は既存の `codex-tab-close` のまま。command-buttons のクリアボタンと推奨コマンドの先頭の `/clear` はタブを維持して Codex の文脈をリセットする。旧 ID のチャットは更新前に `codex-custom` に移行する。

[antigravity-custom](../environments/paseo/patches/antigravity-custom/README.md) は、agy が返す Windows のパスを復元して [Import session の履歴照合](../environments/paseo/patches/antigravity-history/README.md) に使う。クリアボタンと推奨コマンドの先頭の `/clear` で、同じタブのまま [新しいセッションに切り替えられる](../environments/paseo/patches/antigravity-clear/README.md)。

New Chat と Workflow は標準 ID で設定を共有する。新規チャットは利用可能な統合版、標準版、旧版の順で選び、既存チャットには元の ID で送る。provider-status は標準版が無効でも Codex の利用枠、障害情報、CLI の更新設定を使い、更新確認を 1 回にまとめる。

### 5.2 VS Code 拡張（`environments/vscode/extensions/`）

| 拡張 | 何をするか | 取り込むもの・呼ぶもの | レイヤー |
|---|---|---|---|
| `ai-usage-status` | Claude Code と Codex の利用量をステータスバーに出す。取得した値は `~/.adf/state/usage/` に置き、`work-status-band` と共有する | ロゴのフォント（`local:`。無ければ製品名の文字で表示する） | `common` |
| `ai-work-features-panel` | `.agents/workflow/features`（旧 `.ai-work/Features`）の機能ごとに、タスクとチェックの進み具合、判断の数、振る舞い仕様書へのリンク、質問の記録を 1 つのパネルに出す | `workflow` の `core/ai-work-parser.js` | `common` |
| `claude-status-monitor` | モデル提供元の障害状況をステータスバーに出す | `service-status` の `core/`、§4.4 のモジュール | `common` |
| `code-style-diagnostics` | 保存のたびにコードスタイルの機械判定を走らせ、指摘を問題パネルに出す。人が書いたコードを、エージェントが書くコードと同じ規約で検査する | `code-style` の `check_style.py` を、ランチャー経由で呼ぶ | `common` |
| `html-integrated-browser` | HTML ファイルを、テキストエディタではなく統合ブラウザで開く | なし | `common` |
| `unreal-build-progress` | 実行中の UE ビルドを、ステータスバーの進捗バーに出す。押すとログを追う | `unreal-toolbox` の `core/build-status.js`（`.mjs` として取り込み、動的な `import()` で読む） | `ue` |
| `unreal-task-bar` | エディタのタイトルバーに、UE のビルド・テスト・再生成のボタンを出す。ビルド中は停止ボタンになる | 停止は `unreal-toolbox` の `stop_build.py` を、ランチャー経由で呼ぶ。起動は、プロジェクトの `tasks.json` のタスク | `ue` |
| `unreal-cpp-syntax` | UE のリフレクションのマクロと指定子に色を付ける | なし（文法の定義だけ） | `ue` |

### 5.3 VS Code のプロファイルと、VS Code に結び付くパック

| もの | 何をするか | 使える場所 |
|---|---|---|
| プロファイルのレイヤー `common` / `ue`（`environments/vscode/profiles/`） | 入れる拡張の一覧だけを持ち、選んだ VS Code のプロファイルへ拡張を配備する。設定とキーバインドは配らない（拡張に要る設定は、拡張が自分のマニフェストで宣言する）。利用者が自分の設定とキーバインドを配備したいときは、`~/.adf/config/vscode/<レイヤー名>/` に置く（`deploy.md` §4.6） | VS Code |
| パック `vscode-toolbox`（`environments/vscode/packs/`） | スキル `setup-vscode`。UE プロジェクトの VS Code のワークスペース（タスク、設定、推奨拡張、editorconfig、`.gitignore`）を整える | Claude Code と Codex の両方に生成される |

### 5.4 Muse パネル（`environments/muse/panels/`）

Muse のアプリへプラグインを登録する手段は無いため、パネルは表示そのものではなく、エージェントが利用者の依頼でスペース・ウィジェット・スケジュールを作るための素材の束である。配備先は `dist/muse/environment/<id>/` で、置いただけでは画面に何も現れない。

| パネル | 何をするか | 必要なパック |
|---|---|---|
| `authoring` | authoring パックの work の進捗（題・工程・承認状態）を、ウィジェット・非公開スペース・定期確認の素材から出せるようにする。原稿本文は表示素材へ写さない。対象プロジェクトのルートを指定し、そこを作業ディレクトリとして `list` / `status` を実行する | `authoring`（マニフェストの `packs`。選択ファイルでパックと `muse` ハーネスの明示が要る） |

素材の中の `{{adf:python}}` と `{{adf:launcher}}` は、配備時にこの PC の Python の起動方法と `ADF_HOME` のランチャーのパスへ置き換わる。

## 6. ハーネスごとの違いと、その理由

ここに書いた違いは、Claude Code 2.1.332、Codex 0.173.0、Paseo 0.18.2 で確かめたもの。ハーネスの版が上がったら見直す。

### 6.1 同じ機能を、別の形で生成しているもの

機能は両方にあり、生成物の形だけが違う。正本は 1 つで、違いはデプロイが吸収する。

| もの | Claude Code | Codex | 理由 |
|---|---|---|---|
| スキルの呼び名 | `/<pack>:<skill>` | `$<pack>:<skill>` | 各ハーネスの明示の起動の書式 |
| スキルへ渡された引数 | 変数として展開される | 「スキル起動時に渡された引数」という語に置き換わる | Codex は本文の変数を展開しない |
| ユーザーへの質問 | 質問ツール | 使える質問ツールを優先し、無ければ選択肢を本文に示す。説明が文書の末尾に 1 回付く | Codex のセッションごとに使えるツールが異なる |
| 役割 | プラグインの中のエージェント定義 | プラグインの外のカスタムエージェント（`~/.codex/agents/<pack>-<role>.toml`） | Codex のプラグインは、エージェント定義を同梱できない |
| フック | プラグインに同梱 | 利用者のフック定義へ登録。初回に、利用者が信頼を承認する | Codex は、同梱したフックの信頼をプラグイン全体の内容と結び付けるので、スキルを 1 つ直すだけでフックが実行されなくなる |
| ルールと利用者の知識 | 生成したファイルを読み込む行 | 本文そのもの。ただし教訓の索引は、索引のファイルを指す 1 行（作業の前にセッションが読む）。全文が読まれるが、プロジェクトの `AGENTS.md` と合わせて `project_doc_max_bytes`（既定で 32 KiB）を超えると、セッションのたびに警告が出る（v0.174.0 で確かめた。`deploy.md` §4.3） | Codex は、指示ファイルから別のファイルを読み込まない |
| 更新の反映 | 生成したフォルダをその場で読む。次のセッションから効く | 自分のキャッシュへ複製するので、版が変わるたびに入れ直す | 各ハーネスのプラグインの扱い |

フックが拒否や差し戻しを伝える方法は、どちらのハーネスでも標準出力の JSON にそろえてある。Windows の Codex は、終了コードでは拒否にならないため（`conventions.md` §5.1）。

### 6.2 Claude Code 固有の機能と、他のハーネスでの対応範囲

| 機能 | Codex・Antigravity でどうなるか | 共通化していない理由 | 再開の条件 |
|---|---|---|---|
| 質問の言語のガード（`agent-guards`） | Codex は応答本文に書いた質問を応答の言語ガードで見る。Antigravity はネイティブの質問を実行前フックで見る | Codex の質問ツールの実行前フックは未確認 | Codex の質問ツールの実行前にフックが走ること |
| 質問の検査、文脈のペイン、Q&A ログ（`question-assist`） | Codex と Antigravity では、Paseo が質問イベントを受け取ったときにペインとログを使う。Codex は通常の質問の回答行も整形する。Antigravity は、質問ツールの実行前のフック（`native-question-check`）が同じ検査で 1 回差し戻す。Antigravity の選択肢は説明の欄を持たないので、説明が要る質問では、選択肢の文そのものに影響を書かせる。Codex には質問の検査が無い | Codex の質問ツールの実行前フックは未確認 | Codex の質問ツールの実行前にフックが走ること |
| ターンの失敗の報告（`auto-resume`） | 生成されない。Codex のセッションは、一時的なエラーでは自動で再開されない（利用上限で止まったときは、使用量から判定して再開する） | Codex は、API のエラーでターンが止まったときにフックを実行しない。開発環境に届くのは「失敗した」ことと自由文だけで、再試行で越えられる失敗かどうかを見分けられない。自由文からの推定は入れていない | Codex が失敗時のフックを持つこと。または、開発環境が失敗の種別を渡すようになること |
| 書き込み時の規約の強制（`code-style`） | 編集ツールの前後のフック（`native-write-guard.ts`）が同じ判断をする。規約の対象のファイルへの最初の書き込みを、規約のファイルごとにセッション（サブエージェントは自分の分）で 1 回拒否して規約のファイルを示し、書き込みの後に、書いた行だけの指摘を文脈に足す。Codex は、圧縮と `/clear` の後に記録を消す。Antigravity は、ツールの後のフックが文脈を足せないので、アダプターが指摘を預かり、次のモデル呼び出しの前のフック（`adf-context-bridge`）で渡す | 拡張モジュールと違い、モデルが規約のファイルを実際に読んだかは見ない（拒否の 1 回で示すだけ）。Antigravity には圧縮の後のイベントが無いので、記録を消せない | 実際の Codex と Antigravity のセッションでの発火を確かめること |
| ターン終了ガード（`lightweight-router`） | 両方で停止フックが推奨コマンドの書式崩れ、文末の質問・宣言を 1 回差し戻す。末尾の推奨ブロック直前では質問だけを差し戻す。Antigravity では背景処理中は質問・宣言を許す。Paseo の `lr-status` に結果を出す | Codex では背景処理を待つ宣言や、質問ツールが使えない場合の質問も 1 回差し戻されうる | Codex の停止フックに背景処理と質問ツールの利用可否が届くこと |
| ルーティング判定（`lightweight-router`） | 無い | すべて Claude Code の拡張モジュールの中にある。既定は、記録と表示だけ | §8.2 |
| 言語ロック（`agent-guards`） | フックで行う。Codex は、プロンプトの送信のフックが利用者の言語を覚え、コマンドだけの発言に注記を足す。サブエージェントの開始のフックが、日本語なら報告を日本語で書くよう、サブエージェントの文脈に足す。サブエージェントを待つツール（`wait_agent`）の後のフックが、報告に注記を足す（英語なら長い注記）。Antigravity は、モデル呼び出しの前のイベントでコマンドだけの発言に注記を足し、サブエージェントのツールの後に短い注記を足す（次のモデル呼び出しで届く）。報告を日本語で書く依頼は無い。どちらも応答の言語のガード（フック）は働く | Codex は、背景で動いたサブエージェントの完了の通知を、フックを通さずに履歴へ入れるので、通知には注記を足せない（待つツールで受け取った報告には足せる）。Antigravity は、サブエージェントの開始のイベントが無く、ツールの入力の書き換え（`overwrite`）は許可の判断（`allow`）と組でしか返せず、CLI の権限の判断を飛ばしてしまう。ツールの後のフックに結果が渡らないので、報告が英語かも見分けられない | Codex が、サブエージェントの完了の通知でフックを走らせること。Antigravity が、許可の判断を変えずに入力を書き換えられるか、サブエージェントの開始のイベントを持つこと |
| 画面に描くもの（`command-buttons`、`peer-message-view`、`question-assist` のペイン、`subagent-monitor`、`work-status-band`） | 無い | Claude Code の画面に帯・ペイン・行を描く仕組みに乗っている。Codex には、画面に描く拡張の仕組みが無い。判定と整形は `core/` にあり、Paseo では Paseo プラグインが同じ `core/` で描く（§6.3） | Codex が、画面に描く拡張点を持つこと |
| エンジン窓の通知への応答（`session-coordination`） | 無い。リースとフックは働く | セッション間メッセージと、届いた通知を窓の記録と照合して注記する仕組みが要る。どちらも Claude Code のもの | Codex が、セッション間メッセージと、プロンプトへ文脈を足せる拡張点を持つこと |
| リースの保持者の宛先名と `peers`（`session-coordination`） | 名前は表示されず、`peers` は空になる | ハーネスが、稼働中のセッションごとに記録を置くことに頼る。Codex については、その場所を `harness.json` に書いていない。記録の形も Claude Code のものに合わせてある | Codex が同じ種類の記録を持つこと。形の違いを吸収する層も要る |
| セッションの題名と、worker の文脈の見張り（`workflow`） | 題名は、Paseo の上なら `work-item-title` がエージェントの名前に付ける。単体の CLI では無い。見張りは無い | 題名を決める判定はパックのスクリプトにあり、付ける側はハーネスの出力（Claude Code の `sessionTitle`）か、開発環境の側（Paseo のエージェントの名前の変更）。見張りは、Claude Code のセッションの記録の形を読む | 単体の CLI での題名は、Codex がセッションの題名を変える拡張点を持つこと。見張りは、そのハーネスで worker の文脈の大きさを知る方法を確かめること |
| overlay の frontmatter（使えるツールの限定、明示の起動だけに限る指定など） | 効かない。Codex 向けのスキルは、標準の frontmatter だけを持つ | Codex は、これらの属性を読まない | Codex に当たる属性ができたら、Codex 向けの overlay を足す |
| 過負荷の検出（`service-status`） | 無い。公式のステータスページの監視は、ハーネスに依らず働く | VS Code 拡張が Claude Code の設定へフックを登録し、表示側が受け取る。Codex には、失敗時のフックが無い | Codex が失敗時のフックを持つこと |

### 6.3 役割の属性

| 属性 | Claude Code | Codex |
|---|---|---|
| `access: read-only` | 読み取りのツールだけを渡す（overlay がツールを指定していれば、そちら） | 読み取り専用のサンドボックスを指定する。**親のセッションがサンドボックスなしで動いていると、強制されない**。読み取り専用を前提にする役割は、指示文にも「書き込まない」と書く |
| `model-tier` | モデルの段階に対応する | 落ちる（対応するものが無い） |
| `max-turns` | ターン数の上限になる | 落ちる（対応するものが無い） |

### 6.4 開発環境ごとの違い

| 違い | 内容 | 理由 |
|---|---|---|
| Paseo は、Claude Code の拡張モジュールが描くものを表示しない | コマンドのボタン、メッセージの行、質問の背景、ターン終了の判定は、同じ `core/` を取り込んだ Paseo プラグインが描く。サブエージェントの帯と作業状況の帯に当たるものは、Paseo には無い（ビルドは `unreal-tasks`、利用量は `provider-status` が出す） | 拡張モジュールの描画は、Claude Code 自身の画面のためのもの |
| Paseo プラグインはハーネスから届く情報を使う | `command-buttons`、`lr-status`、`peer-message-view`、`question-assist`、`new-chat-defaults` の Codex・Antigravity での対応は §6.6 | コマンド一覧、質問イベント、停止フックの入力、エージェント間メッセージの形がハーネスごとに異なる |
| 自動再開の実行役は、Paseo にだけある | 単体の CLI で開いたセッションと、VS Code の中のセッションは、失敗の報告は書くが、再開されない | 実行役は、待機とエージェントへの送信ができる層に 1 つだけ置く。ハーネスの側に実行役を残すと、同じ失敗を 2 か所が再開しうる。別の開発環境で再開させるには、その開発環境向けの接続層を足す（`plugins/auto-resume/README.md`） |
| ガードは、Paseo プラグインにはできない | 待機先・言語・リースのガードと、ターン終了ガードは、ハーネスのフックと拡張モジュールにある | Paseo のプラグインは、ツール実行の前後、プロンプトの送信、ターンの終了に、同期的に介入できない（§8.3） |
| VS Code の Claude Code のパネルでは、描かれる場所が違う | コマンドのボタンは、返答の下ではなく入力欄の上の帯に出る。作業状況の帯は出ない。サブエージェントの帯は、このパネルにだけ出る | 画面ごとに、拡張モジュールが描ける場所が違う |

### 6.5 Antigravity CLI と Paseo の Gemini セッション

配布対象の `harnesses` に `antigravity` を加えると、共通パックのスキル・役割・参照資料・ルールと、変換できるフックを利用できる。Paseo はデーモンのユーザーに導入された `agy` を起動する。パックのスキルは `/workflow-status` のように `/<pack>-<skill>`、単体スキルは `/systematic-debugging` のように元の名前で呼ぶ。共通ルールと利用者の知識は `~/.gemini/AGENTS.md` に配布する。

| 機能 | Antigravity の対応 |
|---|---|
| 共通パック | スキル、ランチャー経由のスクリプト、参照資料、共通ルール、利用者の知識 |
| 役割 | ネイティブのカスタムエージェント。読み取り専用の役割はファイル編集ツールを含めず、検索・列挙のためのシェル実行をサンドボックス（`commandExecutionPolicy: sandbox`）で許可する。読み書きの役割は編集・シェル実行・サブエージェント委譲を含むツール一覧と `commandExecutionPolicy: auto` を明示する。`max-turns` は割り当て先がない |
| フック | シェル・編集・質問・MCP の実行前、編集・シェル・サブエージェントの実行後、会話の開始、ターンの停止を変換する。プロンプトの送信のイベントは無いので、プロンプトのフックはモデル呼び出しの前（`PreInvocation`）に登録し、アダプターが、利用者の直近の入力（`lastUserInput`）が前回と違うときだけ、それをプロンプトとして実行する（同じ入力を続けて送ると 2 回目は走らない）。PreToolUse は拒否を返す場合だけ出力し、それ以外は CLI の権限判断に委ねる。質問ツールの質問（JSON の文字列）は、共通のフックが読む形（質問・複数選択・選択肢の一覧）に直して渡す。ツールの前後のフックが足した文脈は、Antigravity のツールのフックでは返せないので、アダプターが会話ごとに預かり、次のモデル呼び出しの前（`PreInvocation`）のフック `adf-context-bridge` が `injectSteps` で渡す。セッション終了時のリース解放とコンパクション直後の言語リマインダーは非対応 |
| ハーネス固有の拡張 | Claude Code 固有の画面とフックモジュールは Claude Code で動く。Paseo 側の対応は §6.6 |

### 6.6 Paseo での Codex と Antigravity の対応

| 機能 | Codex | Antigravity |
|---|---|---|
| LR ガード | 停止フックで推奨コマンドの書式と、実行の宣言で終わった応答を検査し、チャットの LR ピルに判定を出す。フックは利用者の承認後に動く | 同じピルに判定を出す。質問ツールで聞くべき文で終わったときにも差し戻す。背景の処理が動いているときは、宣言で終わってよい |
| QA アシスト | Paseo が質問イベントを受け取ると、背景・参照・解説の UI と Q&A ログを使える。通常の質問の回答行も整形する。表示の前の検査は無い（§6.2） | Paseo が質問イベントを受け取ると、背景・参照・解説の UI と Q&A ログを使える。表示の前に、質問ツールの実行前のフックが検査して 1 回差し戻す |
| 推奨コマンド | `$pack:skill` の候補を、エージェントが公開したコマンド一覧に基づいてピルにする | セッションのコマンド一覧と ADF の配布記録の両方にあるパックのスキル・単体スキルをピルにする |
| Clear ピル | 2 回押すと Codex (Custom) は同じチャットで履歴を残して新しいスレッドに切り替える。標準版は同じワークスペースとモデルで新しいチャットを開く | Antigravity (Custom) は同じチャットで履歴を残して新しいセッションに切り替える。標準版は同じワークスペースとモデルで新しいチャットを開く |
| workflow の画面連携 | Features パネルの新規チャットで `$workflow:…` を入力し、作業番号を題名にできる | `/workflow-…` で同じ操作ができる |
| 新規チャット | `auto-review` と、モデルが対応していれば High | `auto`（編集と安全なコマンドは自動で許し、元に戻せない操作の前だけ確かめる）と、モデルが対応していれば High |
| エージェント間メッセージ | Paseo の標準表示 | `send_message` の宛先・本文を専用行に表示する |
| MCP 状態 | Codex の設定を読み取る | グローバル・ワークスペース設定の stdio / HTTP サーバーを表示する。Antigravity が扱う認証とプラグイン同梱サーバーは `/mcp` で確認する |
| 利用量と再開 | 既存の使用量集計と利用枠に基づく再開 | Gemini の `5h`・`Weekly`、CLI のモデル呼び出しごとのトークン集計、停止フックが報告した既知の一時エラーからの再開 |

ネイティブのフック（`lightweight-router` の `native-stop-guard.ts`、`code-style` の `native-write-guard.ts`、`question-assist` の `native-question-check.ts`）は、ランチャーが配布済みの実行用ファイルを Node で実行する。`build_runtime_artifacts` は、スクリプトの相対 import に合わせ、各パックの `core/` から要るモジュールを配布先の `core/` に置く（表は `generators.py` の `_RUNTIME_CORE_MODULES`）。`lightweight-router` が使う `command-buttons/core/command-lines.ts` の正本は command-buttons にあり、このパックを単独で配布するときも複製する。`core/` のモジュールは拡張子を書かずに import するので、ランチャーは `.ts` を実行するときに、拡張子の無い相対の指定を `.ts` に解決するフックを Node に渡す。ネイティブのフックを試すときは、生成した実行用ファイルを使う（`tests/deploy/test_native_hooks.py`）。

### 6.7 ハーネスごとに動くもの（早見表）

3 つのハーネスで何が動くかを、機能ごとに並べる。Claude Code 2.1.332、Codex 0.174.0、Antigravity CLI（`agy`）1.5.25、Paseo 0.19.2 の時点。理由と細部は §6.2〜§6.6、確かめた範囲は §7（Codex は実際のセッション 1 回で一部を確かめた。Antigravity で今回足したフックは、実際のセッションでは未確認）。

記号: ○ は Claude Code と同じように動く、△ は一部だけ動く、－ は無い。

#### スキル・役割・ルール

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| パックのスキル（`workflow`、`code-review`、`git-workflow`、`authoring`、`unreal-toolbox` など） | ○ `/pack:skill` | ○ `$pack:skill`。質問ツールが使えない場合のみ本文で聞く | ○ `/pack-skill` |
| 役割（サブエージェント） | ○ | △ `model-tier`・`max-turns` が効かない。親がサンドボックスなしで動いていると、読み取り専用が強制されない | △ `max-turns` が効かない |
| 共通ルールと利用者の知識 | ○ | ○ | ○ |

#### ガード（フックと拡張モジュール）

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| 推測したパスへの待機・私的なフォルダへのアクセスを止める | ○ | ○ | ○ |
| 応答の言語のガード | ○ | ○ | ○ |
| 圧縮の直後の言語の再掲 | ○ | ○ | － イベントが無い |
| 質問の言語のガード | ○ | － 質問ツールの実行前フックは未確認 | ○ |
| 言語ロック: サブエージェントに日本語の報告を頼む | ○ | ○ | － |
| 言語ロック: 報告の横の注記 | ○ | △ `wait_agent` で受け取った報告だけ（背景の完了の通知には足せない） | △ いつも短い注記（報告の中身を読めない） |
| 言語ロック: コマンドだけの発言の注記 | ○ | ○ | ○ |
| ターン終了ガード: 宣言で終わった応答を差し戻す | ○ | △ 背景の処理を知れないので、待っているときも 1 回差し戻されうる | ○ |
| ターン終了ガード: 本文の質問を質問ツールへ差し戻す | ○ | ○ ツールが無ければ再回答は本文で可 | ○ |
| 次の手の書式の検査: ブロックの崩れ | ○ | ○ | ○ |
| 次の手の書式の検査: 文だけで勧めたコマンド | ○ | － | － |
| ルーティング判定（記録と表示だけ） | ○ | － | － |
| 質問の検査（足りなければ 1 回差し戻す） | ○ | － | ○ 選択肢の文で判断材料を見る |
| 書き込み時の規約の強制 | ○ | △ 規約を実際に読んだかまでは見ない | △ 同じく見ない。指摘は次のモデル呼び出しで届く。圧縮でやり直さない |
| リース（ビルド・git index・エディタ） | ○ | ○ | ○ |
| セッションの終了時のリースの解放 | ○ | △ 登録済み。`/clear` で走るかは未確認 | － イベントが無い |
| エンジン窓の通知への応答、リースの保持者の宛先名 | ○ | － | － |
| 設定フォルダの自動同期（`dotdir-autosync`） | ○ | ○ | ○ |
| Verse のスタイル検査（セッションの開始時） | ○ | ○ | ○ |
| フックの承認 | 要らない（プラグインに同梱） | 要る（Codex の画面で信頼を承認） | 要らない |

#### Paseo の上で使えるもの

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| LR ピル（ターン終了ガードの判定） | ○ | ○ | ○ |
| QA アシスト（質問の背景・解説・Q&A ログ） | ○ | ○ 答え終わった質問の行も整形する | ○ |
| 推奨コマンドのピル | ○ | ○ | ○ |
| Clear ピル | ○ 同じチャットで `/clear` | △ 履歴を残したまま新しいチャットを開く | △ 同じ |
| `workflow` との連携（作業番号を題名にする） | ○ | ○ | ○ |
| 新規チャットの既定（モード・思考の強さ） | ○ | ○ | ○ |
| エージェント間メッセージの表示 | ○ | △ Paseo の標準の表示 | ○ 専用の行 |
| MCP の状態 | ○ | ○ | △ Antigravity が扱う認証とプラグイン同梱のサーバーは `/mcp` で見る |
| 一時的なエラーからの自動再開 | ○ | － 失敗時のフックが無い | ○ 停止フックが報告した既知のエラー |
| 利用上限からの自動再開、予約投稿 | ○ | ○ | ○ |
| 利用量と稼働状況の表示 | ○ | ○ | ○ |

#### Claude Code だけのもの

| 機能 | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Claude Code の画面に描くもの（コマンドのボタン、質問のペイン、サブエージェントの帯、作業状況の帯、メッセージの行） | ○ | － | － |
| 単体の CLI でのセッションの題名 | ○ | － | － |
| worker の文脈の大きさの見張り | ○ | － | － |
| 過負荷の検出 | ○ | － | － |

Codex と Antigravity で同じものは、Paseo の上なら §6.6 の表示で使える。

### 6.8 Muse の対応範囲と制約

Muse はハーネスと開発環境を兼ねる。選択ファイルで `muse` を明示したときだけ配備する。`init` の初期選択には入れない（ルートがホームそのもので、`~/workspace` の存在は Muse の導入を意味しないため。Muse 未導入の PC で `~/AGENTS.md` や `~/workspace/custom-skills/` を変更対象にしない）。

| 機能 | Muse の対応 |
|---|---|
| 共通パックのスキル | ○ `~/workspace/custom-skills/adf_<pack>_<skill>/`（`SKILL.md` と `skill.yaml`）へ生成し、置き場所から拾われる。登録の手順は無い。名前の変換で別のスキルと衝突する場合（パック `a-b` の `c` とパック `a` の `b-c`、単体スキルとの衝突を含む）と、同梱ファイルに生成物と同名の `skill.yaml` がある場合は、元のスキルを名指しして生成が止まる |
| 単体スキル | ○ `~/workspace/custom-skills/adf_<skill>/` |
| ユーザーへの質問 | △ 選択肢UI（`muse.create_options`）。選択肢はユーザーがそのまま送れる短い返信文にする |
| 役割（サブエージェント） | △ 名前で起動できる登録が無いため、指示文のファイル（`dist/muse/marketplace/plugins/<pack>/agents/<role>.md`）として出し、親エージェントがサブエージェントへ本文を渡す。`access: read-only` は指示であってサンドボックスではない。`model-tier`・`max-turns` は目安として本文に残る |
| 共通ルールと利用者の知識 | ○ `~/AGENTS.md` の管理ブロックへ本文そのもの（Codex と同じ）。パックを増やすと毎回の会話の文脈を圧迫する |
| フック | － 登録手段が無いため、ツール指定の無いもの（全ツール対象の `before-tool`、ターン終了の `stop`）も含めて一切生成しない。生成時の note に、落としたフックの名前が出る |
| 開発環境（表示） | △ パネル（§5.4）は素材のみ。アプリへの登録・常駐表示はできず、スペース・ウィジェット・スケジュールはエージェントが依頼時に作る |

## 7. 確かめた範囲

### 7.1 語の意味

| 語 | 意味 |
|---|---|
| 実測 | 実物のハーネスのセッション、開発環境、外部のツール（UE、Git、Lore）を動かして、結果を見た |
| 自動テスト | ハーネスも開発環境も起動しないテスト、または、生成したプラグインに対する Claude Code の検査コマンド（`claude plugin validate` / `claude plugin test`）だけで確かめた |
| 未確認 | 確かめていない。理由が分かっているものは添える |
| 記録なし | 確かめたかどうかの記録が見つからない |

- 実測は、すべて Windows の PC 1 台で行った。ほかの OS での動作は、どの機能も未確認。
- 「新しいセッション」は、導入したあとに開いたセッションを指す。多くは、依頼を 1 つ渡して終わる非対話のセッションで行った。対話が要るもの（質問ツール、文脈の圧縮、画面の表示）は、この方法では起こせないので、未確認に入っている。
- 「画面での確認」は、利用者が Paseo（PC とスマートフォン）と VS Code の画面を操作して確かめたもの（2026-12-03〜04）。Paseo の上のエージェントは Claude Code で行った。Claude Code 単体の画面（拡張モジュールが描く帯・ペイン・ボタン）は含まない。
- Codex のフックは、どれも `~/.codex/hooks.json` への登録まで。**実際の Codex のセッションで実行されることは、どのフックも未確認**（利用者による信頼の承認が要る）。

### 7.2 共通パックと単体スキル

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| `agent-guards` | Claude Code の新しいセッションで、推測したパスへの待機の拒否、応答の言語のガードの差し戻し、言語ロックのコマンドの応答 | 質問の言語のガード、圧縮の直後の再掲、言語の判定（Python と TypeScript が同じ事例集を走らせる）、言語ロックの拡張モジュール | 質問の言語のガードと再掲の、実際のセッションでの動作。Codex の 3 本のフック。実際の Codex のセッションの記録が、読める形と同じであること。言語ロックが報告へ注記を足すことは、記録なし |
| `auto-resume` | Paseo の上のエージェントを、529 を返す模擬のサーバーへ向けて: 失敗 → 予約 → 待機 → 再開の送信 → 新しいターンの完了。新しいターンの開始による取り消し。連続 3 回のあとの中止。設定で止めているときは送らないこと。429（`rate_limit`）で使用量に使い切りが無いときの短い待ちでの再開。プラグインの読み込み直しのあとの、待機中の再開と予約投稿の復元と送信 | 再開の判断、状態遷移、進行役、失敗の報告。エージェントを閉じたときに予約が消えること。利用上限の判定（報告 × 使用量の表）、リセットまでの待ち（何日先でも）、予約投稿の時刻の解釈・優先・やり直し・上限 | 実際の API の過負荷での動作（模擬のサーバーでは、ハーネスが失敗を呼ぶ語が実際と違いうる）。実際の利用上限でリセットまで待つ経路。再開待ちのピル、その取り消しボタン、通知の画面の表示（予約投稿の画面は §7.4 の `auto-resume-status`） |
| `code-review` | Claude Code の新しいセッションで、`review-code` → 第二意見の判定 → 役割 `design-critic` の起動 → 規定の形式の結果。外部のレビュアーの起動が失敗したときの経路。Codex で、スキルと役割が一覧に出ること、第二意見の判定が役割を返すこと | `peer` パックへの包み（答えの読み替え、`peer` が無いときの役割） | 外部のレビュアーが第二意見を返す経路。`review-design`。Codex でレビューを通すこと |
| `code-style` | 実際のプロジェクト数件での機械判定と、規約のキャッシュの再生成（差分なし）。Claude Code の新しいセッションで、最初の書き込みの拒否 → 規約の読み込み → 書き込みのあとの指摘、`review` → 役割 `reviewer` → ランチャー経由の判定 → 規定の形式の報告 | 書き込み時の強制の拡張モジュール。パックのテスト | `init`・`fix`・`curate` の対話。Codex での動作 |
| `command-buttons` | Claude Code での拡張モジュールの読み込みと検証まで。画面での確認（Paseo）: 勧めたコマンドがピルになり、押すと順に送られること。候補が 2 つ以上なら 1 つのピルが小窓を開き、推奨に印が付き、行を押すと送られること。候補が 1 つなら押すとすぐ実行されること。別のセッションからのメッセージや、ターン終了ガードの差し戻しのあとも勧めが残り、人の発言で消えること | 書式とコマンドの行の読み取り、書式の崩れの判定、拡張モジュール（帯の保持と消去を含む） | Claude Code の画面でのボタンの表示と実行。スマートフォンでのピルと小窓。デーモンの再起動のあとに勧めが戻るか |
| `dotdir-autosync` | Claude Code の新しいセッションのターンの終了で、コミット、push、ログの行、git index のリースの取得 | 実際の Git を一時フォルダで動かすテスト（設定、2 つのガード、手順、ログ、読めないファイル） | Codex のフック。Git のプロセスが動いているかの問い合わせの、実際の動作 |
| `git-workflow` | 導入したランチャーから、初期化とコミット言語のスクリプトが動くこと。Claude Code の新しいセッションで、`commit` → 役割 `committer` → コミットの作成（一時リポジトリ） | シェルスクリプトのテスト | `issue-reply`・`review-pr`・`triage-issue`（GitHub への投稿を伴う）。`init` の対話。Codex での動作。Windows 以外での動作（スクリプトどうしの呼び出しはインタープリタを明示しているので、実行ビットには依らない） |
| `lightweight-router` | Claude Code の新しいセッションで、ターンの終了がローカルの判定係へ問い合わされ、記録と状態ファイルが書かれること、ガードの集計のコマンドの応答。応答の言語のガードと同じ停止を差し戻したとき、両方の理由が 1 回の差し戻しで届くこと。画面での確認（Paseo）: `lr-status` のピルに直近の判定が出ること。スキルを実行したターンで、文の中だけでコマンドを勧めた返答が 1 回差し戻されてブロックで書き直され、`/lr-guard` に件数が出ること | `core/`（判定、判定係との契約、ローカルの判定係、調整できる値、状態ファイル）、拡張モジュール（停止から記録までを通す結合テストを含む）、状態ファイルの片付け | `guardOptions` を実際の設定ファイルに書いたときの動作。判定係を `haiku` にした経路の、実際のセッションでの動作。ローカルの判定係の確率の下限（既定 0.8）が適切かどうか。ルーティング判定の精度 |
| `lore-workflow` | 実際の Lore の作業コピーで、コミット言語の読み取り、状態の表示（読み取りだけ）、Verse の検査（ランチャー → `code-style`）。Claude Code の新しいセッションで、スキル 6 の読み込みと、セッション開始のフックが検査の結果を文脈に足すこと | パックのテスト | `commit`・`sync`・`push`・`export-git` を実際の Lore で通すこと。`init` の対話。Codex での動作 |
| `mcp-status` | 画面での確認（Paseo）: ピルに、そのセッションの MCP サーバーの一覧と接続の可否が出ること。再読み込みのボタンでセッションが再接続すること | 接続の確認（stdio、HTTP、SSE を偽のサーバーで）、Claude Code と Codex の設定からの一覧（TOML の部分パーサーを含む） | Paseo の上の Codex のエージェントでの一覧（画面での確認は Claude のエージェントで行った） |
| `mcp-supervisor` | Claude Code の新しいセッションで、`restart-server` → ランチャー経由の監視役が自分のセッションを特定 → 再起動でサーバーのプロセスが入れ替わること | 直結と監視役越しで、応答がバイト単位で一致すること | Codex でのセッションの特定 |
| `peer` | Claude Code のセッションから、一時の Git プロジェクトで、相手（Codex、Claude Code）× 読み取り / 書き込みの 4 通り: 読み取りはファイルを変えず、書き込みは頼んだ範囲を直し、範囲の外に作られたファイルが報告に出ること。外から止められた依頼の記録が、次の実行で閉じられること。読み取りの依頼でわざと書き込みを頼むと、Codex の相手は起動の引数（`--sandbox read-only`）で上書きも新規作成も拒否され、ファイルが変わらないこと | 相手の選択、設定の読み書きとひな形、起動・記録・無出力での停止・最後の応答の取り出し（偽の相手）、作業依頼の差分の要約（実際の Git）、作業依頼どうしのリース、依頼元のハーネスごとの上書きの解決、振り分けの JSON の読み書き（不正な変更を何も書かずに断ること）。`peer-settings` のサーバー側から一時の設定への読み書き | 読み取りで頼んだ Claude Code の相手が書き込もうとしたときに、起動の引数で止められること（わざと書き込みを頼んでも、相手は計画モードの指示に従ってツールを呼ぶ前に断ったので、権限の層まで届かなかった）。Codex のセッションから Claude Code を相手にすること。相手の中で ADF のフックが走るか。`peer-settings` の画面の表示と操作 |
| `peer-message-view` | Claude Code での拡張モジュールの読み込みと検証まで。画面での確認（Paseo）: メッセージ送信の行が、宛先・本文の冒頭・届いたかの形で描かれること | 要約、拡張モジュール | Claude Code の画面での行の表示 |
| `question-assist` | Claude Code での拡張モジュールの読み込みと検証まで。画面での確認（Paseo）: 質問が出ている間のピルと、前置き・参照された `.ai-work` の項目の表示。解説（`haiku`）を作り、Q&A ログに解説つきで残ること。答え終わった質問の行が、答えと選ばなかった選択肢の形で描き直され、チャットを開き直しても残ること | 質問の検査、参照の抽出、Q&A ログの読み書き、回答の読み取り（結果の文字列の 2 つの前置き、複数選択、自由入力、メモ、読めない形）、解説のモデルの設定の読み書き（無い・壊れた・使えない名前は `haiku`）、拡張モジュール（設定したモデルで呼ぶこと） | Claude Code の画面でのペインの表示。Paseo の設定のタブの表示と操作、`haiku` 以外のモデルでの実際の解説。実際のセッションでの質問の差し戻し。質問の検査と、質問の言語のガードが、同じ質問に当たるときの順序。解説のプロンプト（`explain-prompt.ts`）と表示用の整形（`text-layout.ts`）には、テストが無い |
| `service-status` | Paseo の `provider-status` が読み込まれて動いていること、VS Code の `claude-status-monitor` が導入されていることまで。実際の status.claude.com と status.openai.com と www.githubstatus.com と status.cloud.google.com を `core/` で読めること。画面での確認: Paseo のサイドバーと VS Code のステータスバーに稼働状況が出て、両方が同じ状態を示すこと | `core/`、VS Code 拡張の回帰チェック（状態の集約、過負荷の規則、設定へのフックの足し引き、受け口への通し） | 実際の過負荷の検出 |
| `session-coordination` | Claude Code の新しいセッションで、別のセッションが git index のリースを持つときに `git add` がフックに拒否されること、編集のあとの最終編集時刻の記録、`status` が保持者を表示すること。UE のビルドの間、ビルドとエンジンのリースが保持され、終わると返されること。Paseo の上の Claude Code で、UE のエディタを操作したセッションで `/clear` すると、そのセッションのリースが返され（`events.log` に `retire`）、次のセッションがすぐエディタを操作できること。画面での確認（Paseo）: `session-leases` の一覧（状態・保持者・目的・残り時間）の表示と更新 | 複数のセッションを実際のコマンドラインで演じるシナリオ（リース、8 セッションの同時取得、シェルのフック、素の `git commit` のあとの返却、エディタのフック、エンジン窓、セッションの終了時の返却、人が見る一覧と人による解放）、Windows の PID の生死判定、エンジン窓の拡張モジュール | Plugin Settings > Session Leases からの解放。Codex のフック（会話を消したとき・新しい会話を始めたときの発火を含む）。Codex のシェルから呼ぶスクリプトにセッションの識別子が渡るか（渡らないと、フックが取った git index のリースを、コミットのスクリプトが返せず、期限まで残る）。エディタのフックの、実際のセッションでの発火。セッションを終了したとき（会話を消したときではなく）のフックの発火。素の `git commit` のあとのフックの、実際のセッションでの発火。2 つ以上の実セッションでのエンジン窓の通し。staging からコミットの完了までのリースの受け渡し。実際の UE のビルドどうしの待ち合わせ |
| `unreal-plugin-release` | ランチャー経由のプラグインのビルドの成功（import 表の検査を含む）と、エンジンのリースの保持と返却。Claude Code の新しいセッションで、スキル 8 の読み込みと、`build`・`upload` の最初の手順 | パックのテスト（設定とトークンの置き場所、表示の伏せ字、エンジンのリースを含む） | zip 化、サインインとアップロード、`release` の修正ループ、`bump-version`、`setup` と `init` の対話、複数のエンジン版でのビルド、Codex での動作 |
| `unreal-toolbox` | 一時プロジェクトでの、ランチャー経由のビルドの成功と AutomationTest の実行。Claude Code の新しいセッションで、スキル 8 と役割 4 の読み込み。ルール 3 本が、両方のハーネスの新しいセッションで読まれていること。実際のプラグインのプロジェクトで、エージェントのビルドを Paseo や VS Code の画面から止めると、エージェント側にも中止として伝わること（画面での確認。画面からのビルドは §7.4） | 別のセッションのビルドを待ち合わせて結果を引き継ぐシナリオ、ビルドの停止（実物のプロセスを立てる）、ビルドの状態の読み取り | 役割 `builder` によるビルドの完走。エディタを誰が起動したかを確かめるゲート（確かめられないときに中止する経路だけ見た）。プロジェクトファイルの再生成。Codex での動作。ルールが実際の作業で守られるか。Codex 向けのルール 2 本が、Codex の新しいセッションで読まれること |
| `video-edit` | Claude Code の新しいセッションで、`status` の読み込みと、役割 `build-agent` がランチャーのコマンドでスクリプトを実行すること（存在しないプロジェクトを渡し、エラーで終わるところまで） | なし（パックにテストが無い） | 動画の生成そのもの。Codex での動作 |
| `workflow` | 一時プロジェクトの Claude Code の新しいセッションで、`init` → `status` → `quick-fix`（文書の作成、実装、検証、テスト、完了報告）。外部の作業者の起動。Codex の新しいセッションで、同じスキルが見え、`status` が次の手順を Codex の呼び名で示すこと。`promote-memory` は、手順のとおりに 1 回実行した（スキルとして起動したのではない） | パックのテスト（台帳、作業順、認識同期、移譲、メモリの一覧、題名の判定）、Claude Code 向けのフック 2 本のスクリプト、Paseo の `work-item-title` | `discuss-draft` から `make-report` までの通し。Paseo の上で `work-item-title` がエージェントの名前を変えること。役割 3 本の、実際のセッションでの起動。認識同期。`decide`・`draft-spec`・`plan-work-order`。フック 2 本の、実際のセッションでの発火。UE プロジェクトでの動作。Codex での `promote-memory` の表示 |
| `systematic-debugging`（単体スキル） | 両方のハーネスの置き場所へ導入されること | 正本の検査 | セッションでの使用は、記録なし |

### 7.3 ハーネス固有の層

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| `subagent-monitor` | Claude Code での読み込みと検証まで | 拡張モジュール | 帯とペインの表示 |
| `work-status-band` | Claude Code での読み込みと検証まで | 拡張モジュール | 帯の表示、ビルドの終了のトースト、利用量の取得 |
| `harnesses/claude/core/service-status` | 記録なし | VS Code 拡張の回帰チェックが、サンドボックスの設定ファイルへの足し引きを確かめる | 実際の設定ファイルへの登録 |
| overlay | Claude Code が、生成したプラグインのスキルと役割を認識すること。別の文脈で役割として実行する指定（`code-style` の `review`） | デプロイのテスト | 設定項目を設定画面から変えたときの動作は、記録なし |
| Codex 向けの生成 | 隔離した設定フォルダで、スキルが `<pack>:<skill>` として読まれ、役割が一覧に出ること。実環境の新しいセッションで、`workflow` のスキルが見えること。読み取り専用の役割が、親がサンドボックスなしだと強制されないこと | デプロイのテスト | Paseo の上の Codex のエージェントで、フックが発火すること（Codex をアプリのサーバーとして起動した形で、模擬のモデル提供元に向けたときの発火は実測） |

§4.2 の拡張は、対象のパックの行（§7.2）に含めた。

### 7.4 開発環境の層

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| Paseo プラグイン（15 個とも） | 生成物から読み込まれ、状態が `running` であること。型チェック。4 個（`features-panel`、`question-assist`、`unreal-tasks`、`workspace-bootstrap`）は、変更 → 型チェック → 再読み込みの経路。画面での確認: 13 個（`session-leases` と `peer-settings` を除く）が設定の一覧でエラー無しに有効で、主な表示と操作が動くこと（各パックの行と、この表の下の行）。`claude-status`・`usage-status` のサイドバーの行、`new-chat-defaults` の既定値、`features-panel` の Features と Q&A のパネル、`multi-root` の Folders のパネル、`workspace-bootstrap` のプロジェクトの追加。スマートフォンでの、サイドバーの行とピルの表示 | デプロイのテスト（取り込み、型チェック、読み込み、外すとき） | Plugin Settings > Session Leases からの解放。`peer-settings` の画面。`question-assist` の設定のタブ。スマートフォンでの `command-buttons` の小窓 |
| `workflow-routing` と `command-buttons` の工程の切り替え | なし | 設定の解釈・記法の読み替え・切り替えか新しいチャットかの判定（`routing.ts`）、入力欄の項目とピルの押下が何をするかの判定、`command-buttons` の設定の検査と読み書き。生成物の型チェック | 実際の Paseo での動作すべて: 入力欄の切り替えと表示、新しいチャットのボタン、ピルの押下での切り替えと新しいチャット、設定ファイルの変化が届くこと、以前のホストの設定の書き写し。切り替えたモデルが Claude の `/clear` のあとも残るか |
| `auto-resume-status` | 実行役としての動作（§7.2 の `auto-resume`）。画面での確認: 時計のボタンと予約の画面、`/schedule`、予約のピルと 1 件ずつの取り消し、作業中の予約の扱い（ターンの終わりを待つ / 割り込む）、分割画面での宛先、利用上限のリセットの時刻を選べること、スマートフォンでの時計の画面 | － | 失敗のあとの再開待ちのピル、その取り消しボタン、通知 |
| `unreal-tasks` | 導入したビルドの停止のスクリプトが、ランチャー経由で応答すること。画面での確認: メニューからビルドを始め、ワークスペースの行のバッジに進捗が出て、終わると通知が来ること。別の worktree と一時環境でも同時実行し、実行元の行と上部メニューで各結果、停止、詳細とログの末尾を確認する。エージェントのビルドは、通知を頼まれたときだけ通知されること。VS Code で始めたビルドを Paseo から止められること（逆も） | 記録の `notify` の書き込み（`--notify` の有無、相乗りでの引き上げ、取り消し）と、通知するかの判定（`unreal-toolbox` のテスト） | － |
| VS Code 拡張（8 本とも） | 生成物からパッケージされ、選んだプロファイルへ導入されて、版が一覧に出ること。画面での確認: ウィンドウを再読み込みしたあと、8 本とも起動のエラーなく有効で、利用量・稼働状況・ロゴの表示、リフレクションのマクロの色、保存時のコードスタイルの指摘、HTML の統合ブラウザ、ビルドボタンと進捗と停止、プロジェクトの `tasks.json` からのビルド、複数の UE プロジェクトの選択、Features パネルが動くこと | 生成後の配置に対する回帰チェック（`environments/vscode/tests/`）のうち、認証も実際のプロジェクトも要らない 5 本。どの 5 本かは、記録なし | `ai-usage-status` が共有のキャッシュを読み書きすること（そのチェックは認証情報を読むので、走らせていない） |
| プロファイルの配備 | 設定とキーバインドが、キー単位・規則単位で配備され、再実行で差分が出ないこと | デプロイのテスト | － |
| `vscode-toolbox`（`setup-vscode`） | 両方のハーネスへ導入されること | なし（パックにテストが無い。生成したプロジェクトファイルのチェックは、実際のプロジェクトを与えて走らせるもので、走らせた記録なし） | 新しいセッションでのスキルの実行 |

### 7.5 デプロイと、横断の仕組み

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| 適用・再実行・取り外し・ロールバック | 隔離した設定フォルダで、適用 → 再実行は差分なし → パックを 1 つ外すとその生成物・設定・フック・登録だけが消える → ロールバック → すべて外す。実環境への適用 | デプロイのテスト | 2 つのデプロイを同時に実行したときの動作（排他していない） |
| ルールの管理ブロック | 両方のハーネスの新しいセッションが、ルール 4 本の内容を答えること。スキルと役割の名前が、それぞれのハーネスの呼び名になっていること | デプロイのテスト（ハーネスの拡張のルールが、そのハーネスのブロックにだけ出て、パックを外すと消えること） | ルールが、実際の作業で守られるか |
| 利用者の知識の管理ブロック | 両方のハーネスの新しいセッションが、ルールと教訓の索引を読んでいること（Codex へ索引の本文を写していたころ） | デプロイのテスト（Claude Code には索引を読み込む行、Codex と Copilot CLI には索引を指す 1 行が出ること。Codex の指示ファイルの大きさの知らせ） | Codex と Copilot CLI の新しいセッションが、索引を指す 1 行に従って、作業の前に索引を読むこと |
| ランチャー | 各パックの実測が、ランチャー経由で行われている | デプロイのテスト | Windows 以外 |
| Claude Code が、ほかのエージェント向けの共有のスキルフォルダ（`.agents/skills`）を読まないこと | － | － | セッションでは未確認（実行ファイルの静的な確認と、公式の文書の読み取りだけ）。単体スキルを両方のハーネスの置き場所へ置く根拠になっている |

### 7.6 Antigravity と Paseo での追加対応

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| Antigravity の権限判断 | Windows の `agy` 1.5.25 を ACP で起動し、無害なシェルコマンドを実行。フックなし、出力なし、`ask` では承認要求が届き、`deny` では承認要求を出さず拒否した | ADF のアダプターは拒否だけを出力し、対象外の MCP サーバーの呼び出しでは出力しない | 記憶済みの常時許可がある接続と、Paseo の MCP 承認画面での挙動 |
| Antigravity のルールと言語ガード | `agy` 1.5.25 の一時プロファイルで、グローバルの `AGENTS.md` にだけ置いた識別子をモデルが回答した。実際のセッション記録で、スラッシュコマンドに英語のメタデータが付くことを確認した | 記録とフックの入力から利用者の文だけを判定に使い、コマンドだけなら既定の日本語にする | 修正後の言語ガードによる実セッションの差し戻し |
| Codex・Antigravity のネイティブのフック（ターン終了ガード、書き込み時の規約の強制、Antigravity の質問の検査、サブエージェントへの報告の言語の依頼） | Codex 0.174.0 の非対話のセッション（利用者がフックの信頼を承認したあと、一時プロジェクト）で、規約の対象のファイルへの最初の書き込みの拒否と規約のファイルの記録、書き込みのあとの指摘、宣言で終わった応答の差し戻し（判定係 `local` で判定し、状態ファイルの `guard` に `declare` が書かれる）と、書き直した応答の通過、利用者の言語の記録 | 配布物の実行用ファイルを Node で動かし、各ハーネスの入力の形を与えるテスト（`tests/deploy/test_native_hooks.py`）。Antigravity のアダプターの質問の変換と、文脈の預かりと受け渡し。報告の言語の依頼のフック | Codex のサブエージェントの開始のフックと報告の注記（`wait_agent` の後）、コマンドだけの発言の注記、圧縮のあとのやり直し、Paseo の上の Codex での発火。実際の Antigravity のセッションでの発火。Antigravity の `PreInvocation` の `injectSteps` が、モデルに届くこと（文書の記述だけで確かめた） |
| Paseo の Codex・Antigravity 対応 | － | Antigravity に配布した新規パック・単体スキルの検出、両ハーネスの workflow コマンドと題名、Codex の質問回答の整形、Antigravity の MCP 設定と使用量・再開の判定、LR ガードの実行用ファイルの生成 | 両ハーネスを使った §6.6 の画面操作と、自動再開の一連の動作 |

### 7.7 Muse での追加対応

| 機能 | 実測で確かめたこと | 自動テストだけで確かめたこと | まだ確かめていないこと |
|---|---|---|---|
| Muse ハーネス・パネルの配備 | Linux の VM で authoring パックとパネルを配備し、生成したスキル 7 本がスキルの検索で見つかること、ランチャー経由で authoring のスクリプトが動くこと | デプロイのテスト（生成、初期選択に Muse を含めないこと、パネル依存の検証、スキル名の衝突と `skill.yaml` の上書き防止、フックの note、隔離環境での適用と取り外し） | Muse アプリでの実読み込みとスキルの実行。Windows では隔離環境で配備・取り外しとランチャーの実行を確認済み |

## 8. ADF に入れていないもの

### 8.1 対象外と決めたもの

| 種類 | 理由 | 代わりの置き場所 |
|---|---|---|
| 個人の業務に結び付くパック（業務の時間の記録など） | 業務に固有の名前を含み、公開に向かない | 利用者の個人の環境 |
| コードスタイルの Profile のうち、機械判定と対にならないもの（アセット、UEFN、TypeScript）、Verse の Profile、Profile の持ち主の `INIT.md` | 機械判定と結び付かないものは、同梱しなくても公開物の検査と本文の対応が崩れない。Verse の Profile は、規則の多くが Epic の「Verse Code Style Guide」の規則を書き直したもので、その文書の再配布の条件を確かめられない。持ち主の `INIT.md` は個人用の Copyright の手順を含む。機械判定と対になる 5 つ（`common`、`cpp`、`unreal-cpp`、`unreal-build-rules`、`python`）は、個人とプロジェクトの語を除いて `adf/*` として `code-style` に同梱している（読み取り専用。自動では選ばない） | 利用者が決める場所。既定は `~/.adf/code-style/profiles`。別の場所に置くときは、設定（`~/.adf/config/code-style.json` の `profilesRoot`）に書く |
| 別の製品のリポジトリが正本のもの（エディタを操作する MCP 連携のプラグイン、その結果を描く拡張モジュール、その手引き） | 正本を 2 つにしない。その製品が、自分の展開の手順を持つ | その製品のリポジトリ。ADF の側は、相手が導入されていなくても成り立つ任意の依存として書く（`session-coordination` のエディタのフック、`workflow` と `unreal-toolbox` の役割が使うツール） |
| 利用者の知識とメモリ | 個人のもの | 知識は `~/.adf/knowledge/`（`deploy.md` §4.3.1）。メモリは、各ハーネスの置き場所のまま。`workflow` の `promote-memory` が、承認されたものだけを知識やプロジェクトの文書へ移す |
| 認証情報とトークン | 機密 | `~/.adf/secrets/`（パックが、設定とは別のファイルに置く） |
| 利用者個人の決まりごと（応答の言語、コミットの書き方、権限の運用、承認を求められるコマンドの避け方など） | 個人の好みと運用で、パックのルールにするものではない | 指示ファイルの管理ブロックの外。どのハーネスにも持たせたいものは `~/.adf/knowledge/rules.md` |
| 出典とライセンスを確かめられない単体スキル | 公開物に入れられない | － |
| 再配布の条件を確かめられない資産（ほかのツールが配るスキル、開発環境に同梱のスキル、エディタのテーマの写し、他社のロゴ、会話の記録の抜粋を含む評価データ） | 再配布できない、または条件が分からない | ロゴのフォントだけは、利用者が `~/.adf/assets/` に置けば、VS Code 拡張が `local:` で取り込む |
| 共有メモリの保存基盤（全エージェントが読み書きする共有ファイル、MCP のメモリサーバー） | 同時の更新と、誤った知見の広がりを抑えられない。常駐の仕組みが増える | 昇格の経路だけを持つ（`promote-memory`） |
| あるハーネスのセッションから、特定の別のハーネスの CLI へ任意の作業を渡すスキル | 渡す元と渡す先を名指しするスキルは持たない。ハーネスの組み合わせの数だけ要るため | `peer` の `ask`（読み取り）と `delegate`（書き込み）。相手は利用者の設定で決める。レビューの第二意見と workflow の移譲も同じ設定を使う。Paseo の上で相手と続けて話したいときは、Paseo のスキル（相談役、引き継ぎ）が向く |
| Claude Code のステータスラインと利用量の集計のスクリプト、ターンの停止や権限の要求で OS の通知を出すスクリプト | 使われていない | 利用量は VS Code 拡張 `ai-usage-status` と `work-status-band`、通知は開発環境（Paseo）が出す |

### 8.2 保留しているもの

| 種類 | いまの状態 | 再開の条件 |
|---|---|---|
| ルーティング判定のローカル化（`lightweight-router`） | Claude Code の拡張モジュールの中にあり、既定は記録と表示だけ。判定係を `local` にしても、ローカルで判定されるのはターン終了ガードだけ | 判定をローカルの判定係へ移すことと、実際の精度の測定 |
| ローカルの判定係の確率の下限の見直し | 既定 0.8 のまま。設定（`guardOptions`）で変えられる | 正解のラベルを付けたデータが用意できること |
| 残っている二重実装（タスクの起動、Features の表示用の導出、コマンドの絞り込み、利用量の取得の手順） | Paseo と VS Code、または VS Code と拡張モジュールが、別々に持つ | 形は決めてあり、公開の後に実装する。タスクの起動は、UE の知識をパックのスクリプトへ移す。Features は、パーサーの判定を出力へ移し、`workflow` の `core/` へ出す。コマンドの絞り込みは据え置き、文書を直して §8.3 へ移す。利用量は、新しいパック `usage` の `core/` にキャッシュの形と評価を置き、Paseo も取り込む |
| エディタを誰が起動したかを確かめるゲートの一本化（`unreal-toolbox`） | スキル `build` と役割 `builder` で、未保存のアセットがあるときの振る舞いが違う（尋ねる / 中止する） | 形は決めてあり、公開の後に実装する。ゲートの手順を `references/editor-gate.md` の 1 つにまとめ、スキルと役割はそれを読む。実際のエディタで確かめること |

### 8.3 相手側の制約で進められないもの

| 種類 | 制約 | いまの形 |
|---|---|---|
| ガードを Paseo の側へ置くこと | Paseo のプラグインは、ツール実行の前後、プロンプトの送信、ターンの終了に、同期的に介入できない | ガードは、ハーネスのフックと拡張モジュールに置く。Paseo は表示だけ |
| Codex のセッションの、一時的なエラーからの自動再開 | Codex に失敗時のフックが無く、Paseo に届く失敗は自由文だけで、種別が無い。利用上限は使用量から判定できるので再開する | 一時的なエラーは Codex は対象外（§6.2） |
| `provider-status`、`work-item-title` | 利用量の報告の読み取りと、エージェントの名前の変更は、プラグイン向けの公開の API に無い | プラグインが、デーモンへ自前のクライアントでつなぐ。公開の API ができたら置き換える（`mcp-status` の再読み込みは、公開の API に置き換えた） |
| `multi-root` | フォルダを選ぶダイアログは、プラグイン向けの公開の API に無い | デスクトップアプリが画面に置く、公開されていない入口を使う。公開の API ができたら置き換える |
| `multi-root` の右クリックのメニュー | プラグイン向けの UI にメニューの部品が無い。「エクスプローラーで表示」「既定のアプリで開く」「エディタで開く」も、プラグイン向けの公開の API に無い。Files の作成・名前の変更・複製・削除をするデーモンの呼び出しもプラグインには開かれていない。Files の訳語はアプリに入っていてプラグインからは引けない | メニューは自前で描く。表示・既定のアプリ・エディタは、Paseo 自身のメニューと同じく、デスクトップアプリが画面に置く公開されていない入口（`paseoDesktop.editor` の `listTargets`・`openTarget`・`openDefaultApp`）を使い、既定のエディタは Paseo がブラウザの保存領域に置くキー（`@paseo:preferred-editor:...`）から読む。Paseo の更新で変わったら直す。この入口はアプリが動く PC で働くので、デーモンが別の PC にあると対象が見つからず、失敗を通知する。作成・名前の変更・複製・削除は、Paseo のデーモンと同じ決まり（名前の検査、`git mv`、「copy」の名付け、完全な削除）をプラグインのデーモン側で作り直した。訳語は Files の英語と日本語を写したので、ほかの言語では英語で出る。公開の API ができたら置き換える |
| `multi-root` の「チャットに追加」と添付の検索 | プラグインが入力欄に付けられるのは、自分が登録した添付の種類の項目だけで、Paseo の Files のようにファイルそのものを付ける API は無い。添付の検索の呼び出しには検索語だけが届き、どのワークスペースから開いたかが分からない | ファイルを「Folders」の添付（ルートからのパスと、ファイルのパスを書いた本文）として付ける。付ける先は前に出ているエージェントの入力欄だけで、作り始めのエージェントの入力欄には付けられない（そのときはメニューに出さない）。検索は、Folders のパネルを開いているすべてのワークスペースのルートから、`.git` と `node_modules` を除いて最大 50 件を返す（1.5 秒か 5 万項目で打ち切る）。本体の API が対応したら置き換える |
| ファイルタブを開くこと（`multi-root`、`features-panel`） | ファイルを開く専用の呼び出しが無い。レイアウトの `open` は Paseo 自身のパネル（`paseo/file`）を開けるが、その値（`path`、`lineStart`、`lineEnd`）は SDK の型定義に無い | アプリの実装から読んだ値で開く（共有コード `file-tab`）。Paseo の更新で値が変わったら直す。ファイルタブは 2 行以上の範囲なら選択するが、1 行だけではカーソルを置くだけなので、`features-panel` の 1 行の項目は選択されない（次の行まで広げると項目でない行も選ばれるため、広げない）。本体が 1 行の選択に対応したら選択する |
| Explorer の既定のタブ（`workspace-bootstrap`、`multi-root`、`features-panel`） | Explorer の既定のタブ（Files と Changes）は Paseo のアプリに直書きで、プラグインから既定のタブを指定する API も、タブを閉じる API も無い。プラグインが開けるのは自分のパネルだけで、開くとそのワークスペースへ画面が移る。ワークスペースを開いたことを知る手段も無い | Files と Changes は消せないので、`workspace-bootstrap` が作ったワークスペースにだけ、Folders と Q&A を足して開く（タブは 4 つ、Folders が前）。既存のワークスペースは変えない。本体への要望（既定のタブの指定か、タブを閉じる API）が通れば置き換える |
| `features-panel` の次の手のボタン | プラグインは、新しいエージェントの下書きのタブ（`paseo/draft`）を開けず、下書きの入力欄にも外から触れない | ボタンを押すと、プロンプトを渡さずにエージェントを作ってタブを開き、入力欄にコマンドを置く（送るのは人が Enter で）。プロバイダー・モデル・モード・推論の強さは、同じワークスペースで最後に動いたエージェントに合わせ、無ければ Claude の既定のモデルを Auto・High で使う。押した時点でエージェントができるので、送らずにやめると空のエージェントが残る。横の小さなボタンはコマンドをコピーする。本体が下書きを開く API を出したら、下書きに置き換える |
| Codex の質問ツール | 停止フックでは利用可否が分からない | セッションで使える質問ツールを優先し、無ければ本文で聞く（§6.1） |
| 拡張モジュールからのファイルの削除 | 拡張モジュールが使えるファイルの操作に、削除が無い | 古い状態ファイルの片付けは、パックのスクリプトをランチャー経由で実行する（`conventions.md` §8.5） |

### 8.4 入れていないが、理由の記録が無いもの

次のものは ADF に無い。入れないと決めた記録も、入れる予定の記録も見つからない（記録なし）。

- 拡張モジュールとフックの書き方をまとめた、ハーネス固有の技術文書

## 9. この文書の保ち方

- パック、プラグイン、拡張を足す・外すときは、§2〜§5 の表を合わせて直す。Claude Code と Codex の列は、`generate` の結果（プラグインの一覧と、外したフックの名前）と突き合わせる。
- ハーネスに無い仕組みを使う機能を足したら、§6.2 に「共通化していない理由」と「再開の条件」を書く。
- §7 は、確かめたことだけを「実測」へ移す。自動テストが通ったことを、実測の欄に書かない。
- ハーネスや開発環境の版を上げたら、§6 と §8.3 の制約がまだ成り立つかを確かめる。
