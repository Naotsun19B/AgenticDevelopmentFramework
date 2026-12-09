# code-style

選んだコードスタイルと規約（Profile）を、**実装するとき**と**監査するとき**の両方に同じ形で効かせるパック。実装が終わってから全面的に直すのではなく、書く時点で規約を知っている状態を作る。特定の言語やフレームワークに固定しない。

## 仕組み

`init` が、選んだ Profile とその継承元を解決し、**規則の本文を複製した Markdown** をプロジェクトの `.agents/code-style/rules/` へ生成する。

- 正本へのパス参照ではなく本文の複製なので、Profile の置き場所やパックの導入先に依存しない。
- どのエージェントも、プロジェクトにある同じファイルを読んで規約を知る。
- 監査の基準は、Profile の最新の正本ではなく**そのプロジェクトの生成済みキャッシュ**。実装者と監査者の基準がずれない。

生成先は、どのハーネスの名前も持たない `.agents/` の下の、このパックの名前のフォルダ（`.agents/code-style/`）。ハーネスの設定ではなく、このパックの生成物だから。人が書く上書き（`overrides/`）も同じフォルダに置き、リポジトリで追跡する。

以前の版は、同じものを旧い場所の `.claude/code-style/` に置いていた。読む側（書き込み時の強制、`check_style.py`、開発環境の診断）は、新しい場所が無ければ旧い場所を読む。`init` を実行し直すと、旧い場所の上書きを新しい場所へ移し（同じ名前のファイルが新しい場所にあれば移さずに警告する）、旧い場所の生成物と manifest を消し、空になった旧いフォルダを消す。移した上書きは、git では旧い場所の削除と新しい場所の追加に見えるので、両方をコミットする。

## 規約を守らせる 3 つの層

規約をプロジェクトへ展開するだけでは守られない。展開した規約は、エージェントにとって文脈の一部であって、強制ではない。規約を展開した後に書かれたコードにも違反が多く残り、まとめて直す作業が要ったことがある。そこで 3 つの層で担保する。

| 層 | 担うもの |
|---|---|
| 展開 | `init` が生成するキャッシュ。書く時点で規約を知っている状態を作る |
| 機械判定 | `scripts/check_style.py`。パターンで決着する規則を、判読より先に判定する。判読を、スクリプトに任せられない規則へ回すため |
| ゲート | 実装のラウンドの検証（`workflow` パックの `implement`）。スタイルの是正 → ビルド → スタイルの再判定、の順で通す |

- ゲートの順序には理由がある。是正はコードを書き換えるので、ビルドの後に行うと、検証した状態と最終の状態がずれる。一方、ビルドの検証には自動修正があり、是正の後に違反が再び混ざりうる。そこで、ビルドの後に機械判定だけの再判定（安い）を置く。
- 機械判定が 0 件でも、違反が無いとは言えない。宣言の順序、型の分類、初期化の方式、include の順序などは、判読でしか判定できない。
- まとめて直す作業が要った規則は、正本に無かったか、ほかのコードの参照が要る規則（既存の定数を探すなど）のどちらかだった。同じことが起きたら、まず正本の欠落を疑う。

## 規約の本文を減らすとき

規約の本文は、ソースを読み書きするセッションの文脈に入る。量を減らしたくなったら、次の順で進める。

- **効果を確かめずに本文を削らない。** 規約が守られなくなることが、いちばん避けたい結果。
- 機械判定で捕まえられる規則と、判断が要る規則を分ける。
- `review` の検出率を、削る前と後で比べる。
- 同じ規約が重ねて読み込まれる分は小さい（実測で、規約の読み込み量の 1 割強）。削減の本筋は、本文の量と、コードを書かないエージェントへ読ませないこと。

## スキル

| スキル | 役割 |
|---|---|
| `init` | Profile を選び、依存を解決してキャッシュを生成する |
| `review` | 差分または指定範囲を、生成済みキャッシュに照らして監査する（編集しない） |
| `fix` | 指定範囲を監査し、明確な違反を実際に修正する（基準は review と同じ） |
| `curate` | ユーザーの修正から Profile の更新案を作る（正本は変更しない） |

`rules/code-style.md` は、どのセッションも読むルール。ソースを書く前にプロジェクトのキャッシュを確かめ、無ければ `init` を案内する（自分の Profile が無くても同梱の Profile から選べる）、という入口だけを定める。

## 同梱の Profile

機械判定（`scripts/check_style.py`）と対になる Profile を、`scripts/profiles/adf/` に同梱している。パックの作者（Naotsun）が自分のプロジェクトで使っている Profile から、個人とプロジェクトの語を除いたもの。

| Profile | 内容 |
|---|---|
| `adf/common` | 言語に依存しない編集範囲、優先順位、可読性、コメントの言語 |
| `adf/cpp` | C++ の型の分類、宣言順、整形、初期化、ヘッダーとソースの対応（`adf/common` を継承） |
| `adf/unreal-cpp` | Unreal C++ の追加規則（`adf/cpp` を継承し、`adf/unreal-build-rules` を自動で加える） |
| `adf/unreal-build-rules` | `.Build.cs` / `.Target.cs` の規則（`adf/common` を継承） |
| `adf/python` | Python の命名、型注釈、不変性、整形、コメント（`adf/common` を継承） |

- **自動では選ばない。** `init` が、利用者の Profile と並べて選択肢に出すだけ。
- **読み取り専用の参照。** パックの更新で置き換わる。利用者の置き場所へは書き出さず、利用者の Profile を上書きしない。
- 自分の規約にしたいときは、自分の置き場所に自分の owner で Profile を作り、`extends` で同梱の Profile を継承して規則を足す。同梱の Profile と同じ id の Profile を自分の置き場所に置くと、そちらが優先される。
- 同じ場所の `INIT.md` が、同梱の Profile を選ぶときの手順（候補の絞り方、Unreal C++ を選んだときの Copyright の決め方）を `init` に与える。Copyright の文字列は、利用者が自分の名前を入れる形で決める。
- `verse` の検査に対応する Profile は同梱しない。作者の Verse の Profile は、規則の多くが Epic の「Verse Code Style Guide」の規則を日本語で書き直したもの（公式準拠の規則）で、その文書の再配布の条件を確かめられないため。

## Profile の置き場所

利用者自身の Profile は、パックの外に置く。置き場所は次の順で決まる。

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

置き場所がまだ無くてもエラーにはならない（警告を出し、同梱の Profile だけを一覧に出す）。

## 機械判定

`scripts/check_style.py` は、規則のうちパターンで決着するものを判定する。監査役は、スクリプトに任せられない規則だけを判読する。

- 検査は Profile の**名前**（`<owner>/<name>` の `<name>`）に結び付いている: `common`、`cpp`、`unreal-cpp`、`unreal-build-rules`、`python`、`verse`。プロジェクトがその名前の Profile を選んでいるときだけ有効になる。ほかの名前の Profile は判読でだけ判定される。
- 検査が引用する節番号は、検査が作られたときの Profile のもの。その本文は、`verse` を除いて同梱の `adf/<name>` にある。これらの名前を付ける Profile は、その規則と節の並びを引き継ぐ（`profile-schema.md` §8）。
- プロジェクトに `cache-manifest.md` が無い（`init` で Profile を選んでいない）ときは、どの検査も有効にならない。対象を指定された実行は、終了コード 2（何も測っていない）で終わる。選ばれていないスタイルを当てないため。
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

「規約を読んでから書く」ことの強制は、ハーネスごとに次の形で行う。判定に使う部品（規約のファイルの選び方、パスの照合、指摘の整形、パッチの読み取り）は、どれも `core/` のものを使う。

| ハーネス | 形 | やること |
|---|---|---|
| Claude Code | 拡張モジュール（`harnesses/claude/extensions/code-style/`） | 書き込みを横取りし、ループごとに読んだ規約を持つ。規約を読む前の最初の書き込みを 1 回拒否し、書き込みの後に、書いた行の指摘を返す。圧縮でやり直す |
| Codex、Antigravity | 編集ツールの前後のフック（`scripts/native-write-guard.ts`、`hooks/hooks.json`） | 規約の対象のファイルへの最初の書き込みを、規約のファイルごとにセッション（サブエージェントは自分の分）で 1 回拒否して、そのファイルを示す。書き込みの後に、`check_style.py` で、書いた行だけの指摘を文脈に足す。Codex は圧縮と `/clear` の後に記録を消す |

フックの形は、拡張モジュールと違い、モデルが規約のファイルを実際に読んだかを見ない（拒否の 1 回で示すだけ）。

Codex（`apply_patch`）だけは、ファイルを示す代わりに規約の本文を拒否に添えて渡す。Codex はフックの文 1 つを約 10KB に切り詰めて中ほどを落とし、モデルが読んだ規約のファイルの出力も同じように切られるため。本文を 6,000 バイト以下の部分に分け（見出しの前で切る）、拒否 1 回につき 1 つを `additionalContext` で文脈へ足す。フックの文は 1 つごとに切られるので、部分は切られずに届く。規約のファイルは最後の部分を渡した時点で読んだことにし、途中で別のファイルを書いても続きから渡す。最初の書き込みは部分の数だけ拒否される（44KB の規約で 11 回）。Antigravity のツールの後のフックは文脈を足せないので、指摘は次のモデル呼び出しの前に届く。

フックの形の設定は、ユーザーデータ領域（環境変数 `ADF_HOME`、無ければ `~/.adf`）の `config/code-style.json` の `onWrite` に書く。書かなかった値は既定のまま。

| キー | 既定 | 意味 |
|---|---|---|
| `requireRules` | `true` | 最初の書き込みを拒否して規約のファイルを示す（Codex は規約の本文を部分に分けて渡す） |
| `check` | `true` | 書き込みの後に機械判定の指摘を足す |
| `maxFindings` | `20` | 足す指摘の上限 |

状態（どの規約のファイルを示したか、上書きの前の指摘）は `state/code-style/write-guard/<セッション ID>.json` に置く。

## スクリプト

Python の標準ライブラリだけを使う。

| スクリプト | 役割 |
|---|---|
| `resolve_profiles.py` | Profile の列挙（利用者の Profile と同梱の Profile）、frontmatter の解析、依存の解決 |
| `render_cache.py` | 解決した Profile をプロジェクトのキャッシュへ展開する（`--check` は書き込まない） |
| `validate_profiles.py` | Profile の正本の検証（利用者の Profile と同梱の Profile を分けて数える） |
| `check_style.py` | 機械判定 |
| `profiles/` | 同梱の Profile と、その `INIT.md`。デプロイはスクリプトのフォルダをそのまま写すので、読むスクリプトと一緒に届く |

## テスト

```bash
python -m unittest discover -s plugins/code-style/tests
node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/patch-files.test.ts

# core/ の、書き込みの検査が使う部品（パスと glob、規則のファイル、検査の結果）
node --import ./tests/support/resolve-ts.mjs --test plugins/code-style/tests/path-globs.test.ts plugins/code-style/tests/rule-files.test.ts plugins/code-style/tests/style-findings.test.ts

# Codex と Antigravity のフック（配布物の実行用ファイルを組み立てて動かす）
python -m unittest tests.deploy.test_native_hooks
```
