---
name: lint-clang
description: MSVC では通るが Clang -Werror（Fab/marketplace ビルド等）では落ちる UE C++ の書き方を静的解析で検出する
---

## これは何か

marketplace/Fab のプラグイン審査ビルドや、その他 Clang トールチェーンでの UE ビルドは `-Werror` 付きで実行される。以下は **MSVC ローカルビルドでは検出できない**が Clang では即エラーになるパターンで、実際に Fab 差し戻しの原因になった実績がある。ビルドせずにソーステキストのスキャンだけで検出できるものを静的解析する:

| ルール | 内容 |
|---|---|
| `-Wcomment` | `/** ... */` ブロックコメント内に `/*` 列がある |
| `-Wtrigraphs` | 文字列リテラル中にトリグラフ列（`??=` `??(` `??/` `??)` `??'` `??<` `??!` `??>` `??-`）がある |
| `-Wrange-loop-construct` | `FJsonObject::Values` を `const TPair<FString, ...>&` の参照でイテレートしている（UE5.8 でキー型が `UE::TSharedString<char16_t>` に変わり一時オブジェクトへの参照バインドになる） |
| `-Wunreachable-code-return` | `return ...;` の直後（空白・コメントのみを挟んで）にもう一つ `return ...;` がある到達不能コード（例: builder チェーンの `return Xxx().BuildCached(Cache);` の後に不要な `return Cache;` が残っている） |

`-Wundef`（マクロ未定義）やオーバーロード曖昧など、マクロ展開・型解決が必要なものはテキストlintでは原理的に検出できない。それらは実際に Clang でコンパイルするしかない（`unreal-plugin-release:release` の Clang 事前ゲート参照。ただしそちらは**コンパイル段階のみ**の検証で、Installed Engine に対するプラグイン単体 Clang ビルドはリンクできない既知の制約がある）。

## 使い方

### プロジェクト全体をスキャン

```bash
{{adf:run unreal-toolbox:scripts/lint_clang_source_issues.py}}
```

引数なしの場合、カレントディレクトリの `Plugins/` と `Source/`（存在する方）を再帰的にスキャンする。`.git` / `.venv` / `venv` / `node_modules` / `Binaries` / `Intermediate` / `Saved` / `DerivedDataCache` は自動的に除外される。

### 特定ファイル・ディレクトリだけスキャン

```bash
{{adf:run unreal-toolbox:scripts/lint_clang_source_issues.py}} Plugins/MyPlugin/Source
{{adf:run unreal-toolbox:scripts/lint_clang_source_issues.py}} Foo.cpp Bar.h
```

### git の staged ファイルだけスキャン（pre-commit フックと同じ挙動）

```bash
git diff --cached --name-only --diff-filter=ACM -z -- '*.h' '*.hpp' '*.inl' '*.cpp' '*.cc' | xargs -0 -r {{adf:run unreal-toolbox:scripts/lint_clang_source_issues.py}}
```

（staged の対象ファイルが無ければ `xargs -r` によりスクリプトは実行されない）

終了コード: `0` = クリーン、`1` = 検出あり（該当行が `<path>:<line>: [<rule>] <message>` 形式で標準出力に列挙される）。

## 結果報告

- クリーンなら「Clang互換性lint: 検出なし」の一行で完了
- 検出があれば、ファイル・行・ルールごとに列挙し、該当箇所を `Read` で確認したうえで修正方針を提示する。各ルールの直し方:
  - `-Wcomment`: コメント中の `/*` を除去する（パスの glob 表記は `/foo/*` ではなく `/foo/...` にする等）
  - `-Wtrigraphs`: `??` の直後の文字をエスケープする（例: `"'??'"` → `"'?\?'"`）
  - `-Wrange-loop-construct`: ループ変数の `&` を外して値渡しにする（`const TPair<FString, TSharedPtr<FJsonValue>> Pair : Obj->Values`）
  - `-Wunreachable-code-return`: 直前の `return` 文が既に値を返しているので、後続の重複 `return` を削除する

## このプロジェクトに常設フックとして組み込みたい場合

`.githooks/pre-commit` に以下を追加し、`git config core.hooksPath .githooks` で有効化する（UAIP プロジェクトの実例を参照）:

```bash
launcher="$HOME/.adf/bin/adf_launch.py"
lint=(unreal-toolbox scripts/lint_clang_source_issues.py)
python_command="${ADF_PYTHON:-}"
if [ -z "$python_command" ]; then
    python_command=python
    command -v python > /dev/null 2>&1 || python_command=python3
fi
if [ -f "$launcher" ] && "$python_command" "$launcher" --locate "${lint[@]}" > /dev/null; then
    "$python_command" "$launcher" "${lint[@]}" "${staged[@]}" || exit 1
fi
```

ランチャーやこのパックが無い環境（未導入のマシン）では、`-f` と `--locate` の確認で安全にスキップされ、フック自体は壊れない。
このフックは git が起動するので、ランチャーが渡す `ADF_PYTHON` は、ランチャー経由のスクリプト（git-workflow のコミットなど）がコミットしたときにしか無い。無いときは `python` を使い、`python` が無いマシン（素の Ubuntu や macOS）では `python3` を使う。
ユーザーデータ領域を既定の場所から移している場合は、`launcher` をその場所に合わせる。

## 注意事項

- これはヒューリスティックな**テキストレベル**の静的解析であり、実際の Clang コンパイラではない。上記4パターン以外の Clang 固有エラーは検出できない
- `-Wunreachable-code-return` の検出は波括弧の深さを追跡する軽量スキャンで、`if` 本体に波括弧がない場合（`if (X) return A;` のような1行 if）はその `return` を条件付きとして正しく除外する。return 式の中の括弧（`{}` / `()` / `[]`）にある `;` では return 文を閉じないため、`return [this]() { Count++; return bAlive; };` のようにラムダを直接返す形も誤検知しない（ラムダ本体は独立したスコープとして走査する）。ただしマクロやプリプロセッサ分岐で括弧の対応が崩れると、その波括弧ブロック内では return が閉じずに見逃しが起こりうる
- 検出漏れの可能性がある場合や、新しい Clang エラーパターンを Fab から指摘された場合は、`lint_clang_source_issues.py` にルールを追加することを検討する（該当ファイル: このパックの `scripts/lint_clang_source_issues.py`）
