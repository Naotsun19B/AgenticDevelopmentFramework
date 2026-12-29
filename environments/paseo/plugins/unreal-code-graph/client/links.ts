export { parseLink, replyLinks } from './vendored-modules/graph-citations/links';

/** Restrict a pending handoff to the single tab returned by workspaceLayout.open. */
export function linkInbox(): {
  deliver(scope: string, links: string[], open: (token: number) => string): void;
  take(scope: string, tab: string, token: number): string[] | undefined;
} {
  let serial = 0;
  const pending = new Map<string, { token: number; links: string[]; expires: number; timer: ReturnType<typeof setTimeout> }>();
  return {
    deliver(scope: string, links: string[], open: (token: number) => string) {
      const token = ++serial;
      const tab = open(token);
      const key = JSON.stringify([scope, tab]);
      clearTimeout(pending.get(key)?.timer);
      const timer = setTimeout(() => {
        if (pending.get(key)?.token === token) {
          pending.delete(key);
        }
      }, 60000);
      pending.set(key, { token, links, expires: Date.now() + 60000, timer });
    },
    take(scope: string, tab: string, token: number) {
      const key = JSON.stringify([scope, tab]);
      const entry = pending.get(key);
      if (entry?.token !== token) {
        return undefined;
      }
      pending.delete(key);
      clearTimeout(entry.timer);
      return (Date.now() <= entry.expires ? entry.links : undefined);
    },
  };
}
