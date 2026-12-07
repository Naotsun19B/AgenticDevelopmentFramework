// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    clearSectionTitle: 'クリア用ピル',
    confirmSecondsLabel: '再度押すまでの制限時間',
    confirmSecondsHint: '最初に押してから、この時間内にもう一度押すと会話をクリアする。',
    seconds: '{{seconds}} 秒',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '設定を保存できませんでした：{{error}}',
    savedTo: '{{file}} に保存しました。command-buttons はこのファイルを参照するため、変更はすぐに反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
