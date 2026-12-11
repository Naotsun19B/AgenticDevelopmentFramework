// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    intro:
      '新しいチャットの下書きを開いたときに一度だけ適用します。その後に下書きで変更した内容は維持されます。Workflow スキルが別のプロバイダーで開くチャットも、同じモードで始まります。',
    modeLabel: 'モード',
    effortLabel: 'Effort',
    effortHint: '選んだ Effort に対応していないモデルでは、Paseo が選んだ値のままになります。',
    leaveToPaseo: 'Paseo に任せる',
    unlistedOption: '{{id}}（現在は選択肢にありません）',
    noProviders: '有効なプロバイダーがありません。',
    providersFailed: 'プロバイダーを読み込めませんでした：{{error}}',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '設定を保存できませんでした：{{error}}',
    savedTo: '保存先は {{file}} です。変更は次の新しいチャットから反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
