// The action resolver must always return a primary action and a one-line
// explanation, and Animation Studio must never show "Generate clips".
import assert from 'node:assert/strict';
import { resolveProjectAction, outputTypeOf } from '../lib/projectAction.mjs';

const base = (over = {}) => ({id: 'p1', status: 'fetched', source_type: 'upload', source_parts: [{path: 'a'}], options: {}, storyboard: null, jobs: [], ...over});
const check = (project, expectedKind, forbidden) => {
  const a = resolveProjectAction(project);
  assert.ok(a.label, 'label exists for ' + expectedKind);
  assert.ok(a.explanation, 'one-line explanation exists for ' + expectedKind);
  if (expectedKind) assert.equal(a.kind, expectedKind, 'kind for ' + expectedKind + ' (got ' + a.kind + ')');
  if (forbidden) assert.doesNotMatch(a.label, forbidden);
  return a;
};

// Animation Studio: fetched with no storyboard -> Generate storyboard.
let a = check(base({source_type: 'idea', status: 'fetched', source_parts: [], options: {outputType: 'animation'}}), 'generate_storyboard', /Generate clips/i);
assert.match(a.label, /Generate storyboard/);
// With a storyboard -> Open storyboard.
a = check(base({source_type: 'idea', options: {outputType: 'animation'}, storyboard: {scenes: [{id: 's1'}]}}), 'open_storyboard', /Generate clips/i);
assert.match(a.label, /Open storyboard/);
// Voiced -> Render animation.
check(base({source_type: 'idea', status: 'voiced', options: {outputType: 'animation'}, storyboard: {scenes: [{id: 's1'}]}}), 'render_animation');

// Story studio.
check(base({source_type: 'idea', status: 'fetched', source_parts: [], options: {outputType: 'story'}}), 'generate_storyboard');
check(base({source_type: 'idea', options: {outputType: 'story'}, storyboard: {scenes: [{id: 's1'}]}}), 'open_storyboard');

// Shorts: fetched with source -> Generate clips; without source -> Fetch source.
check(base(), 'generate_clips');
check(base({source_parts: []}), 'fetch_source');
check(base({status: 'done'}), 'open_clips');

// Active job wins and offers cancel.
a = check(base({status: 'rendering', jobs: [{id: 'j1', status: 'running', stage: 'Rendering clip 2', created_at: '2026-01-01'}]}), 'view_progress');
assert.equal(a.canCancel, true);

// Failed project -> Retry with the error as the explanation.
a = check(base({status: 'failed', error: 'GitHub worker did not start'}), 'retry');
assert.match(a.explanation, /did not start/);
assert.equal(a.canRetry, true);

// Dub and long cut have their own actions.
check(base({options: {outputType: 'dub'}}), 'open_dub');
check(base({options: {outputType: 'long_cut'}}), 'generate_long_cut');

// Missing project still yields a safe action object.
const none = resolveProjectAction(null);
assert.equal(none.kind, 'none');
assert.ok(none.explanation);

// Output type inference.
assert.equal(outputTypeOf({source_type: 'idea', options: {}}), 'story');
assert.equal(outputTypeOf({source_type: 'upload', options: {outputType: 'animation'}}), 'animation');

console.log('project action test passed');
