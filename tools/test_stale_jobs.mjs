// Running jobs are fresh only while they heartbeat. Stale rows must not block
// new starts or deletion.
import assert from 'node:assert';
import { GITHUB_STALE_JOB_MS, STALE_JOB_MS, isFreshJob, staleJobMs } from '../lib/jobs.mjs';

const now = Date.now();
const at = (msAgo) => ({ updated_at: new Date(now - msAgo).toISOString() });

delete process.env.WORKER_MODE;
assert.equal(staleJobMs(), STALE_JOB_MS);
assert.equal(isFreshJob(at(60 * 1000), now), true, 'a recent heartbeat is fresh');
assert.equal(isFreshJob(at(6 * 60 * 1000), now), false, 'no heartbeat for 6 min is stale');
assert.equal(isFreshJob({}, now), false, 'missing updated_at is stale');

process.env.WORKER_MODE = 'github';
assert.equal(staleJobMs(), GITHUB_STALE_JOB_MS);
assert.equal(isFreshJob(at(10 * 60 * 1000), now), true, 'queued GitHub runs stay fresh longer');
assert.equal(isFreshJob(at(31 * 60 * 1000), now), false, 'over 30 min is stale in GitHub mode');
delete process.env.WORKER_MODE;

console.log('stale jobs test passed');
