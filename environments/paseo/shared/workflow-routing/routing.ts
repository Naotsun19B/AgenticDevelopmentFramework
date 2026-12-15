// The model each workflow skill runs on, as the person set it in Plugin Settings.
// The settings live in the framework's user data area (`config/workflow-routing.json`);
// this module only reads, checks and rewrites the document's shape, so it runs
// in the daemon and in the app alike. The file itself is read and written by
// `store.ts`, on the daemon.

import { baseProviderId } from '../provider-aliases/providers';

/** One workflow skill a person can route, in the order the workflow runs them. */
export interface WorkflowStep {
  /** The bare skill name, as in `/workflow:<skill>`. */
  readonly skill: string;

  /** The phase of the workflow the skill belongs to, for grouping on screen. */
  readonly phase: 'spec' | 'plan' | 'build' | 'wrap-up';
}

/** The workflow skills a model can be set for, in the order the workflow runs them. */
export const WORKFLOW_STEPS: readonly WorkflowStep[] = [
  { skill: 'init', phase: 'spec' },
  { skill: 'draft-spec', phase: 'spec' },
  { skill: 'discuss-draft', phase: 'spec' },
  { skill: 'finalize-draft', phase: 'spec' },
  { skill: 'decide', phase: 'spec' },
  { skill: 'sync-understanding', phase: 'spec' },
  { skill: 'plan-tasks', phase: 'plan' },
  { skill: 'plan-checks', phase: 'plan' },
  { skill: 'plan-work-order', phase: 'plan' },
  { skill: 'implement', phase: 'build' },
  { skill: 'test', phase: 'build' },
  { skill: 'quick-fix', phase: 'build' },
  { skill: 'make-report', phase: 'wrap-up' },
  { skill: 'promote-memory', phase: 'wrap-up' },
] as const;

/** The provider and model one workflow skill runs on. */
export interface StepTarget {
  /** The Paseo provider ID, such as `claude` or `codex`. */
  provider: string;

  /** The provider's model ID, as Paseo lists it for the provider. */
  model: string;
}

/** The person's routing: the target of each routed skill; a skill left out keeps the chat's model. */
export interface WorkflowRouting {
  /** The target of each routed skill, keyed by the bare skill name. */
  steps: Record<string, StepTarget>;
}

/** The routing of a person who has set nothing. */
export const EMPTY_ROUTING: WorkflowRouting = { steps: {} };

/** A workflow skill invocation found at the head of a message. */
export interface WorkflowInvocation {
  /** The bare skill name, such as `implement`. */
  skill: string;

  /** The text typed after the skill name, without the space that separates it; empty when there is none. */
  arguments: string;
}

/** What running a skill on an agent takes before the skill is sent. */
export type RoutingAction =
  | { kind: 'none' }
  | { kind: 'switch-model'; target: StepTarget }
  | { kind: 'new-chat'; target: StepTarget };

/** A workflow invocation in Claude (`/workflow:`), Codex (`$workflow:`) or Antigravity (`/workflow-`) notation. */
const INVOCATION_PATTERN = /^\s*(?:[/$]workflow:|\/workflow-)(?<skill>[a-z][a-z-]*)(?:\s+(?<arguments>[\s\S]*))?$/;

/** A bare workflow skill name. */
const SKILL_PATTERN = /^[a-z][a-z-]*$/;

/** A provider or model ID: letters, digits and the punctuation model names use. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;

/** Whether `value` is a JSON object (not an array or null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (typeof value === 'object' && value !== null && !Array.isArray(value));
}

/** The target `value` describes, or null when it is not a well-formed target. */
function targetOf(value: unknown): StepTarget | null {
  if (!isRecord(value)) {
    return null;
  }

  const { provider, model } = value;
  if (
    typeof provider !== 'string' ||
    typeof model !== 'string' ||
    !ID_PATTERN.test(provider) ||
    !ID_PATTERN.test(model)
  ) {
    return null;
  }

  return { provider: baseProviderId(provider), model };
}

/**
 * The routing a stored document holds. A skill whose entry is malformed is
 * left out, so it keeps the chat's model, rather than failing the whole file.
 */
export function routingOf(document: unknown): WorkflowRouting {
  const steps: Record<string, StepTarget> = {};
  const storedSteps = (isRecord(document) ? document.steps : undefined);
  if (!isRecord(storedSteps)) {
    return { steps };
  }

  for (const [skill, value] of Object.entries(storedSteps)) {
    const target = targetOf(value);
    if (target !== null && SKILL_PATTERN.test(skill)) {
      steps[skill] = target;
    }
  }

  return { steps };
}

/** Why `routing` cannot be saved, or null when it can. */
export function routingProblem(routing: Readonly<WorkflowRouting>): string | null {
  for (const [skill, target] of Object.entries(routing.steps)) {
    if (!SKILL_PATTERN.test(skill)) {
      return `"${skill}" is not a workflow skill name.`;
    }

    if (targetOf(target) === null) {
      return `The provider or model of "${skill}" is not a valid ID.`;
    }
  }

  return null;
}

/** The workflow skill a message opens with, or null when it opens with anything else. */
export function parseWorkflowInvocation(text: string): WorkflowInvocation | null {
  const invocationMatch = INVOCATION_PATTERN.exec(text);
  if (invocationMatch?.groups === undefined) {
    return null;
  }

  return { skill: invocationMatch.groups.skill, arguments: invocationMatch.groups.arguments ?? '' };
}

/** The invocation written the way `provider`'s harness reads it: `$workflow:` for Codex, `/workflow-` for Antigravity. */
export function invocationFor(provider: string, invocation: Readonly<WorkflowInvocation>): string {
  const head = (
    baseProviderId(provider) === 'codex' ?
    `$workflow:${invocation.skill}` :
    (baseProviderId(provider) === 'antigravity' ? `/workflow-${invocation.skill}` : `/workflow:${invocation.skill}`)
  );
  return (invocation.arguments === '' ? head : `${head} ${invocation.arguments}`);
}

/** A workflow invocation found among the command lines a press sends. */
export interface LocatedInvocation {
  /** The position of the line in the list, from 0. */
  index: number;

  /** The skill and arguments the line invokes. */
  invocation: WorkflowInvocation;
}

/** What creating a new chat for a routed skill takes: the agent's provider and model, and its first message. */
export interface NewChatRequest {
  /** The provider and model in Paseo's `provider/model` form, as `agents.create` takes them. */
  provider: string;

  /** The invocation written the way the target provider's harness reads it. */
  prompt: string;
}

/** The first of `lines` that invokes a workflow skill, or null when none does. */
export function firstWorkflowInvocation(lines: readonly string[]): LocatedInvocation | null {
  for (const [index, line] of lines.entries()) {
    const invocation = parseWorkflowInvocation(line);
    if (invocation !== null) {
      return { index, invocation };
    }
  }

  return null;
}

/** The new chat that runs `invocation` on `target`: its provider and model, and the invocation in its notation. */
export function newChatRequestFor(target: Readonly<StepTarget>, invocation: Readonly<WorkflowInvocation>): NewChatRequest {
  return { provider: `${target.provider}/${target.model}`, prompt: invocationFor(target.provider, invocation) };
}

/** The target set for `skill`, or null when the skill keeps the chat's model. */
export function targetFor(routing: Readonly<WorkflowRouting>, skill: string): StepTarget | null {
  return routing.steps[skill] ?? null;
}

/**
 * What an agent of `provider` running `model` must do before it runs `skill`:
 * nothing when no target is set or the agent already runs on it, a model switch
 * when the target is another model of the same provider, and a new chat when the
 * target is another provider (a running agent keeps its provider).
 */
export function routingActionFor(
  routing: Readonly<WorkflowRouting>,
  skill: string,
  provider: string | null,
  model: string | null,
): RoutingAction {
  const target = targetFor(routing, skill);
  if (target === null) {
    return { kind: 'none' };
  }

  if (provider !== null && baseProviderId(provider) !== baseProviderId(target.provider)) {
    return { kind: 'new-chat', target };
  }

  return (model === target.model ? { kind: 'none' } : { kind: 'switch-model', target });
}
