// Timing: scene length comes from the real audio durations, captions are
// offset by scene starts, and word-cued actions use the alignment.
import assert from 'node:assert/strict';
import {
  wordsOf, sceneDurations, sceneStarts, totalFrames, resolveActionTime,
  activeAction, wordIndexAt, planCaptions, estimateDurationSeconds, estimateVoiceChars,
  estimateAnimationRenderSeconds, dimensionsFor, animationStyleLimit,
} from '../lib/animationPlan.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

const plan = {scenes: [
  {id: 's1', narration: 'one two three four five'},
  {id: 's2', narration: 'six seven'},
]};

test('wordsOf is stable', () => {
  assert.deepEqual(wordsOf('  a  b\nc '), ['a', 'b', 'c']);
});

test('real audio durations win over the estimate', () => {
  const d = sceneDurations(plan, {s1: 4.5, s2: 2.0});
  assert.deepEqual(d, [4.5, 2]);
  const est = sceneDurations(plan);
  assert.equal(est[0], 2); // 5 words / 2.5
  assert.ok(est.every((x) => x >= 2));
});

test('missing audio falls back to a per-scene estimate', () => {
  const d = sceneDurations(plan, {s1: 0});
  assert.equal(d[0], 2);
});

test('scene starts accumulate and respect crossfade', () => {
  const starts = sceneStarts([4, 6, 3], 0);
  assert.deepEqual(starts, [0, 4, 10]);
  const fades = sceneStarts([4, 6, 3], 0.5);
  assert.deepEqual(fades, [0, 3.5, 9]);
});

test('total frames are rounded and positive', () => {
  assert.equal(totalFrames([4, 6], 30), 300);
  assert.ok(totalFrames([], 30) >= 1);
});

test('word-cued actions resolve through the alignment', () => {
  const timings = [{word: 'a', start: 0, end: 0.4}, {word: 'b', start: 0.4, end: 0.9}, {word: 'c', start: 0.9, end: 1.4}];
  assert.equal(resolveActionTime({at: {type: 'word', wordIndex: 1}}, {wordTimings: timings, sceneDuration: 3}), 0.4);
  assert.equal(resolveActionTime({at: {type: 'word', wordIndex: 99}}, {wordTimings: timings, sceneDuration: 3}), 0.9);
  assert.equal(resolveActionTime({at: {type: 'scene', seconds: 2}}, {sceneDuration: 3}), 2);
  assert.equal(resolveActionTime({at: {type: 'scene', seconds: 99}}, {sceneDuration: 3}), 3);
});

test('no alignment approximates word cues at 2.5 words/s', () => {
  assert.equal(resolveActionTime({at: {type: 'word', wordIndex: 5}}, {wordTimings: [], sceneDuration: 10}), 2);
});

test('activeAction returns the last cue that already happened', () => {
  const actions = [
    {pose: 'talk', at: {type: 'scene', seconds: 0}},
    {pose: 'point', at: {type: 'scene', seconds: 1}},
    {pose: 'wave', at: {type: 'scene', seconds: 3}},
  ];
  assert.equal(activeAction(actions, 0.5, {sceneDuration: 5})?.pose, 'talk');
  assert.equal(activeAction(actions, 2, {sceneDuration: 5})?.pose, 'point');
  assert.equal(activeAction(actions, 4, {sceneDuration: 5})?.pose, 'wave');
});

test('wordIndexAt tracks the current word', () => {
  const t = [{word: 'a', start: 0}, {word: 'b', start: 1}, {word: 'c', start: 2}];
  assert.equal(wordIndexAt(t, 1.5), 1);
  assert.equal(wordIndexAt([], 1.5), 0);
});

test('captions are offset by the scene start', () => {
  const caps = planCaptions(plan, {
    wordTimingsByScene: {s1: [{word: 'one', start: 0, end: 0.5}, {word: 'two', start: 0.5, end: 1}]},
    offsetByScene: [3, 10],
  });
  assert.equal(caps[0].startMs, 3000);
  assert.equal(caps[1].endMs, 4000);
  const s2 = caps.find((c) => c.text.trim() === 'six');
  assert.ok(s2.startMs >= 10000, 'second scene captions start after the offset');
});

test('duration and voice estimates use 2.5 words/second', () => {
  assert.equal(estimateDurationSeconds({scenes: [{narration: 'one two three four five'}]}), 2);
  assert.equal(estimateVoiceChars({scenes: [{narration: 'abcd'}, {narration: 'ef'}]}), 6);
});

test('render estimate grows with length and style, 3D is slower', () => {
  const short = estimateAnimationRenderSeconds(plan, {style: 'stickman', durations: [4, 2]});
  const long = estimateAnimationRenderSeconds(plan, {style: 'stickman', durations: [40, 20]});
  const three = estimateAnimationRenderSeconds(plan, {style: '3d', durations: [40, 20]});
  assert.ok(long > short);
  assert.ok(three > long);
  assert.deepEqual(dimensionsFor('16:9'), [1920, 1080]);
  assert.equal(animationStyleLimit('3d'), 60);
  assert.equal(animationStyleLimit('stickman'), 180);
});

console.log(`\n${passed} animation timing tests passed`);
