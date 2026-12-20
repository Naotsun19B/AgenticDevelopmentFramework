# セットアップ・更新・復旧

ADF をこの PC に導入する、新しいバージョンへ更新する、問題が起きたときに復旧する、という 3 つの作業を順を追ってまとめた手順書です。デプロイの詳細な仕様（何がどこに配置され、どの範囲を管理するか）は [deploy.md](deploy.md) に記載しているため、ここでは繰り返さず該当する節を示します。

- 特に断りがない限り、コマンドはリポジトリのルートディレクトリで実行してください。
- `~/.adf` はユーザーデータ領域を指します。環境変数 `ADF_HOME` で変更している場合は、その場所に読み替えてください（その他の配置先は [deploy.md §2](deploy.md#2-置き場所) を参照）。
- デプロイツールには複数の実行を排他制御する仕組みがありません。`apply` / `uninstall` / `rollback` を同時に 2 つ以上実行しないでください。

## workflow の書き込み権限

新規の workflow 文書は `.agents/workflow/` に配置されます。旧プロジェクトの `.ai-work/` は移行せずにそのまま利用できます。移行を行う前に、同じハーネスの通常セッションから対象フォルダで文書の作成・更新ができることを確認してください。別管理の文書を使用している場合は、リンク先にも書き込み権限が必要です。

Codex の workspace では `.agents/` が保護されています。デプロイツールは、ユーザー設定の既定プロファイルに明示的な許可が見当たらない場合に通知を出します。管理者設定・継承・起動時の上書きはこの検査の対象外であり、ツールが自動で権限を広げることはありません。

利用者が許可する場合に限り、[権限プロファイル](https://developers.openai.com/codex/permissions) で workflow 配下のみ書き込みを許可してください。以下は既存のプロファイルがない場合の `~/.codex/config.toml` の例です。既存設定がある場合は使用中のプロファイルに対象パスの行だけを追加し、次のセッションで実効権限を確認してください。

```toml
default_permissions = "workflow"

[permissions.workflow]
extends = ":workspace"

[permissions.workflow.filesystem.":workspace_roots"]
".agents/workflow" = "write"
```

親ディレクトリの保護によってフォルダ作成が拒否される場合は、利用者側であらかじめ空のフォルダを作成してください。ただし、旧ルートが存在するプロジェクトでは先に新ルートを作成せず、移行操作に限って必要な権限を許可してください。両方のルートが存在すると競合として扱われます。

## 1. 前提

| 必要なもの | 用途 | 条件 |
|---|---|---|
| Python | デプロイツール、ランチャー、パックのスクリプト | 3.12 以降（標準ライブラリのみで動作します）。コマンド名は `python` と `python3` のどちらでも構いません。`apply` が `python` → `python3` の順に実際に起動を試し、動作した方をフックなどに書き込みます（[deploy.md §5.2](deploy.md#52-python-を起動するコマンド)） |
| Git | リポジトリの取得と更新。Windows ではパックのシェルスクリプト（`.sh`）を Git 付属のシェルで実行します | — |
| Node.js（`node`、`npm`、`npx`） | `node` はパックの `.js` / `.ts` スクリプト実行、`npm` は Paseo プラグインの依存導入と型チェック、`npx` は VS Code 拡張のパッケージ化に使用します | パックのテスト（`node --test` に `.ts` を直接渡す形式）を実行するには、TypeScript を直接実行できるバージョンが必要です |
| ハーネスの CLI（`claude`、`codex`） | マーケットプレイスの登録とプラグインの導入 | 導入対象に選ぶハーネスの分だけ必要です |
| Paseo（使用する場合） | Paseo プラグインの読み込み | デーモンが起動しており、プラグインが有効（`pluginsEnabled`）になっていること。デプロイツールはこの設定を変更しません |
| VS Code（使用する場合） | 拡張機能の導入（設定とキーバインドは利用者が独自レイヤーを配置した場合のみ。[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)） | 1.70 以降（拡張機能が要求するバージョン）。`code` コマンドが呼び出せること。配備先のプロファイルは事前に VS Code で作成しておきます |

- Paseo プラグインの依存導入（`npm install`）と VS Code 拡張のパッケージ化（`npx` による `@vscode/vsce` の取得）にはネットワーク接続が必要です。
- 上記のコマンドが検索パス（`PATH`）にない場合や、検索パス上のコマンドがラッパーになっている場合は、選択ファイルの `commands` に実体のパスを記述してください（§2.2）。
- バージョンの下限は正本から読み取れるもののみ記載しています。Node.js、ハーネスの CLI、Paseo には固定の下限がありません。

## 2. 初めて入れる

### 2.1 リポジトリを取得する

```bash
git clone <ADF リポジトリの URL>
cd AgenticDevelopmentFramework
python deploy/adf_deploy.py validate
```

- リポジトリを置く場所は自由です。導入されたものはリポジトリ本体ではなく、適用時に作成された複製（`~/.adf/dist/`、`~/.adf/bin/` など）から動作します。リポジトリが必要になるのは、次に適用するときだけです。
- `validate` は正本の検査のみを行い、ファイルを一切書き込みません。最終行に `Valid: ...` と表示されれば次へ進んでください。

### 2.2 導入対象を選ぶ

導入対象は `~/.adf/config/deploy.json`（選択ファイル）に記述します。まず初期値を書き出し、不要なものを削って使うのが簡単です。

```bash
python deploy/adf_deploy.py init
```

`init` は、設定ディレクトリが存在するハーネス、すべてのパックと単体スキル、および Paseo のホームが存在する場合はすべての Paseo プラグインを書き出します（VS Code は含めません）。すでに選択ファイルが存在する場合は何もしません。

- ハーネスを一度も起動していない PC では設定ディレクトリが存在しないため、`harnesses` が空になります。ハーネスを一度起動してから `init` を実行するか、手動で追記してください。
- 初期値は「すべて導入」になっているため、使わないパックは削除してください。後から追加するのは簡単です（§3.2）。

手動で記述する場合の最小例です（記載しないキーは「何も選ばない」扱いになります）。

```json
{
  "harnesses": ["claude"],
  "packs": ["workflow", "code-review"],
  "skills": ["systematic-debugging"]
}
```

| キー | 記述する内容 | 名前の参照元 |
|---|---|---|
| `harnesses` | 導入先のハーネス（`claude`、`codex` など） | — |
| `packs` | 導入するパック | `plugins/`、`harnesses/<harness>/packs/`、`environments/<environment>/packs/` のフォルダ名。ハーネス固有のパックはそのハーネスにのみ導入されます |
| `skills` | 導入する単体スキル | `skills/` のフォルダ名 |
| `environments.paseo.plugins` | 導入する Paseo プラグインの ID | `environments/paseo/plugins/` のフォルダ名 |
| `environments.vscode.layer` | VS Code に配備するプロファイルのレイヤー。レイヤーが指定するのは導入する拡張機能のみで、設定とキーバインドは配布されません。自分の設定やキーバインドも配備したい場合は、同じ名前のフォルダを `~/.adf/config/vscode/` に配置します（[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)）。空の場合は VS Code に対して何もしません | `environments/vscode/profiles/` のフォルダ名（`common` が土台となり、他のレイヤーはその上に重なります） |
| `environments.vscode.profile` | 配備先の VS Code プロファイルの表示名。空の場合は既定のプロファイルが対象になります | VS Code で作成したプロファイル名 |
| `commands` | ツールが呼び出すコマンドの起動方法（`claude`、`codex`、`paseo`、`npm`、`code`、`vsce`）。文字列のリストで記述します | 省略時は検索パス（`PATH`）から探します |

### プリセットで導入対象を管理する

現在の選択を名前付きで保存できます。実行コマンドと VS Code のプロファイル名は PC ごとの `deploy.json` に残ります。プリセットの保存先は `~/.adf/presets/` です。`ADF_HOME` を設定したときはその直下の `presets/` を使います。

```bash
python deploy/adf_deploy.py preset save shared
python deploy/adf_deploy.py preset save personal --extends shared --disable session-coordination.claude-messaging --disable peer-message-view.claude
python deploy/adf_deploy.py preset list
python deploy/adf_deploy.py preset show personal
python deploy/adf_deploy.py apply --preset personal --dry-run
python deploy/adf_deploy.py apply --preset personal
```

- `preset save` は新規作成専用です。`--edit` でターミナルに選択欄を表示し、番号を空白区切りで入力して切り替えます。Enter で項目を確定し、`q` で保存を中止します。
- `--from shared` は独立したコピー、`--extends shared` は親を参照するプリセットを作ります。後者は差分のみ保存します。リストは全体を置き換え、オブジェクトはキーごとに上書きします。共有時は親の JSON も一緒に渡します。
- `--enable` と `--disable` は機能ごとに繰り返せます。プリセットに含まれない新しいパックや機能は、更新時に自動で有効になりません。親の変更は継承されます。
- `apply --preset` が成功すると `deploy.json` の `preset` が更新され、次回の `apply` と `status` が同じ選択を使います。`--dry-run` と `status --preset` では保存しません。既存の管理対象を選択から外すと削除の対象になるため、適用前に差分を確認してください。
- `preset` 指定中は、導入対象をプリセット側で管理します。`harnessPacks` では `"codex": ["workflow"]` のようにハーネス別に `packs` の一部だけを選べます。未指定のハーネスは選択した全パックのうち対応するものを使います。

上の例で作る `personal.json` は、親で Claude 用機能が有効な場合、次の内容になります。

```json
{
  "version": 1,
  "extends": "shared",
  "features": {
    "session-coordination.claude-messaging": false,
    "peer-message-view.claude": false
  }
}
```

この設定は Claude 用の送信権限と通知の受信拡張、Claude の送信行の変換を外します。Antigravity の表示と共有リースは独立して選べます。Claude Code 本体のツールを禁止する場合は、その PC の `~/.claude/settings.json` の `permissions.deny` に `SendMessage` を追加します。ADF はこの拒否設定を変更しません。

### プリセットを使わずに選ぶ

Paseo と VS Code まで含めて選択する例は次のとおりです。

```json
{
  "harnesses": ["claude", "codex"],
  "packs": ["workflow", "code-review", "unreal-toolbox"],
  "skills": ["systematic-debugging"],
  "commands": {
    "codex": ["node", "<codex の実体へのパス>"]
  },
  "environments": {
    "paseo": { "plugins": ["features-panel", "unreal-tasks"] },
    "vscode": { "layer": "ue", "profile": "UE Agent" }
  }
}
```

- 各パックの役割は、パック内の `README.md`（`plugins/<pack>/README.md` など）や `plugin.json` の `description` に記載されています。
- Paseo プラグインや VS Code 拡張は、パックのスクリプトをランチャー経由で呼び出すことがあります。ランチャーとそのスクリプトが導入されるのは、ハーネスを 1 つ以上選び、該当パックを `packs` に含めた場合のみです。表示側だけを選択しても機能しません。
- 選択ファイルの各キーの詳細な仕様は [deploy.md §3](deploy.md#3-導入対象の選択) を参照してください。

#### 構成の例

すべてを把握する前に使い始めたい場合の出発点です。どの構成も後から `packs` に追加できるため、小さく始めて必要に応じて拡張できます（§3.2）。

| 構成 | 向いている用途 | `packs` | Paseo プラグイン（使用する場合） |
|---|---|---|---|
| 最小 | 1 つのハーネスで、設計からテストまでの作業フローと規約を揃えたい | `workflow`、`code-style`、`git-workflow`、`agent-guards` | `features-panel` |
| 複数のエージェント | Claude Code と Codex を併用し、同一リポジトリで複数セッションを並列運用したり、別エージェントに第二意見や作業を依頼したい | 最小に加えて `code-review`、`peer`、`session-coordination` | 最小に加えて `plugin-settings` |
| Paseo | ADF の各種パネルや表示機能を Paseo で使いたい | 使用するプラグインが取り込むパック（[features.md §5.1](features.md#51-paseo-プラグインenvironmentspaseoplugins) の「取り込むもの」） | `features-panel`、`question-assist`、`command-buttons`、`lr-status`、`mcp-status`、`provider-status`、`multi-root`、`workspace-bootstrap` から選択 |
| Unreal Engine | UE のプロジェクトやプラグインを開発・配布したい | 最小に加えて `unreal-toolbox`、`session-coordination`（配布も行うなら `unreal-plugin-release`） | `unreal-tasks` |

- パック同士の依存関係はすべて任意です（`plugin.json` の `optionalPacks`）。片方だけでも動作し、両方導入すると連携します。たとえば `code-review` は `peer` があれば別エージェントの第二意見を利用でき、なければ反証役のサブエージェントで完結します。`workflow` は `code-review`・`code-style`・`git-workflow`・`peer`・`unreal-toolbox` と連携します。
- Paseo プラグインの多くは、パックが書き出したデータを表示します。対応するパックを `packs` に入れないと、表示は出ても中身が反映されません（前述の注意と同様）。たとえば `command-buttons` は同名のパック（推奨コマンド書式を守るルール）、`lr-status` は `lightweight-router`（判定状態の記録）、`unreal-tasks` は `unreal-toolbox`（ビルドスクリプト）が必要です。なお、`features-panel` の `.ai-work` 表示はパックなしでも動作します。
- Paseo プラグインの多くと Claude Code の画面に描画するパックは、Claude のエージェントのみに対応しています（[features.md §5.1](features.md#51-paseo-プラグインenvironmentspaseoplugins) の「対象」を参照）。
- 次の 2 つのパックは、挙動を確認してから導入してください。
  - `dotdir-autosync`: 設定したフォルダをターン終了時に自動コミットし、設定によっては push まで行います。push 先が意図したプライベートリポジトリであることを確認してください。秘密情報の検査は最後の安全策であり、`.gitignore` 等の代替にはなりません。業務機密を含みうるファイル（メモリやログなど）を同期対象に含めるかも検討してください（詳細はパックの `README.md`）。
  - `peer`: 別エージェントの CLI を起動し、作業依頼ではプロジェクト内へ直接書き込みを行います。依頼先は利用者の設定で決まるため、機密を扱うプロジェクトではどの相手に情報が渡るかを事前に確認してください（詳細はパックの `README.md`）。
- 選択を終えたら、§2.3 で適用し、§2.4 の手順を行ったうえで §5.1 で動作を確認してください。

### 2.3 適用する

```bash
python deploy/adf_deploy.py validate
python deploy/adf_deploy.py apply --dry-run
python deploy/adf_deploy.py apply
python deploy/adf_deploy.py status
```

1. `apply --dry-run` は、どのような変更が行われるかを 1 行ずつ表示して終了します。ファイルへの書き込みは一切行いません。

   | 行の先頭 | 意味 |
   |---|---|
   | `add` / `update` / `remove` | ツールが管理するファイルの追加・更新・削除 |
   | `set` / `unset` | 共有設定ファイルのキー 1 件の追加・削除 |
   | `append` / `drop` | 設定ファイルのリスト項目 1 件の追加・削除（Codex のフック、VS Code のキーバインドなど） |
   | `insert` / `rewrite` / `cut` | 指示ファイルの管理ブロックの挿入・書き換え・削除 |
   | `register` / `unregister` | ハーネス、Paseo、VS Code への登録・解除 |
   | `conflict` | 適用を中断する衝突。1 件でもあれば何も書き込まれません（§2.7） |
   | `warning` | 適用は続行されますが、把握しておくべき事項（手動編集したファイルの上書きなど） |
   | `note` | 生成時に省略した項目や不足している資産などの補足情報 |

2. `conflict` がないことを確認してから `apply` を実行してください。Paseo プラグインや VS Code 拡張を選択している場合は、書き込み前に型チェックとパッケージ化が実行されます。1 件でも失敗すると `check(s) failed. Nothing was written.` と表示され、何も書き込まずに終了します（`--dry-run` ではこの検査は実行されません）。
3. `status` の最終行が `up to date` であれば、選択ファイルどおりに導入されています。

終了コードは、成功が `0`、検査エラーや衝突により何も書き込まなかった場合が `1`、処理の途中で続行できなくなった場合が `2` です。終了コード `2` で停止した場合は §4.4 を参照してください。

初回に時間がかかりやすい処理は次のとおりです。

- **Paseo プラグイン**: プラグインごとに依存パッケージを導入してから型チェックを行います。プラグインの数だけ `npm install` が走るため、数が多いと時間がかかります。2 回目以降は `package.json` が変わらない限り導入済みの依存を再利用します。
- **VS Code 拡張**: 拡張ごとにパッケージ化してから導入します。

### 2.4 適用のあとに人が行うこと

| 対象 | 行うこと |
|---|---|
| Claude Code、Codex | **新しいセッションを開いてください。** 適用前から動いているセッションは、起動し直すまで以前の構成のままです |
| Antigravity | `agy` でログインし、直接起動するか Paseo で Antigravity の新規エージェントを作成してください。たとえば `/workflow-status` で ADF の進捗確認を呼び出せます。フックの承認は不要です。実行中のセッションは以前の構成のままなので、新しいセッションを開いてください |
| Codex | フックを含むパックを導入した場合、Codex の画面でフックの信頼を承認してください。承認するまでフックは動作しません。ツールが承認を代行することはありません（[deploy.md §6](deploy.md#6-codex-のフックについて)） |
| VS Code | 開いているウィンドウを再読み込みしてください。再読み込みするまで以前の拡張機能で動作します |
| Paseo | 適用処理の中で、プラグインの読み込みと状態が `running` であることの確認まで自動で行われます。画面上の表示は自身で確認してください（§5.1） |

完了後、§5.1 の手順で動作を確認してください。

### 2.5 パックの設定を置く

パック固有の設定は `~/.adf/config/<pack>.json` に配置します。デプロイツールはこれらのファイルを読み書きしません。**設定を変更したあとに `apply` を再実行する必要はありません。**

- 設定を持つパックや、各キーの意味・既定値・反映タイミングは、各パックの `README.md` に記載されています。設定ファイルが存在しない場合の挙動（既定値で動く、何もしないなど）もそちらを参照してください。
- スキルから作成する設定（例: `unreal-toolbox` の `setup-global-cache`、`workflow` の `set-delegation`）は、新しいセッションで該当スキルを呼び出して作成します。手動で記述する設定は、各 `README.md` の表に従って作成してください。
- 認証情報は設定ファイルと分けて `~/.adf/secrets/` に保存されます（例: `unreal-plugin-release` のサインイントークン）。該当スキルでサインインすると自動生成されるため、手動で記述しないでください。
- パックが動作中に保存する状態ファイルは `~/.adf/state/<pack>/` に配置されます。
- `code-style` は独自の Profile を用意しなくても利用できます。プロジェクトごとの `init` を実行すると、パック同梱の Profile（`adf/*`、読み取り専用）が選択肢に表示されます。独自の Profile を使う場合は `~/.adf/code-style/profiles/` に配置してください（別の場所にする場合は `~/.adf/config/code-style.json` の `profilesRoot` で指定します）。書式や同梱 Profile の継承方法は `code-style` パックの `README.md` を参照してください。

### 2.6 個人の知識を置く

ハーネスを問わずどのセッションにも共有したい個人ルールや教訓は、`~/.adf/knowledge/` に配置します。デプロイツールはこれらを読み取るだけで、書き換えは行いません。

| ファイル | 記述する内容 |
|---|---|
| `~/.adf/knowledge/rules.md` | 常に守らせたいルール。毎回読み込まれるため短く保ちます。特定の場面だけで必要なルールは、末尾の「場面のルール」節に「どんな場面で読むか」とファイル名を 1 行で記載します |
| `~/.adf/knowledge/rules/<slug>.md` | 場面のルールの本文。`rules.md` の目次を見たセッションが、該当する場面で読み込みます |
| `~/.adf/knowledge/lessons/index.md` | 教訓の索引。冒頭の 1 文に教訓フォルダ（`~/.adf/knowledge/lessons/`）を記載し、カテゴリごとに 1 行で「どんなときにそのカテゴリの目次を読むか」を書きます。Claude Code では毎回読み込まれるため短く保ちます |
| `~/.adf/knowledge/lessons/<カテゴリ>/index.md` | カテゴリの目次。1 件 1 行で「どんなときに読むか」と本文のファイル名（`<slug>.md`）を書きます |
| `~/.adf/knowledge/lessons/<カテゴリ>/<slug>.md` | 教訓の本文。目次を見たセッションが、必要なときに読み込みます |

1. 必要なファイルを作成します（どれも任意です。空ファイルは存在しないものとして扱われます）。
2. `apply --dry-run` で指示ファイルに `KNOWLEDGE` ブロックが追加されること（`insert ... block KNOWLEDGE`）を確認し、`apply` を実行します。
3. 新しいセッションから読み込まれます。

- 個人の知識が出力されるのは、パックまたは単体スキルを導入するハーネスのみです。
- 管理ブロックのマーカー（`<!-- BEGIN ADF ` / `<!-- END ADF ` で始まる行）を含むファイルや、UTF-8 として読み込めないファイルは受け付けません。`error:` に示されたファイルと行を修正してやり直してください。
- ファイル変更後に `apply` が必要かどうかは §3.4 を、仕様の詳細は [deploy.md §4.3.1](deploy.md#431-利用者の知識knowledge-ブロック) を参照してください。
- エージェントのメモリ機能に蓄積された知識をここへ移すには、`workflow` パックの `promote-memory` スキルを利用できます。

### 2.7 既存のファイルと衝突したとき

デプロイツールは、自身が書き込んだと記録しているファイル以外を上書きしません。出力先に別のファイルなどが存在する場合は `conflict` を表示し、**何も書き込まずに**終了コード `1` で終了します。衝突を 1 つずつ解消し、`apply --dry-run` で衝突が消えたことを確認してから `apply` を実行してください。

| `conflict` の行に表示されるメッセージ | 起きていること | 対処方法 |
|---|---|---|
| `exists with other content and was not written by this tool` | 書き込み先に、ツール管理外で内容が異なるファイルが存在する | 内容を確認し、必要なら退避、不要なら削除します。内容が完全に一致する場合は衝突にならず、そのまま管理対象として記録されます |
| `a directory is in the way of a file the deploy would write` | ファイルを書き込む場所に同名のフォルダが存在する | フォルダを移動または削除します |
| `is set to ... and was not written by this tool` | 設定予定のキーに別の値が入っている | ツールの値で問題なければキーを削除してから適用します。自分の値を残す場合は、配布元（VS Code の利用者レイヤーなど）からそのキーを外すか値を変更します |
| `cannot be read as JSON, so it is left untouched` | 設定ファイルが JSON として読み込めない（コメント付きの VS Code 設定を含む） | 構文エラーを修正します。コメント付きの VS Code 設定は、コメントを削除するか、そのファイルへ配備する利用者レイヤーのファイルを外します |
| `the block '...' exists and was not written by this tool` | 指示ファイルに、記録にない同名の管理ブロックが存在する | ブロック（開始・終了の 2 行とその中身）を削除してから適用します（§6 の「指示ファイルを複数の PC で同期している場合」も参照） |
| `the markers of the block '...' do not form one pair` | 管理ブロックの開始・終了マーカーが 1 組になっていない | §4.5 の手順で修復します |
| `already has plugin ... enabled; disable it before deploying a plugin of the same name` | 同名のプラグインが別のマーケットプレイスから有効になっている | 古い方をそのハーネスの手順で無効化します。両方有効なままだと、明示的な呼び出しが黙って効かなくなります |
| `Codex would find skill ... twice; remove one of the two` | 同名の単体スキルが Codex の探索先（`~/.agents/skills/`）にも存在する | どちらかを削除するか、`skills` から外します |

所有権と衝突の考え方は [deploy.md §4.1](deploy.md#41-所有と衝突) を参照してください。

## 3. 更新する

### 3.1 正本を更新して適用する

```bash
git pull
python deploy/adf_deploy.py validate
python deploy/adf_deploy.py apply --dry-run
python deploy/adf_deploy.py apply
python deploy/adf_deploy.py status
```

- `apply --dry-run` の出力を確認し、削除される項目（`remove`、`unset`、`drop`、`cut`、`unregister`）が意図どおりかチェックしてください。正本から削除されたパックやプラグイン名が選択ファイルに残っていると、`the selection names an unknown ...` と表示されて終了コード `1` で終了します。選択ファイルから該当名を削除して再実行してください。
- 適用後は初回と同様に、新しいセッションを開き、VS Code のウィンドウを再読み込みしてください（§2.4）。
- Codex のフックは、パックを更新しても再承認は不要です（コマンドがランチャー経由のため文字列が変わらないため）。ただしフックが**増えた**場合は、増えた分の承認が必要です。
- 手元で正本を修正したとき（パックのスキルを書き換えた場合など）も、`validate` から同じ手順で反映してください。`~/.adf/dist/` 配下を直接編集しても、次回の `apply` で上書きされます。

### 3.2 パックを足す・外す

`~/.adf/config/deploy.json` の `packs`（単体スキルの場合は `skills`）に名前を追加または削除したあと、`apply --dry-run` → `apply` → `status` の順に実行します。

- 追加したパックに設定が必要な場合は、§2.5 の手順で設定ファイルを配置してください。
- 外したパックの生成物と登録は削除されます。残るファイルや注意点は §4.2 を参照してください。

### 3.3 ハーネスや開発環境を足す・外す

いずれも選択ファイルを編集してから、`apply --dry-run` → `apply` → `status` の順に実行します。

| やりたいこと | 選択ファイルの変更内容 | 注意点 |
|---|---|---|
| ハーネスを追加する | `harnesses` に追加 | CLI が呼び出せること（§1）。Codex の場合はフックの承認が必要です（§2.4） |
| ハーネスを外す | `harnesses` から削除 | そのハーネスの生成物・登録・設定キー・管理ブロックが削除されます。ハーネスを 1 つも選択しなくなるとランチャーも削除されます |
| Paseo プラグインを追加・削除する | `environments.paseo.plugins` を変更 | 外すと登録が解除され、フォルダが依存パッケージごと削除されます |
| VS Code へ配備する | `environments.vscode.layer` にレイヤー名、`profile` にプロファイル名を設定 | プロファイルは事前に VS Code で作成してください。存在しないと `VS Code has no profile named ...` と表示されて終了コード `2` で終了します |
| VS Code へ自分の設定・キーバインドも配備する | 選択ファイルは変更せず、`~/.adf/config/vscode/<レイヤー名>/` に `settings.json`、`keybindings.json`、`extensions.json`（マーケットプレイス拡張のみ）を配置 | フォルダ名はリポジトリのレイヤー名と同じにします。`common` はどのレイヤーを選んでも適用されます（[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)） |
| VS Code から外す | `layer` を空にする | このリポジトリの拡張機能がアンインストールされます。ツールが書き込んだ設定とキーバインドはプロファイルに残したまま管理対象から外されます。マーケットプレイスから導入した拡張機能は削除されません（[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)） |
| 配備先のプロファイルを変更する | `profile` を変更 | 以前のプロファイルから外され、新しいプロファイルへ導入されます |

### 3.4 知識のファイルを変えたとき

| 変更したファイル | Claude Code | Codex |
|---|---|---|
| `rules.md` の中身 | 適用は不要です。次のセッションから反映されます | **`apply` が必要です**（本文そのものを指示ファイルへ書き込んでいるため）。未反映の変更がある場合は `status` に表示されます |
| `lessons/index.md` の中身 | 適用は不要です。次のセッションから反映されます | 適用は不要です（指示ファイルには索引のパスを示す 1 行だけを書き、セッションが索引ファイルを直接読むため） |
| ファイルを新規作成・削除・空にした | `apply` が必要です（読み込み行の追加・削除のため） | `apply` が必要です |
| 教訓の本文（`lessons/<slug>.md`） | 適用は不要です | 適用は不要です |

Codex も併用している場合は、「`rules.md` を変更したら `apply` を実行する」と覚えておくと確実です。Copilot CLI も Codex と同じ扱いです。

### 3.5 パックの設定を変えたとき

`~/.adf/config/<pack>.json` はファイルを編集するだけで反映されます（`apply` は不要です）。反映タイミングはパックごとに異なるため、各パックの `README.md` を確認してください。

## 4. 復旧する

動作がおかしいと感じたときは、まず次の 2 つのコマンドで状態を確認してください。どちらもファイルを一切変更しません。

```bash
python deploy/adf_deploy.py status
python deploy/adf_deploy.py apply --dry-run
```

### 4.1 直前の適用を戻す

```bash
python deploy/adf_deploy.py rollback --dry-run
python deploy/adf_deploy.py rollback
```

`rollback` は、直前に変更を伴った `apply` / `uninstall` / `rollback` の実行前の状態に戻します。まず `--dry-run` で復元内容を確認してください。

- 保持されるのは **1 世代のみ** です。変更が 0 件だった `apply` は世代を上書きしないため、その前に変更があった適用が復元対象になります。戻せる世代がない場合は `Nothing was kept to roll back to.` と表示されます。
- `rollback` を 2 回続けて実行すると、1 回目のロールバックが取り消されて元の状態に戻ります。
- 復元されるのはツールが管理しているもの（生成物、設定のキーと項目、管理ブロック、登録）だけです。**選択ファイル、正本、`~/.adf/config`、`knowledge`、`secrets`、パックの状態ファイルは戻りません。**
- 各ファイルは直前の適用で変更される直前の内容に戻ります。管理対象ファイルを手動編集しており適用で上書き（または削除）された場合は、その編集内容が戻ります。適用前から欠落していたファイル（手動削除したもの）を適用で入れ直した場合は、再び削除されます。
- ロールバック後の `status` は「未反映の変更がある」と表示します（選択ファイルと正本は新しいままのため）。ここで `apply` を実行すると、戻す前の状態へ再び適用されます。
- VS Code 拡張は中身が元に戻りますが、バージョン番号は戻りません（直前より 1 つ先のバージョンとして入れ直されます）。マーケットプレイスから導入した拡張は削除されません。

戻せないケースは次のとおりです。

- **直前の適用で変更されなかったファイルを、適用後に手動編集した場合**: 以前の内容が退避されていないため、`rollback` は現在の内容のまま残します。`--dry-run` には `note ... holds other content than was recorded and nothing else was kept, so it is left as it is` と表示されます。
- **`--dry-run` に `note ... its earlier content was not kept, so it cannot be restored` と表示されたファイル**: 以前の内容が残っていません（適用後にファイルを削除した、前世代のフォルダ `~/.adf/state/deploy/previous/` の中身を消したなど）。この場合 `rollback` は復元できず、現在あるファイルも削除してしまうため導入状態が欠損します。この `note` が出た場合は `rollback` を中止し、次の方法を使ってください。

**2 世代以上前に戻す、または確実に戻す方法**: 正本を戻したいバージョンに切り替え（`git switch --detach <バージョン>` など）、選択ファイルも戻したい内容に合わせたうえで `apply` を実行してください。この方法なら世代数の制限を受けません。

### 4.2 特定のパックだけ外す

`~/.adf/config/deploy.json` の `packs` から該当パックを削除し、`apply --dry-run` → `apply` → `status` の順に実行します。

- 削除されるもの: そのパックの生成物、ハーネスへの登録、設定キー、フック項目、そのパックのみが持つルール。
- 残るもの: `~/.adf/config/<pack>.json`、`~/.adf/state/<pack>/`、`~/.adf/secrets/` 内の該当ファイル、およびスキルがプロジェクト内に作成したファイル（`.agents/<pack>/`。旧バージョンが作成したものは古い場所の `.claude/` 配下にもあります）。ツールはこれらを削除しないため、不要であれば手動で削除してください。
- Codex のフックはリスト内の位置でも識別されます。フックを持つパックを外すと後続項目の位置がずれ、**残したフックの承認がやり直しになる場合があります**（計画に `warning ... may need approving again` と表示されます）。
- そのパックのスクリプトを呼び出す Paseo プラグインや VS Code 拡張を残したままにすると、該当機能が動作しなくなります（ランチャーが `no script ... in installed pack` と出力します）。
- ツールには「一時的に無効化する」機能はありません。ハーネスの設定で手動無効化しても、選択ファイルに残っている限り次回の `apply` で警告を出しつつ有効に戻されます。無効にしたいパックは選択ファイルから外してください。

### 4.3 衝突で止まったとき

衝突が発生した場合は何も書き込まれないため、PC は実行前の状態のままです。§2.7 の表から該当メッセージを確認し、対処してください。更新時に特に多い原因は次の 2 つです。

- 指示ファイルや設定を複数 PC 間で同期しており、別 PC が書き込んだ管理ブロックが同期されてきた（§6）。
- 管理ブロックの開始・終了マーカーを手動で消してしまった（§4.5）。

なお、`warning` は衝突ではありません。管理対象を手動編集していた場合などに表示されますが、適用はそのまま続行されます（§4.6）。

### 4.4 適用が途中で止まったとき

ハーネスのコマンド失敗（`error: ... failed with exit code ...`）、コマンド未検出（`error: the '...' command was not found; set commands.... in the selection file`）、プロセスの強制終了などにより、適用が書き込み途中で停止することがあります。このとき `status` を実行すると次のメッセージが表示されます。

```text
A deploy did not finish. Run 'apply' to complete it or 'rollback' to go back.
```

**このまま先へ進むか、元に戻すかを選択してください。**

| 選択肢 | 手順 | 結果 |
|---|---|---|
| 先へ進む | 原因を解消し（コマンドのパスを `commands` に書く、Paseo を起動するなど）、`apply` を再実行する | 残りの処理が適用され、選択どおりの状態になります。途中まで書き込んだファイルは管理対象として扱われるため衝突しません |
| 戻る | `rollback` を実行する | 停止した適用の実行前の状態に戻ります |

- 前世代のバックアップは、停止した適用の実行前の状態のまま保持されます。`apply` で完了させたあとに `rollback` した場合も、停止前の状態に戻ります。`rollback` で戻したあとに再度 `rollback` しても何も変わりません（停止時点の中途半端な状態には戻りません）。
- 途中で停止したのが `uninstall` の場合は、`apply` ではなく `uninstall` を再実行してください。
- `check(s) failed. Nothing was written.`（Paseo の型チェック失敗や VS Code 拡張のパッケージ失敗）および衝突は途中停止ではありません。何も書き込まれていないため、原因を修正して `apply` を再実行してください。
- Paseo プラグインの読み込みに失敗した場合（`did not load: ...`）は、Paseo から返された理由が表示されます。原因を修正して `apply` を再実行すれば、残りの処理から再開されます。

### 4.5 管理ブロックの目印を壊したとき

ツールが指示ファイル（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` など）に書き込む管理ブロックは、次の 2 行で囲まれています。ブロック名には `RULES` と `KNOWLEDGE` があります。

```text
<!-- BEGIN ADF RULES -->
...
<!-- END ADF RULES -->
```

| 状態 | ツールの挙動 | 修復方法 |
|---|---|---|
| 開始・終了行の片方を消した、片方が 2 つある、順序が逆になっている | 衝突（`do not form one pair`）となり、`apply` だけでなく `uninstall` や `rollback` も何も書き込まずに停止します | 下の手順で修復します |
| ブロックを開始・終了行ごとすべて消した | 次回の `apply` でファイル末尾に再追加されます | `apply` を実行します |
| 開始・終了行はそのままで中身を書き換えた | 警告を出して上書き修復します。ブロックを削除する場面では、書き換えられたブロックをそのまま残します | 中身は直接編集しないでください。パックのルールは正本を、個人の知識は `~/.adf/knowledge/` を編集します |
| 開始・終了行ごとファイル内の別位置へ移動した | 移動後の位置で内容を更新します | 対応は不要です |

開始・終了行が 1 組になっていない場合の修復手順は次のとおりです。

1. 指示ファイルを開き、該当するブロック名の `BEGIN` 行と `END` 行を探します。
2. 次のいずれかの方法を選びます。
   - **位置を維持したい場合**: 欠けている行を補い、`BEGIN` が 1 行、`END` が 1 行、この順序になるよう整えます。行の文字列は上記の形式と一字一句一致させてください。
   - **手早く済ませたい場合**: 残っている開始・終了行とブロックの中身をすべて削除します（自分の記述は消さないよう注意してください）。
3. `apply --dry-run` で衝突が解消されたことを確認し、`apply` を実行します。ブロックを削除した場合はファイル末尾に再追加されます。

管理ブロックの外側は、ツールが 1 文字も変更しません。独自の指示はブロックの外に記述してください。

### 4.6 設定ファイルを手で直したとき

| 編集したファイル | ツールの挙動 |
|---|---|
| 選択ファイル（`~/.adf/config/deploy.json`） | 次回の `apply` がその内容に従います。JSON として読めない場合は `error: ... cannot be read as JSON`（終了コード `2`）、正本にない名前を書いた場合は `the selection names an unknown ...`（終了コード `1`）となり、いずれも何も書き込みません |
| パックの設定（`~/.adf/config/<pack>.json`） | デプロイツールは関与しません。読み込めない場合の挙動（既定値で動く、機能を止めるなど）はパックごとに異なります。各パックの `README.md` を確認してください |
| ハーネスや VS Code の設定のうちツールが追加したキー | 選択に残っている間は、次回の `apply` で警告を出しつつ元の値に戻されます。選択から外したあとは警告を出して手を付けないため、変更した値が残ります（不要なら手動で削除してください）。VS Code の設定とキーバインドは、配備対象から外れると変更していなくても残ります（[deploy.md §4.6](deploy.md#46-vs-code-のプロファイル)） |
| ツールが追加したリスト項目（Codex のフック、VS Code のキーバインド） | 中身を書き換えるとツールの管理項目と一致しなくなり、次回の `apply` で元の項目が末尾にもう 1 つ追加されます。書き換えた方は残るため手動で削除してください |
| 設定ファイル内のツール管理外の部分 | 関与しません。ただしファイル全体が JSON として読めなくなると衝突になります（§2.7） |
| `~/.adf/dist/`、`~/.adf/bin/` の生成物、ハーネス配下に置いた役割や単体スキル | 次回の `apply` で警告を出しつつ上書きされます。変更したい内容は正本に反映してください |
| インストール記録（`~/.adf/state/deploy/`） | 手動で編集しないでください（§4.7） |

### 4.7 インストール記録を失った・読めないとき

インストール記録（`~/.adf/state/deploy/install-record.json`）は、ツールが何を管理しているかを示す唯一の根拠です。これが読み込めないと、`status` / `apply` / `uninstall` / `rollback` はすべて `error: ... the install record cannot be read` で終了コード `2` になります。**記録を自動で再構築するコマンドはありません。** 次の手順で復旧してください。

1. バックアップがある場合は、`~/.adf/state/deploy/` をバックアップから復元します（§4.8）。
2. バックアップがない場合は、読めない記録（および存在する場合は `install-record.pending.json`）を別の場所へ退避します。記録がない状態では、ツールは「何も所有していない」ものとして動作します。
3. 可能であれば、正本を最後に適用したときのバージョンに戻します（衝突を減らせます）。
4. `apply --dry-run` を実行します。内容が同じファイル・同じ値のキー・同じ内容のブロックは衝突にならず、`apply` 時に管理対象として再記録されます。内容が異なるものは `was not written by this tool` の衝突になるため、以前の適用で配置されたファイルであることを確認して削除し、再実行します。
5. `apply` → `status` の順に実行します。

- 記録を失う前に選択から外していたものなど、現在の選択に含まれない生成物は管理対象とみなされないため残ります。不要であれば手動で削除してください。
- 記録を作り直した直後は `rollback` を実行しないでください。前世代のバックアップが現在の状態と対応していません。

### 4.8 利用者のデータを退避する・戻す

退避・復元用の専用コマンドはないため、フォルダを手動でコピーします。

| フォルダ | 中身 | 退避の要否 |
|---|---|---|
| `~/.adf/config/` | 選択ファイルとパックの設定 | 必要 |
| `~/.adf/knowledge/` | 個人のルールと教訓 | 必要 |
| `~/.adf/assets/` | リポジトリに入れられない資産（配置している場合） | 必要 |
| `~/.adf/secrets/` | 認証情報（平文トークンを含む） | 認証情報として安全に扱える場所にのみ退避してください。退避せず復元後にサインインし直しても構いません |
| `~/.adf/state/` | インストール記録と前世代（`state/deploy/`）、パックの状態、表示側の状態、キャッシュ | 同じ PC へ戻す目的なら必要。別 PC へは持ち込まないでください |
| `~/.adf/dist/`、`~/.adf/bin/` | 生成物 | 不要（`apply` で再生成されます） |

退避する手順の例は次のとおりです。

```bash
mkdir -p D:/Backup/adf
cp -r ~/.adf/config ~/.adf/knowledge D:/Backup/adf/
```

- `assets`、`secrets`、`state` は、存在するものについて保存先を決めたうえで同様にコピーしてください。
- `state` をコピーする間は `apply` を実行せず、動作中のセッションも閉じてください（書き込み途中の不整合な状態をコピーしないため）。
- 退避先を公開リポジトリや共有フォルダにしないでください。`config/` にも PC 固有のパスが含まれます。

同じ PC へ戻す手順は次のとおりです。

1. 退避したフォルダを `~/.adf/` 配下に戻します。
2. `status` と `apply --dry-run` で現在の PC との差分を確認します。
3. `apply` を実行します。`dist/` と `bin/` がなくてもここで再生成されます。

新しい PC へ移行する手順は次のとおりです。

1. §2.1 の手順でリポジトリを取得します。
2. `config/`、`knowledge/`、`assets/` を `~/.adf/` 配下に配置します。**`state/` は配置しないでください**（インストール記録は元の PC の状態を表すため）。
3. `config/deploy.json` を開き、`commands` のパスと VS Code のプロファイル名を新しい PC に合わせて修正します。パックの設定に絶対パスが含まれる場合はそちらも修正します。
4. `secrets/` をコピーするか、該当スキルでサインインし直します。
5. §2.3 から続けて適用します。

### 4.9 ADF を丸ごと外す

1. 残したいデータを退避します（§4.8）。
2. **選択ファイルを削除する前に**、ツールが導入したものを外します（`commands` に記述した起動方法をアンインストール時にも使用するため）。

   ```bash
   python deploy/adf_deploy.py uninstall --dry-run
   python deploy/adf_deploy.py uninstall
   ```

   生成物、設定のキーと項目（VS Code の設定とキーバインドを除く）、管理ブロック、ハーネス・Paseo・VS Code への登録が解除されます。途中で停止した場合は原因を解消し、`uninstall` を再実行してください。
3. `uninstall` が残すファイルを、不要であれば手動で片付けます。

   | 残るもの | 片付け方 |
   |---|---|
   | `~/.adf/`（`config`、`knowledge`、`assets`、`secrets`、`state`） | フォルダごと削除します。削除すると `rollback` で `uninstall` を取り消せなくなります |
   | マーケットプレイスから導入した VS Code 拡張 | 不要であれば VS Code 上でアンインストールします |
   | ツールが VS Code プロファイルに書き込んだ設定とキーバインド | 利用者の設定として残ります。不要であれば VS Code 上で削除します |
   | 手動で書き換えていたキーや管理ブロック（`uninstall` が `warning ... is left alone` と表示したもの） | 該当ファイルを開いて手動で削除します |
   | 指示ファイルと設定ファイル本体 | 利用者のファイルのため残ります（ツールが追加した部分のみ削除されています） |
   | スキルがプロジェクト内に作成したファイル（`.agents/<pack>/`。旧バージョンが作成したものは古い場所の `.claude/` 配下にもあります） | プロジェクトごとに判断してください。`.agents/code-style/overrides/` のように Git で追跡しているものもあります |
   | Paseo の `pluginsEnabled` | ツールは変更していません。不要であれば Paseo 側でオフにします |
   | ADF のリポジトリ | フォルダごと削除します |

4. 動作中のセッションを閉じ、新しいセッションを開いてスキルが表示されなくなったことを確認します。

アンインストール後に戻したくなった場合は、`~/.adf/` を削除する前であれば `apply`（選択ファイルどおりに再導入）または `rollback`（`uninstall` 前の状態に戻す）を実行してください。削除済みの場合は §2 からやり直します。

## 5. 確かめる

### 5.1 入れたあとの確認

1. **状態**: `python deploy/adf_deploy.py status` の最終行が `up to date` であることを確認します。その上の行に配置先と導入件数（ファイル、設定キー、リスト項目、管理ブロック、登録）が表示されます。
2. **スキル**: 新しいセッションを開き、導入したパックのスキルが一覧に表示され呼び出せることを確認します。名前は `<pack>:<skill>` の形式で、Claude Code では `/workflow:status`、Codex では `$workflow:status` のように呼び出します。
3. **ルールと知識**: 指示ファイル（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` など）に `RULES` ブロックと（知識を配置していれば）`KNOWLEDGE` ブロックが含まれていることを確認します。
4. **ランチャー**: 次のコマンドでスクリプトの所在を問い合わせます。パスが表示され終了コード `0` になれば、ランチャーとパックのスクリプトが正しく導入されています（未導入のパックでは何も出力せず終了コード `1` になります）。

   ```bash
   python "$HOME/.adf/bin/adf_launch.py" --locate session-coordination scripts/coord.py
   ```

   次のように実際に実行して確認することもできます。標準出力と終了コードは呼び出されたスクリプトのものがそのまま返ります。

   ```bash
   python "$HOME/.adf/bin/adf_launch.py" session-coordination scripts/coord.py --help
   ```

5. **Codex のフック**: Codex の画面でフックの信頼が承認されていることを確認します。Antigravity のフックは承認不要です。
6. **Paseo**: `paseo plugin ls <id>` の状態が `running` であり、画面上に導入したプラグインの表示が出ることを確認します。
7. **VS Code**: `code --list-extensions --show-versions`（既定以外のプロファイルの場合は `--profile "<プロファイル名>"` を付与）に導入した拡張機能が表示されることを確認します。ウィンドウを再読み込みし、拡張機能が動作することも確認してください。

### 5.2 開発者向けの検証

正本を編集したあとは、適用前に次のコマンドで検証を通してください。

```bash
python deploy/adf_deploy.py validate
python -m unittest discover -s tests/deploy
python -m unittest discover -s tests/repository
python -m unittest discover -s plugins/<pack>/tests
node --test plugins/<pack>/tests/<name>.test.ts
node --import ./tests/support/resolve-ts.mjs --test plugins/<pack>/tests/<name>.test.ts
```

| コマンド | 検証する内容 |
|---|---|
| `validate` | 正本が規約（[conventions.md](conventions.md)）に沿っているか。エラーがあると適用は何も書き込まずに停止します |
| `tests/deploy` | デプロイツールの動作（計画、適用、ロールバック、Paseo、VS Code）。一時フォルダ上で実行され、実環境には触れません |
| `tests/repository` | 正本全体が検証を通ること、および追跡対象ファイルに個人・PC を特定する情報が含まれていないこと。独自の禁止語は `~/.adf/config/publication-denylist.txt` に 1 行 1 語で記述します |
| パックのテスト | パックのスクリプトと `core/` の動作。どのコマンドを使うかは [conventions.md §7](conventions.md#7-テスト) と各パックの `README.md` を参照してください |

- テストを一括実行する場合は `python tests/run_all.py` を使用します。リポジトリ外の依存が不要なテストをすべて実行し、除外したテストは理由付きで表示します（[conventions.md §7.1](conventions.md#71-まとめて走らせる)）。GitHub Actions でも push および pull request のたびに `validate` とこのスクリプトが実行されます。
- 生成物の中身だけを確認したい場合は `python deploy/adf_deploy.py generate --output <リポジトリ外のフォルダ>` を実行してください（適用は行いません）。
- 実環境に影響を与えずに適用そのものを試したい場合は、配置先の環境変数をすべて一時フォルダへ向けて実行します（[deploy.md §2](deploy.md#2-置き場所)）。
- 検証が通ったら、`apply --dry-run` で実環境への差分を確認してから `apply` を実行してください（§3.1）。

## 6. つまずきやすい点

- **適用前から動いているセッションは以前の構成のままです。** 新しいスキルが表示されない、修正したはずの挙動が変わらない場合は、まずセッションを開き直してください。VS Code はウィンドウを再読み込みします。
- **Codex のフックは承認するまで動作しません。** フックを持つパックを導入したのにガードや記録が効いていない場合は、Codex の画面で信頼の承認が完了しているか確認してください。フック項目を手動で並べ替えたり途中のパックを外したりすると、後続項目の承認がやり直しになります。
- **Antigravity のフックは失敗しても画面にエラーを表示しません。** Antigravity ではフックが失敗してもログに記録されるだけで処理が続行されます。ガードが働いていないように見える場合は、新しいセッションで試したうえで、`~/.gemini/config/hooks.json` に ADF のグループ（`adf-` で始まる名前）が登録されているか確認してください。
- **指示ファイルを複数の PC で同期している場合**（設定ディレクトリを Git などで同期している場合）: 管理ブロックは ADF 未適用の PC にも同期されます。その PC で `apply` を実行した際、ブロックの内容がこれから書き込む内容と一致すればそのまま管理対象として記録されますが、異なると `was not written by this tool` の衝突になります。Claude Code のブロックは読み込み行のみなので配置先が既定なら PC を問わず一致しますが、Codex のブロックは本文そのもののため、正本のバージョンや知識の内容が PC ごとに異なると食い違います。衝突した場合は、その PC でブロックを削除してから `apply` を実行してください（§2.7）。ADF を入れていない PC では、Claude Code の読み込み行は参照先ファイルが存在しないため何も読み込まれません。
- **同名のプラグインやスキルを別経路でも導入している場合**: 衝突として停止します。両方を有効にするとハーネスがエラーにせず両方を一覧に出し、明示的な呼び出しが黙って効かなくなるためです。古い方を先に無効化してください。
- **検索パス上のコマンドがラッパーになっている場合**: プラグイン操作のたびにラッパー側の余計な処理が走ることがあります。選択ファイルの `commands` に実体のパスを記述してください（[deploy.md §3](deploy.md#3-導入対象の選択)）。パックが外部コマンドを起動する際の指定は、パック固有の設定に別途用意されています（各パックの `README.md` を参照）。
- **`python` でも `python3` でも Python 3.12 以降が起動しない場合**: フックなどがランチャーを起動できないため、`apply` は何も書き込まずに停止します（`neither 'python' nor 'python3' on PATH starts Python 3.12 or later`）。Python 3.12 以降を導入してからやり直してください。
- **Python を入れ替えて起動コマンド名が変わった場合**（`python3` しかなかった PC に `python` を追加したなど）: 既存の生成物に書き込まれたコマンドは以前の名前のままです。もう一度 `apply` を実行すると新しい名前で書き直されます。
- **Paseo が停止している、またはプラグインが無効の場合**: Paseo プラグインの読み込みを含む適用は、何も書き込まずに停止します（`the Paseo daemon is not running` / `plugins are turned off on the Paseo daemon`）。Paseo を起動し、プラグインを有効にしてから再実行してください。
- **VS Code の設定ファイルにコメントが含まれている場合**: 利用者レイヤーで設定またはキーバインドを配備する際、配備先の `settings.json` や `keybindings.json` にコメントがあると JSON として読み込めず衝突になります。配備対象でないファイルは読み込まれません。
- **Codex の指示ファイルが大きすぎるとセッションごとに警告が出ます。** Codex（v0.174.0 で確認）は `~/.codex/AGENTS.md` を全文読み込み切り捨てませんが、これとプロジェクトの `AGENTS.md` の合計サイズが `~/.codex/config.toml` の `project_doc_max_bytes`（既定 32 KiB）を超えると起動のたびに警告を表示します。プロジェクトの `AGENTS.md` はそれ単体で 32 KiB まで読み込まれます（超過分は切り捨て）。適用時には自分の記述も含めた `~/.codex/AGENTS.md` 全体を計測し、上限を超えた場合は超過バイト数を、残りが上限の 4 分の 1 を下回った場合は残りバイト数を `note` で通知します。サイズを減らすには、`knowledge/rules.md` を短くして教訓本文へ移すか、`AGENTS.md` の管理ブロック外にある自分の記述を見直してください（[deploy.md §4.3](deploy.md#43-指示ファイルの管理ブロック)）。
- **Windows で `.sh` スクリプトが動かない場合**: ランチャーは `git` コマンドの隣にある Git 付属のシェルを使用します。別のシェルを使いたい場合は環境変数 `ADF_BASH` に指定してください（[deploy.md §5](deploy.md#5-ランチャー)）。
- **POSIX 環境では生成物に実行権限が付きません。** スクリプトの起動はランチャー経由・スクリプト間呼び出しともにインタープリタを明示する規約になっているため（[conventions.md §2.3](conventions.md#23-スクリプト)）、通常は問題ありません。ただし生成物を `./x.sh` のように直接実行すると権限不足で失敗します。
- **`~/.adf/dist/` 配下を直接編集しても変更は残りません。** 次回の `apply` で上書きされます。修正は必ず正本に対して行ってください。
- **`rollback` で戻せるのは 1 世代のみです。** 2 世代以上前に戻したい場合は、正本を戻したいバージョンに切り替えて `apply` を実行してください（§4.1）。
