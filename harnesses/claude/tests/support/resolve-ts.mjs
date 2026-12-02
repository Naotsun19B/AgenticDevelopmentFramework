// Lets Node's own test runner load the pure half of a Claude Code extension without the harness.
// It resolves extensionless relative imports to TypeScript files, as the harness does, and maps
// the harness-provided test module to the local stand-in. Loaded with `node --import`.

import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** URL of the stand-in for the test module the harness provides. */
const TESTING_STAND_IN_URL = new URL('./testing.ts', import.meta.url).href;

/** Module specifier the extension tests import their test API from. */
const HARNESS_TESTING_MODULE = 'claude-code/testing';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === HARNESS_TESTING_MODULE) {
      return { url: TESTING_STAND_IN_URL, shortCircuit: true };
    }

    if (specifier.startsWith('.') && context.parentURL) {
      const candidatePath = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidatePath)) {
        return { url: pathToFileURL(candidatePath).href, shortCircuit: true };
      }
    }

    return nextResolve(specifier, context);
  },
});
