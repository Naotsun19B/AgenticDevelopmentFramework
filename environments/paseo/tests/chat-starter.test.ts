import assert from 'node:assert/strict';
import test from 'node:test';

import {
  type ChatStarterHost,
  openEmptyChat,
  startChatWithCommand,
  startChatWithText,
} from '../shared/chat-starter/chat-starter';

const TEMPLATE = { provider: 'codex', model: 'model', modeId: 'mode', thinkingOptionId: 'high' } as const;

// The native editor can already have taken its initial snapshot by the time a later
// draft write is persisted. Reopening the app then shows the saved command.
for (const [name, start, title] of [
  ['Features', startChatWithCommand, '/workflow:discuss-draft'],
  ['TODO', startChatWithText, undefined],
] as const) {
  void test(name + ' supplies the first visible draft even when the agent arrives late', async () => {
    let saved = '';
    let visible = '';
    let attempts = 0;
    const creations: unknown[] = [];
    const host = {
      paseo: {
        providers: { snapshot: async () => ({ entries: [{ provider: 'claude' }] }) },
        workspaces: {
          ref: () => ({
            agents: {
              create: async (options: unknown) => {
                creations.push(options);
                return { id: 'fresh' };
              },
            },
          }),
        },
      },
      workspaceLayout: {
        open: () => {
          visible = saved;
        },
      },
      composers: (selector: unknown) => {
        assert.deepEqual(selector, { agentId: 'fresh' });
        if (++attempts === 1) {
          return [];
        }

        return [{
          prompt: saved,
          setPrompt: (text: string) => { saved = text; },
          focus: async () => {},
        }];
      },
    } as unknown as ChatStarterHost;
    const command = '/workflow:discuss-draft B-003 / B-002';
    await start(host, 'selected', '/project', { ...TEMPLATE, provider: 'claude' }, command);
    assert.equal(saved, command);
    assert.equal(visible, command);
    assert.deepEqual(creations, [{
      config: { provider: 'claude/model', modeId: 'mode', thinkingOptionId: 'high' },
      ...(title ? { title } : {}),
    }]);
  });
}

test('a first frame share opens the new chat without sending or overwriting its draft', async () => {
  const composer = { prompt: 'existing draft' };
  const created: unknown[] = [];
  const opened: unknown[] = [];
  const host = {
    paseo: {
      providers: {
        snapshot: async () => ({ entries: [{ provider: 'claude' }] }),
        listModels: async () => ({ models: [{ id: 'default', thinkingOptions: [{ id: 'high' }] }] }),
        listModes: async () => ({ modes: [{ id: 'plan' }] }),
      },
      workspaces: {
        ref: (workspaceId: string) => ({
          agents: {
            create: async (options: unknown) => {
              created.push([workspaceId, options]);
              return { id: 'fresh' };
            },
          },
        }),
      },
    },
    readNewChatDefault: async () => ({ modeId: 'plan', thinkingOptionId: 'high' }),
    workspaceLayout: { open: (target: unknown) => opened.push(target) },
    composers: (selector: unknown) => {
      assert.deepEqual(selector, { agentId: 'fresh' });
      return [composer];
    },
  } as unknown as ChatStarterHost;

  const result = await openEmptyChat(host, 'video-workspace', '/project', null);
  assert.equal(result.agentId, 'fresh');
  assert.equal(result.composer, composer);
  assert.deepEqual(created, [
    ['video-workspace', { config: { provider: 'claude/default', modeId: 'plan', thinkingOptionId: 'high' } }],
  ]);
  assert.deepEqual(opened, [{ panelId: 'paseo/agent', params: { agentId: 'fresh' } }]);
});

// Both paths create an empty agent. Only Features translates commands before filling its composer.
for (const [name, start, prefix, provider, destination] of [
  ['TODO preserves the entire text', startChatWithText, '/', 'codex', 'codex-custom'],
  ['Features translates workflow commands for Codex', startChatWithCommand, '$', 'codex', 'codex'],
  ['Features translates a legacy template', startChatWithCommand, '$', 'codex-custom-keep-history', 'codex-custom'],
] as const) {
  void test(name + ' and leaves the draft unsent', async () => {
    const events: unknown[] = [];
    const host = {
      paseo: {
        providers: {
          snapshot: async () => ({ entries: [{ provider: destination }] }),
        },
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
    await start(host, 'selected', '/project', { ...TEMPLATE, provider }, '/' + body);
    const end = (prefix + body).length;
    const config = { provider: `${destination}/model`, modeId: 'mode', thinkingOptionId: 'high' };
    const open = ['reveal', ['open', { panelId: 'paseo/agent', params: { agentId: 'new' } }]];
    const draft = [['composer', { agentId: 'new' }], ['draft', prefix + body]];
    const isCommand = start === startChatWithCommand;
    assert.deepEqual(events, [
      ['create', 'selected', (isCommand ? { config, title: '$workflow:test' } : { config })],
      ...draft,
      ...open,
      ['focus', { selection: { start: end, end } }],
    ]);
  });
}
