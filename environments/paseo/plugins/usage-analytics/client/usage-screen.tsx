import { type PluginScreenProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Share, Switch, Text, TextInput, View } from 'react-native';

import {
  CURRENCIES, GROUPS, PERIODS, savedReports, setProjectSharing, usageExport, usageImport, usageProjects, usageSummary,
  usageWrapped, wrappedExport,
  type ReportQuery, type UsageQuery,
} from '../shared/contracts';
import { messages, type Translate } from './translations';
import { downloadText } from './web';

type Theme = PluginScreenProps['theme'];
type Metric = 'total' | 'without_cache_read';

const STORY = ['Overview', 'Timeline', 'Models', 'Projects'] as const;
const PREVIOUS_PERIOD: Partial<Record<UsageQuery['period'], UsageQuery['period']>> = {
  today: 'yesterday', 'this-week': 'last-week', 'this-month': 'last-month', 'this-year': 'last-year',
};
function formatNumber(value: number | undefined | null, formatter: Intl.NumberFormat): string {
  return (value == null ? '—' : formatter.format(value));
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

function Field({
  theme, label, value, onChange,
}: {
  theme: Theme;
  label: string;
  value: string;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <View style={{ gap: 4, minWidth: 130, flexGrow: 1 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        style={{
          padding: 10, minHeight: 40, color: theme.colors.foreground, backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8,
        }}
      />
    </View>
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
  const [mode, setMode] = useState<'analytics' | 'wrapped'>('analytics');
  const [query, setQuery] = useState<UsageQuery>({ period: 'this-month', group: 'day' });
  const currency = query.currency ?? 'USD';
  const [model, setModel] = useState('');
  const [project, setProject] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [isPublic, setIsPublic] = useState(false);
  const [metric, setMetric] = useState<Metric>('total');
  const [story, setStory] = useState<(typeof STORY)[number]>('Overview');
  const [reportQuery, setReportQuery] = useState<ReportQuery | undefined>(undefined);
  const [exported, setExported] = useState('');
  const [isExact, setIsExact] = useState(true);
  const [isComparing, setIsComparing] = useState(false);
  const [showsCost, setShowsCost] = useState(false);
  const [showsProjects, setShowsProjects] = useState(false);
  const [hoveredProject, setHoveredProject] = useState<string | undefined>(undefined);
  const [error, setError] = useState<'hostError' | 'shareError' | undefined>(undefined);
  const summaryRpc = useRpc(usageSummary);
  const importRpc = useRpc(usageImport);
  const wrappedRpc = useRpc(usageWrapped);
  const savedReportsRpc = useRpc(savedReports);
  const exportRpc = useRpc(usageExport);
  const exportWrappedRpc = useRpc(wrappedExport);
  const projectsRpc = useRpc(usageProjects);
  const sharingRpc = useRpc(setProjectSharing);
  const queryClient = useQueryClient();
  const hostKey = host?.id;
  const projectKey = ['adf-usage-projects', hostKey] as const;
  const catalog = useQuery({ queryKey: projectKey, queryFn: () => projectsRpc({}) });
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
  const summary = useQuery({
    queryKey: ['adf-usage', hostKey, query],
    queryFn: () => summaryRpc(query),
    enabled: mode === 'analytics',
  });
  const previousPeriod = !query.start && !query.end ? PREVIOUS_PERIOD[query.period] : undefined;
  const previous = useQuery({
    queryKey: ['adf-usage', hostKey, query, 'previous'],
    queryFn: () => summaryRpc({ ...query, period: previousPeriod ?? 'all', group: 'month' }),
    enabled: mode === 'analytics' && isComparing && previousPeriod !== undefined,
  });
  const importStatus = useQuery({
    queryKey: ['adf-usage-import', hostKey],
    queryFn: () => importRpc({ start: false }),
    refetchInterval: (current) => current.state.data?.state === 'running' ? 2_000 : false,
  });
  const importAction = useMutation({
    mutationFn: () => importRpc({ start: true }),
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
    queryKey: ['adf-wrapped-saved', hostKey],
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
    }
  }, [hostKey, importStatus.data?.state, queryClient]);

  const hasDateRange = !!start.trim() || !!end.trim();
  const isDateRangeValid = !hasDateRange ||
    (/^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start < end);
  const isImporting = importAction.isPending || importStatus.data?.state === 'running';
  const tokenLabel = t(metric === 'total' ? 'observedTokens' : 'withoutCache');
  const usage = summary.data;
  const topError = (error ? t(error) : '') || (summary.error && mode === 'analytics' ? errorText(summary.error, t) : '')
    || (report.error && mode === 'wrapped' ? errorText(report.error, t) : '')
    || (wrappedStatus.data?.state === 'error' && mode === 'wrapped' ? t('reportError') : '')
    || (importAction.error ? errorText(importAction.error, t) : '')
    || (importStatus.data?.state === 'error' ? t('importError') : '');
  const dateRange = { start: start || undefined, end: end || undefined };
  const progress = /^(claude-code|codex): file ([\d,]+) of ([\d,]+)$/.exec(importStatus.data?.progress ?? '');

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
        <Action theme={theme} label={t(isImporting ? 'importing' : 'importLogs')}
          isDisabled={isImporting} onPress={() => importAction.mutate()} />
      </View>
      {isImporting && progress ? <Text style={{ color: theme.colors.foregroundMuted }}>
        {t('importProgress', {
          provider: progress[1] === 'claude-code' ? 'Claude Code' : 'Codex',
          current: count(Number(progress[2].replace(/,/g, ''))),
          total: count(Number(progress[3].replace(/,/g, ''))),
        })}
      </Text> : null}
      {topError ? <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{topError}</Text> : null}
      {mode === 'analytics' || !isPublic ? <View style={{ gap: 6 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>{t('costCurrency')}</Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          {CURRENCIES.map((next) => (
            <Action key={next} theme={theme} label={next} isSelected={currency === next}
              isDisabled={mode === 'wrapped' && report.isFetching}
              onPress={() => {
                setQuery((current) => ({ ...current, currency: next }));
                const savedId = report.data?.id ?? reportQuery?.id;
                if (savedId && reportQuery) {
                  setReportQuery({ id: savedId, isPublic: reportQuery.isPublic, currency: next });
                }
              }} />
          ))}
        </View>
      </View> : null}
      {mode === 'analytics' ? (
        <>
          <View style={{ gap: 8 }}>
            <Action theme={theme} label={t('sharing')} isSelected={showsProjects}
              onPress={() => setShowsProjects(!showsProjects)} />
            {showsProjects ? <>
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
            </> : null}
          </View>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {PERIODS.map((period) => (
              <Action key={period} theme={theme} label={t(`period.${period}`)}
                isSelected={query.period === period && !query.start && !query.end}
                onPress={() => {
                  setStart('');
                  setEnd('');
                  setQuery({ ...query, period, start: undefined, end: undefined });
                }} />
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Field theme={theme} label={t('group.model')} value={model} onChange={setModel} />
            <Field theme={theme} label={t('projectId')} value={project} onChange={setProject} />
            <Field theme={theme} label={t('startDate')} value={start} onChange={setStart} />
            <Field theme={theme} label={t('endDate')} value={end} onChange={setEnd} />
            <Action theme={theme} label={t('applyFilters')} isDisabled={!isDateRangeValid}
              onPress={() => setQuery({ ...query, ...dateRange, model: model || undefined, project: project || undefined })} />
          </View>
          {summary.isPending ? <Text style={{ color: theme.colors.foregroundMuted }}>{t('loadingAnalytics')}</Text> : null}
          {usage ? <>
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
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {(['json', 'markdown', 'csv'] as const).map((format) => (
                <Action key={format} theme={theme} label={t('exportFormat', { format: format.toUpperCase() })}
                  onPress={() => { void save(exportRpc({ ...query, format }), `usage.${format === 'markdown' ? 'md' : format}`); }} />
              ))}
            </View>
          </> : null}
        </>
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Field theme={theme} label={t('year')} value={year} onChange={setYear} />
            <Field theme={theme} label={t('startDate')} value={start} onChange={setStart} />
            <Field theme={theme} label={t('endDate')} value={end} onChange={setEnd} />
            <Action theme={theme} label={t('publicReport')} isSelected={isPublic} onPress={() => {
              setIsPublic(!isPublic);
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
          {report.isFetching ? <Text style={{ color: theme.colors.foregroundMuted }}>{t('generating')}</Text> : null}
          {pastReports.data?.reports.length ? <View style={{ gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted }}>{t('saved')}</Text>
            <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
              {pastReports.data.reports.map((saved) => (
                <Action key={saved.id} theme={theme}
                  label={`${saved.start}–${saved.end} · ${t(saved.visibility === 'public' ? 'publicReport' : 'privateReport')}`}
                  isSelected={(report.data?.id ?? reportQuery?.id) === saved.id}
                  onPress={() => {
                    setStory('Overview');
                    setExported('');
                    setReportQuery({ id: saved.id, isPublic: saved.visibility === 'public', currency });
                  }} />
              ))}
            </ScrollView>
          </View> : null}
          {report.data && reportQuery ? <>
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
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {(['html', 'json'] as const).map((format) => (
                <Action key={format} theme={theme} label={t('exportFormat', { format: format.toUpperCase() })}
                  onPress={() => { void save(exportWrappedRpc({
                    ...reportQuery, id: reportQuery.id ?? report.data?.id, format,
                  }), `development-wrapped.${format}`); }} />
              ))}
            </View>
          </> : null}
        </>
      )}
      {exported ? <View style={{ gap: 6, padding: 12, backgroundColor: theme.colors.surface1, borderRadius: 8 }}>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Action theme={theme} label={t('shareText')} onPress={() => {
            void Share.share({ message: exported }).catch(() => setError('shareError'));
          }} />
          <Action theme={theme} label={t('closeExport')} onPress={() => setExported('')} />
        </View>
        <Text selectable style={{ color: theme.colors.foreground }}>{exported}</Text>
      </View> : null}
    </ScrollView>
  );
}
