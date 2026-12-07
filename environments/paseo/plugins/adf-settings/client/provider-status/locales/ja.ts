// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    title: 'プロバイダーの状態',
    sidebarRowSection: 'サイドバーの行',
    showFableWeekly: 'Fable の週間ゲージを表示',
    showFableWeeklyHint: 'サイドバーのセッション・週間ゲージの隣に、Claude の Fable モデルの週間ゲージを追加します。',
    saveFailed: '保存できませんでした：{{reason}}',
    savedTo: '{{file}} に保存しました。サイドバーの行はこのファイルを参照するため、変更はすぐに反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
