import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const result = await build({
  absWorkingDir: root,
  entryPoints: ['provider.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  external: ['@getpaseo/plugin/*', 'zod'],
  outfile: 'plugin/server/provider.js',
  metafile: true,
  banner: { js: '// Modified Paseo v0.22.1 Antigravity provider (Apache-2.0). See LICENSE.' },
});
if (Object.keys(result.metafile.inputs).some((path) => path.includes('node_modules/'))) {
  throw new Error('Check licenses before bundling additional dependencies');
}
copyFileSync(root + '../LICENSE', root + 'plugin/LICENSE');
copyFileSync(root + '../plugins/antigravity-provider/icon.svg', root + 'plugin/icon.svg');
