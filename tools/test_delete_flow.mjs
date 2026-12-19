#!/usr/bin/env node
// Tests for the shared verified Storage API deletion flow.
import assert from 'node:assert/strict';
import {
  deleteProjectByFiles,
  listFolderRecursive,
  removeWithRetry,
  REMOVE_BATCH_SIZE,
} from '../lib/storageDelete.js';

function makeMockSupabase(initial = { clips: {}, sources: {} }) {
  const buckets = {};
  for (const b of ['clips', 'sources']) {
    buckets[b] = new Map(Object.entries(initial[b] || {}).map(([k, v]) => [k, Number(v)]));
  }
  const calls = { list: [], remove: [], dbDeletes: 0 };
  const state = { transientFailures: new Map(), persistentFail: new Set(), stickyPaths: new Set(), dbError: null };

  const client = {
    buckets,
    calls,
    state,
    storage: {
      from(bucket) {
        if (!buckets[bucket]) throw new Error('unknown bucket ' + bucket);
        return {
          async list(prefix, opts = {}) {
            const p = String(prefix || '').replace(/^\/+|\/+$/g, '');
            calls.list.push({ bucket, prefix: p, opts });
            const limit = Number(opts.limit || 1000);
            const offset = Number(opts.offset || 0);
            const entries = new Map();
            for (const [key, size] of buckets[bucket].entries()) {
              let rel;
              if (p) {
                if (!key.startsWith(p + '/')) continue;
                rel = key.slice(p.length + 1);
              } else {
                rel = key;
              }
              if (!rel) continue;
              const slash = rel.indexOf('/');
              const name = slash >= 0 ? rel.slice(0, slash) : rel;
              if (slash >= 0) {
                if (!entries.has(name)) entries.set(name, { name, id: null, metadata: null });
              } else if (!entries.has(name) || entries.get(name).id == null) {
                entries.set(name, { name, id: 'id-' + name, metadata: { size } });
              }
            }
            const rows = [...entries.values()].slice(offset, offset + limit);
            return { data: rows, error: null };
          },
          async remove(paths) {
            const batch = [...paths];
            calls.remove.push({ bucket, paths: batch });
            const hasPersistent = batch.some((p) => state.persistentFail.has(p));
            const transientPath = batch.find((p) => (state.transientFailures.get(p) || 0) > 0);
            if (transientPath) {
              state.transientFailures.set(transientPath, state.transientFailures.get(transientPath) - 1);
              return { data: null, error: { message: 'transient storage failure' } };
            }
            if (hasPersistent) {
              // Remove the good files in the batch but report the batch error.
              for (const p of batch) {
                if (!state.persistentFail.has(p) && !state.stickyPaths.has(p)) buckets[bucket].delete(p);
              }
              return { data: null, error: { message: 'persistent storage failure' } };
            }
            for (const p of batch) {
              if (!state.stickyPaths.has(p)) buckets[bucket].delete(p);
            }
            return { data: batch.map((name) => ({ name })), error: null };
          },
        };
      },
    },
    from(table) {
      assert.equal(table, 'projects');
      const builder = {
        _filters: [],
        delete() { return this; },
        eq(col, val) { this._filters.push([col, val]); return this; },
        then(resolve) {
          calls.dbDeletes += 1;
          resolve({ error: state.dbError });
        },
      };
      return builder;
    },
  };
  return { client, buckets, calls, state };
}

function seedProject(client, uid, pid, count, sizePerFile = 1000) {
  const clips = client.buckets.clips;
  const sources = client.buckets.sources;
  const root = `${uid}/${pid}`;
  for (let i = 0; i < count; i++) {
    const dir = i % 3 === 0 ? 'renders' : (i % 3 === 1 ? 'story_scenes' : 'dub_es');
    clips.set(`${root}/${dir}/file_${i}.mp4`, sizePerFile);
  }
  clips.set(`${root}/thumb_1.jpg`, 500);
  sources.set(`${root}/part-0001`, 2000);
  sources.set(`${root}/nested/part-0002`, 3000);
}

async function main() {
  // 1. Recursive listing across nested folders and pagination.
  {
    const { client } = makeMockSupabase();
    client.buckets.clips.set('u1/p1/a/one.mp4', 10);
    client.buckets.clips.set('u1/p1/a/b/two.mp4', 20);
    client.buckets.clips.set('u1/p1/three.mp4', 30);
    client.buckets.clips.set('u1/other/x.mp4', 40);
    const files = await listFolderRecursive(client, 'clips', 'u1/p1');
    assert.deepEqual(files.map((f) => f.path).sort(), ['u1/p1/a/b/two.mp4', 'u1/p1/a/one.mp4', 'u1/p1/three.mp4']);
    assert.equal(files.reduce((n, f) => n + f.size, 0), 60);
    console.log('PASS recursive listing finds nested files without touching other folders');
  }

  // 2. Full project deletion: batched Storage API removes, verification, bytes/freed counts, DB delete after.
  {
    const { client, buckets, calls } = makeMockSupabase();
    const uid = 'u1'; const pid = 'p1';
    seedProject(client, uid, pid, 230, 1000);
    // Legacy path outside the project folder referenced by a clip row.
    buckets.clips.set(`${uid}/legacy_clip.mp4`, 777);
    const project = {
      id: pid,
      thumbnail_url: 'https://example.test/storage/v1/object/public/clips/' + uid + '/' + pid + '/project_thumb.jpg',
      source_parts: [{ path: `${uid}/${pid}/part-0001`, size: 2000 }],
      options: {},
      storyboard: { scenes: [] },
    };
    const clips = [
      {
        id: 'c1',
        output_path: `${uid}/${pid}/renders/file_0.mp4`,
        thumbnail_path: `${uid}/${pid}/thumb_1.jpg`,
        outputs: { '9:16': { storage: 'supabase', path: `${uid}/${pid}/renders/file_0.mp4`, size: 1000 } },
      },
      { id: 'c2', output_path: `${uid}/legacy_clip.mp4`, outputs: {} },
    ];
    const res = await deleteProjectByFiles(client, uid, project, clips, { retryDelayMs: 0 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.failed, []);
    // 230 + thumb + 2 sources + legacy = 234 files.
    assert.equal(res.filesDeleted, 230 + 1 + 2 + 1);
    assert.equal(res.bytesFreed, 230 * 1000 + 500 + 2000 + 3000 + 777);
    assert.equal(calls.dbDeletes, 1);
    const allBatches = calls.remove.flatMap((c) => c.paths);
    for (const c of calls.remove) assert(c.paths.length <= REMOVE_BATCH_SIZE, 'batch exceeded 100 paths: ' + c.paths.length);
    assert(calls.remove.length >= 3, 'expected multiple batches');
    assert.equal(new Set(allBatches).size, allBatches.length, 'paths should not be deleted twice');
    assert.equal(buckets.clips.size, 0);
    assert.equal(buckets.sources.size, 0);
    console.log('PASS recursive collection + 100-path batches + verified delete + freed count');
  }

  // 3. Transient remove failure is retried twice and succeeds.
  {
    const { client, buckets, calls, state } = makeMockSupabase();
    const uid = 'u1'; const pid = 'p2';
    seedProject(client, uid, pid, 5, 100);
    const somePath = `${uid}/${pid}/renders/file_0.mp4`;
    state.transientFailures.set(somePath, 1);
    const res = await deleteProjectByFiles(client, uid, { id: pid, options: {}, source_parts: [] }, [], { retryDelayMs: 0 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.filesDeleted, 5 + 1 + 2);
    assert.equal(calls.dbDeletes, 1);
    const failedBatchCalls = calls.remove.filter((c) => c.paths.includes(somePath));
    assert(failedBatchCalls.length >= 2, 'expected retry after transient error');
    assert.equal(buckets.clips.size, 0);
    console.log('PASS transient Storage API failure retried and verified');
  }

  // 4. Partial failure: verification reports failed paths and database rows are kept.
  {
    const { client, buckets, calls, state } = makeMockSupabase();
    const uid = 'u1'; const pid = 'p3';
    seedProject(client, uid, pid, 12, 100);
    const stuck = `${uid}/${pid}/renders/file_3.mp4`;
    state.persistentFail.add(stuck);
    const res = await deleteProjectByFiles(client, uid, { id: pid, options: {}, source_parts: [] }, [], { retryDelayMs: 0 });
    assert.equal(res.ok, false);
    assert(res.failed.some((f) => f.path === stuck), JSON.stringify(res.failed));
    assert.equal(calls.dbDeletes, 0, 'database rows must be kept when files remain');
    assert.equal(buckets.clips.has(stuck), true);
    assert.equal(res.filesDeleted, 12 + 1 + 2 - 1);
    assert(res.error && /could not be removed/i.test(res.error));
    const retryAttempts = calls.remove.filter((c) => c.paths.includes(stuck)).length;
    assert(retryAttempts >= 3, 'expected initial try plus two retries, got ' + retryAttempts);
    // Retry the same deletion after the failure clears: row is only deleted once files are gone.
    state.persistentFail.delete(stuck);
    const res2 = await deleteProjectByFiles(client, uid, { id: pid, options: {}, source_parts: [] }, [], { retryDelayMs: 0 });
    assert.equal(res2.ok, true, JSON.stringify(res2));
    assert.equal(res2.filesDeleted, 1);
    assert.equal(calls.dbDeletes, 1);
    assert.equal(buckets.clips.size, 0);
    console.log('PASS partial failure reported, rows kept, retry deletes remaining file then row');
  }

  // 5. Verification catches a Storage API that reports success but leaves a file behind.
  {
    const { client, calls, state } = makeMockSupabase();
    const uid = 'u1'; const pid = 'p4';
    seedProject(client, uid, pid, 4, 100);
    const sticky = `${uid}/${pid}/renders/file_0.mp4`;
    state.stickyPaths.add(sticky);
    const res = await deleteProjectByFiles(client, uid, { id: pid, options: {}, source_parts: [] }, [], { retryDelayMs: 0 });
    assert.equal(res.ok, false);
    assert(res.failed.some((f) => f.path === sticky), JSON.stringify(res.failed));
    assert.equal(calls.dbDeletes, 0, 'database rows must not be deleted when verification finds leftovers');
    console.log('PASS post-delete verification catches silently remaining files and keeps DB rows');
  }

  // 6. Direct removeWithRetry batch behaviour.
  {
    const { client, calls } = makeMockSupabase();
    const paths = Array.from({ length: 205 }, (_, i) => `u1/p5/f${String(i).padStart(3, '0')}`);
    for (const p of paths) client.buckets.clips.set(p, 1);
    const res = await removeWithRetry(client, 'clips', paths, { retryDelayMs: 0 });
    assert.deepEqual(res.failed, []);
    assert.deepEqual(calls.remove.map((c) => c.paths.length), [50, 50, 50, 50, 5]);
    assert.equal(client.buckets.clips.size, 0);
    console.log('PASS removeWithRetry splits batches of 50');
  }

  console.log('ALL DELETE FLOW TESTS PASSED');
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
