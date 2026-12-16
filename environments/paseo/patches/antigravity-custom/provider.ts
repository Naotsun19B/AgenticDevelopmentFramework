import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';
import type { UsageSourceRegistration } from '@getpaseo/plugin/server/usage';

import { createAntigravityProvider } from '../plugins/antigravity-provider/server/provider.js';
import { Usage } from '../plugins/antigravity-provider/server/usage.js';
import { withSessionDirectories } from './history.js';
import { withSessionSwitch } from './switch.js';
import { AGY_UPDATES } from './updates.js';

const PROVIDER_ID = 'antigravity-custom';

/** Paseo passes the launch only to its owning source. Keep agy's manual refresh policy. */
export function createUsageSource(): UsageSourceRegistration {
  const upstream = new Usage().registration();
  return {
    ...upstream,
    id: PROVIDER_ID,
    provider: PROVIDER_ID,
    providers: [PROVIDER_ID],
    async discover(scope) {
      if (scope.kind === 'global') {
        return upstream.discover(scope);
      }

      if (scope.provider !== PROVIDER_ID) {
        return [];
      }

      return upstream.discover({ ...scope, provider: 'antigravity' });
    },
  };
}

/** Preserve upstream launch, mode, tool, and permission handling. */
export function createProvider(): ProviderRegistration {
  const upstream = createAntigravityProvider();
  return {
    ...upstream,
    id: PROVIDER_ID,
    label: 'Antigravity (Custom)',
    installation: { ...upstream.installation, ...AGY_UPDATES },
    async connect(request) {
      return withSessionSwitch(withSessionDirectories(await upstream.connect(request)));
    },
  };
}
