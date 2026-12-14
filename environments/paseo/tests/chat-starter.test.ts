import assert from 'node:assert/strict';
import test from 'node:test';

import { type ChatStarterHost, startChatWithCommand, startChatWithText } from '../shared/chat-starter/chat-starter';

const TEMPLATE = { provider: 'codex', model: 'model', modeId: 'mode', thinkingOptionId: 'high' } as const;

// Both paths create an empty agent. Only Features translates commands before filling its composer.
for (const [name, start, prefix] of [
  ['TODO preserves the entire text', startChatWithText, '/'],
  ['Features translates workflow commands for Codex', startChatWithCommand, '$'],
] as const) {
  void test(name + ' and leaves the draft unsent', async () => {
    const events: unknown[] = [];
    const host = {
      paseo: {
        workspaces: {
          ref: (id: string) => ({
            agents: {
              create: async (options: unknown) => {
                events.push(['create', id, options]);
                return { id: 'new' };
              },
            },
          }),
        },
      },
      revealWorkspace: () => events.push('reveal'),
      workspaceLayout: { open: (tab: unknown) => events.push(['open', tab]) },
      composers: (selector: unknown) => {
        events.push(['composer', selector]);
        return [{
          setPrompt: (text: string) => events.push(['draft', text]),
          focus: (options: unknown) => events.push(['focus', options]),
        }];
      },
    } as unknown as ChatStarterHost;
    const body = 'workflow:test "project"\n日本語のメモ  \n';
    await start(host, 'selected', '/project', TEMPLATE, '/' + body);
    const end = (prefix + body).length;
    assert.deepEqual(events, [
      ['create', 'selected', { config: { provider: 'codex/model', modeId: 'mode', thinkingOptionId: 'high' } }],
      'reveal',
      ['open', { panelId: 'paseo/agent', params: { agentId: 'new' } }],
      ['composer', { agentId: 'new' }],
      ['draft', prefix + body],
      ['focus', { selection: { start: end, end } }],
    ]);
  });
}
