import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';

/** The generated module is checked against the upstream checkout during the patch build. */
export function createProvider(id?: string): ProviderRegistration;
