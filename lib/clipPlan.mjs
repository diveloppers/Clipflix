// Per-clip editor plan: one reproducible JSON document saved in clips.plan.
// All render inputs (trim, caption edits, overlay options, format and engine)
// live here so a clip can be regenerated deterministically.

import {normalizePresenter} from './presenter.mjs';

export const EDITOR_FORMATS = ['9:16', '1:1', '4:5', '16:9'];export const TITLE_DURATIONS = ['full', '3s', '10s'];
export const TITLE_POSITIONS = ['top', 'center', 'bottom'];
export const TITLE_STYLES = ['pill', 'banner', 'plain'];
export const CAPTION_ANCHORS = ['video', 'canvas'];
export const CAPTION_PRESETS = ['pop', 'karaoke', 'box', 'typewriter', 'bounce'];
export const CAPTION_FONTS = ['anton', 'montserrat', 'poppins', 'bebas_neue', 'bangers', 'noto_sans'];
export const CAPTION_SIZE_IDS = ['small', 'medium', 'large', 'xl'];
export const TRANSLATE_LANGUAGES = [
  ['en','English'],['ar','Arabic'],['es','Spanish'],['fr','French'],['de','German'],['pt','Portuguese'],
  ['it','Italian'],['nl','Dutch'],['ru','Russian'],['ja','Japanese'],['ko','Korean'],['zh','Chinese'],
  ['hi','Hindi'],['ur','Urdu'],['tr','Turkish'],['id','Indonesian'],['vi','Vietnamese'],['pl','Polish'],
];

export const DEFAULT_CAPTION_Y = {'9:16': 58, '1:1': 70, '4:5': 68, '16:9': 72};

export function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeWords(words) {
  if (!Array.isArray(words)) return [];
  return words.filter((w) => w && typeof w === 'object').map((w) => ({
    w: String(w.w ?? w.word ?? ''),
    s: clampNum(w.s ?? w.start, 0, 1e6, 0),
    e: clampNum(w.e ?? w.end, 0, 1e6, 0),
  })).filter((w) => w.w.trim() && w.e > w.s);
}

// Lines are groups of word indexes. Timing is derived from the words, preserved
// when text is edited.
export function linesFromWords(words, pageBreakAfter = []) {
  const lines = [];
  let cur = [];
  words.forEach((w, i) => {
    cur.push(i);
    if (pageBreakAfter[i] || i === words.length - 1) {
      lines.push(cur);
      cur = [];
    }
  });
  if (cur.length) lines.push(cur);
  return lines;
}

export function wordsFromLines(words, lines) {
  const out = [];
  for (const line of lines) {
    if (!Array.isArray(line)) continue;
    for (const idx of line) {
      const w = words[Number(idx)];
      if (w) out.push({...w});
    }
  }
  return out;
}

export function estimateRenderSeconds({ durationSeconds = 0, engine = 'ffmpeg', formats = 1 } = {}) {
  const dur = Math.max(0, Number(durationSeconds) || 0);
  const fmtCount = Math.max(1, Number(formats) || 1);
  if (engine === 'remotion') {
    // Measured ballpark: animated ~0.9-1.4x realtime per format plus startup.
    return Math.min(45 * 60, Math.round(35 + dur * 1.15 * fmtCount));
  }
  // Fast engine is much quicker.
  return Math.min(45 * 60, Math.round(12 + dur * 0.3 * fmtCount));
}

export function formatEstimate(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} minutes`;
}

// Build a clip plan from a DB clip row + transcript words + defaults.
export function buildInitialPlan({ clip = {}, words = [], projectOptions = {}, overlayDefaults = {}, format = '9:16', engine = 'ffmpeg' } = {}) {
  const cs = clampNum(clip.start_seconds ?? clip.start_sec, 0, 1e6, 0);
  const ceRaw = clampNum(clip.end_seconds ?? clip.end_sec, 0, 1e6, 0);
  const ce = ceRaw > cs ? ceRaw : cs + 5;
  const allWords = normalizeWords(words);
  const clipWords = allWords.filter((w) => w.e > cs - 0.1 && w.s < ce + 0.1).map((w) => ({...w}));
  const fmt = EDITOR_FORMATS.includes(format) ? format : '9:16';
  const fmtDefaults = (overlayDefaults && typeof overlayDefaults[fmt] === 'object') ? overlayDefaults[fmt] : {};
  const titleDefaults = (overlayDefaults && typeof overlayDefaults.title === 'object') ? overlayDefaults.title : {};
  const po = (projectOptions && typeof projectOptions === 'object') ? projectOptions : {};
  const poOverlay = (po.overlay && typeof po.overlay === 'object') ? po.overlay : {};
  const poTitle = (poOverlay.title && typeof poOverlay.title === 'object') ? poOverlay.title : {};
  const titleCfg = {
    enabled: po.hookOverlay !== false,
    text: String(clip.hook ?? clip.hook_text ?? poTitle.text ?? ''),
    duration: TITLE_DURATIONS.includes(po.titleDuration) ? po.titleDuration : (TITLE_DURATIONS.includes(titleDefaults.duration) ? titleDefaults.duration : 'full'),
    position: TITLE_POSITIONS.includes(po.titlePosition) ? po.titlePosition : (TITLE_POSITIONS.includes(titleDefaults.position) ? titleDefaults.position : 'top'),
    style: TITLE_STYLES.includes(po.titleStyle) ? po.titleStyle : (TITLE_STYLES.includes(titleDefaults.style) ? titleDefaults.style : 'pill'),
  };
  const capY = clampNum(
    po.captionPositionY ?? fmtDefaults.captionY ?? fmtDefaults.captionPositionY ?? DEFAULT_CAPTION_Y[fmt],
    5, 95, DEFAULT_CAPTION_Y[fmt],
  );
  return {
    version: 1,
    clipId: String(clip.id || ''),
    projectId: String(clip.project_id || ''),
    engine: engine === 'remotion' ? 'remotion' : 'ffmpeg',
    format: fmt,
    trim: { start: cs, end: ce, originalStart: cs, originalEnd: ce },
    words: clipWords,
    lines: linesFromWords(clipWords, []),
    title: titleCfg,
    captions: {
      preset: CAPTION_PRESETS.includes(po.captionPreset) ? po.captionPreset : 'pop',
      size: CAPTION_SIZE_IDS.includes(String(po.captionSize || '').toLowerCase()) ? String(po.captionSize).toLowerCase() : 'large',
      font: CAPTION_FONTS.includes(po.captionFont) ? po.captionFont : 'anton',
      positionY: capY,
      anchor: (po.captionAnchor === 'canvas' || fmtDefaults.anchor === 'canvas') ? 'canvas' : 'video',
      language: String(po.captionLanguage || 'original'),
    },
    template: String(po.template || 'clip_modern'),
    theme: String(po.theme || 'viral'),
    presenter: normalizePresenter(po.presenter, {durationSeconds: ce - cs, format: fmt}),
  };
}


export function normalizePlan(raw) {
  const p = (raw && typeof raw === 'object') ? raw : {};
  const words = normalizeWords(p.words);
  const fmt = EDITOR_FORMATS.includes(p.format) ? p.format : '9:16';
  const trimStart = clampNum(p.trim?.start, 0, 1e6, 0);
  const trimEndRaw = clampNum(p.trim?.end, 0, 1e6, trimStart + 1);
  const originalStart = clampNum(p.trim?.originalStart, 0, 1e6, trimStart);
  const originalEnd = clampNum(p.trim?.originalEnd, 0, 1e6, Math.max(trimEndRaw, originalStart + 1));
  const lines = Array.isArray(p.lines) && p.lines.length ? p.lines.filter(Array.isArray) : linesFromWords(words, []);
  const title = (p.title && typeof p.title === 'object') ? p.title : {};
  const captions = (p.captions && typeof p.captions === 'object') ? p.captions : {};
  return {
    ...p,
    version: Number(p.version) || 1,
    format: fmt,
    engine: p.engine === 'remotion' ? 'remotion' : 'ffmpeg',
    trim: {start: trimStart, end: Math.max(trimStart + 0.1, trimEndRaw), originalStart, originalEnd},
    words,
    lines,
    title: {
      enabled: title.enabled !== false,
      text: String(title.text || '').slice(0, 300),
      duration: TITLE_DURATIONS.includes(title.duration) ? title.duration : 'full',
      position: TITLE_POSITIONS.includes(title.position) ? title.position : 'top',
      style: TITLE_STYLES.includes(title.style) ? title.style : 'pill',
    },
    captions: {
      preset: CAPTION_PRESETS.includes(captions.preset) ? captions.preset : 'pop',
      size: CAPTION_SIZE_IDS.includes(String(captions.size || '')) ? String(captions.size) : 'large',
      font: CAPTION_FONTS.includes(captions.font) ? captions.font : 'anton',
      positionY: clampNum(captions.positionY, 5, 95, DEFAULT_CAPTION_Y[fmt]),
      anchor: captions.anchor === 'canvas' ? 'canvas' : 'video',
      language: String(captions.language || 'original'),
    },
    presenter: normalizePresenter(p.presenter, {durationSeconds: Math.max(0.1, trimEndRaw - trimStart), format: fmt}),
  };
}
