// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    title: 'プロバイダーの状態',
    sidebarRowSection: 'サイドバーの行',
    providersFailed: 'プロバイダー一覧を取得できませんでした（{{reason}}）',
    notify: '更新を通知する',
    notifyHint: '1 時間ごとに確認し、プロバイダーから更新の通知があったら、サイドバーに「更新」ボタン付きのカードを表示します。',
    autoUpdate: '自動で更新する',
    autoUpdateHint: '1 時間ごとに確認し、Paseo から更新できる場合に自動でインストールします。',
    showCopilotInline: 'GitHub Copilot の Inline ゲージを表示',
    showCopilotInlineHint: 'Credits の下にインライン補完の月間利用枠を表示します。',
    showFableWeekly: 'Fable の週間ゲージを表示',
    showFableWeeklyHint: 'サイドバーのセッション・週間ゲージの隣に、Claude の Fable モデルの週間ゲージを追加します。',
    saveFailed: '保存できませんでした：{{reason}}',
    savedTo: '{{file}} に保存しました。サイドバーの行はこのファイルを参照するため、変更はすぐに反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
