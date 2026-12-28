# workflow 文書の読み書き

全ルート・全担当で適用する。各手順の PascalCase の名前や「結果」「ステータス」の例は旧形式の例。プロジェクト直下で次を実行し、実際のルートと命名を確認する。既存のファイル名は該当階層の一覧から取得する。

```
{{adf:run workflow:scripts/documents.py}} inspect
```

- 新規は `.agents/workflow/` の下に `knowledge/`、`adrs/`、`features/b-084-example-name/`、必要に応じて `specs/`。全階層のフォルダ・文書は小文字とハイフンで区切る。例は `work-order.md`、`decisions-tbd.md`、`journals/t-101-example.md`。規定名の AGENTS.md、README.md と本文の ID は維持する。
- 既存はルートと命名を別々に判定する。旧ルート `.ai-work/` も同じように使う。既存の実名を読み書きし、新しい機能やファイルは同じ階層の命名に合わせる。リンク先も尊重する。衝突時は両方に書かず、衝突を報告する。権限不足を理由に別のルートを作らない。
- 状態を扱う tasks、checks、decisions、notes はファイル単位で判定する。版指定なしは v1 のまま、その文書の旧手順で更新する。旧プロジェクトの新規ファイルも既存の版に合わせる。新規プロジェクトと移行済みの標準配置で新しく作る状態文書は v2。移行後も旧ファイルを勝手に変換しない。
- v2 は下記の形式を使う。作成時と変更後に必ず次を実行する。エラーがあればその項目を修正して再検証する。未対応の版を旧式で読み直さない。

```
{{adf:run workflow:scripts/documents.py}} validate
```

## 束ねた機能の命名

新しい機能フォルダは、引数と作業順の行を照合し、今回扱う未完了の B 番号を確定してから作る。利用者が範囲を絞った場合はその範囲に限る。重複を除き、番号の小さい順に各番号を最低 3 桁で並べ、先頭だけに `b-` を付ける。題は数字だけの語から始めない。

例として `B-128 / B-123 / B-131` なら `b-123-128-131-example-name`（旧形式は `B-123-128-131-ExampleName`）。単独なら従来どおり `b-123-example-name`。後続コマンドにはフォルダの実名を渡し、本文では各 ID を `B-123 / B-128 / B-131` と書く。既存のフォルダを再開するときは改名しない。

## v2 の記入例

```markdown
---
schema-version: 2
document-type: checks
---

## 動作確認

- [ ] C-001: 通知を確認する
  - status: not-run
  - 期待結果: Fail と表示される
  - 実行結果: 未実行
```

先頭の区切りから閉じる区切りまでの4行を必須とする。document-type はファイルごとに tasks / checks / decisions / notes のいずれか。項目の直後の専用行に status を1つだけ置く。本文・証跡・理由はその後に自由に記載する。状態変更時は status とチェックを同時に更新する。ID は重複させない。

| 対象 | 形式と状態 |
|---|---|
| tasks | `- [ ] T-101: 題名`（ゲートは G-101）。次の行は半角空白2つと `- status: todo`。todo / in-progress / done / on-hold / skipped |
| checks | 上の例。not-run / in-progress / passed / failed / awaiting-manual / on-hold / skipped / out-of-environment |
| decisions | `### DEC-001: 題名` の次の行に字下げなしで `- status: decided`。decided / on-hold / superseded |
| notes | `## 作業`、`## 確認`、`## 判断` に上の各形式を使う。ヘッダーは冒頭に1回だけ |

done と passed だけを `[x]` にする。対象外と環境外は未チェックのまま母数から外す。保留や対象外などに必要な合意・判断番号・理由は従来どおり別行に残す。実行対象の選択、再試行、完了判定にも status を使い、説明や過去の結果で上書きしない。

## 明示的な移行

利用者が対象を指定した場合だけ、対象ルートで `documents.py migrate --dry-run` の出力を確認し、`--apply` で適用する。元の文書はバックアップに残る。外部の指示ファイルや他リポジトリからの参照は別途確認する。旧結果の解釈を人が確認するまで版は維持する。

- Sources・Assets・Originals・Media・Attachments はフォルダ自身までを kebab-case にし、配下の名前と内容を維持する。その他の場所でも Markdown・HTML 以外のファイルは名前と内容を維持する。
- 外部設定・UE アセット等の移行元パスと、保護した Markdown から移動する文書への相対リンクを検出すると、通常の適用を止める。`--apply --accept-references` で、プレビューの `Journal external edit` に挙がったファイルを更新し、残る参照の確認は別途行う。
- 自動更新するのはルートの `AGENTS.md`・`CLAUDE.md`・`.gitattributes`、`.agents/code-style/overrides/*.md`、`Config/Default*.ini` の中の移行元ルートから始まるパス（スラッシュ区切り）。移行前後のファイル内容と元の LFS 対象一覧を `active/references.json` に保存する。設定を含むためバックアップを共有しない。
- Git では Git 管理ディレクトリ配下の `workflow-backups/<プロジェクト識別子>/`、それ以外では `.workflow-history/` に原本を保管する。クローンには引き継がれない。
- `documents.py migrate --restore` は復元のプレビュー。ファイルの過不足、保護対象の内容差、記録済み外部ファイルへの追加編集があれば止まる。既に移行前と一致するファイルはそのまま残す。`--restore --apply` は現行ツリーを退避し、文書と記録済みの外部ファイルを戻す。元の LFS 属性が戻らなければ切り替えを取り消す。Git のステージ内容は変更しない。旧版のバックアップは文書のみ復元し、`.workflow-backup/` の復元先は `.ai-work/`。
