import { userClient, bearer } from '../../../../lib/server';
import { synthesizeElevenSpeech, getElevenModelCandidates } from '../../../../lib/elevenlabs';
import { defaultPremadeForGender, normalizeGender } from '../../../../lib/voices';

export const runtime = 'nodejs';
export const maxDuration = 60;

function norm(s) { return String(s || '').trim(); }

async function fetchJsonWithTimeout(url, options, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: r.ok, status: r.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });

  const env = process.env.VERCEL_ENV || process.env.NODE_ENV || 'unknown';
  const apiKey = norm(process.env.ELEVENLABS_API_KEY);
  if (!apiKey) {
    return Response.json({ error: 'Missing ELEVENLABS_API_KEY in Vercel environment variables.', vercelEnv: env }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const gender = normalizeGender(body.gender || '');
  let voiceId = norm(body.voiceId) || defaultPremadeForGender(gender).id;
  const voiceName = norm(body.voiceName) || '';

  // 1) Check key by listing voices.
  const voicesRes = await fetchJsonWithTimeout('https://api.elevenlabs.io/v2/voices?page_size=1', {
    headers: { 'xi-api-key': apiKey },
  }, 10000);
  if (!voicesRes.ok) {
    let detail = '';
    try {
      const j = voicesRes.json;
      detail = (j?.detail?.message) || (typeof j?.detail === 'string' ? j.detail : '') || j?.message || voicesRes.text;
    } catch { detail = voicesRes.text; }
    const msg = `ElevenLabs key check failed (${voicesRes.status}): ${String(detail || 'Unknown error').slice(0, 400)}`;
    return Response.json({ error: msg, vercelEnv: env, step: 'list_voices' }, { status: 400 });
  }

  // 2) Synthesize "Hello".
  try {
    const { candidates } = await getElevenModelCandidates(apiKey, 'en');
    let lastErr = null;
    for (const modelId of (candidates || ['eleven_multilingual_v2'])) {
      try {
        const out = await synthesizeElevenSpeech({
          apiKey,
          text: 'Hello',
          voiceId,
          languageCode: 'en',
          modelId,
          allowVoiceFallback: true,
        });
        return new Response(out.audio, {
          status: 200,
          headers: {
            'Content-Type': 'audio/mpeg',
            'Cache-Control': 'no-store',
            'X-Vercel-Env': env,
            'X-TTS-Model': out.model || modelId,
            'X-TTS-Voice-Id': out.voiceId || voiceId,
            'X-TTS-Voice-Name': voiceName,
          },
        });
      } catch (e) {
        lastErr = e;
        const status = e?.status || 0;
        const msg = String(e?.message || '').toLowerCase();
        if (status && [400,402,403,404,422].includes(status) && (msg.includes('model') || msg.includes('plan') || msg.includes('subscription'))) {
          continue;
        }
        throw e;
      }
    }
    throw lastErr || new Error('Could not synthesize test audio.');
  } catch (e) {
    const msg = e?.message || 'Voice test failed';
    const status = e?.status === 401 ? 400 : 502;
    return Response.json({ error: String(msg).slice(0, 500), vercelEnv: env, step: 'synthesize', voiceId }, { status });
  }
}
