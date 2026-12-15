---
name: plan-checks
description: 設計書からテストチェックリスト Checks.md を作成する
---

先に `{{adf:reference workflow:document-format.md}}` を読む。以下の旧パス・書式例は論理名として扱い、実際の読み書きと検証には同文書の配置・版別の規則を優先する。

# Plan Checks

このスキルの処理は **必ず** `{{adf:role workflow:check-planner}}` をサブエージェントとして起動し、そこへ委譲すること。
自分で直接実行してはならない。

## Step 1: 対象パスの解決

委譲前に、{{adf:arguments}} を **機能ディレクトリの絶対パス**に解決する。他スキルと引数形式を揃えるため、**3 つの渡され方すべてを受ける**:

- `<プロジェクトルートの絶対パス> <機能名>`（他スキルと同じ形式）: `<ルート>/.ai-work/Features/<機能名>/` を Glob で確認して絶対パス化する
- 機能ディレクトリの絶対パス 1 つ: そのまま使う
- 機能名のみ: カレントディレクトリ配下の `.ai-work/Features/<機能名>/` を Glob で確認して絶対パス化する
- どれでも見つからない場合: `.ai-work/Features/` 配下の候補一覧を提示してユーザーに確認する

## Step 1.5: 既存の Checks.md の判定

機能ディレクトリに `Checks.md` があるかを Glob で確かめ、あれば要追補マーカー（`<!-- 要追補:`）を Grep で数える（behavior-doc.md「要追補マーカー仕様」— 実装ラウンドが追記したテスト追補の依頼）。Checks.md の本文は読まない。チェック状態から作り直しの是非を判断しない。

| 状態 | 扱い |
|---|---|
| Checks.md が無い | 確認せずに Step 2 へ（新規作成） |
| Checks.md があり、要追補マーカーがある | **確認せずに** Step 2 へ（追補モード）。既存項目が全部済んでいても聞かない。マーカーの追記は追補の依頼そのもの |
| Checks.md があり、マーカーが無い | 上書きになる。委譲の前に {{adf:ask}} で作り直すかを確認する。作り直さないならここで終える |

## Step 2: 委譲

起動のしかた:

- 役割: `{{adf:role workflow:check-planner}}`
- 依頼文: "機能ディレクトリ: <解決した絶対パス>（Behavior.md / Architecture.md を読んで Checks.md を作成する）。Architecture.md の冒頭に `**ルート**: Lite` があれば、`{{adf:reference workflow:routes.md}}` §4 の軽量形式で、Architecture.md §2 の完了条件から作る"
  - 追補モード（Step 1.5）のときは、末尾に「既存の Checks.md に要追補マーカーが N 件ある。エージェント定義の追補モードで、マーカーを消費して追補する」と足す。マーカー以外の項目の追加を頼まない
  - 作り直しが承認されたときは、末尾に「既存の Checks.md の上書きはユーザーが承認済み」と足す

Lite の Checks.md は通常 implement がラウンドの最後に書くので、このスキルを Lite で使うのは作り直すときだけ。Direct（`Notes.md` がある機能）は対象外で、`{{adf:skill workflow:quick-fix}}` を案内する。

サブエージェントの返却（Checks.md のパス・項目内訳・次の推奨コマンド）をそのままユーザーに伝える。
次の推奨コマンドは `{{adf:reference workflow:round-model.md}}`「次の推奨コマンドの書式」に整え、`/clear` を 1 行目に置く（同ファイル「スキル間の /clear」）。ただし返却に「設計上テスト不能・確認手段がない事項」があり、ユーザーと話す必要があるときは付けない。
