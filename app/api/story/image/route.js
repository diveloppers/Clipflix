import { userClient, bearer } from '../../../../lib/server';

export const runtime = 'nodejs';
export const maxDuration = 120;

function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

async function llm(prompt, system, { openrouterKey, deepseekKey, deepseekModel }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  const body = (model) => ({ model, messages, temperature: 0.5, response_format: { type: 'json_object' } });

  if (deepseekKey) {
    const r = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + deepseekKey },
      body: JSON.stringify(body(deepseekModel || 'deepseek-chat')),
    });
    const t = await r.text();
    if (!r.ok) throw new Error('DeepSeek error: ' + t.slice(0, 300));
    const j = JSON.parse(t);
    const content = j?.choices?.[0]?.message?.content || '';
    return safeJson(content) || { text: content };
  }
  if (openrouterKey) {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + openrouterKey },
      body: JSON.stringify(body('openai/gpt-4o-mini')),
    });
    const t = await r.text();
    if (!r.ok) throw new Error('OpenRouter error: ' + t.slice(0, 300));
    const j = JSON.parse(t);
    const content = j?.choices?.[0]?.message?.content || '';
    return safeJson(content) || { text: content };
  }
  throw new Error('Missing AI key');
}

async function generateImageCloudflare({ accountId, token, prompt, steps, seed }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
  const body = { prompt: String(prompt).slice(0, 2048), steps: Math.max(1, Math.min(8, Number(steps) || 4)) };
  if (Number.isFinite(Number(seed))) body.seed = Math.floor(Number(seed));
  let res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let text = await res.text();
  // if seed is rejected due to schema, retry without it
  if (!res.ok && /seed|additional/i.test(text) && body.seed !== undefined) {
    const body2 = { prompt: body.prompt, steps: body.steps };
    res = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body2) });
    text = await res.text();
  }
  if (!res.ok) throw new Error('Cloudflare image error: ' + text.slice(0, 400));
  const j = JSON.parse(text);
  const b64 = j?.result?.image || j?.image;
  if (!b64) throw new Error('Cloudflare image response missing image');
  return Buffer.from(b64, 'base64');
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const sb = userClient(token);
  const { data: ud, error: ue } = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const user = ud.user;

  const body = await req.json().catch(() => ({}));
  const { projectId, sceneIndex, action } = body || {};
  if (!projectId) return Response.json({ error: 'Missing projectId' }, { status: 400 });
  const idx = Number(sceneIndex);
  if (!Number.isInteger(idx) || idx < 0) return Response.json({ error: 'Invalid sceneIndex' }, { status: 400 });

  const { data: project } = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project || project.user_id !== user.id) return Response.json({ error: 'Project not found' }, { status: 404 });
  const storyboard = project.storyboard && typeof project.storyboard === 'object' ? project.storyboard : null;
  const scenes = Array.isArray(storyboard?.scenes) ? [...storyboard.scenes] : [];
  if (!scenes[idx]) return Response.json({ error: 'Scene not found' }, { status: 404 });

  const openrouterKey = process.env.OPENROUTER_API_KEY || '';
  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  const deepseekModel = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const cfId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const cfToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();

  if (action === 'regen_narration') {
    if (!openrouterKey && !deepseekKey) return Response.json({ error: 'Missing AI key' }, { status: 400 });
    const scene = scenes[idx];
    const prompt = `Rewrite the narration for this one scene. Keep it short and spoken (one or two sentences). Return ONLY JSON {"narration":"..."}.\n\nStory title: ${project.title || ''}\nStyle bible: ${JSON.stringify(storyboard?.style_bible || {})}\nScene image prompt: ${scene.image_prompt || ''}\nCurrent narration: ${scene.narration || ''}`;
    const out = await llm(prompt, 'You write short voiceover narration. Reply with ONLY valid JSON.', { openrouterKey, deepseekKey, deepseekModel });
    const narration = String(out?.narration || out?.text || '').trim();
    if (!narration) return Response.json({ error: 'LLM returned no narration' }, { status: 500 });
    scenes[idx] = { ...scene, narration: narration.slice(0, 500) };
    const { error } = await sb.from('projects').update({ storyboard: { ...(storyboard || {}), scenes } }).eq('id', projectId);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    return Response.json({ ok: true, scene: scenes[idx] });
  }

  // default: regenerate image
  if (!cfId || !cfToken) return Response.json({ error: 'Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN' }, { status: 400 });
  const scene = scenes[idx];
  const prompt = String(scene.image_prompt || scene.narration || 'A cinematic illustration').slice(0, 2048);
  // deterministic seed per project+scene
  let seedBase = 0;
  for (const ch of String(projectId)) seedBase = ((seedBase * 31) + ch.charCodeAt(0)) >>> 0;
  const seed = (seedBase + idx * 101) % 2147483647;
  const bytes = await generateImageCloudflare({ accountId: cfId, token: cfToken, prompt, steps: 4, seed });
  // Log neuron usage (FLUX.1 Schnell: 4.80/tile * 4 tiles + 9.60/step * 4 steps = 57.6).
  const neurons = Math.round((4.8 * 4) + (9.6 * 4));
  try {
    const { error: logErr } = await sb.from('ai_logs').insert({
      user_id: user.id,
      project_id: projectId,
      provider: 'cloudflare',
      model: 'cloudflare-flux-1-schnell',
      input_tokens: neurons,
      output_tokens: 0,
      prompt_tokens: neurons,
      success: true,
      raw: { scene: idx + 1, steps: 4, seed, source: 'regen' },
    });
    if (logErr) console.error('[story/image] neuron log failed:', logErr.message || logErr);
  } catch (logEx) {
    console.error('[story/image] neuron log failed:', logEx?.message || String(logEx));
  }
  const path = `${user.id}/${projectId}/story/scene_${idx + 1}_${Date.now()}.jpg`;
  const up = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/clips/${path}`, {
    method: 'POST',
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
    body: bytes,
  });
  if (!up.ok) {
    const t = await up.text().catch(() => '');
    return Response.json({ error: 'Storage upload failed: ' + t.slice(0, 200) }, { status: 500 });
  }
  const publicUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/clips/${path}`;
  scenes[idx] = { ...scene, image_path: path, image_url: publicUrl, image_seed: seed, image_steps: 4 };
  const { error } = await sb.from('projects').update({ storyboard: { ...(storyboard || {}), scenes } }).eq('id', projectId);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true, scene: scenes[idx] });
}
