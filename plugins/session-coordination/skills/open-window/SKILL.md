---
name: open-window
description: 普段と違うエンジン版（例: UE 5.7）でテストするとき、同じリポジトリの他セッションにも声をかけ、1 回のビルドでまとめてテストする「エンジン窓」を開いて回す
---

# エンジン窓を開く（ドライバー側）

普段のエンジンとは別の版でビルドしてテストするとき、同じリポジトリで動いている他のセッションにも
「その版でテストしたいものがあれば一緒に回す」と声をかけ、**ビルド 1 回（と戻しのビルド 1 回）で全員分のテストを済ませる**。
セッションごとにエンジンを切り替えてビルドし直すと、そのたびにツリー全体の再ビルドが走るため。

**ユーザーが明示的に頼んだときだけ使う。** 自分の判断で窓を開かない。

窓を開いたセッションが**ドライバー**になり、ビルド・全員分のテスト・結果の通知までを受け持つ。
ビルドとテストは unreal-toolbox の `build.py` / `automation_test.py` で行う。

## パラメータ

| パラメータ | 説明 | 既定 |
|---|---|---|
| `engine` | テストするエンジン版（例: `5.7`） | 必須 |
| `departs_in` | 他セッションの回答を待つ上限（分）。全員が答えればその時点で出発する | 10 |
| `tests` | 自分のテスト（`automation_test.py --test` に渡すパターン。複数可） | なし |

以下のコマンド例の `5.7` は `engine` に読み替える。

Paseo 内では message スキルが導入済みの場合だけ、手順 2 と 9 の宛先を `paseo_agent_id` とし、そのスキルの手順で送る。
名前への代替送信はしない。Paseo 外ではハーネスのセッション間メッセージ機能が利用できるときだけ名前で送る。
その機能が無ければ、声をかける手順（2 と 9）は飛ばし、ユーザーに「他のセッションへは伝えられない」と報告する。

## 手順

### 1. 窓を開く

```bash
{{adf:run session-coordination:scripts/coord.py}} window-open --engine 5.7 --departs-in 10
```

| 結果 | 意味と対応 |
|---|---|
| 終了コード 0、JSON が出る | 開けた。`bell`（送る文面）と `send_to`（送り先）を使って次へ |
| 終了コード 3 | 同じ版の窓を別セッションが開いている。**自分は窓を開かず**、{{adf:skill session-coordination:join-window}} の手順で自分のテストを登録して待つ |
| 終了コード 0 だが標準出力が空 | 協調が使えない（stderr に理由）。窓は無い。通常どおり自分だけでビルド・テストする |

### 2. ベルを鳴らす

`send_to` の各セッションへ、`bell` の文面を**一字一句そのまま**セッション間メッセージで送る。
Paseo では本文をそのまま message の標準入力に渡す。Paseo 外の受け手側のフックは 1 行目と最終行（`Window record: ...`）を照合するため、前置きを足さない。

- Paseo では `paseo_agent_id`、それ以外では `name` を使う。名前が曖昧ならハーネスの一覧で確認する
- 該当する宛先が空なら送らず、報告に「送れなかった」と残す
- `send_to` が空なら誰もいない。送らずに次へ（待ちも即座に終わる）

### 3. 自分のテストを登録する

自分もテストするなら、他セッションと同じ形で登録する（窓の回収時に一緒に拾われる）:

```bash
{{adf:run session-coordination:scripts/coord.py}} want --engine 5.7 --test MyProject.Tests.Foo --test MyProject.Tests.Bar
```

### 4. 出発を待つ

```bash
{{adf:run session-coordination:scripts/coord.py}} window-wait --engine 5.7
```

**バックグラウンドで起動する。** 出発時刻（既定 10 分後）に必ず終わり、全員が答えればそれより早く終わる。
待っている間に他の作業をしてよい。完了通知で起こされる。

- 終了コード 0 → 出発してよい。`reason` が理由（全員が回答した / 出発時刻になった）
- 終了コード 4 → 窓が無くなっている（誰かが消した等）。状況を報告して終える

### 5. 回収する

```bash
SECONDS=0
while :; do
  {{adf:run session-coordination:scripts/coord.py}} window-collect --engine 5.7
  code=$?
  if [ "$code" != 3 ]; then echo "collect_exit=$code"; break; fi
  if [ "$SECONDS" -ge 1800 ]; then echo "STILL_HELD after 30 min"; break; fi
  sleep 30
done
```

回収はビルドのリースを取り、**窓を閉じるまでツリーを専有する**（ビルドの後、全員のテストが終わるまで他のビルドが割り込まないように）。
別のビルドがリースを持っていれば終わるまで待つので、バックグラウンドで起動する。

- `collect_exit=0` → 出力の `requesters` が今回テストするセッション（`tests` と `note` 付き）。`note` は必ず読む
- `STILL_HELD after 30 min` → 窓を中止する（手順 8 の `--abort`）
- `requesters` が空 → 誰もテストを登録しなかった。ビルドせずに手順 8 で閉じる

### 6. ビルドする

{{adf:skill unreal-toolbox:build}} の手順（エディタ起動チェックを含む）に従い、`--engine-version 5.7` でビルドする
（`{{adf:role unreal-toolbox:builder}}` に任せてもよい。その場合もエンジン版を必ず伝える）。
回収で取ったリースは `build.py` が窓の分として返してくれるので、ビルド後もツリーは窓のもののまま。

- このプロジェクトのエディタが起動していて止められない、またはビルドが失敗した → テストは走らせず、手順 8 で `--abort` する
- ビルドは作業ツリーをそのままコンパイルする。他セッションの書きかけの変更でビルドが壊れた場合も中止として扱い、理由に壊れたファイルを書く

### 7. 依頼元ごとにテストする

`requesters` の 1 件ずつ、`{{adf:role unreal-toolbox:automation-test-runner}}` をサブエージェントとして起動し、
unreal-toolbox の `automation_test.py` を次の引数で実行させる（スクリプトの場所は unreal-toolbox の側が知っているので、
パスの解決はそのサブエージェントに任せる）:

```text
--engine-version 5.7 --test MyProject.Tests.Foo --test MyProject.Tests.Bar --report-path Saved/Automation/Window-5.7-alice
```

**依頼元ごとに実行とレポートを分ける**（失敗がどのセッションの変更によるものか混ざらないように）。依頼元同士は並列にせず 1 件ずつ走らせる。

- `--report-path` は依頼元ごとに固定名で分ける（セッション名や session id の先頭を使う）
- 終了コードとレポートのディレクトリを控える。テストの失敗を**直さない**（他セッションの作業なので、結果を返すだけ）
- `automation_test.py` も窓のリースを返してくれるので、テストの合間にツリーが他へ渡ることは無い

### 8. 窓を閉じる

テストを走らせた依頼元ごとに `--result <session>=<終了コード>=<レポートのディレクトリ>` を付ける:

```bash
{{adf:run session-coordination:scripts/coord.py}} window-close --engine 5.7 --result alice-session-id=0=Saved/Automation/Window-5.7-alice
```

中止するときは理由を付ける:

```bash
{{adf:run session-coordination:scripts/coord.py}} window-close --engine 5.7 --abort "UE 5.7 build failed: Foo.cpp C2664"
```

閉じるとリースが解放され、依頼元ごとの結果が記録される。テストが走らなかった依頼（中止・未実行）は登録が残り、次の窓が拾う。

### 9. 結果を知らせる

`window-close` の出力の `notify` の各要素について、`message` を**一字一句そのまま**セッション間メッセージで送る
（宛先の扱いは手順 2 と同じ）。自分自身の分は含まれない。

## 報告

ユーザーへは次を短く報告する:

- エンジン版、出発の理由（全員回答 / 時刻）、声をかけたセッション数と回答の内訳（登録 / 辞退 / 無回答）
- ビルドの成否
- 依頼元ごとのテスト結果（Total / Passed / Failed とレポートの場所）
- ツリーは今 UE 5.7 でビルドされた状態であること。普段の版に戻すのは次の通常ビルドで、`build.py` が生成コードの削除を自動で行う

## 注意

- 窓は同じ版につき 1 つ。開いたまま放置された窓（出発から 30 分回収されない、または回収後 3 時間閉じられない）は次に開く人が片付ける
- 受け手が答えなくても待つのは出発時刻まで。受け手の権限モードが違うと、メッセージがその人の承認待ちで止まることがある
- 受け手が通知に答えられるのは、受け手のハーネスで通知を確かめるフックが動いているときだけ。動いていない受け手（ヘッドレスのセッションや、その仕組みを持たないハーネス）は、通知を情報として読むだけになる。その場合も、受け手が自分で登録（{{adf:skill session-coordination:join-window}}）すれば窓に入れる
