// A file of the tree as a composer attachment, the same from the menu's "Add to chat" and from the
// composer's "Folders" picker. Paseo hands a plugin attachment to the agent as a text part titled
// "<identifier> <title>" with `text` as its body, so the identifier is the file's path inside its
// root, the title names the root, and the body gives the absolute path for the agent to read the
// file from. Paths are worked out by hand because this runs in the panel too, where there is no
// `node:path`; the daemon's paths use its own separators, so both kinds are handled.

/** The source ID the plugin registers its attachments under. */
export const FILE_ATTACHMENT_SOURCE_ID = 'folders-file';

/** The resource type of an attached file. */
const FILE_RESOURCE_TYPE = 'file';

/** A root as an attachment names it. */
export interface FileAttachmentRoot {
  /** The root's absolute path on the daemon's machine. */
  path: string;

  /** The root's folder name. */
  name: string;
}

/** One attachment, in the shape Paseo's attachment item takes. */
export interface FileAttachmentItem {
  /** What tells this attachment apart: the file's absolute path. */
  id: string;

  /** The file's path inside its root, with `/` separators. */
  identifier: string;

  /** The root's name. */
  title: string;

  /** The file's absolute path. */
  subtitle: string;

  /** The file's `file:` URL. */
  url: string;

  /** What the agent reads: where the file is. */
  text: string;

  /** What kind of resource the attachment is. */
  resourceType: string;
}

/** `filePath` with `/` separators. */
function withForwardSlashes(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/**
 * The path of `entryPath` inside `rootPath`, with `/` separators; null when the entry is not
 * inside the root, and empty for the root itself. A Windows path is compared without case.
 */
export function relativePathIn(rootPath: string, entryPath: string): string | null {
  const root = withForwardSlashes(rootPath).replace(/\/+$/, '');
  const entry = withForwardSlashes(entryPath);
  const isWindowsPath = /^[A-Za-z]:\//.test(root);
  const comparableRoot = (isWindowsPath ? root.toLowerCase() : root);
  const comparableEntry = (isWindowsPath ? entry.toLowerCase() : entry);
  if (comparableEntry === comparableRoot) {
    return '';
  }

  return (comparableEntry.startsWith(`${comparableRoot}/`) ? entry.slice(root.length + 1) : null);
}

/** The `file:` URL of an absolute path. */
export function fileUrlOf(filePath: string): string {
  const slashed = withForwardSlashes(filePath);
  const withLeadingSlash = (slashed.startsWith('/') ? slashed : `/${slashed}`);
  return `file://${encodeURI(withLeadingSlash).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}

/** The attachment of the file at `filePath`, which lies inside `root`. */
export function fileAttachmentItemOf(root: FileAttachmentRoot, filePath: string): FileAttachmentItem {
  const identifier = relativePathIn(root.path, filePath) ?? filePath;
  return {
    id: filePath,
    identifier,
    title: root.name,
    subtitle: filePath,
    url: fileUrlOf(filePath),
    text: `File: ${filePath}`,
    resourceType: FILE_RESOURCE_TYPE,
  };
}
