// zod validation and repair for Animation Studio storyboards.
//
// The AI only returns JSON. Every field is validated against the fixed
// vocabulary in remotion/animation/vocab.mjs. Unknown ids are replaced with a
// safe default (never trusted), out-of-range timings are clamped, and charts
// may only show numbers the user actually supplied.

import {z} from 'zod';
import {
  ANIMATION_STYLES, ANIMATION_FORMATS, ANIMATION_LENGTHS,
  POSE_IDS, EMOTION_IDS, BACKGROUND_IDS, PROP_IDS, CAMERA_MOVE_IDS,
  TRANSITION_IDS, SFX_IDS, CHART_TYPES, TEXT_ANIMATIONS, CALLOUT_TYPES,
  CHARACTER_IDS, CAPTION_STYLE_IDS, CAPTION_SIZE_IDS, CAPTION_POSITION_IDS,
  pickId, pickIdList, pickCharacter, characterById,
} from '../remotion/animation/vocab.mjs';

export const MAX_SCENES = 20;
export const MIN_SCENES = 5;
export const MAX_CHARACTERS_PER_SCENE = 3;
export const MAX_PROPS_PER_SCENE = 6;
export const MAX_TEXT_PER_SCENE = 3;
export const MAX_ACTIONS_PER_CHARACTER = 8;
export const MAX_CHART_VALUES = 8;

const num = (fallback = 0) => z.number().finite().catch(fallback);
const str = (fallback = '', max = 400) => z.string().max(max).catch(fallback);
const en = (list, fallback) => z.enum(list).catch(fallback);

const actionAtSchema = z.object({
  type: en(['scene', 'word'], 'scene'),
  seconds: num(0),
  wordIndex: z.number().int().finite().catch(0),
}).catch({type: 'scene', seconds: 0, wordIndex: 0});

const actionSchema = z.object({
  pose: en(POSE_IDS, 'idle'),
  emotion: en(EMOTION_IDS, 'neutral'),
  at: actionAtSchema,
  duration: num(0.8),
  prop: en([...PROP_IDS, 'none'], 'none'),
  moveTo: z.object({x: num(0.5), y: num(0.8)}).nullable().catch(null),
}).catch({});

const characterSchema = z.object({
  character: en(CHARACTER_IDS, 'pip'),
  pose: en(POSE_IDS, 'idle'),
  emotion: en(EMOTION_IDS, 'neutral'),
  actions: z.array(actionSchema).max(MAX_ACTIONS_PER_CHARACTER).catch([]),
}).catch({});

const textSchema = z.object({
  text: str('', 120),
  style: en(TEXT_ANIMATIONS, 'pop'),
  atWord: z.number().int().finite().catch(0),
}).catch({});

const calloutSchema = z.object({
  type: en(CALLOUT_TYPES, 'arrow'),
  x: num(0.5),
  y: num(0.5),
  label: str('', 60),
}).catch({});

const chartValueSchema = z.object({
  label: str('', 40),
  value: num(0),
}).catch({label: '', value: 0});

const chartSchema = z.object({
  type: en(CHART_TYPES, 'bar'),
  title: str('', 80),
  values: z.array(chartValueSchema).max(MAX_CHART_VALUES).catch([]),
}).nullable().catch(null);

const sceneSchema = z.object({
  id: str('', 40),
  narration: str('', 700),
  background: en(BACKGROUND_IDS, 'whiteboard'),
  characters: z.array(characterSchema).max(MAX_CHARACTERS_PER_SCENE).catch([]),
  props: z.array(en(PROP_IDS, 'book')).max(MAX_PROPS_PER_SCENE).catch([]),
  camera: en(CAMERA_MOVE_IDS, 'static'),
  text: z.array(textSchema).max(MAX_TEXT_PER_SCENE).catch([]),
  chart: chartSchema,
  callouts: z.array(calloutSchema).max(3).catch([]),
  transition: en(TRANSITION_IDS, 'fade'),
  sfx: z.array(en(SFX_IDS, 'pop')).max(4).catch([]),
  mood: str('neutral', 40),
}).catch({});

const styleGuideSchema = z.object({
  palette: str('', 120),
  mood: str('', 120),
  line: str('', 160),
  typography: str('', 120),
}).catch({});

export const animationPlanSchema = z.object({
  version: z.literal(1).catch(1),
  title: str('Animation', 160),
  style: en(ANIMATION_STYLES, 'stickman'),
  format: en(ANIMATION_FORMATS, '9:16'),
  targetSeconds: z.number().int().catch(60),
  language: str('en', 20),
  style_guide: styleGuideSchema,
  scenes: z.array(sceneSchema).max(40).catch([]),
}).catch({});

function numbersInText(text) {
  const out = new Set();
  const matches = String(text || '').match(/-?\d+(?:[.,]\d+)?/g) || [];
  for (const m of matches) {
    const clean = m.replace(',', '.');
    out.add(String(Number(clean)));
    out.add(clean);
  }
  return out;
}

function sanitizeChart(chart, sourceNumbers) {
  if (!chart || typeof chart !== 'object') return null;
  const values = (Array.isArray(chart.values) ? chart.values : [])
    .filter((v) => v && String(v.label || '').trim())
    .filter((v) => {
      const n = Number(v.value);
      if (!Number.isFinite(n)) return false;
      // Real numbers only: the value must appear in what the user supplied.
      return sourceNumbers.has(String(n)) || sourceNumbers.has(String(v.value));
    })
    .slice(0, MAX_CHART_VALUES)
    .map((v) => ({label: String(v.label).slice(0, 40), value: Number(v.value)}));
  if (!values.length) return null;
  return {
    type: pickId(chart.type, CHART_TYPES, 'bar'),
    title: String(chart.title || '').slice(0, 80),
    values,
  };
}

function sanitizeCharacter(ch, style) {
  const c = ch && typeof ch === 'object' ? ch : {};
  const base = characterById(pickCharacter(c.character, style)) || {};
  const actions = (Array.isArray(c.actions) ? c.actions : []).slice(0, MAX_ACTIONS_PER_CHARACTER).map((a) => {
    const raw = a && typeof a === 'object' ? a : {};
    const at = raw.at && typeof raw.at === 'object' ? raw.at : {};
    const type = at.type === 'word' ? 'word' : 'scene';
    return {
      pose: pickId(raw.pose, POSE_IDS, 'idle'),
      emotion: pickId(raw.emotion, EMOTION_IDS, 'neutral'),
      at: {
        type,
        seconds: Math.max(0, Math.min(60, Number(at.seconds) || 0)),
        wordIndex: Math.max(0, Math.min(2000, Math.round(Number(at.wordIndex) || 0))),
      },
      duration: Math.max(0.15, Math.min(6, Number(raw.duration) || 0.8)),
      prop: pickId(raw.prop, PROP_IDS, '') || 'none',
      moveTo: raw.moveTo && Number.isFinite(Number(raw.moveTo.x))
        ? {x: Math.max(0, Math.min(1, Number(raw.moveTo.x))), y: Math.max(0, Math.min(1, Number(raw.moveTo.y)))}
        : null,
    };
  });
  return {
    character: base.id || pickCharacter(c.character, style),
    pose: pickId(c.pose, POSE_IDS, 'idle'),
    emotion: pickId(c.emotion, EMOTION_IDS, 'neutral'),
    actions,
  };
}

function sanitizeScene(sc, i, {style, sourceNumbers}) {
  const s = sc && typeof sc === 'object' ? sc : {};
  const characters = (Array.isArray(s.characters) ? s.characters : [])
    .slice(0, MAX_CHARACTERS_PER_SCENE)
    .map((c) => sanitizeCharacter(c, style));
  const usedCharacters = new Set();
  const uniqueCharacters = [];
  for (const c of characters) {
    if (usedCharacters.has(c.character)) continue;
    usedCharacters.add(c.character);
    uniqueCharacters.push(c);
  }
  return {
    id: String(s.id || `s${i + 1}`).slice(0, 40),
    narration: String(s.narration || '').trim().slice(0, 700),
    background: pickId(s.background, BACKGROUND_IDS, 'whiteboard'),
    characters: uniqueCharacters.length ? uniqueCharacters : [{character: pickCharacter('', style), pose: 'idle', emotion: 'neutral', actions: []}],
    props: pickIdList(s.props, PROP_IDS, {max: MAX_PROPS_PER_SCENE}),
    camera: pickId(s.camera, CAMERA_MOVE_IDS, 'static'),
    text: (Array.isArray(s.text) ? s.text : []).slice(0, MAX_TEXT_PER_SCENE).map((t) => ({
      text: String(t?.text || '').slice(0, 120),
      style: pickId(t?.style, TEXT_ANIMATIONS, 'pop'),
      atWord: Math.max(0, Math.min(2000, Math.round(Number(t?.atWord) || 0))),
    })).filter((t) => t.text),
    chart: sanitizeChart(s.chart, sourceNumbers),
    callouts: (Array.isArray(s.callouts) ? s.callouts : []).slice(0, 3).map((c) => ({
      type: pickId(c?.type, CALLOUT_TYPES, 'arrow'),
      x: Math.max(0, Math.min(1, Number(c?.x) || 0.5)),
      y: Math.max(0, Math.min(1, Number(c?.y) || 0.5)),
      label: String(c?.label || '').slice(0, 60),
    })),
    transition: pickId(s.transition, TRANSITION_IDS, 'fade'),
    sfx: pickIdList(s.sfx, SFX_IDS, {max: 4}),
    mood: String(s.mood || 'neutral').slice(0, 40),
  };
}

// Validate + repair a raw plan. Always returns a usable plan; `repaired`
// lists every field that had to be replaced.
export function safeAnimationPlan(raw, {sourceText = '', style, format, targetSeconds = 60, language = 'en', allowNumbers = true} = {}) {
  const parsed = animationPlanSchema.safeParse(raw);
  const base = parsed.success ? parsed.data : {};
  const errs = parsed.success ? [] : (parsed.error?.issues || []).slice(0, 20).map((i) => `${i.path?.join('.') || 'root'}: ${i.message}`);
  const resolvedStyle = pickId(style || base.style, ANIMATION_STYLES, 'stickman');
  const resolvedFormat = pickId(format || base.format, ANIMATION_FORMATS, '9:16');
  const target = ANIMATION_LENGTHS.includes(Number(targetSeconds)) ? Number(targetSeconds) : (ANIMATION_LENGTHS.includes(Number(base.targetSeconds)) ? Number(base.targetSeconds) : 60);
  const sourceNumbers = numbersInText(sourceText);

  let scenes = (Array.isArray(base.scenes) ? base.scenes : []).map((s, i) => sanitizeScene(s, i, {style: resolvedStyle, sourceNumbers: allowNumbers ? sourceNumbers : new Set()}));
  // Drop empty narration scenes, then enforce the 5..20 shape.
  scenes = scenes.filter((s) => s.narration.length > 0);
  if (scenes.length > MAX_SCENES) scenes = scenes.slice(0, MAX_SCENES);
  const repaired = [...errs];
  if (scenes.length < MIN_SCENES) {
    repaired.push(`scenes: expected at least ${MIN_SCENES}, padded with placeholders`);
    const existing = scenes.length;
    for (let i = existing; i < MIN_SCENES; i++) {
      scenes.push({
        id: `s${i + 1}`,
        narration: i === existing ? 'Here is the rest of the idea.' : '',
        background: 'whiteboard',
        characters: [{character: pickCharacter('', resolvedStyle), pose: 'idle', emotion: 'neutral', actions: []}],
        props: [],
        camera: 'static',
        text: [],
        chart: null,
        callouts: [],
        transition: 'fade',
        sfx: [],
        mood: 'neutral',
      });
    }
  }
  const styleGuide = {
    palette: String(base.style_guide?.palette || '').slice(0, 120),
    mood: String(base.style_guide?.mood || '').slice(0, 120),
    line: String(base.style_guide?.line || '').slice(0, 160),
    typography: String(base.style_guide?.typography || '').slice(0, 120),
  };
  return {
    success: scenes.length >= MIN_SCENES,
    repaired,
    plan: {
      version: 1,
      title: String(base.title || 'Animation Studio video').slice(0, 160),
      style: resolvedStyle,
      format: resolvedFormat,
      targetSeconds: target,
      language: String(language || base.language || 'en').slice(0, 20),
      style_guide: styleGuide,
      scenes: scenes.map((s, i) => ({...s, id: s.id || `s${i + 1}`})),
    },
  };
}

// Normalize a saved storyboard for rendering WITHOUT padding or dropping
// scenes. Media fields added by the pipeline (audio, timings, SFX) are kept.
export function populatePlan(raw, {sourceText = '', allowNumbers = true, preserveCharts = false} = {}) {
  const style = pickId(raw?.style, ANIMATION_STYLES, 'stickman');
  const format = pickId(raw?.format, ANIMATION_FORMATS, '9:16');
  const sourceNumbers = numbersInText(sourceText);
  const scenes = (Array.isArray(raw?.scenes) ? raw.scenes : []).map((s, i) => {
    const clean = sanitizeScene(s, i, {style, sourceNumbers: allowNumbers ? sourceNumbers : new Set()});
    for (const key of ['audio_path', 'mix_path', 'duration_actual', 'word_timings', 'sfx_assets', 'image_path', 'image_url', 'audio_storage_path']) {
      if (s && s[key] !== undefined) clean[key] = s[key];
    }
    // Saved charts were validated against the user's numbers already. On the
    // render path the source text is not available, so keep the saved chart.
    if (preserveCharts && s && s.chart && typeof s.chart === 'object') clean.chart = s.chart;
    return clean;
  });
  const target = Number(raw?.targetSeconds);
  return {
    version: 1,
    title: String(raw?.title || 'Animation').slice(0, 160),
    style,
    format,
    targetSeconds: ANIMATION_LENGTHS.includes(target) ? target : 60,
    language: String(raw?.language || 'en').slice(0, 20),
    style_guide: {
      palette: String(raw?.style_guide?.palette || '').slice(0, 120),
      mood: String(raw?.style_guide?.mood || '').slice(0, 120),
      line: String(raw?.style_guide?.line || '').slice(0, 160),
      typography: String(raw?.style_guide?.typography || '').slice(0, 120),
    },
    scenes,
  };
}

// A small plan used by the dev gallery and by the Player preview when the
// storyboard is empty. No network, no assets.
export function sampleAnimationPlan(overrides = {}) {
  const scenes = [
    {narration: 'Every great idea starts small.', background: 'whiteboard', camera: 'zoom_in', transition: 'fade', sfx: ['pop']},
    {narration: 'Then it grows, one step at a time.', background: 'office', camera: 'pan_right', transition: 'wipe', sfx: ['whoosh']},
    {narration: 'Until suddenly, it clicks.', background: 'abstract_gradient', camera: 'zoom_in', transition: 'zoom_through', sfx: ['ding']},
  ].map((s, i) => ({
    id: `s${i + 1}`,
    narration: s.narration,
    background: s.background,
    characters: [{character: i === 0 ? 'pip' : (i === 1 ? 'juno' : 'bolt'), pose: ['point', 'walk', 'celebrate'][i], emotion: ['happy', 'thinking', 'excited'][i], actions: []}],
    props: i === 0 ? ['lightbulb'] : (i === 1 ? ['chart'] : ['trophy']),
    camera: s.camera,
    text: [{text: s.narration, style: 'pop', atWord: 0}],
    chart: null,
    callouts: [],
    transition: s.transition,
    sfx: s.sfx,
    mood: 'upbeat',
  }));
  return safeAnimationPlan({version: 1, title: 'Sample animation', style: 'stickman', format: '9:16', targetSeconds: 30, scenes}, {sourceText: 'Every great idea starts small', targetSeconds: 30}).plan;
}

export const ANIMATION_STYLE_IDS = ANIMATION_STYLES;
export const ANIMATION_FORMAT_IDS = ANIMATION_FORMATS;
export const ANIMATION_CAPTION_STYLES = CAPTION_STYLE_IDS;
export const ANIMATION_CAPTION_SIZES = CAPTION_SIZE_IDS;
export const ANIMATION_CAPTION_POSITIONS = CAPTION_POSITION_IDS;
