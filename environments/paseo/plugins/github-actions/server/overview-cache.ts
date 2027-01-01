/** Share discovery between clients, including a slow in-flight scan. Failures are retryable. */
export function discovery<TValue>(): (scan: () => Promise<TValue>) => Promise<TValue> {
  let pending: Promise<TValue> | undefined;
  let expires = 0;
  return (scan) => {
    if (!pending || Date.now() >= expires) {
      expires = Infinity;
      pending = scan().then((result) => {
        expires = Date.now() + 10000;
        return result;
      }, (error) => {
        pending = undefined;
        throw error;
      });
    }
    return pending;
  };
}

/** Limit concurrent git and gh processes, including work queued by other clients. */
export function limitConcurrency(maximum: number) {
  const waiting: (() => void)[] = [];
  let active = 0;
  return async <TValue>(work: () => Promise<TValue>): Promise<TValue> => {
    if (active >= maximum) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }

    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active--;
      }
    }
  };
}

/** Serve the last complete result while refreshing each repository independently. */
export function repositoryCache<TValue>(read: (repository: string) => Promise<TValue>, ttl: (value: TValue) => number) {
  const schedule = limitConcurrency(3);
  const entries = new Map<string, { value?: TValue; expires: number }>();

  return {
    lookup(repository: string): TValue | undefined {
      const entry = entries.get(repository) ?? { expires: 0 };
      if (entry.expires <= Date.now()) {
        entries.set(repository, entry);
        entry.expires = Infinity;
        void schedule(async () => {
          if (entries.get(repository) !== entry) {
            return;
          }

          try {
            const value = await read(repository);
            entry.value = value;
            entry.expires = Date.now() + ttl(value);
          } catch (error) {
            entry.expires = Date.now() + 10000;
            console.warn('GitHub Actions refresh failed', error);
          }
        });
      }
      return entry.value;
    },
    invalidate(repository: string): void {
      const entry = entries.get(repository);
      if (entry) {
        // Detach any old in-flight result but keep the menu usable during a dispatch.
        entries.set(repository, { value: entry.value, expires: 0 });
      }
    },
    retain(repositories: ReadonlySet<string>): void {
      for (const repository of entries.keys()) {
        if (!repositories.has(repository)) {
          entries.delete(repository);
        }
      }
    },
  };
}
