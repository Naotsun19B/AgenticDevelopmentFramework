import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { daemonConnection } from '../shared/daemon-connections/connection';

test('a new connection follows the current owner pipe without passing the old credential', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'adf-daemon-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const listen = '127.0.0.1:7000';
  await writeFile(join(home, 'config.json'), JSON.stringify({ daemon: { listen } }), 'utf8');
  await writeFile(join(home, 'local-credential'), 'legacy\n', 'utf8');
  assert.deepEqual(daemonConnection(home), { address: listen, auth: { legacyLocalCredential: 'legacy' } });

  for (const ownerEndpoint of [String.raw`\\.\pipe\paseo-owner-test`, '/tmp/paseo-owner.sock']) {
    await writeFile(join(home, 'paseo.pid'), JSON.stringify({ ownerEndpoint, listen }), 'utf8');
    assert.deepEqual(daemonConnection(home), { address: ownerEndpoint, auth: {} });
  }

  await writeFile(join(home, 'paseo.pid'), JSON.stringify({ listen: 'example.org:6767' }), 'utf8');
  assert.deepEqual(daemonConnection(home), { address: 'example.org:6767', auth: {} });
});
