import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { ScrollView, SidebarRow } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useEffect, useState } from 'react';
import { Alert, AppState, Platform, Pressable, Text, View } from 'react-native';

import { type Candidate, files, inspect, loadFolder, pickFolder, save } from './client/storage';

const SCREEN = 'android-downloads';

function failure(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

function describe(file: Candidate): string {
  return file.size.toLocaleString() + ' B  ·  ' + new Date(file.modified * 1000).toLocaleString();
}

/** Watch only an explicitly requested download window, including time spent in the share sheet. */
function watch(folder: string, finished: () => void): () => void {
  const known = new Set(files());
  const deadline = Date.now() + 600000;
  let isBusy = false;
  let isStopped = false;
  const stop = (): void => {
    clearInterval(timer);
    isStopped = true;
    finished();
  };

  async function check(): Promise<void> {
    if (isStopped || isBusy || AppState.currentState !== 'active') {
      return;
    }

    if (Date.now() > deadline) {
      stop();
      return;
    }

    isBusy = true;
    try {
      for (const uri of files()) {
        if (known.has(uri)) {
          continue;
        }

        const file = await inspect(uri);
        if (!file || Date.now() - file.modified * 1000 < 3000 || isStopped) {
          continue;
        }

        stop();
        Alert.alert('このファイルを保存しますか？', file.name + '\n' + describe(file) + '\n' + decodeURIComponent(folder), [
          { text: 'キャンセル', style: 'cancel' },
          {
            text: '保存',
            onPress: () => {
              void save(file, folder).then(
                () => Alert.alert('保存しました', file.name),
                (error: unknown) => Alert.alert('保存できませんでした', failure(error)),
              );
            },
          },
        ]);
        break;
      }
    } catch (error) {
      stop();
      Alert.alert('Android Downloads', failure(error));
    } finally {
      isBusy = false;
    }
  }

  const timer = setInterval(() => void check(), 3000);
  return stop;
}

/** Register only on Android, keeping the observer alive while navigating back to Files. */
export default function contribute(client: PluginClientContext): () => void {
  if (Platform.OS !== 'android') {
    return () => {};
  }

  let stopWatching: (() => void) | undefined;
  let notify = (): void => {};

  function Downloads({ theme }: PluginScreenProps): ReactElement {
    const colors = theme.colors;
    const [folder, setFolder] = useState('');
    const [entries, setEntries] = useState<Candidate[]>([]);
    const [message, setMessage] = useState('');
    const [isBusy, setBusy] = useState(false);
    const [isWatching, setWatching] = useState(Boolean(stopWatching));

    async function run(action: () => Promise<void>): Promise<void> {
      setBusy(true);
      setMessage('');
      try {
        await action();
      } catch (error) {
        setMessage(failure(error));
      } finally {
        setBusy(false);
      }
    }

    async function refresh(): Promise<void> {
      setFolder(await loadFolder());
      const candidates = await Promise.all(files().map(inspect));
      const existing = candidates.filter((file): file is Candidate => file !== undefined);
      setEntries(existing.sort((left, right) => right.modified - left.modified));
    }

    useEffect(() => {
      notify = () => setWatching(Boolean(stopWatching));
      void run(refresh);
      return () => {
        notify = () => {};
      };
    }, []);

    function toggle(): void {
      if (stopWatching) {
        stopWatching();
        return;
      }

      void run(async () => {
        stopWatching = watch(folder, () => {
          stopWatching = undefined;
          notify();
        });
        notify();
      });
    }

    function button(label: string, onPress: () => void): ReactElement {
      return (
        <Pressable accessibilityRole="button" disabled={isBusy} onPress={onPress}
          style={{ padding: 12, borderRadius: 8, backgroundColor: colors.surface2, opacity: (isBusy ? 0.5 : 1) }}>
          <Text style={{ color: colors.accent, fontWeight: '600' }}>{label}</Text>
        </Pressable>
      );
    }

    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={{ color: colors.foreground, fontSize: 18, fontWeight: '600' }}>端末に保存</Text>
          <Text style={{ color: colors.foregroundMuted }}>
            {folder ? decodeURIComponent(folder.split('/').pop() ?? folder) : 'ダウンロード内に Paseo フォルダーを作成して選択してください。'}
          </Text>
          {!isWatching && button('保存先を選択', () => void run(async () => setFolder(await pickFolder(folder))))}
          {!!folder && button((isWatching ? '検出を停止' : '次のダウンロードを検出（10 分間）'), toggle)}
          <Text style={{ color: colors.foregroundMuted }}>
            検出を開始したらファイルをダウンロードし、共有画面を閉じてください。候補が表示されたら名前を確認して保存します。
          </Text>
          {button('一覧を更新', () => void run(refresh))}
          {isBusy && <Text style={{ color: colors.foreground }}>処理中…</Text>}
          {!!message && <Text selectable style={{ color: colors.foreground }}>{message}</Text>}
          <Text style={{ color: colors.foreground, fontWeight: '600' }}>一時ファイル（{entries.length}）</Text>
          <Text style={{ color: colors.foregroundMuted }}>
            ダウンロード以外のキャッシュも含まれます。受信が完了したファイルだけを選んでください。元のファイルは残ります。
          </Text>
          {entries.map((file) => (
            <View key={file.uri} style={{ gap: 6, padding: 12, backgroundColor: colors.surface1, borderRadius: 10 }}>
              <Text selectable style={{ color: colors.foreground }}>{file.name}</Text>
              <Text style={{ color: colors.foregroundMuted }}>{describe(file)}</Text>
              {!!folder && button('端末に保存', () => void run(async () => {
                await save(file, folder);
                setMessage(file.name + ' を保存しました。');
                Alert.alert('保存しました', file.name);
              }))}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  }

  function Row({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
    return <SidebarRow icon="Download" active={currentScreen?.screenId === SCREEN}
      onPress={() => openScreen({ screenId: SCREEN })} />;
  }

  const title = 'Android Downloads';
  const removeScreen = client.addScreen({ id: SCREEN, title, Component: Downloads });
  const removeRow = client.addSidebarHeaderItem({ id: SCREEN, title, Component: Row });
  return () => {
    stopWatching?.();
    void removeRow();
    void removeScreen();
  };
}
