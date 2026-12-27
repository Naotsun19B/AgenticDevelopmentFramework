// The settings screen's own UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the settings screen itself, in Japanese. */
export const JA_MESSAGES = {
  title: 'Plugin Settings',
  backToCategories: 'すべての設定',
  groups: {
    agents: 'エージェント',
    coordination: 'セッション間の調整',
    paseo: 'Paseo',
  },
  downloads: {
    empty: 'ダウンロード内に Paseo フォルダーを作成して選択してください。',
    choose: '保存先を選択',
    list: '一時ファイルを表示・更新',
    busy: '処理中…',
    note: 'ダウンロード以外のキャッシュも含まれます。受信済みのファイルだけを選んでください。',
    save: '端末に保存',
    saved: '保存しました',
  },
  categories: {
    androidDownloads: {
      title: 'Android Downloads',
      description: 'この端末の保存先を選ぶと、新しいファイルを検出するたびに保存を確認します。',
    },
    peerRouting: {
      title: 'Peer Routing',
      description:
        '各ハーネスが第二意見を求めるピアを、コードレビュー、執筆レビュー、一般の質問（/peer:ask）ごとに設定します。個別に設定していない用途は、一般の質問の設定に従います。',
    },
    delegation: {
      title: 'Delegation',
      description: 'プロジェクトへの書き込みを伴うことがある /peer:delegate の作業依頼を、どのピアに渡すか設定します。',
    },
    workflow: {
      title: 'Workflow',
      description: '各 Workflow スキルを実行するモデルと、スキルが委譲する作業を受けるピアを設定します。',
    },
    sessionLeases: {
      title: 'Session Leases',
      description: 'session-coordination がこのマシン上のエージェントセッションのために保持するリースを確認し、手動で解放できます。',
    },
    newChat: {
      title: 'New Chat',
      description: '新しいチャットを始めるときのモードと Effort を、プロバイダーごとに設定します。',
    },
    questionAssist: {
      title: 'Question Assist',
      description: 'AskUserQuestion の内容の AI による解説と追加質問に使うモデルを設定します。',
    },
    commandButtons: {
      title: 'Command Buttons',
      description: '応答が推奨するコマンドを実行する、入力欄の上のボタンを設定します。',
    },
    todo: { title: 'TODO', description: '全ワークスペースで使う添付先とカテゴリを設定します。' },
    features: {
      title: 'Features',
      description: '.ai-work の文書を Features パネルや Q&A パネルで選んだときの開き方を設定します。',
    },
    folders: {
      title: 'Folders',
      description: 'Folders パネルに表示されるワークスペースのフォルダツリーで、各項目の Git の状態の印を設定します。',
    },
    providerStatus: {
      title: 'Provider Status',
      description: '各プロバイダーの利用状況とサービスの状態を表示する、サイドバーの行を設定します。',
    },
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
