# code-style

選んだコードスタイルと規約（Profile）を、**実装するとき**と**監査するとき**の両方に同じ形で効かせるパック。実装が終わってから全面的に直すのではなく、書く時点で規約を知っている状態を作る。特定の言語やフレームワークに固定しない。

## 仕組み

`init` が、選んだ Profile とその継承元を解決し、**規則の本文を複製した Markdown** をプロジェクトの `.claude/code-style/rules/` へ生成する。

- 正本へのパス参照ではなく本文の複製なので、Profile の置き場所やパックの導入先に依存しない。
- どのエージェントも、プロジェクトにある同じファイルを読んで規約を知る。
- 監査の基準は、Profile の最新の正本ではなく**そのプロジェクトの生成済みキャッシュ**。実装者と監査者の基準がずれない。

生成先がプロジェクトの `.claude/` の下なのは、既存のプロジェクトとの互換のため。ハーネスの設定ではなく、このパックの生成物である。

## スキル

| スキル | 役割 |
|---|---|
| `init` | Profile を選び、依存を解決してキャッシュを生成する |
| `review` | 差分または指定範囲を、生成済みキャッシュに照らして監査する（編集しない） |
| `fix` | 指定範囲を監査し、明確な違反を実際に修正する（基準は review と同じ） |
| `curate` | ユーザーの修正から Profile の更新案を作る（正本は変更しない） |

`rules/code-style.md` は、どのセッションも読むルール。ソースを書く前にプロジェクトのキャッシュを確かめ、無ければ `init` を案内する、という入口だけを定める。

## Profile の置き場所

**このパックは Profile を同梱しない。** Profile は利用者自身のコードスタイルなので、パックの外に置く。置き場所は次の順で決まる。

1. スクリプトの引数 `--profiles-root`
2. 環境変数 `ADF_CODE_STYLE_PROFILES`
3. ユーザーデータ領域の `config/code-style.json` の `profilesRoot`
4. ユーザーデータ領域の `code-style/profiles`

ユーザーデータ領域は環境変数 `ADF_HOME`、無ければホームディレクトリの `.adf`。

```json
{
  "profilesRoot": "<Profile を置いたディレクトリ>"
}
```

書式は `skills/curate/profile-schema.md`。置き場所の直下に `INIT.md` を置くと、その Profile 群に固有の手順（候補の絞り方、選んだときに決める項目、古い選択からの移行）を `init` に与えられる。

## 機械判定

`scripts/check_style.py` は、規則のうちパターンで決着するものを判定する。監査役は、スクリプトに任せられない規則だけを判読する。

- 検査は Profile の**名前**（`<owner>/<name>` の `<name>`）に結び付いている: `common`、`cpp`、`unreal-cpp`、`unreal-build-rules`、`python`、`verse`。プロジェクトがその名前の Profile を選んでいるときだけ有効になる。ほかの名前の Profile は判読でだけ判定される。
- 検査が引用する節番号は、検査が作られたときの Profile のもの。これらの名前を付ける Profile は、その規則と節の並びを引き継ぐ（`profile-schema.md` §8）。
- 実行のたびに「何を頼まれ、何を実際に検査し、どの規則が動いたか」を出す。対象を指定されたのに 1 ファイルも検査しなかった実行は、終了コード 2（何も測っていない）で終わる。

```bash
python scripts/check_style.py                     # 未コミットの変更と未追跡ファイル
python scripts/check_style.py --staged            # ステージ済みの変更
python scripts/check_style.py --diff origin/main  # 起点からの変更
python scripts/check_style.py --all Source/       # 指定範囲の全行
python scripts/check_style.py --json              # 機械可読の出力
```

人が書いたコードにも同じ判定をかけられる（エディタの診断表示など）。判定の本体はこのスクリプト 1 本で、規則を二重に持たない。

## ハーネス固有の拡張

「規約を読んでから書く」ことを強制できるのは、書き込みを横取りできるハーネスだけ。その実装はこのパックではなく `harnesses/<harness>/extensions/code-style/` にある。拡張が無いハーネスでは、エージェントが指示に従って自分で読む。

## スクリプト

Python の標準ライブラリだけを使う。

| スクリプト | 役割 |
|---|---|
| `resolve_profiles.py` | Profile の列挙、frontmatter の解析、依存の解決 |
| `render_cache.py` | 解決した Profile をプロジェクトのキャッシュへ展開する（`--check` は書き込まない） |
| `validate_profiles.py` | Profile の正本の検証 |
| `check_style.py` | 機械判定 |

## テスト

```bash
python -m unittest discover -s plugins/code-style/tests
```
