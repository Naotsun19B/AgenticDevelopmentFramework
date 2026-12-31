import { type PluginPopoverProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { listProcesses, MAX_APPS } from '../shared/contracts';
import { messages } from './translations';

const PAGE_SIZE = 6;

type PickerProps = Pick<PluginPopoverProps, 'theme' | 'host'> & {
  // Saved names remain removable even if the application is no longer running.
  apps: readonly string[];

  // Prevent concurrent edits while the daemon persists the selection.
  isSaving: boolean;

  // Apply immediately without also committing unrelated schedule drafts.
  onChange: (apps: string[]) => void;
};

/** Fetch only while expanded. Paging avoids a second scroll area in the mobile sheet. */
export function ProcessPicker({ theme, host, apps, isSaving, onChange }: PickerProps): ReactElement {
  const { t } = useTranslation(messages);
  const read = useRpc(listProcesses);
  const [isOpen, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ['resource-control', host.id, 'processes'],
    queryFn: () => read({}),
    enabled: isOpen,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const colors = theme.colors;
  const selected = new Set(apps.map((name) => name.toLowerCase()));
  const term = search.trim().toLowerCase();
  const choices = (query.data ?? []).filter(({ name, pids }) => (
    !selected.has(name.toLowerCase()) &&
    (name.toLowerCase().includes(term) || pids.some((pid) => String(pid) === term))
  ));
  const pages = Math.ceil(choices.length / PAGE_SIZE);
  const current = Math.max(0, Math.min(page, pages - 1));
  const offset = current * PAGE_SIZE;
  const muted = { fontSize: 12, color: colors.foregroundMuted };
  const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;

  function action(label: string, onPress: () => void, isDisabled = false): ReactElement {
    return (
      <Pressable
        accessibilityRole='button'
        disabled={isDisabled}
        onPress={onPress}
        style={{ paddingVertical: 9, opacity: (isDisabled ? 0.45 : 1) }}
      >
        <Text style={{ fontSize: 13, color: colors.accent }}>{label}</Text>
      </Pressable>
    );
  }

  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foreground, fontSize: 14 }}>{t('apps')}</Text>
      <Text style={muted}>{t('processHint')}</Text>
      {apps.map((name, index) => (
        <View key={index} style={row}>
          <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{name}</Text>
          {action(t('removeApp'), () => onChange(apps.filter((entry) => entry !== name)), isSaving)}
        </View>
      ))}
      <View style={{ ...row, justifyContent: 'space-between', flexWrap: 'wrap' }}>
        {action(t(isOpen ? 'closePicker' : 'pickProcess'), () => {
          setSearch('');
          setPage(0);
          setOpen(!isOpen);
        })}
        {isOpen && action(t('refresh'), () => { setPage(0); void query.refetch(); }, query.isFetching)}
      </View>
      {isOpen && (
        <>
          <TextInput
            accessibilityLabel={t('search')}
            placeholder={t('search')}
            placeholderTextColor={colors.foregroundMuted}
            value={search}
            onChangeText={(value) => { setSearch(value); setPage(0); }}
            style={{ padding: 9, borderRadius: 6, backgroundColor: colors.surface0, color: colors.foreground }}
          />
          {apps.length >= MAX_APPS && <Text style={muted}>{t('appLimit', { limit: MAX_APPS })}</Text>}
          {query.isFetching && <Text style={muted}>{t('loading')}</Text>}
          {query.isError && <Text style={{ color: colors.statusDanger }}>{t('processFailure')}</Text>}
          {query.isSuccess && !query.isFetching && !choices.length && <Text style={muted}>{t('noProcesses')}</Text>}
          {query.isSuccess && !query.isFetching && choices.slice(offset, offset + PAGE_SIZE).map(({ name, pids }) => (
            <Pressable
              key={name}
              accessibilityRole='button'
              accessibilityLabel={t('addApp', { name })}
              disabled={isSaving || apps.length >= MAX_APPS}
              onPress={() => onChange([...apps, name])}
              style={{ ...row, padding: 8, backgroundColor: colors.surface0, borderRadius: 6 }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.foreground, fontSize: 13 }}>{name}</Text>
                <Text numberOfLines={1} style={muted}>PID {pids.join(', ')}</Text>
              </View>
              <Text style={{ color: colors.accent, fontSize: 18 }}>+</Text>
            </Pressable>
          ))}
          {pages > 1 && (
            <View style={{ ...row, justifyContent: 'space-between' }}>
              {action(t('previous'), () => setPage(current - 1), current === 0)}
              <Text style={muted}>{current + 1} / {pages}</Text>
              {action(t('next'), () => setPage(current + 1), current + 1 === pages)}
            </View>
          )}
        </>
      )}
    </View>
  );
}
