# unreal-plugin-release

Unreal Engine のプラグインを、複数のエンジンバージョンでビルドし、zip にまとめ、OneDrive へアップロードして共有リンクを得るまでの、リリース作業のパック。

Windows と、Epic Games Launcher で導入したエンジンを前提にしている（`RunUAT.bat` を使う）。

## 1. 構成

| スキル | 内容 |
|---|---|
| `init` | PC 全体の設定を作る（導入済みのエンジンの検出、作業ディレクトリ）。最初に 1 回 |
| `setup` | プロジェクトごとの設定を作る（対応するエンジンバージョン、ビルド・zip・OneDrive のオプション） |
| `auth-onedrive` | OneDrive の認証（Azure AD の Client ID の登録と OAuth のサインイン） |
| `build` | 登録した全エンジンバージョンで `RunUAT BuildPlugin` を実行し、DLL の import 表を検査する |
| `zip-up` | ビルド済みのプラグインを zip にまとめる |
| `upload` | zip を OneDrive へアップロードし、共有リンクを得る |
| `release` | build → zip-up → upload を通して行う。ビルドが全バージョンで通るまでコードを直す |
| `bump-version` | 次のバージョン番号を決め、関連ファイルを更新して git タグを付ける |

| スクリプト | 役目 |
|---|---|
| `engine_discovery.py` | エンジンの検出と、PC 全体の設定・トークンの読み書き |
| `plugin_cache.py` | プロジェクトごとの設定の読み書きと、`.uplugin` の解析 |
| `build_plugin.py` | `RunUAT BuildPlugin` の実行、Fab 向けの事前検査、import 表の検査の起動 |
| `check_optional_imports.py` | 常時読み込みのモジュールが、無効になり得るプラグインを import していないかの検査 |
| `zip_up_plugin.py`、`cleanup_built_plugins.py`、`package_helpers.py` | zip 化とその前処理 |
| `onedrive_auth.py`、`onedrive_upload.py` | OneDrive の認証とアップロード |
| `pack_calls.py` | ほかのパックのスクリプトの呼び出しと、セッションの識別（§3） |

## 2. このパックが置くファイル

| ファイル | 内容 |
|---|---|
| `<プロジェクト>/.agents/unreal-plugin-release/ue-plugin-cache.json` | プロジェクトごとの設定。以前の版は旧い場所の `.claude/ue-plugin-cache.json` に置いていた。読み書きのたびに `plugin_cache.py` が旧い場所のものを新しい場所へ移す（新しい場所にすでにあれば、旧い場所のものを消す） |
| `<ユーザーデータ領域>/config/unreal-plugin-release.json` | PC 全体の設定。導入済みのエンジン、作業ディレクトリ、追加の探索先、OneDrive の Client ID・表示名・フォルダ |
| `<ユーザーデータ領域>/secrets/unreal-plugin-release.json` | OneDrive のトークン（アクセストークン、リフレッシュトークン、期限）。平文 |

ユーザーデータ領域は、環境変数 `ADF_HOME` が指すディレクトリ。既定ではホームディレクトリの `.adf`。

- **トークンは設定と別のファイルに置く。** 設定の側は、表示しても、ほかの PC へ写しても、Git で追跡しても、トークンが付いてこない。`secrets/` は Git で追跡しない。
- **トークンは `secrets/` からだけ読む。** 設定ファイルに手で書いても使われない。
- **コマンドはトークンを表示しない。** 設定を表示するコマンド（`engine_discovery.py --print-cache` など）は、保存済みのトークンを `<stored>` に置き換えて出す。スキルが実行したコマンドの出力はエージェントの文脈に入るため。
- 一度もサインインしていない PC には、`secrets/` のファイルは作られない。

## 3. ほかのパックとの関係

このパックは単独で動く。次は、相手のパックが導入されているときだけ働く。

| 相手 | 使う場面 | 無いとき |
|---|---|---|
| session-coordination | プラグインのビルドの間、エンジンのインストール先に対するリースを取る。`RunUAT` は UnrealBuildTool のミューテックスを取るので、リースが無いと、ほかのセッションのビルドが UnrealBuildTool の中で見えないまま待たされる | 何も取らずにビルドする |
| unreal-toolbox | `release` の修正でソースファイルを足したり消したりしたあとの、プロジェクトファイルの再生成 | ユーザーに再生成を依頼する |
| debugging | `release` のビルドの修正で、原因を特定する手順 | ログから原因を特定してから直す |
| git-workflow | `bump-version` のあとのコミットの案内 | 案内しない |

- 相手のスクリプトは、ランチャーに名前で頼む（`pack_calls.py`）。ランチャーの所在は、ランチャーが環境変数 `ADF_LAUNCHER` で渡す。ランチャーを通さずに起動したスクリプトは、連携なしで動く。
- `pack_calls.py` は unreal-toolbox の同名のモジュールと同じ内容。パックはほかのパックを import しないので、それぞれが複製を持つ。
- 連携はすべて「使えなければ使わない」で、連携が取れないことを理由にビルドを止めない。

### エンジンのリース

- リースの名前は `engine-build`、対象はエンジンのインストール先（`--shared <エンジン>`）。unreal-toolbox のプロジェクトのビルドが取るものと同じ名前なので、**同じエンジンを使うプラグインのビルドとプロジェクトのビルドは、互いを待つ**。別のエンジンのビルドは待たない。
- 名前は 2 つのパックがそれぞれ持っている（パックどうしは import しない）。片方だけが変わると互いが見えなくなるので、このパックのシナリオテストは、プロジェクトのビルドが使う名前を書き下して照合している。
- セッションがビルドの前から同じリースを持っていた場合（同じエンジンを続けて使うために、自分で取っておいた場合）、ビルドはそのリースの上で動き、終わったときに解放せず、元の期限に戻す。

## 4. ハーネスによる違い

- `setup` などの対話は、質問用のツールの選択肢が 4 個までであることを前提に組んである。質問用のツールが無いハーネスでは、選択肢を応答の本文に示して回答を受ける。
- スキルに事前に許可するツールの一覧は、ハーネスの層（`harnesses/<harness>/overlays/unreal-plugin-release.json`）にある。

## 5. テスト

```bash
python -m unittest discover -s plugins/unreal-plugin-release/tests
```

- import 表の検査、Fab 向けの事前検査、プロジェクトの設定、OneDrive の補助関数のテストは、エンジンもネットワークも使わない。
- `test_release_environment.py` は、設定とトークンの置き場所、トークンが表示されないこと、エンジンのリース（`scenarios/engine_lease_scenario.py`）を確かめる。リースのシナリオは、リポジトリにあるランチャーと session-coordination を一時的なユーザーデータ領域へ置いて、実物どうしで動かす。このパックだけを取り出した状態では飛ばされる。
- 実際の `RunUAT` でのビルド、zip 化、OneDrive へのサインインとアップロードは、このテストには含まれない。
