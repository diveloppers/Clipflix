import {userClient, bearer} from '../../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 120;

function parseJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(raw); } catch { /* fall through */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* ignore */ } }
  return null;
}

async function callModel(url, key, model, messages) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
      body: JSON.stringify({model, messages, temperature: 0.4, response_format: {type: 'json_object'}}),
      signal: ctrl.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${model}: HTTP ${r.status} ${text.slice(0, 200)}`);
    const j = JSON.parse(text);
    const content = j?.choices?.[0]?.message?.content || '';
    const parsed = parseJson(content);
    if (!parsed) throw new Error(`${model}: returned no JSON`);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

async function llmJson(messages) {
  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  const openrouterKey = process.env.OPENROUTER_API_KEY || '';
  const errors = [];
  if (deepseekKey) {
    try {
      return await callModel('https://api.deepseek.com/chat/completions', deepseekKey, process.env.DEEPSEEK_MODEL || 'deepseek-chat', messages);
    } catch (e) { errors.push(String(e?.message || e)); }
  }
  if (openrouterKey) {
    const models = String(process.env.OPENROUTER_MODELS || '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const model of (models.length ? models : ['openai/gpt-4o-mini'])) {
      try { return await callModel('https://openrouter.ai/api/v1/chat/completions', openrouterKey, model, messages); }
      catch (e) { errors.push(String(e?.message || e)); }
    }
  }
  throw new Error(errors.slice(-2).join(' | ') || 'No AI key configured.');
}

function words(text) { return String(text || '').trim().split(/\s+/).filter(Boolean); }

function trimTo(text, maxChars) {
  const ws = words(text);
  let out = '';
  for (const w of ws) {
    const next = out ? out + ' ' + w : w;
    if (next.length > maxChars) break;
    out = next;
  }
  if (!out) out = ws.slice(0, 1).join('').slice(0, Math.max(1, maxChars));
  return out.trim();
}

// Deterministic safety net when the model is unavailable: keep every scene,
// shorten proportionally and never invent new text.
function proportionalShorten(scenes, targetChars) {
  const total = scenes.reduce((n, s) => n + String(s.narration || '').length, 0) || 1;
  return scenes.map((s) => {
    const share = String(s.narration || '').length / total;
    const budget = Math.max(12, Math.floor(targetChars * share));
    return {id: s.id, narration: trimTo(s.narration, budget)};
  });
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({error: 'Not signed in'}, {status: 401});
  const sb = userClient(token);
  const {data: ud, error: ue} = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({error: 'Not signed in'}, {status: 401});

  const body = await req.json().catch(() => ({}));
  const projectId = String(body.projectId || '');
  const targetChars = Math.max(20, Number(body.targetChars) || 0);
  if (!projectId) return Response.json({error: 'Missing projectId'}, {status: 400});

  const {data: project} = await sb.from('projects').select('id,user_id,storyboard,title').eq('id', projectId).maybeSingle();
  if (!project || project.user_id !== ud.user.id) return Response.json({error: 'Project not found'}, {status: 404});
  const storyboard = project.storyboard && typeof project.storyboard === 'object' ? project.storyboard : {};
  const scenes = (Array.isArray(storyboard.scenes) ? storyboard.scenes : []).filter((s) => s && typeof s === 'object');
  if (!scenes.length) return Response.json({error: 'This project has no scene narration to shorten.'}, {status: 400});

  const beforeChars = scenes.reduce((n, s) => n + String(s.narration || '').length, 0);
  let narrations = null;
  let fallback = false;
  try {
    const out = await llmJson([
      {role: 'system', content: 'You shorten narration for short videos. Reply with ONLY valid JSON.'},
      {role: 'user', content: `Rewrite each scene narration so the TOTAL is at most ${targetChars} characters, keeping the meaning, order and every scene id. Do not add new facts.\n\nScenes JSON:\n${JSON.stringify(scenes.map((s, i) => ({id: s.id || 's' + (i + 1), narration: s.narration || ''}))).slice(0, 12000)}\n\nReturn ONLY: {"narrations":[{"id":"...","narration":"..."}]}`},
    ]);
    const list = Array.isArray(out?.narrations) ? out.narrations : [];
    const byId = new Map(list.map((n) => [String(n?.id || ''), String(n?.narration || '').trim()]));
    narrations = scenes.map((s, i) => ({id: s.id || 's' + (i + 1), narration: byId.get(String(s.id || 's' + (i + 1))) || String(s.narration || '')}));
    const after = narrations.reduce((n, s) => n + s.narration.length, 0);
    if (after > targetChars * 1.15) narrations = proportionalShorten(scenes, targetChars);
  } catch {
    fallback = true;
    narrations = proportionalShorten(scenes, targetChars);
  }

  const afterChars = narrations.reduce((n, s) => n + s.narration.length, 0);
  return Response.json({ok: true, narrations, beforeChars, afterChars, targetChars, fallback});
}
