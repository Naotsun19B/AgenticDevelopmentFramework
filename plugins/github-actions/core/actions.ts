import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { featuredRun, type Job, type Run, type Workflow } from './runs';

function execute(program: string, argumentsList: readonly string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, argumentsList, {
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com' },
    }, (error, output, diagnostics) => {
      if (error) {
        reject(new Error(diagnostics.trim() || error.message));
      } else {
        resolve(output);
      }
    });

    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

/** Accept only github.com origins, never forwarding credentials from the URL. */
export function repositoryOf(origin: string): string | undefined {
  const match = /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

  return match.exec(origin.trim())?.[1];
}

/** Skip unrelated workspaces before running any external command. */
export async function detectRepository(directory: string): Promise<string | undefined> {
  const files = await readdir(join(directory, '.github', 'workflows'), { withFileTypes: true }).catch(() => []);
  if (!files.some((file) => file.isFile() && /\.ya?ml$/i.test(file.name))) {
    return undefined;
  }

  const origin = await execute('git', ['-C', directory, 'remote', 'get-url', 'origin']).catch(() => '');

  return repositoryOf(origin);
}

/** Repository operations available to any display host. */
export interface Actions {
  workflows(): Promise<Workflow[]>;
  runs(workflowId?: number): Promise<Run[]>;
  jobs(runId: number): Promise<Job[]>;
  dispatch(workflowId: number, reference: string, inputs: Readonly<Record<string, string>>): Promise<void>;
  log(runId: number): Promise<string>;
}

/** Access one repository through the daemon user's authenticated GitHub CLI. */
export function githubActions(repository: string, invoke = execute): Actions {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || repository.split('/').some((part) => /^\.+$/.test(part))) {
    throw new Error('Invalid GitHub repository');
  }

  const base = `repos/${repository}/actions`;
  const pages = async <TItem>(path: string, key: string): Promise<TItem[]> => {
    const output = await invoke('gh', ['api', `${base}/${path}?per_page=100`, '--paginate', '--slurp']);
    const responses: Record<string, TItem[]>[] = JSON.parse(output);

    return responses.flatMap((page) => page[key]);
  };

  return {
    async workflows(): Promise<Workflow[]> {
      const entries = await pages<Workflow>('workflows', 'workflows');

      return entries.filter((entry) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(entry.path))
        .map(({ id, name, path }) => ({ id, name, path }));
    },

    async runs(workflowId?: number): Promise<Run[]> {
      const path = (workflowId ? `workflows/${workflowId}/runs` : 'runs');
      const output = await invoke('gh', ['api', `${base}/${path}?per_page=30`]);
      const entries: (Omit<Run, 'subject'> & {
        // A custom run name may differ from the commit subject.
        display_title: string;

        // GitHub may omit the commit when the revision is unavailable.
        head_commit?: { message: string } | null;
      })[] = JSON.parse(output).workflow_runs;

      return entries.map((entry) => ({
        id: entry.id,
        name: entry.name,
        status: entry.status,
        conclusion: entry.conclusion,
        workflow_id: entry.workflow_id,
        run_number: entry.run_number,
        head_branch: entry.head_branch,
        head_sha: entry.head_sha,
        created_at: entry.created_at,
        run_started_at: entry.run_started_at,
        updated_at: entry.updated_at,
        subject: entry.head_commit?.message?.split(/\r?\n/, 1)[0].trim() || entry.display_title || entry.name,
      }));
    },

    async jobs(runId: number): Promise<Job[]> {
      const entries = await pages<Job>(`runs/${runId}/jobs`, 'jobs');

      return entries.map(({ name, status, conclusion, steps }) => ({ name, status, conclusion, steps }));
    },

    async dispatch(workflowId: number, reference: string, inputs: Readonly<Record<string, string>>): Promise<void> {
      // Standard input keeps field values out of process listings and avoids @file expansion.
      await invoke(
        'gh',
        ['api', `${base}/workflows/${workflowId}/dispatches`, '--method', 'POST', '--input', '-'],
        JSON.stringify({ ref: reference, inputs }),
      );
    },

    async log(runId: number): Promise<string> {
      const output = await invoke('gh', ['run', 'view', String(runId), '--repo', repository, '--log']);

      return output.slice(-32000);
    },
  };
}

/** Fetch job counts only for the live run that will be displayed. */
export async function overview(actions: Actions): Promise<{
  workflows: Workflow[];
  current?: Run;
  jobs: Job[];
}> {
  const workflows = await actions.workflows();
  const runs = (workflows.length ? await actions.runs() : []);
  const current = featuredRun(runs.filter((run) => workflows.some((entry) => entry.id === run.workflow_id)));
  const jobs = (current && current.status !== 'completed' ? await actions.jobs(current.id) : []);

  return { workflows, current, jobs };
}
