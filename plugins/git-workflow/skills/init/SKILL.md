---
name: init
description: Git リポジトリを初期化し、.gitignore を UE / UEFN / 汎用プリセットでセットアップする。コミットメッセージの言語（英語 / 日本語）を設定する。--lfs 指定時のみ Git LFS の .gitattributes を追加する
---

# Repository Init

引数のパス（省略時は CWD）を Git リポジトリとして初期化し、ignore 設定をプリセットから生成する。
コミットメッセージの言語（`{{adf:skill git-workflow:commit}}` が使う）もここで設定する。
Git LFS は**オプトイン**で、オプションを付けたときだけ `.gitattributes` を扱う。

## Step 1: 引数の解釈

{{adf:arguments}} をオプションとパスに分ける。パスが無ければカレントディレクトリを対象にする（存在しなければエラー）。

| オプション | 意味 |
|---|---|
| `--commit-lang en\|ja` | コミットメッセージの言語。`en` = 英語、`ja` = 日本語 |
| `--lfs` | LFS を有効化。UE / UEFN プロジェクト（`*.uproject` / `*.uefnproject` あり）なら `*.uasset` / `*.umap` を LFS 対象にする |
| `--lfs-art` | ソースアート用テンプレート（fbx / blend / psd / exr / hdr / tif / tiff / wav / spp）も追加 |
| `--lfs-pattern GLOB` | 任意のパターンを追加（複数可）。**UE 以外のリポジトリで LFS 対象を指定する唯一の方法** |
| `--lockable` | 今回書く LFS パターンに `lockable` を付ける（アーティスト参加後の運用向け。既定は付けない） |

`--lfs-art` / `--lfs-pattern` / `--lockable` は単独でも `--lfs` を含意する。
ユーザーが「LFS も」「バイナリを LFS で」等と言ったが対象が UE 以外で拡張子が不明なら、**推測せず** {{adf:ask}} で対象パターンを確認する。

ユーザーが「英語で」「日本語で」等と言葉で指定した場合は、それを `--commit-lang` として扱う。

## Step 2: コミット言語の決定

`--commit-lang` が無いときだけ、現在の設定を確認する。

```bash
{{adf:run git-workflow:scripts/commit-language.sh}} "REPO_PATH"
```

- `commit_language: en` / `ja` → 設定済み。**聞かずに**そのまま残す（`--commit-lang` を付けずに Step 3 へ）
- `commit_language: unset ...` → {{adf:ask}} で言語を確認し、回答を `--commit-lang` に足して Step 3 へ
  - 質問: 「このリポジトリのコミットメッセージは何語で書きますか？」
  - 選択肢: `日本語` / `英語`（どちらも type 接頭辞 `feat:` 等は英語のまま、と説明に添える）

## Step 3: スクリプト実行

```bash
{{adf:run git-workflow:scripts/init-repo.sh}} [オプション] "REPO_PATH"
```

処理内容:
- `.git` が無ければ `git init`。`.git` が**ファイル**（linked worktree / submodule）でも既存リポジトリとして扱い、再初期化しない
- `--commit-lang` があれば、リポジトリローカルの git config（`.git/config`）に `git-workflow.commitLanguage` として保存する。追跡ファイルは増えず、clone ごとの設定になる（linked worktree 間では共有される）
- プロジェクトファイルでプリセット自動判定: `*.uproject` → `ue` = common + ue-only、`*.uefnproject` → `uefn` = common + uefn-only、どちらも無ければ `generic` = common のみ
  - `uefn` は Lore / URC のローカル状態（`.lore/` `.urc/`）、エディタ生成物、UEFN が生成する VS Code ワークスペース、`Content/Developers/`、`node_modules/` を除外する。元素材（psd / wav / fbx 等）は除外しない（`--lfs-art` と矛盾させないため）
  - `uefn` のときは、`.loreignore`（無ければ `.urcignore`）に `.git` 行があるかも報告する（Lore / URC がプロジェクト内の `.git` を消したという報告があるため）。ファイルは書き換えない
- `.gitignore` が無ければ新規作成、あれば**重複しない行のみ**末尾に追記（行単位デデュープ。コメント行・空行は判定対象外）
- LFS 有効時: `.gitattributes` にパターンごと `<glob> filter=lfs diff=lfs merge=lfs -text [lockable]` を追記
  - 既存の `.gitattributes` は書き換えない。同じパターンの行が既にあれば追記せず、属性が異なれば `lfs_conflict` として報告する
  - 何度実行しても行は増えない
  - `git lfs update` でこのリポジトリの pre-push フックだけを設定する（既存の非 LFS フックは上書きしない）
  - `git lfs install`（ユーザーのグローバル設定を書く）や Git LFS 本体のインストールは**実行しない**。必要なら報告する
  - 既に通常 blob としてコミット済みの対象ファイルは数えるだけで、**`git lfs migrate` は実行しない**

出力（`key: value` 形式）:

| キー | 値 |
|---|---|
| `target` | 絶対パス |
| `preset` | `ue` / `uefn` / `generic` |
| `git_init` | `created` / `skipped` |
| `gitignore` | `created` / `appended` / `unchanged` |
| `added_lines` | 追記行数（`appended` 時のみ） |
| `lore_ignores_git` | `listed (...)` / `missing (...)` / `no-ignore-file (...)`（`uefn` 時のみ） |
| `commit_language` | `en` / `ja` / `unset ...` |
| `lfs` | `disabled` / `enabled` |
| `gitattributes` | `created` / `appended` / `unchanged` / `skipped (...)`（LFS 有効時） |
| `lfs_patterns_added` | 追加したパターン数 |
| `lfs_conflict` | 既存行と食い違ったパターン（1 件 1 行、0 件なら出ない） |
| `lfs_tool` | `ok` / `missing (...)` |
| `lfs_filter` | `ok` / `not-configured (...)` |
| `lfs_hooks` | `installed` / `failed (...)` / `skipped` |
| `lfs_existing_regular_files` | LFS 対象なのに通常 blob で HEAD に入っているファイル数 |

## Step 4: 結果報告

```
リポジトリを初期化しました。

- 対象: {target}
- プリセット: {preset}
- git init: {created / skipped}
- .gitignore: {created / appended (+N 行) / unchanged}
- コミット言語: {英語 / 日本語}
- Git LFS: {無効 / 有効（+N パターン、.gitattributes {created / appended / unchanged}）}
```

`uefn` で `lore_ignores_git` が `listed` 以外なら、続けて報告する:

- `missing` / `no-ignore-file` → Lore / URC がプロジェクト内の `.git` を消す恐れがある。`.loreignore` に `.git` 行を足すか、リポジトリをプロジェクトの 1 つ上に置くかはユーザー判断。**自分では書き換えない**

LFS 有効時は、該当するものだけ続けて報告する:

- `lfs_tool: missing` → Git LFS のインストール（https://git-lfs.com）と `git lfs install` が必要。**自分では実行しない**
- `lfs_filter: not-configured` → `git lfs install` の実行が必要（ユーザーのグローバル git 設定にフィルタを登録する操作であることを添える）
- `lfs_hooks: failed` → 既存の pre-push フックがあり LFS フックを入れられなかった。LFS オブジェクトが push されない恐れがあるため、フックの統合が必要
- `lfs_conflict` → 該当パターンと既存行を示し、どちらに揃えるかはユーザー判断
- `lfs_existing_regular_files` が 1 以上 → 既存履歴の通常 blob は残る。今後の変更だけ LFS にするなら `git add --renormalize .` → コミット。履歴ごと移すなら `git lfs migrate import`（**履歴書き換えと force push を伴うため、別途ユーザーの明示承認が必要**）

## 注意事項

- `git init` 後に初期コミットは作らない（コミット内容はユーザー判断）
- コミット言語は後から `commit-language.sh --set en|ja "REPO_PATH"` か `--commit-lang` 付きの再実行で変えられる。別の clone では未設定に戻るので、そこで init を実行するか、初回コミット時に聞かれる
- プリセットの明示指定引数はない。`.uproject` があるのに `generic` を使いたい等の場合は生成後に手で編集する
- 小さな PNG 等まで一律に LFS 化しない。LFS 対象はテンプレート + 明示パターンだけ
- 対象は Git のみ（Perforce 等は非対応）
