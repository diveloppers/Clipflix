// GitHub Actions worker dispatch and run control.
//
// The worker runs on GitHub Actions instead of Vercel Sandbox. The job config
// is stored in Supabase Storage and only a short-lived signed URL is passed to
// GitHub, so provider API keys never appear in the workflow inputs. The
// workflow reads provider keys from GitHub Actions secrets at run time.
//
// Required environment:
//   GITHUB_WORKER_TOKEN   fine-grained token for this repo with Actions read+write
// Optional:
//   GITHUB_WORKER_REPO     default: diveloppers/Clipflix
//   GITHUB_WORKER_WORKFLOW default: worker.yml
//   GITHUB_WORKER_REF      default: main
//   WORKER_BACKEND         github (default) or vercel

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

// WORKER_BACKEND selects the compute backend. github is the default; vercel
// keeps the old Vercel Sandbox path for local development or a paid plan.
export function workerBackend() {
  const raw = String(process.env.WORKER_BACKEND || process.env.WORKER_MODE || '').trim().toLowerCase();
  if (raw === 'vercel' || raw === 'sandbox') return 'vercel';
  return 'github';
}

export function isGithubWorkerMode() {
  return workerBackend() === 'github';
}

// Store the job config in Supabase Storage and return a signed download URL.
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

function apiBase(repo) {
  return `https://api.github.com/repos/${repo}`;
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'clipflix-worker',
  };
}

function describeDispatchError(status, text, { repo, workflow, ref } = {}) {
  const body = String(text || '').trim().slice(0, 500);
  const where = `${repo || '?'} workflow=${workflow || '?'} ref=${ref || '?'}`;
  if (status === 401) return `GitHub dispatch failed (HTTP 401): bad or expired token. Check GITHUB_WORKER_TOKEN. ${body}`;
  if (status === 403) return `GitHub dispatch failed (HTTP 403): token missing Actions write access, SSO not authorized, or rate limited. Check GITHUB_WORKER_TOKEN permissions for ${where}. ${body}`;
  if (status === 404) return `GitHub dispatch failed (HTTP 404): workflow or repo not found. Confirm ${where} exists and the token can access the repo. ${body}`;
  if (status === 422) return `GitHub dispatch failed (HTTP 422): GitHub rejected the dispatch. Confirm the workflow file exists on ref "${ref || '?'}", has "on: workflow_dispatch", and inputs match. ${body}`;
  return `GitHub dispatch failed (HTTP ${status}) for ${where}: ${body}`;
}

function requireToken() {
  const cfg = githubWorkerConfig();
  if (!cfg.enabled) throw new Error('Missing GITHUB_WORKER_TOKEN (a GitHub token with Actions write access).');
  if (!/^[^/\s]+\/[^/\s]+$/.test(cfg.repo)) throw new Error('GITHUB_WORKER_REPO must look like owner/repo.');
  return cfg;
}

// Dispatch a workflow_dispatch run. Inputs must be strings.
export async function dispatchGithubWorker(inputs, { fetchImpl = fetch, attempts = 3, sleepFn = sleep } = {}) {
  const { token, repo, workflow, ref } = requireToken();
  const cleanInputs = {};
  for (const [key, value] of Object.entries(inputs || {})) {
    cleanInputs[key] = String(value ?? '');
  }
  const url = `${apiBase(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  let lastErr = null;
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { ...headers(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref, inputs: cleanInputs }),
      });
      if (r.status === 204) return { ok: true, repo, workflow, ref };
      const text = (await r.text().catch(() => '')).slice(0, 500);
      const err = new Error(describeDispatchError(r.status, text, { repo, workflow, ref }));
      err.status = r.status;
      err.body = text;
      // Retry transient server/rate-limit errors; fail fast on auth/input errors.
      const transient = r.status === 429 || r.status >= 500;
      if (!transient || attempt === attempts - 1) throw err;
      lastErr = err;
    } catch (e) {
      if (e && e.status && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
      if (attempt === attempts - 1) throw e;
    }
    await sleepFn(1000 * (attempt + 1));
  }
  throw lastErr || new Error('GitHub dispatch failed');
}

async function ghJson(path, { fetchImpl = fetch, method = 'GET' } = {}) {
  const { token, repo } = requireToken();
  const r = await fetchImpl(`${apiBase(repo)}${path}`, { method, headers: headers(token) });
  const text = await r.text().catch(() => '');
  if (!r.ok) {
    const err = new Error(`GitHub API ${method} ${path} failed (HTTP ${r.status}): ${text.slice(0, 300)}`);
    err.status = r.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Find the workflow run for a job. run-name in worker.yml contains the job id,
// which GitHub exposes as display_title. Retries because a just-dispatched run
// takes a few seconds to appear.
export async function findWorkflowRun(jobId, {
  fetchImpl = fetch,
  attempts = 10,
  delayMs = 2000,
  sleepFn = sleep,
  workflow,
} = {}) {
  const id = String(jobId || '').trim();
  if (!id) return null;
  const { workflow: defaultWorkflow } = requireToken();
  const wf = workflow || defaultWorkflow;
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
    try {
      // Primary: only workflow_dispatch runs for this workflow file.
      const data = await ghJson(`/actions/workflows/${encodeURIComponent(wf)}/runs?event=workflow_dispatch&per_page=30`, { fetchImpl });
      const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
      let hit = runs.find((run) => {
        const title = String(run.display_title || run.name || '');
        return title.includes(id);
      });
      // Fallback: some GitHub/indexing edge cases can hide a fresh dispatch run
      // from the event-filtered list briefly; scan recent runs for this workflow.
      if (!hit) {
        try {
          const all = await ghJson(`/actions/workflows/${encodeURIComponent(wf)}/runs?per_page=30`, { fetchImpl });
          const allRuns = Array.isArray(all?.workflow_runs) ? all.workflow_runs : [];
          hit = allRuns.find((run) => {
            const title = String(run.display_title || run.name || '');
            return title.includes(id);
          });
        } catch { /* best effort; primary listing already succeeded */ }
      }
      if (hit) return hit;
    } catch (e) {
      // A missing run or a transient API error is retried; the last error wins.
      if (attempt === attempts - 1) throw e;
    }
    if (attempt < attempts - 1) await sleepFn(delayMs);
  }
  return null;
}

export async function getWorkflowRun(runId, { fetchImpl = fetch } = {}) {
  if (!runId) throw new Error('Missing GitHub run id');
  return ghJson(`/actions/runs/${encodeURIComponent(runId)}`, { fetchImpl });
}

export async function getWorkflowRunJobs(runId, { fetchImpl = fetch } = {}) {
  if (!runId) throw new Error('Missing GitHub run id');
  const data = await ghJson(`/actions/runs/${encodeURIComponent(runId)}/jobs?per_page=50`, { fetchImpl });
  return Array.isArray(data?.jobs) ? data.jobs : [];
}

// A short plain-text log tail for a failed job. Best effort: logs may not be
// available yet, and the endpoint redirects to a signed download URL.
export async function getWorkflowJobLogTail(jobId, { fetchImpl = fetch, maxLines = 40, maxChars = 4000 } = {}) {
  if (!jobId) return '';
  const { token, repo } = requireToken();
  const r = await fetchImpl(`${apiBase(repo)}/actions/jobs/${encodeURIComponent(jobId)}/logs`, { headers: headers(token) });
  if (!r.ok) return '';
  const text = await r.text().catch(() => '');
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  return lines.slice(-Math.max(1, maxLines)).join('\n').slice(-Math.max(1, maxChars));
}

export async function cancelWorkflowRun(runId, { fetchImpl = fetch } = {}) {
  if (!runId) throw new Error('Missing GitHub run id');
  const { token, repo } = requireToken();
  const r = await fetchImpl(`${apiBase(repo)}/actions/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    headers: headers(token),
  });
  // 202 = cancellation accepted, 409 = run already finished.
  if (r.status === 202 || r.status === 409) return { ok: true, alreadyFinished: r.status === 409 };
  const text = (await r.text().catch(() => '')).slice(0, 300);
  throw new Error(`GitHub cancel failed (HTTP ${r.status}): ${text}`);
}
