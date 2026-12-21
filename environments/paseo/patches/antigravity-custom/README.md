# Antigravity (Custom)

Paseo v0.22.1 の組み込み Antigravity プロバイダーを利用する、選択式の ADF プラグインです。

## 導入

1. ビルド済みの `plugin/server/provider.js` がなければ、下の手順で生成します。
2. ADF の Paseo プラグインで `antigravity-custom` と `command-buttons` を選んでデプロイします。
3. Paseo の Providers で **Antigravity (Custom)** を有効にし、新規チャットまたは Import session で選びます。

標準版のタブと設定は移行しません。同じ agy、アカウント、保存先を使うと両方の一覧に同じ履歴が現れます。同じ会話の同時再開は避けてください。CLI の起動設定を変更している場合はカスタム版にも設定します。元に戻す場合はカスタム版の実行を終了して標準版を選びます。カスタム版のタブを再開するには再度有効にします。

## 動作と制限

- 標準版を無効にしてもカスタム版で使用量を取得できます。使用量の更新は手動です。ADF の `provider-status` は同じアカウントの標準版とカスタム版を Antigravity の行にまとめます。
- CLI の更新は Providers の Antigravity (Custom) から実行できます。Plugin Settings の Provider Status で Antigravity の更新通知と自動更新を個別に設定できます。両方のプロバイダーが有効な場合もカスタム版の起動設定を使って一度だけ確認します。詳細は [CLI 更新パッチ](../antigravity-update/README.md) を参照してください。

- agy の一覧にある `/D:/My%20Repo` 形式のパスを Windows のパスに戻します。エスケープは一度だけ復号し、通常のパスと壊れたエスケープはそのまま渡します。標準の ACP が取得する件数やアーカイブ処理は変更しません。
- 待機中のチャットでクリアボタンを押すか、先頭が `/clear` の推奨コマンドを実行します。新しいセッションの準備が完了すると再開先を更新し、切り替え前後の ID を表示します。後続の指示は新しいセッションだけに送ります。Paseo v0.22.1 の通常入力欄に直接入力した単独の `/clear` はアプリが先に処理します。
- Paseo v0.22 で加わった agy のサブエージェント表示に対応します。切り替えると旧セッションのサブエージェントは終了し、再開時には過去のセッションの分も復元します。
- タイムライン復元時に過去のセッションを順番に読みます。切り替え回数が多いと再開に時間がかかります。過去のセッションを agy 側で削除すると履歴を復元できない場合があります。Import session から個々のネイティブセッションを読み込んだ場合、Paseo のタブに保存した切り替え情報は含まれません。

## 再ビルドと検証

`patch.json` のコミットの Paseo に npm で依存関係を導入し、`npm run build:server-deps` を実行します。このフォルダーをそのルート直下へ `antigravity-custom` としてコピーし、Paseo ルートから実行します。本家向けパッチはビルドに不要です。

```powershell
node antigravity-custom/build.mjs
node_modules/.bin/tsgo.cmd -p antigravity-custom/tsconfig.json
node_modules/.bin/tsx.cmd antigravity-custom/check.ts
```

成功後、`antigravity-custom/plugin` の `server/provider.js`、`LICENSE`、`icon.svg` を ADF の同じ相対位置にコピーします。これらは Git 管理外です。追加で `check.ts --live` を実行すると実ユーザーの履歴を最大50件読み、パスに空白のある Windows ワークスペースについて標準版と照合件数を比較します。プロンプトは送りません。

## 本家向けの差分

[Windows の履歴照合](../antigravity-history/README.md) と [セッション切り替え](../antigravity-clear/README.md) は単独でも併用でも[適用できます](../README.md)。このプラグインのビルドには不要です。
