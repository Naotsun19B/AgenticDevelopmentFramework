// The clock button of a running agent's composer, which opens the schedule
// dialog for the composer's text.
//
// A composer item is not told which agent it serves: `useComposer()` has no
// agent ID. Paseo resolves `composers({ focused: true })` and
// `composers({ agentId })` to the same object for the same agent, so the focused
// agent is the one whose composer is that object. The person pressing the button
// is in that agent's composer; the text is compared as well, and when the
// focused composer is not this one, an agent whose composer holds the same text
// is taken only if it is the only one.

import {
  type PluginClientContext,
  type PluginComposer,
  type PluginComposerItemProps,
  useAgents,
  useComposer,
  useComposers,
  useTranslation,
} from '@getpaseo/plugin/client';
import { Action, useToast } from '@getpaseo/plugin/client/ui';
import { type ComponentType, type ReactElement, useEffect, useState, useSyncExternalStore } from 'react';

import { ScheduleDialog } from './schedule-dialog';
import { createScheduleDialogStore, type ScheduleDialogStore } from './schedule-dialog-store';
import { messages } from './translations';

/** The agents a post can go to: the ones a person works with, not hidden helpers. */
const AGENT_QUERY = { where: (agent: { background: boolean }) => !agent.background } as const;

/**
 * The agent `composer` belongs to, or null when it cannot be told. `composersOf`
 * resolves an agent's composer as `client.composers({ agentId })` does.
 */
export function agentIdOfComposer(
  composer: PluginComposer,
  focused: PluginComposer | undefined,
  agentIds: readonly string[],
  composersOf: (agentId: string) => readonly PluginComposer[],
): string | null {
  if (focused !== undefined && focused.prompt === composer.prompt) {
    const focusedId = agentIds.find((agentId) => composersOf(agentId)[0] === focused);
    if (focusedId !== undefined) {
      return focusedId;
    }
  }

  const sameText = agentIds.filter((agentId) => {
    const candidate = composersOf(agentId)[0];
    return (candidate !== undefined && candidate.context === 'agent' && candidate.prompt === composer.prompt);
  });
  return (sameText.length === 1 ? (sameText[0] ?? null) : null);
}

/** Makes the composer item, sharing `store` among its instances. */
function scheduleButtonOf(
  client: PluginClientContext,
  store: ScheduleDialogStore,
): ComponentType<PluginComposerItemProps> {
  return function ScheduleButton({ theme }: PluginComposerItemProps): ReactElement {
    const composer = useComposer();
    const [focused] = useComposers({ focused: true });
    const agentRefs = useAgents(AGENT_QUERY);
    const toast = useToast();
    const { t } = useTranslation(messages);

    // This instance among the mounted clock buttons. The pressed one draws the dialog; see the store.
    const [hostId] = useState(() => store.nextHostId());
    const isInFocusedComposer = (focused !== undefined && focused === composer);
    useEffect(() => {
      store.addHost(hostId, false);
      return () => {
        store.removeHost(hostId);
      };
    }, [hostId]);
    useEffect(() => {
      store.setHostFocus(hostId, isInFocusedComposer);
    }, [hostId, isInFocusedComposer]);

    const isDrawer = useSyncExternalStore(store.subscribe, () => store.isDrawer(hostId));
    const request = useSyncExternalStore(store.subscribe, store.request);
    const isBlank = (composer.prompt.trim() === '');

    const open = (): void => {
      if (isBlank) {
        toast.show(t('scheduleButton.writeFirst'));
        return;
      }

      const agentId = agentIdOfComposer(
        composer,
        focused,
        agentRefs.map((agentRef) => agentRef.id),
        (candidateId) => client.composers({ agentId: candidateId }),
      );
      if (agentId === null) {
        toast.error(t('scheduleButton.unknownAgent'));
        return;
      }

      store.open(agentId, hostId);
    };

    return (
      <>
        {(composer.context === 'agent' ?
          <Action title={t('scheduleButton.title')} icon='Clock' disabled={isBlank} onPress={open} /> :
          null
        )}
        {(isDrawer && request !== null ?
          (
            <ScheduleDialog
              key={request.agentId}
              client={client}
              agentId={request.agentId}
              colors={theme.colors}
              onClose={() => store.close()}
            />
          ) :
          null
        )}
      </>
    );
  };
}

/** Adds the clock button to composers; returns the remover. */
export function registerScheduleButton(client: PluginClientContext): () => void {
  const store = createScheduleDialogStore();
  const remove = client.addComposerItem({ id: 'schedule-message', Component: scheduleButtonOf(client, store) });
  return () => {
    store.close();
    void remove();
  };
}
