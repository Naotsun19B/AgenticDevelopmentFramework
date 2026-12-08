// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    documentSectionTitle: '文書',
    documentOpeningLabel: '文書の開き方',
    documentOpeningHint:
      'Features または Q&A パネルで選んだ文書の開き方。ファイルタブではソース表示の該当行に移動し、行の指定がない文書はプレビューで開く。文書タブでは、文書を描画した表示を先頭から開く。',
    openInFileTab: 'ファイルタブ（ソースの該当行）',
    openInDocumentTab: '文書タブ（描画した表示）',
    readFailed: '設定を読み込めませんでした：{{error}}',
    saveFailed: '設定を保存できませんでした：{{error}}',
    savedTo: '{{file}} に保存しました。features-panel はこのファイルを参照するため、変更は数秒で反映されます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
