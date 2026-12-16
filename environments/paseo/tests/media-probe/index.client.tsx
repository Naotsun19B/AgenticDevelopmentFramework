import { useFileBytes, type PluginClientContext, type PluginFilePanelProps } from '@getpaseo/plugin/client';
import { useEffect, useState } from 'react';

// Exercise the desktop renderer directly to avoid copying media through a frame.
function Preview({ file }: Readonly<PluginFilePanelProps>) {
  const source = useFileBytes(file);
  const [url, setUrl] = useState('');
  const bytes = (source.status === 'ready' ? source.bytes : undefined);
  useEffect(() => {
    if (!bytes) {
      return;
    }

    const localUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.mimeType }));
    setUrl(localUrl);
    return () => URL.revokeObjectURL(localUrl);
  }, [bytes, file.mimeType]);

  if (!url || source.status !== 'ready') {
    return <span data-probe="state">{(source.status === 'error' ? source.error.message : 'Reading')}</span>;
  }
  const Player = (['mp4', 'webm'].includes(file.extension) ? 'video' : 'audio');
  return <Player key={url} data-mode="bytes" data-probe={file.name} controls src={url} style={{ width: '100%' }} />;
}

/** Register test formats only inside the isolated desktop profile. */
export default function activate(client: PluginClientContext): ReturnType<PluginClientContext['addFilePanel']> {
  return client.addFilePanel({
    id: 'media',
    title: 'Media Probe',
    icon: 'Play',
    files: { extensions: ['mp4', 'webm', 'mp3', 'ogg', 'wav', 'flac'] },
    Component: Preview,
  });
}
