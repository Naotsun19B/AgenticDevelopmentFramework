[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
[![X (formerly Twitter) Follow](https://img.shields.io/twitter/follow/Naotsun_UE?style=social)](https://twitter.com/Naotsun_UE)

> [!NOTE]
> **For English speakers:** ADF is a Japanese-first framework. The documentation is in Japanese only, and so are
> the skill instructions, the rules, the document templates the agents fill in, and the documents they produce.
> Several features also depend on the Japanese text itself: the turn-ending and question guards judge Japanese
> sentence endings, and the workflow tools and panels read the Japanese headings of the `.ai-work/` documents.
> Translating the skills alone would quietly break them.
> ADF is released under the MIT License, so you are welcome to fork it and have an AI agent produce an English
> version; keep the Japanese strings the code reads and the skills that write them in step when you do.

# AgenticDevelopmentFramework

<!--ts-->
   * [概要](#概要)
   * [動作環境](#動作環境)
   * [インストール](#インストール)
   * [ドキュメント](#ドキュメント)
   * [パック](#パック)
   * [ライセンス](#ライセンス)
   * [作者](#作者)
<!--te-->

## 概要

**AgenticDevelopmentFramework（ADF）** は、AI コーディングエージェント向けのスキル・サブエージェント・フック・ルール・エディタ連携を、**ハーネスに依存しない 1 つの正本**で管理し、各ハーネスや開発環境に必要な構成を生成・導入するフレームワークです。

- **1 つの正本から複数のハーネスへ** — `plugins/` の共通パックから、Claude Code・Codex・Google Antigravity・Muse 向けの構成を生成します。ハーネス側に仕組みがない機能は、無理に取り繕わず差分として記録します。対応範囲は [機能対応表](docs/features.md) を参照してください。
- **開発環境にも展開** — 同じパックを共有の `core/` モジュール経由で Paseo プラグインや VS Code 拡張にも利用でき、Muse 向けにはスペースやウィジェットを作成するための素材（パネル）として出力できます。そのため、ビルド状態や機能一覧はどの環境で見ても一貫した表示になります。
- **安全なデプロイ** — デプロイツールは正本の検証や変更内容の事前確認を行い、自身が管理していないファイルは上書きしません。直前の変更のロールバックや一括アンインストールにも対応しています（[デプロイ](docs/deploy.md)）。
- **日々のエージェント作業を支えるパック** — 設計からテストまでを文書ベースで進める作業フロー、別エージェントの第二意見を交えた多観点レビュー、コードスタイルの強制、コミット補助、セッション間の協調、既知の失敗を防ぐガード、Unreal Engine 開発支援などを備えています（[パック](#パック)）。

### 構成

```mermaid
flowchart LR
    Sources["中立の正本<br/>plugins/ · skills/"]
    Harness["ハーネス固有の層<br/>harnesses/claude · harnesses/codex · harnesses/antigravity · harnesses/muse"]
    Env["開発環境<br/>environments/paseo · environments/vscode · environments/muse"]
    Deploy["deploy/adf_deploy.py<br/>validate · generate · apply"]
    Targets[("Claude Code · Codex · Antigravity · Muse<br/>Paseo · VS Code")]

    Sources --> Deploy
    Harness --> Deploy
    Env --> Deploy
    Deploy -->|生成したプラグイン・フック・ルール| Targets
```

導入されたファイルはリポジトリ本体ではなく、ユーザーデータ領域（既定では `~/.adf`）に作成された複製から動作します。リポジトリが参照されるのは、次にデプロイを適用するときだけです。

## 動作環境

| 必要な環境 | 条件 |
|---|---|
| OS | **Windows で動作確認済み**（PC 1 台）。macOS と Linux は未検証です |
| Python | 3.12 以降（標準ライブラリのみで動作）。`python` と `python3` のどちらでも構いません（デプロイ時に動作する方を自動検出します） |
| Git | 必須（Windows では、パックのシェルスクリプトを Git 付属のシェルで実行します） |
| Node.js | パックの `.js` / `.ts` スクリプト、Paseo プラグイン、VS Code 拡張の実行・ビルドに必要です |
| ハーネス | Claude Code、Codex CLI、Google Antigravity CLI、Muse のうち導入するもの |
| 開発環境（任意） | Paseo、VS Code 1.70 以降、Muse（パネルは素材のみで、アプリへの登録はできません） |

- デプロイツールおよび多くの共通パックは、OS に依存しない書き方（Python 標準ライブラリの利用、インタープリタを明示したスクリプト呼び出し）を採用しています。ただし、Windows 以外での動作は未検証です。
- `unreal-toolbox`、`unreal-plugin-release`、`lore-workflow` は、Windows 環境の Unreal Engine（および UEFN）を前提としています。
- 自動テストが通ることと、開発環境全体で動作することは別です。各機能の検証状況は [機能対応表 → 確かめた範囲](docs/features.md#7-確かめた範囲) を参照してください。

詳しくは [セットアップ → 前提](docs/setup.md#1-前提) を参照してください。

## インストール

```bash
git clone https://github.com/Naotsun19B/AgenticDevelopmentFramework.git
cd AgenticDevelopmentFramework
python deploy/adf_deploy.py validate         # 正本の検証のみ行います（ファイルは変更しません）
python deploy/adf_deploy.py init             # 導入対象の選択ファイルを作成します（~/.adf/config/deploy.json）
python deploy/adf_deploy.py apply --dry-run  # 変更内容を事前に確認します
python deploy/adf_deploy.py apply            # 導入を適用します
```

適用する前に選択ファイルを編集し、導入するハーネス・開発環境・パックを選びます。更新、パックの追加・削除、ロールバック、復旧手順は [セットアップ](docs/setup.md) を参照してください。

導入する機能を [プリセット](docs/setup.md#プリセットで導入対象を管理する) として保存できます。`python deploy/adf_deploy.py preset save personal --edit` で選択し、`python deploy/adf_deploy.py apply --preset personal --dry-run` で適用予定を確認できます。

## ドキュメント

| ドキュメント | 内容 |
|---|---|
| [セットアップ](docs/setup.md) | 導入・更新・復旧の手順書 |
| [デプロイ](docs/deploy.md) | デプロイツールが何を生成し、どこに配置し、どの範囲を管理するかの仕様 |
| [規約](docs/conventions.md) | パック・スキル・役割・フック・`core/` の記述規約（`validate` の検査対象） |
| [機能対応表](docs/features.md) | 層ごとの機能一覧と、各ハーネス・開発環境での対応状況および検証範囲 |
| [UnrealCodeGraph 設定](docs/unreal-code-graph.md) | UE プロジェクトごとの UCG 専用 MCP・自動索引更新・測定の手順 |
| [Paseo で Code Graph を開く](docs/paseo-code-graph.md) | Paseo のネイティブ Code Graph パネルの登録・操作・端末間履歴共有・AI 連携 |

## パック

各パックの詳細は、それぞれのフォルダにある `README.md` を参照してください。

| パック | 概要 |
|---|---|
| [agent-guards](plugins/agent-guards/README.md) | エージェントの既知の失敗をその場で防ぎます（推測したパスへの待機、応答・質問言語の崩れなど） |
| [authoring](plugins/authoring/README.md) | 著者が伝えたいこと（主張・熱量・確信度・公開範囲）を仕様として記事を構成・執筆・推敲し、独立レビューで意図が薄まっていないかを確認します |
| [auto-resume](plugins/auto-resume/README.md) | API の一時エラーや利用上限で停止したターンを自動再開します。チャットの予約投稿にも対応します |
| [code-review](plugins/code-review/README.md) | 設計書やコードを多観点でレビューします。第二意見は反証役のサブエージェントまたは別エージェントから取得できます |
| [code-style](plugins/code-style/README.md) | コードスタイルの Profile をプロジェクトに展開し、実装・監査・修正で同じ規約を適用します |
| [command-buttons](plugins/command-buttons/README.md) | 次に推奨するコマンドの書式を定め、クリックで実行できるボタンとして表示します |
| [debugging](plugins/debugging/README.md) | バグ・テストやビルドの失敗の原因を、直す前に突き止める手順を提供します |
| [dotdir-autosync](plugins/dotdir-autosync/README.md) | Git 管理している設定フォルダをターン終了時に自動でコミット・push します（秘密情報は除外） |
| [git-workflow](plugins/git-workflow/README.md) | stage 済みの変更のみを対象にしたコミット、リポジトリの初期化、GitHub の issue / PR 操作を支援します |
| [github-actions](plugins/github-actions/README.md) | GitHub Actions のワークフローを検出し、手動実行や履歴・進捗・ログの取得を行います |
| [lightweight-router](plugins/lightweight-router/README.md) | ターン終了ガードおよび推奨コマンド書式の検査を行います（ルーティング判定は記録と表示のみ） |
| [lore-workflow](plugins/lore-workflow/README.md) | UEFN の Lore 作業フロー（除外設定、コミット、状態確認、sync / push、Git 書き出し）と Verse のスタイル検査を行います |
| [mcp-status](plugins/mcp-status/README.md) | MCP サーバーへの接続状態を確認します |
| [mcp-supervisor](plugins/mcp-supervisor/README.md) | stdio の MCP サーバーを無加工で中継し、セッション内から再起動できるようにします |
| [media-player](plugins/media-player/README.md) | 動画・音声のプレビューや再生速度・読み込み条件を扱います |
| [peer](plugins/peer/README.md) | 別のエージェントや CLI に、提供元を名指しせずに第二意見（読み取り専用）や作業を依頼します |
| [peer-message-view](plugins/peer-message-view/README.md) | セッション間メッセージを、宛先・本文・配達結果として分かりやすく表示します |
| [question-assist](plugins/question-assist/README.md) | エージェントの質問を検査し、背景情報の表示や質問・回答の記録を行います |
| [service-status](plugins/service-status/README.md) | モデル提供元の障害状況（公式ステータスページおよびローカルで観測した過負荷）を監視します |
| [session-coordination](plugins/session-coordination/README.md) | 同じリポジトリを扱う複数セッション間で協調します（ビルド・git index・エディタのリース、エンジン窓） |
| [todo](plugins/todo/README.md) | TODO、添付ファイル、タグ、期日、通知状態を管理します |
| [unreal-plugin-release](plugins/unreal-plugin-release/README.md) | UE プラグインを複数のエンジンバージョンでビルドし、zip 化・アップロード・バージョン更新を行います |
| [unreal-toolbox](plugins/unreal-toolbox/README.md) | UE 開発を支援します（ビルド、AutomationTest、エンジンソース調査、API 履歴、Clang 向け静的解析、UnrealCodeGraph 連携） |
| [usage-analytics](plugins/usage-analytics/README.md) | Claude Code や Codex のローカル履歴から、利用量や活動状況を集計します |
| [video-edit](plugins/video-edit/README.md) | 台本作成から公開準備までの動画編集パイプラインを支援します |
| [workflow](plugins/workflow/README.md) | 設計・実装・テスト・完了処理を、プロジェクトの `.agents/workflow/`（旧 `.ai-work/`）の文書で進めます |

Claude Code の画面に結び付くパック: [subagent-monitor](harnesses/claude/packs/subagent-monitor/README.md)、[work-status-band](harnesses/claude/packs/work-status-band/README.md)

## ライセンス

ADF は [MIT License](LICENSE) のもとで提供されます。

第三者の成果物はそれぞれのライセンスに従います。`plugins/debugging/skills/systematic-debugging/` は [obra/superpowers](https://github.com/obra/superpowers) を元に書き直したものです（MIT License。同梱の [`ORIGIN.md`](plugins/debugging/skills/systematic-debugging/ORIGIN.md) と [`LICENSE.txt`](plugins/debugging/skills/systematic-debugging/LICENSE.txt) を参照してください）。

## 作者

[Naotsun](https://twitter.com/Naotsun_UE)
