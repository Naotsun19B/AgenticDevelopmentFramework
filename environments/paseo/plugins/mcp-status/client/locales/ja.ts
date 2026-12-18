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
    on: '有効',
    tools: 'ツール',
    live: 'セッション · ',
    refresh: '一覧更新',
    probe: '疎通確認',
    enable: '有効にする',
    disable: '無効にする',
    cancel: 'キャンセル',
    restart: 'プロセス再起動',
    reconnect: '再接続',
    global: 'Codex 全体の config.toml を変更します。反映にはセッションを再読み込みしてください。',
    project: 'このプロジェクトの設定を変更します。反映には必要に応じて再読み込みしてください。',
    explanation: '行をタップして操作。疎通確認は別接続です。ツールは取得できた範囲を表示します。',
    heading: 'MCP サーバー',
    headingWithProvider: 'MCP サーバー · {{provider}}',
    loading: '読み込み中…',
    reloading: 'セッションを再読み込み中…',
    checking: '更新中…',
    notCheckedYet: '未確認',
    summary: '疎通成功 {{connected}} 件 · 有効 {{loaded}} 件 · 更新 {{time}}',
    checkAgain: '全件疎通確認',
    reconnectAll: 'すべて再接続',
    reconnectWaitsForTurn: 'エージェントのターンが終わると再接続できます。',
    reconnectExplained: '「すべて再接続」は「エージェントを再読み込み」と同じように、このチャットのセッションを再読み込みして、すべての MCP サーバーに接続し直します。',
  },
  state: {
    unchecked: '未確認',
    checking: '確認中…',
    connected: '疎通成功',
    needsAuth: 'サインインが必要',
    failed: '接続失敗',
    disabled: 'オフ',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
