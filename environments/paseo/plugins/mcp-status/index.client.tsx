import type { PluginButtonRegistration, PluginClientContext, PluginText } from '@getpaseo/plugin/client';

import { mcpPopoverOf } from './client/mcp-popover';
import { messages } from './client/translations';
import { createAgentPills } from './client/vendored-modules/agent-pills/agent-pills';
import { mcpPillAgentsWatch } from './shared/contracts';

/** The pill's Lucide icon. */
const PILL_ICON = 'Plug';

/** A pill ID for an agent: the app accepts only lowercase letters, digits and hyphens. */
function pillIdOf(agentId: string): string {
  return `mcp-status-${agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/**
 * Adds an MCP pill above every agent's composer. Pressing it opens a popover with
 * the MCP servers the agent's session loads, whether each one connects, and a
 * button that reloads the session so they all reconnect.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The pill of each agent, by agent ID.
  const pills = new Map<string, PluginButtonRegistration<PluginText>>();
  const group = createAgentPills(client, 'mcp-status', messages.message('pill.title'));

  const subscription = client.subscribe(mcpPillAgentsWatch, {}, (event) => {
    const listed = new Set<string>();
    for (const { agentId, workspaceId } of event.agents) {
      listed.add(agentId);
      if (pills.has(agentId)) {
        continue;
      }

      pills.set(agentId, group.add({
        id: pillIdOf(agentId),
        workspaceId,
        agentId,
        button: {
          title: client.i18n.t(messages, 'pill.title'),
          label: client.i18n.t(messages, 'pill.label'),
          icon: PILL_ICON,
          behavior: { kind: 'popover', Content: mcpPopoverOf(client, agentId) },
        },
      }));
    }

    for (const [agentId, registration] of pills) {
      if (!listed.has(agentId)) {
        registration.remove();
        pills.delete(agentId);
      }
    }
  });

  return () => {
    subscription();
    for (const registration of pills.values()) {
      registration.remove();
    }
    pills.clear();
    group.dispose();
  };
}
