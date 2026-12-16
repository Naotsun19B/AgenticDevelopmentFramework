// Keep the exact provider ID for routing. Only shared CLI settings, usage and capabilities use aliases.
const CUSTOM_PROVIDER = /^([a-z0-9]+(?:-[a-z0-9]+)*?)-custom(?:-[a-z0-9]+)*$/;

/** Return the native CLI of a provider that follows the ADF naming convention. */
export function baseProviderId(provider: string): string {
  return CUSTOM_PROVIDER.exec(provider)?.[1] ?? provider;
}

interface ProviderEntry {
  // Paseo's provider ID, including any custom suffix.
  readonly provider: string;

  // Missing enablement is Paseo's default enabled state.
  readonly enabled?: boolean;

  // A provider may be installed but unavailable on this host.
  readonly status?: string;

  // The native provider supplies the display name when present.
  readonly label?: string | null;
}

interface NewChatProvider<TEntry> {
  // The shared settings key.
  readonly provider: string;

  // The native label, even when only the custom provider is enabled.
  readonly label: string;

  // The active provider supplies modes and models and receives new chats.
  readonly entry: TEntry;
}

/** Prefer the combined provider over the native one and keep legacy IDs as fallbacks. */
function preferenceOf(provider: string, native: string): number {
  return (provider === `${native}-custom` ? 2 : (provider === native ? 1 : 0));
}

/** List one choice per CLI without losing the capabilities of the live provider. */
export function newChatProviders<TEntry extends ProviderEntry>(
  entries: readonly TEntry[],
): NewChatProvider<TEntry>[] {
  const labels = new Map(entries.map((entry) => [entry.provider, entry.label]));
  const choices = new Map<string, NewChatProvider<TEntry>>();
  for (const entry of entries) {
    if (entry.enabled === false || entry.status === 'unavailable') {
      continue;
    }

    const provider = baseProviderId(entry.provider);
    const current = choices.get(provider)?.entry;
    if (current === undefined || preferenceOf(entry.provider, provider) > preferenceOf(current.provider, provider)) {
      choices.set(provider, { provider, label: labels.get(provider) ?? entry.label ?? provider, entry });
    }
  }

  return [...choices.values()];
}

/** Resolve a saved or copied ID for creation only. Running agents retain their original ID. */
export function newChatProviderId(provider: string, entries: readonly ProviderEntry[]): string {
  const native = baseProviderId(provider);
  return newChatProviders(entries).find((choice) => choice.provider === native)?.entry.provider ?? provider;
}

const CUSTOM_UPDATERS = new Set(['codex-custom', 'antigravity-custom']);

/** Target the active CLI without changing the shared preference or notification key. */
export function updateTarget(provider: string, entries: readonly ProviderEntry[]): string {
  const custom = `${provider}-custom`;
  const hasUpdater = CUSTOM_UPDATERS.has(custom) && entries.some(
    (entry) => entry.provider === custom && entry.enabled !== false && entry.status !== 'unavailable',
  );
  return (hasUpdater ? custom : provider);
}

/** Group available providers by installation, keeping unrelated standalone plugins independent. */
export function activeInstallations(entries: readonly ProviderEntry[]): ProviderEntry[] {
  const byId = new Map(entries.map((entry) => [entry.provider, entry]));
  const installations = new Map<string, ProviderEntry>();
  for (const entry of entries) {
    if (entry.enabled === false || entry.status === 'unavailable') {
      continue;
    }

    // Keep shared settings even when Paseo omits the built-in registration.
    const provider = baseProviderId(entry.provider);
    const native = byId.get(provider) ??
      (CUSTOM_UPDATERS.has(entry.provider) ? { provider, label: entry.label } : entry);
    installations.set(native.provider, { provider: native.provider, label: native.label });
  }

  return [...installations.values()];
}

/** Paseo still returns the native login's report when only a custom provider is enabled. */
export function activeCustomSources(entries: readonly ProviderEntry[]): Set<string> {
  const sources = new Set<string>();
  for (const entry of entries) {
    const source = baseProviderId(entry.provider);
    if (source !== entry.provider && entry.enabled !== false && entry.status !== 'unavailable') {
      sources.add(source);
    }
  }

  return sources;
}
