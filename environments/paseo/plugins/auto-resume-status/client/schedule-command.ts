// The `/schedule <time> [--interrupt] <message>` slash command. The client only
// splits the arguments; the daemon reads the time and says why it refuses one.
// Paseo clears the composer before the command runs and shows a thrown error,
// so a refused post puts the command back in the composer to be fixed.

import type { PluginClientContext } from '@getpaseo/plugin/client';

import { type ScheduledPostWhenBusy, scheduledPostCreate } from '../shared/contracts';
import { localUtcOffsetMinutes } from './schedule-time';
import { messages } from './translations';

/** The command's name, typed after the slash. */
const COMMAND_NAME = 'schedule';

/** The flag, right after the time, that makes the post interrupt a running turn. */
const INTERRUPT_FLAG = '--interrupt';

/** A `/schedule` command's arguments, split. */
export interface ScheduleArgs {
  /** The time as typed, such as `15:00`, `2h` or `reset`; the daemon reads it. */
  when: string;

  /** Whether the post waits for a running turn or interrupts it. */
  whenBusy: ScheduledPostWhenBusy;

  /** The message, with its own line breaks and spacing kept. */
  text: string;
}

/**
 * Splits `/schedule` arguments: the first word is the time, an `--interrupt` right
 * after it makes the post interrupt, and the rest is the message. Null when the
 * time or the message is missing.
 */
export function parseScheduleArgs(args: string): ScheduleArgs | null {
  const match = /^(\S+)(?:\s+(--interrupt)(?=\s|$))?\s*([\s\S]*)$/.exec(args.trim());
  if (match === null) {
    return null;
  }

  const [, when, flag, rest] = match;
  const text = (rest ?? '').trim();
  if (when === undefined || when === INTERRUPT_FLAG || text === '') {
    return null;
  }

  return { when, whenBusy: (flag === INTERRUPT_FLAG ? 'interrupt' : 'queue'), text };
}

/** Registers `/schedule` in agent composers; returns the remover. */
export function registerScheduleCommand(client: PluginClientContext): () => void {
  const remove = client.addSlashCommand({
    name: COMMAND_NAME,
    description: messages.message('scheduleCommand.description'),
    argumentHint: messages.message('scheduleCommand.argumentHint'),
    context: 'agent',
    async onSubmit({ args, agent, rpc, composers }) {
      // Paseo cleared the composer already; give the command back so the person can fix it.
      const restore = (): void => {
        for (const composer of composers({ agentId: agent.id })) {
          if (composer.prompt.trim() === '') {
            composer.setPrompt(`/${COMMAND_NAME} ${args}`);
          }
        }
      };

      try {
        const parsed = parseScheduleArgs(args);
        if (parsed === null) {
          // The error shown when the arguments lack a time or a message.
          const usage = client.i18n.t(
            messages,
            'scheduleCommand.usage',
            { command: COMMAND_NAME, argumentHint: client.i18n.t(messages, 'scheduleCommand.argumentHint') },
          );
          throw new Error(usage);
        }

        const result = await rpc(scheduledPostCreate, {
          agentId: agent.id,
          text: parsed.text,
          when: parsed.when,
          whenBusy: parsed.whenBusy,
          utcOffsetMinutes: localUtcOffsetMinutes(),
        });
        if (!result.isScheduled) {
          const reason = result.reason ?? client.i18n.t(messages, 'common.unknownReason');
          throw new Error(client.i18n.t(messages, 'common.couldNotSchedule', { reason }));
        }
      } catch (error: unknown) {
        restore();
        throw error;
      }
    },
  });

  return () => {
    void remove();
  };
}
