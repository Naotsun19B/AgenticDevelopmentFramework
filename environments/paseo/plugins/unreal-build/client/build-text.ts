// How a build is worded and coloured on the badge, the header button and in
// the popover. Pure functions of a build state.

import type { WorkspaceRowBadgeTone } from '@getpaseo/plugin/client/ui';

import { LIVE_PHASES, type UnrealBuildPhase, type UnrealBuildState } from '../shared/contracts';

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

/** The heading of each phase in the popover. */
const PHASE_HEADINGS: Readonly<Record<UnrealBuildPhase, string>> = {
  waiting: 'Waiting for the engine',
  running: 'Building',
  stalled: 'Progress has stalled',
  abandoned: 'Running for too long',
  interrupted: 'Interrupted (the build.py process is gone)',
  succeeded: 'Build succeeded',
  failed: 'Build failed',
  cancelled: 'Build cancelled',
};

/** The Lucide icon for a build. */
export function iconOf(build: UnrealBuildState): string {
  return PHASE_ICONS[build.phase];
}

/** The badge tone for a build. */
export function toneOf(build: UnrealBuildState): WorkspaceRowBadgeTone {
  return PHASE_TONES[build.phase];
}

/** The popover heading for a build. */
export function headingOf(build: UnrealBuildState): string {
  if (build.phase === 'failed' && build.isHookFailure) {
    return 'Post-build hook failed';
  }

  return PHASE_HEADINGS[build.phase];
}

/** Whether the build is still going. */
export function isLive(build: UnrealBuildState): boolean {
  return LIVE_PHASES.includes(build.phase);
}

/** A share of done actions as a whole percent, or undefined before UnrealBuildTool planned any. */
export function percentOf(done: number, total: number): number | undefined {
  return (total > 0 ? Math.floor((done / total) * 100) : undefined);
}

/** The failure words, with the error count when known, such as `Build Failed · 3 errors`. */
function failedLabelOf(errorCount: number | undefined): string {
  if (errorCount === undefined) {
    return 'Build Failed';
  }

  return `Build Failed · ${errorCount} ${(errorCount === 1 ? 'error' : 'errors')}`;
}

/** The short label on the badge and the header button, such as `UE Building 42%` or `UE Build Failed · 3 errors`. */
export function shortLabelOf(build: UnrealBuildState): string {
  switch (build.phase) {
    case 'running': {
      const percent = (build.progress === undefined ? undefined : percentOf(build.progress.done, build.progress.total));
      return (percent === undefined ? 'UE Building' : `UE Building ${percent}%`);
    }
    case 'waiting':
      return 'UE Waiting for Engine';
    case 'stalled':
      return 'UE Build Stalled';
    case 'abandoned':
    case 'interrupted':
      return 'UE Build Interrupted';
    case 'succeeded':
      return 'UE Build Succeeded';
    case 'failed':
      return `UE ${(build.isHookFailure ? 'Post-Build Hook Failed' : failedLabelOf(build.errorCount))}`;
    case 'cancelled':
      return 'UE Build Cancelled';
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
