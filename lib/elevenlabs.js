// Shared ElevenLabs helpers: pick the best multilingual model available on
// the account's plan, send the language code, and keep voice settings stable.

export const ELEVEN_MODEL_PRIORITY = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5'];
export const ELEVEN_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.8,
  style: 0.0,
  use_speaker_boost: true,
  speed: 1.0,
};
export const DEFAULT_PREMADE_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';
export const DEFAULT_PREMADE_VOICE_NAME = 'Rachel';

function norm(s) { return String(s || '').trim(); }

export function settingsForModel(modelId) {
  if (String(modelId || '').startsWith('eleven_v4')) {
    return { stability: ELEVEN_VOICE_SETTINGS.stability, similarity_boost: ELEVEN_VOICE_SETTINGS.similarity_boost };
  }
  return { ...ELEVEN_VOICE_SETTINGS };
}

let MODEL_CACHE = { key: '', at: 0, value: null };

async function fetchJsonWithTimeout(url, options, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { ok: r.ok, status: r.status, text, json };
  } finally {
    clearTimeout(timer);
  }
}

function supportsLanguage(model, lang) {
  if (!lang) return true;
  const languages = Array.isArray(model?.languages) ? model.languages : null;
  if (!languages || !languages.length) return true;
  const ids = new Set();
  for (const l of languages) {
    if (typeof l === 'string') ids.add(l.toLowerCase());
    else if (l && typeof l === 'object' && l.language_id) ids.add(String(l.language_id).toLowerCase());
  }
  return !ids.size || ids.has(lang) || ids.has(String(lang).split('-')[0]);
}

export async function getElevenModelCandidates(apiKey, language, force = false) {
  const lang = language ? norm(language).toLowerCase().split('-')[0] : '';
  const cacheKey = `${apiKey.slice(-8)}:${lang}`;
  const now = Date.now();
  if (!force && MODEL_CACHE.value && MODEL_CACHE.key === apiKey && now - MODEL_CACHE.at < 60 * 60 * 1000) {
    const cached = MODEL_CACHE.value;
    const byId = new Map((cached.models || []).map((m) => [m.model_id, m]));
    const filtered = ELEVEN_MODEL_PRIORITY.filter((id) => !byId.size || (byId.has(id) && supportsLanguage(byId.get(id), lang)));
    if (filtered.length) return { candidates: filtered, tier: cached.tier };
    // language fallback below
  }
  let models = [];
  let tier = '';
  try {
    const [mr, sr] = await Promise.all([
      fetchJsonWithTimeout('https://api.elevenlabs.io/v1/models', { headers: { 'xi-api-key': apiKey } }, 8000),
      fetchJsonWithTimeout('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': apiKey } }, 6000).catch(() => null),
    ]);
    if (mr.ok && Array.isArray(mr.json)) {
      models = mr.json.filter((m) => m && m.can_do_text_to_speech !== false && !m.requires_alpha_access && m.model_id);
    }
    if (sr?.ok && sr.json?.tier) tier = String(sr.json.tier);
  } catch {
    // Fall back to the priority list; the synthesis call handles plan errors.
  }
  MODEL_CACHE = { key: apiKey, at: now, value: { models, tier } };
  const byId = new Map(models.map((m) => [m.model_id, m]));
  let candidates = ELEVEN_MODEL_PRIORITY.filter((id) => !byId.size || (byId.has(id) && supportsLanguage(byId.get(id), lang)));
  if (!candidates.length) {
    candidates = ELEVEN_MODEL_PRIORITY.filter((id) => !byId.size || byId.has(id));
  }
  if (!candidates.length) candidates = ['eleven_multilingual_v2'];
  return { candidates, tier };
}

export async function resolveBestElevenModel(apiKey, language) {
  const { candidates, tier } = await getElevenModelCandidates(apiKey, language);
  return { model: candidates[0] || 'eleven_multilingual_v2', candidates, tier };
}

async function requestTts({ apiKey, voiceId, text, modelId, languageCode, voiceSettings, timeoutMs = 45000 }) {
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`);
  url.searchParams.set('output_format', 'mp3_44100_128');
  const payload = {
    text,
    model_id: modelId,
    apply_text_normalization: 'on',
  };
  if (languageCode) payload.language_code = languageCode;
  if (voiceSettings) payload.voice_settings = voiceSettings;
  const post = async (body) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url.toString(), {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const buf = Buffer.from(await r.arrayBuffer());
      const textBody = r.ok ? '' : buf.toString('utf8').slice(0, 500);
      return { ok: r.ok, status: r.status, buf, text: textBody };
    } finally {
      clearTimeout(timer);
    }
  };
  let res = await post(payload);
  if (!res.ok && [400, 422].includes(res.status)) {
    const low = res.text.toLowerCase();
    const p2 = { ...payload };
    let changed = false;
    if (p2.language_code && low.includes('language_code')) { delete p2.language_code; changed = true; }
    if (p2.voice_settings && /voice_settings|speed|style/.test(low)) {
      const vs = { ...p2.voice_settings };
      for (const k of ['speed', 'style', 'use_speaker_boost']) {
        if (low.includes(k) && k in vs) { delete vs[k]; changed = true; }
      }
      if (changed) p2.voice_settings = vs;
    }
    if (changed) res = await post(p2);
  }
  return res;
}

export async function synthesizeElevenSpeech({
  apiKey,
  text,
  voiceId,
  languageCode,
  modelId,
  voiceSettings,
  allowVoiceFallback = false,
  fetchVoices = true,
}) {
  const lang = languageCode ? norm(languageCode).toLowerCase().split('-')[0] : null;
  const { candidates, tier } = await getElevenModelCandidates(apiKey, lang);
  const order = [];
  if (modelId) order.push(modelId);
  for (const c of candidates) if (!order.includes(c)) order.push(c);
  if (!order.length) order.push('eleven_multilingual_v2');

  const tryVoice = async (vid) => {
    let last = null;
    for (const mid of order) {
      const settings = voiceSettings || settingsForModel(mid);
      const res = await requestTts({ apiKey, voiceId: vid, text, modelId: mid, languageCode: lang, voiceSettings: settings });
      if (res.ok && res.buf.length > 0) return { audio: res.buf, model: mid, voiceId: vid, tier };
      const detail = res.text || `status ${res.status}`;
      last = Object.assign(new Error(`ElevenLabs TTS failed (${res.status}): ${detail.slice(0, 300)}`), { status: res.status, detail });
      const low = detail.toLowerCase();
      if ([400, 402, 403, 404, 422].includes(res.status) && /model|plan|subscription|not available|unsupported|not allowed/.test(low)) {
        continue; // try next model
      }
      throw last;
    }
    throw last || new Error('ElevenLabs TTS failed');
  };

  try {
    return await tryVoice(voiceId);
  } catch (e) {
    if (!allowVoiceFallback || !voiceId || voiceId === DEFAULT_PREMADE_VOICE_ID) throw e;
    // If a selected voice is not available on the plan, use the standard premade voice.
    try {
      return await tryVoice(DEFAULT_PREMADE_VOICE_ID);
    } catch {
      throw e;
    }
  }
}
