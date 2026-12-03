// The header menu's details popover: every UE build the workspace shows, with
// its progress, what it waits for, its errors and the end of its log. It only
// reads; the menu's other entries start and stop builds.

import { type PluginHostProps, useRpc } from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { unrealBuildLogTail, type UnrealBuildState } from '../shared/contracts';
import { type BuildStore, useWorkspaceBuilds } from './build-store';
import { elapsedNowMs, formatClock, headingOf, isLive, percentOf, selectionOf } from './build-text';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** How often a live build's clock and log are refreshed. */
const LIVE_REFRESH_MS = 3000;

/** How many error lines a failed build lists. */
const SHOWN_ERROR_LIMIT = 10;

/** How many log lines the popover shows. */
const SHOWN_LOG_LINES = 30;

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high, so a wider view is
 * cut off instead of wrapping; this leaves room for the host's own padding.
 */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** The properties of the popover. */
export interface BuildDetailProps {
  /** The list every badge and popover reads. */
  store: BuildStore;

  /** The workspace whose header holds the button. */
  workspaceId: string;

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
function LogTail({ build, colors }: { build: UnrealBuildState; colors: ThemeColors }): ReactElement {
  const readTail = useRpc(unrealBuildLogTail);
  const isBuildLive = isLive(build);
  const tail = useQuery({
    queryKey: ['unreal-build-log', build.projectRoot, build.startedAt],
    queryFn: () => readTail({ projectRoot: build.projectRoot }),
    refetchInterval: (isBuildLive ? LIVE_REFRESH_MS : false),
  });

  let body = '';
  if (tail.isError) {
    body = `Could not read the log: ${String(tail.error)}`;
  } else if (tail.data === undefined) {
    body = 'Loading…';
  } else if (tail.data.lines.length === 0) {
    body = 'No log yet';
  } else {
    body = tail.data.lines.slice(-SHOWN_LOG_LINES).join('\n');
  }

  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>End of the log (last-build.log)</Text>
      <View style={{ backgroundColor: colors.surface1, borderRadius: 6, padding: 8 }}>
        <Text selectable style={{ color: colors.foreground, fontFamily: 'monospace', fontSize: 11 }}>{body}</Text>
      </View>
    </View>
  );
}

/** One build: heading, selection, progress or result, and the log tail. */
function BuildCard({ build, receivedAtMs, colors }: {
  build: UnrealBuildState;
  receivedAtMs: number;
  colors: ThemeColors;
}): ReactElement {
  const isBuildLive = isLive(build);
  const nowMs = useNow(isBuildLive);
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

  return (
    <View style={{ gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <Text style={{ color: headingColor(build, colors), fontSize: 15, fontWeight: '600', flexShrink: 1 }}>
          {build.projectName} — {headingOf(build)}
        </Text>
        <Text style={mutedText}>{(isBuildLive ? 'Elapsed' : 'Took')} {elapsed}</Text>
      </View>
      <Text style={mutedText}>
        {[selectionOf(build), (build.engine === '' ? '' : `UE ${build.engine}`)].filter((part) => part !== '').join(' · ')}
      </Text>

      {(build.phase === 'running' || build.phase === 'stalled') && (
        (progress === undefined || percent === undefined) ?
        <Text style={bodyText}>Preparing (UnrealBuildTool has not counted its actions yet)</Text> :
        <View style={{ gap: 4 }}>
          <ProgressBar share={progress.done / progress.total} colors={colors} />
          <Text style={bodyText}>{percent}%  [{progress.done}/{progress.total}]</Text>
          {progress.action !== '' && <Text style={mutedText} numberOfLines={2}>{progress.action}</Text>}
        </View>
      )}

      {build.phase === 'waiting' && (
        <View style={{ gap: 4 }}>
          <Text style={bodyText}>Another build is using the engine: {holder?.purpose || 'unknown'}</Text>
          {holder?.progress !== undefined && holderPercent !== undefined && (
            <View style={{ gap: 4 }}>
              <ProgressBar share={holder.progress.done / holder.progress.total} colors={colors} />
              <Text style={mutedText}>
                Earlier build {holderPercent}%  [{holder.progress.done}/{holder.progress.total}]
              </Text>
            </View>
          )}
          <Text style={mutedText}>Compiling starts when the earlier build finishes.</Text>
        </View>
      )}

      {build.phase === 'failed' && build.errors.length > 0 && (
        <View style={{ gap: 2 }}>
          <Text style={mutedText}>{build.errorCount ?? build.errors.length} error(s) (first {SHOWN_ERROR_LIMIT} shown)</Text>
          {build.errors.slice(0, SHOWN_ERROR_LIMIT).map((line, index) => (
            <Text key={index} selectable style={{ color: colors.statusDanger, fontFamily: 'monospace', fontSize: 11 }}>
              {line}
            </Text>
          ))}
        </View>
      )}

      {build.warningCount !== undefined && (
        <Text style={mutedText}>{build.errorCount ?? 0} error(s) · {build.warningCount} warning(s)</Text>
      )}

      {build.phase !== 'waiting' && <LogTail build={build} colors={colors} />}
    </View>
  );
}

/** Every build of the workspace, live first. */
export function BuildDetail({ store, workspaceId, colors, isCompact }: BuildDetailProps): ReactElement {
  const { builds, receivedAtMs } = useWorkspaceBuilds(store, workspaceId);

  return (
    <View style={[(isCompact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: colors.surface0 }]}>
      <ScrollView contentContainerStyle={{ padding: (isCompact ? 16 : 12), gap: 4 }}>
        {(
          builds.length === 0 ?
          <Text style={{ color: colors.foregroundMuted }}>No UE builds to show.</Text> :
          builds.map((build) => (
            <BuildCard key={build.projectRoot} build={build} receivedAtMs={receivedAtMs} colors={colors} />
          ))
        )}
      </ScrollView>
    </View>
  );
}
