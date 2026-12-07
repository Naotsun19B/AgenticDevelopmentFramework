// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    title: '質問の背景',
    sectionTitle: 'モデル',
    modelLabel: '解説と追加質問に使うモデル',
    modelChoiceHint:
      'この画面や Claude Code の question-assist ペインで、AskUserQuestion の内容を AI に解説させたり、追加質問をしたりするときに使います。' +
      'Paseo が提供するモデルを選べます。Claude のモデルは Claude CLI 経由で実行します。' +
      '別のプロバイダーのモデルは、そのプロバイダーのバックグラウンドエージェントとして画面に表示せずに実行します。' +
      'Claude Code のペインでは Claude のモデルだけを呼び出せるため、別のプロバイダーのモデルを選択している間は Haiku を使います。',
    optionLabel: '{{provider}} · {{model}}',
    unlistedOption: '{{provider}} · {{model}}（現在 Paseo では提供されていません）',
    providersFailed: 'Paseo が提供するモデルの一覧を取得できなかったため、保存済みのモデルだけを表示しています：{{error}}',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '保存できませんでした：{{error}}',
    fileProblem: '設定ファイルを使用できませんでした：{{problem}} 修正するまで {{model}} を使用します。',
    savedTo: '{{file}} に保存しました。呼び出すたびに設定を読み込むため、変更はすぐに反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
