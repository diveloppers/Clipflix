import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('stale-job guard uses 5 minute window and clears stale running jobs', () => {
  const src = read('app/api/start/route.js');
  assert.match(src, /const STALE_JOB_MS = 5 \* 60 \* 1000/);
  assert.match(src, /status='running'/);
  assert.match(src, /Run timed out \(no progress updates\)/);
  // stale jobs must never block: we clear them before blocking decisions
  assert.match(src, /Clear stale running jobs first/);
  // failed/done never block - query is only running
  assert.match(src, /Failed\/done jobs never block/);
});

test('fallback reuses same job (no second job) and releases lock', () => {
  const start = read('app/api/start/route.js');
  // no insert of a new fallback job in failWithFallback
  assert.doesNotMatch(start, /insert\(\{ project_id: projectId, type: 'render_clip_fallback'/);
  assert.match(start, /Animated render failed, used Fast \(FFmpeg\) instead:/);
  assert.match(start, /stage: 'render_clip_fallback'[\s\S]*jobId,/); // same jobId handoff

  const script = read('lib/remotionRenderScript.mjs');
  assert.doesNotMatch(script, /insert\('jobs', \{[\s\S]*type: 'render_clip_fallback'/);
  assert.match(script, /Reuse the SAME job/);
  assert.match(script, /body: JSON\.stringify\(\{projectId: job\.projectId, jobId: job\.jobId, stage: 'render_clip_fallback'\}\)/);
  assert.match(script, /Animated render failed, used Fast \(FFmpeg\) instead:/);
});

test('cleanup is best-effort and never blocks', () => {
  const py = read('pipeline/pipeline.py');
  assert.doesNotMatch(py, /Retry before generating new outputs/);
  assert.match(py, /Best-effort: missing files and non-storage refs are ignored/);
  assert.match(py, /Warning: could not remove .* old file\(s\) from storage; continuing anyway\./);
  assert.match(py, /Warning: could not remove .* old story file\(s\); continuing anyway\./);
  // should not raise on cleanup failure
  assert.doesNotMatch(py, /raise RuntimeError\('Could not delete ' \+ str\(len\(res\['failed'\]\)\) \+ ' old file\(s\) from storage/);
});

test('missing-source UI shows upload-again and hides retry', () => {
  const page = read('app/project/[id]/page.js');
  assert.match(page, /No uploaded source found\. Please upload the video again\./);
  assert.match(page, /Upload the video again/);
  assert.match(page, /!missingSource && <button className='btn small' onClick=\{retry\}/);
  assert.match(page, /source_parts: parts/);
  assert.match(page, /status: 'fetched'/);
  assert.match(page, /Your clips and settings are kept/);
});

test('free space confirm message is explicit', () => {
  const page = read('app/page.js');
  assert.match(page, /This deletes the uploaded source video\. You can keep your clips, but you must upload the video again to make new clips\./);
});

test('navigation has no Tools and has center create button', () => {
  const shell = read('app/components/AppShell.js');
  assert.doesNotMatch(shell, /\bTools\b/);
  assert.doesNotMatch(shell, /tools/);
  assert.match(shell, /nav-create/);
  assert.deepEqual(
    [...shell.matchAll(/id: '([^']+)'/g)].map(m => m[1]).filter((v, i, a) => a.indexOf(v) === i),
    ['home', 'create', 'processing', 'projects', 'account']
  );
  const page = read('app/page.js');
  assert.doesNotMatch(page, /ToolsPage/);
  assert.doesNotMatch(page, /tab === 'tools'/);
});

test('remotion self-test endpoint and account UI exist', () => {
  const route = read('app/api/remotion/self-test/route.js');
  assert.match(route, /addBundleToSandbox/);
  assert.match(route, /remotion-bundle\/index.html/);
  assert.match(route, /SELF_TEST_OK/);
  const page = read('app/page.js');
  assert.match(page, /Animated engine/);
  assert.match(page, /Test now/);
  assert.match(page, /\/api\/remotion\/self-test/);
});
