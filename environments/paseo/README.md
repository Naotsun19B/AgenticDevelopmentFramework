# Paseo environment

ADF が [Paseo](https://paseo.sh/) 向けに提供するプラグイン、暫定パッチ、共有モジュールの配置場所です。導入対象は `~/.adf/config/deploy.json` の `environments.paseo.plugins` で選択し、`deploy/adf_deploy.py apply` で配備します（[デプロイ手順](../../docs/deploy.md)）。

## プラグイン一覧（`plugins/`）

| プラグイン | 概要 |
|---|---|
| [android-downloads](plugins/android-downloads/README.md) | Android 版 Paseo のキャッシュに出力されたファイルを端末の任意フォルダへ保存します |
| [auto-resume-status](plugins/auto-resume-status/README.md) | 一時エラーや利用上限で停止したターンの自動再開と、チャットの予約投稿を実行・表示します |
| [command-buttons](plugins/command-buttons/README.md) | 確定した返信の推奨コマンド・シェルブロックに実行ボタンを表示し、Clear ピルを提供します |
| [copilot-quotas](plugins/copilot-quotas/README.md) | GitHub Copilot のプラン上限がある利用枠を使用量情報源として Paseo に追加します |
| [features-panel](plugins/features-panel/README.md) | ワークスペースの workflow 文書一覧と Q&A ログ検索パネルを表示します |
| [github-actions](plugins/github-actions/README.md) | GitHub CLI で GitHub Actions のワークフロー実行・履歴・ログを確認します |
| [lr-status](plugins/lr-status/README.md) | Lightweight Router のターン終了ガードおよびルーティング判定を入力欄上のピルに表示します |
| [mcp-status](plugins/mcp-status/README.md) | 選択中チャットが読み込む MCP サーバー一覧・接続可否の確認、有効化切替、再起動を行います |
| [media-player](plugins/media-player/README.md) | Explorer から動画・音声をプレビューし、再生速度・ループ・フレームのチャット添付に対応します |
| [multi-root](plugins/multi-root/README.md) | ワークスペースと追加フォルダを 1 つのツリーに表示し、Git 状態の色分け・ファイル操作を行います |
| [new-chat-defaults](plugins/new-chat-defaults/README.md) | 新規チャットの下書きに、提供元ごとの既定モードと思考の強さ（Effort）を初回適用します |
| [paseo-updater](plugins/paseo-updater/README.md) | Paseo の新しい版を知らせ、選んだ AI による隔離環境での検査を経て、本番を自動で切り替えます |
| [peer-message-view](plugins/peer-message-view/README.md) | セッション間メッセージ送信のタイムライン行を、宛先・本文・配達結果として見やすく描き直します |
| [plugin-settings](plugins/plugin-settings/README.md) | ADF が Paseo に追加した各機能の設定を 1 画面に集約して表示・編集します |
| [resource-control](plugins/resource-control/README.md) | Windows で ADF のビルドと AutomationTest の CPU 上限・優先度を調整します |
| [provider-status](plugins/provider-status/README.md) | PC のサイドバー下部とスマホのプラグイン欄に提供元ごとの利用枠ゲージと公式障害状況を表示します |
| [question-assist](plugins/question-assist/README.md) | 質問待機中の背景表示・解説生成・Q&A ログ記録と、回答済み質問行の整形を行います |
| [todo-panel](plugins/todo-panel/README.md) | デーモン内で共有する TODO、添付ファイル、タグ、期日通知を管理します |
| [unreal-code-graph](plugins/unreal-code-graph/README.md) | UnrealCodeGraph の索引を閲覧し、シンボル参照を未送信下書きへ共有します（[English](plugins/unreal-code-graph/README.en.md)） |
| [unreal-tasks](plugins/unreal-tasks/README.md) | UE プロジェクトのビルド・AutomationTest の進捗表示とタスク実行メニューを提供します |
| [usage-analytics](plugins/usage-analytics/README.md) | ローカル履歴から利用量集計・週次枠予測・Development Wrapped を表示します（[English](plugins/usage-analytics/README.en.md)） |
| [work-item-title](plugins/work-item-title/README.md) | workflow スキルの引数にある作業番号（B-### / D-### 等）をエージェント名に自動設定します |
| [workflow-routing](plugins/workflow-routing/README.md) | workflow スキルごとに設定したモデル・提供元へ送信前に自動で切り替えます |
| [workspace-bootstrap](plugins/workspace-bootstrap/README.md) | 新規追加したプロジェクトのワークスペースを自動作成し、Folders と Q&A パネルを開きます |

## その他のディレクトリ

- `patches/`: 本家 Paseo 向けの暫定パッチとプロバイダー別統合版（[パッチ一覧](patches/README.md)）
- `shared/`: 複数プラグインで取り込む共有モジュール
- `tests/`: Paseo プラグインの自動テスト
- `updater/`: Paseo の新しい版を隔離環境で検査し、本番を切り替える道具（[手順](updater/README.md)）
- `tools/`: デプロイ時にプラグインを配置するための補助スクリプト
