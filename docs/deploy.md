# デプロイ

正本（`plugins/`、`skills/`、`harnesses/`、`environments/`）から各ハーネスと開発環境向けの生成物を作り、この PC へ適用する。実装は `deploy/`（Python 3.12 以降の標準ライブラリだけで動く）。

## 1. 使い方

```bash
python deploy/adf_deploy.py validate            # 正本の検査だけ
python deploy/adf_deploy.py init                # 導入対象の選択ファイルを作る（無いときだけ）
python deploy/adf_deploy.py apply --dry-run     # 何が変わるかを表示して終わる
python deploy/adf_deploy.py apply               # 適用する
python deploy/adf_deploy.py status              # 置き場所と、適用済みかどうか
python deploy/adf_deploy.py rollback            # 直前の変更の前へ戻す
python deploy/adf_deploy.py uninstall           # このツールが入れたものをすべて外す
```

`generate --output <dir>` は、生成物を任意のフォルダへ書き出して中身を確かめるためのもの。適用はしない。

終了コードは、成功が 0、正本の検査エラーか衝突で何も書かなかったときが 1、ツールが動けなかったとき（読めないファイル、ハーネスのコマンドの失敗）が 2。

## 2. 置き場所

| 置き場所 | 既定 | 切り替える環境変数 |
|---|---|---|
| ADF のユーザーデータ領域 | `~/.adf` | `ADF_HOME` |
| Claude Code の設定ディレクトリ | `~/.claude` | `CLAUDE_CONFIG_DIR` |
| Codex のホーム | `~/.codex` | `CODEX_HOME` |
| Google Antigravity のホーム | `~/.gemini` | `ADF_ANTIGRAVITY_HOME`（ADF の生成先の確認用） |
| GitHub Copilot CLI のホーム | `~/.copilot` | `COPILOT_HOME` |
| Paseo のホーム | `~/.paseo` | `PASEO_HOME` |
| VS Code のユーザーディレクトリ | Windows は `%APPDATA%\Code\User`、macOS は `~/Library/Application Support/Code/User`、ほかは `~/.config/Code/User` | `ADF_VSCODE_USER_DIRECTORY` |
| Muse のホーム | `~`（ワークスペースと指示ファイルが直下にある） | `ADF_MUSE_HOME`（ツール独自。Muse は読まない） |

`ADF_ANTIGRAVITY_HOME` は ADF の適用先だけを切り替える。普段は既定の場所を使う。Paseo はホームをコマンドのオプション（`--home`）で受け取るので、`PASEO_HOME` を設定したときは、ツールが Paseo のコマンドを呼ぶたびにその場所を渡す。VS Code も同じで、`ADF_VSCODE_USER_DIRECTORY`（このツール独自の変数）を設定したときは、その 1 つ上のフォルダを `--user-data-dir` で渡す。すべて一時フォルダへ向ければ、実環境に触れずに試せる。

```text
~/.adf/
├── config/deploy.json                 # 導入対象の選択
├── config/vscode/<layer>/             # VS Code へ配備したい利用者自身の設定とキーバインド（§4.6。ツールは読むだけ）
├── bin/adf_launch.py                  # ランチャー（固定の場所）
├── assets/                            # リポジトリに入れられない資産を、利用者が置く場所（`local:` の取り込み元）
├── knowledge/                         # 利用者が、どのハーネスのセッションにも読ませたい知識（§4.3.1。ツールは読むだけ）
│   ├── rules.md                       # 常に守らせたいルールと、場面のルールの目次
│   ├── rules/<slug>.md                # 場面のルール（その場面でだけ読まれる）
│   └── lessons/
│       ├── index.md                   # 教訓の索引（どんなときにどのカテゴリの目次を読むか）
│       └── <カテゴリ>/
│           ├── index.md               # カテゴリの目次（どんなときに読むかと、本文のファイル名）
│           └── <slug>.md              # 教訓の本文（必要なときだけ読まれる）
├── dist/
│   ├── claude/marketplace/            # Claude Code 向けのマーケットプレイス
│   ├── codex/marketplace/             # Codex 向けのマーケットプレイス
│   ├── muse/marketplace/              # Muse 向けのパックファイル（参照文書・ルール・役割・スクリプト）
│   ├── muse/environment/<id>/         # Muse パネルの素材（エージェントがスペース等を作る）
│   ├── packs/<pack>/scripts/          # ランチャーが実行するスクリプト
│   ├── paseo/plugins/<id>/            # Paseo プラグイン（Paseo はこのフォルダをその場で実行する）
│   ├── vscode/extensions/<name>/      # VS Code 拡張（ここからパッケージして導入する）
│   ├── harnesses.json                 # 導入したハーネスの事実（ランチャーが読む）
│   └── runtime.json                   # この PC で Python を起動するコマンド（§5.2）
└── state/deploy/
    ├── install-record.json            # インストール記録
    ├── paseo-plugins.json             # Paseo に最後に読み込ませた内容（プラグインごとのハッシュ）
    ├── vscode-extensions.json         # VS Code に最後に導入した内容（拡張ごとのハッシュと版）
    ├── check/                         # 書き込む前の検査に使う作業フォルダ（検査が済めば消える）
    └── previous/                      # 直前の変更で置き換えたもの（1 世代）
```

## 3. 導入対象の選択

`~/.adf/config/deploy.json` に書く。`init` は「ディレクトリが存在するハーネス」と「全パック」を初期値として書き出すだけで、以後はこのファイルの内容だけに従う。

```json
{
  "harnesses": ["claude", "codex", "muse"],
  "packs": ["agent-guards", "code-review"],
  "skills": [],
  "commands": {
    "codex": ["node", "<codex の実体へのパス>"]
  },
  "environments": {
    "paseo": { "plugins": ["features-panel", "unreal-tasks"] },
    "vscode": { "layer": "ue", "profile": "UE Agent" }
  }
}
```

- `harnesses` に書けるのは `claude`、`codex`、`antigravity`、`muse`、`copilot`（アダプター（§7）を持つハーネス）。`muse` はハーネスと開発環境を兼ねる。スキルは `~/workspace/custom-skills/adf_<pack>_<skill>/`（`SKILL.md` と `skill.yaml`）へ生成し、登録の手順は無い。役割は名前で起動できる仕組みが無いので、指示文のファイル（`dist/muse/marketplace/plugins/<pack>/agents/<role>.md`）として出し、親エージェントがサブエージェントへ渡す。フックは登録手段が無いので、ツール指定の無いもの（全ツール対象の `before-tool`、ターン終了の `stop`）も含めて一切出さず、生成時の note に名前を残す。`copilot`（GitHub Copilot CLI）は利用者の知識（§4.3.1）だけを受け取るハーネスで、パックは届かない（生成物も、ルールも、フックも作らない）。パックを 1 つも選ばなくても知識は出す。
- `packs` と `skills` から外したものは、次の `apply` で生成物と登録が消える。
- `commands` は、ツールが呼ぶコマンド（ハーネスの `claude` / `codex`、Paseo の `paseo`、パッケージ管理の `npm`、VS Code の `code`、拡張をパッケージする `vsce`）の起動方法。書かなければ `PATH` から探す。`PATH` 上のコマンドがラッパーで、プラグイン操作のたびに余計な処理が走る場合は、ここに実体を書く。`paseo` は、`PATH` に無ければデスクトップアプリに同梱のものを使う。
- `environments.paseo.plugins` は、導入する Paseo プラグインの ID。`init` は、Paseo のホームがある PC でだけ全プラグインを初期値にする。
- `environments.muse.panels` は、導入する Muse パネルの ID。パネルはアプリへ登録できるプラグインではなく、エージェントがスペース・ウィジェット・スケジュールを作るための素材で、`dist/muse/environment/<id>/` へ書き出すだけでは画面に何も現れない。パネルがマニフェストの `packs` で名指ししたパックは、`packs` と `harnesses` の `muse` の両方に明示する必要がある（素材がランチャー経由でそのパックのスクリプトを実行するため。満たさない選択は検証で弾く）。素材の中の `{{adf:python}}` と `{{adf:launcher}}` は、配備時にこの PC の Python の起動方法と `ADF_HOME` のランチャーのパスへ置き換わる。`init` は Muse を初期値に含めない。Muse のルートはホームそのもので、`~/workspace` の存在は Muse の導入を意味しないため、`~/AGENTS.md` や `~/workspace/custom-skills/` への配備は選択ファイルでの明示が前提になる。
- `environments.vscode.layer` は、VS Code へ配備するプロファイルのレイヤー（`environments/vscode/profiles/` のフォルダ名）。空なら VS Code には何もしない。レイヤーが決めるのは入れる拡張だけで、設定とキーバインドは、利用者が `~/.adf/config/vscode/` に置いたものだけが入る（§4.6）。`profile` は、配備先の VS Code のプロファイルの表示名で、空なら既定のプロファイル。`init` は VS Code を初期値に含めない（どのプロファイルへ何を入れるかは利用者が決める）。
- `vsce` を書かなければ、`npx --yes @vscode/vsce` で起動する。

## 4. 適用で起きること

1. **検証**: 正本を検査する。エラーがあれば何も書かない。
2. **計画**: 「あるべき状態」「インストール記録」「いまの PC」を比べ、追加・更新・削除を決める。`--dry-run` はここで終わる。
3. **前の世代の退避**: 置き換える・消すファイルの内容と、変更するファイルがそれぞれ何を持っていたかの一覧（`kept-files.json`）と、いまのインストール記録を `state/deploy/previous/` へ写す。途中で止まった適用の続きを行うときは、世代を置き換えず、新しく変更するファイルの分だけを足す。
4. **書き込み**: ファイル → 設定と管理ブロック → 登録の順で足し、登録 → 設定と管理ブロックの順で外す。実行中のセッションが参照しているものを、参照されたまま消さないための順序。ただし、新しい状態に無いファイルは、登録を足す前に消す。登録のときにプラグインを読み込む環境（Paseo の再読み込みなど）が、拡張子を省いた import を、名前の同じ古いファイル（`.ts` から `.js` へ変えたときの `.ts` など）へ解決してしまうため。登録を外すのには名前しか使わないので、先に消しても困らない。登録を外したあとにもう一度通し、外したことで空になったフォルダを片付ける。
5. **記録**: インストール記録を更新する。

| 対象 | 置くもの | 登録 |
|---|---|---|
| Claude Code | `dist/claude/marketplace/` | マーケットプレイスの登録（Claude Code のコマンド）と、`settings.json` の `enabledPlugins` のキー。Claude Code はこのフォルダをその場で読むので、プラグインのインストールはしない。フックはプラグインに同梱し、コマンドはランチャーを呼ぶ |
| Codex | `dist/codex/marketplace/`、`~/.codex/agents/<pack>-<role>.toml` | マーケットプレイスの登録とプラグインのインストール（Codex のコマンド。Codex は自分のキャッシュへ複製するので、版が変わるたびに入れ直す）。フックは `~/.codex/hooks.json` の末尾へ 1 件ずつ足す |
| Antigravity | `~/.gemini/config/skills/`、`~/.gemini/config/agents/`、`dist/antigravity/marketplace/` の参照資料 | Antigravity が設定フォルダを読み込む。フックは `~/.gemini/config/hooks.json` に ADF の名前付きグループとして、有効（`"enabled": true`）で登録する。Antigravity にはフックの信頼を承認する仕組みが無い。ツールの前後のフックが 1 つでもあれば、それらが足した文脈を次のモデル呼び出しの前に渡すグループ `adf-context-bridge` も登録する（`features.md` §6.5） |
| 単体スキル | 各ハーネスの `skills/<skill>/` | なし |
| Muse | `~/workspace/custom-skills/adf_<pack>_<skill>/`、`dist/muse/marketplace/`、`dist/muse/environment/<id>/` | なし（スキルは置き場所から拾われ、パネルは素材のまま。アプリへの登録手段が無い） |
| 単体スキル | 各ハーネスの `skills/<skill>/`（Muse は `~/workspace/custom-skills/adf_<skill>/`） | なし |
| Paseo | `dist/paseo/plugins/<id>/`（プラグインの正本に、`imports.json` で宣言した取り込みを複製したもの） | `paseo plugin install` / `reload`（§4.5） |
| VS Code | `dist/vscode/extensions/<name>/`（拡張の正本に取り込みを複製したもの）。利用者が自分のレイヤーを置いていれば、プロファイルの `settings.json` のキーと `keybindings.json` の規則 | 拡張のパッケージと `code --install-extension`（§4.6） |

各ハーネス向けのプラグインは、正本（スキル、役割、スクリプト、フック）から生成したものに、そのハーネスの層にある拡張（`harnesses/<harness>/extensions/<pack>/` のファイルと、overlay の `manifest` のキー）を足して作る。拡張があるパックは、そのハーネスでだけ追加の機能を持つ（`conventions.md` §3.3）。

### 4.1 所有と衝突

**このツールが変更・削除するのは、インストール記録に載っているものだけ。**（例外は、Paseo プラグインのフォルダに導入した依存 `node_modules`。プラグインを外すときに一緒に消す。） 名前がそれらしくても、記録に無いものには触れない。

次の場合は「衝突」として表示し、何も書かずに終わる。

- 書き込み先に、このツールが書いたのではない、内容の違うファイルがある。
- 設定するキーに、利用者が別の値を入れている。
- 設定ファイルが JSON として読めない（コメント付きの VS Code の設定を含む）。
- 同じ名前のプラグインが、別のマーケットプレイスから有効になっている。
- 同じ名前のスキルが、ハーネスの探す場所に 2 つできる。

同じ名前のプラグインやスキルが 2 つあると、ハーネスはエラーにせず両方を一覧に出し、明示的な呼び出しが黙って効かなくなる。古い方を先に無効にしてから適用する。

記録に載っているファイルを手で編集していた場合は、警告を出したうえで上書きする。編集した内容は前の世代に残り、直後の `rollback` で戻る。残るのは 1 世代だけなので、次に変更のある適用を行うと消える（`setup.md` §4.1）。

### 4.2 設定ファイルの扱い

ハーネスの設定ファイルは、利用者や他のツールと共有している。ファイル全体を書き直すことはせず、キー 1 つ・リストの項目 1 つの単位で足し引きし、元のインデントを保つ。書いたあとに JSON として読めることを確かめる。

VS Code の設定ファイルも同じ扱いにする。インデントがタブならタブのまま保ち、最上位がリストのファイル（`keybindings.json`）は、リストの項目の単位で足し引きする。

### 4.3 指示ファイルの管理ブロック

パックの `rules/`（`conventions.md` §2.4）は、各ハーネスが毎回読む指示ファイルへ出す。指示ファイルは利用者のものなので、ツールが書くのは、次のような 2 行で挟んだ名前つきのブロックの中だけで、その外は 1 文字も変えない（改行コードも元のファイルに合わせる）。ブロックは 2 つあり、パックのルールを出す `RULES` と、利用者自身の知識を出す `KNOWLEDGE`（§4.3.1）。

```text
<!-- BEGIN ADF RULES -->
...
<!-- END ADF RULES -->
```

| 対象 | ファイル | `RULES` ブロックの中身 |
|---|---|---|
| Claude Code | `~/.claude/CLAUDE.md` | 生成したルールのファイルを読み込む行（`@~/.adf/dist/claude/marketplace/plugins/<pack>/rules/<rule>.md`）。ルールを変えてもブロックは変わらない |
| Codex | `~/.codex/AGENTS.md` | 常時適用するルールの本文と、`read-when` を指定したルールの条件・配布先の絶対パス。該当する作業の前にエージェントが参照する |
| Antigravity | `~/.gemini/AGENTS.md` | 共通ルールと利用者の知識を管理ブロックに書く |
| Muse | `~/AGENTS.md` | ルールの本文そのもの。Muse はこのファイルを毎回の会話へ読み込む |

- 出すのは、そのハーネス向けに生成したプラグインの `rules/` にあるルール。パックの `rules/` のほかに、そのハーネスの拡張がパックへ足すルール（`harnesses/<harness>/extensions/<pack>/rules/`、`conventions.md` §3.3）も入る。拡張のルールは、そのパックをそのハーネスへ導入するときだけ、そのハーネスのブロックにだけ出る。ブロックの中は、パックの名前、ルールのファイル名の順に並ぶ。
  - 例: `unreal-toolbox` の Codex 向けの拡張は、Codex のサンドボックスの中で UE のビルドが失敗することへの対処と、UAIP の手引きの場所を、Codex の指示ファイルにだけ出す。
  - どのルールがどのハーネスのブロックに入るかは、デプロイのコードではなく生成物の置き場所で決まる（`deploy/desired_states.py` は、生成したプラグインの `rules/*.md` を集めるだけ）。
  - Claude Code の overlay の `rules` でファイルに限ったルール（`conventions.md` §3.2）は、プラグインの `rules/` に置かれないので、ブロックに入らない。代わりに `~/.claude/rules/adf/<pack>/<rule>.md` に書き出され、セッションが当たるファイルを読んだときに読み込まれる。

- Codex の指示ファイルの大きさを、適用のたびに測って知らせる（`note`）。測るのは、適用した後のファイル全体（管理ブロックの外の、利用者が書いた分も含む）の前後の空白を除いた大きさで、`~/.codex/config.toml` の `project_doc_max_bytes`（無ければ Codex の既定の 32768 バイト）と比べる。
  - Codex（v0.174.0 のソースで確かめた）は、ユーザー単位の指示ファイルを全文読み、切り捨てない。指示ファイルとプロジェクトの `AGENTS.md` を合わせた大きさが `project_doc_max_bytes` を超えると、セッションを始めるたびに警告を出す。上限で切られるのはプロジェクトの `AGENTS.md` だけで、それもユーザー単位の分を差し引かず、それ自体で 32 KiB（`project_doc_max_bytes`）まで読まれる。
  - 超えたときは、超えた量（バイト）を知らせる。残りが上限の 4 分の 1 より少ないときは、あと何バイトかを知らせる。プロジェクトの `AGENTS.md` も同じ大きさに数えられ、その大きさは 1 KiB 未満から 8 KiB ほどまでがよくあるので、残りが 4 分の 1（既定で 8 KiB）を切ると、ふつうのプロジェクトでも警告が出うるため。
- ブロックが無ければファイルの末尾に足す。ルールを持つパックが 1 つも無くなれば、ブロックごと消す。
- 記録に無い同名のブロックがある場合と、2 行の目印が 1 組になっていない場合は衝突になり、何も書かない。
- 記録にあるブロックを手で書き換えていた場合は、警告を出して書き直す。消す場合は、書き換えられたブロックをそのまま残す。
- ブロックの位置は動かさない。利用者がブロックをファイルの中で移したら、次からはその位置で書き直す。

#### 4.3.1 利用者の知識（`KNOWLEDGE` ブロック）

利用者が、ハーネスを問わずどのセッションにも持たせたい知識は、ユーザーデータ領域の `knowledge/` に置く。ツールは、これを各ハーネスの指示ファイルの `KNOWLEDGE` ブロックへ出す。

| ファイル | 書くもの | セッションでの扱い |
|---|---|---|
| `knowledge/rules.md` | 常に守らせたいルールと、場面のルールの目次。全セッションの文脈を使い続けるので、短く保つ | 毎回読まれる |
| `knowledge/rules/<slug>.md` | 場面のルールの本文 | 目次を見たセッションが、その場面で自分で読む（ツールは配らない） |
| `knowledge/lessons/index.md` | 教訓の索引。カテゴリごとに 1 行で、どんなときにそのカテゴリの目次（`<カテゴリ>/index.md`）を読むかを書く | Claude Code では索引が毎回読まれる。Codex と Copilot CLI では、セッションが作業の前に索引のファイルを自分で読む |
| `knowledge/lessons/<カテゴリ>/index.md`、`<カテゴリ>/<slug>.md` | カテゴリの目次と教訓の本文 | 索引を見たセッションが、必要なときに自分で読む（ツールは配らない） |

| 対象 | `KNOWLEDGE` ブロックの中身 | 知識を変えたとき |
|---|---|---|
| Claude Code | 2 つのファイルを読み込む行（`@~/.adf/knowledge/rules.md`、`@~/.adf/knowledge/lessons/index.md`） | 次のセッションから効く。適用は要らない |
| Codex | `rules.md` の本文そのものと、教訓の索引を指す 1 行（下の文面） | `rules.md` は `apply` で反映する（`status` が、反映していない変更があることを示す）。索引は次のセッションから効き、適用は要らない |
| GitHub Copilot CLI | `~/.copilot/copilot-instructions.md` に、Codex と同じもの。Copilot CLI がユーザー単位で読む指示ファイルで、別のファイルを読み込む書き方は無い | Codex と同じ |

Codex と Copilot CLI へ出す、教訓の索引を指す 1 行は次のとおり（パスは、この PC のユーザーデータ領域のもの）。

```text
教訓の索引は `~/.adf/knowledge/lessons/index.md` にある。作業を始める前にこの索引を読み、これからする作業に当たる行があれば、その行が示すファイルだけを読む。それがカテゴリの目次なら、同じようにその中の当たる行の教訓だけを読む。
```

- 索引を指す 1 行にするのは、Codex の指示の大きさを抑えるため。Codex は、指示ファイルとプロジェクトの `AGENTS.md` の合計が `project_doc_max_bytes`（既定で 32 KiB）を超えると、セッションのたびに警告を出す（§4.3）。パックのルールがその多くを占めるうえ、索引は、作業がどれかの行に当たるときにだけ要る。Copilot CLI にも同じ形で出し、2 つのハーネスで知識の渡し方をそろえる。
- Claude Code には、今までどおり索引を読み込む行を出す（セッションの文脈に索引の本文が入る）。この上限は Codex のもので、Claude Code の指示の大きさは別の仕組みで決まるため。
- どのハーネスに本文を、どのハーネスに 1 行を出すかは、各ハーネスのアダプター（§7）の `can_import_files`（読み込む行を使えるのは Claude Code だけ）と `deploy/knowledge_files.py`（作業のときに読めばよいファイルは索引だけ）で決めている。指示ファイルの名前や読み込みの書き方と同じく、指示ファイルへの出し方はデプロイのコードが持つ（`harness.json` は、ランチャーがパックのスクリプトへ渡す事実の置き場所で、指示ファイルの書き方は持たない）。

- **`knowledge/` のファイルは利用者のもので、ツールは読むだけ。** 書かない、動かさない、`uninstall` でも消さない。
- 出すのは、存在して、中身が空でないファイルだけ。どちらも無ければブロックを作らず、あったブロックは消す。ファイルを初めて作ったときは、Claude Code でも `apply` が 1 回要る（読み込む行を足すため）。
- Claude Code と Codex には、パックかスキルを導入するときにだけ出す。Copilot CLI には、選択の `harnesses` に書けば、パックを選ばなくても出す（Copilot CLI にはパックが届かないため）。
- 索引に書く本文の場所は、どのハーネスのセッションからも辿れる形（`~/.adf/knowledge/lessons/<slug>.md`）で書く。Claude Code へは索引の本文が指示ファイルの一部として渡るので、索引のファイルからの相対パスでは辿れない。
- UTF-8 として読めないファイルと、管理ブロックの目印（`<!-- BEGIN ADF ` / `<!-- END ADF ` で始まる行）を含むファイルは受け付けず、何も書かずに終了コード 2 で終わる。
- Codex と Copilot CLI へ出した本文は、インストール記録と前の世代（`state/deploy/`）にも残る。どちらもユーザーデータ領域の中にある。

### 4.4 ロールバック

`rollback` は、直前の `apply` / `uninstall` / `rollback` が置き換えた状態へ戻す。残っているのは 1 世代だけ。戻したあとも選択ファイルは変わらないので、もう一度 `apply` すると選択どおりの状態になる。

`rollback` は、直前の適用が変更したファイルを、適用の直前に持っていた内容へ戻す。手で編集していた内容があれば、その内容が戻る。適用の前から欠けていたファイルは、また無くなる。

途中で止まった適用は、`apply` をやり直せば最後まで進み、`rollback` すれば元へ戻る。`apply` でやり直したあとの `rollback` も、止まった回の前の状態へ戻る（`setup.md` §4.4）。

### 4.5 Paseo プラグイン

Paseo は、プラグインをインストール元のフォルダからその場で実行する。生成したフォルダがそのまま実行されるので、ほかの対象より手順が多い。

1. **書き込む前の検査**: 読み込み直すプラグインごとに、生成物を作業フォルダ（`state/deploy/check/paseo/<id>/`）へ並べて型チェックする（`npm run typecheck`）。依存（`node_modules`）は、`package.json` が前回と同じなら導入済みのものを借り（リンクを張る。複製しない）、変わっていれば作業フォルダへ導入する。あわせて、Paseo のデーモンが動いていることと、プラグインが有効（`pluginsEnabled`）であることを確かめる。**1 つでも失敗したら、何も書かずに終了コード 1 で終わる。** 動いているプラグインはそのまま残る。
2. **書き込み**: ほかのファイルと同じ手順で `dist/paseo/plugins/<id>/` を更新する。
3. **読み込み**: 依存を整え（検査で導入したものがあれば移す）、Paseo に読み込ませる。

   | Paseo の状態 | 行うこと |
   |---|---|
   | その ID が未登録 | `paseo plugin install <フォルダ> --id <id>` |
   | 同じフォルダから登録済み | `paseo plugin reload <id>` |
   | 別のフォルダから登録済み | `paseo plugin remove <id>` のあと `install`（Paseo は登録済みの ID への `install` を拒む） |

4. **確認**: `paseo plugin ls <id>` の状態が `running` であることを確かめ、読み込ませた内容のハッシュを `state/deploy/paseo-plugins.json` に残す。`running` でなければ、Paseo が返した理由を出して終了コード 2 で終わる（`apply` をやり直せば、残りから続く）。

- `--dry-run` は検査を行わない（計画の表示だけ）。
- `pluginsEnabled` は、信頼したコードをデーモンで動かすという利用者の判断なので、ツールは書き換えない。
- プラグインを選択から外すと、`paseo plugin remove` で登録を消し、フォルダを依存ごと削除する。
- 依存の導入では `package-lock.json` を作らない（生成物に無いファイルを、ツールが所有するフォルダへ残さないため）。
- プラグインが `local:` で取り込む資産（`~/.adf/assets/` に利用者が置くもの）が無いときは、それ抜きで生成し、計画に note を出す。プラグインがそのファイルを必ず要るとき（Paseo は、登録したアイコンのファイルが無い情報源をエラーにする）は、同じ写し先へ先にリポジトリの中の代わりを取り込み、資産で上書きする。

### 4.6 VS Code のプロファイル

選択したレイヤー（`common` の上へ重ねたもの）を、選択した VS Code のプロファイルへ配備する。プロファイルは作らない。無ければ、VS Code で作ってからやり直すよう伝えて終わる。

このリポジトリのレイヤー（`environments/vscode/profiles/<layer>/`）が持つのは、入れる拡張の一覧（`extensions.json`）だけで、設定とキーバインドは配らない。拡張が動くのに要る設定は、拡張が自分のマニフェストで宣言する（例: `html-integrated-browser` は、カスタムエディタの `priority` を `default` にして、`.html` を既定で自分が開く）。レイヤーに `settings.json` か `keybindings.json` があると、`validate` がエラーにする。

利用者が自分の設定とキーバインドを配備したいときは、ユーザーデータ領域にレイヤーを置く。フォルダの名前は、このリポジトリのレイヤーと同じにする。`common` はどのレイヤーを選んでも入り、ほかの名前のフォルダは、そのレイヤーを選んだときだけ `common` の上へ重なる。

```text
~/.adf/config/vscode/
├── common/
│   ├── settings.json      # 設定。最上位のキー 1 つが配備の単位
│   ├── keybindings.json   # キーバインドの規則のリスト
│   └── extensions.json    # {"marketplace": [{"id": ...}]}。マーケットプレイスの拡張だけを書ける
└── ue/
    └── settings.json
```

- どのファイルも任意で、`//` のコメントを書いてよい（配備先には、コメントを除いた値が入る）。重ね方は、オブジェクトはキーごとに合わせ、配列はつなぎ、単一の値は置き換える。
- ツールはこのフォルダを読むだけで、書き換えない。
- このリポジトリの拡張（`local`）は、リポジトリのレイヤーで選ぶ。利用者のレイヤーの `extensions.json` に `local` を書くと、適用はエラーで止まる。
- このリポジトリに無い名前のフォルダがあると、適用はエラーで止まる（名前の書き損じで、設定が黙って入らないのを防ぐ）。
- 読めないファイル、`key` と `command` の無いキーバインドの規則も、エラーで止まる。いずれも何も書かずに終了コード 2。

| 配備するもの | 単位 | 所有 |
|---|---|---|
| 設定（`settings.json`） | 最上位のキー 1 つ（値の全体） | §4.1 のキーと同じ。利用者が別の値を入れているキーは衝突になり、上書きしない。利用者のレイヤーから消したキーは、外さずに手放す（下） |
| キーバインド（`keybindings.json`） | 規則 1 つ（値の全体が一致するもの） | 末尾へ足す。利用者のレイヤーから消した規則は、外さずに手放す（下） |
| このリポジトリの拡張 | 拡張 1 つ | 内容のハッシュで判定する。レイヤーから外すと `code --uninstall-extension` で外す |
| マーケットプレイスの拡張 | 拡張 1 つ | 無ければ入れる。**外すことはしない**（ほかの用途で使われているかを、ツールは知りえない） |

**設定とキーバインドは、配備しなくなっても消さずに手放す。** VS Code の設定ファイルは利用者のもので、ツールが書いた値も、利用者が自分のレイヤーに書いたものか、設定を配っていた以前の版のツールが書いたものなので、消すと利用者が頼っている設定がなくなる。そこで、記録にあって配備しなくなったキーと規則は、ファイルの値はそのままにして、インストール記録からだけ外す。計画には `warning ... no longer deployed and left as the user's own` を出す。手放したあとは利用者の値なので、変えても次の適用で戻されず、要らなければ VS Code で消す。同じ値のまま利用者のレイヤーに書き戻せば、衝突にならずに、ふたたびツールの所有になる。`layer` を空にしたときと `uninstall` も同じで、拡張は外すが、設定とキーバインドは残る。

以前の版のツールは、このリポジトリのレイヤーから設定とキーバインドを配っていた。その版で導入した PC で、利用者のレイヤーを置かずに適用すると、その設定とキーバインドは上の規則で手放され、値はプロファイルに残る。同じものを引き続きツールで管理したいときは、適用の前に同じ値を利用者のレイヤーへ置く（値が同じなら、計画に変更は出ない）。

拡張は、次の手順で入れる。

1. **書き込む前のパッケージ**: 入れ直す拡張ごとに、生成物を作業フォルダ（`state/deploy/check/vscode/<name>/`）へ並べ、`vsce package` でパッケージする。失敗が 1 つでもあれば、何も書かずに終了コード 1 で終わる。
2. **版**: VS Code は、導入済みと同じ版の拡張を入れ直しても古い方を使い続ける。そこで、パッケージの版を「ソースの版」と「導入済みの版・前回入れた版の 1 つ先」の大きい方にする。ソースの `package.json` は書き換えない。
3. **導入と確認**: `code --install-extension <パッケージ> --force` で入れ、`code --list-extensions --show-versions` にその版が出ることを確かめ、内容のハッシュと版を `state/deploy/vscode-extensions.json` に残す。

- 利用者のレイヤーで設定かキーバインドを配備するときに、配備先の `settings.json` と `keybindings.json` がコメント付き（JSONC）だと、JSON として読めないので衝突になる。コメントを消すか、そのファイルへ配備する利用者のレイヤーのファイルを外す。配備しないファイルは読まないので、コメントがあってもかまわない。
- 同じ ID の拡張を、このツール以外の方法で入れてあった場合は、それより 1 つ先の版で入れ直す（中身が同じかどうかは VS Code から読めない）。
- 拡張が `local:` で取り込む資産（`~/.adf/assets/` に利用者が置くもの）が無いときは、それ抜きでパッケージし、計画に note を出す。
- 開いている VS Code のウィンドウは、再読み込みするまで前の拡張で動く。

## 5. ランチャー

ハーネスのプラグイン機構の外からパックのスクリプトを呼ぶもの（ユーザースコープのフック定義、エディタのタスク、他のツール）は、スクリプトのパスではなくランチャーを呼ぶ。

```bash
python "$HOME/.adf/bin/adf_launch.py" <pack> <パック内のスクリプトのパス> [引数 ...]
```

- 呼ぶ側が持つコマンド文字列が、パックを更新しても変わらない。Codex はフックのコマンド文字列が変わるたびに利用者の承認を求めるので、これで再承認が要らなくなる。
- 標準入力・標準出力・終了コードは、呼ばれたスクリプトのものがそのまま通る。
- スクリプトが見つからないときは、標準エラーに理由を出して終了コード 1 で終わる。どのハーネスも 1 を「拒否」とは扱わないので、導入が壊れていても作業は止まらない。

- `.py` はランチャーと同じプロセスで、`.js` などは `node` で、`.sh` は POSIX シェルで実行する。Windows では `bash` という名前が別のもの（WSL の起動役）を指すことがあるので、`git` コマンドの隣にある Git 付属のシェルを使う。別のシェルを使いたいときは環境変数 `ADF_BASH` に指定する。
- 実行するスクリプトには、環境変数 `ADF_LAUNCHER` でランチャー自身のパスを、`ADF_PYTHON` で Python を起動するコマンドを渡す（§5.2）。
- 上の `python` は、`python3` しか無い PC では `python3` になる（§5.2）。
- 先頭の引数を `--locate` にすると、何も実行せずにスクリプトの所在だけを答える（`python "$HOME/.adf/bin/adf_launch.py" --locate <pack> <パック内のスクリプトのパス>`）。あれば所在を出して終了コード 0、無ければ何も出さず終了コード 1。導入されていないかもしれないパックを使う前に、スクリプトが確かめるためのもの。

### 5.1 スクリプトへ渡す「ハーネスの事実」

パックのスクリプトはハーネスの名前を知らない。ハーネスについて知る必要があることは、ランチャーが環境変数で渡す。値は `harnesses/<harness>/harness.json` に書いたもので、導入したハーネスの分だけが `dist/harnesses.json` にまとめられる。

| 環境変数 | 内容 | 元になる項目 |
|---|---|---|
| `ADF_SESSION_PROCESS_NAMES` | エージェントのプロセスの実行ファイル名（カンマ区切り） | `session.processNames` |
| `ADF_SESSION_PID_VARIABLES` | エージェントが、シェルツールから起動したプロセスへ自分の PID を伝える環境変数の名前（カンマ区切り） | `session.shellPidVariable` |
| `ADF_SESSION_ID_VARIABLES` | エージェントが、起動したプロセス（シェルツール、フック）へセッションの識別子を伝える環境変数の名前（カンマ区切り） | `session.shellSessionIdVariable` |
| `ADF_SESSION_RECORD_DIRECTORIES` | ハーネスが、稼働中のセッションごとに JSON の記録を 1 つ置くフォルダ（実行ファイルの検索パスと同じ区切り）。正本にはハーネスのディレクトリからの相対パスで書き、適用時にこの PC での絶対パスになる | `session.recordsDirectory` |
| `ADF_MEMORY_DIRECTORIES` | エージェントが、セッションをまたいで覚えておくメモを置くフォルダ（実行ファイルの検索パスと同じ区切り）。絶対パスになるのは上と同じ。パスの区切りの 1 つが `*` のときは、その位置のすべてのフォルダを表す（展開はスクリプトが行う） | `memory.directories` |

- 呼ぶ側がすでに設定している変数は上書きしない（テストや利用者が値を固定できる）。
- `dist/harnesses.json` が無い・読めないときは、変数を設定せずにスクリプトを実行する。

MCP サーバーの設定からパックのスクリプトを起動する場合も、ランチャー経由にする（`<ユーザーデータ領域>/bin/adf_launch.py` を引数の先頭に置く）。

### 5.2 Python を起動するコマンド

Python を起動するコマンドの名前は PC によって違う。Windows は `python`、素の Ubuntu や macOS には `python3` しかない。利用者に名前をそろえてもらわずに済むよう、`apply`（と `status`）は `python` → `python3` の順に実際に起動し、3.12 以降の Python が動いた最初のものを使う。Windows の `python3` は、Microsoft Store を開くだけの偽物のことがあるので、名前があるだけでは選ばない。どちらも動かなければ、何も書かずに止まる。

- 見つけたコマンドは、生成するすべてのコマンドの先頭に書く（Codex・Antigravity のフック、Claude Code のプラグインに入れるフック、`{{adf:run}}` の置き換え）。ハーネスの拡張のフックが `python <スクリプト>` と書いたものも、先頭の語を置き換える。`python` が動く PC では、コマンドの文字列は前と変わらない（Codex の再承認は起きない）。
- 同じコマンドを `dist/runtime.json`（`{"python": "python3"}`）に残す。デプロイの後で自分で Python を起動するもの（Paseo のプラグイン、VS Code の拡張、Claude Code の拡張の TypeScript のフック）は、ここを読む。
- ランチャーは、実行するスクリプトに、環境変数 `ADF_PYTHON` でこのコマンドを渡す。シェルスクリプトが別のパックのスクリプトを呼ぶときは `"${ADF_PYTHON:-python}" "$ADF_LAUNCHER" ...` と書く。
- `dist/runtime.json` が無い・読めないとき、`python` が文字列でない・空白だけのときは、どれも `python` を使う（このファイルが無かった頃の動き）。読む側はどれも、先頭の BOM と値の前後の空白を除いて読み、呼ぶたびに読み直す（再デプロイで変わったコマンドに、再起動せずに追従する）。
- コマンドを探し直すのは `apply`（`--dry-run` を含む）と `status` だけ。`generate` は探さずに `python` で生成し、`rollback` は前の世代の記録に戻し、`uninstall` は記録を消す。デプロイの後に動くものは、探し直さない。
- 記録したコマンドが、いまの PC で選ぶものと違う（Python を入れ替えた、`PATH` を変えたなど）と、`status` が変更の残りとして示す。`apply` をやり直すと、記録と生成物のコマンドがまとめて書き直される。実行の時には検出しないので、記録したコマンドが動かなくなると、フックなどは起動に失敗する。

## 6. Codex のフックについて

- フックをプラグインに同梱しない。Codex は、プラグインに同梱したフックの信頼をプラグイン全体の内容と結び付けるので、スキルを 1 つ直すだけでフックが実行されなくなる。
- ユーザースコープに登録したフックは、初回に Codex の画面で信頼を承認する必要がある。ツールはこの承認を代行しない。
- Codex はフックをリスト内の位置でも識別する。ツールは必ず末尾に足す。あとから手で先頭に足したり、ツールが途中の項目を外したりすると、後ろの項目の承認がやり直しになる。

## 7. ハーネスを足す

デプロイのコア（`deploy/`）は、ハーネスの名前を知らない。1 つのハーネスだけが必要とすること（生成物の並べ方、指示ファイルの場所、ハーネスへの登録、そのハーネスに固有の検査）は、そのハーネスのフォルダの中のアダプターが持つ。**ハーネスを足すときは `harnesses/<harness>/` を 1 つ足し、コアは変えない。**

```text
harnesses/<harness>/
├── deploy/adapter.py      # アダプター（必須）。デプロイの時だけ使い、利用者の環境へは配らない
├── deploy/launchers/      # そのハーネスのためにユーザーデータ領域へ配るスクリプト（要るときだけ）
├── harness.json           # パックのスクリプトへ渡すハーネスの事実（§5.1、conventions.md §6。要るときだけ）
├── overlays/  extensions/  packs/  core/   # 正本の層（conventions.md §3）
└── tests/                 # 層のモジュールのテスト（conventions.md §7）
```

- コアは `harnesses/*/deploy/adapter.py` をパスから読み込み、モジュールが定義する `ADAPTER` を、フォルダの名前をハーネスの名前として表にする（`deploy/harness_adapters.py`）。アダプターのあるフォルダが、そのまま選択の `harnesses` に書ける名前になる。並びはハーネスの名前の順。
- アダプターは、デプロイのツール自身のチェックアウトから読む（適用する正本のリポジトリからではない）。
- アダプターは、コアのモジュール（`generators`、`desired_states`、`placeholders`、`packs` など）を `from generators import ...` の形で import してよい。コアがアダプターを名前で import することはない。読み込みは最初に使うときに 1 回だけ行う（コアのモジュールの import の途中で読むと循環するため）。
- `deploy/` という名前のフォルダにするのは、`core/`（利用者の環境へ配る実行時のコード）と混ぜないため。`packs.load_repository` も、配る側の処理も、`deploy/` を読まない。

### 7.1 アダプターの契約

契約は `deploy/harness_adapters.py` の 2 つの Protocol。ハーネスが受け取るものによって、どちらを満たすかが決まる。

| 受け取るもの | 満たす Protocol | 例 |
|---|---|---|
| 利用者の知識（§4.3.1）だけ | `InstructionTarget`（`has_packs` を偽にする） | `harnesses/copilot/deploy/adapter.py` |
| パック（生成物、ルール、フック、登録）と知識 | `HarnessAdapter`（`has_packs` を真にする） | `harnesses/claude/`、`codex/`、`antigravity/`、`muse/` |

`InstructionTarget` の属性:

| 属性 | 内容 |
|---|---|
| `has_packs` | パックを生成するか |
| `root_key` | ハーネスのルートの名前（§2 の置き場所の 1 つになり、インストール記録のキーにもなる） |
| `root_variable` | ルートを動かす環境変数。ハーネス自身が読む変数があればそれにする（ツールとハーネスが同じ場所を見るように）。無ければ `ADF_<HARNESS>_HOME` のようなツール独自の変数 |
| `default_root_directory` | 変数が無いときの、ユーザーのホームの下のフォルダ。`init` は、このフォルダがある PC でそのハーネスを初期値に入れる |
| `instruction_file` | セッションが毎回読む指示ファイル（ルートからの相対パス）。管理ブロック（§4.3）を書く先 |
| `can_import_files` | 指示ファイルが別のファイルを読み込めるか。真なら管理ブロックにファイルを読み込む行を、偽なら本文を書く |

`HarnessAdapter` は、それに次のものを足す。

| 属性・メソッド | 内容 |
|---|---|
| `dialect` | 中立の表記（conventions.md §3.1）をそのハーネスの書き方へ置き換える規則（`placeholders.Dialect`） |
| `hook_events` | フックを走らせられる中立のイベント。ほかのイベントのフックは、そのハーネスには出さず、生成時の note に名前を残す |
| `hook_tool_matchers` | 固定のツールを名指す中立のツールの種類ごとの、そのハーネスの matcher。無い種類に限ったフックは出さない |
| `has_path_scoped_rules` | 当たるファイルを読んだときだけ読み込むルールを持てるか（overlay の `rules` を許すか） |
| `bundles_hook_file` | 生成したプラグインがフックのファイルを持つか（拡張がそのファイルへ足せるか） |
| `specific_words` | そのハーネスに結び付く語。共通の正本（`plugins/`、`skills/`）に書くと `validate` が拒否する |
| `project_settings_folder` | プロジェクトの中のハーネスの設定フォルダ（例: `.claude`）。共通の正本がその下のパスを書くと `validate` が拒否する。見張らないなら `None` |
| `build(repository, dialect)` | そのハーネスの生成物をすべてメモリ上で作る。共通の部品（スキル・ルール・参照文書のファイル、版のハッシュ、フックの共通処理）は `generators` の公開の関数を使う |
| `mcp_tool_matcher(server)` | 名前があるテキストで始まる MCP サーバーのツールに当たる matcher |
| `contribute(...)` | 生成物と指示ファイルのほかに、適用が残すもの（ファイル、共有の JSON のキーとリストの項目、ハーネスへの登録）。パックがあるときだけ呼ばれる |
| `registrars(locations, harness_command)` | `contribute` が返す登録の種類ごとの、登録を確かめ・足し・外す実装（`HarnessRegistrar`）。ハーネスの CLI は `harness_command` で呼ぶ（コマンドの探し方と失敗のときのエラーは共通）。登録の手段が無いハーネスは空の辞書 |
| `find_duplicates(desired_state, locations)` | 適用すると同じ名前のものが 2 つになるもの（§4.1）を 1 文ずつ返す。共通の文は `duplicates.plugin_duplicates` |
| `plan_notes(plan, desired_state, locations)` | 計画に添える note（例: Codex の指示ファイルの大きさ、§4.3） |

アダプターが無いハーネスの名前を選択に書くと、`apply` と `status` はエラーにする（`the selection names an unknown harness`）。

### 7.2 足すときの手順

1. `harnesses/<harness>/deploy/adapter.py` を書く。知識だけなら `harnesses/copilot/deploy/adapter.py` を、パックを受け取るなら、書き方の近いハーネス（ファイルを読み込める指示ファイルなら Claude Code、本文を埋め込むなら Codex か Muse）のアダプターを手本にする。コードは Python の規約（`.agents/code-style/rules/`）に従う。
2. パックのスクリプトがハーネスの事実（プロセス名、セッションの記録の場所など）を使うなら、`harnesses/<harness>/harness.json` を書く（conventions.md §6）。
3. そのハーネスでだけ要る overlay・拡張・パックを、`harnesses/<harness>/` の下に置く（conventions.md §3.2〜§3.5）。
4. `tests/deploy` にテストを足す。最低限、そのハーネスの生成物の形と、望む状態（指示ファイルの管理ブロック、登録）を確かめる。
5. `python deploy/adf_deploy.py validate`、`python -m unittest discover -s tests/deploy`、`python -m unittest discover -s tests/repository` を通し、一時フォルダへ向けた置き場所（§2 の環境変数）で `apply --dry-run` と `apply` を試す。
6. この文書の §2（置き場所）・§3（選択に書ける名前）・§4.3（指示ファイル）の表と、`docs/setup.md` に、そのハーネスの行を足す。
