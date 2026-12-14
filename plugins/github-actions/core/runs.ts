/** A registered workflow. */
export interface Workflow {
  /** Stable workflow ID. */
  id: number;

  /** Display name on the default branch. */
  name: string;

  /** Repository relative path. */
  path: string;
}

/** State shared by runs, jobs and steps. */
export interface Progress {
  /** Display name. */
  name: string;

  /** Lifecycle state. */
  status: string;

  /** Result when finished. */
  conclusion: string | null;
}

/** History entry using GitHub's REST field names. */
export interface Run extends Progress {
  /** Run ID for job and log requests. */
  id: number;

  /** Workflow owning this run. */
  workflow_id: number;

  /** Sequence within the workflow. */
  run_number: number;

  /** Source branch or tag. */
  head_branch: string | null;

  /** ISO submission time. */
  created_at: string;

  /** First line of the head commit message, falling back to the run title. */
  subject: string;

  /** Full revision that triggered the run. */
  head_sha: string;

  /** Start time of the current attempt. */
  run_started_at: string | null;

  /** Last update, used as an approximation of completion time. */
  updated_at: string;
}

/** Group GitHub's lifecycle and result values for history displays. */
export function runState(run: Pick<Progress, 'status' | 'conclusion'>):
  'success' | 'failure' | 'running' | 'waiting' | 'cancelled' | 'neutral' {
  if (run.status !== 'completed') {
    return (run.status === 'in_progress' ? 'running' : 'waiting');
  }

  switch (run.conclusion) {
    case 'success':
    case 'cancelled':
      return run.conclusion;
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
    case 'action_required':
      return 'failure';
    default:
      return 'neutral';
  }
}

/** Format elapsed time for the current attempt, omitting queued runs and missing times. */
export function runDuration(run: Readonly<Run>, now = Date.now()): string {
  if (!run.run_started_at || runState(run) === 'waiting') {
    return '';
  }

  const end = (run.status === 'completed' ? Date.parse(run.updated_at) : now);
  const seconds = Math.floor((end - Date.parse(run.run_started_at)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '';
  }

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;

  return [(hours ? `${hours}h` : ''), (hours || minutes ? `${minutes}m` : ''), `${seconds % 60}s`].filter(Boolean).join(' ');
}

/** One job and its steps. */
export interface Job extends Progress {
  /** Ordered steps if available. */
  steps?: Progress[];
}

/** Keep live runs visible even when a newer run has finished. */
export function featuredRun(runs: readonly Run[]): Run | undefined {
  return runs.find((run) => run.status !== 'completed') ?? runs[0];
}

/** Report actual job counts without estimating elapsed time. */
export function describeRun(run: Readonly<Run>, jobs: readonly Job[]): string {
  const completed = jobs.filter((job) => job.status === 'completed').length;
  const count = (jobs.length && run.status !== 'completed' ? ` · ${completed}/${jobs.length} jobs` : '');

  return `${run.name} #${run.run_number} · ${run.conclusion || run.status}${count}`;
}
