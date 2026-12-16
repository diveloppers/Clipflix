import { del } from '@vercel/blob';
import { userClient, bearer } from '../../../lib/server';

export const runtime = 'nodejs';

async function deleteBlobUrl(url) {
  if (!url) return;
  try {
    await del(url);
  } catch (e) {
    console.error('blob delete failed', e?.message || e);
  }
}

async function removeClipStorage(sb, userId, clips) {
  const paths = new Set();
  const blobUrls = [];
  for (const c of (clips || [])) {
    if (c.output_path) paths.add(c.output_path);
    if (c.thumbnail_path) paths.add(c.thumbnail_path);
    if (c.outputs && typeof c.outputs === 'object') {
      for (const v of Object.values(c.outputs)) {
        if (typeof v === 'string' && v) paths.add(v);
        else if (v && typeof v === 'object') {
          if (v.storage === 'supabase' && v.path) paths.add(v.path);
          if (v.storage === 'blob' && v.url) blobUrls.push(v.url);
          if (!v.storage && v.path) paths.add(v.path);
          if (!v.storage && v.url && String(v.url).includes('blob.vercel-storage.com')) blobUrls.push(v.url);
        }
      }
    }
  }
  const clipIds = new Set((clips || []).map((c) => c.id).filter(Boolean));
  if (clipIds.size > 0) {
    const { data: listed } = await sb.storage.from('clips').list(userId, { limit: 1000 });
    for (const obj of (listed || [])) {
      const name = obj?.name || '';
      for (const id of clipIds) {
        if (name === `${id}.mp4` || name === `${id}.jpg` || name.startsWith(`${id}.`) || name.startsWith(`${id}-`) || name.startsWith(`${id}/`)) {
          paths.add(`${userId}/${name}`);
        }
      }
    }
    for (const id of clipIds) {
      const { data: nested } = await sb.storage.from('clips').list(`${userId}/${id}`, { limit: 1000 });
      for (const obj of (nested || [])) {
        if (obj?.name) paths.add(`${userId}/${id}/${obj.name}`);
      }
    }
  }
  const arr = [...paths].filter(Boolean);
  if (arr.length > 0) {
    const { error } = await sb.storage.from('clips').remove(arr);
    if (error) console.error('storage remove failed', error.message);
  }
  for (const url of blobUrls) {
    await deleteBlobUrl(url);
  }
}

async function deleteProjectFully(sb, userId, projectId) {
  const { data: project } = await sb.from('projects').select('id,user_id,source_blob_url,status').eq('id', projectId).maybeSingle();
  if (!project) return { error: 'Project not found', status: 404 };

  const { data: running } = await sb.from('jobs').select('id').eq('project_id', projectId).eq('status', 'running').limit(1);
  if (running && running.length > 0) {
    return { error: 'A job is still running for this project. Wait for it to finish before deleting.', status: 409 };
  }

  const { data: clips } = await sb.from('clips').select('id,output_path,thumbnail_path,outputs').eq('project_id', projectId);
  await removeClipStorage(sb, userId, clips || []);
  await deleteBlobUrl(project.source_blob_url);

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
    const { data: project } = await sb.from('projects').select('id,source_blob_url').eq('id', projectId).maybeSingle();
    if (!project) return Response.json({ error: 'Project not found' }, { status: 404 });
    const { data: running } = await sb.from('jobs').select('id').eq('project_id', projectId).eq('status', 'running').limit(1);
    if (running && running.length > 0) {
      return Response.json({ error: 'A job is still running for this project. Wait for it to finish before freeing space.', status: 409 }, { status: 409 });
    }
    await deleteBlobUrl(project.source_blob_url);
    await sb.from('projects').update({ source_blob_url: null, source_size: null }).eq('id', projectId);
    return Response.json({ ok: true });
  }

  const r = await deleteProjectFully(sb, user.id, projectId);
  if (r.error) return Response.json({ error: r.error }, { status: r.status || 400 });
  return Response.json({ ok: true });
}
