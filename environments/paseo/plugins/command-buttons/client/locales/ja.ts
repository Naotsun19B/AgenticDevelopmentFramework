// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  pill: {
    listLabel: '次の推奨コマンド（{{offerCount}} 件）',
  },
  offerList: {
    heading: '次の推奨コマンド',
    recommended: '推奨',
  },
  clearPill: {
    title: 'チャットを残したまま会話をクリア（2 回押す）',
    newChatTitle: 'このチャットを履歴に残し、空のチャットを開く（2 回押す）',
    label: 'クリア',
    confirmLabel: 'もう一度押してクリア',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
