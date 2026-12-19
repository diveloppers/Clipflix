// The GitHub job config must never contain provider API keys, and the
// dispatch must pass the config path so the workflow can delete it.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const start = read('app/api/start/route.js');

assert.match(start, /Provider API keys are injected from GitHub Actions secrets/);
for (const key of ['groqKey', 'openrouterKey', 'deepseekKey', 'elevenlabsKey', 'cloudflareAccountId', 'cloudflareApiToken']) {
  assert.ok(start.includes("'" + key + "'"), 'start route strips ' + key);
}
assert.match(start, /delete cfg\[key\]/);
assert.match(start, /configPath,[\s\S]{0,120}projectId/);
assert.match(start, /githubRunId/);
assert.match(start, /githubRunUrl/);

const workflow = read('.github/workflows/worker.yml');
for (const secret of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'ELEVENLABS_API_KEY', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']) {
  assert.ok(workflow.includes('secrets.' + secret), 'workflow reads ' + secret);
}
assert.match(workflow, /run-name: worker/);
assert.match(workflow, /timeout-minutes: 60/);
assert.match(workflow, /group: worker-\$\{\{ inputs\.jobId \|\| github\.run_id \}\}/);
assert.match(workflow, /cancel-in-progress: false/);
assert.match(workflow, /Delete job config/);
assert.match(workflow, /if: always\(\)/);
// Secrets are never echoed: only names are printed.
assert.doesNotMatch(workflow, /echo[^\n]*(secrets\.|SUPABASE_SERVICE_ROLE_KEY\b|GROQ_API_KEY\b)/);

console.log('worker config secrets test passed');
