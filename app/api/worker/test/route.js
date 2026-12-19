// "Test GitHub worker" from the Account page: dispatch a tiny test run that
// checks secret names (never values), tools, Chrome and Supabase write access.
// The GitHub token stays on the server.
import { userClient, bearer } from '../../../../lib/server';
import { dispatchGithubWorker, findWorkflowRun, getWorkflowJobLogTail, getWorkflowRun, getWorkflowRunJobs } from '../../../../lib/githubWorker.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const jobId = 'test-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  try {
    const dispatched = await dispatchGithubWorker({ mode: 'test', configUrl: '', jobId, stage: 'worker_test' });
    let run = null;
    let lookupError = '';
    try {
      run = await findWorkflowRun(jobId, { attempts: 5, delayMs: 1500 });
    } catch (e) {
      lookupError = String(e?.message || e).slice(0, 400);
    }
    return Response.json({
      ok: true,
      jobId,
      repo: dispatched.repo,
      workflow: dispatched.workflow,
      runId: run ? String(run.id) : '',
      runUrl: run ? String(run.html_url || '') : '',
      lookupError,
      message: lookupError
        ? `Test dispatched, but the run could not be looked up yet: ${lookupError}`
        : 'Test dispatched. The runner checks secrets (names only), Python, Node, FFmpeg, Chrome and Supabase write access.',
    });
  } catch (e) {
    return Response.json({ error: String(e?.message || e).slice(0, 500) }, { status: 500 });
  }
}

function parseTestLog(text) {
  const out = { result: '', missingSecrets: [], vcpus: '', supabaseMs: '', tools: {} };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\S*Z\s*/, '').trim();
    const missing = line.match(/MISSING_SECRETS:\s*(.*)$/);
    if (missing) out.missingSecrets = missing[1].split(',').map((s) => s.trim()).filter(Boolean);
    const result = line.match(/TEST_RESULT:\s*(.*)$/);
    if (result) out.result = result[1].trim();
    const vcpu = line.match(/VCPU:\s*(\d+)/);
    if (vcpu) out.vcpus = vcpu[1];
    const supa = line.match(/SUPABASE_WRITE_MS:\s*(\d+)/);
    if (supa) out.supabaseMs = supa[1];
    const tool = line.match(/TOOL:\s*([a-z]+)=(\S+)/i);
    if (tool) out.tools[tool[1]] = tool[2];
  }
  return out;
}

export async function GET(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const runId = String(new URL(req.url).searchParams.get('runId') || '');
  if (!runId) return Response.json({ error: 'Missing runId' }, { status: 400 });
  try {
    const run = await getWorkflowRun(runId);
    let jobs = [];
    let logTail = '';
    if (String(run.status) === 'completed' || String(run.status) === 'in_progress') {
      try { jobs = await getWorkflowRunJobs(runId); } catch { jobs = []; }
      const firstJob = jobs[0];
      if (firstJob?.id) logTail = await getWorkflowJobLogTail(firstJob.id, {maxLines: 200, maxChars: 20000}).catch(() => '');
    }
    const parsed = parseTestLog(logTail);
    return Response.json({
      ok: true,
      run: {
        id: String(run.id || runId),
        url: String(run.html_url || ''),
        status: String(run.status || ''),
        conclusion: String(run.conclusion || ''),
      },
      jobs: jobs.map((j) => ({name: j.name, conclusion: j.conclusion, steps: (j.steps || []).map((s) => ({name: s.name, conclusion: s.conclusion}))})),
      ...parsed,
      logTail: logTail.slice(-4000),
    });
  } catch (e) {
    return Response.json({ error: String(e?.message || e).slice(0, 500) }, { status: 500 });
  }
}
