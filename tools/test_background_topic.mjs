// Backgrounds must fit the topic; off-topic picks are replaced.
import assert from 'node:assert/strict';
import {backgroundForTopic, BACKGROUND_IDS} from '../remotion/animation/vocab.mjs';
import {safeAnimationPlan} from '../lib/animationSchema.mjs';

assert.equal(backgroundForTopic('kitchen', 'How video games work'), 'whiteboard');
assert.equal(backgroundForTopic('kitchen', 'A cooking recipe for pasta'), 'kitchen');
assert.equal(backgroundForTopic('kitchen', 'The science of black holes in space'), 'abstract_gradient');
assert.equal(backgroundForTopic('office', 'My daily morning routine at home'), 'abstract_gradient');
assert.ok(['abstract_gradient', 'whiteboard'].includes(backgroundForTopic('kitchen', 'A general idea with no keywords')));
assert.ok(BACKGROUND_IDS.includes(backgroundForTopic('nope', 'anything')));

const raw = {
  version: 1, title: 'Games', style: 'stickman', format: '9:16', targetSeconds: 30,
  scenes: Array.from({length: 5}, (_, i) => ({
    narration: `Scene ${i + 1} explains how video games are made.`,
    background: 'kitchen',
    characters: [{character: 'milo', pose: 'talk', emotion: 'happy'}],
  })),
};
const {plan} = safeAnimationPlan(raw, {sourceText: 'How video games work', style: 'stickman', format: '9:16', targetSeconds: 30});
for (const scene of plan.scenes) {
  assert.notEqual(scene.background, 'kitchen', 'off-topic kitchen background must be replaced');
}
console.log('background topic test passed');
