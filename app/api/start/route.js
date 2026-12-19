import { Sandbox } from '@vercel/sandbox';
import { createSandbox, addBundleToSandbox } from '@remotion/vercel';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { userClient, bearer } from '../../../lib/server';
import { buildAnimationRenderSpec } from '../../../lib/animationRender.mjs';
import { snapshotConfig } from '../../../lib/sandboxSnapshot.mjs';
import { createSignedUploads } from '../../../lib/signedUploads.mjs';
import { dispatchGithubWorker, findWorkflowRun, isGithubWorkerMode, putWorkerConfig } from '../../../lib/githubWorker.mjs';
import { githubRunInfo, guardMessage, isJobBlocking, queuedWithoutStart } from '../../../lib/jobs.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

// A running job is healthy only while it heartbeats. The guard uses this
// window (plus the 3 minute queue grace for GitHub jobs).
const STALE_JOB_MS = 5 * 60 * 1000;

// Installed @vercel/sandbox docs: Hobby maximum session duration is 45 minutes
// (Pro/Enterprise: 5 hours in the installed SDK README; this project is Hobby).
const MAX_SANDBOX_TIMEOUT_MS = 45 * 60 * 1000;


// Bundled caption fonts must be real font binaries. A downloaded HTML page or
// a truncated file would make libass report "no usable font" in the pipeline.
const BUNDLED_FONT_SHA256 = {
  'Anton-Regular.ttf': 'a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab',
  'Bangers-Regular.ttf': '4160a7311de9342674cce9160cde9fcbb30f48190397d86ff1b70b455af65824',
  'BebasNeue-Regular.ttf': '08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73',
  'Montserrat-Bold.ttf': 'bc6e854971cea46b463be6f9eef4d9cd52f51cfc1fc0dd90c9d3e6483dc0ec61',
  'NotoSans-Bold.ttf': '1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913',
  'NotoSansArabic-Bold.ttf': '4e5462d2e8be880317b9f49b5b2da109ddb6a3563d91cc604b67f3535832a555',
  'Poppins-Bold.ttf': '983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c',
};

function isFontBinary(buf) {
  const sig = buf.subarray(0, 4);
  return sig.equals(Buffer.from([0x00, 0x01, 0x00, 0x00])) ||
    sig.toString('ascii') === 'OTTO' ||
    sig.toString('ascii') === 'ttcf' ||
    sig.toString('ascii') === 'true';
}

// Vercel SDK errors often carry a useful explanation in json.error.message
// (e.g. sandbox quota) while e.message is only "Status code 402 is not ok".
function errorReason(e) {
  const apiMsg = e && e.json && e.json.error && typeof e.json.error.message === 'string' ? e.json.error.message : '';
  const msg = apiMsg || (e && e.message ? e.message : String(e));
  return msg.length > 500 ? msg.slice(0, 497) + '...' : msg;
}

// Find the just-dispatched run (run-name contains the job id) and store its id
// and URL in jobs.timings so Activity can link to it and the watcher can poll
// it. Retries for about 40 seconds; a missing run never fails the dispatch
// (the watcher keeps looking), but lookup errors are stored for diagnosis.
async function rememberGithubRun(sb, jobId, { stage, progress } = {}) {
  if (!jobId) return { runId: '', runUrl: '', lookupError: '' };
  let run = null;
  let lookupError = '';
  try {
    run = await findWorkflowRun(jobId, { attempts: 10, delayMs: 4000 });
  } catch (e) {
    lookupError = String(e?.message || e).slice(0, 400);
    console.log('[start] GitHub run lookup failed', JSON.stringify({ jobId, error: lookupError }));
  }
  const runId = run ? String(run.id) : '';
  const runUrl = run ? String(run.html_url || '') : '';
  try {
    const { data: row } = await sb.from('jobs').select('timings').eq('id', jobId).maybeSingle();
    const timings = {
      ...((row && row.timings && typeof row.timings === 'object') ? row.timings : {}),
      githubDispatchedAt: Date.now(),
      ...(runId ? { githubRunId: runId } : {}),
      ...(runUrl ? { githubRunUrl: runUrl } : {}),
      ...(lookupError ? { githubLookupError: lookupError } : {}),
    };
    // Clear stale lookup error once we found the run.
    if (runId && timings.githubLookupError) delete timings.githubLookupError;
    await sb.from('jobs').update({ stage, progress, timings }).eq('id', jobId);
  } catch (e) {
    console.log('[start] could not save GitHub run info', JSON.stringify({ jobId, error: String(e?.message || e).slice(0, 200) }));
  }
  return { runId, runUrl, lookupError };
}

// zod is needed by the shared remotionSchema validator inside the render
// sandbox. createSandbox only installs @remotion packages, so copy the pinned
// zod package files instead of running pnpm (which could overwrite the patched
// Remotion compositor or prune the renderer).
function collectZodFiles(cwd) {
  const root = path.join(cwd, 'node_modules', 'zod');
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === 'src' || entry.name === 'tests' || entry.name === '.git') continue;
        walk(path.join(dir, entry.name), relPath);
      } else if (entry.name === 'package.json' || /\.(js|mjs|cjs)$/.test(entry.name)) {
        out.push({ path: 'node_modules/zod/' + relPath, content: fs.readFileSync(path.join(dir, entry.name)) });
      }
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  return out;
}

async function startRemotionRender({ sb, token, user, projectId, jobId, project, req }) {
  const appUrl = new URL(req.url).origin;
  const options = (project && project.options && typeof project.options === 'object') ? project.options : {};
  const rr = (options.animationRender && typeof options.animationRender === 'object')
    ? options.animationRender
    : ((options.remotionRender && typeof options.remotionRender === 'object') ? options.remotionRender : {});
  const kind = rr.kind === 'story' ? 'story' : (rr.kind === 'animation' ? 'animation' : 'clips');
  let specs = Array.isArray(rr.specs) ? rr.specs : [];
  if (kind === 'animation' && !specs.length) {
    try {
      const spec = buildAnimationRenderSpec(project);
      specs = [spec];
    } catch (e) {
      specs = [];
    }
  }
  const existingError = project && project.error ? String(project.error) : '';
  if (!jobId) return Response.json({ error: 'Missing render job id' }, { status: 400 });
  if (!specs.length) {
    await sb.from('jobs').update({ status: 'failed', error: 'No animated render specs found.' }).eq('id', jobId);
    await sb.from('projects').update({ status: 'failed', error: 'No animated render specs found.' }).eq('id', projectId);
    return Response.json({ error: 'No animated render specs found.' }, { status: 400 });
  }

  const failWithFallback = async (reason) => {
    const msg = String(reason || 'unknown error').slice(0, 500);
    console.log('[start] remotion render could not start', JSON.stringify({ projectId, jobId, kind, reason: msg }));
    if (kind === 'animation') {
      // No FFmpeg fallback for Animation Studio. Keep the storyboard and the
      // preview; only the job/project status fails with the exact error.
      try { await sb.from('jobs').update({ status: 'failed', error: msg, updated_at: new Date().toISOString() }).eq('id', jobId); } catch {}
      try { await sb.from('projects').update({ status: 'failed', error: msg }).eq('id', projectId); } catch {}
      return { handedOff: false };
    }
    try {
      if (kind === 'clips') {
        const { data: p } = await sb.from('projects').select('options,error').eq('id', projectId).maybeSingle();
        const opts = (p && p.options && typeof p.options === 'object') ? { ...p.options } : {};
        const warning = `Animated render failed, used Fast (FFmpeg) instead: ${msg}`;
        const fallbackSpecs = specs.map((s) => ({ ...s, fallbackWords: Array.isArray(s.fallbackWords) ? s.fallbackWords : [] }));
        opts.remotionFallback = { specs: fallbackSpecs, warnings: [warning] };
        // Reuse the SAME job (no second job). Release lock then hand off.
        await sb.from('projects').update({ options: opts, status: 'rendering', error: warning }).eq('id', projectId);
        await sb.from('jobs').update({
          status: 'queued',
          type: 'render_clip_fallback',
          stage: 'Animated render failed; starting FFmpeg fallback',
          progress: 0,
          error: warning,
          updated_at: new Date().toISOString(),
        }).eq('id', jobId);
        const r = await fetch(appUrl + '/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ projectId, jobId, stage: 'render_clip_fallback' }),
        });
        if (r.ok) return { handedOff: true };
        const t = await r.text().catch(() => '');
        throw new Error('FFmpeg fallback start failed: ' + t.slice(0, 200));
      }
      // Story: fall back to FFmpeg story render (python pipeline) using same job.
      const warning = `Animated render failed, used Fast (FFmpeg) instead: ${msg}`;
      await sb.from('projects').update({ status: 'rendering', error: warning }).eq('id', projectId);
      await sb.from('jobs').update({
        status: 'queued',
        type: 'story',
        stage: 'Animated render failed; starting FFmpeg story render',
        progress: 0,
        error: warning,
        updated_at: new Date().toISOString(),
      }).eq('id', jobId);
      const r = await fetch(appUrl + '/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ projectId, jobId, stage: 'story_render' }),
      });
      if (r.ok) return { handedOff: true };
      const t = await r.text().catch(() => '');
      await sb.from('jobs').update({ status: 'failed', error: ('FFmpeg story fallback could not start: ' + t.slice(0, 200)).slice(0, 500), updated_at: new Date().toISOString() }).eq('id', jobId);
      await sb.from('projects').update({ status: 'failed', error: ('Animated story render failed and FFmpeg fallback could not start: ' + msg).slice(0, 1000) }).eq('id', projectId);
      return { handedOff: false };
    } catch (e) {
      try { await sb.from('jobs').update({ status: 'failed', error: msg, updated_at: new Date().toISOString() }).eq('id', jobId); } catch {}
      try { await sb.from('projects').update({ status: 'failed', error: msg }).eq('id', projectId); } catch {}
      return { handedOff: false };
    }
  };

  await sb.from('jobs').update({ status: 'running', stage: 'Starting animated renderer', progress: 2, error: null }).eq('id', jobId);
  await sb.from('projects').update({ status: 'rendering' }).eq('id', projectId);

  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL) throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL');
    if (kind === 'clips' && !(Array.isArray(project.source_parts) && project.source_parts.length)) {
      throw new Error('No stored source video parts found.');
    }
    const useGithubWorker = isGithubWorkerMode();
    let sandbox = null;
    if (!useGithubWorker) {
      sandbox = await createSandbox({
        resources: { vcpus: 4 },
        timeoutInMilliseconds: MAX_SANDBOX_TIMEOUT_MS,
        onProgress: async ({ progress, message }) => {
          try {
            const pct = Math.max(2, Math.min(30, Math.round(2 + Number(progress || 0) * 28)));
            await sb.from('jobs').update({ stage: 'Preparing animated renderer: ' + (message || ''), progress: pct }).eq('id', jobId);
          } catch {}
        },
      });
      console.log('[start] remotion sandbox created', JSON.stringify({ projectId, jobId, sandboxId: sandbox.sandboxId }));
      try { await sb.from('jobs').update({ stage: 'Uploading Remotion bundle', progress: 32 }).eq('id', jobId); } catch {}

      // Ensure bundle exists locally (traced into the function) before upload.
      const bundleDir = path.join(process.cwd(), 'remotion-bundle');
      const bundleIndex = path.join(bundleDir, 'index.html');
      if (!fs.existsSync(bundleDir)) {
        throw new Error(`Remotion bundle is missing: directory not found at ${bundleDir}`);
      }
      if (!fs.existsSync(bundleIndex)) {
        throw new Error(`Remotion bundle is missing: index.html not found at ${bundleIndex}`);
      }

      // addBundleToSandbox creates subdirs but not the base dir; create it first.
      try {
        if (typeof sandbox.mkDir === 'function') {
          await sandbox.mkDir('remotion-bundle');
        } else {
          await sandbox.runCommand({ cmd: 'mkdir', args: ['-p', 'remotion-bundle'] });
        }
      } catch (e) {
        // Fallback: ensure via shell (mkdir -p is idempotent).
        try { await sandbox.runCommand({ cmd: 'mkdir', args: ['-p', 'remotion-bundle'] }); } catch {}
      }

      await addBundleToSandbox({ sandbox, bundleDir: 'remotion-bundle' });

      // Verify the bundle actually landed in the sandbox before rendering.
      try {
        const check = await sandbox.runCommand({ cmd: 'bash', args: ['-lc', 'if [ -f remotion-bundle/index.html ]; then echo OK; else echo MISSING; echo "---"; ls -la remotion-bundle 2>&1 | head -20; exit 1; fi'] });
        let text = '';
        try {
          if (check && typeof check.stdout === 'function') text = String(await check.stdout() || '');
          else if (check && typeof check.output === 'function') text = String(await check.output() || '');
        } catch {}
        const exitCode = typeof check?.exitCode === 'number' ? check.exitCode : (typeof check?.code === 'number' ? check.code : null);
        if (exitCode !== 0 || text.includes('MISSING')) {
          throw new Error(`Remotion bundle was not copied into the sandbox: remotion-bundle/index.html is missing after upload. ${text}`.slice(0, 500));
        }
      } catch (e) {
        if (String(e?.message || e).includes('index.html is missing')) throw e;
        // Unknown SDK shape; fail clearly rather than rendering blind.
        throw new Error('Remotion bundle verification failed: remotion-bundle/index.html could not be confirmed in sandbox. ' + String(e?.message || e).slice(0, 200));
      }
    }

    const cwd = process.cwd();
    // Signed upload URLs are created now, while the user is authenticated, and
    // stay valid for about 2 hours. The sandbox never relies on the user JWT.
    const uploadStamp = Date.now();
    const fmtKeyOf = (s) => String(s?.format || s?.props?.format || s?.props?.plan?.format || '9:16').replace(/:/g, 'x');
    const expectedUploads = [];
    if (kind === 'clips') {
      for (const s of specs) if (s && s.clipId) expectedUploads.push(`${user.id}/${projectId}/clip_${s.clipId}_${fmtKeyOf(s)}.mp4`);
    } else if (kind === 'story') {
      expectedUploads.push(`${user.id}/${projectId}/${uploadStamp}_${String(jobId || 'job').slice(0, 8)}_${fmtKeyOf(specs[0])}.mp4`);
    } else {
      const dir = `${user.id}/${projectId}/animation`;
      expectedUploads.push(`${dir}/${uploadStamp}_${String(jobId || 'job').slice(0, 8)}_${fmtKeyOf(specs[0])}.mp4`);
      expectedUploads.push(`${dir}/thumb_${uploadStamp}.jpg`);
    }
    const signedUploads = await createSignedUploads(sb, 'clips', expectedUploads);
    const renderJob = {
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '',
      jwt: token,
      appUrl,
      projectId,
      userId: user.id,
      jobId,
      sandboxId: sandbox ? sandbox.sandboxId : '',
      kind,
      specs,
      editor: rr.editor && typeof rr.editor === 'object' ? rr.editor : null,
      sourceParts: Array.isArray(project.source_parts) ? project.source_parts : [],
      sourceSize: Number(project.source_size) || 0,
      outputBucket: 'clips',
      sourceBucket: 'sources',
      outputLimitBytes: 48 * 1024 * 1024,
      outputTargetBytes: 46 * 1024 * 1024,
      estimateSeconds: Number(rr.estimateSeconds) || 0,
      vcpus: 4,
      uploadStamp,
      signedUploads,
      existingError,
      noFallback: kind === 'animation',
      animationOutputDir: kind === 'animation' ? `${user.id}/${projectId}/animation` : '',
    };

    if (useGithubWorker) {
      const configPath = `${user.id}/${projectId}/worker/render_${jobId}_${Date.now()}.json`;
      const configUrl = await putWorkerConfig(sb, configPath, renderJob);
      const dispatched = await dispatchGithubWorker({
        mode: 'remotion',
        configUrl,
        configPath,
        projectId,
        jobId,
        stage: 'render_remotion',
      });
      console.log('[start] dispatched GitHub remotion worker', JSON.stringify({ projectId, jobId, configPath, ...dispatched }));
      const run = await rememberGithubRun(sb, jobId, { stage: 'Queued on GitHub worker', progress: 5 });
      return Response.json({ ok: true, worker: 'github', stage: 'render_remotion', workflow: dispatched.workflow, repository: dispatched.repo, ...run });
    }

    const files = [
      { path: 'remotionRenderScript.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'remotionRenderScript.mjs')) },
      { path: 'remotionSchema.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'remotionSchema.mjs')) },
      { path: 'remotionOptions.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'remotionOptions.mjs')) },
      { path: 'presenter.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'presenter.mjs')) },
      { path: 'lib/animationPlan.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'animationPlan.mjs')) },
      { path: 'animationRenderPolicy.mjs', content: fs.readFileSync(path.join(cwd, 'lib', 'animationRenderPolicy.mjs')) },
      { path: 'remotion/animation/vocab.mjs', content: fs.readFileSync(path.join(cwd, 'remotion', 'animation', 'vocab.mjs')) },
      { path: 'render-job.json', content: Buffer.from(JSON.stringify(renderJob)) },
      ...collectZodFiles(cwd),
    ];
    await sandbox.writeFiles(files);
    if (Number(sandbox.timeout || 0) > 0 && Number(sandbox.timeout) < MAX_SANDBOX_TIMEOUT_MS) {
      const extra = MAX_SANDBOX_TIMEOUT_MS - Number(sandbox.timeout);
      if (extra > 0) {
        try { await sandbox.extendTimeout(extra); } catch {}
      }
    }
    await sandbox.runCommand({ cmd: 'node', args: ['remotionRenderScript.mjs'], detached: true });
    try {
      await sb.from('jobs').update({
        status: 'running',
        stage: 'Rendering animated video',
        progress: 5,
        timings: { remotionEstimateSeconds: Number(rr.estimateSeconds) || null },
      }).eq('id', jobId);
    } catch {}
    return Response.json({ ok: true, sandboxId: sandbox.sandboxId, stage: 'render_remotion' });
  } catch (e) {
    const reason = errorReason(e);
    const fb = await failWithFallback(reason);
    if (fb && fb.handedOff) {
      return Response.json({ ok: true, handedOffToFallback: true, stage: 'render_clip_fallback', warning: `Animated render failed, used Fast (FFmpeg) instead: ${String(reason).slice(0, 500)}` });
    }
    return Response.json({ error: 'Could not start animated render: ' + reason }, { status: 500 });
  }
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const { projectId, jobId, stage, clipId, clipPlan, force } = body || {};
  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });
  console.log('[start] request', JSON.stringify({ projectId, jobId: jobId || null, stage: stage || null, at: new Date().toISOString() }));

  const sb = userClient(token);
  // GitHub runners can sit in a queue before the worker starts, so a running
  // job is considered fresh for longer in that mode.
  const githubWorker = isGithubWorkerMode();
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  let { data: project } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });

  if (stage === 'render_remotion' || stage === 'render_animation') {
    if (jobId) {
      const { data: jr } = await sb.from('jobs').select('id,project_id').eq('id', jobId).maybeSingle();
      if (!jr || jr.project_id !== projectId) return Response.json({ error: 'Render job not found' }, { status: 404 });
    }
    return startRemotionRender({ sb, token, user, projectId, jobId, project, req });
  }

  const hasSource = Array.isArray(project.source_parts) && project.source_parts.length > 0;
  const legacyBlobSource = !hasSource && !!project.source_blob_url && /blob\.vercel-storage\.com/i.test(String(project.source_blob_url));
  const storyStages = new Set(['story_script','story_images','story_voice','story_render','story_full','story_voice_render']);
  const animationStages = new Set(['animation_script','animation_voice','animation_voice_mix','animation_sfx']);
  const clipFallbackStage = stage === 'render_clip_fallback';
  const clipRerenderStage = stage === 'rerender_clip_remotion';
  const clipRawStage = stage === 'prepare_clip_raw';
  const clipEditorStage = stage === 'clip_editor_render';
  const requestedStage = clipFallbackStage
    ? 'render_clip_fallback'
    : clipRerenderStage
      ? 'rerender_clip_remotion'
      : clipRawStage
        ? 'prepare_clip_raw'
        : clipEditorStage
          ? 'clip_editor_render'
          : (storyStages.has(stage) ? stage
            : (animationStages.has(stage) ? stage
              : (stage === 'generate' ? 'generate' : (stage === 'fetch' ? 'fetch' : (hasSource ? 'generate' : 'fetch')))));
  let jobType = 'process_video';
  if (requestedStage === 'fetch') jobType = 'fetch';
  else if (animationStages.has(requestedStage)) jobType = 'animation';
  else if (storyStages.has(requestedStage)) jobType = 'story';
  else if (requestedStage === 'render_clip_fallback') jobType = 'render_clip_fallback';
  else if (requestedStage === 'rerender_clip_remotion') jobType = 'rerender_clip_remotion';
  else if (requestedStage === 'prepare_clip_raw') jobType = 'prepare_clip_raw';
  else if (requestedStage === 'clip_editor_render') jobType = 'clip_editor_render';

  // Only one healthy job per user at a time. Never stop/kill a healthy job just
  // because a request is repeated, a page refreshed, or a double start
  // happened. Repeated starts for the same running job are idempotent.
  // A job blocks only while it heartbeat within the last 5 minutes, or while it
  // is a queued GitHub job younger than 3 minutes (status='running' or queued).
  // Failed/done jobs never block.
  const { data: runningJobs } = await sb
    .from('jobs')
    .select('id,project_id,status,stage,type,updated_at,timings,error')
    .eq('user_id', user.id)
    .in('status', ['queued', 'running'])
    .limit(10);
  const nowMs = Date.now();
  const isFresh = (j) => isJobBlocking(j, nowMs);
  // Clear stale running jobs first (they must never block anything). A queued
  // GitHub job with no worker heartbeat after 3 minutes fails with the exact
  // reason and its run link; every other stale job says it timed out.
  for (const j of (runningJobs || [])) {
    if (isFresh(j)) continue;
    const noStart = queuedWithoutStart(j, nowMs);
    const run = githubRunInfo(j);
    const runLink = run.runUrl ? ' Run: ' + run.runUrl : '';
    const lookupNote = String((j.timings && typeof j.timings === 'object' && j.timings.githubLookupError) || '').trim();
    const lookupSuffix = lookupNote ? ' Last GitHub API check: ' + lookupNote : '';
    const reason = noStart
      ? ('GitHub worker did not start.' + runLink + lookupSuffix + ' Tap Retry to dispatch it again.').slice(0, 1000)
      : 'Run timed out (no progress updates).';
    console.log('[start] clearing stale running job', JSON.stringify({ staleJobId: j.id, projectId: j.project_id, updatedAt: j.updated_at, noStart, runUrl: run.runUrl || null, lookupError: lookupNote || null }));
    await sb.from('jobs').update({
      status: 'failed',
      stage: noStart ? 'GitHub worker did not start' : 'Run timed out',
      error: reason,
      updated_at: new Date().toISOString(),
    }).eq('id', j.id).in('status', ['queued', 'running']);
    // Also unstick the project so the user gets a clear retry/upload action.
    try {
      const { data: p } = await sb.from('projects').select('status,source_parts').eq('id', j.project_id).maybeSingle();
      const pStatus = String(p?.status || '');
      const terminal = pStatus === 'done' || pStatus === 'failed' || pStatus === 'fetched' || pStatus === 'storyboard_ready' || pStatus === 'voiced';
      if (!terminal) {
        const hasParts = Array.isArray(p?.source_parts) && p.source_parts.length > 0;
        const msg = noStart
          ? reason
          : (hasParts
            ? 'Run timed out (no progress updates). Tap Retry to continue.'
            : 'Run timed out (no progress updates). Upload the video again to continue.');
        await sb.from('projects').update({ status: 'failed', error: msg }).eq('id', j.project_id).in('status', ['queued','fetching','downloading','transcribing','analyzing','rendering','scripting','imaging','voicing']);
      }
    } catch {}
  }
  const freshRunning = (runningJobs || []).filter(isFresh);
  if (jobId) {
    const repeated = freshRunning.find((j) => j.id === jobId);
    if (repeated) {
      // Allow an explicit same-job handoff (e.g. fallback) to proceed by
      // releasing this job's running lock; genuine duplicate starts are no-ops.
      const isHandoff = (requestedStage === 'render_clip_fallback' || requestedStage === 'rerender_clip_remotion')
        && (repeated.type === 'render_remotion' || repeated.type === 'render_clip_fallback' || repeated.type === 'rerender_clip_remotion' || repeated.stage || '' !== requestedStage);
      if (isHandoff) {
        console.log('[start] same-job handoff, releasing running lock', JSON.stringify({ jobId, projectId, from: repeated.stage || null, to: requestedStage }));
        await sb.from('jobs').update({ status: 'queued', stage: 'Handing off to fallback', updated_at: new Date().toISOString() }).eq('id', jobId).eq('status', 'running');
      } else {
        const message = guardMessage(repeated, project?.video_title || project?.title || '');
        console.log('[start] duplicate start refused: job already running', JSON.stringify({ jobId, projectId, stage: repeated.stage || null }));
        return Response.json({ error: message, code: 'job_running', jobId, projectId, runUrl: githubRunInfo(repeated).runUrl, canCancel: true }, { status: 409 });
      }
    }
  }
  const freshAfterHandoff = freshRunning.filter((j) => !(jobId && j.id === jobId && (requestedStage === 'render_clip_fallback' || requestedStage === 'rerender_clip_remotion')));
  const healthySameProject = freshAfterHandoff.find((j) => j.project_id === projectId);
  if (healthySameProject) {
    const message = guardMessage(healthySameProject, project?.video_title || project?.title || '');
    console.log('[start] refusing duplicate start: project already has a healthy running job', JSON.stringify({ projectId, runningJobId: healthySameProject.id, newJobId: jobId || null, runningStage: healthySameProject.stage || null }));
    if (jobId) await sb.from('jobs').update({ status: 'failed', error: message }).eq('id', jobId).neq('status', 'running');
    return Response.json({ error: message, code: 'job_running', jobId: healthySameProject.id, runUrl: githubRunInfo(healthySameProject).runUrl, canCancel: true }, { status: 409 });
  }
  const otherRunning = freshAfterHandoff.find((j) => j.project_id !== projectId);
  if (otherRunning) {
    const message = guardMessage(otherRunning, '');
    if (jobId) await sb.from('jobs').update({ status: 'failed', error: message }).eq('id', jobId).neq('status', 'running');
    return Response.json({ error: message, code: 'job_running', jobId: otherRunning.id, runUrl: githubRunInfo(otherRunning).runUrl, canCancel: true }, { status: 409 });
  }

  async function fail(message, status = 400) {
    if (jobId) await sb.from('jobs').update({ status: 'failed', error: message }).eq('id', jobId);
    // Never turn a project that already has a successful output into a failure.
    let hasOutput = false;
    try {
      const { data: ready } = await sb.from('clips').select('id').eq('project_id', projectId).eq('status', 'ready').limit(1);
      hasOutput = !!(ready && ready.length);
    } catch { /* best effort */ }
    if (hasOutput) await sb.from('projects').update({ status: 'done', error: message }).eq('id', projectId);
    else await sb.from('projects').update({ status: 'failed', error: message }).eq('id', projectId);
    return Response.json({ error: message }, { status });
  }

  if (legacyBlobSource) {
    return fail('This old source was stored in the suspended Blob store, please upload it again.');
  }

  const { data: st } = await sb.from('settings').select('*').eq('user_id', user.id).maybeSingle();

  const groqKey = process.env.GROQ_API_KEY || (st && st.groq_key) || '';
  const openrouterKey = process.env.OPENROUTER_API_KEY || (st && st.openrouter_key) || '';
  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  const elevenlabsKey = process.env.ELEVENLABS_API_KEY || '';

  let models;
  if (process.env.OPENROUTER_MODELS && process.env.OPENROUTER_MODELS.trim()) {
    models = process.env.OPENROUTER_MODELS.split(',').map((s) => s.trim()).filter(Boolean);
  } else {
    models = (st && st.model_chain) || [];
  }

  // Re-read project to pick up any updates (ai_query/options/formats) saved just before start
  const { data: freshProject } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (freshProject) project = freshProject;
  const sourceReady = Array.isArray(project.source_parts) && project.source_parts.length > 0;

  const options = (project && project.options && typeof project.options === 'object') ? { ...project.options } : {};
  // Merge overlay defaults (settings < project options). Pipeline resolves per-format.
  const settingsOverlayDefaults = (st && st.overlay_defaults && typeof st.overlay_defaults === 'object') ? st.overlay_defaults : {};
  if (Object.keys(settingsOverlayDefaults).length) {
    const projOverlayDefaults = (options.overlayDefaults && typeof options.overlayDefaults === 'object') ? options.overlayDefaults : {};
    options.overlayDefaults = { ...settingsOverlayDefaults, ...projOverlayDefaults,
      '9:16': { ...(settingsOverlayDefaults['9:16'] || {}), ...(projOverlayDefaults['9:16'] || {}) },
      '1:1': { ...(settingsOverlayDefaults['1:1'] || {}), ...(projOverlayDefaults['1:1'] || {}) },
      '4:5': { ...(settingsOverlayDefaults['4:5'] || {}), ...(projOverlayDefaults['4:5'] || {}) },
      '16:9': { ...(settingsOverlayDefaults['16:9'] || {}), ...(projOverlayDefaults['16:9'] || {}) },
      title: { ...(settingsOverlayDefaults.title || {}), ...(projOverlayDefaults.title || {}) },
    };
  }
  const maxClips = Number(options.maxClips || (st && st.max_clips) || 5);
  const voiceoverOnly = !!(options && options.voiceoverOnly);

  if (requestedStage === 'generate') {
    if (!sourceReady) {
      return fail('Fetch the video first before generating clips.');
    }
  }

  // For fetch of uploads/urls we may not need AI keys, but keep simple: require for generate only.
  // Voiceover-only may need AI for auto-pick/translation, so keep same requirement.
  if (requestedStage === 'generate') {
    if (!groqKey) return fail('Missing GROQ_API_KEY in Vercel environment variables.');
    if (!openrouterKey && !deepseekKey) return fail('Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY in Vercel environment variables.');
  }
  // Story stages need AI keys. Scripting needs LLM; imaging needs Cloudflare (checked in pipeline/UI too); voicing needs ElevenLabs.
  if (String(requestedStage).startsWith('story_')) {
    if (!openrouterKey && !deepseekKey) return fail('Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY in Vercel environment variables.');
    // Groq only required when we'll need to transcribe a source video with no transcript (checked loosely here)
    const hasTranscript = false; // project-level check below
    if ((project.source_type === 'youtube' || project.source_type === 'upload' || project.source_type === 'url') && !groqKey) {
      // only block if no transcript exists
      const { data: trow } = await sb.from('transcripts').select('id').eq('project_id', projectId).maybeSingle();
      if (!trow) return fail('Missing GROQ_API_KEY in Vercel environment variables (needed to transcribe the video).');
    }
    // Cloudflare keys are required for image generation steps
    if (requestedStage === 'story_images' || requestedStage === 'story_render' || requestedStage === 'story_full' || requestedStage === 'story_voice_render') {
      const cfId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
      const cfTok = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
      if (!cfId || !cfTok) return fail('Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN in Vercel environment variables.');
    }
  }
  if (String(requestedStage).startsWith('animation_')) {
    if (!openrouterKey && !deepseekKey) return fail('Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY in Vercel environment variables.');
    if ((requestedStage === 'animation_voice' || requestedStage === 'animation_voice_mix') && !elevenlabsKey) {
      const vo = (options && options.voiceover && typeof options.voiceover === 'object') ? options.voiceover : {};
      if (vo.enabled !== false) {
        // Never fail the project because voice is unavailable: record it and
        // let the user render silently or add voice later.
        const vo2 = {...vo, lastError: 'Missing ELEVENLABS_API_KEY. Add it in Vercel environment variables or add voice later.', lastErrorAt: new Date().toISOString()};
        await sb.from('projects').update({options: {...options, voiceover: vo2}, error: null}).eq('id', projectId);
        if (jobId) await sb.from('jobs').update({status: 'done', progress: 100, stage: 'Voice not added (missing API key)'}).eq('id', jobId);
        return Response.json({ok: true, voiceSkipped: true, stage: requestedStage});
      }
    }
  }
  // For YouTube fetch we don't need AI keys either.

  // Ensure job exists / is marked running
  const jobRowId = jobId || null;
  const initialStatus = requestedStage === 'fetch' ? 'fetching'
    : requestedStage === 'animation_script' ? 'scripting'
    : (requestedStage === 'animation_voice' || requestedStage === 'animation_voice_mix') ? 'voicing'
    : requestedStage === 'animation_sfx' ? 'storyboard_ready'
    : requestedStage === 'story_script' ? 'scripting'
    : requestedStage === 'story_images' ? 'imaging'
    : (requestedStage === 'story_voice' || requestedStage === 'story_voice_render') ? 'voicing'
    : (requestedStage === 'story_render' || requestedStage === 'story_full') ? 'rendering'
    : (requestedStage === 'render_clip_fallback' || requestedStage === 'rerender_clip_remotion'
        || requestedStage === 'prepare_clip_raw' || requestedStage === 'clip_editor_render') ? 'rendering'
    : 'downloading';
  const initialStage = requestedStage === 'fetch' ? 'Fetching source'
    : requestedStage === 'animation_script' ? 'Writing animation storyboard'
    : requestedStage === 'animation_voice' ? 'Adding animation voice'
    : requestedStage === 'animation_voice_mix' ? 'Mixing animation voice and effects'
    : requestedStage === 'animation_sfx' ? 'Adding animation sound effects'
    : requestedStage === 'story_script' ? 'Writing script'
    : requestedStage === 'story_images' ? 'Generating images'
    : requestedStage === 'story_voice' ? 'Creating voiceover'
    : requestedStage === 'story_voice_render' ? 'Creating voiceover and rendering'
    : (requestedStage === 'story_render' || requestedStage === 'story_full') ? 'Rendering story video'
    : requestedStage === 'render_clip_fallback' ? 'Starting FFmpeg fallback'
    : requestedStage === 'rerender_clip_remotion' ? 'Preparing animated clip re-render'
    : requestedStage === 'prepare_clip_raw' ? 'Preparing editor preview'
    : requestedStage === 'clip_editor_render' ? 'Regenerating edited clip'
    : 'Starting cloud worker';
  if (jobRowId) {
    await sb.from('jobs').update({ status: 'running', stage: initialStage, progress: 1, type: jobType, error: null }).eq('id', jobRowId);
  }
  await sb.from('projects').update({
    status: initialStatus,
    error: null,
  }).eq('id', projectId);

  try {
    const script = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'pipeline.py'), 'utf8');
    const requirements = fs.readFileSync(path.join(process.cwd(), 'pipeline', 'requirements.txt'), 'utf8');
    const fontsDir = path.join(process.cwd(), 'pipeline', 'fonts');
    const fontSha256 = {};
    const fontFiles = fs.existsSync(fontsDir)
      ? fs.readdirSync(fontsDir).filter((n) => /\.(ttf|otf|ttc)$/i.test(n)).map((name) => {
          const content = fs.readFileSync(path.join(fontsDir, name));
          const sha256 = crypto.createHash('sha256').update(content).digest('hex');
          if (content.length < 10000 || !isFontBinary(content)) {
            throw new Error('Caption font is not a usable font binary: ' + name);
          }
          const expected = BUNDLED_FONT_SHA256[name];
          if (expected && expected !== sha256) {
            throw new Error('Caption font checksum mismatch: ' + name);
          }
          fontSha256[name] = sha256;
          return { path: 'fonts/' + name, content };
        })
      : [];
    if (!fontFiles.length) {
      console.warn('[start] No caption font files found in pipeline/fonts - captions will be disabled');
    }
    const snap = snapshotConfig();
    const snapshotId = snap.valid ? snap.id : '';
    if (snap.id && !snap.valid) {
      console.log('[start] ignoring stale worker snapshot', JSON.stringify({ configured: snap.version, current: snap.current }));
    }
    const resumeSnapshotId = (requestedStage === 'fetch' && options?.fetchState?.snapshotId) ? String(options.fetchState.snapshotId) : '';
    const makeSandboxConfig = (resumeId) => {
      const c = {
        runtime: 'python3.13',
        timeout: MAX_SANDBOX_TIMEOUT_MS,
        resources: { vcpus: 4 },
      };
      if (resumeId) c.source = { type: 'snapshot', snapshotId: resumeId };
      else if (snapshotId) c.source = { type: 'snapshot', snapshotId };
      return c;
    };
    let usedResumeSnapshotId = resumeSnapshotId;
    let sandboxConfig = makeSandboxConfig(resumeSnapshotId || '');
    const useGithubWorker = githubWorker;
    let sandbox = null;
    if (!useGithubWorker) {
      console.log('[start] creating sandbox', JSON.stringify({ projectId, jobId: jobRowId, stage: requestedStage, requestedTimeoutMs: sandboxConfig.timeout, snapshot: resumeSnapshotId || snapshotId || null, resumeFetch: !!resumeSnapshotId }));
      try {
        sandbox = await Sandbox.create(sandboxConfig);
      } catch (createErr) {
        if (!resumeSnapshotId) throw createErr;
        console.log('[start] resume snapshot failed, starting fresh sandbox', JSON.stringify({ resumeSnapshotId, error: createErr?.message || String(createErr) }));
        try {
          const { data: freshOptsRow } = await sb.from('projects').select('options').eq('id', projectId).maybeSingle();
          const curOpts = (freshOptsRow?.options && typeof freshOptsRow.options === 'object') ? { ...freshOptsRow.options } : {};
          if (curOpts.fetchState) { const fs = { ...curOpts.fetchState }; delete fs.snapshotId; curOpts.fetchState = fs; await sb.from('projects').update({ options: curOpts }).eq('id', projectId); }
        } catch { /* best effort */ }
        usedResumeSnapshotId = '';
        sandboxConfig = makeSandboxConfig('');
        sandbox = await Sandbox.create(sandboxConfig);
      }
      if (Number(sandbox.timeout || 0) > 0 && Number(sandbox.timeout) < sandboxConfig.timeout) {
        const extra = Math.min(sandboxConfig.timeout - Number(sandbox.timeout), MAX_SANDBOX_TIMEOUT_MS);
        if (extra > 0) {
          console.log('[start] extending sandbox timeout to maximum', JSON.stringify({ sandboxId: sandbox.sandboxId, currentMs: sandbox.timeout, extraMs: extra, targetMs: sandboxConfig.timeout }));
          await sandbox.extendTimeout(extra);
        }
      }
    }
    const createdAt = sandbox && sandbox.createdAt ? new Date(sandbox.createdAt).getTime() : Date.now();
    const sandboxStartedAt = Date.now();
    // Pre-sign upload URLs for deterministic outputs so the Python worker can
    // upload without the user JWT. Unknown paths still fall back to the JWT.
    const signedPaths = [];
    try {
      const fmtKeys = (Array.isArray(project.output_formats) && project.output_formats.length ? project.output_formats : ['9:16']).map((f) => String(f).replace(/:/g, 'x'));
      const { data: projectClips } = await sb.from('clips').select('id').eq('project_id', projectId).limit(50);
      for (const c of (projectClips || [])) {
        if (!c?.id) continue;
        for (const fk of fmtKeys) signedPaths.push(`${user.id}/${projectId}/clip_${c.id}_${fk}.mp4`);
        signedPaths.push(`${user.id}/${projectId}/thumb_${c.id}.jpg`);
        signedPaths.push(`${user.id}/${projectId}/raw/clip_${c.id}.mp4`);
      }
      const scenes = Array.isArray(project.storyboard?.scenes) ? project.storyboard.scenes : [];
      for (let i = 1; i <= Math.min(20, scenes.length); i++) signedPaths.push(`${user.id}/${projectId}/animation/mix/scene_${i}.mp3`);
    } catch (signErr) {
      console.log('[start] signed upload preparation skipped', JSON.stringify({ error: signErr?.message || String(signErr) }));
    }
    const signedUploads = signedPaths.length ? await createSignedUploads(sb, 'clips', signedPaths) : {};
    console.log('[start] signed uploads ready', JSON.stringify({ count: Object.keys(signedUploads).length }));
    const buildCfg = (sandboxFields) => ({
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      jwt: token,
      jobId: jobRowId,
      projectId,
      userId: user.id,
      sourceUrl: project.source_url,
      sourceBlobUrl: project.source_blob_url || '',
      sourceParts: Array.isArray(project.source_parts) ? project.source_parts : [],
      sourceSize: Number(project.source_size) || 0,
      keepSource: project.keep_source !== false,
      sourceType: project.source_type,
      projectTitle: project.title || project.source_url || '',
      clipLen: project.clip_length || '30-60',
      quality: project.quality || '1080',
      options,
      maxClips,
      groqKey,
      openrouterKey,
      deepseekKey,
      deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      elevenlabsKey,
      models,
      appUrl: new URL(req.url).origin,
      ytCookies: process.env.YT_COOKIES || '',
      ytdlpProxy: process.env.YTDLP_PROXY || '',
      cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
      cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN || '',
      fontSha256,
      jobType,
      stage: requestedStage,
      clipId: clipId || '',
      clipPlan: clipPlan && typeof clipPlan === 'object' ? clipPlan : null,
      force: force === true,
      aiQuery: project.ai_query || '',
      outputFormats: Array.isArray(project.output_formats) && project.output_formats.length ? project.output_formats : ['9:16'],
      signedUploads,
      ...sandboxFields,
    });

    if (useGithubWorker) {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const cfg = buildCfg({
        sandboxId: '',
        sandboxTimeoutMs: 0,
        sdkSandboxTimeoutMs: 0,
        sandboxCreatedAt: nowSeconds,
        sandboxStartedAt: nowSeconds,
        fetchResumeSnapshotId: '',
        fetchResume: false,
      });
      // Provider API keys are injected from GitHub Actions secrets at run
      // time. The stored config holds only ids and non-secret options.
      for (const key of ['groqKey', 'openrouterKey', 'deepseekKey', 'elevenlabsKey', 'cloudflareAccountId', 'cloudflareApiToken', 'ytCookies', 'ytdlpProxy']) {
        delete cfg[key];
      }
      const configPath = `${user.id}/${projectId}/worker/job_${jobRowId || 'adhoc'}_${Date.now()}.json`;
      const configUrl = await putWorkerConfig(sb, configPath, cfg);
      const dispatched = await dispatchGithubWorker({
        mode: 'pipeline',
        configUrl,
        configPath,
        projectId,
        jobId: jobRowId || '',
        stage: requestedStage,
      });
      console.log('[start] dispatched GitHub worker', JSON.stringify({ projectId, jobId: jobRowId, stage: requestedStage, configPath, ...dispatched }));
      const run = await rememberGithubRun(sb, jobRowId, { stage: 'Queued on GitHub worker', progress: 2 });
      return Response.json({ ok: true, worker: 'github', stage: requestedStage, workflow: dispatched.workflow, repository: dispatched.repo, ...run });
    }

    console.log('[start] sandbox created', JSON.stringify({
      sandboxId: sandbox.sandboxId,
      requestedTimeoutMs: sandboxConfig.timeout,
      sdkTimeoutMs: sandbox.timeout,
      maxAllowedTimeoutMs: MAX_SANDBOX_TIMEOUT_MS,
      createdAt: new Date(createdAt).toISOString(),
      jobId: jobRowId,
      projectId,
      stage: requestedStage,
    }));
    const cfg = buildCfg({
      sandboxId: sandbox.sandboxId,
      sandboxTimeoutMs: sandboxConfig.timeout,
      sdkSandboxTimeoutMs: sandbox.timeout,
      sandboxCreatedAt: Math.floor(createdAt / 1000),
      sandboxStartedAt: Math.floor(sandboxStartedAt / 1000),
      fetchResumeSnapshotId: usedResumeSnapshotId || '',
      fetchResume: !!usedResumeSnapshotId,
    });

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
      'python3 -c "import sys; assert sys.version_info >= (3, 10), \\"Sandbox Python 3.10+ required\\""',
      'SETUP_START=$(date +%s)',
      (usedResumeSnapshotId || snapshotId) ? 'echo "using snapshot"; python3 -m pip install -q fonttools Pillow >>/tmp/pip.log 2>&1' : 'python3 -m pip install --upgrade pip >/tmp/pip.log 2>&1 && python3 -m pip install -r requirements.txt >>/tmp/pip.log 2>&1',
      'SETUP_END=$(date +%s)',
      'echo $(( (SETUP_END-SETUP_START)*1000 )) > setup_ms.txt',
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
    return fail('Could not start cloud worker: ' + errorReason(e));
  }
}
