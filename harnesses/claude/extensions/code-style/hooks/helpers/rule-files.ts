// Parsing of the files code-style:init generates: the cache manifest that
// lists the generated rule files, and each rule file's `paths:` frontmatter
// and body. Pure functions; the hook module does the reading.

/** Project-relative location of the manifest that marks a code-style project. */
export const MANIFEST_RELATIVE_PATH = '.agents/code-style/cache-manifest.md';

/** Where earlier versions of code-style:init wrote the manifest (legacy), read when a project has no new one. */
export const LEGACY_MANIFEST_RELATIVE_PATH = '.claude/code-style/cache-manifest.md';

/** The places a project's manifest is looked for, the new one first. */
export const MANIFEST_RELATIVE_PATHS = [MANIFEST_RELATIVE_PATH, LEGACY_MANIFEST_RELATIVE_PATH] as const;

/** The ending of every rule file the plugin generates. */
export const GENERATED_RULE_SUFFIX = '.generated.md';

/** One generated rule file, ready to match against and inject. */
export interface RuleFile {
  /** Path relative to the project root, as the manifest lists it. */
  relativePath: string;

  /** Globs from the file's `paths:` frontmatter, relative to the project root. */
  globs: readonly string[];

  /** The rules themselves: the file without its frontmatter and generator comment. */
  body: string;
}

/** Splits a Markdown file into its YAML frontmatter lines and the rest. */
function splitFrontmatter(text: string): { frontmatter: string[]; body: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '---') {
    return { frontmatter: [], body: lines.join('\n') };
  }

  const closingIndex = lines.indexOf('---', 1);
  if (closingIndex < 0) {
    return { frontmatter: [], body: lines.join('\n') };
  }

  return {
    frontmatter: lines.slice(1, closingIndex),
    body: lines.slice(closingIndex + 1).join('\n'),
  };
}

/** Reads the items of one top-level YAML list key (`key:` followed by `  - item` lines). */
function readListItems(frontmatter: readonly string[], key: string, itemField?: string): string[] {
  const items: string[] = [];
  const startIndex = frontmatter.indexOf(`${key}:`);
  if (startIndex < 0) {
    return items;
  }

  for (const line of frontmatter.slice(startIndex + 1)) {
    // The list ends at the next top-level key.
    if (!line.startsWith(' ') && line.trim() !== '') {
      break;
    }

    const prefix = (itemField === undefined ? '- ' : `- ${itemField}: `);
    const trimmed = line.trim();
    if (trimmed.startsWith(prefix)) {
      items.push(unquote(trimmed.slice(prefix.length).trim()));
    }
  }

  return items;
}

/** Removes one pair of surrounding YAML quotes. */
function unquote(value: string): string {
  const isQuoted = (
    value.length >= 2 &&
    (value.startsWith('"') || value.startsWith('\'')) &&
    value.endsWith(value.charAt(0))
  );

  return (isQuoted ? value.slice(1, -1) : value);
}

/** Lists the generated rule files a cache manifest records, project-relative. */
export function parseManifestOutputs(manifestText: string): string[] {
  const { frontmatter } = splitFrontmatter(manifestText);

  return readListItems(frontmatter, 'outputs', 'path').filter((path) => path.endsWith(GENERATED_RULE_SUFFIX));
}

/** Parses one generated rule file into its globs and its rule text. */
export function parseRuleFile(relativePath: string, text: string): RuleFile {
  const { frontmatter, body } = splitFrontmatter(text);
  // The generator comment only names the profile version; it is not a rule.
  const rules = body.replace(/^\s*<!--[\s\S]*?-->\s*/, '').trim();

  return {
    relativePath,
    globs: readListItems(frontmatter, 'paths'),
    body: rules,
  };
}
