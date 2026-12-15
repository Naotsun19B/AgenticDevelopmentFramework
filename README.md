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

**AgenticDevelopmentFramework（ADF）** は、AI のコーディングエージェントと使うスキル・サブエージェント・フック・ルール・エディタとの連携を、**ハーネスに依存しない 1 つの正本**で持ち、そこから各エージェントのハーネスと開発環境が必要とするものを生成して導入するフレームワークです。

- **1 つの正本から複数のハーネスへ** — `plugins/` の共通パックを Claude Code、Codex、Google Antigravity、Muse 用に生成します。ハーネスに仕組みが無いところは、取り繕わずに差として記録します。対応範囲は [機能対応表](docs/features.md) に記載しています。
- **開発環境にも** — 同じパックが、共有の `core/` モジュールを通して Paseo のプラグインと VS Code の拡張にも使われ、Muse 向けにはスペースやウィジェットを作る素材（パネル）として出せるので、ビルドの状態や機能の一覧はどこで見ても同じ読み方になります。
- **安全なデプロイ** — デプロイのツールは、正本を検査し、何が変わるかを示し、自分が所有していないファイルは上書きせず、直前の変更を戻すことも、入れたものをすべて外すこともできます（[デプロイ](docs/deploy.md)）。
- **日々のエージェントの作業のためのパック** — 設計からテストまでを文書で進める作業フロー、別のエージェントの第二意見を交えた多観点のコードレビュー、コードスタイルの強制、コミットの補助、セッション間の協調、エージェントの既知の失敗を止めるガード、Unreal Engine の開発支援（[パック](#パック)）。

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

導入したものは、リポジトリではなく、ユーザーデータ領域（既定は `~/.adf`）に作った複製から動きます。リポジトリを読むのは、次に適用するときだけです。

## 動作環境

| 要るもの | 条件 |
|---|---|
| OS | **Windows で確かめた**（PC 1 台）。macOS と Linux は、どの機能も確かめていない |
| Python | 3.12 以降（標準ライブラリだけで動く）。`python` と `python3` のどちらの名前でもよい（デプロイが、動く方を探して使う） |
| Git | 必須（Windows では、パックのシェルスクリプトを Git 付属のシェルで実行する） |
| Node.js | パックの `.js` / `.ts` のスクリプト、Paseo のプラグイン、VS Code の拡張に必要 |
| ハーネス | Claude Code、Codex CLI、Google Antigravity CLI、Muse のうち、導入するもの |
| 開発環境（任意） | Paseo、VS Code 1.70 以降、Muse（パネルは素材のみで、アプリへの登録はできない） |

- デプロイと、多くの共通パックは、OS に依存しない書き方にしてある（Python の標準ライブラリ、インタープリタを明示したスクリプトの呼び出し）。ただし、Windows 以外では動かしていない。
- `unreal-toolbox`、`unreal-plugin-release`、`lore-workflow` は、Windows の Unreal Engine（と UEFN）を前提に書いている。
- 自動テストが通ることと、開発環境の全体が動くことは別。機能ごとに、どこまで確かめたかは [機能対応表 → 確かめた範囲](docs/features.md#7-確かめた範囲) にある。

詳しくは [セットアップ → 前提](docs/setup.md#1-前提) を参照してください。

## インストール

```bash
git clone https://github.com/Naotsun19B/AgenticDevelopmentFramework.git
cd AgenticDevelopmentFramework
python deploy/adf_deploy.py validate         # 正本の検査だけ。何も書かない
python deploy/adf_deploy.py init             # 導入対象の選択ファイルを作る（~/.adf/config/deploy.json）
python deploy/adf_deploy.py apply --dry-run  # 何が変わるかを表示する
python deploy/adf_deploy.py apply            # 導入する
```

適用の前に、選択ファイルを編集して、導入するハーネス・開発環境・パックを選びます。更新、パックの追加と削除、戻し方、復旧は [セットアップ](docs/setup.md) にあります。

## ドキュメント

| ドキュメント | 内容 |
|---|---|
| [セットアップ](docs/setup.md) | 導入・更新・復旧を、手を動かす順に |
| [デプロイ](docs/deploy.md) | デプロイのツールが何を生成し、どこへ置き、何を所有するか |
| [規約](docs/conventions.md) | パック・スキル・役割・フック・`core/` の書き方。`validate` が検査する |
| [機能対応表](docs/features.md) | 機能を層ごとに並べ、どのハーネスと開発環境で使えるか、どこまで確かめたか |

## パック

各パックの詳しい説明は、パックのフォルダの中の `README.md` にあります。

| パック | 何をするか |
|---|---|
| [agent-guards](plugins/agent-guards/README.md) | エージェントの既知の失敗をその場で止める（推測したパスへの待機、応答と質問の言語の崩れ） |
| [authoring](plugins/authoring/README.md) | 著者が伝えたいこと（主張・熱量・確信度・公開範囲）を仕様として記事を構成・執筆・推敲し、独立レビューで意図が薄まっていないかを確かめる |
| [auto-resume](plugins/auto-resume/README.md) | API の一時的なエラーや利用上限で止まったターンを再開する。チャットの予約投稿 |
| [code-review](plugins/code-review/README.md) | 設計書とコードの多観点レビュー。第二意見を反証役の役割か別のエージェントから得る |
| [code-style](plugins/code-style/README.md) | コードスタイルの Profile をプロジェクトへ展開し、実装・監査・修正で同じ規約を使う |
| [command-buttons](plugins/command-buttons/README.md) | 次に勧めるコマンドの書式を決め、押せるボタンにする |
| [dotdir-autosync](plugins/dotdir-autosync/README.md) | Git で管理している設定フォルダを、ターンの終了時にコミット・push する。秘密情報は外す |
| [git-workflow](plugins/git-workflow/README.md) | staged の内容だけのコミット、リポジトリの初期化、GitHub の issue と PR の操作 |
| [lightweight-router](plugins/lightweight-router/README.md) | ターン終了ガードと、次の手の書式の検査。ルーティング判定は記録と表示だけ |
| [lore-workflow](plugins/lore-workflow/README.md) | UEFN の Lore の作業フロー（除外設定、コミット、状態、sync / push、Git への書き出し）と Verse のスタイル検査 |
| [mcp-status](plugins/mcp-status/README.md) | MCP サーバーへの接続を確かめる |
| [mcp-supervisor](plugins/mcp-supervisor/README.md) | stdio の MCP サーバーを無加工で中継し、セッションの中から再起動できるようにする |
| [peer](plugins/peer/README.md) | 別のエージェントや CLI に、提供者を名指しせずに第二意見（読み取り専用）や作業を頼む |
| [peer-message-view](plugins/peer-message-view/README.md) | セッション間メッセージを、宛先・本文・配達の結果として描き直す |
| [question-assist](plugins/question-assist/README.md) | エージェントの質問を検査し、背景を示し、質問と回答を記録する |
| [service-status](plugins/service-status/README.md) | モデル提供元の障害状況（公式のステータスページと、手元で観測した過負荷）を監視する |
| [session-coordination](plugins/session-coordination/README.md) | 同じリポジトリを触るセッションの協調（ビルド・git index・エディタのリース、エンジン窓） |
| [unreal-plugin-release](plugins/unreal-plugin-release/README.md) | UE プラグインを複数のエンジン版でビルドし、zip 化・アップロード・版の更新を行う |
| [unreal-toolbox](plugins/unreal-toolbox/README.md) | UE の開発支援（ビルド、AutomationTest、エンジンソースの調査、API の履歴、Clang 向けの検査） |
| [video-edit](plugins/video-edit/README.md) | 台本から公開準備までの動画編集のパイプライン |
| [workflow](plugins/workflow/README.md) | 設計 → 実装 → テスト → 完了処理を、プロジェクトの `.agents/workflow/`（旧 `.ai-work/`）の文書で進める |

Claude Code の画面に結び付くパック: [subagent-monitor](harnesses/claude/packs/subagent-monitor/README.md)、[work-status-band](harnesses/claude/packs/work-status-band/README.md)。
単体スキル `systematic-debugging` は第三者の成果物で、出典とライセンスは [`skills/systematic-debugging/ORIGIN.md`](skills/systematic-debugging/ORIGIN.md) にあります。

## ライセンス

ADF は [MIT License](LICENSE) で提供します。

第三者の成果物は、それぞれのライセンスに従います。`skills/systematic-debugging/` は [obra/superpowers](https://github.com/obra/superpowers) に由来します（MIT。同梱の `LICENSE.txt` を参照）。

## 作者

[Naotsun](https://twitter.com/Naotsun_UE)
