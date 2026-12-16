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
    const script = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'pipeline.py'), 'utf8');
    const requirements = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'requirements.txt'), 'utf8');
    const snapshotId = (process.env.SANDBOX_SNAPSHOT_ID || '').trim();

    const sandboxConfig = {
      runtime: 'python3.13',
      timeout: 45 * 60 * 1000,
      resources: { vcpus: 4 },
    };
    if (snapshotId) {
      sandboxConfig.source = { type: 'snapshot', snapshotId };
    }

    const sandbox = await Sandbox.create(sandboxConfig);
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
      { path: 'pipeline.py', content: Buffer.from(script) },
      { path: 'requirements.txt', content: Buffer.from(requirements) },
      { path: 'job.json', content: Buffer.from(JSON.stringify(cfg)) },
    ]);

    // Install deps (or verify if snapshot) then run pipeline.
    // If ffmpeg has no subtitles filter, pipeline will fall back to no-captions rendering.
    const bootstrap = [
      'set -e',
      'export PYTHONUNBUFFERED=1',
      snapshotId ? 'echo "using snapshot"' : 'python3 -m pip install --upgrade pip >/tmp/pip.log 2>&1 && python3 -m pip install -r requirements.txt >>/tmp/pip.log 2>&1',
      "python3 - <<'PY'",
      "import imageio_ffmpeg, json, os",
      "p=imageio_ffmpeg.get_ffmpeg_exe()",
      "j=json.load(open('job.json'))",
      "j['ffmpegPath']=p",
      "# try to locate ffprobe next to ffmpeg or system ffprobe",
      "fp=p.replace('ffmpeg','ffprobe')",
      "j['ffprobePath']=fp if os.path.exists(fp) else (os.popen('which ffprobe').read().strip() or 'ffprobe')",
      "open('job.json','w').write(json.dumps(j))",
      "print('ffmpeg=',p)",
      "PY",
      'python3 pipeline.py >>run.log 2>&1',
    ].join('\n');

    await sandbox.runCommand({
      cmd: 'bash',
      args: ['-lc', bootstrap],
      detached: true,
    });
    await sb.from('jobs').update({ status: 'running', stage: 'Starting cloud worker', progress: 1 }).eq('id', jobId);
    return Response.json({ ok: true, sandboxId: sandbox.sandboxId });
  } catch (e) {
    return fail('Could not start cloud worker: ' + (e && e.message ? e.message : String(e)));
  }
}
