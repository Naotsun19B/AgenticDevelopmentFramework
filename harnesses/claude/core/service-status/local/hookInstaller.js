'use strict';

/** Adds and removes this extension's hooks in the Claude Code user settings.
 *
 * That file belongs to the user, not to us: it very likely already carries
 * hooks they wrote by hand, and losing one of those would be far worse than
 * this feature never working. So the rules are strict.
 *
 *   - Our own entries are recognised by their URL - loopback plus the
 *     /v1/claude-hook path - and nothing else is ever touched.
 *   - Installing removes our previous entries first and then appends fresh
 *     ones, which makes a repeated Enable idempotent and lets the port change
 *     without leaving the old entry behind.
 *   - Our entries go into a group of their own rather than into an existing
 *     group, so removing them later cannot disturb a group the user set up.
 *   - If the file carries comments we refuse to write it at all. Rewriting it
 *     would silently drop them, and JSON.stringify is the only serialiser
 *     available here without taking on a dependency the packaging step would
 *     not carry.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { HOOK_PATH } = require('./hookServer');

/** Events we subscribe to, and what each one is for.
 *
 * StopFailure is filtered at the source: the matcher runs against the error
 * type, so the other eight kinds never reach the listener at all. Stop and
 * SessionEnd have no matcher because they carry no error type to match on.
 */
const HOOK_EVENTS = [
    { event: 'StopFailure', matcher: 'overloaded|server_error' },
    { event: 'Stop', matcher: null },
    { event: 'SessionEnd', matcher: null },
];

const HOOK_TIMEOUT_SECONDS = 1;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function settingsPath() {
    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    return path.join(configDir, 'settings.json');
}

function hookUrl(port) {
    return 'http://127.0.0.1:' + port + HOOK_PATH;
}

/** Is this hook entry one of ours?
 *
 * Matching on the URL rather than on a marker key keeps the entry to the shape
 * Claude Code documents; an unknown extra property could be rejected by its
 * settings validation.
 */
function isOurHookEntry(entry) {
    if (!entry || typeof entry !== 'object' || entry.type !== 'http' || typeof entry.url !== 'string') {
        return false;
    }
    const match = /^https?:\/\/([^/:]+|\[[^\]]+\])(?::(\d+))?(\/[^?#]*)?/.exec(entry.url);
    if (!match) {
        return false;
    }
    const host = match[1].toLowerCase();
    const pathname = match[3] || '/';
    return LOOPBACK_HOSTS.has(host) && pathname === HOOK_PATH;
}

function portOfHookEntry(entry) {
    const match = /^https?:\/\/[^/]*?:(\d+)\//.exec(String(entry.url || ''));
    return match ? Number(match[1]) : null;
}

/** Are there real JSON comments, as opposed to `//` inside a string? */
function hasJsonComments(text) {
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i += 1) {
        const character = text[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (character === '\\') {
                escaped = true;
            } else if (character === '"') {
                inString = false;
            }
            continue;
        }
        if (character === '"') {
            inString = true;
            continue;
        }
        if (character === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
            return true;
        }
    }
    return false;
}

/** Drop trailing commas so a hand-edited file still parses. */
function stripTrailingCommas(text) {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i += 1) {
        const character = text[i];
        if (inString) {
            out += character;
            if (escaped) {
                escaped = false;
            } else if (character === '\\') {
                escaped = true;
            } else if (character === '"') {
                inString = false;
            }
            continue;
        }
        if (character === '"') {
            inString = true;
            out += character;
            continue;
        }
        if (character === ',') {
            const rest = text.slice(i + 1);
            const next = /^\s*([}\]])/.exec(rest);
            if (next) {
                continue;
            }
        }
        out += character;
    }
    return out;
}

/** Reuse the file's own indentation so the diff stays to the lines we changed. */
function detectIndent(text) {
    const match = /\n([ \t]+)"/.exec(text);
    if (!match) {
        return '  ';
    }
    return match[1].indexOf('\t') === 0 ? '\t' : match[1];
}

function detectNewline(text) {
    return text.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
}

/** Read the settings file and say what state our hooks are in.
 *
 * @returns {{
 *   path: string, exists: boolean, readable: boolean, writable: boolean,
 *   installed: boolean, installedPorts: number[], reason: string|null,
 * }}
 */
function inspect() {
    const file = settingsPath();
    const result = {
        path: file,
        exists: false,
        readable: false,
        writable: true,
        installed: false,
        installedPorts: [],
        reason: null,
    };

    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
        result.exists = true;
    } catch (error) {
        if (error.code === 'ENOENT') {
            // No file yet is a perfectly writable state; install creates one.
            result.readable = true;
            return result;
        }
        result.reason = 'cannot read ' + file;
        result.writable = false;
        return result;
    }

    if (hasJsonComments(text)) {
        result.reason = 'the file contains comments, which a rewrite would drop';
        result.writable = false;
        return result;
    }

    let settings;
    try {
        settings = JSON.parse(stripTrailingCommas(text.replace(/^\uFEFF/, '')) || '{}');
    } catch (error) {
        result.reason = 'the file is not valid JSON';
        result.writable = false;
        return result;
    }
    result.readable = true;

    const hooks = settings && typeof settings === 'object' && settings.hooks && typeof settings.hooks === 'object'
        ? settings.hooks
        : {};

    const ports = new Set();
    let eventsCovered = 0;
    for (const { event } of HOOK_EVENTS) {
        const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
        let found = false;
        for (const group of groups) {
            const entries = group && Array.isArray(group.hooks) ? group.hooks : [];
            for (const entry of entries) {
                if (isOurHookEntry(entry)) {
                    found = true;
                    const port = portOfHookEntry(entry);
                    if (port) {
                        ports.add(port);
                    }
                }
            }
        }
        if (found) {
            eventsCovered += 1;
        }
    }

    result.installed = eventsCovered === HOOK_EVENTS.length;
    result.installedPorts = Array.from(ports).sort((a, b) => a - b);
    return result;
}

/** Strip our entries out of one event's group list.
 *
 * A group that held only our entry disappears; a group that also held the
 * user's keeps everything except ours.
 */
function withoutOurEntries(groups) {
    const kept = [];
    let removed = 0;
    for (const group of groups) {
        if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
            kept.push(group);
            continue;
        }
        const entries = group.hooks.filter((entry) => !isOurHookEntry(entry));
        removed += group.hooks.length - entries.length;
        if (entries.length === group.hooks.length) {
            kept.push(group);
        } else if (entries.length > 0) {
            kept.push(Object.assign({}, group, { hooks: entries }));
        }
    }
    return { groups: kept, removed };
}

function loadForWrite() {
    const file = settingsPath();
    let text = '';
    let exists = true;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') {
            return { error: 'cannot read ' + file };
        }
        exists = false;
    }

    if (exists && hasJsonComments(text)) {
        return { error: 'the file contains comments; add the hooks by hand instead' };
    }

    let settings = {};
    if (exists) {
        try {
            settings = JSON.parse(stripTrailingCommas(text.replace(/^\uFEFF/, '')) || '{}');
        } catch (error) {
            return { error: 'the file is not valid JSON' };
        }
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
            return { error: 'the file does not hold a JSON object' };
        }
    }

    return {
        file,
        settings,
        indent: exists ? detectIndent(text) : '  ',
        newline: exists ? detectNewline(text) : '\n',
        trailingNewline: !exists || /\n$/.test(text),
    };
}

function save(loaded) {
    let body = JSON.stringify(loaded.settings, null, loaded.indent);
    if (loaded.newline === '\r\n') {
        body = body.replace(/\n/g, '\r\n');
    }
    if (loaded.trailingNewline) {
        body += loaded.newline;
    }
    fs.writeFileSync(loaded.file, body, 'utf8');
}

/** Add our three hooks, replacing any we added before.
 *
 * @returns {{ok: boolean, changed: boolean, reason?: string, path: string}}
 */
function install(port) {
    const loaded = loadForWrite();
    if (loaded.error) {
        return { ok: false, changed: false, reason: loaded.error, path: settingsPath() };
    }

    const settings = loaded.settings;
    // Compared against the same serialisation afterwards, so a second Enable
    // with nothing to change leaves the file - and its timestamp - alone.
    const before = JSON.stringify(settings);

    if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
        settings.hooks = {};
    }

    const wanted = { type: 'http', url: hookUrl(port), timeout: HOOK_TIMEOUT_SECONDS };

    for (const { event, matcher } of HOOK_EVENTS) {
        const groups = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
        const stripped = withoutOurEntries(groups);
        const group = matcher ? { matcher, hooks: [Object.assign({}, wanted)] } : { hooks: [Object.assign({}, wanted)] };
        stripped.groups.push(group);
        settings.hooks[event] = stripped.groups;
    }

    const changed = JSON.stringify(settings) !== before;
    if (!changed) {
        return { ok: true, changed: false, path: loaded.file };
    }

    try {
        save(loaded);
    } catch (error) {
        return { ok: false, changed: false, reason: error.message, path: loaded.file };
    }
    return { ok: true, changed: true, path: loaded.file };
}

/** Remove only our hooks. Everything else in the file is left as it was. */
function uninstall() {
    const loaded = loadForWrite();
    if (loaded.error) {
        return { ok: false, changed: false, reason: loaded.error, path: settingsPath() };
    }

    const settings = loaded.settings;
    if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
        return { ok: true, changed: false, path: loaded.file };
    }

    let changed = false;
    for (const { event } of HOOK_EVENTS) {
        if (!Array.isArray(settings.hooks[event])) {
            continue;
        }
        const stripped = withoutOurEntries(settings.hooks[event]);
        if (stripped.removed === 0) {
            continue;
        }
        changed = true;
        if (stripped.groups.length > 0) {
            settings.hooks[event] = stripped.groups;
        } else {
            delete settings.hooks[event];
        }
    }

    if (changed && Object.keys(settings.hooks).length === 0) {
        delete settings.hooks;
    }

    if (!changed) {
        return { ok: true, changed: false, path: loaded.file };
    }

    try {
        save(loaded);
    } catch (error) {
        return { ok: false, changed: false, reason: error.message, path: loaded.file };
    }
    return { ok: true, changed: true, path: loaded.file };
}

module.exports = {
    HOOK_EVENTS,
    settingsPath,
    hookUrl,
    isOurHookEntry,
    hasJsonComments,
    stripTrailingCommas,
    detectIndent,
    withoutOurEntries,
    inspect,
    install,
    uninstall,
};
