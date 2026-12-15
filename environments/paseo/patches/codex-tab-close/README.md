# Codex (Custom)

Paseo v0.21.3 の標準 Codex に `provider.patch` を適用した暫定プラグインです。本家への提案用のパッチは別に同梱しています。

## ADF からの導入

1. 下記の手順でプラグインをビルドします。生成物は Git の管理外です。
2. ADF のデプロイ設定で Paseo プラグイン `codex-tab-close` を追加し、適用します。初期選択には含まれません。
3. Paseo の Providers で `Codex (Custom)`（`codex-custom`）を有効にします。旧 ID `codex-custom-keep-history` のチャットがある場合は、更新前にアーカイブ済みの分も含めてバックアップし、`provider`、`runtimeInfo.provider`、`persistence.provider` を `codex-custom` に移行します。移行後はデーモンを再起動してください。
4. 修正版で新しい会話を作り、閉じてから同じワークスペースの Import session で再開します。

両方で同じ CLI、アカウント、モデルプロバイダー、CODEX_HOME を使うと Codex の保存先は共通です。組み込み版のコマンドや環境変数の上書きは、別 ID に自動継承されません。Paseo のエージェント ID、タブ、タイトルやアーカイブ状態は移行されません。Import session で同じ会話が二重に見える場合があります。同じスレッドを両方で同時に再開しないでください。過去に Codex 側でアーカイブ済みの会話は標準版の Show archived から戻します。

## 同じタブで文脈をリセットする

command-buttons のクリアボタンか、先頭が `/clear` の推奨コマンドを使います。Paseo v0.21.3 の入力欄に単独の `/clear` を直接入力すると、アプリが先に処理し、新しい下書きに切り替わります。

新しいスレッドに空の developer 項目を保存してから、再開先を切り替えて旧 ID と新 ID を表示します。直後のコマンドは同じリクエストで受け取り、切り替えに失敗した場合は送信しません。旧スレッドはタイムラインの復元時だけ読みます。旧版の再開情報も読めますが、切り替え後の再開情報を旧版で開くことはできません。旧スレッドを Codex 側で削除するとその履歴を復元できません。

## 制限と切り戻し

- 標準版で作成した既存タブの挙動は変わりません。暫定版ではタブを閉じても Paseo 内の記録だけがアーカイブされます。プラグイン API からは閉じた理由を判別できないため、Paseo 側で明示的にアーカイブしても Codex 側に同期しません。
- 標準の Codex クライアントを同梱し、公開 SDK 用の変換処理を追加しています。通常の会話、履歴一覧、再開、権限要求、割り込みに対応します。標準版固有のサブエージェント表示、実行中への追加指示、スラッシュコマンド、巻き戻しなどの完全な互換性はありません。
- 標準に戻すときは標準 Codex を有効にし、暫定版の実行が終わってから暫定版のタブを閉じ、プラグインを無効化します。暫定版の Paseo 記録を開く場合は再び有効にしてください。

## 本家向け提案

このフォルダーの本家向け差分はタブを閉じたときの処理だけです。スレッド切り替えは [別の提案](../codex-clear/README.md) です。

`paseo-codex-tab-close-main.patch` は main の ce90837df4358954b2b8c234f5aeff32e86973fa 用です。適用確認済みです。`paseo-codex-tab-close.patch` は v0.21.3 の 78ce8ef31e010c3aaa8045b946b644d2a57e6db1 用です。該当する一方のみを本家のクリーンなソースに git apply してアプリとデーモンを再ビルドします。デーモン起動時に `PASEO_KEEP_CODEX_THREADS_ON_TAB_CLOSE=1` を指定すると組み込み Codex のタブを閉じた場合にだけネイティブ側のアーカイブを省きます。未設定時の挙動、明示アーカイブ、復元は従来どおりです。プラグイン単体ではこの環境変数を使いません。

## プラグインの再ビルド

`patch.json` のコミットに合わせた本家 v0.21.3 の新規チェックアウトに npm で依存関係を導入し、`npm run build:server-deps` を実行します。このフォルダーをその直下に `tab-close` という名前でコピーします。本家のルートから以下を実行します。プラグイン用に適用するのは `provider.patch` だけです。

```powershell
$target = 'F:\Frameworks\AgenticDevelopmentFramework\environments\paseo\patches\codex-tab-close\plugin'
git apply --check tab-close/provider.patch
git apply tab-close/provider.patch
node tab-close/build.mjs
node_modules/.bin/tsgo.cmd -p tab-close/tsconfig.json
node_modules/.bin/tsx.cmd tab-close/check.ts --fixture
# Copy the artifacts only after all checks pass.
Copy-Item -LiteralPath tab-close/plugin/server/provider.js -Destination "$target/server/"
Copy-Item -LiteralPath tab-close/plugin/LICENSE,tab-close/plugin/THIRD-PARTY.txt -Destination $target
```

`check.ts` を引数なしで実行すると、実ユーザーの直近50件のスレッド ID を比較します。フォルダーを引数にするとその場所に限定します。テスト中の履歴変更で件数がずれる場合があります。

Paseo のライセンスは `plugin/LICENSE`、バンドルした依存関係のライセンスは `plugin/THIRD-PARTY.txt` を参照してください。
