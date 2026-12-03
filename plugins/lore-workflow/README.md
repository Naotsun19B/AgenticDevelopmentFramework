# lore-workflow

UEFN の Lore（旧 URC）の作業コピーで使う、作業フローのパック。`.loreignore` の整備、staged の内容だけのコミット、状態と履歴の確認、確認つきの sync と push、Lore の履歴をなぞった Git リポジトリの書き出しを扱う。

Windows と、Fortnite に同梱された `lore.exe` を前提にしている（エディタのプロセスの確認に `tasklist` を使う）。

## 1. 構成

| スキル | 内容 |
|---|---|
| `init` | `.loreignore` に、Git と AI エージェントのツール類の除外を足す。コミットメッセージの言語を決める |
| `status` | staged・未 stage・リモートとの同期・履歴を表示する（読み取りのみ） |
| `commit` | staged の内容を分析してコミットする。役割 `committer` に委譲する。push はしない |
| `sync` | リモートの内容を取り込む。dry-run を見せて、承認を得てから実行する |
| `push` | ローカルのコミットをリモートへ送る。dry-run を見せて、毎回承認を得てから実行する |
| `export-git` | Lore の履歴を 1 revision = 1 コミットで Git リポジトリに書き出す |

- 役割: `committer`（メッセージの作成とコミット。ユーザーに質問できないので、言語の確認と stage の確認はスキルの側で行う）。
- スクリプト: bash 11 本（`lore-lib.sh` が共有の関数）、`export-git.py`、`verse_style_check.py`、`hook_session_start.py`。

## 2. このパックが置くファイル

| ファイル | 内容 |
|---|---|
| `<ユーザーデータ領域>/config/lore-workflow/config` | 見つけた `lore.exe` のパス |
| `<ユーザーデータ領域>/config/lore-workflow/commit-language.tsv` | コミットメッセージの言語。Lore のリポジトリ ID ごと |
| `<ユーザーデータ領域>/state/lore-workflow/verse-check/` | Verse のスタイル検査の記録（作業コピーごとに、検査済みのファイルの内容ハッシュ） |

ユーザーデータ領域は、環境変数 `ADF_HOME` が指すディレクトリ。既定ではホームディレクトリの `.adf`。環境変数 `LORE_WORKFLOW_HOME` を設定すると、上の 3 つはすべてそのディレクトリに置かれる（テスト用）。

作業コピーと `.lore/` には何も書かない（`.loreignore` の追記を除く）。

## 3. Verse のスタイル検査

Lore にはコミットのフックが無く、UEFN エディタは自分でコミットするので、人がエディタから出したコードは検査を通らない。その穴を後から埋める検査で、前回の検査以降に内容が変わった `.verse` を code-style パックの判定スクリプトにかける。

- 対象は、code-style で Verse の Profile（識別子が `/verse` で終わるもの）を選んだ作業コピーだけ。
- フックを持つハーネスでは、セッションの開始時に自動で走り、指摘があれば最初の応答で伝えられる。フックが無いハーネスでは、`status` スキルから手動で走らせる。
- error が残るファイルは、直るまで毎回報告される。
- 判定スクリプトは code-style パックのものを、ランチャーに名前で頼んで使う。code-style パックが導入されていないとき、またはランチャーを通さずに起動したときは、検査できないことを 1 行で伝える。
- フックの時間の上限はハーネスごとに違う。上限で打ち切られた場合、記録は書かれないので、次のセッションで同じファイルがもう一度検査される。

## 4. ほかのパックとの関係

このパックは単独で動く。次は、相手のパックが導入されているときだけ働く。

| 相手 | 使う場面 | 無いとき |
|---|---|---|
| code-style | Verse のスタイル検査 | 検査しない（その旨を伝える） |
| git-workflow | `export-git` のあとの、`.gitignore` の整備の案内 | 案内だけが意味を持たなくなる |

## 5. ハーネスによる違い

- `sync` と `push` の承認、`commit` の言語と stage の確認は、質問用のツールがあるハーネスではそのツールで、無いハーネスでは選択肢を応答の本文に示して回答を受ける。**承認なしに sync と push を実行しない**ことは、どのハーネスでも同じ。
- スキルに事前に許可するツールの一覧は、ハーネスの層（`harnesses/<harness>/overlays/lore-workflow.json`）にある。

## 6. テスト

```bash
bash plugins/lore-workflow/tests/test_lore_workflow.sh
```

- 偽の lore（`tests/fake_lore.py`）に対して動く。本物の `lore.exe`、UEFN エディタ、ネットワークは使わない。
- Verse のスタイル検査のうち、判定スクリプトが要るものは、リポジトリにある code-style パックのスクリプトを使う。このパックだけを取り出した状態では飛ばされる。
- 本物の Lore の作業コピーでの sync と push は、このテストには含まれない。
