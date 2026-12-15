import { compileDirectoryPlugin } from "../packages/server/src/server/plugins/compiler-build.js";
import { PluginAgentClientRegistry } from "../packages/server/src/server/agent/plugin-provider.js";
import { CodexAppServerAgentClient } from "../packages/server/src/server/agent/providers/codex-app-server-agent.js";
import { evaluateBundle } from "../packages/server/src/server/plugins/bundle-evaluator.js";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolve } from "node:path";
import { readFileSync, mkdtempSync } from "node:fs";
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
  const { serverBundle } = await compileDirectoryPlugin(resolve("tab-close/plugin"), "0.21.3");
  assert(serverBundle);
  const registry = new PluginAgentClientRegistry(logger);
  const plugin = evaluateBundle(serverBundle);
  plugin({
    registerProvider(provider: ProviderRegistration) {
      registry.replace([provider]);
    },
  } as PluginServerContext);
  const fixture = process.argv.includes("--fixture");
  const log = resolve(mkdtempSync(resolve(tmpdir(), "paseo-fixture-")), "calls.txt");
  const settings = fixture
    ? {
        command: {
          mode: "replace" as const,
          argv: [process.execPath, resolve("tab-close/fixture.cjs"), log],
        },
      }
    : undefined;
  const adapter = registry.definitions()['codex-custom-keep-history'].createClient(logger, settings);
  assert(adapter);
  try {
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
      const fresh = await adapter.createSession({ provider: adapter.provider, cwd });
      const result = await fresh.run("fixture question");
      assert.equal(result.finalText, "fixture reply");
      assert(fresh.describePersistence());
      await fresh.close();
      assert(!readFileSync(log, "utf8").includes("thread/archive"));
      assert.equal((await native.listImportableSessions(options)).length, 1);
      console.log("Replay, close and local archive passed");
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
