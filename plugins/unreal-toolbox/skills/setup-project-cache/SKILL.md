---
name: setup-project-cache
description: "UE プロジェクトのキャッシュ（uproject と UBT のパス）を作る・更新する。初回やプロジェクトのルートが変わったときに使う。"
---

## 手順

### 1. キャッシュ生成

以下のコマンドをシェルで実行する:

```bash
{{adf:run unreal-toolbox:scripts/setup_cache.py}}
```

スクリプトが `.agents/unreal-toolbox/ue-project-cache.json` を作成し、検出したパスを標準出力に表示する。
既存の `ue-project-cache.json` に他のフィールド（`ue_git_repo` 等）があっても上書きせず保持する。
以前の版が旧い場所の `.claude/ue-project-cache.json` に置いたキャッシュは、このとき新しい場所へ移る（移した・写した・消したことを標準エラーに出す）。

### 2. 結果確認と報告

成功した場合、生成された `.agents/unreal-toolbox/ue-project-cache.json` を Read して内容を確認し、以下の形式で報告する:

```
## プロジェクトキャッシュ作成完了
**uproject**: [uproject_path]
**UBT**:      [ubt_path]
```

エラーが発生した場合はエラーメッセージをそのまま報告し、対処法を提示する:

- UBT が見つからない → Epic Games Launcher で該当バージョンをインストールするよう案内
- uproject が見つからない → カレントディレクトリが正しいか確認するよう案内

### 3. 補足案内

複数の UE 用にビルド生成物の保持を依頼された場合は、既存のプロジェクトキャッシュに
`"build_storage": {"enabled": true}` を追加する。依頼がなければ既定オフを維持する。
PC 共通の `build_storage_root` があればその下にプロジェクトフォルダ名で保存する。別ドライブも使える。
プロジェクト個別の保管先を指定された場合だけ `build_storage.path` を設定する（絶対パスかプロジェクト基準の相対パス。配下にプロジェクト別のハッシュが付く）。どちらも未指定なら `Saved/UnrealToolbox/BuildStorage` 以下を使う。

`{{adf:skill unreal-toolbox:trace-api-history}}` で API 変更履歴を調査する場合は、
UE Git リポジトリの設定が別途必要なことを案内する（`{{adf:skill unreal-toolbox:setup-global-cache}}` を参照）。
Git リポジトリが未設定でも、ローカルインストール済みバージョンで自動検索される。
