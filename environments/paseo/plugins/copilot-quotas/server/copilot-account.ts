// Finds the GitHub login whose Copilot quotas are read, and reads them. The
// token is taken the way the Copilot CLI takes one from its environment, and
// otherwise from the GitHub CLI, which hands it out wherever it keeps it (a
// file or the system's credential store). The token is read again on every
// fetch and never kept.

import { execFile } from 'node:child_process';

import type { UsageReport } from '@getpaseo/plugin/server';

import { type CopilotAccountAnswer, reportOf } from './quota-report';

/** Environment variables holding a token, in the order the Copilot CLI honours them. */
const TOKEN_VARIABLES = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'] as const;

/** The GitHub CLI and the arguments that print its token for github.com. */
const GH_PROGRAM = 'gh';
const GH_TOKEN_ARGUMENTS = ['auth', 'token', '--hostname', 'github.com'] as const;

/** How long asking the GitHub CLI or the API may take. */
const GH_TIMEOUT_MS = 10 * 1000;
const API_TIMEOUT_MS = 15 * 1000;

/** Where GitHub answers about the signed-in user's Copilot account. */
const ACCOUNT_URL = 'https://api.github.com/copilot_internal/user';

/** The API version the request names. */
const API_VERSION = '2025-04-01';

/** How the plugin introduces itself to the API. */
const USER_AGENT = 'adf-copilot-quotas/0.1.0';

/** The token in the first variable of `environment` that holds one, if any. */
function environmentToken(environment: Readonly<Record<string, string | undefined>>): string | undefined {
  for (const variable of TOKEN_VARIABLES) {
    const value = environment[variable]?.trim();
    if (value) {
      return value;
    }
  }

  return undefined;
}

/** The GitHub CLI's token for github.com, or undefined when it has none or cannot be run. */
function ghToken(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(GH_PROGRAM, [...GH_TOKEN_ARGUMENTS], { timeout: GH_TIMEOUT_MS, windowsHide: true }, (error, standardOutput) => {
      const token = String(standardOutput ?? '').trim();
      resolve((error || token === '' ? undefined : token));
    });
  });
}

/** The token whose account is read: from `environment`, else from the GitHub CLI. */
export async function findToken(environment: Readonly<Record<string, string | undefined>>): Promise<string | undefined> {
  return environmentToken(environment) ?? await ghToken();
}

/** Reads the quotas of the account `token` belongs to. */
export async function fetchQuotaReport(token: string): Promise<UsageReport> {
  const accountResponse = await fetch(ACCOUNT_URL, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    headers: {
      'Authorization': `token ${token}`,
      'Accept': 'application/json',
      'User-Agent': USER_AGENT,
      'X-Github-Api-Version': API_VERSION,
    },
  });
  if (accountResponse.status === 401 || accountResponse.status === 403) {
    return { status: 'unavailable', problem: { kind: 'rejected', status: accountResponse.status } };
  }

  if (!accountResponse.ok) {
    return { status: 'error', error: `GitHub answered the Copilot quota request with HTTP ${accountResponse.status}` };
  }

  return reportOf((await accountResponse.json()) as CopilotAccountAnswer);
}
