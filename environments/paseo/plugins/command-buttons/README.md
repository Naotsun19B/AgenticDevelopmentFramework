# Command Buttons（`command-buttons` / Paseo プラグイン）

確定したエージェントの返信に含まれる推奨コマンドブロック（`【次の推奨コマンド】` / `【ほかの候補】`）やシェルブロックに実行・コピーボタンを表示し、クリックで順次実行できる Paseo プラグインです。会話クリア用の Clear ピルも提供します。

## 要件と導入

- **Paseo:** 0.21.3 以降
- **対象エージェント:** Claude Code、Codex、Antigravity
- **導入:** `~/.adf/config/deploy.json` の `packs` に `command-buttons`、`environments.paseo.plugins` に `command-buttons` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **推奨コマンドの実行・コピー:** `【次の推奨コマンド】` はブロック全体を上から順に実行し、`【ほかの候補】` は各行ごとに個別の実行・コピーボタンを配置します。過去の返信からも再実行でき、実行前に元の返信と照合します。
- **シェルブロックのインライン実行:** 返信内のシェルコマンドブロックを実行し、出力や対話入力を返信内に表示できます。
- **Workflow ルーティング連携:** 送信行に `workflow` スキルが含まれる場合、**Plugin Settings → Workflow** で設定されたモデルへ送信前に切り替えます。提供元が異なる場合は同じワークスペースに新規チャットを開いてスキルを渡します。
- **Clear ピル:** 待機中のエージェント入力欄上に 2 回押し確認付きの Clear ピルを表示します。待ち秒数（1〜10 秒、既定 3 秒）は **Plugin Settings → Command Buttons**（`~/.adf/config/command-buttons.json`）で設定します。
- **Code Graph 引用カード:** 返信に `ucg://v1/` 引用が含まれる場合、`unreal-code-graph` へ復帰するカードも併せて表示します。

## 関連ドキュメント

推奨コマンドの書式やテスト手順の詳細は [command-buttons パックの README](../../../../plugins/command-buttons/README.md) を参照してください。
