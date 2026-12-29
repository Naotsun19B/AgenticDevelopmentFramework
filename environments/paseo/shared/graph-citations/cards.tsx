import type { PluginTheme } from '@getpaseo/plugin';
import { useAgent, useWorkspaceLayout } from '@getpaseo/plugin/client';
import { useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { citationKey, parseLink, replyLinks } from './links';

/** Open the original agent's workspace. Never persist a URL or source path in tab parameters. */
export function CitationCards({ agentId, text, messageId, theme }: {
  agentId: string;
  text: string;
  messageId: string | null;
  theme: PluginTheme;
}): ReactElement | null {
  const workspace = useAgent(agentId, (agent) => agent.workspaceId) ?? '';
  const layout = useWorkspaceLayout(workspace);
  const [failed, setFailed] = useState('');
  const links = replyLinks([text]);
  if (!links.length) {
    return null;
  }
  const { colors } = theme;
  return (
    <View style={{ gap: 6 }}>
      {links.map((link, index) => {
        const data = parseLink(link);
        return (
          <View key={link} style={{ padding: 10, borderRadius: 8, backgroundColor: colors.surface1 }}>
            <Pressable accessibilityRole="button" disabled={!workspace} onPress={() => {
              try {
                layout.open({
                  panelId: 'unreal-code-graph/code-graph',
                  params: { sourceAgent: agentId, reply: messageId ?? '', citation: citationKey(link), issued: Date.now() },
                });
              } catch {
                setFailed(link);
              }
            }}>
              <Text style={{ color: colors.foregroundMuted }}>[{index + 1}] Code Graph · {data.label} ↗</Text>
              <Text style={{ color: colors.foreground, fontWeight: '600' }}>
                {data.name ?? '#' + data.id}{data.hash ? ' · L' + data.line + ':' + data.column : ''}
              </Text>
            </Pressable>
            {failed === link && <Text selectable style={{ color: colors.foreground }}>{link}</Text>}
          </View>
        );
      })}
    </View>
  );
}
