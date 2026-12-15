import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';

import { createAntigravityProvider } from '../plugins/antigravity-provider/server/provider.js';
import { withSessionDirectories } from './history.js';
import { withSessionSwitch } from './switch.js';

/** Preserve upstream launch, mode, tool, and permission handling. */
export function createProvider(): ProviderRegistration {
  const upstream = createAntigravityProvider();
  return {
    ...upstream,
    id: 'antigravity-custom',
    label: 'Antigravity (Custom)',
    async connect(request) {
      return withSessionSwitch(withSessionDirectories(await upstream.connect(request)));
    },
  };
}
