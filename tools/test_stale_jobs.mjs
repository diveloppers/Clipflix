// The one-running-job guard only counts a heartbeat in the last 5 minutes, or
// a queued GitHub job younger than 3 minutes. Stale rows never block.
import assert from 'node:assert/strict';
import {
  HEARTBEAT_STALE_MS, QUEUED_GRACE_MS, STALE_JOB_MS,
  isFreshJob, isJobBlocking, queuedWithoutStart, jobHeartbeatMs,
} from '../lib/jobs.mjs';

const now = Date.now();
const at = (msAgo, over = {}) => ({status: 'running', updated_at: new Date(now - msAgo).toISOString(), ...over});
const queued = (msAgo, over = {}) => at(msAgo, {stage: 'Queued on GitHub worker', ...over});

assert.equal(STALE_JOB_MS, 5 * 60 * 1000);
assert.equal(QUEUED_GRACE_MS, 3 * 60 * 1000);
assert.equal(HEARTBEAT_STALE_MS, 3 * 60 * 1000);

assert.equal(isFreshJob(at(60 * 1000), now), true, 'a recent heartbeat is fresh');
assert.equal(isFreshJob(at(6 * 60 * 1000), now), false, 'no heartbeat for 6 min is stale');
assert.equal(isFreshJob({}, now), false, 'missing updated_at is stale');

// Guard rules.
assert.equal(isJobBlocking(at(4 * 60 * 1000), now), true, 'running with a 4 min heartbeat blocks');
assert.equal(isJobBlocking(at(6 * 60 * 1000), now), false, 'running with a 6 min old heartbeat does not block');
assert.equal(isJobBlocking(queued(2 * 60 * 1000), now), true, 'queued for 2 min blocks');
assert.equal(isJobBlocking(queued(4 * 60 * 1000), now), false, 'queued for 4 min with no heartbeat does not block');
assert.equal(isJobBlocking(queued(10 * 60 * 1000, {timings: {workerStartedAt: now - 60 * 1000}}), now), true, 'a fresh worker heartbeat keeps a queued job blocking');
assert.equal(isJobBlocking(at(60 * 1000, {status: 'failed'}), now), false, 'failed never blocks');
assert.equal(isJobBlocking(at(60 * 1000, {status: 'done'}), now), false, 'done never blocks');

// A queued job without a worker start after 3 minutes is timed out.
assert.equal(queuedWithoutStart(queued(4 * 60 * 1000), now), true);
assert.equal(queuedWithoutStart(queued(2 * 60 * 1000), now), false, 'still inside the grace period');
assert.equal(queuedWithoutStart(queued(4 * 60 * 1000, {timings: {workerStartedAt: now - 30 * 1000}}), now), false, 'worker did start');
assert.equal(jobHeartbeatMs(queued(10 * 60 * 1000, {timings: {workerStartedAt: now - 1000}})), now - 1000);

console.log('stale jobs test passed');
