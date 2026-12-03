---
name: setup
description: >
  プロジェクト固有の設定（対応エンジンバージョン、ビルドオプション、zip-up オプション、OneDrive オプション）を
  .agents/unreal-plugin-release/ue-plugin-cache.json に保存する。uplugin に PlatformAllowList があればそれをデフォルト値として
  ユーザーとの対話で項目を埋める。プロジェクトごとに初回 1 回実行する。
---

## 前提

`{{adf:skill unreal-plugin-release:init}}` 実行済みであること（グローバル設定にエンジンインストールと作業ディレクトリが必要）。

未実行なら以下で確認し、未設定なら案内して終了する。

```bash
{{adf:run unreal-plugin-release:scripts/engine_discovery.py}} --print-cache
```

## 手順

### 1. uplugin ファイル検出

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} find-uplugins
```

- 0 件 → エラー報告して終了
- 1 件 → そのまま採用
- 複数 → {{adf:ask}} で 1 つ選択（候補は検出結果、`multiSelect: false`）

選択した uplugin を inspect する。

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} inspect "<uplugin_path>"
```

返却 JSON の以下を後段で利用する。

- `plugin_name`, `friendly_name`, `version_name`
- `can_contain_content`（zip-up オプションのデフォルト）
- `host_platforms`, `target_platforms`（Editor / Runtime モジュールの PlatformAllowList 和集合）
- `any_platform_unrestricted`（モジュールに記載がない場合 true）。**この場合は当該プラットフォーム選択肢のデフォルトを「全候補」にする**（uplugin に明示的な制限がないため）
- `friendly_name_matches_plugin_name`（FriendlyName と PluginName が同一なら true）

### 2. エンジンバージョンの選択

グローバルキャッシュから検出済みバージョン一覧を取得する。

```bash
{{adf:run unreal-plugin-release:scripts/engine_discovery.py}} --print-cache
```

質問の手段には選択肢の数に上限がある（4 個までのことが多い）ため、候補数で分岐する。
以下の `multiSelect` は複数選択の可否、`Other` は選択肢に無い値の自由入力を指す。質問用のツールが無い場合は、選択肢を応答の本文に示して回答を受ける。

**候補が 4 個以下のとき:**
- 質問: `ビルド対象のエンジンバージョン`
- 候補: 検出済みバージョン全て
- multiSelect: **true**
- デフォルト: 最新 3 バージョンを Recommended 表示

**候補が 5 個以上のとき:**
- 質問: `ビルド対象のエンジンバージョン（複数選択可。Other で範囲指定可: 例 '5.4~5.8' / '5.4-5.8' / '5.4,5.6,5.8'）`
- 候補: 最新 4 バージョン（multiSelect: true、最新 3 を Recommended）
- ユーザーが Other で範囲指定文字列を返した場合、エージェントが解釈して engine_versions 配列に展開する。範囲指定の構文:
  - `5.4~5.8` / `5.4-5.8` → 最小・最大の間にあるインストール済みバージョン全部
  - `5.4,5.6,5.8` → カンマ区切りの明示列挙
  - `5.4+` → 最小バージョン以上のインストール済み全部
- インストールされていないバージョンが指定された場合は警告し、ユーザーに修正を依頼する

### 3. Build オプション（全 7 項目）

§3〜§6 の項目は **{{adf:ask}} 1 回につき最大 4 項目ずつまとめて** 尋ねる（表の順に詰める）。multiSelect は明記されたもの以外 false。
各項目の選択肢も最大 4 個で、デフォルト値を先頭に置いて「(推奨)」を付ける。候補が 5 個以上ある項目は代表的な値に絞り、
それ以外は自動で付く「Other」の自由入力で受ける（受けた値は候補一覧と照合し、無効なら再入力を依頼する）。
回答で後続項目の要否が決まるもの（3-1 → 3-2）は、依存先を後の呼び出しに回す。

| # | 質問 | 候補 / multiSelect | デフォルト | 備考 |
|---|------|------|------|------|
| 3-1 | NoHostPlatform: ホストプラットフォーム向けのビルドをスキップする？ | Yes / No | No | Yes なら 3-2 をスキップ |
| 3-2 | HostPlatforms: ビルドするホストプラットフォーム | uplugin の `host_platforms` を全選択、他は `Win64 / Linux / Mac` を候補に。multiSelect: true | uplugin の `host_platforms`（空かつ `any_platform_unrestricted=true` なら `[Win64, Linux, Mac]` 全選択、空かつ Editor モジュールなしなら `[Win64]`） | **1 つは必須**（multiSelect の最低 1 選択） |
| 3-3 | TargetPlatforms: ビルドするターゲットプラットフォーム | 候補は最大 4 個: uplugin の `target_platforms` を優先し、足りなければ `Win64 / Linux / Mac / Android` の順で補う。それ以外（`LinuxArm64 / IOS / TVOS / VisionOS` など）は Other でカンマ区切り入力。multiSelect: true | uplugin の `target_platforms`（空かつ `any_platform_unrestricted=true` なら全候補選択、空かつ Runtime モジュールなしなら `[Win64]`） | **1 つは必須** |
| 3-4 | Rocket: 古いバージョン用 -Rocket フラグを付ける？ | Yes / No | No | |
| 3-5 | CreateSubFolder: 出力にサブフォルダを作る？ | Yes / No | No | |
| 3-6 | StrictIncludes: 厳密インクルードチェックを有効化？ | Yes / No | Yes | UE5.3 では自動的に無効化される |
| 3-7 | Unversioned: uplugin にエンジンバージョンを埋め込まない？ | Yes / No | No | |

### 4. ZipUp オプション（全 6 項目）

| # | 質問 | 候補 | デフォルト |
|---|------|------|------|
| 4-1 | CanPluginContainContent: Content/ フォルダを zip に含める？ | Yes / No | uplugin の `can_contain_content` |
| 4-2 | OutputAllZipFilesToSingleFolder: 全 zip を 1 フォルダにまとめる？ | Yes / No | No |
| 4-3 | KeepBinariesFolder: Binaries/ フォルダを残す？（Fab/Marketplace は No 推奨） | Yes / No | No |
| 4-4 | KeepUPluginProperties: 元 uplugin のプロパティを復元する？（IsBeta/Experimental 等） | Yes / No | Yes |
| 4-5 | AppendEngineVersionToZipFileName: zip ファイル名に -UE5.7 を付与？ | Yes / No | Yes |
| 4-6 | CompressionLevel: zip 圧縮レベル | 5（標準）/ 0（無圧縮）/ 9（最大）。その他の 0〜9 は Other で入力 | 5 |

### 5. CloudStorage オプション（全 3 項目）

OneDrive 認証は upload 時にチェックされる。setup ではオプションだけ尋ねる。

| # | 質問 | 候補 | デフォルト |
|---|------|------|------|
| 5-1 | GetShareUrls: アップロード後に共有リンクを取得する？ | Yes / No | Yes |
| 5-2 | ConflictBehavior: ファイル名衝突時の挙動 | Replace / Rename / Fail / Ignore | Replace |
| 5-3 | CleanupAfterUpload: アップロード成功後にグローバル設定の作業ディレクトリ配下に作成したプラグインフォルダ（`<work_dir>/<PluginName>/`）をまるごと削除する？ | Yes / No | No |

### 6. Misc

| # | 質問 | 候補 | デフォルト |
|---|------|------|------|
| 6-1 | UseFriendlyName: FriendlyName を出力ファイル名に使う？ | Yes / No | Yes |

`friendly_name_matches_plugin_name=true` の場合は **6-1 をスキップ**し、自動的に `true` を採用する（質問の意味がないため）。

### 7. キャッシュ書き込み

全回答を統合して `.agents/unreal-plugin-release/ue-plugin-cache.json` を Write で出力する（フォルダが無ければ作る）。
構造は以下のとおり（型は厳密に守る）。

```json
{
  "uplugin_path": "Plugins/MyPlugin/MyPlugin.uplugin",
  "engine_versions": ["5.4", "5.5", "5.6"],
  "build_options": {
    "no_host_platform": false,
    "host_platforms": ["Win64"],
    "target_platforms": ["Win64", "Linux", "Android"],
    "rocket": false,
    "create_sub_folder": false,
    "strict_includes": true,
    "unversioned": false
  },
  "zip_options": {
    "can_plugin_contain_content": false,
    "output_all_zip_files_to_single_folder": false,
    "keep_binaries_folder": false,
    "keep_uplugin_properties": true,
    "append_engine_version_to_zip_file_name": true,
    "compression_level": 5
  },
  "cloud_storage_options": {
    "get_share_urls": true,
    "conflict_behavior": "Replace",
    "cleanup_after_upload": false
  },
  "misc": {
    "use_friendly_name": true
  }
}
```

`uplugin_path` はプロジェクトルートからの相対パスに正規化する。次のコマンドで取得する。

```bash
{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} \
  normalize-uplugin-path "<UPLUGIN_ABSOLUTE_PATH>"
```

出力は 1 行の相対パス文字列。これを `uplugin_path` フィールドに格納する。

### 8. 結果報告

```
## プロジェクト設定完了
**uplugin**: Plugins/MyPlugin/MyPlugin.uplugin (FriendlyName: MyPlugin v1.2.3)
**対応エンジン**: 5.4 / 5.5 / 5.6
**HostPlatforms**: Win64
**TargetPlatforms**: Win64, Linux, Android
**ZipUp 圧縮レベル**: 5 / EngineVersion 付与: Yes
**OneDrive 認証**: <認証状態>
```

OneDrive 認証は `onedrive_auth.py status` で確認する。未認証なら `{{adf:skill unreal-plugin-release:auth-onedrive}}` の実行を【次の推奨コマンド】の書式で案内する。

## 注意事項

- 最初に `{{adf:run unreal-plugin-release:scripts/plugin_cache.py}} load` で既存の設定を確かめる。以前の版が旧い場所の `.claude/ue-plugin-cache.json` に置いた設定は、このとき新しい場所へ移る
- 既存の設定がある場合は {{adf:ask}} で「上書きする / 既存値をデフォルトとして再入力する / キャンセル」を尋ねる
- プロジェクト構造を変えた（uplugin パス変更、モジュール追加等）後は再実行する
