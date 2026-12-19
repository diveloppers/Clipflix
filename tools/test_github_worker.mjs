// GitHub worker dispatch: backend selection, request shape, error handling,
// config upload/signing, run lookup and cancel. No network: fetch is faked.
import assert from 'node:assert/strict';
import {
  cancelWorkflowRun, dispatchGithubWorker, findWorkflowRun, getWorkflowRun,
  getWorkflowRunJobs, isGithubWorkerMode, putWorkerConfig, workerBackend,
} from '../lib/githubWorker.mjs';

process.env.GITHUB_WORKER_TOKEN = 'test-token';
process.env.GITHUB_WORKER_REPO = 'owner/repo';
delete process.env.WORKER_BACKEND;
delete process.env.WORKER_MODE;
assert.equal(workerBackend(), 'github', 'github is the default backend');
assert.equal(isGithubWorkerMode(), true);
process.env.WORKER_BACKEND = 'vercel';
assert.equal(workerBackend(), 'vercel');
assert.equal(isGithubWorkerMode(), false);
process.env.WORKER_BACKEND = 'github';
assert.equal(workerBackend(), 'github');
// Legacy WORKER_MODE is ignored; WORKER_BACKEND is the only switch.
process.env.WORKER_MODE = 'vercel';
delete process.env.WORKER_BACKEND;
assert.equal(workerBackend(), 'github', 'legacy WORKER_MODE must be ignored');
delete process.env.WORKER_MODE;

let seen = null;
const okFetch = async (url, init) => {
  seen = { url, init };
  return { status: 204, text: async () => '' };
};
const out = await dispatchGithubWorker(
  { mode: 'pipeline', configUrl: 'https://example.test/job.json?sig=1', projectId: 'p1', jobId: '' },
  { fetchImpl: okFetch },
);
assert.deepEqual(out, { ok: true, repo: 'owner/repo', workflow: 'worker.yml', ref: 'main' });
assert.equal(seen.url, 'https://api.github.com/repos/owner/repo/actions/workflows/worker.yml/dispatches');
assert.equal(seen.init.method, 'POST');
assert.equal(seen.init.headers.Authorization, 'Bearer test-token');
const body = JSON.parse(seen.init.body);
assert.equal(body.ref, 'main');
assert.deepEqual(body.inputs, { mode: 'pipeline', configUrl: 'https://example.test/job.json?sig=1', projectId: 'p1', jobId: '' });

const failFetch = async () => ({ status: 404, text: async () => 'Not Found' });
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: failFetch }), /worker\.yml not found on main/);

const badTokenFetch = async () => ({ status: 401, text: async () => 'Bad credentials' });
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: badTokenFetch }), /GitHub token invalid or missing Actions permission/);

const forbiddenFetch = async () => ({ status: 403, text: async () => 'Forbidden' });
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: forbiddenFetch }), /GitHub token invalid or missing Actions permission/);

// Run lookup matches the run-name (display_title) that contains the job id.
const runs = [
  { id: 10, display_title: 'worker pipeline other-job', html_url: 'https://github.com/owner/repo/actions/runs/10' },
  { id: 11, display_title: 'worker pipeline job-abc', html_url: 'https://github.com/owner/repo/actions/runs/11' },
];
let listCalls = 0;
const runFetch = async (url) => {
  assert.equal(url, 'https://api.github.com/repos/owner/repo/actions/workflows/worker.yml/runs?event=workflow_dispatch&per_page=30');
  listCalls += 1;
  return { ok: true, status: 200, text: async () => JSON.stringify({ workflow_runs: runs }) };
};
const found = await findWorkflowRun('job-abc', { fetchImpl: runFetch, attempts: 1 });
assert.equal(String(found.id), '11');
assert.equal(listCalls, 1);

// A run that appears only on a later attempt is found after a retry.
let tries = 0;
const lateFetch = async () => {
  tries += 1;
  const list = tries < 2 ? [] : [{ id: 12, display_title: 'worker pipeline late-job' }];
  return { ok: true, status: 200, text: async () => JSON.stringify({ workflow_runs: list }) };
};
const late = await findWorkflowRun('late-job', { fetchImpl: lateFetch, attempts: 3, delayMs: 0, sleepFn: async () => {} });
assert.equal(String(late.id), '12');
assert.equal(tries, 2);

const statusFetch = async (url) => {
  if (url.endsWith('/actions/runs/11')) return { ok: true, status: 200, text: async () => JSON.stringify({ id: 11, status: 'in_progress' }) };
  if (url.includes('/actions/runs/11/jobs')) return { ok: true, status: 200, text: async () => JSON.stringify({ jobs: [{ id: 1, name: 'pipeline', steps: [] }] }) };
  if (url.endsWith('/actions/runs/11/cancel')) return { ok: true, status: 202, text: async () => '' };
  throw new Error('unexpected url ' + url);
};
assert.equal((await getWorkflowRun(11, { fetchImpl: statusFetch })).status, 'in_progress');
assert.equal((await getWorkflowRunJobs(11, { fetchImpl: statusFetch })).length, 1);
assert.deepEqual(await cancelWorkflowRun(11, { fetchImpl: statusFetch }), { ok: true, alreadyFinished: false });

const cancelDone = async () => ({ ok: false, status: 409, text: async () => 'already finished' });
assert.deepEqual(await cancelWorkflowRun(11, { fetchImpl: cancelDone }), { ok: true, alreadyFinished: true });

delete process.env.GITHUB_WORKER_TOKEN;
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: okFetch }), /GITHUB_WORKER_TOKEN/);
await assert.rejects(() => findWorkflowRun('x', { fetchImpl: runFetch }), /GITHUB_WORKER_TOKEN/);
process.env.GITHUB_WORKER_TOKEN = 'test-token';

const uploads = [];
const fakeSb = {
  storage: {
    from(bucket) {
      return {
        upload: async (path, blob, opts) => { uploads.push({ bucket, path, type: blob.type, opts }); return { error: null }; },
        createSignedUrl: async (path, ttl) => { uploads.push({ signed: path, ttl }); return { data: { signedUrl: 'https://storage.test/' + path }, error: null }; },
      };
    },
  },
};
const url = await putWorkerConfig(fakeSb, 'u1/p1/worker/job.json', { a: 1 });
assert.equal(url, 'https://storage.test/u1/p1/worker/job.json');
assert.equal(uploads[0].bucket, 'sources');
assert.equal(uploads[0].type, 'application/json');
assert.equal(uploads[0].opts.contentType, 'application/json');
assert.equal(uploads[1].ttl, 6 * 60 * 60);

const badSb = { storage: { from: () => ({ upload: async () => ({ error: { message: 'denied' } }) }) } };
await assert.rejects(() => putWorkerConfig(badSb, 'p', {}), /Could not upload worker config: denied/);

console.log('github worker test passed');
