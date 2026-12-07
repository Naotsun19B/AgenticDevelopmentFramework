// The clear pill sends `/clear` in Claude's chat or opens a fresh chat for
// Codex and Antigravity, leaving the previous chat available in history.
//
// A press arms the pill and a second press within the set time clears the chat, so
// a stray press clears nothing. While armed, the pill's icon is a box whose fill
// drains over that time; Paseo draws the pill itself, so the icon slot is the only
// place a plugin can draw the countdown.
//
// A stopgap until Paseo can clear a provider session inside the same chat
// (getpaseo/paseo discussion 11406); remove this module once it can.

import type {
  PluginButton,
  PluginButtonIconProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from '@getpaseo/plugin/client';
import { type ComponentType, type ReactElement, useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';

import { type ClearableAgent, type CommandOffersEvent, commandClearRun } from '../shared/contracts';
import { messages } from './translations';

/** The Lucide icon of a pill waiting for its first press. */
const IDLE_ICON = 'Eraser';

/** How much of the icon slot the draining box leaves around itself. */
const DRAIN_BOX_INSET_RATIO = 0.12;

/** The draining box's border width, in points. */
const DRAIN_BOX_BORDER_WIDTH = 1.5;

/** One agent's clear pill. */
interface ShownClearPill {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The workspace and behavior reported by the daemon for this pill.
  agent: ClearableAgent;

  // The timer that disarms the pill when no second press came in time, while armed.
  disarmTimer: ReturnType<typeof setTimeout> | undefined;
}

/** What the module offers its entry: matching the pills to an event, and removing them all. */
export interface ClearPills {
  /** Adds a pill for each agent the event lists, and removes the pills of the rest. */
  sync(event: CommandOffersEvent): void;

  /** Removes every pill and stops its timer. */
  dispose(): void;
}

/** The pill ID of an agent. The app accepts only lowercase letters, digits and hyphens. */
function clearPillIdOf(agentId: string): string {
  return `command-buttons-clear-${agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/**
 * Makes the icon of an armed pill: a box whose fill drains from full to empty by
 * the time the wait ends. The start time is kept outside the component, so a
 * remount (the app may draw the pill again) resumes the drain instead of
 * refilling the box.
 */
function drainIconOf(armedAt: number, durationMs: number): ComponentType<PluginButtonIconProps> {
  return function DrainingClearIcon({ size, color }: PluginButtonIconProps): ReactElement {
    const remainingRatio = Math.max(0, 1 - (Date.now() - armedAt) / durationMs);
    const fill = useRef(new Animated.Value(remainingRatio)).current;

    useEffect(() => {
      const drain = Animated.timing(fill, {
        toValue: 0,
        duration: remainingRatio * durationMs,
        easing: Easing.linear,
        useNativeDriver: false,
      });
      drain.start();
      return () => drain.stop();
    }, []);

    const inset = Math.round(size * DRAIN_BOX_INSET_RATIO);
    const fillWidth = fill.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

    return (
      <View style={{ width: size, height: size, padding: inset }}>
        <View
          style={{
            flex: 1,
            borderWidth: DRAIN_BOX_BORDER_WIDTH,
            borderColor: color,
            borderRadius: 3,
            overflow: 'hidden',
          }}
        >
          <Animated.View style={{ width: fillWidth, height: '100%', backgroundColor: color }} />
        </View>
      </View>
    );
  };
}

/** Keeps one clear pill above each eligible agent's composer. */
export function createClearPills(client: PluginClientContext): ClearPills {
  // The pill of each agent, by agent ID.
  const pills = new Map<string, ShownClearPill>();

  // The wait for the second press, in milliseconds, as the latest event set it.
  let confirmMs = 0;

  const stopTimer = (shown: ShownClearPill): void => {
    clearTimeout(shown.disarmTimer);
    shown.disarmTimer = undefined;
  };

  const idleButtonOf = (agent: ClearableAgent): PluginButton<PluginText> => ({
    title: messages.message(agent.opensNewChat ? 'clearPill.newChatTitle' : 'clearPill.title'),
    label: messages.message('clearPill.label'),
    icon: IDLE_ICON,
    behavior: { kind: 'action', onPress: () => arm(agent.agentId) },
  });

  const disarm = (agentId: string): void => {
    const shown = pills.get(agentId);
    if (shown === undefined) {
      return;
    }

    stopTimer(shown);
    shown.registration.update(idleButtonOf(shown.agent));
  };

  const send = async (agent: ClearableAgent): Promise<void> => {
    disarm(agent.agentId);
    const result = await client.rpc(commandClearRun, { agentId: agent.agentId });
    if (!result.isStarted) {
      throw new Error(result.reason ?? 'Could not clear the chat.');
    }

    if (result.newAgentId !== undefined) {
      client.workspaceLayout(agent.workspaceId).open({
        panelId: 'paseo/agent',
        params: { agentId: result.newAgentId },
      });
    }
  };

  // The first press: the pill asks for a second one and drains its icon until the wait ends.
  function arm(agentId: string): void {
    const shown = pills.get(agentId);
    if (shown === undefined) {
      return;
    }

    stopTimer(shown);
    const armedMs = confirmMs;
    shown.registration.update({
      label: messages.message('clearPill.confirmLabel'),
      icon: drainIconOf(Date.now(), armedMs),
      behavior: { kind: 'action', onPress: () => send(shown.agent) },
    });
    shown.disarmTimer = setTimeout(() => disarm(agentId), armedMs);
  }

  const addPill = (agent: ClearableAgent): void => {
    const registration = client.addComposerPill({
      id: clearPillIdOf(agent.agentId),
      workspaceId: agent.workspaceId,
      agentId: agent.agentId,
      button: idleButtonOf(agent),
    });
    pills.set(agent.agentId, { registration, agent, disarmTimer: undefined });
  };

  const removePill = (agentId: string): void => {
    const shown = pills.get(agentId);
    if (shown === undefined) {
      return;
    }

    stopTimer(shown);
    shown.registration.remove();
    pills.delete(agentId);
  };

  return {
    sync(event: CommandOffersEvent): void {
      confirmMs = event.clearConfirmSeconds * 1000;
      const listed = new Set<string>();
      for (const agent of event.clearableAgents) {
        listed.add(agent.agentId);
        if (!pills.has(agent.agentId)) {
          addPill(agent);
        }
      }

      for (const agentId of [...pills.keys()]) {
        if (!listed.has(agentId)) {
          removePill(agentId);
        }
      }
    },

    dispose(): void {
      for (const agentId of [...pills.keys()]) {
        removePill(agentId);
      }
    },
  };
}
