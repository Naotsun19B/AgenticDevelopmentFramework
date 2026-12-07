// The plugin's UI text in Japanese.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

export const JA_MESSAGES = {
  item: {
    routed: 'Workflow：{{skill}} → {{model}}',
    switchFailed: 'Workflow：{{model}} に切り替えられませんでした',
    runInNewChat: '{{provider}} の新しいチャット（{{model}}）で実行',
    unknownChat: 'この入力欄がどのチャットに属するか特定できませんでした。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
