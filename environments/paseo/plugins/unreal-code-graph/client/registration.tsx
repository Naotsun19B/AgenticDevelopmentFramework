import { type PluginWorkspacePanelProps, useSubscription, useTranslation } from '@getpaseo/plugin/client';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { ACTION, SETUP, type SetupAction, type SetupResult } from '../shared/contracts';
import { MESSAGES, type Message } from './messages';

function Pending({ workspace, proposal, finish }: {
  workspace: string;
  proposal: SetupAction;
  finish(result: SetupResult): void;
}): null {
  const connection = useSubscription(SETUP, { workspace, proposal }, finish);
  useEffect(() => {
    if (connection.status === 'error' || connection.status === 'closed') {
      finish('failed');
    }
  }, [connection.status]);
  return null;
}

/** Render the same form in a workspace pane or a narrow Explorer tab. */
export function Registration({ workspaceId, theme, directory, target, close, hint }: PluginWorkspacePanelProps & {
  // Optional setup instructions share the registration form's scroll area.
  hint: ReactElement | false;
  directory: string;
  target: string;
  close(): void;
}): ReactElement {
  const { t } = useTranslation(MESSAGES);
  const { colors } = theme;
  const [executable, setExecutable] = useState('');
  const [database, setDatabase] = useState('');
  const [create, setCreate] = useState(false);
  const [label, setLabel] = useState('');
  const [probe, setProbe] = useState<Extract<SetupResult, { ticket: string }> | null>(null);
  const [readers, setReaders] = useState(false);
  const [engine, setEngine] = useState(false);
  const [updates, setUpdates] = useState(false);
  const [replace, setReplace] = useState(false);
  const [pending, setPending] = useState<SetupAction | null>(null);
  const [notice, setNotice] = useState<Message | null>(null);
  const engineName = probe?.rows.find((row) => row.label === label)?.engine;
  const foreground = { color: colors.foreground };
  const input = { ...foreground, backgroundColor: colors.surface1, borderRadius: 6, padding: 10, minWidth: 0 };
  const rowStyle = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const;

  function reset(): void {
    setProbe(null);
    setNotice(null);
    setLabel('');
    setReaders(false);
    setEngine(false);
    setUpdates(false);
  }

  function start(action: SetupAction): void {
    setNotice(null);
    if (!ACTION.safeParse(action).success) {
      setNotice(action.kind === 'test' ? 'invalidPath' : 'invalidLabel');
      return;
    }
    setPending(action);
  }

  function finish(result: SetupResult): void {
    setPending(null);
    if (typeof result === 'string') {
      setNotice(result === 'cancel' ? null : result);
      return;
    }
    reset();
    if ('path' in result) {
      if (pending?.kind === 'browse' && pending.field === 'exe') {
        setExecutable(result.path);
      } else {
        setDatabase(result.path);
      }
      return;
    }
    setProbe(result);
    setLabel(result.rows.find((row) => row.label === target)?.label ?? result.rows[0]?.label ?? '');
    setNotice('tested');
  }

  function button(title: string, click: () => void, selected = false, disabled = false): ReactElement {
    return (
      <Pressable disabled={!!pending || disabled} onPress={click} accessibilityRole="button"
        style={{ backgroundColor: colors.surface2, borderRadius: 6, padding: 10, opacity: disabled ? 0.45 : 1 }}>
        <Text style={foreground}>{selected ? '✓ ' : ''}{title}</Text>
      </Pressable>
    );
  }

  function check(title: string, checked: boolean, toggle: (value: boolean) => void): ReactElement {
    return (
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} disabled={!!pending}
        style={{ paddingVertical: 5 }} onPress={() => toggle(!checked)}>
        <Text style={foreground}>{checked ? '☑  ' : '☐  '}{title}</Text>
      </Pressable>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: 16, gap: 12, width: '100%', maxWidth: 700 }}>
      {hint}
      <Text style={{ ...foreground, fontSize: 18, fontWeight: '600' }}>{t('setup')}</Text>
      <Text selectable style={{ color: colors.foregroundMuted }}>{directory}</Text>
      {target && check(t('replace') + ' · ' + target, replace, setReplace)}
      <Text style={foreground}>UnrealCodeGraph · ucg.exe</Text>
      <View style={rowStyle}>
        <TextInput style={{ ...input, flex: 1 }} accessibilityLabel="ucg.exe" value={executable}
          editable={!pending} placeholder="D:/Tools/UnrealCodeGraph/bin/ucg.exe" placeholderTextColor={colors.foregroundMuted}
          onChangeText={(value) => { reset(); setExecutable(value); }} />
        {button(t('browse'), () => start({ kind: 'browse', field: 'exe' }))}
      </View>
      <View style={rowStyle}>
        {button(t('existing'), () => { reset(); setCreate(false); setDatabase(''); }, !create)}
        {button(t('create'), () => { reset(); setCreate(true); setDatabase(''); }, create)}
      </View>
      <View style={rowStyle}>
        <TextInput style={{ ...input, flex: 1 }} accessibilityLabel="DB" value={database} editable={!pending}
          placeholder="D:/Indexes/Project.db" placeholderTextColor={colors.foregroundMuted}
          onChangeText={(value) => { reset(); setDatabase(value); }} />
        {button(t('browse'), () => start({ kind: 'browse', field: create ? 'new' : 'existing' }))}
      </View>
      <View style={rowStyle}>
        {button(t('test'), () => start({ kind: 'test', executable, database, create }))}
        {notice && <Text style={{ ...foreground, flexShrink: 1 }}>{t(notice)}</Text>}
      </View>
      {probe && <>
        <Text style={foreground}>{t('label')}</Text>
        {create ? (
          <TextInput style={input} accessibilityLabel={t('label')} editable={!pending} value={label}
            onChangeText={setLabel} maxLength={80} />
        ) : (
          <View style={rowStyle}>{probe.rows.map((row) => (
            <View key={row.label}>{button(row.label, () => {
              setLabel(row.label);
              setReaders(false);
              setEngine(false);
            }, label === row.label)}</View>
          ))}</View>
        )}
        {engineName ? check(t('engine') + ' · ' + engineName, engine, setEngine) : null}
        {check(t('readers'), readers, setReaders)}
        {check(t('updates'), updates, setUpdates)}
        {button(t('register'), () => start({
          kind: 'save', ticket: probe.ticket, label, previous: replace ? target : '', readers: true, updates, engine,
        }), false, !readers || !label || (!!engineName && !engine))}
      </>}
      {pending && <>
        <Pending workspace={workspaceId} proposal={pending} finish={finish} />
        <Text style={foreground}>{t('local')}</Text>
      </>}
      <Pressable onPress={() => pending ? setPending(null) : close()}>
        <Text style={foreground}>{t(pending || target ? 'cancel' : 'reconnect')}</Text>
      </Pressable>
    </ScrollView>
  );
}
