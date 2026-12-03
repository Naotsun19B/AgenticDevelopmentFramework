// What the auto-resume pack knows about Claude Code: the name a development
// environment gives its agents, and which words of the turn-failure hook's
// report mean what. It has the shape of the pack's `ProviderProfile`
// (`plugins/auto-resume/core/provider-profile.ts`).
//
// Keep this file free of imports: it is copied beside the pack's core into
// whichever part runs the resume, at a path of its own.

/** Claude Code as the auto-resume pack sees it. */
export const PROVIDER_PROFILE = {
  // The provider's name in the development environment.
  providerIds: ['claude'],
  failure: {
    // Tried in order; the first rule that matches names the failure.
    transient: [
      { label: 'overloaded', errors: ['overloaded'] },
      // An overload shows in the details or the error line whatever word the hook gives it.
      { label: 'overloaded', details: ['\\b529\\b', 'overload'] },
      { label: 'server_error', errors: ['server_error'] },
      // An `unknown` failure is resumed only when its details name a stalled stream or a dropped connection.
      { label: 'connection', errors: ['unknown'], details: ['stall', 'idle timeout', 'ECONNREFUSED', 'ECONNRESET'] },
    ],
    // The hook's word for a usage limit, which is also its word for a short rate limit (429).
    usageLimitErrors: ['rate_limit'],
  },
};
