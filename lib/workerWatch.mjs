// Pure decision logic for the GitHub worker watcher. The API route loads the
// job/run data and applies the returned update; tests exercise this directly.
import { HEARTBEAT_STALE_MS, QUEUED_GRACE_MS, RUNNER_WAIT_WARN_MS, isQueuedOnGithub, jobHeartbeatMs, jobUpdatedMs } from './jobs.mjs';

function runCreatedMs(run) {
  const t = new Date(run?.run_started_at || run?.created_at || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

function cleanLine(line) {
  return String(line || '')
    .replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/, '')
    .replace(/^##\[(error|warning|notice)\]\s*/i, '')
    .trim();
}

// Pick the most useful short error from the job/step names and the log tail.
export function summarizeFailure(jobs = [], logTail = '') {
  const failedJob = (jobs || []).find((j) => j && j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped') || null;
  const failedStep = failedJob && Array.isArray(failedJob.steps)
    ? failedJob.steps.find((s) => s && s.conclusion && s.conclusion !== 'success' && s.conclusion !== 'skipped')
    : null;
  const lines = String(logTail || '').split(/\r?\n/).map(cleanLine).filter(Boolean);
  const errorLine = [...lines].reverse().find((l) => /error|failed|fatal|exception|missing/i.test(l)) || lines[lines.length - 1] || '';
  const bits = [];
  if (failedJob?.name) bits.push('job "' + failedJob.name + '"');
  if (failedStep?.name) bits.push('step "' + failedStep.name + '"');
  let reason = bits.length ? 'GitHub run failed in ' + bits.join(' at ') + '.' : 'GitHub run failed.';
  if (errorLine) reason += ' ' + errorLine.slice(0, 300);
  return reason.slice(0, 800);
}

// Returns one of:
//   {action:'wait'}                          nothing to change yet
//   {action:'runner_wait', stage}            queued and waiting for a runner
//   {action:'stale', stage, timings}         in progress with no heartbeat
//   {action:'fail', stage, error, timings}   run failed/cancelled or never started
//   {action:'done'}                          run succeeded (worker updates the job)
//   {action:'in_progress'}                   healthy run
export function evaluateWorkerState({ job, run = null, jobs = [], logTail = '', now = Date.now(), lookupError = '' } = {}) {
  const timings = (job && job.timings && typeof job.timings === 'object') ? job.timings : {};
  const runUrl = String(run?.html_url || timings.githubRunUrl || '');
  const runLink = runUrl ? ' Run: ' + runUrl : '';
  const lookupNote = String(lookupError || timings.githubLookupError || '').trim();
  const lookupSuffix = lookupNote ? ' Last GitHub API check: ' + lookupNote : '';
  const status = String(run?.status || '');
  const conclusion = String(run?.conclusion || '');

  if (!run) {
    // Only a queued GitHub job can be declared never-started here. Sandbox jobs
    // are left alone.
    if (isQueuedOnGithub(job) && String(job?.status || '') !== 'failed' && (now - jobUpdatedMs(job)) > QUEUED_GRACE_MS) {
      return {
        action: 'fail',
        stage: 'GitHub worker did not start',
        error: ('GitHub worker did not start (no run found after 3 minutes).' + runLink + lookupSuffix).slice(0, 1000),
      };
    }
    return {action: 'wait', lookupError: lookupNote};
  }

  if (status === 'queued' || status === 'waiting' || status === 'pending') {
    const queuedMs = now - (runCreatedMs(run) || now);
    if (queuedMs > QUEUED_GRACE_MS && !timings.workerStartedAt) {
      return {
        action: 'fail',
        stage: 'GitHub worker did not start',
        error: ('GitHub worker did not start after 3 minutes in the runner queue.' + runLink).slice(0, 800),
        timings: {...timings, githubRunnerWaitMs: Math.round(queuedMs)},
      };
    }
    if (queuedMs > RUNNER_WAIT_WARN_MS) {
      return {
        action: 'runner_wait',
        stage: 'Waiting for a GitHub runner',
        timings: {...timings, githubRunnerWaitMs: Math.round(queuedMs)},
      };
    }
    return {action: 'wait'};
  }

  if (status === 'completed') {
    if (conclusion === 'success') return {action: 'done', runUrl};
    if (['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required'].includes(conclusion)) {
      const message = conclusion === 'cancelled'
        ? ('GitHub run was cancelled.' + runLink)
        : summarizeFailure(jobs, logTail) + runLink;
      return {
        action: 'fail',
        stage: conclusion === 'cancelled' ? 'Cancelled' : 'GitHub worker failed',
        error: message.slice(0, 1000),
        timings: {...timings, githubConclusion: conclusion},
      };
    }
    return {action: 'wait'};
  }

  if (status === 'in_progress') {
    const heartbeat = jobHeartbeatMs(job);
    if (heartbeat && (now - heartbeat) > HEARTBEAT_STALE_MS) {
      return {
        action: 'stale',
        stage: 'No heartbeat for 3 minutes',
        timings: {...timings, githubStaleAt: new Date(now).toISOString()},
      };
    }
    return {action: 'in_progress', runUrl};
  }

  return {action: 'wait'};
}
