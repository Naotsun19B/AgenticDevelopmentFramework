# コードスタイル（code-style）

コードスタイルとコーディング規約は code-style パックが管理する。規約はプロジェクトごとに {{adf:skill code-style:init}} で `.agents/code-style/rules/` へ展開して適用する。

ソースコードを作成・編集する前に、プロジェクトの `.agents/code-style/cache-manifest.md` を確認する（無ければ旧い場所の `.claude/code-style/cache-manifest.md` を確認し、あればそこの規約を使う）。どちらも存在しない場合は実装を開始せず、{{adf:skill code-style:init}} の実行をユーザーへ案内する。自分の Profile を持っていない利用者も、パックに同梱の Profile（`adf/*`。C++、Unreal C++、Python、言語に依存しない共通方針）から選べることを添える。

ユーザーが「規約なしで進める」と明示した作業は、その作業に限って続けてよい。既存コードのスタイルに合わせて書き、完了報告に、規約を確かめていないことを書く。

{{adf:skill code-style:init}} が選べる Profile を 1 つも見つけられない場合（同梱の Profile も無い場合）は、案内しても進めないので、実装を止めない。既存コードのスタイルに合わせて書き、完了報告に、規約を確かめていないことと、その理由を書く。

- 規約違反の監査: {{adf:skill code-style:review}}（差分を編集せず監査する）
- 規約の更新提案: {{adf:skill code-style:curate}}（正本は承認なしに変更しない）
- 正本を更新した場合は、影響するプロジェクトで {{adf:skill code-style:init}} を再実行する
