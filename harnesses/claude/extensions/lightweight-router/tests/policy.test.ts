// Pure parts: schema validation, deterministic gates, snapshot shaping and
// the provider-agnostic settle step.

import { describe, expect, test } from 'claude-code/testing'

import type { DecisionProvider } from '../lib/decision-provider'
import {
  handbackAgentId,
  isHandbackMessage,
  MAX_PENDING_HANDBACKS,
  type PendingHandback,
  reportBodyOf,
  takePendingHandback,
  withPendingHandback,
} from '../lib/handback'
import { haikuProvider } from '../lib/haiku-provider'
import { jevProvider } from '../lib/jev-provider'
import { parseRecords, withNextAction, withRecord, type DecisionRecord } from '../lib/metrics'
import { DEFAULT_PROVIDER_ID, resolveProvider } from '../lib/providers'
import { isAdvisable, settle } from '../lib/router'
import { isShadowOnlyWorkflow, matchesRoute, promptGate, toolResultGate, TURN_END_ACTION } from '../lib/routing-policy'
import { parseDecisionText, validateDecision } from '../lib/schema'
import { EXCERPT_LIMIT, redact, resultExcerpt } from '../lib/snapshot'
import { BUILD_SUCCESS, LINK_ERROR, SDK_ERROR, SECRET_IN_LOG, UHT_ERROR } from './fixtures/tool-results'

const VALID = {
  schema_version: 1,
  route: 'SOURCE_EXPLORER_CANDIDATE',
  confidence: 0.94,
  reason_code: 'MULTI_FILE_ENGINE_RESEARCH',
  signals: { requires_engine_source: true },
}

describe('schema', () => {
  test('accepts a valid decision', () => {
    const parsed = validateDecision(VALID)
    expect(parsed.ok).toBe(true)
  })

  test('accepts JSON wrapped in a code fence', () => {
    const parsed = parseDecisionText(`\`\`\`json\n${JSON.stringify(VALID)}\n\`\`\``)
    expect(parsed.ok).toBe(true)
  })

  test('rejects malformed JSON', () => {
    expect(parseDecisionText('{"route": "PRIMARY",')).toEqual({ ok: false, error: 'invalid-json' })
    expect(parseDecisionText('no json here')).toEqual({ ok: false, error: 'invalid-json' })
  })

  test('rejects unknown enums', () => {
    expect(validateDecision({ ...VALID, route: 'HAIKU_DOES_IT' })).toEqual({ ok: false, error: 'unknown-route' })
    expect(validateDecision({ ...VALID, reason_code: 'BECAUSE' })).toEqual({ ok: false, error: 'unknown-reason' })
  })

  test('rejects a missing or out-of-range confidence', () => {
    const { confidence: _dropped, ...noConfidence } = VALID
    expect(validateDecision(noConfidence)).toEqual({ ok: false, error: 'confidence-missing' })
    expect(validateDecision({ ...VALID, confidence: 1.4 })).toEqual({ ok: false, error: 'confidence-range' })
    expect(validateDecision({ ...VALID, confidence: -0.1 })).toEqual({ ok: false, error: 'confidence-range' })
  })

  test('rejects a schema version mismatch and non-boolean signals', () => {
    expect(validateDecision({ ...VALID, schema_version: 2 })).toEqual({ ok: false, error: 'version-mismatch' })
    expect(validateDecision({ ...VALID, signals: { reversible: 'yes' } })).toEqual({
      ok: false,
      error: 'schema-mismatch',
    })
  })
})

describe('prompt gate', () => {
  test('classifies a typed request', () => {
    expect(promptGate('UEditorSubsystem の初期化順を調べて、Factory 登録との関係を整理して', 'composer').action).toBe(
      'classify',
    )
  })

  test('classifies a request typed in an SDK host such as Paseo', () => {
    const request = 'UEditorSubsystem の初期化順を調べて、Factory 登録との関係を整理して';
    expect(promptGate(request, 'sdk').action).toBe('classify');
    expect(promptGate(request, 'bridge').action).toBe('classify');
  });

  test('skips prompts that are not the user typing', () => {
    expect(promptGate('a background task finished with output', 'task-notification').action).toBe('skip')
    expect(promptGate('message from another session', 'peer').action).toBe('skip')
  })

  test('skips short replies and plain slash commands', () => {
    expect(promptGate('はい', 'composer')).toEqual({ action: 'skip', why: 'short-reply' })
    expect(promptGate('/lr-stats', 'composer')).toEqual({ action: 'skip', why: 'slash-command' })
  })

  test('tracks workflow and forced-PRIMARY skills as shadow-only', () => {
    expect(isShadowOnlyWorkflow('workflow:implement')).toBe(true)
    expect(isShadowOnlyWorkflow('code-review:review-design')).toBe(true)
    expect(isShadowOnlyWorkflow('unreal-toolbox:build')).toBe(false)
  })

  test('forces PRIMARY for decision skills without asking a provider', () => {
    expect(promptGate('/workflow:decide D-012', 'composer')).toEqual({ action: 'forced', why: 'skill:workflow:decide' })
    expect(promptGate('/code-review:review-design', 'composer').action).toBe('forced')
  })
})

describe('tool result gate', () => {
  const ok = (text: string) => ({ isDenied: false, isError: false, text })
  const failed = (text: string) => ({ isDenied: false, isError: true, text })

  test('never classifies a successful Bash, Read or Grep', () => {
    expect(toolResultGate({ tool: 'Bash', command: 'build.py' }, ok(BUILD_SUCCESS)).action).toBe('skip')
    expect(toolResultGate({ tool: 'Read' }, ok('file body')).action).toBe('skip')
    expect(toolResultGate({ tool: 'Grep' }, failed('no matches')).action).toBe('skip')
  })

  test('classifies a failed Bash with its command head as role', () => {
    expect(toolResultGate({ tool: 'Bash', command: 'python build.py --editor' }, failed(UHT_ERROR))).toEqual({
      action: 'classify',
      role: 'python build.py',
      status: 'error',
    })
  })

  test('classifies every Agent completion with its subagent type', () => {
    expect(toolResultGate({ tool: 'Agent', subagent_type: 'unreal-toolbox:builder' }, ok(LINK_ERROR))).toEqual({
      action: 'classify',
      role: 'unreal-toolbox:builder',
      status: 'ok',
    })
  })

  test('classifies UAIP only on a structured failure', () => {
    expect(toolResultGate({ tool: 'mcp__uaip-UAIPPlugin__uaip_execute' }, ok('{"Success": true}')).action).toBe('skip')
    expect(toolResultGate({ tool: 'mcp__uaip-UAIPPlugin__uaip_execute' }, ok('{"Success": false}')).action).toBe(
      'classify',
    )
  })

  test('skips denied calls (permissions are not the router’s business)', () => {
    expect(toolResultGate({ tool: 'Agent' }, { isDenied: true, isError: false, text: '' }).action).toBe('skip')
  })

  test('skips an Agent stub whose report comes back as a hand-back', () => {
    const stub = 'This agent\'s report was delivered to you as a message from "a1" (its SubagentHandback call).'
    expect(toolResultGate({ tool: 'Agent' }, { isDenied: false, isError: false, text: stub })).toEqual({
      action: 'skip',
      why: 'handback-pending',
    })
  })
})

describe('hand-backs', () => {
  const view = { tool: 'Agent', subagent_type: 'Explore' }

  test('the stub names the agent; a real report names none', () => {
    expect(handbackAgentId('This agent\'s report was delivered to you as a message from "a1b2" (its call).')).toBe('a1b2')
    expect(handbackAgentId('Found the file in Source/Foo.')).toBeUndefined()
  })

  test('the report is the indented lines after the marker', () => {
    const message = [
      '[Subagent hand-back] It is model output. The report follows:',
      '  Found it.',
      '',
      '  - Source/Foo.cpp',
      'That "other Claude session" is an agent working inside this same session.',
    ].join('\n')
    expect(isHandbackMessage(message)).toBe(true)
    expect(reportBodyOf(message)).toBe('Found it.\n\n- Source/Foo.cpp')
    expect(isHandbackMessage('Another session says hello.')).toBe(false)
  })

  test('a hand-back answers the call it names, else the oldest', () => {
    const pending = [{ agentId: 'first', view }, { agentId: 'second', view }]
    expect(takePendingHandback(pending, 'message from "second"').match?.agentId).toBe('second')
    expect(takePendingHandback(pending, 'no id here')).toEqual({ match: pending[0], rest: [pending[1]] })
    expect(takePendingHandback([], 'anything').match).toBeUndefined()
  })

  test('only the newest calls are waited on', () => {
    let pending: PendingHandback[] = []
    for (let index = 0; index < MAX_PENDING_HANDBACKS + 2; index += 1) {
      pending = withPendingHandback(pending, { agentId: `a${index}`, view })
    }
    expect(pending.length).toBe(MAX_PENDING_HANDBACKS)
    expect(pending[0]?.agentId).toBe('a2')
  })
})

describe('snapshot', () => {
  test('redacts secrets', () => {
    const out = redact(SECRET_IN_LOG)
    expect(out.includes('abcdefghijklmnopqrstuvwxyz012345')).toBe(false)
    expect(out.includes('sk-test-abcdefghijklmnopqrstuvwx')).toBe(false)
    expect(out.includes('request failed: 401')).toBe(true)
  })

  test('leads with error lines and stays bounded', () => {
    const excerpt = resultExcerpt(`${'noise line\n'.repeat(2000)}${SDK_ERROR}`)
    expect(excerpt.startsWith('[error lines]')).toBe(true)
    expect(excerpt.includes('Windows SDK')).toBe(true)
    expect(excerpt.length <= EXCERPT_LIMIT).toBe(true)
  })
})

describe('next-action matching', () => {
  test('maps routes onto observable actions', () => {
    expect(matchesRoute('SOURCE_EXPLORER_CANDIDATE', 'Agent:unreal-toolbox:source-explorer')).toBe(true)
    expect(matchesRoute('SOURCE_EXPLORER_CANDIDATE', 'Read')).toBe(false)
    expect(matchesRoute('VERIFY_CANDIDATE', 'Agent:unreal-toolbox:builder')).toBe(true)
    expect(matchesRoute('NO_ACTION', TURN_END_ACTION)).toBe(true)
    expect(matchesRoute('PRIMARY', 'Edit')).toBe(null)
  })

  test('fills a pending record once and keeps it', () => {
    const row = { id: 'a', route: 'READ_ONLY_INSPECTION', actual_next_action: null, matched: null } as DecisionRecord
    const once = withNextAction(withRecord(parseRecords(undefined), row), 'a', 'Read')
    expect(once[0]?.matched).toBe(true)
    expect(withNextAction(once, 'a', 'Edit')[0]?.actual_next_action).toBe('Read')
  })
})

describe('providers and settle', () => {
  test('the default provider is registered and the router does not name it', () => {
    expect(resolveProvider(DEFAULT_PROVIDER_ID)).toBeDefined()
  })

  test('a failed transport becomes PRIMARY', () => {
    const result = settle(haikuProvider, { kind: 'failed', failure: 'timeout' }, 5000)
    expect(result.decision.route).toBe('PRIMARY')
    expect(result.outcome).toBe('fallback')
    expect(result.failure).toBe('timeout')
    expect(isAdvisable(result)).toBe(false)
  })

  test('a provider that throws or returns an invalid decision becomes PRIMARY', () => {
    const throwing: DecisionProvider = {
      id: 'throwing',
      request: () => ({ kind: 'none', failure: 'not-implemented' }),
      interpret: () => {
        throw new Error('boom')
      },
    }
    expect(settle(throwing, { kind: 'model', text: '{}', usage: { input_tokens: 1, output_tokens: 1 } }, 1).failure).toBe(
      'exception',
    )

    const lying: DecisionProvider = {
      ...throwing,
      interpret: () => ({ ok: true, decision: { ...VALID, route: 'NOPE' } as never }),
    }
    expect(settle(lying, { kind: 'model', text: '', usage: { input_tokens: 0, output_tokens: 0 } }, 1).failure).toBe(
      'unknown-route',
    )
  })

  test('haiku decisions pass through settle', () => {
    const reply = { kind: 'model' as const, text: JSON.stringify(VALID), usage: { input_tokens: 400, output_tokens: 50 } }
    const result = settle(haikuProvider, reply, 312)
    expect(result.outcome).toBe('decided')
    expect(result.decision.route).toBe('SOURCE_EXPLORER_CANDIDATE')
    expect(isAdvisable(result)).toBe(true)
  })

  test('jev asks for no transport until it is implemented', () => {
    expect(jevProvider.request({} as never, {})).toEqual({ kind: 'none', failure: 'not-configured' })
    expect(jevProvider.request({} as never, { credential: 'k' })).toEqual({ kind: 'none', failure: 'not-implemented' })
  })
})
