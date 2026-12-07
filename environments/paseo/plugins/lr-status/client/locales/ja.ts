// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  pill: {
    title: 'Lightweight Router',
  },
  status: {
    intro: 'lightweight-router（LR）は、低コストの Haiku で Claude の各ターンを判定する Mod です。Claude Desktop のステータスラインと同じ情報を表示します。',
    nativeIntro: 'ターン終了時に lightweight-router（LR）の停止フックが行った判定を表示します。',
    awaitingVerdict: '停止フックの判定が届くと、ここに表示されます。',
    settingsHeading: '設定',
    settingsMeaning: '動作モード、ターン終了ガードのオン・オフ、判定モデルを表示します。',
    routingHeading: 'ルーティング',
    turnEndGuardHeading: 'ターン終了ガード',
  },
  route: {
    primary: 'メインモデルが引き続き対応します',
    readOnly: '読み取り専用の調査で対応できます',
    sourceExplorer: 'UE のソース調査はサブエージェントに委任できます',
    implWorker: '実装は作業担当のエージェントに委任できます',
    verify: 'ビルドとテストの検証は委任できます',
    askUser: '利用者の判断が必要です',
    noAction: '対応は不要です',
    confidence: '確信度 {{confidence}}',
    classifierFailed: '分類に失敗したため既定の判定を使用',
    meaning: '{{route}}（{{confidence}}）。shadow モードでは判定だけを記録し、メインモデルの動作には反映しません。',
  },
  guard: {
    blockedAsk: '応答本文の質問で終えようとしたため、ターンの終了を差し戻しました（質問ツールで聞き直しました）',
    blockedDeclare: '実行の宣言で終えようとしたため、ターンの終了を差し戻しました（終了前に実行させました）',
    blockedNextCommand: '推奨コマンドのブロックの書式が崩れていたため、ターンの終了を差し戻しました（書き直させました）',
    blockedOther: 'ターンの終了を差し戻しました（{{block}}）',
    allowed: '最後の文に問題がなかったため、ターンの終了を許可しました',
    decidedByModel: 'Haiku で判定しました。',
    decidedByRegex: '確信度が低いため、正規表現で判定しました。',
    decidedByNative: '停止フックが書式と文末を検査しました。',
    decidedByLocalModel: '停止フックがローカルモデルで文末を判定しました。',
    meaning: '{{verdict}}。{{decidedBy}}',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
