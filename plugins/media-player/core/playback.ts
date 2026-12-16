const FORMATS = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
} as const;

/** Extensions accepted by the preview, without leading dots. */
export const MEDIA_EXTENSIONS = Object.keys(FORMATS);

/** Rates offered alongside the browser's native media controls. */
export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** Resolve a container type even when the host reports generic binary data. */
export function mediaType(extension: string): string | undefined {
  const key = extension.toLowerCase();
  return (Object.hasOwn(FORMATS, key) ? FORMATS[key as keyof typeof FORMATS] : undefined);
}

/** Decide before reading. A Blob preview requires the entire file in memory. */
export function loadPolicy(size: number): 'empty' | 'auto' | 'confirm' | 'warn' {
  if (!Number.isSafeInteger(size) || size < 0) {
    return 'warn';
  }

  if (size === 0) {
    return 'empty';
  }

  if (size > 500_000_000) {
    return 'warn';
  }

  return (size > 100_000_000 ? 'confirm' : 'auto');
}

/** Explain a browser media failure without exposing a temporary object URL. */
export function playbackError(code: number | undefined, message = ''): string {
  if (/seek failed/i.test(message)) {
    return 'Could not seek to that position. Retry and choose an earlier point.';
  }

  switch (code) {
    case 1:
      return 'Playback was interrupted.';
    case 2:
      return 'Could not read the media source.';
    case 3:
      return 'Decoding failed. The file may be damaged or use an unsupported codec.';
    default:
      return 'This file format or codec is not supported, or the file is damaged.';
  }
}

/** Drop the input buffer after creating the preview and release the URL on close. */
export async function openPreview(
  read: () => Promise<Uint8Array>,
  type: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const bytes = await read();
  if (signal.aborted) {
    return undefined;
  }

  const data = (bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice());
  const url = URL.createObjectURL(new Blob([data], { type }));
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return url;
}
