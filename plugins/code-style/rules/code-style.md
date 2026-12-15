<!-- read-when: ソースコードの作成・編集・規約の確認や更新 -->
# コードスタイル（code-style）

規約は code-style パックが管理し、プロジェクトごとに {{adf:skill code-style:init}} で `.agents/code-style/rules/` へ展開する。

ソースコードを作成・編集する前に、プロジェクトの `.agents/code-style/cache-manifest.md`（無ければ旧い場所の `.claude/code-style/cache-manifest.md`）を確かめ、あればその規約に従う。どちらも無ければ実装を始めず、{{adf:skill code-style:init}} を案内する。Profile を持っていない利用者も、パックに同梱の Profile（`adf/*`。C++、Unreal C++、Python、共通方針）から選べると添える。

ユーザーが「規約なしで進める」と明示した作業と、{{adf:skill code-style:init}} が選べる Profile が 1 つも無い場合は、止めずに既存コードのスタイルに合わせて書き、規約を確かめていないこと（と理由）を完了報告に書く。

監査は {{adf:skill code-style:review}}、規約の更新提案は {{adf:skill code-style:curate}}（正本は承認なしに変えない）。正本を更新したら、影響するプロジェクトで {{adf:skill code-style:init}} を再実行する。
