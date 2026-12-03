// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  call: {
    labelWithIdleNotice: '{{label}} · 待機時に通知',
  },
  delivery: {
    delivered: '配信済み',
    notDelivered: '未配信',
    notDeliveredBecause: '未配信：{{reason}}',
    noReadableResult: '結果を取得できません',
    withDetail: '{{headline}} · {{detail}}',
  },
  message: {
    subscriptionOnly: '（メッセージなし。相手が待機状態になるまで待ちます）',
    fold: '折りたたむ',
    expand_other: '全文を表示（残り {{count}} 行）',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
