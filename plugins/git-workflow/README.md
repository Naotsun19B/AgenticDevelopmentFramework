# git-workflow

Git の作業フローのパック。staged の内容だけのコミット、リポジトリの初期化（`.gitignore` のプリセット、コミットメッセージの言語、オプトインの Git LFS）と、GitHub の issue と PR の操作を扱う。

対象は Git のリポジトリだけ（Perforce などは扱わない）。GitHub の操作には、認証済みの `gh` CLI が要る。

## 1. 構成

| スキル | 内容 |
|---|---|
| `commit` | staged の変更を分析し、メッセージを作ってコミットする。役割 `committer` に委譲する。分割コミットにも対応する |
| `init` | リポジトリを初期化し、`.gitignore` をプリセットから作る。コミットメッセージの言語を決める。オプションを付けたときだけ Git LFS の `.gitattributes` を足す |
| `issue-reply` | **GitHub 専用。** issue に、ローカルの文書とソースを根拠にした返答を作り、承認を得てから投稿する。ラベルの付与とクローズもできる。ブランチは切り替えない |
| `triage-issue` | **GitHub 専用。** issue をローカルの台帳・ADR・ソースと突き合わせ、未決事項（D-###）か作業（B-###）として台帳へ起票する。自分が立てた issue は、起票のあとにクローズする |
| `review-pr` | **GitHub 専用。** 他者の PR を対話で確認し、マージ・修正してからマージ・修正の要求のどれかを行う。PR のブランチへ切り替え、終わったら元のブランチへ戻す |

- GitHub 専用のスキルは、リモートが GitHub でなければ「未対応」と報告して終わる。`gh` が無い・未認証なら `gh auth login` が要ると報告して終わり、認証は代行しない。
- 投稿・ラベル・クローズ・push・マージは、どれもユーザーの承認の後にだけ行う。
- 役割: `committer`（メッセージの作成とコミット）。ユーザーに質問できないので、言語の確認と、分割に迷ったときの選択は `commit` スキルの側で行う。迷ったときは、コミットせずに `判断保留` と候補案を返す。

| スクリプト | 役目 |
|---|---|
| `collect-staged.sh` | staged の情報の収集と、staged の内容のスナップショット（パスごとの blob ID）の記録。コミット言語と LFS の検査の結果も出す |
| `commit-staged.sh` | スナップショットの内容だけをコミットする（§2.2）。成功したら index のリースを返す（§3） |
| `write-paths-file.sh` | 分割コミットの 1 回分の、スナップショットの部分集合を書く |
| `check-lfs.sh` | LFS の属性と staged の内容の整合の検査。`collect-staged.sh` と `commit-staged.sh` が呼ぶ |
| `staged-snapshot-lib.sh` | 上の 4 本が `.` で読み込む共有の関数。単独では実行しない |
| `commit-language.sh` | コミット言語の読み取りと保存（§2.1） |
| `init-repo.sh` | `init` の本体 |
| `detect-forge.sh` | 対象リポジトリの解決（リモートが GitHub か、`owner/repo`、作業コピーのルート、`gh` の認証） |
| `collect-issue.sh`、`reply-issue.sh`、`close-issue.sh` | issue の取得、コメントの投稿（ラベル・クローズつき）、コメントなしのクローズ |
| `collect-pr.sh`、`reply-pr.sh`、`merge-pr.sh` | PR の取得（受け入れのゲート・CI の結果を含む）、レビューの投稿（suggestion つきも）、マージ |

| テンプレート（`scripts/templates/`） | 使う場面 |
|---|---|
| `common.gitignore` | すべてのプリセット |
| `ue-only.gitignore` | `*.uproject` があるとき（プリセット `ue`） |
| `uefn-only.gitignore` | `*.uefnproject` があるとき（プリセット `uefn`） |
| `lfs-ue.gitattributes` | LFS を有効にしたときの `ue` / `uefn`（`*.uasset`、`*.umap`） |
| `lfs-source-art.gitattributes` | `--lfs-art`（fbx、blend、psd、exr、hdr、tif、tiff、wav、spp） |

- スキルはパックのスクリプトをランチャー経由で起動する。スクリプトが隣のスクリプトを起動するときは、`bash "$SCRIPT_DIR/..."` のようにインタープリタを明示する。
- `close-issue.sh` は、直前に issue を読み直し、開いていない・自分が立てたものでない issue は閉じない（終了コード 3）。`merge-pr.sh` も、直前に状態を読み直し、下書き・クローズ済み・コンフリクト・CI が緑でない PR はマージしない（終了コード 3）。

## 2. このパックが置くファイル

| ファイル | 内容 |
|---|---|
| `.git/config` の `git-workflow.commitLanguage` | コミットメッセージの言語（`en` / `ja`）。§2.1 |
| `<git ディレクトリ>/git-workflow/runs/<ランダム>/` | `collect-staged.sh` が実行ごとに書くスナップショットと、分割用の部分集合。新しい実行が始まるとき、1 日より古いものを消す |
| `.gitignore` | `init` が作る。既にあれば、まだ無い行だけを末尾に足す |
| `.gitattributes` | `init` で LFS を有効にしたときだけ書く。既にある行は書き換えない |
| LFS の pre-push フック | `init` で LFS を有効にしたとき、`git lfs update` でこのリポジトリにだけ入れる。LFS 以外の既存のフックは上書きしない |

- ユーザーデータ領域（`~/.adf` など）には何も書かない。
- 追跡されるファイルを増やすのは、`init` の `.gitignore` と `.gitattributes` だけ。スナップショットは `.git/` の中にあるので、コミットに入らない。
- `init` は、`git lfs install`（ユーザーのグローバルな git の設定を書く）、Git LFS 本体のインストール、`git lfs migrate` を実行しない。要るときは報告する。初期コミットも作らない。

### 2.1 コミットの言語

| 項目 | 内容 |
|---|---|
| 置き場所 | リポジトリのローカルの git config（`.git/config`）の `git-workflow.commitLanguage`。clone ごとの設定で、linked worktree の間では共有される |
| 値 | `en`（英語）か `ja`（日本語）。それ以外の値は `unset (invalid value: ...)` と読む |
| 決める場面 | `init`（`--commit-lang en\|ja`、無ければ未設定のときだけ質問する）。`commit` で未設定だったとき（質問して保存する） |
| 変える方法 | `init --commit-lang en\|ja` の再実行か、`commit-language.sh --set en\|ja` |
| 使う場面 | `commit` のメッセージ。`review-pr` で PR のブランチへ push する修正のコミットと、squash / merge のマージコミットの件名と本文 |

- 未設定のとき、直近のコミットの言語から推測しない。`committer` は未設定ならコミットせずに `言語未設定` を返し、`commit` スキルが質問して保存し、再び起動する。
- type の接頭辞（`feat:` など）は、言語によらず英語。
- `Co-Authored-By` などのトレーラーは付けない。

### 2.2 staged の内容だけのコミット

同じリポジトリを複数のセッションが触ると、index は共有の資源になる。メッセージを書いている間に、ほかのセッションが stage したものを素の `git commit` は巻き込む。`git commit -- <パス>` は作業ツリーの内容をコミットするので、stage の後の編集や、hunk 単位の部分の stage を守れない。

- `collect-staged.sh` は、収集した時点で staged だった内容（パスごとのモードと blob ID）を、実行ごとに別のファイルへ記録する。
- `commit-staged.sh --paths-from <スナップショット>` は、本物の index の写しの上で、その内容だけをコミットする。本物の index は、フックがスナップショットのファイルを書き換えたときにその内容を合わせるのを除いて、書き換えない。未 stage の編集、部分の stage の残り、後からほかのセッションが stage したものは入らず、stage されたまま残る。
- pre-commit などのフックは通常どおり走る。
- 分割コミットでは unstage と再 stage をしない。コミットごとに `write-paths-file.sh --from` で部分集合を作る。スナップショットに無いパスは拒否する。

| `commit-staged.sh` の終了コード | 意味 |
|---|---|
| 0 | コミットした |
| 1 | エラー（リポジトリでない、メッセージが空、フックの拒否など）。HEAD と index は変わっていない |
| 3 | スナップショットの後に、同じパスが別の内容で stage された（または unstage された）。コミットしていない |
| 4 | LFS の属性が `filter=lfs` のパスが、通常の blob で stage されている。コミットしていない |
| 5 | コミットしたが、準備の間に HEAD が動いた |

LFS の検査（`check-lfs.sh`）は、`LFS_MISMATCH`（上の 4）でコミットを止める。`LFS_WARNING`（LFS の属性が無いパスに LFS のポインタが stage されている、LFS を使うリポジトリで LFS の外の大きな blob がある）は報告だけで、コミットは続ける。大きさの基準は既定で 5 MiB（環境変数 `GIT_WORKFLOW_LARGE_BLOB_BYTES` で変えられる）。

## 3. ほかのパックとの関係

このパックは単独で動く。次は、相手のパックが導入されているときだけ働く。

| 相手 | 使う場面 | 無いとき |
|---|---|---|
| session-coordination | `commit-staged.sh` がコミットに成功したとき、`index` のリースを返す（ランチャー経由で `coord.py release index`）。リースを取るのは session-coordination のフック（`git add` などを検知した時点） | 何もしない。返せなくても終了コードは変わらない |
| code-review | `review-pr` の内容のレビュー（`review-code`） | 同じ観点（バグ・セキュリティ・性能・設計の整合）で自分でレビューし、その旨を報告に書く |
| code-style | `review-pr` のスタイルの監査（判定スクリプト `check_style.py` を PR の変更行に、役割 `reviewer` を判読でしか判定できない規則に） | 監査を飛ばし、その旨を報告に書く。プロジェクトに `.agents/code-style/cache-manifest.md`（旧い場所の `.claude/code-style/cache-manifest.md` も）が無いときも同じ |
| workflow | `triage-issue` の台帳の読み書き（`decisions_registry.py`）。起票の後の `decide` / `discuss-draft` の案内。台帳が無いときの `init` の案内 | 台帳を操作できないと報告して終わる。台帳を直接編集して代用しない |

- 相手のスクリプトは、ランチャーに名前で頼む。ランチャーの所在は、ランチャーが環境変数 `ADF_LAUNCHER` で渡す。ランチャーを通さずに `commit-staged.sh` を起動したときは、リースを返さず、その旨を 1 行出す（リースは期限で切れる）。
- コミットに失敗したときはリースを返さない。セッションが直して再びコミットする間、リースを持ち続けるため。

## 4. ハーネスによる違い

- ユーザーへの質問（`commit` と `init` の言語、`commit` の `判断保留` の選択、GitHub 専用のスキルの承認）は、質問用のツールがあるハーネスではそのツールで、無いハーネスでは選択肢を応答の本文に示して回答を受ける。**承認なしに投稿・push・マージ・クローズをしない**ことは、どのハーネスでも同じ。
- スキルの引数のヒント、`init` に許可するツール、役割 `committer` に許可するツール（`Bash`、`Read`）は、ハーネスの層（`harnesses/<harness>/overlays/git-workflow.json`）にある。いまは Claude Code の層にだけある。

## 5. テスト

```bash
bash plugins/git-workflow/tests/test_commit_language.sh
bash plugins/git-workflow/tests/test_commit_paths.sh
bash plugins/git-workflow/tests/test_commit_snapshot.sh
bash plugins/git-workflow/tests/test_init_lfs.sh
bash plugins/git-workflow/tests/test_lfs_check.sh
```

| テスト | 確かめること |
|---|---|
| `test_commit_language.sh` | `commit-language.sh` の読み書き、`init-repo.sh --commit-lang`、`collect-staged.sh` の言語の節 |
| `test_commit_paths.sh` | パスを指定したコミット。メッセージを書いている間にほかのセッションが stage したものを巻き込まないこと、分割コミット、スナップショットに無いパスの拒否 |
| `test_commit_snapshot.sh` | スナップショットの約束（staged だった内容だけがコミットされ、未 stage の編集・部分の stage の残り・後から stage されたものは残る）、再 stage と unstage の競合、フックの動き、サブディレクトリから起動したときのパスの扱い |
| `test_init_lfs.sh` | `.gitignore` のプリセット（`ue` / `uefn` / `generic`）、オプトインの LFS の属性と再実行で増えないこと、既存の `.gitattributes` との食い違いの報告、linked worktree を再初期化しないこと、LFS の無い git（偽の `git`）での報告 |
| `test_lfs_check.sh` | コミットの流れの LFS の検査。Git LFS が無い環境では `SKIP` を出して飛ばす |

- どのテストも、一時フォルダに作った使い捨てのリポジトリで動き、終わったら消す。ネットワークは使わない。
- GitHub のスクリプト（`detect-forge.sh`、`collect-*`、`reply-*`、`merge-pr.sh`、`close-issue.sh`）、index のリースを返す経路、スキルと役割を通した流れは、このテストには含まれない。
