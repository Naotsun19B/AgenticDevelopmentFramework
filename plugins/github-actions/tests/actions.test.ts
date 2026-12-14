import assert from 'node:assert/strict';
import { test } from 'node:test';

import { githubActions, overview, repositoryOf } from '../core/actions.ts';
import { describeRun, runDuration, runState } from '../core/runs.ts';

test('history distinguishes live, waiting and cancelled runs from failures', () => {
  for (const conclusion of ['failure', 'timed_out', 'startup_failure']) {
    assert.equal(runState({ status: 'completed', conclusion }), 'failure');
  }

  assert.equal(runState({ status: 'completed', conclusion: 'success' }), 'success');
  assert.equal(runState({ status: 'completed', conclusion: 'cancelled' }), 'cancelled');
  assert.equal(runState({ status: 'completed', conclusion: 'skipped' }), 'neutral');
  assert.equal(runState({ status: 'in_progress', conclusion: null }), 'running');
  assert.equal(runState({ status: 'queued', conclusion: null }), 'waiting');
});

test('history preserves the commit subject and measures the current attempt', async () => {
  const actions = githubActions('owner/project', async () => JSON.stringify({
    workflow_runs: [
      {
        status: 'completed',
        display_title: 'Manual build',
        head_commit: { message: 'fix: display status\r\n\r\nFull description' },
        head_sha: '123456789',
        run_started_at: '2026-12-13T10:00:00Z',
        updated_at: '2026-12-13T10:09:56Z',
      },
      { head_commit: null, display_title: 'Fallback title' },
    ],
  }));
  const [completed, fallback] = await actions.runs(10);

  assert.equal(completed.subject, 'fix: display status');
  assert.equal(completed.head_sha, '123456789');
  assert.equal(fallback.subject, 'Fallback title');
  assert.equal(runDuration(completed), '9m 56s');
  assert.equal(runDuration({ ...completed, status: 'queued' }), '');
  assert.equal(runDuration({ ...completed, status: 'in_progress' }, Date.parse('2026-12-13T11:00:01Z')), '1h 0m 1s');
});

test('only github.com repositories can supply a workflow target', () => {
  assert.equal(repositoryOf('git@github.com:owner/project.git'), 'owner/project');
  assert.equal(repositoryOf('https://github.com/owner/project'), 'owner/project');
  assert.equal(repositoryOf('https://github.com.example.org/owner/project'), undefined);
  assert.throws(() => githubActions('../project'));
});

test('overview reads all pages and prefers a live run over a newer completed run', async () => {
  const actions = githubActions('owner/project', async (_program, parameters) => {
    switch (parameters[1]) {
      case 'repos/owner/project/actions/workflows?per_page=100':
        assert.ok(parameters.includes('--paginate'));
        return JSON.stringify([
          { workflows: [{ id: 10, name: 'CI', path: '.github/workflows/one.yml' }] },
          { workflows: [{ id: 20, name: 'CI', path: '.github/workflows/two.yaml' }] },
        ]);
      case 'repos/owner/project/actions/runs?per_page=30':
        return JSON.stringify({
          workflow_runs: [
            { id: 3, workflow_id: 10, status: 'completed' },
            { id: 2, workflow_id: 20, status: 'in_progress', name: 'CI', run_number: 5 },
          ],
        });
      case 'repos/owner/project/actions/runs/2/jobs?per_page=100':
        return JSON.stringify([{ jobs: [{ status: 'completed' }, { status: 'in_progress' }] }]);
      default:
        throw new Error(parameters.join(' '));
    }
  });
  const snapshot = await overview(actions);

  assert.deepEqual(snapshot.workflows.map((entry) => entry.id), [10, 20]);
  assert.ok(snapshot.current);
  assert.equal(describeRun(snapshot.current, snapshot.jobs), 'CI #5 · in_progress · 1/2 jobs');
});

test('a repository without registered workflows needs no history or job requests', async () => {
  const actions = githubActions('owner/project', async (_program, parameters) => {
    assert.match(parameters[1], /\/workflows\?/);

    return '[{"workflows":[]}]';
  });

  assert.deepEqual(await overview(actions), { workflows: [], current: undefined, jobs: [] });
});

test('dispatch submits one POST and keeps inputs literal on stdin', async () => {
  let calls = 0;
  const actions = githubActions('owner/project', async (program, parameters, input) => {
    calls++;
    assert.equal(program, 'gh');
    assert.deepEqual(parameters, ['api', 'repos/owner/project/actions/workflows/22/dispatches', '--method', 'POST', '--input', '-']);
    assert.deepEqual(JSON.parse(input!), { ref: 'release/v2', inputs: { path: '@file' } });

    return '';
  });

  await actions.dispatch(22, 'release/v2', { path: '@file' });
  assert.equal(calls, 1);
});

test('workflow history and log requests use numeric IDs and bound the returned text', async () => {
  const actions = githubActions('owner/project', async (_program, parameters) => {
    if (parameters[0] === 'api') {
      assert.equal(parameters[1], 'repos/owner/project/actions/workflows/20/runs?per_page=30');

      return '{"workflow_runs":[{"id":123,"status":"completed","conclusion":"failure"}]}';
    }

    assert.deepEqual(parameters, ['run', 'view', '123', '--repo', 'owner/project', '--log']);

    return 'prefix' + 'x'.repeat(32000);
  });
  const entries = await actions.runs(20);

  assert.equal(entries[0].conclusion, 'failure');
  assert.equal(await actions.log(entries[0].id), 'x'.repeat(32000));
});
