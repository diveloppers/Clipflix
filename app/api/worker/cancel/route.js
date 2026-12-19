// Cancel a running GitHub worker job from the app. The GitHub token stays on
// the server; the browser only sees the resulting job state.
import { userClient, bearer } from '../../../../lib/server';
import { cancelWorkflowRun } from '../../../../lib/githubWorker.mjs';
import { githubRunInfo } from '../../../../lib/jobs.mjs';

export const runtime = 'nodejs';
export const maxDuration = 60;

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

  const info = githubRunInfo(job);
  let github = { skipped: true };
  if (info.runId) {
    try {
      github = await cancelWorkflowRun(info.runId);
    } catch (e) {
      // The local state is still cancelled; report the GitHub reason without secrets.
      github = { error: String(e?.message || e).slice(0, 300) };
    }
  }

  const message = 'Cancelled by you. Tap Retry when you are ready to run it again.';
  const timings = {...(job.timings && typeof job.timings === 'object' ? job.timings : {}), cancelledAt: new Date().toISOString()};
  await sb.from('jobs').update({
    status: 'failed',
    stage: 'Cancelled',
    error: message,
    timings,
    updated_at: new Date().toISOString(),
  }).eq('id', jobId).neq('status', 'failed');
  if (job.project_id) await sb.from('projects').update({error: message}).eq('id', job.project_id);

  return Response.json({ ok: true, jobId, github, message, runUrl: info.runUrl || '' });
}
