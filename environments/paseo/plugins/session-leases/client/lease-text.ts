// The words the session leases screen uses: how a lease stands, who holds it,
// how long it has left, what a key stands for, and how a release ended.

import type { RpcOutput } from '@getpaseo/plugin';

import type { LeaseKeyView, LeaseState, LeaseView, sessionLeasesRelease } from '../shared/contracts';

/** How a release by hand ended, as the daemon answered. */
export type ReleaseResult = RpcOutput<typeof sessionLeasesRelease>;

/** How many characters of a key directory name are shown when its path is unknown. */
const SHOWN_KEY_LENGTH = 12;

/** The label of each lease state. */
const STATE_LABELS: Readonly<Record<LeaseState, string>> = {
  'held': 'Held',
  'expired': 'Expired',
  'holder-gone': 'Holder ended',
};

/** The label of a lease state. */
export function stateLabelOf(state: LeaseState): string {
  return STATE_LABELS[state];
}

/** A number of seconds as `45s`, `9m 58s` or `2h 05m`. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) {
    return `${seconds}s`;
  }

  if (seconds < 60 * 60) {
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  }

  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** How long a lease has left, or how long ago it expired, as of the reading. */
export function remainingTextOf(lease: LeaseView): string {
  if (lease.remainingSeconds === null) {
    return 'Expiry unreadable';
  }

  return (
    lease.remainingSeconds <= 0 ?
    `Expired ${formatDuration(-lease.remainingSeconds)} ago` :
    `${formatDuration(lease.remainingSeconds)} left`
  );
}

/** The holder as a person reads it: the name it can be messaged by, then its identity. */
export function holderTextOf(lease: LeaseView): string {
  if (lease.holder === '') {
    return 'unknown holder';
  }

  return (lease.holderName === null ? lease.holder : `${lease.holderName} · ${lease.holder}`);
}

/** What the process a lease names is doing; '' when it names none. */
export function processTextOf(lease: LeaseView): string {
  if (lease.pid === null) {
    return '';
  }

  return `pid ${lease.pid} ${(lease.isPidAlive === false ? 'ended' : 'running')}`;
}

/** The heading of a repository or shared resource. */
export function keyTitleOf(keyView: LeaseKeyView): string {
  if (keyView.path !== null) {
    return keyView.path;
  }

  const shownKey = keyView.key.slice(0, SHOWN_KEY_LENGTH);
  return (
    keyView.kind === 'shared' ?
    `Unknown shared resource (key ${shownKey}…)` :
    `Unknown repository (key ${shownKey}…)`
  );
}

/** The label of what a key stands for. */
export function keyKindLabelOf(keyView: LeaseKeyView): string {
  return (keyView.kind === 'shared' ? 'Shared resource' : 'Repository');
}

/** A clock time `HH:MM:SS` of an ISO timestamp, in the device's time zone; '' when unreadable. */
export function clockTextOf(timestamp: string): string {
  const moment = new Date(timestamp);
  if (Number.isNaN(moment.getTime())) {
    return '';
  }

  const parts = [moment.getHours(), moment.getMinutes(), moment.getSeconds()];
  return parts.map((part) => String(part).padStart(2, '0')).join(':');
}

/**
 * The warning a person reads before releasing a lease whose holder may still be working,
 * or '' when the holder is not live.
 */
export function liveHolderWarningOf(lease: LeaseView): string {
  if (!lease.isHolderLive) {
    return '';
  }

  const evidence = (
    lease.pid === null ?
    'the lease is inside its lifetime (it names no process that could be checked)' :
    `the lease is inside its lifetime and its process (pid ${lease.pid}) is running`
  );
  return (
    `The holder may still be working: ${evidence}. Releasing it lets another session take ` +
    `"${lease.resource}" at once, so builds, test runs or commits of two sessions can collide. ` +
    'Release it only when you know the holder is stuck or no longer needs it.'
  );
}

/** What a finished release means, for the line shown after it. */
export function releaseMessageOf(lease: LeaseView, keyTitle: string, result: ReleaseResult): string {
  const leaseName = `"${lease.resource}" of ${keyTitle}`;
  switch (result.outcome) {
    case 'released':
      return (
        result.wasHolderLive === true ?
        `Released ${leaseName}. Its holder was still live and is not told about it.` :
        `Released ${leaseName}.`
      );
    case 'absent':
      return `Nothing was released: ${leaseName} was already gone.`;
    case 'changed':
      return (
        `Nothing was released: ${leaseName} was given back and taken again while you looked` +
        `${(result.currentHolder === null ? '' : ` (now held by ${result.currentHolder})`)}. ` +
        'Look at the new lease and choose again.'
      );
    case 'busy':
      return `Nothing was released: another process was moving ${leaseName} at that moment. Try again.`;
    default:
      return `Could not release ${leaseName}${(result.error === '' ? '.' : `: ${result.error}`)}`;
  }
}
