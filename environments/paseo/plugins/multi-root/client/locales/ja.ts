// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  panel: {
    title: 'フォルダ',
  },
  command: {
    openFolders: 'フォルダ：ワークスペースにフォルダを追加',
  },
  common: {
    loading: '読み込み中…',
  },
  toolbar: {
    rootCount_other: 'ルート {{count}} 件',
    addFolder: 'ワークスペースにフォルダを追加',
    refresh: '更新',
    collapseAll: 'すべて折りたたむ',
    editRoots: 'フォルダの並べ替え・削除',
    doneEditing: '完了',
  },
  tree: {
    readFolderFailed: 'フォルダを読み込めませんでした：{{message}}',
    emptyFolder: '（空）',
    rootNotFound: '{{name}}（見つかりません）',
    moveUp: '上へ移動',
    moveDown: '下へ移動',
    removeRoot: 'ワークスペースからフォルダを削除',
  },
  menu: {
    revealIn: '{{target}}で表示',
    openInDefaultApp: '既定のアプリで開く',
    download: 'ダウンロード',
    copyPath: 'パスをコピー',
    close: 'メニューを閉じる',
    pathCopied: 'パスをコピーしました',
    revealFailed: '表示できませんでした：{{message}}',
    openInDefaultAppFailed: '既定のアプリで開くことができませんでした：{{message}}',
    downloadFailed: 'ファイルをダウンロードできませんでした：{{message}}',
    copyFailed: 'パスをコピーできませんでした：{{message}}',
  },
  browser: {
    drives: 'ドライブ',
    up: '上の階層へ',
    readFailed: '読み込めませんでした：{{message}}',
    noSubfolders: '（サブフォルダなし）',
  },
  addForm: {
    pathPlaceholder: '追加するフォルダの絶対パス（例：F:\\Projects\\Shared）',
    browse: '参照…',
    hideBrowser: '参照を閉じる',
    systemDialog: 'システムで選択…',
    cancel: 'キャンセル',
    add: '追加',
    adding: '追加中…',
    dialogUnavailable: 'システムのフォルダ選択はデスクトップアプリで利用できます。',
    dialogNotAPath: 'ダイアログからフォルダのパスを取得できませんでした。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
