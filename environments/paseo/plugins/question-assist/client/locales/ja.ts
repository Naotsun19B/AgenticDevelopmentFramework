// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  image: {
    saving: '画像を添付しています…',
    remove: '回答から画像を外す',
    failed: '画像を添付できませんでした。10 MiB 以下の PNG、JPEG、WebP をもう一度貼り付けてください。',
  },
  pill: {
    title: '質問の背景',
  },
  answerRow: {
    loading: '回答を読み込み中…',
    logUnavailable: 'ログから回答を取得できませんでした',
    answeredAll_other: '{{count}} 件回答済み',
    answeredSome_other: '{{count}} 件中 {{answered}} 件回答済み',
    responded: '自由記述で回答',
    unanswered: '未回答 · 回答せずに閉じました',
    refused: '未回答 · 拒否',
    cancelled: '未回答 · キャンセル',
    unreadable: '未回答 · 結果を取得できません',
    noOptionSelected: '（選択なし）',
    noAnswer: '（回答なし）',
    notes: '補足：{{notes}}',
    preview: 'プレビュー：{{preview}}',
    showOtherOptions_other: 'ほかの選択肢（{{count}} 件）',
    showOptions_other: '全選択肢（{{count}} 件）',
    hideOtherOptions: 'ほかの選択肢を隠す',
    hideOptions: '選択肢を隠す',
    showResult: 'エージェントが受け取った結果を表示',
    hideResult: '結果を隠す',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
