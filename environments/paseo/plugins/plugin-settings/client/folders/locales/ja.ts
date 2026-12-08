// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    markSectionTitle: 'Git の状態の印',
    markSizeLabel: '印の大きさ',
    markSizeHint: 'ファイルやフォルダのアイコンの右下に重ねる印の大きさ。アイコン自体は 14 px。',
    markOverhangLabel: '印のはみ出し',
    markOverhangHint: 'アイコンの右下の角から印がはみ出す量。0 にすると印はアイコン内に収まる。',
    pixels: '{{pixels}} px',
    pixelsDefault: '{{pixels}} px（既定）',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '設定を保存できませんでした：{{error}}',
    savedTo: '{{file}} に保存しました。multi-root はこのファイルを参照するため、変更は開いている Folders パネルに数秒で反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
