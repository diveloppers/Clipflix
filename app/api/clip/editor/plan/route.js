import { userClient, bearer } from '../../../../../lib/server';
import { normalizePlan, buildInitialPlan, estimateRenderSeconds, formatEstimate } from '../../../../../lib/clipPlan.mjs';

export const runtime = 'nodejs';

async function loadContext(req, body) {
  const token = bearer(req);
  if (!token) return { error: 'Not signed in', status: 401 };
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return { error: 'Not signed in', status: 401 };
  const projectId = String(body?.projectId || '');
  const clipId = String(body?.clipId || '');
  if (!projectId || !clipId) return { error: 'Missing projectId or clipId', status: 400 };
  const { data: project, error: pe } = await sb.from('projects').select('*').eq('id', projectId).eq('user_id', ud.user.id).maybeSingle();
  if (pe) return { error: pe.message, status: 500 };
  if (!project) return { error: 'Project not found', status: 404 };
  const { data: clip, error: ce } = await sb.from('clips').select('*').eq('id', clipId).eq('project_id', projectId).maybeSingle();
  if (ce) return { error: ce.message, status: 500 };
  if (!clip) return { error: 'Clip not found', status: 404 };
  return { sb, user: ud.user, project, clip };
}

// Load the plan: saved clips.plan if present, otherwise build from AI output.
export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const ctx = await loadContext(req, body);
  if (ctx.error) return Response.json({ error: ctx.error }, { status: ctx.status });
  const { sb, user, project, clip } = ctx;
  const { data: settingsRow } = await sb.from('settings').select('overlay_defaults').eq('user_id', user.id).maybeSingle();
  const overlayDefaults = (settingsRow && settingsRow.overlay_defaults && typeof settingsRow.overlay_defaults === 'object') ? settingsRow.overlay_defaults : {};
  const saved = clip.plan && typeof clip.plan === 'object' ? clip.plan : null;
  if (saved) {
    const plan = normalizePlan(saved);
    const dur = Math.max(0, plan.trim.end - plan.trim.start);
    const seconds = estimateRenderSeconds({durationSeconds: dur, engine: plan.engine, formats: 1});
    return Response.json({
      ok: true,
      plan,
      saved: true,
      rawPath: clip.raw_path || clip.breakdown?.raw_path || '',
      renderVersion: Number(clip.render_version) || 1,
      editedAt: clip.edited_at || null,
      hasSource: Array.isArray(project.source_parts) && project.source_parts.length > 0,
      estimateSeconds: seconds,
      estimateText: formatEstimate(seconds),
      overlayDefaults,
    });
  }
  const { data: tr } = await sb.from('transcripts').select('words').eq('project_id', project.id).maybeSingle();
  const words = Array.isArray(tr?.words) ? tr.words : [];
  const fmt = String(body.format || Object.keys(clip.outputs || {})[0] || project.output_formats?.[0] || '9:16');
  const engine = clip.engine === 'remotion' ? 'remotion' : 'ffmpeg';
  const plan = buildInitialPlan({clip, words, projectOptions: project.options || {}, overlayDefaults, format: fmt, engine});
  const dur = Math.max(0, plan.trim.end - plan.trim.start);
  const seconds = estimateRenderSeconds({durationSeconds: dur, engine: plan.engine, formats: 1});
  return Response.json({
    ok: true,
    plan,
    saved: false,
    rawPath: clip.raw_path || clip.breakdown?.raw_path || '',
    renderVersion: Number(clip.render_version) || 1,
    editedAt: clip.edited_at || null,
    hasSource: Array.isArray(project.source_parts) && project.source_parts.length > 0,
    estimateSeconds: seconds,
    estimateText: formatEstimate(seconds),
    overlayDefaults,
  });
}
