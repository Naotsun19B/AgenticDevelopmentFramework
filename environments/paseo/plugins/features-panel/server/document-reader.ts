import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';

import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import type { documentRead } from '../shared/contracts';

/** The largest document returned whole; a longer one is cut here and flagged. */
const MAX_DOCUMENT_BYTES = 400_000;

/** The document types the panel can show. */
const READABLE_EXTENSIONS = ['.md', '.html'] as const;

/** Named HTML entities the generated Behavior.html uses. */
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * True when `file` lies inside the workspace's .ai-work folder. The client sends
 * the path back, so it is checked here rather than trusted: the panel reads its
 * own documents and nothing else on the daemon machine.
 */
export function isInsideAiWork(directory: string, file: string): boolean {
  const root = resolve(directory, '.ai-work');
  const fromRoot = relative(root, resolve(file));
  return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot);
}

/** Plain text of an HTML document: tags dropped, block ends kept as line breaks. */
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|[a-z]+);/gi, (entity: string, name: string) => {
      if (name.startsWith('#')) {
        return String.fromCodePoint(Number(name.slice(1)));
      }
      return HTML_ENTITIES[name.toLowerCase()] ?? entity;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Reads one document for the panel's reader. A Behavior.html is shown through its
 * Behavior.md when one sits beside it, because Markdown renders on every client
 * and the HTML would lose its layout as plain text.
 */
export function readDocument(input: RpcInput<typeof documentRead>): RpcOutput<typeof documentRead> {
  const { directory } = input;
  let file = resolve(input.file);
  const extension = extname(file).toLowerCase();

  if (!isInsideAiWork(directory, file)) {
    throw new Error('Files outside .ai-work cannot be opened.');
  }

  if (!(READABLE_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new Error(`${extension || 'Extensionless'} files cannot be shown.`);
  }

  if (extension === '.html') {
    const markdownSibling = join(file, '..', `${basename(file, extension)}.md`);
    if (existsSync(markdownSibling)) {
      file = markdownSibling;
    }
  }

  const size = statSync(file).size;
  const isTruncated = size > MAX_DOCUMENT_BYTES;
  const raw = readFileSync(file).subarray(0, MAX_DOCUMENT_BYTES).toString('utf8');
  const isHtml = extname(file).toLowerCase() === '.html';
  return {
    title: basename(file),
    path: file,
    text:(isHtml ? htmlToText(raw) : raw),
    format: (isHtml ? 'text' : 'markdown'),
    isTruncated,
  };
}
