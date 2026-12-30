# GitHub Copilot Quotas（`copilot-quotas` / Paseo プラグイン）

GitHub Copilot のプランで上限が定められている利用枠（含まれるクレジット、インライン補完、premium requests）を、使用量情報源 `copilot-quotas` として Paseo に追加するサーバー側プラグインです。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **認証:** Copilot CLI と同じ優先順の環境変数（`COPILOT_GITHUB_TOKEN` → `GH_TOKEN` → `GITHUB_TOKEN`）、未設定時は `gh auth token` から取得します。
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `copilot-quotas` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。

## 主な機能

- **Free プラン誤表示の解消:** Paseo 標準の Copilot 情報源は premium request 枠のみを読むため Free プランを使い切りと誤表示します。本プラグインは別 ID（`copilot-quotas`）で上限のある枠のみを正確に報告し、`provider-status` や `auto-resume-status` が標準情報源の代わりに参照します。
- **対象外・無制限枠の除外:** プランに含まれない枠や無制限の枠は表示しません。
- **アイコンのフォールバック:** 利用者が `local:paseo/copilot-quotas/icon.svg` に配置したアイコンを使用し、未配置時は共有モジュールの代替アイコンを使用します。
