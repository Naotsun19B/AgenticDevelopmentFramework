// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  settings: {
    title: 'ピアの振り分け',
  },
  screen: {
    settingsPath: '設定：{{path}}',
    notSaved: '保存できませんでした：{{reason}}',
    noSettings: 'ピアの設定がありません。peer パックの設定スキル {{skill}}（{{command}}）で作成してください。',
    unreadableSettings: 'ピアの設定を読み込めません（{{problem}}）。設定ファイルは上書きされないため、ファイルを修正してください。',
    reload: '再読み込み',
    reloadLabel: 'ピアの設定を再読み込み',
    readFailed: 'ピアの設定を読み込めませんでした：{{reason}}',
    packRequired: 'このタブを使うには peer パックをインストールしてください。',
    defaultsHeading: '用途ごとの既定設定',
    defaultsNote: '下に個別設定がないハーネスからの依頼に適用します。ピアを上から順に確認し、依頼を受けられる最初のピアに渡します。',
    harnessHeading: '{{harness}} からの依頼',
    noHarness: 'どのピアにもハーネスが指定されていないため、依頼元のハーネスごとに設定できる項目はありません。',
    peersHeading: 'ピア',
    peersNote: 'この欄は表示専用です。コマンドや引数を変更するには、設定ファイルを編集してください。',
    noPeerDefined: 'ピアが定義されていません。',
  },
  use: {
    readRequests: '読み取り依頼',
    writeRequests: '書き込み依頼',
    otherRequests: '{{mode}} の依頼',
    enabledLabel: 'オン',
    enabledHint: 'オフにすると、以下の設定やハーネスごとの設定にかかわらず、この用途の依頼はピアに送られません。',
    allowSameHarnessLabel: '依頼元と同じハーネスのピアを許可',
    allowSameHarnessHint: '同じハーネスからは別の視点を得にくいため、既定ではオフです。',
    followLabel: '{{use}} の設定に従う',
    followHint: '{{use}} の設定を使用：{{summary}}',
    followOffHint: 'この用途には個別の設定を使います。ここで指定していない項目は {{use}} の設定に従います。',
    inheritedValue: 'ここで変更するまで、{{use}} の設定に従います。',
  },
  cell: {
    followLabel: '用途の既定設定に従う',
    followOffHint: 'オフにすると、このハーネスからの依頼に以下の設定が適用されます。',
    peersFromUse: 'ここで変更するまで、用途の既定設定のピアを使います。',
    allowHarnessLabel: '{{harness}} のピアを許可',
    sameHarnessFromUse: 'ここで変更するまで、用途の既定設定に従います。',
    peersInherited: 'ここで変更するまで、{{use}} の設定のピアを使います。',
    sameHarnessInherited: 'ここで変更するまで、{{use}} の設定に従います。',
    stuck: '一覧のピアはすべて {{harness}} に属しています。{{harness}} のピアは許可されていないため、{{harness}} からの依頼を受けられるピアがいません。',
    summary: '{{peers}}; {{permission}}',
    noPeer: 'ピアなし',
    sameHarnessAllowed: '同じハーネスを許可',
    sameHarnessDenied: '同じハーネスは不可',
  },
  peer: {
    harness: 'ハーネス：{{harness}}',
    startedWith: '起動コマンド：{{command}}',
    startedWithNotFound: '起動コマンド：{{command}}（見つかりません）',
    noCommand: 'コマンドなし',
    read: '読み取り：{{arguments}}',
    write: '書き込み：{{arguments}}',
    lastMessage: '最後の応答：{{lastMessage}}',
    none: 'なし',
  },
  list: {
    empty: 'ピアがないため、この用途の依頼は送られません。',
    notDefined: '未定義',
    harness: 'ハーネス {{harness}}',
    noHarness: 'ハーネスなし',
    noReadRequests: '読み取り依頼不可',
    noWriteRequests: '書き込み依頼不可',
    commandNotFound: 'コマンドが見つかりません',
    moveEarlier: '{{peer}} の優先順位を上げる',
    moveLater: '{{peer}} の優先順位を下げる',
    remove: '{{peer}} を削除',
    add: '{{peer}} を追加',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
