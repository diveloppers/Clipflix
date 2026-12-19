import { Sandbox } from '@vercel/sandbox';
import { userClient, bearer } from '../../../lib/server';
import { isGithubWorkerMode } from '../../../lib/githubWorker.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;
  if (isGithubWorkerMode()) {
    return Response.json({ ok: false, error: 'Snapshots are not used in GitHub worker mode.' }, { status: 400 });
  }
  try {
    const { sandboxId, projectId, jobId, reason } = await req.json();
    if (!sandboxId || !projectId) return Response.json({ error: 'Missing sandboxId or projectId' }, { status: 400 });
    const { data: project } = await sb.from('projects').select('id,user_id,options').eq('id', projectId).maybeSingle();
    if (!project || project.user_id !== user.id) return Response.json({ error: 'Project not found' }, { status: 404 });
    console.log('[snapshot] requested', JSON.stringify({ sandboxId, projectId, jobId: jobId || null, reason: reason || 'unspecified', at: new Date().toISOString() }));
    const s = await Sandbox.get({ sandboxId });
    const snap = await s.snapshot({ expiration: 12 * 60 * 60 * 1000 });
    const snapshotId = snap?.snapshotId || snap?.id || '';
    if (!snapshotId) throw new Error('Snapshot returned no id');
    const opts = (project.options && typeof project.options === 'object') ? { ...project.options } : {};
    const fs = (opts.fetchState && typeof opts.fetchState === 'object') ? { ...opts.fetchState } : {};
    fs.snapshotId = snapshotId;
    fs.snapshotReason = reason || 'fetch_failed';
    fs.snapshotAt = new Date().toISOString();
    opts.fetchState = fs;
    await sb.from('projects').update({ options: opts }).eq('id', projectId);
    console.log('[snapshot] saved', JSON.stringify({ sandboxId, projectId, snapshotId, reason: reason || 'unspecified', at: new Date().toISOString() }));
    return Response.json({ ok: true, snapshotId });
  } catch (e) {
    console.log('[snapshot] failed', JSON.stringify({ error: e?.message || String(e) }));
    return Response.json({ ok: false, error: e?.message || String(e) }, { status: 500 });
  }
}
