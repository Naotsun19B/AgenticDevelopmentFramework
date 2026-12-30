# Unreal C++ Reflection Syntax（`unreal-cpp-syntax` / VS Code 拡張）

Unreal Engine の C++ リフレクションマクロ（`UCLASS`、`UPROPERTY`、`UFUNCTION`、`USTRUCT` 等）とその指定子に専用の TextMate スコープを付与し、カラーテーマで強調表示できるようにする文法拡張機能です。

## 要件と導入

- **VS Code:** 1.70.0 以降
- **プロファイルレイヤー:** `ue`
- **導入:** `~/.adf/config/deploy.json` の `environments.vscode` で配備します（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **文法インジェクション:** `source.cpp` と `source.c` に `syntaxes/unreal-reflection.tmLanguage.json`（スコープ名 `unreal.reflection.injection`）を注入します。コード実行や設定項目は持ちません。
