# mcp-status

Paseo の入力欄で MCP 一覧を開くと、設定元と有効状態を表示する。行を開くと個別操作を選べる。
一覧の表示だけでは確認用プロセスを起動しない。「疎通確認」はチャットとは別の接続で行い、stdio では取得できたツール名も表示する。
セッションの状態と個別再接続は、Paseo が対応する API を提供する場合に利用できる。

Claude はプロジェクトごとの `disabledMcpServers` を変更する。未承認のサーバーは有効にできない。
Codex はユーザーの設定と作業ディレクトリ直下の `.codex/config.toml` を読み、同名ならプロジェクトを優先する。
プロジェクトのコマンドを実行するにはユーザー設定でそのディレクトリの信頼を確認できる必要がある。
切り替えは独立したサーバーテーブルの `enabled` を変更する。設定を反映するには必要に応じて「すべて再接続」を使う。
プロセス再起動は、監視役の登録から現在のチャットと作業ディレクトリに一致する対象を一意に特定できる場合に限る。

## 疎通確認の仕組み
MCP のクライアントと同じ手順でつなぐ: stdio のサーバーは起動して `initialize` を送り、HTTP のサーバーには `initialize` を POST し、SSE のサーバーはストリームを開く。答えたサーバーを「つながる」とみなす。

パックが持つのは、確認の手順と、確認する対象の形だけ（`core/`）。どのサーバーを読み込むかはハーネスの設定で決まるので、設定の読み取りは各ハーネスの層に置く。
`core/` だけのパックなので、どのハーネスのプラグインにもならない。表示側が取り込んで使う。

## 構成

| ファイル | 役割 |
|---|---|
| `core/server-spec.ts` | 確認する対象 1 つの形（名前、設定の場所、つなぎ方、コマンドか URL、読み込まない理由）と、1 つのセッションの一覧の形 |
| `core/mcp-probe.ts` | 確認の手順。stdio のサーバーの起動と停止は、呼ぶ側が差し替えられる（既定は実行環境の `spawn` と `kill`） |
| `harnesses/claude/core/mcp-status/claude-servers.ts` | Claude Code の設定から一覧を作る（利用者・プロジェクト・ローカルの 3 つのスコープ、プロジェクトの `.mcp.json` の承認、有効にしたプラグインのサーバー） |
| `harnesses/codex/core/mcp-status/codex-servers.ts` | Codex の `config.toml` から一覧を作る |
| `harnesses/codex/core/mcp-status/codex-toml.ts` | `config.toml` の MCP の部分だけを読む TOML の読み取り（標準ライブラリに TOML の読み取りが無いため） |
| `environments/paseo/plugins/mcp-status/` | Paseo のプラグイン（入力欄の上のピルと、一覧の小窓、セッションの再読み込み） |

ハーネスの層のモジュールは、取り込む側がパックの `core/` と同じフォルダへ重ねる前提で書いてあり、`./server-spec` を隣のファイルとして参照する（型だけなので、単体でもテストが走る）。

## 確認の結果

| 状態 | いつ |
|---|---|
| `connected` | stdio のサーバーが `initialize` に答えた（詳細はサーバーの名前と版）。HTTP / SSE のサーバーが 2xx を返した |
| `needs-auth` | HTTP / SSE のサーバーが 401 か 403 を返した |
| `failed` | 答えなかった（stdio は 30 秒、HTTP / SSE は 15 秒）、`initialize` を拒んだ、終了した（詳細はエラー出力の末尾 200 字）、つなげなかった |
| `disabled` | エージェントが読み込まない（設定で切ってある、プロジェクトのサーバーをまだ承認していない）。つながず、理由を出す |

Paseo 自身のサーバーは独自の確認対象から外し、疎通成功数には含めない。

## テスト

```bash
# 確認の手順（リポジトリのルートで）
node --import ./tests/support/resolve-ts.mjs --test plugins/mcp-status/tests/mcp-probe.test.ts

# ハーネスの設定の読み取り
node --import ./tests/support/resolve-ts.mjs --test harnesses/claude/tests/mcp-status/claude-servers.test.ts
node --import ./tests/support/resolve-ts.mjs --test harnesses/codex/tests/mcp-status/codex-toml.test.ts
node --import ./tests/support/resolve-ts.mjs --test harnesses/codex/tests/mcp-status/codex-servers.test.ts
```

確認の手順のテストは、テストの中で立てた stdio のサーバー（Node の子プロセス）と、ループバックの HTTP サーバーへつなぐ。外のネットワークは使わない。
設定の読み取りのテストは、一時フォルダに置いた設定ファイルを読む。利用者の実際の設定は読まない。
