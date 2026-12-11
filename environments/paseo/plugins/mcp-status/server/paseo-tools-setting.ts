// Decides from Paseo's config.json whether the agents Paseo starts get Paseo's own tools.

/** The part of Paseo's config.json that decides whether agents get Paseo's tools. */
export interface PaseoToolsConfig {
  /** The daemon section, when present. */
  daemon?: {
    /** The current setting, written by the "Enable tools" switch. */
    tools?: { enabled?: unknown };

    /** The older setting, which Paseo reads only while `tools` is absent. */
    mcp?: { injectIntoAgents?: unknown };
  };
}

/**
 * Whether the daemon gives its own MCP server to the agents it starts.
 *
 * Paseo leaves the older key in the file after the switch is turned off, so the older key must not be read
 * while the current one is there.
 */
export function arePaseoToolsEnabled(config: Readonly<PaseoToolsConfig> | null): boolean {
  const toolsSetting = config?.daemon?.tools;

  if (toolsSetting) {
    return toolsSetting.enabled !== false;
  }

  return config?.daemon?.mcp?.injectIntoAgents !== false;
}
