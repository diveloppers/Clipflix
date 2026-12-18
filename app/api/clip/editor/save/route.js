import { userClient, bearer } from '../../../../../lib/server';
import { normalizePlan } from '../../../../../lib/clipPlan.mjs';

export const runtime = 'nodejs';

// Save draft only (no render). Reset also clears the saved plan back to AI version.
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
  const { data: clip, error: ce } = await sb.from('clips').select('id,project_id').eq('id', clipId).eq('project_id', projectId).maybeSingle();
  if (ce) return Response.json({ error: ce.message }, { status: 500 });
  if (!clip) return Response.json({ error: 'Clip not found' }, { status: 404 });

  if (body.reset === true) {
    const { error } = await sb.from('clips').update({ plan: null, edited_at: null }).eq('id', clipId);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true, reset: true });
  }

  const plan = normalizePlan(body.plan);
  const { error } = await sb.from('clips').update({ plan, edited_at: new Date().toISOString() }).eq('id', clipId);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true, plan, saved: true });
}
