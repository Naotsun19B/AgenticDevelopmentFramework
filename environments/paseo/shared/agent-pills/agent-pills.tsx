import type {
  PluginButton,
  PluginButtonRegistration,
  PluginClientContext,
  PluginComposerPillContribution,
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
  PluginText,
} from '@getpaseo/plugin/client';
import * as ui from '@getpaseo/plugin/client/ui';
import { type ReactElement, useEffect, useSyncExternalStore } from 'react';

/** Only button data is shared. Paseo keeps the anchor and open state on the pressed item. */
export function createAgentPills(
  client: PluginClientContext,
  id: string,
  title: PluginText,
): {
  add: (entry: PluginComposerPillContribution<PluginText>) => PluginButtonRegistration<PluginText>;
  dispose: () => void;
} {
  // Older hosts have no item API. Actions also keep their original press handling.
  if (typeof client.addComposerPillItem !== 'function' || !ui.ComposerPill) {
    return { add: (entry) => client.addComposerPill(entry), dispose: () => {} };
  }

  const buttons = new Map<string, PluginButton<PluginText>>();
  const listeners = new Set<() => void>();

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function useButton(workspaceId: string, agentId: string): PluginButton<PluginText> | undefined {
    return useSyncExternalStore(subscribe, () => buttons.get(JSON.stringify([workspaceId, agentId])));
  }

  // A live popover must follow status updates and close if its agent leaves the list.
  function Popover(props: PluginComposerPillPopoverProps): ReactElement | null {
    const behavior = useButton(props.workspaceId, props.agentId)?.behavior;
    const Content = (behavior?.kind === 'popover' ? behavior.Content : undefined);
    const { close } = props;
    useEffect(() => {
      if (!Content) {
        close();
      }
    }, [Content, close]);
    return (Content ? <Content {...props} context="agent" /> : null);
  }

  function Item({ workspaceId, agentId, openPopover }: PluginComposerPillItemProps): ReactElement | null {
    const button = useButton(workspaceId, agentId);
    if (!button || typeof button.icon !== 'string' || typeof button.label !== 'string') {
      return null;
    }

    return (
      <ui.ComposerPill
        icon={button.icon}
        label={button.label}
        title={(typeof button.title === 'string' ? button.title : undefined)}
        onPress={() => openPopover(Popover)}
      />
    );
  }

  const unregister = client.addComposerPillItem({ id, title, Component: Item });

  function add(entry: PluginComposerPillContribution<PluginText>): PluginButtonRegistration<PluginText> {
    if (entry.button.behavior.kind !== 'popover') {
      return client.addComposerPill(entry);
    }

    const key = JSON.stringify([entry.workspaceId, entry.agentId]);
    let current = entry.button;
    buttons.set(key, current);
    listeners.forEach((listener) => listener());
    return {
      update(patch) {
        if (buttons.get(key) === current) {
          current = { ...current, ...patch };
          buttons.set(key, current);
          listeners.forEach((listener) => listener());
        }
      },
      remove() {
        if (buttons.get(key) === current) {
          buttons.delete(key);
          listeners.forEach((listener) => listener());
        }
      },
    };
  }

  return { add, dispose: () => { void unregister(); } };
}
