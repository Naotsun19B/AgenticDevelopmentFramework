'use strict';

/** The document shapes a provider's status can be read from.
 *
 * Each kind turns its decoded document into the one StatusSummary shape the
 * rest of the core works with, so a provider whose page differs only in where
 * it keeps its incidents needs a parser here and nothing else.
 */

const { parseSummary, parseIncidentList, parseGoogleCloudIncidents } = require('./statusParser');

/** Feed kind -> the parser of its decoded document. */
const FEED_PARSERS = {
    // A Statuspage summary.json: components, incidents and maintenances in one.
    'statuspage-summary': parseSummary,
    // A Statuspage incidents.json: incidents alone, for a page whose summary is not kept current.
    'statuspage-incidents': parseIncidentList,
    // Google Cloud Service Health incidents.json: a top-level array of incidents with affected_products.
    'google-cloud-incidents': parseGoogleCloudIncidents,
};

/**
 * @param {string} kind a key of FEED_PARSERS
 * @param {unknown} raw the decoded document
 * @returns {import('./statusTypes').StatusSummary}
 */
function parseFeed(kind, raw) {
    const parser = FEED_PARSERS[kind];
    if (!parser) {
        throw new Error('unknown status feed kind: ' + kind);
    }
    return parser(raw);
}

module.exports = { FEED_PARSERS, parseFeed };
