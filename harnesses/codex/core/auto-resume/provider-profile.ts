// What the auto-resume pack knows about Codex: the name a development
// environment gives its agents. It has the shape of the pack's
// `ProviderProfile` (`plugins/auto-resume/core/provider-profile.ts`).
//
// Codex has no hook that reports a failed turn, so the profile names no
// failure words: a turn stopped by a used-up quota is told by the usage alone.
//
// Keep this file free of imports: it is copied beside the pack's core into
// whichever part runs the resume, at a path of its own.

/** Codex as the auto-resume pack sees it. */
export const PROVIDER_PROFILE = {
  // The provider's name in the development environment.
  providerIds: ['codex'],
  failure: {
    transient: [],
    usageLimitErrors: [],
  },
};
