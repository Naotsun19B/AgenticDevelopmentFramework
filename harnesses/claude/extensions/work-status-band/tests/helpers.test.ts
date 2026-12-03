// The band's pure half: usage readings, the shared cache's claim protocol and
// the line the band draws. Reading the build files is tested where it is defined,
// in the pack the band takes it from.

import { describe, expect, test } from 'claude-code/testing';

import { bandSegments, bandText } from '../hooks/helpers/band';
import { parseBuildResult, viewBuild } from '../hooks/vendored-modules/unreal-toolbox/build-status';
import {
  parseStatuslineCache,
  parseUsageResponse,
  readingOf,
  shouldFetch,
  usageColor,
  withClaim,
  withFetchResult,
} from '../hooks/helpers/usage';

const STARTED = '2026-10-02T10:00:00+09:00';
const STARTED_MS = Date.parse(STARTED);

const running = parseBuildResult(JSON.stringify({ schema: 1, state: 'running', started_at: STARTED }));

describe('usage', () => {
  test('the endpoint response becomes 5h and 7d windows', () => {
    const windows = parseUsageResponse(JSON.stringify({
      five_hour: { utilization: 44, resets_at: '2026-10-02T08:30:00Z' },
      seven_day: { utilization: 71, resets_at: 1_791_000_000 },
    }));
    expect(windows?.map((window) => window.label)).toEqual(['5h', '7d']);
    expect(windows?.[0]?.resetsAt).toBe(Date.parse('2026-10-02T08:30:00Z') / 1000);
    expect(parseUsageResponse('{}')).toBe(undefined);
  });

  test('the statusline cache is the fallback and always reads as stale', () => {
    const fallback = parseStatuslineCache(JSON.stringify({ five_hour: { used_percentage: 31, resets_at: 1 } }));
    expect(readingOf('', {}, fallback, 0)).toEqual({ prefix: '', windows: fallback, isStale: true });
    expect(readingOf('', {}, [], 0)).toBe(undefined);
  });

  test('a cache older than half an hour is stale', () => {
    const cache = { windows: [{ label: '5h', percent: 10 }], fetchedAt: 0 };
    expect(readingOf('', cache, [], 29 * 60_000)?.isStale).toBe(false);
    expect(readingOf('', cache, [], 31 * 60_000)?.isStale).toBe(true);
  });

  test('the claim protocol keeps fetchers apart', () => {
    expect(shouldFetch({}, 1_000_000, 180_000)).toBe(true);
    expect(shouldFetch({ fetchedAt: 900_000 }, 1_000_000, 180_000)).toBe(false);
    expect(shouldFetch({ claimedAt: 970_000 }, 1_000_000, 180_000)).toBe(false);
    expect(shouldFetch({ claimedAt: 900_000 }, 1_000_000, 180_000)).toBe(true);
    expect(shouldFetch({ blockedUntil: 1_000_001 }, 1_000_000, 180_000)).toBe(false);
  });

  test('a fetch result clears the claim and sets the data or the back-off', () => {
    const claimed = withClaim({ plan: 'max', blockedUntil: 5, error: 'old' }, 100);
    expect(withFetchResult(claimed, 200, { windows: [] })).toEqual({ plan: 'max', windows: [], fetchedAt: 200 });
    expect(withFetchResult(claimed, 200, { error: 'rate limited', retryAfterSeconds: 281 })).toEqual({
      plan: 'max',
      blockedUntil: 281_200,
      error: 'rate limited',
    });
    expect(withFetchResult(claimed, 200, { error: 'HTTP 500' }).blockedUntil).toBe(300_200);
  });

  test('colours follow the statusline formula', () => {
    expect(usageColor(0)).toBe('#00c850');
    expect(usageColor(44)).toBe('#e0c850');
    expect(usageColor(75)).toBe('#ff643c');
    expect(usageColor(100)).toBe('#ff003c');
  });
});

describe('the band', () => {
  test('lays out the build, then each reading', () => {
    const view = viewBuild(running!, undefined, STARTED_MS + 5_000, 120_000);
    const windows = [{ label: '5h', percent: 44 }, { label: '7d', percent: 71 }];
    const claude = { prefix: '', windows, isStale: false };
    const codex = { prefix: 'cx', windows: [{ label: '5h', percent: 12 }], isStale: true };
    expect(bandText(bandSegments(view, [claude, codex]))).toBe(
      'UE building · 0m05s │ 5h ● 44%  7d ● 71% │ cx 5h ● 12% (stale)',
    );
  });

  test('is empty with nothing to show', () => {
    expect(bandSegments(undefined, [undefined, undefined])).toEqual([]);
  });
});
