// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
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
} as const satisfies Translation<typeof EN_MESSAGES>;
