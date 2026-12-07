// The words the session leases screen uses: how a lease stands, who holds it,
// how long it has left, what a key stands for, and how a release ended, each in
// the app's language through the translation function the screen passes in.

import type { RpcOutput } from '@getpaseo/plugin';

import type { LeaseKeyView, LeaseState, LeaseView, sessionLeasesRelease } from '../../shared/leases-contracts';
import type { Translate } from './translations';

/** How a release by hand ended, as the daemon answered. */
export type ReleaseResult = RpcOutput<typeof sessionLeasesRelease>;

/** How many characters of a key directory name are shown when its path is unknown. */
const SHOWN_KEY_LENGTH = 12;

/** The message of each lease state's label. */
const STATE_KEYS = {
  'held': 'state.held',
  'expired': 'state.expired',
  'holder-gone': 'state.holderGone',
} as const satisfies Readonly<Record<LeaseState, string>>;

/** The label of a lease state. */
export function stateLabelOf(state: LeaseState, t: Translate): string {
  return t(STATE_KEYS[state]);
}

/** A number of seconds as `45s`, `9m 58s` or `2h 05m`, in the app's language. */
export function formatDuration(totalSeconds: number, t: Translate): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) {
    return t('duration.seconds', { seconds });
  }

  if (seconds < 60 * 60) {
    return t('duration.minutesSeconds', {
      minutes: Math.floor(seconds / 60),
      seconds: String(seconds % 60).padStart(2, '0'),
    });
  }

  const minutes = Math.floor(seconds / 60);
  return t('duration.hoursMinutes', {
    hours: Math.floor(minutes / 60),
    minutes: String(minutes % 60).padStart(2, '0'),
  });
}

/** How long a lease has left, or how long ago it expired, as of the reading. */
export function remainingTextOf(lease: LeaseView, t: Translate): string {
  if (lease.remainingSeconds === null) {
    return t('lease.expiryUnreadable');
  }

  return (
    lease.remainingSeconds <= 0 ?
    t('lease.expiredAgo', { duration: formatDuration(-lease.remainingSeconds, t) }) :
    t('lease.timeLeft', { duration: formatDuration(lease.remainingSeconds, t) })
  );
}

/** The holder as a person reads it: the name it can be messaged by, then its identity. */
export function holderTextOf(lease: LeaseView, t: Translate): string {
  if (lease.holder === '') {
    return t('lease.unknownHolder');
  }

  return (lease.holderName === null ? lease.holder : `${lease.holderName} · ${lease.holder}`);
}

/** What the process a lease names is doing; '' when it names none. */
export function processTextOf(lease: LeaseView, t: Translate): string {
  if (lease.pid === null) {
    return '';
  }

  return (
    lease.isPidAlive === false ?
    t('lease.processEnded', { pid: lease.pid }) :
    t('lease.processRunning', { pid: lease.pid })
  );
}

/** The heading of a repository or shared resource. */
export function keyTitleOf(keyView: LeaseKeyView, t: Translate): string {
  if (keyView.path !== null) {
    return keyView.path;
  }

  const shortKey = keyView.key.slice(0, SHOWN_KEY_LENGTH);
  return (
    keyView.kind === 'shared' ?
    t('keySection.unknownSharedResource', { shortKey }) :
    t('keySection.unknownRepository', { shortKey })
  );
}

/** The label of what a key stands for. */
export function keyKindLabelOf(keyView: LeaseKeyView, t: Translate): string {
  return (keyView.kind === 'shared' ? t('keySection.sharedResource') : t('keySection.repository'));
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
export function liveHolderWarningOf(lease: LeaseView, t: Translate): string {
  if (!lease.isHolderLive) {
    return '';
  }

  return (
    lease.pid === null ?
    t('confirm.liveHolderNoProcess', { resource: lease.resource }) :
    t('confirm.liveHolderWithProcess', { resource: lease.resource, pid: lease.pid })
  );
}

/** What a finished release means, for the line shown after it. */
export function releaseMessageOf(lease: LeaseView, keyTitle: string, result: ReleaseResult, t: Translate): string {
  const leaseName = { resource: lease.resource, keyTitle };
  switch (result.outcome) {
    case 'released':
      return (
        result.wasHolderLive === true ?
        t('result.releasedLiveHolder', leaseName) :
        t('result.released', leaseName)
      );
    case 'absent':
      return t('result.absent', leaseName);
    case 'changed':
      return (
        result.currentHolder === null ?
        t('result.changed', leaseName) :
        t('result.changedNowHeld', { ...leaseName, currentHolder: result.currentHolder })
      );
    case 'busy':
      return t('result.busy', leaseName);
    default:
      return (
        result.error === '' ?
        t('result.failed', leaseName) :
        t('result.failedWithError', { ...leaseName, error: result.error })
      );
  }
}
