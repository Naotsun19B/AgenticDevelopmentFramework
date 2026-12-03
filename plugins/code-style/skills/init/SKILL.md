---
name: init
description: 現在のプロジェクトで使うコードスタイルプロファイルを選択・展開し、規約のキャッシュをプロジェクトの .agents/code-style/ 以下へ生成・更新する（旧い場所の .claude/code-style/ にあったものは移す）。
---

# Code Style Init

プロジェクトで使用するコードスタイル Profile を選択し、依存 Profile を解決し、規約のキャッシュをプロジェクトの `.agents/code-style/` 以下へ生成する。

生成物は正本へのパス参照ではなく、規則本文を複製した Markdown である。これにより Profile の置き場所に依存せず、どのエージェントも同じファイルを読んで規約を知る。

---

## 0. 前提

- `python` が使用可能であること。
- 書き込み先はプロジェクトルート配下の `.agents/code-style/rules/` と `.agents/code-style/` のみ。それ以外を変更しない（`.agents/code-style/overrides/` へ書くのは、§3.1 の追加の指示がそう定めた場合だけ）。
- 例外として、旧い場所の `.claude/code-style/` に残っている上書きの移動と、旧い場所の生成物の削除を `render_cache.py` が行う（§5.1）。
- Profile は 2 か所から選ぶ。利用者が自分の置き場所に持つもの（§3 のコマンドが返す `profiles_root`）と、このパックに同梱の `adf/*`（`bundled_profiles_root`）。同梱の Profile は読み取り専用の参照で、自動では選ばない。

---

## 1. プロジェクトルートの解決

```bash
git rev-parse --show-toplevel 2>/dev/null || pwd
```

以降のすべてのパスを、このプロジェクトルートからの絶対パスで扱う。

---

## 2. 既存キャッシュの確認

`<プロジェクトルート>/.agents/code-style/cache-manifest.md` の有無を確認する。無ければ旧い場所の `<プロジェクトルート>/.claude/code-style/cache-manifest.md` を確認する。

- **どちらも存在しない** → §3 のあと「4. 初回実行フロー」へ進む。
- **存在する** → Read して `selected-profiles` を読み取り、§3 のあと「9. 再実行フロー」へ進む。

---

## 3. 利用可能なProfileの列挙

```bash
{{adf:run code-style:scripts/resolve_profiles.py}} list
```

JSON が返る。`profiles_root` が利用者の置き場所、`bundled_profiles_root` が同梱の Profile の場所で、`profiles[]` の各要素から `id` / `display_name` / `kind` / `description` / `extends` / `companions` / `conflicts` / `paths` / `source` を取得する。`source` は `user`（利用者の置き場所）か `bundled`（同梱）。同じ id が両方にあれば、利用者のものだけが `user` として載る。

`ok: false` の場合は、`errors` をそのままユーザーへ提示して中止する。正本が壊れている状態でキャッシュを生成しない。

`warnings` は提示して続ける。利用者の置き場所がまだ無いときは、ここに出る（エラーではない。同梱の Profile から選べる）。

利用者の置き場所に Profile が 1 つも無い場合は、同梱の Profile から選べることを伝えて §4 へ進む。自分の規約を使いたい利用者には、置き場所の決まり方（コマンドの引数 `--profiles-root`、環境変数 `ADF_CODE_STYLE_PROFILES`、ユーザーデータ領域の `config/code-style.json` の `profilesRoot`、既定の `code-style/profiles`）と、書式（curate スキルのフォルダの `profile-schema.md`）、同梱の Profile を `extends` で継承して自分の規則だけを足せることを案内する。Profile を代わりに書かない。

`profiles[]` が空の場合（同梱の Profile も見つからない場合）は、パックの導入が壊れている。`bundled_profiles_root` と `warnings` を伝えて中止する。

### 3.1 Profile の置き場所にある追加の指示

`<profiles_root>/INIT.md` と `<bundled_profiles_root>/INIT.md` があれば Read し、その指示に従う。これは Profile の持ち主が、自分の Profile 群に合わせて書いた手順である（候補の絞り方、選択肢の示し方、特定の Profile を選んだときに決める項目、古い選択からの移行）。それぞれ、その場所の Profile にだけ当てる。

- 指示が求める確認は、このスキルの承認の手順（§4.4）に加えて行う。省略の根拠にはしない。
- §11 の禁止事項は `INIT.md` より優先する。

---

## 4. 初回実行フロー

### 4.1 リポジトリの軽い調査

候補 Profile を絞るため、Glob でリポジトリにあるファイルの種類を確認する。ファイル内容は読まない。

- 各 Profile の `paths`（その Profile が対象にするファイルの glob）に当たるファイルがあれば、その Profile は候補になる。
- `paths` が空の Profile（言語に依存しない基底）は、ほかの候補の `extends` として解決されるので、単独では候補にしない。どの候補にも当たらないときだけ、基底の Profile を候補にする。
- `INIT.md` が手がかりを定めている場合は、それも使う。
- 利用者の置き場所に同じ名前（`<owner>/<name>` の `<name>`）の Profile があるときは、同梱の Profile を候補にしない（選択肢の外の一覧には載せる）。利用者が自分の規約を持っている場面で、同梱の規約を並べて迷わせないため。

手がかりは独立に判定する。複数が当たれば全てを候補にする。

調査は候補の提示のためだけに使う。**推測した結果を確認なしに確定しない。**

### 4.2 Profileの選択

引数（{{adf:arguments}}）に profile-id が渡されている場合はそれを選択候補とする。渡されていない場合は {{adf:ask}} で確認する。

選択肢には、候補の `id` と `description`、自動で継承・追加される Profile（`extends` と `companions`）、同時に選べない Profile（`conflicts`）、同梱の Profile なら「同梱（読み取り専用）」を添える。同梱の Profile を、利用者の確認なしに選ばない。選択肢の数が質問の上限を超える場合は、調査で当たった候補を選択肢にし、残りは本文に一覧で示して自由入力を受ける。

選択するのは**最上位 Profile だけ**でよい。`extends` と `companions` は自動解決される。複数選択も可能。`companions` で追加された Profile は manifest の `selected-profiles` にも記録される。

### 4.3 解決とプレビュー

```bash
{{adf:run code-style:scripts/render_cache.py}} \
  --project-root "<プロジェクトルート>" \
  --check --json \
  <選択したprofile-id...>
```

`--check` は一切書き込まない。返る JSON の読み方:

| フィールド | 意味 |
|---|---|
| `resolved_profiles[]` | 依存解決後のレイヤー。`layer` / `output_file` / `effective_paths` |
| `files[]` | 生成予定ファイルと `action`（`create` / `update` / `unchanged`） |
| `stale[]` | 選択変更により不要になる過去の生成ファイル（削除対象） |
| `hand_edited[]` | 手編集された生成ファイル |
| `warnings[]` | 警告 |
| `errors[]` | エラー。存在する場合は生成しない |

`errors[]` が空でない場合は内容をそのまま提示して中止する。**推測で補正して続行しない。**

### 4.4 ユーザーへの提示と承認

以下をユーザーへ提示する（Profile の名前は例）。

```
## Code Style Init プレビュー

**選択Profile**: example/web-app
**解決結果**:
  10  example/common     v1.0.0
  20  example/typescript v1.0.0
  30  example/web-app    v1.0.0

**適用path**: **/*.{ts,tsx}

**生成ファイル**:
  [create] .agents/code-style/rules/10-example-common.generated.md
  [create] .agents/code-style/rules/20-example-typescript.generated.md
  [create] .agents/code-style/rules/30-example-web-app.generated.md
  [create] .agents/code-style/cache-manifest.md
```

`hand_edited[]` がある場合は、**上書きすると手編集が失われる**ことを明示し、個別に承認を得る。

`stale[]` がある場合は、削除されるファイルを列挙して承認を得る。

`moved[]` がある場合は、旧い場所から新しい場所へ移す上書きを列挙する（§5.1）。`warnings[]` に移さない上書きがあれば、そのまま伝える。

引数で profile-id が渡された場合でも、このプレビューと承認を省略しない。ただし `files[]` の `action` がすべて `unchanged` で `stale[]` も `hand_edited[]` も空の場合に限り、確認を省略して「変更なし」と報告してよい。

### 4.5 生成

承認後に `--check` を外して実行する。

```bash
{{adf:run code-style:scripts/render_cache.py}} \
  --project-root "<プロジェクトルート>" \
  --json \
  <選択したprofile-id...>
```

手編集が検出されている状態で上書きする承認を得た場合のみ `--force` を付ける。承認なしに `--force` を付けない。

---

## 5. 生成物

```text
<project>/.agents/
└─ code-style/
   ├─ cache-manifest.md
   ├─ overrides/
   │  └─ *.md            （任意・ユーザーが置く）
   └─ rules/
      ├─ 10-example-common.generated.md
      ├─ 20-example-typescript.generated.md
      ├─ 30-example-web-app.generated.md
      └─ 90-project-overrides.generated.md   （overrides がある場合のみ）
```

`.agents/code-style/rules/` 配下の `*.generated.md` は、どのハーネスも自動では読み込まない。規則を自動で読み込む場所（ハーネスの設定フォルダの `rules/` など）の外に置くのは、コードを書かないエージェントにまで規約を読ませないため。コードを書くエージェントは、対象ファイルの種類に当たる生成ファイル（`paths` frontmatter で分かる）を、最初の書き込みの前に読む。書き込みを横取りできるハーネスでは、読んでいない書き込みを 1 度拒否して読ませる拡張がこれを強制する。

### 5.1 旧い場所からの移行

以前の版は、同じものを旧い場所の `.claude/code-style/` に（さらに前の版は旧い場所の `.claude/rules/code-style/` に）置いていた。`render_cache.py` は生成のたびに次を行う（`--check` では何も変えず、行う予定だけを返す）。

- 旧い場所の `overrides/` にある上書きを `.agents/code-style/overrides/` へ移す（`moved[]`）。同じ名前のファイルが新しい場所にあれば移さず、新しい場所の方を使い、`warnings[]` に残す。どちらを残すかはユーザーが比べて決める
- 旧い場所の生成物と manifest を消す（`stale[]`）
- 空になった旧いフォルダを消す（旧い場所の `.claude/` 自体は消さない）

上書きを移すと、git では旧い場所の削除と新しい場所の追加に見える。完了報告で、両方をコミットするよう一言添える。

---

## 6. プロジェクト固有の上書き

プロジェクト固有規則は生成ファイルへ直接書かず、以下へ置く。

```text
.agents/code-style/overrides/*.md
```

各ファイルは Profile 本文と同じ命令形式で書き、任意で `paths` frontmatter を持てる。

```markdown
---
paths:
  - "Source/MyModule/**/*.{h,cpp}"
---

- MyModule では ... する。
```

`init` はこれらをファイル名順に結合して `90-project-overrides.generated.md` へ展開する。`paths` を持たない上書きは、Profile の既定 path 集合を継承する。

**上書きの内容を正本へ自動昇格させない。** 正本へ入れるべき内容は `{{adf:skill code-style:curate}}` を通す。

---

## 7. Git 管理

- 生成ファイルを自動で `git add` しない。
- `.gitignore` を変更しない。
- 共有するかローカルだけで使うかはユーザーが決める。報告時に「共有する場合は commit してください」と一言添えるに留める。

---

## 8. 完了報告

```
【完了】: Code Style Init

【選択Profile】: example/web-app
【解決レイヤー】: example/common (10) → example/typescript (20) → example/web-app (30)
【適用path】: **/*.{ts,tsx}

【生成】: N ファイル
  - .agents/code-style/rules/...
【変更なし】: M ファイル
【削除】: K ファイル

コードを書く前に、対象ファイルの種類に当たる生成ファイルを読んでください。
正本を更新した場合や Profile 選択を変えた場合は {{adf:skill code-style:init}} を再実行してください。
```

---

## 9. 再実行フロー

既存キャッシュがある場合、{{adf:ask}} で以下を提示する。

| 選択肢 | 動作 |
|---|---|
| 現在の選択を維持して最新正本から更新 | manifest の `selected-profiles` をそのまま使い「4.3」へ（`INIT.md` が、選択済みの Profile について決める項目を定めている場合は、先にそれを行う） |
| Profile選択を変更 | 「4.2」から実行 |
| キャッシュを検証・修復 | 「10. 検証」を実行 |
| キャンセル | 何もしない |

既存キャッシュの手編集は保持しない。差分がある場合は上書き前に必ず警告する。

`INIT.md` が古い選択からの移行を定めている場合（Profile の分割や改名など）は、上の質問の前にその内容を伝え、指示どおりの選択肢を加える。

---

## 10. 検証

正本側の検証（利用者の Profile と同梱の Profile を分けて数える）:

```bash
{{adf:run code-style:scripts/validate_profiles.py}}
```

キャッシュ側の検証（書き込みなし）:

```bash
{{adf:run code-style:scripts/render_cache.py}} \
  --project-root "<プロジェクトルート>" \
  --check --json \
  <manifest の selected-profiles>
```

`files[]` がすべて `unchanged` かつ `hand_edited[]` が空なら健全。そうでなければ差分内容を提示して、再生成するかユーザーへ確認する。

---

## 11. 禁止事項

- Profile の正本（`PROFILE.md`）を変更すること。同梱の Profile と `INIT.md` も変更しない。
- 同梱の Profile を、利用者の置き場所へ複写すること（利用者が明示的に頼んだ場合を除く）。
- 正本にない規則を生成物へ追加すること。
- 生成物を手で書くこと（必ず `render_cache.py` を通す）。
- ハーネスの設定フォルダ（`.claude/` など）の、旧い場所の code-style の生成物と上書き以外のファイルを削除・変更すること。
- プロジェクトの指示ファイル（AGENTS.md など）を自動編集すること。
- リポジトリから推測したスタイルを、確認なしに Profile や overrides へ書くこと（`INIT.md` が overrides へ書くと定めた項目も、必ずユーザーの回答から書く）。
- 初期化を口実に既存コードを整形すること。
