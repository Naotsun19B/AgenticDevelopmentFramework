'use strict';

/** A repeating timer whose period can change while it runs.
 *
 * The poll interval is not constant: it tightens while an incident is in
 * progress and relaxes again afterwards. Rebuilding a bare setInterval on every
 * refresh would restart the countdown each time and, in the worst case, never
 * fire. This keeps the timer alive unless the period actually changed.
 */
class Repeater {
    /**
     * @param {() => void} callback invoked once per period.
     */
    constructor(callback) {
        this.callback = callback;
        this.handle = null;
        this.periodMs = 0;
    }

    /** Run every `periodMs`. A repeated call with the same period is a no-op. */
    setPeriod(periodMs) {
        const period = Math.max(1000, Math.floor(periodMs));
        if (this.handle && this.periodMs === period) {
            return;
        }
        this.stop();
        this.periodMs = period;
        this.handle = setInterval(this.callback, period);
    }

    stop() {
        if (this.handle) {
            clearInterval(this.handle);
            this.handle = null;
        }
    }

    dispose() {
        this.stop();
    }
}

/** A one-shot timer that replaces its own pending run when re-armed. */
class Delayed {
    constructor(callback) {
        this.callback = callback;
        this.handle = null;
    }

    arm(delayMs) {
        this.cancel();
        this.handle = setTimeout(() => {
            this.handle = null;
            this.callback();
        }, Math.max(0, Math.floor(delayMs)));
    }

    cancel() {
        if (this.handle) {
            clearTimeout(this.handle);
            this.handle = null;
        }
    }

    dispose() {
        this.cancel();
    }
}

module.exports = { Repeater, Delayed };
