'use strict';

/** The nine states the status bar can be in, and how each one looks.
 *
 * Colour is expressed as a ThemeColor id rather than as an RGB value so the
 * entry keeps working in whatever theme the user is on. Only the foreground is
 * set: StatusBarItem.backgroundColor accepts two values in total, which is too
 * coarse to carry a nine-state scale, and painting the whole entry is loud for
 * something that sits on screen all day.
 */

const DISPLAY_STATES = {
    checking: {
        label: 'Checking',
        icon: '$(sync~spin)',
        color: null,
        /** Does this state have a duration worth showing next to it? */
        timed: false,
    },
    operational: {
        label: 'Operational',
        icon: '$(check)',
        color: 'testing.iconPassed',
        timed: false,
    },
    suspected_issue: {
        label: 'Suspected Issue',
        icon: '$(warning)',
        color: 'problemsWarningIcon.foreground',
        timed: true,
    },
    degraded_performance: {
        label: 'Degraded Performance',
        icon: '$(warning)',
        color: 'problemsWarningIcon.foreground',
        timed: true,
    },
    partial_outage: {
        label: 'Partial Outage',
        icon: '$(warning)',
        color: 'problemsWarningIcon.foreground',
        timed: true,
    },
    major_outage: {
        label: 'Major Outage',
        icon: '$(error)',
        color: 'problemsErrorIcon.foreground',
        timed: true,
    },
    monitoring: {
        label: 'Monitoring',
        icon: '$(pulse)',
        color: 'problemsWarningIcon.foreground',
        timed: true,
    },
    maintenance: {
        label: 'Maintenance',
        icon: '$(tools)',
        color: 'problemsInfoIcon.foreground',
        timed: true,
    },
    unknown: {
        label: 'Status Unknown',
        icon: '$(question)',
        color: 'disabledForeground',
        timed: false,
    },
};

/** States that mean something is wrong right now, as opposed to fine or unread. */
const TROUBLE_STATES = new Set([
    'suspected_issue',
    'degraded_performance',
    'partial_outage',
    'major_outage',
    'monitoring',
    'maintenance',
]);

function describe(state) {
    return DISPLAY_STATES[state] || DISPLAY_STATES.unknown;
}

function isTrouble(state) {
    return TROUBLE_STATES.has(state);
}

module.exports = { DISPLAY_STATES, TROUBLE_STATES, describe, isTrouble };
