import type { Sample } from '../shared/contracts';

/** A relative clock avoids spikes caused by wall clock adjustments. */
export const TICK_MS = 250;

/** Record how late a JS callback actually ran, not an estimate of display frame rate. */
export function measure(start: number) {
  let last = start;
  let peak = -1;
  let peakAtMs: number | null = null;
  const delays: number[] = [];

  return {
    tick(now: number, wall: number): void {
      const delay = Math.max(0, Math.round(now - last - TICK_MS));
      last = now;
      delays.push(delay);
      if (delay > peak) {
        peak = delay;
        peakAtMs = wall;
      }
    },
    elapsed(now: number): number {
      return Math.max(0, Math.round(now - start));
    },
    summary(): Pick<Sample, 'ticks' | 'p95Ms' | 'peakMs' | 'peakAtMs' | 'over100' | 'over500'> {
      const sorted = [...delays].sort((left, right) => left - right);
      return {
        ticks: delays.length,
        p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
        peakMs: (peak < 0 ? null : peak),
        peakAtMs,
        over100: delays.filter((delay) => delay >= 100).length,
        over500: delays.filter((delay) => delay >= 500).length,
      };
    },
  };
}
