'use strict';

// Reads rate-limit usage for Claude Code and Codex. No conversation content is
// parsed: only the rate-limit percentage fields.
//
//   Claude : primary   https://api.anthropic.com/api/oauth/usage
//                      the endpoint `/usage` itself calls, authorised with the
//                      OAuth access token Claude Code already stores locally
//            fallback  ~/.claude/statusline_cache.json
//                      {"five_hour":{"used_percentage":31,"resets_at":<epoch s>},
//                       "seven_day":{...}}
//                      written by the statusLine command in settings.json
//   Codex  : primary   https://chatgpt.com/backend-api/codex/usage
//                      the same shape of endpoint, authorised with the token in
//                      ~/.codex/auth.json
//            fallback  ~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
//                      the last event_msg whose payload carries `rate_limits`
//
// Why the API is the primary source: both local files are written as a side
// effect of the tool running, not of the account being used. The statusLine
// command only runs while a *terminal* Claude Code session renders its status
// line - sessions started from the VS Code panel (entrypoint `claude-vscode`)
// never execute it - and a Codex rollout stops moving the moment Codex is idle.
// Measured: the statusline cache sat at 22% while the account was at 58%, and
// the newest rollout was 46 hours old.
//
// Request budget: the endpoint rate-limits bursts (8 requests inside 2s earns a
// 429 with `Retry-After: 281`). Two guards keep well clear of it — polling runs
// every `apiIntervalSeconds`, and the result goes through a cache file shared by
// every VS Code window, so N open windows still produce one request per
// interval rather than N. A 429 is honoured to the second and simply falls back
// to the statusline cache, which is exactly the pre-API behaviour.
//
// The refresh token is deliberately never used. Claude Code rewrites
// .credentials.json whenever it refreshes, so re-reading the file each poll is
// enough to stay authorised; an expired token means Claude Code has not run,
// which in turn means the usage numbers are not moving anyway.

const fs = require('fs');
const fsp = require('fs/promises');
const https = require('https');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

const CLAUDE_CACHE = path.join(os.homedir(), '.claude', 'statusline_cache.json');
const CLAUDE_CREDENTIALS = path.join(os.homedir(), '.claude', '.credentials.json');
const CODEX_CREDENTIALS = path.join(os.homedir(), '.codex', 'auth.json');
const CODEX_SESSIONS = path.join(os.homedir(), '.codex', 'sessions');

// The framework's user data area.
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(os.homedir(), '.adf');

// Shared by every window so the request rate does not scale with window count,
// and with the status band of a terminal session, which reads both and refreshes
// the Claude one by the same claim protocol. Both live in the user data area
// rather than beside their own tool: a tool's own folder may be a git working
// tree, and an untracked file in it would show up in `git status` forever.
const USAGE_CACHE_DIRECTORY = path.join(USER_DATA_DIRECTORY, 'state', 'usage');
const CLAUDE_REMOTE = path.join(USAGE_CACHE_DIRECTORY, 'claude.json');
const CODEX_REMOTE = path.join(USAGE_CACHE_DIRECTORY, 'codex.json');

const FETCH_TIMEOUT_MS = 15000;
// A window that claimed the fetch but died mid-flight must not block the others.
const CLAIM_TIMEOUT_MS = 60000;
// Fallback pause when the endpoint fails without telling us how long to wait.
const DEFAULT_BACKOFF_MS = 300000;

// Only the tail of a rollout is read; the newest rate_limits record is at the end.
const TAIL_BYTES = 512 * 1024;
// Enough recent rollouts to find one that reached the model at least once.
const ROLLOUTS_TO_TRY = 5;

let timer;
// The freshest reading per provider, so the details panel renders from what the
// status bar is already showing instead of re-reading every source on a click.
const lastReadings = { claude: null, codex: null };

function config() {
    return vscode.workspace.getConfiguration('aiUsageStatus');
}

function formatReset(epochSeconds) {
    if (!epochSeconds) {
        return 'unknown';
    }
    const when = new Date(epochSeconds * 1000);
    const now = Date.now();
    const minutes = Math.round((when.getTime() - now) / 60000);
    if (minutes < 0) {
        return 'expired';
    }
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const relative = hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
    return `${when.toLocaleString()} (in ${relative})`;
}

/** Compact "when does this window reset" suffix for the status bar.
 *
 * The tooltip already carries the full timestamp, so the bar only shows the
 * part that changes a decision: the clock time, plus the date once the reset
 * no longer lands today.
 */
function resetSuffix(epochSeconds) {
    const style = config().get('resetTimeStyle', 'clock');
    if (style === 'off' || !epochSeconds) {
        return '';
    }
    const when = new Date(epochSeconds * 1000);
    const now = new Date();
    const minutes = Math.round((when.getTime() - now.getTime()) / 60000);
    if (minutes <= 0) {
        return ' →now';
    }
    if (style === 'relative') {
        const hours = Math.floor(minutes / 60);
        return hours > 0
            ? ` →${hours}h${String(minutes % 60).padStart(2, '0')}m`
            : ` →${minutes}m`;
    }
    const clock = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    const sameDay = when.getFullYear() === now.getFullYear()
        && when.getMonth() === now.getMonth()
        && when.getDate() === now.getDate();
    return sameDay
        ? ` →${clock}`
        : ` →${when.getMonth() + 1}/${when.getDate()} ${clock}`;
}

function ageMinutes(file) {
    try {
        return (Date.now() - fs.statSync(file).mtimeMs) / 60000;
    } catch (error) {
        return Infinity;
    }
}

function readJsonFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        return null;
    }
}

/** Request headers carrying each tool's own OAuth access token, or null when the
 * credentials are missing or already expired.
 *
 * Read-only by design for both tools: each CLI rewrites its own credential file
 * whenever it refreshes, so re-reading the file each poll keeps us authorised
 * without the extension ever touching a refresh token.
 */
function claudeCredentials() {
    const oauth = (readJsonFile(CLAUDE_CREDENTIALS) || {}).claudeAiOauth;
    if (!oauth || !oauth.accessToken) {
        return null;
    }
    if (typeof oauth.expiresAt === 'number' && oauth.expiresAt <= Date.now()) {
        return null;
    }
    return { Authorization: `Bearer ${oauth.accessToken}` };
}

/** The `exp` claim of a JWT, read without verifying the signature.
 *
 * Codex stores no expiry field of its own, but its access token carries one
 * (a 240h lifetime at the time of writing), so this is the only way to tell a
 * usable token from a dead one before spending a request on it.
 */
function jwtExpiry(token) {
    const parts = String(token).split('.');
    if (parts.length !== 3) {
        return undefined;
    }
    try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        return typeof claims.exp === 'number' ? claims.exp * 1000 : undefined;
    } catch (error) {
        return undefined;
    }
}

function codexCredentials() {
    const tokens = (readJsonFile(CODEX_CREDENTIALS) || {}).tokens;
    if (!tokens || !tokens.access_token) {
        return null;
    }
    const expiry = jwtExpiry(tokens.access_token);
    if (expiry !== undefined && expiry <= Date.now()) {
        return null;
    }
    return {
        Authorization: `Bearer ${tokens.access_token}`,
        'chatgpt-account-id': tokens.account_id || '',
        // This is the endpoint the Codex CLI itself calls, and it expects to be
        // talking to that client.
        originator: 'codex_cli_rs',
        'User-Agent': 'codex_cli_rs',
    };
}

function parseClaudeUsage(payload) {
    const pick = (block, label) => (block && typeof block.utilization === 'number'
        ? { label, percent: block.utilization, resetsAt: toEpochSeconds(block.resets_at) }
        : null);
    const windows = [pick(payload.five_hour, '5h'), pick(payload.seven_day, '7d')]
        .filter(Boolean);
    return windows.length
        ? { windows }
        : { error: 'usage response carried no five_hour / seven_day block' };
}

function parseCodexUsage(payload) {
    const limit = payload.rate_limit || {};
    const windows = [limit.primary_window, limit.secondary_window]
        .filter((entry) => entry && typeof entry.used_percent === 'number')
        .map((entry) => ({
            label: entry.limit_window_seconds
                ? describeWindow(entry.limit_window_seconds / 60)
                : '?',
            percent: entry.used_percent,
            resetsAt: entry.reset_at,
            seconds: entry.limit_window_seconds || 0,
        }))
        // Shortest window first, so the row reads 5h then 7d like Claude's does.
        .sort((a, b) => a.seconds - b.seconds);
    return windows.length
        ? { windows, plan: payload.plan_type }
        : { error: 'usage response carried no rate_limit window' };
}

const PROVIDERS = {
    claude: {
        cache: CLAUDE_REMOTE,
        credentials: claudeCredentials,
        host: 'api.anthropic.com',
        path: '/api/oauth/usage',
        parse: parseClaudeUsage,
    },
    codex: {
        cache: CODEX_REMOTE,
        credentials: codexCredentials,
        host: 'chatgpt.com',
        path: '/backend-api/codex/usage',
        parse: parseCodexUsage,
    },
};

function toEpochSeconds(value) {
    if (typeof value === 'number') {
        return value;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : Math.round(parsed / 1000);
}

function remoteState(name) {
    return readJsonFile(PROVIDERS[name].cache) || {};
}

function writeRemoteState(name, state) {
    try {
        fs.mkdirSync(path.dirname(PROVIDERS[name].cache), { recursive: true });
        fs.writeFileSync(PROVIDERS[name].cache, JSON.stringify(state), 'utf8');
    } catch (error) {
        // A read-only home or a racing window is not worth surfacing; the next
        // poll retries and the local file source still backs the display.
    }
}

/** One GET against a provider's usage endpoint. Never rejects, and never lets
 * the token reach a message that could end up in a tooltip. */
function fetchUsage(name, headers) {
    const provider = PROVIDERS[name];
    return new Promise((resolve) => {
        const request = https.request({
            host: provider.host,
            path: provider.path,
            method: 'GET',
            headers: Object.assign({ Accept: 'application/json' }, headers),
            timeout: FETCH_TIMEOUT_MS,
        }, (response) => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { body += chunk; });
            response.on('end', () => {
                if (response.statusCode === 429) {
                    const header = Number(response.headers['retry-after']);
                    resolve({
                        retryAfterMs: (Number.isFinite(header) ? header : 300) * 1000,
                        error: 'usage endpoint rate limited this client',
                    });
                    return;
                }
                if (response.statusCode !== 200) {
                    resolve({ error: `usage endpoint returned HTTP ${response.statusCode}` });
                    return;
                }
                const parsed = (() => {
                    try {
                        return JSON.parse(body);
                    } catch (error) {
                        return null;
                    }
                })();
                if (!parsed) {
                    resolve({ error: 'usage endpoint returned malformed JSON' });
                    return;
                }
                resolve(provider.parse(parsed));
            });
        });
        request.on('timeout', () => request.destroy(new Error('timed out')));
        request.on('error', (error) => resolve({ error: `usage request failed: ${error.message}` }));
        request.end();
    });
}

const fetchInFlight = new Set();

/** Refresh one provider's shared remote cache when it is this window's turn.
 *
 * Every early return here is a request not sent: another window already fetched
 * inside the interval, another window is mid-flight, the endpoint asked us to
 * wait, or there is no usable token. The display falls back to whichever source
 * is freshest in all of those cases.
 */
function maybeFetchRemote(name) {
    if (!config().get('useApi', true) || fetchInFlight.has(name)) {
        return;
    }
    const intervalMs = Math.max(60, config().get('apiIntervalSeconds', 180)) * 1000;
    const state = remoteState(name);
    const now = Date.now();
    if (state.blockedUntil > now) {
        return;
    }
    if (state.fetchedAt && now - state.fetchedAt < intervalMs) {
        return;
    }
    if (state.claimedAt && now - state.claimedAt < CLAIM_TIMEOUT_MS) {
        return;
    }
    const headers = PROVIDERS[name].credentials();
    if (!headers) {
        return;
    }
    fetchInFlight.add(name);
    // Claim first: a second window entering this function now backs off instead
    // of firing its own request at the same instant.
    writeRemoteState(name, Object.assign({}, state, { claimedAt: now }));
    fetchUsage(name, headers).then((result) => {
        const next = remoteState(name);
        delete next.claimedAt;
        if (result.error) {
            next.blockedUntil = Date.now()
                + (result.retryAfterMs === undefined ? DEFAULT_BACKOFF_MS : result.retryAfterMs);
            next.error = result.error;
        } else {
            next.windows = result.windows;
            next.plan = result.plan;
            next.fetchedAt = Date.now();
            delete next.blockedUntil;
            delete next.error;
        }
        writeRemoteState(name, next);
        fetchInFlight.delete(name);
        refresh();
    });
}

function readRemoteSource(name) {
    const state = remoteState(name);
    if (!state.fetchedAt || !state.windows || !state.windows.length) {
        return null;
    }
    return {
        windows: state.windows,
        plan: state.plan,
        age: (Date.now() - state.fetchedAt) / 60000,
        origin: 'usage API',
        source: PROVIDERS[name].cache,
        note: state.error,
    };
}

function readStatuslineSource() {
    const raw = readJsonFile(CLAUDE_CACHE);
    if (!raw) {
        return null;
    }
    const pick = (block, label) => (block && typeof block.used_percentage === 'number'
        ? { label, percent: block.used_percentage, resetsAt: block.resets_at }
        : null);
    const windows = [pick(raw.five_hour, '5h'), pick(raw.seven_day, '7d')].filter(Boolean);
    if (!windows.length) {
        return null;
    }
    return {
        windows,
        age: ageMinutes(CLAUDE_CACHE),
        origin: 'statusline cache',
        source: CLAUDE_CACHE,
    };
}

/** Pick the freshest source for a provider.
 *
 * The API wins while it is reachable; the local file wins when it is the only
 * thing still being updated. Comparing by age rather than preferring one
 * outright means a 429 backoff degrades to the local reading automatically.
 */
function readProvider(name, localSource, emptyMessage) {
    maybeFetchRemote(name);
    const candidates = [readRemoteSource(name), localSource()]
        .filter(Boolean)
        .sort((a, b) => a.age - b.age);
    return candidates.length ? candidates[0] : { error: emptyMessage };
}

function readClaude() {
    return readProvider('claude', readStatuslineSource,
        `no usage data in ${CLAUDE_REMOTE} or ${CLAUDE_CACHE}`);
}

function newestRollouts(limit) {
    const found = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (error) {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.jsonl')) {
                try {
                    found.push({ file: full, mtime: fs.statSync(full).mtimeMs });
                } catch (error) {
                    // A rollout can vanish while Codex rotates files; skip it.
                }
            }
        }
    };
    walk(CODEX_SESSIONS);
    found.sort((a, b) => b.mtime - a.mtime);
    return found.slice(0, limit);
}

function readTail(file) {
    const handle = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(handle).size;
        const length = Math.min(size, TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        fs.readSync(handle, buffer, 0, length, size - length);
        return buffer.toString('utf8');
    } finally {
        fs.closeSync(handle);
    }
}

function readCodex() {
    return readProvider('codex', readCodexRollouts,
        `no usage data in ${CODEX_REMOTE} or ${CODEX_SESSIONS}`);
}

/** Codex usage as recorded in the newest rollout transcripts.
 *
 * The local counterpart to Claude's statusline cache: it only moves when Codex
 * itself runs, so it goes stale the moment the tool sits idle. Kept as the
 * fallback for when the API is unreachable or the login has lapsed.
 */
function readCodexRollouts() {
    const candidates = newestRollouts(ROLLOUTS_TO_TRY);
    if (!candidates.length) {
        return null;
    }
    for (const candidate of candidates) {
        let text;
        try {
            text = readTail(candidate.file);
        } catch (error) {
            continue;
        }
        const lines = text.split('\n');
        for (let i = lines.length - 1; i >= 0; i -= 1) {
            const line = lines[i];
            if (!line.includes('"rate_limits"')) {
                continue;
            }
            let parsed;
            try {
                parsed = JSON.parse(line);
            } catch (error) {
                // The first line of a tail read is usually truncated.
                continue;
            }
            const limits = parsed && parsed.payload && parsed.payload.rate_limits;
            if (!limits) {
                continue;
            }
            const windows = [limits.secondary, limits.primary]
                .filter((w) => w && typeof w.used_percent === 'number')
                .map((w) => ({
                    percent: w.used_percent,
                    resetsAt: w.resets_at,
                    label: w.window_minutes ? describeWindow(w.window_minutes) : '?',
                }));
            if (!windows.length) {
                continue;
            }
            return {
                windows,
                plan: limits.plan_type,
                age: (Date.now() - candidate.mtime) / 60000,
                origin: 'rollout transcript',
                source: candidate.file,
            };
        }
    }
    return null;
}

function describeWindow(minutes) {
    if (minutes % 1440 === 0) {
        return `${minutes / 1440}d`;
    }
    if (minutes % 60 === 0) {
        return `${minutes / 60}h`;
    }
    return `${minutes}m`;
}

// ----------------------------------------------------------------- attribution
//
// "What's contributing to your limits usage?" — the breakdown Claude Code's own
// View usage panel shows, recomputed here from the same source it uses.
//
// Claude Code tags every assistant record it writes to
// ~/.claude/projects/**/*.jsonl with whatever was in play for that request
// (attributionSkill / attributionAgent / attributionPlugin /
// attributionMcpServer) alongside that request's token counts. The panel groups
// those records by tag and reports each group's share of the weighted total.
//
// The weights, the model tiers, the rounding, the drop-zero rule, and the
// "records carrying an agent are keyed by their skill" quirk are all reproduced
// from the shipped implementation rather than invented here, so the numbers
// agree with the ones Claude Code prints. Change these only against that
// implementation — a different weight silently produces a different ranking.
//
// No conversation content is read: only timestamps, token counts, the model
// name, and the four attribution tags.

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const COST_WEIGHTS = { cached: 1, uncached: 10, cacheCreate: 12.5, output: 50 };
const MODEL_TIERS = [['fable', 10], ['opus', 5], ['haiku', 1]];
const DEFAULT_MODEL_TIER = 3;
// Same 4 MiB tail Claude Code reads. A transcript longer than this only loses
// its oldest records, which are the ones most likely to predate the window.
const SCAN_TAIL_BYTES = 4 * 1024 * 1024;
const ATTRIBUTION_TTL_MS = 60000;

function modelTier(model) {
    const name = String(model || '').toLowerCase();
    for (const [needle, tier] of MODEL_TIERS) {
        if (name.includes(needle)) {
            return tier;
        }
    }
    return DEFAULT_MODEL_TIER;
}

/** Window length in ms from a rate-limit label such as `5h` or `7d`. */
function windowMillis(label) {
    const match = /^(\d+)([mhd])$/.exec(String(label || ''));
    if (!match) {
        return null;
    }
    return Number(match[1]) * { m: 60000, h: 3600000, d: 86400000 }[match[2]];
}

/** Transcripts that could hold a record inside the window.
 *
 * The mtime test is what keeps this cheap: a 5h window usually leaves a handful
 * of files out of thousands, and no file that has not been written since the
 * window opened can contain a record inside it.
 */
async function transcriptFiles(sinceMs) {
    const found = [];
    const walk = async (dir) => {
        let entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch (error) {
            return;
        }
        await Promise.all(entries.map(async (entry) => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(full);
                return;
            }
            if (!entry.name.endsWith('.jsonl')) {
                return;
            }
            try {
                if ((await fsp.stat(full)).mtimeMs >= sinceMs) {
                    found.push(full);
                }
            } catch (error) {
                // A transcript can be rotated away mid-walk; skip it.
            }
        }));
    };
    await walk(PROJECTS_DIR);
    return found;
}

async function readTailAsync(file) {
    const handle = await fsp.open(file, 'r');
    try {
        const size = (await handle.stat()).size;
        const length = Math.min(size, SCAN_TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        return buffer.toString('utf8');
    } finally {
        await handle.close();
    }
}

async function scanAttribution(sinceMs) {
    const groups = {
        skills: new Map(), agents: new Map(), plugins: new Map(), mcpServers: new Map(),
    };
    const add = (map, key, cost) => {
        if (key) {
            map.set(key, (map.get(key) || 0) + cost);
        }
    };
    let totalCost = 0;
    let requestCount = 0;
    const sessions = new Set();

    for (const file of await transcriptFiles(sinceMs)) {
        // The per-file work below is synchronous and a transcript can be several
        // MB, so hand the event loop back between files. Without this the
        // extension host stalls for the whole scan and the window stops painting.
        await new Promise((resolve) => setImmediate(resolve));
        let text;
        try {
            text = await readTailAsync(file);
        } catch (error) {
            continue;
        }
        for (const line of text.split('\n')) {
            // Two cheap rejects before JSON.parse: parsing every line of a
            // multi-MB transcript is what would make this too slow for a click.
            if (line.indexOf('"type":"assistant"') < 0 || line.indexOf('"usage":{') < 0) {
                continue;
            }
            const stampAt = line.indexOf('"timestamp":"');
            if (stampAt >= 0) {
                const early = Date.parse(line.slice(stampAt + 13, stampAt + 37));
                if (!Number.isNaN(early) && early < sinceMs) {
                    continue;
                }
            }
            let record;
            try {
                record = JSON.parse(line);
            } catch (error) {
                // The first line of a tail read is usually cut mid-object.
                continue;
            }
            const stamp = Date.parse(record.timestamp);
            if (Number.isNaN(stamp) || stamp < sinceMs) {
                continue;
            }
            const usage = (record.message || {}).usage;
            if (!usage) {
                continue;
            }
            const cached = usage.cache_read_input_tokens || 0;
            const cacheCreate = usage.cache_creation_input_tokens || 0;
            const uncached = usage.input_tokens || 0;
            const output = usage.output_tokens || 0;
            if (cached + cacheCreate + uncached + output === 0) {
                continue;
            }
            const cost = (cached * COST_WEIGHTS.cached
                + uncached * COST_WEIGHTS.uncached
                + cacheCreate * COST_WEIGHTS.cacheCreate
                + output * COST_WEIGHTS.output) * modelTier((record.message || {}).model);
            totalCost += cost;
            requestCount += 1;
            if (record.sessionId) {
                sessions.add(record.sessionId);
            }
            // Verbatim from the shipped implementation: a record carrying an
            // agent is filed under Subagents, but keyed by its skill whenever it
            // has one. Looks like a slip; kept so the two views agree.
            if (record.attributionAgent) {
                add(groups.agents, record.attributionSkill || record.attributionAgent, cost);
            } else {
                add(groups.skills, record.attributionSkill, cost);
            }
            add(groups.plugins, record.attributionPlugin, cost);
            add(groups.mcpServers, record.attributionMcpServer, cost);
        }
    }

    const share = (map) => (totalCost === 0 ? [] : [...map.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, cost]) => ({ name, pct: Math.round(cost / totalCost * 100) }))
        // Claude Code drops anything that rounds to 0%, so a long tail of
        // one-request skills does not bury the entries that matter.
        .filter((entry) => entry.pct > 0));

    return {
        totalCost,
        requestCount,
        sessionCount: sessions.size,
        skills: share(groups.skills),
        agents: share(groups.agents),
        plugins: share(groups.plugins),
        mcpServers: share(groups.mcpServers),
    };
}

// One scan per window length, reused across rapid clicks and the panel's own
// refresh button. Keyed by window so 5h and 7d never overwrite each other.
const attributionCache = new Map();

function attributionFor(windowMs, force) {
    const key = String(windowMs);
    const hit = attributionCache.get(key);
    if (!force && hit && Date.now() - hit.at < ATTRIBUTION_TTL_MS) {
        return hit.promise;
    }
    const promise = scanAttribution(Date.now() - windowMs);
    attributionCache.set(key, { at: Date.now(), promise });
    return promise;
}

/** Lines describing how fast the remaining quota may be spent.
 *
 * Answers "if I spread what is left evenly until the window resets, how much
 * can I use per hour and per day" - the number that actually decides whether to
 * keep going now or wait for the reset.
 */
function pacingLines(label, percent, resetsAt) {
    if (typeof percent !== 'number' || !resetsAt) {
        return [];
    }
    const remaining = Math.max(0, 100 - percent);
    const hoursLeft = (resetsAt * 1000 - Date.now()) / 3600000;
    if (hoursLeft <= 0) {
        return [`  ${label} budget: window has expired`];
    }
    const perHour = remaining / hoursLeft;
    const days = hoursLeft / 24;
    const lines = [
        `  ${label} budget: ${remaining.toFixed(1)}% left over ${hoursLeft.toFixed(1)}h`,
        `    per hour: ${perHour.toFixed(2)}%`,
    ];
    // A per-day figure is only meaningful while more than a day remains.
    if (days >= 1) {
        lines.push(`    per day:  ${(perHour * 24).toFixed(1)}%`);
    }
    return lines;
}

/** The colour ramp statusline.py paints its dots with, reproduced exactly:
 * green at 0%, yellow around 50%, red at 100%.
 *
 * Kept byte-for-byte in step with the `gradient()` in
 * ~/.claude/scripts/statusline.py so the bar and the terminal status line never
 * disagree about how bad a number looks. Change one, change the other.
 */
function gradient(percent) {
    const pct = Math.min(100, Math.max(0, percent));
    const hex = (value) => value.toString(16).padStart(2, '0');
    const rgb = (r, g, b) => `#${hex(r)}${hex(g)}${hex(b)}`;
    if (pct < 50) {
        return rgb(Math.floor(pct * 5.1), 200, 80);
    }
    return rgb(255, Math.max(Math.floor(200 - (pct - 50) * 4), 0), 60);
}

/** One status bar entry per rate-limit window, addressed by a stable key.
 *
 * VS Code colours a status bar item as a whole - there is no way to tint one
 * span of its text. So a single item holding both 5h and 7d could only ever
 * carry one point on the ramp, and the calmer of the two numbers would be
 * painted with the worse one's colour. Giving every window its own item is what
 * makes "5h green, 7d red" expressible at all.
 *
 * Priorities are derived from the group and index rather than a running
 * counter, so an entry keeps its place even across a refresh where an earlier
 * group was missing or in its error state.
 */
const items = new Map();
const LAMP = '●';

function windowItem(key, priority) {
    let item = items.get(key);
    if (!item) {
        item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, priority);
        items.set(key, item);
    }
    return item;
}

function muted() {
    return new vscode.ThemeColor('descriptionForeground');
}

/** Paint one item. `color` is passed in rather than derived here because the
 * logo and the reading beside it are deliberately coloured differently. */
function paint(key, priority, text, tooltip, color, target) {
    const item = windowItem(key, priority);
    item.text = text;
    item.tooltip = tooltip;
    // Each entry opens the panel on its own window, so clicking 5h and clicking
    // 7d are two different questions rather than one shared dump.
    item.command = {
        command: 'aiUsageStatus.showDetails',
        title: 'AI Usage: Show Details',
        arguments: [target],
    };
    // No background colour: VS Code overrides the foreground whenever one is
    // set, which would blank out the ramp exactly where it matters most.
    item.backgroundColor = undefined;
    item.color = color;
    item.show();
    return item;
}

/** Render one group (Claude, Codex) as one item per window it reports.
 *
 * Every window carries the tool's logo, not just the first: the windows are
 * separate status bar items and VS Code is free to reorder or wrap them, so an
 * icon-less 7d entry would be left with nothing saying which tool it belongs to.
 *
 * The logo therefore takes the usage ramp along with the reading. Leaving the
 * mark uncoloured would mean splitting each window into two items - VS Code
 * tints an item as a whole and cannot colour one span of its text - and that
 * pays a gap between the logo and its own number. One item per window, one
 * colour, is the trade that was chosen.
 *
 * The `(stale)` marker stays on the last window, where it reads as a note about
 * the reading as a whole.
 */
function paintGroup(prefix, basePriority, icon, windows, tooltip, stale, live) {
    windows.forEach((entry, index) => {
        const key = `${prefix}:${index}`;
        const tail = stale && index === windows.length - 1 ? ' (stale)' : '';
        paint(key, basePriority - index,
            `${icon} ${entry.label} ${LAMP} ${Math.round(entry.percent)}%`
                + `${resetSuffix(entry.resetsAt)}${tail}`,
            tooltip, stale ? muted() : gradient(entry.percent),
            { provider: prefix, label: entry.label });
        live.add(key);
    });
}

// VS Code's own editor status occupies 100.1 - 100.8 (language mode, EOL,
// encoding, indentation, selection, input mode, tab focus, column selection).
// Both groups must stay on the same side of that band or the file position and
// encoding indicators get dealt into the middle of the usage row. Sitting below
// it keeps the row at the right-hand end, where it was before the split into
// per-window entries. Claude is given four slots so adding a window later does
// not push it up into the reserved band.
/** The tooltip shared by every entry of a group: the exact percentages, the
 * pacing budget, and - the part that matters once two sources exist - which one
 * the numbers actually came from and how old they are.
 */
function describeReading(title, reading) {
    const lines = [title];
    for (const entry of reading.windows) {
        lines.push(`  ${entry.label}: ${entry.percent.toFixed(1)}% used, `
            + `resets ${formatReset(entry.resetsAt)}`);
    }
    // Pace against the widest window, which is the weekly one.
    const widest = reading.windows.slice()
        .sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0];
    if (widest) {
        const pacing = pacingLines(widest.label, widest.percent, widest.resetsAt);
        if (pacing.length) {
            lines.push('', ...pacing);
        }
    }
    lines.push('', `source: ${reading.origin} (${reading.source})`,
        `updated ${reading.age.toFixed(0)} min ago`);
    if (reading.note) {
        // Shown even while the reading is good: it explains why the API is not
        // the source right now.
        lines.push(`last API attempt: ${reading.note}`);
    }
    return lines.join('\n');
}

const CLAUDE_PRIORITY = 100;
const CODEX_PRIORITY = 96;

// The logo font is a file the user keeps outside the repository, so a build may lack it.
// Without it the entries are labelled with the product names.
const HAS_ICON_FONT = fs.existsSync(path.join(__dirname, 'vendored-modules', 'icons', 'ai-usage.woff'));
const CLAUDE_MARK = (HAS_ICON_FONT ? '$(ai-usage-claude)' : 'Claude');
const CODEX_MARK = (HAS_ICON_FONT ? '$(ai-usage-codex)' : 'Codex');

function refresh() {
    // Entries not repainted this pass are hidden rather than disposed, so a
    // window that comes back (a Codex rollout reappearing) reuses its place.
    const live = new Set();

    if (config().get('showClaude', true)) {
        const claude = readClaude();
        lastReadings.claude = claude;
        if (claude.error) {
            // The unavailable state stays one item: there is no reading to
            // colour, so the logo has nothing to be kept apart from.
            paint('claude:error', CLAUDE_PRIORITY, CLAUDE_MARK + ' --',
                `Claude usage unavailable\n${claude.error}`, muted(),
                { provider: 'claude' });
            live.add('claude:error');
        } else {
            const stale = claude.age > config().get('stalenessMinutes', 30);
            const tip = describeReading('Claude Code rate limits', claude);
            paintGroup('claude', CLAUDE_PRIORITY, CLAUDE_MARK, claude.windows,
                tip, stale, live);
        }
    }

    if (config().get('showCodex', true)) {
        const codex = readCodex();
        lastReadings.codex = codex;
        if (codex.error) {
            paint('codex:error', CODEX_PRIORITY, CODEX_MARK + ' --',
                `Codex usage unavailable\n${codex.error}`, muted(),
                { provider: 'codex' });
            live.add('codex:error');
        } else {
            const stale = codex.age > config().get('stalenessMinutes', 30);
            const tip = describeReading(
                `Codex rate limits${codex.plan ? ` (${codex.plan})` : ''}`, codex);
            paintGroup('codex', CODEX_PRIORITY, CODEX_MARK, codex.windows, tip, stale, live);
        }
    }

    for (const [key, item] of items) {
        if (!live.has(key)) {
            item.hide();
        }
    }
}

// ---------------------------------------------------------------- details panel
//
// A webview panel rather than a modal message: the reading is something to keep
// open while working, and a modal blocks every other command in the window until
// it is dismissed. The panel is also the only surface with room for the
// attribution breakdown, which does not fit in a message box.
//
// One panel is reused for every click. Clicking 5h and clicking 7d re-render the
// same tab against a different window instead of stacking tabs.

let detailsPanel;
let detailsTarget;

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
}

function makeNonce() {
    let text = '';
    for (let i = 0; i < 32; i += 1) {
        text += Math.floor(Math.random() * 36).toString(36);
    }
    return text;
}

function limitRow(entry, active) {
    const width = Math.min(100, Math.max(0, entry.percent));
    return `<div class="row${active ? ' active' : ''}">
        <span class="win">${escapeHtml(entry.label)}</span>
        <span class="track"><span class="fill" style="width:${width}%;background:${gradient(entry.percent)}"></span></span>
        <span class="pct">${entry.percent.toFixed(1)}%</span>
        <span class="reset">resets ${escapeHtml(formatReset(entry.resetsAt))}</span>
    </div>`;
}

/** One attribution group (Skills, Subagents, …).
 *
 * Bars are scaled to the largest entry rather than to 100%, because a healthy
 * spread puts everything under 15% and a 100%-scaled bar would render every row
 * as the same invisible sliver. The number beside it is still the real share.
 */
function attributionGroup(title, entries, prefix) {
    if (!entries.length) {
        return '';
    }
    const limit = Math.max(1, config().get('attributionRows', 8));
    const shown = entries.slice(0, limit);
    const hidden = entries.length - shown.length;
    const top = shown[0].pct || 1;
    const rows = shown.map((entry) => {
        const name = `${prefix || ''}${entry.name}`;
        return `<div class="arow">
            <span class="aname" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
            <span class="track"><span class="fill accent" style="width:${Math.max(2, entry.pct / top * 100)}%"></span></span>
            <span class="apct">${entry.pct}%</span>
        </div>`;
    }).join('');
    return `<div class="group">
        <div class="grouphead"><span>${escapeHtml(title)}</span><span class="unit">% of usage</span></div>
        ${rows}
        ${hidden > 0 ? `<div class="more">… ${hidden} more</div>` : ''}
    </div>`;
}

function attributionSection(state) {
    if (state.provider !== 'claude') {
        return `<p class="caption">Attribution is recorded by Claude Code only —
            Codex transcripts carry no equivalent tag.</p>`;
    }
    if (!state.windowMs) {
        return '<p class="caption">No window selected.</p>';
    }
    const scope = `Last ${escapeHtml(state.label)} · approximate, computed from local
        sessions on this machine — other devices and claude.ai are not included.`;
    if (!state.attribution) {
        return `<p class="caption">${scope}</p><p class="caption">Scanning transcripts…</p>`;
    }
    const groups = attributionGroup('Skills', state.attribution.skills, '/')
        + attributionGroup('Subagents', state.attribution.agents, '')
        + attributionGroup('Plugins', state.attribution.plugins, '')
        + attributionGroup('MCP servers', state.attribution.mcpServers, '');
    const footer = `${state.attribution.requestCount} requests ·
        ${state.attribution.sessionCount} sessions in this window`;
    return `<p class="caption">${scope}</p>`
        + (groups || `<p class="caption">No attribution data in this window —
            it accumulates as skills, subagents, plugins and MCP servers are used.</p>`)
        + `<p class="caption">${footer}</p>`;
}

function detailsHtml(state) {
    const nonce = makeNonce();
    const reading = state.reading;
    const title = state.provider === 'codex' ? 'Codex' : 'Claude Code';
    let body;
    if (!reading) {
        body = '<p class="caption">No reading yet.</p>';
    } else if (reading.error) {
        body = `<p class="error">${escapeHtml(reading.error)}</p>`;
    } else {
        const widest = reading.windows.slice()
            .sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0];
        const pacing = widest
            ? pacingLines(widest.label, widest.percent, widest.resetsAt) : [];
        body = `<div class="limits">
                ${reading.windows.map((entry) => limitRow(entry, entry.label === state.label)).join('')}
            </div>
            ${pacing.length ? `<pre class="pacing">${escapeHtml(pacing.join('\n').replace(/^ +/gm, ''))}</pre>` : ''}
            <p class="caption">source: ${escapeHtml(reading.origin)} ·
                updated ${reading.age.toFixed(0)} min ago${reading.plan ? ` · plan ${escapeHtml(reading.plan)}` : ''}</p>
            ${reading.note ? `<p class="caption">last API attempt: ${escapeHtml(reading.note)}</p>` : ''}
            <h2>What's contributing to your limits usage?</h2>
            ${attributionSection(state)}`;
    }
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
        background: var(--vscode-editor-background); padding: 12px 16px; font-size: 13px; }
    h1 { font-size: 15px; margin: 0 0 2px; font-weight: 600; }
    h2 { font-size: 13px; margin: 20px 0 6px; font-weight: 600; }
    .sub { color: var(--vscode-descriptionForeground); margin: 0 0 14px; }
    .caption { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 6px 0; }
    .error { color: var(--vscode-errorForeground); }
    .row, .arow { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
    .row.active { font-weight: 600; }
    .win { width: 34px; flex: none; }
    .aname { width: 190px; flex: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .track { flex: 1 1 auto; min-width: 60px; height: 6px; border-radius: 3px;
        background: var(--vscode-editorWidget-border, rgba(127,127,127,.25)); overflow: hidden; }
    .fill { display: block; height: 100%; border-radius: 3px; }
    .fill.accent { background: var(--vscode-textLink-foreground); }
    .pct { width: 54px; flex: none; text-align: right; font-variant-numeric: tabular-nums; }
    .apct { width: 40px; flex: none; text-align: right; font-variant-numeric: tabular-nums; }
    .reset { width: 210px; flex: none; color: var(--vscode-descriptionForeground); font-size: 12px; }
    .pacing { font-family: var(--vscode-editor-font-family); font-size: 12px;
        color: var(--vscode-descriptionForeground); margin: 10px 0 0; white-space: pre-wrap; }
    .group { margin: 12px 0; }
    .grouphead { display: flex; justify-content: space-between; font-weight: 600;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(127,127,127,.3));
        padding-bottom: 3px; margin-bottom: 4px; }
    .unit, .more { color: var(--vscode-descriptionForeground); font-weight: 400; font-size: 12px; }
    .more { padding: 2px 0; }
    button { font: inherit; color: var(--vscode-button-foreground);
        background: var(--vscode-button-background); border: none; border-radius: 2px;
        padding: 4px 12px; cursor: pointer; margin-top: 16px; }
    button:hover { background: var(--vscode-button-hoverBackground); }
</style>
</head>
<body>
<h1>${escapeHtml(title)}${state.label ? ` · ${escapeHtml(state.label)} window` : ''}</h1>
<p class="sub">Rate limit usage${state.label ? ` — the ${escapeHtml(state.label)} entry you clicked is highlighted` : ''}</p>
${body}
<button id="refresh">Refresh</button>
<script nonce="${nonce}">
    const vscodeApi = acquireVsCodeApi();
    document.getElementById('refresh').addEventListener('click', () => {
        vscodeApi.postMessage({ type: 'refresh' });
    });
</script>
</body>
</html>`;
}

function renderDetails(force) {
    const provider = detailsTarget.provider;
    const reading = lastReadings[provider];
    const label = detailsTarget.label
        || (reading && reading.windows && reading.windows.length ? reading.windows[0].label : undefined);
    const windowMs = provider === 'claude' ? windowMillis(label) : null;
    const state = { provider, label, windowMs, reading, attribution: null };

    detailsPanel.title = `AI Usage · ${provider === 'codex' ? 'Codex' : 'Claude'}${label ? ` ${label}` : ''}`;
    detailsPanel.webview.html = detailsHtml(state);

    if (!windowMs) {
        return;
    }
    // The scan is off the render path on purpose: the limits are on screen
    // immediately and the breakdown fills in when the transcripts have been read.
    attributionFor(windowMs, force).then((attribution) => {
        if (!detailsPanel || detailsTarget.provider !== provider || detailsTarget.label !== label) {
            return;
        }
        detailsPanel.webview.html = detailsHtml(Object.assign({}, state, { attribution }));
    }, () => {
        // A failed scan leaves the limits on screen; the caption still reads
        // "Scanning transcripts…", which the Refresh button can clear.
    });
}

function openDetails(target) {
    refresh();
    const provider = target && target.provider === 'codex' ? 'codex' : 'claude';
    detailsTarget = { provider, label: target && target.label };

    if (!detailsPanel) {
        detailsPanel = vscode.window.createWebviewPanel(
            'aiUsageStatus.details',
            'AI Usage',
            // preserveFocus keeps the caret where it was: clicking the status bar
            // should not steal focus out of the terminal or the editor.
            { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
            { enableScripts: true, retainContextWhenHidden: true }
        );
        detailsPanel.onDidDispose(() => { detailsPanel = undefined; });
        detailsPanel.webview.onDidReceiveMessage((message) => {
            if (message && message.type === 'refresh' && detailsPanel) {
                refresh();
                renderDetails(true);
            }
        });
    } else {
        detailsPanel.reveal(detailsPanel.viewColumn, true);
    }
    renderDetails(false);
}

function restartTimer() {
    if (timer) {
        clearInterval(timer);
    }
    const seconds = Math.max(5, config().get('refreshSeconds', 60));
    timer = setInterval(refresh, seconds * 1000);
}

function disposeItems() {
    for (const item of items.values()) {
        item.dispose();
    }
    items.clear();
}

function activate(context) {
    // Items are created lazily by refresh(), once it knows which windows each
    // tool actually reports.
    context.subscriptions.push({ dispose: disposeItems });

    context.subscriptions.push(
        vscode.commands.registerCommand('aiUsageStatus.refresh', refresh),
        vscode.commands.registerCommand('aiUsageStatus.showDetails', openDetails),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('aiUsageStatus')) {
                restartTimer();
                refresh();
            }
        })
    );

    refresh();
    restartTimer();
    context.subscriptions.push({ dispose: () => timer && clearInterval(timer) });
}

function deactivate() {
    if (timer) {
        clearInterval(timer);
    }
}

module.exports = { activate, deactivate };
