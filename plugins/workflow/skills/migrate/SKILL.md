---
name: migrate
description: workflow 文書を .agents/workflow と kebab-case に移す。--restore で文書と移行時に記録した外部ファイルを復元する。既定は事前検査。明示的に --apply を付けたときだけ適用する。
---

# workflow 文書の移行

引数はプロジェクトルート、任意の `--restore`、`--apply`、移行時のみ `--accept-references`。複数プロジェクトを自動探索して変更しない。復元の依頼は下の「復元」だけを行う。

1. 指定ルートで `{{adf:reference workflow:document-format.md}}` を読み、Git なら変更状態と文書の追跡状況を確認する。作業中の編集を止めてから適用する。別リポジトリへのリンクなら実体のリポジトリで検査し、プロジェクト側のリンクの切り替えは分けて扱う。
2. 次を実行し、移行元と移行先、競合、無視ルールを確認する。ルートの .gitignore、下位の .gitignore、ローカル除外、グローバル除外も対象になる。除外を検出したら該当ファイルと行を伝え、適用しない。例えば `.agents/` を `.agents/*` と `!.agents/workflow/` に変更すれば他のパックを除外したまま文書を追跡できる。利用者の明示指示なしに除外規則を変更しない。別管理の文書を本体リポジトリに追加しない。

```
{{adf:run workflow:scripts/documents.py}} migrate --dry-run
```

3. 原典・素材の保護範囲を確認し、`Journal external edit` に出る自動更新対象と、個別確認が必要な参照を分けて報告する。自動更新は対象ファイル内の workflow ルートから始まるパスに限る。別リポジトリ・圧縮データ・相対表記の参照は別途調べる。事前検査だけならここまで。適用を明示された場合だけ同じルートで次を実行する。参照候補があれば、利用者が外部更新と未解決の参照を確認して `--accept-references` を明示した場合のみ、その引数を移行コマンドに加える。権限不足のときは保護設定を一括解除しない。

```
{{adf:run workflow:scripts/documents.py}} migrate --apply
{{adf:run workflow:scripts/documents.py}} validate
```

4. 成功したらバックアップの場所を報告する。削除・ステージしない。Git の差分と追跡予定の文書、LFS 属性を確認する。スクリプトの記録に含まれない追加編集はせず、残る旧表記、原典内リンク、再インポート元、旧版文書を報告する。規約の編集元に変更があれば code-style の再生成を案内する。生成物、原典、UE アセットを直接書き換えない。
5. 形式の移行も明示されたときは、各項目の確認記録に基づき専用行とヘッダーを追加し、ファイルごとに検証する。実行記録から判定できない項目がある文書は v1 のまま残して報告する。

## 復元

指定ルートの Git 状態を確認し、次のプレビューで復元元・復元先・退避先を確認する。旧版の `.workflow-backup/` は移行元の記録がないので、Git 履歴等で元の場所が `.ai-work/` だったことを確認する。確認できなければ適用しない。

```
{{adf:run workflow:scripts/documents.py}} migrate --restore --dry-run
```

明示的に `--restore --apply` が指定されたときだけ編集を止め、次を実行する。競合や不一致があれば止める。退避した変更を削除しない。

```
{{adf:run workflow:scripts/documents.py}} migrate --restore --apply
{{adf:run workflow:scripts/documents.py}} validate
```

文書と記録済みの外部ファイルを復元する。競合時はファイル名を報告し、手動での上書きや一括リセットはしない。退避先、復元した外部ファイル、Git の残差と LFS 検証結果を報告する。記録のない旧版は文書だけ戻るので、外部設定と LFS を個別確認する。規約の編集元を戻した場合はキャッシュの再生成を案内する。
