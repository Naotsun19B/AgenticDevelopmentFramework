# Codex のスレッド切り替え

[提案文](Discussion.md) と [本家向け差分](paseo-codex-clear.patch) です。Paseo v0.21.3（78ce8ef3）のルートで `git apply --check`、`git apply` の順に適用し、アプリとサーバーをビルドします。タブを閉じるパッチとは独立しています。上流版では標準 Codex の入力欄から送る単独の `/clear` も対象です。

ADF で使う場合は [Codex (Custom)](../codex-tab-close/README.md) を導入します。本家向け差分をプラグインのビルドに適用する必要はありません。
