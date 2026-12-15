---
name: finalize-draft
description: |
  設計ドラフト（Draft.md）とユーザーの回答を統合し、正式な設計書 Architecture.md と振る舞い仕様書 Behavior.md を作成する。
  トリガー: "設計を確定", "finalize-draft", "ドラフトを確定して"
---

先に `{{adf:reference workflow:document-format.md}}` を読む。以下の旧パス・書式例は論理名として扱い、実際の読み書きと検証には同文書の配置・版別の規則を優先する。

# Finalize Draft

`Draft.md` の内容と未確定事項へのユーザー回答を統合し、2 つの正式ドキュメントを確定する:

- `Architecture.md` — どう作るか（以降は原則不変のスナップショット）
- `Behavior.md` + `Behavior.html` — ユーザーから見た振る舞い（以降も生きて更新される）

共通仕様は `{{adf:reference workflow:behavior-doc.md}}` を参照（役割分担・テンプレート・優先順位・連鎖更新ルール）。
ユーザーへの質問の組み立て方は `{{adf:reference workflow:grilling.md}}`（フロンティア方式）に従う。

## Step 1: 入力の統合

- `<プロジェクトルート>/.ai-work/Features/<機能名>/Draft.md` を読む
- ユーザーの回答は **Draft §7 に追記された決定内容を正とする**（discuss-draft の後に `/clear` している前提で、会話に頼らない）。同じ会話のまま起動され、§7 に無い回答や合意が会話にあれば、それも取り込む
- 回答が Draft の仮設計を変える場合は、その変更を織り込んだ最終設計をここで固める
- **Lite / Direct からの格上げ**（`{{adf:reference workflow:routes.md}}` §7）で起動された場合、既存の軽量 `Architecture.md`（`**ルート**: Lite`）は Full の形式で書き直す（`**ルート**:` 行は消す）。既存の `Tasks.md` で完了済みのタスクは、plan-tasks で作り直すときに完了として引き継ぐよう Architecture に注記する

## Step 1.2: 質問セッション（未確定が残っている場合）

**設計を凍結できるだけの決定が揃っているかを、ここで詰め切る。** 未回答の未確定事項が残っていれば、`{{adf:reference workflow:grilling.md}}` の**フロンティア方式**で回収してから先へ進む（散文で列挙して回答を待たない）。

- 対象は Draft §7 の項目だけではない。**Architecture.md を書くのに必要なのに Draft で問われていない決定**もツリーに足す（grilling.md の観点表で抜けを確認する）
- **調べれば分かることは聞かない。** 探索用のサブエージェント / `{{adf:role unreal-toolbox:source-explorer}}` へ並列に委譲し、**その完了を待たずに、調査に依存しない質問は今のラウンドで聞く**
- 紙の上で答えられない質問は Step 1.5 へ送る（grilling.md「紙の上で答えられない質問」）
- 回答は Architecture.md / Behavior.md の該当箇所へ反映し、根拠を「4. 技術選定」「10. リスクと対策」に残す
- フロンティアが空になったら Step 1.5 へ。空にできない項目は `D-###` に起票してから進む

## Step 1.5: 設計前提の実機確認（必要な場合のみ）

設計を凍結する前に、**実行時にしか確かめられない前提**が残っていないかを確認する。該当があれば**ここで**検証する（implement は純粋なコード実装のみで、実機確認を行わない。この工程が最後の機会）:

- 対象の例: エンジン / ライブラリ API の実挙動、エディタの振る舞い、既存システムとの連携可否、性能の桁感
- 手段: 最小のスパイク（使い捨てコード。製品コードの外に作り、検証が済んだら削除する）、UE なら UAIP による観測・`{{adf:skill unreal-toolbox:run-automation-test}}`・`{{adf:role unreal-toolbox:source-explorer}}` でのソース確認
- 結果は Architecture.md「4. 技術選定」「10. リスクと対策」の根拠として記録する。スパイクコードは製品コードに残さない
- **前提が崩れた場合**は設計を修正し、影響が大きければ {{adf:ask}} で方針を確認する（設計確定前なので、ここで聞くのは正当）
- **Step 1.2 から送られた高忠実度の問い**もここで検証する。事実が取れたことで新たな決定が解禁されたら、**Step 1.2 の質問ラウンドを 1 周追加してから** Step 2 へ進む

確認すべき前提が無ければこの Step はスキップする。

## Step 2: Behavior.md 要否の判定

Draft「2. 想定する体験」を根拠に判定する:

- 既存の挙動・API・運用・体験を**一切変えない完全リファクタ** → Behavior.md 省略可。{{adf:ask}} で確認する（A: 省略する / B: それでも作る）
- それ以外 → Behavior.md 必須（内部 API・インフラでも「ユーザー」は存在する。behavior-doc.md「ユーザーの広義解釈」）

## Step 3: ドキュメント作成

### Architecture.md

パス: `.ai-work/Features/<機能名>/Architecture.md`

- 冒頭に behavior-doc.md「セーフネット 1」の固定注記（スナップショット宣言）を必ず入れる
- 構成:

````markdown
# <機能名> 設計書

> **この設計書は初期設計時点のスナップショット**
>
> 実装中の仕様変更は反映されない。最新の機能仕様は以下を参照:
> - ユーザーから見た振る舞い: `Behavior.md`（人間向けビュー: `Behavior.html`）
> - 実装タスク状態: `Tasks.md`
> - テスト仕様: `Checks.md`
> - 変更判断履歴: `Decisions.md`
>
> この設計書の役割: 設計判断の根拠・初期アーキテクチャの参照

**作成日**: YYYY-MM-DD

## 1. 概要
## 2. 要件（機能要件・非機能要件）
## 3. 参考実装（流用する既存コード・パターン）
## 4. 技術選定（採用と根拠、棄却した代替案）
## 5. アーキテクチャ（構成図・データフロー）
## 6. 詳細設計（コンポーネント別。クラス・関数レベル）
## 7. エラーハンドリング（内部設計）
## 8. テスト戦略
## 9. セキュリティ
## 10. リスクと対策
````

- 変更履歴セクションは**設けない**（変更は Decisions.md と Behavior.md 改訂記録が担う）
- 「6. 詳細設計」で型名・ファイル名・ファイルの分け方・名前空間を決めるときは、プロジェクトのコード規約（`.agents/code-style/cache-manifest.md` があれば、その `rules/*.generated.md` のうちファイル構成・命名・名前空間を扱う節）に合わせる。Tasks.md と実装は設計の型名とファイル構成をそのまま使うので、ここで規約から外れると、実装の担当が規約と設計の板挟みになる
  - 規約から外す必要があるときは、外す規則（ファイルと節）と理由を「6. 詳細設計」に書き、{{adf:ask}} で確認する（設計確定前なので、ここで聞くのは正当）。確認が取れた例外だけが、実装とレビューで例外として扱われる

### Behavior.md + Behavior.html

- behavior-doc.md のテンプレートに**厳密に**従う（見出し番号・名前はレンダラが構造認識に使う）
- 作成後、必ず HTML を生成する:

```bash
{{adf:run workflow:scripts/render_behavior_html.py}} \
  "<プロジェクトルート>/.ai-work/Features/<機能名>/Behavior.md"
```

- レンダラがテンプレート不一致警告を出したら、見出しをテンプレートに寄せて再生成する

## Step 4: レビューループ（最大 3 周）

各周で以下を**並列**に実行し、指摘を統合する:

1. **design-critic レビュー**（`{{adf:role code-review:design-critic}}` が利用可能な場合）
   - 通常: 1 体に「セキュリティ / 保守性 / アーキテクチャ整合性」をまとめて依頼
   - 大規模（新規 5 ファイル以上 / 複数コンポーネント / セキュリティ関連）: 観点別に並列起動。**Behavior.md を作った場合は「Architecture ↔ Behavior の整合性・責務分離」観点を 1 体追加**する
2. **第二意見**（design-critic と同じメッセージで並列に 1 つ起動）。担当は利用者の設定で決まるので、各周の冒頭で次のコマンドにより判定する（`{{adf:reference workflow:delegation.md}}`「第二意見」）:

   ```bash
   {{adf:run code-review:scripts/second_opinion.py}} provider --host {{adf:harness}}
   ```

   - **出力が `external <名前>` → 外部のレビュアー**（次のコマンドをバックグラウンドで実行し、完了を待つ）。指摘は出力の `--- last message ---` の下を読み、`log:` の行（実行の記録の場所）を報告に添える:

     ```bash
     {{adf:run code-review:scripts/second_opinion.py}} run --host {{adf:harness}} --project-root "<プロジェクトルート>" << 'REVIEW_PROMPT'
     以下の設計書をレビューし、問題点を重要度（critical / major / minor）付きで指摘してください。編集は不要です。
     対象: <Architecture.md と Behavior.md の絶対パス>
     REVIEW_PROMPT
     ```

   - **それ以外（`role (...)`・コマンドの失敗） → `{{adf:role code-review:adversarial-critic}}` を 1 体**。依頼文には Architecture.md と Behavior.md の絶対パス・種別 `設計`・関連コンテキストだけを渡し、design-critic への依頼内容は渡さない
   - 2 周目以降も、前の周の指摘は渡さず新しく起動する（前の周の指摘に引きずられないため）

- 第二意見のみの指摘には、外部のレビュアーなら `[<名前>]`（例: `[codex]`）、adversarial-critic なら `[第二意見]` タグを付けて扱う
- **critical / major は文書を修正して次の周へ**。critical / major がなくなったらループ終了（3 周で収束しなければ残指摘をユーザーに提示して判断を仰ぐ）
- Behavior.md を修正したら同じ周の中で HTML を再生成する
- 第二意見が失敗・タイムアウト・打ち切られた場合はその周の第二意見をスキップし、報告に 1 行添える（その周は design-critic の結果で判定する）
- design-critic が使えない環境では第二意見 + 自己レビューで代替する（両方使えなければ自己レビューのみ。code-review パックが無いときは、design-critic も adversarial-critic も使えないので自己レビューのみになる）

## Step 5: 報告

- 作成したドキュメントの絶対パス（Architecture.md / Behavior.md / Behavior.html）
- 設計の要点（5 行以内）と、Draft から変わった点
- **質問セッションの結果**: 質問ラウンド数 / 決定した項目数 / 未決のまま起票した `D-###`（無ければ「なし」）
- レビューループの結果（周回数・解消した critical / major 件数・残 minor）
- 【次の推奨コマンド】`{{adf:reference workflow:round-model.md}}`「次の推奨コマンドの書式」に従い、plan-tasks と plan-checks を 1 つのブロックに並べる。両方必要で、互いの結果を使わない。`/clear` の扱いは同ファイル「スキル間の /clear」に従う

````
どちらも完了したら implement へ進む。設計が大きく並行で実行したいときは、別セッションで 1 行ずつ起動する。

【次の推奨コマンド】
```
/clear
{{adf:skill workflow:plan-tasks}} "<プロジェクトルート>" <機能名>
{{adf:skill workflow:plan-checks}} "<プロジェクトルート>" <機能名>
```
````

## 禁止事項

- **Draft.md の移動・削除・書き換え**（中間ドキュメントの整理は `{{adf:skill workflow:make-report}}` の責務）
- 製品コードの編集（Step 1.5 の使い捨てスパイクは除く）
- Behavior.html の手動編集（生成はレンダラのみ）
- **未決の論点を黙って凍結すること**（`D-###` 起票か「10. リスクと対策」への明記のどちらかで見える場所に落とす）
