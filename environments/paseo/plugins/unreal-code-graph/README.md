# Code Graph（`unreal-code-graph` / Paseo プラグイン）

[English](README.en.md)

[UnrealCodeGraph（UCG）](https://github.com/Naotsun19B/UnrealCodeGraph) の索引を Paseo のワークスペースタブや右サイドバー（Explorer）で閲覧し、確認したシンボル参照をチャットの未送信下書きへ共有できる Paseo プラグインです。PC とスマートフォンで共通の Paseo ネイティブ画面を使い、端末間の検索履歴共有や AI の回答に含まれる `ucg://` 引用カードからの復帰にも対応します。

## 要件と導入

- **Paseo:** 0.22.1 以降
- **UnrealCodeGraph:** `UCG_EMBED_DATA_ONLY=1`・探索履歴・`ucg://` 引用に対応した **UCG v0.2.0 以降**（Windows x64 ポータブル版の `bin/ucg.exe`、`bin/ucg-desktop.exe`、同梱 `lib/` 一式。ADF には同梱しません）
- **GUI 登録:** デーモンが Windows の対話デスクトップで動作していること（手動設定も可能）
- **導入:** ADF の導入設定（`~/.adf/config/deploy.json`）の `environments.paseo.plugins` に `unreal-code-graph` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。初回は Paseo のプラグイン許可を確認してください。

## 主な機能

- **登録と閲覧権限管理:** Windows デーモンではタブ内または **Settings → Plugins → Code Graph** から接続テストと承認付きで索引を登録できます。設定は `~/.adf/config/unreal-code-graph.json` に保存されます。デーモンの認証済みクライアント全員にソースと接続先エンジンを公開できる場合のみ登録してください。
- **グラフ閲覧とソースプレビュー:** 定義・呼び出し・関連の検索、ドラッグによるパン、ボタン・Ctrl＋ホイール・ピンチによるズーム、呼び出し元・呼び出し先ノードの押し分け（関数名で定義へ移動、ファイル名・行番号でプレビュー表示）、C++ 構文の色分けに対応します。
- **ソースを開く:** ノードのメニューから該当行を開きます。PC ではデーモン側の VS Code / Rider / Visual Studio、スマホでは Paseo のファイルタブを使います。
- **変更前後の比較:** 凍結した索引と現在の索引の呼び出しグラフを、行をそろえて左右（狭い画面では上下）に並べます。比較先は同じ DB で同じプロジェクトを索引化したラベルに限り、`graph-diff` に対応した UCG が必要です。
- **未送信下書きへの共有:** ノードの右クリック・長押し・**⋯** メニューからソースハッシュを再検証したうえで共有確認欄を開き、リンクコピーや新規・既存チャットへの追記を行えます（自動送信しません）。
- **回答の引用カードからの復帰:** 完了した AI の回答に `ucg://v1/` 引用が含まれると表示される **Code Graph** カード、またはコマンドセンターの **UCG リンクを開く** から該当の定義・行へ直接移動できます。
- **検索履歴（◷）と AI の探索履歴（履歴 / Activity）:**
  - **◷（検索履歴）:** 同じ登録を閲覧できる認証済みクライアント間で検索履歴と最後の選択位置を共有し、タブ再オープン時の自動復元や任意タブでの他端末追従（Follow）に対応します。
  - **履歴 / Activity:** 単体版 UCG で記録と埋め込み閲覧を両方許可している場合、AI がローカル MCP で実行した照会を再生し、照合できた元の調査チャットへ移動できます。

## テスト

リポジトリのルートから次を実行します（ホスト試験は `ADF_TEST_GRAPH_PLUGIN` と `ADF_TEST_UCG_BIN` を指定した場合のみ実行されます）。

```bash
node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/unreal-code-graph.test.ts environments/paseo/tests/unreal-code-graph-host.test.ts environments/paseo/tests/unreal-code-graph-setup.test.ts
```

## 関連ドキュメント

- 登録手順・操作方法・権限・検証範囲の詳細: [Paseo で Code Graph を開く](../../../../docs/paseo-code-graph.md)
- UE プロジェクトごとの MCP・自動索引更新の設定: [UnrealCodeGraph をプロジェクトごとに設定する](../../../../docs/unreal-code-graph.md)
- AI による探索・照合・フォールバック規約: [UnrealCodeGraph の任意連携](../../../../plugins/unreal-toolbox/references/unreal-code-graph.md)
