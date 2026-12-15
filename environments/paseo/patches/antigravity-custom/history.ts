import { fileURLToPath } from 'node:url';
import type { ProviderConnection } from '@getpaseo/plugin/server/provider';

/** agy returns the pathname of a Windows file URL in session/list. Decode only that shape. */
export function sessionDirectory(directory: string): string {
  if (!/^\/[a-z]:\//iu.test(directory) || /[?#\\]/u.test(directory)) {
    return directory;
  }

  try {
    return fileURLToPath('file://' + directory, { windows: true });
  } catch {
    // An invalid escape must not hide the rest of the listing.
    return directory;
  }
}

/** Normalize at the provider boundary so both workspace matching and import use the same path. */
export function withSessionDirectories(connection: ProviderConnection): ProviderConnection {
  return {
    ...connection,
    onEvent(listener) {
      return connection.onEvent((event) => {
        if (event.type !== 'sessions') {
          listener(event);
          return;
        }

        listener({
          ...event,
          sessions: event.sessions.map((session) => ({ ...session, cwd: sessionDirectory(session.cwd) })),
        });
      });
    },
  };
}
