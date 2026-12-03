// What the resume knows about one provider of agents: the names the
// development environment gives it, and which words of a harness's failure
// report mean what. The knowledge of a given provider lives with its harness,
// not here; this module holds only the shape and the lookup. Pure shapes only.

/**
 * One kind of failure a later request is likely to get past.
 *
 * A rule matches a report when both of its conditions hold. A condition that
 * is left out holds for every report.
 */
export interface TransientFailureRule {
  /** The short name the failure is shown, logged and resumed under, such as `overloaded`. */
  label: string;

  /** The harness's words for the failure, compared exactly. Left out: any word. */
  errors?: readonly string[];

  /**
   * Regular expressions, as texts matched without regard to case, of which one
   * must match the report's details and error line. Left out: any details.
   */
  details?: readonly string[];
}

/** How a provider's failure reports are read. */
export interface FailureWords {
  /** The failures resumed after the configured waits, tried in order; the first that matches names the failure. */
  transient: readonly TransientFailureRule[];

  /**
   * The harness's words for a usage limit. The same word may also stand for a
   * short rate limit, so the usage the provider reports tells the two apart.
   */
  usageLimitErrors: readonly string[];
}

/** What the resume knows about one provider. */
export interface ProviderProfile {
  /** The names the development environment gives the provider's agents. */
  providerIds: readonly string[];

  /** How the provider's failure reports are read. */
  failure: FailureWords;
}

/** The words of a provider with no profile: no report names a failure, so only its usage can show a limit. */
export const NO_FAILURE_WORDS: FailureWords = {
  transient: [],
  usageLimitErrors: [],
};

/** Returns the profile that names the provider, or undefined when none does. */
export function profileOf(
  profiles: readonly ProviderProfile[],
  providerId: string | undefined,
): ProviderProfile | undefined {
  if (providerId === undefined) {
    return undefined;
  }

  return profiles.find((profile) => profile.providerIds.includes(providerId));
}

/** Returns how the provider's failure reports are read, or no words when no profile names it. */
export function failureWordsOf(profiles: readonly ProviderProfile[], providerId: string | undefined): FailureWords {
  return profileOf(profiles, providerId)?.failure ?? NO_FAILURE_WORDS;
}
