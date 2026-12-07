'use strict';

/** The providers whose service status can be watched, one definition each.
 *
 * A definition is everything that differs between providers: where the status
 * is read and in which shape, which part of the page matters to the tool, where
 * a person reads the page, and whether an overload can also be seen locally.
 * The reading, the reduction to one state and the wording are shared.
 *
 * To watch another provider, add a definition here. A page in a shape no feed
 * kind reads needs a parser in status/feeds.js as well.
 */

const { CLAUDE_PROVIDER } = require('./claude');
const { CODEX_PROVIDER } = require('./codex');
const { COPILOT_PROVIDER } = require('./copilot');
const { GEMINI_PROVIDER } = require('./gemini');

/**
 * @typedef {object} StatusFeed
 * @property {string} kind how the document is read; a key of FEED_PARSERS in status/feeds.js
 * @property {string} url the https URL of the document
 *
 * @typedef {object} StatusProvider
 * @property {string} id stable ID, such as `claude`
 * @property {string} label display name, such as `Claude`
 * @property {string} scopeLabel what the watched part covers, for "No active incidents affecting ..."
 * @property {string} statusPageUrl the page a person opens
 * @property {StatusFeed} feed where and how the status is read
 * @property {(name: string) => boolean} isRelevantComponent whether a component matters
 * @property {((incident: object) => boolean)|null} isRelevantIncident whether an incident that names
 *     no components matters; null when such an incident never does
 * @property {boolean} hasLocalDetection whether overloads are also seen locally through a hook
 */

/** Every provider with a definition, in display order. */
const STATUS_PROVIDERS = Object.freeze([CLAUDE_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER, GEMINI_PROVIDER]);

/** The definition with this ID, or null. */
function providerOf(id) {
    return STATUS_PROVIDERS.find((provider) => provider.id === id) || null;
}

module.exports = { STATUS_PROVIDERS, providerOf, CLAUDE_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER, GEMINI_PROVIDER };
