// Lets Node's own test runner load TypeScript modules that import each other the way a bundler
// accepts: relative, without a file extension. Loaded with `node --import`.
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/<pack>/tests/<name>.test.ts
//
// A specifier without an extension resolves to the `.ts` file of that name, else to the `.js`
// file (a pack's core/ module written as an ES module in JavaScript, copied in beside the code).

import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The extensions tried, in order, for a relative specifier that names no file as written. */
const CANDIDATE_EXTENSIONS = ['.ts', '.js'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      for (const extension of CANDIDATE_EXTENSIONS) {
        const candidatePath = fileURLToPath(new URL(`${specifier}${extension}`, context.parentURL));
        if (existsSync(candidatePath)) {
          return { url: pathToFileURL(candidatePath).href, shortCircuit: true };
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
