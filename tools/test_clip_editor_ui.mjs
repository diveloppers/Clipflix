import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const editor = read('app/components/ClipEditor.js');
const project = read('app/project/[id]/page.js');
const prepareRaw = read('app/api/clip/editor/prepare-raw/route.js');
const planRoute = read('app/api/clip/editor/plan/route.js');
const start = read('app/api/start/route.js');

test('every clip card has an Edit button wired to the full-screen editor', () => {
  assert.match(project, /onEdit=\{\(c\) => setEditingClip\(c\)\}/);
  assert.match(project, /<ClipsTab[^>]*onEdit=\{\(c\) => setEditingClip\(c\)\}/);
  assert.match(project, /onClick=\{\(\) => onEdit\(c\)\}>Edit</);
  assert.match(project, /<ClipEditor[\s\S]*projectId=\{id\}[\s\S]*clip=\{editingClip\}/);
  assert.match(project, /dynamic\(\(\) => import\('\.\.\/\.\.\/components\/ClipEditor'\)/);
});

test('editor previews the clean raw cut with the Remotion Player', () => {
  assert.match(editor, /from '@remotion\/player'/);
  assert.match(editor, /import \{ ClipAnimated \}/);
  assert.match(editor, /createSignedUrl\(rawPath, 3600\)/);
  assert.match(editor, /sourceUrl: rawUrl/);
  assert.match(editor, /Prepare editor/);
  assert.match(editor, /The source video was removed from storage/);
});

test('editor has trim nudge, timeline, word edits, merge/split, translate and reset/save/render', () => {
  assert.match(editor, /-1s|-0\.1|\+0\.1|\+1s/);
  assert.match(editor, /aria-label='Trim start'/);
  assert.match(editor, /aria-label='Trim end'/);
  assert.match(editor, /setWordText/);
  assert.match(editor, /const splitLine/);
  assert.match(editor, /const mergeLine/);
  assert.match(editor, /Translate captions/);
  assert.match(editor, /Save draft/);
  assert.match(editor, /Reset/);
  assert.match(editor, /Regenerate clip/);
  assert.match(editor, /The old file stays until the new one is verified/);
});

test('editor shows render estimate, 45-minute limit and exact job errors', () => {
  assert.match(editor, /formatEstimate\(estimateSeconds\)/);
  assert.match(editor, /Sandbox jobs stop at 45 minutes/);
  assert.match(editor, /throw new Error\(job\.error \|\| 'The cloud job failed\.'\)/);
  assert.match(editor, /setError\(e\.message \|\| String\(e\)\)/);
});

test('preview cut can be refreshed for edited trim ranges', () => {
  assert.match(prepareRaw, /clipPlan && typeof body\.clipPlan === 'object'/);
  assert.match(prepareRaw, /force = body\.force === true/);
  assert.match(prepareRaw, /clipPlan,/);
  assert.match(start, /clipPlan && typeof clipPlan === 'object'/);
  assert.match(start, /force: force === true/);
  assert.match(planRoute, /overlayDefaults,/);
});

test('project page exposes per-project overlay defaults with live preview', () => {
  assert.match(project, /function ProjectOverlayDefaults/);
  assert.match(project, /overlayDefaults: projectOverlay/);
  assert.match(project, /saveProjectOverlay/);
  assert.match(project, /<RemotionPreview[\s\S]*captionPositionY=\{cfg\.captionY\}/);
  assert.match(project, /CAPTION_Y_PRESETS\.map/);
  assert.match(project, /Use account defaults/);
});
