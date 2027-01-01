import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { ScrollView, SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useEffect, useReducer } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';

import { createRecorder } from './client/recorder';
import { RECORD } from './shared/contracts';

const SCREEN = 'android-performance';

function duration(value: number | null | undefined): string {
  return (value === null || value === undefined ? '—' : Math.round(value) + ' ms');
}

function Row({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return <SidebarRow icon="Activity" active={currentScreen?.screenId === SCREEN}
    onPress={() => openScreen({ screenId: SCREEN })} />;
}

/** Foreground sampling starts at plugin load, independent of sidebar visibility. */
export default function contribute(client: PluginClientContext): () => void {
  if (Platform.OS !== 'android') {
    return () => {};
  }

  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  const recorder = createRecorder((samples, sentMs) => client.rpc(RECORD, { run, samples, sentMs }));
  const state = AppState.addEventListener('change', (next) => recorder.foreground(next === 'active'));
  recorder.foreground(AppState.currentState === 'active');

  function Dashboard({ theme }: PluginScreenProps): ReactElement {
    const colors = theme.colors;
    const [, redraw] = useReducer((value: number) => value + 1, 0);
    useEffect(() => recorder.subscribe(redraw), []);
    const snapshot = recorder.snapshot();
    const { reply, previousRpcMs, pending, failures, dropped, history, isPaused } = snapshot;
    const latest = history.find((sample) => sample.ticks > 0);
    const muted = { color: colors.foregroundMuted, fontSize: 13 };
    const heading = { color: colors.foreground, fontWeight: '600', fontSize: 17 } as const;
    const card = { backgroundColor: colors.surface1, borderRadius: 12, padding: 14, gap: 8 };
    const action = { backgroundColor: colors.surface2, borderRadius: 8, padding: 12 };

    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={heading}>{(isPaused ? '計測を一時停止中' : 'Android の応答を計測中')}</Text>
          <Text style={muted}>この画面を閉じても、アプリの使用中は約15秒ごとに PC へ記録します。</Text>
          <View style={card}>
            <Text style={heading}>JS 遅延の最大値　{duration(latest?.peakMs)}</Text>
            <Text style={muted}>直近の区間で 500 ms 以上　{latest?.over500 ?? 0} 回</Text>
            <Text style={muted}>計測用 RPC 往復　{duration(previousRpcMs)}</Text>
            <Text style={muted}>デーモン全体の稼働数　{reply?.running ?? '—'}</Text>
            <Text style={muted}>デーモンの最大遅延　{duration(reply?.loopMs)}</Text>
          </View>
          <Text style={muted}>PC 最終受信　{(reply ? new Date(reply.receivedMs).toLocaleTimeString() : '未確認')}</Text>
          <Text style={muted}>送信待ち {pending}　失敗 {failures}　破棄 {dropped}</Text>
          {!isPaused && (
            <Pressable accessibilityRole="button" style={action} onPress={recorder.mark}>
              <Text style={{ color: colors.accent }}>重かった時刻を記録</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" style={action} onPress={recorder.toggle}>
            <Text style={{ color: colors.foreground }}>{(isPaused ? '計測を再開' : '計測を一時停止')}</Text>
          </Pressable>
          <Text style={heading}>最近の記録</Text>
          {history.map((sample) => (
            <Text key={sample.sequence} style={muted}>
              {new Date(sample.endMs).toLocaleTimeString()}　{sample.reason}　最大 {duration(sample.peakMs)}
            </Text>
          ))}
        </View>
      </ScrollView>
    );
  }

  const title = 'Android Performance';
  const removeScreen = client.addScreen({ id: SCREEN, title, Component: Dashboard });
  const removeRow = client.addSidebarHeaderItem({ id: SCREEN, title, Component: Row });
  return () => {
    state.remove();
    recorder.dispose();
    void removeRow();
    void removeScreen();
  };
}
