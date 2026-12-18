import { userClient, bearer } from '../../../../../lib/server';
import { TRANSLATE_LANGUAGES } from '../../../../../lib/clipPlan.mjs';

export const runtime = 'nodejs';
export const maxDuration = 120;

// Translate edited captions while preserving word count and order (timing stays).
export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const lang = String(body.language || '');
  if (!TRANSLATE_LANGUAGES.some(([id]) => id === lang)) return Response.json({ error: 'Choose a supported language.' }, { status: 400 });
  const words = Array.isArray(body.words) ? body.words : [];
  if (!words.length) return Response.json({ error: 'No captions to translate.' }, { status: 400 });

  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const { data: st } = await sb.from('settings').select('groq_key').eq('user_id', ud.user.id).maybeSingle();
  const key = process.env.GROQ_API_KEY || st?.groq_key || '';
  if (!key) return Response.json({ error: 'No translation model key is configured.' }, { status: 500 });

  const label = TRANSLATE_LANGUAGES.find(([id]) => id === lang)?.[1] || lang;
  const source = words.map((w, i) => `${i + 1}. ${String(w.w ?? '')}`).join('\n');
  const prompt = `Translate each numbered caption word into ${label}. Keep the same number of lines and the same order. Output only one translated line per input line, prefixed with its number. Do not add explanations.\n\n${source}`;
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: prompt}],
        temperature: 0.2,
        max_tokens: 1200,
      }),
    });
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      return Response.json({ error: 'Translation failed: HTTP ' + r.status + ' ' + text.slice(0, 200) }, { status: 502 });
    }
    const j = await r.json().catch(() => ({}));
    const content = String(j.choices?.[0]?.message?.content || '');
    const translated = content.split(/\r?\n/).map((line) => {
      const m = line.match(/^\s*(\d+)[\.\)]?\s*(.*)$/);
      return m ? { idx: Number(m[1]) - 1, text: m[2].trim() } : null;
    }).filter(Boolean);
    const out = words.map((w, i) => {
      const t = translated.find((x) => x.idx === i)?.text;
      return { ...w, w: t || String(w.w ?? '') };
    });
    return Response.json({ ok: true, words: out, language: lang });
  } catch (e) {
    return Response.json({ error: (e && e.message) || String(e) }, { status: 500 });
  }
}
