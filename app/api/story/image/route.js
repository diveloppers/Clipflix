import { userClient, bearer } from '../../../../lib/server';
import { deleteFilesVerified } from '../../../../lib/storageDelete';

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

// FLUX.1 [schnell] is square-only. FLUX.2 [klein] 4B accepts native
// width/height (multipart form data) and costs 26.05 neurons per 512x512
// output tile. It is the best quality/cost native-aspect option on Workers AI.
const STORY_IMAGE_MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const STORY_IMAGE_MODEL_KEY = 'cloudflare-flux-2-klein-4b';
const NEURONS_PER_OUTPUT_TILE = 26.05;
const FORMAT_DIMS = {
  '9:16': [720, 1280],
  '16:9': [1280, 720],
  '1:1': [1024, 1024],
  '4:5': [864, 1080],
};
const FRAME_INSTRUCTIONS = {
  '9:16': 'Vertical 9:16 portrait frame. Compose specifically for a tall vertical frame: full head, face and hair completely inside the frame with generous headroom above; do not crop heads, faces, hands or feet; leave clean space in the lower third for captions.',
  '16:9': 'Widescreen 16:9 landscape frame. Compose specifically for a wide cinematic frame with the subject on a rule-of-thirds point; keep heads and faces fully inside the frame with headroom, never cut off at the top edge.',
  '1:1': 'Square 1:1 frame. Compose a balanced centered subject with the full head and face inside the frame and comfortable headroom; do not crop heads.',
  '4:5': 'Portrait 4:5 frame. Compose a medium shot with the full head and face inside the frame, generous headroom, and the subject centered slightly above the vertical midpoint; no cropped heads; leave room for captions at the bottom.',
};

function storyFormat(fmt) {
  return Object.prototype.hasOwnProperty.call(FORMAT_DIMS, String(fmt || '')) ? String(fmt) : '9:16';
}
function frameDims(fmt) { return FORMAT_DIMS[storyFormat(fmt)]; }
function estimateNeurons(w, h) {
  const tiles = Math.ceil(Number(w || 1) / 512) * Math.ceil(Number(h || 1) / 512);
  return Number((tiles * NEURONS_PER_OUTPUT_TILE).toFixed(2));
}

async function generateImageCloudflare({ accountId, token, prompt, width, height, seed, guidance }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${STORY_IMAGE_MODEL}`;
  const w = Math.max(256, Math.min(2048, Math.round(Number(width) || 1024)));
  const h = Math.max(256, Math.min(2048, Math.round(Number(height) || 1024)));
  const fields = {
    prompt: String(prompt).slice(0, 2048),
    width: String(w),
    height: String(h),
    guidance: String(Number.isFinite(Number(guidance)) ? Number(guidance) : 3.5),
  };
  if (Number.isFinite(Number(seed))) fields.seed = String(Math.floor(Number(seed)) % 2147483647);
  const post = async (f) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(f)) form.append(k, v);
    return fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      body: form,
    });
  };
  let res = await post(fields);
  let text = await res.text();
  if (!res.ok) {
    // retry once without optional fields if the schema rejects them
    const retry = { ...fields };
    let changed = false;
    for (const key of ['seed', 'guidance']) {
      if (key in retry && text.toLowerCase().includes(key)) { delete retry[key]; changed = true; }
    }
    if (changed) {
      res = await post(retry);
      text = await res.text();
    }
  }
  if (!res.ok) throw new Error('Cloudflare image error: ' + text.slice(0, 400));
  const j = JSON.parse(text);
  const b64 = j?.result?.image || j?.image;
  if (!b64) throw new Error('Cloudflare image response missing image');
  return Buffer.from(b64, 'base64');
}

function detectImageType(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', type: 'image/png' };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  return { ext: 'jpg', type: 'image/jpeg' };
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
    const storyOpts = project.options?.story && typeof project.options.story === 'object' ? project.options.story : {};
    const tone = String(storyOpts.tone || storyboard?.meta?.tone || 'cinematic').toLowerCase();
    const angle = String(storyOpts.angle || storyboard?.meta?.angle || '60s_story');
    const explainer = !!(storyboard?.meta?.explainer || angle === '5_facts' || angle === 'simple' || tone === 'documentary');
    const factRule = explainer
      ? 'CRITICAL: Never invent facts, numbers, names, dates or events. Only use facts present in the source/topic. Stay strictly accurate.'
      : 'Do not invent fake facts, statistics or quotes presented as real.';
    const prompt = `Rewrite the narration for this one scene as a professional short-form scriptwriter. Make it vivid but natural to speak aloud, short (one or two sentences), emotionally engaging and advancing the story arc. Tone: ${tone}. ${factRule} Return ONLY JSON {"narration":"..."}.\n\nStory title: ${project.title || ''}\nStyle bible: ${JSON.stringify(storyboard?.style_bible || {})}\nScene image prompt: ${scene.image_prompt || ''}\nCurrent narration: ${scene.narration || ''}`;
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
  const fmt = storyFormat(storyboard?.meta?.format || project?.options?.story?.format || '9:16');
  const [genW, genH] = frameDims(fmt);
  const styleBible = storyboard?.style_bible && typeof storyboard.style_bible === 'object' ? storyboard.style_bible : {};
  const stylePrefix = [
    styleBible.art_style || '', styleBible.mood || '',
    styleBible.color_palette ? `Palette: ${styleBible.color_palette}.` : '',
    styleBible.characters ? `Characters: ${styleBible.characters}.` : '',
    FRAME_INSTRUCTIONS[fmt] || FRAME_INSTRUCTIONS['9:16'],
  ].filter(Boolean).join(' ');
  const prompt = `${stylePrefix} ${String(scene.image_prompt || scene.narration || 'A cinematic illustration')}`.trim().slice(0, 2048);
  // deterministic seed per project+scene
  let seedBase = 0;
  for (const ch of String(projectId)) seedBase = ((seedBase * 31) + ch.charCodeAt(0)) >>> 0;
  const seed = (seedBase + idx * 101) % 2147483647;
  const bytes = await generateImageCloudflare({ accountId: cfId, token: cfToken, prompt, width: genW, height: genH, seed, guidance: 3.5 });
  const neurons = Math.round(estimateNeurons(genW, genH));
  try {
    const { error: logErr } = await sb.from('ai_logs').insert({
      user_id: user.id,
      project_id: projectId,
      provider: 'cloudflare',
      model: STORY_IMAGE_MODEL_KEY,
      input_tokens: neurons,
      output_tokens: 0,
      prompt_tokens: neurons,
      success: true,
      raw: { scene: idx + 1, seed, source: 'regen', model: STORY_IMAGE_MODEL_KEY, format: fmt, width: genW, height: genH, neurons_per_tile: NEURONS_PER_OUTPUT_TILE },
    });
    if (logErr) console.error('[story/image] neuron log failed:', logErr.message || logErr);
  } catch (logEx) {
    console.error('[story/image] neuron log failed:', logEx?.message || String(logEx));
  }
  const imgType = detectImageType(bytes);
  const path = `${user.id}/${projectId}/story/scene_${idx + 1}_${Date.now()}.${imgType.ext}`;
  const oldImagePaths = new Set();
  if (scene.image_path) oldImagePaths.add(String(scene.image_path));
  if (scene.image_url) {
    const { pathFromUrl } = await import('../../../../lib/storageDelete');
    const p = pathFromUrl(scene.image_url);
    if (p) oldImagePaths.add(p);
  }
  oldImagePaths.delete(path);
  if (oldImagePaths.size) {
    const rm = await deleteFilesVerified(sb, {
      userId: user.id,
      projectId,
      buckets: ['clips'],
      paths: { clips: [...oldImagePaths] },
      includeFolders: false,
    });
    if (!rm.ok) {
      return Response.json({ error: `${rm.failed.length} old scene image(s) could not be removed. The new image was not uploaded so nothing is left behind.` }, { status: 500 });
    }
  }
  const up = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/clips/${path}`, {
    method: 'POST',
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': imgType.type, 'x-upsert': 'true' },
    body: bytes,
  });
  if (!up.ok) {
    const t = await up.text().catch(() => '');
    return Response.json({ error: 'Storage upload failed: ' + t.slice(0, 200) }, { status: 500 });
  }
  const publicUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/clips/${path}`;
  scenes[idx] = { ...scene, image_path: path, image_url: publicUrl, image_seed: seed, image_model: STORY_IMAGE_MODEL_KEY, image_width: genW, image_height: genH, image_neurons: neurons };
  const { error } = await sb.from('projects').update({ storyboard: { ...(storyboard || {}), scenes } }).eq('id', projectId);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true, scene: scenes[idx] });
}
