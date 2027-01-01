/** One outstanding request per client. Reconnects cannot create duplicate timers. */
export function scheduleOverview(refresh: () => Promise<void>, interval: number) {
  let timer: ReturnType<typeof setTimeout>;
  let isActive = false;
  let isBusy = false;
  let isFirst = true;

  async function run(): Promise<void> {
    if (!isActive || isBusy) {
      return;
    }

    isBusy = true;
    try {
      await refresh();
    } finally {
      isBusy = false;
      if (isActive) {
        // Pick up the first background results promptly without waiting on slow repositories.
        timer = setTimeout(() => void run(), (isFirst ? 4000 : interval));
        isFirst = false;
      }
    }
  }

  return (active: boolean, delay = 0): void => {
    if (active === isActive) {
      return;
    }

    isActive = active;
    clearTimeout(timer);
    if (active && !isBusy) {
      timer = setTimeout(() => void run(), delay);
    }
  };
}
