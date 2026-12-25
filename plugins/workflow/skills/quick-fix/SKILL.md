---
name: quick-fix
description: |
  Direct ルート（小さな修正）の機能を、Notes.md 1 枚で実装 → ビルド → テストまで 1 ラウンドで行う。Notes.md が無ければ B-### や依頼から作る。完了処理は make-report スキル。
  トリガー: "quick-fix", "直接直して", "小さい修正をして", "Direct で"
---

先に `{{adf:reference workflow:document-format.md}}` を読む。以下の旧パス・書式例は論理名として扱い、実際の読み書きと検証には同文書の配置・版別の規則を優先する。

# Quick Fix

Direct ルートの実装とテストを 1 ラウンドで行う。ルートの基準・Notes.md の形式・格上げは `{{adf:reference workflow:routes.md}}`、
判断の扱い・ターン境界・完了報告の考え方は `{{adf:reference workflow:round-model.md}}` に従う。

**round-model.md の「実装ラウンドとテストラウンドを分ける」原則の例外**として、このスキルは両方を 1 ラウンドで行う。
分ける理由（UE ではエディタへの MCP 接続が 1 本で、ビルドと PIE / Automation を混ぜると状態が壊れる）は、
**ビルドが終わってから実行時の検証を始める**順序を守れば Direct の規模では起きない。Step 3 が終わるまで Step 4 に入らない。

## Step 1: 解決と Notes.md

1. 引数からプロジェクトルートと機能名を確定する（`.ai-work/` の 1 階層上がプロジェクトルート。全操作は絶対パス）
2. `<ルート>/.ai-work/Features/<機能名>/Notes.md` があれば読み、**起動時リコンシリエーション**を行う: `## 作業` / `## 確認` のチェックと `git diff` / `結果:` 行を突き合わせ、反映漏れを先に埋める。Step 2 へ
3. 無ければ作る:
   - 引数が `B-###` なら `Knowledge/Backlog.md` の該当エントリを要求として読み、機能名は `B-###-<PascalCase の名前>`（discuss-draft Step 1 と同じ規則）。`WorkOrder.md` で束ねられた行なら同じ行の未完了 ID も要求に含める
   - 変更対象を Grep / Read で特定する（探索用のサブエージェント は要らない規模のはず。要るならそれ自体が Direct の基準を外れている兆候）
   - routes.md §2 の Direct の基準に当てる。**このスキルの起動はユーザーによる Direct の指定**なので確認は省くが、基準を明らかに外れる事実（D-### が絡む・未確定事項がある・3 ファイル以上の非機械的な変更）が見つかったら、その事実を添えて {{adf:ask}} で「Lite / Full で `{{adf:skill workflow:discuss-draft}}` からやり直す」か「このまま Direct」かを確認する
   - routes.md §5 の形式で Notes.md を書く。完了条件は Backlog の「完了条件」「対象」を全て拾い、**テストで確かめられる文**にする

## Step 2: 実装

- lead（このスキル自身）がコードを書く。着手前に `<プロジェクトルート>/.agents/code-style/cache-manifest.md`（無ければ旧い場所の `.claude/code-style/cache-manifest.md`）を確認し、対象ファイルの種類に対応する、manifest と同じフォルダの `rules/*.generated.md` を Read する（書き込み前の規約チェックがあるハーネスでは、読まずに書くと最初の書き込みが拒否される）。**manifest が無ければ、書く前に round-model.md「規約のキャッシュが無いプロジェクト」に従って 1 回だけ確認する**（Notes.md の冒頭に回答の行があれば尋ねない）
- 完了した `## 作業` の項目は `- [x]` にし、直下に 1 行のサマリを `>` で付ける
- 判断が生じたら Notes.md の `## 判断` に `### DEC-NNN:` で記録する（round-model.md のエントリ形式）
- 自動テストを足すなら、テストコードもこの Step で書く（実行は Step 4）

## Step 3: スタイルとビルドの検証

implement の Step 5.1〜5.3 と同じ手順・同じ合否基準で行う（`../implement/SKILL.md`）。違いは次だけ:

- 修正は lead が直接行う（impl-worker に差し戻さない）
- 5.2 で `build` を外部の作業者へ渡すときは、`## 作業` が触るファイルを「この機能のファイルセット」として、パケットの Scope と `--scope` に使う
- 5.1 手順 2（`{{adf:role code-style:reviewer}}` による判読監査）は、新しい型を追加した場合だけ行う
- ビルドの待ち方は round-model.md「長時間処理の待ち方」に従う。**ビルドの完了を確認してから Step 4 に進む**
- UAIP でエディタを操作して作る成果物（アセット・グラフ・設定）が `## 作業` にあれば、**ビルドが通った後、Step 4 の前に**作る。実装であってテストではない（round-model.md「実装ラウンドとテストラウンドの責務境界」）。手順と禁止事項は impl-worker 定義の「UAIP 実装タスク」節と同じで、変更は全て保存してから Step 4 へ進む

## Step 4: テスト

`## 確認` の未実行と Fail の項目を全て実行する。

- UE の AutomationTest は `{{adf:role unreal-toolbox:automation-test-runner}}` に委譲する（ヘッドレス実行。UAIP は使わない）
- それ以外のコマンド実行・コード確認は自分で行う（`test` と `fix` の分野の移譲は使わない。`{{adf:reference workflow:delegation.md}}`）
- `結果:` 行の書き方は test スキル Step 3 の表と同じ（Pass / Fail → DEC-NNN で修正中 / 修正済み Pass / 保留 / 環境外）
- Fail は修正前に `{{adf:skill debugging:systematic-debugging}}`（debugging パックが無ければ自分の調査）で根本原因を特定し、`## 判断` に DEC を書いてから直す。直したら Step 3 の機械判定（5.3 相当）を回し、影響する項目を再実行する
- 同じ項目で修正が 3 回続けて失敗したら、その項目を保留にして（構造分析を DEC に）残りを続ける

**手動確認や PIE 観察が要ると分かった項目**は Direct の基準外。routes.md §7 に従って Lite への格上げを提案する（実行はしない）。

## Step 5: 格上げの判定（Step 2〜4 の間ずっと）

routes.md §7 の条件（3 ファイル以上への広がり・判断の発生・手動確認の必要）に当たったら、その時点で作業を止め、{{adf:ask}} で格上げを提案する。承認されたら §7 の手順で文書を移し、次のスキル（Lite → `{{adf:skill workflow:implement}}`、Full → `{{adf:skill workflow:finalize-draft}}`）を案内して終了する。却下されたら Direct のまま続け、その判断を DEC に残す。

## Step 6: 完了報告

````
## Quick Fix 完了報告: <機能名>

- 変更ファイル: <git diff --stat の要約>
- ビルド: <成否と数値（エラー数・警告数）>／スタイル: <機械判定の結果>
- テスト: Total N / Pass n / Fail n / 保留 n / 環境外 n
- 判断: <DEC があれば 1 行ずつ。無ければ「なし」>
- 人間確認: <保留した項目。無ければ「なし」>

【次の推奨コマンド】
```
/clear
{{adf:skill workflow:make-report}} "<プロジェクトルート絶対パス>" <機能名>
```
````

- 人間確認に項目があるときは `/clear` を付けない（round-model.md「スキル間の /clear」）
- コミットは make-report の後に `{{adf:skill git-workflow:commit}}` で行う（このスキルではコミットしない）
