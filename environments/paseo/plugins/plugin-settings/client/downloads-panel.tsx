import { useTranslation } from '@getpaseo/plugin/client';
import { type ReactElement, useEffect, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';

import { messages } from './hub/translations';
import type { PanelProps } from './panel-props';
import {
  type Candidate,
  files,
  inspect,
  loadFolder,
  pickFolder,
  save,
} from './vendored-modules/android-downloads/storage';

function failure(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

function describe(file: Candidate): string {
  return file.size.toLocaleString() + ' B  ·  ' + new Date(file.modified * 1000).toLocaleString();
}

/** The destination belongs to this device, even when switching daemon connections. */
export function DownloadsPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  const [folder, setFolder] = useState('');
  const [entries, setEntries] = useState<Candidate[]>([]);
  const [message, setMessage] = useState('');
  const [isBusy, setBusy] = useState(false);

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
    void run(async () => setFolder(await loadFolder()));
  }, []);

  function button(label: string, onPress: () => void): ReactElement {
    return (
      <Pressable accessibilityRole="button" disabled={isBusy} onPress={onPress}
        style={{ padding: 12, borderRadius: 8, backgroundColor: colors.surface2, opacity: (isBusy ? 0.5 : 1) }}>
        <Text style={{ color: colors.accent, fontWeight: '600' }}>{label}</Text>
      </Pressable>
    );
  }

  return (
    <View style={{ gap: 12 }}>
      <Text selectable style={{ color: colors.foregroundMuted }}>
        {(folder ? decodeURIComponent(folder.split('/').pop() ?? folder) : t('downloads.empty'))}
      </Text>
      {button(t('downloads.choose'), () => void run(async () => setFolder(await pickFolder(folder))))}
      {button(t('downloads.list'), () => void run(refresh))}
      {isBusy && <Text style={{ color: colors.foreground }}>{t('downloads.busy')}</Text>}
      {!!message && <Text selectable style={{ color: colors.foreground }}>{message}</Text>}
      {entries.length > 0 && <Text style={{ color: colors.foregroundMuted }}>{t('downloads.note')}</Text>}
      {entries.map((file) => (
        <View key={file.uri} style={{ gap: 6, padding: 12, backgroundColor: colors.surface1, borderRadius: 10 }}>
          <Text selectable style={{ color: colors.foreground }}>{file.name}</Text>
          <Text style={{ color: colors.foregroundMuted }}>{describe(file)}</Text>
          {!!folder && button(t('downloads.save'), () => void run(async () => {
            await save(file, folder);
            setMessage(t('downloads.saved') + ' ' + file.name);
            Alert.alert(t('downloads.saved'), file.name);
          }))}
        </View>
      ))}
    </View>
  );
}
