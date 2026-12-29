import { type PluginClientContext, type PluginTimelineItemProps, useSettings, useTranslation } from '@getpaseo/plugin/client';
import { Markdown } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';
import { z } from 'zod';

import { CitationCards } from './client/vendored-modules/graph-citations/cards';
import { displayText } from './client/vendored-modules/graph-citations/links';
import { createClearPills } from './client/clear-pill';
import { CommandBlock } from './client/command-block';
import { RunnableMessage } from './client/terminals/client/runnable-message';
import { clearRuns } from './client/terminals/client/runs';
import { CommandSettingsScreen } from './client/terminals/client/settings-screen';
import { hasShellBlock } from './client/terminals/shared/blocks';
import { displaySettings } from './client/terminals/shared/settings';
import { messages } from './client/translations';
import { applyPressRouting } from './client/workflow-switch';
import { commandOfferPrepare, commandOfferRun, commandOffersWatch } from './shared/contracts';
import { splitRecommendation } from './shared/vendored-modules/command-buttons/command-lines';
import { EMPTY_ROUTING, type WorkflowRouting } from './shared/vendored-modules/workflow-routing/routing';

const ROW_KIND = 'command-reply';
const REPLY_SCHEMA = z.object({
  messageId: z.string().nullable(),
  text: z.string(),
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
    const { messageId, text } = item.data;
    const settings = useSettings(displaySettings);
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

    const renderSection = (content: string, section: string): ReactElement => {
      if (settings.status !== 'ready' || !settings.values.showTerminalButtons || !hasShellBlock(content)) {
        return <Markdown>{displayText(content)}</Markdown>;
      }

      return <RunnableMessage text={displayText(content)} {...{ agentId, theme, section, messageId }} />;
    };

    const parsed = splitRecommendation(text);
    if (!parsed || (settings.status === 'ready' && !settings.values.showRecommendations)) {
      return (
        <View>
          {renderSection(text, 'whole')}
          <CitationCards {...{ agentId, text, messageId, theme }} />
        </View>
      );
    }

    const { beforeRecommended, beforeAlternatives, trailing, batches } = parsed;
    const actions = { theme, isSending, onRun: press };
    return (
      <View style={{ gap: 8 }}>
        {renderSection(beforeRecommended, 'intro')}
        <CommandBlock {...actions} batches={[batches[0]]} />
        {beforeAlternatives && renderSection(beforeAlternatives, 'alternatives')}
        {batches.length > 1 && <CommandBlock {...actions} batches={batches.slice(1)} />}
        <CitationCards {...{ agentId, text, messageId, theme }} />
        {failure && <Text style={{ color: colors.foreground }}>{t('failed')} {failure}</Text>}
        {trailing && renderSection(trailing, 'trailing')}
      </View>
    );
  }

  const removeSettings = client.addSettingsScreen({
    id: 'command-buttons',
    title: 'Command buttons',
    icon: 'SquareTerminal',
    Component: CommandSettingsScreen,
  });
  const removeRenderer = client.addTimelineRenderer({
    kind: ROW_KIND,
    version: 3,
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

      if (!splitRecommendation(item.text) && !hasShellBlock(item.text)) {
        return undefined;
      }

      const data = { text: item.text, messageId: item.messageId ?? null };
      return { items: [{ type: 'plugin', kind: ROW_KIND, version: 3, data }] };
    },
  });

  return () => {
    void removeTransformer();
    void removeRenderer();
    void removeSettings();
    clearRuns();
    subscription();
    clearPills.dispose();
  };
}
