// The one minute demo fixture must use every Visual pack v2 element and stay a
// valid, paced plan (no unknown ids, hook first, beats every 6 seconds).
import assert from 'node:assert/strict';
import {DEMO_ANIMATION_PLAN} from '../lib/animationDemo.mjs';
import {sceneDurations} from '../lib/animationPlan.mjs';
import {sceneHasBeatsEverySixSeconds, HOOK_MIN_SECONDS, HOOK_MAX_SECONDS} from '../lib/animationPacing.mjs';
import {
  HAND_DRAWN_IDS, OVERVIEW_IDS, STICKER_IDS, BUBBLE_TYPE_IDS, NARRATOR_STYLE_IDS,
  EVIDENCE_IDS, CHAPTER_DESIGN_IDS, CROWD_MOOD_IDS, WORLD_REGION_IDS, CHARACTER_IDS,
} from '../remotion/animation/vocab.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

const scenes = DEMO_ANIMATION_PLAN.scenes;
const collect = (fn) => new Set(scenes.flatMap((s) => fn(s) || []));

test('demo is about one minute', () => {
  const total = sceneDurations(DEMO_ANIMATION_PLAN).reduce((n, d) => n + d, 0);
  assert.ok(total >= 55 && total <= 65, `total ${total}`);
});

test('every hand drawn mark is used', () => {
  const ids = collect((s) => (s.handDrawn || []).map((h) => h.type));
  for (const id of HAND_DRAWN_IDS) assert.ok(ids.has(id), 'missing hand drawn ' + id);
});

test('every overview shot is used', () => {
  const ids = collect((s) => (s.overview ? [s.overview.type] : []));
  for (const id of OVERVIEW_IDS) assert.ok(ids.has(id), 'missing overview ' + id);
});

test('every sticker is used', () => {
  const ids = collect((s) => (s.stickers || []).map((x) => x.id));
  for (const id of STICKER_IDS) assert.ok(ids.has(id), 'missing sticker ' + id);
});

test('speech, thought and all narrator styles are used', () => {
  const bubbles = scenes.flatMap((s) => s.bubbles || []);
  for (const id of BUBBLE_TYPE_IDS) assert.ok(bubbles.some((b) => b.type === id), 'missing bubble ' + id);
  const narratorStyles = new Set(bubbles.filter((b) => b.type === 'narrator').map((b) => b.style));
  for (const id of NARRATOR_STYLE_IDS) assert.ok(narratorStyles.has(id), 'missing narrator style ' + id);
});

test('every evidence card and chapter design is used', () => {
  const evidence = collect((s) => (s.evidence || []).map((x) => x.type));
  for (const id of EVIDENCE_IDS) assert.ok(evidence.has(id), 'missing evidence ' + id);
  const chapters = collect((s) => (s.chapter ? [s.chapter.design] : []));
  for (const id of CHAPTER_DESIGN_IDS) assert.ok(chapters.has(id), 'missing chapter design ' + id);
  assert.ok(scenes.some((s) => s.chapter && s.chapter.progress), 'no chapter progress bar');
  assert.ok(scenes.some((s) => s.lowerThird), 'no lower third');
});

test('crowd counts span 3..30 and every mood is used', () => {
  const crowds = scenes.flatMap((s) => (s.crowd ? [s.crowd] : []));
  for (const id of CROWD_MOOD_IDS) assert.ok(crowds.some((c) => c.mood === id), 'missing crowd mood ' + id);
  assert.ok(Math.min(...crowds.map((c) => c.count)) >= 3);
  assert.ok(Math.max(...crowds.map((c) => c.count)) <= 30);
  assert.ok(crowds.some((c) => c.count === 30), 'crowd should reach the max once');
});

test('every region and character reference is valid', () => {
  for (const s of scenes) {
    if (s.overview) assert.ok(WORLD_REGION_IDS.includes(s.overview.region));
    for (const c of s.characters) assert.ok(CHARACTER_IDS.includes(c.character));
    for (const st of s.stickers) assert.ok(!st.attachTo || s.characters.some((c) => c.character === st.attachTo));
  }
});

test('the hook runs 8 to 15 seconds and beats are paced', () => {
  const durations = sceneDurations(DEMO_ANIMATION_PLAN);
  assert.ok(durations[0] >= HOOK_MIN_SECONDS && durations[0] <= HOOK_MAX_SECONDS, 'hook ' + durations[0]);
  scenes.forEach((s, i) => assert.ok(sceneHasBeatsEverySixSeconds(s, durations[i]), 'scene ' + (i + 1) + ' needs beats'));
});

console.log(`\n${passed} animation demo tests passed`);
