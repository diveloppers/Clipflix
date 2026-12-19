import {userClient, bearer} from '../../../../lib/server';
import {safeAnimationPlan} from '../../../../lib/animationSchema.mjs';
import {buildAnimationPrompt, ANIMATION_SYSTEM_PROMPT, animationJsonShape} from '../../../../lib/animationPrompt.mjs';
import {checkAnimationRequest} from '../../../../lib/animationSafety.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

function parseJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(raw); } catch { /* fall through */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* ignore */ } }
  return null;
}

async function callModel(url, key, model, messages, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
      body: JSON.stringify({model, messages, temperature: 0.6, response_format: {type: 'json_object'}}),
      signal: ctrl.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${model}: HTTP ${r.status} ${text.slice(0, 240)}`);
    const j = JSON.parse(text);
    const content = j?.choices?.[0]?.message?.content || '';
    const parsed = parseJson(content);
    if (!parsed) throw new Error(`${model}: returned no JSON`);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

// DeepSeek first, then the OpenRouter model chain. Returns the first valid JSON.
async function llmJson(messages, {deepseekKey, deepseekModel, openrouterKey, models}) {
  const errors = [];
  if (deepseekKey) {
    try {
      return await callModel('https://api.deepseek.com/chat/completions', deepseekKey, deepseekModel || 'deepseek-chat', messages);
    } catch (e) { errors.push(String(e?.message || e)); }
  }
  if (openrouterKey) {
    for (const model of (models.length ? models : ['openai/gpt-4o-mini'])) {
      try {
        return await callModel('https://openrouter.ai/api/v1/chat/completions', openrouterKey, model, messages);
      } catch (e) { errors.push(String(e?.message || e)); }
    }
  }
  throw new Error('AI could not write the storyboard. ' + (errors.slice(-2).join(' | ') || 'No AI key configured.'));
}

async function sourceTextFor(sb, project, animation) {
  const fromId = String(animation.fromProjectId || '');
  if (fromId) {
    const {data: t} = await sb.from('transcripts').select('full_text,segments').eq('project_id', fromId).maybeSingle();
    if (t) return String(t.full_text || (t.segments || []).map((s) => s.t || s.text || '').join(' ')).trim();
  }
  const direct = String(animation.sourceText || project?.ai_query || '').trim();
  if (direct) return direct;
  const {data: t} = await sb.from('transcripts').select('full_text,segments').eq('project_id', project.id).maybeSingle();
  if (t) return String(t.full_text || (t.segments || []).map((s) => s.t || s.text || '').join(' ')).trim();
  return '';
}

export async function POST(req) {
  const token = bearer(req);
  if (!token) return Response.json({error: 'Not signed in'}, {status: 401});
  const sb = userClient(token);
  const {data: ud, error: ue} = await sb.auth.getUser(token);
  if (ue || !ud?.user) return Response.json({error: 'Not signed in'}, {status: 401});
  const body = await req.json().catch(() => ({}));
  const {projectId, mode = 'full', instruction = ''} = body || {};
  const sceneIndex = Number(body?.sceneIndex);
  if (!projectId) return Response.json({error: 'Missing projectId'}, {status: 400});
  const {data: project} = await sb.from('projects').select('*').eq('id', projectId).maybeSingle();
  if (!project || project.user_id !== ud.user.id) return Response.json({error: 'Project not found'}, {status: 404});
  const options = project.options && typeof project.options === 'object' ? project.options : {};
  const animation = options.animation && typeof options.animation === 'object' ? options.animation : {};
  if (options.outputType !== 'animation') return Response.json({error: 'This project is not an Animation Studio project.'}, {status: 400});

  const sourceText = await sourceTextFor(sb, project, animation);
  if (!sourceText) return Response.json({error: 'No topic, script or transcript found for this animation.'}, {status: 400});
  const safety = checkAnimationRequest(sourceText);
  if (!safety.ok) return Response.json({error: safety.reason, category: safety.category}, {status: 400});

  const deepseekKey = process.env.DEEPSEEK_API_KEY || '';
  const openrouterKey = process.env.OPENROUTER_API_KEY || '';
  if (!deepseekKey && !openrouterKey) return Response.json({error: 'Missing OPENROUTER_API_KEY or DEEPSEEK_API_KEY.'}, {status: 400});
  const models = String(process.env.OPENROUTER_MODELS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const deepseekModel = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const style = String(animation.style || 'stickman');
  const format = String(animation.format || '9:16');
  const targetSeconds = Math.max(10, Math.min(180, Number(animation.lengthSec) || 60));
  const language = String(options.language || animation.language || 'en');

  if (mode === 'scene') {
    const storyboard = project.storyboard && typeof project.storyboard === 'object' ? project.storyboard : {};
    const scenes = Array.isArray(storyboard.scenes) ? [...storyboard.scenes] : [];
    const idx = Number.isInteger(sceneIndex) ? sceneIndex : -1;
    if (!scenes[idx]) return Response.json({error: 'Scene not found'}, {status: 404});
    const prompt = `Rewrite ONE scene of an animated explainer storyboard. Keep the same story beat but follow the instruction.
Instruction: ${String(instruction || 'Improve the narration and visuals.').slice(0, 500)}

Return ONLY JSON for one scene with this shape:
${JSON.stringify(animationJsonShape().scenes[0], null, 2)}

Allowed ids: use the same vocabulary as the original scene. theme=${animation.theme || 'light'}.
Current scene JSON:
${JSON.stringify(scenes[idx]).slice(0, 6000)}

Full context (other scenes):
${scenes.map((s, i) => `${i + 1}. ${String(s?.narration || '')}`).join('\n').slice(0, 4000)}`;
    const out = await llmJson([
      {role: 'system', content: ANIMATION_SYSTEM_PROMPT},
      {role: 'user', content: prompt},
    ], {deepseekKey, deepseekModel, openrouterKey, models});
    const repaired = safeAnimationPlan(
      {version: 1, style, format, targetSeconds, language, scenes: [out, out, out, out, out]},
      {sourceText, style, format, targetSeconds, language},
    );
    const nextScene = repaired.plan.scenes[0];
    scenes[idx] = {...scenes[idx], ...nextScene, id: scenes[idx].id || nextScene.id};
    const {error} = await sb.from('projects').update({storyboard: {...storyboard, scenes}}).eq('id', projectId);
    if (error) return Response.json({error: error.message}, {status: 500});
    return Response.json({ok: true, scene: scenes[idx], repaired: repaired.repaired.slice(0, 8)});
  }

  const prompt = buildAnimationPrompt({
    inputText: sourceText,
    style,
    format,
    targetSeconds,
    language,
    tone: String(animation.tone || options.story?.tone || ''),
    instruction,
  });
  const out = await llmJson([
    {role: 'system', content: ANIMATION_SYSTEM_PROMPT},
    {role: 'user', content: prompt},
  ], {deepseekKey, deepseekModel, openrouterKey, models});
  const safe = safeAnimationPlan(out, {
    sourceText, style, format, targetSeconds, language,
    allowNumbers: /\d/.test(sourceText),
  });
  if (!safe.success) return Response.json({error: 'The AI returned an invalid storyboard. Please retry.'}, {status: 502});
  return Response.json({ok: true, plan: safe.plan, repaired: safe.repaired.slice(0, 12)});
}
