/** Upstream Antigravity error codes published by the ADF Stop hook. */
export const PROVIDER_PROFILE = {
  providerIds: ['antigravity'],
  failure: {
    transient: [
      { label: 'server_error', errors: ['UNAVAILABLE'] },
      { label: 'connection', errors: ['ECONNRESET', 'ECONNREFUSED'] },
    ],
    usageLimitErrors: ['RESOURCE_EXHAUSTED'],
  },
};
