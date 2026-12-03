---
profile-id: adf/unreal-build-rules
display-name: ADF Unreal Build Rules Style
version: 1.0.0
kind: framework
extends:
  - adf/common
paths:
  - "**/*.Build.cs"
  - "**/*.Target.cs"
description: Unreal Engineのビルドルールファイル（.Build.cs / .Target.cs）の整形、依存モジュール、ModuleRules・TargetRulesの記述規則。
---

# ADF Unreal Build Rules Style

本Profileは`.Build.cs`と`.Target.cs`だけに適用する。Unreal C++ Profileの規則は、ここに書いたものを除いて適用しない。

## 1. インデント

- インデントにはタブを使う。行頭のインデントにスペースを使わない。
- 桁位置の判断はタブ幅4として行う。

## 2. Copyright

- Copyrightを付けるかと、その文字列はプロジェクト固有上書きに従う（`/code-style:init`で決める）。
- 付ける場合は1行目を`// <Copyrightの文字列>`にし、2行目を空行にする。

## 3. エンジンの雛形の残骸

- エンジンの雛形が生成した記述を残さない。雛形のコメント（`// Uncomment if you are using Slate UI`など）、コメントアウトされた依存の追加文、要素が空の依存配列、使っていない`using`を削除する。

## 4. 依存モジュールのまとまり

- 依存モジュールの配列は、エンジンのモジュール、プロジェクトのモジュール、プロジェクトのプラグインのモジュールの順に並べ、まとまりの間に空行を1行置く。
	- エンジンに同梱されるプラグイン（`EnhancedInput`など）と、エンジンのフォルダへ入れたFabプラグインのモジュールは、エンジンのまとまりに入れる。
	- プラグインの中のBuild.csでは、同じプラグインのモジュールをプロジェクトのまとまりとして扱う。

```csharp
PublicDependencyModuleNames.AddRange(
	new string[]
	{
		"Core",
		"CoreUObject",
		"Engine",

		"MyGame",
	}
);
```

## 5. 波括弧

- 型、コンストラクタ、メソッド、制御文、配列とオブジェクトの初期化子の`{`は独立行へ置く。
- `if`、`else`、`for`、`foreach`、`while`の本体には、1文であっても必ず波括弧を付ける。

## 6. 依存配列の書式

- `*ModuleNames`、`*IncludePaths`、`*Definitions`へ複数の要素を追加する場合は、`AddRange(`の後で改行し、`new string[]`、`{`、要素、`}`、`);`をそれぞれ独立行へ置く。
- 要素は1行に1つ置く。
- 最後の要素の後にもカンマを付ける。
- 追加する要素が1つだけの場合は`AddRange`を使わず`Add("Module")`と書く。
- 特定の要素に理由が必要な場合は、その要素の直前の行に`//`コメントを置く。

## 7. using

- `using`は`System`の名前空間、その他の外部名前空間（`EpicGames.*`、`Microsoft.*`など）、`UnrealBuildTool`、プロジェクト自身の名前空間の順に並べる。
- 同じまとまりの中はアルファベット順にし、まとまりの間に空行を置かない。

## 8. ModuleRulesの記述順

コンストラクタの中は以下の順に置き、番号の間に空行を1行置く。

1. `ShortName`。
2. `PCHUsage`。
3. 依存とinclude path以外のコンパイル設定（`IncludeOrderVersion`、`CppCompileWarningSettings`、`FPSemantics`、`bValidateExperimentalApi`など）。
4. `PublicDependencyModuleNames`。
5. `PrivateDependencyModuleNames`。
6. `PublicIncludePaths`、`PrivateIncludePaths`。
7. 無条件の`PublicDefinitions`、`PrivateDefinitions`。
8. 条件付きの依存と定義（§9）。

- 他のプロパティより前に実行しなければならない呼び出しだけは先頭に置き、理由をコメントで書く。

## 9. 条件付きの依存

- 条件付きの依存は、無条件の依存配列より後ろに置く。
- 無条件の依存配列の中で条件分岐しない。三項演算子や配列の連結で要素を切り替えない。
- 条件を判定する`bool`のローカル変数には`b`接頭辞を付け、それを使う`if`の直前に置く。
- 1つの条件に関わる依存、定義、ディレクトリの追加は、同じ`if`ブロックにまとめる。

## 10. IncludeOrderVersionとDefaultBuildSettings

- `.Target.cs`のコンストラクタは`Type`、`DefaultBuildSettings`、`IncludeOrderVersion`、`ExtraModuleNames`の順に書き、`DefaultBuildSettings`と`IncludeOrderVersion`を省略しない。
- 1つのエンジン版でだけ開くプロジェクトでは、2つの値をそのエンジン版に対応する値に固定する（UE 5.8なら`BuildSettingsVersion.V7`と`EngineIncludeOrderVersion.Unreal5_8`）。
- 複数のエンジン版で開くプロジェクト（プラグインのホストプロジェクトなど）では、2つの値を`Latest`にする。
- プラグインのモジュールの`.Build.cs`には`IncludeOrderVersion = EngineIncludeOrderVersion.Latest;`を書く。対応する最も古いエンジン版が5.2より前の場合だけ`#if UE_5_2_OR_LATER`で囲む。
- プロジェクトのモジュール（`Source/`直下）の`.Build.cs`には`IncludeOrderVersion`を書かず、`.Target.cs`の値に従わせる。
