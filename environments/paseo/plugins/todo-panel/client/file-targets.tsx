import {
  type PluginClientContext,
  type PluginScreenProps,
  useWorkspace,
  useWorkspaces,
} from '@getpaseo/plugin/client';
import { copyText, Modal } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Text } from 'react-native';

import type { Todo } from '../shared/vendored-modules/todo/model';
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

/** Both the sidebar and tabs route attachments through the assigned projects. */
export function useFileTargets(
  client: PluginClientContext,
  props: Pick<PluginScreenProps, 'theme' | 'host' | 'navigation'>,
  current?: string,
): { open: (item: Todo, path: string) => void; dialog: ReactElement | null } {
  const { host, theme, navigation } = props;
  const [pending, setPending] = useState<{ item: Todo; path: string }>();
  const groups = useWorkspaces({
    hosts: [host.id],
    where: (workspace) => !workspace.archivingAt,
    orderBy: ['lastPromptAt', 'desc'],
    groupBy: (workspace) => workspace.projectId,
  });

  function targets(item: Todo): string[] {
    const ids = new Set(item.projects.flatMap((tag) => (typeof tag === 'string' ? [] : [tag.id])));
    if (!ids.size) {
      const fallback = current ?? groups[0]?.items[0]?.id;
      return (fallback ? [fallback] : []);
    }
    return groups.filter((group) => ids.has(group.key)).flatMap((group) => group.items.map((ref) => ref.id));
  }

  function show(id: string, path: string): void {
    setPending(undefined);
    if (id !== current) {
      navigation?.openWorkspace({ workspaceId: id, serverId: host.id });
    }
    openFileTab(client.workspaceLayout(id), null, path);
  }

  function open(item: Todo, path: string): void {
    const matches = targets(item);
    if (matches.length === 1) {
      show(matches[0], path);
    } else {
      setPending({ item, path });
    }
  }

  if (!pending) {
    return { open, dialog: null };
  }
  const matches = targets(pending.item);
  const dialog = (
    <Modal open title="Open in workspace" onOpenChange={(isOpen) => {
      if (!isOpen) {
        setPending(undefined);
      }
    }}>
      <Modal.Content>
        <Text selectable style={{ color: theme.colors.foregroundMuted }}>{pending.path}</Text>
        {matches.map((id) => (
          <WorkspaceButton key={id} id={id} theme={theme} select={() => show(id, pending.path)} />
        ))}
        {!matches.length && <>
          <Text style={{ color: theme.colors.foreground }}>No connected workspace for this task.</Text>
          <Button theme={theme} label="Copy path" onPress={() => {
            void copyText(pending.path).then(() => setPending(undefined));
          }} />
        </>}
        <Button theme={theme} label="Cancel" onPress={() => setPending(undefined)} />
      </Modal.Content>
    </Modal>
  );
  return { open, dialog };
}
