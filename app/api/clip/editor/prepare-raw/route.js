import { userClient, bearer } from '../../../../../lib/server';
import { normalizePlan } from '../../../../../lib/clipPlan.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Create the clean low-resolution editor preview cut for an old clip.
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const projectId = String(body?.projectId || '');
  const clipId = String(body?.clipId || '');
  if (!projectId || !clipId) return Response.json({ error: 'Missing projectId or clipId' }, { status: 400 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const { data: project, error: pe } = await sb.from('projects').select('*').eq('id', projectId).eq('user_id', ud.user.id).maybeSingle();
  if (pe) return Response.json({ error: pe.message }, { status: 500 });
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
  const { data: clip, error: ce } = await sb.from('clips').select('*').eq('id', clipId).eq('project_id', projectId).maybeSingle();
  if (ce) return Response.json({ error: ce.message }, { status: 500 });
  if (!clip) return Response.json({ error: 'Clip not found' }, { status: 404 });
  const hasSource = Array.isArray(project.source_parts) && project.source_parts.length > 0;
  if (!hasSource) {
    return Response.json({ error: 'The source video was removed from storage. Upload the video again to prepare the editor preview.' }, { status: 400 });
  }
  const force = body.force === true;
  const clipPlan = body.clipPlan && typeof body.clipPlan === 'object' ? normalizePlan(body.clipPlan) : null;
  if ((clip.raw_path || clip.breakdown?.raw_path) && !force && !clipPlan) {
    return Response.json({ ok: true, alreadyPrepared: true, rawPath: clip.raw_path || clip.breakdown?.raw_path });
  }

  const { data: job, error: je } = await sb.from('jobs').insert({
    project_id: projectId,
    type: 'prepare_clip_raw',
    status: 'queued',
    progress: 0,
    stage: 'Queued editor preview preparation',
  }).select().single();
  if (je || !job) return Response.json({ error: je?.message || 'Could not create job' }, { status: 500 });
  try {
    const appUrl = new URL(req.url).origin;
    const r = await fetch(appUrl + '/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        projectId,
        jobId: job.id,
        clipId,
        stage: 'prepare_clip_raw',
        force,
        clipPlan,
      }),
    });
    const jj = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(jj.error || 'Could not start editor preview preparation');
    return Response.json({ ok: true, jobId: job.id });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    try { await sb.from('jobs').update({ status: 'failed', error: msg.slice(0, 500) }).eq('id', job.id); } catch {}
    return Response.json({ error: msg }, { status: 500 });
  }
}
