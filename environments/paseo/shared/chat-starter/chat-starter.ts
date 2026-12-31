// Create the agent without a prompt. Only the user submits the text in the new tab.

import type { PluginAgentSnapshot } from '@getpaseo/plugin';
import type {
  PluginComposer,
  PluginComposerSelector,
  PluginPaseoApi,
  PluginWorkspaceLayout,
} from '@getpaseo/plugin/client';

import { baseProviderId, newChatProviderId } from '../provider-aliases/providers';

/** The provider a new chat uses when the workspace has no agent to copy. */
const DEFAULT_PROVIDER = 'claude';

/** How often, and for how long, the new agent's composer is looked for before giving up. */
const COMPOSER_POLL_INTERVAL_MS = 100;
const COMPOSER_WAIT_LIMIT_MS = 10000;

/** What a new chat copies from the workspace's latest agent. */
export interface ChatTemplate {
  /** The provider, such as "claude". */
  provider: string;

  /** The model ID, or null when the agent did not report one. */
  model: string | null;

  /** The mode ID, or null when the agent did not report one. */
  modeId: string | null;

  /** The effort (thinking option) ID, or null when the agent did not report one. */
  thinkingOptionId: string | null;
}

/** What starting a chat needs from the plugin and the panel. */
export interface ChatStarterHost {
  /** The Paseo SDK of the plugin's host. */
  paseo: PluginPaseoApi;

  /** Resolves the composer of a running agent; from the plugin's client context. */
  composers(selector: PluginComposerSelector): readonly PluginComposer[];

  /** The panes and tabs of the workspace the chat starts in. */
  workspaceLayout: PluginWorkspaceLayout;

  /** Bring a different workspace to the front only once creation succeeds. */
  revealWorkspace?(): void;

  /** Reads the mode and effort chosen for a provider's new chats, as `useRpc(newChatDefaultRead)` returns it. */
  readNewChatDefault(input: { provider: string }): Promise<{ modeId: string | null; thinkingOptionId: string | null }>;
}

/** The agent configuration passed to `agents.create`. */
interface NewChatConfig {
  // Provider and model in "provider/model" form.
  provider: string;

  // The mode, left out for the provider's own default.
  modeId?: string;

  // The effort, left out for the model's own default.
  thinkingOptionId?: string;
}

/** The template a new chat takes from an agent: its provider, model, mode and effort. */
export function templateOf(agent: PluginAgentSnapshot): ChatTemplate {
  return {
    provider: agent.provider,
    model: agent.model,
    modeId: agent.currentModeId,
    thinkingOptionId: agent.thinkingOptionId,
  };
}

/**
 * True for an agent a new chat may copy: one the person talks to, not a helper
 * hidden in the background or a subagent another agent started.
 */
export function isTemplateCandidate(agent: PluginAgentSnapshot, workspaceId: string): boolean {
  return (
    agent.workspaceId === workspaceId &&
    !agent.background &&
    agent.parentAgentId === null
  );
}

/** Waits for the duration, so the composer of a just-created agent can reach this client. */
function delay(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

/**
 * The composer of a just-created agent. The client learns of the agent a moment
 * after `agents.create` resolves, so the composer is looked for until it appears.
 */
async function waitForComposer(host: ChatStarterHost, agentId: string): Promise<PluginComposer> {
  const deadline = Date.now() + COMPOSER_WAIT_LIMIT_MS;
  for (;;) {
    const [composer] = host.composers({ agentId });
    if (composer !== undefined) {
      return composer;
    }

    if (Date.now() >= deadline) {
      throw new Error(`The composer of the new agent ${agentId} did not appear.`);
    }

    await delay(COMPOSER_POLL_INTERVAL_MS);
  }
}

/** The configuration copied from `template`, filling in the provider's default model when it has none. */
async function configFromTemplate(
  paseo: PluginPaseoApi,
  template: ChatTemplate,
  directory: string,
): Promise<NewChatConfig> {
  const provider = newChatProviderId(template.provider, (await paseo.providers.snapshot()).entries);
  const model = template.model ?? (await defaultModelOf(paseo, provider, directory)).id;
  return {
    provider: `${provider}/${model}`,
    ...(template.modeId !== null ? { modeId: template.modeId } : {}),
    ...(template.thinkingOptionId !== null ? { thinkingOptionId: template.thinkingOptionId } : {}),
  };
}

/**
 * The configuration of a chat with nothing to copy: the default provider and its
 * default model, in the mode and effort chosen in Plugin Settings > New Chat when the
 * provider and model offer them.
 */
async function defaultConfig(host: ChatStarterHost, directory: string): Promise<NewChatConfig> {
  const provider = newChatProviderId(DEFAULT_PROVIDER, (await host.paseo.providers.snapshot()).entries);
  const [model, modes, choice] = await Promise.all([
    defaultModelOf(host.paseo, provider, directory),
    host.paseo.providers.listModes(provider, { cwd: directory }),
    host.readNewChatDefault({ provider: DEFAULT_PROVIDER }),
  ]);
  const chosenMode = (modes.modes ?? []).find((mode) => mode.id === choice.modeId);
  const chosenThinking = (model.thinkingOptions ?? []).find((option) => option.id === choice.thinkingOptionId);
  return {
    provider: `${provider}/${model.id}`,
    ...(chosenMode !== undefined ? { modeId: chosenMode.id } : {}),
    ...(chosenThinking !== undefined ? { thinkingOptionId: chosenThinking.id } : {}),
  };
}

/** The model the provider marks as its default, or its first selectable model. */
async function defaultModelOf(
  paseo: PluginPaseoApi,
  provider: string,
  directory: string,
): Promise<{ id: string; thinkingOptions?: readonly { id: string }[] }> {
  const listing = await paseo.providers.listModels(provider, { cwd: directory });
  const selectable = (listing.models ?? []).filter((model) => model.isSelectable !== false);
  const model = selectable.find((candidate) => candidate.isDefault === true) ?? selectable[0];
  if (model === undefined) {
    throw new Error(listing.error ?? `The provider ${provider} offers no model.`);
  }

  return model;
}

/**
 * Creates an agent in the workspace without sending anything, opens its tab and
 * leaves `command` in its composer with the cursor after it. The agent copies
 * `template`, the workspace's latest agent, or takes the defaults when it is null.
 */
export async function startChatWithCommand(
  host: ChatStarterHost,
  workspaceId: string,
  directory: string,
  template: ChatTemplate | null,
  command: string,
): Promise<void> {
  const provider = template?.provider ?? DEFAULT_PROVIDER;
  const text = commandForProvider(command, provider);
  // An unnamed agent has a loading tab until the first turn. Keep arguments local to the draft.
  const title = text.match(/^[/$][\w:-]+(?=\s|$)/)?.[0];
  await startChatWithDraft(host, workspaceId, directory, template, text, title);
}

/** Leave arbitrary text unchanged, including anything resembling a workflow invocation. */
export async function startChatWithText(
  host: ChatStarterHost,
  workspaceId: string,
  directory: string,
  template: ChatTemplate | null,
  text: string,
): Promise<void> {
  await startChatWithDraft(host, workspaceId, directory, template, text);
}

/** Create an unsent chat whose draft is already in place when its tab first appears. */
async function startChatWithDraft(
  host: ChatStarterHost,
  workspaceId: string,
  directory: string,
  template: ChatTemplate | null,
  text: string,
  title?: string,
): Promise<void> {
  const agentId = await createEmptyAgent(host, workspaceId, directory, template, title);
  const end = text.length;
  let composer: PluginComposer;
  try {
    // Seed the agent's draft before the native editor reads its initial text.
    composer = await waitForComposer(host, agentId);
    if (composer.prompt && composer.prompt !== text) {
      throw new Error('The new chat already has a draft.');
    }

    composer.setPrompt(text);
  } finally {
    // Keep the created chat reachable for the clipboard fallback on a timeout.
    revealAgent(host, agentId);
  }

  await composer.focus({ selection: { start: end, end } });
}

/** Open an unsent chat and return its exact destination for callers that also attach files. */
export async function openEmptyChat(
  host: ChatStarterHost,
  workspaceId: string,
  directory: string,
  template: ChatTemplate | null,
): Promise<{
  /** Stable identity for re-resolving the composer after focus changes. */
  agentId: string;

  /** Ready to receive the draft. */
  composer: PluginComposer;
}> {
  const agentId = await createEmptyAgent(host, workspaceId, directory, template);
  revealAgent(host, agentId);
  return { agentId, composer: await waitForComposer(host, agentId) };
}

/** Create without a prompt so that opening a chat never submits a turn. */
async function createEmptyAgent(
  host: ChatStarterHost,
  workspaceId: string,
  directory: string,
  template: ChatTemplate | null,
  title?: string,
): Promise<string> {
  const config = (
    template !== null ?
    await configFromTemplate(host.paseo, template, directory) :
    await defaultConfig(host, directory)
  );
  const agent = await host.paseo.workspaces.ref(workspaceId).agents.create({ config, ...(title ? { title } : {}) });
  return agent.id;
}

/** Reveal only the workspace and tab that own the new agent. */
function revealAgent(host: ChatStarterHost, agentId: string): void {
  host.revealWorkspace?.();
  host.workspaceLayout.open({ panelId: 'paseo/agent', params: { agentId } });
}

/** Translate the panel's workflow invocation into the selected provider's notation. */
export function commandForProvider(command: string, provider: string): string {
  if (!command.startsWith('/workflow:')) {
    return command;
  }

  switch (baseProviderId(provider)) {
    case 'codex':
      return '$' + command.slice(1);
    case 'antigravity':
      return command.replace('/workflow:', '/workflow-');
    default:
      return command;
  }
}
