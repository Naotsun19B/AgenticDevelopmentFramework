'use strict';

/** Where GitHub Copilot's service status is read, and which part of the page matters.
 *
 * www.githubstatus.com is an Atlassian Statuspage, so the summary document
 * carries components, incidents and maintenances in one read. The page covers
 * the whole of GitHub, and an outage confined to Actions or Pages does not stop
 * the Copilot CLI, so only the Copilot components count: "Copilot" itself and
 * "Copilot AI Model Providers", under which an incident with one model is filed.
 * Some incidents name no components, so their name decides.
 */

/** Words in an incident name that mean it can touch Copilot. */
const RELEVANT_NAME_PATTERN = /\bcopilot\b/i;

/** Does this component name gate the Copilot CLI? "Copilot" and every component named after it. */
function isRelevantComponent(name) {
    const value = String(name || '').toLowerCase().trim();
    return value === 'copilot' || value.startsWith('copilot ');
}

/** Does an incident that names no components touch Copilot? */
function isRelevantIncident(incident) {
    return RELEVANT_NAME_PATTERN.test(String((incident && incident.name) || ''));
}

/** @type {import('./index').StatusProvider} */
const COPILOT_PROVIDER = Object.freeze({
    id: 'copilot',
    label: 'GitHub Copilot',
    scopeLabel: 'GitHub Copilot or its model providers',
    statusPageUrl: 'https://www.githubstatus.com/',
    feed: Object.freeze({ kind: 'statuspage-summary', url: 'https://www.githubstatus.com/api/v2/summary.json' }),
    isRelevantComponent,
    isRelevantIncident,
    // The Copilot CLI has no failure hook to report an overload through.
    hasLocalDetection: false,
});

module.exports = { COPILOT_PROVIDER, isRelevantComponent, isRelevantIncident };
