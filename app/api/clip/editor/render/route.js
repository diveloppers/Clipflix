import { userClient, bearer } from '../../../../../lib/server';
import { normalizePlan, estimateRenderSeconds, formatEstimate } from '../../../../../lib/clipPlan.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;
const SANDBOX_LIMIT_SECONDS = 45 * 60;

// Regenerate one clip from the edited plan. The old clip stays untouched until
// the sandbox render succeeds and the atomic swap in the pipeline completes.
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const projectId = String(body?.projectId || '');
  const clipId = String(body?.clipId || '');
  if (!projectId || !clipId) return Response.json({ error: 'Missing projectId or clipId' }, { status: 400 });
  const plan = normalizePlan(body.plan);
  if (!(plan.trim.end > plan.trim.start)) return Response.json({ error: 'Invalid trim range.' }, { status: 400 });

  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const { data: project, error: pe } = await sb.from('projects').select('*').eq('id', projectId).eq('user_id', ud.user.id).maybeSingle();
  if (pe) return Response.json({ error: pe.message }, { status: 500 });
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
  const { data: clip, error: ce } = await sb.from('clips').select('*').eq('id', clipId).eq('project_id', projectId).maybeSingle();
  if (ce) return Response.json({ error: ce.message }, { status: 500 });
  if (!clip) return Response.json({ error: 'Clip not found' }, { status: 404 });

  const durationSeconds = plan.trim.end - plan.trim.start;
  const estimate = estimateRenderSeconds({durationSeconds, engine: plan.engine, formats: 1});
  if (estimate > SANDBOX_LIMIT_SECONDS || durationSeconds > 180) {
    return Response.json({ error: `This edit would take about ${formatEstimate(estimate)}, over the 45 minute sandbox limit. Shorten the clip or choose Fast.` }, { status: 400 });
  }

  const previousStatus = project.status || 'done';
  const previousClipStatus = clip.status || 'ready';
  const { data: job, error: je } = await sb.from('jobs').insert({
    project_id: projectId,
    type: 'clip_editor_render',
    status: 'queued',
    progress: 0,
    stage: 'Queued single-clip editor render',
  }).select().single();
  if (je || !job) return Response.json({ error: je?.message || 'Could not create job' }, { status: 500 });

  try {
    // Save the full plan before rendering so any retry is reproducible.
    const { error: se } = await sb.from('clips').update({
      plan,
      status: 'rendering',
      error: null,
    }).eq('id', clipId);
    if (se) throw se;
    await sb.from('projects').update({ status: 'rendering' }).eq('id', projectId);

    const appUrl = new URL(req.url).origin;
    const r = await fetch(appUrl + '/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        projectId,
        jobId: job.id,
        clipId,
        stage: 'clip_editor_render',
        clipPlan: plan,
      }),
    });
    const jj = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(jj.error || 'Could not start clip render');
    return Response.json({ ok: true, jobId: job.id, estimateSeconds: estimate, estimateText: formatEstimate(estimate) });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    try { await sb.from('jobs').update({ status: 'failed', error: msg.slice(0, 500) }).eq('id', job.id); } catch {}
    try { await sb.from('clips').update({ status: previousClipStatus, error: msg.slice(0, 500) }).eq('id', clipId); } catch {}
    try { await sb.from('projects').update({ status: previousStatus }).eq('id', projectId); } catch {}
    return Response.json({ error: msg }, { status: 500 });
  }
}
