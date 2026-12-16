import { Sandbox } from '@vercel/sandbox';
import fs from 'node:fs';
import path from 'node:path';
import { userClient, bearer } from '../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const { projectId, jobId, stage } = body || {};
  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });

  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  let { data: project } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });

  const requestedStage = stage === 'generate' ? 'generate' : (stage === 'fetch' ? 'fetch' : (project.source_blob_url ? 'generate' : 'fetch'));
  const jobType = requestedStage === 'fetch' ? 'fetch' : 'process_video';

  // Only one running job per user at a time
  const { data: runningJobs } = await sb
    .from('jobs')
    .select('id,project_id,status,stage,type')
    .eq('user_id', user.id)
    .eq('status', 'running')
    .limit(5);
  const otherRunning = (runningJobs || []).find((j) => j.id !== jobId);
  if (otherRunning) {
    return Response.json({ error: 'Another job is already running. Wait for it to finish, then try again.' }, { status: 409 });
  }

  async function fail(message, status = 400) {
    if (jobId) await sb.from('jobs').update({ status: 'failed', error: message }).eq('id', jobId);
    await sb.from('projects').update({ status: 'failed', error: message }).eq('id', projectId);
    return Response.json({ error: message }, { status });
  }

  if (requestedStage === 'generate') {
    if (!project.source_blob_url && !project.source_url) {
      return fail('Fetch the video first before generating clips.');
    }
  }

  const { data: st } = await sb.from('settings').select('*').eq('user_id', user.id).maybeSingle();

  const groqKey = process.env.GROQ_API_KEY || (st && st.groq_key) || '';
  const openrouterKey = process.env.OPENROUTER_API_KEY || (st && st.openrouter_key) || '';
  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  // For fetch of uploads/urls we may not need AI keys, but keep simple: require for generate only.
  if (requestedStage === 'generate') {
    if (!groqKey) return fail('Missing GROQ_API_KEY in Vercel environment variables.');
    if (!openrouterKey && !deepseekKey) return fail('Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY in Vercel environment variables.');
  }
  // For YouTube fetch we don't need AI keys either.

  let models;
  if (process.env.OPENROUTER_MODELS && process.env.OPENROUTER_MODELS.trim()) {
    models = process.env.OPENROUTER_MODELS.split(',').map((s) => s.trim()).filter(Boolean);
  } else {
    models = (st && st.model_chain) || [];
  }

  // Re-read project to pick up any updates (ai_query/options/formats) saved just before start
  const { data: freshProject } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (freshProject) project = freshProject;

  const options = (project && project.options && typeof project.options === 'object') ? project.options : {};

  // Ensure job exists / is marked running
  const jobRowId = jobId || null;
  if (jobRowId) {
    await sb.from('jobs').update({ status: 'running', stage: requestedStage === 'fetch' ? 'Fetching source' : 'Starting cloud worker', progress: 1, type: jobType, error: null }).eq('id', jobRowId);
  }
  await sb.from('projects').update({
    status: requestedStage === 'fetch' ? 'fetching' : 'downloading',
    error: null,
  }).eq('id', projectId);

  try {
    const script = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'pipeline.py'), 'utf8');
    const requirements = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'requirements.txt'), 'utf8');
    const fontsDir = path.join(process.cwd(), 'pipeline', 'fonts');
    const fontFiles = fs.existsSync(fontsDir)
      ? fs.readdirSync(fontsDir).filter((n) => /\.(ttf|otf|ttc)$/i.test(n)).map((name) => ({
          path: 'fonts/' + name,
          content: fs.readFileSync(path.join(fontsDir, name)),
        }))
      : [];
    if (!fontFiles.length) {
      console.warn('[start] No caption font files found in pipeline/fonts - captions will be disabled');
    }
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
      jobId: jobRowId,
      projectId,
      userId: user.id,
      sourceUrl: project.source_url,
      sourceBlobUrl: project.source_blob_url || '',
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
      blobToken: process.env.BLOB_READ_WRITE_TOKEN || '',
      jobType,
      stage: requestedStage,
      aiQuery: project.ai_query || '',
      outputFormats: Array.isArray(project.output_formats) && project.output_formats.length ? project.output_formats : ['9:16'],
    };

    await sandbox.writeFiles([
      { path: 'pipeline.py', content: Buffer.from(script) },
      { path: 'requirements.txt', content: Buffer.from(requirements) },
      { path: 'job.json', content: Buffer.from(JSON.stringify(cfg)) },
      ...fontFiles,
    ]);

    // Confirm the caption fonts actually reached the sandbox. The pipeline's
    // subtitle self-test uses an absolute fontsdir, so verify the files exist
    // there before launching; otherwise captions silently get disabled.
    if (fontFiles.length) {
      let sandboxFonts = [];
      try { sandboxFonts = await sandbox.fs.readdir('fonts'); } catch { /* handled below */ }
      const missing = fontFiles
        .map((f) => f.path.split('/').pop())
        .filter((name) => !sandboxFonts.includes(name));
      if (missing.length) {
        throw new Error('Caption fonts did not reach the sandbox: ' + missing.join(', '));
      }
      console.log('[start] caption fonts in sandbox:', fontFiles.length, sandboxFonts.join(', '));
    }

    const bootstrap = [
      'set -e',
      'export PYTHONUNBUFFERED=1',
      snapshotId ? 'echo "using snapshot"; python3 -m pip install -q fonttools >>/tmp/pip.log 2>&1 || true' : 'python3 -m pip install --upgrade pip >/tmp/pip.log 2>&1 && python3 -m pip install -r requirements.txt >>/tmp/pip.log 2>&1',
      "python3 - <<'PY'",
      "import imageio_ffmpeg, json, os",
      "p=imageio_ffmpeg.get_ffmpeg_exe()",
      "j=json.load(open('job.json'))",
      "j['ffmpegPath']=p",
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
    return Response.json({ ok: true, sandboxId: sandbox.sandboxId, stage: requestedStage });
  } catch (e) {
    return fail('Could not start cloud worker: ' + (e && e.message ? e.message : String(e)));
  }
}
