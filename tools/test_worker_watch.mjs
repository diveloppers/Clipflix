// Watcher decisions: queued too long, failed step, stale heartbeat, success.
import assert from 'node:assert/strict';
import { evaluateWorkerState, summarizeFailure } from '../lib/workerWatch.mjs';

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();
const job = (over = {}) => ({id: 'j1', status: 'running', stage: 'Queued on GitHub worker', updated_at: iso(10 * 1000), timings: {}, ...over});

// Queued longer than 90 seconds: explain the runner wait, do not fail yet.
let out = evaluateWorkerState({
  job: job(),
  run: {status: 'queued', conclusion: null, created_at: iso(120 * 1000), html_url: 'https://github.com/o/r/actions/runs/1'},
  now,
});
assert.equal(out.action, 'runner_wait');
assert.match(out.stage, /Waiting for a GitHub runner/);
assert.equal(out.timings.githubRunnerWaitMs, 120000);

// Queued over 3 minutes with no worker heartbeat: fail with a clear reason.
out = evaluateWorkerState({
  job: job(),
  run: {status: 'queued', conclusion: null, created_at: iso(200 * 1000), html_url: 'https://github.com/o/r/actions/runs/1'},
  now,
});
assert.equal(out.action, 'fail');
assert.match(out.error, /GitHub worker did not start/);
assert.match(out.error, /actions\/runs\/1/);

// A worker heartbeat means the queue wait is over even if GitHub still says queued.
out = evaluateWorkerState({
  job: job({timings: {workerStartedAt: now - 20 * 1000}}),
  run: {status: 'queued', created_at: iso(10 * 60 * 1000)},
  now,
});
assert.notEqual(out.action, 'fail');

// Failed step: name the job and step and include a short log tail.
const jobs = [{name: 'pipeline', conclusion: 'failure', steps: [
  {name: 'Worker started', conclusion: 'success'},
  {name: 'Run pipeline', conclusion: 'failure'},
]}];
const logTail = '2026-01-01T00:00:00Z ModuleNotFoundError: No module named imageio_ffmpeg\n2026-01-01T00:00:01Z ##[error]Process completed with exit code 1.';
out = evaluateWorkerState({
  job: job({stage: 'Rendering'}),
  run: {status: 'completed', conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/2'},
  jobs, logTail, now,
});
assert.equal(out.action, 'fail');
assert.match(out.error, /job "pipeline"/);
assert.match(out.error, /step "Run pipeline"/);
assert.match(out.error, /ModuleNotFoundError/);
assert.match(summarizeFailure(jobs, logTail), /imageio_ffmpeg/);

// Cancelled run.
out = evaluateWorkerState({job: job(), run: {status: 'completed', conclusion: 'cancelled'}, now});
assert.equal(out.action, 'fail');
assert.match(out.error, /cancelled/i);

// In progress but no heartbeat for 3+ minutes: mark stale, do not fail.
out = evaluateWorkerState({
  job: job({stage: 'Rendering', updated_at: iso(4 * 60 * 1000)}),
  run: {status: 'in_progress', html_url: 'https://github.com/o/r/actions/runs/3'},
  now,
});
assert.equal(out.action, 'stale');
assert.match(out.stage, /No heartbeat/);

// Healthy in-progress run.
out = evaluateWorkerState({job: job({updated_at: iso(20 * 1000)}), run: {status: 'in_progress'}, now});
assert.equal(out.action, 'in_progress');

// Success: the worker itself writes the final job state.
out = evaluateWorkerState({job: job(), run: {status: 'completed', conclusion: 'success'}, now});
assert.equal(out.action, 'done');

// No run at all after the grace period.
out = evaluateWorkerState({job: job({updated_at: iso(4 * 60 * 1000)}), run: null, now});
assert.equal(out.action, 'fail');
assert.match(out.error, /did not start/);

console.log('worker watch test passed');
