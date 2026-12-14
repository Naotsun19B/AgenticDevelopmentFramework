# github-actions

GitHub CLI を通じて GitHub Actions を操作する。ハーネスへの登録が不要な `core/` だけのパック。
`actions.ts` がリポジトリの検出と GitHub への問い合わせを、`runs.ts` が実行状態の選択と進捗の整形を担う。

## Paseo で使う

1. デーモンを動かす環境で Git と GitHub CLI を使えるようにし、`gh auth login` で認証する。
2. ADF の `deploy.json` の `environments.paseo.plugins` に `github-actions` を追加し、デプロイする。
3. github.com を `origin` に持ち、直下の `.github/workflows/` に YAML があるワークスペースを開く。
   GitHub に登録されたワークフローをヘッダーの GitHub Actions から選ぶ。同名の場合はパスも表示する。

- **Run** でブランチ名かタグ名と、必要なら文字列の入力値（例 `{"version":"1.0"}`）を指定する。
  Run workflow を押すと、指定したリモートの ref でワークフロー全体を実行する。
  既定ブランチでの `workflow_dispatch` の設定と Actions の書き込み権限が必要。入力欄に秘密情報は入れない。
- **Logs** でそのワークフローの直近30件から実行を選び、ジョブとステップを確認する。
  一覧の各行の右端にある外部リンクアイコンか、詳細の **Open on GitHub** を押すと、その実行の GitHub ページを開く。
  完了後はログ末尾32,000文字を表示する。CLI 出力が16 MiB を超える場合やログの保存期限が切れた場合は取得できない。
- ワークスペース行にはリポジトリの直近30件のうち実行中を優先して1件表示する。
  結果のバッジを押すと、表示中の実行の GitHub ページを開く。
  更新間隔は実行中と履歴の表示中が約15秒、待機中の一覧は約90秒。
