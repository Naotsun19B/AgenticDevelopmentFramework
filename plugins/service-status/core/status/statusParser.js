'use strict';

/** Turns the raw summary.json body into the narrow shape the rest of the
 * extension works with.
 *
 * The parser is deliberately forgiving. A field that is missing, null, or of
 * the wrong type becomes a safe default rather than an exception, because the
 * alternative - the status bar going Unknown because Statuspage added a field -
 * would be a worse answer than showing what we could read.
 */

/** @typedef {import('./statusTypes').StatusSummary} StatusSummary */

/** ISO-8601 string -> epoch milliseconds, or null when unusable. */
function parseTime(value) {
    if (typeof value !== 'string' || !value) {
        return null;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function asString(value, fallback) {
    return typeof value === 'string' ? value : fallback;
}

function parseComponent(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    return {
        id: asString(raw.id, ''),
        name: asString(raw.name, ''),
        status: asString(raw.status, 'operational'),
    };
}

function parseComponents(raw) {
    return asArray(raw).map(parseComponent).filter(Boolean);
}

/** Incident updates, newest first.
 *
 * Statuspage returns them newest first already, but that is a convention rather
 * than a guarantee, and the tooltip quotes updates[0] as "the latest official
 * statement". Sorting here means every consumer can trust that.
 */
function parseUpdates(raw) {
    return asArray(raw)
        .map((entry) => {
            if (!entry || typeof entry !== 'object') {
                return null;
            }
            return {
                id: asString(entry.id, ''),
                status: asString(entry.status, ''),
                body: asString(entry.body, ''),
                at: parseTime(entry.display_at) || parseTime(entry.created_at),
            };
        })
        .filter(Boolean)
        .sort((a, b) => (b.at || 0) - (a.at || 0));
}

function parseIncident(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    return {
        id: asString(raw.id, ''),
        name: asString(raw.name, '(unnamed incident)'),
        status: asString(raw.status, ''),
        impact: asString(raw.impact, 'none'),
        // started_at is the incident's own clock; created_at is when the page
        // record appeared. The spec wants the former with the latter as fallback.
        startedAt: parseTime(raw.started_at) || parseTime(raw.created_at),
        resolvedAt: parseTime(raw.resolved_at),
        components: parseComponents(raw.components),
        updates: parseUpdates(raw.incident_updates),
    };
}

function parseMaintenance(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    return {
        id: asString(raw.id, ''),
        name: asString(raw.name, '(unnamed maintenance)'),
        status: asString(raw.status, ''),
        startedAt: parseTime(raw.started_at) || parseTime(raw.scheduled_for),
        components: parseComponents(raw.components),
    };
}

/**
 * @param {unknown} raw the decoded summary.json body
 * @returns {StatusSummary}
 */
function parseSummary(raw) {
    const body = raw && typeof raw === 'object' ? raw : {};
    const status = body.status && typeof body.status === 'object' ? body.status : {};

    return {
        components: parseComponents(body.components),
        incidents: asArray(body.incidents).map(parseIncident).filter(Boolean),
        maintenances: asArray(body.scheduled_maintenances).map(parseMaintenance).filter(Boolean),
        status: {
            indicator: asString(status.indicator, 'none'),
            description: asString(status.description, ''),
        },
    };
}

/**
 * The incident list (incidents.json) in the summary's shape. The list carries
 * no components and no maintenances, so both come back empty and every incident
 * is left to the provider to judge by its name.
 *
 * @param {unknown} raw the decoded incidents.json body
 * @returns {StatusSummary}
 */
function parseIncidentList(raw) {
    const body = raw && typeof raw === 'object' ? raw : {};
    return {
        components: [],
        incidents: asArray(body.incidents).map(parseIncident).filter(Boolean),
        maintenances: [],
        status: { indicator: 'none', description: '' },
    };
}

module.exports = { parseSummary, parseIncidentList, parseTime };
