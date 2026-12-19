import {userClient, bearer} from '../../../../lib/server';

export const runtime = 'nodejs';

// GET https://api.elevenlabs.io/v1/user/subscription
// Requires an ElevenLabs key with the `user_read` permission. The key is never
// returned to the browser: only usage numbers and the reset date are.
const CACHE_TTL_MS = 60 * 1000;
let CACHE = {at: 0, data: null};

function norm(s) { return String(s || '').trim(); }

async function fetchSubscription(apiKey) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
      headers: {'xi-api-key': apiKey},
      signal: ctrl.signal,
      cache: 'no-store',
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return {ok: r.ok, status: r.status, json, text};
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req) {
  const token = bearer(req);
  if (!token) return Response.json({error: 'Not signed in'}, {status: 401});
  const sb = userClient(token);
  const {data: ud, error: ue} = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({error: 'Not signed in'}, {status: 401});

  const apiKey = norm(process.env.ELEVENLABS_API_KEY);
  if (!apiKey) {
    return Response.json({available: false, error: 'Missing ELEVENLABS_API_KEY. Add it in Vercel environment variables.'}, {status: 200});
  }

  const now = Date.now();
  if (CACHE.data && now - CACHE.at < CACHE_TTL_MS) {
    return Response.json({...CACHE.data, cached: true}, {status: 200});
  }

  try {
    const res = await fetchSubscription(apiKey);
    if (!res.ok) {
      const detail = norm(res.json?.detail?.message || res.json?.detail || res.json?.message || res.text).slice(0, 300);
      const hint = (res.status === 401 || res.status === 403)
        ? ' Check that the ElevenLabs key has the user_read permission.'
        : '';
      return Response.json({available: false, error: `ElevenLabs subscription check failed (${res.status}).${hint} ${detail}`.trim()}, {status: 200});
    }
    const j = res.json || {};
    const used = Math.max(0, Number(j.character_count) || 0);
    const limit = Math.max(0, Number(j.character_limit) || 0);
    const resetUnix = Number(j.next_character_count_reset_unix) || 0;
    const data = {
      available: true,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      resetAt: resetUnix ? new Date(resetUnix * 1000).toISOString() : null,
      tier: norm(j.tier) || '',
      status: norm(j.status) || '',
    };
    CACHE = {at: now, data};
    return Response.json(data, {status: 200, headers: {'Cache-Control': 'private, max-age=30'}});
  } catch (e) {
    const msg = e?.name === 'AbortError' ? 'ElevenLabs subscription request timed out.' : (e?.message || 'Could not check ElevenLabs credits.');
    return Response.json({available: false, error: String(msg).slice(0, 300)}, {status: 200});
  }
}
