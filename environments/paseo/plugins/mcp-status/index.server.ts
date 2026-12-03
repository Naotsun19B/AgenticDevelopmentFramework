import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startMcpService } from './server/mcp-service';

/**
 * Serves the MCP pill on every agent: the agents that get it, each agent's MCP
 * servers checked by the plugin itself, and the reload that reconnects them.
 */
export default function contribute(server: PluginServerContext): () => void {
  return startMcpService(server);
}
