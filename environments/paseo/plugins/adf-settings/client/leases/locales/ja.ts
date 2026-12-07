// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  screen: {
    title: 'セッションリース',
    notReadYet: '未取得',
    updated: '{{time}} 更新 · {{seconds}} 秒ごと',
    refresh: '更新',
    refreshing: '更新中…',
    readFailed: 'リースを読み込めませんでした：{{error}}',
    loading: '読み込み中…',
    empty: '保持中のリースはありません。最近、調整に参加したセッションもありません。',
    stateRoot: '状態の保存先：{{path}}',
    stateRootWithIdleKeys_one: '状態の保存先：{{path}} · 未使用のキー {{count}} 件を省略',
    stateRootWithIdleKeys_other: '状態の保存先：{{path}} · 未使用のキー {{count}} 件を省略',
  },
  keySection: {
    repository: 'リポジトリ',
    sharedResource: '共有リソース',
    unknownRepository: '不明なリポジトリ（キー {{shortKey}}…）',
    unknownSharedResource: '不明な共有リソース（キー {{shortKey}}…）',
    present: '参加中：{{names}}',
    noLiveRecord: '{{name}}（稼働記録なし）',
    noLeases: 'リースはありません。',
  },
  state: {
    held: '保持中',
    expired: '期限切れ',
    holderGone: '保持者終了',
  },
  lease: {
    holder: '保持者：{{holder}}',
    unknownHolder: '保持者不明',
    purpose: '用途：{{purpose}}',
    holderWorksIn: '保持者の作業先：{{path}}',
    sessionLive: 'セッション稼働中',
    expiryUnreadable: '有効期限不明',
    expiredAgo: '{{duration}} 前に期限切れ',
    timeLeft: '残り {{duration}}',
    processRunning: 'pid {{pid}} 実行中',
    processEnded: 'pid {{pid}} 終了',
    release: '解放…',
  },
  duration: {
    seconds: '{{seconds}} 秒',
    minutesSeconds: '{{minutes}} 分 {{seconds}} 秒',
    hoursMinutes: '{{hours}} 時間 {{minutes}} 分',
  },
  confirm: {
    question: '{{holder}} が保持するリース「{{resource}}」を解放しますか？',
    liveHolderNoProcess: 'リースは有効期間内で、確認できるプロセスの情報がないため、保持者はまだ作業中かもしれません。解放すると別のセッションがすぐに「{{resource}}」を取得できるため、ビルド、テスト、コミットが競合するおそれがあります。保持者の作業が止まっているか、リースが不要になったことを確認してから解放してください。',
    liveHolderWithProcess: 'リースは有効期間内で、プロセス（pid {{pid}}）も実行中のため、保持者はまだ作業中かもしれません。解放すると別のセッションがすぐに「{{resource}}」を取得できるため、ビルド、テスト、コミットが競合するおそれがあります。保持者の作業が止まっているか、リースが不要になったことを確認してから解放してください。',
    changedSinceChosen: '選択後にリースが解放され、取得し直されたため、このリースは解放できません。キャンセルして、現在のリースを選択してください。',
    reasonPlaceholder: '理由（任意。イベントログに記録されます）',
    release: '解放',
    releasing: '解放中…',
    cancel: 'キャンセル',
  },
  result: {
    released: '{{keyTitle}} のリース「{{resource}}」を解放しました。',
    releasedLiveHolder: '{{keyTitle}} のリース「{{resource}}」を解放しました。保持者はまだ稼働中で、解放は通知されません。',
    absent: '{{keyTitle}} のリース「{{resource}}」はすでになく、解放は行われませんでした。',
    changed: '確認中に {{keyTitle}} のリース「{{resource}}」が解放され、取得し直されたため、解放できませんでした。新しいリースを確認して選び直してください。',
    changedNowHeld: '確認中に {{keyTitle}} のリース「{{resource}}」が解放され、取得し直されたため、解放できませんでした（現在の保持者：{{currentHolder}}）。新しいリースを確認して選び直してください。',
    busy: '{{keyTitle}} のリース「{{resource}}」を別のプロセスが処理中だったため、解放できませんでした。もう一度お試しください。',
    failed: '{{keyTitle}} のリース「{{resource}}」を解放できませんでした。',
    failedWithError: '{{keyTitle}} のリース「{{resource}}」を解放できませんでした：{{error}}',
    requestFailed: 'リース「{{resource}}」を解放できませんでした：{{error}}',
    noLongerListed: '{{keyTitle}} のリース「{{resource}}」が一覧からなくなったため、解放は行われませんでした。',
  },
  sessions: {
    heading: '稼働中のセッション（{{sessionCount}} 件）',
    empty: '稼働中のセッションの記録がありません。セッションを記録しないエージェントは一覧に表示されません。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
