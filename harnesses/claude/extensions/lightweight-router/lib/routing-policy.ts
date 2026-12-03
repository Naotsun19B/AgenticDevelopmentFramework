// Deterministic rules that run before (and instead of) a provider call.
// "If a script can decide it, do not ask the model": every gate here is pure
// and decides from facts alone. The provider is only asked when a gate says
// 'classify'.

import { handbackAgentId } from './handback'
import type { Route } from './schema'

// Skills that always stay with the primary model. The router
// records them as forced PRIMARY and never asks a provider.
export const FORCED_PRIMARY_SKILLS: readonly string[] = [
  'workflow:decide',
  'workflow:discuss-draft',
  'workflow:finalize-draft',
  'workflow:plan-tasks',
  'workflow:plan-checks',
  'workflow:plan-work-order',
  'code-review:review-design',
]

// While any workflow:* skill (or a forced-PRIMARY skill) is active the router
// stays shadow-only, whatever the mode says.
export const SHADOW_ONLY_WORKFLOW_PREFIX = 'workflow:'

export const MIN_PROMPT_LENGTH = 8

export type ToolView = {
  tool: string
  subagent_type?: string
  skill?: string
  command?: string
}

export type ResultView = {
  isDenied: boolean
  isError: boolean
  text: string
}

export type Gate =
  | { action: 'skip'; why: string }
  | { action: 'forced'; why: string }
  | { action: 'classify'; role?: string; status?: 'ok' | 'error' }

const SLASH_COMMAND = /^\/([\w:-]+)/

export const slashCommandOf = (text: string): string | null => SLASH_COMMAND.exec(text.trim())?.[1] ?? null

export const isForcedPrimarySkill = (name: string | null | undefined): boolean =>
  typeof name === 'string' && FORCED_PRIMARY_SKILLS.includes(name)

export const isShadowOnlyWorkflow = (name: string | null | undefined): boolean =>
  typeof name === 'string' && (name.startsWith(SHADOW_ONLY_WORKFLOW_PREFIX) || isForcedPrimarySkill(name))

export type PromptOriginKind = string

/**
 * The origins of prompts the person typed: here, through the bridge, or in an
 * SDK host such as Paseo, which sends the person's prompts as 'sdk'. Paseo's
 * own internal agents run with hooks disabled, so none of theirs arrive here.
 */
const PERSON_ORIGINS: readonly PromptOriginKind[] = ['composer', 'bridge', 'sdk'] as const;

/** True when a prompt of this origin was typed by the person, not sent by a notification, peer or schedule. */
export const isPersonOrigin = (origin: PromptOriginKind): boolean => PERSON_ORIGINS.includes(origin);

// Only prompts the person typed are classified; notifications, peers and
// scheduled prompts are not new user goals.
export const promptGate = (text: string, origin: PromptOriginKind): Gate => {
  if (!isPersonOrigin(origin)) {
    return { action: 'skip', why: `origin:${origin}` }
  }

  const command = slashCommandOf(text)
  if (command !== null) {
    return isForcedPrimarySkill(command)
      ? { action: 'forced', why: `skill:${command}` }
      : { action: 'skip', why: 'slash-command' }
  }
  if (text.trim().length < MIN_PROMPT_LENGTH) {
    return { action: 'skip', why: 'short-reply' }
  }

  return { action: 'classify' }
}

const UAIP_TOOL = /^mcp__uaip/i
const UAIP_FAILURE = /"Success"\s*:\s*false/

// Which tool results are worth a provider call. Plain reads,
// searches and successes a script can recognise are skipped.
export const toolResultGate = (tool: ToolView, result: ResultView): Gate => {
  if (result.isDenied) {
    return { action: 'skip', why: 'denied' }
  }

  if (tool.tool === 'Agent') {
    // The stub says only where the report went; the report is judged when it arrives.
    if (handbackAgentId(result.text) !== undefined) {
      return { action: 'skip', why: 'handback-pending' }
    }

    return {
      action: 'classify',
      role: tool.subagent_type ?? 'general-purpose',
      status: result.isError ? 'error' : 'ok',
    }
  }

  if (tool.tool === 'Bash') {
    return result.isError
      ? { action: 'classify', role: commandHead(tool.command), status: 'error' }
      : { action: 'skip', why: 'bash-success' }
  }

  if (UAIP_TOOL.test(tool.tool)) {
    return result.isError || UAIP_FAILURE.test(result.text)
      ? { action: 'classify', role: tool.tool, status: 'error' }
      : { action: 'skip', why: 'uaip-success' }
  }

  return { action: 'skip', why: 'not-a-trigger' }
}

export const commandHead = (command: string | undefined): string | undefined => {
  if (command === undefined) {
    return undefined
  }
  const words = command.trim().split(/\s+/).slice(0, 2)

  return words.join(' ').slice(0, 60)
}

// A short label for what the primary model actually did next.
export const actionLabel = (tool: ToolView): string => {
  if (tool.tool === 'Agent') {
    return `Agent:${tool.subagent_type ?? 'general-purpose'}`
  }
  if (tool.tool === 'Skill' && tool.skill !== undefined) {
    return `Skill:${tool.skill}`
  }
  if (tool.tool === 'Bash') {
    return `Bash:${commandHead(tool.command) ?? ''}`
  }

  return tool.tool
}

export const TURN_END_ACTION = 'turn_end'

const READ_ONLY_TOOLS = new Set(['Read', 'Grep', 'Glob'])
const VERIFY_AGENTS = new Set(['Agent:unreal-toolbox:builder', 'Agent:unreal-toolbox:automation-test-runner'])
const VERIFY_SKILLS = /^Skill:(unreal-toolbox:(build|run-automation-test)|workflow:test|uaip:test)$/
const VERIFY_BASH = /^Bash:.*\b(build|test|lint|pytest|tsc|ctest|msbuild)\b/i

// Whether the next action agrees with the recommendation. null when the route
// names no action that can be observed (PRIMARY is "think", not a tool).
export const matchesRoute = (route: Route, action: string): boolean | null => {
  switch (route) {
    case 'PRIMARY':
      return null
    case 'READ_ONLY_INSPECTION':
      return READ_ONLY_TOOLS.has(action)
    case 'SOURCE_EXPLORER_CANDIDATE':
      return action === 'Agent:unreal-toolbox:source-explorer' || action === 'Skill:unreal-toolbox:explore-source'
    case 'IMPL_WORKER_CANDIDATE':
      return action === 'Agent:workflow:impl-worker' || action === 'Skill:workflow:implement'
    case 'VERIFY_CANDIDATE':
      return VERIFY_AGENTS.has(action) || VERIFY_SKILLS.test(action) || VERIFY_BASH.test(action)
    case 'USER_DECISION_CANDIDATE':
      return action === 'AskUserQuestion'
    case 'NO_ACTION':
      return action === TURN_END_ACTION
  }
}

export const ROUTE_SHORT: Readonly<Record<Route, string>> = {
  PRIMARY: 'primary',
  READ_ONLY_INSPECTION: 'read-only',
  SOURCE_EXPLORER_CANDIDATE: 'source-explorer',
  IMPL_WORKER_CANDIDATE: 'impl-worker',
  VERIFY_CANDIDATE: 'verify',
  USER_DECISION_CANDIDATE: 'ask-user',
  NO_ACTION: 'no-action',
}
