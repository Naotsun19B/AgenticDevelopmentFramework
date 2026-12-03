// One call to the configured model through the Claude Code CLI in print mode, so
// it runs on the person's own Claude login instead of an API key. The flags keep
// the call bare: no tools, no MCP servers, no slash commands, no settings (and so
// no plugins or hooks of the person's own), and no saved session. The model is
// an alias or a full ID, which the CLI resolves as it does any --model value.

import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnProcess, terminateProcess } from '@getpaseo/plugin/server';

import { modelLabel } from '../question-assist/model-setting';

/** How long one call may take; the client gives up on a plugin RPC after 60 seconds. */
const CALL_TIMEOUT_MS = 55_000;

/** Environment variable that overrides where the CLI is. */
const CLI_OVERRIDE_VARIABLE = 'PASEO_QUESTION_CLAUDE_CLI';

/** What print mode writes with --output-format json; only the fields read here. */
interface PrintResult {
  // The reply text, or the error text when isError is set.
  result?: unknown;

  // True when the call failed.
  is_error?: unknown;
}

/** The Claude Code CLI: the override, the native installer's location, then PATH. */
function claudeCommand(): string {
  const override = process.env[CLI_OVERRIDE_VARIABLE];
  if (override) {
    return override;
  }

  const installed = join(homedir(), '.local', 'bin', (process.platform === 'win32' ? 'claude.exe' : 'claude'));
  return (existsSync(installed) ? installed : 'claude');
}

/**
 * Sends `prompt` to `model` with `systemPrompt` and returns the reply. `model`
 * is a name the question-assist pack accepted, so it never reads as an option.
 * Throws with a message the view can show when the CLI fails, times out or
 * answers with an error, an unknown model included.
 */
export async function askModel(model: string, systemPrompt: string, prompt: string): Promise<string> {
  const child = spawnProcess(
    claudeCommand(),
    [
      '-p',
      '--model',
      model,
      '--no-session-persistence',
      '--output-format',
      'json',
      '--tools',
      '',
      '--disable-slash-commands',
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--system-prompt',
      systemPrompt,
    ],
    // A neutral folder, so no project's CLAUDE.md or settings join the call.
    { stdio: 'pipe', cwd: tmpdir(), windowsHide: true },
  );

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

  let isTimedOut = false;
  const timer = setTimeout(() => {
    isTimedOut = true;
    void terminateProcess(child);
  }, CALL_TIMEOUT_MS);

  const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
    child.on('error', rejectExit);
    child.on('close', (code) => resolveExit(code));
    child.stdin.end(prompt, 'utf8');
  }).finally(() => clearTimeout(timer));

  if (isTimedOut) {
    throw new Error(`${modelLabel(model)} did not answer within ${CALL_TIMEOUT_MS / 1000} seconds.`);
  }

  const stdout = Buffer.concat(stdoutChunks).toString('utf8');
  let parsed: PrintResult | undefined;
  try {
    parsed = JSON.parse(stdout) as PrintResult;
  } catch {
    parsed = undefined;
  }

  if (parsed === undefined || typeof parsed.result !== 'string') {
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    throw new Error(`The claude CLI failed (exit code ${exitCode ?? 'unknown'}): ${(stderr || stdout).slice(0, 400)}`);
  }

  if (parsed.is_error === true) {
    throw new Error(`The ${modelLabel(model)} call failed: ${parsed.result.slice(0, 400)}`);
  }
  return parsed.result.trim();
}
