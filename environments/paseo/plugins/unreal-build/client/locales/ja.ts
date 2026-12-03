// The plugin's UI text in Japanese. A key left out here shows in English.

import type { Translation } from '../translations';

import type { EN_MESSAGES } from './en';

/** Every UI message of the plugin, in Japanese. */
export const JA_MESSAGES = {
  common: {
    loading: '読み込み中…',
    cancel: 'キャンセル',
    close: '閉じる',
  },
  header: {
    title: 'Unreal Engine',
    idleLabel: 'Unreal Engine',
  },
  menu: {
    build: 'ビルド',
    cancelBuild: 'ビルドを中止…',
    buildAndLaunch: 'ビルドしてエディタを起動',
    launch: 'エディタを起動',
    runTests: 'Automation Test を実行…',
    clean: 'クリーン',
    details: 'ビルドの詳細とログ',
  },
  shortLabel: {
    building: 'UE ビルド中',
    buildingPercent: 'UE ビルド中 {{percent}}%',
    waiting: 'UE エンジン待ち',
    stalled: 'UE ビルド停滞',
    interrupted: 'UE ビルド中断',
    succeeded: 'UE ビルド成功',
    hookFailed: 'UE ビルド後フック失敗',
    failed: 'UE ビルド失敗',
    failedWithErrors_other: 'UE ビルド失敗 · エラー {{count}} 件',
    cancelled: 'UE ビルド中止',
  },
  phase: {
    waiting: 'エンジンの空きを待っています',
    running: 'ビルド中です',
    stalled: 'ビルドの進捗が止まっています',
    abandoned: 'ビルドが長時間続いています',
    interrupted: 'ビルドが中断されました（build.py のプロセスが終了しました）',
    succeeded: 'ビルドが成功しました',
    failed: 'ビルドに失敗しました',
    cancelled: 'ビルドが中止されました',
    hookFailed: 'ビルド後のフックに失敗しました',
  },
  detail: {
    empty: '表示できる UE ビルドはありません。',
    heading: '{{project}} — {{phase}}',
    elapsed: '経過 {{time}}',
    took: '所要時間 {{time}}',
    engineVersion: 'UE {{version}}',
    preparing: '準備中（UnrealBuildTool が処理数を集計する前です）',
    engineHeldBy: '別のビルドがエンジンを使用中です：{{purpose}}',
    unknownPurpose: '不明',
    earlierBuildProgress: '先行ビルド {{percent}}%  [{{done}}/{{total}}]',
    startsAfterEarlier: '先行ビルドが終わるとコンパイルを開始します。',
    errorsShown_other: 'エラー {{count}} 件（先頭 {{limit}} 件を表示）',
    errorCount_other: 'エラー {{count}} 件',
    warningCount_other: '警告 {{count}} 件',
    problemCounts: '{{errors}} · {{warnings}}',
  },
  log: {
    heading: 'ログの末尾（{{fileName}}）',
    readFailed: 'ログを読み込めませんでした：{{error}}',
    empty: 'ログなし',
  },
  test: {
    heading: '{{project}} — Automation Test を実行',
    patternHint: 'テスト名のパターン（前方一致。複数指定はカンマ区切り）',
    patternLabel: 'テスト名のパターン',
    patternExample: '例：{{example}}',
    run: '実行',
  },
  stop: {
    heading: '{{project}} のビルドを中止 — {{selection}}',
    explainShared: 'このビルドはリースを保持しており、ほかのセッションが待機している可能性があります。build.py に停止とリースの解放を要求します。このビルドに合流したセッションは、それぞれ改めてビルドを実行します。',
    explainLocal: 'Visual Studio や Rider でビルドを止めるときと同じように、関連するプロセスをまとめて終了します。',
    confirm: 'ビルドを中止',
    forceStop: '強制停止',
    forceWarning: '強制停止はビルドのプロセスツリーを外部から終了します。リースは期限まで残るため、ほかのセッションのビルドが最長 20 分待つことがあります。',
    failed: 'ビルドを中止できませんでした：{{error}}',
    cancelled: 'ビルドを中止しました。',
    notRunning: 'ビルドはすでに終了しています。',
    requested: '停止を要求しました。build.py がリースを解放して終了するのを待っています…',
    stillRunning_other: '{{count}} 秒経過しましたが、まだ実行中です。',
    olderBuildPy: 'このビルドは古いバージョンの build.py で実行されており、停止要求を読み取れません。',
  },
} as const satisfies Translation<typeof EN_MESSAGES>;
