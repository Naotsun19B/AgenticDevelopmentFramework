import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerResumeWatch } from './server/resume-watch';

/**
 * Serves the auto-resume pills and notifications: each Claude agent whose session
 * the auto-resume Mod is waiting to resume, or has given up on, read from the
 * files the Mod publishes per session. The cleanup stops the polling.
 */
export default function contribute(server: PluginServerContext): () => void {
  return registerResumeWatch(server);
}
