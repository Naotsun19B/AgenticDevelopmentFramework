// One call to a model of a provider other than Claude, through a background
// agent Paseo starts on that provider: the only way the daemon can reach a
// model whose CLI it does not drive itself. The agent works in a neutral
// folder, in the most restricted mode its provider offers, takes the system
// prompt and the text as one prompt, and is archived once it has answered or
// failed, so no chat is left behind.
//
// This module names only the part of Paseo's API it uses, so a test can stand
// in for Paseo; the `paseo` of an RPC handler's context has that shape.

/** The modes tried, most restricted first; the first one the provider offers is used. */
const PREFERRED_MODE_IDS = ['plan', 'read-only', 'default'] as const;

/** The title of the background agent, where Paseo shows one. */
const AGENT_TITLE = 'Question Assist';

/** What one finished turn of the agent reports; only the fields read here. */
export interface AgentRunOutcome {
  /** How the turn ended: answered, failed, stopped for a permission or ran out of time. */
  status: 'idle' | 'error' | 'permission' | 'timeout';

  /** Why the turn failed, when it did. */
  error: string | null;

  /** The agent's last message, which is the reply. */
  lastMessage: string | null;
}

/** The background agent the call runs on; only the methods used here. */
export interface AgentRunHandle {
  /** Waits for the turn the prompt started, at most `timeoutMs`. */
  waitForFinish(timeoutMs?: number): Promise<AgentRunOutcome>;

  /** Closes the agent. */
  archive(): Promise<unknown>;
}

/** One mode a provider offers. */
export interface AgentModeEntry {
  /** The mode's ID, as `agents.create` takes it. */
  id: string;

  /** True when the mode runs without asking for permissions; such a mode is never picked. */
  isUnattended?: boolean;
}

/** The part of Paseo's API a call needs. */
export interface AgentHost {
  /** Starts agents. */
  agents: {
    /** Creates an agent and starts its first turn with `prompt`. */
    create(options: {
      // The folder the agent works in.
      cwd: string;

      // The provider and model in Paseo's `provider/model` form, and the mode.
      config: { provider: string; modeId?: string };

      // The first message, which starts the turn.
      prompt: string;

      // Keeps the agent out of the person's lists, tabs and notifications.
      background: boolean;

      // The agent's title.
      title: string;
    }): Promise<AgentRunHandle>;
  };

  /** Tells what each provider offers. */
  providers: {
    /** The modes `provider` offers in `cwd`. */
    listModes(provider: string, options: { cwd: string }): Promise<{ modes?: readonly AgentModeEntry[] }>;
  };
}

/** What one call sends. */
export interface AgentCall {
  /** Paseo's ID of the provider, such as `codex`. */
  provider: string;

  /** The model's ID as that provider names it. */
  model: string;

  /** The instructions that come first. */
  systemPrompt: string;

  /** The text the instructions apply to. */
  prompt: string;

  /** The folder the agent works in, holding nothing of any project. */
  cwd: string;

  /** How long the whole call may take, in milliseconds. */
  timeoutMs: number;
}

/**
 * The mode a call runs in: the first of plan, read-only and default the
 * provider offers, never one that runs without asking. Undefined when it offers
 * none of them, so the provider's own default applies.
 */
export function pickModeId(modes: readonly AgentModeEntry[]): string | undefined {
  for (const modeId of PREFERRED_MODE_IDS) {
    const mode = modes.find((candidate) => candidate.id === modeId);
    if (mode !== undefined && mode.isUnattended !== true) {
      return mode.id;
    }
  }

  return undefined;
}

/** The modes `provider` offers, or none when Paseo cannot tell. */
async function modesOf(host: AgentHost, provider: string, cwd: string): Promise<readonly AgentModeEntry[]> {
  try {
    return (await host.providers.listModes(provider, { cwd })).modes ?? [];
  } catch {
    return [];
  }
}

/** The system prompt and the text as the single prompt an agent takes. */
export function combinedPrompt(systemPrompt: string, prompt: string): string {
  return `${systemPrompt}\n\n---\n\n${prompt}`;
}

/** The reply of a finished turn; throws with a message the view can show when there is none. */
function replyOf(outcome: Readonly<AgentRunOutcome>, call: Readonly<AgentCall>): string {
  const name = `${call.provider}/${call.model}`;
  switch (outcome.status) {
    case 'idle': {
      const reply = (outcome.lastMessage ?? '').trim();
      if (reply === '') {
        throw new Error(`${name} finished without a reply.`);
      }
      return reply;
    }
    case 'timeout':
      throw new Error(`${name} did not answer within ${Math.round(call.timeoutMs / 1000)} seconds.`);
    case 'permission':
      throw new Error(`${name} stopped to ask for a permission, which a background call cannot give.`);
    default:
      throw new Error(`The ${name} call failed: ${(outcome.error ?? 'no reason was given').slice(0, 400)}`);
  }
}

/**
 * Sends the call to its model through a background agent and returns the
 * reply. Throws with a message the view can show when the agent cannot be
 * started, fails, stops for a permission or runs out of time. The agent is
 * archived whether or not it answered.
 */
export async function askAgentModel(host: AgentHost, call: Readonly<AgentCall>): Promise<string> {
  const deadline = Date.now() + call.timeoutMs;
  const modeId = pickModeId(await modesOf(host, call.provider, call.cwd));
  const handle = await host.agents.create({
    cwd: call.cwd,
    config: {
      provider: `${call.provider}/${call.model}`,
      ...(modeId === undefined ? {} : { modeId }),
    },
    prompt: combinedPrompt(call.systemPrompt, call.prompt),
    background: true,
    title: AGENT_TITLE,
  });

  try {
    const outcome = await handle.waitForFinish(Math.max(1, deadline - Date.now()));
    return replyOf(outcome, call);
  } finally {
    // A failure to close the agent must not hide the reply or the reason it failed.
    await handle.archive().catch(() => undefined);
  }
}
