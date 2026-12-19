// Render policy: size-aware bitrate, the single 720p retry for Animation
// Studio (no FFmpeg fallback), storage path shape and the 3D gate.
import assert from 'node:assert/strict';
import {
  OUTPUT_LIMIT, initialVideoKbps, nextKbpsForSize, retryPlan,
  animationStoragePath, estimate3dAllowed,
} from '../lib/animationRenderPolicy.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

test('bitrate targets the file size and is bounded', () => {
  const short = initialVideoKbps({targetBytes: 46 * 1024 * 1024, durationSec: 10});
  const long = initialVideoKbps({targetBytes: 46 * 1024 * 1024, durationSec: 180});
  assert.ok(short > long);
  assert.ok(short <= 8000 && long >= 160);
  assert.ok(initialVideoKbps({targetBytes: 1, durationSec: 1}) >= 160);
});

test('next bitrate shrinks when the file is over the limit', () => {
  const next = nextKbpsForSize({initialKbps: 4000, sizeBytes: OUTPUT_LIMIT * 1.5, limitBytes: OUTPUT_LIMIT});
  assert.ok(next < 4000);
  assert.ok(next >= 120);
});

test('only animation gets the 720p single retry', () => {
  assert.equal(retryPlan('clips'), null);
  assert.equal(retryPlan('story'), null);
  const p = retryPlan('animation');
  assert.equal(p.concurrency, 1);
  assert.ok(Math.abs(p.scale - 2 / 3) < 1e-9);
  assert.ok(p.kbpsFactor < 1);
});

test('animation storage path is under the animation folder', () => {
  const p = animationStoragePath({dir: 'user/project/animation', format: '9:16', now: 123, rand: 'abc'});
  assert.equal(p, 'user/project/animation/123_abc_9x16.mp4');
  assert.ok(p.startsWith('user/project/animation/'));
});

test('3D is only allowed under 15 minutes for 60 seconds', () => {
  assert.equal(estimate3dAllowed(899), true);
  assert.equal(estimate3dAllowed(900), true);
  assert.equal(estimate3dAllowed(901), false);
  assert.equal(estimate3dAllowed(0), false);
  assert.equal(estimate3dAllowed('nope'), false);
});

console.log(`\n${passed} animation render policy tests passed`);
