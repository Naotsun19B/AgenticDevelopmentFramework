# Antigravity の Windows 履歴照合

[本家向け差分と回帰テスト](paseo-antigravity-history.patch) は、agy の返す `/D:/My%20Repo` を Windows のパスに戻し、Import session でワークスペースを照合できるようにします。取得件数やアーカイブ処理は変えません。

[共通の手順](../README.md) で df2f8b4 に適用できます。ADF では [Antigravity (Custom)](../antigravity-custom/README.md) に含まれます。

## 検証

Windows の v0.21.3 と agy 1.5.30 で、空白を含むワークスペースの一致件数が0件から2件になりました。結果は [Issue #11136](https://github.com/getpaseo/paseo/issues/11136#issuecomment-7723142574) に追記済みです。[英語の検証メモ](Discussion.md) に再現条件をまとめています。

4件併用時に Antigravity のテスト37件が通りました。パスの復号では UTF-8、二重復号の防止、不正なエスケープを確認します。
