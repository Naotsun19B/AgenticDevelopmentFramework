import { useAgent, useAgents } from '@getpaseo/plugin/client';
import { useMemo } from 'react';

import { type ChatTemplate, isTemplateCandidate, templateOf } from './chat-starter';

/**
 * The template a new chat copies: the workspace's agent with the latest activity,
 * or null when the workspace has none. Selected field by field, so the panel
 * re-renders only when the template changes, not on every turn of the agent.
 */
export function useLatestChatTemplate(workspaceId: string, hostId: string): ChatTemplate | null {
  const query = useMemo(
    () => ({
      hosts: [hostId],
      where: (agent: Parameters<typeof isTemplateCandidate>[0]) => isTemplateCandidate(agent, workspaceId),
      orderBy: ['lastActivityAt', 'desc'] as const,
    }),
    [workspaceId, hostId],
  );
  const [latestAgent] = useAgents(query);

  // An empty ID names no agent, so the hook keeps its place in the order while there is none.
  return useAgent(latestAgent ?? '', templateOf);
}
