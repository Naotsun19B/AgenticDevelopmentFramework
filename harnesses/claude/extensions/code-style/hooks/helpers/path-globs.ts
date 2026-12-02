// Path handling for the write hook: normalising Windows and POSIX spellings,
// walking up to a project root, and matching the `paths:` globs that
// code-style:init writes into each generated rule file.

/** Normalises a path to forward slashes with no trailing slash. */
export function toForwardSlashes(path: string): string {
  const normalized = path.replace(/\\/g, '/');

  return (normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized);
}

/**
 * Lists the directories that contain the given file, nearest first.
 *
 * The walk stops at the drive or filesystem root, which is included.
 */
export function ancestorDirectories(filePath: string): string[] {
  const directories: string[] = [];
  let current = toForwardSlashes(filePath);

  for (;;) {
    const cut = current.lastIndexOf('/');
    if (cut < 0) {
      break;
    }

    // Keep the slash of a root ("C:/" or "/") so the root itself is listed once.
    const isRootSlash = (cut === 0 || /^[A-Za-z]:$/.test(current.slice(0, cut)));
    const parent = (isRootSlash ? current.slice(0, cut + 1) : current.slice(0, cut));
    if (parent === current) {
      break;
    }

    directories.push(parent);
    current = parent;
  }

  return directories;
}

/**
 * Returns the path of a file relative to a root directory, or undefined when
 * the file is not under it.
 *
 * Drive letters and the rest of the path compare case-insensitively, because
 * Windows tools spell the same directory both ways (VS Code lowercases the
 * drive letter of its working directory).
 */
export function relativePath(rootDirectory: string, filePath: string): string | undefined {
  const root = toForwardSlashes(rootDirectory);
  const file = toForwardSlashes(filePath);
  const prefix = (root.endsWith('/') ? root : `${root}/`);
  if (!file.toLowerCase().startsWith(prefix.toLowerCase())) {
    return undefined;
  }

  return file.slice(prefix.length);
}

/**
 * Converts one glob from a rule file's `paths:` list into a regular expression.
 *
 * Supports `**` (any number of directories), `*`, `?` and `{a,b}` alternation,
 * which is everything the bundled profiles use.
 */
export function globToRegExp(glob: string): RegExp {
  let source = '';
  let index = 0;
  let braceDepth = 0;

  while (index < glob.length) {
    const character = glob.charAt(index);

    if (character === '*' && glob.charAt(index + 1) === '*') {
      // "**/" matches zero or more whole directories; a trailing "**" matches anything.
      if (glob.charAt(index + 2) === '/') {
        source += '(?:.*/)?';
        index += 3;
      } else {
        source += '.*';
        index += 2;
      }
      continue;
    }

    if (character === '*') {
      source += '[^/]*';
    } else if (character === '?') {
      source += '[^/]';
    } else if (character === '{') {
      source += '(?:';
      braceDepth += 1;
    } else if (character === '}' && braceDepth > 0) {
      source += ')';
      braceDepth -= 1;
    } else if (character === ',' && braceDepth > 0) {
      source += '|';
    } else {
      source += character.replace(/[.+^$()|[\]\\]/g, '\\$&');
    }
    index += 1;
  }

  return new RegExp(`^${source}$`, 'i');
}

/** Returns whether a root-relative path matches any of the globs. */
export function matchesAnyGlob(relative: string, globs: readonly string[]): boolean {
  return globs.some((glob) => globToRegExp(glob).test(relative));
}

/**
 * Extensions check_style.py measures. Anything else (TypeScript) only gets the
 * rules injected, because the script reports "measured nothing" and exits 2
 * for files it has no checks for.
 *
 * Python is measured only when the project selected the Python profile. A
 * Python file reaches the check only through a generated rule whose globs
 * cover it, which in practice means that profile is selected. Verse follows
 * the same rule with the Verse profile.
 */
const CHECKABLE_SUFFIXES = [
  '.h',
  '.hh',
  '.hpp',
  '.hxx',
  '.cpp',
  '.cc',
  '.cxx',
  '.inl',
  '.ixx',
  '.Build.cs',
  '.Target.cs',
  '.py',
  '.pyi',
  '.verse',
] as const;

/**
 * Returns whether check_style.py has checks for this file.
 *
 * The comparison is case-sensitive, as the script's own suffix test is.
 */
export function isCheckable(filePath: string): boolean {
  return CHECKABLE_SUFFIXES.some((suffix) => filePath.endsWith(suffix));
}
