# Usage Analytics と Development Wrapped

[English](README.en.md)

Claude Code と Codex のローカル履歴から、利用量と活動を集計する ADF パックです。CLI はエージェントや Paseo を起動せずに動きます。Paseo プラグインは選択中のホストで同じ CLI を実行します。

## 導入と操作

ADF の導入設定の `packs` に `usage-analytics` を追加します。Paseo で使う場合は `environments.paseo.plugins` にも `usage-analytics` を追加します。Paseo の対応バージョンは 0.19.0 以降です。導入設定と適用方法は [デプロイ手順](../../docs/deploy.md) を参照してください。

Paseo の表示言語に合わせて画面を日本語または英語で表示します。料金の表示通貨は画面で個別に選択でき、選んだ通貨と **Analytics** の期間のボタンは端末ごとに次回も保持します。適用した開始日・終了日は画面を閉じるまでの一時的な絞り込みで、次回には残さず、期間のボタンの選択に戻ります。モデルとプロジェクトの絞り込み、Wrapped の年は取り込み済みのデータから一覧で選び、日付はカレンダーから選びます。公開用レポートにするかは、**Generate Report** の横の **Public report** のチェックボックスで選びます。

画面上部の **Import Logs** はすべてのログファイルを確かめて取り込み、**Import New Logs** は取り込み済みの最終日以降に更新されたログファイルだけを取り込みます（下の差分の取り込みを参照）。どちらも取り込み中は押せません。

**このホストで新しいログを15分ごとに自動で取り込む** はホストごとの設定です。初期状態はオフです。オンにすると、画面を閉じてもホストのプラグインが動いている間は15分ごとに差分を取り込みます。初回は有効化またはホスト起動の15分後です。取り込み中はその回をスキップします。オフにしても進行中の取り込みは続きます。

### 週次枠の消費と上限到達予測

Provider Status が購読中に取得した週次使用率・取得時刻・リセット日時・プラン名・プロバイダーとアカウントの識別子を、ホストの `state/usage-analytics/quota-history.json` に直近13週間分保存します。Claude、Codex、Antigravity の Gemini 週次枠が対象です。同じプロバイダーに複数のアカウントが同時にある場合は、ログの帰属を特定できないため新たな観測を控えます。PC の異常終了などで履歴や係数のファイルが読めなくなった場合は、次の記録時に `<元の名前>.damaged-<時刻>.json` へ退避して作り直します。退避したファイルは自動では削除しません。

Usage Analytics では各枠の見出しを押すと開閉できます。最上部の棒グラフは週次枠を100%使った場合のトークン数を直近12週間で比較します。濃い部分が観測分、薄い部分が残りの推定量です。使用率が上がった時点までの累積トークン数を観測した上昇幅で割り、100を掛けます。100%到達なら実測、今週の途中なら予測、過去の未消化分は換算と表示します。観測が10ポイント未満の場合は参考値です。詳細の折れ線は横軸が今週の使用率、縦軸がその時点での100%換算値です。全プロジェクトを対象とし、下の集計用フィルターには連動しません。

先週・先々週・過去4週平均との比較は、同じプランで対応する週の記録が揃った場合だけ表示します。臨時リセットがあった週は各枠を別に表示し、週の最後の枠を比較に使います。以前の調査で100%到達を確認した枠は、同じ保存先の任意ファイル `quota-archive.json` から補えます。各要素に `id`、`source`、`plan`、`start`、`at`、`reset`（時刻は Unix ミリ秒）、`used`（重み付きトークン数）、`boundary`（通常は null）を持つ配列です。「調査記録」と表示し、係数の推定には使いません。

- Claude は調査と同じ固定の重みで、入力を1、キャッシュ読み込みを0.1、5分書き込みを1.25、1時間書き込みを2、出力を5とします。
- Codex と Antigravity は、週次使用率が3ポイント以上増えた重複しない実測区間から、入力（書き込みを含む）を1としてキャッシュ読み込みと出力の相対的な重みを最小二乗法で推定します。出力に含まれる推論分は二重に加えません。12区間以上で古い約75%を推定に使い、残りで使用率の平均絶対相対誤差が20%以下、かつ単純合計から10%以上改善した正の係数だけを採用します。内訳の偏りで推定できない場合も含め、採用までは「重み付け前」と表示します。
- 採用した係数はプロバイダー・アカウント・プランごとに `state/usage-analytics/weights-*.json` に固定します。係数は調査用の推定値です。今週・先週と直近の速度には同じ係数を適用します。今週と先週の両方に値があれば先週比を表示します。
- プランが変わった場合と、同じプランで週次のリセット予定が通常の7日周期から外れた場合は、別の期間として扱います。リセット予定が同じでも使用率が下がった場合はその観測を新しい起点にします。プラン名が提供されない場合は同じアカウントの名称不明分をまとめるため、使用率やリセット予定に現れないプラン変更は検出できません。

Provider Status の詳細では、今週の平均に残りのパーセントを掛け、直近3時間（リセット直後はそれ以降）の休止時間を含む平均速度で割って到達日時を推定します。使用率や取り込みが1時間以上古い場合、平均が取れない場合、直近に消費がない場合は到達日時を出しません。別の端末での利用やモデル別の消費率、ログの欠落で推定値は変わります。

書き出すファイルの名前には内容を表す語を入れるので、条件を変えて書き出しても前のファイルと名前が重なりません。

- Analytics: `usage-<期間>-<集計の単位>-<通貨>.<拡張子>`（例: `usage-this-month-day-JPY.csv`。日付を指定したときの期間は `2026-04-01_2026-05-01` の形で、終了日を含みません）
- Wrapped: `development-wrapped-<年または期間>-<public|private>[-<言語>][-<通貨>].<拡張子>`（例: `development-wrapped-2026-private-ja-JPY.html`）。言語は内容が言語で変わる HTML だけに、通貨は料金を含む個人用だけに付けます。

PowerShell からは次のように実行できます。`ADF_HOME` を変更している場合は、その領域にあるランチャーを使ってください。

```powershell
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py import --progress
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py import --since-last-day --progress
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py status
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py summary --period last-4-weeks --group-by model --pricing
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py export --period this-year --group-by month --format csv
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py wrapped --year 2026 --save --format html --language ja --output wrapped-2026.html
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py reports
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py filter-options
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py compare --years 2025,2026
```

- `--start` は集計に含む最初の日、`--end` は集計に含まない日です。既定のタイムゾーンは日本時間で、週は月曜に始まります。
- `import --source ADAPTER=PATH` は対象を明示的に限定します。複数指定できます。現行ログのほか、保全先や個別の JSONL ファイルも指定できます。
- `import --since-last-day` は差分の取り込みです。詳しくは下の「差分の取り込み」を参照してください。
- Paseo の取り込み画面と CLI の `--progress` は、ソースごとの確認済みファイル数を処理が進む間は約2秒おきに更新します。差分の取り込みでは、対象に選んだファイルの数で数えます。
- 出力先を指定するコマンドは、新規ファイルを作成します。PNG には `--format png --output ファイル名.png` と、サイズ指定付きの既定フォントを使える Pillow が必要です。
- `backup --output ファイル名.sqlite3` は、SQLite の整合したスナップショットを作成します。確認・復元時は CLI 共通オプションの `--database` で複製したバックアップを指定できます。
- `wrapped --save` の保存済みレポートは `reports` で一覧にし、`report --id` で再表示・再出力できます。`delete-report --id` で削除できます（取り消せません）。Paseo の **Saved reports** の各行のごみ箱ボタンからも、確認のうえで削除できます。
- `--format html` は、ネットワークを使わずに開ける 1 ファイルの HTML を作ります。`--language en|ja`（既定は `en`）で文書の言語を選びます。Paseo の **Export HTML** は画面の表示言語で出力します。章ごとのアニメーションは、OS のアニメーションを減らす設定（`prefers-reduced-motion`）に従い、画面右上のボタンで止められます。スクリプトは Content-Security-Policy のハッシュで許可した 1 本だけを実行します。個人用レポートのプロジェクトの章では、`share_projects` で公開を許可したプロジェクトだけ名前を出し、それ以外は「非公開」と表示します。プロジェクトを特定できなかった利用（未分類）は順位に含めず、上位 10 プロジェクトの後に別枠で示します。名前の判定は書き出す時点の設定で行うので、保存済みレポートを書き出し直したときも今の設定が効きます。
- `filter-options` は、絞り込みで選べるモデルと、利用のあった年（`--timezone` の暦で数えます）を返します。`exclude_projects` のプロジェクトだけで使ったモデルは含めません。

### 差分の取り込み

`import` は、どのファイルも前回読んだ位置から続きを読みますが、変わったかを確かめるために毎回すべてのログファイルを開きます。ログが多いと時間がかかるので、最近のログだけを読む `import --since-last-day` を用意しています。Paseo では **Import New Logs** がこれに当たります。

- ソース（Claude Code、Codex など）ごとに、取り込み済みの記録の最新の時刻を `--timezone`（既定は日本時間。Paseo からは既定のまま）の日付に直し、その日の 0 時以降に更新されたログファイルだけを開きます。最終日は途中までしか記録されていないことがあるので、最終日も対象に含めます。最終日の各ファイルは、前回の続きの位置から読みます。
- 記録がまだ 1 件も無いソースは、すべてのファイルを読みます。
- 出力の JSON の `since_last_day` に、使ったタイムゾーンとソースごとの基準の日（`dates`。すべてを読んだソースは `null`）を返します。`sources` の各ソースの `scanned_files` は開いたファイルの数、`skipped_files` は更新日時が基準より前で開かなかったファイルの数です。
- 判定はファイルの更新日時だけで行います。更新日時を保ったまま古いログを保全先へ写した場合や、記録のあるソースに `--source` や `sources` で探索先を足した場合のように、基準より前の日時のファイルを初めて読ませたいときは、通常の `import` を使ってください。

## ローカル設定

ADF のデータ領域の `config/usage-analytics.json` を使います。データベースと保存済みレポートは `state/usage-analytics/` に保存します。

```json
{
  "projects": {
    "D:/Repos/Example": "example",
    "/work/Example": "example"
  },
  "exclude_directories": ["D:/Repos/Restricted"],
  "exclude_projects": ["internal"],
  "share_projects": ["example"],
  "coverage_gaps": [
    { "source": "claude-code", "start": "2026-01-01", "end": "2026-01-15" }
  ]
}
```

- `projects` は作業ディレクトリと統合先 ID の明示的な対応です。自動識別では Git のリモートまたは共通ディレクトリをハッシュ化します。特定できない活動は未分類として残します。
- 明示したディレクトリの配下も同じプロジェクトに集計します。Lore の `.lore/`、P4 の `.p4config` や `P4CONFIG` 指定ファイル、Unreal / UEFN のプロジェクトファイルからもルートを識別します。既存の未分類レコードは **Import Logs** で元ログが読める範囲を再分類できます。
- `exclude_directories` は次回以降の取り込み時に該当ディレクトリと配下を除外します。取り込み済みのデータを集計から外すには、対応する ID を `exclude_projects` に指定します。
- `share_projects` は公開用レポートに含める許可リストです。初期状態では空です。リストの適用は合計・ピーク・ランキングを計算する前に行います。公開レポートにはプロジェクト ID、セッション ID、ローカルパス、料金を出力しません。
- Paseo の **Analytics → Projects & Sharing** から、この許可リストをプロジェクトごとに変更できます。保存済みのレポートには生成時の集計が残ります。表示名は Git から取得し、必要に応じて `project_labels` に ID と表示名を登録できます。
- `sources` に `{"claude-code":["D:/Backup/Claude"],"codex":["D:/Backup/Codex"]}` のように書くと、既定の探索先を置き換えられます。
- `rates` を指定すると利用日ごとの API 換算に使われます。各行は `provider`、`model`、適用開始日 `from`、任意の終了日 `until` と、100万トークンあたりの米ドル単価 `input`、`output`、`cache_read`、`cache_write` を持ちます。`--pricing-date` で別の日付の単価を適用できます。
- `milestones` に `date` と `title` の組を登録すると、その日付が入る個人用 Wrapped のタイムラインに表示します。
- `git_repositories` には、任意でプロジェクト ID ごとにローカルリポジトリのパスを配列で指定できます。個人用 Wrapped に月別コミット件数を添えます。

## 集計の読み方

- Claude Code は応答 ID、Codex の旧形式はセッション・時刻・累積カウンタで重複を除きます。Codex の利用イベントの件数と応答の件数は別々に表示します。
- 取得できない値は JSON の `null` とし、各指標にデータがあるレコード数を返します。利用開始・終了が分かるのは取り込んだ範囲です。既知の空白は `coverage_gaps` に記録できます。
- API 換算は仮想的な標準料金です。設定した履歴料金がなければ、同梱の標準料金スナップショットを日付付きで表示します。キャッシュの保持期間、長文料金の適用条件、モデル単価を確定できない利用は換算対象外です。実際の支払額と稼働時間はログから算出しません。
- **Cost currency** または CLI の `--currency` で USD・JPY・EUR・GBP を選択できます。言語設定から独立しており、USD 以外は同梱の ECB 基準レートの基準日を表示します。
- 統計 DB には会話本文、コード、ツールの出力、認証情報を保存しません。元ログは読み取り専用で扱い、すでに取り込んだ記録は元ログを削除しても残ります。

料金の出典は [Claude Platform の料金表](https://platform.claude.com/docs/en/about-claude/pricing)、[GPT-5.6 Sol の料金](https://developers.openai.com/api/docs/models/gpt-5.6-sol)、[GPT-6.2 Sol の料金](https://developers.openai.com/api/docs/models/gpt-6.2-sol) です。
