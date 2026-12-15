<!-- read-when: UE プロジェクト（.uproject または .uplugin）の開発 -->
# Unreal Engine の開発（unreal-toolbox）

UE プロジェクト（`.uproject` か `.uplugin` があるリポジトリ）での決まり。

- 真実のソースの優先順: UE の実行結果 > UBT / UHT > 実コンパイラ（MSVC / Clang）> Automation Test > UAIP で取得したエディタの状態 > Git diff > IDE の静的解析 > AI の推測。IDE がエラーを出しても UBT が通れば UBT を優先する。IDE が無警告でも、要るビルド・検証を通していなければ完了にしない。
- `Binaries/` `DerivedDataCache/` `Intermediate/` `Saved/` を手で編集しない（`Saved/Logs/` はデバッグのために読んでよい）。
- `.cpp` / `.h` / `.Build.cs` / `.Target.cs` / `.uplugin` / `.uproject` を変更したら、{{adf:skill unreal-toolbox:build}} で成功を確かめるまで完了報告をしない。
- `.h` / `.cpp` の追加・リネーム・移動・削除、モジュールの追加、`.Build.cs` / `.uplugin` / `.uproject` の変更の後は、{{adf:skill unreal-toolbox:regenerate-project}} でプロジェクトファイルを再生成する。
