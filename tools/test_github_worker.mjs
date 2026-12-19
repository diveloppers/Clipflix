// GitHub worker dispatch: mode detection, request shape, error handling and
// config upload/signing. No network: fetch and the Supabase client are faked.
import assert from 'node:assert';
import { dispatchGithubWorker, isGithubWorkerMode, putWorkerConfig } from '../lib/githubWorker.mjs';

process.env.GITHUB_WORKER_TOKEN = 'test-token';
process.env.GITHUB_WORKER_REPO = 'owner/repo';
delete process.env.WORKER_MODE;
assert.equal(isGithubWorkerMode(), false, 'sandbox mode by default');
process.env.WORKER_MODE = 'GitHub';
assert.equal(isGithubWorkerMode(), true, 'WORKER_MODE=github enables the worker');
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
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: failFetch }), /HTTP 404/);

delete process.env.GITHUB_WORKER_TOKEN;
await assert.rejects(() => dispatchGithubWorker({ mode: 'pipeline' }, { fetchImpl: okFetch }), /GITHUB_WORKER_TOKEN/);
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
