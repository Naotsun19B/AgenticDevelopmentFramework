import { spawnProcess } from '@getpaseo/plugin/server';
import type { ProviderInstallation, ProviderUpdateResult } from '@getpaseo/plugin/server/provider';

// The official agy installers publish one manifest per OS and architecture.
const MANIFEST_ROOT = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

function manifestPlatform(): string | undefined {
  const platform = (process.platform === 'win32' ? 'windows' : process.platform);
  const architecture = (process.arch === 'x64' ? 'amd64' : process.arch);
  if (!['windows', 'darwin', 'linux'].includes(platform) || !['amd64', 'arm64'].includes(architecture)) {
    return undefined;
  }

  if (platform === 'linux') {
    const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
    if (!report.header?.glibcVersionRuntime) {
      return `linux_${architecture}_musl`;
    }
  }

  return `${platform}_${architecture}`;
}

/** Only compare stable releases. Never suggest a downgrade or guess at preview ordering. */
function releaseParts(version: unknown): number[] | undefined {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) {
    return undefined;
  }

  const parts = version.split('.').map(Number);
  return (parts.every(Number.isSafeInteger) ? parts : undefined);
}

/** Preserve the provider's inspect hook and use the same wrapper and environment for updates. */
export const AGY_UPDATES: ProviderInstallation = {
  async checkForUpdates({ installedVersion, signal }) {
    const platform = manifestPlatform();
    const installed = releaseParts(installedVersion);
    if (!platform || !installed) {
      return { status: 'unknown', message: 'Unsupported agy platform or version.' };
    }

    const response = await fetch(`${MANIFEST_ROOT}/${platform}.json`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) {
      throw new Error(`Antigravity CLI manifest returned HTTP ${response.status}`);
    }

    const manifest = await response.json() as { version?: unknown } | null;
    const version = manifest?.version;
    const latest = releaseParts(version);
    if (typeof version !== 'string' || !latest) {
      return { status: 'unknown', message: 'Invalid Antigravity CLI release manifest.' };
    }

    const index = latest.findIndex((part, position) => part !== installed[position]);
    if (index >= 0 && latest[index] > installed[index]) {
      return { status: 'available', versions: [version] };
    }

    return { status: 'current' };
  },
  async update({ launch, signal, report }) {
    if (!launch?.resolved) {
      return { status: 'failed', message: 'Antigravity CLI not found.' };
    }

    // Drop ACP-only flags but keep wrapper arguments, just as agy --version does.
    const position = launch.args.indexOf('acp');
    const prefix = (position < 0 ? launch.args : launch.args.slice(0, position));
    return new Promise<ProviderUpdateResult>((resolve, reject) => {
      const child = spawnProcess(launch.command, [...prefix, 'update'], {
        env: launch.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
      });
      child.stdout?.setEncoding('utf8').on('data', (text: string) => report({ type: 'stdout', text }));
      child.stderr?.setEncoding('utf8').on('data', (text: string) => report({ type: 'stderr', text }));
      child.once('error', reject);
      child.once('close', (code, termination) => {
        if (code === 0) {
          resolve({ status: 'succeeded', message: 'Antigravity CLI update completed.' });
        } else {
          resolve({ status: 'failed', message: `agy update exited with ${termination ?? code}.` });
        }
      });
    });
  },
};
