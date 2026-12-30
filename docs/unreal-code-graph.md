# UnrealCodeGraph をプロジェクトごとに設定する

ADF の `unreal-toolbox` を導入した Windows PC で、対象の `.uproject` があるワークスペースを開く。Python 3.11 以上と信頼できる [UnrealCodeGraph（UCG）](https://github.com/Naotsun19B/UnrealCodeGraph) の Windows x64 ポータブル版（`bin/ucg.exe` と `bin/ucg-desktop.exe`、および同梱の `lib/` 一式）を用意する。

- **対応版:** Paseo の専用画面（`UCG_EMBED_DATA_ONLY=1`）、AI の探索履歴、および `ucg://` 引用の再照合を使うには、これらに対応した **UCG v0.2.0 以降**（または `master` の対応ビルド）が必要。公開済みの `v0.1.0` ZIP には未収録。
- **関連文書:** UCG 本体の導入・CLI・MCP・埋め込み仕様は [UnrealCodeGraph README（日本語）](https://github.com/Naotsun19B/UnrealCodeGraph/blob/master/README_JP.md) と [CLI・MCP リファレンス](https://github.com/Naotsun19B/UnrealCodeGraph/blob/master/REFERENCE_JP.md) を参照。AI による探索・照合・フォールバックの運用規約は [UnrealCodeGraph の任意連携](../plugins/unreal-toolbox/references/unreal-code-graph.md)、Paseo の画面操作・端末間履歴共有・閲覧権限は [Paseo で Code Graph を開く](paseo-code-graph.md) を参照。

## 初回設定と再実行

Code Graph タブに案内が出たらクライアントを選び、コマンドをコピーして同じワークスペースのチャットで実行する。コピーだけでは送信されない。Paseo を使わない場合もチャットから実行できる。

| クライアント | スキル | プロジェクト設定 |
|---|---|---|
| Codex | `$unreal-toolbox:setup-code-graph` | `.codex/config.toml` |
| Claude Code | `/unreal-toolbox:setup-code-graph` | `.mcp.json` |
| Antigravity | `/unreal-toolbox-setup-code-graph` | `.agents/mcp_config.json` |

スキルはプレビューでプロジェクトと既存 DB を照合し、導入済みのクライアント設定に ucg を追加する。既存のラベル、実行ファイル、DB、更新権限を優先する。新規の場合は .uproject のファイル名をラベルにし、`.agents/unreal-code-graph/` に専用 DB を作る。実行ファイルは明示指定、環境変数 ADF_UCG_EXE、PATH、既存の登録から一意に決まる場所の順に探す。

- ユーザー設定に旧 ucg 登録があると他のワークスペースでも起動する。事前にコマンドと DB が旧登録に一致することを確かめ、その登録だけを解除し、以前の常駐 watch も停止する。既存の DB と Paseo の登録は残す。
- Git では追跡済みの対象や同名の異なる登録を上書きしない。既存の除外で足りない分は info/exclude に追加する。設定済みのクライアントに別の MCP があれば保持する。
- DB が複数のラベルを持つ場合は停止する。MCP が DB 全体を参照できるため、プロジェクト単位の専用 DB を用意する。
- Paseo の登録先はワークスペースのパスとサーバー ID で照合する。新規登録は認証済みの閲覧者への公開と更新を許可する場合だけ行う。既存登録の権限は維持する。Paseo にワークスペースがない場合は ADF_HOME/config/unreal-code-graph-local.json にローカル設定を保存する。
- 開いているセッションで MCP を再接続し、Code Graph を開き直す。設定ファイルが変わると、セットアップの記録と一致しなくなるため案内が再表示される。再実行で設定を検証し直せる。設定の一致と各クライアントからの接続成功は別途確認する。

## 監視と検証

MCP は接続ごとに読み取り専用の UCG を起動する。更新が許可されていれば同じプロジェクトの接続間でロックを共有し、初回と以降 120 秒間隔で構文索引を確認する。最後の接続が閉じると監視も終了する。常駐プロセスの手動起動は不要。変更があれば UCG は古い Clang 解析を無効化する。再解析や UBT の実行は行わない。

接続試験は `StartupModule` を `inspect` し、応答とラベルを確認する。候補多数や未検出でも応答自体は成功し得る。実際の調査ではプロジェクト固有のシンボルを確認し、`fallback`・`stale`・`truncated`・複数候補が出た項目は原文に戻る。AI の探索手順、照合、フォールバック、および `ucg://` 引用の扱いについては [UnrealCodeGraph の任意連携](../plugins/unreal-toolbox/references/unreal-code-graph.md) を参照。Paseo での登録権限と画面操作は [Paseo で Code Graph を開く](paseo-code-graph.md) にまとめている。

以下の測定用スクリプトは ADF リポジトリのルートから使う。Paseo の登録中でラベルが一意のものが対象。game は登録したラベルに置き換える。

## 利用状況と効果を測る

```powershell
python deploy/setup_code_graph.py game --session "D:/Reports/before.jsonl"
python deploy/setup_code_graph.py game --probe Demo::Run Demo::Stop
python deploy/setup_code_graph.py game --session "D:/Reports/after.jsonl"
```

同じルートで開始した Codex の開発セッションの JSONL を指定する。本文は出力しない。calls は記録された関数・カスタムツール呼び出し、ucg は直接呼び出しと exec 内の呼び出し表記、search と read は検索・原文読み取りコマンドの表記を含む呼び出し数。複数操作をまとめた呼び出しは各項目に最大 1 回数える。文字列への言及も拾い、別名やラッパー経由は漏れるため、該当箇所を照合する。calls が 0 の記録は比較対象から外す。

同じ問いとソース版で、解決したシンボル数、検索・読み取り回数、所要時間、誤った候補を採用していないかを比較する。probe は同じ引数のローカル MCP に 1〜12 件を再照会する。candidates は機械判定で要確認に該当しなかった件数。回答の正しさ、利用率、短縮時間はこの値だけでは分からない。
