// Presenter logic tests: mouth mapping, deterministic blinks, explainer length
// validation, layout collisions in every corner/format, ducking and fallback.
import assert from 'node:assert/strict';
import {
  FORMAT_SIZES,
} from '../lib/overlayLayout.mjs';
import {
  PRESENTER_POSITIONS,
  PRESENTER_SIZES,
  alignmentFromCaptionTokens,
  avoidObstacle,
  blinkAmount,
  demoAlignment,
  detectPresenterFallback,
  estimateExplainerChars,
  explainerOverFreeLimit,
  maxExplainerWords,
  mouthShapeAt,
  mouthShapeForChar,
  mouthShapeFromLoudness,
  normalizeAlignment,
  normalizePresenter,
  presenterRect,
  resolvePresenterCollisions,
  speechWindowsFromAlignment,
  validateExplainerScript,
  volumeAtTime,
} from '../lib/presenter.mjs';
import {removeBackgroundPixels} from '../lib/avatarCutout.mjs';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('ok - ' + name);
  } catch (e) {
    console.error('not ok - ' + name);
    throw e;
  }
}

test('mouth shapes follow sound classes', () => {
  assert.equal(mouthShapeForChar('a'), 'wide');
  assert.equal(mouthShapeForChar('o'), 'round');
  assert.equal(mouthShapeForChar('i'), 'small');
  assert.equal(mouthShapeForChar('m'), 'closed');
  assert.equal(mouthShapeForChar('s'), 'small');
  assert.equal(mouthShapeForChar(' '), 'closed');
  assert.equal(mouthShapeForChar('!'), 'smile');
  assert.equal(mouthShapeForChar('b'), 'closed');
});

test('alignment maps characters and smooths over frames', () => {
  const alignment = normalizeAlignment({
    characters: ['h', 'a', 'm'],
    character_start_times_seconds: [0, 0.1, 0.2],
    character_end_times_seconds: [0.1, 0.2, 0.3],
  });
  assert.equal(mouthShapeAt(alignment, 0.15, {fps: 30, smoothFrames: 1}), 'wide');
  assert.equal(mouthShapeAt(alignment, 0.25, {fps: 30, smoothFrames: 1}), 'closed');
  assert.equal(mouthShapeAt(alignment, 1.2, {fps: 30, smoothFrames: 1}), 'closed');
  // smoothing looks back: at 0.21 the wide vowel still wins over the m.
  assert.equal(mouthShapeAt(alignment, 0.21, {fps: 30, smoothFrames: 3}), 'wide');
});

test('loudness fallback maps levels to mouth shapes', () => {
  assert.equal(mouthShapeFromLoudness(0), 'closed');
  assert.equal(mouthShapeFromLoudness(0.2), 'small');
  assert.equal(mouthShapeFromLoudness(0.4), 'wide');
  assert.equal(mouthShapeFromLoudness(0.7), 'round');
  assert.equal(mouthShapeFromLoudness(0.95), 'wide');
});

test('blinking is deterministic for a seed and varies between seeds', () => {
  const a = Array.from({length: 240}, (_, f) => blinkAmount(f, 42, 30));
  const b = Array.from({length: 240}, (_, f) => blinkAmount(f, 42, 30));
  const c = Array.from({length: 240}, (_, f) => blinkAmount(f, 43, 30));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(a.every((v) => v >= 0 && v <= 1));
  assert.ok(a.some((v) => v > 0), 'the seed blinks at least once');
  // blink is symmetrical and peaks in the middle
  const max = Math.max(...a);
  assert.ok(max > 0.8);
});

test('explainer script length validation uses 2.5 words per second', () => {
  assert.equal(maxExplainerWords(20), 50);
  const good = Array.from({length: 45}, (_, i) => 'word' + i).join(' ');
  const long = Array.from({length: 80}, (_, i) => 'word' + i).join(' ');
  const short = 'one two';
  assert.equal(validateExplainerScript(good, 20).ok, true);
  assert.equal(validateExplainerScript(long, 20).ok, false);
  assert.equal(validateExplainerScript(short, 20).ok, false);
  assert.equal(validateExplainerScript('', 20).ok, false);
  assert.match(validateExplainerScript(long, 20).reason, /Too long/);
});

test('explainer character estimate and free-plan warning', () => {
  const chars = estimateExplainerChars(30);
  assert.ok(chars > 300 && chars < 600);
  assert.equal(estimateExplainerChars(30, 'hello there'), 11);
  assert.equal(explainerOverFreeLimit(10000), false);
  assert.equal(explainerOverFreeLimit(10001), true);
});

test('speech windows and ducking volumes', () => {
  const alignment = normalizeAlignment({
    characters: ['h', 'i', ' ', 'y', 'o'],
    character_start_times_seconds: [0, 0.05, 0.1, 0.6, 0.65],
    character_end_times_seconds: [0.05, 0.1, 0.6, 0.65, 0.7],
  });
  const windows = speechWindowsFromAlignment(alignment, {pad: 0.05, minGap: 0.1});
  assert.equal(windows.length, 2);
  assert.equal(volumeAtTime(windows, 0.1, {duckVolume: 0.15}), 0.15);
  assert.equal(volumeAtTime(windows, 0.4, {duckVolume: 0.15}), 1);
  assert.equal(volumeAtTime(windows, 0.1, {duckVolume: 0.15, muteDuringSpeech: true}), 0);
});

test('presenter stays inside safe areas in every position', () => {
  for (const format of Object.keys(FORMAT_SIZES)) {
    const {w, h} = FORMAT_SIZES[format];
    for (const position of PRESENTER_POSITIONS) {
      for (const size of PRESENTER_SIZES) {
        const r = presenterRect({canvasW: w, canvasH: h, position, size});
        assert.ok(r.x >= 0 && r.y >= 0, `${format} ${position} ${size} starts inside`);
        assert.ok(r.right <= w && r.bottom <= h, `${format} ${position} ${size} ends inside`);
        assert.ok(r.w > 0 && r.h > 0);
      }
    }
  }
});

test('collision engine moves captions away from the presenter in all corners', () => {
  for (const format of Object.keys(FORMAT_SIZES)) {
    const {w, h} = FORMAT_SIZES[format];
    const safeTop = h * 0.08;
    const safeBottom = h * 0.12;
    for (const position of PRESENTER_POSITIONS) {
      const pr = presenterRect({canvasW: w, canvasH: h, position, size: 'L'});
      // A caption that starts exactly where the presenter sits (worst case).
      const caption = {x: w * 0.05, y: pr.y, w: w * 0.9, h: h * 0.1, bottom: pr.y + h * 0.1, right: w * 0.95};
      const title = {x: w * 0.06, y: pr.y, w: w * 0.88, h: h * 0.08, bottom: pr.y + h * 0.08, right: w * 0.94};
      const out = resolvePresenterCollisions({presenterRect: pr, captionRect: caption, titleRect: title, canvasH: h, safeTop, safeBottom, gap: Math.round(h * 0.01)});
      const overlaps = (a, b) => !(a.bottom + 1 <= b.y || b.bottom + 1 <= a.y || a.right + 1 <= b.x || b.right + 1 <= a.x);
      assert.equal(overlaps(out.captionRect, pr), false, `${format} ${position}: caption avoids presenter`);
      assert.equal(overlaps(out.titleRect, pr), false, `${format} ${position}: title avoids presenter`);
      assert.ok(out.captionRect.y >= safeTop - 1, `${format} ${position}: caption inside top safe area`);
      assert.ok(out.captionRect.bottom <= h - safeBottom + 1, `${format} ${position}: caption inside bottom safe area`);
    }
  }
});

test('avoidObstacle prefers pushing a low caption up', () => {
  const obstacle = {x: 100, y: 800, w: 100, h: 100, right: 200, bottom: 900};
  const rect = {x: 0, y: 820, w: 300, h: 80, right: 300, bottom: 900};
  const out = avoidObstacle(rect, obstacle, {canvasH: 1000, safeTop: 40, safeBottom: 60, gap: 10});
  assert.equal(out.moved, true);
  assert.equal(out.direction, 'up');
  assert.ok(out.bottom <= obstacle.y);
});

test('presenter normalization disables over 3 minutes and validates ids', () => {
  const ok = normalizePresenter({enabled: true, character: 'robot', position: 'top-left', size: 'L', mode: 'narrator'}, {durationSeconds: 30});
  assert.equal(ok.enabled, true);
  assert.equal(ok.character, 'robot');
  assert.equal(ok.position, 'top-left');
  assert.equal(ok.size, 'L');
  assert.equal(ok.mode, 'narrator');
  const long = normalizePresenter({enabled: true}, {durationSeconds: 181});
  assert.equal(long.enabled, false);
  assert.match(long.disabledReason, /3 minutes/);
  const bad = normalizePresenter({character: 'mickey', position: 'sideways', size: 'XXL'});
  assert.equal(bad.character, 'mascot');
  assert.equal(bad.position, 'bottom-right');
  assert.equal(bad.size, 'M');
});

test('fallback warning only when a presenter was requested', () => {
  assert.equal(detectPresenterFallback([{props: {presenter: {enabled: true}}}]), true);
  assert.equal(detectPresenterFallback([{props: {presenter: {enabled: false}}}]), false);
  assert.equal(detectPresenterFallback([]), false);
});

test('custom avatar background cutout clears the border and keeps the subject', () => {
  const w = 6;
  const h = 6;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 255; data[i * 4 + 1] = 255; data[i * 4 + 2] = 255; data[i * 4 + 3] = 255;
  }
  for (const [x, y] of [[2, 2], [3, 2], [2, 3], [3, 3]]) {
    const o = (y * w + x) * 4;
    data[o] = 220; data[o + 1] = 30; data[o + 2] = 30; data[o + 3] = 255;
  }
  const out = removeBackgroundPixels({data, width: w, height: h}, {tolerance: 30, feather: 4});
  assert.equal(out.data[3], 0, 'corner is transparent');
  const center = (2 * w + 2) * 4;
  assert.equal(out.data[center + 3], 255, 'subject stays opaque');
  assert.ok(out.removed >= 30, 'most of the background was removed');
});

test('demo alignment is deterministic and drives mouth shapes', () => {
  const a = demoAlignment('Hello there!');
  const b = demoAlignment('Hello there!');
  assert.deepEqual(a, b);
  assert.equal(a.characters.length, 'Hello there!'.length);
  const shape = mouthShapeAt(a, a.startTimes[a.characters.indexOf('e')] + 0.01, {fps: 30, smoothFrames: 1});
  assert.equal(shape, 'wide');
});

test('narrator alignment from caption tokens is deterministic', () => {
  const captions = [
    {text: 'Hello', startMs: 0, endMs: 400},
    {text: ' world', startMs: 400, endMs: 900},
  ];
  const a = alignmentFromCaptionTokens(captions);
  const b = alignmentFromCaptionTokens(captions);
  assert.deepEqual(a, b);
  assert.equal(a.characters.length, 'Hello world'.length);
  assert.ok(Math.abs(a.startTimes[0]) < 1e-9);
  assert.ok(a.endTimes[a.endTimes.length - 1] <= 0.9 + 1e-9);
});

console.log(`\n${passed} presenter logic tests passed`);
