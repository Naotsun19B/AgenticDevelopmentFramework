# PROFILE.md スキーマ

Profile の置き場所（`<profiles_root>`）の下にある `<owner>/<name>/PROFILE.md` の形式を定義する。`validate_profiles.py` がこのスキーマを機械的に検証する。

`<profiles_root>` は、`{{adf:run code-style:scripts/resolve_profiles.py}} list` が返す `profiles_root`。コマンドの引数 `--profiles-root`、環境変数 `ADF_CODE_STYLE_PROFILES`、ユーザーデータ領域の `config/code-style.json` の `profilesRoot`、ユーザーデータ領域の `code-style/profiles` の順で決まる。

このパックは、機械判定（§8）と対になる Profile を `adf/*` として同梱している（同じコマンドが返す `bundled_profiles_root`。各 Profile の `source` が `bundled`）。同梱の Profile は同じスキーマに従い、利用者の Profile と 1 つの一覧にまとめて解決される。

- 同梱の Profile は読み取り専用の参照である。パックの更新で置き換わるので、§7 の変更手順の対象にしない。
- 利用者の Profile は、同梱の Profile を `extends` で継承できる。
- 同梱の Profile と同じ `profile-id` の Profile を `<profiles_root>` に置くと、そちらが優先される。

## 1. ファイル配置

```text
<profiles_root>/<owner>/<name>/PROFILE.md
<profiles_root>/<owner>/<name>/EXAMPLES.md   （任意）
<profiles_root>/INIT.md                      （任意。§9）
```

`profile-id` は `<owner>/<name>` であり、ディレクトリ構成と一致しなければならない。一致しない場合は検証エラーとする。

## 2. Frontmatter

```yaml
---
profile-id: example/unreal-cpp
display-name: Example Unreal C++ Code Style
version: 1.0.0
kind: framework
extends:
  - example/cpp
paths:
  - "**/*.{h,hpp,cpp,cc,cxx,inl}"
description: Unreal C++固有の追加規則。
conflicts: []
examples:
  - EXAMPLES.md
---
```

### 2.1 必須項目

| キー | 型 | 説明 |
|---|---|---|
| `profile-id` | string | グローバルに一意なID。`<owner>/<name>` 形式。 |
| `display-name` | string | UI表示名。空文字は不可。 |
| `version` | string | Profile内容のバージョン。 |
| `kind` | enum | `base` / `language` / `framework` / `project` のいずれか。 |
| `extends` | string[] | 直接継承するProfile IDの配列。継承なしは `[]`。 |
| `paths` | string[] | 生成ルールへ出力するglob。空配列は「選択された最上位Profileのpath集合を継承」を意味する。 |

### 2.2 任意項目

| キー | 型 | 説明 |
|---|---|---|
| `description` | string | Profileの用途。 |
| `conflicts` | string[] | 同時解決できないProfile ID。 |
| `examples` | string[] | PROFILE.md からの相対パスで参照する例示ファイル。 |
| `companions` | string[] | このProfileを選択したとき、併せて最上位として選択するProfile。継承関係は作らない。 |

### 2.3 未知のキー

上記以外のキーは**検証エラー**とする。黙って無視しない。

## 3. `kind` と展開レイヤー

| `kind` | 基準レイヤー番号 |
|---|---|
| `base` | 10 |
| `language` | 20 |
| `framework` | 30 |
| `project` | 40 |
| プロジェクト固有上書き（Profileではない） | 90 |

レイヤー番号は依存解決後のトポロジカル順に対して単調増加させる。同じ `kind` が複数ある場合や、`kind` の順序が依存関係と食い違う場合は、直前のレイヤー番号 + 1 まで繰り上げる。

生成ファイル名は `<レイヤー番号>-<owner>-<name>.generated.md` とする。

## 4. `paths` の解決

1. Profile が `paths` を持つ場合はそれを使う。
2. 空の場合は、**選択された最上位Profile** の `paths` の和集合を使う。
3. それも空の場合は、解決済み全Profileの `paths` の和集合を使う。
4. それも空の場合は `paths` frontmatter を出力せず、全ファイルへ適用されるルールとする（警告を出す）。

glob はブレース展開（`**/*.{h,cpp}`）を使用できる。

## 5. 依存解決

- 選択されたProfileと、その `extends` 先が持つ `companions` を、選択へ再帰的に追加する。追加されたProfileは最上位の選択として扱い、その `paths` も §4 の既定path集合に加わる。
- 存在しない `companions` 先は検証エラーとする。自分自身や `extends` で継承済みのProfileを指す場合は警告とする。
- `extends` を再帰的に解決し、依存元から派生先の順に並べる。
- 循環依存を検出した場合は生成を中止する。
- 存在しない `extends` 先は検証エラーとする。
- 解決結果に `conflicts` の両側が含まれる場合はエラーとする。

## 6. 本文の規則

- 命令形で書く。
- 1つの規則を1つの箇条書きとして記述する。
- 理由よりも、実装時に判定可能な基準を優先する。
- 例外は規則の直下へ書く。
- 本文の先頭が `# ` 見出しで始まる場合、生成時に見出しを重複させない。始まらない場合は `display-name` を見出しとして付与する。
- 正本に存在しない規則をキャッシュ生成時に追加しない。

## 7. 正本の変更手順

1. `{{adf:skill code-style:curate}}` で更新案を作る。
2. ユーザーが承認する。
3. ユーザーと対話しているエージェントが `PROFILE.md` を変更し、`version` を更新する。
4. `{{adf:run code-style:scripts/validate_profiles.py}}` で検証する。
5. 影響するプロジェクトで `{{adf:skill code-style:init}}` を再実行する。

## 8. 機械判定との対応

`check_style.py` の検査は、Profile の**名前**（`profile-id` の `<name>` の部分）に結び付いている。プロジェクトが選択した Profile（継承で解決されたものを含む）に次の名前のものがあるとき、その検査が有効になる。`<owner>` は問わない。

| 名前 | 検査（`ruleId` の接頭辞） |
|---|---|
| `common` | `COMMON-` |
| `cpp` | `CPP-` |
| `unreal-cpp` | `UE-` |
| `unreal-build-rules` | `UBR-` |
| `python` | `PY-` |
| `verse` | `VERSE-` |

- 検査が引用する節番号（`§<番号>`）は、その検査が作られたときの Profile の節番号である。これらの名前を付けた Profile は、検査が前提にする規則と節の並びを引き継ぐ。別の内容の Profile にこの名前を付けると、検査と本文が食い違う。
- その本文は、`verse` を除いて同梱の `adf/<名前>` にある。自分の規約を足すときは、同じ名前を付け直すより、同梱の Profile を `extends` で継承する方が食い違わない。
- `verse` の検査に対応する Profile は同梱していない（基準にした Epic の文書の再配布の条件を確かめられないため）。`<owner>/verse` を自分で書くと検査は有効になるが、節の並びは検査の引用と一致しない場合がある。
- これ以外の名前の Profile は、判読でだけ判定される。
- 出力の `profile` には、プロジェクトが選択した Profile の `profile-id` がそのまま出る。

## 9. `INIT.md`（任意）

`<profiles_root>/INIT.md` は、Profile の持ち主が `{{adf:skill code-style:init}}` に与える追加の指示である。同梱の Profile にも、同じ形の `INIT.md` が `bundled_profiles_root` にある（`adf/*` にだけ当てる）。Profile ではないので frontmatter を持たず、検証の対象にもならない。次のような、特定の Profile 群に固有の手順を書く。

- リポジトリのどのファイルがあればどの Profile を候補にするか（`paths` だけでは決まらないもの）。
- 単独では選択肢に出さない Profile。
- 特定の Profile を選んだときに、プロジェクトごとに決めて `overrides/` へ書く項目。
- Profile を分割・改名したときの、古い選択からの移行。
