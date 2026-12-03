import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerResumeExecutor } from './server/resume-executor';
import { registerResumeWatch } from './server/resume-watch';

/**
 * Runs the resume after an API error for the agents of this daemon, and serves
 * the pills and notifications that show it. The executor waits and sends; the
 * watch reads the status files the executor publishes per session. The cleanup
 * drops every pending resume and stops the polling.
 */
export default function contribute(server: PluginServerContext): () => void {
  const executor = registerResumeExecutor(server);
  const stopWatch = registerResumeWatch(server, (agentId) => executor.cancel(agentId));

  return () => {
    stopWatch();
    executor.stop();
  };
}
