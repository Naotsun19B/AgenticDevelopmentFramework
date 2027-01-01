import { measure, TICK_MS } from './timing';
import type { Sample } from '../shared/contracts';

const WINDOW_MS = 15000;
const MAX_PENDING = 120;

type Reply = {
  // Time at the daemon, before reading its log or writing this batch.
  receivedMs: number;

  // Running agents across the daemon.
  running: number | null;

  // Peak daemon event-loop delay in its latest reporting period.
  loopMs: number | null;
};

/** One recorder per connection. It does not need a mounted screen. */
export function createRecorder(send: (samples: Sample[], sentMs: number) => Promise<Reply>) {
  let isActive = false;
  let isPaused = false;
  let isDisposed = false;
  let isSending = false;
  let failures = 0;
  let dropped = 0;
  let sequence = 0;
  let currentGeneration = 0;
  let previousRpcMs: number | null = null;
  let previousRpcAtMs: number | null = null;
  let reply: Reply | undefined;
  let window = measure(performance.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  const pending: Sample[] = [];
  const history: Sample[] = [];
  const listeners = new Set<() => void>();
  const notify = (): void => listeners.forEach((listener) => listener());

  async function flush(): Promise<void> {
    if (isSending || isDisposed || !pending.length) {
      return;
    }

    isSending = true;
    const batch = pending.slice();
    const generation = currentGeneration;
    const sentMs = Date.now();
    const started = performance.now();
    try {
      const result = await send(batch, sentMs);
      reply = result;
      // A backgrounded client can process the reply long after the RPC actually completed.
      if (generation === currentGeneration && isActive && !isPaused) {
        previousRpcMs = Math.round(performance.now() - started);
        previousRpcAtMs = sentMs;
      }
      while (pending.length && pending[0].sequence <= batch[batch.length - 1].sequence) {
        pending.shift();
      }
    } catch {
      // Retry on the next window only. Never multiply requests during a stall.
      failures++;
    } finally {
      isSending = false;
      notify();
    }
  }

  function record(reason: Sample['reason']): void {
    const now = performance.now();
    if (pending.length === MAX_PENDING) {
      pending.shift();
      dropped++;
    }

    const sample: Sample = {
      sequence: ++sequence,
      endMs: Date.now(),
      elapsedMs: window.elapsed(now),
      reason,
      ...window.summary(),
      previousRpcMs,
      previousRpcAtMs,
      errors: failures,
      dropped,
    };
    window = measure(now);
    pending.push(sample);
    history.unshift(sample);
    history.length = Math.min(history.length, 40);
    void flush();
    notify();
  }

  function begin(reason: 'start' | 'resume'): void {
    window = measure(performance.now());
    record(reason);
    timer = setInterval(() => {
      const now = performance.now();
      window.tick(now, Date.now());
      if (window.elapsed(now) >= WINDOW_MS) {
        record('interval');
      }
    }, TICK_MS);
  }

  function stopTimer(): void {
    clearInterval(timer);
    timer = undefined;
    currentGeneration++;
  }

  return {
    foreground(active: boolean): void {
      if (isDisposed || isActive === active) {
        return;
      }

      isActive = active;
      if (isPaused) {
        return;
      }

      if (active) {
        begin((sequence ? 'resume' : 'start'));
      } else {
        stopTimer();
        record('background');
      }
    },
    toggle(): void {
      isPaused = !isPaused;
      if (isPaused) {
        stopTimer();
        record('pause');
      } else if (isActive) {
        begin('resume');
      }
      notify();
    },
    mark(): void {
      if (isActive && !isPaused) {
        record('mark');
      }
    },
    snapshot() {
      return { isPaused, isSending, failures, dropped, previousRpcMs, reply, pending: pending.length, history };
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      isDisposed = true;
      stopTimer();
      listeners.clear();
    },
  };
}
