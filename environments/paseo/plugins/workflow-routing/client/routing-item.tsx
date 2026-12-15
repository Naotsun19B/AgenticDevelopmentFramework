// The composer item that routes a workflow skill to its model. Paseo gives
// plugins no hook on sending a message, so the item acts while the message is
// typed: once the composer's text opens with a routed workflow skill, it switches
// the composer to the skill's model, so the message goes to that model when it is
// sent. A running chat cannot change its provider; when the skill is set to
// another provider, the item offers a button that runs the skill in a new chat
// of that provider and model in the same workspace, started in that provider's
// new-chat mode (Plugin Settings > New Chat), and empties this composer.
//
// Each target is switched to once per composer while the text names the skill:
// a model the person picks by hand afterwards is kept, and a switch the provider
// refuses is not tried again until the text changes to another skill or empties.
//
// A composer item is not told which agent it serves. The agent is found as the
// auto-resume-status plugin finds it: Paseo resolves `composers({ focused: true })`
// and `composers({ agentId })` to the same object for the same agent, so the
// focused agent is the one whose composer is that object; failing that, an agent
// whose composer holds the same text is taken only if it is the only one.

import {
  type PluginClientContext,
  type PluginComposer,
  type PluginComposerItemProps,
  useAgents,
  useComposer,
  useComposers,
  useTranslation,
} from '@getpaseo/plugin/client';
import { Action, Icon } from '@getpaseo/plugin/client/ui';
import { type ComponentType, type ReactElement, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';

import { newChatDefaultRead } from '../shared/contracts';
import { newChatProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import {
  type StepTarget,
  type WorkflowInvocation,
  newChatRequestFor,
} from '../shared/vendored-modules/workflow-routing/routing';
import { composerRoutingOf, providerLabelOf, targetKeyOf } from './composer-routing';
import type { RoutingStore } from './routing-store';
import { messages } from './translations';

/** The agents a composer can belong to: the ones a person works with, not hidden helpers. */
const AGENT_QUERY = { where: (agent: { background: boolean }) => !agent.background } as const;

/** The Lucide icon beside the route the composer was switched to. */
const ROUTE_ICON = 'Route';

/** The Lucide icon of the button that runs the skill in a new chat. */
const NEW_CHAT_ICON = 'MessageSquarePlus';

/** The size of the route's text and icon, small beside the composer's controls. */
const ROUTE_TEXT_SIZE = 11;

/**
 * The target each composer was last switched to, shared by every instance of the
 * item (Paseo may mount a second one in the overflow sheet), so one composer is
 * switched once.
 */
const requestedTargets = new WeakMap<PluginComposer, string>();

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/**
 * The agent `composer` belongs to, or null when it cannot be told. `composersOf`
 * resolves an agent's composer as `client.composers({ agentId })` does.
 */
function agentIdOfComposer(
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

/** Makes the composer item, reading the routing from `store`. */
export function routingItemOf(
  client: PluginClientContext,
  store: RoutingStore,
): ComponentType<PluginComposerItemProps> {
  return function WorkflowRoutingItem({ theme }: PluginComposerItemProps): ReactElement | null {
    const composer = useComposer();
    const [focused] = useComposers({ focused: true });
    const agentRefs = useAgents(AGENT_QUERY);
    const routing = useSyncExternalStore(store.subscribe, store.get);
    const { t } = useTranslation(messages);

    // The target this instance last switched to, and why the switch was refused, if it was.
    const requestedKey = useRef<string | null>(null);
    const [failedKey, setFailedKey] = useState<string | null>(null);

    const composerRouting = composerRoutingOf(
      composer.context,
      composer.prompt,
      routing,
      composer.agent.provider,
      composer.agent.model,
    );
    const targetKey = (composerRouting.kind === 'none' ? null : targetKeyOf(composerRouting.target));
    const switchTarget = (composerRouting.kind === 'switch' ? composerRouting.target : null);
    const shouldSetProvider = (composerRouting.kind === 'switch' && composerRouting.shouldSetProvider);

    useEffect(() => {
      // Text that names no routed skill forgets the switch, so the next skill typed is switched again.
      if (targetKey === null) {
        requestedKey.current = null;
        requestedTargets.delete(composer);
        setFailedKey(null);
        return;
      }

      if (
        switchTarget === null ||
        requestedKey.current === targetKey ||
        requestedTargets.get(composer) === targetKey
      ) {
        return;
      }

      requestedKey.current = targetKey;
      requestedTargets.set(composer, targetKey);
      setFailedKey(null);

      const switchComposer = async (target: StepTarget): Promise<void> => {
        if (shouldSetProvider) {
          const snapshot = await client.paseo.providers.snapshot();
          await composer.setProvider(newChatProviderId(target.provider, snapshot.entries));
        }

        await composer.setModel(target.model);
      };
      void switchComposer(switchTarget).catch((error: unknown) => {
        console.warn(`[workflow-routing] could not switch to ${targetKey}: ${messageOf(error)}`);
        setFailedKey(targetKey);
      });
    }, [composer, targetKey, switchTarget?.provider, switchTarget?.model, shouldSetProvider]);

    const runInNewChat = async (target: StepTarget, invocation: WorkflowInvocation): Promise<void> => {
      const agentId = agentIdOfComposer(
        composer,
        focused,
        agentRefs.map((agentRef) => agentRef.id),
        (candidateId) => client.composers({ agentId: candidateId }),
      );
      const refreshed = (agentId === null ? null : await client.paseo.agents.ref(agentId).refresh());
      const workspaceId = refreshed?.agent.workspaceId;
      if (workspaceId === undefined) {
        throw new Error(t('item.unknownChat'));
      }

      const { modeId } = await client.rpc(newChatDefaultRead, { provider: target.provider });
      const snapshot = await client.paseo.providers.snapshot();
      const provider = newChatProviderId(target.provider, snapshot.entries);
      const request = newChatRequestFor({ ...target, provider }, invocation);
      const newAgent = await client.paseo.workspaces.ref(workspaceId).agents.create({
        config: { provider: request.provider, modeId: modeId ?? undefined },
        prompt: request.prompt,
      });
      client.workspaceLayout(workspaceId).open({ panelId: 'paseo/agent', params: { agentId: newAgent.id } });
      composer.setPrompt('');
    };

    if (composerRouting.kind === 'new-chat') {
      const { target, invocation } = composerRouting;
      return (
        <Action
          title={t('item.runInNewChat', { provider: providerLabelOf(target.provider), model: target.model })}
          icon={NEW_CHAT_ICON}
          onPress={() => runInNewChat(target, invocation)}
        />
      );
    }

    if (composerRouting.kind === 'switch' && failedKey === targetKey) {
      return (
        <RouteLine
          label={t('item.switchFailed', { model: composerRouting.target.model })}
          color={theme.colors.statusDanger}
        />
      );
    }

    // Only a composer this item switched says where the message goes; one already on the target draws nothing.
    const isSwitchedHere = (requestedKey.current === targetKey || requestedTargets.get(composer) === targetKey);
    if (composerRouting.kind === 'on-target' && isSwitchedHere) {
      return (
        <RouteLine
          label={t('item.routed', { skill: composerRouting.skill, model: composerRouting.target.model })}
          color={theme.colors.foregroundMuted}
        />
      );
    }

    return null;
  };
}

/** One short line beside the composer's controls: the route icon and `label`, in `color`. */
function RouteLine({ label, color }: { label: string; color: string }): ReactElement {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Icon name={ROUTE_ICON} size={ROUTE_TEXT_SIZE + 1} color={color} />
      <Text style={{ fontSize: ROUTE_TEXT_SIZE, color }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** Adds the routing item to every composer; returns the remover. */
export function registerRoutingItem(client: PluginClientContext, store: RoutingStore): () => void {
  const remove = client.addComposerItem({ id: 'workflow-routing', Component: routingItemOf(client, store) });
  return () => {
    void remove();
  };
}
