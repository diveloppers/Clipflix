// Source uploads run 3 parts in parallel and report speed, time left and slow.
import assert from 'node:assert/strict';
import { uploadSourceParts, SOURCE_PART_BYTES } from '../lib/storage.js';

let active = 0;
let maxActive = 0;
const uploaded = [];
const sb = {
  async rpc() { return { data: [{ bucket_id: 'sources', bytes: 0, files: 0 }], error: null }; },
  storage: {
    from(bucket) {
      assert.equal(bucket, 'sources');
      return {
        async list() { return { data: [], error: null }; },
        async upload(path, blob) {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 8));
          uploaded.push({ path, size: blob.size });
          active -= 1;
          return { error: null };
        },
      };
    },
  },
};

const size = SOURCE_PART_BYTES * 3 + 123;
const file = { size, slice: (start, end) => ({ size: end - start, start, end }) };
let last = null;
const res = await uploadSourceParts({
  client: sb,
  session: { user: { id: 'user-parallel-test' } },
  projectId: 'proj',
  file,
  onProgress: (p) => { last = p; },
});

assert.equal(res.parts.length, 4);
assert.deepEqual(res.parts.map((p) => p.path.split('/').pop()), ['part-0001', 'part-0002', 'part-0003', 'part-0004']);
assert.equal(uploaded.length, 4);
assert.equal(maxActive, 3, 'exactly 3 uploads should run at the same time');
assert.equal(last.percent, 100);
assert.ok(last.speedBps >= 0);
assert.ok(last.etaSeconds === 0 || last.etaSeconds >= 0);
console.log('source upload parallel test passed (max concurrent = ' + maxActive + ')');
