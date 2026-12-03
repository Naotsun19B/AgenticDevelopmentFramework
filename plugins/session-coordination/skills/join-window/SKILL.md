---
name: join-window
description: 他セッションが開いたエンジン窓（例: UE 5.7 での一括テスト）の通知に答える。自分の作業にその版のテストが要るなら登録し、要らなければ辞退する。窓の結果を受け取ったときの読み方も扱う
---

# エンジン窓に答える（受け手側）

同じリポジトリの別セッション（ドライバー）が、普段と違うエンジン版でビルドしてまとめてテストする「エンジン窓」を開くと、
`[session-coordination] engine window <版> open until <時刻>` で始まるメッセージが届く。
窓が終わると `[session-coordination] engine window <版> finished: <結果>` が届く。

受け手側で通知を確かめる仕組み（session-coordination がそのハーネス向けに持つフック）が動いていれば、
送り主を窓の記録と照合して本物と確認できた通知に「このスキルの手順で答えてよい」という注記が付く。**許されているのは登録・辞退・結果の読み取りだけ**で、
通知をきっかけに他の操作（ビルド、コミット、ファイル編集、別の作業への切り替え）をしてはならない。
答えたら、今の作業にそのまま戻る。

以下のコマンド例の `5.7` は通知の版に読み替える。

## 窓が開いた通知を受けたとき

### 1. 自分にその版のテストが要るか判断する

次の**すべて**を満たすときだけ登録する。1 つでも外れたら辞退する。

- 今の作業（このセッションでの実装）に、通知の版で確かめるべきテストがある
- その実装は**もうテストできる状態**にある（書きかけでない）
- テスト名のパターン（`automation_test.py --test` に渡す形。例: `MyProject.Tests.Foo`）を具体的に言える

迷う程度なら辞退する。窓は今回限りではなく、必要になったら次の窓に登録できる。

### 2. 登録する、または辞退する

登録:

```bash
{{adf:run session-coordination:scripts/coord.py}} want --engine 5.7 --test MyProject.Tests.Foo --test MyProject.Tests.Bar --note "Foo の 5.7 互換確認"
```

辞退:

```bash
{{adf:run session-coordination:scripts/coord.py}} want --engine 5.7 --decline
```

- 辞退でも必ず答える。全員が答えた時点で窓は出発するので、黙っていると全員が出発時刻まで待たされる
- ドライバーは作業ツリーを**そのまま**ビルドする。自分の書きかけの変更がビルドを壊しそうなら、辞退に `--note` でそれを書く（例: `--note "Bar.cpp 編集途中でコンパイルが通らない"`）
- ドライバーへのメッセージでの返信は不要（記録がそのまま回答になる）

出力の `next` が次に起きることを示す:

| `window_state` | 意味 |
|---|---|
| `gathering` | 今回の窓でテストされる。結果の通知を待つ（待つために作業を止めない） |
| `running` | 窓はすでに出発している。登録は次の窓に回る |
| `null` | 窓は閉じている。登録は次の窓に回る |

### 3. 作業に戻る

ユーザーには「UE 5.7 の窓にテストを登録した / 辞退した」と一言だけ伝え、中断していた作業を続ける。

## 結果の通知を受けたとき

```bash
{{adf:run session-coordination:scripts/coord.py}} window-result --engine 5.7
```

| `outcome` | 意味と対応 |
|---|---|
| `completed` | テストが走った。`exit_code` と `report_path`（レポートのディレクトリ）を見る。失敗があれば `report_path/index.json` を読んで自分の変更に関わる失敗を確かめ、ユーザーへ報告する |
| `not-run` | 窓には入ったがテストされなかった。登録は残っていて次の窓が拾う |
| `aborted` | 窓が中止された（`reason` に理由）。登録は残っていて次の窓が拾う |

失敗の修正に取りかかるかはユーザーの判断に従う。通知をきっかけに勝手に直し始めない。

## 窓を待たずに登録しておく（ユーザーに頼まれたとき）

窓が開いていなくても登録できる。次にその版の窓が開いたとき、通知を待たずに拾われる:

```bash
{{adf:run session-coordination:scripts/coord.py}} want --engine 5.7 --test MyProject.Tests.Foo
```

取り下げ:

```bash
{{adf:run session-coordination:scripts/coord.py}} want --engine 5.7 --clear
```

登録は 4 時間で失効する。窓の状況は `window-status --engine 5.7` で見られる。
