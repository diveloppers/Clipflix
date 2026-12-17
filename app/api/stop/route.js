import { Sandbox } from '@vercel/sandbox';
import { userClient, bearer } from '../../../lib/server';

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data, error } = await sb.auth.getUser(token);
  const user = data && data.user;
  if (error || !user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const { sandboxId, reason, projectId, jobId } = await req.json();
    console.log('[stop] requested', JSON.stringify({ sandboxId, reason: reason || 'unspecified', projectId: projectId || null, jobId: jobId || null, userId: user.id, at: new Date().toISOString() }));
    const s = await Sandbox.get({ sandboxId });
    await s.stop();
    console.log('[stop] stopped', JSON.stringify({ sandboxId, reason: reason || 'unspecified', at: new Date().toISOString() }));
    return Response.json({ ok: true });
  } catch (e) {
    console.log('[stop] failed', JSON.stringify({ error: e.message }));
    return Response.json({ ok: false, error: e.message });
  }
}
