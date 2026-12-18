import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  buildInitialPlan,
  estimateRenderSeconds,
  formatEstimate,
  linesFromWords,
  normalizePlan,
  wordsFromLines,
} from '../lib/clipPlan.mjs';

test('plan save/load round-trip preserves edits, timing and options', () => {
  const clip = {
    id: 'clip-1', project_id: 'proj-1', start_seconds: 10, end_seconds: 15,
    hook: 'Original hook', outputs: {'9:16': {}}, engine: 'ffmpeg',
  };
  const words = [
    {w: 'Hello', s: 10.1, e: 10.6},
    {w: 'world', s: 10.7, e: 11.2},
    {w: 'again', s: 11.3, e: 11.9},
  ];
  const plan = buildInitialPlan({clip, words, format: '9:16', engine: 'ffmpeg'});
  assert.deepEqual(plan.trim, {start: 10, end: 15, originalStart: 10, originalEnd: 15});
  assert.equal(plan.title.duration, 'full');
  assert.equal(plan.captions.positionY, 58);

  // Simulate editor edits: trim, text, line split, options.
  const edited = normalizePlan({
    ...plan,
    trim: {...plan.trim, start: 10.4, end: 12},
    words: plan.words.map((w, i) => (i === 0 ? {...w, w: 'Edited'} : w)),
    lines: [[0], [1, 2]],
    title: {...plan.title, text: 'New hook', duration: '3s', position: 'center', style: 'banner'},
    captions: {...plan.captions, positionY: 30, anchor: 'canvas', preset: 'karaoke', font: 'montserrat'},
    engine: 'remotion',
    format: '16:9',
  });
  const loaded = normalizePlan(JSON.parse(JSON.stringify(edited)));
  assert.equal(loaded.words[0].w, 'Edited');
  assert.equal(loaded.words[0].s, 10.1, 'word timing must survive text edits');
  assert.deepEqual(loaded.lines, [[0], [1, 2]]);
  assert.equal(loaded.trim.start, 10.4);
  assert.equal(loaded.title.duration, '3s');
  assert.equal(loaded.title.position, 'center');
  assert.equal(loaded.captions.anchor, 'canvas');
  assert.equal(loaded.captions.positionY, 30);
  assert.equal(loaded.engine, 'remotion');
  assert.equal(loaded.format, '16:9');
});

test('merge and split lines keep word order and timing', () => {
  const words = [
    {w: 'a', s: 0, e: 1}, {w: 'b', s: 1, e: 2}, {w: 'c', s: 2, e: 3},
  ];
  const split = linesFromWords(words, [false, true, false]);
  assert.deepEqual(split, [[0, 1], [2]]);
  const reordered = wordsFromLines(words, [[2], [0, 1]]);
  assert.deepEqual(reordered.map((w) => w.w), ['c', 'a', 'b']);
  assert.equal(reordered[0].s, 2);
});

test('render estimate is capped at the 45 minute sandbox limit', () => {
  assert.equal(estimateRenderSeconds({durationSeconds: 10, engine: 'ffmpeg'}), 15);
  assert.ok(estimateRenderSeconds({durationSeconds: 60, engine: 'remotion'}) > 60);
  assert.equal(estimateRenderSeconds({durationSeconds: 100000, engine: 'remotion'}), 45 * 60);
  assert.match(formatEstimate(65), /1 min 5 s/);
  const route = readFileSync(new URL('../app/api/clip/editor/render/route.js', import.meta.url), 'utf8');
  assert.match(route, /45 \* 60/);
  assert.match(route, /over the 45 minute sandbox limit/);
});
