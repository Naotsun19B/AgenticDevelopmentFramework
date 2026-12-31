import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { EditorId } from '../shared/contracts';
import { record, type Fields } from '../shared/protocol';
import { canonical, type Binding } from './targets';

const VISUAL_STUDIO_VERSIONS = ['18', '2022', '2019'] as const;
const VISUAL_STUDIO_EDITIONS = ['Community', 'Professional', 'Enterprise'] as const;

/** An indexed source location, resolved on the daemon. */
export interface SourceLocation {
  /** Absolute path in the daemon's native format. */
  path: string;

  /** One-based line. */
  line: number;
}

/** Newest first, because an update can leave older Rider folders behind. */
function riderExecutables(folder: string): string[] {
  if (!existsSync(folder)) {
    return [];
  }

  return readdirSync(folder)
    .filter((name) => /^(?:JetBrains )?Rider\b/.test(name))
    .map((name) => join(folder, name, 'bin/rider64.exe'))
    .filter((executable) => existsSync(executable))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
}

/** Look in standard folders only. Neither the client nor the index can name a program. */
export function installedEditors(environment: NodeJS.ProcessEnv = process.env): Map<EditorId, string> {
  const found = new Map<EditorId, string>();
  const programs = environment.ProgramFiles;
  const local = environment.LOCALAPPDATA;
  if (process.platform !== 'win32' || !programs || !local) {
    return found;
  }

  const userPrograms = join(local, 'Programs');
  const candidates: Record<EditorId, string[]> = {
    code: [userPrograms, programs].map((folder) => join(folder, 'Microsoft VS Code/Code.exe')),
    rider: [userPrograms, join(programs, 'JetBrains')].flatMap(riderExecutables),
    visual: VISUAL_STUDIO_VERSIONS.flatMap((version) => VISUAL_STUDIO_EDITIONS.map((edition) =>
      join(programs, 'Microsoft Visual Studio', version, edition, 'Common7/IDE/devenv.exe'))),
  };
  for (const [editor, executables] of Object.entries(candidates)) {
    const executable = executables.find((path) => existsSync(path));
    if (executable) {
      found.set(editor as EditorId, executable);
    }
  }
  return found;
}

/** Keep every argument separate so that spaces and punctuation in a path stay literal. */
export function editorArguments(editor: EditorId, { path, line }: SourceLocation): string[] {
  switch (editor) {
    case 'code':
      return ['--goto', path + ':' + line];
    case 'rider':
      return ['--line', String(line), path];
    case 'visual':
      return ['/Edit', path, '/Command', 'Edit.Goto ' + line];
  }
}

/** Accept a row of the latest search only while its file is inside a root this binding exposes. */
export function sourceLocation(row: unknown, target: Binding): SourceLocation {
  const { path, line } = record(row);
  if (typeof path !== 'string' || !isAbsolute(path) || !Number.isSafeInteger(line) || Number(line) < 1) {
    throw new Error('invalid');
  }

  // Resolve links first: a junction inside the root may lead out of it.
  const file = canonical(path);
  const roots = [target.root, ...(target.engine ? [target.engine.root] : [])];
  const isExposed = roots.some((root) => {
    const inside = relative(canonical(root), file);
    return inside !== '' && inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside);
  });
  if (!isExposed || !statSync(file).isFile()) {
    throw new Error('mismatch');
  }
  return { path: resolve(path), line: Number(line) };
}

/** The daemon may itself run inside Electron or an editor's terminal, whose variables change how an editor starts. */
function editorEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:ELECTRON|VSCODE)_/i.test(name)));
}

/** Start the editor on the daemon's desktop and leave it running when the daemon stops. */
export function openInEditor(editor: EditorId, location: SourceLocation): Promise<void> {
  const executable = installedEditors().get(editor);
  if (!executable) {
    return Promise.reject(new Error('missingEditor'));
  }

  return new Promise((accept, reject) => {
    const child = spawn(executable, editorArguments(editor, location), {
      env: editorEnvironment(),
      shell: false,
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      accept();
    });
  });
}

/** Remember the rows of the latest search, so that a client can only name one by its number. */
export function searchedRows(): {
  observe(command: Fields, data: Fields): void;
  find(generation: number, id: number): unknown;
} {
  let latest: { generation: unknown; rows: unknown[] } | undefined;
  return {
    observe(command, data) {
      if (command.op === 'search') {
        latest = (Array.isArray(data.rows) ? { generation: data.generation, rows: data.rows } : undefined);
      }
    },
    find(generation, id) {
      if (latest?.generation !== generation) {
        throw new Error('changedResults');
      }
      return latest.rows[id];
    },
  };
}
