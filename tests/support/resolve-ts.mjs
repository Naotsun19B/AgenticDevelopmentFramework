// Lets Node's own test runner load TypeScript modules that import each other the way a bundler
// accepts: relative, without a file extension. Loaded with `node --import`.
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/<pack>/tests/<name>.test.ts

import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const candidatePath = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidatePath)) {
        return { url: pathToFileURL(candidatePath).href, shortCircuit: true };
      }
    }

    return nextResolve(specifier, context);
  },
});
