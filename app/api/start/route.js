import { Sandbox } from '@vercel/sandbox';
import fs from 'node:fs';
import path from 'node:path';
import { userClient, bearer } from '../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const { projectId, jobId } = await req.json();
  const sb = userClient(token);

  async function fail(message) {
    await sb.from('jobs').update({ status: 'failed', error: message }).eq('id', jobId);
    await sb.from('projects').update({ status: 'failed', error: message }).eq('id', projectId);
    return Response.json({ error: message }, { status: 400 });
  }

  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  const { data: project } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
  const { data: st } = await sb.from('settings').select('*').eq('user_id', user.id).maybeSingle();

  const groqKey = process.env.GROQ_API_KEY || (st && st.groq_key) || '';
  const openrouterKey = process.env.OPENROUTER_API_KEY || (st && st.openrouter_key) || '';
  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  if (!groqKey) {
    return fail('Missing GROQ_API_KEY in Vercel environment variables.');
  }
  if (!openrouterKey && !deepseekKey) {
    return fail('Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY in Vercel environment variables.');
  }

  let models;
  if (process.env.OPENROUTER_MODELS && process.env.OPENROUTER_MODELS.trim()) {
    models = process.env.OPENROUTER_MODELS.split(',').map((s) => s.trim()).filter(Boolean);
  } else {
    models = (st && st.model_chain) || [];
  }

  const options = (project && project.options && typeof project.options === 'object') ? project.options : {};

  try {
    const script = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'pipeline.mjs'), 'utf8');
    const sandbox = await Sandbox.create({
      runtime: 'node22',
      timeout: 45 * 60 * 1000,
      resources: { vcpus: 4 },
    });
    const cfg = {
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      jwt: token,
      jobId,
      projectId,
      userId: user.id,
      sourceUrl: project.source_url,
      sourceType: project.source_type,
      projectTitle: project.title || project.source_url || '',
      clipLen: project.clip_length || '30-60',
      quality: project.quality || '1080',
      options,
      maxClips: (st && st.max_clips) || 5,
      groqKey,
      openrouterKey,
      deepseekKey,
      deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      models,
      appUrl: new URL(req.url).origin,
      sandboxId: sandbox.sandboxId,
      ytCookies: process.env.YT_COOKIES || '',
      ytdlpProxy: process.env.YTDLP_PROXY || '',
    };
    await sandbox.writeFiles([
      { path: 'pipeline.mjs', content: Buffer.from(script) },
      { path: 'job.json', content: Buffer.from(JSON.stringify(cfg)) },
    ]);
    await sandbox.runCommand({
      cmd: 'bash',
      args: ['-c', 'npm init -y >/dev/null 2>&1; npm i ffmpeg-static >install.log 2>&1; node pipeline.mjs >run.log 2>&1'],
      detached: true,
    });
    await sb.from('jobs').update({ status: 'running', stage: 'Starting cloud worker', progress: 1 }).eq('id', jobId);
    return Response.json({ ok: true, sandboxId: sandbox.sandboxId });
  } catch (e) {
    return fail('Could not start cloud worker: ' + (e && e.message ? e.message : String(e)));
  }
}
