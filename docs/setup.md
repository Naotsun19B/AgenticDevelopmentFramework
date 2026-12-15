# セットアップ・更新・復旧

## workflow の書き込み権限

新規文書の場所は `.agents/workflow/`。旧プロジェクトの `.ai-work/` は移行せずに使える。移行前に、同じハーネスの通常セッションから対象フォルダで文書の作成・更新ができることを確認する。別管理の文書はリンク先にも権限が要る。

Codex の workspace では `.agents/` が保護される。デプロイはユーザー設定の既定プロファイルに明示の許可が見当たらなければ通知する。管理者設定、継承、起動時の上書きはこの検査の対象外。自動で権限を広げない。

利用者が許可する場合に限り、[権限プロファイル](https://developers.openai.com/codex/permissions) で workflow の下だけに書き込みを許可する。以下は既存のプロファイルがない場合の `~/.codex/config.toml` の例。既存設定がある場合は使用中のプロファイルへ対象パスの行だけを統合し、次のセッションで実効権限を確認する。

```toml
default_permissions = "workflow"

[permissions.workflow]
extends = ":workspace"

[permissions.workflow.filesystem.":workspace_roots"]
".agents/workflow" = "write"
```

親の保護でフォルダ作成を拒否されるときは、利用者側で空フォルダを先に作成する。ただし旧ルートが存在するプロジェクトでは先に新ルートを作らず、移行操作に限って必要な権限を許可する。両ルートがあると競合として扱う。

ADF をこの PC へ入れる、新しい版へ上げる、壊れたときに直す、の 3 つを、手を動かす順に書いた手順書。デプロイの仕様（何がどこへ置かれ、何を所有するか）は `deploy.md` にあるので、ここでは繰り返さず、該当する節を示す。

- コマンドは、ことわりが無ければリポジトリのルートで実行する。
- `~/.adf` はユーザーデータ領域を指す。環境変数 `ADF_HOME` で変えている場合は、その場所に読み替える（ほかの置き場所は `deploy.md` §2）。
- デプロイのツールに、複数の実行を排他する仕組みは無い。`apply` / `uninstall` / `rollback` を同時に 2 つ走らせない。

## 1. 前提

| 必要なもの | 使うところ | 条件 |
|---|---|---|
| Python | デプロイのツール、ランチャー、パックのスクリプト | 3.12 以降。標準ライブラリだけで動く。`python` と `python3` のどちらの名前でもよい。`apply` が `python` → `python3` の順に実際に起動して、動いた方をフックなどに書き込む（`deploy.md` §5.2） |
| Git | リポジトリの取得と更新。Windows では、パックのシェルスクリプト（`.sh`）を Git 付属のシェルで実行する | — |
| Node.js（`node`、`npm`、`npx`） | `node` はパックの `.js` / `.ts` のスクリプトの実行、`npm` は Paseo プラグインの依存の導入と型チェック、`npx` は VS Code 拡張のパッケージ | パックのテスト（`node --test` に `.ts` を直接渡す）を走らせるには、TypeScript をそのまま実行できる版が要る |
| ハーネスの CLI（`claude`、`codex`） | マーケットプレイスの登録とプラグインの導入 | 導入対象に選ぶハーネスの分だけ |
| Paseo（使う場合） | Paseo プラグインの読み込み | デーモンが動いていて、プラグインが有効（`pluginsEnabled`）になっていること。ツールはこの設定を書き換えない |
| VS Code（使う場合） | 拡張の導入。設定とキーバインドは、利用者が自分のレイヤーを置いたときだけ（`deploy.md` §4.6） | 1.70 以降（拡張が求める版）。`code` コマンドが呼べること。配備先のプロファイルは、先に VS Code で作っておく |

- Paseo プラグインの依存の導入（`npm install`）と、拡張のパッケージ（`npx` が `@vscode/vsce` を取得する）は、ネットワークを使う。
- 上のコマンドが検索パスに無い、または検索パス上のものがラッパーになっている場合は、選択ファイルの `commands` に実体を書く（§2.2）。
- 版の下限は、正本から読み取れるものだけを書いた。Node.js、ハーネスの CLI、Paseo には決まった下限が無い。

## 2. 初めて入れる

### 2.1 リポジトリを取得する

```bash
git clone <ADF リポジトリの URL>
cd AgenticDevelopmentFramework
python deploy/adf_deploy.py validate
```

- 置く場所は自由。導入したものは、リポジトリではなく、適用のときに作った複製（`~/.adf/dist/`、`~/.adf/bin/` など）から動く。リポジトリを使うのは、次に適用するときだけ。
- `validate` は正本の検査だけを行い、何も書かない。最後の行が `Valid: ...` なら次へ進む。

### 2.2 導入対象を選ぶ

導入対象は `~/.adf/config/deploy.json`（選択ファイル）に書く。まず初期値を書き出し、それを削って使う。

```bash
python deploy/adf_deploy.py init
```

`init` が書くのは、設定ディレクトリが存在するハーネス、すべてのパックと単体スキル、Paseo のホームがあればすべての Paseo プラグイン。VS Code は含めない。すでにファイルがあれば何もしない。

- ハーネスを一度も起動していない PC では、設定ディレクトリが無いので `harnesses` が空になる。ハーネスを一度起動してから `init` するか、手で書き足す。
- 初期値は「全部」なので、使わないパックは消す。あとから足すのは簡単（§3.2）。

手で書く場合の最小の例（書かなかったキーは「何も選ばない」になる）:

```json
{
  "harnesses": ["claude"],
  "packs": ["workflow", "code-review"],
  "skills": ["systematic-debugging"]
}
```

| キー | 書くもの | 名前の出どころ |
|---|---|---|
| `harnesses` | 導入先のハーネス。`claude`、`codex` | — |
| `packs` | 導入するパック | `plugins/`、`harnesses/<harness>/packs/`、`environments/<environment>/packs/` のフォルダ名。ハーネスに結び付くパックは、そのハーネスにだけ入る |
| `skills` | 導入する単体スキル | `skills/` のフォルダ名 |
| `environments.paseo.plugins` | 導入する Paseo プラグインの ID | `environments/paseo/plugins/` のフォルダ名 |
| `environments.vscode.layer` | VS Code へ配備するプロファイルのレイヤー。レイヤーが決めるのは入れる拡張だけで、設定とキーバインドは配らない。自分の設定とキーバインドも配備したいときは、同じ名前のフォルダを `~/.adf/config/vscode/` に置く（`deploy.md` §4.6）。空なら VS Code には何もしない | `environments/vscode/profiles/` のフォルダ名（`common` は土台で、ほかのレイヤーはその上へ重なる） |
| `environments.vscode.profile` | 配備先の VS Code のプロファイルの表示名。空なら既定のプロファイル | VS Code で作ったプロファイルの名前 |
| `commands` | ツールが呼ぶコマンドの起動方法（`claude`、`codex`、`paseo`、`npm`、`code`、`vsce`）。文字列のリストで書く | 書かなければ検索パスから探す |

Paseo と VS Code まで選ぶ例:

```json
{
  "harnesses": ["claude", "codex"],
  "packs": ["workflow", "code-review", "unreal-toolbox"],
  "skills": ["systematic-debugging"],
  "commands": {
    "codex": ["node", "<codex の実体へのパス>"]
  },
  "environments": {
    "paseo": { "plugins": ["features-panel", "unreal-build"] },
    "vscode": { "layer": "ue", "profile": "UE Agent" }
  }
}
```

- 各パックが何をするかは、パックの `README.md`（`plugins/<pack>/README.md` など）と `plugin.json` の `description` にある。
- Paseo プラグインと VS Code 拡張は、パックのスクリプトをランチャー経由で呼ぶことがある。ランチャーと、そのスクリプトが入るのは、ハーネスを 1 つ以上選び、該当するパックを `packs` に入れたときだけ。表示側だけを選ぶと、その機能は動かない。
- 選択ファイルの各キーの細かい決まりは `deploy.md` §3。

#### 構成の例

全部を読まずに始めたいときの出発点。どれも `packs` に足していけるので、小さく始めて、要るものをあとから足す（§3.2）。

| 構成 | 向いている使い方 | `packs` | Paseo のプラグイン（使う場合） |
|---|---|---|---|
| 最小 | 1 つのハーネスで、設計からテストまでの作業フローと規約をそろえたい | `workflow`、`code-style`、`git-workflow`、`agent-guards` | `features-panel` |
| 複数のエージェント | Claude Code と Codex を併用する。同じリポジトリで複数のセッションを並べる。別のエージェントに第二意見や作業を頼む | 最小に加えて `code-review`、`peer`、`session-coordination` | 最小に加えて `plugin-settings` |
| Paseo | ADF の表示を Paseo で使う | 使うプラグインが取り込むパック（`features.md` §5.1 の「取り込むもの」） | `features-panel`、`question-assist`、`command-buttons`、`lr-status`、`mcp-status`、`provider-status`、`multi-root`、`workspace-bootstrap` から選ぶ |
| Unreal Engine | UE のプロジェクトやプラグインを開発・配布する | 最小に加えて `unreal-toolbox`、`session-coordination`。配布するなら `unreal-plugin-release` | `unreal-build` |

- パックどうしの関係は、どれも任意（`plugin.json` の `optionalPacks`）。片方だけでも動き、両方あると連携する。たとえば `code-review` は `peer` があると別のエージェントの第二意見を使え、無ければ反証役の役割で済ませる。`workflow` は `code-review`・`code-style`・`git-workflow`・`peer`・`unreal-toolbox` と連携する。
- Paseo のプラグインの多くは、パックが書くものを表示する。対応するパックを `packs` に入れないと、表示は出ても中身が来ない（上の注意と同じ）。たとえば `command-buttons` は同名のパック（エージェントに勧めの書式を守らせるルール）、`lr-status` は `lightweight-router`（判定の状態を書く）、`unreal-build` は `unreal-toolbox`（ビルドのスクリプト）が要る。`features-panel` の `.ai-work` の表示は、パックが無くても動く。
- Paseo の多くのプラグインと、Claude Code の画面に描くパックは、Claude のエージェントにしか効かない（`features.md` §5.1 の「対象」）。
- 次の 2 つは、何をするかを読んでから選ぶ。
  - `dotdir-autosync`: 設定したフォルダを、ターンの終わりに自動でコミットし、設定すれば push する。push 先が意図したプライベートなリポジトリであることを確かめる。秘密情報の検査は最後の守りで、無視ファイルの代わりにはならない。業務の機密を含みうるもの（メモリ、ログ）を同期するかも考える（パックの `README.md`）。
  - `peer`: 別のエージェントの CLI を起動し、作業依頼ではプロジェクトの中へ書き込ませる。頼む相手は利用者の設定で決まるので、機密を扱うプロジェクトでは、どの相手へ渡るかを先に確かめる（パックの `README.md`）。
- 入れたあとは、§2.3 で適用し、§2.4 を行い、§5.1 で確かめる。

### 2.3 適用する

```bash
python deploy/adf_deploy.py validate
python deploy/adf_deploy.py apply --dry-run
python deploy/adf_deploy.py apply
python deploy/adf_deploy.py status
```

1. `apply --dry-run` は、何が変わるかを 1 行ずつ出して終わる。何も書かない。

   | 行の先頭 | 意味 |
   |---|---|
   | `add` / `update` / `remove` | ツールが所有するファイルの追加・置き換え・削除 |
   | `set` / `unset` | 共有している設定ファイルのキー 1 つ |
   | `append` / `drop` | 設定ファイルのリストの項目 1 つ（Codex のフック、VS Code のキーバインド） |
   | `insert` / `rewrite` / `cut` | 指示ファイルの管理ブロック |
   | `register` / `unregister` | ハーネス、Paseo、VS Code への登録 |
   | `conflict` | 適用を止める理由。1 つでもあれば何も書かれない（§2.7） |
   | `warning` | 適用はされるが、知っておくべきこと（手で編集したものを書き直す、など） |
   | `note` | 生成のときに落としたもの、足りない資産など |

2. `conflict` が無いことを確かめてから `apply` を実行する。Paseo プラグインと VS Code 拡張を選んでいる場合は、書き込みの前に型チェックとパッケージが走り、1 つでも失敗すると `check(s) failed. Nothing was written.` と出て、何も書かずに終わる（`--dry-run` はこの検査をしない）。
3. `status` の最後の行が `up to date` なら、選択どおりに入っている。

終了コードは、成功が 0、検査の失敗か衝突で何も書かなかったときが 1、途中で動けなくなったときが 2。2 で終わったときは §4.4。

初回に時間がかかるところ:

- **Paseo プラグイン**: プラグインごとに依存を導入してから型チェックする。プラグインの数だけ `npm install` が走るので、数が多いと長くかかる。2 回目からは、`package.json` が変わらない限り導入済みの依存を使い回す。
- **VS Code 拡張**: 拡張ごとにパッケージしてから導入する。

### 2.4 適用のあとに人が行うこと

| 対象 | 行うこと |
|---|---|
| Claude Code、Codex | **新しいセッションを開く。** 適用の前から動いているセッションは、起動し直すまで前の構成のまま |
| Antigravity | `agy` でログインし、直接起動するか Paseo で Antigravity の新規エージェントを作る。たとえば `/workflow-status` で ADF の進捗確認を呼べる。フックの承認は要らない。動いているセッションは前の構成のままなので、新しいセッションを開く |
| Codex | フックを持つパックを入れたとき、Codex の画面で、フックの信頼を承認する。承認するまで、そのフックは動かない。ツールは承認を代行しない（`deploy.md` §6） |
| VS Code | 開いているウィンドウを再読み込みする。再読み込みするまで、前の拡張で動く |
| Paseo | 適用の中で、プラグインの読み込みと、状態が `running` であることの確認まで行われる。画面での表示は自分で確かめる（§5.1） |

そのあと、§5.1 の手順で動作を確かめる。

### 2.5 パックの設定を置く

パックの設定は `~/.adf/config/<pack>.json` に置く。デプロイのツールは、これらのファイルを読みも書きもしない。**変えたあとに `apply` は要らない。**

- 設定を持つパックと、キーの意味・既定値・いつ反映されるかは、各パックの `README.md` に書いてある。ファイルが無いときの動き（既定値で動く、何もしない、など）もそこにある。
- スキルが書く設定（例: `unreal-toolbox` の `setup-global-cache`、`workflow` の `set-delegation`）は、新しいセッションでそのスキルを呼んで作る。人が書く設定は、README の表を見て手で書く。
- 認証情報は設定と分けて `~/.adf/secrets/` に置かれる（例: `unreal-plugin-release` のサインインのトークン）。該当するスキルでサインインすると作られる。手では書かない。
- パックが動きながら書く状態は `~/.adf/state/<pack>/` に置かれる。
- `code-style` は、自分のコードスタイルの Profile を置かなくても使える。プロジェクトごとの `init` が、パックに同梱の Profile（`adf/*`。読み取り専用）を選択肢に出す。自分の Profile を使うときは `~/.adf/code-style/profiles/` に置く（別の場所は `~/.adf/config/code-style.json` の `profilesRoot`）。書式と、同梱の Profile を継承する書き方は、パックの `README.md`。

### 2.6 個人の知識を置く

どのハーネスのセッションにも持たせたい自分の決まりごとは、`~/.adf/knowledge/` に置く。ツールは読むだけで、書かない。

| ファイル | 書くもの |
|---|---|
| `~/.adf/knowledge/rules.md` | 常に守らせたいルール。毎回読まれるので、短く保つ。ある場面でだけ要るルールは、末尾の「場面のルール」の節に、どんな場面で読むかとファイル名の 1 行だけを書く |
| `~/.adf/knowledge/rules/<slug>.md` | 場面のルールの本文。`rules.md` の目次を見たセッションが、その場面で読む |
| `~/.adf/knowledge/lessons/index.md` | 教訓の索引。冒頭の 1 文に教訓のフォルダ（`~/.adf/knowledge/lessons/`）を書き、カテゴリごとに 1 行で、どんなときにそのカテゴリの目次を読むかを書く。Claude Code では毎回読まれるので短く保つ |
| `~/.adf/knowledge/lessons/<カテゴリ>/index.md` | カテゴリの目次。1 件 1 行で、どんなときに読むかと本文のファイル名（`<slug>.md`）を書く |
| `~/.adf/knowledge/lessons/<カテゴリ>/<slug>.md` | 教訓の本文。目次を見たセッションが、必要なときに読む |

1. ファイルを作る（どれも無くてよい。空のファイルは無いものとして扱われる）。
2. `apply --dry-run` で、指示ファイルに `KNOWLEDGE` ブロックが足されること（`insert ... block KNOWLEDGE`）を確かめ、`apply` する。
3. 新しいセッションから読まれる。

- 知識が出るのは、パックか単体スキルを導入するハーネスだけ。
- 目印の行（`<!-- BEGIN ADF ` / `<!-- END ADF ` で始まる行）を含むファイルと、UTF-8 として読めないファイルは受け付けない。`error:` の行に示されたファイルと行を直してやり直す。
- 変えたあとに `apply` が要るかどうかは §3.4。仕様は `deploy.md` §4.3.1。
- エージェントのメモリに溜まった知識をここへ移すには、`workflow` パックの `promote-memory` スキルが使える。

### 2.7 既存のファイルと衝突したとき

ツールは、自分が書いたと記録しているもの以外を上書きしない。行き先に別のものがあると `conflict` の行を出し、**何も書かずに**終了コード 1 で終わる。衝突を 1 つずつ片付け、`apply --dry-run` で消えたことを確かめてから `apply` する。

| `conflict` の行に出る文 | 起きていること | 進め方 |
|---|---|---|
| `exists with other content and was not written by this tool` | 書き込み先に、ツールが書いたのではない、内容の違うファイルがある | 中身を確かめ、要るなら別の場所へ移し、要らなければ消す。内容が同じファイルは衝突にならず、そのまま所有物として記録される |
| `a directory is in the way of a file the deploy would write` | ファイルを書く場所にフォルダがある | フォルダを移すか消す |
| `is set to ... and was not written by this tool` | 設定するキーに、別の値が入っている | ツールの値でよければ、そのキーを消してから適用する。自分の値を残すなら、そのキーを配るもの（VS Code の利用者のレイヤーなど）から外すか、配る側の値を変える |
| `cannot be read as JSON, so it is left untouched` | 設定ファイルが JSON として読めない（コメント付きの VS Code の設定を含む） | 構文を直す。コメント付きの VS Code の設定は、コメントを消すか、そのファイルへ配備する利用者のレイヤーのファイルを外す |
| `the block '...' exists and was not written by this tool` | 指示ファイルに、記録に無い同名の管理ブロックがある | ブロック（目印の 2 行と、その間）を消してから適用する（§6 の「指示ファイルを複数の PC で同期している場合」） |
| `the markers of the block '...' do not form one pair` | 管理ブロックの目印が 1 組になっていない | §4.5 |
| `already has plugin ... enabled; disable it before deploying a plugin of the same name` | 同じ名前のプラグインが、別のマーケットプレイスから有効になっている | 古い方を、そのハーネスの手順で無効にする。両方を有効にすると、明示的な呼び出しが黙って効かなくなる |
| `Codex would find skill ... twice; remove one of the two` | 同じ名前の単体スキルが、Codex の探す別の場所（`~/.agents/skills/`）にもある | どちらかを消すか、`skills` から外す |

所有と衝突の考え方は `deploy.md` §4.1。

## 3. 更新する

### 3.1 正本を更新して適用する

```bash
git pull
python deploy/adf_deploy.py validate
python deploy/adf_deploy.py apply --dry-run
python deploy/adf_deploy.py apply
python deploy/adf_deploy.py status
```

- `apply --dry-run` の行を読み、消えるもの（`remove`、`unset`、`drop`、`cut`、`unregister`）が意図どおりかを確かめる。正本からパックやプラグインが無くなった場合、選択ファイルに名前が残っていると `the selection names an unknown ...` と出て終了コード 1 で終わる。選択ファイルから消してやり直す。
- 適用のあとは、初回と同じく新しいセッションを開き、VS Code のウィンドウを再読み込みする（§2.4）。
- Codex のフックは、パックを更新しても再承認は要らない（コマンドがランチャー経由で、文字列が変わらないため）。フックが**増えた**ときは、増えた分の承認が要る。
- 正本を手元で直したとき（パックのスキルを書き換えた、など）も、`validate` からの同じ手順で反映する。`~/.adf/dist/` の下を直接直さない（次の `apply` で上書きされる）。

### 3.2 パックを足す・外す

`~/.adf/config/deploy.json` の `packs`（単体スキルは `skills`）に名前を足す、または消してから、`apply --dry-run` → `apply` → `status`。

- 足したパックに設定が要るなら、§2.5 の手順で置く。
- 外したパックは、生成物と登録が消える。残るものと注意は §4.2。

### 3.3 ハーネスや開発環境を足す・外す

どれも選択ファイルを書き換えてから、`apply --dry-run` → `apply` → `status`。

| したいこと | 選択ファイルの変更 | 注意 |
|---|---|---|
| ハーネスを足す | `harnesses` に足す | CLI が呼べること（§1）。Codex はフックの承認（§2.4） |
| ハーネスを外す | `harnesses` から消す | そのハーネスの生成物、登録、設定のキー、管理ブロックが消える。ハーネスを 1 つも選ばなくなると、ランチャーも消える |
| Paseo プラグインを足す・外す | `environments.paseo.plugins` を変える | 外すと、登録を消し、フォルダを依存ごと削除する |
| VS Code へ配備する | `environments.vscode.layer` にレイヤー名、`profile` にプロファイル名 | プロファイルは先に VS Code で作る。無ければ `VS Code has no profile named ...` と出て終了コード 2 で終わる |
| VS Code へ自分の設定・キーバインドも配備する | 選択ファイルは変えない。`~/.adf/config/vscode/<レイヤー名>/` に `settings.json`、`keybindings.json`、`extensions.json`（マーケットプレイスの拡張だけ）を置く | フォルダの名前は、このリポジトリのレイヤーと同じにする。`common` はどのレイヤーでも入る（`deploy.md` §4.6） |
| VS Code から外す | `layer` を空にする | このリポジトリの拡張が外れる。ツールが入れた設定とキーバインドは、プロファイルに残し、ツールの管理から外す。マーケットプレイスから入れた拡張は外さない（`deploy.md` §4.6） |
| 配備先のプロファイルを変える | `profile` を変える | 前のプロファイルから外し、新しいプロファイルへ入れる |

### 3.4 知識のファイルを変えたとき

| 変えたもの | Claude Code | Codex |
|---|---|---|
| `rules.md` の中身 | 適用は要らない。次のセッションから効く | **`apply` が要る**（本文そのものを指示ファイルへ写しているため）。`status` が、反映していない変更があることを示す |
| `lessons/index.md` の中身 | 適用は要らない。次のセッションから効く | 適用は要らない（指示ファイルには索引の場所を指す 1 行だけを書き、セッションが索引のファイルを読むため） |
| ファイルを初めて作った、消した、空にした | `apply` が要る（読み込む行を足し引きするため） | `apply` が要る |
| 教訓の本文（`lessons/<slug>.md`） | 適用は要らない | 適用は要らない |

Codex も使っているなら、`rules.md` を変えたら `apply` する、と覚えておけば足りる。Copilot CLI も Codex と同じ。

### 3.5 パックの設定を変えたとき

`~/.adf/config/<pack>.json` は、変えるだけでよい（`apply` は要らない）。いつ反映されるかはパックごとに違うので、パックの `README.md` を見る。

## 4. 復旧する

何かおかしいときは、まず次の 2 つで状態を見る。どちらも何も書かない。

```bash
python deploy/adf_deploy.py status
python deploy/adf_deploy.py apply --dry-run
```

### 4.1 直前の適用を戻す

```bash
python deploy/adf_deploy.py rollback --dry-run
python deploy/adf_deploy.py rollback
```

`rollback` は、直前に変更を行った `apply` / `uninstall` / `rollback` の前の状態へ戻す。先に `--dry-run` で、何が戻るかを確かめる。

- 残っているのは **1 世代だけ**。変更が 0 件だった `apply` は世代を置き換えないので、その前の、変更のあった適用が戻る対象になる。残っていなければ `Nothing was kept to roll back to.` と出る。
- `rollback` を 2 回続けると、1 回目を取り消して元へ戻る。
- 戻るのは、ツールが所有するもの（生成物、設定のキーと項目、管理ブロック、登録）だけ。**選択ファイル、正本、`~/.adf/config`、`knowledge`、`secrets`、パックの状態は戻らない。**
- ファイルは、直前の適用が変更する直前に持っていた内容へ戻る。所有するファイルを手で編集していて、適用がそれを上書きした（または消した）場合は、編集した内容が戻る。適用の前から欠けていたファイル（手で消していたもの）を適用が入れ直した場合は、また無くなる。
- 戻したあとの `status` は、変更が残っていると表示する（選択と正本は新しいままのため）。ここで `apply` すると、戻す前の状態へ進み直す。
- VS Code の拡張は、中身は戻るが、版の番号は戻らない（前より先の版で入れ直す）。マーケットプレイスから入れた拡張は外れない。

戻せないもの:

- **直前の適用が触らなかったファイルを、適用のあとで手で編集した場合。** 前の内容は残っていないので、`rollback` はそのファイルをいまの内容のまま残す。`--dry-run` に `note ... holds other content than was recorded and nothing else was kept, so it is left as it is` と出る。
- `--dry-run` に `note ... its earlier content was not kept, so it cannot be restored` と出たファイルは、前の内容が残っていない（適用のあとでファイルを消した、前の世代のフォルダ `~/.adf/state/deploy/previous/` の中身を消した、など）。`rollback` はそのファイルを戻せず、いまあれば消すので、導入したものが欠けた状態になる。この note が出たら `rollback` はやめ、次の方法を使う。

**2 世代以上前へ戻す、または確実に戻す方法**: 正本を戻したい版にして（`git switch --detach <版>` など）、`apply` する。選択ファイルも戻したい内容にしておく。こちらは世代の数に縛られない。

### 4.2 特定のパックだけ外す

`~/.adf/config/deploy.json` の `packs` からそのパックを消し、`apply --dry-run` → `apply` → `status`。

- 消えるもの: そのパックの生成物、ハーネスへの登録、設定のキー、フックの項目、そのパックだけが持っていたルール。
- 残るもの: `~/.adf/config/<pack>.json`、`~/.adf/state/<pack>/`、`~/.adf/secrets/` の該当ファイル、スキルがプロジェクトの中に作ったファイル（`.agents/<pack>/`。以前の版が作ったものは、旧い場所の `.claude/` の下にもある）。ツールはこれらを消さない。要らなければ手で消す。
- Codex のフックは、リスト内の位置でも識別される。フックを持つパックを外すと、後ろの項目の位置が動き、**残したフックの承認がやり直しになることがある**（計画に `warning ... may need approving again` と出る）。
- そのパックのスクリプトを呼ぶ Paseo プラグインや VS Code 拡張を残すと、その機能は動かなくなる（ランチャーが `no script ... in installed pack` と出す）。
- 「一時的に無効にする」操作は、ツールには無い。ハーネスの設定で手で無効にしても、選択ファイルに残っている限り、次の `apply` が警告を出して有効に戻す。無効にしたいパックは選択ファイルから外す。

### 4.3 衝突で止まったとき

衝突では何も書かれていないので、PC は止まる前の状態のまま。§2.7 の表で、出た文に対応する進め方を見る。更新のときに多いのは次の 2 つ。

- 指示ファイルや設定を複数の PC で同期していて、別の PC が書いた管理ブロックが届いた（§6）。
- 管理ブロックの目印を手で消した（§4.5）。

`warning` は衝突ではない。所有するものを手で変えていた場合に出て、適用はそのまま進む（§4.6）。

### 4.4 適用が途中で止まったとき

ハーネスのコマンドの失敗（`error: ... failed with exit code ...`）、コマンドが見つからない（`error: the '...' command was not found; set commands.... in the selection file`）、プロセスの強制終了などで、適用が書き込みの途中で終わることがある。このとき `status` は次の行を出す。

```text
A deploy did not finish. Run 'apply' to complete it or 'rollback' to go back.
```

**先へ進むか、戻るかを、ここで決める。**

| 選ぶ道 | 行うこと | 結果 |
|---|---|---|
| 先へ進む | 原因を直し（コマンドの場所を `commands` に書く、Paseo を起動する、など）、`apply` をやり直す | 残りが適用され、選択どおりの状態になる。止まった回が書いたものは所有物として扱われるので、衝突にはならない |
| 戻る | `rollback` | 止まった適用の前の状態へ戻る |

- 前の世代は、止まった回の前の状態のまま保たれる。`apply` でやり直したあとに `rollback` しても、止まった回の前の状態へ戻る。`rollback` で戻ったあとにもう一度 `rollback` しても、何も変わらない（止まった時点の状態へは戻らない）。
- 止まったのが `uninstall` なら、`apply` ではなく `uninstall` をやり直す。
- `check(s) failed. Nothing was written.`（Paseo の型チェック、VS Code のパッケージの失敗）と衝突は、途中で止まったのではない。何も書かれていないので、原因を直して `apply` すればよい。
- Paseo プラグインが読み込めなかったとき（`did not load: ...`）は、Paseo が返した理由が出る。直して `apply` すれば、残りから続く。

### 4.5 管理ブロックの目印を壊したとき

ツールが指示ファイル（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`）に書くブロックは、次の 2 行で挟まれている。名前は `RULES` と `KNOWLEDGE`。

```text
<!-- BEGIN ADF RULES -->
...
<!-- END ADF RULES -->
```

| 壊し方 | ツールの動き | 直し方 |
|---|---|---|
| 目印の片方を消した、片方が 2 つある、順序が逆 | 衝突（`do not form one pair`）。`apply` だけでなく `uninstall` と `rollback` も、何も書かずに止まる | 下の手順 |
| ブロックを目印ごと全部消した | 次の `apply` が、ファイルの末尾に足し直す | `apply` する |
| 目印はそのままで、中身を書き換えた | 警告を出して書き直す。ブロックを消す場面では、書き換えられたブロックをそのまま残す | 中身は直接書き換えない。パックのルールは正本を、知識は `~/.adf/knowledge/` を変える |
| 目印ごとファイルの別の位置へ移した | その位置で書き直す | 何もしなくてよい |

目印が 1 組になっていないときの手順:

1. 指示ファイルを開き、その名前の `BEGIN` の行と `END` の行を探す。
2. どちらかを選ぶ。
   - **位置を保ちたい**: 欠けた行を書き足し、`BEGIN` が 1 行、`END` が 1 行、この順になるようにする。行は上の形と一字一句同じにする。
   - **簡単に済ませたい**: 残っている目印の行と、ブロックの中身だった行を、すべて消す。自分の文章は消さない。
3. `apply --dry-run` で衝突が消えたことを確かめ、`apply` する。ブロックを消した場合は、ファイルの末尾に足し直される。

ブロックの外は、ツールは 1 文字も変えない。自分の指示は、ブロックの外に書く。

### 4.6 設定ファイルを手で直したとき

| 直したファイル | ツールの動き |
|---|---|
| 選択ファイル（`~/.adf/config/deploy.json`） | 次の `apply` がその内容に従う。JSON として読めないと `error: ... cannot be read as JSON` で終了コード 2、正本に無い名前を書くと `the selection names an unknown ...` で終了コード 1。どちらも何も書かない |
| パックの設定（`~/.adf/config/<pack>.json`） | ツールは関わらない。読めないファイルをどう扱うかはパックごとに違う（既定値で動くもの、機能を止めるもの）。パックの `README.md` を見る |
| ハーネスや VS Code の設定のうち、ツールが入れたキー | 選択に残っている間は、次の `apply` が警告を出して元の値へ戻す。選択から外したあとは、警告を出して手を付けない（変えた値が残るので、要らなければ手で消す）。VS Code の設定とキーバインドは、配備しなくなると、変えていなくても残る（`deploy.md` §4.6） |
| ツールが足したリストの項目（Codex のフック、VS Code のキーバインド） | 中身を変えると、ツールの項目ではなくなる。次の `apply` が、元の項目を末尾にもう 1 つ足す。変えた方は残るので、手で消す |
| 設定ファイルの、ツールが入れたもの以外 | 関わらない。ただし、ファイルが JSON として読めなくなると衝突になる（§2.7） |
| `~/.adf/dist/`、`~/.adf/bin/` の生成物、ハーネスの下に置いた役割や単体スキル | 次の `apply` が、警告を出して上書きする。直したい内容は正本に入れる |
| インストール記録（`~/.adf/state/deploy/`） | 手で直さない（§4.7） |

### 4.7 インストール記録を失った・読めないとき

インストール記録（`~/.adf/state/deploy/install-record.json`）は、ツールが何を所有しているかの唯一の根拠。読めないと、`status` / `apply` / `uninstall` / `rollback` は `error: ... the install record cannot be read` で終了コード 2 になる。**記録を作り直すコマンドは無い。** 次の順で対処する。

1. 退避してあるなら、`~/.adf/state/deploy/` を退避から戻す（§4.8）。
2. 退避が無いなら、読めない記録（と、あれば `install-record.pending.json`）を別の場所へ移す。記録が無いと、ツールは「何も所有していない」として動く。
3. 正本を、最後に適用したときの版にできるなら、そうする（衝突が少なくなる）。
4. `apply --dry-run` を実行する。内容が同じファイル、同じ値のキー、同じ内容のブロックは衝突にならず、`apply` で所有物として記録し直される。内容が違うものは `was not written by this tool` の衝突になるので、以前の適用が置いたものであることを確かめて消し、もう一度実行する。
5. `apply` → `status`。

- 記録を失う前に選択から外していたものなど、いまの選択に無い生成物は、所有物と見なされないので残る。手で消す。
- 記録を作り直した直後は `rollback` しない。前の世代が、いまの状態と対応していない。

### 4.8 利用者のデータを退避する・戻す

退避と復元のコマンドは無い。フォルダを手で複製する。

| フォルダ | 中身 | 退避 |
|---|---|---|
| `~/.adf/config/` | 選択ファイルと、パックの設定 | する |
| `~/.adf/knowledge/` | 個人のルールと教訓 | する |
| `~/.adf/assets/` | リポジトリに入れられない資産（置いていれば） | する |
| `~/.adf/secrets/` | 認証情報（平文のトークンを含む） | 認証情報として扱える場所にだけ置く。退避せず、戻したあとにサインインし直してもよい |
| `~/.adf/state/` | インストール記録と前の世代（`state/deploy/`）、パックの状態、表示側の状態、キャッシュ | 同じ PC へ戻すためなら、する。別の PC へは持っていかない |
| `~/.adf/dist/`、`~/.adf/bin/` | 生成物 | しない。`apply` が作り直す |

退避するとき:

```bash
mkdir -p D:/Backup/adf
cp -r ~/.adf/config ~/.adf/knowledge D:/Backup/adf/
```

- `assets`、`secrets`、`state` は、ある分だけ、置き場所を決めて同じように複製する。
- `state` を複製するあいだは、`apply` を走らせず、動いているセッションも閉じておく（書き込みの途中の状態を写さないため）。
- 退避先を、公開するリポジトリや共有フォルダにしない。`config/` にも PC のパスが入る。

同じ PC へ戻すとき:

1. 退避したフォルダを `~/.adf/` の下へ戻す。
2. `status` と `apply --dry-run` で、いまの PC とのずれを見る。
3. `apply` する。`dist/` と `bin/` が無くても、ここで作り直される。

新しい PC へ持っていくとき:

1. §2.1 のとおりリポジトリを取得する。
2. `config/`、`knowledge/`、`assets/` を `~/.adf/` の下へ置く。**`state/` は置かない**（インストール記録は、それを書いた PC の状態を表す）。
3. `config/deploy.json` を開き、`commands` のパスと VS Code のプロファイル名を、新しい PC に合わせる。パックの設定に絶対パスがあれば、それも直す。
4. `secrets/` は、複製するか、該当するスキルでサインインし直す。
5. §2.3 から続ける。

### 4.9 ADF を丸ごと外す

1. 残したいデータを退避する（§4.8）。
2. **選択ファイルを消す前に**、ツールが入れたものを外す（`commands` に書いた起動方法を、外すときにも使うため）。

   ```bash
   python deploy/adf_deploy.py uninstall --dry-run
   python deploy/adf_deploy.py uninstall
   ```

   生成物、設定のキーと項目（VS Code の設定とキーバインドを除く）、管理ブロック、ハーネス・Paseo・VS Code への登録が外れる。途中で止まったら、原因を直して `uninstall` をやり直す。
3. `uninstall` が残すものを、要らなければ手で片付ける。

   | 残るもの | 片付け方 |
   |---|---|
   | `~/.adf/`（`config`、`knowledge`、`assets`、`secrets`、`state`） | フォルダごと消す。消すと `rollback` で `uninstall` を取り消せなくなる |
   | マーケットプレイスから入れた VS Code の拡張 | 要らなければ VS Code で外す |
   | ツールが VS Code のプロファイルへ入れた設定とキーバインド | 利用者のものとして残る。要らなければ VS Code で消す |
   | 手で書き換えていたキーや管理ブロック（`uninstall` が `warning ... is left alone` と出したもの） | 該当するファイルを開いて消す |
   | 指示ファイルと設定ファイルそのもの | 利用者のものなので残る。ツールが入れた部分だけが消えている |
   | スキルがプロジェクトの中に作ったファイル（`.agents/<pack>/`。以前の版が作ったものは、旧い場所の `.claude/` の下にもある） | プロジェクトごとに判断する。`.agents/code-style/overrides/` のように、リポジトリで追跡しているものもある |
   | Paseo の `pluginsEnabled` | ツールは変えていない。要らなければ Paseo で切る |
   | リポジトリ | フォルダを消す |

4. 動いているセッションを閉じ、新しいセッションで、スキルが出なくなったことを確かめる。

外したあとで戻したくなったら、`~/.adf/` を消す前なら `apply`（選択ファイルのとおりに入れ直す）か `rollback`（`uninstall` の前へ戻す）、消したあとなら §2 からやり直す。

## 5. 確かめる

### 5.1 入れたあとの確認

1. **状態**: `python deploy/adf_deploy.py status` の最後の行が `up to date`。その上の行に、置き場所と、導入した数（ファイル、設定のキー、リストの項目、管理ブロック、登録）が出る。
2. **スキル**: 新しいセッションを開き、導入したパックのスキルが一覧に出て、呼べることを確かめる。名前は `<pack>:<skill>` の形で、Claude Code では `/workflow:status`、Codex では `$workflow:status` のように呼ぶ。
3. **ルールと知識**: 指示ファイル（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`）に、`RULES` と（知識を置いていれば）`KNOWLEDGE` のブロックがある。
4. **ランチャー**: スクリプトの所在を尋ねる。所在が出て終了コード 0 なら、ランチャーとパックのスクリプトが入っている（導入していないパックでは、何も出さず終了コード 1）。

   ```bash
   python "$HOME/.adf/bin/adf_launch.py" --locate session-coordination scripts/coord.py
   ```

   実行もできる。標準出力と終了コードは、呼ばれたスクリプトのもの。

   ```bash
   python "$HOME/.adf/bin/adf_launch.py" session-coordination scripts/coord.py --help
   ```

5. **Codex のフック**: Codex の画面で、フックの信頼を承認してある。Antigravity のフックは承認が要らない。
6. **Paseo**: `paseo plugin ls <id>` の状態が `running`。画面に、導入したプラグインの表示が出る。
7. **VS Code**: `code --list-extensions --show-versions`（既定以外のプロファイルなら `--profile "<プロファイル名>"` を付ける）に、導入した拡張が出る。ウィンドウを再読み込みして、拡張が動くことを確かめる。

### 5.2 開発者向けの検証

正本を変えたら、適用の前に次を通す。

```bash
python deploy/adf_deploy.py validate
python -m unittest discover -s tests/deploy
python -m unittest discover -s tests/repository
python -m unittest discover -s plugins/<pack>/tests
node --test plugins/<pack>/tests/<name>.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/<pack>/tests/<name>.test.ts
```

| コマンド | 確かめること |
|---|---|
| `validate` | 正本が規約（`conventions.md`）どおりか。エラーがあると、適用は何も書かずに止まる |
| `tests/deploy` | デプロイのツールの動き（計画、適用、ロールバック、Paseo、VS Code）。一時フォルダの上で走り、実環境に触れない |
| `tests/repository` | 正本全体が検証を通ることと、追跡対象のファイルに個人や PC を特定する情報が無いこと。自分の禁止語は `~/.adf/config/publication-denylist.txt` に 1 行 1 語で書く |
| パックのテスト | パックのスクリプトと `core/`。どれを使うかは `conventions.md` §7 と、パックの `README.md` |

- テストをまとめて走らせるときは `python tests/run_all.py`。リポジトリの外のものが要らないテストをすべて走らせ、外したテストを理由つきで出す（`conventions.md` §7.1）。GitHub Actions は、push と pull request のたびに `validate` とこのスクリプトを走らせる。
- 生成物の中身を見たいときは `python deploy/adf_deploy.py generate --output <リポジトリの外のフォルダ>`。適用はしない。
- 適用そのものを実環境に触れずに試したいときは、置き場所の環境変数をすべて一時フォルダへ向ける（`deploy.md` §2）。
- 通したら、`apply --dry-run` で実環境への差分を見てから `apply` する（§3.1）。

## 6. つまずきやすい点

- **適用の前から動いているセッションは、前の構成のまま。** 新しいスキルが出ない、直したはずの動きが変わらない、というときは、まずセッションを開き直す。VS Code はウィンドウを再読み込みする。
- **Codex のフックは、承認するまで動かない。** フックを持つパックを入れたあと、ガードや記録が働いていないように見えたら、Codex の画面で信頼の承認が済んでいるかを確かめる。フックの項目を手で並べ替えたり、途中のパックを外したりすると、後ろの項目の承認がやり直しになる。
- **Antigravity のフックは、失敗しても何も言わない。** Antigravity は、フックが失敗すると記録だけ残して先へ進み、画面にエラーを出さない。ガードが働いていないように見えたら、新しいセッションで試し、`~/.gemini/config/hooks.json` に ADF のグループ（`adf-` で始まる名前）があるかを確かめる。
- **指示ファイルを複数の PC で同期している場合**（設定ディレクトリを Git などで同期している場合）: 管理ブロックは、ADF をまだ適用していない PC にも届く。その PC で `apply` すると、ブロックの中身がこれから書くものと同じなら、そのまま所有物として記録される。違えば `was not written by this tool` の衝突になる。Claude Code のブロックは読み込む行だけなので、置き場所が既定なら PC によらず同じになる。Codex のブロックは本文そのものなので、正本の版や知識の内容が PC ごとに違うと食い違う。衝突したら、その PC でブロックを消してから `apply` する（§2.7）。ADF を入れていない PC では、Claude Code の読み込む行は相手のファイルが無く、何も読まれない。
- **同じ名前のプラグインやスキルを、別の経路でも入れている場合**: 衝突として止まる。両方を有効にすると、ハーネスはエラーにせず両方を一覧に出し、明示的な呼び出しが黙って効かなくなるため。古い方を先に無効にする。
- **検索パス上のコマンドがラッパーになっている場合**: ツールがプラグイン操作のたびにラッパーの処理を走らせてしまう。選択ファイルの `commands` に実体を書く（`deploy.md` §3）。パックが外部のコマンドを起動する場合の指定は、パックの設定に別にある（パックの `README.md`）。
- **`python` でも `python3` でも Python 3.12 以降が起動しない場合**: フックなどがランチャーを起動できないので、`apply` は何も書かずに止まる（`neither 'python' nor 'python3' on PATH starts Python 3.12 or later`）。Python を入れてからやり直す。
- **Python を入れ替えて、起動する名前が変わった場合**（`python3` しか無かった PC に `python` を足したなど）: 書き込んだコマンドは前の名前のまま。もう一度 `apply` すると、新しい名前で書き直す。
- **Paseo が止まっている、またはプラグインが無効の場合**: Paseo プラグインを読み込む適用は、何も書かずに止まる（`the Paseo daemon is not running` / `plugins are turned off on the Paseo daemon`）。Paseo を起動し、プラグインを有効にしてからやり直す。
- **VS Code の設定がコメント付きの場合**: 利用者のレイヤーで設定かキーバインドを配備するとき、配備先の `settings.json` や `keybindings.json` にコメントがあると、JSON として読めず衝突になる。配備しないファイルは読まない。
- **Codex の指示が大きすぎると、セッションのたびに警告が出る。** Codex（v0.174.0 で確かめた）は `~/.codex/AGENTS.md` を全文読み、切り捨てない。ただし、それとプロジェクトの `AGENTS.md` を合わせた大きさが `~/.codex/config.toml` の `project_doc_max_bytes`（既定で 32 KiB）を超えると、起動のたびに警告を出す。プロジェクトの `AGENTS.md` は、それとは別に、それ自体で 32 KiB まで読まれる（超えた分は読まれない）。適用は、自分で書いた分も含めた `~/.codex/AGENTS.md` 全体を測り、上限を超えれば超えた量を、残りが上限の 4 分の 1 を切ればあと何バイトかを `note` で知らせる。減らすには、`knowledge/rules.md` を短くして教訓の本文へ移すか、`AGENTS.md` の管理ブロックの外の自分の分を見直す（`deploy.md` §4.3）。
- **Windows で `.sh` のスクリプトが動かない場合**: ランチャーは `git` コマンドの隣にある Git 付属のシェルを使う。別のシェルを使うときは、環境変数 `ADF_BASH` に指定する（`deploy.md` §5）。
- **POSIX では、生成物に実行権限が付かない。** スクリプトの起動は、ランチャー経由でも、スクリプトが隣のスクリプトを呼ぶときも、インタープリタを明示する規約なので（`conventions.md` §2.3）、影響しない。生成物を自分で `./x.sh` のように直接実行すると、権限が無いので失敗する。
- **`~/.adf/dist/` の下を直接直しても、残らない。** 次の `apply` で上書きされる。直すのは正本。
- **`rollback` で戻れるのは 1 世代だけ。** それより前へ戻したいときは、正本を戻したい版にして `apply` する（§4.1）。
