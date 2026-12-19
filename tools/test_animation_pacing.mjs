// Long-form pacing: hook length and a visual beat every 6 seconds.
import assert from 'node:assert/strict';
import {ensurePacing, sceneHasBeatsEverySixSeconds, pacedSceneSeconds, BEAT_INTERVAL_SECONDS, HOOK_MIN_SECONDS} from '../lib/animationPacing.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

const longNarration = 'This is a long documentary scene with plenty of words so that it runs well past six seconds of spoken narration without any doubt.';

test('a long scene gets a safe beat every 6 seconds', () => {
  const {scenes, repaired} = ensurePacing([{narration: longNarration.repeat(3), beats: []}]);
  const beats = scenes[0].beats;
  assert.ok(beats.length >= 2);
  for (let t = BEAT_INTERVAL_SECONDS; t < pacedSceneSeconds(scenes[0]) - 0.25; t += BEAT_INTERVAL_SECONDS) {
    assert.ok(beats.some((b) => Math.abs(b.at - t) < 1.2), 'beat at ' + t);
  }
  assert.ok(repaired.some((r) => r.includes('beat')));
});

test('existing beats are not duplicated', () => {
  const {scenes} = ensurePacing([{narration: longNarration.repeat(3), beats: [{at: 6, kind: 'camera', value: 'zoom_in'}]}]);
  assert.equal(scenes[0].beats.filter((b) => Math.abs(b.at - 6) < 1.2).length, 1);
});

test('short scenes get no extra beats', () => {
  const {scenes} = ensurePacing([{narration: 'A short line.'}, {narration: 'Another short line.'}]);
  assert.equal(scenes[1].beats.length, 0);
});

test('the first scene is padded to an 8 second hook', () => {
  const {scenes, repaired} = ensurePacing([{narration: 'Short hook.'}, {narration: 'Next scene.'}]);
  assert.ok(scenes[0].holdSeconds >= HOOK_MIN_SECONDS - 2);
  assert.ok(pacedSceneSeconds(scenes[0]) >= HOOK_MIN_SECONDS - 0.01);
  assert.ok(repaired.some((r) => r.startsWith('hook')));
});

test('a very long first scene is reported, never silently trimmed', () => {
  const {scenes, repaired} = ensurePacing([{narration: longNarration.repeat(3)}]);
  assert.equal(scenes[0].holdSeconds, 0);
  assert.ok(repaired.some((r) => r.includes('longer than')));
});

test('real audio durations drive the beat rule', () => {
  const {scenes} = ensurePacing([{narration: 'x'}, {narration: 'y'}], {durations: [4, 20]});
  assert.ok(scenes[1].beats.length >= 3, '20s scene needs beats');
  // The 4s opener is padded to an 8s hook, so it may now need one beat at 6s.
  assert.ok(scenes[0].holdSeconds >= 4);
  assert.ok(scenes[0].beats.every((b) => b.at >= 6));
});

test('pacing is deterministic', () => {
  const a = ensurePacing([{narration: longNarration.repeat(2), beats: []}]);
  const b = ensurePacing([{narration: longNarration.repeat(2), beats: []}]);
  assert.deepEqual(a, b);
});

test('sceneHasBeatsEverySixSeconds agrees with the validator', () => {
  const {scenes} = ensurePacing([{narration: longNarration.repeat(3)}]);
  assert.equal(sceneHasBeatsEverySixSeconds(scenes[0]), true);
  assert.equal(sceneHasBeatsEverySixSeconds({narration: longNarration.repeat(3), beats: []}), false);
});

console.log(`\n${passed} animation pacing tests passed`);
