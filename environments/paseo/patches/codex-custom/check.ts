import { compileDirectoryPlugin } from "../packages/server/src/server/plugins/compiler-build.js";
import { PluginAgentClientRegistry } from "../packages/server/src/server/agent/plugin-provider.js";
import { CodexAppServerAgentClient } from "../packages/server/src/server/agent/providers/codex-app-server-agent.js";
import { evaluateBundle } from "../packages/server/src/server/plugins/bundle-evaluator.js";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolve } from "node:path";
import { existsSync, readFileSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from "node:os";
import { strict as assert } from "node:assert";
import pino from "pino";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";

/** Compare IDs without reading or printing any message body. */
async function check() {
  const timeout = setTimeout(() => {
    console.error("Provider check timed out");
    process.exit(1);
  }, 30000);
  const logger = pino({ level: "silent" });
  const { serverBundle } = await compileDirectoryPlugin(resolve(__dirname, 'plugin'), '0.22.1');
  assert(serverBundle);
  const registry = new PluginAgentClientRegistry(logger);
  const plugin = evaluateBundle(serverBundle);
  const registrations: ProviderRegistration[] = [];
  plugin({
    registerProvider(provider: ProviderRegistration) {
      registrations.push(provider);
    },
  } as PluginServerContext);
  registry.replace(registrations);
  assert.deepEqual(Object.keys(registry.definitions()), ['codex-custom']);
  const fixture = process.argv.includes("--fixture");
  const log = resolve(mkdtempSync(resolve(tmpdir(), "paseo-fixture-")), "calls.txt");
  const settings = fixture
    ? {
        command: {
          mode: "replace" as const,
          argv: [process.execPath, resolve(__dirname, 'fixture.cjs'), log],
        },
      }
    : undefined;
  const adapter = registry.definitions()['codex-custom'].createClient(logger, settings);
  assert(adapter);
  try {
    if (settings) {
      const installation = registrations[0].installation;
      assert(installation?.inspect && installation.checkForUpdates && installation.update);
      const [command, ...args] = settings.command.argv;
      const context = {
        launch: { command, args, resolved: true, env: { ...process.env } as Record<string, string> },
        signal: AbortSignal.timeout(5000),
      };
      const inspection = await installation.inspect(context);
      assert(inspection.status === 'installed' && inspection.version?.includes('0.177.4'));
      const result = await installation.update({ ...context, report() {} });
      assert.equal(result.status, 'succeeded');
      assert.equal(readFileSync(log + '.update', 'utf8'), 'update');
    }

    const native = new CodexAppServerAgentClient(logger, settings);
    const cwd = fixture ? process.cwd() : process.argv[2];
    const options = { cwd, limit: 50 };
    const a = await native.listImportableSessions(options);
    const b = await adapter.listImportableSessions!(options);
    const decode = (id: string) => JSON.parse(id.slice("plugin:".length)).data;
    console.log("Stock", a.length, "Plugin", b.length);
    assert.deepEqual(
      b.map((x) => decode(x.providerHandleId)).sort(),
      a.map((x) => x.providerHandleId).sort(),
    );
    console.log("Same thread IDs", a.length);
    if (process.argv.includes("--fixture")) {
      assert(await adapter.isAvailable!());
      const catalog = await adapter.fetchCatalog!({ scope: "global", force: false });
      assert(catalog.modes.length);
      assert.equal(b.length, 1);
      const session = await adapter.resumeSession(
        { provider: adapter.provider, sessionId: b[0].providerHandleId },
        { cwd },
      );
      const history = [];
      for await (const event of session.streamHistory()) history.push(event);
      assert(history.length > 0);
      const persisted = session.describePersistence();
      assert(persisted);
      await session.close();
      await adapter.archiveNativeSession!(persisted);
      const fresh = await adapter.createSession(
        { provider: adapter.provider, cwd },
        { agentId: 'fixture-agent', env: { PASEO_AGENT_ID: 'fixture-agent' } },
      );
      const statuses: string[] = [];
      const busyStatuses: string[] = [];
      const replies: string[] = [];
      fresh.subscribe((event) => {
        if (event.type !== 'provider_subagent') {
          return;
        }

        const child = event.event;
        if (child.type === 'upsert' && child.status) {
          const updates = (child.id.endsWith('000003') ? busyStatuses : statuses);
          updates.push(child.status);
        }

        if (child.type === 'timeline' && child.item.type === 'assistant_message') {
          replies.push(child.item.text);
        }
      });
      const result = await fresh.run("fixture question");
      assert(statuses.includes('running'));
      assert.equal(statuses.at(-1), 'completed');
      assert.deepEqual(replies, ['child reply']);
      assert.equal(busyStatuses.at(-1), 'running');
      assert.equal(result.finalText, "fixture reply");
      const first = fresh.describePersistence();
      assert(first);
      const original = decode(first.sessionId);
      const switched = await fresh.run('/clear\r\nfixture follow-up');
      assert.equal(busyStatuses.at(-1), 'canceled');
      assert.equal(statuses.at(-1), 'completed');
      const second = fresh.describePersistence();
      assert(second);
      const next = decode(second.sessionId);
      assert.notEqual(next.threadId, original);
      assert.equal(next.previous[0].threadId, original);
      const notice = `Codex switched to a new session: ${original} -> ${next.threadId}`;
      assert(switched.timeline.some((item) => item.type === 'assistant_message' && item.text === notice));
      await fresh.run('/clear');
      const latest = fresh.describePersistence();
      assert(latest);
      const empty = decode(latest.sessionId);
      assert.notEqual(empty.threadId, next.threadId);
      assert.equal(empty.previous.length, 2);
      await fresh.close();

      const reopened = await adapter.resumeSession(latest, { cwd });
      assert.equal(reopened.describePersistence()?.sessionId, latest.sessionId);
      const replay: string[] = [];
      const childReplay: string[] = [];
      for await (const event of reopened.streamHistory()) {
        if (
          event.type === 'provider_subagent' &&
          event.event.type === 'timeline' &&
          event.event.item.type === 'assistant_message'
        ) {
          childReplay.push(event.event.item.text);
        }

        if (event.type === 'timeline' && event.item.type === 'assistant_message') {
          replay.push(event.item.text);
        }
      }

      assert(replay.includes(notice));
      assert.deepEqual(childReplay, ['child reply']);
      assert(!replay.includes('child reply'));
      assert(replay.includes(`Codex switched to a new session: ${next.threadId} -> ${empty.threadId}`));
      writeFileSync(log + '.fail', '', 'utf8');
      await assert.rejects(reopened.run('/clear\nnever run'), /fixture start failure/);
      unlinkSync(log + '.fail');
      assert.equal(reopened.describePersistence()?.sessionId, latest.sessionId);
      await reopened.run('still here');
      const commands = await reopened.listCommands?.();
      assert(commands?.some((command) => command.name === 'fixture:check'));
      await reopened.run('/fixture:check');
      await reopened.run('/fixture:check "two words"\nsecond line');
      await reopened.close();
      const calls = readFileSync(log + '.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const turns = calls.filter((call) => call.method === 'turn/start');
      assert.deepEqual(
        turns.map((call) => call.params.threadId),
        [original, next.threadId, empty.threadId, empty.threadId, empty.threadId],
      );
      for (const [index, suffix] of ['', ' "two words"\nsecond line'].entries()) {
        const blocks = turns[index + 3].params.input;
        assert(blocks.some((block: { type: string; name?: string }) =>
          block.type === 'skill' && block.name === 'fixture:check'));
        assert.equal(blocks.find((block: { type: string }) => block.type === 'text').text, '$fixture:check' + suffix);
      }
      console.log('Autocomplete commands with and without arguments passed');
      assert.equal(turns[1].params.input[0].text, 'fixture follow-up');
      assert(!JSON.stringify(turns[1]).includes('fixture question'));
      assert.equal(turns[2].params.input[0].text, 'still here');
      assert(calls.some((call) => call.method === 'thread/inject_items' && call.params.threadId === empty.threadId));
      // Both the first server and the one started by /clear must identify the Paseo agent to shell tools.
      const launches = readFileSync(log + '.args', 'utf8').trim().split('\n');
      const identified = launches.filter((line) =>
        line.includes('shell_environment_policy.set.PASEO_AGENT_ID=\\"fixture-agent\\"'));
      assert.equal(identified.length, 3);
      console.log('Clear, follow-up, restart and failure isolation passed');
      assert(!readFileSync(log, "utf8").includes("thread/archive"));
      assert.equal((await native.listImportableSessions(options)).length, 1);
      console.log("Replay, close and local archive passed");
      const running = await adapter.createSession({ provider: adapter.provider, cwd });
      assert(running.steerActiveTurn);
      const { turnId } = await running.startTurn('hold for steer');
      while (!existsSync(log + '.ready')) {
        await delay(20);
      }

      const receipt = await running.steerActiveTurn('live update', {
        expectedTurnId: turnId,
        clientMessageId: 'message-2',
      });
      assert.equal(receipt.status, 'accepted');
      const requests = readFileSync(log + '.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const steers = requests.filter((call) => call.method === 'turn/steer');
      assert.equal(steers.length, 1);
      assert.equal(steers[0].params.expectedTurnId, 'turn-1');
      assert.equal(steers[0].params.clientUserMessageId, 'message-2');
      assert.equal(steers[0].params.input[0].text, 'live update');
      assert.equal(requests.filter((call) => call.method === 'turn/start').length, turns.length + 1);
      await running.close();
      console.log('Steered the active native turn without starting another turn');
    }
  } finally {
    await registry.shutdown();
    clearTimeout(timeout);
  }
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
