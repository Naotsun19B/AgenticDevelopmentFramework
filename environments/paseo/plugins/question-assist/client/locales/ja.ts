// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  pill: {
    title: '質問の背景',
  },
  settings: {
    title: '質問の背景',
    sectionTitle: 'モデル',
    modelLabel: '解説と追加質問に使うモデル',
    modelHint: 'ここや Claude Code の question-assist ペインで、AskUserQuestion の内容を AI に解説させたり、追加質問をしたりする際に使います。エイリアスを指定すると、その系列の最新モデルを使います。',
    anotherModel: '別のモデル ID',
    modelIdLabel: 'モデル ID',
    modelIdHint: 'claude-sonnet-4-5-20250929 のような完全なモデル ID を入力してください。CLI が認識できない ID の場合は、呼び出し時に失敗の理由が表示されます。',
    modelIdRule: 'モデル ID は英数字で始め、英数字と . _ : @ / [ ] - だけで {{maxLength}} 文字以内に収めてください。',
    inUse: '使用中：{{model}}',
    save: '保存',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '保存できませんでした：{{error}}',
    fileProblem: '設定ファイルを使用できませんでした：{{problem}} 修正するまで {{model}} を使用します。',
    savedTo: '{{file}} に保存しました。呼び出すたびに設定を読み込むため、変更はすぐに反映されます。',
  },
  answerRow: {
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
