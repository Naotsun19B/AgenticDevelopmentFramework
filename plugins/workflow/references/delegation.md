# 外部への移譲

workflow の一部の作業は、利用者の設定に応じて、いま動いているエージェントとは別のエージェント（別プロセス）へ渡せる。相手を選んで起動するのは peer パックで、workflow の側は分野と方針だけを持つ。設定が無いとき・渡せないときは、自分の側で行う。

## 分野と使用箇所

| 分野 | 使う場所 | 渡す相手と内容 | 渡さないときの経路 |
|---|---|---|---|
| 第二意見 | discuss-draft Step 5 / finalize-draft Step 4 | 外部のレビュアーが第二意見を出す | `{{adf:role code-review:adversarial-critic}}` が第二意見を出す（code-review パックが無いときは自己レビュー） |
| `build` | implement 5.2 の非 UE ビルド検証 | 外部の作業者がビルドと最小修正を行う | lead がシェルで実行し、失敗は impl-worker へ差し戻す |
| `test` | test Step 3 の `コマンド実行` / `コード確認` | 外部の作業者がグループ単位で実行して結果を返す | test スキル自身が実行する |
| `fix` | test Step 4 の小修正（範囲が明確な 1〜2 ファイル） | 外部の作業者が修正する | test スキル自身が修正する |

UE のビルド（`{{adf:role unreal-toolbox:builder}}`）と AutomationTest（`{{adf:role unreal-toolbox:automation-test-runner}}`）は対象外で、設定に関わらず常にその役割へ委譲する。

`quick-fix`（Direct ルート）は、Step 3 で implement 5.2 を通るので、`build` だけ設定に従って渡す。テスト（Step 4）は項目が少なく、渡す手間のほうが大きいので、設定に関わらず自分で行う（`test` と `fix` の判定はしない）。

## 相手のパックが無いとき

| 無いパック | 第二意見 | `build` / `test` / `fix` |
|---|---|---|
| peer | 判定が `role (the peer pack is not installed)` になり、adversarial-critic が担う | 判定が `self (the peer pack is not installed)` になり、自分の側で行う |
| code-review | 判定のコマンド自体が失敗する。design-critic も adversarial-critic も無いので、各スキルの「design-critic が使えない環境」の決まりに従い、自己レビューで代える | 影響しない |

## 第二意見

第二意見を誰が担うかは、code-review パックの設定で決まる（`{{adf:skill code-review:second-opinion}}` で表示・変更する。実体は peer パックの用途 `opinion`）。workflow の側に別の設定は無い。

```bash
{{adf:run code-review:scripts/second_opinion.py}} provider --host {{adf:harness}}
```

- 出力が **`external <名前>` のときだけ**外部のレビュアーへ頼む。依頼文は、同じスクリプトの `run --host {{adf:harness}} --project-root "<プロジェクトルート>"` へ標準入力で渡す。外部のレビュアーは会話を見ていないので、対象の絶対パスと、答えてほしいことを依頼文に書く
- 外部のレビュアーの指摘は、出力の `--- last message ---` の下を読む。`log:` の行は実行の記録の場所で、レビューの報告に添える
- それ以外（`role (...)`・コマンドの失敗）は、反証役の adversarial-critic が担う。code-review パックが無いときは前節のとおり
- 第二意見が失敗・タイムアウトした場合（終了コードが 0 でない、出力の 1 行目に `stopped after` がある）は、やり直さずにスキップして報告に 1 行添える（レビューは design-critic の結果で成立させる）

## 外部の作業者（build / test / fix）

### 判定のしかた

その分野の作業に入る直前に 1 回実行する（ラウンドの冒頭でまとめて判定しない。途中でユーザーが設定を変えたら次の判定から従う）:

```bash
{{adf:run workflow:scripts/delegation.py}} worker <分野> --host {{adf:harness}}
```

- 出力が **`external <名前>` のときだけ**外部の作業者へ渡す
- それ以外（`self (<理由>)`・コマンドの失敗）はすべて自分の側の経路を取る
- 判定結果は完了報告に分野ごとに 1 行残す（例: `移譲: build=external codex, test=self (the use 'workflow-test' is off)`）。後から「なぜ渡さなかったか」を追えるようにする

### 共通ルール

- 呼び出しは次の形で、実行パケット（Goal / Scope / Constraints / Steps / Output Required）を標準入力で渡す。`## Steps` は任意で、手順が決まっている依頼（検証コマンドの順など）だけに書く。無ければ節ごと省く
- Scope のうち外部の作業者が変えてよいパスを、`--scope` で 1 つずつ渡す（プロジェクトルートからの相対パス。フォルダならその下すべて）。ファイルを変えない依頼（`test`）では渡さない

  ```bash
  {{adf:run workflow:scripts/delegation.py}} run <分野> --host {{adf:harness}} --project-root "<プロジェクトルート>" --scope "<変えてよいパス>" << 'WORK_PACKET'
  ## Goal
  <達成すること（1〜2 文）>
  ## Scope
  <対象のファイル・コマンド>
  ## Constraints
  <してはいけないこと>
  ## Steps
  <決まった手順（任意）>
  ## Output Required
  <返してほしいもの>
  WORK_PACKET
  ```

- 2 分を超えうるので、バックグラウンドで実行して完了を待つ。**依頼の間は、同じ作業ツリーを自分で編集しない**
- 出力は次の形で返る:

  ```text
  peer: <名前> (write, exit <終了コード>[, stopped after <秒> s without output])
  log: <記録のフォルダ>
  --- last message ---
  <外部の作業者の最後の応答（Output Required への答え）>
  --- changes ---
  <依頼の前後で変わったファイルの要約>
  ```

  - 外部の作業者の報告は `--- last message ---` の下を読む
  - **実際に変わったファイルは、報告ではなく `--- changes ---` の要約で確かめる**（`changed: <件数> file(s)` と、ファイルごとの `M` / `A` / `D` / `~`）。`outside scope:` の行があれば `--scope` の外の変更、`HEAD moved:` の行があれば外部の作業者がコミットした
  - `log:` の行は実行の記録の場所で、完了報告の移譲の行に添える
- 外部の作業者は、peer パックの設定にある書き込みの引数で起動される。プロジェクトのフォルダの外へ書き込む作業（エンジンのフォルダへ書くビルドなど）は渡さない
- どの依頼にも、Constraints に「コミットしない」を入れる
- **コードを書き換えうる依頼**（`build` / `fix`）には、Constraints に次の 2 行を必ず入れる。外部の作業者は書き込み前の規約チェックを経由せず、規約のキャッシュも自分からは読まないため:
  - 「コードを書き換える前に `.agents/code-style/rules/*.generated.md`（このディレクトリが無ければ旧い場所の `.claude/code-style/rules/*.generated.md`）を全て読み、その規約に従って書くこと」
  - 「どちらのディレクトリも存在しない場合は既存コードのスタイルに合わせること」
- 外部の作業者の書き換えは規約チェックを通らないので、呼び出し元スキルにあるスタイルの機械判定（implement 5.3 / test Step 4 の 5）は**省略しない**
- 外部の作業者が失敗・タイムアウトした場合は、**その作業を自分の側の経路でやり直す**。失敗に当たるのは次のどれか:
  - 終了コードが 0 でない（`2` = 相手がいない・起動できない、`3` = 同じリポジトリでほかの作業依頼が動いている、`124` = 出力が無いまま上限を超えて止められた、それ以外は相手の失敗）
  - 最後の応答が実行パケットの Output Required を満たさない
  - `--- changes ---` に `outside scope:` か `HEAD moved:` がある、またはファイルを変えない依頼で変更がある
- 外部の作業者の変更は、失敗のときも自動で戻さない。変わったファイルを完了報告に明記し、自分の側の経路はその状態から続ける

### 設定

設定は利用者ごとに 1 つで、`{{adf:skill workflow:set-delegation}}` で表示・変更する。実体は peer パックの用途 `workflow-build` / `workflow-test` / `workflow-fix` で、分野ごとに相手とオン・オフを持つ。何も設定していなければ、どの分野も渡さない。

外部の作業者は、既定では自分自身と同じ種類のエージェントからは使われない。分野ごとに peer パックの設定で許せば、同じ種類のエージェントも選べる（`{{adf:skill peer:settings}}`）。
