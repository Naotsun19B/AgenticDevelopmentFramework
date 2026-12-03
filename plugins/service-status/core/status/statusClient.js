'use strict';

/** Reads one provider's status document and keeps track of how the last few
 * reads went.
 *
 * Built on node:https rather than fetch so the extension keeps working on the
 * older VS Code builds the manifest still allows, and so the timeout applies to
 * the whole request rather than only to the connect.
 *
 * The client owns the failure counter because the display rule depends on it: a
 * single failed read must not change what the status bar says, but three in a
 * row must (spec 28).
 */

const https = require('https');
const { URL } = require('url');

const { parseFeed } = require('./feeds');

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 5;
// summary.json is tens of kilobytes. A megabyte means something is wrong and we
// would rather fail than hold it.
const MAX_BODY_BYTES = 1024 * 1024;

function requestJson(url, options) {
    const { timeoutMs, userAgent, redirectsLeft } = options;

    return new Promise((resolve, reject) => {
        let target;
        try {
            target = new URL(url);
        } catch (error) {
            reject(new Error('bad URL'));
            return;
        }
        if (target.protocol !== 'https:') {
            reject(new Error('refusing a non-https URL'));
            return;
        }

        const request = https.get(
            {
                hostname: target.hostname,
                port: target.port || undefined,
                path: target.pathname + target.search,
                headers: {
                    'User-Agent': userAgent,
                    Accept: 'application/json',
                },
            },
            (response) => {
                const status = response.statusCode || 0;
                const location = response.headers.location;

                if (status >= 300 && status < 400 && location) {
                    response.resume();
                    if (redirectsLeft <= 0) {
                        reject(new Error('too many redirects'));
                        return;
                    }
                    resolve(requestJson(new URL(location, url).toString(), {
                        timeoutMs,
                        userAgent,
                        redirectsLeft: redirectsLeft - 1,
                    }));
                    return;
                }

                if (status < 200 || status >= 300) {
                    response.resume();
                    reject(new Error('HTTP ' + status));
                    return;
                }

                let body = '';
                let size = 0;
                response.setEncoding('utf8');
                response.on('data', (chunk) => {
                    size += chunk.length;
                    if (size > MAX_BODY_BYTES) {
                        request.destroy(new Error('response too large'));
                        return;
                    }
                    body += chunk;
                });
                response.on('end', () => {
                    try {
                        resolve(JSON.parse(body));
                    } catch (error) {
                        reject(new Error('invalid JSON'));
                    }
                });
                response.on('error', reject);
            }
        );

        request.setTimeout(timeoutMs, () => {
            request.destroy(new Error('timed out after ' + timeoutMs + 'ms'));
        });
        request.on('error', reject);
    });
}

class StatusClient {
    /**
     * @param {{feed: import('../providers/index').StatusFeed, timeoutMs?: number, userAgent: string}} options
     */
    constructor(options) {
        this.url = options.feed.url;
        this.feedKind = options.feed.kind;
        this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
        this.userAgent = options.userAgent;

        /** Consecutive failures since the last successful read. */
        this.consecutiveFailures = 0;
        /** When the last successful read completed, epoch ms. */
        this.lastSuccessAt = null;
        /** The last summary we managed to read, kept while newer reads fail. */
        this.lastSummary = null;
        /** Message of the most recent failure, for the tooltip. */
        this.lastErrorMessage = null;
        /** True when the newest attempt failed, even if we still hold a summary. */
        this.lastAttemptFailed = false;
    }

    /** Have we ever read the page successfully? */
    get hasEverSucceeded() {
        return this.lastSummary !== null;
    }

    /** Fetch once. Never throws; the outcome lands on the client's own fields. */
    async refresh() {
        try {
            const raw = await requestJson(this.url, {
                timeoutMs: this.timeoutMs,
                userAgent: this.userAgent,
                redirectsLeft: MAX_REDIRECTS,
            });
            this.lastSummary = parseFeed(this.feedKind, raw);
            this.lastSuccessAt = Date.now();
            this.consecutiveFailures = 0;
            this.lastErrorMessage = null;
            this.lastAttemptFailed = false;
            return { ok: true, summary: this.lastSummary };
        } catch (error) {
            this.consecutiveFailures += 1;
            this.lastErrorMessage = error && error.message ? error.message : 'unknown error';
            this.lastAttemptFailed = true;
            return { ok: false, error: this.lastErrorMessage };
        }
    }
}

module.exports = { StatusClient, requestJson, DEFAULT_TIMEOUT_MS };
