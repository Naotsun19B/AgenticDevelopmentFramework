# Codex のスレッド切り替え

標準 Codex の入力欄で単独の `/clear` を送ると、タブと表示履歴を保ったまま新しいスレッドに切り替えます。[提案文](Discussion.md) と [Discussion #11406 の投稿・動画](https://github.com/getpaseo/paseo/discussions/11406#discussioncomment-20410499) を参照してください。

## 対象と検証

対象に合う差分を一つ選び、[共通の手順](../README.md) で適用します。

- [df2f8b4 用](paseo-codex-clear-main.patch) は [PR #13417](https://github.com/getpaseo/paseo/pull/13417) の d90d852 に基づきます。4件併用時にスラッシュコマンドのテスト6件が通りました。
- [v0.21.3 用](paseo-codex-clear.patch) は 78ce8ef3 でタブを閉じる差分との併用も確認しました。

実機では切り替え後の指示が新しいスレッドに届き、再起動後も切り替え前の履歴を読めることを確認します。

ADF で使う場合は [Codex (Custom)](../codex-custom/README.md) を導入します。
