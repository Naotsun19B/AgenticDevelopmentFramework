import { Platform } from 'react-native';

type DownloadDocument = {
  createElement: (tag: 'a') => { href: string; download: string; click: () => void };
};

type DownloadBrowser = {
  document?: DownloadDocument;
  Blob: new (parts: string[], options: { type: string }) => unknown;
  URL: { createObjectURL: (blob: unknown) => string; revokeObjectURL: (url: string) => void };
};

/** Offer a real download in browser clients while keeping native exports selectable. */
export function downloadText(name: string, content: string): boolean {
  if (Platform.OS !== 'web') {
    return false;
  }

  const browser = globalThis as unknown as DownloadBrowser;
  if (!browser.document || typeof browser.URL?.createObjectURL !== 'function') {
    return false;
  }

  const link = browser.document.createElement('a');
  link.href = browser.URL.createObjectURL(new browser.Blob([content], { type: 'text/plain;charset=utf-8' }));
  link.download = name;
  link.click();
  setTimeout(() => browser.URL.revokeObjectURL(link.href), 1_000);
  return true;
}
