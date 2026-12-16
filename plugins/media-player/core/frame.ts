/** Format a playback position without wrapping after 24 hours. */
export function formatPosition(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError('The video position is unavailable.');
  }

  const milliseconds = Math.round(seconds * 1000);
  const clock = [
    Math.floor(milliseconds / 3600000),
    Math.floor(milliseconds / 60000) % 60,
    Math.floor(milliseconds / 1000) % 60,
  ].map((value) => String(value).padStart(2, '0')).join(':');
  return `${clock}.${String(milliseconds % 1000).padStart(3, '0')}`;
}

/** Preserve the complete draft, including whitespace and any selected text. */
export function appendFrameReference(prompt: string, path: string, position: string): string {
  const prefix = (prompt && !prompt.endsWith('\n') ? '\n' : '');
  return `${prompt}${prefix}Video: ${path}\nTime: ${position}\n`;
}

/** Freeze both the pixels and the playhead before encoding or switching tabs. */
export async function captureFrame(video: HTMLVideoElement): Promise<{
  /** Position at capture, in hours, minutes, seconds and milliseconds. */
  position: string;

  /** The decoded video frame, without player chrome. */
  image: File;
}> {
  if (video.seeking || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error('Wait until the video frame is visible, then try again.');
  }

  video.pause();
  const position = formatPosition(video.currentTime);
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Could not capture this frame.');
  }

  context.drawImage(video, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    throw new Error('Could not encode this frame.');
  }

  const name = `frame-${position.replaceAll(':', '-')}.png`;
  return { position, image: new File([blob], name, { type: 'image/png' }) };
}
