# Paseo の暫定パッチ

ADF ではプロバイダーごとに統合版を一つ選びます。本家に提案する変更は機能ごとに分けています。

| ADF 統合版（v0.21.3） | 本家向けの履歴修正 | 本家向けの文脈リセット |
| --- | --- | --- |
| [Codex](codex-custom/README.md) | [タブを閉じても履歴を保持](codex-tab-close/README.md) | [スレッド切り替え](codex-clear/README.md) |
| [Antigravity](antigravity-custom/README.md) | [Windows の履歴照合](antigravity-history/README.md) | [セッション切り替え](antigravity-clear/README.md) |

Antigravity の [CLI 更新パッチ](antigravity-update/README.md) は、履歴修正や文脈リセットと独立して適用できます。

## 本家への適用

[getpaseo/paseo の df2f8b4](https://github.com/getpaseo/paseo/commit/df2f8b4d86412533bd3949f3a93f61b89ce089e2) のクリーンなチェックアウトで、必要な行だけを配列に残して実行します。適用後は本家の手順でアプリとデーモンを再ビルドします。

```powershell
$patches = 'F:\Frameworks\AgenticDevelopmentFramework\environments\paseo\patches'
$files = @(
    'codex-tab-close/paseo-codex-tab-close-df2f8b4.patch'
    'codex-clear/paseo-codex-clear-main.patch'
    'antigravity-history/paseo-antigravity-history.patch'
    'antigravity-clear/paseo-antigravity-clear.patch'
    'antigravity-update/paseo-antigravity-update.patch'
)
foreach ($file in $files) {
    $path = Join-Path $patches $file
    git apply --check $path
    if ($LASTEXITCODE) { throw "Check failed for $file" }
    git apply $path
    if ($LASTEXITCODE) { throw "Apply failed for $file" }
}
```

CLI 更新を除く4件の組み合わせ全15通りで適用を確認しました。4件すべてを適用した結果は順序24通りで一致しました。これは差分の適用確認です。実行時の検証範囲は各機能の README に記載しています。

Codex の旧版用差分は、該当する機能のファイルを入れ替えて使います。`codex-custom/provider.patch` は統合版のビルド専用です。
