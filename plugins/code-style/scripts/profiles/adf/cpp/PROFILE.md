---
profile-id: adf/cpp
display-name: ADF C++ Code Style
version: 1.6.0
kind: language
extends:
  - adf/common
paths:
  - "**/*.{h,hh,hpp,hxx,cpp,cc,cxx,inl,ixx}"
description: C++の型分類、宣言順、アクセス指定子、整形、初期化、ヘッダーとソースの対応規則。
---

# ADF C++ Code Style

## 1. 型の主目的による分類

`class`か`struct`かではなく、その型の主目的で宣言順を決める。

### 1.1 データ中心の型

以下を主目的とする型はデータ中心として扱う。

- 他のクラスや構造体のメンバー変数として保持される。
- 関数呼び出しの引数、戻り値、Options、Params、Result、Configとして受け渡される。
- 値、状態、設定、行データ、シリアライズ対象を表す。
- 標準コンテナの代替としてデータ集合を表す。
- 操作関数が多くても、その操作が保持データへの限定された検索、検証、変換、列挙である。

メソッド数だけでデータ中心かどうかを判断しない。

### 1.2 振る舞い中心の型

以下を主目的とする型は振る舞い中心として扱う。

- サービス、レジストリ、マネージャー、コントローラー、ウィジェット、タスクとして処理を提供する。
- 外部から保持されるデータそのものより、ライフサイクルや操作の提供が主目的である。
- メンバー変数が処理を実現するための内部状態である。

### 1.3 判断が揺れる場合

- 「何ができる型か」より「何として保持・受け渡しされる型か」を優先する。
- 完全なデータ型として利用者が値を直接組み立てるならデータ中心とする。
- 判断できない場合は、既存の同種型を確認し、それでも不明ならユーザーへ確認する。

## 2. 宣言カテゴリの基本順

### 2.1 振る舞い中心

1. 利用者が使う内部型・型エイリアス。
2. 定数。
3. 関数。
4. 変数。

### 2.2 データ中心

1. 利用者が使う内部型・型エイリアス。
2. 定数。
3. 変数。
4. 関数。

カテゴリ内では必要に応じて`public`、`protected`、`private`の順で並べる。

## 3. アクセス指定子

- 最初のメンバーの前に必ず明示的なアクセス指定子を書く。
- `struct`でも最初に`public:`を書く。
- 宣言カテゴリが変わる境界では、同じアクセスレベルでもアクセス指定子を再掲する。
- 同じカテゴリかつ同じアクセスレベルの中では、アクセス指定子を再掲しない。
- 関数の中で定義するローカルな`struct`／`class`（テストのケース表など）にも適用する。

例:

```cpp
struct FOptions
{
public:
	// Variables.

public:
	// Functions.
};
```

関数の中で定義するローカルなケース表の例:

```cpp
// NG
struct FRefusedTimeoutCase
{
	FString Label;
	TSharedPtr<FJsonValue> TimeoutSecondsValue;
};

// OK
struct FRefusedTimeoutCase
{
public:
	// Name of the case, used only to tell the assertions apart.
	FString Label;

	// Value placed in the TimeoutSeconds argument of the request.
	TSharedPtr<FJsonValue> TimeoutSecondsValue;
};
```

## 4. 内部型と型エイリアス

- そのクラスの利用者が直接使う内部型、enum、型エイリアスは先頭へ置く。
- 利用者が使わない実装補助型は、関連する関数またはデータの近くへ置いてよい。
- 部分的な`friend`公開のためのアクセスアダプタ型は、関連メンバーの近くまたはクラス末尾へ置く。
- iteratorなど特定APIと強く結び付く型エイリアスは、そのAPIの近くへ置いてよい。

## 5. 定数

- 利用者が参照する定数、識別子、既定値、列名などは定数カテゴリへ置く。
- privateメンバー名など、利用者が限定される実装用定数は先頭へ強制せず、関連データまたは関連関数の近くへ置いてよい。
- 定数宣言に限り、可読性が明確に向上する場合は代入位置を揃えてよい。

## 6. Delegate

### 6.1 非static Delegate

- Delegate型の宣言は内部型・定数カテゴリへ置く。
- Delegateインスタンスは変数カテゴリへ置く。
- Delegate Handleも変数カテゴリへ置く。

### 6.2 static Delegate

- 関数カテゴリと通常変数カテゴリの間に、Delegate型宣言とstatic Delegateインスタンスをまとめて置く。
- 同じstaticイベントを構成する宣言とインスタンスを分離しない。

## 7. 関数カテゴリ内の順序

同じアクセスレベルの関数は、原則として以下の順に置く。

1. `Register`、`Unregister`などの登録・解除関数。
2. `Get`、`Create`、Factory、Singleton取得などのstatic関数。
3. コンストラクタ。
4. デストラクタ。
5. 基底クラスとインターフェースのoverride。
6. 自前の公開関数。
7. 自前のprotected関数。
8. 自前のprivate関数。

Override区画は、継承ツリーの上位から順に置く。

- 例: `UObject`相当の基底、直接の基底、インターフェース、自前関数。
- 同じクラスで複数インターフェースを実装する場合は、クラス宣言の継承リスト順に合わせる。
- Override区画内ではアクセス指定子を細分化せず、コメントと空行で区切る。

## 8. friend

- 特定のクラスだけに構築を許可する`friend`は、コンストラクタの近くへ置く。
- 特定データへのアクセス目的なら、そのデータの近くへ置く。
- 明確な関連箇所がない場合はクラス末尾へ置く。

## 9. ヘッダー内実装

ヘッダー内へ実装を書いてよいのは以下だけとする。

- 意図的にinline化したい関数。
- テンプレート関数またはテンプレートクラスの実装。
- `PURE_VIRTUAL`相当の宣言。
- インターフェース側の空実装または単純なreturnだけの既定実装。

派生クラスのoverrideは、処理がreturn一行だけでも原則ソースへ実装する。

## 10. ヘッダーとソースの対応

- ソース内の定義順はヘッダー内の宣言順と一致させる。
- public、protected、privateだけでなく、各セクション内の順序も一致させる。
- staticメンバー変数の定義位置もヘッダーの宣言位置に対応させる。
- ヘッダー先頭側のstaticメンバーはソースでも対応する関数より前へ置く。
- ヘッダー末尾側のstaticメンバーはソースでも末尾側へ置く。
- 関数を追加したとき、ソース末尾へ機械的に追加しない。

## 11. 初期化

### 11.1 宣言時初期化

以下の完全なデータ型では、利用者が既定値をヘッダーから理解できるよう宣言時初期化を使う。

- 関数引数として使うOptionsやParams。
- Result、Config、設定データ。
- 利用者が直接生成して値を調整する構造体。
- 初期値が型の公開契約を構成するデータ。

### 11.2 コンストラクタ初期化

以下はコンストラクタ初期化を基本とする。

- 振る舞い中心の型の内部状態。
- 利用者が初期値を知る必要のないメンバー。
- コンストラクタ引数、他メンバー、実行環境に依存する値。
- 初期化処理を一箇所へ集約した方が責務が明確な値。

迷った場合はコンストラクタ初期化を選ぶ。ただし完全なデータ型では宣言時初期化を優先する。

### 11.3 初期化リスト

コロンとカンマを行頭へ置く。

```cpp
FExample::FExample()
	: FirstValue(0)
	, SecondValue(false)
{
}
```

## 12. const

- `const`を付けられる変数、引数、参照、メンバー関数には原則として付ける。
- 変更するものだけ`const`を外すという考え方を採用する。
- 宣言時点で不変性を読み取れることを優先する。
- ポインタは、指す先を変更しない場合に左側の`const`を付ける（`const UObject*`）。ポインタそのものの`const`（`UObject* const`、`const UObject* const`）はこの原則の対象外とし、付けなくてよい。

## 13. テンプレート

- `template <class T>`のように`template`と`<`の間へ空白を置く。
- 長くなる場合はテンプレート引数を1行1つへ展開し、閉じ`>`を独立行へ置く。

```cpp
template <
	class TElement,
	class TAllocator
>
class TContainer;
```

## 14. 演算子

- 使用言語・フレームワークの現行公式規約へ合わせる。
- C++では`operator==`、`operator!=`、`operator*`のように`operator`と演算子の間へ空白を入れない。
- 既存Legacyコードの`operator ==`は、無関係な変更として一括修正しない。

## 15. インデントと名前空間

- インデントにはタブを使う。行頭のインデントにスペースを使わない。
- 桁位置の判断はタブ幅4として行う。
- 行頭より後ろの位置揃え（コメントや代入の縦位置合わせ）にタブを使わない。Common Profile「可読性」の縦位置揃え禁止と同じ理由による。
- 継続行のインデントもタブで行う。関数引数の展開、初期化リスト、条件式の展開すべてに適用する。
- 名前空間内は1段インデントする。
- ネストした名前空間では深さに応じてインデントする。

`.editorconfig`が存在する場合はその設定と一致していることを確認する。矛盾する場合はCommon Profile「生成物と既存規則」に従い、黙って一方を無視せずユーザーへ報告する。

## 16. 複数継承

複数行にする場合はコロンとカンマを行頭へ置く。

```cpp
class FExample
	: public FBase
	, public IFirstInterface
	, public ISecondInterface
{
};
```

## 17. 関数宣言と呼び出し

- 120文字以内に自然に収まる場合は1行を維持する。
- 改行する場合は1引数1行とする。
- 開き括弧の後に最初の引数を残さない。
- 閉じ括弧は独立行へ置く。

```cpp
void Execute(
	const FString& Source,
	const FString& Destination,
	const bool bForce
);
```

呼び出し側も同じ形式を使う。

### 閉じ括弧の後にトークンが続く場合

`= 0`、`const`、`override`、`noexcept`、初期化リストのコロンなど、閉じ括弧の後ろに何かが続く宣言でも、**閉じ括弧を最終引数と同じ行へ戻さない**。閉じ括弧を独立行へ置き、後続トークンはその行へ続けて書く。

誤:

```cpp
virtual bool RemoveDatabaseFromNormalizationSet(
	const FString& NormalizationSetPath,
	const FString& DatabasePath,
	int32& OutRemovedCount,
	FString& OutError) = 0;
```

正:

```cpp
virtual bool RemoveDatabaseFromNormalizationSet(
	const FString& NormalizationSetPath,
	const FString& DatabasePath,
	int32& OutRemovedCount,
	FString& OutError
) = 0;
```

`const`／`override`／`noexcept` を伴う場合も同じ形にする。

```cpp
virtual FString BuildLabel(
	const FString& Prefix,
	const int32 Index
) const override;
```

### ネストした呼び出しを改行する場合

- 引数に置いた関数呼び出しが複数行に展開される場合は、外側の呼び出しも開き括弧の直後で改行し、内側の呼び出しを独立した行に置く。`Outer(Inner(`のように、外側の開き括弧の後ろへ内側の呼び出しを続けない。
- 呼び出しが1段深くなるごとに、インデントを1段下げる。
- 閉じ括弧は呼び出しごとに独立した行に置き、その呼び出しを開いた行と同じインデントにそろえる。`)));`のように複数の閉じ括弧を1行にまとめない。
- 内側の呼び出しが1行に収まり、外側を含めた全体も120文字に収まる場合は、この節を適用せず1行のままにする。
- 次も対象に含める。
	- `return Outer(Inner(`や`const FValue Value = Outer(Inner(`のように、呼び出しの前に`return`や代入がある場合。
	- `Outer(*Inner(`、`Outer(!Inner(`のように、内側の呼び出しに単項演算子が付いている場合。単項演算子は内側の呼び出しと同じ行に置く。
- `if`・`while`・`for`・`switch`の括弧は呼び出しではないため、外側の呼び出しに数えない。`if (TestTrue(`のように制御文の括弧の直後へ呼び出しを続けてよい。条件の中で呼び出し同士が入れ子になる場合（`if (TestTrue(Outer(Inner(`）は、その呼び出し同士にこの節を適用する。
- マクロ呼び出しは関数呼び出しと同じに扱う。派生Profileが行幅の例外を定めたマクロは、その規則に従う。
- 複数行になるラムダを引数に渡す場合は、開き括弧の直後で改行し、キャプチャリストから始まるラムダを独立した行に置く。`BindLambda([this]()`のように開き括弧の後ろへラムダを続けない。ラムダ全体が1行に収まる場合は1行のままにする。

誤:

```cpp
OutHandles.Add(Registry.Register(MakeSectionDesc(
	TEXT("Turn.Log"),
	LOCTEXT("TurnLoggingName", "Turn Logging"),
	TEXT("Game.Turn"),
	0,
	VariableItems,
	FText()
)));
```

正:

```cpp
OutHandles.Add(
	Registry.Register(
		MakeSectionDesc(
			TEXT("Turn.Log"),
			LOCTEXT("TurnLoggingName", "Turn Logging"),
			TEXT("Game.Turn"),
			0,
			VariableItems,
			FText()
		)
	)
);
```

ラムダを渡す場合の誤:

```cpp
TimerDelegate.BindLambda([this]()
{
	Tick();
});
```

ラムダを渡す場合の正:

```cpp
TimerDelegate.BindLambda(
	[this]()
	{
		Tick();
	}
);
```

## 18. 条件式

- 短い条件式はできるだけ1行へ収める。
- 長くなる場合は、開き括弧の直後で改行する完全展開形式を使う。
- `if (FirstCondition &&`のように最初の条件を先頭行へ残す中間形式は新規コードで使わない。

```cpp
if (
	FirstCondition &&
	SecondCondition &&
	ThirdCondition
)
{
}
```

### 三項演算子を改行する場合

1行に収まらない三項演算子は、`if`の完全展開形式と同じ形にする。

- 式全体を括弧で囲み、開き括弧の直後で改行する。
- 条件・真の値・偽の値をそれぞれ独立した行へ置く。
- `?`と`:`は**行末**へ置く。行頭へ置く形は使わない。
- 閉じ括弧は独立行へ置く。

誤:

```cpp
const EQueueCongestion Congestion = IMyPluginCoreModule::IsAvailable()
	? IMyPluginCoreModule::Get().GetCommandDispatcher()->GetQueueCongestion()
	: EQueueCongestion::None;
```

正:

```cpp
const EQueueCongestion Congestion = (
	IMyPluginCoreModule::IsAvailable() ?
	IMyPluginCoreModule::Get().GetCommandDispatcher()->GetQueueCongestion() :
	EQueueCongestion::None
);
```

演算子を行末へ置くのは、`if`の完全展開形式（`FirstCondition &&`）と揃えるためである。1行に収まる場合は改行せず、その場合も式全体を括弧で囲む規則は変わらない。

## 19. 空行

- 連続する独立した`if`ブロックの間に空行1行を置く。
- 前提チェック群と本処理の間に空行1行を置く。
- ローカル変数の準備と、それを使う主要処理の間に必要に応じて空行1行を置く。
- 密接な代入、同一オブジェクトの構築、連続した初期設定は不必要に分離しない。
- 具象クラスで`override`を付けて並べる宣言群は、宣言同士の間に空行を挟まず連続して並べる。インターフェース側の純粋仮想（`= 0`）宣言は、宣言ごとに空行を置いてよい。
- メンバー変数の宣言同士は空行1行で区切る。前の宣言と次の宣言のコメントが連続しないようにする。

## 20. コメント形式

- 型、列挙体、クラス、構造体の説明には`/** ... */`を使う。
- 型（`class`・`struct`・`union`・`enum`・`enum class`・インターフェース）の説明コメントは、説明が1行に収まる場合でも`/**`、` * <説明>`、` */`の複数行に分けて書く。`/** <説明> */`の1行形式を使わない。
	- 名前空間スコープ（ファイルスコープを含む）の型と、クラスの中で宣言する入れ子の型の両方に適用する。関数の中で定義するローカルな型は対象外とする。
	- 型の直前に属性やマクロの行（`template <...>`、Unrealの`UCLASS(...)`など）がある場合は、その行の前にコメントを置く。

```cpp
// NG
/** Connection to the script runner. */
class IScriptPort

// OK
/**
 * Connection to the script runner.
 */
class IScriptPort
```

- メンバー関数とメンバー変数には`//`を使う。
- 名前空間スコープの関数（フリー関数）にも`//`を使う。
- すべてのメンバー変数に、役割を説明する`//`コメントを宣言の直前に付ける。自明に見える変数も省略しない。
- 関数の中で定義するローカルな`struct`のメンバー変数にも適用する（例はアクセス指定子の節を参照）。
- コメントは英語で書き、文として書く場合はピリオドで終える。
- コンストラクタ宣言の前には`// Constructor.`を書く。
- デストラクタ宣言の前には`// Destructor.`を書く。
- Override群は`// <Base> interface.`と`// End of <Base> interface.`で囲む。
- 自明に見えるgetter、setter、private helperも、利用意図の理解に必要ならコメントする。

## 21. 未使用引数

- シグネチャが固定されていて削除できない引数のうち、関数本体で一度も参照しないものは、型だけを残して変数名をブロックコメントで囲む。
- 関数の種類ではなく、本体に引数名が現れるかで判定する。override、インターフェース実装のスタブ、ラムダ、フレームワークから呼ばれるエントリポイント（テスト実行関数、デリゲートのハンドラー）のすべてに適用する。
- 同じファイルの既存コードが変数名を残していても、新しく書く関数はこの形にする。既存の行はCommon Profile「変更範囲」に従い、無関係な変更として直さない。

```cpp
// NG
bool StartPIE(const FStartPIEParams& Params) { return false; }

// OK
bool StartPIE(const FStartPIEParams& /* Params */) { return false; }

// OK: lambda
Ticker.AddTicker([this](float /* DeltaTime */) -> bool { return Tick(); });
```
