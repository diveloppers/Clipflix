// GitHub worker watcher. The app calls this every 15 seconds while a job is
// queued or running. It reads the GitHub run status (never the token) and
// writes a clear stage/error back to jobs/projects.
import { userClient, bearer } from '../../../../lib/server';
import { findWorkflowRun, getWorkflowJobLogTail, getWorkflowRun, getWorkflowRunJobs } from '../../../../lib/githubWorker.mjs';
import { githubRunInfo } from '../../../../lib/jobs.mjs';
import { evaluateWorkerState } from '../../../../lib/workerWatch.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;

async function runLookup(job) {
  const info = githubRunInfo(job);
  if (info.runId) return {runId: info.runId, runUrl: info.runUrl, lookupError: ''};
  try {
    const found = await findWorkflowRun(job.id, {attempts: 2, delayMs: 1000});
    if (found) return {runId: String(found.id), runUrl: String(found.html_url || ''), lookupError: ''};
    return {runId: '', runUrl: info.runUrl, lookupError: ''};
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 400);
    console.log('[worker/status] run lookup failed', JSON.stringify({jobId: job?.id, error: msg}));
    return {runId: '', runUrl: info.runUrl, lookupError: msg};
  }
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const jobId = String(body?.jobId || '');
  if (!jobId) return Response.json({ error: 'Missing jobId' }, { status: 400 });

  const { data: job, error: je } = await sb.from('jobs').select('*').eq('id', jobId).maybeSingle();
  if (je || !job) return Response.json({ error: 'Job not found' }, { status: 404 });

  const timings = (job.timings && typeof job.timings === 'object') ? {...job.timings} : {};
  const lookup = await runLookup(job);
  if (lookup.lookupError) timings.githubLookupError = lookup.lookupError;
  if (lookup.runId && String(timings.githubRunId || '') !== lookup.runId) {
    timings.githubRunId = lookup.runId;
    timings.githubRunUrl = lookup.runUrl || timings.githubRunUrl || '';
    delete timings.githubLookupError;
    try { await sb.from('jobs').update({timings}).eq('id', jobId); } catch { /* best effort */ }
  } else if (lookup.lookupError) {
    try { await sb.from('jobs').update({timings}).eq('id', jobId); } catch { /* best effort */ }
  }
  const withRun = {...job, timings};

  let run = null;
  let runJobs = [];
  let logTail = '';
  let runFetchError = '';
  if (lookup.runId) {
    try {
      run = await getWorkflowRun(lookup.runId);
    } catch (e) {
      runFetchError = String(e?.message || e).slice(0, 400);
      console.log('[worker/status] run fetch failed', JSON.stringify({jobId, runId: lookup.runId, error: runFetchError}));
      timings.githubLookupError = runFetchError;
    }
    if (run && String(run.status) === 'completed' && String(run.conclusion) !== 'success') {
      try { runJobs = await getWorkflowRunJobs(lookup.runId); } catch { /* best effort */ }
      const failedJob = runJobs.find((j) => j && j.conclusion && j.conclusion !== 'success' && j.conclusion !== 'skipped');
      if (failedJob?.id) logTail = await getWorkflowJobLogTail(failedJob.id).catch(() => '');
    }
  }

  const decision = evaluateWorkerState({job: withRun, run, jobs: runJobs, logTail, now: Date.now(), lookupError: lookup.lookupError || runFetchError});
  const mergedTimings = decision.timings ? {...timings, ...decision.timings} : timings;

  try {
    if (decision.action === 'runner_wait') {
      await sb.from('jobs').update({stage: decision.stage, timings: mergedTimings}).eq('id', jobId).neq('status', 'failed');
    } else if (decision.action === 'stale') {
      await sb.from('jobs').update({stage: decision.stage, timings: mergedTimings}).eq('id', jobId).neq('status', 'failed');
    } else if (decision.action === 'fail') {
      await sb.from('jobs').update({
        status: 'failed',
        stage: decision.stage,
        error: decision.error,
        timings: mergedTimings,
        updated_at: new Date().toISOString(),
      }).eq('id', jobId).neq('status', 'failed');
      await sb.from('projects').update({status: 'failed', error: decision.error}).eq('id', job.project_id);
    }
  } catch (e) {
    console.log('[worker/status] update failed', JSON.stringify({jobId, error: String(e?.message || e).slice(0, 200)}));
  }

  const runInfo = run ? {
    id: String(run.id || lookup.runId),
    url: String(run.html_url || lookup.runUrl || ''),
    status: String(run.status || ''),
    conclusion: String(run.conclusion || ''),
  } : {id: lookup.runId, url: lookup.runUrl, status: '', conclusion: ''};

  const lookupError = lookup.lookupError || runFetchError || '';
  return Response.json({
    ok: true,
    jobId,
    action: decision.action,
    stage: decision.stage || job.stage || '',
    message: decision.error || (lookupError ? `GitHub run lookup issue: ${lookupError}` : (decision.action === 'runner_wait' ? 'Waiting for a GitHub runner.' : (decision.action === 'stale' ? 'No heartbeat for 3 minutes.' : ''))),
    lookupError,
    run: runInfo,
  });
}
