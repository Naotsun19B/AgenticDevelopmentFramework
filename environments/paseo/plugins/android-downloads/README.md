# Android Downloads（`android-downloads` / Paseo プラグイン）

Android 版 Paseo アプリのキャッシュディレクトリに出力されたファイルを検知し、確認ダイアログを経て端末内の指定フォルダへ保存できるようにするプラグインです。

## 要件と導入

- **Paseo:** 0.22.1 以降（Android クライアント上で動作。デーモン側ではストレージへアクセスしません）
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `android-downloads` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。保存先フォルダの設定には `plugin-settings` も併せて導入します。

## 主な機能

- **キャッシュ監視と保存確認:** Android アプリの Expo FileSystem キャッシュを監視し（`FileSystemWatcher` が利用できない環境ではアプリ復帰時の差分で検知）、新しいファイルが見つかるとファイル名・サイズ・保存先を表示して確認後に保存します。
- **複数ホスト接続時の重複防止:** 複数のホストに接続している場合でも、Android プロセス内で監視は 1 重のみ起動します。
- **保存先設定:** **Plugin Settings → Android Downloads** から端末上の保存先フォルダを選択・変更できます。
