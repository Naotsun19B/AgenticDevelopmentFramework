import { useAgent, useAgents, usePaseo, useRpc, useWorkspace, type PluginClientContext } from '@getpaseo/plugin/client';
import { useToast } from '@getpaseo/plugin/client/ui';
import { useState, type CSSProperties, type ReactElement } from 'react';

import { CHAT_DEFAULTS } from '../shared/chat-defaults';
import { openEmptyChat } from './vendored-modules/chat-starter/chat-starter';
import { useLatestChatTemplate } from './vendored-modules/chat-starter/latest-template';
import { appendFrameReference, captureFrame } from './vendored-modules/media-player/frame';

const NEW_CHAT = 'new-chat';

interface ShareProps {
  // Resolve a fresh composer after each asynchronous operation.
  client: PluginClientContext;

  // Only chats in this workspace on this host are eligible.
  workspaceId: string;

  // Host serving the source video.
  hostId: string;

  // Full host path for the AI to locate the source.
  path: string;

  // Current media element at the time of the click.
  player: Readonly<{ current: HTMLMediaElement | null }>;

  // Match the speed selector and theme of the containing player.
  control: CSSProperties;
}

function ChatOption({ agentId }: Readonly<{ agentId: string }>): ReactElement | null {
  const chat = useAgent(agentId, (agent) => ({ title: agent.title, provider: agent.provider }));
  if (!chat) {
    return null;
  }

  return <option value={agentId}>{chat.title || 'Untitled'} · {chat.provider} · {agentId.slice(-6)}</option>;
}

/** Never route a paste by title, draft contents, or whichever input happens to be visible. */
function targetOf(client: PluginClientContext, agentId: string) {
  const [target] = client.composers({ agentId });
  if (!target || target !== client.composers({ focused: true })[0]) {
    throw new Error('Chat focus changed. Select the destination again.');
  }

  return target;
}

/**
 * Plugin resource attachments become plain text in Paseo 0.21.4. Use the focused
 * composer's image paste handler without reading or replacing the OS clipboard.
 */
async function attachImage(client: PluginClientContext, agentId: string, image: File): Promise<void> {
  targetOf(client, agentId);
  const input = document.activeElement;
  const root = input?.closest('[data-testid="message-input-root"]');
  if (!root || !input || !input.matches('textarea, [contenteditable="true"]')) {
    throw new Error('The selected chat input is unavailable.');
  }

  const count = () => root.querySelectorAll('[data-testid="composer-image-attachment-pill"]').length;
  const before = count();
  const transfer = new DataTransfer();
  transfer.items.add(image);
  const paste = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
  input.dispatchEvent(paste);
  if (!paste.defaultPrevented) {
    throw new Error('This chat cannot accept an image. No text was added.');
  }

  // The host persists the image asynchronously and can reject it after accepting paste.
  const deadline = Date.now() + 10000;
  while (count() <= before) {
    if (!root.isConnected || Date.now() >= deadline) {
      throw new Error('Could not confirm the image attachment. Check the draft before retrying.');
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Add one image and its source to a new or existing chat without submitting the draft. */
export function ShareFrame(props: Readonly<ShareProps>): ReactElement {
  const { client, hostId, workspaceId, player, path, control } = props;
  const toast = useToast();
  const paseo = usePaseo();
  const readNewChatDefault = useRpc(CHAT_DEFAULTS);
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const template = useLatestChatTemplate(workspaceId, hostId);
  const [selection, setSelection] = useState('');
  const [isSharing, setSharing] = useState(false);
  const chats = useAgents({
    hosts: [hostId],
    where: (agent) => (
      agent.workspaceId === workspaceId &&
      !agent.background &&
      agent.parentAgentId === null &&
      agent.status !== 'closed'
    ),
    orderBy: ['lastActivityAt', 'desc'],
  });
  const defaultChoice = (chats.length === 1 ? chats[0].id : '');
  const selected = selection || (chats.length === 0 ? NEW_CHAT : defaultChoice);
  const canShare = (selected === NEW_CHAT ? !!directory : chats.some((chat) => chat.id === selected));

  async function destinationId(): Promise<string> {
    if (selected !== NEW_CHAT) {
      return selected;
    }

    if (!directory) {
      throw new Error('The video workspace is no longer available.');
    }

    const { agentId } = await openEmptyChat({
      paseo,
      composers: (selector) => client.composers(selector),
      workspaceLayout: client.workspaceLayout(workspaceId),
      readNewChatDefault,
    }, workspaceId, directory, template);
    // A retry should reuse the new chat even if image attachment fails.
    setSelection(agentId);
    return agentId;
  }

  async function share(): Promise<void> {
    const video = player.current;
    if (!(video instanceof HTMLVideoElement) || isSharing || !canShare) {
      return;
    }

    setSharing(true);
    try {
      const frame = await captureFrame(video);
      if (player.current !== video) {
        throw new Error('Video is no longer available.');
      }

      const agentId = await destinationId();
      const [target] = client.composers({ agentId });
      if (!target) {
        throw new Error('Video or chat is no longer available.');
      }

      await target.focus();
      await attachImage(client, agentId, frame.image);
      const composer = targetOf(client, agentId);
      const prompt = appendFrameReference(composer.prompt, path, frame.position);
      composer.setPrompt(prompt);
      await composer.focus({ selection: { start: prompt.length, end: prompt.length } });
    } catch (error: unknown) {
      toast.error((error instanceof Error ? error.message : 'Could not share the frame.'));
    } finally {
      setSharing(false);
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, maxWidth: '100%' }}>
      <select
        aria-label="Destination chat"
        disabled={isSharing}
        style={{ ...control, maxWidth: '100%', width: 260 }}
        value={(canShare ? selected : '')}
        onChange={(event) => setSelection(event.target.value)}
      >
        <option value="" disabled>Choose a chat</option>
        <option value={NEW_CHAT} disabled={!directory}>New chat</option>
        {chats.map((chat) => <ChatOption key={chat.id} agentId={chat.id} />)}
      </select>
      <button
        style={{ ...control, opacity: (canShare ? 1 : 0.6) }}
        disabled={!canShare || isSharing}
        title="Pause and add the current frame, video path and time to the draft"
        onClick={() => void share()}
      >
        {(isSharing ? 'Sharing…' : 'Share frame')}
      </button>
    </div>
  );
}
