// Fuzz the Animation Studio zod repair: unknown pose/prop/background ids,
// bad timings, too few scenes and invented chart numbers must all be fixed.
import assert from 'node:assert/strict';
import {safeAnimationPlan, populatePlan, MIN_SCENES, MAX_SCENES} from '../lib/animationSchema.mjs';
import {POSE_IDS, PROP_IDS, BACKGROUND_IDS, EMOTION_IDS, CHARACTER_IDS} from '../remotion/animation/vocab.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

const scene = (over = {}) => ({
  id: 's1',
  narration: 'A normal sentence about the topic.',
  background: 'whiteboard',
  characters: [{character: 'pip', pose: 'talk', emotion: 'happy', actions: []}],
  props: ['book'],
  camera: 'zoom_in',
  text: [],
  chart: null,
  callouts: [],
  transition: 'fade',
  sfx: ['pop'],
  mood: 'curious',
  ...over,
});

test('unknown ids are replaced with safe defaults', () => {
  const raw = {version: 1, style: 'hologram', format: '21:9', targetSeconds: 999, scenes: Array.from({length: 6}, (_, i) => scene({id: 's' + i, background: 'moon_base', characters: [{character: 'mickey_mouse', pose: 'backflip', emotion: 'smug', actions: []}], props: ['lightsaber', 'book'], camera: 'warp', transition: 'teleport', sfx: ['zap']}))};
  const {plan} = safeAnimationPlan(raw, {sourceText: 'topic', targetSeconds: 60});
  assert.equal(plan.style, 'stickman');
  assert.equal(plan.format, '9:16');
  assert.equal(plan.targetSeconds, 60);
  for (const s of plan.scenes) {
    assert.ok(BACKGROUND_IDS.includes(s.background));
    assert.ok(POSE_IDS.includes(s.characters[0].pose));
    assert.ok(EMOTION_IDS.includes(s.characters[0].emotion));
    assert.ok(CHARACTER_IDS.includes(s.characters[0].character));
    assert.ok(s.props.every((p) => PROP_IDS.includes(p)));
    assert.ok(!s.props.includes('lightsaber'));
  }
});

test('bad timings are clamped, never trusted', () => {
  const raw = {version: 1, scenes: Array.from({length: 5}, (_, i) => scene({id: 's' + i, characters: [{character: 'pip', pose: 'talk', emotion: 'neutral', actions: [{pose: 'point', emotion: 'excited', at: {type: 'word', wordIndex: 999999, seconds: -50}, duration: 999}, {at: {type: 'scene', seconds: 99999}, duration: -3}]}]}))};
  const {plan} = safeAnimationPlan(raw, {sourceText: 'topic'});
  for (const s of plan.scenes) {
    for (const a of s.characters[0].actions) {
      assert.ok(a.at.wordIndex >= 0 && a.at.wordIndex <= 2000);
      assert.ok(a.at.seconds >= 0 && a.at.seconds <= 60);
      assert.ok(a.duration >= 0.15 && a.duration <= 6);
    }
  }
});

test('too few scenes are padded to the minimum', () => {
  const {plan, repaired} = safeAnimationPlan({version: 1, scenes: [scene()]}, {sourceText: 'topic'});
  assert.equal(plan.scenes.length, MIN_SCENES);
  assert.ok(repaired.length > 0);
});

test('too many scenes are capped', () => {
  const raw = {version: 1, scenes: Array.from({length: 30}, (_, i) => scene({id: 's' + i}))};
  const {plan} = safeAnimationPlan(raw, {sourceText: 'topic'});
  assert.equal(plan.scenes.length, MAX_SCENES);
});

test('charts only show numbers the user supplied', () => {
  const raw = {version: 1, scenes: Array.from({length: 5}, (_, i) => scene({id: 's' + i, chart: {type: 'bar', title: 'Sales', values: [{label: 'A', value: 42}, {label: 'B', value: 77}]}}))};
  const {plan} = safeAnimationPlan(raw, {sourceText: 'In 2024 we sold 42 units.', allowNumbers: true});
  assert.deepEqual(plan.scenes[0].chart.values, [{label: 'A', value: 42}]);
  assert.equal(plan.scenes[0].chart.type, 'bar');
});

test('charts are dropped when numbers are not allowed', () => {
  const raw = {version: 1, scenes: Array.from({length: 5}, (_, i) => scene({id: 's' + i, chart: {type: 'pie', title: 'X', values: [{label: 'A', value: 42}]}}))};
  const {plan} = safeAnimationPlan(raw, {sourceText: '42', allowNumbers: false});
  assert.equal(plan.scenes[0].chart, null);
});

test('populatePlan keeps media fields for rendering', () => {
  const raw = {title: 'T', style: 'cartoon', format: '16:9', targetSeconds: 30, scenes: [scene({audio_path: 'u/p/story/a.mp3', duration_actual: 3.4, word_timings: [{word: 'hi', start: 0, end: 0.3}], sfx_assets: {pop: 'u/p/a.wav'}, mix_path: 'u/p/mix.mp3'})]};
  const plan = populatePlan(raw);
  assert.equal(plan.scenes.length, 1);
  assert.equal(plan.scenes[0].audio_path, 'u/p/story/a.mp3');
  assert.equal(plan.scenes[0].mix_path, 'u/p/mix.mp3');
  assert.equal(plan.scenes[0].duration_actual, 3.4);
  assert.deepEqual(plan.scenes[0].sfx_assets, {pop: 'u/p/a.wav'});
});

test('non-object input never throws', () => {
  for (const value of [null, undefined, 42, 'x', [], {}, {scenes: 'nope'}]) {
    const {plan} = safeAnimationPlan(value, {});
    assert.ok(Array.isArray(plan.scenes));
  }
});

console.log(`\n${passed} animation schema tests passed`);
