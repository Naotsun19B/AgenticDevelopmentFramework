// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  sidebar: {
    itemTitle: '{{source}} の状態',
  },
  details: {
    weekly: '週次予測（ローカル履歴）',
    raw: '重み付け前',
    weighted: '重み付き',
    collecting: 'データ収集中 · ログ取り込み後に更新',
    average: '今週のトークン / 1%',
    capacity: '週次枠100%換算',
    remaining: '推定残りトークン',
    pace: '直近3時間のトークン / 時',
    exhaustion: '上限到達の見込み',
    safe: 'リセットまで持つ見込み',
    idle: '直近の消費なし',
    exhausted: '上限に到達',
    early: 'リセットの約{{hours}}時間前',
    providerFallback: 'プロバイダー',
    refresh: '更新',
    refreshing: '更新中…',
    loadFailed: '利用状況を読み込めませんでした：{{error}}',
    refreshFailed: '更新に失敗しました',
    loading: '利用状況を読み込み中…',
    noData: '利用状況データなし',
    accountName: '{{source}}（{{account}}）',
    updated: '{{ago}} に更新',
    noSuccessfulUpdate: '取得履歴なし',
    statusPage: 'ステータスページ',
    openStatusPage: 'ステータスページを開く',
  },
  window: {
    used: '{{percent}} 使用済み',
    usedAndReset: '{{percent}} 使用済み · {{reset}}',
    resetsIn: '{{span}} 後にリセット',
    resettingNow: 'リセット中',
    resetTimePassed: 'リセット時刻経過',
  },
  balance: {
    left: '残り {{remaining}}',
    leftOf: '残り {{remaining}} / {{limit}}',
    used: '{{used}} 使用済み',
    usedOf: '{{used}} / {{limit}} 使用済み',
  },
  span: {
    days: '{{days}} 日',
    daysHours: '{{days}} 日 {{hours}} 時間',
    hours: '{{hours}} 時間',
    hoursMinutes: '{{hours}} 時間 {{minutes}} 分',
    minutes: '{{minutes}} 分',
  },
  ago: {
    justNow: 'たった今',
    days: '{{days}} 日前',
    hours: '{{hours}} 時間前',
    minutes: '{{minutes}} 分前',
  },
  serviceState: {
    checking: '確認中',
    operational: '正常稼働',
    suspectedIssue: '問題の可能性あり',
    degradedPerformance: 'パフォーマンス低下',
    partialOutage: '一部で障害発生',
    majorOutage: '大規模障害',
    monitoring: '監視中',
    maintenance: 'メンテナンス中',
    unknown: '状態不明',
    withElapsed: '{{state}} · {{elapsed}}',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
