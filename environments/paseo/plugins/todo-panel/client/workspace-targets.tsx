import {
  type PluginClientContext,
  type PluginScreenProps,
  usePaseo,
  useRpc,
  useWorkspace,
  useWorkspaces,
} from '@getpaseo/plugin/client';
import { copyText, Modal, useToast } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';

import { CHAT_DEFAULTS } from '../shared/chat-defaults';
import type { Todo } from '../shared/vendored-modules/todo/model';
import { startChatWithText } from './vendored-modules/chat-starter/chat-starter';
import { useLatestChatTemplate } from './vendored-modules/chat-starter/latest-template';
import { openFileTab } from './vendored-modules/file-tab/open-file-tab';
import { Button } from './vendored-modules/todo/controls';

/** Workspace labels change independently of the open chooser. */
function WorkspaceButton({ id, theme, select }: Pick<PluginScreenProps, 'theme'> & {
  id: string;
  select: (id: string) => void;
}): ReactElement | null {
  const workspace = useWorkspace(id);
  if (!workspace) {
    return null;
  }
  const name = workspace.title || workspace.name;
  const label = [workspace.projectDisplayName, name, workspace.directory].join(' · ');
  return <Button theme={theme} label={label} onPress={() => select(id)} />;
}

/** A file and a chat use exactly the same workspace selection. */
type Request =
  | { kind: 'file'; item: Todo; path: string }
  | { kind: 'chat'; item: Todo };

/** Resolve the target before reading its latest agent or creating a chat. */
export function useWorkspaceTargets(
  client: PluginClientContext,
  props: Pick<PluginScreenProps, 'theme' | 'host' | 'navigation'>,
  current?: string,
): {
  open: (request: Request) => void;
  dialog: ReactElement | null;
  isStarting: boolean;
} {
  const { host, theme, navigation } = props;
  const [pending, setPending] = useState<Request>();
  const [chat, setChat] = useState<{ id: string; item: Todo }>();
  const started = useRef<typeof chat>(undefined);
  const paseo = usePaseo();
  const toast = useToast();
  const readNewChatDefault = useRpc(CHAT_DEFAULTS);
  const template = useLatestChatTemplate(chat?.id ?? '', host.id);
  const directory = useWorkspace(chat?.id ?? '', (workspace) => workspace.directory);
  const groups = useWorkspaces({
    hosts: [host.id],
    where: (workspace) => !workspace.archivingAt,
    orderBy: ['lastPromptAt', 'desc'],
    // Keep projectless workspaces available for untagged tasks.
    groupBy: (workspace) => workspace.projectId ?? '',
  });

  function targets(item: Todo): string[] {
    const ids = new Set(item.projects.flatMap((tag) => (typeof tag === 'string' ? [] : [tag.id])));
    if (!ids.size) {
      const fallback = current ?? groups[0]?.items[0]?.id;
      return (fallback ? [fallback] : []);
    }
    return groups.filter((group) => ids.has(group.key)).flatMap((group) => group.items.map((ref) => ref.id));
  }

  function reveal(id: string): void {
    if (id !== current) {
      navigation?.openWorkspace({ workspaceId: id, serverId: host.id });
    }
  }

  // The selected workspace and its agent become available in the render after the press.
  // Consume each request once even when creation itself changes the agent subscription.
  useEffect(() => {
    if (!chat || started.current === chat) {
      return;
    }
    started.current = chat;
    const { id, item } = chat;
    async function start(): Promise<void> {
      if (!directory || !targets(item).includes(id)) {
        throw new Error('The selected workspace is no longer available.');
      }
      await startChatWithText({
        paseo,
        composers: (selector) => client.composers(selector),
        workspaceLayout: client.workspaceLayout(id),
        readNewChatDefault,
        revealWorkspace: () => reveal(id),
      }, id, directory, template, item.text);
    }
    void start().catch(async (error: unknown) => {
      try {
        await copyText(item.text);
        toast.error('Could not prepare chat. TODO copied to clipboard. ' + String(error));
      } catch {
        toast.error('Could not prepare chat. ' + String(error));
      }
    }).finally(() => setChat(undefined));
  });

  function show(id: string, request: Request): void {
    setPending(undefined);
    if (request.kind === 'chat') {
      setChat({ id, item: request.item });
    } else {
      reveal(id);
      openFileTab(client.workspaceLayout(id), null, request.path);
    }
  }

  function open(request: Request): void {
    const matches = targets(request.item);
    if (matches.length === 1) {
      show(matches[0], request);
    } else {
      setPending(request);
    }
  }

  const isStarting = chat !== undefined;
  if (!pending) {
    return { open, dialog: null, isStarting };
  }
  const matches = targets(pending.item);
  const content = (pending.kind === 'file' ? pending.path : pending.item.text);
  const dialog = (
    <Modal open title={(pending.kind === 'file' ? 'Open in workspace' : 'New chat in workspace')} onOpenChange={(isOpen) => {
      if (!isOpen) {
        setPending(undefined);
      }
    }}>
      <Modal.Content>
        <Text selectable style={{ color: theme.colors.foregroundMuted }}>{content}</Text>
        {matches.map((id) => (
          <WorkspaceButton key={id} id={id} theme={theme} select={() => show(id, pending)} />
        ))}
        {!matches.length && <>
          <Text style={{ color: theme.colors.foreground }}>No connected workspace for this task.</Text>
          <Button theme={theme} label={(pending.kind === 'file' ? 'Copy path' : 'Copy TODO')} onPress={() => {
            void copyText(content).then(() => setPending(undefined), (error: unknown) => toast.error(String(error)));
          }} />
        </>}
        <Button theme={theme} label="Cancel" onPress={() => setPending(undefined)} />
      </Modal.Content>
    </Modal>
  );
  return { open, dialog, isStarting };
}
