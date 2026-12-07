# VS Code 拡張の回帰チェック

VS Code の拡張と、生成されるプロジェクトファイルのうち、気づかないうちに壊れやすい箇所を確かめる。
どのチェックも、実際に起きた間違いを捕まえたものなので残している。

## 何に対して走るか

拡張は、ソースのままでは完結していない。パックから取り込むファイルは、デプロイが生成するときに複製される。
そのため、拡張を読み込むチェックは、ソースのフォルダではなく、生成後の配置に対して走る。
配置は、チェックの実行ごとに `tools/lay_out_extensions.py` が一時フォルダへ作る（`generated_extensions.js` が呼ぶ）。
配置を作るのと `check_style.py` を走らせるのに、環境変数 `ADF_TEST_PYTHON` の Python を使い、無ければ `python` を使う。`tests/run_all.py` から走らせると、`run_all.py` を動かしている Python が入る。単体で走らせるとき、`python` の無い PC では `ADF_TEST_PYTHON=python3 node verify_taskbar.js` のように渡す。
ユーザーの手元にだけ置く資産（`local:` の取り込み）は、この配置には入らない。

## 準備

`verify_grammar.js` だけは、VS Code と同じライブラリで字句解析するので、依存の導入が要る。

```bash
cd environments/vscode/tests
npm install
```

`node_modules/` と `package-lock.json` は追跡しない。

## チェック

| コマンド | 守っているもの | 前提 |
|---|---|---|
| `node verify_taskbar.js` | タスクバー拡張。マニフェストと実装の対応（宣言したコマンド、メニュー、アイコン名）。`UE_PROJECTS_ROOT` を与えると、各プロジェクトの生成済み `tasks.json` に、参照するタスクのラベルがあることも確かめる | なし |
| `node verify_features_panel.js` | Features パネル拡張。マニフェストと実装の対応、タイトルバーのボタンの順、現行と旧形式の文書・Q&A の記録・作業順の読み取り、タブの並び。`AI_WORK_FEATURE_ROOT` を与えると、手元の実文書も読む | なし |
| `node verify_build_progress.js` | ビルド進捗の拡張。マニフェストと実装の対応、UBT の `[n/m]` の読み取り、取り込んだ `build-status.js` を動的な `import()` で読めること、どの表示も同じ状態にしなければならない記録の表（`unreal-toolbox` の `tests/build-status-cases.js`）をこの拡張の更新の処理で読んだ結果、状態ごとの表示。`UE_PROJECTS_ROOT` を与えると、実プロジェクトに対して 1 回更新する | なし |
| `node verify_claude_status.js` | サービス状態の拡張。マニフェストと実装の対応、公式の状態の集約、ローカルの 529 の規則、2 つの信号の優先順、ツールチップ、設定ファイルへのフックの追記（サンドボックス内）、ループバックの受け口への 1 回の通し | なし（ネットワーク不要） |
| `node verify_code_style_diagnostics.js` | コードスタイル診断の拡張。マニフェストと実装の対応、このリポジトリの `check_style.py` を使い捨てのプロジェクトで走らせた結果が正しい位置・重大度の診断になること、既定ではランチャー経由で導入済みのチェッカーを呼ぶこと | Python |
| `node verify_python_command.js` | Python の起動コマンド。拡張へ取り込む `shared/python-command` が、デプロイの記録（`<ユーザーデータ領域>/dist/runtime.json`）のコマンドを使い、記録が無い・壊れているときは `python` にすること、呼ぶたびに読み直すこと、Python を起動する拡張がこのモジュールを取り込んで使うこと | なし |
| `node verify_grammar.js` | Unreal のリフレクション指定子の文法。VS Code の C++ 文法に注入を重ねて字句解析し、指定子とマクロ名だけにスコープが付くことを確かめる | `npm install`、`VSCODE_APP_ROOT`（VS Code の `resources/app`） |
| `node verify_usage.js` | 使用量のステータスバー。手元の実ファイルに対して、報告された枠ごとの項目が割合を表示し、出所を示すことを確かめる。項目は優先度ではなく表示している枠でたどる（Claude の使用量の API は、5 時間の枠が開いていないあいだ `5h` を返さず、`7d` が先頭に来る）。いまの値に無い枠と、配置に入らない手元のロゴのフォントに依存する確認は `SKIP` として名前を出す | 各ハーネスへのログイン。認証情報を読むので、自分の端末でだけ走らせる |
| `python -m unittest test_setup_vscode` | `setup_vscode.py` そのもの。使い捨てのプロジェクト（導入済みエンジン、ソースビルド、複数プロジェクトの上のフォルダ）に対して走らせ、最後まで動くこと、必要なタスクのラベル、再生成のタスクがランチャー経由でこのスクリプトを呼ぶこと、シェルのタスクに二重引用符が無いこと、旧い置き場所を指していないこと、Python を起動するタスクがランチャーから渡された `ADF_PYTHON`（無ければ `python`）を使うことを確かめる。別のドライブのフォルダを引数で渡す形と、フォルダの中で起動する形の両方を通す | Python |
| `python verify_projects.py` | 移行済みの UE プロジェクト。3 つのファイルの JSON としての正しさ、必要なタスクのラベル、未宣言の `${input:...}`、`.gitignore` の目印のブロックが 1 つだけであること | `UE_PROJECTS_ROOT` |

設定とキーバインドのマージ、拡張のパッケージと導入は、デプロイツールのテスト（`tests/deploy/test_vscode.py`）が確かめる。

## いつ走らせるか

- `extensions/` 配下を編集した後
- 拡張が取り込むパックのファイル（`imports.json` の取り込み元）を編集した後
- `packs/vscode-toolbox/scripts/setup_vscode.py` を変えた後（とくにタスクのラベルと `.gitignore` の目印）
- VS Code を更新した後（`verify_grammar.js` は同梱の C++ 文法を読む）
