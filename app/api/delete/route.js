import { userClient, bearer } from '../../../lib/server';
import { isFreshJob } from '../../../lib/jobs.mjs';
import {
  collectDubRefsFromProject,
  collectFreeSpaceTargets,
  deleteFilesVerified,
  deleteProjectByFiles,
  previewProjectFiles,
} from '../../../lib/storageDelete';

export const runtime = 'nodejs';

// A stale "running" row (dead worker, no heartbeat) must never block deletion.
async function runningJob(sb, projectId) {
  const { data } = await sb.from('jobs')
    .select('id,status,updated_at')
    .eq('project_id', projectId)
    .in('status', ['running', 'queued'])
    .limit(10);
  const now = Date.now();
  return (data || []).some((j) => isFreshJob(j, now));
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  const body = await req.json().catch(() => ({}));
  const { projectId, action } = body || {};

  if (action === 'delete_failed') {
    const { data: failed } = await sb.from('projects').select('*').eq('user_id', user.id).eq('status', 'failed');
    let deleted = 0;
    let filesDeleted = 0;
    let bytesFreed = 0;
    const failedFiles = [];
    const skipped = [];
    for (const p of (failed || [])) {
      if (await runningJob(sb, p.id)) {
        skipped.push({ projectId: p.id, error: 'A job is running for this project.' });
        continue;
      }
      const { data: clips } = await sb.from('clips').select('*').eq('project_id', p.id);
      const r = await deleteProjectByFiles(sb, user.id, p, clips || []);
      filesDeleted += r.filesDeleted || 0;
      bytesFreed += r.bytesFreed || 0;
      if (r.ok) deleted += 1;
      else {
        if (r.error) skipped.push({ projectId: p.id, error: r.error });
        for (const f of (r.failed || [])) failedFiles.push({ ...f, projectId: p.id });
      }
    }
    const ok = failedFiles.length === 0 && skipped.length === 0;
    return Response.json({
      ok,
      deleted,
      filesDeleted,
      bytesFreed,
      failed: failedFiles,
      error: ok ? undefined : (failedFiles.length
        ? `${failedFiles.length} file${failedFiles.length === 1 ? '' : 's'} could not be removed. Affected database rows were kept.`
        : (skipped[0]?.error || 'Some failed projects could not be deleted.')),
    });
  }

  if (action === 'delete_dub_lang') {
    const lang = String(body?.lang || '').trim().toLowerCase();
    if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });
    if (!lang) return Response.json({ error: 'Missing lang' }, { status: 400 });
    const { data: project } = await sb.from('projects').select('*').eq('id', projectId).eq('user_id', user.id).maybeSingle();
    if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
    if (await runningJob(sb, projectId)) {
      return Response.json({ error: 'A job is still running for this project. Wait for it to finish before deleting a dub.' }, { status: 409 });
    }
    const map = {};
    collectDubRefsFromProject(project, map, lang, 'clips');
    const res = await deleteFilesVerified(sb, {
      userId: user.id,
      projectId,
      buckets: ['clips'],
      paths: map,
      includeFolders: false,
    });
    if (!res.ok) {
      return Response.json({
        ok: false,
        filesDeleted: res.filesDeleted,
        bytesFreed: res.bytesFreed,
        failed: res.failed,
        error: `${res.failed.length} dub file${res.failed.length === 1 ? '' : 's'} could not be removed. The dub entry was kept so you can retry.`,
      }, { status: 500 });
    }
    const opts = (project.options && typeof project.options === 'object') ? { ...project.options } : {};
    const dub = (opts.dub && typeof opts.dub === 'object') ? { ...opts.dub } : {};
    const results = (dub.results && typeof dub.results === 'object') ? { ...dub.results } : {};
    delete results[lang];
    dub.results = results;
    opts.dub = dub;
    const { error } = await sb.from('projects').update({ options: opts }).eq('id', projectId);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true, filesDeleted: res.filesDeleted, bytesFreed: res.bytesFreed, failed: [] });
  }

  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });
  const { data: project } = await sb.from('projects').select('*').eq('id', projectId).eq('user_id', user.id).maybeSingle();
  if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });

  if (action === 'preview') {
    const { data: clips } = await sb.from('clips').select('*').eq('project_id', projectId);
    const info = await previewProjectFiles(sb, user.id, project, clips || []);
    return Response.json({ ok: true, ...info });
  }

  if (action === 'preview_free_space') {
    const { data: clips } = await sb.from('clips').select('*').eq('project_id', projectId);
    const targets = await collectFreeSpaceTargets(sb, user.id, project, clips || []);
    return Response.json({ ok: true, fileCount: targets.fileCount, bytes: targets.bytes });
  }

  if (action === 'free_space') {
    if (await runningJob(sb, projectId)) {
      return Response.json({ error: 'A job is still running for this project. Wait for it to finish before freeing space.' }, { status: 409 });
    }
    // Free space removes source parts in 'sources' plus working files
    // (story_scenes, story_chapters, caches) in 'clips'. Final clips/outputs stay.
    const { data: clips } = await sb.from('clips').select('*').eq('project_id', projectId);
    const targets = await collectFreeSpaceTargets(sb, user.id, project, clips || []);
    if (targets.sourceListError) {
      return Response.json({ ok: false, filesDeleted: 0, bytesFreed: 0, failed: [{ bucket: 'sources', path: `${user.id}/${projectId}`, error: targets.sourceListError }], error: 'Could not list stored source files. Try again.' }, { status: 500 });
    }
    const res = await deleteFilesVerified(sb, {
      userId: user.id,
      projectId,
      buckets: ['sources', 'clips'],
      paths: targets.paths,
      includeFolders: ['sources'],
    });
    if (!res.ok) {
      return Response.json({
        ok: false,
        filesDeleted: res.filesDeleted,
        bytesFreed: res.bytesFreed,
        failed: res.failed,
        error: `${res.failed.length} file${res.failed.length === 1 ? '' : 's'} could not be removed. Try again.`,
      }, { status: 500 });
    }
    const { error } = await sb.from('projects')
      .update({ source_parts: null, source_size: null })
      .eq('id', projectId);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true, filesDeleted: res.filesDeleted, bytesFreed: res.bytesFreed, failed: [] });
  }

  if (await runningJob(sb, projectId)) {
    return Response.json({ error: 'A job is still running for this project. Wait for it to finish before deleting.' }, { status: 409 });
  }
  const { data: clips } = await sb.from('clips').select('*').eq('project_id', projectId);
  const result = await deleteProjectByFiles(sb, user.id, project, clips || []);
  if (!result.ok) {
    return Response.json(result, { status: 500 });
  }
  return Response.json(result);
}
