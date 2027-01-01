import {
  type PluginClientContext,
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  useRpc,
  useTranslation,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { ProcessPicker } from './client/process-picker';
import { useForeground } from './client/vendored-modules/use-foreground';
import { messages, type Translate } from './client/translations';
import { readStatus, type Settings, updateSettings } from './shared/contracts';
import { registerMeter } from './client/vendored-modules/sidebar-meters/register';

const ITEM_ID = 'resource-control';
const POPOVER_SIZE = { width: 400, maxHeight: 440 } as const;
const PRESETS = ['quiet', 'gaming', 'work', 'normal', 'maximum'] as const;
type WarningKey = 'invalidPreset' | 'invalidTime' | 'invalidTemporary';
const ROW = { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' } as const;

function useResourceStatus(hostId: string, isPopover = false) {
  const isReady = useForeground((isPopover ? 0 : 1500));
  const read = useRpc(readStatus);
  return useQuery({
    queryKey: [ITEM_ID, hostId, 'status'],
    queryFn: () => read({}),
    enabled: isReady,
    staleTime: 1500,
    refetchInterval: 2000,
    retry: false,
  });
}

/** Automatic rules take precedence over the label inferred from the manual limit. */
function modeName(t: Translate, reason: 'manual' | 'temporary' | 'night' | 'game', settings: Settings): string {
  if (reason !== 'manual') {
    return t(reason);
  }
  return t(PRESETS[settings.presets.indexOf(settings.limit)] ?? 'manual');
}

/** Localize known daemon errors while keeping unexpected diagnostic details. */
function failureMessage(t: Translate, error: Error, action: 'loadFailed' | 'saveFailed'): string {
  if (error.message.includes('RESOURCE_CONTROL_WINDOWS_ONLY')) {
    return t('windows');
  }

  if (error.message.includes('RESOURCE_CONTROL_NO_RESPONSE')) {
    return t('timeout');
  }
  return t(action, { detail: error.message });
}

/** The meter measures the entire PC. The labelled cap only applies to managed jobs. */
function ResourceRow({ openPopover, host, theme, layout }: PluginSidebarItemProps): ReactElement {
  const { t } = useTranslation(messages);
  const status = useResourceStatus(host.id);
  const data = (status.isError ? undefined : status.data);
  const colors = theme.colors;
  const mode = (data ? modeName(t, data.reason, data.settings) : t(status.isError ? 'failed' : 'loading'));
  const usage = t('cpu', { value: data?.total ?? '—' });
  const cap = t('cap', { value: data?.limit ?? '—' });
  const label = { fontSize: 12, color: colors.foreground };
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={t('sidebar', { usage, cap, mode })}
      onPress={() => openPopover(ResourcePopover)}
      style={({ pressed }) => ({
        alignSelf: 'stretch',
        minHeight: (layout.compact ? 44 : 32),
        paddingHorizontal: 10,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        backgroundColor: (pressed ? colors.surface2 : 'transparent'),
      })}
    >
      <Text style={label}>{usage}</Text>
      <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.border }}>
        <View style={{ width: `${data?.total ?? 0}%`, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />
      </View>
      <Text style={{ ...label, color: colors.foregroundMuted }}>{cap}</Text>
      <Text numberOfLines={1} style={{ ...label, flexShrink: 1, color: colors.accent }}>{mode}</Text>
    </Pressable>
  );
}

/** Match the usage popover on desktop and fill Paseo's bottom sheet on compact layouts. */
function ResourcePopover(props: PluginPopoverProps): ReactElement {
  const { layout, theme } = props;
  return (
    <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
      <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12), gap: 10 }}>
        <ResourceControls {...props} />
      </ScrollView>
    </View>
  );
}

/** Keep a drag local until release so polling cannot move the thumb under the pointer. */
function ResourceControls({ theme, host, layout }: PluginPopoverProps): ReactElement {
  const colors = theme.colors;
  const { t, locale } = useTranslation(messages);
  const status = useResourceStatus(host.id, true);
  const write = useRpc(updateSettings);
  const save = useMutation({
    mutationFn: (values: Settings) => write(values),
    onSuccess: async () => { await status.refetch(); },
  });
  const [width, setWidth] = useState(1);
  const [drag, setDrag] = useState<number | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [warning, setWarning] = useState<WarningKey | null>(null);
  const textStyle = { color: colors.foreground, fontSize: 14 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const heading = { color: colors.foreground, fontSize: 14, fontWeight: '600' } as const;
  const panel = {
    gap: 10,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface1,
  };
  const result = status.data;
  if (!result) {
    return <Text style={textStyle}>{status.error ? failureMessage(t, status.error, 'loadFailed') : t('loadingUsage')}</Text>;
  }

  const { settings, tasks, limit, reason, total } = result;
  const excluded = settings.excluded.filter((identifier) => tasks.some((task) => task.id === identifier));
  const managed = tasks.filter((task) => !excluded.includes(task.id) && !task.error);
  const usage = managed.reduce((sum, task) => sum + task.usage, 0);
  const value = drag ?? settings.limit;
  const position = (offset: number) => Math.max(10, Math.min(100, Math.round(10 + 90 * offset / width)));

  function change(patch: Partial<Settings>): void {
    setWarning(null);
    save.mutate({ ...settings, excluded, ...patch });
  }

  function manual(next: number): void {
    change({ limit: Math.max(10, Math.min(100, next)), until: 0 });
  }

  function button(label: string, action: () => void, isActive = false): ReactElement {
    return (
      <Pressable
        key={label}
        accessibilityRole='button'
        accessibilityState={{ selected: isActive, disabled: save.isPending }}
        disabled={save.isPending}
        onPress={action}
        style={{
          borderColor: (isActive ? colors.accent : colors.border),
          borderWidth: 1,
          borderRadius: 8,
          paddingHorizontal: 8,
          paddingVertical: (layout.compact ? 10 : 6),
          backgroundColor: colors.surface0,
        }}
      >
        <Text style={{ color: (isActive ? colors.accent : colors.foreground), fontSize: 13 }}>{label}</Text>
      </Pressable>
    );
  }

  function field(key: typeof PRESETS[number] | 'start' | 'end' | 'temporaryLimit', current: string): ReactElement {
    return (
      <TextInput
        accessibilityLabel={t(key)}
        value={draft[key] ?? current}
        placeholder={t(key)}
        placeholderTextColor={colors.foregroundMuted}
        onChangeText={(input) => setDraft((previous) => ({ ...previous, [key]: input }))}
        style={{ ...textStyle, backgroundColor: colors.surface0, borderRadius: 6, padding: 8, width: 70 }}
      />
    );
  }

  function applyRules(): void {
    const presets = PRESETS.map((name, index) => Number(draft[name] ?? settings.presets[index]));
    const start = draft.start ?? settings.start;
    const end = draft.end ?? settings.end;
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (presets.some((number) => !Number.isInteger(number) || number < 10 || number > 100)) {
      setWarning('invalidPreset');
      return;
    }

    if (!clock.test(start) || !clock.test(end) || start === end) {
      setWarning('invalidTime');
      return;
    }

    change({ presets, start, end });
  }

  function temporary(minutes: number): void {
    const percent = Number(draft.temporaryLimit ?? settings.temporary);
    if (!Number.isInteger(percent) || percent < 10 || percent > 100) {
      setWarning('invalidTemporary');
      return;
    }
    change({ temporary: percent, until: Date.now() + minutes * 60000 });
  }

  return (
    <>
      <Text style={heading}>{t('title')}</Text>
      <Text style={muted}>{t('scope')}</Text>
      {(save.error || status.error || warning) && (
        <Text style={{ color: colors.statusDanger }}>
          {warning && t(warning)}
          {!warning && save.error && failureMessage(t, save.error, 'saveFailed')}
          {!warning && !save.error && status.error && failureMessage(t, status.error, 'loadFailed')}
        </Text>
      )}
      <View style={panel}>
        <View style={ROW}>
          <Text style={heading}>{t('limit')}</Text>
          <Text style={{ color: colors.accent, fontSize: 20, fontWeight: '700' }}>{limit}%</Text>
          <Text style={muted}>{t('base', { mode: modeName(t, reason, settings), value })}</Text>
        </View>
        <View style={ROW}>
          {button('−5', () => manual(value - 5))}
          <View
            accessibilityRole='adjustable'
            accessibilityLabel={t('slider')}
            accessibilityValue={{ min: 10, max: 100, now: value }}
            style={{ flex: 1, height: 38, justifyContent: 'center' }}
            onLayout={(event) => setWidth(Math.max(1, event.nativeEvent.layout.width))}
            onStartShouldSetResponder={() => !save.isPending}
            onResponderGrant={(event) => setDrag(position(event.nativeEvent.locationX))}
            onResponderMove={(event) => setDrag(position(event.nativeEvent.locationX))}
            onResponderRelease={(event) => {
              setDrag(null);
              manual(position(event.nativeEvent.locationX));
            }}
            onResponderTerminate={() => setDrag(null)}
          >
            <View pointerEvents='none' style={{ height: 8, borderRadius: 4, backgroundColor: colors.border }}>
              <View style={{ width: `${(value - 10) / 0.9}%`, height: 8, borderRadius: 4, backgroundColor: colors.accent }}>
                <View style={{
                  position: 'absolute', right: -8, top: -5, width: 18, height: 18,
                  borderRadius: 9, backgroundColor: colors.accent,
                }} />
              </View>
            </View>
          </View>
          {button('+5', () => manual(value + 5))}
        </View>
        <View style={ROW}>
          {PRESETS.map((name, index) => {
            const percent = settings.presets[index];
            return button(t('preset', { name: t(name), value: percent }), () => manual(percent), percent === value);
          })}
        </View>
        <View style={ROW}>
          {button((settings.low ? '✓ ' : '') + t('low'), () => change({ low: !settings.low }), settings.low)}
        </View>
      </View>
      <View style={panel}>
        <Text style={heading}>{t('usage')}</Text>
        <Text style={textStyle}>{t('summary', {
          total: total ?? '—',
          managed: usage.toFixed(1),
          other: (total === null ? '—' : Math.max(0, total - usage).toFixed(1)),
        })}</Text>
        <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden' }}>
          <View style={{ height: 8, width: `${total ?? 0}%`, backgroundColor: colors.foregroundMuted }} />
          <View style={{ position: 'absolute', height: 8, width: `${Math.min(100, usage)}%`, backgroundColor: colors.accent }} />
        </View>
        {!tasks.length && <Text style={muted}>{t('empty')}</Text>}
        {tasks.map((task) => {
          const { project, kind, pid } = task;
          const taskLabel = (
            project && pid && (kind === 'Build' || kind === 'BuildPlugin' || kind === 'AutomationTest') ?
            t('task', { project, kind: t(kind), pid: String(pid) }) :
            task.name
          );
          const isExcluded = excluded.includes(task.id);
          const next = (isExcluded ? excluded.filter((item) => item !== task.id) : [...excluded, task.id]);
          return (
            <View key={task.id} style={ROW}>
              <View style={{ flex: 1 }}>
                <Text style={textStyle}>{taskLabel}</Text>
                <Text style={muted}>{isExcluded ?
                  t('excluded', { usage: task.usage }) :
                  t('allocated', { usage: task.usage, rate: task.rate ?? '—' })}</Text>
                {!!task.error && <Text style={{ color: colors.statusDanger }}>{t('taskError', { detail: task.error })}</Text>}
              </View>
              {button(t(isExcluded ? 'include' : 'exclude'), () => change({ excluded: next }))}
            </View>
          );
        })}
      </View>
      <View style={panel}>
        <Text style={heading}>{t('temporaryLimit')}</Text>
        <Text style={muted}>{t('override')}</Text>
        <View style={ROW}>
          {field('temporaryLimit', String(settings.temporary))}
          <Text style={textStyle}>%</Text>
          {[30, 60, 120].map((minutes) => button(t('minutes', { minutes }), () => temporary(minutes)))}
          {reason === 'temporary' && button(t('cancel'), () => change({ until: 0 }))}
        </View>
        {reason === 'temporary' && <Text style={textStyle}>{t('until', { date: new Date(settings.until).toLocaleString(locale) })}</Text>}
      </View>
      <View style={panel}>
        <Text style={heading}>{t('rules')}</Text>
        <Text style={muted}>{t('lowest')}</Text>
        <View style={ROW}>
          {button((settings.night ? '✓ ' : '') + t('quietNight'), () => change({ night: !settings.night }), settings.night)}
          {field('start', settings.start)}
          <Text style={textStyle}>–</Text>
          {field('end', settings.end)}
        </View>
        <View style={ROW}>
          {PRESETS.map((name, index) => (
            <View key={name} style={{ gap: 6 }}>
              <Text style={muted}>{t(name)} %</Text>
              {field(name, String(settings.presets[index]))}
            </View>
          ))}
        </View>
        <View style={ROW}>{button(t('save'), applyRules, true)}</View>
      </View>
      <View style={panel}>
        <ProcessPicker
          host={host}
          theme={theme}
          apps={settings.apps}
          isSaving={save.isPending}
          onChange={(apps) => change({ apps })}
        />
      </View>
    </>
  );
}

/** Both meter placements open the same host-managed popover. */
export default function contribute(client: PluginClientContext): () => void {
  const title = messages.message('title');
  const removeItem = registerMeter(client, { id: ITEM_ID, title, Component: ResourceRow });
  return () => {
    void removeItem();
  };
}
