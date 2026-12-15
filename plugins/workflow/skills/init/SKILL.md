---
name: init
description: 新規プロジェクトに AGENTS.md（プロジェクト指示ファイル）と .agents/workflow/ の標準骨格をセットアップする。プロジェクト種別（UE/その他）と管理モード（同一リポジトリ/別リポジトリ + シンボリックリンク）を対話で選択し、テンプレートを展開する。
---

あなたはプロジェクト初期化の専門家です。新規プロジェクトに対し、プロジェクト指示ファイル `AGENTS.md` とプロジェクト知識ベース `.agents/workflow/` の標準骨格をセットアップします。

## 指示ファイル名について

- 新規生成するファイル名は **`AGENTS.md`**（複数のハーネスが読む、共通のプロジェクト指示ファイル）
- 既存プロジェクトには、特定のハーネス向けの名前（`CLAUDE.md`）のファイルが残っていることがある。このスキルでは **`AGENTS.md` と `CLAUDE.md` の両方を「既存の指示ファイル」として扱う**
- 以降の手順で `<INSTRUCTION_FILE>` と書いた箇所は、新規作成なら `AGENTS.md`、既存ファイルを残す場合はその既存名を指す

## パス解決ルール（最優先）

- **引数に絶対パスが含まれる場合**: そのパスをプロジェクトルートとして使用
- **引数が絶対パスを含まない場合**: カレントディレクトリ（`pwd`）をプロジェクトルートとする
- 以降の全てのファイル操作を**絶対パス**で行うこと

## このスキルが扱う範囲

セットアップ対象（テンプレート）:

- `AGENTS.md`（プロジェクト憲法・骨格のみ）
- `.agents/workflow/knowledge/overview.md` / `terminology.md` / `repository-layout.md` / `decisions-tbd.md` / `backlog.md` / `work-order.md` / `release-checklist.md`
- `.agents/workflow/knowledge/archives/decisions-archive.md` / `backlog-archive.md`
- `.agents/workflow/adrs/` / `.agents/workflow/features/`（空ディレクトリ、`.gitkeep` 配置）
- UE プロジェクトの場合追加:
  - `.agents/workflow/knowledge/testing-workflow.md`
  - `.agents/workflow/knowledge/module-map.md` / `.agents/workflow/knowledge/modules/`（モジュール構成の文書化）
  - `.agents/workflow/knowledge/versioning-policy.md`（**任意** — Step 4 でユーザーに要否を確認する。`{{adf:skill unreal-plugin-release:bump-version}}` が参照する）
- 種別を問わず任意:
  - `.agents/workflow/specs/README.md`（横断仕様の索引。**既定では置かない** — Step 4 でユーザーに要否を確認する。仕様書の起草は `{{adf:skill workflow:draft-spec}}`）

含めないもの（**勝手に追加しないこと**）:

- `CodingConventions.md`（必要になった段階で別途作成）
- `Releases/` 配下（リリース計画は別スキルで管理）
- 受入テスト系（feature 単位の `checks.md` が代替）

---

## 実行手順

### 1. プロジェクトルートの確定と前提確認

1. プロジェクトルートを決定する（絶対パス）。渡された引数に絶対パスがあればそれを、無ければ（引数が空の場合を含む）カレントディレクトリを使う。渡された引数: `{{adf:arguments}}`
2. プロジェクトルートが存在するかシェルで確認（`ls -d "$PROJECT_ROOT"`）
3. 既存ファイルを確認:
   - `<PROJECT_ROOT>/AGENTS.md` または `<PROJECT_ROOT>/CLAUDE.md` が存在するか
   - `<PROJECT_ROOT>/.agents/workflow/` と旧 `.ai-work/` の双方を確認。既存の場合は `{{adf:reference workflow:document-format.md}}` に従い、別のルートを新設しない。以下の展開例は新規専用。既存への補完は不足ファイルだけを既存の命名・リンクに合わせる。
4. **どちらか一方でも存在する場合**: {{adf:ask}} で以下を確認
   - 「既存の AGENTS.md（または CLAUDE.md）/ .agents/workflow/ が見つかりました。どうしますか？」
   - 選択肢: `中止する` / `既存ファイルを残し、不足分のみ追加` / `既存を上書き`（推奨は「中止する」）
   - 既存が `CLAUDE.md` の場合、「不足分のみ追加」「上書き」のどちらでも `AGENTS.md` を**新たに並置しない**（両方あると `CLAUDE.md` だけを読むハーネスがある）。`AGENTS.md` へリネームするかは、このスキルの完了後に別途ユーザーへ提案する

### 2. プロジェクト種別の判定

{{adf:ask}} でプロジェクト種別を確認:

| 質問 | このプロジェクトの種別は？ |
|---|---|
| 選択肢 1 | **UE プロジェクト** — `.uproject` がある、または UE プラグインリポジトリ |
| 選択肢 2 | **その他** — Web / CLI / ライブラリ / その他言語 |

判定の補助として、`Glob` で `*.uproject` または `*.uplugin` の存在を確認しておく（あれば「UE プロジェクト」を推奨）。

### 3. リポジトリ管理モードの選択

{{adf:ask}} でモードを確認:

| 選択肢 | 内容 |
|---|---|
| **同一リポジトリ**（推奨） | `AGENTS.md` と `.agents/workflow/` をプロジェクトルートに直接作成。プロジェクトの git リポジトリに含めて管理 |
| **別リポジトリ + シンボリックリンク** | `AGENTS.md` と `.agents/workflow/` を**別ディレクトリ**に作成し、プロジェクトルートからシンボリックリンクで接続。プロジェクト本体（Fab 配布物等）に AI 用ドキュメントを含めたくない場合に使う |

「別リポジトリ」を選んだ場合は、続けて以下を質問:

- **外部ドキュメント置き場の絶対パス**: 例 `F:/Documents/MyPlugin-AIDocs/`（存在しなければ作成する）
- **外部ディレクトリで `git init` を実行するか**: はい / いいえ（推奨: はい）

### 4. プロジェクト情報の収集

{{adf:ask}} で以下を確認:

- **プロジェクト名**: 例 `MyPlugin`、`AwesomeCLI`
- **1 行説明**: テンプレの `## このプロジェクト` セクションに入る短い説明（1〜2 行）
- **versioning-policy.md を含めるか**（UE プロジェクトの場合のみ）: バージョンを付けてリリース・配布するプラグイン/プロジェクトなら「含める」を推奨。含めない場合は Step 6 の UE 展開後に `versioning-policy.md` を削除する
- **横断仕様（Specs）を使うか**: 推奨は「使わない」（先頭に置く）。複数のモジュールが同じ形で守るべき振る舞い（エラーコード・応答の形・秘密値の伏せ方など）を、機能の設計や ADR とは別に正本として持ちたい場合だけ「使う」。小さなプロジェクトは機能ごとの設計と ADR で足りる。後から必要になったら、`{{adf:skill workflow:draft-spec}}` の初回に雛形を置ける

### 5. UAIP プラグインの有無検知（UE プロジェクトの場合のみ）

UAIP はプロジェクトの `Plugins/` だけでなく、**エンジン側（Fab / Marketplace 経由）にインストールされていることが多い**。両方を確認する。

1. **プロジェクト側**: `Glob` で `<PROJECT_ROOT>/Plugins/**/UnrealAIIntegrationPlatform.uplugin` を検索
2. **エンジン側**: `.uproject` の `EngineAssociation` からエンジンのルートを調べ、`Glob` で `<ENGINE_ROOT>/Engine/Plugins/**/UnrealAIIntegrationPlatform.uplugin` を検索する（`Marketplace/` 配下のフォルダ名は `UnrealAI<hash>V2` のように変わるので、フォルダ名ではなくファイル名で探す）
   - バージョン番号（例: `5.8`）の場合: `MSYS_NO_PATHCONV=1 reg query "HKLM\SOFTWARE\EpicGames\Unreal Engine\5.8" /v InstalledDirectory`
   - GUID（ソースビルド）の場合: `MSYS_NO_PATHCONV=1 reg query "HKCU\SOFTWARE\Epic Games\Unreal Engine\Builds"` の該当する値
   - Git Bash から `reg` を呼ぶときは `MSYS_NO_PATHCONV=1` を付ける（付けないと `/v` 等がパスに変換されて `Invalid syntax` になる）
3. **有効化の確認**（エンジン側で見つかった場合）: エンジンプラグインは `EnabledByDefault` が無いと既定で無効になる。`.uproject` の `Plugins` に `"Name": "UnrealAIIntegrationPlatform", "Enabled": true` があるか確認する

| 結果 | 判定 |
|---|---|
| プロジェクト側にある、またはエンジン側にあって `.uproject` で有効化済み | `HAS_UAIP=true` |
| エンジン側にあるが `.uproject` で有効化していない | {{adf:ask}} で `.uproject` に追加して有効化するか確認する。有効化する → `.uproject` を `Edit` して `HAS_UAIP=true`、しない → `HAS_UAIP=false` |
| どこにも無い | `HAS_UAIP=false` |

`HAS_UAIP=true` の場合は、`testing-workflow.md` の「UAIP プラグインがインストールされている場合」セクションの冒頭に、検出した場所（プロジェクト側 / エンジン側の `Engine/Plugins/` からの相対位置）とバージョンを 1 行書く（エンジンの絶対パスは書かない）。

展開前に Git の管理下かを確かめ、管理下なら展開予定の各ファイルを `git check-ignore --no-index` で調べる。除外される文書があれば `-v` で対象と規則を示し、展開を止める。別管理なら文書の実体側で確認する。

### 6. テンプレート展開

テンプレートディレクトリ:
- 共通: `{{adf:reference workflow:templates/common}}`
- UE 追加: `{{adf:reference workflow:templates/ue}}`
- 任意（Step 4 で選んだときだけ）: `{{adf:reference workflow:templates/optional/specs}}`

#### 6.1 展開先の決定

| モード | 展開先 |
|---|---|
| 同一リポジトリ | `<PROJECT_ROOT>` |
| 別リポジトリ | ユーザーが指定した外部ディレクトリ |

以降の `<DOCS_ROOT>` は展開先を指す。

#### 6.2 テンプレートのコピーとプレースホルダ置換

シェルで `cp -r` で再帰コピーした後、以下の置換を全 `*.template` ファイルに対して行う:

- `{{PROJECT_NAME}}` → プロジェクト名
- `{{ONE_LINE_DESCRIPTION}}` → 1 行説明

その後、`*.template` 拡張子を削除（`mv foo.md.template foo.md`）。

UE プロジェクトの場合は `templates/ue/` も同様に重ね合わせて展開する。

サンプルのシェルスクリプト（参考、実際は値を埋めて実行）:

```bash
TEMPLATE_ROOT="{{adf:reference workflow:templates}}"
DOCS_ROOT="<決定した展開先>"
PROJECT_NAME="<収集した値>"
ONE_LINE_DESCRIPTION="<収集した値>"

# 共通テンプレートを展開
mkdir -p "$DOCS_ROOT"
cp -r "$TEMPLATE_ROOT/common/." "$DOCS_ROOT/"

# UE プロジェクトなら UE オプションを重ねる
if [ "<IS_UE>" = "true" ]; then
  cp -r "$TEMPLATE_ROOT/ue/." "$DOCS_ROOT/"
  # VersioningPolicy is opt-in (Step 4); drop it when the user declined
  if [ "<INCLUDE_VERSIONING_POLICY>" != "true" ]; then
    rm -f "$DOCS_ROOT/.agents/workflow/knowledge/versioning-policy.md.template"
  fi
fi

# Cross-cutting specs are opt-in (Step 4); the default skeleton has no specs/
if [ "<INCLUDE_SPECS>" = "true" ]; then
  cp -r "$TEMPLATE_ROOT/optional/specs/." "$DOCS_ROOT/"
fi

# プレースホルダ置換 + .template 拡張子の除去
find "$DOCS_ROOT" -name "*.template" | while read -r FILE_PATH; do
  TARGET="${FILE_PATH%.template}"
  sed -e "s|{{PROJECT_NAME}}|$PROJECT_NAME|g" \
      -e "s|{{ONE_LINE_DESCRIPTION}}|$ONE_LINE_DESCRIPTION|g" \
      "$FILE_PATH" > "$TARGET"
  rm "$FILE_PATH"
done
```

`sed` のデリミタは `|` を使う（パスに `/` が含まれるため）。
プロジェクト名や説明にパイプ `|` が含まれる場合は事前にエスケープする。

#### 6.3 UAIP 未導入の UE プロジェクトの場合の調整

UE プロジェクトかつ `HAS_UAIP=false` の場合、`testing-workflow.md` の「UAIP プラグインがインストールされている場合」セクションは残しつつ、文頭に「※ 現時点で UAIP は未導入です。下記は導入後に有効になります」と注記を追加する（`Edit` で追記）。エンジン側にはあるが有効化を見送った場合は「※ UAIP はエンジン側（`Engine/Plugins/` 配下）にありますが、`.uproject` で有効化していません。有効化すると下記が使えます」と書く。

#### 6.4 UE 以外のプロジェクトの場合の TestingWorkflow

UE 以外の場合は、`testing-workflow.md` を展開**しない**。
代わりに、テスト戦略について {{adf:ask}} で 1〜2 問だけ確認し、その回答を `.agents/workflow/knowledge/testing-workflow.md` として最低限の骨格（種別表のみ）を `Write` で作成する。

質問例:
- 「主なテスト種類は？」: `単体テスト中心` / `E2E 中心` / `両方` / `未定`

最低限の骨格例:

```markdown
# testing-workflow.md
> 状態: 初期化

## テストの種別
| 種別 | 実行者 | 対象 |
|---|---|---|
| `コマンド実行` | AI | <!-- TODO --> |
| `コード確認` | AI | <!-- TODO --> |
| `手動確認` | ユーザー | <!-- TODO --> |

## 実行手順
<!-- TODO: プロジェクトのテスト戦略に応じて記述 -->
```

### 7. 別リポジトリモードのリンク作成

モードが「別リポジトリ」の場合のみ実施。

#### 7.1 シンボリックリンクの作成

| 対象 | リンク方式 | 備考 |
|---|---|---|
| `<PROJECT_ROOT>/.agents/workflow` → `<DOCS_ROOT>/.agents/workflow` | **ディレクトリジャンクション** | Windows でも管理者権限不要 |
| `<PROJECT_ROOT>/<INSTRUCTION_FILE>` → `<DOCS_ROOT>/<INSTRUCTION_FILE>` | **ファイルシンボリックリンク** | Windows では **開発者モード** または **管理者権限** が必要。リンク名と実体名は同じにする（`AGENTS.md` → `AGENTS.md`） |

Bash サンプル（Windows / Git Bash 想定）:

```bash
# cmd //c mklink には Windows 形式（C:\... 区切り）の絶対パスをリテラルで書く（$( ) で変換しない）
PROJECT_ROOT_WIN="<プロジェクトルート絶対パス（Windows 形式）>"
DOCS_ROOT_WIN="<外部ドキュメント置き場絶対パス（Windows 形式）>"

mkdir -p "$PROJECT_ROOT_WIN/.agents"
# 1) .agents/workflow を junction で接続（管理者不要）
cmd //c mklink /J "$PROJECT_ROOT_WIN\\.agents\\workflow" "$DOCS_ROOT_WIN\\.agents\\workflow"

# 2) AGENTS.md をファイルシンボリックリンクで接続（要 開発者モード or 管理者）
#    既存プロジェクトで CLAUDE.md を残す場合は両辺の AGENTS.md を CLAUDE.md に読み替える
cmd //c mklink "$PROJECT_ROOT_WIN\\AGENTS.md" "$DOCS_ROOT_WIN\\AGENTS.md"
```

非 Windows 環境（macOS / Linux）の場合は素直に `ln -s` を使う:

```bash
mkdir -p "$PROJECT_ROOT/.agents"
ln -s "$DOCS_ROOT/.agents/workflow" "$PROJECT_ROOT/.agents/workflow"
ln -s "$DOCS_ROOT/AGENTS.md" "$PROJECT_ROOT/AGENTS.md"
```

#### 7.2 ファイルシンボリックリンク失敗時のフォールバック

Windows でファイルシンボリックリンク作成が `アクセスは拒否されました` 等で失敗した場合:

1. 失敗内容をそのままユーザーに報告
2. 以下のいずれかを案内:
   - Windows の **開発者モードを有効化**（設定 → プライバシーとセキュリティ → 開発者向け → 開発者モード）してから再実行
   - スキルを**管理者権限のターミナル**から再実行
3. ユーザーが選択するまでこの段階で停止する（強制的に代替手段で進めない）

#### 7.3 .gitignore への追記

プロジェクトルートの `.gitignore` に以下を追記する（既に記述があればスキップ）:

```
# AI work directory (managed in separate repo)
/AGENTS.md
/.agents/workflow/
```

既存の `CLAUDE.md` を残す場合は `/AGENTS.md` の行を `/CLAUDE.md` にする。
ファイルがなければ新規作成。シェルで existence-check してから `>>` 追記する。

#### 7.4 外部リポジトリの `git init`（指示があった場合）

ユーザーが「はい」と答えた場合のみ:

```bash
cd "$DOCS_ROOT" && git init
```

その後、外部リポジトリ用の `.gitignore` を生成（最低限 OS / エディタ生成物を除外）するかどうか追加で質問してもよい。

### 8. 完了報告

シェルの `ls -la` 等で結果を確認し、ユーザーに以下を報告:

- 展開したファイル一覧（絶対パスで）
- 適用したモード（同一/別リポジトリ）
- 別リポジトリの場合: 作成したシンボリックリンクの種別と結果
- UE プロジェクトの場合: UAIP の検出有無
- 次のステップとして埋めるべき `TODO` プレースホルダの場所（AGENTS.md / overview.md / module-map.md など）

### 9. 次の推奨アクション

完了報告の末尾に以下を提示:

```
【完了】: プロジェクトの初期骨格をセットアップしました

【次のステップ】:
1. <PROJECT_ROOT>/AGENTS.md の「ゴール」「スコープ境界」「絶対に守ること」を埋める
2. <PROJECT_ROOT>/.agents/workflow/knowledge/overview.md の「重要な前提」「コア概念」を埋める
3. 最初の機能着手時に {{adf:skill workflow:discuss-draft}} を起動
4. D-### / B-### が溜まってきたら {{adf:skill workflow:plan-work-order}} で work-order.md に作業順を組む
5. （Specs を置いた場合）<PROJECT_ROOT>/.agents/workflow/specs/README.md の目次に、揃えたい概念を「見立て」で並べ、最初の 1 本を {{adf:skill workflow:draft-spec}} で起草する
```

5 は Specs を置かなかったときは出さない。

---

## 注意事項

- **既存ファイルを問答無用で上書きしない**。必ず {{adf:ask}} で確認する
- **シンボリックリンク作成に失敗した場合は手作業で代替しない**。ユーザーに状況を伝え、開発者モードの有効化等の対処を案内する
- プレースホルダ置換時、ユーザー入力に `|` が含まれる場合は事前にエスケープする
- `.gitignore` への追記は重複を避ける（既存内容を grep して判定）
- テンプレートにない情報を勝手に埋めない（AGENTS.md の各セクションは `TODO` のまま残す。ユーザーが手動で or 後続スキルで埋める）
- 既存の `CLAUDE.md` があるプロジェクトに `AGENTS.md` を並置しない（両方あると `CLAUDE.md` だけを読むハーネスがあり、AGENTS.md は無視される）
