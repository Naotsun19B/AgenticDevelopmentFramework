---
name: setup-code-graph
description: "現在の UE プロジェクトで UnrealCodeGraph の索引、プロジェクト専用 MCP、接続中の自動更新、Paseo の Code Graph をセットアップする。"
---

## 手順

対象の .uproject があるディレクトリで次のプレビューを実行する。Python 3.11 以上が必要。

```bash
{{adf:run unreal-toolbox:scripts/setup_code_graph.py}}
```

- プロジェクト、実行ファイル、DB、ラベル、登録先を確認する。既存の登録は維持する。実行ファイルを特定できない場合だけ利用者に信頼できるポータブル版の場所を尋ね、両コマンドに `--executable "絶対パス"` を付ける。ラベル指定は `--label`。プロジェクト内の実行ファイルを使わない。
- 新規の Paseo 登録では、そのワークスペースの認証済み利用者に索引の閲覧・更新を許可する。利用者の許可が未確認なら対象を明示して質問する。既存登録の権限は変えない。Paseo にワークスペースが無ければローカル専用となる。
- 競合や追跡済みの設定があれば上書きしない。ユーザー全体に旧 ucg 登録が残っていれば、対象と所有者を確認して整理してから実行する。別の MCP や既存 DB は削除しない。

```bash
{{adf:run unreal-toolbox:scripts/setup_code_graph.py}} --apply
```

成功時は root、label、DB、設定先、接続試験の結果、監視の有無を報告する。開いているクライアントでは MCP を再接続し、Code Graph タブを開き直す。接続中は更新許可がある場合に限り 120 秒間隔で構文索引を更新する。変更時は古い Clang 解析が失効する。調査中に再解析しない。

適用後に `.agents/unreal-code-graph/setup.json` の symbolLinks と executable を確認する。登録先と一致する検証版に再接続した場合だけ {{adf:reference unreal-toolbox:unreal-code-graph.md}} の「回答の根拠と再照会」を案内する。Codex のプロジェクト設定は Paseo のチャット識別情報をローカルの起動スクリプトに渡す。履歴の記録と埋め込み閲覧は別々の許可で、初期値はオフ。ID や設定済みのセッション名も閲覧対象になることを説明し、勝手に有効化しない。
