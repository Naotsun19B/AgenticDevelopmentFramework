'use strict';

/** The loopback listener Claude Code's HTTP hook posts to, and the arbitration
 * that decides which VS Code window owns it.
 *
 * Every window runs this extension, and only one of them can hold the port. The
 * first to bind becomes the owner and does the tracking; the others confirm
 * over /health that the socket belongs to this extension rather than to some
 * unrelated program, then read the owner's aggregate over /v1/state so they
 * display the same thing. When the owner's window closes, the socket goes with
 * it and whichever secondary retries next takes over - the OS guarantees only
 * one of them succeeds, so no extra coordination is needed.
 *
 * The listener binds 127.0.0.1 and never 0.0.0.0. Nothing here is reachable
 * from another machine.
 */

const http = require('http');

const { Repeater } = require('../util/timers');

const IDENTITY = 'naotsun.claude-status-monitor';
const HOOK_PATH = '/v1/claude-hook';
const HEALTH_PATH = '/health';
const STATE_PATH = '/v1/state';

// A hook payload is a few kilobytes. Anything approaching this is not one.
const MAX_HOOK_BODY_BYTES = 256 * 1024;
const OWNERSHIP_RETRY_MS = 15000;
const REMOTE_POLL_MS = 5000;
const LOCAL_REQUEST_TIMEOUT_MS = 1500;

/** GET a small JSON document from the loopback listener. Resolves null on any
 * failure, because every failure means the same thing here: not our socket, or
 * not there any more. */
function getLoopbackJson(port, path) {
    return new Promise((resolve) => {
        const request = http.get(
            { hostname: '127.0.0.1', port, path, headers: { Accept: 'application/json' } },
            (response) => {
                if (response.statusCode !== 200) {
                    response.resume();
                    resolve(null);
                    return;
                }
                let body = '';
                let size = 0;
                response.setEncoding('utf8');
                response.on('data', (chunk) => {
                    size += chunk.length;
                    if (size > MAX_HOOK_BODY_BYTES) {
                        request.destroy();
                        return;
                    }
                    body += chunk;
                });
                response.on('end', () => {
                    try {
                        resolve(JSON.parse(body));
                    } catch (error) {
                        resolve(null);
                    }
                });
                response.on('error', () => resolve(null));
            }
        );
        request.setTimeout(LOCAL_REQUEST_TIMEOUT_MS, () => request.destroy());
        request.on('error', () => resolve(null));
    });
}

function sendJson(response, statusCode, payload) {
    const body = JSON.stringify(payload);
    response.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
    });
    response.end(body);
}

class HookServer {
    /**
     * @param {{
     *   port: number,
     *   version: string,
     *   tracker: import('./localHealthTracker').LocalHealthTracker,
     *   logger: object,
     *   onChange: () => void,
     * }} options
     */
    constructor(options) {
        this.port = options.port;
        this.version = options.version;
        this.tracker = options.tracker;
        this.logger = options.logger;
        this.onChange = options.onChange || (() => {});

        /** 'stopped' | 'owner' | 'secondary' | 'port_conflict' | 'unavailable' */
        this.status = 'stopped';
        this.server = null;
        /** The owner's aggregate, while this window is a secondary. */
        this.remoteSnapshot = null;
        this.acquiring = false;

        this.retryTimer = new Repeater(() => { this.acquire(); });
        this.pollTimer = new Repeater(() => { this.pollRemote(); });
    }

    setStatus(status, detail) {
        if (this.status === status) {
            return;
        }
        this.status = status;
        this.logger.info('local listener: ' + status + (detail ? ' (' + detail + ')' : ''));
        this.onChange();
    }

    /** Start listening, or fall in behind whoever already is. */
    async start() {
        await this.acquire();
    }

    /** Move to a different port; the caller changed the setting. */
    async setPort(port) {
        if (this.port === port) {
            return;
        }
        await this.stop();
        this.port = port;
        await this.start();
    }

    async acquire() {
        if (this.acquiring || this.server) {
            return;
        }
        this.acquiring = true;
        try {
            const bound = await this.bind();
            if (bound.ok) {
                this.server = bound.server;
                this.remoteSnapshot = null;
                this.pollTimer.stop();
                this.retryTimer.stop();
                this.setStatus('owner', 'port ' + this.port);
                return;
            }

            if (bound.reason === 'in-use') {
                const health = await getLoopbackJson(this.port, HEALTH_PATH);
                if (health && health.extension === IDENTITY) {
                    this.setStatus('secondary', 'owner pid ' + (health.pid || '?'));
                    this.pollTimer.setPeriod(REMOTE_POLL_MS);
                    this.pollRemote();
                } else {
                    // Some other program holds it. Retrying still makes sense -
                    // it may exit - but the tooltip has to say so meanwhile.
                    this.remoteSnapshot = null;
                    this.pollTimer.stop();
                    this.setStatus('port_conflict', 'port ' + this.port);
                }
            } else {
                this.remoteSnapshot = null;
                this.pollTimer.stop();
                this.setStatus('unavailable', bound.reason);
            }
            this.retryTimer.setPeriod(OWNERSHIP_RETRY_MS);
        } finally {
            this.acquiring = false;
        }
    }

    bind() {
        return new Promise((resolve) => {
            const server = http.createServer((request, response) => {
                this.handleRequest(request, response);
            });

            const onStartupError = (error) => {
                server.removeListener('listening', onListening);
                resolve({ ok: false, reason: error.code === 'EADDRINUSE' ? 'in-use' : (error.message || 'bind failed') });
            };
            const onListening = () => {
                server.removeListener('error', onStartupError);
                // From here on an error is a runtime fault rather than a lost
                // race, so hand it back to the acquire loop instead of resolving.
                server.on('error', (error) => {
                    this.logger.error('local listener failed', error);
                    this.dropServer();
                    this.retryTimer.setPeriod(OWNERSHIP_RETRY_MS);
                    this.setStatus('unavailable', error.message);
                });
                resolve({ ok: true, server });
            };

            server.once('error', onStartupError);
            server.once('listening', onListening);
            server.listen(this.port, '127.0.0.1');
        });
    }

    handleRequest(request, response) {
        const path = String(request.url || '').split('?')[0];

        if (request.method === 'GET' && path === HEALTH_PATH) {
            sendJson(response, 200, { extension: IDENTITY, version: this.version, pid: process.pid });
            return;
        }
        if (request.method === 'GET' && path === STATE_PATH) {
            sendJson(response, 200, this.tracker.getSnapshot(Date.now()));
            return;
        }
        if (request.method === 'POST' && path === HOOK_PATH) {
            this.readHook(request, response);
            return;
        }

        response.writeHead(404);
        response.end();
    }

    /** Read the payload, answer 204, then think about it.
     *
     * Claude Code waits for this response inside a one-second timeout, so the
     * handler must not do anything interesting before answering. Reading a few
     * kilobytes off loopback is fast; classifying it is not, comparatively, so
     * that happens after the socket is already closed.
     */
    readHook(request, response) {
        let body = '';
        let size = 0;
        let aborted = false;

        request.setEncoding('utf8');
        request.on('data', (chunk) => {
            if (aborted) {
                return;
            }
            size += chunk.length;
            if (size > MAX_HOOK_BODY_BYTES) {
                aborted = true;
                response.writeHead(413);
                response.end();
                request.destroy();
                return;
            }
            body += chunk;
        });
        request.on('error', () => { aborted = true; });
        request.on('end', () => {
            if (aborted) {
                return;
            }
            response.writeHead(204);
            response.end();
            setImmediate(() => this.consume(body));
        });
    }

    consume(body) {
        let payload;
        try {
            payload = JSON.parse(body);
        } catch (error) {
            this.logger.error('hook payload was not JSON');
            return;
        }
        if (!payload || typeof payload !== 'object') {
            return;
        }
        const outcome = this.tracker.handleEvent(payload, Date.now());
        // The outcome string is built from the error type alone, so this line
        // never carries prompt or transcript text.
        if (outcome.startsWith('detected') || outcome.startsWith('promoted') || outcome.startsWith('cleared')) {
            this.logger.info('hook ' + String(payload.hook_event_name) + ' -> ' + outcome);
        }
    }

    async pollRemote() {
        if (this.server) {
            return;
        }
        const snapshot = await getLoopbackJson(this.port, STATE_PATH);
        if (snapshot === null) {
            // The owner is gone, or the socket now belongs to something else.
            // Either way this window should try to take over immediately rather
            // than wait out the retry period.
            this.remoteSnapshot = null;
            this.pollTimer.stop();
            this.onChange();
            this.acquire();
            return;
        }
        const changed = JSON.stringify(this.remoteSnapshot) !== JSON.stringify(snapshot);
        this.remoteSnapshot = snapshot;
        if (changed) {
            this.onChange();
        }
    }

    dropServer() {
        if (this.server) {
            try {
                this.server.close();
            } catch (error) {
                // Closing a server that already failed is not worth reporting.
            }
            this.server = null;
        }
    }

    async stop() {
        this.retryTimer.stop();
        this.pollTimer.stop();
        this.dropServer();
        this.remoteSnapshot = null;
        this.setStatus('stopped');
    }

    dispose() {
        this.retryTimer.dispose();
        this.pollTimer.dispose();
        this.dropServer();
    }
}

module.exports = { HookServer, IDENTITY, HOOK_PATH, HEALTH_PATH, STATE_PATH, getLoopbackJson };
