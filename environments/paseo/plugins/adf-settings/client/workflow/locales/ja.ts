// The panel's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the panel, in Japanese. */
export const JA_MESSAGES = {
  title: 'Workflow',
  steps: {
    sectionTitle: 'ステップごとのモデル',
    intro:
      'チャットで対象の Workflow スキルを実行すると、Paseo はまずここで指定したモデルに切り替えます。同じプロバイダーなら今のチャットで切り替え、別のプロバイダーなら同じワークスペースに新しいチャットを作ってスキルを実行します。',
    keepCurrent: '現在のチャットのモデルを使う',
    unavailable: '{{provider}} / {{model}}（現在は選択できません）',
    optionLabel: '{{provider}} · {{model}}',
    phaseSpec: '仕様策定',
    phasePlan: '計画',
    phaseBuild: '実装とテスト',
    phaseWrapUp: '完了処理',
    providersFailed: 'プロバイダーとモデルの一覧を取得できませんでした：{{reason}}',
    readFailed: 'モデルの振り分け設定を読み込めませんでした：{{reason}}',
    saveFailed: '保存できませんでした：{{reason}}',
    savedTo: '{{file}} に保存しました。workflow-routing と command-buttons は使用するたびにこのファイルを読み込みます。',
  },
  delegation: {
    sectionTitle: 'ステップ内の Delegation',
    intro: 'Workflow スキルが委譲するビルド、テスト、小さな修正をどのピアに渡すか設定します。/workflow:set-delegation でも設定できます。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
