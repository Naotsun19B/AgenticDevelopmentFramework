---
name: upload-prep
description: 現在の video-edit プロジェクトの YouTube（または他のプラットフォーム）アップロード用メタデータを生成する
---

現在の video-edit プロジェクトの YouTube（または他のプラットフォーム）アップロード用メタデータを生成する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。

---

## 不足情報の収集（対話形式）

プロジェクト JSON の `upload` を確認する。null のフィールドがあればユーザーに質問する:
- `product_name`: 製品/動画名（タイトルテンプレートで使用）
- `fab_url`: Fab ストアの URL（該当する場合）
- `docs_url`: ドキュメントの URL
- `demo_url`: デモビルドの URL
- `extra_links`: 追加リンク（キー = ラベル、値 = URL）

以下も質問する:
- タイトルスタイル: フック先頭型、製品名先頭型、カスタム
- "| Official Trailer" などのサフィックスを付けるか

収集した値で `video-edit-project.json` を更新する。

---

## チャプタータイムスタンプ

プロジェクト JSON から `narration/durations.json` と `cards` を読む。
最終動画の各セクションの絶対開始時刻を計算する:
```
t = cards.title.duration_s
各セクションについて:
  chapter_start = t
  t += section_duration + silence_gap_s（最終セクション以外）
end_card_start = t
```

`M:SS` 形式でフォーマットする（YouTube チャプター形式。最初のチャプターは `0:00` 必須）。

---

## upload-draft.txt の生成

以下のセクション構成で `upload-draft.txt` を書き出す:

1. **TITLE** — スタイル希望に合わせた 2〜3 案（文字数付き）
2. **DESCRIPTION** — 冒頭フック、リンクブロック、チャプター、機能一覧、ハッシュタグ
3. **TAGS** — コンマ区切りのキーワード一覧
4. **THUMBNAIL** — タイトルカード画像のファイル名（`cards.title.image` より）
5. **BASIC SETTINGS** — カテゴリ、言語、字幕ファイル、公開設定の推奨

---

## 修正対応

ドラフト生成後、各セクションを対話形式で修正できるようにする。
確定した変更のたびに `upload-draft.txt` を更新する。

`video-edit-project.json` を更新する: `state.upload_prep = "done"` に設定する。
