import type { PluginClientContext, PluginFilePanelProps } from '@getpaseo/plugin/client';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import { ShareFrame } from './client/share-frame';
import {
  loadPolicy,
  MEDIA_EXTENSIONS,
  mediaType,
  openPreview,
  PLAYBACK_RATES,
  playbackError,
} from './client/vendored-modules/media-player/playback';

/** One mount owns a single file revision and any consent to load it. */
function Preview(props: Readonly<PluginFilePanelProps & { client: PluginClientContext }>): ReactElement {
  const { file, theme, client, host, workspaceId } = props;
  const { colors } = theme;
  const type = mediaType(file.extension);
  const policy = loadPolicy(file.size);
  const [shouldLoad, setShouldLoad] = useState(policy === 'auto');
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [rate, setRate] = useState(1);
  const [isLooping, setLooping] = useState(false);
  const player = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    if (!shouldLoad || !type || policy === 'empty') {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    void openPreview(() => file.readBytes(), type, signal).then((source) => {
      if (source && !signal.aborted) {
        setUrl(source);
      }
    }).catch((reason: unknown) => {
      if (!signal.aborted) {
        setError((reason instanceof Error ? reason.message : 'Could not read this file.'));
      }
    });
    return () => controller.abort();
  }, [file, type, policy, shouldLoad, attempt]);

  const VideoOrAudio = (type?.startsWith('video/') ? 'video' : 'audio');
  const size = (
    file.size < 10_000 ?
    `${file.size.toLocaleString()} bytes` :
    `${(file.size / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} MB`
  );
  const control = {
    color: colors.foreground,
    backgroundColor: colors.surface2,
    border: `1px solid ${colors.border}`,
    padding: '5px 10px',
    borderRadius: 6,
    cursor: 'pointer',
    font: 'inherit',
  } as const;

  function retry(): void {
    setError('');
    setUrl('');
    setAttempt((count) => count + 1);
  }

  return (
    <section
      aria-label="Media player"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        alignItems: 'center',
        justifyContent: 'safe center',
        gap: 14,
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        padding: 16,
        font: '14px system-ui',
        color: colors.foreground,
        background: colors.surface0,
      }}
    >
      <div style={{ textAlign: 'center', overflowWrap: 'anywhere', maxWidth: '100%' }}>
        <strong>{file.name}</strong>
        <div style={{ color: colors.foregroundMuted, marginTop: 4 }}>{size}</div>
      </div>
      {(!type || policy === 'empty') && (
        <div role="alert">{(!type ? 'Unsupported file type.' : 'This file is empty.')}</div>
      )}
      {!shouldLoad && type && policy !== 'empty' && (
        <>
          <div style={{ maxWidth: 440, textAlign: 'center' }}>
            The entire file will be loaded into memory.
            {policy === 'warn' && (
              <strong style={{ display: 'block', color: colors.statusDanger, marginTop: 6 }}>
                Large file. Loading may use several times the file size and make Paseo unresponsive.
              </strong>
            )}
          </div>
          <button style={control} onClick={() => setShouldLoad(true)}>Load preview</button>
        </>
      )}
      {shouldLoad && !url && !error && <div role="status">Loading preview…</div>}
      {error && (
        <>
          <div role="alert" style={{ overflowWrap: 'anywhere', color: colors.statusDanger }}>{error}</div>
          <button style={control} onClick={retry}>Retry</button>
        </>
      )}
      {url && !error && (
        <>
          <VideoOrAudio
            ref={(element) => { player.current = element; }}
            aria-label={file.name}
            controls
            playsInline
            loop={isLooping}
            src={url}
            onLoadedMetadata={(event) => { event.currentTarget.playbackRate = rate; }}
            onRateChange={(event) => setRate(event.currentTarget.playbackRate)}
            onError={(event) => {
              const failure = event.currentTarget.error;
              setError(playbackError(failure?.code, failure?.message));
            }}
            style={{ width: '100%', maxWidth: (VideoOrAudio === 'audio' ? 640 : '100%'), minHeight: 54 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
            <label>
              Speed{' '}
              <select
                style={control}
                value={rate}
                onChange={(event) => {
                  if (player.current) {
                    player.current.playbackRate = Number(event.target.value);
                  }
                }}
              >
                {PLAYBACK_RATES.map((speed) => <option key={speed} value={speed}>{speed}×</option>)}
              </select>
            </label>
            <label style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isLooping}
                onChange={(event) => setLooping(event.target.checked)}
                style={{ accentColor: colors.accent }}
              /> Loop
            </label>
          </div>
          {VideoOrAudio === 'video' && (
            <ShareFrame
              client={client}
              hostId={host.id}
              workspaceId={workspaceId}
              path={file.path}
              player={player}
              control={control}
            />
          )}
        </>
      )}
    </section>
  );
}

/** Reset the preview on replacement, including changes that preserve the file size. */
function FilePanel(props: Readonly<PluginFilePanelProps & { client: PluginClientContext }>): ReactElement {
  const { file } = props;
  const [revision, setRevision] = useState(0);
  const [isDeleted, setDeleted] = useState(false);
  useEffect(() => {
    setDeleted(false);
    return file.watch((event) => {
      setDeleted(event.type === 'deleted');
      setRevision((previous) => previous + 1);
    });
  }, [file]);

  if (isDeleted) {
    return <div role="alert" style={{ color: props.theme.colors.foreground }}>File deleted.</div>;
  }

  // Paseo can restore a previously seen version without sending a watch event.
  const version = JSON.stringify([file.path, file.size, file.modifiedAt, revision]);
  return <Preview key={version} {...props} />;
}

/** Use the desktop/web renderer's built-in codecs and media controls. */
export default function activate(client: PluginClientContext): ReturnType<PluginClientContext['addFilePanel']> {
  if (typeof document === 'undefined') {
    return () => {};
  }

  return client.addFilePanel({
    id: 'media',
    title: 'Media Player',
    icon: 'Play',
    files: { extensions: MEDIA_EXTENSIONS },
    Component: (props) => <FilePanel {...props} client={client} />,
  });
}
