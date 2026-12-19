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
  HAND_DRAWN_IDS, OVERVIEW_IDS, WORLD_REGION_IDS, STICKER_IDS, BUBBLE_TYPE_IDS,
  NARRATOR_STYLE_IDS, EVIDENCE_IDS, CHAPTER_DESIGN_IDS, CROWD_MOOD_IDS,
  CROWD_STYLE_IDS, MUSIC_MOOD_IDS, BEAT_KIND_IDS,
  pickId, pickIdList, pickCharacter, characterById, backgroundForTopic,
} from '../remotion/animation/vocab.mjs';
import {ensurePacing} from './animationPacing.mjs';

export const MAX_SCENES = 20;
export const MIN_SCENES = 5;
export const MAX_CHARACTERS_PER_SCENE = 3;
export const MAX_PROPS_PER_SCENE = 6;
export const MAX_TEXT_PER_SCENE = 3;
export const MAX_ACTIONS_PER_CHARACTER = 8;
export const MAX_CHART_VALUES = 8;
export const MAX_HAND_DRAWN = 3;
export const MAX_STICKERS = 4;
export const MAX_BUBBLES = 2;
export const MAX_EVIDENCE = 2;
export const MAX_BEATS = 8;
export const CROWD_MIN = 3;
export const CROWD_MAX = 30;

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

// ------------------------- visual pack v2 schemas -------------------------
const handDrawnSchema = z.object({
  type: en(HAND_DRAWN_IDS, 'underline'),
  text: str('', 80),
  x: num(0.5),
  y: num(0.5),
}).catch({});

const overviewEventSchema = z.object({label: str('', 40), at: num(0)}).catch({label: '', at: 0});

const overviewSchema = z.object({
  type: en(OVERVIEW_IDS, 'world_map'),
  region: en(WORLD_REGION_IDS, 'europe'),
  title: str('', 80),
  events: z.array(overviewEventSchema).max(8).catch([]),
}).nullable().catch(null);

const stickerSchema = z.object({
  id: en(STICKER_IDS, 'star'),
  x: num(0.5),
  y: num(0.5),
  attachTo: str('', 40),
  at: num(0.5),
  duration: num(2),
}).catch({});

const bubbleSchema = z.object({
  type: en(BUBBLE_TYPE_IDS, 'speech'),
  character: str('', 40),
  text: str('', 120),
  style: en(NARRATOR_STYLE_IDS, 'bar'),
}).catch({});

const evidenceSchema = z.object({
  type: en(EVIDENCE_IDS, 'sticky_note'),
  title: str('', 60),
  lines: z.array(str('', 80)).max(4).catch([]),
}).catch({});

const chapterSchema = z.object({
  number: z.number().int().catch(1),
  title: str('', 60),
  subtitle: str('', 80),
  design: en(CHAPTER_DESIGN_IDS, 'bold'),
  progress: z.boolean().catch(false),
}).nullable().catch(null);

const lowerThirdSchema = z.object({
  name: str('', 60),
  place: str('', 60),
}).nullable().catch(null);

const crowdSchema = z.object({
  count: z.number().int().catch(8),
  mood: en(CROWD_MOOD_IDS, 'stand'),
  style: en(CROWD_STYLE_IDS, 'stickman'),
}).nullable().catch(null);

const beatSchema = z.object({
  at: num(0),
  kind: en(BEAT_KIND_IDS, 'camera'),
  value: str('', 30),
}).catch({at: 0, kind: 'camera', value: 'zoom_in'});

const musicSchema = z.object({
  enabled: z.boolean().catch(true),
  mood: en(MUSIC_MOOD_IDS, 'calm'),
  volume: num(0.22),
}).catch({enabled: true, mood: 'calm', volume: 0.22});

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
  handDrawn: z.array(handDrawnSchema).max(MAX_HAND_DRAWN).catch([]),
  overview: overviewSchema,
  stickers: z.array(stickerSchema).max(MAX_STICKERS).catch([]),
  bubbles: z.array(bubbleSchema).max(MAX_BUBBLES).catch([]),
  evidence: z.array(evidenceSchema).max(MAX_EVIDENCE).catch([]),
  chapter: chapterSchema,
  lowerThird: lowerThirdSchema,
  crowd: crowdSchema,
  beats: z.array(beatSchema).max(MAX_BEATS).catch([]),
  holdSeconds: num(0),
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
  music: musicSchema,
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

function sanitizeScene(sc, i, {style, sourceNumbers, topic = ''}) {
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
    background: backgroundForTopic(pickId(s.background, BACKGROUND_IDS, 'whiteboard'), topic),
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
    ...sanitizeV2(s),
    transition: pickId(s.transition, TRANSITION_IDS, 'fade'),
    sfx: pickIdList(s.sfx, SFX_IDS, {max: 4}),
    mood: String(s.mood || 'neutral').slice(0, 40),
  };
}

// Visual pack v2 fields. Every id is checked against vocab; coordinates are
// clamped; unknown entries fall back to a safe default instead of throwing.
function sanitizeV2(s) {
  const pos = (n, fallback = 0.5) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
  };
  const sec = (n, fallback = 0, max = 180) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : fallback;
  };
  const characterOrEmpty = (id) => pickId(id, CHARACTER_IDS, '');
  return {
    handDrawn: (Array.isArray(s.handDrawn) ? s.handDrawn : []).slice(0, MAX_HAND_DRAWN).map((h) => ({
      type: pickId(h?.type, HAND_DRAWN_IDS, 'underline'),
      text: String(h?.text || '').slice(0, 80),
      x: pos(h?.x),
      y: pos(h?.y),
    })),
    overview: (() => {
      const o = s.overview;
      if (!o || typeof o !== 'object') return null;
      return {
        type: pickId(o.type, OVERVIEW_IDS, 'world_map'),
        region: pickId(o.region, WORLD_REGION_IDS, 'europe'),
        title: String(o.title || '').slice(0, 80),
        events: (Array.isArray(o.events) ? o.events : []).slice(0, 8).map((e) => ({
          label: String(e?.label || '').slice(0, 40),
          at: sec(e?.at, 0, 600),
        })),
      };
    })(),
    stickers: (Array.isArray(s.stickers) ? s.stickers : []).slice(0, MAX_STICKERS).map((st) => ({
      id: pickId(st?.id, STICKER_IDS, 'star'),
      x: pos(st?.x, 0.8),
      y: pos(st?.y, 0.3),
      attachTo: characterOrEmpty(st?.attachTo),
      at: sec(st?.at, 0.5),
      duration: Math.max(0.4, Math.min(20, Number(st?.duration) || 2)),
    })),
    bubbles: (Array.isArray(s.bubbles) ? s.bubbles : []).slice(0, MAX_BUBBLES).map((b) => ({
      type: pickId(b?.type, BUBBLE_TYPE_IDS, 'speech'),
      character: characterOrEmpty(b?.character),
      text: String(b?.text || '').slice(0, 120),
      style: pickId(b?.style, NARRATOR_STYLE_IDS, 'bar'),
    })).filter((b) => b.text),
    evidence: (Array.isArray(s.evidence) ? s.evidence : []).slice(0, MAX_EVIDENCE).map((e) => ({
      type: pickId(e?.type, EVIDENCE_IDS, 'sticky_note'),
      title: String(e?.title || '').slice(0, 60),
      lines: (Array.isArray(e?.lines) ? e.lines : []).slice(0, 4).map((l) => String(l || '').slice(0, 80)).filter(Boolean),
    })),
    chapter: (() => {
      const c = s.chapter;
      if (!c || typeof c !== 'object') return null;
      return {
        number: Math.max(1, Math.min(999, Math.round(Number(c.number) || 1))),
        title: String(c.title || '').slice(0, 60),
        subtitle: String(c.subtitle || '').slice(0, 80),
        design: pickId(c.design, CHAPTER_DESIGN_IDS, 'bold'),
        progress: Boolean(c.progress),
      };
    })(),
    lowerThird: (() => {
      const l = s.lowerThird;
      if (!l || typeof l !== 'object' || (!l.name && !l.place)) return null;
      return {name: String(l.name || '').slice(0, 60), place: String(l.place || '').slice(0, 60)};
    })(),
    crowd: (() => {
      const c = s.crowd;
      if (!c || typeof c !== 'object') return null;
      return {
        count: Math.max(CROWD_MIN, Math.min(CROWD_MAX, Math.round(Number(c.count) || 8))),
        mood: pickId(c.mood, CROWD_MOOD_IDS, 'stand'),
        style: pickId(c.style, CROWD_STYLE_IDS, 'stickman'),
      };
    })(),
    beats: (Array.isArray(s.beats) ? s.beats : []).slice(0, MAX_BEATS).map((b) => {
      const kind = pickId(b?.kind, BEAT_KIND_IDS, 'camera');
      const value = kind === 'camera' ? pickId(b?.value, CAMERA_MOVE_IDS, 'zoom_in')
        : kind === 'sticker' ? pickId(b?.value, STICKER_IDS, 'star')
          : kind === 'prop' ? pickId(b?.value, PROP_IDS, 'lightbulb')
            : String(b?.value || '').slice(0, 30);
      return {at: sec(b?.at, 0, 180), kind, value};
    }).sort((a, b) => a.at - b.at),
    holdSeconds: sec(s.holdSeconds, 0, 20),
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

  let scenes = (Array.isArray(base.scenes) ? base.scenes : []).map((s, i) => sanitizeScene(s, i, {style: resolvedStyle, sourceNumbers: allowNumbers ? sourceNumbers : new Set(), topic: sourceText}));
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
        handDrawn: [],
        overview: null,
        stickers: [],
        bubbles: [],
        evidence: [],
        chapter: null,
        lowerThird: null,
        crowd: null,
        beats: [],
        holdSeconds: 0,
        transition: 'fade',
        sfx: [],
        mood: 'neutral',
      });
    }
  }
  // Long-form pacing: hook length and a beat every 6 seconds. Safe defaults
  // are inserted here when the AI forgets one.
  const paced = ensurePacing(scenes);
  scenes = paced.scenes;
  repaired.push(...paced.repaired);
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
      music: {
        enabled: base.music?.enabled !== false,
        mood: pickId(base.music?.mood, MUSIC_MOOD_IDS, 'calm'),
        volume: Math.max(0, Math.min(1, Number(base.music?.volume ?? 0.22) || 0)),
      },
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
  const populated = (Array.isArray(raw?.scenes) ? raw.scenes : []).map((s, i) => {
    const clean = sanitizeScene(s, i, {style, sourceNumbers: allowNumbers ? sourceNumbers : new Set(), topic: sourceText});
    for (const key of ['audio_path', 'mix_path', 'duration_actual', 'word_timings', 'sfx_assets', 'image_path', 'image_url', 'audio_storage_path', 'caption_text']) {
      if (s && s[key] !== undefined) clean[key] = s[key];
    }
    // Saved charts were validated against the user's numbers already. On the
    // render path the source text is not available, so keep the saved chart.
    if (preserveCharts && s && s.chart && typeof s.chart === 'object') clean.chart = s.chart;
    return clean;
  });
  // Keep the pacing guarantee on the render path too (real audio lengths win).
  const paced = ensurePacing(populated, {durations: populated.map((s) => Number(s.duration_actual) || 0)});
  const scenes = paced.scenes;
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
    music: {
      enabled: raw?.music?.enabled !== false,
      mood: pickId(raw?.music?.mood, MUSIC_MOOD_IDS, 'calm'),
      volume: Math.max(0, Math.min(1, Number(raw?.music?.volume ?? 0.22) || 0)),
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
