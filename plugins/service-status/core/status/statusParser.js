'use strict';

/** Turns the raw summary.json body into the narrow shape the rest of the
 * extension works with.
 *
 * The parser is deliberately forgiving. A field that is missing, null, or of
 * the wrong type becomes a safe default rather than an exception, because the
 * alternative - the status bar going Unknown because Statuspage added a field -
 * would be a worse answer than showing what we could read.
 */

const { COMPONENT_SEVERITY } = require('./statusTypes');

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

/** First non-empty line of a prose field, used as a one-line incident title. */
function firstLine(value) {
    if (typeof value !== 'string') {
        return '';
    }
    for (const line of value.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
            return trimmed;
        }
    }
    return '';
}

/** Maps Google Cloud's status_impact/update status and severity to Statuspage's impact. */
function googleImpactOf(rawStatus, rawSeverity) {
    const status = String(rawStatus || '').toUpperCase().trim();
    const severity = String(rawSeverity || '').toLowerCase().trim();
    if (status === 'SERVICE_OUTAGE') {
        return severity === 'high' ? 'critical' : 'major';
    }
    if (status === 'SERVICE_DISRUPTION' || status === 'SERVICE_INFORMATION') {
        return severity === 'high' ? 'major' : 'minor';
    }
    return 'none';
}

/** Maps Google Cloud's status_impact/update status and severity to a component status. */
function googleComponentStatusOf(rawStatus, rawSeverity) {
    const status = String(rawStatus || '').toUpperCase().trim();
    const severity = String(rawSeverity || '').toLowerCase().trim();
    if (status === 'SERVICE_OUTAGE') {
        return severity === 'high' ? 'major_outage' : 'partial_outage';
    }
    if (status === 'SERVICE_DISRUPTION' || status === 'SERVICE_INFORMATION') {
        return severity === 'high' ? 'partial_outage' : 'degraded_performance';
    }
    return 'operational';
}

function parseGoogleUpdates(raw) {
    const list = asArray(raw && raw.updates);
    const source = list.length > 0 ? list : (raw && raw.most_recent_update ? [raw.most_recent_update] : []);
    return source
        .map((entry) => {
            if (!entry || typeof entry !== 'object') {
                return null;
            }
            return {
                id: '',
                status: asString(entry.status, ''),
                body: asString(entry.text, ''),
                at: parseTime(entry.when) || parseTime(entry.created) || parseTime(entry.modified),
            };
        })
        .filter(Boolean)
        .sort((a, b) => (b.at || 0) - (a.at || 0));
}

function parseGoogleIncident(raw) {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    const updates = parseGoogleUpdates(raw);
    const recentStatus = raw.most_recent_update && typeof raw.most_recent_update === 'object'
        ? asString(raw.most_recent_update.status, '')
        : (updates.length > 0 ? updates[0].status : '');
    const resolvedAt = parseTime(raw.end);
    const isResolved = resolvedAt !== null || recentStatus.toUpperCase().trim() === 'AVAILABLE';

    const effectiveStatus = recentStatus || asString(raw.status_impact, '');
    const impact = isResolved ? 'none' : googleImpactOf(effectiveStatus, raw.severity);
    const componentStatus = isResolved ? 'operational' : googleComponentStatusOf(effectiveStatus, raw.severity);
    const status = isResolved
        ? 'resolved'
        : (effectiveStatus ? effectiveStatus.toLowerCase().trim() : 'investigating');

    const components = asArray(raw.affected_products)
        .map((product) => {
            if (!product || typeof product !== 'object') {
                return null;
            }
            const name = asString(product.current_title, '').trim() || asString(product.title, '').trim();
            if (!name) {
                return null;
            }
            return {
                id: asString(product.id, ''),
                name,
                status: componentStatus,
            };
        })
        .filter(Boolean);

    const name = firstLine(raw.external_desc) || asString(raw.service_name, '').trim() || '(unnamed incident)';

    return {
        id: asString(raw.id, ''),
        name,
        status,
        impact,
        startedAt: parseTime(raw.begin) || parseTime(raw.created),
        resolvedAt,
        components,
        updates,
    };
}

/**
 * Google Cloud Service Health's incidents.json in the summary's shape.
 * The feed is a top-level array of incidents, each carrying its own
 * affected_products. Active incidents' products are also aggregated into
 * summary.components at their worst severity so officialState evaluates them
 * with the same component rules as Statuspage summaries.
 *
 * @param {unknown} raw the decoded Google Cloud incidents.json body
 * @returns {StatusSummary}
 */
function parseGoogleCloudIncidents(raw) {
    const incidents = asArray(raw).map(parseGoogleIncident).filter(Boolean);
    const componentsByKey = new Map();

    for (const incident of incidents) {
        if (incident.status === 'resolved') {
            continue;
        }
        for (const component of incident.components) {
            const key = component.id || component.name.toLowerCase();
            const existing = componentsByKey.get(key);
            const nextRank = COMPONENT_SEVERITY[component.status] || 0;
            const prevRank = existing ? (COMPONENT_SEVERITY[existing.status] || 0) : -1;
            if (!existing || nextRank > prevRank) {
                componentsByKey.set(key, component);
            }
        }
    }

    return {
        components: Array.from(componentsByKey.values()),
        incidents,
        maintenances: [],
        status: { indicator: 'none', description: '' },
    };
}

module.exports = { parseSummary, parseIncidentList, parseGoogleCloudIncidents, parseTime };
