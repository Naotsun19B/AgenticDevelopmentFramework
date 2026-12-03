---
name: init
description: >
  unreal-plugin-release のグローバル設定を作成・更新する。
  インストール済み UE バージョンを自動検出し、作業ディレクトリ（ビルド出力の親ディレクトリ）をユーザーに尋ねる。
  プロジェクトを問わず最初に 1 回実行する。OneDrive 認証は auth-onedrive スキルを別途実行する。
---

## 手順

### 1. 現在のグローバル設定とエンジン検出結果を取得

```bash
{{adf:run unreal-plugin-release:scripts/engine_discovery.py}} --refresh
```

このコマンドが Windows Registry と既知の Epic Games インストールルートをスキャンし、
グローバルキャッシュ（ユーザーデータ領域の `config/unreal-plugin-release.json`）の
`engine_installations` を更新して JSON で表示する。
インストール済み UE バージョンが 0 件なら、Epic Games Launcher で UE をインストールするよう案内して終了する。

### 2. 作業ディレクトリを尋ねる

現在の `work_directory` が空、もしくはユーザーが変更を希望する場合のみ {{adf:ask}} で尋ねる。

- 質問: `ビルド/zip 出力の親ディレクトリ（例: F:/PluginBuilds）`
- 候補: 既存の `work_directory` がある場合はそれを 1 つ目に、`F:/PluginBuilds`, `D:/PluginBuilds`, `C:/PluginBuilds` を候補に、`Other` で自由入力
- multiSelect: false

回答を受け取ったら以下を実行してグローバルキャッシュに反映する。

```bash
{{adf:run unreal-plugin-release:scripts/engine_discovery.py}} \
  set-work-directory "<USER_INPUT_PATH>"
```

`<USER_INPUT_PATH>` はユーザー回答そのもの（クォート不要、`"` を含まない場合のみ。`"` が含まれるパスはユーザーに修正を依頼）。スクリプトが `\` → `/` 正規化と `mkdir -p` を行う。

### 2b. 追加のエンジンインストールルート（任意）

`engine_discovery.py --refresh` の結果、インストール済み UE が 0 件、もしくはユーザーが自動スキャンの対象外（`%ProgramFiles%/Epic Games` と、各ドライブ直下の `Epic Games` 以外）に UE を入れている場合のみ、追加のスキャンルートを尋ねる。

```bash
{{adf:run unreal-plugin-release:scripts/engine_discovery.py}} \
  add-install-root "<USER_INPUT_ROOT>"
```

このコマンドは追加後に自動で `--refresh` 相当を実行するため、`engine_installations` も同時に更新される。

### 3. 結果報告

以下の形式で 5 行以内に報告する。

```
## グローバル設定完了
**検出エンジン**: 5.3 / 5.4 / 5.5 / 5.6
**作業ディレクトリ**: F:/PluginBuilds
**OneDrive 認証**: 未認証（必要なら {{adf:skill unreal-plugin-release:auth-onedrive}} を実行）
```

OneDrive 認証状態は次のコマンドで確認する。

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} status
```

`authenticated: true` なら「**OneDrive 認証**: <user_display_name> でサインイン済み」と表示する。

## 注意事項

- OneDrive のトークンは、設定とは別のファイル（ユーザーデータ領域の `secrets/unreal-plugin-release.json`）に平文で保存される。ローカルユーザーだけが読める場所だが、共有 PC では取り扱いに注意する。コマンドの出力では、保存済みのトークンは `<stored>` と伏せて表示される
- ユーザーデータ領域は、環境変数 `ADF_HOME` が指すディレクトリ、既定ではホームディレクトリの `.adf`
- エンジンインストールを追加した後は再度 `{{adf:skill unreal-plugin-release:init}}` を実行してキャッシュを更新する
