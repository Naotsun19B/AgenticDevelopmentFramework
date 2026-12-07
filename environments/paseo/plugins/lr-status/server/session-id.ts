/** Resolve the provider's session ID used in LR status filenames. */
export function lrSessionId(provider: string, persistenceId: string | undefined): string | undefined {
  let sessionId: unknown = persistenceId;
  if (provider === 'antigravity' && persistenceId?.startsWith('plugin:')) {
    try {
      const persistence = JSON.parse(persistenceId.slice('plugin:'.length)) as {
        version?: unknown;
        data?: { sessionId?: unknown };
      } | null;
      sessionId = (persistence?.version === 1 ? persistence.data?.sessionId : undefined);
    } catch {
      return undefined;
    }
  }

  return (typeof sessionId === 'string' && /^[A-Za-z0-9-]+$/.test(sessionId) ? sessionId : undefined);
}
