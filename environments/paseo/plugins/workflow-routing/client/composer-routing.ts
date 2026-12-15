// What a composer's routing item does for the message in the composer, decided
// from the message, the composer's place and the agent it configures. Kept apart
// from the component, which only carries the decision out.

import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import {
  type StepTarget,
  type WorkflowInvocation,
  type WorkflowRouting,
  parseWorkflowInvocation,
  routingActionFor,
  targetFor,
} from '../shared/vendored-modules/workflow-routing/routing';

/** Where a composer is, as `PluginComposer.context` says. */
export type ComposerPlace = 'agent' | 'draft' | 'new-workspace';

/** What the routing item does for the composer's message. */
export type ComposerRouting =
  | { kind: 'none' }
  | { kind: 'switch'; skill: string; target: StepTarget; shouldSetProvider: boolean }
  | { kind: 'on-target'; skill: string; target: StepTarget }
  | { kind: 'new-chat'; skill: string; target: StepTarget; invocation: WorkflowInvocation };

/** Paseo's name of each provider ADF supports, for the new-chat button; another provider shows its ID. */
const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['antigravity', 'Antigravity'],
]);

/** The name a person knows `provider` by. */
export function providerLabelOf(provider: string): string {
  return PROVIDER_LABELS.get(baseProviderId(provider)) ?? provider;
}

/** The key that tells one target from another, to switch to each target once. */
export function targetKeyOf(target: Readonly<StepTarget>): string {
  return `${target.provider}/${target.model}`;
}

/**
 * What the item does for `prompt` in a composer at `place` configuring an agent
 * of `provider` running `model` (null until known):
 *
 * - `none`: the message does not open with a routed workflow skill, or a new
 *   chat's composer has not loaded its provider and model yet.
 * - `switch`: switch the composer to the target first; a new chat's composer can
 *   change its provider too, so it sets the provider when that differs.
 * - `on-target`: the composer already runs on the target.
 * - `new-chat`: a running chat set to another provider, which cannot change its
 *   provider; the skill has to run in a new chat.
 */
export function composerRoutingOf(
  place: ComposerPlace,
  prompt: string,
  routing: Readonly<WorkflowRouting>,
  provider: string | null,
  model: string | null,
): ComposerRouting {
  const invocation = parseWorkflowInvocation(prompt);
  const target = (invocation === null ? null : targetFor(routing, invocation.skill));
  if (invocation === null || target === null) {
    return { kind: 'none' };
  }

  const skill = invocation.skill;
  if (place !== 'agent') {
    if (provider === null || model === null) {
      return { kind: 'none' };
    }

    const shouldSetProvider = baseProviderId(provider) !== baseProviderId(target.provider);
    return (
      !shouldSetProvider && model === target.model ?
      { kind: 'on-target', skill, target } :
      { kind: 'switch', skill, target, shouldSetProvider }
    );
  }

  const routingAction = routingActionFor(routing, skill, provider, model);
  switch (routingAction.kind) {
    case 'none':
      return { kind: 'on-target', skill, target };
    case 'switch-model':
      return { kind: 'switch', skill, target, shouldSetProvider: false };
    case 'new-chat':
      return { kind: 'new-chat', skill, target, invocation };
  }
}
