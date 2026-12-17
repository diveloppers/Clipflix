// Shared, browser-safe Remotion option definitions and estimates.
// Values here are plain JSON so they can be saved in projects.options and clips.

export const RENDER_ENGINES = [
  ['ffmpeg', 'Fast (FFmpeg)'],
  ['remotion', 'Animated (Remotion)'],
];

export const CAPTION_PRESETS = [
  ['pop', 'Pop — active word scales and changes color'],
  ['karaoke', 'Karaoke bar — highlighted progress under the words'],
  ['box', 'Box highlight — active word in a colored box'],
  ['typewriter', 'Typewriter — text appears letter by letter'],
  ['bounce', 'Bounce — words spring into place'],
];

export const RENDER_THEMES = {
  viral: { id: 'viral', label: 'Viral yellow', bg: '#0b0b0f', text: '#ffffff', accent: '#ffd400', highlight: '#ff4d6d', secondary: '#7b61ff' },
  neon: { id: 'neon', label: 'Neon', bg: '#080b1a', text: '#f5f7ff', accent: '#17f5c8', highlight: '#ff4ecd', secondary: '#5b8cff' },
  sunset: { id: 'sunset', label: 'Sunset', bg: '#170a12', text: '#fff7ed', accent: '#ff9f1c', highlight: '#ff5d73', secondary: '#ffd166' },
  ocean: { id: 'ocean', label: 'Ocean', bg: '#04121e', text: '#eefbff', accent: '#42d6ff', highlight: '#a0f0d0', secondary: '#4f7cff' },
  mono: { id: 'mono', label: 'Mono', bg: '#050505', text: '#ffffff', accent: '#ffffff', highlight: '#bdbdbd', secondary: '#7d7d7d' },
};

export const RENDER_THEME_OPTIONS = Object.values(RENDER_THEMES).map((t) => [t.id, t.label]);

export const ANIMATION_TEMPLATES = [
  ['clip_modern', 'Clean hook + bold captions'],
  ['clip_neon', 'Neon kinetic captions'],
  ['clip_minimal', 'Minimal editorial'],
  ['clip_cinematic', 'Cinematic story'],
  ['story_animated', 'Story scenes + Ken Burns'],
];

export const FORMAT_SIZES = {
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '16:9': [1920, 1080],
};

export const MAX_REMOTION_SECONDS = 180;
export const REMOTION_FPS = 30;
export const SUPABASE_FILE_LIMIT_BYTES = 48 * 1024 * 1024;

const CAPTION_SIZE_PX = {small: 48, medium: 62, large: 78, xl: 96};

export function captionSizePx(size) {
  return CAPTION_SIZE_PX[String(size || 'large')] || 78;
}

export function normalizeEngine(value, {outputType = 'shorts', durationSeconds = 0} = {}) {
  const engine = String(value || 'ffmpeg') === 'remotion' ? 'remotion' : 'ffmpeg';
  const longOutput = ['long_cut', 'dub'].includes(String(outputType || 'shorts'));
  if (engine === 'remotion' && longOutput) return 'ffmpeg';
  if (engine === 'remotion' && Number(durationSeconds) > MAX_REMOTION_SECONDS) return 'ffmpeg';
  return engine;
}

export function remotionFallbackReason(value, {outputType = 'shorts', durationSeconds = 0} = {}) {
  if (String(value || '') !== 'remotion') return '';
  if (['long_cut', 'dub'].includes(String(outputType || 'shorts'))) {
    return 'Animated rendering is only available for clips and story videos. Long cuts and dubs use FFmpeg.';
  }
  if (Number(durationSeconds) > MAX_REMOTION_SECONDS) {
    return 'This output is longer than 3 minutes, so FFmpeg was used instead of Remotion.';
  }
  return '';
}

// Rough, deliberately conservative estimate for the Hobby 4-vCPU sandbox.
export function estimateRemotionSeconds(durationSeconds, formats = 1) {
  const sec = Math.max(0, Number(durationSeconds) || 0);
  const fmtCount = Math.max(1, Number(formats) || 1);
  return Math.round(20 + sec * 0.75 * fmtCount);
}

export function estimateRemotionJobSeconds(durationSeconds, formats = 1, count = 1) {
  const per = estimateRemotionSeconds(durationSeconds, formats);
  return Math.round(25 + per * Math.max(1, Number(count) || 1));
}

export function formatEstimate(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `~${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `~${m}m ${r}s` : `~${m}m`;
}
