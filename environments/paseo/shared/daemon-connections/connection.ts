import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

interface DaemonConnection {
  // Local pipe, Unix socket or legacy listen address.
  readonly address: string;

  // Only older loopback connections need a token.
  readonly auth: { readonly legacyLocalCredential?: string };
}

/** Prefer the running daemon's local IPC endpoint. Older daemons use a loopback credential. */
export function daemonConnection(home: string = process.env.PASEO_HOME ?? join(homedir(), '.paseo')): DaemonConnection {
  const readJson = (file: string) => {
    try {
      return JSON.parse(readFileSync(join(home, file), 'utf8'));
    } catch {
      return undefined;
    }
  };

  const instance = readJson('paseo.pid');
  const endpoint = instance?.ownerEndpoint;
  if (typeof endpoint === 'string' && endpoint.trim() !== '') {
    return { address: endpoint, auth: {} };
  }

  const listen = instance?.listen ?? readJson('config.json')?.daemon?.listen;
  const address = (typeof listen === 'string' && listen !== '' ? listen : '127.0.0.1:6767');
  if (/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(address)) {
    try {
      const token = readFileSync(join(home, 'local-credential'), 'utf8').trim();
      if (token) {
        return { address, auth: { legacyLocalCredential: token } };
      }
    } catch {
      // Legacy daemons without authentication have no credential file.
    }
  }

  return { address, auth: {} };
}
