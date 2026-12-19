// Signed upload URLs and versioned worker snapshots (mocked, no network).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSignedUploads } from '../lib/signedUploads.mjs';
import { computeDependencyVersion, snapshotConfig } from '../lib/sandboxSnapshot.mjs';

const calls = [];
const sb = {
  storage: {
    from(bucket) {
      assert.equal(bucket, 'clips');
      return {
        async createSignedUploadUrl(p) {
          calls.push(p);
          if (p.includes('broken')) return { data: null, error: { message: 'nope' } };
          return { data: { signedUrl: `https://sb.example/upload/${p}?token=t`, token: 't' }, error: null };
        },
        async createSignedUrl(p) {
          return { data: { signedUrl: `https://sb.example/download/${p}?token=d` }, error: null };
        },
      };
    },
  },
};

const out = await createSignedUploads(sb, 'clips', ['/u/p/a.mp4', 'u/p/a.mp4', '', 'https://x/y.mp4', 'u/p/../b.mp4', 'u/p/broken.mp4', 'u/p/b.mp4']);
assert.deepEqual(Object.keys(out).sort(), ['u/p/a.mp4', 'u/p/b.mp4']);
assert.equal(out['u/p/a.mp4'].signedUrl.includes('token=t'), true);
assert.equal(out['u/p/a.mp4'].downloadUrl.includes('token=d'), true);
assert.deepEqual(calls, ['u/p/a.mp4', 'u/p/broken.mp4', 'u/p/b.mp4']);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
fs.mkdirSync(path.join(dir, 'pipeline', 'fonts'), { recursive: true });
fs.writeFileSync(path.join(dir, 'pipeline', 'requirements.txt'), 'requests==1\n');
fs.writeFileSync(path.join(dir, 'pipeline', 'fonts', 'A.ttf'), 'font');
fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
const v1 = computeDependencyVersion({ cwd: dir });
const v1b = computeDependencyVersion({ cwd: dir });
assert.equal(v1, v1b);
fs.writeFileSync(path.join(dir, 'pipeline', 'requirements.txt'), 'requests==2\n');
const v2 = computeDependencyVersion({ cwd: dir });
assert.notEqual(v1, v2, 'changed dependencies must change the version hash');

const old = { ...process.env };
try {
  process.env.SANDBOX_SNAPSHOT_ID = 'snap_123';
  process.env.SANDBOX_SNAPSHOT_VERSION = v1;
  const stale = snapshotConfig({ cwd: dir });
  assert.equal(stale.valid, false, 'a stale snapshot version must be ignored');
  process.env.SANDBOX_SNAPSHOT_VERSION = v2;
  const fresh = snapshotConfig({ cwd: dir });
  assert.equal(fresh.valid, true);
} finally {
  process.env = old;
}
fs.rmSync(dir, { recursive: true, force: true });
console.log('signed uploads and snapshot versioning test passed');
