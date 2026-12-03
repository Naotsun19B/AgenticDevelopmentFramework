'use strict';

/** Where Claude's service status is read, and which part of the page matters.
 *
 * status.claude.com is an Atlassian Statuspage, so the summary document carries
 * components, incidents and maintenances in one read. It also covers claude.ai
 * and Claude Cowork, and an outage confined to those does not stop Claude Code
 * from working, so only two components count.
 */

/** Does this component name gate Claude Code?
 *
 * Exact-match on the two names the page uses today, with a substring allowance
 * for the API entry because it is written as "Claude API (api.anthropic.com)"
 * and the parenthetical has changed before.
 */
function isRelevantComponent(name) {
    const value = String(name || '').toLowerCase().trim();
    return value === 'claude code' || value.includes('claude api');
}

/** @type {import('./index').StatusProvider} */
const CLAUDE_PROVIDER = Object.freeze({
    id: 'claude',
    label: 'Claude',
    scopeLabel: 'Claude Code or Claude API',
    statusPageUrl: 'https://status.claude.com/',
    feed: Object.freeze({ kind: 'statuspage-summary', url: 'https://status.claude.com/api/v2/summary.json' }),
    isRelevantComponent,
    // Every Claude incident names its components, so the components decide.
    isRelevantIncident: null,
    hasLocalDetection: true,
});

module.exports = { CLAUDE_PROVIDER, isRelevantComponent };
