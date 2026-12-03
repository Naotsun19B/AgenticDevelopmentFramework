'use strict';

/** Shapes and vocabulary of the Statuspage summary document.
 *
 * Only the fields this extension actually reads are described. Statuspage is
 * free to add fields and to invent new enum values, so every consumer treats an
 * unrecognised value as "no worse than operational" rather than as an error -
 * an unknown component status must never be the thing that turns the status bar
 * red.
 */

const SUMMARY_URL = 'https://status.claude.com/api/v2/summary.json';
const STATUS_PAGE_URL = 'https://status.claude.com/';

/** Component status -> how bad it is. Anything not listed ranks as operational. */
const COMPONENT_SEVERITY = {
    operational: 0,
    under_maintenance: 1,
    degraded_performance: 2,
    partial_outage: 3,
    major_outage: 4,
};

/** Component status -> the display state it produces. */
const COMPONENT_DISPLAY_STATE = {
    operational: 'operational',
    under_maintenance: 'maintenance',
    degraded_performance: 'degraded_performance',
    partial_outage: 'partial_outage',
    major_outage: 'major_outage',
};

/** Incident impact -> tie-breaker rank when two incidents are equally severe. */
const IMPACT_PRIORITY = {
    none: 0,
    minor: 1,
    major: 2,
    critical: 3,
};

/** An incident in one of these states is over and is ignored. */
const CLOSED_INCIDENT_STATUSES = new Set(['resolved', 'postmortem', 'completed']);

/**
 * @typedef {object} StatusComponent
 * @property {string} id
 * @property {string} name
 * @property {string} status raw Statuspage value; may be unknown to us
 *
 * @typedef {object} StatusIncidentUpdate
 * @property {string} id
 * @property {string} status
 * @property {string} body
 * @property {number|null} at resolved from display_at, falling back to created_at
 *
 * @typedef {object} StatusIncident
 * @property {string} id
 * @property {string} name
 * @property {string} status
 * @property {string} impact
 * @property {number|null} startedAt resolved from started_at, falling back to created_at
 * @property {number|null} resolvedAt
 * @property {StatusComponent[]} components
 * @property {StatusIncidentUpdate[]} updates newest first
 *
 * @typedef {object} StatusMaintenance
 * @property {string} id
 * @property {string} name
 * @property {string} status
 * @property {number|null} startedAt
 * @property {StatusComponent[]} components
 *
 * @typedef {object} StatusSummary
 * @property {StatusComponent[]} components
 * @property {StatusIncident[]} incidents
 * @property {StatusMaintenance[]} maintenances
 * @property {{indicator: string, description: string}} status
 */

module.exports = {
    SUMMARY_URL,
    STATUS_PAGE_URL,
    COMPONENT_SEVERITY,
    COMPONENT_DISPLAY_STATE,
    IMPACT_PRIORITY,
    CLOSED_INCIDENT_STATUSES,
};
