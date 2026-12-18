// How a build is worded and coloured on the badge, the header button and in
// the popover. Pure functions of a build state.

import type { WorkspaceRowBadgeTone } from '@getpaseo/plugin/client/ui';

import { LIVE_PHASES, type UnrealBuildPhase, type UnrealBuildState } from '../shared/contracts';
import type { Translate, messages } from './translations';

/** A key of the plugin's messages. */
type MessageKey = Parameters<typeof messages.message>[0];

/**
 * Words one message: `t` from `useTranslation` for text a component draws, or
 * `messages.message` for a label the host keeps and redraws in the app's language.
 */
export type Wording<TText> = <TKey extends MessageKey>(...message: Parameters<typeof messages.message<TKey>>) => TText;

/** The Lucide icon of each phase; all of them ship with the Paseo app. */
const PHASE_ICONS: Readonly<Record<UnrealBuildPhase, string>> = {
  waiting: 'Clock',
  running: 'Hammer',
  stalled: 'TriangleAlert',
  abandoned: 'TriangleAlert',
  interrupted: 'TriangleAlert',
  succeeded: 'CircleCheck',
  failed: 'CircleX',
  cancelled: 'CircleSlash',
};

/** The badge tone of each phase. Waiting behind another build is coordination working, not a warning. */
const PHASE_TONES: Readonly<Record<UnrealBuildPhase, WorkspaceRowBadgeTone>> = {
  waiting: 'muted',
  running: 'info',
  stalled: 'warning',
  abandoned: 'warning',
  interrupted: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'muted',
};

/** The message of each phase's heading in the popover. */
const PHASE_HEADING_KEYS = {
  waiting: 'phase.waiting',
  running: 'phase.running',
  stalled: 'phase.stalled',
  abandoned: 'phase.abandoned',
  interrupted: 'phase.interrupted',
  succeeded: 'phase.succeeded',
  failed: 'phase.failed',
  cancelled: 'phase.cancelled',
} as const satisfies Readonly<Record<UnrealBuildPhase, MessageKey>>;

/** The Lucide icon for a build. */
export function iconOf(build: UnrealBuildState): string {
  if (build.kind === 'test' && build.phase === 'running') {
    return 'FlaskConical';
  }

  return PHASE_ICONS[build.phase];
}

/** The badge tone for a build. */
export function toneOf(build: UnrealBuildState): WorkspaceRowBadgeTone {
  return PHASE_TONES[build.phase];
}

/** The popover heading for a build. */
export function headingOf(build: UnrealBuildState, t: Translate): string {
  if (build.phase === 'failed' && build.isHookFailure) {
    return t('phase.hookFailed');
  }

  return t(PHASE_HEADING_KEYS[build.phase]);
}

/** Whether the build is still going. */
export function isLive(build: UnrealBuildState): boolean {
  return LIVE_PHASES.includes(build.phase);
}

/** A share of done actions as a whole percent, or undefined before UnrealBuildTool planned any. */
export function percentOf(done: number, total: number): number | undefined {
  return (total > 0 ? Math.floor((done / total) * 100) : undefined);
}

/**
 * The short label on the badge and the header button, such as `UE Building 42%`
 * or `UE Build Failed · 3 errors`, worded by `word`.
 */
export function shortLabelOf<TText>(build: UnrealBuildState, word: Wording<TText>): TText {
  if (build.summary === 'Timeout') {
    return word('menu.timeout');
  }

  if (build.kind === 'test') {
    const { done = 0, total = 0 } = build.progress ?? {};
    const progress = (total > 0 ? `${done}/${total}` : (done > 0 ? String(done) : ''));
    const state = (
      build.phase === 'running' ? 'testing' :
      (build.phase === 'waiting' ? 'preparing' :
        (build.phase === 'stalled' || build.phase === 'abandoned' ? 'interrupted' : build.phase))
    );
    return word(`menu.${state}`, { progress });
  }

  switch (build.phase) {
    case 'running': {
      const percent = (build.progress === undefined ? undefined : percentOf(build.progress.done, build.progress.total));
      return (percent === undefined ? word('shortLabel.building') : word('shortLabel.buildingPercent', { percent }));
    }
    case 'waiting':
      return word('shortLabel.waiting');
    case 'stalled':
      return word('shortLabel.stalled');
    case 'abandoned':
    case 'interrupted':
      return word('shortLabel.interrupted');
    case 'succeeded':
      return word('shortLabel.succeeded');
    case 'failed':
      if (build.isHookFailure) {
        return word('shortLabel.hookFailed');
      }

      return (
        build.errorCount === undefined ?
        word('shortLabel.failed') :
        word('shortLabel.failedWithErrors', { count: build.errorCount })
      );
    case 'cancelled':
      return word('shortLabel.cancelled');
  }
}

/** The elapsed time of a build now: counted on from the list's arrival while live, fixed once ended. */
export function elapsedNowMs(build: UnrealBuildState, receivedAtMs: number, nowMs: number): number {
  return (isLive(build) ? build.elapsedMs + Math.max(0, nowMs - receivedAtMs) : build.elapsedMs);
}

/** Formats a duration as `4:12`, or `1:03:12` past an hour. */
export function formatClock(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const twoDigits = (value: number): string => String(value).padStart(2, '0');

  return (hours > 0 ? `${hours}:${twoDigits(minutes)}:${twoDigits(seconds)}` : `${minutes}:${twoDigits(seconds)}`);
}

/** The target, platform and configuration on one line, such as `MyGameEditor · Win64 · Development`. */
export function selectionOf(build: UnrealBuildState): string {
  return [build.target, build.platform, build.configuration].filter((part) => part !== '').join(' · ');
}
