'use strict';

/** Decides what the status bar says, from the official reading and the local one.
 *
 * The precedence is the whole point of the two-stage design:
 *
 *     official incident  >  local suspected issue  >  operational
 *
 * The local signal exists only to fill the gap between Claude Code returning a
 * 529 and Anthropic publishing an incident. The moment an official incident
 * exists, it is the truth - including its start time, which is kept as the
 * official one even when we saw the first 529 nine minutes earlier. Our clock
 * is evidence about our own session, not about when the outage began.
 *
 * The other rule encoded here is what a failure to read the page means. Three
 * consecutive failures is Status Unknown; one or two keep showing the last
 * reading, because a single timeout says more about the local network than
 * about Anthropic (spec 28).
 */

const FAILURES_BEFORE_UNKNOWN = 3;

/** The tooltip's one-line answer for how local detection is doing. */
function describeLocalDetection(detection) {
    if (!detection.enabled) {
        return 'Disabled';
    }
    if (detection.listener !== 'owner' && detection.listener !== 'secondary') {
        return 'Listener unavailable';
    }
    if (!detection.hookInstalled) {
        return 'Hook not configured';
    }
    return 'Enabled';
}

class StateCoordinator {
    constructor(options) {
        this.logger = (options || {}).logger || null;
        this.lastState = null;
    }

    /** Build the single object the whole UI renders from.
     *
     * A provider without local detection passes no `local` and no `detection`;
     * the view then carries `local: null` and only the official reading counts.
     *
     * @param {{
     *   official: import('../status/officialState').OfficialSnapshot|null,
     *   client: object,
     *   local?: object|null,
     *   detection?: {enabled: boolean, listener: string, hookInstalled: boolean, hookReason: string|null, port: number}|null,
     * }} input
     */
    resolve(input) {
        const { official, client } = input;
        const local = input.local || null;
        const detection = input.detection || null;
        const officialUnavailable = client.consecutiveFailures >= FAILURES_BEFORE_UNKNOWN;

        let state;
        let elapsedFrom = null;
        let source;

        if (!officialUnavailable && official && official.state !== 'operational') {
            state = official.state;
            elapsedFrom = official.startedAt;
            source = 'official';
        } else if (local && local.active) {
            state = 'suspected_issue';
            elapsedFrom = local.startedAt;
            source = 'local';
        } else if (officialUnavailable) {
            state = 'unknown';
            source = 'unreadable';
        } else if (official) {
            state = 'operational';
            source = 'official';
        } else {
            // No answer yet and no reason to distrust the page - the first fetch
            // is simply still in flight, or has failed once or twice.
            state = 'checking';
            source = 'pending';
        }

        const view = {
            state,
            source,
            elapsedFrom,
            official: {
                snapshot: official,
                available: Boolean(official),
                unavailable: officialUnavailable,
                checkedAt: client.lastSuccessAt,
                lastAttemptFailed: client.lastAttemptFailed,
                consecutiveFailures: client.consecutiveFailures,
                lastErrorMessage: client.lastErrorMessage,
            },
            local: (
                local && detection
                    ? {
                        snapshot: local,
                        detectionLabel: describeLocalDetection(detection),
                        listener: detection.listener,
                        hookInstalled: detection.hookInstalled,
                        hookReason: detection.hookReason,
                        port: detection.port,
                        enabled: detection.enabled,
                    }
                    : null
            ),
        };

        if (this.logger && state !== this.lastState) {
            this.logger.info('state: ' + (this.lastState || 'none') + ' -> ' + state + ' (' + source + ')');
            this.lastState = state;
        }

        return view;
    }
}

module.exports = { StateCoordinator, describeLocalDetection, FAILURES_BEFORE_UNKNOWN };
