// A running job is healthy only while it keeps updating `updated_at` (or a
// worker heartbeat). Older rows are stale: they must never block new work,
// deletion, or a retry.
import { isGithubWorkerMode } from './githubWorker.mjs';

export const STALE_JOB_MS = 5 * 60 * 1000;
// Kept for compatibility with older callers/docs. The guard now uses the
// heartbeat rules below instead of a long GitHub-only window.
export const GITHUB_STALE_JOB_MS = 30 * 60 * 1000;
// A freshly queued GitHub run may wait a short while for a runner.
export const QUEUED_GRACE_MS = 3 * 60 * 1000;
// After this long without a runner the UI explains the wait.
export const RUNNER_WAIT_WARN_MS = 90 * 1000;
// In-progress run with no heartbeat for this long is marked stale.
export const HEARTBEAT_STALE_MS = 3 * 60 * 1000;

export function staleJobMs() {
  return isGithubWorkerMode() ? GITHUB_STALE_JOB_MS : STALE_JOB_MS;
}

export function jobUpdatedMs(job) {
  const updated = new Date(job?.updated_at || 0).getTime();
  return Number.isFinite(updated) ? updated : 0;
}

export function isFreshJob(job, now = Date.now()) {
  const updated = jobUpdatedMs(job);
  return updated > 0 && (now - updated) <= STALE_JOB_MS;
}

export function isQueuedOnGithub(job) {
  const stage = String(job?.stage || '');
  return /queued on github worker/i.test(stage) || (String(job?.status || '') === 'queued');
}

// The latest heartbeat: the worker's first step writes workerStartedAt into
// jobs.timings, and every later progress update touches updated_at.
export function jobHeartbeatMs(job) {
  const timings = (job && job.timings && typeof job.timings === 'object') ? job.timings : {};
  const started = Number(timings.workerStartedAt || 0);
  const updated = jobUpdatedMs(job);
  return Math.max(updated, Number.isFinite(started) ? started : 0);
}

// The one-running-job guard counts a job only when it has a heartbeat in the
// last 5 minutes, or when it is a queued job younger than 3 minutes.
export function isJobBlocking(job, now = Date.now()) {
  if (!job) return false;
  const status = String(job.status || '');
  if (status === 'done' || status === 'failed') return false;
  const age = now - jobUpdatedMs(job);
  if (isQueuedOnGithub(job)) {
    const timings = (job && job.timings && typeof job.timings === 'object') ? job.timings : {};
    // Before the worker starts, only the 3 minute queue grace counts.
    if (!Number(timings.workerStartedAt || 0)) return age <= QUEUED_GRACE_MS;
    return (now - jobHeartbeatMs(job)) <= STALE_JOB_MS;
  }
  return age <= STALE_JOB_MS;
}

// A queued GitHub job that never started: no worker heartbeat after 3 minutes.
export function queuedWithoutStart(job, now = Date.now()) {
  if (!isQueuedOnGithub(job)) return false;
  const timings = (job && job.timings && typeof job.timings === 'object') ? job.timings : {};
  if (Number(timings.workerStartedAt || 0) > 0) return false;
  return (now - jobUpdatedMs(job)) > QUEUED_GRACE_MS;
}

export function githubRunInfo(job) {
  const timings = (job && job.timings && typeof job.timings === 'object') ? job.timings : {};
  return {
    runId: timings.githubRunId ? String(timings.githubRunId) : '',
    runUrl: timings.githubRunUrl ? String(timings.githubRunUrl) : '',
    dispatchedAt: Number(timings.githubDispatchedAt || 0) || 0,
    workerStartedAt: Number(timings.workerStartedAt || 0) || 0,
  };
}

export function guardMessage(job, projectTitle = '') {
  const name = String(projectTitle || '').trim() || ('project ' + String(job?.project_id || '').slice(0, 8));
  const stage = String(job?.stage || job?.status || 'running');
  const run = githubRunInfo(job);
  const link = run.runUrl ? ' Run: ' + run.runUrl : '';
  return `Another job is already running: ${name} (${stage}). Wait for it to finish or cancel it.${link}`;
}
