'use strict';

/** The hook payloads this extension accepts, and the rule that decides whether
 * a failed turn is evidence of an Anthropic-side problem.
 *
 * The rule matters more than it looks. Claude Code reports every kind of failed
 * turn through the same event, and most of those kinds say nothing about the
 * service: a rate limit is the account's own budget, an auth failure is a
 * credential, an invalid request is us. Treating any of them as an outage would
 * make the warning meaningless within a day of use.
 */

/** Failure kinds that are never evidence of a service problem (spec 20.3).
 *
 * `unknown` is deliberately absent: it is ignored on its own, but a payload
 * whose text names a 529 is still believed, because the error type being
 * unrecognised does not make the status code less real.
 */
const IGNORED_ERROR_TYPES = new Set([
    'rate_limit',
    'authentication_failed',
    'oauth_org_not_allowed',
    'billing_error',
    'invalid_request',
    'model_not_found',
    'max_output_tokens',
]);

/** The one error type that is believed on sight. */
const OVERLOADED_ERROR_TYPE = 'overloaded';

/** Error type that only counts once it repeats (spec 20.2). */
const GENERIC_SERVER_ERROR_TYPE = 'server_error';

/** A 529, or the word Anthropic uses for it, appearing in the payload text. */
const OVERLOAD_TEXT = /(^|[^0-9])529([^0-9]|$)|overload/i;

/** Two of these inside this window promote to Suspected Issue. */
const GENERIC_WINDOW_MS = 120 * 1000;
const GENERIC_THRESHOLD = 2;

/** How much of the assistant's last message the tooltip is allowed to quote. */
const MESSAGE_EXCERPT_LIMIT = 500;

/**
 * @typedef {object} ClaudeHookPayload
 * @property {string} session_id
 * @property {string} hook_event_name 'StopFailure' | 'Stop' | 'SessionEnd'
 * @property {string} [error] StopFailure only: the error type
 * @property {string} [error_details] StopFailure only
 * @property {string} [last_assistant_message] present on Stop; optional elsewhere
 *
 * @typedef {object} LocalSessionHealth
 * @property {string} sessionId
 * @property {number} firstFailureAt
 * @property {number} lastFailureAt
 * @property {number} [lastSuccessAt]
 * @property {string} errorType
 * @property {string} [errorDetails]
 * @property {string} [lastAssistantMessage] already truncated
 */

/** Cut a payload string down to what the tooltip may show. */
function excerpt(value) {
    if (typeof value !== 'string' || !value) {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length <= MESSAGE_EXCERPT_LIMIT) {
        return trimmed;
    }
    return trimmed.slice(0, MESSAGE_EXCERPT_LIMIT) + '...';
}

/** What a StopFailure payload is worth as evidence.
 *
 * @param {ClaudeHookPayload} payload
 * @returns {'immediate'|'generic'|'ignored'} 'immediate' warns on its own,
 *   'generic' only counts towards the repeat threshold, 'ignored' is dropped.
 */
function classifyFailure(payload) {
    const errorType = typeof payload.error === 'string' ? payload.error : 'unknown';
    if (IGNORED_ERROR_TYPES.has(errorType)) {
        return 'ignored';
    }
    if (errorType === OVERLOADED_ERROR_TYPE) {
        return 'immediate';
    }

    // StopFailure does not carry last_assistant_message today, but it is cheap
    // to read if it ever does, and error_details is where the status code shows
    // up in practice.
    const text = [payload.error_details, payload.last_assistant_message]
        .filter((value) => typeof value === 'string')
        .join(' ');
    if (OVERLOAD_TEXT.test(text)) {
        return 'immediate';
    }

    if (errorType === GENERIC_SERVER_ERROR_TYPE) {
        return 'generic';
    }
    return 'ignored';
}

module.exports = {
    IGNORED_ERROR_TYPES,
    OVERLOADED_ERROR_TYPE,
    GENERIC_SERVER_ERROR_TYPE,
    OVERLOAD_TEXT,
    GENERIC_WINDOW_MS,
    GENERIC_THRESHOLD,
    MESSAGE_EXCERPT_LIMIT,
    classifyFailure,
    excerpt,
};
