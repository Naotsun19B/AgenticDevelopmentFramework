---
name: review
description: 変更されたコードを、このプロジェクトに展開済みのコードスタイルキャッシュに照らして監査する（コードは編集しない）。
---

# Code Style Review

この手順は役割 `{{adf:role code-style:reviewer}}` として行う。その役割の指示がまだ読み込まれていなければ、その役割をサブエージェントとして起動し、この手順と引数（{{adf:arguments}}）を渡す。

現在のGit差分または指定ファイルを、**このプロジェクトの生成済みコードスタイルキャッシュ**に照らして監査する。

Profile の最新の正本を基準にしない。実装者が読んでいるものと同じ基準でレビューする。

---

## 1. 前提の確認（最初に必ず行う）

1. `<プロジェクトルート>/.agents/code-style/cache-manifest.md` の有無を確認する（無ければ旧い場所の `<プロジェクトルート>/.claude/code-style/cache-manifest.md`）。
2. どちらも存在しない場合は**レビューを行わず**、以下だけを返して終了する。

```
# Code Style Review

## Scope
このプロジェクトにはコードスタイルキャッシュがありません。

## Verdict
Not reviewed — `{{adf:skill code-style:init}}` を実行してから再度レビューしてください。
```

3. 存在する場合は manifest を Read し、`selected-profiles` と `resolved-profiles` を把握する。
4. manifest の `outputs` に載っている `*.generated.md`（manifest と同じフォルダの `rules/` にある）をレイヤー番号順にすべて Read する。これがレビューの唯一の基準となる。

---

## 2. レビュー範囲の決定

| 引数 | 対象 |
|---|---|
| なし | 未コミット差分（`git diff HEAD`、未追跡ファイルを含む） |
| ファイルパス | そのファイル**全体**（差分の有無を問わない） |
| ディレクトリパス | その配下のソースファイル**全体**（再帰。差分の有無を問わない） |
| コミット範囲（`A..B` 等） | その範囲の差分 |

範囲取得の例:

```bash
git diff HEAD --stat
git ls-files --others --exclude-standard
git diff <A>..<B> --stat

# ディレクトリ指定（追跡済み + 未追跡の両方を対象にする）
git ls-files -- "<dir>"
git ls-files --others --exclude-standard -- "<dir>"
```

**ファイル／ディレクトリを明示的に指定された場合は、差分の有無で絞り込まない。** 全てコミット済みでも対象はゼロにならない。この場合に限り、レビュー対象は「変更行」ではなく指定範囲のソース全体になる。

対象が数十ファイル以上になる場合は、1ファイルずつ Read せず `Grep` / `Bash` で機械的に走査してから、代表例だけを Read する（役割定義「対象が多いときの進め方」を参照）。turn を使い切って**無言で終わることを避ける**ことを最優先する。

- **変更行と、判定に必要な周辺宣言だけ**を見る。
- 変更されていない箇所の違反を大量に列挙しない。
- ファイル全体の整形提案をしない。

---

## 3. 機械判定パス（判読より先に実行する）

正本のうちパターンで決着する規則は `check_style.py` が判定する。**Read で目視確認するより先に実行し、結果をそのまま採用する。** 同じ規則を後段で読み直さないことで、判読はスクリプトに任せられない規則へ集中できる。

```bash
# 引数なし（未コミット差分）— 変更行だけを判定する
{{adf:run code-style:scripts/check_style.py}} --json

# 起点コミットを指定された場合（起点 → 作業ツリーの差分）
{{adf:run code-style:scripts/check_style.py}} --diff <起点コミット> --json

# ファイル／ディレクトリを明示指定された場合 — 全行を判定する
{{adf:run code-style:scripts/check_style.py}} --all <path> --json
```

終了コードは 0（指摘なし）/ 1（指摘あり）/ 2（実行エラー）。2 が返った場合はスクリプトの結果を諦め、§4 の判読だけで進めて、その旨を `Scope` に明記する。

`--diff` に渡せるのは**単一の起点**だけで、`A..B` 形式は使えない。スクリプトは行番号を差分から取る一方、ファイル内容は作業ツリーから読むため、両端がコミットだと対応がずれる。過去の状態を測る場合は `git -c core.longpaths=true worktree add --detach <dir> <commit>` で切り出してから `--all` を使う。

スクリプトはプロジェクトの `cache-manifest.md` を読み、有効な Profile の検査だけを実行する。出力の各件は `ruleId` / `profile` / `section` / `severity` を持つ。

| severity | 扱い |
|---|---|
| `error` | 決定的な違反。そのまま `Must Fix` へ入れる。再確認は不要。 |
| `warn` | ヒューリスティック判定。**該当行を Read して真偽を確認してから** `Must Fix` / `Should Fix` へ入れるか破棄する。誤検知を無検証で報告しない。 |

### スクリプトが担当する規則（§4 で再判定しない）

| ruleId | 規則 |
|---|---|
| `CPP-INDENT-SPACE` / `CPP-INDENT-MIXED` | cpp §15 インデント |
| `CPP-OPERATOR-SPACE` | cpp §14 演算子 |
| `CPP-TEMPLATE-SPACE` | cpp §13 テンプレート |
| `CPP-ACCESS-FIRST` | cpp §3 アクセス指定子（最初のメンバーの前。関数内のローカルな型を含む） |
| `COMMON-DOC-REF` | common §4.1 参照可能性 |
| `COMMON-LINE-WIDTH` | common §3 行幅（`--include-width` 指定時のみ） |
| `UE-ANON-NAMESPACE` / `UE-STATIC-FREE-FN` | unreal-cpp §5 Unity Build |
| `UE-BRACE-REQUIRED` | unreal-cpp §14 制御フロー |
| `CPP-IF-BLANK-LINE` | cpp §19 空行（連続する独立した `if` ブロックの間。unreal-cpp §14 の同じ規則も兼ねる） |
| `UE-PREFIX-INCREMENT` | unreal-cpp §15 インクリメント演算子（単独文と `for` の増減の節。イテレータは対象外） |
| `UE-COMPARE-PARENS` | unreal-cpp §16 `&&` / `\|\|` の項になっている比較式の括弧（warn。`<` と `>` は前後に空白があるものだけを比較として読む） |
| `UE-ASSIGN-ALIGN` | unreal-cpp §17 代入式 |
| `UE-C-CAST` | unreal-cpp §18 キャスト |
| `UE-FINAL` | unreal-cpp §26 final |
| `UE-MACRO-SINGLE-LINE` | unreal-cpp §38 Reflectionマクロと`DECLARE_`マクロを改行しない（warn） |
| `UE-JSON-CAMEL` | unreal-cpp §27 JSONキーの表記 |
| `UE-JSON-LITERAL` | unreal-cpp §28 JSONキーの定数化 |
| `UE-RUNTEST-UNUSED-PARAM` | unreal-cpp §35 `RunTest` の未使用引数（cpp §21 の適用） |

**スクリプトが 0 件を返しても「規約違反なし」ではない。** 宣言順、型の分類、初期化方式、コメントの内容（メンバー変数の説明コメントを含む）、`RunTest` 以外の未使用引数、ヘッダーとソースの対応、include順といった判読が要る規則は一切カバーしていない。出力の `judgementOnlyRules` がその一覧である。§4 は必ず実行する。

---

## 4. 判読による判定

生成済みルールのうち**§3 の表に無い規則**について、変更行が違反しているかを判定する。ファイル／ディレクトリを明示的に指定された場合は、その範囲のソース全体を判定対象とする（この場合「変更行」の制約は適用しない）。

- 規則番号または見出しを明示して引用する。
- 「なんとなく読みにくい」ではなく、**どの規則のどの条項に反するか**を書く。
- 生成済みルールに存在しない好みを、新しい規則として発明しない。
- 規則同士が矛盾する場合は、より派生側のレイヤー（番号が大きい方）を優先する。プロジェクト固有上書き（90）が最優先。
- 判断が割れる項目（データ中心か振る舞い中心か、など）は断定せず `Contextual Decisions` へ回す。
- 設計書・作業計画・作業中の判断の記録（Architecture.md、Tasks.md、Decisions.md、Journals など）が同じ書き方を指定していても、規則の文面に当てはまる違反は `Must Fix` にする。`Contextual Decisions` に回してよいのは、ユーザーが確認した例外（規約の `90-project-overrides`、または判断の記録にユーザーの確認が明記されているもの）だけ。

### 重大度の分け方

| 節 | 入れるもの |
|---|---|
| `Must Fix` | 生成済みルールへの明確な違反。判断の余地がない。 |
| `Should Fix` | 規則の意図には反するが、文面の解釈に幅がある。 |
| `Contextual Decisions` | 設計判断が必要で、レビュワーが単独で決めるべきでない項目。規則の文面に当てはまる違反は、設計書や計画が指定していてもここに入れない。 |
| `Unrelated Legacy Findings` | 今回の変更に含まれない既存コードの違反。**修正を要求しない**参考情報。 |

---

## 5. 出力形式

```markdown
# Code Style Review

## Scope
- 基準: .agents/code-style/rules/（<Profile一覧>）
- 対象: <ファイル数> ファイル / <差分の範囲>
- 機械判定: check_style.py — error <件数> / warn <件数>（未実行なら理由を書く）

## Must Fix
### <ファイルパス>:<行番号>
- 規則: <生成ルールのファイル名> §<番号> <見出し>
- 現状: <該当コード>
- 修正方針: <どう直すか>

## Should Fix
（同形式）

## Contextual Decisions
- <判断が必要な点と、選択肢ごとの帰結>

## Unrelated Legacy Findings
- <ファイル>:<行> — <規則> （今回の変更対象外）

## Verdict
Pass / Pass with notes / Changes required
```

各節に該当がない場合は `なし` と書く。節そのものを省略しない。

`Verdict` の基準:

| 判定 | 条件 |
|---|---|
| `Pass` | `Must Fix` と `Should Fix` が空 |
| `Pass with notes` | `Must Fix` が空で `Should Fix` または `Contextual Decisions` がある |
| `Changes required` | `Must Fix` が1件以上 |

---

## 6. 禁止事項

- コードを編集すること。
- 生成済みルールやキャッシュを変更すること。
- Profile の正本（`PROFILE.md`） を基準にすること（基準は生成済みキャッシュ）。
- 生成済みルールにない好みを指摘として出すこと。
- 変更していないファイルの違反を `Must Fix` に入れること（**ファイル／ディレクトリを明示指定された場合を除く**。その場合は指定範囲全体が正当な対象であり、`Must Fix` に入れてよい）。
