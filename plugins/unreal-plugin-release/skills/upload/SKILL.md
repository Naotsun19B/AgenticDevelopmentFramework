---
name: upload
description: >
  パッケージ済みの zip ファイルを OneDrive にアップロードし、各ファイルの共有リンク（編集権限・匿名）を取得する。
  認証は auth-onedrive スキルで事前にセットアップ済みである必要がある。
---

## パラメータ

| パラメータ | 説明 | デフォルト |
|-----------|------|-----------|
| `engine_versions` | アップロード対象のエンジンバージョン（カンマ区切り） | キャッシュの `engine_versions` 全件 |
| `files` | 明示的にアップロードするファイルパス（カンマ区切り） | なし（versions から自動解決） |

## 手順

### 1. 認証チェック

```bash
{{adf:run unreal-plugin-release:scripts/onedrive_auth.py}} status
```

`authenticated: false` なら `{{adf:skill unreal-plugin-release:auth-onedrive}}` の実行を【次の推奨コマンド】の書式で案内して終了する。

### 2. キャッシュとアップロードファイルの解決

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} load
```

ユーザーが `files` を指定していればそれを使う。していなければ、各エンジンバージョンの zip ファイルパスを次のコマンドで計算する。

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} \
  resolve-upload-paths
```

返却 JSON から `plugin_name`, `packaged_dir`, `files` を取り出す。

### 3. アップロード実行

```bash
mkdir -p /tmp/ue-plugin-release
# 固定名にする。$(date ...) を挟むとパスが実行時決定になり、
# 実行のたびに承認プロンプトが出る。
REPORT="/tmp/ue-plugin-release/upload-report.json"
{{adf:run unreal-plugin-release:scripts/onedrive_upload.py}} \
  --files <FILE1> <FILE2> ... \
  --plugin-name "<PLUGIN_NAME>" \
  --packaged-plugins-dir "<PACKAGED_DIR>" \
  --conflict-behavior <ConflictBehavior> \
  --report-file "$REPORT"
```

`<ConflictBehavior>` は キャッシュの `cloud_storage_options.conflict_behavior`。
`cloud_storage_options.get_share_urls=false` の場合は `--no-share-urls` を付与する。

### 4. アップロード成功後の cleanup（オプション）

キャッシュの `cloud_storage_options.cleanup_after_upload` が `true` の場合 **かつ** 全ファイルのアップロードが成功した場合のみ、グローバル設定の作業ディレクトリ配下に作成されたプラグインフォルダをまるごと削除する。

```bash
{{adf:run unreal-plugin-release:scripts/cleanup_built_plugins.py}}
```

（プロジェクトルートは cwd 既定。`--project-root` は渡さない）

スクリプトは以下を削除する:

- `<work_dir>/<PluginName>/`（PrebuiltPlugins/ と PackagedPlugins/ を含むプラグインフォルダ全体）

`--engine-versions` を明示すると per-version 削除に切り替わり、`PrebuiltPlugins/<version>/` と `PackagedPlugins/<PluginName>_<version>/` だけが対象になる（他バージョンは保持）。

部分失敗（一部 zip だけアップロード失敗）の場合は **cleanup を実行しない**。失敗した zip がローカルから消えるとリトライ手段が無くなるため。

### 5. 結果報告

スクリプトが標準出力に JSON レポートを出すので、それを読んで以下の形式で報告する。

```
## アップロード結果
- MyPlugin1.0-UE5.4.zip → https://1drv.ms/...
- MyPlugin1.0-UE5.5.zip → https://1drv.ms/...
- MyPlugin1.0-UE5.6.zip → [FAILED] <error>

## Cleanup
- 削除済み: <work_dir>/MyPlugin/（プラグインフォルダ全体）
（cleanup_after_upload=false または部分失敗の場合: "スキップ"）
```

共有リンク取得が無効化されている場合は `→ uploaded`（リンクなし）と表示する。

## 注意事項

- ファイル単位で並列アップロードはしない（Microsoft Graph のレート制限と進捗追跡の単純化のため）
- access_token は upload 実行時にスクリプト側で自動 refresh される（refresh_token が有効な間）
- refresh_token も失効した場合は `{{adf:skill unreal-plugin-release:auth-onedrive}}` を再実行
