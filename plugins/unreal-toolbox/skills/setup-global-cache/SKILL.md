---
name: setup-global-cache
description: >
  unreal-toolbox 共有のグローバルキャッシュ（ユーザーデータ領域の config/unreal-toolbox.json）を設定する。
  UE の Git リポジトリパスやビルド生成物の保管先ルートを登録する。
  一度設定すれば全プロジェクトで trace-api-history スキルが git モードで動作する。
---

## 概要

ユーザーデータ領域の `config/unreal-toolbox.json` は**全プロジェクト共有**の設定ファイル（パックのディレクトリの外に置き、マシン固有の状態をパックから分離している。ユーザーデータ領域は、環境変数 `ADF_HOME` が指すディレクトリ、既定ではホームディレクトリの `.adf`）。
プロジェクトキャッシュ（`.agents/unreal-toolbox/ue-project-cache.json`）とは独立しており、
一度設定すればすべてのプロジェクトで参照される。

現在管理するキー:

| キー | 用途 |
|------|------|
| `ue_git_repo` | UE 公式 Git リポジトリのローカルパス（`{{adf:skill unreal-toolbox:trace-api-history}}` が使用） |
| `build_storage_root` | ビルド生成物の保管先ルート。別ドライブの絶対パスも指定できる |

保管先だけの依頼では、既存のキーを残して `build_storage_root` に指定された絶対パスを設定し、読み直して確認する。以下の Git 設定手順は省略する。
各プロジェクトで `build_storage.enabled` を有効にすると、共通ルートの下にプロジェクトフォルダ名で保存する。個別の `build_storage.path` があればそれが優先される。

## 手順

### 1. 現在の設定を確認する

```bash
{{adf:run unreal-toolbox:scripts/api_since_finder.py}} --show-config
```

以下の情報が表示される:
- グローバルキャッシュのファイルパス
- 現在設定されている `ue_git_repo`（未設定なら `(not set)`）
- Registry から検出されたインストール済み UE バージョン一覧

### 2. UE Git リポジトリパスを登録する（任意）

```bash
{{adf:run unreal-toolbox:scripts/api_since_finder.py}} \
  --set-git-repo "D:/path/to/UnrealEngine"
```

登録後、`{{adf:skill unreal-toolbox:trace-api-history}}` が自動的に git モードで動作するようになる。

**UE Git リポジトリについて:**
- Epic Games 公式リポジトリ: `github.com/EpicGames/UnrealEngine`（アカウント申請が必要）
- ローカルに `git clone` したパスを指定する
- タグ（`5.3.0-release` 等）が存在するフルクローンが必要

### 3. 設定を確認・検証する

登録後、タグ一覧を取得してリポジトリが正常に機能するか確認する:

```bash
{{adf:run unreal-toolbox:scripts/api_since_finder.py}} \
  --list-tags
```

正常なら `5.0: 5.0.3-release`, `5.1: 5.1.1-release` ... のような出力が得られる。

### 4. 結果を報告する

以下の形式で報告する:

```
## グローバルキャッシュ設定完了
**ファイル**: [グローバルキャッシュのパス]
**ue_git_repo**: [設定したパス]（または「未設定（ローカルモードで動作）」）

利用可能なバージョン: 5.0, 5.1, 5.2, 5.3, 5.4, 5.5（git モード時）
インストール済みバージョン: 5.4, 5.5（ローカルモード時）
```

## 注意事項

- Git リポジトリが**未設定でも `{{adf:skill unreal-toolbox:trace-api-history}}` は動作する**（インストール済みバージョンで自動検索）
- Git モードの方が全バージョンを横断できるため「いつ追加されたか」の特定精度が高い
- パスに空白（`Program Files`）が含まれる場合はダブルクオートで囲む
