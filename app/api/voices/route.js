import { userClient, bearer } from '../../../lib/server';
import { PREMADE_VOICES, mergeVoices } from '../../../lib/voices';

export const runtime = 'nodejs';

let CACHE = { at: 0, data: null, keyPresent: false };
const TTL_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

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

async function fetchWithTimeout(url, options, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPage(apiKey, next, timeoutMs) {
  const url = new URL('https://api.elevenlabs.io/v2/voices');
  url.searchParams.set('page_size', '100');
  url.searchParams.set('include_total_count', 'false');
  if (next) url.searchParams.set('next_page_token', next);
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchWithTimeout(url.toString(), { headers: { 'xi-api-key': apiKey } }, timeoutMs);
      if (r.ok) return await r.json();
      const txt = await r.text().catch(() => '');
      const err = new Error(`ElevenLabs voices error (${r.status})`);
      err.status = r.status;
      err.detail = txt.slice(0, 300);
      if (r.status < 500 && r.status !== 429) throw err;
      lastErr = err;
    } catch (e) {
      if (e?.name === 'AbortError') {
        lastErr = new Error('ElevenLabs voices request timed out after 8 seconds');
      } else if (e?.status && e.status < 500 && e.status !== 429) {
        throw e;
      } else {
        lastErr = e;
      }
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw lastErr || new Error('Could not load voices from ElevenLabs.');
}

async function fetchAllVoices(apiKey, timeoutMs = FETCH_TIMEOUT_MS) {
  const out = [];
  let next = null;
  // Premade first page is capped and we only allow premade/owned voices.
  for (let i = 0; i < 4; i++) {
    const j = await fetchPage(apiKey, next, timeoutMs);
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
    return Response.json({ error: 'Missing ELEVENLABS_API_KEY. Add it in Vercel environment variables.', voices: PREMADE_VOICES }, { status: 200 });
  }

  const now = Date.now();
  if (CACHE.data && CACHE.keyPresent && (now - CACHE.at) < TTL_MS) {
    return Response.json({ voices: CACHE.data, cached: true }, { status: 200, headers: { 'Cache-Control': 'private, max-age=300, stale-while-revalidate=600' } });
  }

  try {
    const raw = await fetchAllVoices(apiKey, FETCH_TIMEOUT_MS);
    const voices = raw.filter(isAllowedVoice).map(mapVoice).filter((v) => v.id);
    // Include built-in premade voices so even a partial API response is complete.
    const merged = mergeVoices(voices);
    CACHE = { at: now, data: merged, keyPresent: true };
    return Response.json({ voices: merged }, { status: 200, headers: { 'Cache-Control': 'private, max-age=300, stale-while-revalidate=600' } });
  } catch (e) {
    const status = e?.status || 500;
    const msg = status === 401 ? 'ElevenLabs API key is invalid.' : (e?.message || 'Could not load voices from ElevenLabs.');
    // Still return built-in premade voices so the picker works while the API is slow/down.
    const fallback = mergeVoices(CACHE.data || []);
    return Response.json({ error: msg, voices: fallback, fallback: true }, { status: 200 });
  }
}
