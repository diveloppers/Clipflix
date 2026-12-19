// Deterministic layout math for Visual pack v2: the same seed must draw the
// same crowd every time (seek safety), and different seeds must vary.
import assert from 'node:assert/strict';
import {crowdLayout, seededRandom, wobble, stickerTimeline, timelineLayout, musicLoopSeconds, MUSIC_LOOP_SECONDS} from '../lib/animationV2.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

test('crowd layout is identical for the same seed and mood', () => {
  const a = crowdLayout({count: 17, seed: 'scene-4', mood: 'cheer'});
  const b = crowdLayout({count: 17, seed: 'scene-4', mood: 'cheer'});
  assert.deepEqual(a, b);
});

test('crowd layout varies with the seed and respects 3..30', () => {
  const a = crowdLayout({count: 12, seed: 'a', mood: 'walk'});
  const b = crowdLayout({count: 12, seed: 'b', mood: 'walk'});
  assert.notDeepEqual(a, b);
  assert.equal(crowdLayout({count: 1, seed: 'x'}).length, 3);
  assert.equal(crowdLayout({count: 99, seed: 'x'}).length, 30);
});

test('crowd values stay on canvas', () => {
  for (const f of crowdLayout({count: 30, seed: 'edge', mood: 'react'})) {
    assert.ok(f.x >= 0 && f.x <= 1);
    assert.ok(f.y >= 0 && f.y <= 1);
    assert.ok(f.scale > 0 && f.scale <= 1.2);
  }
});

test('seeded random is reproducible', () => {
  const a = seededRandom('seed');
  const b = seededRandom('seed');
  for (let i = 0; i < 20; i++) assert.equal(a(), b());
});

test('wobble is reproducible and bounded', () => {
  assert.equal(wobble('s', 3, 2), wobble('s', 3, 2));
  for (let i = 0; i < 40; i++) assert.ok(Math.abs(wobble('s', i, 2.5)) <= 2.5);
});

test('sticker timeline is clamped to the scene', () => {
  const tl = stickerTimeline({at: 5, duration: 99, sceneDuration: 8});
  assert.equal(tl.start, 5);
  assert.ok(tl.end <= 8);
  assert.ok(tl.end > tl.start);
});

test('timeline markers are ordered and inside the frame', () => {
  const marks = timelineLayout([{label: 'a', at: 0}, {label: 'b', at: 10}, {label: 'c', at: 5}]);
  assert.equal(marks.length, 3);
  assert.ok(marks.every((m) => m.x >= 0.08 && m.x <= 0.92));
  const five = marks.find((m) => m.at === 5);
  const ten = marks.find((m) => m.at === 10);
  assert.ok(ten.x > five.x, 'later date is further right');
});

test('every music mood has an 8 second loop', () => {
  assert.deepEqual(Object.keys(MUSIC_LOOP_SECONDS).sort(), ['calm', 'curious', 'epic', 'sad', 'tense', 'upbeat']);
  for (const mood of Object.keys(MUSIC_LOOP_SECONDS)) assert.equal(musicLoopSeconds(mood), 8);
  assert.equal(musicLoopSeconds('unknown'), 8);
});

console.log(`\n${passed} animation v2 determinism tests passed`);
