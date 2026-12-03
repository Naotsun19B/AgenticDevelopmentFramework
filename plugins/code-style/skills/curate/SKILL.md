---
name: curate
description: ユーザーの明示的な修正指示を分析し、コードスタイル正本（プロファイル）への限定的な更新を提案する。正本は承認なしに変更しない。
---

# Code Style Curate

この手順は役割 `{{adf:role code-style:curator}}` として行う。その役割の指示がまだ読み込まれていなければ、その役割をサブエージェントとして起動し、この手順と引数（{{adf:arguments}}）を渡す。

ユーザーによる修正、レビュー指摘、複数リポジトリの実例から、**Profile正本の更新候補**を分析する。

正本は承認なしに変更しない。このスキルが返すのは提案であり、適用ではない。

---

## 1. 入力

| 入力 | 例 |
|---|---|
| ユーザーの明示的な指示 | 「`Len` のような略語は禁止にしたい」 |
| ユーザーが直した差分 | エージェントが書いたコードをユーザーが修正した diff |
| レビュー指摘 | `{{adf:skill code-style:review}}` の `Contextual Decisions` |
| リポジトリ内の実例 | 既存コードで一貫している書き方 |

引数が空の場合は、直前の会話から「ユーザーが明示的に直した箇所」を特定する。特定できない場合は推測せず、何を分析すべきか確認を求める旨を返す。

---

## 2. 既存規則の突き合わせ

分析対象を、以下の両方と突き合わせる。

1. Profile の正本 — 下のコマンドが返す `profiles_root` の下の `<owner>/<name>/PROFILE.md` と、同梱の Profile（`bundled_profiles_root` の下）。`profiles[]` に各 Profile の `id` / `kind` / `description` / `extends` / `source` がある

   ```bash
   {{adf:run code-style:scripts/resolve_profiles.py}} list
   ```

2. 対象プロジェクトの生成済みキャッシュ — `.agents/code-style/rules/*.generated.md` と `.agents/code-style/overrides/*.md`（`init` を実行し直していないプロジェクトでは、旧い場所の `.claude/code-style/` の同じファイル）

確認すること:

- 既に同じ規則が存在するか。存在するなら**新規追加ではなく違反**である。
- 既存規則と矛盾するか。矛盾するなら競合として明示する。
- どの Profile の責務に属するか。

---

## 3. 分類（必須）

観察した内容を、必ず以下のいずれか1つへ分類する。分類できないものは `Unresolved` にする。

| 分類 | 意味 | 扱い |
|---|---|---|
| 1. Explicitly confirmed rule | ユーザーが明示的に「常にこうする」と述べた | 正本への追加候補 |
| 2. Repeated current pattern | 複数箇所で一貫しているが、明示確認はされていない | 確認待ち。**確認なしに正本へ入れない** |
| 3. Contextual exception | その文脈でだけ正しい判断 | 正本へ入れない。理由を記録する |
| 4. Legacy pattern | 古いコードに残っているだけの書き方 | 正本へ入れない |
| 5. Project-specific override | そのプロジェクト固有の事情 | `.agents/code-style/overrides/` へ置く候補 |
| 6. Unresolved | 判断材料が足りない | 何が分かれば決まるかを書く |

`Repeated current pattern` を `Explicitly confirmed rule` へ格上げしない。これが最も起きやすい誤りである。

---

## 4. 対象Profileの決定

対象は、§2 の一覧にある各 Profile の `kind` と `description` から決める。

| 内容 | 対象 |
|---|---|
| 言語にもフレームワークにも依存しない方針 | `kind: base` の Profile |
| 1 つの言語の書き方 | その言語の `kind: language` の Profile |
| 1 つのフレームワーク・エンジン・ビルド系に固有の規則 | その対象の `kind: framework` の Profile |
| そのプロジェクトだけの事情 | プロジェクトの `overrides/` |

同じ `kind` の Profile が複数あるときは、`description` が扱うと述べている範囲に入るものを選ぶ。どれにも入らなければ新しい Profile の追加を提案し、既存の Profile へ押し込まない。

判断に迷う場合は、より基底側ではなく**より派生側**を提案し、その理由を書く。基底Profileへの追加は影響範囲が広いため保守的に扱う。

対象が同梱の Profile（§2 の一覧で `source` が `bundled`）になる場合は、その Profile を直す提案にしない。同梱の Profile は読み取り専用で、パックの更新で置き換わる。代わりに、利用者の置き場所に自分の owner の Profile を作り、`extends` で同梱の Profile を継承して規則を足す提案にする（すでにあれば、その Profile へ足す）。

---

## 5. 出力形式

```markdown
# Profile Curation Proposal

## Observed Correction
<何がどう直されたか。可能なら Before / After のコードで示す>

## Existing Rule
<既存の関連規則。なければ「該当なし」>

## Classification
<1〜6 のいずれか。その根拠>

## Target Profile
<profile-id、またはプロジェクト overrides>

## Proposed Rule
<正本へ書く文面。命令形・1規則1箇条書き・判定可能な基準>

## Proposed Patch
<対象ファイルの、どの節へ、どう挿入するかを差分形式で>

## Conflicts and Risks
<既存規則との矛盾、影響を受ける既存コードの範囲、誤検出の懸念>

## Approval Required
<ユーザーへ確認すべき事項を箇条書きで>
```

分類が 3 / 4 の場合、`Proposed Rule` と `Proposed Patch` は「提案なし」と書く。無理に規則化しない。

---

## 6. 承認後の手順（このスキルは実行しない）

ユーザーが承認した場合、**呼び出し元（ユーザーと対話しているエージェント）**が以下を行う。

1. 対象 `PROFILE.md` を編集し、`version` を更新する。書式は、このスキルのフォルダの `profile-schema.md` に従う。
2. 検証する。

```bash
{{adf:run code-style:scripts/validate_profiles.py}}
```

3. 影響するプロジェクトで `{{adf:skill code-style:init}}` を再実行する必要があることを案内する（今のプロジェクトが影響するなら、【次の推奨コマンド】の書式で示す）。正本を変えただけでは、既存プロジェクトのキャッシュは更新されない。

---

## 7. 禁止事項

- 正本 `PROFILE.md` を直接変更すること。
- 同梱の Profile を変更する提案をすること（§4）。
- 生成済みキャッシュを変更すること。
- リポジトリから観察しただけのパターンを、確認なしに正本規則として提案すること（分類 2 を 1 として扱わない）。
- 1回の提案に無関係な複数の規則を詰め込むこと。1提案1規則を原則とする。
- 既存規則の言い換えを新規則として提案すること。
