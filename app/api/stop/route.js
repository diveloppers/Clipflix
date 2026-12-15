import { Sandbox } from '@vercel/sandbox';
import { userClient, bearer } from '../../../lib/server';

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const { sandboxId } = await req.json();
    const s = await Sandbox.get({ sandboxId });
    await s.stop();
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ ok: false, error: e.message });
  }
}
