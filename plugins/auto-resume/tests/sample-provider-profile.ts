// A provider profile the tests read failure reports with. Its words are those
// of a harness whose turn-failure hook names failures `overloaded`,
// `server_error`, `unknown` and `rate_limit`, so the tests pin the
// classification the resume always made for such a harness.

import type { ProviderProfile } from '../core/provider-profile.ts';

/** The name the tests' host gives the sample provider. */
export const SAMPLE_PROVIDER_ID = 'sample-provider';

/** The sample provider's profile. */
export const SAMPLE_PROFILE: ProviderProfile = {
  providerIds: [SAMPLE_PROVIDER_ID],
  failure: {
    transient: [
      { label: 'overloaded', errors: ['overloaded'] },
      { label: 'overloaded', details: ['\\b529\\b', 'overload'] },
      { label: 'server_error', errors: ['server_error'] },
      { label: 'connection', errors: ['unknown'], details: ['stall', 'idle timeout', 'ECONNREFUSED', 'ECONNRESET'] },
    ],
    usageLimitErrors: ['rate_limit'],
  },
};
