// Browser-only helpers. Every export checks Platform.OS and does nothing on iOS and Android.

import { Platform } from 'react-native';

interface EventTargetLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function isEventTarget(value: unknown): value is EventTargetLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<EventTargetLike>).addEventListener === 'function' &&
    typeof (value as Partial<EventTargetLike>).removeEventListener === 'function'
  );
}

/**
 * Reports when an input method starts and ends composing text in `target`, the input's
 * host node on the web. Returns the function that stops watching.
 */
export function watchComposition(target: unknown, onComposingChange: (composing: boolean) => void): () => void {
  if (Platform.OS !== 'web' || !isEventTarget(target)) {
    return () => {};
  }
  const start = (): void => onComposingChange(true);
  const end = (): void => onComposingChange(false);
  target.addEventListener('compositionstart', start);
  target.addEventListener('compositionend', end);
  return () => {
    target.removeEventListener('compositionstart', start);
    target.removeEventListener('compositionend', end);
  };
}

/** True when the user has selected text on the page, so a click is a selection, not a focus. */
export function hasTextSelection(): boolean {
  if (Platform.OS !== 'web') {
    return false;
  }
  const scope = globalThis as { getSelection?: () => { toString(): string } | null };
  return (scope.getSelection?.()?.toString() ?? '') !== '';
}
