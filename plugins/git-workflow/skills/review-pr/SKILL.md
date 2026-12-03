---
name: review-pr
description: |
  【GitHub 専用】他者から来た GitHub の Pull Request を対話形式で確認し、問題なければマージ、問題があれば修正してからマージするか修正を要求する。
  トリガー: "PR を見て", "review-pr", "この PR をマージしていい？", "プルリクを確認"
---

# Review PR

指定された PR を読み、**ローカルの作業コピーで検証した事実**を根拠に受け入れ可否を判断する。
判断・修正・投稿・マージはすべてユーザーへ提示し、承認を得てから実行する。

## 前提

- 対応フォージは **GitHub のみ**。`gh` CLI が認証済みであること。
- **レビュー投稿・push・マージ・ブランチ削除はすべて外向きの不可逆操作**。Step 6 の承認より前に実行してはならない。
- **CI が緑でなければマージしない。** 失敗・実行中は修正か待機であって、マージの選択肢を出さない
  （CI を持たないリポジトリは「チェックなし」として扱い、その旨を明示してマージ可とする）。
- **マージ方式の既定は squash。** 承認時に別方式へ変更できる。
- このスキルは**ブランチを切り替える**（issue-reply と異なる点）。開始時の HEAD を必ず記録し、
  終了時・中断時とも元へ戻す（Step 9）。作業ツリーが汚れている場合は切り替えず中断する。

## スクリプト

どれも、下の手順に書いたコマンドのとおりに実行する（パックのスクリプトをランチャー経由で起動するコマンド）。

| スクリプト | 役割 | 終了コード |
|---|---|---|
| `detect-forge.sh [パス\|owner/repo]` | 対象リポジトリの解決（remote から slug を判定、`gh` 認証も確認） | 0=GitHub / 1=非リポジトリ / 2=GitHub外 / 3=gh未認証 |
| `collect-pr.sh <PR番号> <owner/repo>` | PR のメタ情報・受け入れゲート・変更ファイル・CI 結果・本文・レビュー履歴を一括取得 | 0=成功 / 1=引数かgh / 2=PRが読めない |
| `reply-pr.sh <PR番号> <owner/repo> --event comment\|approve\|request-changes`（本文は stdin）<br>`reply-pr.sh <PR番号> <owner/repo> --payload <json>` | レビュー投稿。`--payload` は inline コメント（suggestion）付きレビュー用 | 0=投稿成功 / 1=引数か空本文 / 2=投稿失敗 |
| `merge-pr.sh <PR番号> <owner/repo> [--method squash\|merge\|rebase] [--delete-branch] [--subject TEXT] [--body-file FILE]` | 直前に状態を再取得してからマージ | 0=マージ / 1=引数かgh / 2=マージ失敗 / 3=ゲートで拒否 |

## 手順

### Step 0: 引数の解析

`{{adf:arguments}}` の第 1 引数が PR 番号、第 2 引数（任意）が対象リポジトリ。
第 2 引数は `owner/repo` 形式でも、ローカル作業コピーのパスでもよい。省略時は CWD。

PR 番号が渡されていない場合は、{{adf:ask}} で対象を尋ねる
（候補が必要なら `gh pr list -R <repo> --state open --limit 20` を提示に使う）。

### Step 1: 対象リポジトリの解決

```bash
{{adf:run git-workflow:scripts/detect-forge.sh}} "<第2引数 または CWD>"
```

- 終了コード 0 → 出力の `repo:` を `REPO`、`root:`（あれば）を `REPO_PATH` として使う
- 終了コード 1 → 「対象リポジトリを解決できません」と報告し、{{adf:ask}} でパスか slug を尋ねる
- 終了コード 2 → 「GitHub 以外のフォージには未対応です」と報告して終了
- 終了コード 3 → `gh auth login` が必要な旨を報告して終了（**認証を代行しない**）

**作業コピーのパス（`REPO_PATH`）が取れない場合は先に進めない。** Step 4 以降の検証はすべてローカルの
チェックアウトを前提とするため、slug だけ渡された場合は {{adf:ask}} でパスを尋ねる。

### Step 2: PR の取得

```bash
{{adf:run git-workflow:scripts/collect-pr.sh}} <PR番号> "REPO"
```

出力から次を把握する。

- `=== REVIEW GATES ===` の 5 行 — このあとの分岐がすべてここで決まる
- 変更規模（ファイル数・追加削除行数）と変更ファイルの顔ぶれ
- PR 本文の**言語**（返答の言語をこれに合わせる）とレビュー履歴（既出の指摘を繰り返さない）

### Step 3: 受け入れ以前の停止判定

次のいずれかに当たる場合、**レビューに入らず**状況を報告して次のアクションをユーザーに確認する。

| ゲート | 判断 |
|---|---|
| `draft: yes` | レビュー依頼前の下書き。原則として着手しない |
| `state: CLOSED / MERGED` | 対象外 |
| `mergeable: CONFLICTING` | コンフリクト解消が先。投稿者に依頼するか、こちらで解消するかを確認する |
| `checks: fail` | 失敗ログを読み、原因が PR 側かを判断する材料にする（**マージは提案しない**） |
| `checks: pending` | 実行中。待つか、レビューだけ先に進めるかを確認する |
| `checks: none` | CI 未設定。マージは可能だが、報告に必ず明記する |

`push-access: NO` は停止理由ではないが、**Step 7 で「直接 push」を選択肢に出してはならない**という制約になる。

### Step 4: 作業コピーの準備

レビューは差分だけでなく**チェックアウトした実ファイル**に対して行う（code-review / code-style の
両エージェントがファイルパスを前提とするため）。

```bash
cd "<REPO_PATH>"
git status --porcelain
git rev-parse --abbrev-ref HEAD
```

- **`git status --porcelain` に出力がある場合は切り替えない。** 未コミットの変更を巻き込む事故になるため、
  状況を報告し、退避（commit / stash）してからの再実行をユーザーに促して終了する
- 出力が空なら、元のブランチ名を控えてから取得する:

```bash
gh pr checkout <PR番号> -R "REPO"
git log --oneline -1
```

控えたブランチ名は Step 9 で必ず使う。**この時点から Step 9 までの間に中断する場合も、必ず戻してから報告する。**

### Step 5: レビュー

#### 5.1 内容レビュー（code-review パックへ委譲）

変更ファイルの絶対パスを渡して `{{adf:skill code-review:review-code}}` スキルを起動する。
code-review パックが導入されていない場合は、同じ観点（バグ・セキュリティ・性能・設計整合性）で自分でレビューし、その旨を報告に明記する。
重要度分類（critical / major / minor）付きの指摘が返る。

- 対象は **PR が変更したファイルだけ**（Step 2 の `=== CHANGED FILES ===`）。リポジトリ全体を渡さない
- レビュー観点に「この PR が base ブランチの設計・既存実装と整合しているか」を明示的に含める
  （外部の投稿者はプロジェクトの前提を知らないため、局所的には正しくても方針と食い違うことがある）
- 20 ファイルを超える PR では、review-code 側がユーザーに焦点を確認する。その質問はそのまま通す

#### 5.2 コードスタイル監査（code-style パックへ委譲）

```bash
cd "<REPO_PATH>"
ls .agents/code-style/cache-manifest.md .claude/code-style/cache-manifest.md  # the second is the legacy location
```

- **どちらも存在しない場合はスタイル監査を飛ばす**（`{{adf:skill code-style:init}}` 未実施のプロジェクト）。飛ばしたことを報告に明記する
- 存在する場合は、まず機械判定を回す（`--diff <base>` で PR が変更した行だけに絞る）:

```bash
{{adf:run code-style:scripts/check_style.py}} --diff "origin/<baseRefName>" --json
```

  コマンドが `no script ... in installed pack` で終わった場合は、code-style パックが導入されていない。スタイル監査を飛ばし、飛ばしたことを報告に明記する。

  そのうえで `{{adf:role code-style:reviewer}}` エージェントに変更ファイルを渡し、判読でしか判定できない規則
  （宣言順・命名・include 順・コメント方針など）を監査させる。
- **`severity: error` は修正必須**として扱う。`warn` は該当行を確認してから採否を決める
- **今回の変更に含まれない既存コードの違反を、この PR の修正要求にしない**（参考として報告に載せるだけ）

#### 5.3 判定

5.1 と 5.2 の結果を統合し、次の 3 つに落とす。

- **問題なし** — critical / major と style error が 0 件
- **軽微な問題あり** — minor / style warn のみ。マージしてから別途直す選択肢もある
- **修正が必要** — critical / major、または style error がある

### Step 6: 提示と方針の決定

次をユーザーへ提示する。

1. PR の概要（投稿者・規模・目的）と CI 状態
2. 統合したレビュー結果（重要度別。指摘ゼロの重要度は「なし」と明記）
3. スタイル監査の結果（飛ばした場合はその理由）
4. 総合判定と、こちらの推奨

そのうえで {{adf:ask}} で方針を確認する。選択肢は**そのときのゲート状態で出せるものだけ**を並べる。

| 選択肢 | 出せる条件 |
|---|---|
| そのままマージ | 判定が「問題なし」または「軽微」、かつ `checks: pass`（または `none`） |
| 修正してからマージ | 修正方針が具体的に立っている |
| 修正を要求（request changes） | 常に出せる |
| コメントのみ（判断は保留） | 常に出せる |
| 今回は何もしない | 常に出せる |

「修正してからマージ」が選ばれた場合、**修正の入れ方**を続けて確認する。

| 入れ方 | 出せる条件 | 実行内容 |
|---|---|---|
| PR ブランチへ直接 push | `push-access: yes` | Step 7a |
| suggestion コメントで提案 | 常に出せる | Step 7b |
| 修正内容を文章で要求 | 常に出せる | Step 8（request changes） |

### Step 7: 修正

#### 7a. PR ブランチへ直接 push

```bash
cd "<REPO_PATH>"
# ここでコードを修正する
git add <修正したファイル>
git commit -m "<コミット言語で書いたコミットメッセージ>"
```

- 修正は**指摘した問題の解消だけ**に限る。リファクタ・整形・無関係な改善を混ぜない（投稿者の PR を乗っ取らない）
- コミットメッセージの言語はリポジトリローカルの `git config git-workflow.commitLanguage`（`en` / `ja`）に従う。
  未設定なら `{{adf:skill git-workflow:commit}}` と同じ手順で確認して保存する。PR 内の既存コミットや直近コミットの言語から推測しない。
  type 接頭辞（`docs:` 等）は言語によらず英語のまま。**`Co-Authored-By` 等のトレーラーを付けない**
- ビルド・テストが可能なプロジェクトなら、push 前にローカルで通しておく
- **差分をユーザーへ提示し、承認を得てから push する**:

```bash
git diff HEAD~1 --stat
git push
```

- push に失敗した場合（fork 側の権限・保護ブランチ）は、**再試行せず** 7b か Step 8 へ切り替える
- push 後は CI が回り直すため、`collect-pr.sh` で `checks:` を取り直し、緑を確認してから Step 8 のマージへ進む

#### 7b. suggestion コメントで提案

適用可能な提案として投稿するには inline コメントが要る。レビュー payload を JSON で組み立てる:

```json
{
  "event": "REQUEST_CHANGES",
  "body": "<全体への説明（PR 本文の言語に合わせる）>",
  "comments": [
    {
      "path": "src/foo.cpp",
      "line": 42,
      "side": "RIGHT",
      "body": "<なぜ直すかの説明>\n\n```suggestion\n<置き換え後の行>\n```"
    }
  ]
}
```

- `line` は**変更後ファイルの行番号**（`side: RIGHT`）。複数行を置き換える場合は `start_line` も付ける
- 提案は**その 1 行〜数行で完結するもの**に限る。設計変更に及ぶ指摘は suggestion にせず文章で書く
- payload 全文をユーザーへ提示し、承認後に投稿する（Step 8）

### Step 8: 投稿 / マージ

承認された内容だけを実行する。

**レビュー投稿**（修正要求・コメント・承認）:

```bash
{{adf:run git-workflow:scripts/reply-pr.sh}} <PR番号> "REPO" --event request-changes <<'EOF'
<承認された返答本文>
EOF
```

suggestion 付きの場合は payload ファイルを書いてから:

```bash
{{adf:run git-workflow:scripts/reply-pr.sh}} <PR番号> "REPO" --payload "<payload.json のパス>"
```

**マージ**:

squash / merge では、マージコミットの件名と本文を**必ずこちらで書いて渡す**。省略すると GitHub の既定
（PR 内の各コミットメッセージの羅列）になり、PR 内のコミットの言語がそのまま master に入る。
GitHub が自動で付ける `Co-authored-by:` 行も、本文を渡すことで入らなくなる。

- **言語は `git config git-workflow.commitLanguage` に従う**（Step 7a と同じ。PR 本文や PR 内コミットの言語ではない）
- **件名**: `<type>: <要約> (#<PR番号>)`。PR タイトルが規約の形・コミット言語になっていなければ書き直す
- **本文**: PR 全体で何が変わったかを、通常のコミット本文と同じ書き方の箇条書き 3〜6 行にまとめる。
  PR 内の元コミットの一覧は載せない（PR 番号から辿れる）。トレーラーは付けない
- 本文は作業コピーの外（セッションの一時ディレクトリ）にファイルとして書き出し、`--body-file` で渡す
- **件名と本文をユーザーへ提示し、マージの承認と一緒に承認を得る**

```bash
{{adf:run git-workflow:scripts/merge-pr.sh}} <PR番号> "REPO" --method squash --delete-branch \
  --subject "<type>: <要約> (#<PR番号>)" --body-file "<本文ファイルのパス>"
```

本文の例（`commitLanguage = ja`）:

```text
- 企画書 v0.4 を原典に追加する（v0.3 は原文のまま保存）
- GDD の操作・カメラ・演出・未決事項を v0.4 に合わせる
- カメラ・棚・タイトル演出の仕様草案を実装承認待ちで追加する
```

- **`--method` の既定は squash。** Step 6 で別方式が選ばれていればそれを渡す（rebase では件名・本文は使われない）
- **`--delete-branch` はユーザーに確認してから付ける。** fork からの PR では投稿者のブランチを消すことになるため、
  既定では付けない（同一リポジトリ内のブランチなら付けるのが通例）
- 終了コード 3（ゲートで拒否）: スクリプトが直前に読み直した状態が理由。**同じ引数で再実行しない**。
  レビュー中に CI が落ちた・新しい push が入った等なので、Step 2 からやり直す
- 終了コード 2（マージ失敗）: 原因を報告する。**自動で再試行しない**

返答本文の作法（issue-reply と共通）:

- **言語は PR 本文の言語に合わせる**（英語の PR には英語で返す）
- 根拠のない断定をしない。指摘には該当ファイル・行と理由を添える
- 内部識別子（`D-000` 形式の ID・内部ドキュメントのパス・社内用語）を書かない
- 署名や生成ツールのトレーラー（`Co-Authored-By` 等）を付けない
- 修正を要求するときは、**何をどう直せば受け入れられるか**を具体的に書く（拒否理由の列挙で終わらせない）

### Step 9: 作業コピーの後始末

**マージ・投稿の成否によらず必ず実行する。**

```bash
cd "<REPO_PATH>"
git status --porcelain
git checkout "<Step 4 で控えた元のブランチ>"
```

- 未コミットの変更が残っている場合は、**勝手に捨てない**。内容を提示してユーザーの指示を仰ぐ
- `gh pr checkout` が作ったローカルブランチは残しても害はない。削除するならユーザーに確認してから

### Step 10: 報告

- 実行した操作（レビュー投稿の URL / push したコミット / マージ結果）
- レビュー結果の要約（重要度別の件数、スタイル監査の有無）
- CI の状態（`none` だった場合はその旨を明示）
- 作業コピーの状態（戻したブランチ名、残したローカルブランチ）
- **見送った指摘**の一覧（「軽微なのでマージした」「既存コードの違反なので要求しなかった」など。
  後続タスクの種になるため、ユーザーが起票要否を判断できるようにする）
