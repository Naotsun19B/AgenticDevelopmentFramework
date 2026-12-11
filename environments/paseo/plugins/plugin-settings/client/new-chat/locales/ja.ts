// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    intro:
      'この設定は、新しいチャットの下書きを開いたときに一度だけ適用されます。その後、下書きで変更した内容はそのまま残ります。Workflow スキルが別のプロバイダーで作るチャットも、同じモードで始まります。',
    modeLabel: 'モード',
    effortLabel: 'Effort',
    effortHint: '指定した Effort にモデルが対応していない場合は、Paseo が選んだ値が使われます。',
    leaveToPaseo: 'Paseo に任せる',
    unlistedOption: '{{id}}（現在は選択肢にありません）',
    noProviders: 'Paseo で有効になっているプロバイダーがありません。',
    providersFailed: 'プロバイダーの一覧を取得できませんでした：{{error}}',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '設定を保存できませんでした：{{error}}',
    savedTo: '設定は {{file}} に保存されます。変更は次に作成するチャットから反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
