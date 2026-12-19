// A running job is healthy only while it keeps updating `updated_at`.
// Older rows are stale: they must never block new work or deletion.
import { isGithubWorkerMode } from './githubWorker.mjs';

export const STALE_JOB_MS = 5 * 60 * 1000;
// GitHub runners can sit in a queue before the worker starts.
export const GITHUB_STALE_JOB_MS = 30 * 60 * 1000;

export function staleJobMs() {
  return isGithubWorkerMode() ? GITHUB_STALE_JOB_MS : STALE_JOB_MS;
}

export function isFreshJob(job, now = Date.now()) {
  const updated = new Date(job?.updated_at || 0).getTime();
  return Number.isFinite(updated) && (now - updated) <= staleJobMs();
}
