<!-- read-when: UE のビルド、Automation Test の実行 -->
# Codex での UE のビルドとサンドボックス（unreal-toolbox）

UnrealBuildTool は、ワークスペースの外（エンジンのディレクトリ、`%LOCALAPPDATA%\UnrealBuildTool`、`%TEMP%`）へ書き込む。そのため、既定の `workspace-write` のサンドボックスの中では、ビルドが必ず失敗する（UBT が何も出力せずに終了コード 1 で終わる）。

- ビルド（{{adf:skill unreal-toolbox:build}}）と Automation Test（{{adf:skill unreal-toolbox:run-automation-test}}）のコマンドを実行するときだけ、サンドボックスを外して起動する（`codex exec --sandbox danger-full-access "<ビルドのコマンド>"`）。
- 常時の権限は増やさない。`config.toml` の `sandbox_workspace_write` を変えない。ビルドを伴わない作業は、既定の `workspace-write` のまま行う。
- VS Code の Codex 拡張から動かすときも同じ制約がある。ビルドが理由の分からないまま失敗したら、まずサンドボックスを疑う。

Paseo のセッションから隔離環境で実行する場合も、実行元の `PASEO_WORKSPACE_ID` と `PASEO_AGENT_CWD` を子プロセスに引き継ぐ。標準スクリプトを使わずに直接起動する場合は対象ディレクトリで `{{adf:run unreal-toolbox:scripts/task_watch.py}}` に `build` または `test`、実行ファイル、引数の順で渡す。
