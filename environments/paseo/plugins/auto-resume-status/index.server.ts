import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerResumeExecutor } from './server/resume-executor';
import { registerResumeWatch } from './server/resume-watch';
import { registerScheduledPostWatch } from './server/scheduled-post-watch';

/**
 * Runs the resume after an API error or a used-up usage limit, and the posts a
 * person scheduled, for the agents of this daemon; serves the pills and
 * notifications that show them. The executor waits and sends; the resume watch
 * reads the status files the executor publishes per session; the scheduled-post
 * watch lists, adds and cancels posts. The cleanup drops every pending resume
 * and post timer and stops the polling.
 */
export default function contribute(server: PluginServerContext): () => void {
  const executor = registerResumeExecutor(server);
  const stopWatch = registerResumeWatch(server, (agentId) => executor.cancel(agentId));
  const stopPostWatch = registerScheduledPostWatch(server, executor);

  return () => {
    stopPostWatch();
    stopWatch();
    executor.stop();
  };
}
