'use strict';

/** How long something has been going on, in the status bar's terms.
 *
 * Seconds are deliberately absent. The bar is glanced at, not read, and a digit
 * that changes every second in the corner of the screen is a distraction rather
 * than information - which is also why the display is recomputed on a half
 * minute rather than continuously.
 */

function pad2(value) {
    return value < 10 ? '0' + value : String(value);
}

/**
 * @param {number} milliseconds
 * @returns {string} '08m', '1h 07m', '2d 03h'
 */
function formatElapsed(milliseconds) {
    const total = Math.max(0, Math.floor(milliseconds / 1000));
    const minutes = Math.floor(total / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (hours < 1) {
        return pad2(minutes) + 'm';
    }
    if (days < 1) {
        return hours + 'h ' + pad2(minutes % 60) + 'm';
    }
    return days + 'd ' + pad2(hours % 24) + 'h';
}

/** Wall-clock time for the tooltip, in the user's own timezone. */
function formatClock(epochMs) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) {
        return 'unknown';
    }
    return new Date(epochMs).toTimeString().slice(0, 8);
}

/** Same, but says the date too once it is not today. */
function formatTimestamp(epochMs, now) {
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) {
        return 'unknown';
    }
    const when = new Date(epochMs);
    const reference = new Date(typeof now === 'number' ? now : Date.now());
    const sameDay = when.getFullYear() === reference.getFullYear()
        && when.getMonth() === reference.getMonth()
        && when.getDate() === reference.getDate();
    const clock = when.toTimeString().slice(0, 8);
    if (sameDay) {
        return clock;
    }
    return (when.getMonth() + 1) + '/' + when.getDate() + ' ' + clock;
}

module.exports = { formatElapsed, formatClock, formatTimestamp };
