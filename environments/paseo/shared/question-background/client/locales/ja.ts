// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  status: {
    open: '回答待ち',
    answered: '回答済み',
    cancelled: 'キャンセル済み',
    stale: '未回答で終了',
  },
  kind: {
    approval: '承認',
    decision: '判断',
  },
  summary: {
    line: '{{status}} · {{kind}} · {{askedAt}}',
    lineWithFeature: '{{status}} · {{kind}} · {{askedAt}} · {{feature}}',
  },
  load: {
    failed: '読み込めませんでした：{{error}}',
    missing: 'この質問はまだ Q&A のログにありません。question-assist Mod が記録すると、ここに表示されます。',
  },
  question: {
    heading: '質問',
    multipleChoice: '{{question}}（複数選択可）',
  },
  lead: {
    heading: '質問前の説明',
    notRecorded: '説明の記録がありません（question-assist Mod 0.10.0 より前の質問か、説明なしで出された質問です）。',
  },
  lastPrompt: {
    heading: '直近の指示',
  },
  references: {
    heading: '関連文書',
    truncated: '長いため、一部を省略しています。',
  },
  explanation: {
    heading: 'AI の解説',
    askButton: '{{model}} に解説を依頼',
  },
  followUp: {
    heading: '{{model}} に質問',
    question: 'Q. {{question}}',
    answeredBy: '{{model}} による回答',
    placeholder: 'この質問や解説について {{model}} に質問',
    send: '送信',
    keptNote: '回答は Q&A のログに保存され、機能一覧からも読めます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
