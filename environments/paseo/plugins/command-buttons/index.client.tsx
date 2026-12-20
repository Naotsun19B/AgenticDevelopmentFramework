import { type PluginClientContext, type PluginTimelineItemProps, useTranslation } from '@getpaseo/plugin/client';
import { Markdown } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';
import { z } from 'zod';

import { createClearPills } from './client/clear-pill';
import { CommandBlock } from './client/command-block';
import { messages } from './client/translations';
import { applyPressRouting } from './client/workflow-switch';
import { commandOfferPrepare, commandOfferRun, commandOffersWatch } from './shared/contracts';
import { splitRecommendation } from './shared/vendored-modules/command-buttons/command-lines';
import { EMPTY_ROUTING, type WorkflowRouting } from './shared/vendored-modules/workflow-routing/routing';

const ROW_KIND = 'command-reply';
const REPLY_SCHEMA = z.object({
  messageId: z.string().nullable(),
  beforeRecommended: z.string(),
  beforeAlternatives: z.string(),
  trailing: z.string(),
  batches: z.array(z.array(z.string()).min(1)).min(1),
});

/** Render only completed recommendations. The original reply remains in Paseo's history. */
export default function contribute(client: PluginClientContext): () => void {
  const clearPills = createClearPills(client);
  const pending = new Set<string>();
  let workflowRouting: WorkflowRouting = EMPTY_ROUTING;
  const subscription = client.subscribe(commandOffersWatch, {}, (event) => {
    workflowRouting = event.workflowRouting;
    clearPills.sync(event);
  });

  // Validate the source before a model switch or a hand-off can affect the workspace.
  const send = async (agentId: string, messageId: string | null, lines: string[]): Promise<void> => {
    const agent = await client.rpc(commandOfferPrepare, { agentId, messageId, lines });
    if (await applyPressRouting(client, agent, agent.offer, workflowRouting) === 'handed-off') {
      return;
    }

    const result = await client.rpc(commandOfferRun, { agentId, messageId, label: agent.offer.label });
    if (!result.isStarted) {
      throw new Error(result.reason ?? agent.offer.label);
    }
  };

  function CommandReply({ agentId, item, theme }: PluginTimelineItemProps<z.infer<typeof REPLY_SCHEMA>>): ReactElement {
    const { t } = useTranslation(messages);
    const { colors } = theme;
    const { messageId, beforeRecommended, beforeAlternatives, trailing, batches } = item.data;
    const [isSending, setSending] = useState(false);
    const [failure, setFailure] = useState('');

    const press = async (lines: string[]): Promise<void> => {
      if (pending.has(agentId)) {
        return;
      }

      pending.add(agentId);
      setSending(true);
      setFailure('');
      try {
        await send(agentId, messageId, lines);
      } catch (error: unknown) {
        setFailure((error instanceof Error ? error.message : String(error)));
      } finally {
        pending.delete(agentId);
        setSending(false);
      }
    };

    const actions = { theme, isSending, onRun: press };
    return (
      <View style={{ gap: 8 }}>
        <Markdown>{beforeRecommended}</Markdown>
        <CommandBlock {...actions} batches={[batches[0]]} isPrimary />
        {beforeAlternatives && <Markdown>{beforeAlternatives}</Markdown>}
        {batches.length > 1 && <CommandBlock {...actions} batches={batches.slice(1)} isPrimary={false} />}
        {failure && <Text style={{ color: colors.foreground }}>{t('failed')} {failure}</Text>}
        {trailing && <Markdown>{trailing}</Markdown>}
      </View>
    );
  }

  const removeRenderer = client.addTimelineRenderer({
    kind: ROW_KIND,
    version: 2,
    schema: REPLY_SCHEMA,
    Component: CommandReply,
  });
  const removeTransformer = client.addTimelineTransformer({
    id: 'command-replies',
    query: { itemType: 'assistant_message' },
    transform({ item, phase }) {
      if (phase !== 'complete') {
        return undefined;
      }

      const parsed = splitRecommendation(item.text);
      if (!parsed) {
        return undefined;
      }

      const data = { ...parsed, messageId: item.messageId ?? null };
      return { items: [{ type: 'plugin', kind: ROW_KIND, version: 2, data }] };
    },
  });

  return () => {
    void removeTransformer();
    void removeRenderer();
    subscription();
    clearPills.dispose();
  };
}
