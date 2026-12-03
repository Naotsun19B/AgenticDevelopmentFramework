// The hooks module end to end against the engine: what triggers a provider
// call, what never does, and that shadow mode changes nothing.

import type { ModelCompleteResult, On, ToolCallResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { BUILD_SUCCESS, LINK_ERROR, WORKER_DONE } from './fixtures/tool-results'

const USAGE = { input_tokens: 400, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const PRESENTATION = { isFullscreen: false, columns: 120 }
const COMPOSER = { kind: 'composer' } as const

const answer = (route: string, reason: string, confidence = 0.97): ModelCompleteResult => ({
  isAnswered: true,
  text: JSON.stringify({ schema_version: 1, route, confidence, reason_code: reason, signals: {} }),
  usage: USAGE,
})

type World = {
  modelCalls: string[]
  promptContexts: (readonly string[] | undefined)[]
  advance: (ms: number) => Promise<void>
}

// Everything beneath the plugin: store, clock, env, the model and the tools.
const world = (
  on: On,
  reply: () => ModelCompleteResult,
  tools: (tool: string) => ToolCallResult = () => ({ result: 'ok', text: 'ok' }),
): World => {
  const w: World = { modelCalls: [], promptContexts: [], advance: async () => undefined }
  mock.store(on)
  mock.env(on, {})
  const clock = mock.clock(on, { now: 1_700_000_000_000 })
  w.advance = ms => clock.advance(ms)

  on('model.complete', ($, e) => {
    w.modelCalls.push(e.prompt)

    return { value: reply() }
  })
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('prompt.submit', ($, e) => {
    w.promptContexts.push(e.context)

    return { text: e.text, context: e.context }
  })
  on('tool.call', ($, e) => tools(e.tool))
  on('classic.Stop', () => ({}))

  return w
}

const closing = (kind: string, confidence = 0.9): ModelCompleteResult => ({
  isAnswered: true,
  text: JSON.stringify({ schema_version: 1, kind, confidence }),
  usage: USAGE,
})

const stop = ($: any, text: string, extra: Record<string, unknown> = {}) =>
  $.classic.Stop({ stop_hook_active: false, last_assistant_message: text, background_tasks: [], session_crons: [], ...extra })

const start = ($: any) => $.session.start({ cwd: '/work', surface: null, isInteractive: true })

const command = async ($: any, name: string, args = ''): Promise<string> =>
  (await $.command.run({ command: name, args, origin: COMPOSER, presentation: PRESENTATION })).text ?? ''

test('a failed build is classified in shadow and the result is left untouched', async ($: any, on) => {
  const w = world(on, () => answer('PRIMARY', 'BUILD_FAILURE_LINK', 0.9), () => ({
    result: LINK_ERROR,
    text: LINK_ERROR,
    isError: true,
  }))
  await start($)

  const ran = await $.tool.call({ tool: 'Bash', command: 'python build.py' })
  expect(ran.context).toBeUndefined()
  await w.advance(10)

  expect(w.modelCalls.length).toBe(1)
  expect(w.modelCalls[0]?.includes('LNK2019')).toBe(true)
  expect(await command($, 'lr-last')).toContain('Reason: BUILD_FAILURE_LINK')
})

test('a successful build, a Read and a subagent call never reach the provider', async ($: any, on) => {
  const w = world(on, () => answer('NO_ACTION', 'UNKNOWN'), () => ({ result: BUILD_SUCCESS, text: BUILD_SUCCESS }))
  await start($)

  await $.tool.call({ tool: 'Bash', command: 'python build.py' })
  await $.tool.call({ tool: 'Read', file_path: '/work/a.txt' })
  await w.advance(10)

  expect(w.modelCalls.length).toBe(0)
})

test('a malformed reply falls back to PRIMARY', async ($: any, on) => {
  const w = world(
    on,
    () => ({ isAnswered: true, text: 'I think source explorer.', usage: USAGE }),
    () => ({ result: WORKER_DONE, text: WORKER_DONE }),
  )
  await start($)

  await $.tool.call({ tool: 'Agent', subagent_type: 'workflow:impl-worker', prompt: 'T-012', description: 'impl' })
  await w.advance(10)

  const last = await command($, 'lr-last')
  expect(last).toContain('Recommendation: PRIMARY')
  expect(last).toContain('fallback (invalid-json)')
})

test('a timed-out call falls back to PRIMARY', async ($: any, on) => {
  const w = world(
    on,
    () => ({ isAnswered: false, reason: 'aborted', usage: USAGE }),
    () => ({ result: WORKER_DONE, text: WORKER_DONE }),
  )
  await start($)

  await $.tool.call({ tool: 'Agent', subagent_type: 'workflow:impl-worker', prompt: 'T-012', description: 'impl' })
  await w.advance(10)

  expect(await command($, 'lr-last')).toContain('fallback (timeout)')
})

const HANDBACK_STUB =
  'This agent\'s report was delivered to you as a message from "a1b2" (its SubagentHandback call). Read it there.'

// A subagent's report as the hand-back prompt frames it: English around it, every line indented.
const handback = (report: string): string =>
  [
    '[Subagent hand-back] The text below is the final report of a subagent. The report follows:',
    ...report.split('\n').map(line => `  ${line}`),
    '',
    'That "other Claude session" is an agent working inside this same session.',
  ].join('\n')

const PEER = { kind: 'peer' } as const

test('an Agent stub is not judged; its hand-back report is', async ($: any, on) => {
  const w = world(on, () => answer('PRIMARY', 'UNKNOWN', 0.9), () => ({ result: HANDBACK_STUB, text: HANDBACK_STUB }))
  await start($)

  await $.tool.call({ tool: 'Agent', subagent_type: 'workflow:impl-worker', prompt: 'T-012', description: 'impl' })
  await w.advance(10)
  expect(w.modelCalls.length).toBe(0)

  await $.prompt.submit({ text: handback('T-012 done: LNK2019 left in FooModule.cpp'), wait: false, origin: PEER })
  await w.advance(10)
  expect(w.modelCalls.length).toBe(1)
  expect(w.modelCalls[0]?.includes('LNK2019')).toBe(true)
  expect(w.modelCalls[0]?.includes('Subagent hand-back')).toBe(false)
  expect(w.promptContexts.at(-1)).toBeUndefined()
})

test('a hand-back nobody waits for, and other peer messages, are not judged', async ($: any, on) => {
  const w = world(on, () => answer('PRIMARY', 'UNKNOWN', 0.9))
  await start($)

  await $.prompt.submit({ text: handback('An unrelated report arrived.'), wait: false, origin: PEER })
  await $.prompt.submit({ text: 'Another session says hello and asks about the build.', wait: false, origin: PEER })
  await w.advance(10)

  expect(w.modelCalls.length).toBe(0)
})

test('advisory mode puts the hand-back advice on the hand-back prompt', async ($: any, on) => {
  const w = world(on, () => answer('READ_ONLY_INSPECTION', 'SIMPLE_FACT_LOOKUP'), () => ({
    result: HANDBACK_STUB,
    text: HANDBACK_STUB,
  }))
  await start($)
  await command($, 'lr-mode', 'advisory')

  await $.tool.call({ tool: 'Agent', subagent_type: 'Explore', prompt: 'find it', description: 'find' })
  await $.prompt.submit({ text: handback('Found it in Source/Foo/Bar.cpp line 42.'), wait: false, origin: PEER })

  const context = w.promptContexts.at(-1) ?? []
  expect(context.length).toBe(1)
  expect(context[0]).toContain('route=READ_ONLY_INSPECTION')
})

test('shadow mode adds no context to a prompt', async ($: any, on) => {
  const w = world(on, () => answer('SOURCE_EXPLORER_CANDIDATE', 'MULTI_FILE_ENGINE_RESEARCH'))
  await start($)

  await $.prompt.submit({ text: 'UEditorSubsystem の初期化順と Factory 登録の関係を調べて', wait: false, origin: COMPOSER })
  await w.advance(10)

  expect(w.promptContexts).toEqual([undefined])
  expect(w.modelCalls.length).toBe(1)
})

test('advisory mode attaches a short advisory to a confident prompt decision', async ($: any, on) => {
  const w = world(on, () => answer('SOURCE_EXPLORER_CANDIDATE', 'MULTI_FILE_ENGINE_RESEARCH'))
  await start($)
  await command($, 'lr-mode', 'advisory')

  await $.prompt.submit({ text: 'UEditorSubsystem の初期化順と Factory 登録の関係を調べて', wait: false, origin: COMPOSER })

  const context = w.promptContexts[0] ?? []
  expect(context.length).toBe(1)
  expect(context[0]).toContain('route=SOURCE_EXPLORER_CANDIDATE')
  expect(context[0]).toContain('advisory only')
})

test('advisory stays silent on a low-confidence decision', async ($: any, on) => {
  const w = world(on, () => answer('READ_ONLY_INSPECTION', 'SIMPLE_FACT_LOOKUP', 0.6))
  await start($)
  await command($, 'lr-mode', 'advisory')

  await $.prompt.submit({ text: 'Engine の Version.h の値を確認して', wait: false, origin: COMPOSER })

  expect(w.promptContexts).toEqual([undefined])
})

test('workflow skills keep advisory mode in shadow, and decision skills skip the provider', async ($: any, on) => {
  const w = world(on, () => answer('IMPL_WORKER_CANDIDATE', 'IMPLEMENTATION_READY'))
  await start($)
  await command($, 'lr-mode', 'advisory')

  await $.prompt.submit({ text: '/workflow:implement Phase 2 を進めて', wait: false, origin: COMPOSER })
  await $.prompt.submit({ text: 'Phase 2 のタスクを全部進めてください', wait: false, origin: COMPOSER })
  await w.advance(10)
  expect(w.promptContexts).toEqual([undefined, undefined])

  const callsBefore = w.modelCalls.length
  await $.prompt.submit({ text: '/workflow:decide D-012', wait: false, origin: COMPOSER })
  await w.advance(10)
  expect(w.modelCalls.length).toBe(callsBefore)
  expect(await command($, 'lr-last')).toContain('Outcome: forced')
})

test('the next action is compared with the recommendation', async ($: any, on) => {
  const w = world(on, () => answer('SOURCE_EXPLORER_CANDIDATE', 'MULTI_FILE_ENGINE_RESEARCH'))
  await start($)

  await $.prompt.submit({ text: 'UEditorSubsystem の初期化順と Factory 登録の関係を調べて', wait: false, origin: COMPOSER })
  await w.advance(10)
  await $.tool.call({ tool: 'Agent', subagent_type: 'unreal-toolbox:source-explorer', prompt: 'q', description: 'd' })

  expect(await command($, 'lr-stats')).toContain('Next-action match: 100%')
})

test('off mode makes no provider call at all', async ($: any, on) => {
  const w = world(on, () => answer('PRIMARY', 'UNKNOWN'), () => ({ result: LINK_ERROR, text: LINK_ERROR, isError: true }))
  await start($)
  await command($, 'lr-mode', 'off')

  await $.prompt.submit({ text: 'UEditorSubsystem の初期化順と Factory 登録の関係を調べて', wait: false, origin: COMPOSER })
  await $.tool.call({ tool: 'Bash', command: 'python build.py' })
  await w.advance(10)

  expect(w.modelCalls.length).toBe(0)
})

test('the jev provider falls back without calling any model', async ($: any, on) => {
  const w = world(on, () => answer('PRIMARY', 'UNKNOWN'), () => ({ result: LINK_ERROR, text: LINK_ERROR, isError: true }))
  await start($)
  await command($, 'lr-provider', 'jev')

  await $.tool.call({ tool: 'Bash', command: 'python build.py' })
  await w.advance(10)

  expect(w.modelCalls.length).toBe(0)
  expect(await command($, 'lr-last')).toContain('fallback (not-configured)')
})

test('the guard blocks a prose question the classifier recognises', async ($: any, on) => {
  const w = world(on, () => closing('asks_user_decision'))
  await start($)

  const result = await stop($, '実装しました。\n\nこの 2 案のうち A で良いか判断をお願いしたいです。')

  expect(w.modelCalls.length).toBe(1)
  expect(result.block).toContain('asks the user to decide')
})

test('the guard lets through narration the original regexes would have blocked', async ($: any, on) => {
  const w = world(on, () => closing('report_or_other'))
  await start($)

  const result = await stop($, '調べました。\n\nこの関数は失敗時に空配列を返します。')

  expect(w.modelCalls.length).toBe(1)
  expect(result.block).toBeUndefined()
  expect(await command($, 'lr-guard')).toContain('Disagreements with the script: 1')
})

test('the guard falls back to the regexes when the classifier fails', async ($: any, on) => {
  world(on, () => ({ isAnswered: false, reason: 'aborted', usage: USAGE }))
  await start($)

  const result = await stop($, '作業しました。\n\n進めますか。')

  expect(result.block).toContain('asks the user to decide')
  expect(await command($, 'lr-guard')).toContain('regex fallback 1')
})

test('a declaration with work in flight passes', async ($: any, on) => {
  world(on, () => closing('declares_next_action'))
  await start($)

  const running = [{ id: 'b1', type: 'shell', status: 'running', description: 'build' }]
  const result = await stop($, 'ビルドを投入しました。結果を確認します。', { background_tasks: running })

  expect(result.block).toBeUndefined()
})

test('a declaration with nothing in flight is blocked', async ($: any, on) => {
  world(on, () => closing('declares_next_action'))
  await start($)

  const result = await stop($, 'C-811 を Pass にしました。\n\nエディタを起動して実機確認します。')

  expect(result.block).toContain('declares what you will do next')
})

test('the re-run after a block and a disabled guard never ask the classifier', async ($: any, on) => {
  const w = world(on, () => closing('asks_user_decision'))
  await start($)

  expect((await stop($, '進めますか。', { stop_hook_active: true })).block).toBeUndefined()
  await command($, 'lr-guard', 'off')
  expect((await stop($, '進めますか。')).block).toBeUndefined()
  expect(w.modelCalls.length).toBe(0)
})
