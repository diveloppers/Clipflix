// GitHub Actions worker dispatch.
//
// When WORKER_MODE=github, /api/start hands the job to a GitHub Actions
// workflow instead of creating a Vercel Sandbox. The workflow checks out this
// repository, downloads the job config from Supabase Storage through a
// short-lived signed URL, and runs the same pipeline.py (or the Remotion
// render script) on the runner.
//
// Required environment:
//   WORKER_MODE=github
//   GITHUB_WORKER_TOKEN   token with Actions: write (classic: repo scope)
// Optional:
//   GITHUB_WORKER_REPO     default: diveloppers/Clipflix
//   GITHUB_WORKER_WORKFLOW default: worker.yml
//   GITHUB_WORKER_REF      default: main

const DEFAULT_REPO = 'diveloppers/Clipflix';
const DEFAULT_WORKFLOW = 'worker.yml';
const DEFAULT_REF = 'main';

export function githubWorkerConfig() {
  const token = String(process.env.GITHUB_WORKER_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  const repo = String(process.env.GITHUB_WORKER_REPO || '').trim() || DEFAULT_REPO;
  const workflow = String(process.env.GITHUB_WORKER_WORKFLOW || '').trim() || DEFAULT_WORKFLOW;
  const ref = String(process.env.GITHUB_WORKER_REF || '').trim() || DEFAULT_REF;
  return { token, repo, workflow, ref, enabled: !!token };
}

export function isGithubWorkerMode() {
  return String(process.env.WORKER_MODE || '').trim().toLowerCase() === 'github';
}

// Store the job config in Supabase Storage and return a signed download URL.
// The URL is the only thing passed to GitHub, so API keys never appear in the
// Actions event payload or the workflow inputs.
export async function putWorkerConfig(sb, path, config, { bucket = 'sources', ttl = 6 * 60 * 60 } = {}) {
  const body = JSON.stringify(config);
  const { error } = await sb.storage
    .from(bucket)
    .upload(path, new Blob([body], { type: 'application/json' }), { contentType: 'application/json', upsert: true });
  if (error) throw new Error('Could not upload worker config: ' + error.message);
  const { data, error: signError } = await sb.storage.from(bucket).createSignedUrl(path, ttl);
  if (signError || !data?.signedUrl) {
    throw new Error('Could not sign worker config: ' + (signError?.message || 'no signed URL'));
  }
  return data.signedUrl;
}

// Dispatch a workflow_dispatch run. Inputs must be strings.
export async function dispatchGithubWorker(inputs, { fetchImpl = fetch } = {}) {
  const { token, repo, workflow, ref, enabled } = githubWorkerConfig();
  if (!enabled) {
    throw new Error('Missing GITHUB_WORKER_TOKEN (a GitHub token with Actions write access).');
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('GITHUB_WORKER_REPO must look like owner/repo.');
  }
  const cleanInputs = {};
  for (const [key, value] of Object.entries(inputs || {})) {
    cleanInputs[key] = String(value ?? '');
  }
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'clipflix-worker',
    },
    body: JSON.stringify({ ref, inputs: cleanInputs }),
  });
  if (r.status === 204) return { ok: true, repo, workflow, ref };
  const text = (await r.text().catch(() => '')).slice(0, 500);
  throw new Error(`GitHub dispatch failed (HTTP ${r.status}): ${text}`);
}
