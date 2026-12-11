# スペース作成の指示文（雛形）

authoring パックの work の進捗を見るための非公開スペースを作る。

- 対象プロジェクトのルートを利用者に確認し、指示文に明記する。
  work は `<対象プロジェクトのルート>/.agents/authoring/works/` にある。
- データ源は、対象プロジェクトのルートを作業ディレクトリとして実行した
  `{{adf:python}} {{adf:launcher}} authoring scripts/authoring.py list` と
  各 work の `status <work-id>` の出力だけにする。
- 表示するのは work の題、現在の工程（`next`）、承認の状態、更新日時まで。
  原稿・素材・レビュー本文は表示しない。
- 進捗が無いときは「進行中の記事はありません」と出す。
- 公開しない。共有リンクも作らない。
