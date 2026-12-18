// Single source of truth for Remotion prop validation.
// Used by the Next.js API, the browser Player preview and the detached Node
// render script. The AI never writes code: it only fills JSON that must pass
// these schemas before anything is rendered.

import {z} from 'zod';
import {
  PRESENTER_CHARACTER_IDS,
  PRESENTER_MODES,
  PRESENTER_POSITIONS,
  PRESENTER_SIZES,
  PRESENTER_TONES,
} from './presenter.mjs';

export const FORMATS = ['9:16', '1:1', '4:5', '16:9'];
export const CAPTION_PRESET_IDS = ['pop', 'karaoke', 'box', 'typewriter', 'bounce'];
export const CAPTION_SIZE_IDS = ['small', 'medium', 'large', 'xl'];
export const THEME_IDS = ['viral', 'neon', 'sunset', 'ocean', 'mono'];
export const TEMPLATE_IDS = ['clip_modern', 'clip_neon', 'clip_minimal', 'clip_cinematic', 'story_animated'];
export const FONT_IDS = ['anton', 'montserrat', 'poppins', 'bebas_neue', 'bangers', 'noto_sans'];
export const KEN_BURNS_IDS = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right'];

export const MAX_REMOTION_FRAMES = 180 * 30;

const captionSchema = z.object({
  text: z.string(),
  startMs: z.number().finite(),
  endMs: z.number().finite(),
  timestampMs: z.number().finite().nullable().optional().default(null),
  confidence: z.number().finite().nullable().optional().default(null),
  pageBreakAfter: z.boolean().optional(),
});

const faceSampleSchema = z.object({
  t: z.number().finite(),
  cx: z.number().finite(),
  cy: z.number().finite(),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
});

const languageSchema = z.object({
  code: z.string().max(20),
  dir: z.enum(['ltr', 'rtl']),
  lang: z.string().max(40),
});

const presenterAlignmentSchema = z.object({
  characters: z.array(z.string()).max(5000),
  startTimes: z.array(z.number().finite()).max(5000),
  endTimes: z.array(z.number().finite()).max(5000),
}).nullable().optional().default(null);

const presenterVoiceSchema = z.object({
  audioUrl: z.string().max(2000).default(''),
  text: z.string().max(1200).default(''),
  alignment: presenterAlignmentSchema,
  captions: z.array(captionSchema).max(2000).optional().default([]),
  voiceId: z.string().max(120).optional().default(''),
  voiceName: z.string().max(120).optional().default(''),
  model: z.string().max(80).optional().default(''),
}).nullable().optional().default(null);

const presenterSchema = z.object({
  enabled: z.boolean().default(false),
  disabledReason: z.string().max(300).optional().default(''),
  character: z.enum(PRESENTER_CHARACTER_IDS).default('mascot'),
  position: z.enum(PRESENTER_POSITIONS).default('bottom-right'),
  size: z.enum(PRESENTER_SIZES).default('M'),
  mode: z.enum(PRESENTER_MODES).default('explainer'),
  tone: z.enum(PRESENTER_TONES).default('simple'),
  script: z.string().max(1200).default(''),
  colors: z.object({
    primary: z.string().max(24).optional(),
    secondary: z.string().max(24).optional(),
    accent: z.string().max(24).optional(),
    ink: z.string().max(24).optional(),
  }).optional().default({}),
  custom: z.object({
    imageUrl: z.string().max(2000).default(''),
    mouthClosedUrl: z.string().max(2000).default(''),
    mouthOpenUrl: z.string().max(2000).default(''),
    hasRights: z.boolean().default(false),
    name: z.string().max(120).default(''),
  }).optional().default({}),
  voice: presenterVoiceSchema,
  duck: z.object({
    volume: z.number().finite().min(0).max(1).default(0.15),
    windows: z.array(z.object({start: z.number().finite().min(0), end: z.number().finite().min(0)})).max(500).optional().default([]),
    muteDuringSpeech: z.boolean().optional().default(false),
  }).optional().default({}),
}).default({});

export const TITLE_DURATION_IDS = ['full', '3s', '10s'];
export const TITLE_POSITION_IDS = ['top', 'center', 'bottom'];
export const TITLE_STYLE_IDS = ['pill', 'banner', 'plain'];
export const CAPTION_ANCHOR_IDS = ['video', 'canvas'];

export const clipPropsSchema = z.object({
  format: z.enum(FORMATS).default('9:16'),
  template: z.enum(TEMPLATE_IDS).default('clip_modern'),
  captionPreset: z.enum(CAPTION_PRESET_IDS).default('pop'),
  captionSize: z.enum(CAPTION_SIZE_IDS).default('large'),
  theme: z.enum(THEME_IDS).default('viral'),
  language: languageSchema,
  fps: z.literal(30),
  durationInFrames: z.number().int().min(1).max(MAX_REMOTION_FRAMES),
  sourceUrl: z.string().min(1).max(2000),
  clipStart: z.number().finite().min(0),
  clipEnd: z.number().finite().min(0),
  crop: z.object({
    mode: z.enum(['face', 'blur']),
    samples: z.array(faceSampleSchema).max(2000),
  }),
  captions: z.array(captionSchema).max(5000),
  hookText: z.string().max(300),
  showHook: z.boolean(),
  emojis: z.record(z.string(), z.string().max(8)),
  showEmojis: z.boolean(),
  lowerThird: z.string().max(120),
  creditLine: z.string().max(160),
  font: z.enum(FONT_IDS),
  progressBar: z.boolean(),
  titleDuration: z.enum(TITLE_DURATION_IDS).default('full'),
  titlePosition: z.enum(TITLE_POSITION_IDS).default('top'),
  titleStyle: z.enum(TITLE_STYLE_IDS).default('pill'),
  captionPositionY: z.number().finite().min(5).max(95).optional(),
  captionAnchor: z.enum(CAPTION_ANCHOR_IDS).default('video'),
  presenter: presenterSchema,
});

const storySceneSchema = z.object({
  imageUrl: z.string().min(1).max(2000),
  narrationUrl: z.string().max(2000),
  durationInFrames: z.number().int().min(1).max(600),
  caption: z.string().max(700),
  kenBurns: z.enum(KEN_BURNS_IDS),
});

export const storyPropsSchema = z.object({
  format: z.enum(FORMATS).default('9:16'),
  template: z.enum(TEMPLATE_IDS).default('story_animated'),
  captionPreset: z.enum(CAPTION_PRESET_IDS).default('pop'),
  captionSize: z.enum(CAPTION_SIZE_IDS).default('large'),
  theme: z.enum(THEME_IDS).default('viral'),
  language: languageSchema,
  fps: z.literal(30),
  durationInFrames: z.number().int().min(1).max(MAX_REMOTION_FRAMES),
  scenes: z.array(storySceneSchema).min(1).max(30),
  captions: z.array(captionSchema).max(5000),
  introTitle: z.string().max(200),
  outroText: z.string().max(200),
  crossfadeFrames: z.number().int().min(0).max(30),
  font: z.enum(FONT_IDS),
  creditLine: z.string().max(160),
  presenter: presenterSchema,
});

export const defaultClipProps = {
  format: '9:16',
  template: 'clip_modern',
  captionPreset: 'pop',
  captionSize: 'large',
  theme: 'viral',
  language: {code: 'en', dir: 'ltr', lang: 'en-US'},
  fps: 30,
  durationInFrames: 90,
  sourceUrl: 'sample',
  clipStart: 0,
  clipEnd: 3,
  crop: {mode: 'blur', samples: []},
  captions: [],
  hookText: '',
  showHook: false,
  emojis: {},
  showEmojis: false,
  lowerThird: '',
  creditLine: '',
  font: 'anton',
  progressBar: true,
  titleDuration: 'full',
  titlePosition: 'top',
  titleStyle: 'pill',
  captionAnchor: 'video',
  presenter: {
    enabled: false,
    character: 'mascot',
    position: 'bottom-right',
    size: 'M',
    mode: 'explainer',
    tone: 'simple',
    script: '',
    colors: {},
    custom: {},
    voice: null,
    duck: {volume: 0.15, windows: [], muteDuringSpeech: false},
  },
};

export const defaultStoryProps = {
  format: '9:16',
  template: 'story_animated',
  captionPreset: 'pop',
  captionSize: 'large',
  theme: 'viral',
  language: {code: 'en', dir: 'ltr', lang: 'en-US'},
  fps: 30,
  durationInFrames: 90,
  scenes: [{imageUrl: 'sample', narrationUrl: '', durationInFrames: 90, caption: '', kenBurns: 'zoom-in'}],
  captions: [],
  introTitle: '',
  outroText: '',
  crossfadeFrames: 9,
  font: 'anton',
  creditLine: '',
  presenter: {
    enabled: false,
    character: 'mascot',
    position: 'bottom-right',
    size: 'M',
    mode: 'narrator',
    tone: 'simple',
    script: '',
    colors: {},
    custom: {},
    voice: null,
    duck: {volume: 0.15, windows: [], muteDuringSpeech: false},
  },
};

function result(schema, raw, fallback) {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return {success: true, props: parsed.data, errors: []};
  return {
    success: false,
    props: fallback,
    errors: (parsed.error?.issues || []).slice(0, 25).map((i) => `${i.path?.join('.') || 'root'}: ${i.message}`),
  };
}

export function safeClipProps(raw) {
  return result(clipPropsSchema, raw, defaultClipProps);
}

export function safeStoryProps(raw) {
  return result(storyPropsSchema, raw, defaultStoryProps);
}

// Browser preview only: sample captions in the user's chosen style. No network
// and no saved plan required.
export function makeSampleClipProps(overrides = {}) {
  const words = [
    ['This ', 0, 380], ['is ', 380, 720], ['how ', 720, 1100], ['ClipFlix ', 1100, 1750],
    ['makes ', 1750, 2200], ['animated ', 2200, 2900], ['captions ', 2900, 3550], ['look ', 3550, 3900], ['great.', 3900, 4500],
  ];
  const captions = words.map(([text, startMs, endMs], index) => ({
    text, startMs, endMs, timestampMs: null, confidence: null, pageBreakAfter: index === 4,
  }));
  return {
    ...defaultClipProps,
    ...overrides,
    captions,
    durationInFrames: 150,
    clipStart: 0,
    clipEnd: 5,
    hookText: overrides.hookText ?? 'Your hook goes here',
    showHook: overrides.showHook ?? true,
    sourceUrl: 'sample',
    language: overrides.language || defaultClipProps.language,
  };
}
