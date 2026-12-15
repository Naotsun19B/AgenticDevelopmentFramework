// Keep the exact provider ID for routing. Only shared CLI settings, usage and capabilities use aliases.
const CUSTOM_PROVIDER = /^([a-z0-9]+(?:-[a-z0-9]+)*?)-custom-[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

/** Group available providers by installation, keeping unrelated standalone plugins independent. */
export function activeInstallations(entries: readonly ProviderEntry[]): ProviderEntry[] {
  const byId = new Map(entries.map((entry) => [entry.provider, entry]));
  const installations = new Map<string, ProviderEntry>();
  for (const entry of entries) {
    if (entry.enabled === false || entry.status === 'unavailable') {
      continue;
    }

    const native = byId.get(baseProviderId(entry.provider)) ?? entry;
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
