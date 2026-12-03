---
name: auth-onedrive
description: >
  OneDrive アップロード用の Azure AD Client ID 登録と OAuth 認証を行う。
  ブラウザを開いて Microsoft アカウントでサインインし、トークンをユーザーデータ領域の secrets に保存する。
  初回認証時とトークンが完全に失効した場合に実行する（通常はアップロード時に自動 refresh される）。
---

## 手順

### 1. 現在の認証状態を確認

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} status
```

`authenticated: true` かつユーザーが再認証を希望していない場合は、現在のサインインアカウントを報告して終了する。

### 2. Client ID を尋ねる

`client_id_set: false` なら {{adf:ask}} で Azure AD アプリの Client ID を尋ねる。
`client_id_set: true` なら既存値を使うか変更するかを {{adf:ask}} で確認する。

- 質問: `Azure AD アプリの Client ID（https://portal.azure.com で取得）`
- multiSelect: false / 自由入力（Other）のみ

### 3. ブラウザ認証フローを実行

ユーザーから Client ID を受け取ったら以下を実行する。

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} login --client-id "<CLIENT_ID>"
```

このコマンドが以下を実行する。

1. ブラウザを開いて Microsoft サインインページへ遷移
2. localhost:7890 でリダイレクト受信
3. authorization code をトークンに交換
4. Microsoft Graph `/me` から `displayName` を取得
5. グローバルキャッシュに access/refresh トークンと表示名を保存

タイムアウト: 180 秒。それまでにユーザーがブラウザでサインインを完了する必要がある。

### 4. ベースフォルダパスを尋ねる（任意）

認証成功後、OneDrive 上のベースフォルダパスを {{adf:ask}} で尋ねる（空でも可）。

- 質問: `OneDrive のアップロード先ベースフォルダ（空ならルート直下に PluginName/ で配置）`
- 候補: `（空 = ルート直下）`, `Plugins`, `UE/Plugins`, `Releases`, Other

回答が空でなければ以下を実行する（空なら空文字を渡してルート扱い）。

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} \
  set-base-folder "<USER_INPUT>"
```

スクリプト側で `\` → `/` 正規化、両端 `/` の trim を行う。

### 5. 結果報告

```
## OneDrive 認証完了
**アカウント**: <user_display_name>
**ベースフォルダ**: Plugins （または "ルート直下"）
**有効期限**: <token_expiry を ISO 8601 で表示>
```

## エラーハンドリング

- `failed to receive authorization code` → ユーザーがブラウザで取り消した可能性。再実行を案内
- `token exchange failed` → Client ID 間違い or Azure AD アプリ設定不備（リダイレクト URI `http://localhost:7890/callback` 登録、`Files.ReadWrite`/`offline_access`/`User.Read` スコープ設定）を案内
- localhost:7890 が他プロセスで使用中の場合は、そのプロセスを停止して再実行するよう案内
