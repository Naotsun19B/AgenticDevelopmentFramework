// The desktop app's own folder dialog. Paseo's Electron shell exposes it on the
// window as `paseoDesktop.dialog.open`, the same call the app's "Add project"
// uses; browsers and the phone apps have no such bridge, so callers check
// `canPickFolderNatively` first and offer the in-app browser otherwise.

import { Platform } from 'react-native';

/** The options the desktop dialog takes, as the app's own folder picker passes them. */
interface DialogOpenOptions {
  // Pick folders instead of files.
  directory: boolean;

  // Pick one entry only.
  multiple: boolean;

  // Offer a button that makes a new folder.
  createDirectory: boolean;
}

/** The slice of the desktop bridge this module calls. */
interface DesktopDialogBridge {
  // Shows the system's open dialog; answers the picked path, or null when cancelled.
  open?: (options: DialogOpenOptions) => Promise<unknown>;
}

/** The desktop bridge's dialog, or null outside the desktop app. */
function desktopDialogOf(): DesktopDialogBridge | null {
  if (Platform.OS !== 'web') {
    return null;
  }

  const desktopHost = (globalThis as { paseoDesktop?: { dialog?: DesktopDialogBridge } }).paseoDesktop;
  return desktopHost?.dialog ?? null;
}

/** Whether the system's folder dialog can be shown here: only in the desktop app. */
export function canPickFolderNatively(): boolean {
  return typeof desktopDialogOf()?.open === 'function';
}

/**
 * Shows the system's folder dialog and answers the picked folder, or null when
 * the dialog was cancelled. The folder is on the machine the app runs on.
 */
export async function pickFolderNatively(): Promise<string | null> {
  const open = desktopDialogOf()?.open;
  if (typeof open !== 'function') {
    throw new Error('The system folder dialog is only available in the desktop app');
  }

  const selection = await open({ directory: true, multiple: false, createDirectory: true });
  if (selection === null || selection === undefined) {
    return null;
  }

  if (typeof selection === 'string') {
    return selection;
  }

  throw new Error('The folder dialog answered something other than a path');
}
