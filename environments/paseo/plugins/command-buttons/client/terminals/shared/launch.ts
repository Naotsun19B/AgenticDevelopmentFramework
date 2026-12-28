import { shellKindOf } from './blocks';

function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** Process and visible shell name for a terminal block. */
interface ShellLaunch {
  // Omit to use the workspace default.
  readonly command?: string;

  // Startup options without any user-provided code.
  readonly args?: string[];

  // Destination displayed before execution.
  readonly label: string;
}

/**
 * How to start the block's shell on this host, or null when the host cannot run it. A block
 * names its shell, so that shell is started by name: the host's default shell may be another
 * one that reads the same text differently. Only `shell` blocks use the default shell.
 */
export function launchOf(language: string, cwd: string): ShellLaunch | null {
  const windows = isWindowsPath(cwd);
  const shell = shellKindOf(language);
  if (!cwd || !shell) {
    return null;
  }

  switch (shell) {
    case 'powershell':
      if (windows && language.toLowerCase() !== 'pwsh') {
        return { command: 'powershell.exe', args: ['-NoLogo'], label: 'PowerShell' };
      }

      return { command: 'pwsh', args: ['-NoLogo'], label: 'pwsh' };
    case 'cmd':
      return (windows ? { command: 'cmd.exe', args: [], label: 'cmd' } : null);
    case 'bash':
    case 'sh':
    case 'zsh':
      return (windows ? null : { command: shell, args: [], label: shell });
    case 'posix':
      return (windows ? null : { label: 'shell' });
  }
}
