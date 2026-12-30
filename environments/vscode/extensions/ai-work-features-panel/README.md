# AI Work Features Panel（`ai-work-features-panel` / VS Code 拡張）

プロジェクト内の `.agents/workflow/features`（旧 `.ai-work/Features`）にある機能ごとの進捗・判断数・振る舞い仕様書リンク・Q&A 記録を 1 つのパネルに一覧表示する VS Code 拡張機能です。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `common`
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **機能一覧パネル:** `workflow` パックの `core/ai-work-parser.js` を使って各機能の Tasks / Checks の進捗、Decisions の件数（人の対応待ち件数を含む）、生成された Behavior 文書へのリンクを表示します。
- **Q&A ログ連携:** 機能ごとに `question-assist` が記録した質問・回答ログへのリンクを表示し、サイドバービューから確認できます。
- **エディタタイトルボタン:** workflow 機能が存在するワークスペースでは、エディタタイトルバーのアイコンからパネルを開けます。

## コマンド

- `AI Work: Open Features Panel`
- `AI Work: Refresh Features Panel`

## 関連ドキュメント

- [workflow パックの README](../../../../plugins/workflow/README.md)
- [question-assist パックの README](../../../../plugins/question-assist/README.md)
