# Antigravity のセッション切り替え

[本家向け差分と回帰テスト](paseo-antigravity-clear.patch) は、標準 Antigravity の入力欄から単独の `/clear` を送り、同じタブで新しい ACP セッションに切り替える提案です。過去の会話は表示用に保持し、次の指示は新しいセッションにだけ送ります。

[共通の手順](../README.md) で df2f8b4 に適用できます。[Discussion #11406](https://github.com/getpaseo/paseo/discussions/11406) 向けの [英語草案](Discussion.md) は未投稿です。

## 検証

[Antigravity (Custom)](../antigravity-custom/README.md) では v0.21.3 で5回の切り替えと再読み込みを確認しました。統合版ではクリアボタンまたは先頭が `/clear` の推奨コマンドを使います。

4件併用時に Antigravity のテスト37件が通りました。本家の入力欄での実機確認は未実施です。確認時は切り替え後の応答、再読み込み後の表示履歴、切り替え失敗時に後続の指示が元のセッションに届かないことを確認します。
