# peer

別のエージェント（または任意の CLI）を別プロセスで起動して、第二意見（読み取り専用）や作業（プロジェクトの中への書き込み）を頼むパック。どの提供者に頼むかはパックに書かず、利用者の設定で決める。

## 1. 入口

| スキル | すること |
|---|---|
| `ask` | 任意の問いを、相手へ読み取り専用で渡し、答えを返す（用途 `opinion`。一般の質問の第二意見） |
| `delegate` | 任意の作業を、相手へ書き込みありで渡し、相手の報告と、実際に変わったファイルの要約を返す（用途 `work`） |
| `settings` | 相手の定義と、用途ごとの既定の相手を表示・変更する |

ほかのパックも同じ部品を使う。

- `code-review` の第二意見: 用途 `opinion-code-review`（`scripts/second_opinion.py` が `peer.py` を呼ぶ）。
- `authoring` の `review` の外部の第二意見: 用途 `opinion-writing`（スキルが `peer.py` を呼ぶ）。
- `workflow` の分野ごとの移譲: 用途 `workflow-build` / `workflow-test` / `workflow-fix`（`scripts/delegation.py` が `peer.py` を呼ぶ）。

第二意見の分野の用途（`opinion-code-review`、`opinion-writing`）は、設定に無い値を一般の第二意見 `opinion` から継ぐ（2.2）。

このパックが導入されていなければ、今までどおり、レビューの第二意見は役割 `adversarial-critic`（authoring は外部レビューを `未実施`）、移譲は自分の側で行う。

## 2. 設定

置き場所: `<ユーザーデータ領域>/config/peer.json`（ユーザーデータ領域は `ADF_HOME`、無ければ `~/.adf`）。最初は `settings` スキルの `init`（`peer.py init`）で、パックのひな形（`scripts/peers.template.json`）から書き出す。書き出したあとは利用者のファイルが正で、パックを更新しても上書きしない。ひな形との差は `status` に出る。ひな形にだけある相手は、用途の相手に選ぶと（`use`、または設定の画面）、その定義が設定に書き足される（2.1）。

```json
{
  "peers": {
    "<相手の名前>": {
      "harness": "<属するハーネスの名前、または null>",
      "command": "<deploy.json の commands の名前>  または  [\"<コマンド>\", \"<引数>\", ...]",
      "readArguments": ["..."],
      "writeArguments": ["..."],
      "lastMessage": "file | stream-json | stdout"
    }
  },
  "uses": {
    "<用途>": {
      "peer": "<相手の名前 | [\"<相手の名前>\", ...] | null>",
      "allowSameHarness": false,
      "enabled": true,
      "byHarness": {
        "<依頼元のハーネス>": { "peer": "<相手の名前 | [...] | null>", "allowSameHarness": true }
      }
    }
  },
  "idleTimeoutSeconds": 600,
  "keepRuns": 50
}
```

| キー | 意味 |
|---|---|
| `harness` | 相手が属するハーネス。依頼したセッションと同じハーネスの相手へは、用途の `allowSameHarness` が真でない限り渡さない（自分に聞いても第二意見にならないため）。`null` の相手は常に別と扱う |
| `command` | 文字列なら、デプロイの設定（`config/deploy.json`）の `commands` の同じ名前のコマンド行を使い、無ければその名前を検索パスで引く。リストならそのまま使う |
| `readArguments` | 読み取りの依頼で付ける引数。**相手が書き込めないように起動する引数**を書く。無い相手は、第二意見に使えない |
| `writeArguments` | 書き込みの依頼で付ける引数。無い相手は、作業依頼に使えない |
| 引数の置き換え | `{project_root}` はプロジェクトルート、`{last_message_file}` はその実行の最後の応答のファイル、`{prompt_file}` は依頼文のファイル、`{run_folder}` はその実行の記録のフォルダ（あとの 2 つは、標準入力から依頼文を読まない相手に、依頼文のファイルを読ませるため） |
| `lastMessage` | 最後の応答の取り出し方。`file`（`{last_message_file}` に相手が書いたもの）、`stream-json`（標準出力の JSON 行のうち、最後の `"type": "result"` の `result`、または最後の `"event": "result"` の `result.response`）、`stdout`（標準出力の全体） |
| `uses.<用途>.peer` | 用途の既定の相手。名前 1 つか、名前のリスト。リストは先頭から順に試し、依頼を受けられる最初の相手に渡す（たとえば `["codex", "claude"]` なら、Claude Code のセッションからは codex、Codex のセッションからは同じハーネスの codex を飛ばして claude）。無ければ、その用途は「相手なし」 |
| `uses.<用途>.enabled` | `false` なら、相手が書かれていても「相手なし」。相手とは別に持つので、相手を外して付け直してもオン・オフは残る。依頼元のハーネスごとの上書きより優先する |
| `uses.<用途>.byHarness` | 依頼元のハーネスごとの上書き。キーは依頼元のハーネス（`--host` に渡る名前）。上書きにある `peer` と `allowSameHarness` だけが、そのハーネスからの依頼で用途の値の代わりに使われ、**無いキーは用途の値に従う**。上書きの `peer` が `null`（または名前でない値）なら、そのハーネスからの依頼は「相手なし」。上書きが無ければ今までと同じ動き。オブジェクトでない上書きは無視する |
| `uses.opinion-<分野>` | 第二意見の分野の用途。無いキー（上書きの中のキーも）は `opinion` の値を継ぐ（2.2） |
| `idleTimeoutSeconds` | 相手の出力がこの秒数伸びなければ止める（既定 600） |
| `keepRuns` | 残す実行の記録の数（既定 50） |

### 2.1 ひな形の相手

| 相手 | 読み取り | 書き込み |
|---|---|---|
| `codex` | サンドボックス `read-only` で強制 | サンドボックス `workspace-write`（プロジェクトの中だけ書ける） |
| `claude` | 計画モード（編集しない）で強制。確認が要る操作は自動で拒否 | 編集だけを自動で許可（`acceptEdits`）。コマンドの実行は、相手の側の許可の規則に従い、許可されていないものは拒否される。ビルドやテストを渡したいときは、`writeArguments` の権限のモードを変える（例: `auto`）。そのときは、プロジェクトの外へ書かないことが強制されなくなる |
| `copilot` | 使えるツールを閲覧と検索だけに絞り、書き込みとシェルを拒否 | ファイルの編集だけを許可。一時フォルダへの書き込みは禁止（`--disallow-temp-dir`。付けないと、一時フォルダの中のプロジェクトでフォルダの外に書ける）。コマンドの実行は拒否される |
| `antigravity`（コマンドは `agy`） | 権限の拒否規則（`write_file`・`command`・`mcp`）で強制。計画モードは指示だけで書き込みを止めないので使わない | 編集だけを自動で許可（`accept-edits`）。コマンドは拒否規則で断る（規則が無いと、許可の無いコマンドに当たった時点で、応答を返さずに終わる）。フォルダの外への書き込みを止めるかは確かめていない |

設定の `peers` に無いひな形の相手（パックの更新で増えたものなど）は、利用者が選ぶまで設定に入らない。`use` か `set-routing` で用途の相手に選んだときに、ひな形の定義を設定へ写す。写したあとは利用者の定義が正になる。

読み取り専用の保証は、相手の起動の引数による。依頼文にも「書き換えない」と書くが、文面だけには頼らない。ハーネス以外の CLI を相手にするときは、読み取りの引数が本当に書き込みを防ぐかを、書く人が確かめる。

保証が破られても気付けるように、読み取りの依頼でも相手の起動の前後で作業ツリーを比べ、変わっていれば依頼側へ警告を返す（§3 の「読み取りの依頼の警告」）。警告は気付くためのもので、書き込みを防ぎも戻しもしない。

### 2.2 第二意見の分野と継承

第二意見は、依頼元の分野ごとに相手を決められる。分野ごとに用途が分かれ、分野の用途は、設定に無い値を一般の第二意見 `opinion` から継ぐ。

| 用途 | 分野 | 使うところ |
|---|---|---|
| `opinion` | 一般の質問。ほかの分野の既定の値でもある | `ask` |
| `opinion-code-review` | コードと設計のレビュー | `code-review` の `review-code` / `review-design`（`second_opinion.py`） |
| `opinion-writing` | 記事のレビュー | `authoring` の `review` |

名前が `opinion-` で始まる用途はどれも分野の用途で、`opinion` から継ぐ（上の 2 つのほかに、呼び出し側が新しい分野を足せる）。ほかの用途（`work`、`workflow-*` など）は何も継がない。

値の決まり方（依頼元のハーネス H からの、分野の用途 F への依頼）:

| 値 | 探す順（最初に見つかった値を使う） |
|---|---|
| `peer`、`allowSameHarness` | F の `byHarness.H` → F の値 → `opinion` の `byHarness.H` → `opinion` の値 → 既定（相手なし / 許さない） |
| `enabled` | F の値 → `opinion` の値 → 既定（オン） |

- キーがあれば、値が `null` や `[]` でもその用途の値として扱う（`"peer": null` の分野は、`opinion` に相手がいても「相手なし」）。継ぐのは、キーそのものが無いときだけ。
- 継ぐ単位はキーごと・ハーネスごと。F に `byHarness.claude` があっても、F に無い `byHarness.codex` は `opinion` のものが効き、F の `byHarness.claude` に無いキーも F の値、`opinion` の順で探す。
- **分野の値は、`opinion` の値より常に先に効く。** F の値（ハーネスを問わない値）は、`opinion` のハーネスごとの上書きよりも優先する。分野に設定した相手が、`opinion` の上書きのあるハーネスから黙って無視されないようにするため（`second_opinion.py set codex` は、`opinion` に `claude` の上書きがあっても Claude Code のセッションからのレビューに効く）。
- 設定に `opinion` しか無ければ、どの分野も `opinion` と同じ相手になる（分野を分ける前と同じ動き）。

分野の値を「継ぐ」に戻すには、CLI では `--host` なしの `default`（`use <分野> default`、`same-harness <分野> default`）、JSON では `harness` なしの `null` か `inherit`（2.4）。値をすべて外した分野は、設定から消える。`status` は、継いだ値を用途の行の括弧に `peers, same harness, switch as opinion` のように出し、設定に無い既知の分野を `use      : <分野> -> everything as opinion` の行で出す。`choose` の「相手なし」の理由は、継いだ値によるときに `(inherited from 'opinion')` が付く。

### 2.3 依頼元のハーネスごとの振り分け

用途の相手と同じハーネスの許可は、依頼元のハーネスごとに上書きできる（`uses.<用途>.byHarness`）。たとえば「第二意見は既定では A に渡すが、A のハーネスのセッションからは B に渡す」は、次のどちらでも書ける。

```bash
peer.py use opinion A                 # 用途の既定
peer.py use opinion B --host <A のハーネス>   # A のハーネスからの依頼だけ
```

| コマンド | 動作 |
|---|---|
| `use <用途> <相手>... \| none --host <ハーネス>` | そのハーネスからの依頼で試す相手（順序つき）。`none` はそのハーネスからは渡さない |
| `use <用途> default --host <ハーネス>` | 上書きの相手を外し、用途の相手に戻す |
| `same-harness <用途> allow \| deny --host <ハーネス>` | そのハーネスからの依頼で、同じハーネスの相手を許すか |
| `same-harness <用途> default --host <ハーネス>` | 上書きの許可を外し、用途の許可に戻す |

上書きの両方を外すと、そのハーネスの上書きは消える（`byHarness` も空なら消える）。`default` は `--host` と一緒にしか使えない（分野の用途だけは `--host` なしでも使え、分野の値を外して `opinion` から継ぐ。2.2）。`status` は、用途の行の下に `from     : <用途> asked from <ハーネス> -> ...` の行で上書きを出す（用途に従う値は「the use's peers」「same harness as the use」と出る）。

### 2.4 JSON の入出力（設定の画面向け）

設定の画面（Paseo の `plugin-settings` プラグインなど）は、ファイルを直接書かず、次の 2 つを通す。検査と書き込みを `peer.py` の 1 箇所に保つため。

`peer.py routing [--harness <ハーネス>]...` は、次の JSON を標準出力に出す（終了コード 0。設定が無い・読めないときも出し、`canBeWritten` が `false` になる）。

```json
{
  "settings": { "path": "<設定ファイル>", "exists": true, "problem": "", "canBeWritten": true },
  "peers": [
    { "name": "<相手>", "problem": "", "harness": "<ハーネス | null>", "command": "<保存された値>",
      "startedWith": ["<起動するコマンド行>"], "isFound": true,
      "readArguments": ["..."], "writeArguments": null, "lastMessage": "file" }
  ],
  "availablePeers": ["<ひな形にあって設定に無い相手。形は peers と同じ>"],
  "harnesses": ["<相手の harness の値、上書きにだけ出るハーネス、--harness で渡したハーネスの順>"],
  "uses": [
    { "name": "opinion-code-review", "isKnown": true, "isStored": true, "mode": "read", "description": "...",
      "inheritsFrom": "opinion",
      "peer": ["<相手>"], "allowSameHarness": false, "enabled": true,
      "valueFrom": { "peer": "use", "allowSameHarness": "inherited", "enabled": "inherited" },
      "byHarness": { "<ハーネス>": { "peer": ["<相手>"], "allowSameHarness": null } },
      "effectiveByHarness": {
        "<ハーネス>": { "peer": ["<相手>"], "allowSameHarness": false,
                       "valueFrom": { "peer": "harness", "allowSameHarness": "inherited" } } } }
  ]
}
```

- `uses` は、フレームワークの呼び出し側が使う既知の用途（`scripts/peer_settings.py` の `KNOWN_USES`: `opinion`、`opinion-code-review`、`opinion-writing`、`work`、`workflow-build`、`workflow-test`、`workflow-fix`）を設定の有無にかかわらず先に並べ、そのあとに設定にだけある用途を並べる。
- `--harness` は、設定に出てこない依頼元のハーネスも `harnesses` と `effectiveByHarness` に加える。画面が、使えるプロバイダーを依頼元として並べるために渡す。設定は変えない。
- `inheritsFrom` は、設定に無い値を継ぐ用途の名前（分野の用途は `"opinion"`、ほかは `null`）。
- `peer`・`allowSameHarness`・`enabled` は、ハーネスの上書きが無い依頼に効く値（用途の値か、継いだ値）。`valueFrom` がその出どころで、`"use"`（用途の値。設定に無いときの既定も含む）か `"inherited"`（`inheritsFrom` の用途から継いだ）。
- `byHarness` は、その用途**自身**の上書きだけを、保存されたとおりに出す。値の `null` は「その用途の上書きには無い」。`peer` の `[]` は「相手なし」。
- `effectiveByHarness` は、`harnesses` のハーネスごとに、そのハーネスからの依頼に実際に効く `peer` と `allowSameHarness`、その出どころ `valueFrom`（`"harness"` = この用途の上書き、`"use"` = この用途の値、`"inherited"` = 継いだ値）を出す。画面は `"inherited"` のセルに「Inherits from opinion」と出せる。

`peer.py set-routing [--harness <ハーネス>]...` は、標準入力から変更の並びを読み、すべてを検査してからまとめて書き（ほかのキーは残す。書き方は他のコマンドと同じ一時ファイルからの置き換え）、`routing` と同じ JSON を出す。1 つでも不正なら何も書かず、終了コード 2 で理由を標準エラーに出す。

```json
{ "changes": [
  { "use": "opinion", "peer": ["A", "B"], "allowSameHarness": false, "enabled": true },
  { "use": "opinion", "harness": "<ハーネス>", "peer": ["B"], "allowSameHarness": true },
  { "use": "work", "harness": "<ハーネス>", "inherit": true },
  { "use": "opinion-code-review", "peer": null },
  { "use": "opinion-writing", "inherit": true }
] }
```

| キー | 意味 |
|---|---|
| `use` | 用途の名前（必須） |
| `harness` | 依頼元のハーネス。無いか `null` なら用途そのもの |
| `peer` | 試す相手の並び。`availablePeers` の相手を選ぶと、その定義を設定の `peers` に書き足す。設定にもひな形にも無い相手・重複は拒否。`[]` は相手なし。`harness` ありの `null` は、そのハーネスの上書きの相手だけを外す（用途の相手に従う）。`harness` なしの `null` は、分野の用途だけで使え、用途の相手を外す（`opinion` から継ぐ） |
| `allowSameHarness` | 同じハーネスの相手を許すか。`null` は `peer` と同じく、上書きの許可か、分野の用途の許可を外す |
| `enabled` | 用途のオン・オフ（`harness` なしのときだけ）。`null` は、分野の用途だけで使え、オン・オフを外す（`opinion` から継ぐ） |
| `inherit` | `true` で、`harness` ありならそのハーネスの上書きを丸ごと外す。`harness` なしは分野の用途だけで使え、用途の `peer`・`allowSameHarness`・`enabled`・`byHarness` をすべて外して `opinion` に従わせる（ほかのキーは残す）。ほかの値と一緒には使えない |

知らないキー、型の違う値、何も変えない変更も拒否する。継ぐ先の無い用途（`opinion`、`work` など）の、`harness` なしの `null` と `inherit` も拒否する。値をすべて外した用途は、設定から消える。

## 3. 依頼の流れ

`peer.py run --use <用途> --mode read|write --host <ハーネス> [--project-root <dir>] [--peer <名前>] [--scope <パス>]...`

1. 相手を選ぶ。用途の相手と同じハーネスの許可は、`--host` のハーネスの上書きがあればそれを使う。名指しか用途の相手が無い、または用途がオフなら「相手なし」。そうでなければ、名前を順に、定義が無い → その向きの引数が無い → 同じハーネス → コマンドが見つからない、の順で確かめ、どれにも当たらない最初の相手に渡す。全員が当たれば「相手なし」で、理由には相手ごとの理由が順に並ぶ。`--peer` で名指ししたときは、その相手だけを確かめる（用途のリストへは進まない）。
2. 実行の記録のフォルダを作る（`<ユーザーデータ領域>/state/peer/runs/<時刻>-<用途>-<相手>-<pid>/`）。依頼文（`prompt.md`）、相手の出力（`output.log`）、最後の応答（`last-message.md`）、実行の記録（`run.json`）が入る。
   その前に、ほかの実行が閉じずに残した記録を閉じる（下の「中断された実行の記録」）。
3. 書き込みのときだけ、同じリポジトリの作業依頼どうしを 1 つずつにするリース（`session-coordination` パックがあれば。名前は `peer-work`）を取る。読み取りのときはリースを取らない。そのうえで、どちらの向きでも作業ツリーの状態を控える。
4. 相手を、プロジェクトルートを作業ディレクトリにして起動する。依頼文は標準入力で渡す。
5. 出力が伸びている限り待つ。決めた秒数伸びなければ、相手とその子のプロセスを止める（終了コード 124）。
6. 最後の応答を取り出し、前後の控えを比べる（どちらの向きも同じ部品 `scripts/work_snapshot.py`）。書き込みのときは、相手が変えたファイルの要約を作る。読み取りのときは、変わっていれば警告を作る。
7. 依頼側へ返すのは、相手の名前と終了コード、記録の場所、最後の応答、（書き込みのとき）変更の要約、（読み取りで作業ツリーが変わったとき）警告だけ。相手の出力の全体は記録に残る。

変更の要約は、範囲（`--scope`）の外の変更と、HEAD の移動（相手のコミット）を知らせる。**自動では戻さない**。

控えは、HEAD のコミットと、`git status` が変更か未追跡と答えるパスごとの状態と内容のハッシュ。Git が無視するパス（`.gitignore` にある `__pycache__` など）は控えに入らない。依頼の前から変わっていたパスは、依頼の間にさらに変わったときだけ `~`（依頼の前から変更あり）として出る。プロジェクトルートが Git の作業ツリーでなければ、どちらの向きでも控えを取らない（書き込みのときは要約の代わりに `(not a git work tree: changes were not tracked)` を出す）。控えの重さは、変更か未追跡のファイルの数に比例する（`git status` を 1 回と、それらのファイルの `git hash-object`）。どちらの向きでも、依頼の前後に 1 回ずつ取る。

### 読み取りの依頼の警告

読み取りの依頼の間に作業ツリーが変わると、1 行目の末尾に `; WARNING: the work tree changed, see the warning below` が付き、最後の応答のあとに次の節が付く。

```text
peer: <名前> (read, exit <終了コード>; WARNING: the work tree changed, see the warning below)
log: <記録のフォルダ>
--- last message ---
<相手の最後の応答>
--- warning: the work tree changed during a read-only request ---
The peer was asked only to read, yet these files changed while it ran. They were changed by the peer or by other work in the same work tree (the asking session, or another session); this cannot tell which. Nothing was undone.
changed: 1 file(s)
  A notes.txt
HEAD moved: <前> -> <後> (a commit by the peer, or by other work in the same work tree)
```

- 変わったファイルの一覧の書き方は、書き込みの依頼の変更の要約と同じ（`M` / `A` / `D` / `~`）。HEAD の行は、HEAD が動いたときだけ出る。
- **相手のせいと断定しない。** 読み取りの依頼はリースを取らないので、依頼の間に、依頼元のセッション自身やほかのセッションが同じ作業ツリーを変えることがある。相手が動いたことで作られる、Git が無視しないファイルも出る。警告を受けたら、一覧を見て、誰の変更かを確かめる。
- **自動では戻さない**（書き込みの依頼と同じ）。終了コードも変えない。
- `run.json` には、どちらの向きでも `changes`（変更の要約。書き込みのときと同じ形）が入り、読み取りのときは `changedDuringRead` が `true`（変わった）か `false`（変わらなかった）になる。書き込みのときと、控えを取れなかったとき（Git の作業ツリーでない、`git` が失敗した）は `null`。
- 控えを取れなかった読み取りの依頼は、出力に何も足さない（記録の `changes` に理由が残る）。

| 終了コード | 意味 |
|---|---|
| 相手の終了コード | 相手が終わった |
| 124 | 出力が止まったので止めた |
| 2 | 相手がいない、起動できない、使い方の誤り |
| 3 | 同じリポジトリで、別の作業依頼が動いている |

### 中断された実行の記録

依頼側のツールが取り消されると、`peer.py` は外から終了させられ、自分の記録を閉じられない（Ctrl+C なら閉じる）。
そのため実行中は、`run.json` の `heartbeatAt` を 30 秒ごとに書き直す。
次の `run` は、`endedAt` が空のまま `heartbeatAt`（無ければ `startedAt`）が 5 分以上前の記録を、中断されたものとして閉じる。
閉じた記録は `endedAt` が最後に生きていた時刻になり、`interrupted` と `abandoned` が `true`、`exitCode` は空のまま。
プロセスの番号で生死を調べないのは、Windows では生きているプロセスを「いない」と答えることがあるため。

## 4. Paseo との使い分け

振り分け（用途の既定と、依頼元のハーネスごとの上書き）は、Paseo のサイドバーの上の `Plugin Settings` の行から開く画面（Paseo のプラグイン `plugin-settings`）からも変えられる。第二意見の分野（`opinion` / `opinion-*`）は Peer Routing、作業依頼（`work`）は Delegation、workflow の移譲（`workflow-*`）は Workflow のカテゴリにある。画面は 2.4 の JSON の入出力を呼ぶだけで、相手の定義は表示だけ。依頼元と相手の候補は、Paseo で有効かつ使えるプロバイダーに合わせて増減する。プロバイダーの名前がハーネスの名前になり、相手の候補に出るのは、設定かひな形に定義があるもの。使えないプロバイダーでも、上書きが保存されている依頼元と、選択済みの相手は残る。

Paseo の上では、Paseo のスキル（相談役のエージェントを立てる、作業を引き継ぐ）でも同じことができ、相手が画面に出て続けて話せる。このパックは開発環境に依存せず、単体の CLI と、どのハーネスのセッションからも同じ入口で使える。相手との対話を続けたいときは Paseo のスキル、1 回の依頼で答えか成果物を受け取りたいときはこのパック、が目安。

## 5. テスト

```bash
python -m unittest discover -s plugins/peer/tests
```

相手は起動しない。テストが一時フォルダに作る偽の相手（Python のスクリプト）で、起動・出力の保存・止める処理・最後の応答の取り出し・差分の要約（実際の Git のリポジトリ）・読み取りの依頼の警告・リースを確かめる。
