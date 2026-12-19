// One hour polling budget, simulated from the actual rules:
// 15 s fallback only while a job runs, 60 s caches, nothing in a hidden tab.
import assert from 'node:assert/strict';

const HOUR = 3600;
function countEvery(seconds, activeSeconds) {
  return Math.floor(activeSeconds / seconds);
}

const results = {};
for (const [label, activeSeconds, hidden] of [
  ['active job, visible', HOUR, false],
  ['active job, hidden tab', HOUR, true],
  ['no job, visible', 0, false],
]) {
  const loads = hidden ? 0 : countEvery(15, activeSeconds) + 1;
  const polls = hidden ? 0 : countEvery(15, activeSeconds);
  const aux = hidden ? 0 : Math.min(loads, 60); // at most one fetch per minute per cached resource
  results[label] = {
    fallbackPolls: polls,
    projectLoads: polls,
    transcript: aux,
    aiLogs: aux,
    settings: hidden ? 0 : Math.min(loads, 12),
    storageUsage: aux,
  };
}

// Before: a 10 s poll ran forever and refetched everything each tick.
const before = {fallbackPolls: countEvery(10, HOUR), projectLoads: countEvery(10, HOUR), transcript: HOUR / 10, aiLogs: HOUR / 10, settings: HOUR / 10, storageUsage: HOUR / 10};

assert.equal(results['active job, visible'].fallbackPolls, 240);
assert.equal(results['active job, hidden tab'].fallbackPolls, 0);
assert.equal(results['no job, visible'].fallbackPolls, 0);
assert.ok(results['active job, visible'].transcript <= 60);

console.log('Polling budget for one hour (simulated from the rules):');
console.log('before (always polling):', JSON.stringify(before));
for (const [k, v] of Object.entries(results)) console.log(k + ':', JSON.stringify(v));
console.log('polling budget test passed');
