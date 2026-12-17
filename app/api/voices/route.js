import { userClient, bearer } from '../../../lib/server';

export const runtime = 'nodejs';

let CACHE = { at: 0, data: null, keyPresent: false };
const TTL_MS = 10 * 60 * 1000;

function norm(s) { return String(s || '').trim(); }

function pickLabel(labels, key) {
  if (!labels || typeof labels !== 'object') return '';
  const v = labels[key] ?? labels[key.toLowerCase()] ?? labels[key.toUpperCase()];
  return norm(v);
}

function mapVoice(v) {
  const labels = (v && v.labels && typeof v.labels === 'object') ? v.labels : {};
  return {
    id: norm(v.voice_id),
    name: norm(v.name) || 'Unnamed voice',
    gender: pickLabel(labels, 'gender'),
    age: pickLabel(labels, 'age'),
    accent: pickLabel(labels, 'accent'),
    description: norm(v.description),
    use_case: pickLabel(labels, 'use_case') || pickLabel(labels, 'use case'),
    preview_url: norm(v.preview_url),
    category: norm(v.category),
    is_owner: !!v.is_owner,
  };
}

function isAllowedVoice(v) {
  // Only account's own or premade voices (no cloning/imitation of real people).
  const cat = norm(v.category).toLowerCase();
  if (v.is_owner) return true;
  if (cat === 'premade') return true;
  return false;
}

async function fetchAllVoices(apiKey) {
  const out = [];
  let next = null;
  for (let i = 0; i < 5; i++) {
    const url = new URL('https://api.elevenlabs.io/v2/voices');
    url.searchParams.set('page_size', '100');
    url.searchParams.set('include_total_count', 'false');
    // include premade + personal/workspace voices; saved is useful too
    // We'll fetch without voice_type filter then filter ourselves to be safe.
    if (next) url.searchParams.set('next_page_token', next);
    const r = await fetch(url.toString(), {
      headers: { 'xi-api-key': apiKey },
      cache: 'no-store',
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      const err = new Error(`ElevenLabs voices error (${r.status})`);
      err.status = r.status;
      err.detail = txt.slice(0, 300);
      throw err;
    }
    const j = await r.json();
    const voices = Array.isArray(j?.voices) ? j.voices : [];
    out.push(...voices);
    if (!j?.has_more || !j?.next_page_token) break;
    next = j.next_page_token;
  }
  // dedupe by id
  const seen = new Set();
  const deduped = [];
  for (const v of out) {
    const id = norm(v?.voice_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    deduped.push(v);
  }
  return deduped;
}

export async function GET(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const apiKey = norm(process.env.ELEVENLABS_API_KEY);
  if (!apiKey) {
    return Response.json({ error: 'Missing ELEVENLABS_API_KEY. Add it in Vercel environment variables.', voices: [] }, { status: 200 });
  }

  const now = Date.now();
  if (CACHE.data && CACHE.keyPresent && (now - CACHE.at) < TTL_MS) {
    return Response.json({ voices: CACHE.data, cached: true }, { status: 200, headers: { 'Cache-Control': 'private, max-age=60' } });
  }

  try {
    const raw = await fetchAllVoices(apiKey);
    const voices = raw.filter(isAllowedVoice).map(mapVoice).filter((v) => v.id);
    // Sort: premade first, then owned, then name
    voices.sort((a, b) => {
      const ap = a.category === 'premade' ? 0 : 1;
      const bp = b.category === 'premade' ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return a.name.localeCompare(b.name);
    });
    CACHE = { at: now, data: voices, keyPresent: true };
    return Response.json({ voices }, { status: 200, headers: { 'Cache-Control': 'private, max-age=60' } });
  } catch (e) {
    const status = e?.status || 500;
    const msg = status === 401 ? 'ElevenLabs API key is invalid.' : (e?.message || 'Could not load voices from ElevenLabs.');
    return Response.json({ error: msg, voices: [] }, { status: 200 });
  }
}
