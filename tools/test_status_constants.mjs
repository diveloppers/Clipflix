// Fails when a project/job/clip status string is written outside the shared
// constants module, or when the JS and Python constants drift apart.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_STATUSES, JOB_STATUSES, CLIP_STATUSES } from '../lib/statuses.mjs';

const root = path.resolve(import.meta.dirname, '..');
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git' ||
        entry.name === 'remotion-bundle' || entry.name === '__pycache__' || entry.name === '.artifacts') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|mjs|tsx|py)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = [...walk(path.join(root, 'app')), ...walk(path.join(root, 'lib')), ...walk(path.join(root, 'pipeline')), ...walk(path.join(root, 'remotion'))];
const allowed = new Set([...PROJECT_STATUSES, ...JOB_STATUSES, ...CLIP_STATUSES, 'idle', 'ok', 'error']);
const pattern = /(?:['"]?status['"]?\s*[:=]\s*['"]([a-z][a-z0-9_]+)['"])/g;
for (const file of files) {
  const rel = path.relative(root, file);
  if (rel === path.join('lib', 'statuses.mjs') || rel === path.join('pipeline', 'statuses.py')) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(pattern)) {
    const value = match[1];
    check(allowed.has(value), `${rel}: status '${value}' is not in lib/statuses.mjs`);
  }
}

// Python mirror must match the JS module exactly.
const py = fs.readFileSync(path.join(root, 'pipeline', 'statuses.py'), 'utf8');
const tupleFor = (name) => {
  const m = py.match(new RegExp(name + '\\s*=\\s*\\(([\\s\\S]*?)\\)'));
  if (!m) return null;
  return [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]);
};
check(JSON.stringify(tupleFor('PROJECT_STATUSES')) === JSON.stringify(PROJECT_STATUSES), 'pipeline/statuses.py PROJECT_STATUSES differs from lib/statuses.mjs');
check(JSON.stringify(tupleFor('JOB_STATUSES')) === JSON.stringify(JOB_STATUSES), 'pipeline/statuses.py JOB_STATUSES differs from lib/statuses.mjs');
check(JSON.stringify(tupleFor('CLIP_STATUSES')) === JSON.stringify(CLIP_STATUSES), 'pipeline/statuses.py CLIP_STATUSES differs from lib/statuses.mjs');

// pipeline.py inlines the same lists because it is copied alone into the sandbox.
const pipeline = fs.readFileSync(path.join(root, 'pipeline', 'pipeline.py'), 'utf8');
const inlineFor = (name) => {
  const m = pipeline.match(new RegExp('^' + name + '\\s*=\\s*\\(([\\s\\S]*?)\\)', 'm'));
  if (!m) return null;
  return [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]);
};
check(JSON.stringify(inlineFor('PROJECT_STATUSES')) === JSON.stringify(PROJECT_STATUSES), 'pipeline.py PROJECT_STATUSES differs from lib/statuses.mjs');
check(JSON.stringify(inlineFor('JOB_STATUSES')) === JSON.stringify(JOB_STATUSES), 'pipeline.py JOB_STATUSES differs from lib/statuses.mjs');
check(JSON.stringify(inlineFor('CLIP_STATUSES')) === JSON.stringify(CLIP_STATUSES), 'pipeline.py CLIP_STATUSES differs from lib/statuses.mjs');

if (failures.length) {
  console.error('status constants test FAILED');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log(`status constants test passed (${files.length} files scanned)`);
