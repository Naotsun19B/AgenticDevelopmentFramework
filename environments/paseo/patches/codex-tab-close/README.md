# Codex のタブを閉じても履歴を残す

デーモンの環境変数 `PASEO_KEEP_CODEX_THREADS_ON_TAB_CLOSE=1` で、標準 Codex のタブを閉じた際にネイティブスレッドをアーカイブせず、Import session に残します。未設定時の動作、明示的なアーカイブ、復元は従来どおりです。

[提案文](Discussion.md) と [Discussion #7024 の投稿・動画](https://github.com/getpaseo/paseo/discussions/7024#discussioncomment-20410493) を参照してください。

## 対象と検証

適用確認済みの差分から一つ選び、[共通の手順](../README.md) で適用します。

- [df2f8b4 用](paseo-codex-tab-close-df2f8b4.patch) は [PR #13416](https://github.com/getpaseo/paseo/pull/13416) の f7fcdce に基づきます。
- [ce90837 用](paseo-codex-tab-close-main.patch) は以前の main 向けです。
- [v0.21.3 用](paseo-codex-tab-close.patch) は 78ce8ef3 向けです。

実機ではタブを閉じた後に Import session から再開できることと、明示的なアーカイブで一覧から消えることを確認します。

ADF の [Codex (Custom)](../codex-custom/README.md) ではこの環境変数は不要です。
