// One run per workspace tab. The menu owns the start and stop actions.

import { type PluginHostProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { type ScrollView as NativeScrollView, Text, View } from 'react-native';

import { unrealBuildLogTail, type UnrealBuildState } from '../shared/contracts';
import { type BuildStore, useWorkspaceBuilds } from './build-store';
import { elapsedNowMs, formatClock, headingOf, shortLabelOf, isLive, percentOf, selectionOf } from './build-text';
import { messages } from './translations';

/** The theme colours the tab draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** How often a live build's clock and log are refreshed. */
const LIVE_REFRESH_MS = 3000;

/** How many error lines a failed build lists. */
const SHOWN_ERROR_LIMIT = 10;

/** Native builds share this file across successive runs. */
const LOG_FILE_NAME = 'last-build.log';

/** A log tab bound to the run selected in the sidebar. */
export interface BuildDetailProps {
  /** Last observed snapshot, including updates while the tab was in the background. */
  initial: UnrealBuildState;

  /** Match the same run in subsequent snapshots. */
  matches: (candidate: UnrealBuildState) => boolean;

  /** The shared watch subscription. */
  store: BuildStore;

  /** The host's colours. */
  colors: ThemeColors;

  /** True on phones and narrow windows. */
  isCompact: boolean;
}

/** The colour of a build's heading. */
function headingColor(build: UnrealBuildState, colors: ThemeColors): string {
  switch (build.phase) {
    case 'succeeded':
      return colors.statusSuccess;
    case 'failed':
      return colors.statusDanger;
    case 'stalled':
    case 'abandoned':
    case 'interrupted':
      return colors.statusWarning;
    default:
      return colors.foreground;
  }
}

/** The current time, ticking while `isTicking` holds. */
function useNow(isTicking: boolean): number {
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    if (!isTicking) {
      return undefined;
    }

    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isTicking]);

  return nowMs;
}

/** A thin bar filled to a share between 0 and 1. */
function ProgressBar({ share, colors }: { share: number; colors: ThemeColors }): ReactElement {
  const percent = Math.max(0, Math.min(100, share * 100));

  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surface2, overflow: 'hidden' }}>
      <View style={{ width: `${percent}%`, height: 6, backgroundColor: colors.accent }} />
    </View>
  );
}

/** The end of a build's log, refetched while the build is live. */
function LogTail({ build, colors, isCurrent }: {
  // The native build selected in this tab.
  build: UnrealBuildState;

  // The host theme.
  colors: ThemeColors;

  // Only the latest native build can read the shared log.
  isCurrent: boolean;
}): ReactElement {
  const { t } = useTranslation(messages);
  const readTail = useRpc(unrealBuildLogTail);
  const isBuildLive = isLive(build);
  const tail = useQuery({
    queryKey: ['unreal-tasks-log', build.projectRoot, build.startedAt],
    queryFn: () => readTail({ projectRoot: build.projectRoot, startedAt: build.startedAt }),
    enabled: isCurrent,
    refetchOnWindowFocus: false,
    refetchInterval: (isBuildLive ? LIVE_REFRESH_MS : false),
  });

  // Fetch the final lines even if completion falls between two polling ticks.
  const wasLive = useRef(isBuildLive);
  useEffect(() => {
    if (wasLive.current && !isBuildLive && isCurrent) {
      void tail.refetch();
    }
    wasLive.current = isBuildLive;
  }, [isBuildLive, isCurrent, tail.refetch]);

  let body = '';
  if (tail.isError && !tail.data) {
    body = t('log.readFailed', { error: String(tail.error) });
  } else if (tail.data === undefined) {
    body = (isCurrent ? t('common.loading') : t('log.empty'));
  } else if (tail.data.lines.length === 0) {
    body = t('log.empty');
  } else {
    body = tail.data.lines.join('\n');
  }

  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {t('log.heading', { fileName: LOG_FILE_NAME })}
      </Text>
      <View style={{ backgroundColor: colors.surface1, borderRadius: 6, padding: 8 }}>
        <Text selectable style={{ color: colors.foreground, fontFamily: 'monospace', fontSize: 11 }}>{body}</Text>
      </View>
    </View>
  );
}

/** One build: heading, selection, progress or result, and the log tail. */
function BuildCard({ build, receivedAtMs, colors, isCurrent }: {
  // False after the run leaves the watch snapshot.
  isCurrent: boolean;

  build: UnrealBuildState;
  receivedAtMs: number;
  colors: ThemeColors;
}): ReactElement {
  const { t } = useTranslation(messages);
  const isBuildLive = isLive(build);
  const nowMs = useNow(isBuildLive && isCurrent);
  const elapsed = formatClock(elapsedNowMs(build, receivedAtMs, nowMs));
  const progress = build.progress;
  const percent = (progress === undefined ? undefined : percentOf(progress.done, progress.total));
  const holder = build.engineHolder;
  const holderPercent = (
    holder?.progress === undefined ?
    undefined :
    percentOf(holder.progress.done, holder.progress.total)
  );
  const mutedText = { color: colors.foregroundMuted, fontSize: 12 } as const;
  const bodyText = { color: colors.foreground, fontSize: 13 } as const;
  const engineVersion = (build.engine === '' ? '' : t('detail.engineVersion', { version: build.engine }));
  const errorCount = build.errorCount ?? 0;
  const problemCounts = (
    build.warningCount === undefined ?
    '' :
    t('detail.problemCounts', {
      errors: t('detail.errorCount', { count: errorCount }),
      warnings: t('detail.warningCount', { count: build.warningCount }),
    })
  );

  return (
    <View style={{ gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <Text style={{ color: headingColor(build, colors), fontSize: 15, fontWeight: '600', flexShrink: 1 }}>
          {t('detail.heading', { project: build.projectName, phase: (build.kind === 'test' ? shortLabelOf(build, t) : headingOf(build, t)) })}
        </Text>
        <Text style={mutedText}>
          {(isBuildLive ? t('detail.elapsed', { time: elapsed }) : t('detail.took', { time: elapsed }))}
        </Text>
      </View>
      <Text style={mutedText}>
        {[selectionOf(build), engineVersion].filter((part) => part !== '').join(' · ')}
      </Text>

      <Text selectable style={mutedText}>{build.projectRoot}</Text>
      {build.summary && <Text style={bodyText}>{build.summary}</Text>}
      {build.kind === 'test' && !progress?.total && <Text style={bodyText}>{progress?.action}</Text>}

      {(build.kind !== 'test' || Boolean(progress?.total)) && (build.phase === 'running' || build.phase === 'stalled') && (
        (progress === undefined || percent === undefined) ?
        <Text style={bodyText}>{t('detail.preparing')}</Text> :
        <View style={{ gap: 4 }}>
          <ProgressBar share={progress.done / progress.total} colors={colors} />
          <Text style={bodyText}>{percent}%  [{progress.done}/{progress.total}]</Text>
          {progress.action !== '' && <Text style={mutedText} numberOfLines={2}>{progress.action}</Text>}
        </View>
      )}

      {build.kind !== 'test' && build.phase === 'waiting' && (
        <View style={{ gap: 4 }}>
          <Text style={bodyText}>
            {t('detail.engineHeldBy', { purpose: (holder?.purpose || t('detail.unknownPurpose')) })}
          </Text>
          {holder?.progress !== undefined && holderPercent !== undefined && (
            <View style={{ gap: 4 }}>
              <ProgressBar share={holder.progress.done / holder.progress.total} colors={colors} />
              <Text style={mutedText}>
                {t('detail.earlierBuildProgress', {
                  percent: holderPercent,
                  done: holder.progress.done,
                  total: holder.progress.total,
                })}
              </Text>
            </View>
          )}
          <Text style={mutedText}>{t('detail.startsAfterEarlier')}</Text>
        </View>
      )}

      {build.phase === 'failed' && build.errors.length > 0 && (
        <View style={{ gap: 2 }}>
          <Text style={mutedText}>
            {t('detail.errorsShown', { count: (build.errorCount ?? build.errors.length), limit: SHOWN_ERROR_LIMIT })}
          </Text>
          {build.errors.slice(0, SHOWN_ERROR_LIMIT).map((line, index) => (
            <Text key={index} selectable style={{ color: colors.statusDanger, fontFamily: 'monospace', fontSize: 11 }}>
              {line}
            </Text>
          ))}
        </View>
      )}

      {problemCounts !== '' && <Text style={mutedText}>{problemCounts}</Text>}

      {build.lines !== undefined ? (
        <Text selectable style={{ ...mutedText, fontFamily: 'monospace' }}>{build.lines.join('\n')}</Text>
      ) : (build.phase !== 'waiting' && <LogTail build={build} colors={colors} isCurrent={isCurrent} />)}
    </View>
  );
}

/** Follow the tail until the user scrolls up to read older output. */
export function BuildDetail({ initial, matches, store, colors, isCompact }: BuildDetailProps): ReactElement {
  const { builds, receivedAtMs } = useWorkspaceBuilds(store, initial.workspaceId);
  const current = builds.find(matches);
  const last = useRef({ build: initial, receivedAtMs });
  const scroll = useRef<NativeScrollView>(null);
  const shouldFollow = useRef(true);

  useEffect(() => {
    if (current) {
      last.current = { build: current, receivedAtMs };
    }
  }, [current, receivedAtMs]);

  return (
    <ScrollView
      ref={scroll}
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: (isCompact ? 16 : 12) }}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent }) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
        shouldFollow.current = contentSize.height - contentOffset.y - layoutMeasurement.height <= 24;
      }}
      onContentSizeChange={() => {
        if (shouldFollow.current) {
          scroll.current?.scrollToEnd({ animated: false });
        }
      }}
    >
      <BuildCard
        build={current ?? last.current.build}
        receivedAtMs={(current ? receivedAtMs : last.current.receivedAtMs)}
        colors={colors}
        isCurrent={current !== undefined}
      />
    </ScrollView>
  );
}
