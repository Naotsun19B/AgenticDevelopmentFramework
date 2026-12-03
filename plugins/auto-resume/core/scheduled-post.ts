// A message a person leaves for an agent, to be sent at a later time: how the
// time is written, the command that schedules one, and the per-agent file the
// scheduled messages are kept in across restarts. Pure shapes and text only;
// the supervisor keeps the timers and whoever runs it writes the file.

/**
 * Where the files live, relative to the framework's user data area: one
 * `<agent id>.json` each, the agent's messages still to be sent.
 */
export const SCHEDULED_POST_DIRECTORY = 'state/auto-resume/scheduled';

/** Most messages one agent may have waiting. */
export const MAX_SCHEDULED_POSTS_PER_AGENT = 20;

/** What a message does when its time comes while the agent is in a turn: wait for the turn to end, or stop it. */
export type ActiveTurnBehavior = 'queue' | 'interrupt';

/** One scheduled message as the file holds it. */
export interface ScheduledPostRecord {
  /** The message's ID, unique among the agent's messages. */
  id: string;

  /** The message as the person wrote it. */
  text: string;

  /** When it is to be sent, as an ISO time. */
  due_at: string;

  /** What it does when its time comes while the agent is in a turn. */
  active_turn_behavior: ActiveTurnBehavior;

  /** When the person scheduled it, as an ISO time. */
  created_at: string;
}

/** One agent's file of scheduled messages. */
export interface ScheduledPostFile {
  /** The agent the messages go to. */
  agent_id: string;

  /** When the file was last written, as an ISO time. */
  updated_at: string;

  /** The messages still to be sent, earliest first. */
  posts: ScheduledPostRecord[];
}

/** A time a message is scheduled for. */
export type ScheduleTime =
  | {
    /** A time worked out from what the person wrote. */
    kind: 'at';

    /** When, in milliseconds since the epoch. */
    dueAtMs: number;
  }
  | {
    /** When the agent's used-up quota starts over; whoever schedules reads the usage to find it. */
    kind: 'reset';
  };

/** A scheduling command as a person types it after the command's name. */
export interface ScheduleCommand {
  /** The time as written, such as `15:00`, `2h` or `reset`. */
  when: string;

  /** What the message does when its time comes while the agent is in a turn. */
  activeTurnBehavior: ActiveTurnBehavior;

  /** The message. */
  text: string;
}

/** One minute. */
const MINUTE_MS = 60 * 1000;

/** One hour. */
const HOUR_MS = 60 * MINUTE_MS;

/** One day. */
const DAY_MS = 24 * HOUR_MS;

/** A time of day: `15:00` or `9:05`. */
const CLOCK_TIME = /^(\d{1,2}):(\d{2})$/;

/** A wait from now: `30m`, `2h` or `1h30m`. */
const RELATIVE_TIME = /^(?:(\d{1,4})h)?(?:(\d{1,6})m)?$/i;

/** The option that makes a message stop a running turn. */
const INTERRUPT_OPTION = '--interrupt';

/** The option that makes a message wait for a running turn, the default. */
const QUEUE_OPTION = '--queue';

/** The offset of the host's time zone from UTC at a time, in minutes, east positive. */
export function hostUtcOffsetMinutes(atMs: number): number {
  return -new Date(atMs).getTimezoneOffset();
}

/**
 * Works out the time a person wrote. A time of day is read in the time zone
 * the offset names, and one that has passed today means tomorrow.
 *
 * @param spec - `15:00`, `30m`, `2h`, `1h30m` or `reset`.
 * @param nowMs - The time now, in milliseconds since the epoch.
 * @param utcOffsetMinutes - The person's offset from UTC, in minutes, east positive.
 * @returns The time, or undefined when the text is none of those or names no wait.
 */
export function parseScheduleTime(spec: string, nowMs: number, utcOffsetMinutes: number): ScheduleTime | undefined {
  const trimmed = spec.trim();
  if (trimmed.toLowerCase() === 'reset') {
    return { kind: 'reset' };
  }

  const clockMatch = CLOCK_TIME.exec(trimmed);
  if (clockMatch !== null) {
    const hours = Number(clockMatch[1]);
    const minutes = Number(clockMatch[2]);
    if (hours > 23 || minutes > 59 || !Number.isFinite(utcOffsetMinutes)) {
      return undefined;
    }

    const offsetMs = utcOffsetMinutes * MINUTE_MS;
    const localNowMs = nowMs + offsetMs;
    const localMidnightMs = localNowMs - (((localNowMs % DAY_MS) + DAY_MS) % DAY_MS);
    const todayMs = localMidnightMs + (hours * HOUR_MS) + (minutes * MINUTE_MS) - offsetMs;

    return { kind: 'at', dueAtMs: (todayMs > nowMs ? todayMs : todayMs + DAY_MS) };
  }

  const relativeMatch = RELATIVE_TIME.exec(trimmed);
  if (relativeMatch === null || (relativeMatch[1] === undefined && relativeMatch[2] === undefined)) {
    return undefined;
  }

  const waitMs = (Number(relativeMatch[1] ?? 0) * HOUR_MS) + (Number(relativeMatch[2] ?? 0) * MINUTE_MS);

  return (waitMs > 0 ? { kind: 'at', dueAtMs: nowMs + waitMs } : undefined);
}

/**
 * Reads a scheduling command: the time, an optional `--interrupt` (or
 * `--queue`), then the message, which keeps its own line breaks.
 *
 * @returns The command, or undefined when the time or the message is missing.
 */
export function parseScheduleCommand(argumentText: string): ScheduleCommand | undefined {
  const timeMatch = /^\s*(\S+)/.exec(argumentText);
  if (timeMatch === null || timeMatch[1] === undefined) {
    return undefined;
  }

  let rest = argumentText.slice(timeMatch[0].length);
  let activeTurnBehavior: ActiveTurnBehavior = 'queue';
  const optionMatch = /^\s+(--\S+)(?=\s|$)/.exec(rest);
  if (optionMatch !== null && (optionMatch[1] === INTERRUPT_OPTION || optionMatch[1] === QUEUE_OPTION)) {
    activeTurnBehavior = (optionMatch[1] === INTERRUPT_OPTION ? 'interrupt' : 'queue');
    rest = rest.slice(optionMatch[0].length);
  }

  const text = rest.trim();

  return (text === '' ? undefined : { when: timeMatch[1], activeTurnBehavior, text });
}

/** Writes an agent's messages as the file's text. */
export function serializeScheduledPosts(agentId: string, posts: readonly ScheduledPostRecord[], nowMs: number): string {
  const file: ScheduledPostFile = {
    agent_id: agentId,
    updated_at: new Date(nowMs).toISOString(),
    posts: [...posts],
  };

  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Returns a value as a non-empty text, or undefined when it is not one. */
function textOf(value: unknown): string | undefined {
  return (typeof value === 'string' && value !== '' ? value : undefined);
}

/** Returns a value as an ISO time, or undefined when it is not one. */
function timeOf(value: unknown): string | undefined {
  const text = textOf(value);

  return (text === undefined || Number.isNaN(Date.parse(text)) ? undefined : text);
}

/** Reads one entry of the file, or undefined when it is not a message that can be sent. */
function recordOf(value: unknown): ScheduledPostRecord | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }

  const fields = value as Record<string, unknown>;
  const id = textOf(fields.id);
  const text = textOf(fields.text);
  const dueAt = timeOf(fields.due_at);
  if (id === undefined || text === undefined || dueAt === undefined) {
    return undefined;
  }

  return {
    id,
    text,
    due_at: dueAt,
    active_turn_behavior: (fields.active_turn_behavior === 'interrupt' ? 'interrupt' : 'queue'),
    created_at: timeOf(fields.created_at) ?? dueAt,
  };
}

/**
 * Reads a file's text as the messages it holds, or undefined when it is not
 * such a file. An entry that cannot be sent is left out on its own, and a
 * missing behavior reads as waiting for the turn.
 */
export function parseScheduledPosts(fileText: string): ScheduledPostRecord[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }

  const posts = (parsed as Record<string, unknown>).posts;
  if (!Array.isArray(posts)) {
    return undefined;
  }

  return posts.map(recordOf).filter((record): record is ScheduledPostRecord => record !== undefined);
}
