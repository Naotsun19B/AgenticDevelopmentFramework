# Provider Status（`provider-status` / Paseo プラグイン）

連携しているモデル提供元ごとの利用枠ゲージと公式障害状況を表示します。PC ではサイドバー下部、スマホでは標準の利用量表示の下にある「プラグイン」欄から詳細を開けます。

## 要件と導入

- **Paseo:** 0.19.0 以降
- **導入:** `~/.adf/config/deploy.json` の `environments.paseo.plugins` に `provider-status` を追加してデプロイします（[デプロイ手順](../../../../docs/deploy.md)）。表示オプションの変更には `plugin-settings` も導入します。

## 主な機能

- **利用枠ゲージと期間経過率:** 5 時間枠と週枠を上下に並べて色分け表示し、期間経過率を縦線で示します（リセット日時は Paseo の表示言語に追従）。GitHub Copilot は月間 Credits を表示し、`copilot-quotas` が稼働している間は Paseo 標準の Copilot 情報源を非表示にします。
- **障害状況と詳細表示:** `service-status` に定義がある提供元（Claude、Codex、GitHub Copilot 等）の公式ステータスを状態ドットで表示し、異常時は状態名と経過時間を併記します。行をクリックすると利用枠・上限到達予測・障害情報の詳細が開きます。
- **表示カスタマイズと CLI 更新確認:** **Settings → Sidebar** から提供元ごとの表示を切り替えられます。**Plugin Settings → Provider Status**（`~/.adf/config/provider-status.json`）では、Claude の Fable 週枠・Copilot の Inline 月枠の表示や、プロバイダー CLI の更新通知・自動更新（既定オフ）を設定できます。
- **更新カード:** 更新通知をオンにしたプロバイダーに新しいバージョンがあると、サイドバー下部（スマホでは「プラグイン」欄）にカードを表示し、**更新** ボタンからそのままインストールできます。進行中・完了・失敗（再試行）もカードに表示します。閉じたバージョンは再表示しません（`~/.adf/state/provider-status/dismissed-updates.json` に記録）。Paseo から更新できない導入方法の場合は案内のみを表示します。OS の通知は送りません。
- **週次枠履歴の記録:** 購読中に取得した週次使用率を `state/usage-analytics/quota-history.json` に記録し、`usage-analytics` の消費予測に連携します。

## 関連ドキュメント

- 障害監視の共通コア: [service-status パックの README](../../../../plugins/service-status/README.md)
- 週次枠の消費予測: [usage-analytics パックの README](../../../../plugins/usage-analytics/README.md)
