// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  pill: {
    title: 'MCP サーバー',
    label: 'MCP',
  },
  popover: {
    heading: 'MCP サーバー',
    headingWithProvider: 'MCP サーバー · {{provider}}',
    loading: '読み込み中…',
    reloading: 'セッションを再読み込み中…',
    checking: '各サーバーを確認中…',
    notCheckedYet: '未確認',
    summary: '{{loaded}} 件中 {{connected}} 件接続済み · {{time}} 確認',
    checkAgain: '再確認',
    reconnectAll: 'すべて再接続',
    reconnectWaitsForTurn: 'エージェントのターンが終わると再接続できます。',
    reconnectExplained: '「すべて再接続」は「エージェントを再読み込み」と同じように、このチャットのセッションを再読み込みして、すべての MCP サーバーに接続し直します。',
  },
  state: {
    unchecked: '未確認',
    checking: '確認中…',
    connected: '接続済み',
    needsAuth: 'サインインが必要',
    failed: '接続失敗',
    disabled: 'オフ',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
