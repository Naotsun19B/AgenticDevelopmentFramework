// Looks for a newer stable release of Paseo, so that the plugin can offer it in a notice of its own
// instead of depending on the one that Paseo draws.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LATEST_RELEASE_URL = 'https://api.github.com/repos/getpaseo/paseo/releases/latest';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const REQUEST_LIMIT_MS = 30 * 1000;

/** The part of GitHub's answer that is used. */
interface Release {
  tag_name?: unknown;
  assets?: { name?: unknown }[];
}

export interface ReleaseWatch {
  /** The newer version that can be installed, or null. */
  offeredVersion(): string | null;
  stop(): void;
}

/** The version of the application this daemon runs from, or null outside an installed Paseo. */
export function runningVersion(executablePath: string = process.execPath): string | null {
  try {
    const manifestPath = join(dirname(executablePath), 'resources', 'app.asar', 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    const { version } = manifest;
    return (typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version) ? version : null);
  } catch {
    return null;
  }
}

/** Whether a stable release comes after the running version, which may be a prerelease. */
export function isNewer(release: string, running: string): boolean {
  const numbersOf = (version: string): number[] => version.split('-')[0].split('.').map(Number);
  const runningNumbers = numbersOf(running);
  for (const [index, releaseNumber] of numbersOf(release).entries()) {
    if (releaseNumber !== runningNumbers[index]) {
      return releaseNumber > runningNumbers[index];
    }
  }

  return running.includes('-');
}

/** The version of a stable release whose Windows files are all there, or null. Files follow the release. */
export function installableVersion(release: Release): string | null {
  const version = (typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    return null;
  }

  const assetNames = new Set((release.assets ?? []).map((asset) => asset.name));
  const requiredNames = [
    `Paseo-Setup-${version}-x64.exe`, `Paseo-Setup-${version}-x64.zip`, 'SHA256SUMS-desktop-windows.txt',
  ];
  return (requiredNames.every((name) => assetNames.has(name)) ? version : null);
}

/** Asks for the latest release now and every hour, until `stop` is called. */
export function watchReleases(isWanted: () => boolean): ReleaseWatch {
  const running = runningVersion();
  let latest: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;

  async function check(): Promise<void> {
    try {
      if (isWanted()) {
        const response = await fetch(LATEST_RELEASE_URL, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'paseo-plugin' },
          signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
        });
        if (!response.ok) {
          throw new Error(`GitHub answered ${response.status}`);
        }

        latest = installableVersion(await response.json() as Release);
      }
    } catch (error: unknown) {
      // Being offline is normal. What was found before stays valid.
      console.warn('[paseo-updater] The latest release could not be read.', error);
    }

    if (!isStopped) {
      timer = setTimeout(() => { void check(); }, CHECK_INTERVAL_MS);
    }
  }

  if (running !== null) {
    void check();
  }

  return {
    offeredVersion: () => (latest !== null && running !== null && isNewer(latest, running) ? latest : null),
    stop() {
      isStopped = true;
      clearTimeout(timer);
    },
  };
}
