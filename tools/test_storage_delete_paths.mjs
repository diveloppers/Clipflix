// Storage delete hardening: paths are normalised, batches never exceed 50 and
// an already-missing object counts as deleted.
import assert from 'node:assert/strict';
import { removeWithRetry, normalizeStoragePath } from '../lib/storageDelete.js';

assert.equal(normalizeStoragePath('/u/p/a.mp4'), 'u/p/a.mp4');
assert.equal(normalizeStoragePath('clips/u/p/a.mp4', 'clips'), 'u/p/a.mp4');
assert.equal(normalizeStoragePath('https://example.supabase.co/storage/v1/object/public/clips/u/p/a.mp4'), 'u/p/a.mp4');
assert.equal(normalizeStoragePath(''), '');
assert.equal(normalizeStoragePath('   '), '');
assert.equal(normalizeStoragePath('https://blob.vercel-storage.com/x'), '');
assert.equal(normalizeStoragePath('u/p/../a.mp4'), '');
assert.equal(normalizeStoragePath('u/p/a.mp4?token=1'), '');

const batches = [];
let notFoundOnce = true;
const sb = {
  storage: {
    from(bucket) {
      assert.equal(bucket, 'clips');
      return {
        async remove(paths) {
          batches.push([...paths]);
          if (notFoundOnce && paths.includes('u/p/missing.mp4')) {
            notFoundOnce = false;
            return { data: null, error: { message: 'Object not found' } };
          }
          return { data: paths.map((p) => ({ name: p })), error: null };
        },
      };
    },
  },
};

const paths = [];
for (let i = 0; i < 120; i++) paths.push(`/u/p/file_${i}.mp4`);
paths.push('', '   ', 'https://blob.vercel-storage.com/nope', 'u/p/missing.mp4');
const result = await removeWithRetry(sb, 'clips', paths, { retries: 1, retryDelayMs: 1 });
assert.equal(result.failed.length, 0, 'missing object must count as success');
assert.ok(batches.every((b) => b.length <= 50), 'batches must be at most 50');
assert.equal(batches.reduce((n, b) => n + b.length, 0), 121);
assert.ok(!batches.flat().some((p) => p.startsWith('/') || p.includes('http') || !p), 'no malformed path may be sent');
console.log('storage delete paths test passed');
