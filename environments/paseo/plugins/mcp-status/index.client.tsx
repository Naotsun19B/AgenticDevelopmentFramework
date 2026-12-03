import type { PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';

import { mcpPopoverOf } from './client/mcp-popover';
import { mcpPillAgentsWatch } from './shared/contracts';

/** The pill's tooltip, label and Lucide icon. */
const PILL_TITLE = 'MCP servers';
const PILL_LABEL = 'MCP';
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
  const pills = new Map<string, PluginButtonRegistration>();

  const subscription = client.subscribe(mcpPillAgentsWatch, {}, (event) => {
    const listed = new Set<string>();
    for (const { agentId, workspaceId } of event.agents) {
      listed.add(agentId);
      if (pills.has(agentId)) {
        continue;
      }

      pills.set(agentId, client.addComposerPill({
        id: pillIdOf(agentId),
        workspaceId,
        agentId,
        button: {
          title: PILL_TITLE,
          label: PILL_LABEL,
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
  };
}
