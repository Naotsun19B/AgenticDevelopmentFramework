---
profile-id: adf/unreal-cpp
display-name: ADF Unreal C++ Code Style
version: 1.17.0
kind: framework
extends:
  - adf/cpp
companions:
  - adf/unreal-build-rules
paths:
  - "**/*.{h,hpp,cpp,cc,cxx,inl}"
description: Unreal Engine C++の公式規約を基礎にした命名、Reflection、include、Unity Build、GC、設定型の追加規則。
examples:
  - EXAMPLES.md
---

# ADF Unreal C++ Code Style

本ProfileはUnreal Engine公式C++コーディング規約を基礎とし、ここに記載した追加・上書き規則を適用する。ここにない一般規則はUnreal Engineの現行公式規約へ従う。

## 1. UCLASS、USTRUCT、class、structの分類

- `UCLASS`か通常`class`か、`USTRUCT`か通常`struct`かだけで宣言順を変えない。
- C++ Profileの「データ中心」と「振る舞い中心」の分類を使う。
- Reflectionマクロの有無は型の役割判定を置き換えない。

## 2. UPROPERTYを持つデータ型

- データ中心の型に`UPROPERTY`がある場合は、クラスでも構造体でも変数カテゴリを関数カテゴリより先に置く。
- 完全なデータ型では、利用者が既定値を理解できるよう宣言時初期化を使う。
- 振る舞い中心のUObjectがGC追跡用の内部`UPROPERTY`を持つだけなら、振る舞い中心の関数先行レイアウトを維持する。

## 3. Editor Preferences、Project Settings、ini設定

- Editor Preferences、Project Settings、Config、GlobalUserConfigなどiniへ関わる`UCLASS`は、必ず設定用`UPROPERTY`を関数より先に置く。
- 設定項目の宣言順は、Details Panelまたは設定画面での表示順を意識して決める。
- 設定用`UPROPERTY`群の後で同じ`public:`を再掲し、コンストラクタ、登録、取得、overrideを置く。
- 設定項目ではない内部状態は、通常の変数カテゴリへ分離する。

## 4. 名前空間

- モジュール固有の通常C++型は、そのモジュールに対応する名前空間へ置く。
- `UCLASS`、`USTRUCT`、`UENUM`は名前空間へ入れない。
- 型名へ名前空間の構成要素を重複させない（`MyGame::FDefinition`であり、`MyGame::FMyGameDefinition`ではない）。
- 名前空間へ入れられない型（`UCLASS`、`USTRUCT`、`UENUM`と、`IMPLEMENT_*_AUTOMATION_TEST`が作るテストクラス）だけは、所属を示すモジュール名やプロジェクト名を型名に含める（`AMyGameActor`、`FMyGameTabSettings`、`FMyGamePieceMeshTopologyTest`）。
- 名前空間内は1段インデントする。

## 5. Unity Buildと内部リンケージ

- 無名名前空間を使用しない。
- `static`フリー関数を使用しない。
- `static`ファイルスコープ変数は必要最小限にし、原則避ける。
- ファイルローカルなhelperが必要な場合は、既存モジュール名前空間の中にファイル固有の名前付き名前空間を作る。
- 名前は`<クラス名>Internal`とする。クラス名から`F`・`I`・`U`などのUEプレフィックスを除いた部分に`Internal`を付加する（`FWidgetTreeController`なら`WidgetTreeControllerInternal`）。
- 対応するクラスを持たないテストの`.cpp`では、ファイル名に`Internal`を付加する（`PieceMeshTopologyTest.cpp`なら`PieceMeshTopologyTestInternal`）。
- `Private`接尾辞は使わない。命名が揺れると同種のhelperを探すときに両方を検索する必要が生じるため、`Internal`へ統一する。
- 名前付き`Internal`名前空間の中の関数にも`static`を付けない。

## 6. ヘッダーとソースの分離

- ヘッダーには宣言を置き、実装はソースへ置く。
- コンストラクタ、getter、setterも原則ソースへ置く。
- 例外はC++ Profileのヘッダー内実装規則に従う。
- 派生クラスのoverrideは、単純なreturnだけでも原則ソースへ置く。
- ソースの実装順はヘッダーの宣言順と一致させる。

## 7. ヘッダーのinclude順

原則として以下の順に置く。

1. Copyright。
2. `#pragma once`。
3. `CoreMinimal.h`。
4. Unreal EngineまたはFrameworkのヘッダー。
5. 自作モジュールのヘッダー。
6. バージョンやプラットフォーム条件付きinclude。
7. `*.generated.h`。
8. 前方宣言。

追加規則:

- `*.generated.h`は必ず最後のincludeにする。
- 継承に関わるヘッダーは、クラス宣言の継承リスト順をinclude順にも反映する。
- include群をカテゴリごとの空行で分断しない。
- マクロや条件コンパイルで必要な場合だけ空行やブロックを挟む。
- UHT、テンプレート、inline、リンク上の理由がない限り、前方宣言をincludeより前へ置かない。
- 多数の前方宣言を共有する必要がある場合は専用ヘッダー化し、通常のinclude順へ混ぜる。

## 8. ソースのinclude順

原則として以下の順に置く。

1. 対応する自身のヘッダー。
2. 同一モジュールのヘッダー。
3. 他の自作モジュールのヘッダー。
4. Unreal EngineまたはFrameworkのヘッダー。
5. バージョンやプラットフォーム条件付きヘッダー。

`UE_INLINE_GENERATED_CPP_BY_NAME`を使用する場合は、include群から空行1行を空けて置く。

### 最初のincludeは必ず対応する自身のヘッダーにする

これは順序の目安ではなく**Unreal Engineの強制ルール**である。UBTの`-StrictIncludes`（IWYU検証）が最初のincludeを見て、対応するヘッダーでなければ`Expected Xxx.h to be first header included.`でビルドを止める。

- `.cpp`内で最初に現れる`#include`は、常に対応する`.h`にする。
- `#if`ブロックの内側に置いてもよい。検証は**テキスト上で最初に現れるinclude**を見るため、ガードの中にあっても最初であれば通る。
- マクロ定義のためだけに他のヘッダーを自ヘッダーより前へ置かない。

#### ファイル全体をガードしていて、ガード条件にヘッダー由来のマクロを使う場合

「ガード条件を評価するには先に別のヘッダーをincludeする必要があるが、それをすると自ヘッダーが最初でなくなる」という衝突が起きる。この場合は**ガードを2段に分ける**。

- 外側のガードには、ビルド定義由来（`Build.cs`の`PrivateDefinitions`等）でincludeを必要としないマクロだけを置く。
- 外側のガードに入った直後に自ヘッダーをincludeする。
- ヘッダー由来のマクロを使う条件は、そのincludeより後ろの内側ガードに置く。

```cpp
#if MYPLUGIN_TRACE_ANALYSIS_SUPPORTED

#include "Xxx/Yyy/ObjectsExtractor.h"

// 内側ガードが依存するマクロを定義するヘッダーは、自ヘッダーの後ろで明示的にincludeする。
#include "MyPluginCore/MyPluginCoreGlobals.h"

#if UE_5_08_OR_LATER

// 残りのinclude・実装本体

#endif // UE_5_08_OR_LATER

#endif // MYPLUGIN_TRACE_ANALYSIS_SUPPORTED
```

ヘッダー由来のマクロをincludeより前で評価すると、マクロが未定義（0）と扱われて**ガードが閉じ、翻訳単位の中身が丸ごと消える**。ビルドは成功したままになるため気付けない。

- 全体をガードした`.cpp`を追加・変更したら、`Intermediate/Build/<Platform>/<Arch>/UnrealEditor/<Configuration>/<Module>/<File>.cpp.dep.json`の依存一覧に、**そのファイルの実装が必要とする固有のヘッダー**（ガード対象の機能のエンジンヘッダーやドメイン固有の型定義）が現れているかで、実体がコンパイルされたことを検証する。
- `.obj`のサイズを判定に使わない。共有PCHをincludeしている限り、中身が丸ごと消えていてもデバッグ情報で数百KBになる。
- 依存ヘッダーの**件数**で断定しない。小さく用途の絞られたファイルは実体があっても十数件に留まり、空の翻訳単位と件数の範囲が重なる。

## 9. コメント

- クラス、構造体、列挙体は`/** ... */`で説明する。説明が1行に収まる場合でも複数行に分け、入れ子の型にも適用する（C++ Profile §20）。`UCLASS`・`USTRUCT`・`UENUM`・`UINTERFACE`の型では、コメントをマクロの行の前に置く。
- メンバー関数とメンバー変数は`//`で説明する。
- AIが新規作成する宣言には、既存公開プラグインと同程度のコメントを付ける。
- コメントは英語で書く。
- 文として書くコメントはピリオドで終える。
- `// Constructor.`、`// Destructor.`を使用する。
- Unrealの基底またはインターフェースoverrideは以下の形式で囲む。

```cpp
// UObject interface.
virtual void PostInitProperties() override;
// End of UObject interface.
```

## 10. 命名

- Unreal Engineの現行公式命名規則を適用する。
- ローカル変数と引数を含むすべての変数名はPascalCaseにする。
- `i`、`j`、`c`のような単一小文字変数を使わない。
- 分かりやすさを優先し、名前が長くなることを許容する。
- `Length`を`Len`へ短縮するような不必要な省略を避ける。`Subdir`ではなく`SubDirectory`のように完全な語を使う。
- 変数名（メンバー変数、引数、ローカル変数、定数、構造体のフィールド）と関数名に単位（`Cm`、`Meters`、`Degrees`、`Radians`、`Seconds`、`Ms`など）を含めない。`UPROPERTY`かどうかを問わない。単位を変えても名前やシグネチャを変えずに済むようにするためである（`ColumnWidthCm`ではなく`ColumnWidth`、`GetSheetRectCm`ではなく`GetSheetRect`）。
	- `UPROPERTY`では、単位を`meta = (Units = "cm")`のように`Units`メタ指定子で示す。
	- `UPROPERTY`ではない変数では、宣言の`//`コメントに`in centimeters`のように単位を英語で書く。引数と戻り値の単位は関数の`//`コメントに書く。
	- ローカル変数は、リテラルや単位を変換する式で初期化するときだけ、コメントで単位を書く。単位をコメントに書いた宣言から値を受け取るだけなら書かなくてよい。
	- 例外: 外部が決めた名前には、その綴りに従ってよい。対象は、エンジンが決めた名前（overrideする関数の引数、エンジンAPIの名前）と、保存・送信する文字列キー（JSONキー、計測結果のキー）と同じ綴りの定数名である。
	- 例外: 同じ量を異なる単位で同じスコープに持つ場合は、変換後の変数だけ単位で区別してよい（`FMath::DegreesToRadians`の結果を受ける`PitchRadians`）。
	- 列数・ピース数のように物理単位ではない数え方を表す語（`InColumns`、`PerPiece`）は単位として扱わない。
- 受け取った値をメンバー変数へ保持する引数（コンストラクタ、setterなど）には`In`プレフィックスを使う。プレフィックスの後ろは、初期化するメンバー変数の完全名をそのまま付加する（例: メンバー`ArtifactStore`に対応する引数は`InArtifactStore`）。
	- 対応するメンバー変数が無い引数には、コンストラクタ・setterであっても`In`を付けない。通常の関数の引数にも付けない（`ApplyZoom(const double AxisValue)`であり、`InAxisValue`ではない）。
	- `In`を付けるかは、引数ごとに、その関数が値をメンバー変数へ保持するかだけで判定する。同じクラスや兄弟の型の既存の宣言、同じ形の既存の登録口、設計文書に書かれたシグネチャが`In`を付けていても、新しく宣言する引数に`In`を付ける理由にしない。
	- 既存の宣言に残る違反の`In`は、その宣言のシグネチャを今回変更しない限り直さない。シグネチャを変更する宣言（引数の追加・削除・型の変更）では、宣言・定義・その引数名を参照するコメントを含めて、その宣言の引数全体を直す。
	- レビューでは、今回新しく宣言した関数と、シグネチャを変更した関数にある違反の`In`は、文脈による判断の対象にせず違反として扱う。変更していない宣言の`In`は既存の違反として報告し、修正要求にしない。
- 参照渡しの出力には`Out`プレフィックスを使い、`InOut`は使わない。
- boolには`b`プレフィックスを使う。
- ローカル変数（ローカル定数を含む）と引数の名前を、保持する値の型名の最後の1語だけにしない。文脈を表す語を前置し、名前だけで「何のResponseか」「何のObjectか」が一意に分かるようにする（`FCommandResponse`を保持する変数・引数は`Response`ではなく`CommandResponse`、`UObject`は`Object`ではなく`SourceObject`）。
	- 型名は、名前空間と外側の型による修飾、および`F`・`U`・`A`・`E`・`I`・`S`・`T`のUEプレフィックスを除いた最後の名前とする（`FCameraFraming::FProjection`は`Projection`、`Core::FCommandRequest`は`CommandRequest`）。`TSharedPtr`・`TSharedRef`・`TObjectPtr`・`TOptional`などのラッパーは、中の型で判定する。
	- 語はPascalCaseの大文字で区切り、連続する大文字は1語として扱う（`FJsonObject`は`Json`と`Object`）。名前が1語だけで、その語が型名の最後の語と同じなら違反とする（`FCommandRequest`の`Request`、`FState`の`State`、`UBlueprint`の`Blueprint`）。
	- 名前が2語以上なら、型名と完全に一致していても違反ではない（`FCommandResponse CommandResponse`、`EErrorCode ErrorCode`、`FGraphSelector GraphSelector`）。
	- エンジンの型（`UObject`・`UWorld`・`UBlueprint`など）も例外にしない。
	- 引数は値・参照・ポインタのどの渡し方でも対象にする。ラムダの引数も含む（`const FState& State`ではなく`const FState& CameraState`、`const FCameraFraming::FProjection& Projection`ではなく`const FCameraFraming::FProjection& FramingProjection`）。
	- `Out`・`In`プレフィックス付きの引数は、プレフィックスを除いた部分で判定する（`FState& OutState`ではなく`FState& OutCameraState`、`FCommandResponse& OutResponse`ではなく`FCommandResponse& OutCommandResponse`）。
	- 略語（`Resp`、`Obj`、`ASC`）はこの規則ではなく、不必要な省略を避ける規則で扱う。
	- 例外: コンストラクタ・setterで`In`にメンバー変数の完全名を付加した引数は、`In`の規則を優先する（メンバー`State`に対応する`InState`）。
	- 例外: overrideする関数の引数は、基底の宣言と同じ名前にしてよい（`AddReferencedObjects(FReferenceCollector& Collector)`）。
	- 例外: range-forの要素変数はrange-forの規則に従う（`for (const FMismatch& Mismatch : Mismatches)`はコンテナ名の単数形なので違反ではない）。
	- 関数の中で定義するローカルな`struct`・`class`のメンバー変数は対象外とする。
- メンバー変数・ローカル変数には`~Ptr`・`~Ref`接尾辞を付けない。`TSharedPtr`・`TSharedRef`など型そのものが種別を伝えるため不要である。
- `TSharedRef<X>`を返すgetter関数は`GetShared~`と命名し、`~Ref`接尾辞は使わない（戻り値型で種別が明示されているため）。同名で`X&`を返す関数と区別する目的も兼ねる。
- ラムダのinit-captureで外部変数を別名キャプチャする場合は、`~Ref`・`~Ptr`接尾辞ではなく用途を示す名前にする。メンバーをUAF防止のため値コピーキャプチャする場合は`Captured`プレフィックスを使う。
- range-forループの要素変数名は、回す対象から次のとおり決める。省略形や単文字は使わない。
	- 名前の付いたコンテナ（ローカル変数・引数・メンバー変数）を回すときは、コンテナ名の単数形にする。語を足したり削ったりしない（`Points`は`Point`、`PieceActors`は`PieceActor`、`Cases`は`Case`、`Indices`は`Index`）。NG: `for (const FVector2d& Vector2d : Points)`、`for (const FSolvedCase& SolvedCase : Cases)`。OK: `for (const FVector2d& Point : Points)`、`for (const FSolvedCase& Case : Cases)`。
	- 修飾されたコンテナは最後の名前から作る（`Result.Captures`は`Capture`、`Internal::CellAspects`は`CellAspect`）。`In`・`Out`プレフィックス付きの引数は、プレフィックスを除いた名前から作る（`InInitialVariables`は`InitialVariable`）。
	- コンテナ名が`Array`・`List`・`Set`で終わる場合は、その語を除いた名前を単数形とする（`PieceList`は`Piece`）。
	- コンテナ名が単数形や集合名詞で単数形を作れない場合（`Contour`、`Geometry`、`Data`）は、コンテナ名の後ろに要素を表す名詞を付ける（`Contour`は`ContourPoint`、頂点の配列`Geometry`は`GeometryVertex`、`TArray<uint8>`の`Data`は`DataByte`）。
	- `TMap`などの連想コンテナを回すときは、要素名を`Pair`にしてよい。その場合は、ループ本体の先頭で`Key`と`Value`を、それが何であるか分かる名前のローカル変数に受けてから使い、本体で`Pair.Key`・`Pair.Value`を直接使わない。値を変更しない場合は`const`参照で受ける。
	- 単数形にする名前が無いもの（関数の戻り値、初期化子リスト`{...}`、その他の式）を回すときは、要素が何であるか分かる名前にする。型名だけの名前（`String`、`Vector2d`）にしない。関数名に複数形の名詞が含まれる場合は、その単数形を目安にする（`ToLines()`は`Line`、`GetPublishedPieceActors()`は`PublishedPieceActor`）。NG: `for (const FString& String : ToLines())`、`for (const TCHAR* Text : { TEXT("Solved"), TEXT("Scattered") })`。OK: `for (const FString& Line : ToLines())`、`for (const TCHAR* LayoutText : { TEXT("Solved"), TEXT("Scattered") })`。

```cpp
// TMap: name the element Pair, then give the key and the value their own names before using them.
for (const TPair<FName, int32>& Pair : PieceCountByName)
{
	const FName& PieceName = Pair.Key;
	const int32 PieceCount = Pair.Value;

	UE_LOG(LogMyGame, Log, TEXT("%s: %d"), *PieceName.ToString(), PieceCount);
}
```

- `TOptional<T>`の変数は、その値がどの処理段階のものかが分かる名前にする（例: パース済みの値を保持する変数には`Parsed`プレフィックス）。

## 11. auto

`auto`を使用できるのは以下だけとする。

1. 同じ宣言行に型名が明示されている場合。
2. ラムダ型変数。

禁止例:

- 戻り値だけから型を推論する`auto`。
- range-forの要素型としての`auto`。
- `static const auto`。

型を明示できる場合は明示する。

## 12. const

- 値渡し引数を含め、`const`を付けられるなら原則付ける。
- 宣言時点で不変であることを読み取れるようにする。
- 変更する必要があるものだけ`const`を外す。
- ポインタの`const`はC++ Profile「const」に従う。指す先の`const`（`const UObject*`）を付け、ポインタそのものの`const`（`UObject* const`）は付けなくてよい。

## 13. enum classの文字列変換

文字列変換が必要な場合は`LexToString`と`LexFromString`を使用する。

- Lex関数はグローバル名前空間へ宣言する。
- enumが名前空間内でも、引数型を完全修飾してLex関数をグローバルへ置く。
- `LexToString`の戻り値は`const TCHAR*`とする。
- `LexFromString`は`bool LexFromString(EXxx& OutValue, const TCHAR* String)`形式とする。
- 文字列比較は大文字小文字を区別しない`FCString::Stricmp`を使う。
- 共有文字列リテラルはソース内の名前付きネスト名前空間へ置き、`static constexpr const TCHAR*`として定義する。

### 自プロジェクトが所有しないenumは例外とする

エンジンやプラグインが定義するenum（自プロジェクトのコードで宣言していないもの）に対しては、**グローバル名前空間へ`LexToString`／`LexFromString`のオーバーロードを追加しない**。変換関数は`.cpp`内の`<クラス名>Internal`名前空間へ閉じ込め、`ToString`／`FromString`など`Lex`を冠さない名前で定義する。

理由は次の2点である。

- **エンジン側が後から同名のオーバーロードを追加しうる**。追加された時点でODR違反・多重定義になり、エンジンを更新しただけでビルドが壊れる。自分が所有していない型に対してグローバルな拡張点を占有しない。
- Optional依存プラグインのenumは、プラグイン無効時にヘッダーごと存在しない。グローバル宣言はガードの外に書けないため、そもそも成立しない。

この例外にあたる場合も、`FCString::Stricmp`による大文字小文字を区別しない比較と、`bool XxxFromString(EXxx& OutValue, const TCHAR* String)`という戻り値・引数の形は本節の規則どおりにする。

## 14. 制御フロー

- `if`、`else`、`for`、`while`、`switch`の本体には必ず波括弧を使う。
- `switch`の各`case`の処理は別行へ置く。
- 連続する独立`if`ブロックの間に空行1行を置く。
- `case`ラベル同士の間に空行1行を置く。
- 長い条件式はC++ Profileの完全展開形式を使う。

## 15. インクリメント演算子

- 戻り値を使わない単独文では後置`Index++`を使う。
- 前置は戻り値を利用する場合だけ使う。

## 16. 比較式と三項演算子

- 各比較式を必要に応じて括弧で囲み、複合条件の評価単位を明確にする。
- 三項演算子全体を括弧で囲む。
- `if`条件や関数呼び出しの外側括弧ですでに十分な場合、不要な二重括弧を追加しない。

## 17. 代入式

- 代入演算子を縦揃えしない。
- 変数名の直後に半角スペース1つを置いて`=`を書く。
- 定数宣言だけは、可読性が明確に向上する場合に代入位置を揃えてよい。

## 18. キャスト

- C形式キャストを使用しない。
- 通常の型変換には`static_cast`を使う。
- UObject系では`Cast`、`CastChecked`などUnrealのAPIを優先する。
- `const_cast`と`reinterpret_cast`は原則使用しない。
- 必要な場合は、必要性、代替手段、リスクをユーザーへ説明し、承認を得てから使用する。

### 18.1 派生型を経由したprotectedメンバーへのアクセス

エンジン型の`protected`メンバーを読む方法として、その型を継承しただけのアクセス用派生型を作り、メンバーポインタ（`Object.*(&FAccess::Member)`）を使うことがある。キャストではないが、カプセル化を回避する点で`const_cast`と同じく慎重に扱う。

- 許可するのは、**エンジンAPIで必要な情報へアクセスするための正規の手段が無い場合だけ**とする。公開getter、`UPROPERTY`のリフレクション、デリゲートなど正規の手段があるなら、そちらを使う。
- **自前で作る継承ツリーでは同じことをしない。** 自前の型なら、アクセサを追加するか`friend`を宣言する。
- アクセス用派生型の宣言には、読む対象と、正規の手段が無い理由をコメントで書く。
- 読み取りに限る。この経路でエンジン型の状態を書き換えない。
- アクセス用派生型は`.cpp`内の`<クラス名>Internal`名前空間へ閉じ込め、ヘッダーへ公開しない。

```cpp
/**
 * Reads the sample cache of a blend space player node. The node keeps it in a protected member that is neither
 * reflected nor exposed by a getter, so a derived type is the only way to name it. Read only.
 */
struct FBlendSpacePlayerSampleCacheAccess : public FAnimNode_BlendSpacePlayerBase
{
public:
	// Returns the sample cache the live node wrote in its last update.
	static const TArray<FBlendSampleData>& GetSampleCache(const FAnimNode_BlendSpacePlayerBase& BlendSpaceNode)
	{
		return BlendSpaceNode.*(&FBlendSpacePlayerSampleCacheAccess::BlendSampleDataCache);
	}
};
```

## 19. UObject、GC、所有権

- UObject参照をメンバーとして保持する場合は、原則`UPROPERTY()`でGC追跡する。
- 長期保持が不要な参照はメンバーへ保持しない。
- UObject派生型のポインタ（`TObjectPtr`を含む）の判定には、`nullptr`との比較や暗黙のbool変換ではなく`IsValid`を使う。`nullptr`との比較では、Garbage・Unreachableのオブジェクトが判定を通過してしまうためである。
	- 分岐だけでなく、テストコードと`check`・`ensure`・`TestNotNull`などのアサーションにも適用する。
	- 例外: 破棄が始まったオブジェクトにも処理を届けることを意図する場合は`nullptr`と比較し、その理由をコメントに書く（`TWeakObjectPtr::Get(true)`で受けたポインタからのデリゲート解除など）。
	- 例外: テストで、Garbageを返しうる読み出し（`TObjectPtr`の参照、`TWeakObjectPtr::Get(true)`）の結果に対し、Garbageかどうかではなく参照そのものの有無を検査する場合は`TestNull`・`TestNotNull`のままにし、その理由をコメントに書く（破棄後に参照が空になったことの検査、`Get(true)`で受けた破棄済みオブジェクトを読む前の確認など）。`TWeakObjectPtr::Get()`の結果はGarbageならnullになるため対象外とし、`IsValid`で判定する。
- 一時的で所有しない参照には`TWeakObjectPtr`を検討する。
- アセット参照やロード境界には`TSoftObjectPtr`または`TSoftClassPtr`を使う。
- Outer、Lifetime、Thread、生成、保持、破棄の判断が曖昧な場合はユーザーへ確認する。

## 20. TObjectPtrと対応エンジンバージョン

- UE4など`TObjectPtr`登場前のバージョンをサポートするプラグインでは、生ポインタで統一する。
- `TObjectPtr`登場後のエンジンだけをサポートするプラグインでは、メンバーUObject参照を`TObjectPtr`で統一する。
- 同じプロジェクトやプラグイン内で方針を混在させない。
- 関数引数とローカル変数まで機械的に`TObjectPtr`へ置き換えない。

## 21. 1ファイル1型

- 1つのヘッダー・ソースペアには型を1つだけ置く。主要な型と密接に関連するenumや小さな補助構造体も別ファイルにする。
	- クラスの中で宣言する内部型、関数の中で定義するローカルな`struct`・`class`とラムダは対象外とする。
	- テストの`.cpp`は型のファイルではないため、1ファイルに複数の`IMPLEMENT_*_AUTOMATION_TEST`を置いてよい。
- ファイル名は、主要な型の名前から`F`・`U`・`A`・`E`・`T`のプレフィックスを除いたものにする（`MyGame::FDefinition`は`Definition.h`、`AMyGameActor`は`MyGameActor.h`）。
	- `I`と`S`のプレフィックスは除かない（`IArtifactStore.h`、`SCommonUIProbeChildrenCounter.h`）。
	- 名前空間の名前はファイル名に付けない。§4により型名にも含まれない。
	- 1つの型の実装を複数の`.cpp`に分ける場合は`<型名><部分名>.cpp`にする（`FGenerator`の輪郭生成部は`GeneratorContour.cpp`）。
	- モジュール単位のファイル（§22.1）は対象外とする。
	- テストの`.cpp`は、テストクラス名からUEプレフィックスとモジュール名を除いたものにする（`FMyGamePieceMeshTopologyTest`は`PieceMeshTopologyTest.cpp`）。
- ヘッダーで宣言する関数を名前空間スコープのフリー関数にせず、状態を持たないクラスのstaticメンバー関数にする（例: `FSeedMixer::SeedOf`）。
	- `LexToString`・`LexFromString`は§13に従いグローバル名前空間のフリー関数にする。
	- `operator`のオーバーロードや`GetTypeHash`など、ADLで見つけられる必要がある拡張点はフリー関数のままにしてよい。
	- `.cpp`内の`<クラス名>Internal`名前空間のhelperは§5に従いフリー関数のままにしてよい。

## 22. フォルダ名

- 操作の方向や責務に応じたフォルダ名を使う。
- フォルダ名は原則複数形にする。
- 例: `Imports/`、`Exports/`、`Documents/`、`Members/`、`Utilities/`。

### 22.1 モジュールのディレクトリ構成

- `Public/`と`Private/`の直下にはモジュール名と同じ名前のディレクトリだけを置き、ソースファイルはすべてその中へ置く（例: `Source/MyGame/Public/MyGame/...`、includeは`"MyGame/..."`）。
- モジュール名ディレクトリの直下にはモジュール単位のファイル（`<Module>Globals.h`、`<Module>Module.cpp`、モジュールインターフェースの`I<Module>Module.h`・`<Module>Module.h`）だけを置き、それ以外は§22に従った責務ごとのサブディレクトリへ置く。

## 23. Slateクラス

Slateウィジェットは原則として以下の順に置く。

1. 利用者が使う内部型とDelegate型。
2. `SLATE_BEGIN_ARGS`から`SLATE_END_ARGS`。
3. `Construct`とデストラクタ。
4. 基底ウィジェットのoverride。
5. 自前の公開API。
6. protected helper。
7. private helper。
8. 状態変数。

ただし、C++ Profileの関数カテゴリ内順序に従い、overrideを自前APIより先に置く。

## 24. インターフェース

- インターフェース型は不要な変数セクションを作らない。
- デストラクタ、必須API、任意既定API、演算子を関数カテゴリとしてまとめる。
- 実装クラスのoverride区画は、継承リスト順に並べる。

## 25. 既存コード編集

- 変更地点だけを現在のProfileに合わせる。
- 周辺の宣言順を変更しないと新しい宣言を適切に配置できない場合は、必要最小限の移動に留める。
- ファイル全体の`auto`、operator表記、include順、宣言順を一括修正しない。
- 広範な整形が必要に見える場合は、実装とは分けてユーザーへ提案する。

## 26. finalキーワードの禁止

- クラス宣言に`final`を付けない。

```cpp
// NG
class FWSLogDevice final : public FOutputDevice { ... };

// OK
class FWSLogDevice : public FOutputDevice { ... };
```

## 27. JSON・ディレクトリ名の文字列リテラル

- JSONフィールドキーとして使う文字列リテラルはすべてPascalCaseにする。camelCaseは使わない（例: `"command"`ではなく`"Command"`、`"sessionId"`ではなく`"SessionId"`）。
- ファイルシステム上のサブディレクトリ名として使う文字列リテラルもPascalCaseにする（例: `"sessions"`ではなく`"Sessions"`）。
- 適用範囲はシリアライザ・デシリアライザ・パーサー・レポートビルダー・テストコードなど、文字列リテラルが登場するすべての箇所とする。

## 28. JSONキー・ファイル拡張子の定数化

- JSONフィールドキーおよびファイル拡張子は、文字列リテラルを直接使わず、`inline constexpr const TCHAR*`定数を専用ヘッダーへ集約する。
- JSONフィールド名がC++キーワードと一致する場合は、定数名の末尾へアンダースコアを付ける（例: `Virtual_ = TEXT("Virtual")`）。
- コマンドパラメータのスキーマ宣言側と、実際にJSONを読み取るパーサー側は、必ず同一の定数を参照する。片方だけ文字列リテラルを直書きすると、綴りのずれを自動テストで検出できない欠陥になる（キーが読まれずに黙って無視され、それでもコマンドは成功を返してしまうため）。

### 28.1 既存定数の探索義務

新しくJSONキーやファイル拡張子を書く前に、同じ綴りの定数が既に存在しないかを必ず検索する。

- 定数ヘッダーは同一モジュール内とは限らない。共通キーが上位モジュールへ集約されている場合がある。
- 検索せずに新しい定数を定義すると、同じキーに対して定数が二重化する。
- 該当する定数が見つからない場合にだけ、定数を新規追加する。追加先はプロジェクトの上書き規則に従う。

この規則は文章を読むだけでは満たせない。定数を書く直前に検索する手順として実行する。

## 29. ローカライズテキスト

- `NSLOCTEXT`は使用しない。代わりに`.cpp`ファイル単位で`LOCTEXT_NAMESPACE`を定義する。
- `#define LOCTEXT_NAMESPACE`は最終`#include`の直後に、空行を1行挟んで記述する。
- `#undef LOCTEXT_NAMESPACE`はファイル末尾（最終行）に記述する。
- 1ファイルに複数の名前空間文字列を混在させない。

```cpp
// ファイル先頭（最終 #include の直後）
#define LOCTEXT_NAMESPACE "MyPluginEditorFoo"

// ...本体...
const FScopedTransaction Transaction(LOCTEXT("DoSomething", "Do Something"));

// ファイル末尾
#undef LOCTEXT_NAMESPACE
```

## 30. ビルドルールファイル

- `.Build.cs`と`.Target.cs`の規則は`adf/unreal-build-rules`に置く。本Profileはこれらのファイルに適用しない。

## 31. 数値の限界値

`TNumericLimits<T>`が提供するのは`Min()`・`Max()`・`Lowest()`の3つだけである。この3つと、それ以外を区別して扱う。

- 最大値・最小値には`std::numeric_limits`ではなく`TNumericLimits<T>`を使う。例: `TNumericLimits<int32>::Max()`、`TNumericLimits<double>::Lowest()`。
- `TNumericLimits<T>`は`CoreMinimal.h`が`Math/NumericLimits.h`をincludeしているため追加のincludeを書かない。`Misc/NumericLimits.h`というヘッダーは存在しない。
- **無限大とNaNは`TNumericLimits<T>`に無い。** `Infinity()`も`QuietNaN()`も存在しないメンバーであり、書けばコンパイルエラーになる。これらには`<limits>`の`std::numeric_limits<T>::infinity()`・`std::numeric_limits<T>::quiet_NaN()`を使う。エンジン自身も`Math/Box.h`で`std::numeric_limits<T>::quiet_NaN()`を使っており、この用途では`std::numeric_limits`が正規の手段である。
- 「限界値はすべて`TNumericLimits`」と一般化しない。`TNumericLimits<T>`で書けるのは上の3つのメンバーに限られる。

## 32. Clang `-Werror`互換

Fab／Marketplaceのビルドは Clang に`-Werror`（`-Wundef`・`-Wcomment`・`-Wtrigraphs`などを含む）を付けて行う。以下はMSVCのローカルビルドでは警告にならないまま、そのビルドで落ちる書き方である。`-StrictIncludes`のC4668も、別のヘッダー経由で定義が届いていればすり抜ける。

- マクロを`#if`で評価するファイルは、そのマクロを定義するヘッダーを自分で`#include`する。include順に依存して未定義になると`-Wundef`でエラーになり、ガード内の宣言も消える（例: `WITH_AUTOMATION_TESTS`は`Misc/AutomationTest.h`、`WITH_ADDITIONAL_CRASH_CONTEXTS`は`GenericPlatform/GenericPlatformCrashContext.h`）。
- ブロックコメント（`/** ... */`を含む）の中に文字列`/*`を書かない（`-Wcomment`）。パスのglobは`/foo/*`ではなく`/foo/...`と表記する。
- ブロックコメントの中で、ポインタ型の`*`の直後に`/`を置かない。`TArray/UObject*/uint8`のような列挙は`*/`を形成してコメントをそこで終わらせ、残りがコードとして解釈される（UHTの場合は`UCLASS`や`GENERATED_BODY`が読み飛ばされてビルドが失敗する）。型名の列挙はカンマ区切りにするか、ポインタ型を`pointer`などの語に置き換える。
- 文字列リテラルにトリグラフ列（`??=`・`??(`・`??/`・`??)`・`??'`・`??<`・`??!`・`??>`・`??-`）を作らない（`-Wtrigraphs`）。必要なら`"?\?"`のように2文字目の`?`をエスケープする。
- 引数型だけが異なる複数のオーバーロードを持つAPIへ文字列リテラルなどを渡すときは、引数型を明示する（`-Wambiguous`）。エンジン版によってオーバーロードが増えることがある（例: `FHttpServerResponse::Create`に`FUtf8String`版がある版では`FHttpServerResponse::Create(FString(TEXT("...")), ...)`と書く）。
- `TMap`などの連想コンテナをrange-forで回すときは、要素を`const TPair<K, V>&`の参照で受ける。値コピーで受けると`-Wrange-loop-construct`になる。
- エンジン版によって要素型が変わるコンテナ（UE 5.8で`FJsonObject::Values`のキーが`FString`から`UE::FSharedString`へ変わった例）では、ループ変数の要素型を`TPair<...>`と綴らない。綴った型は、参照なら新しい版で「変換後の一時オブジェクトへの束縛」、値コピーなら古い版で「無駄なコピー」となり、どちらかの版で必ず落ちる。容器が実際に返す要素型から導いた別名を用意して使う。
- `return`文の直後に、同じ値を返す到達不能な`return`文を残さない（`-Wunreachable-code-return`）。キャッシュへ書き込みつつ値を返す呼び出しを`return`した後に、キャッシュ変数を返す行を重複させる形で起きやすい。

## 33. JSONのディープコピー

- 外部から受け取ったJSON（コマンド引数など）を複製するときに、`FJsonObject::Duplicate`／`FJsonValue::Duplicate`を使わない。`FJsonValue::Duplicate`は`EJson::Null`を扱わず無効な`TSharedPtr`を返し、複製結果をシリアライズした時点でJSON writerが`Assertion failed: IsValid()`でプロセスを落とす。
- ディープコピーには全`EJson`型を明示的に扱い、`null`を`FJsonValueNull`として複製する実装を使う。プロジェクトに既存の実装がないか先に探す。

## 34. Automation Testのフィクスチャ

- 複数のエンジン版をサポートするプロジェクトでは、Automation Testからリポジトリにコミットした`.uasset`を`LoadObject`しない。新しい版で保存したアセットは古い版で読めないため、テストが「フィクスチャ読み込み失敗」だけを理由に落ちる。
- テストが必要とするアセットは実行時にコードで生成し、終了時に破棄する（トランジェントパッケージ、またはテスト用の一時パッケージ）。フィクスチャの構成はテストコード上に明示する。
- 保存済みアセットに依存していないことの確認は、`CreatePackage`や`NewObject`の有無ではなく、`LoadObject`などの読み込み側を検索して行う。同じファイルが生成と読み込みの両方を使うことがある。

## 35. Automation Testの`RunTest`

- `IMPLEMENT_SIMPLE_AUTOMATION_TEST`の`RunTest`は`Parameters`を参照しないため、C++ Profile「未使用引数」に従い常に`const FString& /* Parameters */`と書く。
- `IMPLEMENT_COMPLEX_AUTOMATION_TEST`など、本体で`Parameters`を参照する場合は変数名を残す。

```cpp
// NG
bool FMyPluginRouteTimeoutRefusedTest::RunTest(const FString& Parameters)

// OK
bool FMyPluginRouteTimeoutRefusedTest::RunTest(const FString& /* Parameters */)
```

## 36. ログカテゴリ

- モジュールのログカテゴリは`Public/<Module>/<Module>Globals.h`で`DECLARE_LOG_CATEGORY_EXTERN`により宣言し、`Private/<Module>/<Module>Module.cpp`で`DEFINE_LOG_CATEGORY`により定義する。ログ専用のファイルを作らない。
- ログカテゴリの宣言には`<MODULE>_API`を付ける。

## 37. Copyright表記

- Copyrightを付けるかと、その文字列は、プロジェクトごとに`/code-style:init`で決め、プロジェクト固有上書きに記録する。正本では文字列を固定しない。
	- 付けない／個人用／会社用（会社ごとに文字列を決める）から選ぶ。会社のプロジェクトでは個人用のCopyrightを入れない。
	- 個人用は`Copyright <年> <著作者名>. All Rights Reserved.`とする（`<著作者名>`には、Copyrightを持つ人の名前を入れる）。年は制作を始めた年で固定し、開発が翌年以降に及んだら`<開始年>-<現在の年>`の範囲で書く（`2020-2026`）。
- 付ける場合は、`.h`・`.cpp`の1行目を`// <Copyrightの文字列>`にして2行目を空行にし、`Config/DefaultGame.ini`の`CopyrightNotice`に同じ文字列を設定する。
	- `.Build.cs`・`.Target.cs`は`adf/unreal-build-rules`「Copyright」に従い、同じ文字列を使う。

## 38. Reflectionマクロと`DECLARE_`マクロの行幅

- 次のマクロは、120文字を超えても1行で書く。C++ Profile「関数宣言と呼び出し」の1引数1行への展開を適用しない。
	- Reflectionマクロ: `UPROPERTY`、`UFUNCTION`、`UCLASS`、`USTRUCT`、`UENUM`、`UINTERFACE`、`UMETA`、`UPARAM`。
	- `DECLARE_`で始まるマクロ（`DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams`、`DECLARE_MULTICAST_DELEGATE_OneParam`、`DECLARE_LOG_CATEGORY_EXTERN`など）。
- Common Profile「可読性」の120文字の目安より本節を優先する。
- `meta = (...)`が長い場合も、`meta`の中身を含めて同じ行に書く。マクロの開き括弧の後や`meta = (`の後で改行しない。
- 行を短くする目的で、指定子や`meta`のキーを削らない。
- 1行で書く理由は2つある。マクロ名と指定子を組み合わせたgrep（`UPROPERTY(.*Units = "cm"`など）が1行で当たること。どの宣言の指定子かを1行で読めること。UHTは複数行も受け付けるので、ビルド上の制約ではない。
- 次は本節の対象外とし、C++ Profile「関数宣言と呼び出し」に従う。
	- `IMPLEMENT_`で始まるマクロ（`IMPLEMENT_SIMPLE_AUTOMATION_TEST`、`IMPLEMENT_MODULE`など）。
	- `DEFINE_`で始まるマクロ。
	- `UE_LOG`。宣言ではなく、書式文字列と引数を渡す呼び出しだからである。
- 1引数1行へ展開済みの既存のマクロは、§25に従い、その宣言自体を変更するときに1行へ戻す。

```cpp
// NG
UPROPERTY(
	EditAnywhere,
	Category = "Layout",
	meta = (Units = "cm", ClampMin = "1.0", ClampMax = "1000.0", UIMin = "1.0", UIMax = "1000.0")
)
double ColumnWidth = 10.0;

// OK
UPROPERTY(EditAnywhere, Category = "Layout", meta = (Units = "cm", ClampMin = "1.0", ClampMax = "1000.0", UIMin = "1.0", UIMax = "1000.0"))
double ColumnWidth = 10.0;
```

## 39. Pimpl

- 前方宣言した型を単独所有するメンバー変数（Pimpl）には、`TUniquePtr`ではなく`TPimplPtr`を使い、`MakePimpl`で生成する。
	- 例外: `TPimplPtr`で実現できない場合は`TUniquePtr`を使ってよい。対象は、基底型のポインタで保持する場合、既存のポインタの所有権を受け取る・手放す場合、配列、カスタムデリータ、`alignof`が16を超える型である。
