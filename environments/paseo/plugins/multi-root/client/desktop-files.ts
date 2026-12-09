// The desktop app's own file actions, which the tree's context menu runs as Paseo's file tab runs
// them. Paseo's Electron shell exposes them on the window as `paseoDesktop.editor`: `listTargets`
// names the system's file manager (Explorer, Finder, ...) and the installed editors, `openTarget`
// with a file path selects that entry in the file manager and without one opens a folder in an
// editor, and `openDefaultApp` opens a file in the app the system picks. The plugin API
// has no such calls; the names are read from the Paseo app's implementation, so a Paseo update may
// change them. Browsers and the phone apps have no such bridge, so the menu leaves these actions
// out there. The bridge acts on the machine the app runs on, so it only finds a file there when
// the daemon runs on that machine too.
//
// Download saves bytes the daemon read as a web page saves a file, the way Paseo's own Download
// saves one in the desktop app and in a browser.

import { Platform } from 'react-native';

/** The kind of target the desktop app reports for the system's file manager. */
const FILE_MANAGER_KIND = 'file-manager';

/** How long a saved file's object URL is kept, so the save has started before it is released. */
const OBJECT_URL_LIFETIME_MS = 60 * 1000;

/** One app the desktop app can open a path in, as `listTargets` reports it. */
interface EditorTarget {
  // The target's ID, which `openTarget` takes.
  id: string;

  // The target's name as the app shows it, such as "Explorer".
  label: string;

  // What the target is, such as `file-manager` or `editor`.
  kind: string;
}

/** The slice of the desktop bridge this module calls. */
interface DesktopEditorBridge {
  // Lists the apps a path can open in.
  listTargets?: (input: { workspacePath?: string }) => Promise<unknown>;

  // Opens a path in one of the listed apps; a file manager selects `filePath` in its folder.
  openTarget?: (input: { editorId: string; workspacePath: string; filePath?: string }) => Promise<unknown>;

  // Opens a file in the app the system picks for it.
  openDefaultApp?: (input: { path: string }) => Promise<unknown>;
}

/** An app the desktop app opens paths in, as the menu names it: the file manager or an editor. */
export interface DesktopTarget {
  /** The target's ID in the desktop app. */
  id: string;

  /** The app's name, such as "Explorer" or "VS Code". */
  label: string;
}

/** The desktop bridge's file actions, or null outside the desktop app. */
function desktopEditorOf(): DesktopEditorBridge | null {
  if (Platform.OS !== 'web') {
    return null;
  }

  const desktopHost = (globalThis as { paseoDesktop?: { editor?: DesktopEditorBridge } }).paseoDesktop;
  return desktopHost?.editor ?? null;
}

/** Whether a value `listTargets` answered is one target. */
function isEditorTarget(value: unknown): value is EditorTarget {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const target = value as Partial<EditorTarget>;
  return (typeof target.id === 'string' && typeof target.label === 'string' && typeof target.kind === 'string');
}

/** The system's file manager, or null outside the desktop app or when the app lists none. */
export async function findFileManager(workspacePath: string | null): Promise<DesktopTarget | null> {
  const editor = desktopEditorOf();
  if (typeof editor?.listTargets !== 'function' || typeof editor.openTarget !== 'function') {
    return null;
  }

  const targets = await editor.listTargets((workspacePath === null ? {} : { workspacePath }));
  const fileManager = (Array.isArray(targets) ? targets : []).find(
    (target): target is EditorTarget => isEditorTarget(target) && target.kind === FILE_MANAGER_KIND,
  );
  return (fileManager === undefined ? null : { id: fileManager.id, label: fileManager.label });
}

/** The kind of target the desktop app reports for an editor, such as VS Code. */
const EDITOR_KIND = 'editor';

/**
 * Where Paseo keeps the editor a person last picked: a key per host and project, falling back to
 * one for every project. The web app stores it in the page's local storage.
 */
const PREFERRED_EDITOR_KEY = '@paseo:preferred-editor';

/** The page's local storage, or null in the phone apps. */
function localStorageOf(): { getItem(key: string): string | null } | null {
  if (Platform.OS !== 'web') {
    return null;
  }

  const storage = (globalThis as { localStorage?: { getItem?: unknown } }).localStorage;
  return (typeof storage?.getItem === 'function' ? (storage as { getItem(key: string): string | null }) : null);
}

/** The editor ID Paseo remembers for a project, or null when it remembers none. */
function preferredEditorIdOf(hostId: string | null, projectId: string | null): string | null {
  const storage = localStorageOf();
  if (storage === null) {
    return null;
  }

  const keys = [
    ...(hostId !== null && projectId !== null ? [`${PREFERRED_EDITOR_KEY}:${JSON.stringify([hostId, projectId])}`] : []),
    PREFERRED_EDITOR_KEY,
  ];
  for (const key of keys) {
    const value = storage.getItem(key)?.trim();
    if (value !== undefined && value !== '') {
      return value;
    }
  }

  return null;
}

/**
 * The editor Paseo opens a folder in, as its Files panel picks it: the one the person last picked
 * for the project, or else the first the desktop app lists. Null outside the desktop app or when
 * no editor is installed.
 */
export async function findEditor(
  workspacePath: string | null,
  hostId: string | null,
  projectId: string | null,
): Promise<DesktopTarget | null> {
  const editor = desktopEditorOf();
  if (typeof editor?.listTargets !== 'function' || typeof editor.openTarget !== 'function') {
    return null;
  }

  const targets = await editor.listTargets((workspacePath === null ? {} : { workspacePath }));
  const editors = (Array.isArray(targets) ? targets : []).filter(
    (target): target is EditorTarget => isEditorTarget(target) && target.kind === EDITOR_KIND,
  );
  const preferredId = preferredEditorIdOf(hostId, projectId);
  const chosen = editors.find((target) => target.id === preferredId) ?? editors[0];
  return (chosen === undefined ? null : { id: chosen.id, label: chosen.label });
}

/** Opens the folder at `folderPath` in `editorTarget`. */
export async function openFolderInEditor(editorTarget: DesktopTarget, folderPath: string): Promise<void> {
  const openTarget = desktopEditorOf()?.openTarget;
  if (typeof openTarget !== 'function') {
    throw new Error('The desktop app\'s editor bridge is unavailable');
  }

  await openTarget({ editorId: editorTarget.id, workspacePath: folderPath });
}

/** Shows `targetPath` selected in its folder in the system's file manager. */
export async function revealInFileManager(
  fileManager: DesktopTarget,
  workspacePath: string,
  targetPath: string,
): Promise<void> {
  const openTarget = desktopEditorOf()?.openTarget;
  if (typeof openTarget !== 'function') {
    throw new Error('The desktop app\'s file manager bridge is unavailable');
  }

  await openTarget({ editorId: fileManager.id, workspacePath, filePath: targetPath });
}

/** Whether a file can be opened in its default app here: only in the desktop app. */
export function canOpenInDefaultApp(): boolean {
  return typeof desktopEditorOf()?.openDefaultApp === 'function';
}

/** Opens `filePath` in the app the system picks for it. */
export async function openInDefaultApp(filePath: string): Promise<void> {
  const openDefaultApp = desktopEditorOf()?.openDefaultApp;
  if (typeof openDefaultApp !== 'function') {
    throw new Error('The desktop app\'s default app bridge is unavailable');
  }

  await openDefaultApp({ path: filePath });
}

/** The link element a download is saved through. */
interface DownloadLink {
  // The URL the link points at.
  href: string;

  // The file name the save uses.
  download: string;

  // The link's inline style, to keep it out of sight.
  style: { display: string };

  // Follows the link, which saves the file.
  click(): void;

  // Takes the link out of the page.
  remove(): void;
}

/**
 * The slice of a web page this module saves a download through. The plugin compiles without the
 * DOM's types, as it also runs on the phone apps, so the page is typed here as far as it is used.
 */
interface WebPage {
  // The page the link is added to.
  document: {
    createElement(tagName: 'a'): DownloadLink;
    body: { appendChild(node: DownloadLink): unknown };
  };

  // Wraps the bytes for an object URL.
  Blob: new (parts: readonly Uint8Array[]) => object;

  // Makes and releases the URL the link points at.
  URL: {
    createObjectURL(blob: object): string;
    revokeObjectURL(objectUrl: string): void;
  };
}

/** The web page the panel runs in, or null in the phone apps. */
function webPageOf(): WebPage | null {
  if (Platform.OS !== 'web') {
    return null;
  }

  // React Native's types give the global its own Blob and URL, which this narrower view replaces.
  const page = globalThis as unknown as Partial<WebPage>;
  const hasPage = (
    typeof page.document?.createElement === 'function' &&
    typeof page.Blob === 'function' &&
    typeof page.URL?.createObjectURL === 'function'
  );
  return (hasPage ? (page as WebPage) : null);
}

/** Whether a downloaded file can be saved here: in the desktop app and in a browser. */
export function canSaveDownload(): boolean {
  return webPageOf() !== null;
}

/** Saves `bytes` as a file named `fileName`, as a web page saves a download. */
export function saveDownload(fileName: string, bytes: Uint8Array): void {
  const page = webPageOf();
  if (page === null) {
    throw new Error('Downloads can only be saved in the desktop app or a browser');
  }

  const objectUrl = page.URL.createObjectURL(new page.Blob([bytes]));
  const link = page.document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  link.style.display = 'none';
  page.document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => page.URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MS);
}
