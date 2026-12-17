import { userClient, bearer } from '../../../lib/server';

export const runtime = 'nodejs';

const BLOB_HOST = 'blob.vercel-storage.com';

function pathFromUrl(value) {
  const s = String(value || '').trim();
  if (!/^https?:\/\//i.test(s)) return s;
  if (s.includes(BLOB_HOST)) return ''; // legacy Blob: nothing to delete in Supabase
  const m = s.match(/\/object\/(?:public\/|authenticated\/)?[^/]+\/(.+?)(?:\?|$)/);
  return m ? decodeURIComponent(m[1]) : '';
}

function collectOutputRef(ref, paths) {
  if (!ref) return;
  if (typeof ref === 'string') {
    const p = pathFromUrl(ref);
    if (p) paths.add(p);
    return;
  }
  if (typeof ref !== 'object') return;
  if (Array.isArray(ref.parts)) {
    for (const part of ref.parts) {
      const p = typeof part === 'string' ? part : (part && part.path);
      if (p) paths.add(String(p));
    }
  }
  const p = ref.path || ref.pathname || ref.storage_path;
  if (p && !/^https?:\/\//i.test(String(p))) paths.add(String(p));
  if (ref.url) {
    const fromUrl = pathFromUrl(ref.url);
    if (fromUrl) paths.add(fromUrl);
  }
}

function collectSourceParts(project, paths) {
  if (!Array.isArray(project?.source_parts)) return;
  for (const part of project.source_parts) {
    const p = typeof part === 'string' ? part : (part && part.path);
    if (p) paths.add(String(p));
  }
}

function collectDubRefsFromProject(project, paths, onlyLang = null) {
  const results = project?.options?.dub?.results;
  if (!results || typeof results !== 'object') return;
  for (const [lang, r] of Object.entries(results)) {
    if (onlyLang && lang !== onlyLang) continue;
    if (!r || typeof r !== 'object') continue;
    collectOutputRef(r.video, paths);
    collectOutputRef(r.audio, paths);
    collectOutputRef(r.srt, paths);
    collectOutputRef(r.vtt, paths);
  }
}

async function removePaths(sb, paths, bucket = 'clips') {
  const arr = [...paths].filter(Boolean);
  if (!arr.length) return;
  const { error } = await sb.storage.from(bucket).remove(arr);
  if (error) console.error('storage remove failed', error.message);
}

async function removeClipStorage(sb, userId, clips, project = null) {
  const paths = new Set();
  for (const c of (clips || [])) {
    if (c.output_path) paths.add(c.output_path);
    if (c.thumbnail_path) paths.add(c.thumbnail_path);
    if (c.storage_path) paths.add(c.storage_path);
    if (c.outputs && typeof c.outputs === 'object') {
      for (const v of Object.values(c.outputs)) collectOutputRef(v, paths);
    }
  }
  if (project) {
    collectDubRefsFromProject(project, paths);
  }
  const sourcePaths = new Set();
  if (project) collectSourceParts(project, sourcePaths);
  const clipIds = new Set((clips || []).map((c) => c.id).filter(Boolean));
  if (clipIds.size) {
    const { data: rootListed } = await sb.storage.from('clips').list(userId, { limit: 1000 });
    for (const obj of (rootListed || [])) {
      const name = obj?.name || '';
      for (const id of clipIds) {
        if (name === `${id}.mp4` || name.startsWith(`${id}.`) || name.startsWith(`${id}_`) || name.startsWith(`${id}-`) || name.startsWith(`${id}/`)) {
          paths.add(`${userId}/${name}`);
        }
      }
    }
  }
  for (const id of clipIds) {
    const { data: nested } = await sb.storage.from('clips').list(`${userId}/${id}`, { limit: 1000 });
    for (const obj of (nested || [])) {
      if (obj?.name) paths.add(`${userId}/${id}/${obj.name}`);
    }
  }
  if (project?.id) {
    paths.add(`${userId}/project_${project.id}.jpg`);
    const walk = async (bucket, prefix, out, depth = 0) => {
      if (depth > 6) return;
      const { data: listed } = await sb.storage.from(bucket).list(prefix, { limit: 1000 });
      for (const obj of (listed || [])) {
        const name = obj?.name || '';
        if (!name) continue;
        const child = `${prefix}/${name}`;
        if (!obj.id && (!obj.metadata || Object.keys(obj.metadata).length === 0)) await walk(bucket, child, out, depth + 1);
        else out.add(child);
      }
    };
    await walk('clips', `${userId}/${project.id}`, paths);
    // Also remove any partial/unlisted source parts under this project's folder.
    await walk('sources', `${userId}/${project.id}`, sourcePaths);
  }
  await removePaths(sb, paths, 'clips');
  await removePaths(sb, sourcePaths, 'sources');
}

async function deleteProjectFully(sb, userId, projectId) {
  const { data: project } = await sb.from('projects')
    .select('id,user_id,status,options,source_parts')
    .eq('id', projectId).maybeSingle();
  if (!project) return { error: 'Project not found', status: 404 };

  const { data: running } = await sb.from('jobs').select('id').eq('project_id', projectId).eq('status', 'running').limit(1);
  if (running && running.length > 0) {
    return { error: 'A job is still running for this project. Wait for it to finish before deleting.', status: 409 };
  }

  const { data: clips } = await sb.from('clips').select('id,output_path,thumbnail_path,storage_path,outputs').eq('project_id', projectId);
  await removeClipStorage(sb, userId, clips || [], project);

  const { error } = await sb.from('projects').delete().eq('id', projectId);
  if (error) return { error: error.message, status: 500 };
  return { ok: true };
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
    const { data: failed } = await sb.from('projects').select('id').eq('user_id', user.id).eq('status', 'failed');
    let deleted = 0;
    for (const p of (failed || [])) {
      const r = await deleteProjectFully(sb, user.id, p.id);
      if (r.ok) deleted++;
    }
    return Response.json({ ok: true, deleted });
  }

  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });

  if (action === 'free_space') {
    const { data: project } = await sb.from('projects').select('id,source_parts,options').eq('id', projectId).maybeSingle();
    if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
    const { data: running } = await sb.from('jobs').select('id').eq('project_id', projectId).eq('status', 'running').limit(1);
    if (running && running.length > 0) {
      return Response.json({ error: 'A job is still running for this project. Wait for it to finish before freeing space.', status: 409 }, { status: 409 });
    }
    // Free space deletes only the stored source parts; clips and transcript stay.
    const paths = new Set();
    collectSourceParts(project, paths);
    const walkSources = async (prefix, depth = 0) => {
      if (depth > 6) return;
      const { data: listed } = await sb.storage.from('sources').list(prefix, { limit: 1000 });
      for (const obj of (listed || [])) {
        const name = obj?.name || '';
        if (!name) continue;
        const child = `${prefix}/${name}`;
        if (!obj.id && (!obj.metadata || Object.keys(obj.metadata).length === 0)) await walkSources(child, depth + 1);
        else paths.add(child);
      }
    };
    await walkSources(`${user.id}/${projectId}`);
    await removePaths(sb, paths, 'sources');
    const { error } = await sb.from('projects')
      .update({ source_parts: null, source_size: null })
      .eq('id', projectId);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true });
  }

  if (action === 'delete_dub_lang') {
    const lang = String(body?.lang || '').trim().toLowerCase();
    if (!lang) return Response.json({ error: 'Missing lang' }, { status: 400 });
    const { data: project } = await sb.from('projects').select('id,options').eq('id', projectId).maybeSingle();
    if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
    const paths = new Set();
    collectDubRefsFromProject(project, paths, lang);
    await removePaths(sb, paths, 'clips');
    const opts = (project.options && typeof project.options === 'object') ? { ...project.options } : {};
    const dub = (opts.dub && typeof opts.dub === 'object') ? { ...opts.dub } : {};
    const results = (dub.results && typeof dub.results === 'object') ? { ...dub.results } : {};
    delete results[lang];
    dub.results = results;
    opts.dub = dub;
    await sb.from('projects').update({ options: opts }).eq('id', projectId);
    return Response.json({ ok: true });
  }

  const r = await deleteProjectFully(sb, user.id, projectId);
  if (r.error) return Response.json({ error: r.error }, { status: r.status || 400 });
  return Response.json({ ok: true });
}
