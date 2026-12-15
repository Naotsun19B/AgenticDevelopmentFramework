# TODO

ADF のデプロイ設定で `environments.paseo.plugins` に `todo-panel` と `plugin-settings` を含めて適用する。
ハーネスへのパック登録は不要。サイドバーの TODO か、ワークスペースの Command Center の Open TODO から開く。
サイドバーのヘッダーには Plugin Settings、TODO、Usage Analytics の順で並ぶことを想定している。
Paseo が保存済みの順序を使う場合は Settings の Sidebar で並べ替えられる。

- 同じデーモン上のワークスペースで一覧を共有する。New TODO の Hide で入力中の内容を残して一覧を広く表示できる。
  Projects で同じデーモンのプロジェクトを複数選択できる。プロジェクトが一覧から消えた場合は
  登録時の名前の前に未接続アイコンを表示する。従来の手入力タグも未接続として残る。
  カテゴリも複数選択できる。カテゴリの追加時と Edit で色を選べる。カードの帯は先頭のプロジェクトの色で、
  プロジェクトがない場合はテーマのアクセント色になる。
  カテゴリを削除すると、そのタグだけが全件から外れる。
- 一覧は未完了の Open から始まる。Complete で Done に移り、Reopen で Open に戻る。
  どちらのタブでも Edit でそのカードに New TODO と同じ入力欄が開く。Save で更新し、Cancel で変更を破棄する。
  添付の × は TODO から添付を外す。保存済みのファイルは残る。
  本文・タグの文字検索に Project、Category、Due の条件を組み合わせられる。
  Due では登録済みの期日を端末の現地日付で選ぶか、No due date で期日なしに絞り込める。
  タブを切り替えても条件は残る。Clear filters で全条件を解除できる。
- デスクトップと Web の Attach files は端末のファイルをデーモンにコピーする。同名でも別々に保存する。
  Link daemon files にはデーモン上のファイルの絶対パスを 1 行に 1 つ書く。リンク元を移動すると開けなくなる。
  デスクトップと Web では New TODO にファイルをドロップしても添付できる。入力中の内容と添付は同一クライアントの
  同一ホスト内で共有し、画面を切り替えても保持する。再読み込みやアプリ終了で未送信の下書きは消える。
  添付を開くときはタグのプロジェクトに属するワークスペースを使い、候補が複数なら選択する。
  プロジェクト指定がないときは現在のタブ、サイドバーでは最後のプロンプトが最も新しいワークスペースを使う。
  対象のワークスペースがないときはパスをコピーできる。
- Open chat で添付を開くときと同じ条件でワークスペースを選び、新しいチャットの入力欄に TODO 本文をそのまま入れる。
  送信と TODO の完了は手動。直近のチャットの設定を引き継ぎ、履歴がなければ Features と同じ既定値を使う。
- Plugin Settings の TODO でコピー先を選ぶか、絶対パスを指定して Save folder を押す。
  既存の添付は移動しない。TODO を消しても添付とリンク元は残る。
- 期日は端末の現地時刻で入力する。Remind at deadline を選ぶとデーモンが起動時と 30 秒ごとに
  未完了の通知対象を確認する。停止中に期日を過ぎた分は再起動後に送る。通知の表示には Paseo の通知許可が必要。

## 共通コア

`ADF_HOME`（既定は `~/.adf`）の下の `state/todo/board.json` に一覧とカテゴリ、`config/todo.json` に
コピー先を保存する。既定の添付先は `state/todo/attachments/`。書き込み中の排他には `board.json.lock` を使う。
異常終了で残った場合はファイル内の PID と書き込み元の停止を確認してから取り除く。

別の表示環境でも `imports.json` から `pack:todo/core` を取り込み、Node 側で `createStore().dispatch` を呼ぶ。
通知先は `remind` にコールバックで渡す。受理なら true、送信制限で再試行するなら false を返す。
画面側の入力型と期日の変換は `model.ts` にある。

リポジトリ直下でのテスト

```sh
node --import ./tests/support/resolve-ts.mjs --test plugins/todo/tests/store.test.ts
```
