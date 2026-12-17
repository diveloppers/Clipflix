import { userClient, bearer } from '../../../../lib/server';
import { synthesizeElevenSpeech } from '../../../../lib/elevenlabs';

export const runtime = 'nodejs';
export const maxDuration = 30;

const CACHE = new Map();
const TTL_MS = 60 * 60 * 1000;

function norm(s) { return String(s || '').trim(); }

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const apiKey = norm(process.env.ELEVENLABS_API_KEY);
  if (!apiKey) return Response.json({ error: 'Missing ELEVENLABS_API_KEY' }, { status: 400 });

  const { searchParams } = new URL(req.url);
  const voiceId = norm(searchParams.get('voiceId'));
  if (!voiceId || !/^[A-Za-z0-9_-]{4,80}$/.test(voiceId)) {
    return Response.json({ error: 'Invalid voiceId' }, { status: 400 });
  }

  const cacheKey = apiKey.slice(-8) + ':' + voiceId;
  const hit = CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return new Response(hit.bytes, { status: 200, headers: { 'Content-Type': hit.type, 'Cache-Control': 'private, max-age=3600' } });
  }

  const save = (bytes, type = 'audio/mpeg') => {
    if (bytes && bytes.length > 500) CACHE.set(cacheKey, { at: Date.now(), bytes, type });
    return new Response(bytes, { status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' } });
  };

  // Prefer ElevenLabs' own voice preview sample (no character cost).
  try {
    const meta = await fetchWithTimeout(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(voiceId)}`, {
      headers: { 'xi-api-key': apiKey },
    }, 8000);
    if (meta.ok) {
      const j = await meta.json().catch(() => ({}));
      const previewUrl = norm(j?.preview_url);
      if (previewUrl) {
        const audio = await fetchWithTimeout(previewUrl, {}, 8000);
        if (audio.ok) {
          const bytes = Buffer.from(await audio.arrayBuffer());
          if (bytes.length > 500) return save(bytes, audio.headers.get('content-type') || 'audio/mpeg');
        }
      }
    }
  } catch { /* fall through to short generated sample */ }

  // Fallback: generate a very short sample with the selected voice.
  try {
    const out = await synthesizeElevenSpeech({
      apiKey,
      text: 'Hello, this is how I sound.',
      voiceId,
      languageCode: null,
      allowVoiceFallback: false,
    });
    return save(out.audio, 'audio/mpeg');
  } catch (e) {
    return Response.json({ error: (e?.message || 'Could not load voice sample').slice(0, 300) }, { status: 502 });
  }
}
