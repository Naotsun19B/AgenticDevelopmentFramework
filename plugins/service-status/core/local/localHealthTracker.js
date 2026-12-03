'use strict';

/** Per-session bookkeeping for the local 529 signal.
 *
 * Claude Code tells us three things: a turn failed, a turn succeeded, a session
 * ended. From those this builds the answer to one question - is at least one
 * session currently stuck against an Anthropic-side error, and since when.
 *
 * The state is per session rather than global because a single session hitting
 * one 529 and then recovering is not the same event as three sessions all
 * failing, and because a recovery only clears the session that recovered.
 *
 * Nothing here is persisted. `cwd` and `transcript_path` arrive in the payload
 * and are never read; `session_id` stays inside this object and is not part of
 * the snapshot other windows receive.
 */

const {
    GENERIC_THRESHOLD,
    GENERIC_WINDOW_MS,
    classifyFailure,
    excerpt,
} = require('./localTypes');

const DEFAULT_TTL_MINUTES = 15;

class LocalHealthTracker {
    /**
     * @param {{ttlMinutes?: number, onChange?: () => void, logger?: object}} options
     */
    constructor(options) {
        const settings = options || {};
        this.ttlMs = (settings.ttlMinutes || DEFAULT_TTL_MINUTES) * 60 * 1000;
        this.onChange = settings.onChange || (() => {});
        this.logger = settings.logger || null;

        /** @type {Map<string, import('./localTypes').LocalSessionHealth>} */
        this.sessions = new Map();

        // Generic server_error events waiting to see whether a second one turns
        // up inside the window. They are not failures yet, which is the whole
        // point of spec 20.2: one transient 500 must not raise a warning.
        this.pendingGeneric = [];

        this.lastErrorType = null;
        this.lastErrorDetails = null;
        this.lastAssistantMessage = null;
    }

    setTtlMinutes(minutes) {
        const value = Number(minutes);
        this.ttlMs = (Number.isFinite(value) && value > 0 ? value : DEFAULT_TTL_MINUTES) * 60 * 1000;
    }

    /** Drop failures whose session went quiet for longer than the TTL. */
    prune(now) {
        let removed = 0;
        for (const [sessionId, health] of this.sessions) {
            if (now - health.lastFailureAt > this.ttlMs) {
                this.sessions.delete(sessionId);
                removed += 1;
            }
        }
        const cutoff = now - GENERIC_WINDOW_MS;
        this.pendingGeneric = this.pendingGeneric.filter((entry) => entry.at >= cutoff);
        return removed;
    }

    /** Feed one hook payload in.
     *
     * @returns {string} a short classification, safe to log - it never contains
     *   any part of the payload beyond the error type.
     */
    handleEvent(payload, now) {
        const at = typeof now === 'number' ? now : Date.now();
        const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
        const event = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
        if (!sessionId) {
            return 'rejected:no-session';
        }

        const before = this.activeKey(at);
        let outcome;

        if (event === 'StopFailure') {
            outcome = this.handleFailure(payload, sessionId, at);
        } else if (event === 'Stop') {
            outcome = this.handleSuccess(sessionId, at);
        } else if (event === 'SessionEnd') {
            outcome = this.handleSessionEnd(sessionId);
        } else {
            outcome = 'rejected:unknown-event';
        }

        if (this.activeKey(at) !== before) {
            this.onChange();
        }
        return outcome;
    }

    handleFailure(payload, sessionId, at) {
        const kind = classifyFailure(payload);
        const errorType = typeof payload.error === 'string' ? payload.error : 'unknown';

        if (kind === 'ignored') {
            return 'ignored:' + errorType;
        }

        if (kind === 'generic') {
            this.pendingGeneric = this.pendingGeneric.filter((entry) => entry.at >= at - GENERIC_WINDOW_MS);
            this.pendingGeneric.push({ at, sessionId, payload });
            if (this.pendingGeneric.length < GENERIC_THRESHOLD) {
                return 'pending:server_error';
            }
            // The threshold is met. Commit every pending event, oldest first, so
            // the incident starts at the first of them rather than at the one
            // that happened to cross the line.
            const pending = this.pendingGeneric.slice().sort((a, b) => a.at - b.at);
            this.pendingGeneric = [];
            for (const entry of pending) {
                this.recordFailure(entry.sessionId, entry.payload, entry.at);
            }
            return 'promoted:server_error';
        }

        this.recordFailure(sessionId, payload, at);
        return 'detected:' + errorType;
    }

    recordFailure(sessionId, payload, at) {
        const existing = this.sessions.get(sessionId);
        const errorType = typeof payload.error === 'string' ? payload.error : 'unknown';
        const details = excerpt(payload.error_details);
        const message = excerpt(payload.last_assistant_message);

        if (existing) {
            existing.lastFailureAt = at;
            existing.errorType = errorType;
            existing.errorDetails = details;
            existing.lastAssistantMessage = message;
        } else {
            this.sessions.set(sessionId, {
                sessionId,
                firstFailureAt: at,
                lastFailureAt: at,
                errorType,
                errorDetails: details,
                lastAssistantMessage: message,
            });
        }

        this.lastErrorType = errorType;
        this.lastErrorDetails = details || null;
        this.lastAssistantMessage = message || null;
    }

    /** A turn that ended normally clears that session, and only that session. */
    handleSuccess(sessionId, at) {
        // A success also retires whatever generic errors that session was
        // holding: they never became a warning, and keeping them alive would let
        // an unrelated later error cross the threshold on their behalf.
        this.pendingGeneric = this.pendingGeneric.filter((entry) => entry.sessionId !== sessionId);
        if (!this.sessions.has(sessionId)) {
            return 'noop:stop';
        }
        this.sessions.delete(sessionId);
        return 'cleared:stop';
    }

    handleSessionEnd(sessionId) {
        this.pendingGeneric = this.pendingGeneric.filter((entry) => entry.sessionId !== sessionId);
        if (!this.sessions.has(sessionId)) {
            return 'noop:session-end';
        }
        this.sessions.delete(sessionId);
        return 'cleared:session-end';
    }

    /** A cheap value that changes whenever the visible local state changes. */
    activeKey(now) {
        this.prune(now);
        if (this.sessions.size === 0) {
            return 'idle';
        }
        return this.sessions.size + '@' + this.earliestFailure();
    }

    earliestFailure() {
        let earliest = null;
        for (const health of this.sessions.values()) {
            if (earliest === null || health.firstFailureAt < earliest) {
                earliest = health.firstFailureAt;
            }
        }
        return earliest;
    }

    latestFailure() {
        let latest = null;
        for (const health of this.sessions.values()) {
            if (latest === null || health.lastFailureAt > latest) {
                latest = health.lastFailureAt;
            }
        }
        return latest;
    }

    /** The aggregate other windows and the UI read.
     *
     * Session ids are deliberately not part of it. Nothing downstream needs to
     * tell one session from another, and this value crosses a socket.
     */
    getSnapshot(now) {
        const at = typeof now === 'number' ? now : Date.now();
        this.prune(at);
        const active = this.sessions.size > 0;
        return {
            active,
            startedAt: active ? this.earliestFailure() : null,
            lastFailureAt: active ? this.latestFailure() : null,
            sessionCount: this.sessions.size,
            errorType: active ? this.lastErrorType : null,
            errorDetails: active ? this.lastErrorDetails : null,
            lastAssistantMessage: active ? this.lastAssistantMessage : null,
            updatedAt: at,
        };
    }

    dispose() {
        this.sessions.clear();
        this.pendingGeneric = [];
    }
}

/** The shape getSnapshot returns when there is nothing to report. */
function emptySnapshot(now) {
    return {
        active: false,
        startedAt: null,
        lastFailureAt: null,
        sessionCount: 0,
        errorType: null,
        errorDetails: null,
        lastAssistantMessage: null,
        updatedAt: typeof now === 'number' ? now : Date.now(),
    };
}

module.exports = { LocalHealthTracker, emptySnapshot, DEFAULT_TTL_MINUTES };
