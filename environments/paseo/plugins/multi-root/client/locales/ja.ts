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
  // Paseo's own Files panel's Japanese, copied as it is (including what it leaves in English).
  menu: {
    newFile: '新規ファイル',
    newFolder: '新規フォルダ',
    collapseFolder: 'フォルダを折りたたむ',
    openIn: '{{target}}で開く',
    openToSide: '横に開く',
    copyPath: 'パスをコピー',
    copyRelativePath: '相対パスをコピー',
    revealIn: '{{target}}で表示',
    openInDefaultApp: '既定のアプリで開く',
    download: 'ダウンロード',
    addToChat: 'チャットに追加',
    rename: '名前を変更',
    duplicate: '複製',
    delete: '削除',
    backdrop: 'メニューの背景',
    copiedLabel: '{{label}}をコピーしました',
    pathCopiedLabel: 'パス',
    relativePathCopiedLabel: '相対パス',
    copyFailed: 'コピーに失敗しました',
    revealFailed: 'エントリの表示に失敗しました',
    openInDefaultAppFailed: '既定のアプリでファイルを開けませんでした',
    openFolderFailed: 'Couldn\'t open folder',
    downloadFailed: 'ファイルのダウンロードに失敗しました。',
    createFailed: 'エントリの作成に失敗しました',
    renameFailed: 'エントリの名前変更に失敗しました',
    duplicateFailed: 'エントリの複製に失敗しました',
    deleteFailed: 'エントリの削除に失敗しました',
    filePlaceholder: 'ファイル名',
    folderPlaceholder: 'フォルダ名',
    searchFiles: 'ファイルを検索',
    confirmDelete: {
      fileTitle: 'ファイルを削除しますか？',
      folderTitle: 'フォルダを削除しますか？',
      message: '「{{name}}」は完全に削除されます。',
      confirm: '削除',
      cancel: 'キャンセル',
    },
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
