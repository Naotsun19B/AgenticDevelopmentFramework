// The Paseo client an RPC or subscription handler receives stops working once the RPC has returned
// or the subscription is released. Work that outlives its handler must use the plugin's own client,
// `server.paseo`. Each case below ends a handler and then expects its background work to finish.
//
// The plugins are laid out in a scratch folder first, since what they take from the packs is only
// copied in when they are generated. The Paseo SDK and zod are replaced by stand-ins: the contracts
// are only passed around here, never used to check a value. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/server-client-lifetime.test.ts

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The repository root, three levels above this file's folder. */
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The tool that writes the plugins as the deploy generates them. */
const LAY_OUT_TOOL = path.join(REPOSITORY_ROOT, 'environments', 'paseo', 'tools', 'lay_out_plugins.py');

/** The command that starts Python: the one tests/run_all.py runs on, else `python`. */
const PYTHON = process.env.ADF_TEST_PYTHON || 'python';

/** The agent every case works on. */
const AGENT_ID = 'agent-1';

/** The workspace of that agent. */
const WORKSPACE_ID = 'workspace-1';

/** How long a case waits for background work before it fails. */
const WAIT_LIMIT_MS = 5 * 1000;

/** How many times faster than the wall clock the plugins' clock and timers run. */
const CLOCK_SPEED = 20;

/** What Paseo says when a handler's client is used too late. */
const EXPIRED_MESSAGE = 'Caller-scoped context.paseo cannot be used after its handler returned';

/** A module that stands in for the packages the plugins import. */
const STAND_IN_MODULE = `data:text/javascript,${encodeURIComponent(`
  const schema = new Proxy(function () {}, { get: () => schema, apply: () => schema });
  const definition = (contract) => contract;
  export { schema as z, definition as defineRpc, definition as defineSubscription, definition as defineSettings };
  export const spawnProcess = () => { throw new Error('no process is started here'); };
  export const terminateProcess = async () => {};
  export const execCommand = spawnProcess;
  export const createHostClient = () => { throw new Error('no daemon is running here'); };
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'zod' || specifier.startsWith('@getpaseo/')) {
      return { url: STAND_IN_MODULE, shortCircuit: true };
    }

    return nextResolve(specifier, context);
  },
});

/** The real timer and clock, for the test's own waits. */
const { setTimeout: realSetTimeout, setInterval: realSetInterval } = globalThis;
const realNow = Date.now;

// The plugins wait up to half a minute between steps; the order of events is what matters here.
const clockStartMs = realNow();
Date.now = () => clockStartMs + (realNow() - clockStartMs) * CLOCK_SPEED;
globalThis.setTimeout = ((callback: () => void, delayMs = 0) => (
  realSetTimeout(callback, delayMs / CLOCK_SPEED)
)) as typeof setTimeout;
globalThis.setInterval = ((callback: () => void, delayMs = 0) => (
  realSetInterval(callback, delayMs / CLOCK_SPEED)
)) as typeof setInterval;

/** A handler as a plugin registers it. */
type Handler = (input: unknown, context: Record<string, unknown>) => unknown;

/** A stand-in for the plugin host, which ends clients as Paseo does. */
class FakeHost {
  /** What the plugin did through a client that still worked, such as `run /clear`. */
  readonly calls: string[] = [];

  /** The chat's timeline, newest reply last. */
  timelineText = '';

  /** The provider of those agents. */
  provider = 'codex';

  /** The agents the daemon lists. */
  readonly agentIds: string[] = [AGENT_ID];

  /** The projects the daemon lists. */
  projects: readonly unknown[] = [];

  // The registered handlers, by contract name.
  private readonly handlers = new Map<string, Handler>();

  // The subscriptions opened, so stopping ends the ones still open.
  private readonly subscriptions: AbortController[] = [];

  // What the plugin asked to run when it stops.
  private cleanup: (() => void) | undefined;

  /** Loads a generated plugin and lets it register itself. */
  async start(pluginId: string): Promise<void> {
    const entry = path.join(scratchRoot, 'plugins', pluginId, 'index.server.ts');
    const { default: contribute } = await import(pathToFileURL(entry).href);
    this.cleanup = contribute({
      paseo: this.createClient(() => false),
      handle: (contract: { name: string }, handler: Handler) => this.handlers.set(contract.name, handler),
      addHook: () => () => {},
      registerSettings: () => ({ read: async () => ({ status: 'error', error: 'none' }) }),
      notifications: { send: async () => ({ status: 'sent' }) },
    });
  }

  /** Releases every subscription and stops the plugin. */
  stop(): void {
    for (const controller of this.subscriptions) {
      controller.abort();
    }

    this.cleanup?.();
  }

  /** Calls an RPC with a client that ends when the handler has answered. */
  async call(name: string, input: unknown): Promise<unknown> {
    let isExpired = false;
    try {
      return await this.handlerOf(name)(input, { paseo: this.createClient(() => isExpired) });
    } finally {
      isExpired = true;
    }
  }

  /** Subscribes with a client that ends on release. Returns the events pushed and the release. */
  subscribe(name: string, input: unknown): { events: unknown[]; release: () => void } {
    const controller = new AbortController();
    const events: unknown[] = [];
    this.subscriptions.push(controller);
    void this.handlerOf(name)(input, {
      paseo: this.createClient(() => controller.signal.aborted),
      signal: controller.signal,
      push: async (event: unknown) => {
        if (!controller.signal.aborted) {
          events.push(structuredClone(event));
        }
      },
    });

    return { events, release: () => controller.abort() };
  }

  private handlerOf(name: string): Handler {
    const handler = this.handlers.get(name);
    assert.ok(handler, `the plugin serves ${name}`);
    return handler;
  }

  // Every call goes through `use`, which refuses it once the client has ended. Each answer takes a
  // moment, so a handler that does not wait for its work returns before the work gets anywhere.
  private createClient(isExpired: () => boolean): unknown {
    const use = async <TResult>(call: string, result: TResult): Promise<TResult> => {
      if (isExpired()) {
        throw new Error(EXPIRED_MESSAGE);
      }

      await new Promise((resolve) => realSetTimeout(resolve, 5));
      this.calls.push(call);
      return result;
    };
    const agent = {
      id: AGENT_ID,
      workspaceId: WORKSPACE_ID,
      provider: this.provider,
      cwd: scratchRoot,
      status: 'idle',
      pendingPermissions: [],
      persistence: { sessionId: 'session-1' },
    };
    const page = () => ({
      entries: [{ item: { type: 'assistant_message', messageId: 'message-1', text: this.timelineText } }],
      hasOlder: false,
    });

    return {
      agents: {
        list: () => use('list agents', { entries: this.agentIds.map((id) => ({ agent: { ...agent, id } })) }),
        ref: () => ({
          refresh: () => use('refresh', { agent }),
          commands: () => use('commands', { error: null, commands: [{ name: 'clear' }, { name: 'pack:work' }] }),
          run: (text: string) => use(`run ${text}`, { status: 'idle', error: null }),
          send: (text: string) => use(`send ${text}`, undefined),
          reload: () => use('reload', undefined),
          timeline: { refetch: () => use('timeline', page()) },
        }),
      },
      workspaces: {
        list: () => use('list workspaces', { entries: [], pageInfo: { hasMore: false } }),
        create: () => use('create workspace', { id: 'workspace-2', setMetadata: async () => undefined }),
      },
      projects: {
        list: () => use('list projects', { projects: this.projects }),
        subscribe: () => () => {},
      },
    };
  }
}

/** Waits until the condition holds; fails with the description when it does not in time. */
async function waitFor(description: string, condition: () => boolean): Promise<void> {
  const deadlineMs = realNow() + WAIT_LIMIT_MS;
  while (!condition()) {
    assert.ok(realNow() < deadlineMs, `timed out waiting until ${description}`);
    await new Promise((resolve) => realSetTimeout(resolve, 20));
  }
}

// The scratch folder holding the generated plugins and the user data area they write to.
let scratchRoot = '';

before(() => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-paseo-lifetime-'));
  execFileSync(PYTHON, [LAY_OUT_TOOL, path.join(scratchRoot, 'plugins')], { stdio: 'inherit' });
  // Read by the plugins when they load, so nothing of the person's is touched.
  process.env.ADF_HOME = path.join(scratchRoot, 'adf');
  process.env.PASEO_HOME = path.join(scratchRoot, 'paseo');
  process.env.USERPROFILE = scratchRoot;
  process.env.HOME = scratchRoot;
  mkdirSync(process.env.PASEO_HOME, { recursive: true });
});

after(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

/** Starts a plugin on a host of its own and stops it with the case. */
async function startHost(
  context: { after(callback: () => void): void },
  pluginId: string,
  setUp: Partial<FakeHost> = {},
): Promise<FakeHost> {
  const host = Object.assign(new FakeHost(), setUp);
  await host.start(pluginId);
  context.after(() => host.stop());
  return host;
}

/** Writes a file of the user data area. */
function writeUserData(relativePath: string, content: unknown): void {
  const file = path.join(scratchRoot, 'adf', relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content), 'utf8');
}

describe('background work outlives the handler that started it', { concurrency: true }, () => {
  test('command-buttons sends every recommended command after answering the press', async (context) => {
    const lines = ['/clear', '/pack:work one'];
    const host = await startHost(context, 'command-buttons', {
      provider: 'claude',
      timelineText: ['【次の推奨コマンド】', '```', ...lines, '```'].join('\n'),
    });
    const press = { agentId: AGENT_ID, messageId: 'message-1' };
    const prepared = await host.call('command-buttons.prepare', { ...press, lines }) as { offer: { label: string } };
    const answer = await host.call('command-buttons.run', { ...press, label: prepared.offer.label });
    assert.deepEqual(answer, { isStarted: true, reason: null });

    const sentLines = () => host.calls.filter((call) => call.startsWith('run '));
    await waitFor('both commands ran', () => sentLines().length === lines.length);
    assert.deepEqual(sentLines(), lines.map((line) => `run ${line}`));
  });

  // Two apps watch the same list; the one that subscribed last closes first.
  const lists = [
    ['command-buttons', 'command-buttons.watch'],
    ['lr-status', 'lr-status.watch'],
    ['mcp-status', 'mcp-status.pill-agents-watch'],
  ] as const;
  for (const [pluginId, contractName] of lists) {
    test(`${pluginId} keeps ${contractName} going after the latest subscriber left`, async (context) => {
      const host = await startHost(context, pluginId);
      const remaining = host.subscribe(contractName, {});
      const leaving = host.subscribe(contractName, {});
      await waitFor('the first agent is listed', () => JSON.stringify(remaining.events).includes(AGENT_ID));
      leaving.release();
      host.agentIds.push('agent-2');
      await waitFor('the new agent is listed', () => JSON.stringify(remaining.events.at(-1)).includes('agent-2'));
    });
  }

  test('mcp-status finishes a check after answering the request', async (context) => {
    const host = await startHost(context, 'mcp-status');
    assert.deepEqual(await host.call('mcp-status.session-check', { agentId: AGENT_ID }), { isStarted: true });
    // Listing the agent and asking for its servers are the last things the check does here.
    const watching = host.subscribe('mcp-status.session-watch', { agentId: AGENT_ID });
    await waitFor('the check ended', () => (watching.events.at(-1) as { isChecking?: boolean })?.isChecking === false);
    assert.equal((watching.events.at(-1) as { error: string | null }).error, null);
  });

  test('mcp-status reloads the agent after answering the request', async (context) => {
    const host = await startHost(context, 'mcp-status');
    assert.deepEqual(await host.call('mcp-status.session-reload', { agentId: AGENT_ID }), { isStarted: true });
    await waitFor('the agent was reloaded', () => host.calls.includes('reload'));
  });

  test('auto-resume-status sends a scheduled post after its last request was answered', async (context) => {
    const nowIso = new Date().toISOString();
    writeUserData(`state/auto-resume/scheduled/${AGENT_ID}.json`, {
      agent_id: AGENT_ID,
      updated_at: nowIso,
      posts: [{
        id: 'post-1',
        text: 'continue please',
        due_at: nowIso,
        active_turn_behavior: 'queue',
        created_at: nowIso,
      }],
    });
    const host = await startHost(context, 'auto-resume-status');
    await host.call('auto-resume-status.cancel', { agentId: 'another-agent' });
    await host.call('auto-resume-status.usage-reset.lookup', { agentId: AGENT_ID });
    await waitFor('the post was sent', () => host.calls.includes('send continue please'));
  });

  test('unreal-tasks reads the workspaces before any app connects', async (context) => {
    const host = await startHost(context, 'unreal-tasks');
    await waitFor('the workspaces were listed', () => host.calls.includes('list workspaces'));
  });

  test('workspace-bootstrap gives a new project its workspace though the app closed meanwhile', async (context) => {
    writeUserData('state/paseo/workspace-bootstrap/known-projects.json', { projectIds: [] });
    const host = await startHost(context, 'workspace-bootstrap', {
      projects: [{ projectId: 'project-1', projectDisplayName: 'One', projectRootPath: 'C:/one' }],
    });
    const watching = host.subscribe('workspace-bootstrap.watch', {});
    await waitFor('the projects were listed', () => host.calls.includes('list projects'));
    watching.release();
    await waitFor('the workspace was created', () => host.calls.includes('create workspace'));
  });
});
