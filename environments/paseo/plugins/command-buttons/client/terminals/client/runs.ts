// The terminal each command block started, kept outside React so that a block keeps its
// terminal when the timeline unmounts and remounts the row.

import { useSyncExternalStore } from 'react';

export interface BlockRun {
  readonly terminalId: string;
  readonly shellLabel: string;
}

const runs = new Map<string, BlockRun>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setRun(key: string, run: BlockRun | null): void {
  if (run === null) {
    runs.delete(key);
  } else {
    runs.set(key, run);
  }
  notify();
}

export function useRun(key: string): BlockRun | null {
  return useSyncExternalStore(
    subscribe,
    () => runs.get(key) ?? null,
    () => runs.get(key) ?? null,
  );
}

export function clearRuns(): void {
  runs.clear();
  notify();
}
