import type { PluginServerContext } from '@getpaseo/plugin/server';
import { z } from 'zod';

import { fetchQuotaReport, findToken } from './server/copilot-account';

/** The usage source's ID; provider-status shows it in place of Paseo's built-in `copilot` source. */
const SOURCE_ID = 'copilot-quotas';

/**
 * The source's icon, relative to the plugin folder; Paseo reads only files inside it.
 * The deploy always puts ADF's own icon there and lays Paseo's Copilot icon over it
 * when the user keeps that icon among the local assets, so the file is never missing.
 */
const ICON_PATH = 'vendored-modules/icons/copilot.svg';

/** The key of the one account the source reports: the login the token belongs to. */
const ACCOUNT_KEY = 'default';

/** What an account hands to `fetch`: nothing, since the token is looked up again each time. */
const accountInputSchema = z.object({});

/**
 * Adds a usage source for GitHub Copilot that reports every quota the plan
 * limits. Paseo's built-in Copilot source reads only the premium request
 * quota, which the Free plan does not grant, and so shows that plan as used
 * up. Built-in sources cannot be turned off, so this one has an ID of its own.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.registerUsageSource({
    id: SOURCE_ID,
    label: 'GitHub Copilot',
    icon: ICON_PATH,
    providers: ['copilot'],
    input: accountInputSchema,
    discover: async (scope) => {
      if (scope.kind === 'session' && scope.provider !== 'copilot') {
        return [];
      }

      const environment = (scope.kind === 'session' ? { ...process.env, ...scope.env } : process.env);
      return ((await findToken(environment)) === undefined ? [] : [{ key: ACCOUNT_KEY, input: {} }]);
    },
    fetch: async () => {
      const token = await findToken(process.env);
      if (token === undefined) {
        return { status: 'error', error: 'No GitHub login was found; sign in with `gh auth login`.' };
      }

      return fetchQuotaReport(token);
    },
  });
  return () => {};
}
