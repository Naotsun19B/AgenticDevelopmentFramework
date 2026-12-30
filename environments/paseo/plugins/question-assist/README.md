# Question Assist（`question-assist` / Paseo プラグイン）

エージェントが質問で待機している間に質問の背景・参照文書・解説・追加質問を表示し、回答後はタイムライン上の質問行を見やすく整形する Paseo プラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **対象エージェント:** Claude Code、Codex、Antigravity（Paseo が質問イベントを受け取ったときに動作）
- **導入:** `~/.adf/config/deploy.json` の `packs` に `question-assist`、`environments.paseo.plugins` に `question-assist` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **質問待機中の背景ペイン:** エージェントが質問で待機している間に入力欄上のピルから背景パネルを開けます。直前の説明、参照先の `.agents/workflow/`（旧 `.ai-work/`）項目、要求時のみ生成する AI 解説、および追加質問を表示します。
- **解説モデルの設定:** 解説や追加質問に使用するモデルは **Plugin Settings → Question Assist**（`~/.adf/config/question-assist.json`、既定は `haiku`）で変更できます。Claude Code 拡張モジュールも同じ設定ファイルを参照します。
- **回答済み質問行の整形:** 回答後は、問ごとの見出し・質問文・選択した回答と説明・メモとして描き直し、未選択の選択肢は折りたたみます。未回答の場合は理由を表示し、生の結果も確認できます。
- **Q&A ログ連携:** 記録された Q&A ログは `features-panel` の Q&A パネルから検索・閲覧できます。

## 関連ドキュメント

質問検査・参照抽出・Q&A ログの詳細は [question-assist パックの README](../../../../plugins/question-assist/README.md) を参照してください。
