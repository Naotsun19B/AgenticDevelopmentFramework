// Recognises a workflow skill at the head of a message and asks the workflow
// pack's work_item_title.py for the title its arguments give. The harnesses write
// the invocation differently (`/workflow:decide`, `$workflow:decide`, `/workflow-decide`);
// that notation is stripped here, so the script sees only the skill name and
// the text after it.

import { execFile } from 'node:child_process';
import os from 'node:os';

import { LAUNCHER, TITLE_SCRIPT, WORKFLOW_PACK } from './pack-scripts';
import { pythonCommand } from './vendored-modules/python-command/python-command';

/** A workflow invocation in Claude, Codex or Antigravity notation. */
const COMMAND_PATTERN = /^\s*(?:[/$]workflow:|\/workflow-)(?<skill>[a-z-]+)(?:\s+(?<arguments>[\s\S]*))?$/;

/** How long the script gets; it reads a few directory entries at most. */
const SCRIPT_TIMEOUT_MS = 15000;

/** A workflow skill invocation found at the head of a message. */
export interface WorkflowCommand {
  /** The bare skill name, such as `decide`. */
  skill: string;

  /** The text typed after the skill name; empty when there is none. */
  arguments: string;
}

/** Returns the workflow skill a message opens with, or null when it opens with anything else. */
export function parseWorkflowCommand(text: string): WorkflowCommand | null {
  const commandMatch = COMMAND_PATTERN.exec(text);
  if (commandMatch?.groups === undefined) {
    return null;
  }

  return { skill: commandMatch.groups.skill, arguments: commandMatch.groups.arguments ?? '' };
}

/**
 * Asks the pack script for the title of a command run in `cwd`; resolves with
 * null when the arguments name no item. Rejects when the script cannot be run
 * or prints something else than its answer.
 */
export function readTitle(command: WorkflowCommand, cwd: string): Promise<string | null> {
  // Each value is joined to its option, so arguments that start with '-' are never read as options.
  const scriptArguments = [
    LAUNCHER,
    WORKFLOW_PACK,
    TITLE_SCRIPT,
    `--skill=${command.skill}`,
    `--cwd=${cwd}`,
    `--arguments=${command.arguments}`,
  ];

  return new Promise((resolve, reject) => {
    execFile(
      pythonCommand(),
      scriptArguments,
      { cwd: os.homedir(), timeout: SCRIPT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(new Error(`work_item_title.py failed: ${(stderr.trim() || error.message)}`));
          return;
        }

        let printed: unknown;
        try {
          printed = JSON.parse(stdout);
        } catch {
          printed = undefined;
        }

        const title = (typeof printed === 'object' && printed !== null ? (printed as { title?: unknown }).title : undefined);
        if (typeof title === 'string' && title !== '') {
          resolve(title);
        } else if (title === null) {
          resolve(null);
        } else {
          reject(new Error(`work_item_title.py printed no answer: ${stdout.trim()}`));
        }
      },
    );
  });
}
