import type { ProviderRegistration } from '@getpaseo/plugin/server/provider';
import type { UsageSourceRegistration } from '@getpaseo/plugin/server/usage';

/** The bundle includes the upstream Antigravity provider. */
export function createProvider(): ProviderRegistration;

/** The usage source receives the custom provider's launch. */
export function createUsageSource(): UsageSourceRegistration;
