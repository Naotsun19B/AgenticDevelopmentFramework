// The write hook end to end, over an in-memory project: which writes are held
// back until the rules are read, which lines' findings come back, and that a
// write is never held back twice.

import type { On } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

const ROOT = 'F:/Projects/Game';

// The framework's user data area, as ADF_HOME names it in the tests that set it.
const USER_DATA = 'D:/Profiles/Someone/.adf';

const MANIFEST = [
  '---',
  'outputs:',
  '  - path: .agents/code-style/rules/20-example-cpp.generated.md',
  '    sha256: abc',
  '  - path: .agents/code-style/rules/21-example-python.generated.md',
  '    sha256: def',
  '---',
].join('\n');

const CPP_RULES = '---\npaths:\n  - "**/*.{h,cpp}"\n---\n\n<!--\nGenerated\n-->\n\nCPP RULE BODY';

const PYTHON_RULES = '---\npaths:\n  - "**/*.py"\n---\n\nPYTHON RULE BODY';

// Tests about the checks start past the rule request, which has its own tests.
const RULES_ALREADY_READ = { options: { requireRules: false } };

const SESSION = { surface: 'terminal' as const, isInteractive: true, cwd: ROOT };

/** One canned check_style.py run. */
interface CannedRun {
  /** Exit code to report. */
  exitCode: number;

  /** Findings to print, as check_style.py's JSON does. */
  findings: readonly Record<string, unknown>[];
}

/** The in-memory project and the record of what the hook asked of it. */
interface World {
  /** File contents by forward-slash absolute path. */
  files: Map<string, string>;

  /** Canned check runs, consumed in order; the last one repeats. */
  runs: CannedRun[];

  /** Argument vectors of every process the hook started. */
  started: string[][];

  /** Toasts the hook showed. */
  toasts: string[];
}

const errorAt = (line: number, ruleId: string, excerpt: string): Record<string, unknown> => ({
  line,
  column: 1,
  ruleId,
  severity: 'error',
  message: `${ruleId} message`,
  excerpt,
});

/** Answers the engine ops beneath the hook from an in-memory project. */
function installWorld(on: On, runs: CannedRun[], shouldDenyWrites = false): World {
  const world: World = {
    files: new Map([
      [`${ROOT}/.agents/code-style/cache-manifest.md`, MANIFEST],
      [`${ROOT}/.agents/code-style/rules/20-example-cpp.generated.md`, CPP_RULES],
      [`${ROOT}/.agents/code-style/rules/21-example-python.generated.md`, PYTHON_RULES],
    ]),
    runs,
    started: [],
    toasts: [],
  };
  const normalize = (path: string): string => path.replace(/\\/g, '/');

  on('fs.exists', (_$, event) => ({ value: world.files.has(normalize(event.path)) }));
  on('fs.read', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (text === undefined ? { deny: `ENOENT: ${event.path}` } : { value: text });
  });
  on('fs.stat', (_$, event) => {
    const text = world.files.get(normalize(event.path));

    return (
      text === undefined ?
      { deny: `ENOENT: ${event.path}` } :
      { value: { kind: 'file' as const, size: text.length, mtimeMs: 1, isLink: false } }
    );
  });
  on('process.run', (_$, event) => {
    world.started.push([...event.argv]);
    const run = (world.runs.length > 1 ? world.runs.shift() : world.runs[0]);
    if (run === undefined) {
      return { deny: 'spawn python ENOENT' };
    }

    return {
      value: {
        exitCode: run.exitCode,
        stdout: JSON.stringify({ findings: run.findings }),
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  on('clock.now', () => ({ value: 0 }));
  on('ui.toast', (_$, event) => {
    world.toasts.push(event.text);

    return { value: undefined };
  });
  on('command.register', (_$, event) => ({ value: { command: event.name } }));
  on('session.start', (_$, event) => ({ cwd: event.cwd }));

  // The tool itself: a Write or Edit lands in the in-memory project.
  on('tool.call', (_$, event) => {
    if (shouldDenyWrites) {
      return { deny: 'not allowed' };
    }

    if (event.tool === 'Write') {
      world.files.set(normalize(event.file_path), event.content);
    } else if (event.tool === 'Edit') {
      const path = normalize(event.file_path);
      world.files.set(path, (world.files.get(path) ?? '').replace(event.old_string, event.new_string));
    }

    return { result: 'ok', text: 'ok' };
  });

  return world;
}

const contextOf = (result: { context?: readonly string[] }): string => (result.context ?? []).join('\n---\n');

describe('rule requests', () => {
  test('the first covered write in a loop is refused and names the rules', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    const first = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(first.deny).toContain(`- ${ROOT}/.agents/code-style/rules/20-example-cpp.generated.md`);
    expect(first.deny).not.toContain('21-example-python');
    expect(world.files.has(`${ROOT}/Source/A.cpp`)).toBe(false);
    expect(world.started).toEqual([]);

    const retry = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(retry.deny).toBe(undefined);
    expect(world.files.get(`${ROOT}/Source/A.cpp`)).toBe('int A;\n');
  });

  test('each subagent gets its own request', async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    const subagent = await $.tool.call({
      tool: 'Write',
      file_path: `${ROOT}/Source/C.cpp`,
      content: 'int C;\n',
      agentId: 'worker-1',
    } as never);
    expect(subagent.deny).toContain('20-example-cpp.generated.md');
  });

  test('a loop that already read the rules is not refused', async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/.agents/code-style/rules/20-example-cpp.generated.md` } as never);
    const write = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(write.deny).toBe(undefined);
  });

  test('reading a covered source file does not satisfy the request', async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/Source/A.cpp` } as never);
    const write = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(write.deny).toContain('20-example-cpp.generated.md');
  });

  test('another language asks for its own rules', async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    const python = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tools/run.py`, content: 'x = 1\n' });
    expect(python.deny).toContain('21-example-python.generated.md');
  });

  test('a project still on the legacy cache folder is covered by the rules recorded there', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    for (const [path, text] of [...world.files]) {
      world.files.delete(path);
      world.files.set(path.replace('/.agents/', '/.claude/'), text.replace(/\.agents\//g, '.claude/'));
    }
    await $.session.start(SESSION);

    const first = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(first.deny).toContain(`- ${ROOT}/.claude/code-style/rules/20-example-cpp.generated.md`);
  });

  test('the new cache folder wins over a legacy one left beside it', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    world.files.set(
      `${ROOT}/.claude/code-style/cache-manifest.md`,
      ['---', 'outputs:', '  - path: .claude/code-style/rules/20-example-cpp.generated.md', '---'].join('\n'),
    );
    world.files.set(`${ROOT}/.claude/code-style/rules/20-example-cpp.generated.md`, CPP_RULES);
    await $.session.start(SESSION);

    const first = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(first.deny).toContain(`- ${ROOT}/.agents/code-style/rules/20-example-cpp.generated.md`);
    expect(first.deny).not.toContain('/.claude/');
  });

  // Starting over after a compaction is not covered here: the test harness has
  // no bottom for session.append (a hook that answers without next is skipped),
  // so it is checked in a live session instead.

  test('a file outside every glob or project is left alone', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    const readme = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/README.md`, content: '# A\n' });
    const outside = await $.tool.call({ tool: 'Write', file_path: 'D:/Other/A.cpp', content: 'int A;\n' });
    expect(readme.deny).toBe(undefined);
    expect(outside.deny).toBe(undefined);
    expect(world.started).toEqual([]);
  });

  test('Python files are refused and checked when the Python profile is selected', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 1, findings: [errorAt(1, 'PY-ONE-LETTER-NAME', 'x = 1')] }]);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tools/run.py`, content: 'x = 1\n' });
    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tools/run.py`, content: 'x = 1\n' });
    expect(contextOf(result)).toContain('1:1 PY-ONE-LETTER-NAME PY-ONE-LETTER-NAME message');
    expect(world.started.length).toBe(1);
    expect(world.started[0]?.slice(-2)).toEqual(['--json', `${ROOT}/tools/run.py`]);
  });

  test('Python files are neither refused nor checked without the Python profile', async ($, on) => {
    const world = installWorld(on, [{ exitCode: 1, findings: [errorAt(1, 'PY-ONE-LETTER-NAME', 'x = 1')] }]);
    world.files.set(
      `${ROOT}/.agents/code-style/cache-manifest.md`,
      ['---', 'outputs:', '  - path: .agents/code-style/rules/20-example-cpp.generated.md', '    sha256: abc', '---'].join('\n'),
    );
    world.files.delete(`${ROOT}/.agents/code-style/rules/21-example-python.generated.md`);
    await $.session.start(SESSION);

    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tools/run.py`, content: 'x = 1\n' });
    expect(result.deny).toBe(undefined);
    expect(result.context).toBe(undefined);
    expect(world.started).toEqual([]);
  });

  test('rule requests can be turned off', { options: { requireRules: false } }, async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);

    const write = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(write.deny).toBe(undefined);
  });
});

describe('checks', () => {
  test('a new file reports every error', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [{ exitCode: 1, findings: [errorAt(1, 'UE-FINAL', 'class A {};')] }]);
    await $.session.start(SESSION);

    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.h`, content: 'class A {};\n' });
    expect(contextOf(result)).toContain('1:1 UE-FINAL UE-FINAL message');
    expect(world.started[0]?.slice(-2)).toEqual(['--json', `${ROOT}/Source/A.h`]);
  });

  test('the check runs on the Python command the deploy recorded', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    mock.env(on, { ADF_HOME: USER_DATA });
    world.files.set(`${USER_DATA}/dist/runtime.json`, '{"python": "python3"}');
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.h`, content: 'class A {};\n' });
    expect(world.started[0]?.[0]).toBe('python3');
  });

  test('the check runs on python while the deploy recorded nothing', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }]);
    mock.env(on, { ADF_HOME: USER_DATA });
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.h`, content: 'class A {};\n' });
    expect(world.started[0]?.[0]).toBe('python');
  });

  test('an overwrite drops the errors that were already there', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [
      { exitCode: 1, findings: [errorAt(1, 'UE-C-CAST', 'int B = (int)A;')] },
      { exitCode: 1, findings: [errorAt(2, 'UE-C-CAST', 'int B = (int)A;'), errorAt(3, 'UE-FINAL', 'class C {};')] },
    ]);
    world.files.set(`${ROOT}/Source/B.cpp`, 'int B = (int)A;\n');
    await $.session.start(SESSION);

    const result = await $.tool.call({
      tool: 'Write',
      file_path: `${ROOT}/Source/B.cpp`,
      content: '// x\nint B = (int)A;\nclass C {};\n',
    });
    expect(contextOf(result)).toContain('UE-FINAL');
    expect(contextOf(result)).not.toContain('UE-C-CAST');
    expect(world.started.length).toBe(2);
  });

  test('an Edit reports only the lines it wrote', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [
      { exitCode: 1, findings: [errorAt(1, 'UE-C-CAST', 'old'), errorAt(2, 'UE-FINAL', 'class N {};')] },
    ]);
    world.files.set(`${ROOT}/Source/E.cpp`, 'old\nplaceholder\n');
    await $.session.start(SESSION);

    const result = await $.tool.call({
      tool: 'Edit',
      file_path: `${ROOT}/Source/E.cpp`,
      old_string: 'placeholder',
      new_string: 'class N {};',
      replace_all: false,
    });
    expect(contextOf(result)).toContain('UE-FINAL');
    expect(contextOf(result)).not.toContain('UE-C-CAST');
  });

  test('a run that measured nothing says so', RULES_ALREADY_READ, async ($, on) => {
    installWorld(on, [{ exitCode: 2, findings: [] }]);
    await $.session.start(SESSION);

    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(contextOf(result)).toContain('style check could not run');
  });

  test('a check that cannot start is reported once and then skipped', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, []);
    await $.session.start(SESSION);

    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/B.cpp`, content: 'int B;\n' });
    // The first write tries once; the second does not try again.
    expect(world.toasts.length).toBe(1);
    expect(world.started.length).toBe(1);
  });

  test('checks can be turned off', { options: { check: false, requireRules: false } }, async ($, on) => {
    const world = installWorld(on, [{ exitCode: 1, findings: [errorAt(1, 'UE-FINAL', 'x')] }]);
    await $.session.start(SESSION);

    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(contextOf(result)).not.toContain('UE-FINAL');
    expect(world.started).toEqual([]);
  });
});

describe('the write itself', () => {
  test('a denied write gets nothing added', RULES_ALREADY_READ, async ($, on) => {
    const world = installWorld(on, [{ exitCode: 0, findings: [] }], true);
    await $.session.start(SESSION);

    const result = await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    expect(result.deny).toBe('not allowed');
    expect(result.context).toBe(undefined);
    expect(world.started).toEqual([]);
  });

  test('the status command lists what happened', async ($, on) => {
    installWorld(on, [{ exitCode: 0, findings: [] }]);
    await $.session.start(SESSION);
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/Source/A.cpp`, content: 'int A;\n' });

    const { text } = await $.command.run({
      command: 'style-on-write',
      args: '',
      origin: { kind: 'composer' as const },
    } as never);
    expect(text).toContain('Rules in main: .agents/code-style/rules/20-example-cpp.generated.md');
    expect(text).toContain('Source/A.cpp: 0 error(s)');
  });
});
