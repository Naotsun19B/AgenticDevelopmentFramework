# パックとスキルの規約

ADF の正本（`plugins/`、`skills/`、`harnesses/`、`environments/`）の書き方。ここに書いた決まりは `deploy/adf_deploy.py validate` が検査し、違反があるとデプロイは何も書かずに止まる。

## 1. 層と依存の向き

| 場所 | 置くもの | 依存してよい先 |
|---|---|---|
| `plugins/<pack>/` | 機能パック。ハーネスにも開発環境にも依存しない | なし |
| `skills/<skill>/` | パックにしない単体スキル（例外） | なし |
| `harnesses/<harness>/` | そのハーネスでしか意味を持たないもの（overlay、固有の拡張、そのハーネスに結び付くパック、デプロイのアダプター `deploy/adapter.py`） | `plugins/`、`skills/`。アダプターは `deploy/` のモジュール |
| `environments/<environment>/` | 開発環境（ADE / IDE）固有の表示と接続 | `plugins/`、`skills/`。特定のハーネスの状態を表示するものに限り、`harnesses/<harness>/core/`（§8.3 に宣言する） |
| `deploy/` | 検証・生成・適用のコア。ハーネスの名前を知らず、ハーネスに固有のことは `harnesses/*/deploy/adapter.py` に聞く | すべて（読むだけ） |

ハーネスを足すときは `harnesses/<harness>/` を 1 つ足し、そこにアダプターを置く。`deploy/` のコアは変えない（`deploy.md` §7）。

`plugins/` と `skills/` には、特定のハーネスの名前が付いたもの（ツール名、環境変数、設定ディレクトリのパス、変数の記法）を書かない。利用者のホームディレクトリ配下の絶対パスも書かない。検査対象の語は、各ハーネスのアダプターの `specific_words` にある（`deploy.md` §7.1）。

パックがプロジェクトの中に置くファイル（生成物、キャッシュ、プロジェクトごとの設定、記録）は、プロジェクトルートの `.agents/<pack>/` に置く（例: `.agents/code-style/`、`.agents/unreal-toolbox/ue-project-cache.json`）。どのハーネスの名前も持たないフォルダなので、どのハーネスから使っても同じ場所になる。ハーネスの設定フォルダ（`.claude/` など）は、ハーネスの設定の置き場所で、パックのファイルを置かない。

- `.agents/` の下の `skills/` と `plugins/` はハーネスが読む場所なので、パックの名前に `skills` と `plugins` は使えない（検査が拒否する）。
- 以前の版がハーネスの設定フォルダに置いたファイル（旧い場所）は、読む側が新しい場所に無いときだけ読み、片付けは持ち主が行う（§8.5）。
- 共通の正本（パックのスキル・役割・ルール・スクリプト・文書）で、プロジェクトの `.claude` の下のパスを書く行は、検査が拒否する。旧い場所を読む行・片付ける行は、同じ行に `legacy`（英語の文書とコード）か `旧い`（日本語の文書）を書いて示す。`.claude` を丸ごと指す行（無視の一覧など）と、パックの `tests/` は検査しない。

## 2. パック

```text
plugins/<pack>/
├── plugin.json          # マニフェスト（必須）
├── skills/<skill>/      # スキル
├── roles/<role>.md      # サブエージェントの役割
├── hooks/hooks.json     # フックの定義
├── scripts/             # パック内で共有するスクリプト
├── references/          # 複数のスキルと役割が読む文書
├── rules/<rule>.md      # 常時または作業に応じて読むルール
├── core/                # 表示側へ埋め込むモジュール
└── tests/               # ハーネスなしで走るテスト
```

### 2.1 マニフェスト

`plugin.json` は Agent Plugins の形式で書く。使えるキーは `$schema`、`name`、`version`、`description`、`author`、`homepage`、`repository`、`license`、`keywords`、`extensions` だけ。

- `name` はフォルダ名と同じにする。
- `version` は人が決める版。生成物の版には、内容から計算したハッシュが自動で付く（`1.2.0+adf.<12 桁>`）。内容を変えただけなら `version` を上げなくてよい。
- 標準に無い要素（役割とフック）の所在は `extensions` の `io.github.naotsun19b.adf` に書く。
  名前空間は、Agent Plugins の仕様（§8）が求める、管理するドメインに基づく逆ドメインの名前で、リポジトリを公開する GitHub の持ち主の名前から作る。
  定数は `deploy/packs.py` の `EXTENSION_NAMESPACE`。ほかの名前空間は、値がオブジェクトであることだけを確かめ、中身は読まない。`extensions` は生成物のマニフェストにも版のハッシュにも入らない。

```json
{
  "name": "code-review",
  "version": "1.2.0",
  "description": "...",
  "extensions": {
    "io.github.naotsun19b.adf": {
      "roles": ["design-critic", "adversarial-critic"],
      "hooks": "hooks/hooks.json"
    }
  }
}
```

`roles` の一覧は `roles/` のファイルと一致させる。

### 2.2 ほかのパックへの参照

パックは単独で動くように作る。ほかのパックのスキル・役割・スクリプトを使うのは、**そのパックが無くても成立する**場合だけにし、マニフェストに宣言する。

```json
"extensions": {
  "io.github.naotsun19b.adf": {
    "optionalPacks": ["code-style", "workflow"]
  }
}
```

- 宣言したパックへの参照（`{{adf:skill ...}}`、`{{adf:role ...}}`、`{{adf:run ...}}`）は、そのパックがリポジトリに無くても検証を通る。リポジトリにあるパックへの参照は、宣言していても実在を検査する。
- 本文には、相手のパックが導入されていないときにどうするかを書く。スクリプトの場合、ランチャーは `no script ... in installed pack` と出して終了コード 1 で終わる。
- スクリプトの中からほかのパックのスクリプトを呼ぶときは、環境変数 `ADF_LAUNCHER`（ランチャーのパス。ランチャーが設定する）を使い、`"${ADF_PYTHON:-python}" "$ADF_LAUNCHER" <pack> scripts/<スクリプト>` と書く。`ADF_PYTHON` はデプロイが選んだ Python の起動コマンドで、ランチャーが設定する（素の Ubuntu や macOS には `python` が無く `python3` しかないため、`python` と決め打ちしない）。変数が無いときは、その処理を飛ばす。
- 相手のスクリプトが導入されているかを先に知りたいときは、`"${ADF_PYTHON:-python}" "$ADF_LAUNCHER" --locate <pack> scripts/<スクリプト>` を使う。あれば所在を出して終了コード 0、無ければ何も出さず終了コード 1 で終わる（何も実行しない）。

### 2.3 スクリプト

`scripts/` に置けるのは、Python（`.py`）、Node.js（`.js` / `.mjs` / `.cjs` / `.ts`）、POSIX シェル（`.sh`）のスクリプトと、それらが読むデータ。スクリプトが使うテンプレートなどのデータは `scripts/` の下に置く（ランチャーが実行する複製には `scripts/` しか含まれない）。

例外として、`.ts` のスクリプトが `../core/` のモジュールを import するときは、そのモジュールを `deploy/generators.py` の `_RUNTIME_CORE_MODULES` に書く。複製の `core/` にはそこに書いたものだけが置かれる（別のパックの `core/` のモジュールも、書けば自分の `core/` に複製される）。`core/` のモジュールは拡張子を書かずに import してよい。ランチャーは `.ts` を実行するときに、拡張子の無い相対の指定を `.ts`、無ければ `.js` に解決する仕組みを Node に渡す。

スクリプトの起動は、どこからでも**インタープリタを明示する**（`bash "$SCRIPT_DIR/check-lfs.sh"`、`"${ADF_PYTHON:-python}" "$ADF_LAUNCHER" ...`、`awk -f "$SCRIPT_DIR/parse-history.awk"`）。スクリプトが隣のスクリプトを呼ぶとき、テスト、文書で案内する使い方も同じ。
デプロイは生成物をファイルの中身だけで書き（実行ビットを付けない）、ハーネスがプラグインを自分の場所へ写すときにモードを保つかも分からないので、生成物の実行ビットに依る起動（`"$SCRIPT_DIR/x.sh"`、`./x.sh`）は POSIX で `Permission denied` になりうる。
シェルのライブラリを `.` で読み込むのは起動ではないので、この決まりの外。検証は、`.sh` の中で隣のスクリプトを直接実行している行を拒否する。

正本の git の index では、シバン（`#!`）で始まる追跡済みのファイルをすべて `100755` にする（リポジトリを POSIX で clone した人が直接実行できるように。生成物には写らない）。
`core.fileMode=false` の作業ツリー（Windows の既定）では、作業ツリーの `chmod` は index に入らないので、`git update-index --chmod=+x <パス>` で付ける。

### 2.4 ルール

`rules/` の Markdown は、スキルの呼び出しに関係なく適用する指示になる。デプロイが、各ハーネスの指示ファイルにある管理ブロックへ出す（`deploy.md` §4.3）。

- 常時適用が既定。作業を限定できる場合は、見出しの上の先頭行に `<!-- read-when: ソースコードの作成・編集 -->` のように条件を書く。拡張のルールでも同じ書式を使う。
- Codex は条件と配布先を一覧にし、該当する作業の前に全文を読むよう指示する。条件が空または書式に合わない場合は全文を残す。Claude Code で読み込みを限定するには従来どおり overlay の `paths` を使う（§3.2）。

- 置くのは「スキルを呼ぶ前から守られていないと困ること」だけにする。手順や詳しい説明はスキルと参照文書に置く。ルールは全セッションの文脈を使い続けるので、短く保つ。
- スキルの本文と同じく中立の表記（§3.1）で書く。ハーネスごとに置き換えて生成される。
- 見出しは `#` から始め、何のパックのルールかが見出しで分かるようにする。ほかのパックのルールと 1 つのブロックに並ぶ。
- 利用者個人の決まりごとは、パックのルールにしない。指示ファイルの管理ブロックの外か、どのハーネスにも持たせたいものはユーザーデータ領域の `knowledge/`（`deploy.md` §4.3.1）に書く。
- 1 つのハーネスでだけ要るルール（そのハーネスのサンドボックスでの動かし方など）は、パックの `rules/` に置かず、そのハーネスの拡張の `rules/` に置く（§3.3）。パックを選べば、そのハーネスにだけ届く。

### 2.5 表示側へ埋め込むモジュール（core）

`core/` には、開発環境の拡張やハーネス固有の拡張が**自分の中へ複製して使う**モジュールを置く。同じ判定（ビルドの状態、質問の分類、コマンド行の抽出など）を、どの表示でも同じ実装で行うためのもの。

- 参照してよいのは、言語と実行環境の標準ライブラリと、同じ `core/` の中のファイル（相対パス）だけ。ハーネス・開発環境・ほかのパックの API を参照しない。
- 複製は正本に置かない。使う側が `imports.json` に宣言し、デプロイが生成物へ複製する（§8.3）。
- 特定のハーネスの設定や状態に触れるモジュールは、パックではなく `harnesses/<harness>/core/<pack>/` に置く（§3.4）。

## 3. スキル

- `SKILL.md` の frontmatter は Agent Skills 標準の `name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools` だけ。
- `name` はフォルダ名と同じにする。パック名を前に付けない（各ハーネスがパック名を付けて区別する）。
- `description` は必須で、1024 文字まで。
- frontmatter に書けるのは、単純な値、`|` や `>` のブロック、1 段の入れ子まで。リストとインラインの `{}` は使えない。
- スキルが持つスクリプトや参考資料は、スキルのフォルダからの相対パスで参照する。

### 3.1 中立の表記

ハーネスごとに書き方が違うものは、次の表記で書く。生成時に各ハーネスの書き方へ置き換わる。

| 書くこと | 表記 |
|---|---|
| 起動時に渡された引数 | `{{adf:arguments}}` |
| パックのスキルの名前 | `{{adf:skill <pack>:<skill>}}` |
| 単体スキルの名前 | `{{adf:skill <skill>}}` |
| 役割の名前 | `{{adf:role <pack>:<role>}}` |
| パックのスクリプトを実行するコマンド | `{{adf:run <pack>:scripts/<スクリプト>}}` |
| パックの参照文書のパス | `{{adf:reference <pack>:<文書>}}` |
| いま動いているハーネスの名前 | `{{adf:harness}}` |
| ユーザーに選択肢を示して尋ねる手段 | `{{adf:ask}}` |

参照先のスキル・役割・スクリプト・参照文書は実在しなければならない（例外は §2.2 の任意のパック）。

`{{adf:reference ...}}` は、そのハーネス向けに生成された文書のパス（`$HOME/.adf/dist/<harness>/marketplace/plugins/<pack>/references/<文書>`）に置き換わる。1 つのスキルだけが読む文書は、標準どおりそのスキルのフォルダに置いて相対パスで書く。パックの `references/` に置くのは、複数のスキルや役割が読む文書だけにする。`references/` の Markdown は、スキルの本文と同じく中立の表記で書き、ハーネスごとに置き換えて生成される。Markdown 以外のファイル（プロジェクトへ展開するテンプレートなど）はそのまま複製される。複数のスキルがまとめて複製するファイル群は `references/` の下のフォルダに置き、`{{adf:reference <pack>:<フォルダ>}}` でフォルダを指す。

`{{adf:ask}}` は、質問用のツールがあるハーネスではその名前に、無い（または通常のモードで使えない）ハーネスでは「ユーザーへの質問」という語に置き換わる。後者の場合は、選択肢を応答の本文に示して回答を待つ、という説明が文書の末尾に 1 回だけ足される。本文は「`{{adf:ask}}` で確認する」のように、どちらに置き換わっても読める形で書く。質問は 1 回 3 問・各 3 択までに収める。

`{{adf:run ...}}` はランチャー経由のコマンド（`python "$HOME/.adf/bin/adf_launch.py" <pack> scripts/<スクリプト>`）に置き換わる。どのハーネスでも同じコマンドになるので、スキルの本文にパックの置き場所を書かずに済む。後ろに引数を続けて書ける。

`{{adf:harness}}` は `claude`、`codex`、`antigravity`、`muse` などに置き換わる。スクリプトに「誰が呼んでいるか」を渡すためのもので、本文の説明を分岐させる用途には使わない。

Muse 向けの生成では、スキル名は `adf_<pack>_<skill>`（snake_case）になり、`{{adf:ask}}` は選択肢UI（`muse.create_options`）に、`{{adf:role ...}}` は役割の指示文ファイルのパスになる（名前で起動できるサブエージェントの登録が無いため）。Muse の overlay では、スキルの frontmatter に `title`・`category`・`include_in_prompt` を足して、一覧への出し方を決められる。開発環境としての Muse は `environments/muse/` にパネル（素材の束）を置く形で、アプリへの登録はできない（`environments/muse/README.md`）。スキル名の変換は `-` と `.` を `_` に潰すため、別のスキルが同じフォルダ名になる場合（パック `a-b` の `c` とパック `a` の `b-c`、単体スキルとの衝突を含む）は、生成が元のスキルを名指しして止まる。スキルの同梱ファイルに `skill.yaml` がある場合も、生成するメタデータで上書きせずに止まる（名前を変えること）。パネルのマニフェストは `packs` で、素材がランチャー経由で実行するパックを宣言する。素材の `{{adf:python}}` と `{{adf:launcher}}` は配備時に置き換わる。

### 3.2 ハーネス固有の frontmatter

あるハーネスだけが解釈する frontmatter は、正本に書かず overlay に書く。

```text
harnesses/<harness>/overlays/<pack>.json            # パックのスキルと役割
harnesses/<harness>/overlays/standalone-skills.json # 単体スキル
```

```json
{
  "skills": {
    "review-code": { "frontmatter": { "argument-hint": "[対象]" } }
  },
  "roles": {
    "design-critic": { "frontmatter": {} }
  }
}
```

overlay で `name` と `description` は変えられない。

Claude Code の overlay で `"disable-model-invocation": "true"` を付けたスキルは、スキルの一覧に出ず（セッションの文脈を使わない）、人がスラッシュで打つかボタンを押したときだけ動く。人が呼ぶだけのスキルに付ける。ほかのスキル・役割・ルール・フックがモデルに起動させるスキル（例: `{{adf:skill git-workflow:commit}}` の手順でコミットする、と書かれているもの）には付けない。付けたスキルは、デプロイが名前と説明を `$HOME/.adf/dist/claude/marketplace/user-invoked-skills.md` にカタログとして書き出し、一覧に当たるスキルが無いときにセッションがそれを読んで、コマンドとして人に示す（command-buttons の Claude Code 向けのルール）。

Claude Code の overlay の `rules` で、パックのルール（§2.4。拡張のルールを含む）を、関係するファイルを読んだときだけ読み込ませられる。キーはルールのファイル名（拡張子なし）、`paths` はファイルの glob の並び（`{a,b}` の展開が効く）。

```json
{
  "rules": {
    "ue-development": { "paths": ["**/*.{h,cpp}", "**/*.{Build,Target}.cs", "**/*.{uproject,uplugin}"] }
  }
}
```

- 指定したルールは、指示ファイルの管理ブロック（`deploy.md` §4.3）から外れ、`$HOME/.claude/rules/adf/<pack>/<rule>.md` に `paths` の frontmatter を付けて書き出される。Claude Code は、セッションが `paths` に当たるファイルを読んだときに、そのルールを読み込む。
- 特定の種類のファイルを扱う作業でだけ要るルール（言語・エンジンの決まり）に付ける。応答の書き方など、どの作業にも要るルールには付けない。ファイルを読まずに始まる作業（新しいファイルを作るだけ、など）では読み込まれないので、その場合はフックの検査などで補う。
- Codex は、ルールをすべて指示ファイルに書き込む（`rules` は Claude Code の overlay にだけ書ける。検査が拒否する）。

### 3.3 ハーネス固有の拡張

あるハーネスにしか無い仕組み（ツール呼び出しを横取りする拡張モジュール、プラグインの設定項目など）を使う部分は、パックに入れず、そのハーネスの層に置く。

```text
harnesses/<harness>/extensions/<pack>/   # そのハーネス向けのプラグインへ、そのまま複製されるファイル
harnesses/<harness>/overlays/<pack>.json # "manifest": そのハーネス向けのマニフェストへ足すキー
```

```json
{
  "manifest": {
    "userConfig": { "check": { "type": "boolean", "default": true } }
  }
}
```

- `extensions/<pack>/` の中身は、パックのルートからの相対パスを保って複製される。中立の表記は展開されない（そのハーネスの書き方で書く）。例外は下の `rules/`。
- 正本から生成される場所（`skills/`、`agents/`、`scripts/`、`references/`、`rules/`、マニフェストのフォルダ）には置けない。例外は下の `rules/`。
- `extensions/<pack>/rules/` の直下の Markdown は、そのハーネスでだけ読ませたいパックのルール（§2.4）。複製ではなく、パックの `rules/` と同じく生成される。
  - 中立の表記（§3.1）を展開し、そのハーネス向けのプラグインの `rules/` に、パックのルールと並べて置く。管理ブロックの中では、パックのルールと一緒にファイル名の順に並ぶ（`deploy.md` §4.3）。パックがそのハーネスへ導入されるときだけ出て、パックを外せば消える。ほかのハーネスには出ない。
  - そのハーネスの語（ツール名、設定のキー、設定ディレクトリのパス）は書いてよい。利用者のホームディレクトリ配下の絶対パスは書かない（検査が拒否する）。
  - 中立の表記の参照先は、パックのルールと同じく実在を検査する（任意のパックの宣言、§2.2 も効く）。
  - パックのルールと同じ名前は付けられない（パックのルールを置き換えないため）。`rules/` の下のほかのファイル（下のフォルダ、Markdown 以外）は置けない。
  - 書き方は §2.4 と同じ（見出しでパックが分かるようにし、短く保つ）。ADF の外の製品を前提にするルールは、それが導入されていないときにどうするかを書く（§2.2 と同じ考え方）。
- パックがフックを定義している場合、`hooks/hooks.json` は正本から生成される。フックの定義をプラグインに同梱するハーネス（Claude Code）に限り、拡張の `hooks/hooks.json` を置ける。その場合は生成されたファイルと合成され、拡張の側は `hooks` 以外のキー（そのハーネスが読み込むモジュールの一覧など）だけを足せる。
- `manifest` で、正本のマニフェストが持つキー（`name`、`version`、`description` など）は変えられない。
- 拡張は、パックの `scripts/` を呼んでよい（依存の向きは 固有層 → パック）。パックの側は、拡張が無いハーネスでも成立するように書く。
- 拡張がパックの `core/` のモジュールを使うときは、写しを持たず、`extensions/<pack>/imports.json` に取り込み元を宣言する（§8.3）。デプロイが、そのハーネス向けのプラグインへ複製する。宣言のファイル自体は複製されない。
- Claude Code の拡張モジュールが状態の型定義（マニフェストの `types`）を持つ場合、そのファイルは単独で成り立たなければならない（`import` を書くと、ハーネスの検証が拒否する）。
  値の形をパックの `core/` が定義しているときは、型定義には大まかな型だけを書き、拡張モジュールの側でパックの型として読む（例: `question-assist` の `types/index.d.ts`）。
- Claude Code の拡張モジュールは、生成したプラグインのフォルダで `claude plugin validate .` と `claude plugin test .` の両方を通す。テストが通っても、検証で拒否されるものは読み込まれない。
- Claude Code の拡張モジュールがターンの終了を差し戻すとき（`classic.Stop`）は、**必ず先に下へ渡し（`next`）、下の差し戻しに自分の理由を足して、1 つの答えで返す**（例: `lightweight-router` の `lib/block-messages.ts`）。
  拡張モジュールはフックの外側にあり、下へ渡さずに差し戻すと、その停止では設定とプラグインのフック（通知、ほかのパックの終了時のガード）が走らない。
  下の差し戻しをそのまま返して自分の理由を捨てると、やり直しの停止は検査されない（§5.3）ので、その理由は伝わらないままになる（どちらも実測）。
- 拡張のテストは `extensions/<pack>/tests/` に置き、そのハーネスのテスト機構で走らせる。ハーネスの API に触れない純粋な部分は、Node 標準のランナーでも走る（§7）。

### 3.4 ハーネス固有の、表示側へ埋め込むモジュール

開発環境の拡張が特定のハーネスの設定や状態を扱うとき（例: あるハーネスの設定ファイルへフックを登録する）、その知識はハーネスの層に置く。

```text
harnesses/<harness>/core/<pack>/   # 表示側が複製して使う、そのハーネス固有のモジュール
```

- 対応するパックの `core/` と同じ相対パスで置けば、使う側はパックの `core/` を複製した上へ重ねられる（§8.3）。
- そのハーネス向けのプラグインには入らない（`extensions/<pack>/` とは別物）。

### 3.5 ハーネスに結び付くパック

1 つのハーネスでしか成り立たない機能（そのハーネスの画面に帯やペインを描く拡張モジュール、そのハーネスからほかのツールを呼ぶスキルなど）は、
`harnesses/<harness>/packs/<pack>/` に、`plugins/<pack>/` と同じ形で置く。

```text
harnesses/<harness>/packs/<pack>/        # plugin.json（必須）、skills/、roles/、scripts/ など。plugins/<pack>/ と同じ形
harnesses/<harness>/extensions/<pack>/   # そのハーネスの書き方で書くファイル（§3.3）
harnesses/<harness>/overlays/<pack>.json # マニフェストと frontmatter へ足すもの
```

- そのハーネス向けにだけ生成される。ほかのハーネスのマーケットプレイスには載らず、導入もされない。
- パックの名前は、`plugins/` と `environments/<environment>/packs/` のパックと合わせて一意でなければならない。
- スキルと役割は、ほかのパックと同じ中立の表記で書く（§3.1）。ただし、そのハーネスの語（ツール名など）を本文に書いてよい。利用者のホームディレクトリ配下の絶対パスは、ここでも書かない。
- 判定や整形のうち、ほかの表示やハーネスでも使えるものは、ここへ置かず `plugins/<pack>/core/` に置いて取り込む（§2.5、§8.3）。
  ここに残すのは、そのハーネスの API に触れる部分だけにする。

### 3.6 プラグインにならないパック

`plugins/` のパックは、あるハーネスのエージェントが使えるものを持つときだけ、そのハーネス向けのプラグインになる。
使えるものとは、スキル、役割、フック、ルール、そのハーネス向けの拡張（`harnesses/<harness>/extensions/<pack>/`）のどれか。

- ほかの部品へ取り込まれる `core/` だけを持つパック（例: `service-status`）は、どのハーネスのプラグインにもならない。
- `core/` と、1 つのハーネス向けの拡張だけを持つパック（例: `question-assist`）は、そのハーネスのプラグインにだけなる。
- どちらの場合も、`scripts/` はランチャーから実行できる場所へ導入される（プラグインになるかどうかとは別）。
- `plugins/` のパックの側からは参照しない。

## 4. 役割

`roles/<role>.md` に、frontmatter と指示文を書く。

| キー | 値 | 意味 |
|---|---|---|
| `name` | ファイル名と同じ | 役割の名前 |
| `description` | 文字列 | いつ使う役割か |
| `access` | `read-only` / `read-write` | 書き込みを許すか（必須） |
| `model-tier` | `high` / `standard` / `fast` | モデルの段階（任意） |
| `max-turns` | 正の整数 | ターン数の上限（任意） |

ハーネスに対応するものが無い属性は生成時に落ち、何が落ちたかが実行結果に出る。`access: read-only` は、ハーネスによっては強制されない（親セッションの権限を引き継ぐ場合がある）。読み取り専用を前提にするなら、指示文にも「書き込まない」と書く。

## 5. フック

`hooks/hooks.json` に中立の形で定義し、スクリプト本体を `scripts/` に置く。

```json
{
  "hooks": [
    {
      "name": "wait-loop-guard",
      "event": "before-tool",
      "tool": "shell",
      "runtime": "python",
      "script": "scripts/wait_loop_guard.py"
    }
  ]
}
```

| キー | 値 |
|---|---|
| `event` | `before-tool`（ツール実行の前）/ `after-tool`（ツール実行の後）/ `session-start`（セッションの開始）/ `session-end`（セッションの終了）/ `prompt-submit`（ユーザーがプロンプトを送ったとき）/ `subagent-start`（サブエージェントが始まるとき）/ `stop`（エージェントがターンを終えようとしたとき）/ `turn-failure`（API のエラーでターンが止まったとき） |
| `tool` | `shell`（シェルコマンド）/ `edit`（ファイルの編集）/ `question`（ユーザーへ選択式で尋ねる質問ツール）/ `subagent`（サブエージェントの報告を受け取るツール。Claude Code と Antigravity はサブエージェントを起動するツール、Codex はサブエージェントを待つツール）/ `mcp`（MCP サーバーのツール）。空にするとすべてのツール。`before-tool` と `after-tool` でだけ書ける |
| `server` | `tool` が `mcp` のときだけ書く。対象にする MCP サーバーの名前の先頭部分 |
| `runtime` | `python` / `node` |
| `script` | `scripts/` 配下のスクリプト |
| `harnesses` | 任意。このフックを生成するハーネスの名前の一覧（例: `["codex", "antigravity"]`）。省くとすべてのハーネス。同じことを拡張モジュールが行うハーネスで、フックが二重に働かないようにするときに書く |

どのハーネスでも、フックはランチャー経由でスクリプトを実行する（§6 の環境変数が渡る）。スクリプトから同じパックの別のスクリプトを呼ぶときは、自分のファイルの隣を見ればよい。

`tool` が指すツールの名前はハーネスごとに違い、生成時にそのハーネスの名前へ置き換わる（`edit` は、あるハーネスでは編集系の複数のツール、別のハーネスではパッチ適用のツール 1 つ）。スクリプトは、入力の `tool_name` の具体的な値に依存しないように書く。

`tool` の種類に当たるツールを、フックから見える形で持たないハーネスがある（例: 質問ツールが特定のモードでしか使えないハーネス）。その場合、そのフックはそのハーネスには生成されず、生成の結果に、外したフックの名前が出る。ほかのハーネスでは通常どおり動く。

イベントそのものを持たないハーネスもある（`turn-failure` は、今は Claude Code にだけある。`subagent-start` は Claude Code と Codex にある）。Antigravity にはプロンプトの送信のイベントが無く、`prompt-submit` はモデル呼び出しの前のイベントで代える（利用者の新しい入力ごとに 1 回。`features.md` §6.5）。扱いは同じで、そのハーネスには生成されず、名前が出る。
フックが 1 つも生成されず、ほかにエージェントが使うものも無いパックは、そのハーネスのプラグインにならない（§3.6）。

### 5.1 スクリプトの契約（シェルコマンドの実行前）

- 入力は標準入力の JSON。コマンドは `tool_input.command` に、セッションの識別子は `session_id` に、作業ディレクトリは `cwd` にある。
- 許可するときは、何も出力せず終了コード 0 で終わる。
- 拒否するときは、終了コード 0 で、標準出力に次の JSON を 1 つ出す。理由はエージェントへ返る。

  ```json
  {
    "hookSpecificOutput": {
      "hookEventName": "PreToolUse",
      "permissionDecision": "deny",
      "permissionDecisionReason": "<理由>"
    }
  }
  ```

- **終了コードで判定を伝えない。** フックをシェル経由で起動し、0 以外の終了コードを区別しないハーネスがある。
- 読めない入力や内部の失敗では拒否しない。壊れたガードが作業を止めないようにする。

### 5.2 スクリプトの契約（文脈を足すフック）

`session-start`、`prompt-submit`、`subagent-start`、`after-tool` のフックは、エージェントの文脈に文章を足せる（`subagent-start` で足した文章は、そのサブエージェントの文脈に入る）。

Antigravity のツールの後のフックは、文脈に文章を足せない。Antigravity では、アダプターが足す文章を会話ごとに預かり、次のモデル呼び出しの前に渡す（`features.md` §6.5）。そのため、モデルに届くのは次の呼び出しで、同じツールの結果の直後ではない。`before-tool` のフックが出した `additionalContext` も、同じ経路で渡る。

- 入力は標準入力の JSON。セッションの識別子は `session_id` に、作業ディレクトリは `cwd` にある。`prompt-submit` では、送られた文章が `prompt` にある。`session-start` では、始まり方が `source` にある（文脈の圧縮の直後は `compact`。ほかの値はハーネスによる）。
- 足すものが無いときは、何も出力せず終了コード 0 で終わる。
- 足すときは、終了コード 0 で、標準出力に次の JSON を 1 つ出す。`hookEventName` は、入力の `hook_event_name` をそのまま返す。

  ```json
  {
    "systemMessage": "<ユーザーに見せる 1 行（任意）>",
    "hookSpecificOutput": {
      "hookEventName": "<入力の hook_event_name>",
      "additionalContext": "<エージェントの文脈に足す文章>"
    }
  }
  ```

- **上に無いキーを出さない。** 知らないキーを受け取ると、そのフックの実行を失敗として扱うハーネスがある。特定のハーネスだけが持つ出力を使いたいときは、そのハーネスの層（`harnesses/<harness>/extensions/<pack>/`）に置く。
- 内部の失敗でも終了コード 0 で終わる。フックの失敗でセッションの開始やプロンプトの送信を止めない。
- フックには時間の上限があり、ハーネスごとに違う（30 秒のハーネスがある）。時間のかかる処理は、上限で打ち切られても次の実行で続きができるように書く。

### 5.3 スクリプトの契約（ターンの終了時）

`stop` のフックは、エージェントがターンを終えるのを差し戻せる。

- 入力は標準入力の JSON。ターンの最終メッセージは `last_assistant_message` に、セッションの記録のパスは `transcript_path` に、このフックがすでに 1 回差し戻したあとの停止かどうかは `stop_hook_active` にある。
- 終えさせるときは、何も出力せず終了コード 0 で終わる。
- 差し戻すときは、終了コード 0 で、標準出力に次の JSON を 1 つ出す。理由はエージェントへ返り、エージェントは同じターンを続ける。

  ```json
  {
    "decision": "block",
    "reason": "<理由と、何をし直すか>",
    "systemMessage": "<ユーザーに見せる 1 行（任意）>"
  }
  ```

- 差し戻しは、ハーネスがフックの名前を出さない表示（Claude Code のデスクトップでは「stop hook problem」）で人に見える。失敗と読まれないよう、どのガードが何をしたかを `systemMessage` に書く。
  `systemMessage` は Claude Code と Codex のどちらでも全フック共通の出力（Codex は実行ファイルの出力の定義で確認）。

- **`stop_hook_active` が真のときは、必ず終えさせる。** 差し戻しを繰り返すと、エージェントが止まれなくなる。
  この値は、どのガードが差し戻したかに関わらず真になる。つまり、1 回の停止で差し戻せるのは 1 回で、やり直しの応答はどのガードも検査しない。
- 同じ停止を複数のパックのフックが差し戻すことがある。フックは互いを待たずに走り、それぞれの理由が別々にエージェントへ届く（Claude Code で実測）。
  ほかのフックの結果を前提にした判定を書かない。
- 終了コードで判定を伝えない（§5.1 と同じ理由）。読めない入力や内部の失敗では差し戻さない。
- セッションの記録の形はハーネスごとに違う。記録を読むスクリプトは、知っている形だけを読み、知らない形の行は読み飛ばす。読める形と、それを確かめた方法を、パックの README に書く。

### 5.4 スクリプトの契約（ターンの失敗時）

`turn-failure` のフックは、API のエラーでターンが止まったことを知るだけで、何も差し戻せない。

- 入力は標準入力の JSON。セッションの識別子は `session_id` に、ハーネスが失敗をどう呼んだかは `error`（`overloaded`、`server_error`、`rate_limit` など）に、詳細は `error_details`（無いことがある）にある。`last_assistant_message` には、エージェントの発言ではなく、ハーネス自身のエラー行が入る（Claude Code で実測）。
- 何も出力せず、終了コード 0 で終わる。
- このイベントのあとに `stop` のフックは走らない（実測）。ターンの終了を数える処理は、両方を見る。

### 5.5 標準入出力の文字コード

入力は UTF-8 で届くが、Windows では標準入出力の既定がシステムのコードページになる。そのまま読むと、日本語が別の文字に化けて判定を誤る。入力はバイト列として読んで UTF-8 で復号し、出力は ASCII の範囲に収める（JSON のエスケープに任せる）。

### 5.6 スクリプトの契約（セッションの終了時）

`session-end` のフックは、セッションが終わることを知るだけで、何も差し戻せず、文脈も足せない。終わるセッションが持っていたもの（リースや存在の記録など）を片付けるのに使う。

- 入力は標準入力の JSON。終わるセッションの識別子は `session_id` に、作業ディレクトリは `cwd` に、終わり方は `reason` にある（値はハーネスによる。Claude Code では、会話を消したときが `clear`、ほかに `logout`、`prompt_input_exit`、`other` など）。
- **識別子は入力の `session_id` を優先する。** 会話を消して同じプロセスで新しいセッションを始めるハーネスでは、フックの環境変数が、終わるセッションではなく次のセッションの識別子を指していることがある（確かめていない）。環境変数は、入力に識別子が無いときの予備にする。
- 入力の形はハーネスごとに違いうる。知っている名前の値だけを読み、無い値や形の違う値は「無い」として扱う。
- 何も出力せず、終了コード 0 で終わる。内部の失敗でも終了コード 0 で終わる（標準エラーに 1 行書いてよい）。フックの失敗でセッションの終了を止めない。
- 速く終わる。セッションの終了時のフックには、短い時間の上限が掛かるハーネスがある。プロセスを何段も起こさず、ネットワークやほかのプロセスを待たない。
- **異常終了・強制終了では走らない。** 片付けをこのフックだけに頼らず、期限など、フックが走らなくても最後には解ける仕組みと組み合わせる。
- 発火する場面はハーネスごとに違う。Claude Code では、会話を消したとき（`/clear`）と正常な終了で走る（`reason` の値による。実際のセッションでの発火は確かめていない）。Codex で、会話を消したとき・新しい会話を始めたときに走るか、入力の形が同じかは確かめていない。

## 6. ハーネスについての知識

パックのスクリプトに、ハーネスの実行ファイル名や環境変数の名前を書かない。スクリプトが「どのプロセスがエージェントか」のようなハーネスの事実を必要とするときは、次のようにする。

1. 事実そのものは `harnesses/<harness>/harness.json` に書く。

   ```json
   {
     "session": {
       "processNames": ["<エージェントの実行ファイル名>"],
       "shellPidVariable": "<シェルツールのプロセスへ PID を伝える環境変数の名前>",
       "shellSessionIdVariable": "<起動したプロセスへセッションの識別子を伝える環境変数の名前>",
       "recordsDirectory": "<稼働中のセッションごとの JSON 記録を置くフォルダ（ハーネスのディレクトリからの相対パス）>"
     },
     "memory": {
       "directories": ["<エージェントがセッションをまたいで覚えておくメモを置くフォルダ（ハーネスのディレクトリからの相対パス）>"]
     }
   }
   ```

   `memory.directories` のパスは、区切りの 1 つを丸ごと `*` にすると「その位置のすべてのフォルダ」を表す（プロジェクトごとにフォルダを持つハーネスのため）。

2. スクリプトは、ランチャーが設定する環境変数（`ADF_SESSION_PROCESS_NAMES`、`ADF_SESSION_PID_VARIABLES`、`ADF_SESSION_ID_VARIABLES`、`ADF_SESSION_RECORD_DIRECTORIES`、`ADF_MEMORY_DIRECTORIES`）から読む。変数が無いときは「分からない」として扱い、推測で埋めない。

使えるキーは上のものだけ。新しい種類の事実が要るときは、キーと環境変数を `deploy/` に足してから使う。

## 7. テスト

- パックのテストは `plugins/<pack>/tests/` に置き、ハーネスも開発環境も起動せずに走るようにする。
- Python は `unittest`、TypeScript と JavaScript は Node 標準のテストランナー（`node:test` と `node:assert`）を使う。
- `core/`（§2.5）のモジュールは、表示側に埋め込まれる前に、ここで単体として確かめる。表示側のテストは、それに加えて、埋め込んだあとの結び付きを確かめる。
- `core/` の TypeScript が、拡張子なしの相対パスでほかのモジュールを import している場合（バンドラーが受け付ける書き方）は、`tests/support/resolve-ts.mjs` を読み込ませて走らせる。拡張子なしの指定は、同じ名前の `.ts`、無ければ `.js` に解決する。
- 開発環境のプラグインのコードを読み込むテストは、ソースではなく、デプロイが生成する配置に対して走らせる（取り込んだ `vendored-modules` はソースに無い）。配置は、Paseo なら `environments/paseo/tools/lay_out_plugins.py`、VS Code なら `environments/vscode/tools/lay_out_extensions.py` が一時フォルダへ作る。
- Python ではないテスト（Node のテスト、`verify_*.js`、シェルのテスト）から Python を起動するときは、環境変数 `ADF_TEST_PYTHON` のコマンドを使い、無ければ `python` を使う（`process.env.ADF_TEST_PYTHON || 'python'`、`"${ADF_TEST_PYTHON:-python}"`）。`python` と決め打ちしない（素の Ubuntu や macOS には `python3` しかない）。`tests/run_all.py` は、自分を動かしている Python をこの変数に入れて走らせる（§7.1）。Python のテストの中から起動するときは `sys.executable` を使う。製品のスクリプトが使う `ADF_PYTHON`（§2.2）は、テストの土台には使わない（変数の有無で動きが変わることを確かめるテストがあるため）。

```bash
python -m unittest discover -s tests/deploy
python -m unittest discover -s tests/repository
python -m unittest discover -s plugins/<pack>/tests
node --test plugins/<pack>/tests/<name>.test.ts
node --test plugins/<pack>/tests/<name>.test.js
node --import ./tests/support/resolve-ts.mjs --test plugins/<pack>/tests/<name>.test.ts
```

ハーネス固有の拡張（§3.3）のテストは、そのハーネスのテスト機構で走らせる。Claude Code の拡張モジュールは、生成したプラグインのフォルダで `claude plugin test .` を実行する。純粋な関数だけを確かめるテストは、ハーネスが提供するテスト用モジュールを差し替えれば Node 標準のランナーでも走る。

```bash
node --import ./harnesses/claude/tests/support/resolve-ts.mjs --test harnesses/claude/extensions/<pack>/tests/<name>.test.ts
```

ハーネスの層のモジュール（`harnesses/<harness>/core/<pack>/`）のテストは、`harnesses/<harness>/tests/<pack>/` に置く。パックの `core/` と同じく、ハーネスも開発環境も起動せずに走るようにする（ホームフォルダや環境変数は引数で差し替える）。

```bash
node --import ./tests/support/resolve-ts.mjs --test harnesses/<harness>/tests/<pack>/<name>.test.ts
```

`tests/repository` は、正本全体が検証を通ることと、追跡対象のファイルに個人や PC を特定する情報（ホームディレクトリのパス、メールアドレス、個人の禁止語）が無いことを確かめる。禁止語は `~/.adf/config/publication-denylist.txt` に 1 行 1 語で書く（個人のファイルなのでリポジトリには置かない）。

### 7.1 まとめて走らせる

上のテストは `tests/run_all.py` がまとめて走らせる。対象は手で並べず、`tests` フォルダの下を走査して見つける（`test_*.py` のフォルダ、`*.test.ts` などの Node のテスト、`test_*.sh`、`verify_*.js` / `verify_*.py`）。

```bash
python tests/run_all.py                    # すべて
python tests/run_all.py --list             # 走らせる対象と外す対象を出すだけ
python tests/run_all.py plugins/<pack>     # 指定したパスの下だけ
```

- ハーネスのログイン、UE、ハーネス自身のテスト機構など、リポジトリの外のものが要るテストは、`tests/run_all.py` の `EXCLUDED_TESTS` に理由つきで書いて外す。外したファイルは実行のたびに理由つきで出る。どのファイルにも当たらなくなった項目があると、何も走らせずに失敗する。
- 終了コードが 0 でも、テストを 1 件も報告しなかった対象は失敗として扱う。
- まだコミットしていないパックのテストも、作業ツリーにあれば走査で拾われる。
- 走らせる対象には、`tests/run_all.py` を動かしている Python（`sys.executable`）を `ADF_TEST_PYTHON` で渡す。呼び出し元が設定していれば上書きしない。使う Python は計画の表示に出る。`python` の無い PC でも、`python3 tests/run_all.py` で全体が走る。

GitHub Actions（`.github/workflows/ci.yml`）は、push と pull request のたびに、Windows の上で `validate` とこのスクリプトを走らせ、別のジョブで gitleaks が履歴全体の秘密情報を走査する。新しいテストは、外さずに走る形（ハーネスも開発環境も起動しない形）で書く。`EXCLUDED_TESTS` に足すのは、リポジトリの外のものがどうしても要るときだけにする。

## 8. 開発環境の拡張

開発環境（ADE / IDE）に固有の表示と接続は `environments/<environment>/` に置く。パックに依存してよいが、パックの側から参照してはならない。

### 8.1 Paseo

```text
environments/paseo/
├── plugins/<id>/            # Paseo プラグイン 1 つ（フォルダ名はプラグインの ID）
│   ├── paseo-plugin.json    # Paseo のマニフェスト。`id` はフォルダ名と同じ
│   ├── package.json         # 依存と、型チェックのスクリプト（`typecheck`）
│   ├── imports.json         # ほかの場所から取り込むもの（無ければ不要）
│   └── index.server.ts、index.client.tsx、server/、client/、shared/
├── shared/<name>/           # 複数の Paseo プラグインが使うコード
├── tests/                   # プラグインのコードのテスト（生成後の配置に対して走る）
└── tools/                   # 手で走らせる道具
```

- プラグインは `paseo plugin init` が作る形のまま書く。ADF 独自の記法は無い。
- 依存を固定するファイル（`package-lock.json`）は置かない。
- `node_modules/` と `vendored-modules/` は生成物で、Git の管理に入れない。
- プラグインの `shared/` は、Paseo が画面側とデーモン側で共用する 1 つの束にまとめるので、`node:` のモジュール（`node:fs` など）を import するファイルを置けない（置くと `plugin source install` がビルドで失敗する）。`shared/` の部品を daemon 側のファイル操作と一緒に配るときは、純粋な部分だけを `shared/vendored-modules/` へ 1 ファイルずつ、ファイル操作を含むフォルダは `server/vendored-modules/` へ取り込む（例: `plugin-settings` の `imports.json`）。
- 画面の文言（ボタン、ラベル、プレースホルダー、エラーや状態のメッセージ、見出し、通知、コマンドの項目名）は、指定が無ければ英語で書く。Paseo 本体の画面が英語なので、ほかの言語の文言が混ざると浮く。生成した本文や、プロジェクトの文書から引いた内容は文言ではないので、対象にしない。

### 8.2 VS Code

```text
environments/vscode/
├── extensions/<name>/       # VS Code 拡張 1 つ（フォルダ名は `package.json` の `name`）
│   ├── package.json         # VS Code のマニフェスト。`publisher` と、3 つの数の `version` が要る
│   ├── imports.json         # ほかの場所から取り込むもの（無ければ不要）
│   └── extension.js ほか
├── profiles/<layer>/        # プロファイルのレイヤー。`common` がすべてのレイヤーの土台
│   └── extensions.json      # `marketplace`（マーケットプレイスから入れる拡張）と `local`（このリポジトリの拡張）
├── packs/<pack>/            # VS Code に結び付くパック（§8.4）
├── tests/                   # 拡張の回帰チェック（生成後の配置に対して走る）
└── tools/                   # 手で走らせる道具
```

- レイヤーは `common` の上へ重ねる。
- レイヤーは拡張の一覧だけを持ち、`settings.json` と `keybindings.json` を置かない（`validate` がエラーにする）。設定とキーバインドは利用者のもので、配備したい利用者は `~/.adf/config/vscode/<layer>/` に置く（`docs/deploy.md` §4.6）。拡張が動くのに要る設定は、拡張が自分のマニフェストで宣言する（カスタムエディタの `priority` など）。
- レイヤーのファイルには `//` のコメントを書いてよい。
- `extensions.json` の各項目は `id` と、入れる理由の `why` を持つ。
- 拡張の `version` は、ソースでは動かさない。VS Code は同じ版の拡張を入れ直しても古い方を使い続けるので、デプロイが、導入済みの版より 1 つ先の版でパッケージする（`docs/deploy.md` §4.6）。
- 公開できない資産（他社のロゴなど）は置かない。ユーザーが手元に置き、`local:` で取り込む（§8.3）。無くても拡張が動くように書く。

### 8.3 取り込みの宣言（imports.json）

パックや共有フォルダのコードを使うプラグインと拡張は、複製を自分のフォルダに持たず、取り込み元を宣言する。デプロイが、生成するプラグインと拡張へ複製する。
開発環境のプラグイン・拡張（§8.1、§8.2）と、ハーネス固有の拡張（§3.3）が、同じ書き方で宣言する。

```json
{
  "imports": [
    { "to": "server/vendored-modules/unreal-toolbox/build-status.js", "from": "pack:unreal-toolbox/core/build-status.js" },
    { "to": "server/vendored-modules/service-status", "from": "pack:service-status/core" },
    { "to": "server/vendored-modules/service-status/local/hookInstaller.js", "from": "harness:claude/core/service-status/local/hookInstaller.js" }
  ]
}
```

| `from` の先頭 | 指す場所 |
|---|---|
| `pack:` | `plugins/`（続けて `<pack>/<パック内のパス>`） |
| `shared:` | その開発環境の `shared/`。開発環境のプラグイン・拡張だけが使える |
| `harness:` | `harnesses/`（続けて `<harness>/core/<pack>/...`）。特定のハーネスに結び付く取り込みであることが、この 1 行で分かる |
| `local:` | ユーザーデータ領域の `assets/`（`~/.adf/assets/`）。リポジトリに入れられない資産を、ユーザーが手元に置く場所。開発環境のプラグイン・拡張だけが使える |

- `from` はファイルでもフォルダでもよい。フォルダは中身ごと複製される。
- `to` は、プラグインのフォルダ（ハーネス固有の拡張では、パックのルート）からの相対パスで、`vendored-modules` という名前のフォルダの中でなければならない。プラグインのコードは、その場所から相対パスで import する。
- `vendored-modules` という名前のフォルダは、正本としては読まれない（置いてあっても複製されない）。Git でも追跡しない。
- 宣言は上から順に複製され、後のものが前のものを上書きする（フォルダを取り込み、その中の 1 ファイルを別の場所のもので差し替えられる）。
- 取り込み元を変えると、それを取り込むプラグインは次の適用で作り直される。
- `local:` の取り込み元が手元に無いときは、その 1 件を飛ばして生成し、適用の計画に note として出す。エラーにはしない。

### 8.4 開発環境に結び付くパック

エージェントが使うスキルやスクリプトのうち、1 つの開発環境にしか意味を持たないもの（例: VS Code のワークスペースを整えるスキル）は、
`environments/<environment>/packs/<pack>/` に、`plugins/<pack>/` と同じ形で置く。

- 規約は §2〜§7 がそのまま当てはまる（中立の表記、ハーネス固有の語の禁止、overlay は `harnesses/<harness>/overlays/<pack>.json`）。
- パックの名前は、`plugins/` のパックと合わせて一意でなければならない。
- `plugins/` のパックへは、§2.2 の参照とランチャー経由の実行で依存してよい。`plugins/` のパックの側からは参照しない。

### 8.5 状態の持ち主

開発環境の拡張は表示側であり、ほかの部品が持つファイルを**読むだけ**にする。書き換え・追記・削除は、そのファイルの持ち主の手順を通す。
持ち主とは、そのファイルを最初に書き、形式を決めている部品（パックのスクリプト、ハーネス固有の拡張）のこと。
開発環境の拡張が、パックの `core/` を動かす接続層として書く場合もある（例: `auto-resume` の再開を Paseo の上で実行するプラグイン。書く内容は `core/` が決め、拡張はファイルの読み書きだけを受け持つ）。その場合の持ち主は、その接続層。

| 表示側がしたいこと | 通す先 |
|---|---|
| 持ち主のスクリプトが書く記録を変える（例: 止めたビルドを「取り消し」と記録する） | 持ち主のパックのスクリプトを、ランチャー経由で実行する（例: `unreal-toolbox` の `scripts/stop_build.py`） |
| 持ち主が書く記録へ、表示側の結果を足す（例: Q&A ログの行へ解説を足す） | 持ち主のパックの `core/` にある書き込み手順を取り込んで呼ぶ（例: `question-assist` の `core/qa-log.ts` の `annotateRecord`）。表示側は、ファイルの読み書きだけを受け持つ |
| 古くなった記録を片付ける | しない。片付けは持ち主が行う |

- パックが持つ状態は、ユーザーデータ領域の `state/<pack>/` に、設定は `config/<pack>.json` に置く
  （例: `~/.adf/state/auto-resume/sessions/<セッション ID>.json`、`~/.adf/config/lightweight-router.json`）。
  置き場所と形は、パックの `core/` に定義し、書く側も読む側もそれを取り込んで使う。
- 片付けは、持ち主のパックのスクリプトに置く（例: `lightweight-router` の `scripts/prune_sessions.py`）。
  書く側がファイルを消せない場合（ハーネスの拡張モジュールにファイルを消す手段が無いなど）は、書く側がそのスクリプトをランチャー経由で実行する。
- パックがプロジェクトに置くファイルの場所を変えたとき（§1）、旧い場所の片付けも持ち主が行う。持ち主のスクリプトが、読み書きのついでに旧い場所のものを新しい場所へ移し、新しい場所にすでにあれば旧い場所のものを消す。
  旧い場所だけを読む部品（以前の版が生成したエディタのタスクなど）が残っている間は、旧い場所のものを消さずに写す。読む側は新しい場所を先に読み、無いときだけ旧い場所を読む。
  書く側は新しい場所にだけ書く。旧い場所のフォルダ自体（ハーネスの設定フォルダ）は消さない。
- 表示側が自分のためだけに持つ状態（最後に使った入力、見たことのある項目の一覧など）は、ユーザーデータ領域の
  `state/<environment>/<拡張の id>/` に置く（例: `~/.adf/state/paseo/unreal-build/test-patterns.json`）。
  ハーネスや開発環境の設定フォルダ、プロジェクトの中には置かない。
- 複数の表示が共有するキャッシュ（例: 利用量の取得結果。VS Code の拡張と、ターミナルの帯が共有する）は、
  ユーザーデータ領域の `state/<名前>/` に置く（例: `~/.adf/state/usage/claude.json`）。
  どの表示も、取得の前に申告を書いてから取得する取り決めを守り、同じ取得を重ねない。
- ユーザーデータ領域は、環境変数 `ADF_HOME`、無ければホームディレクトリの `.adf`。
