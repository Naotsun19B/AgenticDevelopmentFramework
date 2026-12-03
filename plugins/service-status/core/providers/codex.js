'use strict';

/** Where Codex's service status is read, and which part of the page matters.
 *
 * status.openai.com answers the Statuspage paths, but its summary document
 * carries no incidents and its component statuses have been seen weeks out of
 * date, while the incident list stays current. So the incident list is read on
 * its own. Its incidents name no components, which leaves the incident's name
 * as the only sign of what it touches: Codex itself, and the Responses API and
 * the API in general that the Codex CLI talks to.
 */

/** Words in an incident name that mean it can touch Codex. */
const RELEVANT_NAME_PATTERN = /\bcodex\b|\bresponses\b|\bapi\b/i;

/** Does this component name gate Codex? The incident list carries none; kept for a page that does. */
function isRelevantComponent(name) {
    return /\bcodex\b/i.test(String(name || ''));
}

/** Does an incident that names no components touch Codex? */
function isRelevantIncident(incident) {
    return RELEVANT_NAME_PATTERN.test(String((incident && incident.name) || ''));
}

/** @type {import('./index').StatusProvider} */
const CODEX_PROVIDER = Object.freeze({
    id: 'codex',
    label: 'Codex',
    scopeLabel: 'Codex or the OpenAI API',
    statusPageUrl: 'https://status.openai.com/',
    feed: Object.freeze({ kind: 'statuspage-incidents', url: 'https://status.openai.com/api/v2/incidents.json' }),
    isRelevantComponent,
    isRelevantIncident,
    // Codex has no failure hook to report an overload through.
    hasLocalDetection: false,
});

module.exports = { CODEX_PROVIDER, isRelevantComponent, isRelevantIncident };
