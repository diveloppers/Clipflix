// Animation caption paging: a long script with no pauses must still produce
// short pages (2-4 words, about 1.5s), never one tiny block with everything.
import assert from 'node:assert/strict';
import {captionPages, planCaptions} from '../lib/animationPlan.mjs';

const narration = 'This is a very long narration with no real pauses at all and it keeps going for a while so the old pager would put every single word on one giant page';
const plan = {scenes: [{id: 's1', narration}]};
const tokens = planCaptions(plan, {offsetByScene: [0]});
const pages = captionPages(tokens, {minWords: 2, maxWords: 4, maxMs: 1500});

assert.ok(pages.length > 1, 'long narration must be split into many pages');
for (const page of pages) {
  const words = page.tokens.length;
  assert.ok(words >= 1 && words <= 4, 'page must have at most 4 words, got ' + words);
  assert.ok(page.durationMs <= 1500 + 400, 'page must be about 1.5s, got ' + page.durationMs);
}
// Every token appears exactly once and in order.
const flat = pages.flatMap((p) => p.tokens.map((t) => t.text));
assert.deepEqual(flat, tokens.map((t) => t.text));
// Most pages are the preferred 2-4 words.
const short = pages.filter((p) => p.tokens.length < 2).length;
assert.ok(short <= 1, 'at most one trailing one-word page');
console.log(`caption paging test passed (${pages.length} pages for ${tokens.length} words)`);
