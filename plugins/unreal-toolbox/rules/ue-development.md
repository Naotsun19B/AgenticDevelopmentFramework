# Unreal Engine の開発（unreal-toolbox）

UE プロジェクト（`.uproject` か `.uplugin` があるリポジトリ）で作業するときの決まり。

## 真実のソース（優先順）

1. Unreal Engine の実行結果
2. UnrealBuildTool / UnrealHeaderTool
3. MSVC / Clang などの実コンパイラ
4. Automation Test
5. UAIP から取得した Unreal Editor の状態
6. Git diff
7. IDE の静的解析
8. AI の推測

**IDE の診断がエラーを出していても UBT が成功するなら UBT を優先する。** 逆に、IDE が無警告でも必要なビルド・検証を通していないなら完了扱いにしない。

## 生成ディレクトリ

`Binaries/` `DerivedDataCache/` `Intermediate/` `Saved/` を手で編集しない。ただし `Saved/Logs/` はデバッグのために読んでよい。

## ビルドが必須になる変更

`.cpp` / `.h` / `.Build.cs` / `.Target.cs` / `.uplugin` / `.uproject` を変更したら、ビルド（{{adf:skill unreal-toolbox:build}}）を実行して成功を確認するまで完了報告をしない。

## プロジェクトファイルの再生成が必須になる変更

- `.h` / `.cpp` の新規追加・リネーム・移動・削除
- 新規モジュールの追加
- `.Build.cs` / `.uplugin` / `.uproject` の変更

再生成は {{adf:skill unreal-toolbox:regenerate-project}} で行う。
