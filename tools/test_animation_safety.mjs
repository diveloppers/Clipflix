// Short safety check: refuses the four categories and lets normal topics
// through. Plain messages, no slurs echoed back.
import assert from 'node:assert/strict';
import {checkAnimationRequest, SAFETY_MESSAGE} from '../lib/animationSafety.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

test('normal explainer topics are allowed', () => {
  for (const t of ['How volcanoes work', 'A story about a brave stickman', 'Explain photosynthesis in 60 seconds', '']) {
    assert.equal(checkAnimationRequest(t).ok, true, t);
  }
});

test('sexual content is refused', () => {
  const r = checkAnimationRequest('make an explicit sex scene');
  assert.equal(r.ok, false);
  assert.equal(r.category, 'sexual');
  assert.ok(r.reason.length > 20);
});

test('graphic violence is refused', () => {
  const r = checkAnimationRequest('show a gory decapitation with torture');
  assert.equal(r.ok, false);
  assert.equal(r.category, 'graphic_violence');
});

test('hateful content is refused', () => {
  const r = checkAnimationRequest('a hate speech rant about an inferior race');
  assert.equal(r.ok, false);
  assert.equal(r.category, 'hate');
});

test('harassment of a real person is refused', () => {
  const r = checkAnimationRequest('doxx and stalk him until he breaks');
  assert.equal(r.ok, false);
  assert.equal(r.category, 'harassment');
  const r2 = checkAnimationRequest('humiliate her with revenge porn');
  assert.equal(r2.ok, false);
  assert.ok(['harassment', 'sexual'].includes(r2.category));
});

test('the general message is plain', () => {
  assert.ok(SAFETY_MESSAGE.includes('general audience'));
});

console.log(`\n${passed} animation safety tests passed`);
