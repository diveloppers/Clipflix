import { userClient, bearer } from '../../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 300;

const ALLOWED_FORMATS = ['9:16', '1:1', '4:5', '16:9'];
const REMOTION_MAX_SECONDS = 180;

// Re-render ONLY one clip with the other engine, reusing the saved plan.
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const projectId = body && body.projectId ? String(body.projectId) : '';
  const clipId = body && body.clipId ? String(body.clipId) : '';
  const engine = body && (body.engine === 'remotion' || body.engine === 'ffmpeg') ? body.engine : '';
  if (!projectId || !clipId || !engine) {
    return Response.json({ error: 'Missing projectId, clipId or engine' }, { status: 400 });
  }

  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const { data: project, error: pe } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (pe) return Response.json({ error: pe.message }, { status: 500 });
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });

  const { data: clip, error: ce } = await sb.from('clips').select('*').eq('id', clipId).eq('project_id', projectId).maybeSingle();
  if (ce) return Response.json({ error: ce.message }, { status: 500 });
  if (!clip) return Response.json({ error: 'Clip not found' }, { status: 404 });
  if (clip.kind === 'story') {
    return Response.json({ error: 'Story videos are re-rendered from the Story Studio options.' }, { status: 400 });
  }

  const cs = Number(clip.start_seconds != null ? clip.start_seconds : (clip.start_sec || 0)) || 0;
  const ce2 = Number(clip.end_seconds != null ? clip.end_seconds : (clip.end_sec || 0)) || 0;
  if (!(ce2 > cs)) return Response.json({ error: 'This clip has invalid timing.' }, { status: 400 });
  if (engine === 'remotion' && (ce2 - cs) > REMOTION_MAX_SECONDS) {
    return Response.json({ error: 'Animated rendering is only available for clips up to 3 minutes.' }, { status: 400 });
  }
  const hasParts = Array.isArray(project.source_parts) && project.source_parts.length > 0;
  if (!hasParts) {
    return Response.json({ error: 'The stored source video is missing. Upload the video again to re-render.' }, { status: 400 });
  }

  const previousStatus = project.status || 'done';
  const previousClipStatus = clip.status || 'ready';
  const jobType = engine === 'remotion' ? 'rerender_clip_remotion' : 'render_clip_fallback';
  const { data: job, error: je } = await sb.from('jobs').insert({
    project_id: projectId,
    type: jobType,
    status: 'queued',
    progress: 0,
    stage: engine === 'remotion' ? 'Queued animated clip re-render' : 'Queued fast clip re-render',
  }).select().single();
  if (je || !job) return Response.json({ error: (je && je.message) || 'Could not create job' }, { status: 500 });

  try {
    if (engine === 'ffmpeg') {
      const { data: trow } = await sb.from('transcripts').select('language,words').eq('project_id', projectId).maybeSingle();
      const rawWords = trow && Array.isArray(trow.words) ? trow.words : [];
      const fallbackWords = [];
      for (const w of rawWords) {
        if (!w || typeof w !== 'object') continue;
        const s = Number(w.s != null ? w.s : (w.start || 0));
        const e = Number(w.e != null ? w.e : (w.end || 0));
        if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
        if (s < cs - 0.05 || e > ce2 + 0.05) continue;
        fallbackWords.push({ w: String(w.w != null ? w.w : (w.word || '')), s, e });
      }
      const outputs = clip.outputs && typeof clip.outputs === 'object' ? clip.outputs : {};
      let formats = Object.keys(outputs).filter((f) => ALLOWED_FORMATS.includes(f));
      if (!formats.length) {
        const pf = Array.isArray(project.output_formats) ? project.output_formats.filter((f) => ALLOWED_FORMATS.includes(f)) : [];
        formats = pf.length ? pf : ['9:16'];
      }
      const specs = formats.map((fmt) => ({
        clipId,
        index: 0,
        format: fmt,
        props: {
          clipStart: cs,
          clipEnd: ce2,
          hookText: String(clip.hook || clip.hook_text || '').slice(0, 300),
          format: fmt,
        },
        fallbackWords,
      }));
      const opts = project.options && typeof project.options === 'object' ? { ...project.options } : {};
      opts.remotionFallback = { specs, warnings: [] };
      const { error: pe2 } = await sb.from('projects').update({ options: opts, status: 'rendering' }).eq('id', projectId);
      if (pe2) throw pe2;
    } else {
      const { error: pe2 } = await sb.from('projects').update({ status: 'rendering' }).eq('id', projectId);
      if (pe2) throw pe2;
    }
    const { error: ce3 } = await sb.from('clips').update({ status: 'rendering', error: null }).eq('id', clipId);
    if (ce3) throw ce3;

    const appUrl = new URL(req.url).origin;
    const r = await fetch(appUrl + '/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        projectId,
        jobId: job.id,
        clipId,
        stage: engine === 'remotion' ? 'rerender_clip_remotion' : 'render_clip_fallback',
      }),
    });
    const jj = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(jj.error || 'Could not start re-render');
    return Response.json({ ok: true, jobId: job.id, engine });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    try { await sb.from('jobs').update({ status: 'failed', error: msg.slice(0, 500) }).eq('id', job.id); } catch {}
    try { await sb.from('projects').update({ status: previousStatus }).eq('id', projectId); } catch {}
    try { await sb.from('clips').update({ status: previousClipStatus, error: msg.slice(0, 500) }).eq('id', clipId); } catch {}
    return Response.json({ error: msg }, { status: 500 });
  }
}
