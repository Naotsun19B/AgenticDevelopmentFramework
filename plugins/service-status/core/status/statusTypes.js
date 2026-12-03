'use strict';

/** Shapes and vocabulary of the Statuspage documents.
 *
 * Only the fields this extension actually reads are described. Statuspage is
 * free to add fields and to invent new enum values, so every consumer treats an
 * unrecognised value as "no worse than operational" rather than as an error -
 * an unknown component status must never be the thing that turns the status bar
 * red. Where each provider's documents live is in providers/.
 */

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

/** Incident impact -> the severity it stands for when the incident names no
 * components, so there is no component status to read the severity from. An
 * impact of `none` ranks as operational: the incident is still open, which
 * reads as Monitoring.
 */
const IMPACT_SEVERITY = {
    none: 0,
    minor: 2,
    major: 3,
    critical: 4,
};

/** Severity -> the display state it produces; the inverse of COMPONENT_SEVERITY. */
const SEVERITY_DISPLAY_STATE = {
    1: 'maintenance',
    2: 'degraded_performance',
    3: 'partial_outage',
    4: 'major_outage',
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
    COMPONENT_SEVERITY,
    COMPONENT_DISPLAY_STATE,
    IMPACT_PRIORITY,
    IMPACT_SEVERITY,
    SEVERITY_DISPLAY_STATE,
    CLOSED_INCIDENT_STATUSES,
};
