'use strict';

/** Where Gemini's service status is read, and which part of the page matters.
 *
 * status.cloud.google.com publishes Google Cloud Service Health incidents as a
 * JSON array carrying each incident's affected_products. The page covers all of
 * Google Cloud, and an outage confined to BigQuery or Compute Engine does not
 * stop Gemini models or Antigravity from working, so only Gemini model API and
 * Antigravity products count.
 */

/** Words in a componentless incident's title that mean it can touch Gemini or Antigravity. */
const RELEVANT_NAME_PATTERN = /\bgemini\b|\bantigravity\b/i;

/** Does this Google Cloud product name gate Gemini models or Antigravity?
 *
 * Matches the current and historical names Google Cloud Service Health uses for
 * the Gemini model API ("Gemini on Agent Platform", formerly "Vertex Gemini
 * API"), Antigravity ("Google Antigravity for enterprises"), and Gemini Code
 * Assist, while leaving unrelated product-specific integrations such as
 * "Gemini in BigQuery" or "Gemini Live Translate" as unrelated incidents.
 */
function isRelevantComponent(name) {
    const value = String(name || '').toLowerCase().trim();
    return value === 'gemini'
        || value.includes('antigravity')
        || value.includes('gemini api')
        || value.includes('gemini on agent platform')
        || value.includes('gemini code assist');
}

/** Does an incident that names no products touch Gemini or Antigravity? */
function isRelevantIncident(incident) {
    return RELEVANT_NAME_PATTERN.test(String((incident && incident.name) || ''));
}

/** @type {import('./index').StatusProvider} */
const GEMINI_PROVIDER = Object.freeze({
    id: 'gemini',
    label: 'Gemini',
    scopeLabel: 'Gemini API or Antigravity',
    statusPageUrl: 'https://status.cloud.google.com/',
    feed: Object.freeze({ kind: 'google-cloud-incidents', url: 'https://status.cloud.google.com/incidents.json' }),
    isRelevantComponent,
    isRelevantIncident,
    // Antigravity / Gemini has no failure hook to report an overload through.
    hasLocalDetection: false,
});

module.exports = { GEMINI_PROVIDER, isRelevantComponent, isRelevantIncident };
