# コードスタイル（code-style）

コードスタイルとコーディング規約は code-style パックが管理する。規約はプロジェクトごとに {{adf:skill code-style:init}} で `.claude/code-style/rules/` へ展開して適用する。

ソースコードを作成・編集する前に、プロジェクトの `.claude/code-style/cache-manifest.md` を確認する。存在しない場合は実装を開始せず、{{adf:skill code-style:init}} の実行をユーザーへ案内する。

ユーザーが「規約なしで進める」と明示した作業は、その作業に限って続けてよい。既存コードのスタイルに合わせて書き、完了報告に、規約を確かめていないことを書く。

- 規約違反の監査: {{adf:skill code-style:review}}（差分を編集せず監査する）
- 規約の更新提案: {{adf:skill code-style:curate}}（正本は承認なしに変更しない）
- 正本を更新した場合は、影響するプロジェクトで {{adf:skill code-style:init}} を再実行する
