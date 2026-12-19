/** Resolve the native session ID used in hook report and status filenames. */
export function nativeSessionId(provider: string, persistenceId: string | undefined): string | undefined {
  let sessionId: unknown = persistenceId;
  const isCustom = provider === 'antigravity-custom';
  if ((provider === 'antigravity' || isCustom) && persistenceId?.startsWith('plugin:')) {
    try {
      const persistence = JSON.parse(persistenceId.slice('plugin:'.length)) as {
        version?: unknown;
        data?: { sessionId?: unknown; previous?: unknown };
      } | null;
      const hasHistory = isCustom && persistence?.version === 2 && Array.isArray(persistence.data?.previous);
      sessionId = (persistence?.version === 1 || hasHistory ? persistence?.data?.sessionId : undefined);
    } catch {
      return undefined;
    }
  }

  return (typeof sessionId === 'string' && /^[A-Za-z0-9-]+$/.test(sessionId) ? sessionId : undefined);
}
