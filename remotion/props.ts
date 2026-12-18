// TypeScript mirror of lib/remotionSchema.mjs. The .mjs schema is the runtime
// validator (API, Player and render script); these types are compile-time only.
// Keep the allowlists in sync with lib/remotionSchema.mjs.

export type Format = '9:16' | '1:1' | '4:5' | '16:9';
export type CaptionPreset = 'pop' | 'karaoke' | 'box' | 'typewriter' | 'bounce';
export type CaptionSize = 'small' | 'medium' | 'large' | 'xl';
export type ThemeId = 'viral' | 'neon' | 'sunset' | 'ocean' | 'mono';
export type TemplateId = 'clip_modern' | 'clip_neon' | 'clip_minimal' | 'clip_cinematic' | 'story_animated';
export type FontId = 'anton' | 'montserrat' | 'poppins' | 'bebas_neue' | 'bangers' | 'noto_sans';
export type KenBurns = 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right';

export type Language = {code: string; dir: 'ltr' | 'rtl'; lang: string};
export type CaptionToken = {
  text: string;
  startMs: number;
  endMs: number;
  timestampMs: number | null;
  confidence: number | null;
  pageBreakAfter?: boolean;
};
export type FaceSample = {t: number; cx: number; cy: number; w: number; h: number};
export type CropPlan = {mode: 'face' | 'blur'; samples: FaceSample[]};
export type Theme = {
  id: ThemeId;
  label: string;
  bg: string;
  text: string;
  accent: string;
  highlight: string;
  secondary: string;
};

export const THEMES: Record<ThemeId, Theme> = {
  viral: {id: 'viral', label: 'Viral yellow', bg: '#0b0b0f', text: '#ffffff', accent: '#ffd400', highlight: '#ff4d6d', secondary: '#7b61ff'},
  neon: {id: 'neon', label: 'Neon', bg: '#080b1a', text: '#f5f7ff', accent: '#17f5c8', highlight: '#ff4ecd', secondary: '#5b8cff'},
  sunset: {id: 'sunset', label: 'Sunset', bg: '#170a12', text: '#fff7ed', accent: '#ff9f1c', highlight: '#ff5d73', secondary: '#ffd166'},
  ocean: {id: 'ocean', label: 'Ocean', bg: '#04121e', text: '#eefbff', accent: '#42d6ff', highlight: '#a0f0d0', secondary: '#4f7cff'},
  mono: {id: 'mono', label: 'Mono', bg: '#050505', text: '#ffffff', accent: '#ffffff', highlight: '#bdbdbd', secondary: '#7d7d7d'},
};

export const CAPTION_SIZE_PX: Record<CaptionSize, number> = {small: 48, medium: 62, large: 78, xl: 96};

export type TitleDuration = 'full' | '3s' | '10s';
export type TitlePosition = 'top' | 'center' | 'bottom';
export type TitleStyle = 'pill' | 'banner' | 'plain';
export type CaptionAnchor = 'video' | 'canvas';
export type PresenterCharacter = 'mascot' | 'robot' | 'fox' | 'human' | 'owl' | 'alien' | 'custom';
export type PresenterPosition = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
export type PresenterSize = 'S' | 'M' | 'L';
export type PresenterMode = 'explainer' | 'narrator';
export type PresenterTone = 'simple' | 'summary' | 'takeaway' | 'funny';
export type MouthShape = 'closed' | 'small' | 'wide' | 'round' | 'smile';

export type PresenterAlignment = {
  characters: string[];
  startTimes: number[];
  endTimes: number[];
};

export type PresenterConfig = {
  enabled: boolean;
  disabledReason?: string;
  character: PresenterCharacter;
  position: PresenterPosition;
  size: PresenterSize;
  mode: PresenterMode;
  tone: PresenterTone;
  script: string;
  colors?: {primary?: string; secondary?: string; accent?: string; ink?: string};
  custom?: {
    imageUrl: string;
    mouthClosedUrl: string;
    mouthOpenUrl: string;
    hasRights: boolean;
    name: string;
  };
  voice?: {
    audioUrl: string;
    text: string;
    alignment: PresenterAlignment | null;
    captions: CaptionToken[];
    voiceId: string;
    voiceName: string;
    model: string;
  } | null;
  duck?: {volume: number; windows: Array<{start: number; end: number}>; muteDuringSpeech: boolean};
};

export type ClipProps = {
  format: Format;
  template: TemplateId;
  captionPreset: CaptionPreset;
  captionSize: CaptionSize;
  theme: ThemeId;
  language: Language;
  fps: 30;
  durationInFrames: number;
  sourceUrl: string;
  clipStart: number;
  clipEnd: number;
  crop: CropPlan;
  captions: CaptionToken[];
  hookText: string;
  showHook: boolean;
  emojis: Record<string, string>;
  showEmojis: boolean;
  lowerThird: string;
  creditLine: string;
  font: FontId;
  progressBar: boolean;
  titleDuration?: TitleDuration;
  titlePosition?: TitlePosition;
  titleStyle?: TitleStyle;
  captionPositionY?: number;
  captionAnchor?: CaptionAnchor;
  presenter?: PresenterConfig;
};

export type StoryScene = {
  imageUrl: string;
  narrationUrl: string;
  durationInFrames: number;
  caption: string;
  kenBurns: KenBurns;
};

export type StoryProps = {
  format: Format;
  template: TemplateId;
  captionPreset: CaptionPreset;
  captionSize: CaptionSize;
  theme: ThemeId;
  language: Language;
  fps: 30;
  durationInFrames: number;
  scenes: StoryScene[];
  captions: CaptionToken[];
  introTitle: string;
  outroText: string;
  crossfadeFrames: number;
  font: FontId;
  creditLine: string;
  presenter?: PresenterConfig;
};

export const getTheme = (id: ThemeId): Theme => THEMES[id] || THEMES.viral;

export const FORMAT_SIZES: Record<Format, [number, number]> = {
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '16:9': [1920, 1080],
};

export const clipDefaultProps: ClipProps = {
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
    custom: {imageUrl: '', mouthClosedUrl: '', mouthOpenUrl: '', hasRights: false, name: ''},
    voice: null,
    duck: {volume: 0.15, windows: [], muteDuringSpeech: false},
  },
};

export const storyDefaultProps: StoryProps = {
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
    custom: {imageUrl: '', mouthClosedUrl: '', mouthOpenUrl: '', hasRights: false, name: ''},
    voice: null,
    duck: {volume: 0.15, windows: [], muteDuringSpeech: false},
  },
};
