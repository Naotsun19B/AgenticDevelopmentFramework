import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/**
 * How a build stands.
 *
 * `interrupted` is a build still recorded as running whose build.py process is
 * gone; `abandoned` is one recorded as running for longer than build.py ever
 * runs; `cancelled` is one stopped on purpose through build.py's stop request.
 */
export type UnrealBuildPhase =
  'waiting' |
  'running' |
  'stalled' |
  'abandoned' |
  'interrupted' |
  'succeeded' |
  'failed' |
  'cancelled';

/** The phases in which the build is still going, so its elapsed time keeps counting. */
export const LIVE_PHASES: readonly UnrealBuildPhase[] = ['waiting', 'running', 'stalled'];

/** How far UnrealBuildTool has got, from the `[done/total]` lines it prints. */
export interface UnrealBuildProgress {
  /** Actions finished so far. */
  done: number;

  /** Actions in this build. */
  total: number;

  /** What UnrealBuildTool is doing now, such as `Compile Module.Foo.cpp`. */
  action: string;
}

/** The build that holds the engine while this one waits for it. */
export interface UnrealEngineHolder {
  /** What the holder said it is doing, such as `MyGameEditor Win64 Development`; '' when unknown. */
  purpose: string;

  /** The holder's own progress, when it recorded any. */
  progress?: UnrealBuildProgress;
}

/** The latest build of one UE project, as one workspace shows it. */
export interface UnrealBuildState {
  /** Stable identifier for the originating command. */
  runId?: string;

  /** Only one workspace renders the badge. */
  showBadge?: boolean;

  /** Label of the execution environment. */
  environment?: string;

  /** Automation tests and direct commands have their own log and stop signal. */
  kind?: 'test' | 'build' | 'native';

  /** Final test counts and timeout information. */
  summary?: string;

  /** Bounded log of a tracked run. */
  lines?: string[];

  /** The workspace that shows it; a project under several workspaces appears once for each. */
  workspaceId: string;

  /** The UE project's root folder on the daemon machine, forward slashes. */
  projectRoot: string;

  /** The project's folder name, for display. */
  projectName: string;

  /** How the build stands. */
  phase: UnrealBuildPhase;

  /** When build.py started, as it wrote it; identifies the build. */
  startedAt: string;

  /** Milliseconds the build has run (or waited, while waiting), or its duration once finished. */
  elapsedMs: number;

  /** The build target, such as `MyGameEditor`; '' when not recorded. */
  target: string;

  /** The platform, such as `Win64`; '' when not recorded. */
  platform: string;

  /** The configuration, such as `Development`; '' when not recorded. */
  configuration: string;

  /** The engine version build.py recorded; '' when not recorded. */
  engine: string;

  /** Progress of a running build, once UnrealBuildTool has printed any for this run. */
  progress?: UnrealBuildProgress;

  /** The build holding the engine, while this one waits for it. */
  engineHolder?: UnrealEngineHolder;

  /** Compiler and linker errors of a finished build. */
  errorCount?: number;

  /** Warnings of a finished build. */
  warningCount?: number;

  /** The first error lines of a failed build. */
  errors: string[];

  /** True when the build compiled but a post-build hook failed. */
  isHookFailure: boolean;

  /**
   * True when other sessions may be waiting on this build: it holds the
   * repository lease, or holds or waits for the engine lease. Ending such a
   * build from outside strands its leases, so it is asked to stop instead.
   */
  isShared: boolean;

  /** True when this build's build.py reads a stop request (it recorded where). */
  acceptsStopRequest: boolean;
}

/** One UE project of a workspace: a folder that holds a .uproject. */
export interface UnrealProject {
  /** Command selected for cancellation. */
  taskKey?: string;

  /** Worktree name for the menu. */
  tree?: string;

  /** The workspace owns this checkout. */
  isCurrent?: boolean;

  /** Root used to group projects in one worktree. */
  treeRoot?: string;

  /** The workspace the project belongs to; a project under several workspaces appears once for each. */
  workspaceId: string;

  /** The project's root folder on the daemon machine, forward slashes. */
  projectRoot: string;

  /** The project's folder name, for display. */
  projectName: string;
}

/** Every build and project the daemon currently shows, as one list. */
export interface UnrealBuildSnapshot {
  /** The builds, at most one per project and workspace. */
  builds: UnrealBuildState[];

  /** The UE projects of every workspace, whether or not they have a build to show. */
  projects: UnrealProject[];
}

/** The tasks the header menu starts in a Paseo terminal. */
export const UNREAL_TASK_ACTIONS = ['build', 'build-and-launch', 'launch', 'test', 'clean'] as const;

/** One task the header menu starts. */
export type UnrealTaskAction = typeof UNREAL_TASK_ACTIONS[number];

/** How a stop request ended. */
export type UnrealStopOutcome =
  // No build of that start time is running any more.
  'not-running' |
  // build.py was asked to stop and release its leases; it ends within seconds.
  'requested' |
  // The build's process tree was ended and the build recorded as cancelled.
  'ended' |
  // The build is shared but its build.py reads no stop request; only a force stop is left.
  'needs-force';

/**
 * Streams the UE builds of the daemon's workspaces: the current list when the
 * client subscribes, then the whole list again whenever a build moves.
 */
export const unrealBuildWatch = defineSubscription({
  name: 'unreal-tasks.watch',
  input: z.object({}),
  event: z.custom<UnrealBuildSnapshot>((value) => typeof value === 'object' && value !== null),
});

/** Reads the end of a watched project's build log. */
export const unrealBuildLogTail = defineRpc({
  name: 'unreal-tasks.log-tail',
  input: z.object({
    // Older clients omit the run timestamp.
    startedAt: z.string().optional(),
    // The project root, as a build state named it.
    projectRoot: z.string(),
  }),
  output: z.object({
    // The last lines of last-build.log, oldest first; empty when there is no log.
    lines: z.array(z.string()),
  }),
});

/** Starts a task of a watched project in a new Paseo terminal of the workspace. */
export const unrealTaskRun = defineRpc({
  name: 'unreal-tasks.run',
  input: z.object({
    // The workspace whose terminal runs the task.
    workspaceId: z.string(),

    // The project root, as a project entry named it.
    projectRoot: z.string(),

    // The task to start.
    action: z.enum(UNREAL_TASK_ACTIONS),

    // The automation test name pattern; required by 'test'.
    testPattern: z.string().optional(),
  }),
  output: z.object({
    // The terminal that runs the task, for the client to bring to the front.
    terminalId: z.string(),
  }),
});

/** Stops the running build of a watched project. */
export const unrealBuildStop = defineRpc({
  name: 'unreal-tasks.stop',
  input: z.object({
    // The project root, as a build state named it.
    projectRoot: z.string(),

    // The start time of the build the user chose to stop, so a newer build is never stopped by mistake.
    startedAt: z.string(),

    // True to end the process tree even when the build is shared.
    isForced: z.boolean(),
    runId: z.string().optional(),
  }),
  output: z.object({
    // What happened.
    outcome: z.enum(['not-running', 'requested', 'ended', 'needs-force']),
  }),
});

/** Reads the test name pattern a project's test form starts with. */
export const unrealTestPattern = defineRpc({
  name: 'unreal-tasks.test-pattern',
  input: z.object({
    // The project root, as a project entry named it.
    projectRoot: z.string(),
  }),
  output: z.object({
    // The pattern last run for the project, else the one its VS Code tasks offer, else ''.
    pattern: z.string(),
  }),
});
