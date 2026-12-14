import { type PluginHostProps, useRpc } from '@getpaseo/plugin/client';
import { TextInput } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { Action, Board } from '../../../shared/vendored-modules/todo/model';
import { FOLDERS, TODO_RPC } from '../../../shared/vendored-modules/todo/rpc';

type Themed = Pick<PluginHostProps, 'theme'>;
const PALETTE = ['#7a6aa8', '#3d7ea6', '#388068', '#a4673a', '#b05c80', '#6a70b8', '#368080', '#b06260', '#8f7838', '#5179b0'] as const;

/** Paseo's default project icon palette and unsigned identity hash. */
export function identityColor(key: string): string {
  let hash = 0;
  for (const character of key) {
    hash = (31 * hash + character.charCodeAt(0)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

/** Refresh other windows' changes without replacing local drafts. */
export function useBoard(hostId = 'settings'): {
  state?: Board;
  isBusy: boolean;
  message: string;
  run: (command: Action, success?: () => void) => void;
} {
  const call = useRpc(TODO_RPC);
  const cache = useQueryClient();
  const queryKey = ['todo-panel', 'board', hostId] as const;
  const query = useQuery({ queryKey, queryFn: () => call({ kind: 'read' }), refetchInterval: 5000 });
  const mutation = useMutation({
    mutationFn: (command: Action) => call(command),
    onSuccess: async (saved) => {
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, saved);
    },
  });
  return {
    state: query.data,
    isBusy: mutation.isPending,
    message: query.error?.message ?? mutation.error?.message ?? (query.isPending ? 'Loading…' : ''),
    // A successful submission must clear its draft even if the tab unmounts before the reply.
    run: (command, success) => {
      void mutation.mutateAsync(command).then(() => success?.(), () => undefined);
    },
  };
}

/** Compact action shared by the editor and the list. */
export function Button(props: Themed & {
  label: string;
  onPress: () => void;
  isActive?: boolean;
  isDisabled?: boolean;
  tone?: 'success' | 'danger';
}): ReactElement {
  const colors = props.theme.colors;
  const tone = props.tone;
  const tint = (tone === 'success' ? colors.statusSuccess : (tone === 'danger' ? colors.statusDanger : undefined));
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.isDisabled}
      onPress={props.onPress}
      style={{
        borderRadius: 6, paddingHorizontal: 10, paddingVertical: 7,
        borderWidth: 1, borderColor: tint ?? (props.isActive ? colors.accent : colors.border),
        backgroundColor: (props.isActive ? colors.accent : colors.surface1),
        opacity: (props.isDisabled ? 0.5 : 1),
      }}
    >
      <Text style={{ color: tint ?? (props.isActive ? colors.accentForeground : colors.foreground) }}>{props.label}</Text>
    </Pressable>
  );
}

/** Inputs keep the host's theme on both desktop and mobile. */
export function Field(props: Themed & {
  hint: string;
  value: string;
  set: (value: string) => void;
  isMultiline?: boolean;
}): ReactElement {
  const colors = props.theme.colors;
  return (
    <TextInput
      accessibilityLabel={props.hint}
      placeholder={props.hint}
      placeholderTextColor={colors.foregroundMuted}
      value={props.value}
      autoCapitalize="none"
      autoCorrect={false}
      multiline={props.isMultiline}
      onChangeText={props.set}
      style={{
        color: colors.foreground, backgroundColor: colors.surface0,
        borderColor: colors.border, borderWidth: 1, borderRadius: 6, padding: 9,
      }}
    />
  );
}

/** Settings always lists every row. The composer also allows multi-selection. */
export function Categories({ theme, state, run, selected, toggle }: Themed & {
  state: Board;
  run: ReturnType<typeof useBoard>['run'];
  selected?: readonly string[];
  toggle?: (id: string) => void;
}): ReactElement {
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(PALETTE[0]);
  const [removing, setRemoving] = useState<string>();
  function reset(): void {
    setEditing(undefined);
    setRemoving(undefined);
    setName('');
    setColor(PALETTE[0]);
  }

  return (
    <View style={{ gap: 8, padding: 8, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 }}>
      {state.categories.map((row) => (
        <View key={row.id} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <View style={{ width: 13, height: 13, borderRadius: 7, backgroundColor: row.color ?? theme.colors.accent }} />
          {toggle ? (
            <Button theme={theme} label={row.name} isActive={selected?.includes(row.id)} onPress={() => toggle(row.id)} />
          ) : <Text style={{ color: theme.colors.foreground }}>{row.name}</Text>}
          <Button theme={theme} label="Edit" onPress={() => {
            reset();
            setEditing(row.id);
            setName(row.name);
            setColor(row.color ?? PALETTE[0]);
          }} />
          <Button theme={theme} tone="danger" label={(removing === row.id ? 'Remove from all tasks?' : 'Delete')} onPress={() => {
            if (removing === row.id) {
              run({ kind: 'removeCategory', id: row.id }, reset);
            } else {
              reset();
              setRemoving(row.id);
            }
          }} />
          {removing === row.id && <Button theme={theme} label="Cancel" onPress={reset} />}
        </View>
      ))}
      <Field theme={theme} hint="Category name" value={name} set={setName} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {PALETTE.map((value) => (
          <Pressable key={value} accessibilityRole="button" accessibilityLabel={'Category color ' + value}
            accessibilityState={{ selected: value === color }} onPress={() => setColor(value)}
            style={{
              width: 32, height: 32, borderRadius: 16, backgroundColor: value,
              alignItems: 'center', justifyContent: 'center',
            }}>
            {value === color && <Text style={{ color: '#ffffff', fontWeight: '700' }}>✓</Text>}
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <Button theme={theme} label={(editing ? 'Save category' : 'Add category')} isDisabled={!name.trim()}
          onPress={() => run({ kind: 'category', id: editing, name, color }, reset)} />
        {editing && <Button theme={theme} label="Cancel" onPress={reset} />}
      </View>
    </View>
  );
}

/** Uses daemon paths even when the client runs on another device. */
export function TodoSettings({ theme }: Themed): ReactElement {
  const { state, message, isBusy, run } = useBoard();
  const [folder, setFolder] = useState<string>();
  const list = useRpc(FOLDERS);
  const browser = useMutation({
    mutationFn: (path: string) => list({ path }),
    onSuccess: ([current]) => setFolder(current),
  });
  return (
    <View style={{ gap: 12 }} pointerEvents={(isBusy ? 'none' : 'auto')}>
      {!!message && <Text style={{ color: theme.colors.statusDanger }}>{message}</Text>}
      {state && <>
        <Text style={{ color: theme.colors.foreground }}>Attachment folder on daemon · new files only</Text>
        <Field theme={theme} hint="Absolute folder path" value={folder ?? state.folder} set={setFolder} />
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <Button theme={theme} label="Browse home" onPress={() => browser.mutate('')} />
          <Button theme={theme} label="Browse path" onPress={() => browser.mutate(folder ?? state.folder)} />
          <Button theme={theme} label="Cancel" onPress={() => {
            browser.reset();
            setFolder(undefined);
          }} />
        </View>
        {browser.error && <Text style={{ color: theme.colors.statusDanger }}>{browser.error.message}</Text>}
        <Button theme={theme} label="Save folder" isDisabled={!folder?.trim()}
          onPress={() => run({ kind: 'folder', folder: folder ?? state.folder }, () => {
            browser.reset();
            setFolder(undefined);
          })} />
        {browser.data?.slice(1).map((path, index) => (
          <Button key={path} theme={theme} label={(index === 0 ? '↑ ' + path : path)}
            onPress={() => browser.mutate(path)} />
        ))}
        <Text style={{ color: theme.colors.foreground }}>Categories</Text>
        <Categories theme={theme} state={state} run={run} />
      </>}
    </View>
  );
}
