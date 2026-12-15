import { type PluginScreenProps, useRpc, useSettings, useTranslation } from '@getpaseo/plugin/client';
import { Icon, Modal } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Share, Switch, Text, View } from 'react-native';

import {
  CURRENCIES, GROUPS, PERIODS, deleteSavedReport, displayPreferences, savedReports, setProjectSharing, usageExport,
  IMPORT_INTERVAL_MINUTES, importPreferences, weeklyUsage,
  usageFilterOptions, usageImport, usageProjects, usageSummary, usageWrapped, wrappedExport,
  type DisplayPreferences, type ImportKind, type ReportQuery, type UsageQuery,
} from '../shared/contracts';
import { Checkbox, DateField, Dropdown, shiftDate } from './pickers';
import { messages, type Translate } from './translations';
import { downloadText } from './web';

type Currency = (typeof CURRENCIES)[number];

/** A saved report as listed by the host. */
interface SavedReport {
  // Content digest that identifies the report on the host.
  id: string;

  // First local date the report covers.
  start: string;

  // Exclusive local end date of the report.
  end: string;

  // Whether the report was generated for publication.
  visibility: 'public' | 'private';
}

type Theme = PluginScreenProps['theme'];

/** A section with the same padding, border and radius as the TODO cards. */
function Section({ theme, title, children, initiallyOpen = false, hint }: {
  // Host palette.
  theme: Theme;

  // Header shown even when collapsed.
  title: string;

  // Section contents.
  children: React.ReactNode;

  // Initial disclosure state for this screen visit.
  initiallyOpen?: boolean;

  // Status that stays visible when collapsed.
  hint?: string;
}): ReactElement {
  const [isOpen, setOpen] = useState(initiallyOpen);
  const colors = theme.colors;
  return (
    <View style={{ padding: 14, gap: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
        onPress={() => setOpen(!isOpen)} hitSlop={6}
        style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Text style={{ color: colors.foreground, fontWeight: '600', flex: 1 }}>{title}</Text>
        {hint && <Text style={{ color: colors.foregroundMuted, flexShrink: 1 }}>{hint}</Text>}
        <Icon name={(isOpen ? 'ChevronUp' : 'ChevronDown')} size={16} color={colors.foregroundMuted} />
      </Pressable>
      <View style={{ gap: 10, display: (isOpen ? 'flex' : 'none') }}>{children}</View>
    </View>
  );
}

type Series = import('@getpaseo/plugin').RpcOutput<typeof weeklyUsage>[number];

/** Compare like-for-like windows. Only a complete four-week baseline gets a mean. */
function WeeklyChart({ theme, series }: { theme: Theme; series: Series }): ReactElement {
  const { t, locale } = useTranslation(messages);
  const { foreground, foregroundMuted, accent } = theme.colors;
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const number = new Intl.NumberFormat(locale, { notation: 'compact', maximumSignificantDigits: 4 });
  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const change = new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 });
  const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity · Gemini' };
  const title = [names[series.source] ?? series.source, series.plan].filter(Boolean).join(' · ');
  const windows = [...series.windows].reverse();
  const maximum = Math.max(1, ...windows.map((item) => item.capacity));
  const valueAt = (offset: number): number | undefined => windows.find((item) => item.offset === offset)?.capacity;
  const baseline = [1, 2, 3, 4].map(valueAt);
  const mean = (baseline.every((value) => value !== undefined) ?
    baseline.reduce((sum, value) => sum + value, 0) / 4 : undefined);
  const comparison = (value: number | undefined): string => (
    value && series.capacity !== null ? change.format(series.capacity / value - 1) : '—'
  );
  const coefficient = new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 });
  const basisLabel = {
    raw: t('weeklyRaw', { count: series.intervals }),
    claude: t('weeklyClaude'),
    fitted: t('weeklyFitted', {
      cached: coefficient.format(series.weights[1]),
      output: coefficient.format(series.weights[2]),
    }),
  };

  return (
    <Section theme={theme} title={title} initiallyOpen={series.capacity !== null}
      hint={(series.capacity ? number.format(series.capacity) : t('collecting'))}>
      <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
        {[t('vsLast'), t('vsTwo'), t('vsFour')].map((label, index) => (
          <View key={label} style={{ gap: 3, minWidth: 80, flexGrow: 1 }}>
            <Text style={{ color: foregroundMuted, fontSize: 12 }}>{label}</Text>
            <Text style={{ color: foreground, fontWeight: '600', fontSize: 17 }}>
              {comparison([baseline[0], baseline[1], mean][index])}
            </Text>
          </View>
        ))}
      </View>
      {series.capacity === null && <Text style={{ color: foregroundMuted }}>{t('weeklyWaiting')}</Text>}
      {windows.map((item) => {
        const status = (item.percent >= 99.999 ? t('actual') : (item.isCurrent ? t('projected') : t('converted')));
        const week = (item.offset === 0 ? t('weeklyCurrent') :
          (item.offset === 1 ? t('weeklyPrevious') : (item.offset === 2 ? t('twoWeeksAgo') : '')));
        return (
          <View key={item.at} style={{ gap: 5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 5 }}>
              <Text style={{ color: foreground }}>
                {[week, date.format(item.start), item.plan !== series.plan && item.plan].filter(Boolean).join(' · ')}
              </Text>
              <Text selectable style={{ color: foreground, fontWeight: '600' }}>
                {status} · {number.format(item.capacity)}
              </Text>
            </View>
            <View style={{ height: 12, borderRadius: 4, backgroundColor: theme.colors.surface2, overflow: 'hidden' }}>
              <View style={{ flexDirection: 'row', width: `${100 * item.capacity / maximum}%`, height: 12 }}>
                <View style={{ flex: item.percent, backgroundColor: accent }} />
                <View style={{ flex: Math.max(0, 100 - item.percent), backgroundColor: accent, opacity: 0.3 }} />
              </View>
            </View>
            <Text style={{ color: foregroundMuted, fontSize: 12 }}>
              {t('observedShare', { percent: percent.format(item.percent), tokens: number.format(item.used) })}
              {item.percent < 10 && ' · ' + t('lowSample')}
              {!item.isWeighted && ' · ' + t('rawCount')}
              {item.isArchived && ' · ' + t('archived')}
            </Text>
            {item.boundary && <Text style={{ color: foregroundMuted }}>
              {t((item.boundary === 'plan' ? 'planBoundary' : 'earlyReset'))}
            </Text>}
          </View>
        );
      })}
      <Text style={{ color: foregroundMuted, fontSize: 12 }}>{basisLabel[series.basis]}</Text>
      <Section theme={theme} title={t('trend')}>
        <QuotaTrend theme={theme} series={series} />
      </Section>
    </Section>
  );
}

/** Show how the running forecast converges as the quota is consumed. */
function QuotaTrend({ theme, series }: { theme: Theme; series: Series }): ReactElement {
  const { t, locale } = useTranslation(messages);
  const [width, setWidth] = useState(0);
  const [selectedAt, select] = useState<number>();
  const points = series.points.filter((point) => !point.previous);
  const selected = points.find((point) => point.at === selectedAt) ?? points.at(-1);
  const maximum = Math.max(1, ...points.map((point) => point.capacity));
  const label = (value: number): string => new Intl.NumberFormat(locale).format(value);
  const color = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const positions = points.map((point) => ({
    ...point,
    left: 10 + point.percent / 100 * Math.max(0, width - 20),
    top: 110 - point.capacity / maximum * 100,
  }));

  return (
    <View style={{ gap: 6 }}>
      {selected ? <>
        <Text style={{ color }}>
          {new Date(selected.at).toLocaleString(locale)} · {selected.percent.toFixed(1)}% · {label(selected.capacity)}
        </Text>
        <Text style={{ color: muted, fontSize: 11 }}>{label(maximum)}</Text>
        <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          style={{ height: 120, borderColor: theme.colors.border, borderTopWidth: 1, borderBottomWidth: 1 }}>
          {positions.map((point, index) => {
            const prior = positions[index - 1];
            if (!prior) {
              return null;
            }

            const horizontal = point.left - prior.left;
            const vertical = point.top - prior.top;
            const length = Math.hypot(horizontal, vertical);
            return <View key={point.at} pointerEvents="none" style={{
              position: 'absolute', height: 2, width: length, backgroundColor: muted,
              left: (point.left + prior.left - length) / 2, top: (point.top + prior.top) / 2 - 1,
              transform: [{ rotate: Math.atan2(vertical, horizontal) + 'rad' }],
            }} />;
          })}
          {positions.map((point) => {
            const size = (selected.at === point.at ? 10 : 6);
            return <Pressable key={point.at} onPress={() => select(point.at)} hitSlop={5}
              accessibilityLabel={new Date(point.at).toLocaleString(locale) + ' · ' + label(point.capacity)}
              style={{ position: 'absolute', left: point.left - size / 2, top: point.top - size / 2,
                width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
          })}
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          {[0, 25, 50, 75, 100].map((tick) => <Text key={tick} style={{ color: muted }}>{tick}%</Text>)}
        </View>
      </> : <Text style={{ color: muted }}>{t('weeklyWaiting')}</Text>}
    </View>
  );
}
type Metric = 'total' | 'without_cache_read';

const STORY = ['Overview', 'Timeline', 'Models', 'Projects'] as const;
const PREVIOUS_PERIOD: Partial<Record<UsageQuery['period'], UsageQuery['period']>> = {
  today: 'yesterday', 'this-week': 'last-week', 'this-month': 'last-month', 'this-year': 'last-year',
};
function formatNumber(value: number | undefined | null, formatter: Intl.NumberFormat): string {
  return (value == null ? '—' : formatter.format(value));
}

/** Keep a value chosen elsewhere, such as from a chart row, among a dropdown's options. */
function withCurrent(values: readonly string[], current: string): string[] {
  return (current && !values.includes(current) ? [current, ...values] : [...values]);
}

/** What an exported Wrapped file name describes. */
interface WrappedFileParts {
  // Calendar year the report was generated for, when it was generated by year.
  year?: number;

  // First local date the report covers.
  start: string;

  // Exclusive local end date of the report.
  end: string;

  // Whether the report was generated for publication.
  isPublic: boolean;

  // Language of the document; absent for formats whose content does not depend on it.
  language?: string;

  // Currency the private report's costs are shown in.
  currency: string;

  // File extension without the dot.
  extension: string;
}

/**
 * Name an exported Wrapped file after its period, audience, language and currency,
 * so that several exports of the same report do not overwrite one another.
 * Public reports contain no costs, so their names carry no currency.
 */
function wrappedFileName(parts: WrappedFileParts): string {
  const isCalendarYear = (
    /^\d{4}-01-01$/.test(parts.start) &&
    parts.end === `${Number(parts.start.slice(0, 4)) + 1}-01-01`
  );
  const period = String(parts.year ?? (isCalendarYear ? parts.start.slice(0, 4) : `${parts.start}_${parts.end}`));
  const segments = [
    'development-wrapped',
    period,
    (parts.isPublic ? 'public' : 'private'),
    ...(parts.language ? [parts.language] : []),
    ...(parts.isPublic ? [] : [parts.currency]),
  ];
  return `${segments.join('-')}.${parts.extension}`;
}

function errorText(error: unknown, t: Translate): string {
  if (error instanceof Error && error.message.includes('A Wrapped report is already being generated on this host.')) {
    return t('reportBusy');
  }
  return t('hostError');
}

function Action({
  theme, label, onPress, isSelected, isDisabled,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  isSelected?: boolean;
  isDisabled?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: isSelected, disabled: isDisabled }}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        backgroundColor: isSelected ? theme.colors.surface2 : theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        minHeight: 40,
        justifyContent: 'center',
        opacity: isDisabled ? 0.55 : 1,
      }}
    >
      <Text style={{ fontWeight: isSelected ? '700' : '500', color: theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );
}

function MetricCard({ theme, label, value }: { theme: Theme; label: string; value: string }): ReactElement {
  return (
    <View style={{ padding: 14, backgroundColor: theme.colors.surface1, borderRadius: 10, flexGrow: 1, gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 23, fontWeight: '700' }}>{value}</Text>
    </View>
  );
}

function Bars({
  theme, items, onPick, labelFor, valueLabel,
}: {
  theme: Theme;
  items: readonly { key: string | number | null; total: number | null }[];
  onPick?: (key: string) => void;
  labelFor?: (key: string | number | null) => string;
  valueLabel?: (value: number | null) => string;
}): ReactElement {
  const { t, locale } = useTranslation(messages);
  const formatter = new Intl.NumberFormat(locale);
  const maximum = Math.max(1, ...items.map((item) => item.total ?? 0));
  return (
    <View style={{ gap: 10 }}>
      {items.map((item) => (
        <View key={String(item.key)} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
            <Text
              onPress={typeof item.key === 'string' && onPick ? () => onPick(String(item.key)) : undefined}
              numberOfLines={1}
              style={{ color: theme.colors.foreground, flex: 1 }}
            >{labelFor ? labelFor(item.key) : (item.key ?? t('unclassified'))}</Text>
            <Text selectable style={{ color: theme.colors.foregroundMuted }}>{valueLabel ? valueLabel(item.total) : formatNumber(item.total, formatter)}</Text>
          </View>
          <View style={{ height: 5, backgroundColor: theme.colors.surface2, borderRadius: 3 }}>
            <View style={{
              height: 5, width: `${(item.total ?? 0) / maximum * 100}%`,
              backgroundColor: theme.colors.foregroundMuted, borderRadius: 3,
            }} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Heatmap({
  theme, items,
}: {
  theme: Theme;
  items: readonly { key: string | number | null; records: number }[];
}): ReactElement {
  const cells = new Map(items.map((item) => [item.key, item.records]));
  const maximum = Math.max(1, ...items.map((item) => item.records));
  const { t, locale } = useTranslation(messages);
  const formatter = new Intl.NumberFormat(locale);
  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
  return (
    <ScrollView horizontal>
      <View style={{ gap: 4 }}>
        {days.map((day, dayIndex) => (
          <View key={day} style={{ flexDirection: 'row', gap: 3, alignItems: 'center' }}>
            <Text style={{ color: theme.colors.foregroundMuted, width: 34 }}>{t(`weekday.${day}`)}</Text>
            {Array.from({ length: 24 }, (_, hour) => {
              const hourLabel = String(hour).padStart(2, '0');
              const records = cells.get(`${dayIndex}:${hourLabel}`) ?? 0;
              return (
                <View key={hour} accessible accessibilityLabel={t('heatCell', {
                  day: t(`weekday.${day}`), hour: hourLabel, records: formatter.format(records),
                })}
                  style={{ width: 17, height: 17, borderRadius: 3, backgroundColor: theme.colors.surface2 }}>
                  <View style={{
                    flex: 1, borderRadius: 3, opacity: records / maximum,
                    backgroundColor: theme.colors.foreground,
                  }} />
                </View>
              );
            })}
          </View>
        ))}
        <View style={{ flexDirection: 'row', marginLeft: 37, justifyContent: 'space-between' }}>
          {['00:00', '08:00', '16:00', '23:00'].map((hour) => (
            <Text key={hour} style={{ color: theme.colors.foregroundMuted }}>{hour}</Text>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

/** Display the host's summaries and reports without opening an agent session. */
export function UsageScreen(props: PluginScreenProps): ReactElement {
  return <HostUsageScreen key={props.host?.id} {...props} />;
}

/** Keep user filters and unsaved exports with the host that produced them. */
function HostUsageScreen({ theme, layout, host }: PluginScreenProps): ReactElement {
  const { t, locale } = useTranslation(messages);
  const full = new Intl.NumberFormat(locale);
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const count = (value: number | null | undefined): string => formatNumber(value, full);
  const decimalCount = (value: number | null): string => formatNumber(value, decimal);
  const money = (value: string | number | null | undefined, currency = 'USD'): string => (
    value == null ? '—' : new Intl.NumberFormat(locale, {
      style: 'currency', currency, currencyDisplay: 'code',
    }).format(Number(value))
  );
  // Exported HTML follows the interface language; languages without a document fall back to English.
  const reportLanguage = (locale.toLowerCase().startsWith('ja') ? 'ja' : 'en');
  const [mode, setMode] = useState<'analytics' | 'wrapped'>('analytics');
  const [query, setQuery] = useState<UsageQuery>({ period: 'this-month', group: 'day' });
  const preferences = useSettings(displayPreferences);
  const imports = useSettings(importPreferences);
  const currency: Currency = query.currency ?? 'USD';
  const activeQuery: UsageQuery = { ...query, currency };
  // Becomes true once the stored period and currency have been applied, or found unavailable.
  const [hasRestored, setHasRestored] = useState(false);
  const [model, setModel] = useState('');
  const [project, setProject] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');

  useEffect(() => {
    if (hasRestored || preferences.status === 'loading') {
      return;
    }

    // A custom date range applies to one visit only, so each visit starts from the stored period.
    if (preferences.status === 'ready') {
      const stored = preferences.values;
      setQuery((current) => ({
        ...current,
        period: stored.period,
        // A currency chosen before the stored one arrived is kept.
        currency: current.currency ?? stored.currency,
      }));
    }
    setHasRestored(true);
  }, [hasRestored, preferences]);

  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [isPublic, setIsPublic] = useState(false);
  const [metric, setMetric] = useState<Metric>('total');
  const [story, setStory] = useState<(typeof STORY)[number]>('Overview');
  const [reportQuery, setReportQuery] = useState<ReportQuery | undefined>(undefined);
  const [exported, setExported] = useState('');
  const [isExact, setIsExact] = useState(true);
  const [isComparing, setIsComparing] = useState(false);
  const [showsCost, setShowsCost] = useState(false);
  const [hoveredProject, setHoveredProject] = useState<string | undefined>(undefined);
  const [error, setError] = useState<'hostError' | 'shareError' | undefined>(undefined);
  const [pendingDeletion, setPendingDeletion] = useState<SavedReport | undefined>(undefined);
  const summaryRpc = useRpc(usageSummary);
  const importRpc = useRpc(usageImport);
  const hostKey = host?.id;
  const weeklyRpc = useRpc(weeklyUsage);
  const weekly = useQuery({
    queryKey: ['adf-usage', hostKey, 'weekly'],
    queryFn: () => weeklyRpc({}),
    enabled: mode === 'analytics',
    refetchInterval: 300_000,
  });
  const wrappedRpc = useRpc(usageWrapped);
  const savedReportsRpc = useRpc(savedReports);
  const exportRpc = useRpc(usageExport);
  const exportWrappedRpc = useRpc(wrappedExport);
  const projectsRpc = useRpc(usageProjects);
  const sharingRpc = useRpc(setProjectSharing);
  const filterOptionsRpc = useRpc(usageFilterOptions);
  const deleteReportRpc = useRpc(deleteSavedReport);
  const queryClient = useQueryClient();
  const projectKey = ['adf-usage-projects', hostKey] as const;
  const catalog = useQuery({ queryKey: projectKey, queryFn: () => projectsRpc({}) });
  const filterOptions = useQuery({
    queryKey: ['adf-usage-filter-options', hostKey],
    queryFn: () => filterOptionsRpc({}),
  });
  const savedKey = ['adf-wrapped-saved', hostKey] as const;
  const deletion = useMutation({
    mutationFn: deleteReportRpc,
    onSuccess: (result, { id }) => {
      queryClient.setQueryData(savedKey, result);
      if ((report.data?.id ?? reportQuery?.id) === id) {
        setReportQuery(undefined);
        setExported('');
      }
      setPendingDeletion(undefined);
    },
  });
  const sharing = useMutation({
    mutationFn: sharingRpc,
    onSuccess: (result) => queryClient.setQueryData(projectKey, result),
  });
  const names = new Map(catalog.data?.projects.map(({ id, name }) => [id, name]));

  function projectLabel(key: string | number | null): string {
    if (key === null) {
      return t('unclassified');
    }
    const identifier = String(key);
    return names.get(identifier) ??
      (/^[a-f0-9]{64}$/.test(identifier) ? t('unknownProject', { id: identifier.slice(0, 12) }) : identifier);
  }
  // Wait for the stored period and currency so that the first summary is not fetched for the wrong ones.
  const summary = useQuery({
    queryKey: ['adf-usage', hostKey, activeQuery],
    queryFn: () => summaryRpc(activeQuery),
    enabled: mode === 'analytics' && hasRestored,
  });
  const previousPeriod = !query.start && !query.end ? PREVIOUS_PERIOD[query.period] : undefined;
  const previous = useQuery({
    queryKey: ['adf-usage', hostKey, activeQuery, 'previous'],
    queryFn: () => summaryRpc({ ...activeQuery, period: previousPeriod ?? 'all', group: 'month' }),
    enabled: mode === 'analytics' && hasRestored && isComparing && previousPeriod !== undefined,
  });
  const importStatus = useQuery({
    queryKey: ['adf-usage-import', hostKey],
    queryFn: () => importRpc({ start: false }),
    refetchInterval: (current) => (
      current.state.data?.state === 'running' ?
      2_000 :
      (imports.status === 'ready' && imports.values.shouldAutoImport ? 30_000 : false)
    ),
  });
  const importAction = useMutation({
    mutationFn: (kind: ImportKind) => importRpc({ start: true, kind }),
    onSuccess: (value) => queryClient.setQueryData(['adf-usage-import', hostKey], value),
  });
  const wrappedStatus = useQuery({
    queryKey: ['adf-wrapped', hostKey, reportQuery],
    queryFn: () => wrappedRpc(reportQuery ?? { isPublic: false }),
    enabled: mode === 'wrapped' && reportQuery !== undefined,
    staleTime: Infinity,
    refetchInterval: (current) => current.state.data?.state === 'running' ? 2_000 : false,
  });
  const report = {
    data: wrappedStatus.data?.report,
    isFetching: wrappedStatus.isFetching || wrappedStatus.data?.state === 'running',
    error: wrappedStatus.error,
  };
  const pastReports = useQuery({
    queryKey: savedKey,
    queryFn: () => savedReportsRpc({}),
    enabled: mode === 'wrapped',
  });
  useEffect(() => {
    if (report.data?.id) {
      void queryClient.invalidateQueries({ queryKey: ['adf-wrapped-saved', hostKey] });
    }
  }, [hostKey, report.data?.id, queryClient]);

  useEffect(() => {
    if (importStatus.data?.state === 'complete') {
      void queryClient.invalidateQueries({ queryKey: ['adf-usage', hostKey] });
      void queryClient.invalidateQueries({ queryKey: ['adf-usage-projects', hostKey] });
      void queryClient.invalidateQueries({ queryKey: ['adf-usage-filter-options', hostKey] });
    }
  }, [hostKey, importStatus.data?.state, importStatus.data?.completedAt, queryClient]);

  const modelOptions = [
    { value: '', label: t('allModels') },
    ...withCurrent(filterOptions.data?.models ?? [], model).map((name) => ({ value: name, label: name })),
  ];
  const projectIds = (catalog.data?.projects ?? []).flatMap(({ id }) => (id === null ? [] : [id]));
  const projectOptions = [
    { value: '', label: t('allProjects') },
    ...withCurrent(projectIds, project).map((identifier) => ({ value: identifier, label: projectLabel(identifier) })),
  ];
  const yearOptions = withCurrent(
    (filterOptions.data?.years ?? [new Date().getFullYear()]).map(String),
    year,
  ).map((value) => ({ value, label: value }));

  function savedReportLabel(saved: SavedReport): string {
    return t('savedReportLabel', {
      start: saved.start, end: saved.end,
      visibility: t(saved.visibility === 'public' ? 'publicReport' : 'privateReport'),
    });
  }

  /** Save display choices for later visits; a failed save keeps the choice until the screen closes. */
  function remember(changes: Partial<DisplayPreferences>): void {
    if (preferences.status !== 'ready' && preferences.status !== 'invalid') {
      return;
    }

    // A stored document that no longer parses is replaced with what this visit shows.
    const current: DisplayPreferences = (
      preferences.status === 'ready' ?
      preferences.values :
      { currency, period: query.period }
    );
    // Only the known fields are written, so keys left by earlier versions, such as a date range, are dropped.
    void preferences.save(
      { currency: changes.currency ?? current.currency, period: changes.period ?? current.period },
      preferences.revision,
    );
  }

  function chooseCurrency(next: Currency): void {
    setQuery((current) => ({ ...current, currency: next }));
    remember({ currency: next });
    const savedId = report.data?.id ?? reportQuery?.id;
    if (savedId && reportQuery) {
      setReportQuery({ id: savedId, isPublic: reportQuery.isPublic, currency: next });
    }
  }

  const hasDateRange = !!start.trim() || !!end.trim();
  const isDateRangeValid = !hasDateRange ||
    (/^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start < end);
  const isImporting = importAction.isPending || importStatus.data?.state === 'running';
  // The host reports which kind is running, including one started before this screen opened.
  const runningImportKind = (importAction.isPending ? importAction.variables : importStatus.data?.kind);
  const tokenLabel = t(metric === 'total' ? 'observedTokens' : 'withoutCache');
  const usage = summary.data;
  const topError = (error ? t(error) : '') || (summary.error && mode === 'analytics' ? errorText(summary.error, t) : '')
    || (report.error && mode === 'wrapped' ? errorText(report.error, t) : '')
    || (wrappedStatus.data?.state === 'error' && mode === 'wrapped' ? t('reportError') : '')
    || (importAction.error ? errorText(importAction.error, t) : '')
    || (importStatus.data?.state === 'error' ? t('importError') : '');
  const dateRange = { start: start || undefined, end: end || undefined };
  const progress = /^(claude-code|codex|antigravity): file ([\d,]+) of ([\d,]+)$/.exec(importStatus.data?.progress ?? '');
  // The end date is exclusive, so each calendar keeps at least one day between the two dates.
  const dateFields = (
    <>
      <DateField theme={theme} label={t('startDate')} value={start} onChange={setStart}
        maximum={(end ? shiftDate(end, -1) : undefined)} />
      <DateField theme={theme} label={t('endDate')} value={end} onChange={setEnd}
        minimum={(start ? shiftDate(start, 1) : undefined)} />
    </>
  );

  function showAnalytics(): void {
    setMode('analytics');
    setStart(query.start ?? '');
    setEnd(query.end ?? '');
    setExported('');
    setError(undefined);
  }

  function showWrapped(): void {
    setMode('wrapped');
    setStart(reportQuery?.start ?? '');
    setEnd(reportQuery?.end ?? '');
    setExported('');
    setError(undefined);
  }

  async function save(content: Promise<string>, name: string): Promise<void> {
    try {
      setError(undefined);
      const result = await content;
      setExported(downloadText(name, result) ? '' : result);
    } catch {
      setError('hostError');
    }
  }

  return (
    <ScrollView contentContainerStyle={{ padding: layout.compact ? 14 : 24, gap: 16 }}
      style={{ backgroundColor: theme.colors.surface0 }}>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Action theme={theme} label={t('analytics')} isSelected={mode === 'analytics'} onPress={showAnalytics} />
        <Action theme={theme} label={t('wrapped')} isSelected={mode === 'wrapped'} onPress={showWrapped} />
      </View>
      {topError ? <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{topError}</Text> : null}
      {mode === 'analytics' && (
        <Section title={t('weeklyTitle')} theme={theme} initiallyOpen>
          <Text style={{ color: theme.colors.foregroundMuted }}>
            {t(weekly.error ? 'hostError' : (weekly.data?.length ? 'weeklyHelp' : 'weeklyWaiting'))}
          </Text>
          {weekly.data?.map((series, index) => (
            <WeeklyChart key={[hostKey, series.source, index].join('-')} theme={theme} series={series} />
          ))}
        </Section>
      )}
      <Section theme={theme} title={t('imports')} hint={(isImporting ? t('importing') : undefined)}>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Action theme={theme}
            label={t((isImporting && runningImportKind !== 'since-last-day' ? 'importing' : 'importLogs'))}
            isDisabled={isImporting} onPress={() => importAction.mutate('full')} />
          <Action theme={theme}
            label={t((isImporting && runningImportKind === 'since-last-day' ? 'importing' : 'importNewLogs'))}
            isDisabled={isImporting} onPress={() => importAction.mutate('since-last-day')} />
        </View>
        {isImporting ? null : <Text style={{ color: theme.colors.foregroundMuted }}>{t('importNewLogsHint')}</Text>}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Switch
            accessibilityLabel={t('autoImport', { minutes: IMPORT_INTERVAL_MINUTES })}
            disabled={imports.status !== 'ready' || imports.saving}
            value={imports.status === 'ready' && imports.values.shouldAutoImport}
            onValueChange={(shouldAutoImport) => {
              if (imports.status === 'ready') {
                void imports.save({ shouldAutoImport }, imports.revision);
              }
            }}
          />
          <Text style={{ color: theme.colors.foreground, flexShrink: 1 }}>
            {t('autoImport', { minutes: IMPORT_INTERVAL_MINUTES })}
          </Text>
        </View>
        {(
          imports.saveError || imports.status === 'error' || imports.status === 'invalid' ?
          <Text style={{ color: theme.colors.foregroundMuted }}>{t('hostError')}</Text> :
          null
        )}
        {isImporting && progress ? <Text style={{ color: theme.colors.foregroundMuted }}>
          {t('importProgress', {
            provider: (progress[1] === 'claude-code' ? 'Claude Code' : (progress[1] === 'codex' ? 'Codex' : 'Antigravity')),
            current: count(Number(progress[2].replace(/,/g, ''))),
            total: count(Number(progress[3].replace(/,/g, ''))),
          })}
        </Text> : null}
      </Section>
      {mode === 'analytics' || !isPublic ? (
        <Section theme={theme} title={t('costCurrency')} hint={currency}>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {CURRENCIES.map((next) => (
              <Action key={next} theme={theme} label={t(`currency.${next}`)} isSelected={currency === next}
                isDisabled={mode === 'wrapped' && report.isFetching}
                onPress={() => chooseCurrency(next)} />
            ))}
          </View>
        </Section>
      ) : null}
      {mode === 'analytics' ? (
        <>
          <Section theme={theme} title={t('sharing')}>
            <Text style={{ color: theme.colors.foregroundMuted }}>
              {t('sharingHelp')}
            </Text>
            {catalog.isPending ? <Text style={{ color: theme.colors.foregroundMuted }}>{t('loadingProjects')}</Text> : null}
            {catalog.error || sharing.error ? <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>
              {errorText(catalog.error || sharing.error, t)}
            </Text> : null}
            {catalog.data?.projects.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted }}>{t('emptyProjects')}</Text>
            ) : null}
            {catalog.data?.projects.length ? (
              <View style={{
                maxWidth: 720, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, overflow: 'hidden',
              }}>
                {catalog.data.projects.map(({ id, name, isShared }, index) => {
                  const rowKey = (id === null ? 'unclassified' : `project-${id}`);
                  return (
                    <Pressable
                      key={rowKey}
                      accessible={false}
                      focusable={false}
                      onHoverIn={() => setHoveredProject(rowKey)}
                      onHoverOut={() => setHoveredProject((current) => (current === rowKey ? undefined : current))}
                      style={{
                        flexDirection: 'row', alignItems: 'center', gap: 12,
                        minHeight: 48, paddingHorizontal: 12, paddingVertical: 8,
                        borderTopWidth: index === 0 ? 0 : 1, borderColor: theme.colors.border,
                        backgroundColor: hoveredProject === rowKey ? theme.colors.surface2 : theme.colors.surface1,
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.colors.foreground }}>{projectLabel(id)}</Text>
                        {name && id !== name ? <Text selectable style={{ color: theme.colors.foregroundMuted }}>
                          {id?.slice(0, 12)}
                        </Text> : null}
                      </View>
                      {id === null ? (
                        <Text style={{ color: theme.colors.foregroundMuted }}>{t('unavailableSharing')}</Text>
                      ) : (
                        <Switch
                          accessibilityLabel={t('includeProject', { project: projectLabel(id) })}
                          value={isShared}
                          disabled={sharing.isPending}
                          onValueChange={(next) => sharing.mutate({ id, isShared: next })}
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </Section>
          <Section theme={theme} title={t('filters')}>
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {PERIODS.map((period) => (
                <Action key={period} theme={theme} label={t(`period.${period}`)}
                  isSelected={query.period === period && !query.start && !query.end}
                  onPress={() => {
                    setStart('');
                    setEnd('');
                    setQuery({ ...query, period, start: undefined, end: undefined });
                    remember({ period });
                  }} />
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Dropdown theme={theme} label={t('group.model')} value={model} options={modelOptions} onChange={setModel} />
              <Dropdown theme={theme} label={t('group.project')} value={project} options={projectOptions}
                onChange={setProject} />
              {dateFields}
              <View style={{ justifyContent: 'flex-end' }}>
                <Action theme={theme} label={t('applyFilters')} isDisabled={!isDateRangeValid}
                  onPress={() => {
                    // The date range is not remembered; it lasts until the screen closes.
                    setQuery({ ...query, ...dateRange, model: model || undefined, project: project || undefined });
                  }} />
              </View>
            </View>
          </Section>
          {summary.isPending ? <Text style={{ color: theme.colors.foregroundMuted }}>{t('loadingAnalytics')}</Text> : null}
          {usage ? <>
            <Section theme={theme} title={t('summary')} initiallyOpen>
              <Text style={{ color: theme.colors.foregroundMuted }}>
                {usage.start ?? t('allHistory')}{usage.end ? t('until', { end: usage.end }) : ''}
                {' · '}{usage.timezone}{usage.period_open ? ` · ${t('ongoing')}` : ''}
              </Text>
              {usage.coverage.map((gap, index) => <Text key={index} style={{ color: theme.colors.foregroundMuted }}>
                {t('dataGap', { start: gap.start, end: gap.end })}{gap.source ? ` · ${gap.source}` : ''}
              </Text>)}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <MetricCard theme={theme} label={tokenLabel} value={isExact ? count(usage.tokens[metric])
                  : (usage.tokens[metric] === null ? '—' : compact.format(usage.tokens[metric]))} />
                <MetricCard theme={theme} label={t('responses')}
                  value={`${count(usage.responses)} / ${count(usage.usage_events)}`} />
                <MetricCard theme={theme} label={t('sessions')}
                  value={`${count(usage.sessions)} / ${count(usage.active_days)}`} />
                <MetricCard theme={theme} label={t('cost')}
                  value={money(usage.pricing.estimated_cost, usage.pricing.currency)} />
                <MetricCard theme={theme} label={t('tokensPerPeriod')}
                  value={`${decimalCount(usage.tokens_per_active_day)} / ${decimalCount(usage.tokens_per_active_week)}`} />
              </View>
              <Text style={{ color: theme.colors.foregroundMuted }}>
                {t('coverage', { known: count(usage.known_records[metric]), total: count(usage.records), metric: tokenLabel })}
                {' '}{t('unpriced', { records: count(usage.pricing.unpriced_records) })}
                {' '}{usage.pricing.rate_date ? t('standardRates', { date: usage.pricing.rate_date }) : t('historicalRates')}
                {usage.pricing.exchange_rate_date ? ` ${t('exchangeRate', { date: usage.pricing.exchange_rate_date })}` : ''}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <MetricCard theme={theme} label={t('uncachedInput')} value={count(usage.tokens.input)} />
                <MetricCard theme={theme} label={t('output')} value={count(usage.tokens.output)} />
                <MetricCard theme={theme} label={t('cacheReadWrite')}
                  value={`${count(usage.tokens.cache_read)} / ${count(usage.tokens.cache_write)}`} />
                <MetricCard theme={theme} label={t('cacheReadShare')}
                  value={usage.cache_read_ratio === null ? '—' : percent.format(usage.cache_read_ratio)} />
              </View>
            </Section>
            <Section theme={theme} title={t('breakdown')}>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                {GROUPS.map((group) => (
                  <Action key={group} theme={theme} label={t(`group.${group}`)} isSelected={query.group === group}
                    onPress={() => setQuery({ ...query, group })} />
                ))}
                <Action theme={theme} label={t(metric === 'total' ? 'excludeCache' : 'includeCache')}
                  onPress={() => setMetric(metric === 'total' ? 'without_cache_read' : 'total')} />
                <Action theme={theme} label={t(isExact ? 'compact' : 'exact')} onPress={() => setIsExact(!isExact)} />
                <Action theme={theme} label={t(showsCost ? 'showTokens' : 'showCost')} isSelected={showsCost}
                  onPress={() => setShowsCost(!showsCost)} />
                {previousPeriod ? <Action theme={theme} label={t('compare')} isSelected={isComparing}
                  onPress={() => setIsComparing(!isComparing)} /> : null}
              </View>
              {isComparing && previousPeriod && previous.data ? (
                <MetricCard theme={theme} label={`${t(`period.${previousPeriod}`)} · ${tokenLabel}`}
                  value={count(previous.data.tokens[metric])} />
              ) : null}
              {showsCost ? <Bars theme={theme}
                valueLabel={(amount) => money(amount, usage.pricing.currency)}
                items={usage.pricing.groups.map((item) => ({ key: item.key, total: Number(item.estimated_cost) }))}
              /> : query.group === 'heatmap' ? <Heatmap theme={theme} items={usage.groups} /> : (
                <Bars theme={theme} items={usage.groups.map((item) => ({ key: item.key, total: item.tokens[metric] }))}
                  labelFor={query.group === 'project' ? projectLabel : undefined}
                  onPick={query.group === 'model' ? setModel : (query.group === 'project' ? setProject : undefined)} />
              )}
              {usage.groups_truncated ? <Text style={{ color: theme.colors.foregroundMuted }}>
                {t('truncated')}
              </Text> : null}
            </Section>
            <Section theme={theme} title={t('exportSection')}>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                {(['json', 'markdown', 'csv'] as const).map((format) => (
                  <Action key={format} theme={theme} label={t('exportFormat', { format: format.toUpperCase() })}
                    onPress={() => {
                      const extension = (format === 'markdown' ? 'md' : format);
                      const period = (query.start && query.end ? `${query.start}_${query.end}` : query.period);
                      void save(
                        exportRpc({ ...activeQuery, format }),
                        `usage-${period}-${query.group}-${currency}.${extension}`,
                      );
                    }} />
                ))}
              </View>
            </Section>
          </> : null}
        </>
      ) : (
        <>
          <Section theme={theme} title={t('createReport')} initiallyOpen>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Dropdown theme={theme} label={t('year')} value={year} options={yearOptions} onChange={setYear} />
              {dateFields}
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
                <Checkbox theme={theme} label={t('publicReport')} isChecked={isPublic} onChange={(isChecked) => {
                  setIsPublic(isChecked);
                  setReportQuery(undefined);
                  setExported('');
                }} />
                <Action theme={theme} label={t('generate')}
                  isDisabled={!isDateRangeValid || (!hasDateRange && !/^\d{4}$/.test(year)) || report.isFetching}
                  onPress={() => {
                    setStory('Overview');
                    setExported('');
                    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                    const selection = (hasDateRange ? dateRange : { year: Number(year) });
                    setReportQuery({ ...selection, isPublic, requestId, currency });
                  }} />
              </View>
            </View>
            {report.isFetching ? <Text style={{ color: theme.colors.foregroundMuted }}>{t('generating')}</Text> : null}
          </Section>
          {(pastReports.data?.reports.length ? (
            <Section theme={theme} title={t('saved')}>
              <View style={{
                maxWidth: 720, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, overflow: 'hidden',
              }}>
                {pastReports.data.reports.map((saved, index) => {
                  const isSelected = (report.data?.id ?? reportQuery?.id) === saved.id;
                  return (
                    <View key={saved.id} style={{
                      flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 6,
                      borderTopWidth: (index === 0 ? 0 : 1), borderColor: theme.colors.border,
                      backgroundColor: (isSelected ? theme.colors.surface2 : theme.colors.surface1),
                    }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSelected }}
                        onPress={() => {
                          setStory('Overview');
                          setExported('');
                          setReportQuery({ id: saved.id, isPublic: saved.visibility === 'public', currency });
                        }}
                        style={{ flex: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 }}
                      >
                        <Text style={{ color: theme.colors.foreground, fontWeight: (isSelected ? '700' : '400') }}>
                          {savedReportLabel(saved)}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('deleteReport', { report: savedReportLabel(saved) })}
                        disabled={deletion.isPending}
                        onPress={() => {
                          deletion.reset();
                          setPendingDeletion(saved);
                        }}
                        style={{
                          width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8,
                          opacity: (deletion.isPending ? 0.55 : 1),
                        }}
                      >
                        <Icon name="Trash2" size={16} color={theme.colors.foregroundMuted} />
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </Section>
          ) : null)}
          <Modal title={t('deleteTitle')} open={pendingDeletion !== undefined}
            onOpenChange={(isOpening) => {
              if (!isOpening && !deletion.isPending) {
                setPendingDeletion(undefined);
              }
            }}>
            <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
              <Text style={{ color: theme.colors.foreground }}>
                {(pendingDeletion ? t('deleteMessage', { report: savedReportLabel(pendingDeletion) }) : '')}
              </Text>
              {(deletion.error ? (
                <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{t('deleteError')}</Text>
              ) : null)}
              <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
                <Action theme={theme} label={t('cancel')} isDisabled={deletion.isPending}
                  onPress={() => setPendingDeletion(undefined)} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: deletion.isPending }}
                  disabled={deletion.isPending}
                  onPress={() => {
                    if (pendingDeletion) {
                      deletion.mutate({ id: pendingDeletion.id });
                    }
                  }}
                  style={{
                    paddingHorizontal: 12, minHeight: 40, justifyContent: 'center', borderRadius: 8,
                    backgroundColor: theme.colors.statusDanger, opacity: (deletion.isPending ? 0.55 : 1),
                  }}
                >
                  <Text style={{ color: theme.colors.surface0, fontWeight: '700' }}>
                    {t(deletion.isPending ? 'deleting' : 'confirmDelete')}
                  </Text>
                </Pressable>
              </View>
            </Modal.Content>
          </Modal>
          {report.data && reportQuery ? <>
            <Section theme={theme} title={t('wrapped')} initiallyOpen>
            <Text style={{ color: theme.colors.foregroundMuted }}>
              {t(report.data.visibility === 'public' ? 'publicReport' : 'privateReport')}
              {' · '}{reportQuery.year ?? `${report.data.overview.start}–${report.data.overview.end}`}
            </Text>
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {STORY.filter((page) => page !== 'Projects' || report.data?.projects !== undefined).map((page) => (
                <Action key={page} theme={theme} label={t(`story.${page}`)} isSelected={story === page} onPress={() => setStory(page)} />
              ))}
            </View>
            {story === 'Overview' ? <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <MetricCard theme={theme} label={t('observedTokens')} value={count(report.data.overview.tokens.total)} />
              <MetricCard theme={theme} label={t('activeDays')} value={count(report.data.overview.active_days)} />
              <MetricCard theme={theme} label={t('streak')} value={count(report.data.longest_streak_days)} />
              {report.data.peak_day ? <MetricCard theme={theme}
                label={t('peakDay', { date: report.data.peak_day.key })} value={count(report.data.peak_day.total)} /> : null}
              {report.data.peak_week ? <MetricCard theme={theme}
                label={t('peakWeek', { date: report.data.peak_week.key })} value={count(report.data.peak_week.total)} /> : null}
              {report.data.longest_observed_session_span ? <MetricCard theme={theme} label={t('longest')}
                value={t('hours', { duration: decimalCount(report.data.longest_observed_session_span.seconds / 3_600) })} /> : null}
              {report.data.pricing ? <>
                <MetricCard theme={theme} label={t('cost')}
                  value={money(report.data.pricing.estimated_cost, report.data.pricing.currency)} />
                <MetricCard theme={theme} label={t('cacheSavings')}
                  value={money(report.data.pricing.estimated_cache_savings, report.data.pricing.currency)} />
                {report.data.pricing.exchange_rate_date ? <Text style={{ color: theme.colors.foregroundMuted }}>
                  {t('exchangeRate', { date: report.data.pricing.exchange_rate_date })}
                </Text> : null}
              </> : null}
            </View> : (
              <Bars theme={theme} labelFor={story === 'Projects' ? projectLabel : undefined}
                items={story === 'Timeline' ? report.data.months :
                (story === 'Models' ? report.data.models : (report.data.projects ?? []))} />
            )}
            {story === 'Timeline' ? <View style={{ gap: 6 }}>
              {report.data.leading_models_by_month?.map((item) => (
                <Text key={item.month} style={{ color: theme.colors.foreground }}>{item.month} · {item.model}</Text>
              ))}
              {report.data.milestones?.map((item, index) => (
                <Text key={index} style={{ color: theme.colors.foregroundMuted }}>{item.date} · {item.title}</Text>
              ))}
            </View> : null}
            </Section>
            <Section theme={theme} title={t('exportSection')}>
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {(['html', 'json'] as const).map((format) => (
                <Action key={format} theme={theme} label={t('exportFormat', { format: format.toUpperCase() })}
                  onPress={() => {
                    if (!report.data) {
                      return;
                    }

                    const name = wrappedFileName({
                      year: reportQuery.year,
                      start: report.data.overview.start,
                      end: report.data.overview.end,
                      isPublic: report.data.visibility === 'public',
                      language: (format === 'html' ? reportLanguage : undefined),
                      currency: reportQuery.currency ?? 'USD',
                      extension: format,
                    });
                    void save(exportWrappedRpc({
                      ...reportQuery, id: reportQuery.id ?? report.data.id, format, language: reportLanguage,
                    }), name);
                  }} />
              ))}
            </View>
            </Section>
          </> : null}
        </>
      )}
      {exported ? <Section theme={theme} title={t('exportSection')} initiallyOpen>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Action theme={theme} label={t('shareText')} onPress={() => {
            void Share.share({ message: exported }).catch(() => setError('shareError'));
          }} />
          <Action theme={theme} label={t('closeExport')} onPress={() => setExported('')} />
        </View>
        <Text selectable style={{ color: theme.colors.foreground }}>{exported}</Text>
      </Section> : null}
    </ScrollView>
  );
}
