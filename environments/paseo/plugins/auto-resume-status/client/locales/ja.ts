// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  common: {
    unknown: '不明',
    unknownReason: '不明',
    couldNotSchedule: '送信を予約できませんでした：{{reason}}',
    couldNotCancel: 'キャンセルできませんでした：{{reason}}',
  },
  resumePill: {
    title: '自動再開',
    waitingLabel: '自動再開 {{clock}} ({{attempt}}/{{maxConsecutive}})',
    stoppedLabel: '自動再開停止',
  },
  resumeStatus: {
    waitingHeading: 'API エラーで中断（自動再開待ち）',
    stoppedHeading: '自動再開停止',
    waitingDetail: '{{clock}} に再開メッセージを自動送信します（連続 {{maxConsecutive}} 回までのうち {{attempt}} 回目）。先にメッセージを送ると、自動再開はキャンセルされます。',
    stoppedDetail_other: '連続 {{count}} 回または 1 時間あたりの上限に達したため、自動再開を停止しました。続けるにはメッセージを送信してください。',
    errorLine: 'エラー：{{label}} · {{clock}} 更新',
    cancelButton: '自動再開をキャンセル',
    cancelled: 'キャンセル済み',
  },
  scheduleButton: {
    title: 'メッセージの送信予約',
    writeFirst: 'メッセージを入力してから予約してください。',
    unknownAgent: '入力欄に対応するエージェントを特定できませんでした。入力欄をクリックして、もう一度お試しください。',
  },
  scheduleCommand: {
    description: 'このエージェントへのメッセージを送信予約',
    argumentHint: '<時刻> [--interrupt] <メッセージ>',
    usage: '使い方：/{{command}} {{argumentHint}}（時刻の指定：15:00、30m、2h、1h30m、reset）',
  },
  scheduleDialog: {
    title: 'メッセージの送信予約',
    intro: '入力欄のメッセージを指定した時刻に {{agent}} へ送信します。',
    introUnnamedAgent: '入力欄のメッセージを指定した時刻にエージェントへ送信します。',
    whenHeading: '送信時刻',
    in30m: '30 分後',
    in1h: '1 時間後',
    in3h: '3 時間後',
    at: '時刻指定',
    clockPlaceholder: 'HH:MM',
    clockAccessibilityLabel: '送信時刻（HH:MM 形式）',
    atReset: '利用上限のリセット時',
    resetChecking: '確認中…',
    resetUnreadable: '利用状況を取得できませんでした',
    resetNotReached: '利用上限に未到達',
    resetsAt: '{{time}} にリセット',
    busyHeading: 'エージェントが実行中の場合',
    waitForTurn: 'ターンの終了を待つ',
    waitForTurnHint: '実行中のターンが終わり次第、送信します',
    interrupt: 'ターンを中断',
    interruptHint: '実行中のターンを中断して送信します',
    choiceWithNote: '{{label}}、{{note}}',
    emptyMessage: 'メッセージが空です。先に入力欄にメッセージを入力してください。',
    scheduledFor: '{{time}} に送信予約済み',
    cancel: 'キャンセル',
    schedule: '予約',
    scheduling: '予約中…',
  },
  scheduledPill: {
    title: '送信予約済みメッセージ',
    label_other: '送信予約 {{count}} 件',
  },
  scheduledList: {
    heading: '送信予約済みメッセージ',
    empty: '送信予約はありません。',
    interrupts: '実行中のターンを中断',
    waits: 'ターンの終了を待つ',
    atReset: '{{time}}（利用上限のリセット時）',
    cancel: 'キャンセル',
    cancelAccessibilityLabel: '{{time}} の送信予約をキャンセル',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
