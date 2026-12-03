---
profile-id: adf/python
display-name: ADF Python Code Style
version: 1.0.0
kind: language
extends:
  - adf/common
paths:
  - "**/*.{py,pyi}"
description: PEP 8 / PEP 257 を基準に、命名、型注釈、不変性、整形、コメントの規則を加えたPython規約。
---

# ADF Python Code Style

## 1. 基準

- PEP 8 と PEP 257 に従う。本Profileが明示的に定める点だけ、PEP 8 と異なる形を使う。
- ruff、black、mypy などの設定がプロジェクトにある場合は、その設定と本Profileを両方満たす。両立しない場合はCommon Profile「生成物と既存規則」に従ってユーザーへ報告する。

## 2. インデントと行の長さ

- インデントはスペース4つとする。タブを使わない。
- 1行の長さはCommon Profileの120文字を目安とする。PEP 8 の79文字は適用しない。

## 3. 命名

- モジュールとパッケージは小文字の`snake_case`、クラスと例外は`CapWords`、関数・メソッド・変数・引数は`snake_case`、モジュールレベルの定数は`UPPER_SNAKE_CASE`とする。
- モジュール外へ公開しない名前には先頭に`_`を1つ付ける。
- 名前を省略しない。`len`→`length`、`subdir`→`sub_directory`、`cfg`→`config`、`idx`→`index`のように完全な語を使う。
- 1文字の名前を使わない。ループ変数、内包表記の変数、ラムダの引数、例外変数（`except ... as e`）にも適用する。
  - 例外: 値を捨てることを示す`_`だけは使ってよい。
- 真偽値を保持する変数、属性、プロパティ、および真偽値を返す関数は、`is_`、`has_`、`should_`、`can_`などの接頭辞で始める。
- 保持する値の型名と同じ名前のローカル変数を作らない。文脈を表す語を前置し、名前だけで何の値か分かるようにする（例: `CommandResponse`を保持する変数は`response`ではなく`command_response`）。
- パッケージ（ディレクトリ）名は、責務を表す複数形にする（例: `imports/`、`exports/`、`utilities/`）。
  - 例外: フレームワークやツールが名前を決めているディレクトリ（`tests/`、`migrations/`など）はその名前に従う。

## 4. import

- import はモジュール冒頭へ置き、標準ライブラリ、サードパーティ、プロジェクト内の3群に分けて、群の間に空行1行を置く。
- ワイルドカードimport（`from x import *`）を使わない。
- import を関数内へ置くのは、循環importの回避や重い依存の遅延読み込みなど理由がある場合だけとし、その理由をコメントへ書く。

## 5. 型注釈

- すべての関数とメソッドの引数と戻り値に型注釈を付ける。戻り値がない場合も`-> None`を書く。
  - 例外: `self`と`cls`には付けない。
- ローカル変数は、初期値から型が読み取れる場合は推論に任せてよい。空のコンテナや`None`で初期化するなど、初期値から型が読み取れない場合は注釈を付ける。
- `Optional[X]`や`Union[X, Y]`ではなく`X | None`、`X | Y`を使う。`List[str]`ではなく`list[str]`のような組み込み型を使う。
  - 例外: プロジェクトの`requires-python`がこれらの記法を実行できない版を含む場合は、その版で動く記法に従う。

## 6. 不変性

- モジュールレベルの定数には`typing.Final`を付ける。
- 生成後に変更しない値オブジェクトは`@dataclass(frozen=True)`で宣言する。
- 引数へ再代入しない。値を加工する場合は新しい名前の変数へ代入する。
- 変更しない固定長の並びには`list`ではなく`tuple`を使う。

## 7. 整形

### 7.1 引数の展開

- 120文字以内に自然に収まる場合は1行を維持する。
- 改行する場合は1引数1行とし、開き括弧の後に最初の引数を残さず、閉じ括弧を独立行へ置く。最後の引数の後にもカンマを付ける。
- 関数定義、関数呼び出し、リスト・辞書・タプルのリテラルすべてに適用する。

```python
def copy_file(
    source_path: Path,
    destination_path: Path,
    should_overwrite: bool,
) -> None:
    ...
```

### 7.2 条件式

- 短い条件式は1行に収める。
- 長くなる場合は条件全体を括弧で囲み、開き括弧の直後で改行して、1条件1行へ展開する。
- `and`と`or`は**行末**へ置く。PEP 8 が推奨する行頭配置は使わない。
- 閉じ括弧は独立行へ置き、`:`を続ける。

```python
if (
    is_first_ready and
    has_second_value and
    should_continue
):
    ...
```

### 7.3 条件演算子（`x if cond else y`）

- 条件演算子の式全体を括弧で囲む。1行に収まる場合も囲む。
- 1行に収まらない場合は、開き括弧の直後で改行し、真の値、`if`と条件、`else`と偽の値をそれぞれ独立した行へ置く。閉じ括弧は独立行へ置く。

```python
label = (primary_label if is_primary else fallback_label)

label = (
    build_primary_label(command_name, command_arguments)
    if is_primary
    else build_fallback_label(command_name)
)
```

### 7.4 空行

- トップレベルの定義の間は空行2行、メソッドの間は空行1行とする（PEP 8）。
- 連続する独立した`if`ブロックの間に空行1行を置く。
- 前提チェック群と本処理の間に空行1行を置く。
- ローカル変数の準備と、それを使う主要処理の間に必要に応じて空行1行を置く。
- 密接な代入、同一オブジェクトの構築、連続した初期設定は不必要に分離しない。

## 8. コメントとdocstring

- モジュール、クラス、公開関数・メソッドにはdocstringを書く。理解に必要なprivate関数にも書く。
- docstringはPEP 257 に従い、1行の要約、空行、本文の順で書く。
- すべてのメンバー変数に、役割を説明する`#`コメントを宣言の直前に付ける。自明に見える変数も省略しない。対象は次のとおり。
  - `__init__`などで代入するインスタンス属性（最初の代入の直前）。
  - クラス属性。
  - `dataclass`、`NamedTuple`、`TypedDict`のフィールド。
  - `Enum`のメンバー。
- メンバー変数の宣言同士は空行1行で区切り、前の宣言と次の宣言のコメントが連続しないようにする。

```python
class EditorProbe:
    """Polls the editor's HTTP port and reports whether it answers."""

    def __init__(self, port: int, timeout_seconds: float) -> None:
        # TCP port the editor's HTTP server listens on.
        self._port = port

        # Upper bound for one probe request, in seconds.
        self._timeout_seconds = timeout_seconds
```

## 9. 未使用引数

- シグネチャが固定されていて削除できない引数のうち、関数本体で一度も参照しないものは、名前の先頭に`_`を付ける。
- 呼び出し側がキーワード引数として渡しうる引数（公開APIのoverrideなど）は名前を変えない。代わりに本体の先頭で`del <引数名>`と書き、使わないことを明示する。

```python
# Positional-only callback: rename.
def on_timer(_elapsed_seconds: float) -> None:
    refresh()

# Override of a public method that callers may call by keyword: keep the name.
def handle_request(self, request: Request, context: RequestContext) -> Response:
    del context
    return self._dispatch(request)
```

## 10. 例外とログ

- 引数なしの`except:`を使わない。捕捉する例外型を明示する。
- `except Exception`で広く捕捉する場合は、広く捕捉する理由をコメントへ書き、例外を握りつぶさずにログへ残すか再送出する。
- ライブラリやツールの診断出力は`logging.getLogger(__name__)`で得たモジュールロガーへ書く。`print`はユーザー向けの出力にだけ使う。
