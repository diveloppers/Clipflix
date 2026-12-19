// Mocks-only tests for the optional voice flow and the layout checker logic.
import assert from 'node:assert/strict';
import {
  voiceDoesNotFit, voiceErrorMessage, friendlyVoiceError, voiceStatus, recoveryStatus, canRecover,
} from '../lib/voiceCredits.mjs';
import {
  rectOverflows, isVerticalText, isSmallControl, isSmallTapTarget,
  isClippedWithoutEllipsis, isCovered, summarize, formatFindings, hasClippingAncestor,
} from '../lib/layoutCheck.mjs';
import {buildAnimationRenderSpec} from '../lib/animationRender.mjs';

const results = [];
function test(name, fn) {
  try { fn(); results.push([name, true]); console.log('ok', name); }
  catch (e) { results.push([name, false]); console.log('FAIL', name, e.message); }
}

// ----------------------------- voice/credits ------------------------------
test('credit check blocks a voice that will not fit', () => {
  const credit = {available: true, used: 10000, limit: 10000, remaining: 0};
  assert.equal(voiceDoesNotFit(credit, 120), true);
  assert.match(voiceErrorMessage(credit, 120), /will not fit/i);
  assert.match(voiceErrorMessage(credit, 120), /render without voice/i);
});

test('credit check allows a voice that fits', () => {
  const credit = {available: true, used: 1000, limit: 10000, remaining: 9000};
  assert.equal(voiceDoesNotFit(credit, 1200), false);
  assert.equal(voiceErrorMessage(credit, 1200), '');
});

test('unknown credits never block a render', () => {
  assert.equal(voiceDoesNotFit({available: false, error: 'no key'}, 99999), false);
  assert.equal(voiceDoesNotFit(null, 99999), false);
});

test('quota error reads as a plain sentence', () => {
  const s = friendlyVoiceError('ElevenLabs TTS error (429): quota_exceeded 0 of 10,000 left');
  assert.match(s, /credits are used up/i);
  assert.match(s, /0 of 10,000/);
});

test('voice status prefers the stored error', () => {
  assert.equal(voiceStatus({lastError: 'quota'}), 'failed');
  assert.equal(voiceStatus({enabled: true, selectedVoiceName: 'Rachel'}), 'voiced');
  assert.equal(voiceStatus({enabled: false}), 'none');
});

test('recovery from a failed project keeps the storyboard', () => {
  const project = {
    status: 'failed',
    options: {outputType: 'animation', voiceover: {lastError: 'quota exceeded'}},
    storyboard: {scenes: [{id: 's1'}]},
  };
  assert.equal(canRecover(project), true);
  assert.equal(recoveryStatus(project), 'storyboard_ready');
  assert.equal(recoveryStatus({...project, status: 'done'}), null);
  assert.equal(recoveryStatus({...project, storyboard: {scenes: []}}), null);
});

// ------------------------------ layout checks ------------------------------
test('overflow check', () => {
  assert.equal(rectOverflows({left: 0, right: 400}, 390), true);
  assert.equal(rectOverflows({left: 0, right: 389}, 390), false);
  assert.equal(rectOverflows({left: -20, right: 300}, 390), true);
});

test('vertical text check', () => {
  assert.equal(isVerticalText({rect: {width: 10}, fontSize: 16, text: 'Scene 1'}), true);
  assert.equal(isVerticalText({rect: {width: 200}, fontSize: 16, text: 'Scene 1'}), false);
  assert.equal(isVerticalText({rect: {width: 2}, fontSize: 16, text: 'ab'}), false);
});

test('control and tap target checks', () => {
  assert.equal(isSmallControl({tagName: 'SELECT', rect: {width: 20, height: 44}}), true);
  assert.equal(isSmallControl({tagName: 'SELECT', rect: {width: 200, height: 44}}), false);
  assert.equal(isSmallControl({tagName: 'DIV', rect: {width: 2, height: 2}}), false);
  assert.equal(isSmallTapTarget({rect: {width: 20, height: 20}, interactive: true}), true);
  assert.equal(isSmallTapTarget({rect: {width: 44, height: 44}, interactive: true}), false);
});

test('clipped text needs an ellipsis', () => {
  assert.equal(isClippedWithoutEllipsis({scrollWidth: 200, clientWidth: 100, overflowX: 'hidden', textOverflow: 'clip', text: 'long text'}), true);
  assert.equal(isClippedWithoutEllipsis({scrollWidth: 200, clientWidth: 100, overflowX: 'hidden', textOverflow: 'ellipsis', text: 'long text'}), false);
});

test('covered interactive element', () => {
  const el = {contains: () => false, nodeType: 1};
  const top = {contains: () => false, nodeType: 1};
  assert.equal(isCovered({el, elementsAtPoint: [top]}), true);
  assert.equal(isCovered({el, elementsAtPoint: [el]}), false);
});

test('overflow inside a clipping ancestor is ignored', () => {
  const clipped = [{overflowX: 'hidden', rect: {left: 0, right: 360}}];
  const wideParent = [{overflowX: 'hidden', rect: {left: 0, right: 900}}];
  assert.equal(hasClippingAncestor(clipped, 390), true);
  assert.equal(hasClippingAncestor(wideParent, 390), false);
  assert.equal(hasClippingAncestor([], 390), false);
});

test('PASS and FAIL summaries', () => {
  assert.equal(summarize([], {route: 'Home', width: 390}), 'PASS · Home · 390px');
  assert.match(summarize([{selector: 'div', problem: 'x'}], {route: 'Home', width: 390}), /^FAIL/);
  assert.equal(formatFindings([])[0], 'PASS · no layout problems found');
});

// ------------------------- silent vs voiced render -------------------------
function sampleProject(audio) {
  return {
    id: 'p1', title: 'Sample',
    options: {animation: {style: 'stickman', format: '9:16', captions: {enabled: true}}},
    storyboard: {
      meta: {style: 'stickman', format: '9:16'},
      scenes: [{
        id: 's1', narration: 'Hello there, this is one two three four five six seven eight.',
        background: 'whiteboard', characters: [{character: 'alex', pose: 'talk', emotion: 'neutral', actions: []}],
        props: [], camera: 'static', text: [], callouts: [], transition: 'fade', sfx: [], mood: 'neutral',
        ...(audio ? {audio_path: 'u/p/audio.mp3', duration_actual: 7.5, word_timings: [{word: 'Hello', start: 0, end: 0.4}]} : {}),
      }],
    },
  };
}

test('silent animation render has no narration and uses estimated timing', () => {
  const spec = buildAnimationRenderSpec(sampleProject(false));
  assert.deepEqual(spec.props.narrationByScene, {});
  assert.deepEqual(spec.props.audioDurations, {});
  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
});

test('voice added later re-renders with narration and real durations', () => {
  const spec = buildAnimationRenderSpec(sampleProject(true));
  assert.equal(spec.props.narrationByScene.s1, 'u/p/audio.mp3');
  assert.equal(spec.props.audioDurations.s1, 7.5);
  assert.deepEqual(spec.props.wordTimingsByScene.s1, [{word: 'Hello', start: 0, end: 0.4}]);
});

const failed = results.filter(([, ok]) => !ok).length;
console.log(`${failed ? 'FAIL' : 'PASS'} ${results.length - failed}/${results.length}`);
process.exit(failed ? 1 : 0);
