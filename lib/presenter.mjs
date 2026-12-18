// Shared, browser-safe presenter logic. Used by the Remotion components, the
// options UI and the Node tests. No network, no DOM, no randomness that is not
// seeded, so a frame always renders the same way.

export const PRESENTER_CHARACTER_IDS = ['mascot', 'robot', 'fox', 'human', 'owl', 'alien', 'custom'];
export const PRESENTER_POSITIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];
export const PRESENTER_SIZES = ['S', 'M', 'L'];
export const PRESENTER_MODES = ['explainer', 'narrator'];
export const PRESENTER_TONES = ['simple', 'summary', 'takeaway', 'funny'];
export const MOUTH_SHAPES = ['closed', 'small', 'wide', 'round', 'smile'];
export const PRESENTER_MAX_SECONDS = 180;
export const PRESENTER_FREE_MONTHLY_CHARS = 10000;

export const PRESENTER_CHARACTERS = [
  ['mascot', 'Round mascot'],
  ['robot', 'Friendly robot'],
  ['fox', 'Clever fox'],
  ['human', 'Friendly host'],
  ['owl', 'Wise owl'],
  ['alien', 'Curious alien'],
  ['custom', 'My own character'],
];

export const PRESENTER_POSITION_LABELS = {
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
  'top-left': 'Top left',
  'top-right': 'Top right',
};

export const PRESENTER_TONE_LABELS = {
  simple: 'Explain simply',
  summary: 'Quick summary',
  takeaway: 'Key takeaway',
  funny: 'Funny reaction',
};

export const PRESENTER_SIZE_LABELS = {S: 'S', M: 'M', L: 'L'};

export const PRESENTER_COLORS = {
  mascot: {primary: '#7c5cff', secondary: '#ffd166', accent: '#ff8fab', ink: '#16121f'},
  robot: {primary: '#8fd3ff', secondary: '#c9f2ff', accent: '#ff9f1c', ink: '#0d1b2a'},
  fox: {primary: '#ff8c42', secondary: '#ffe0c2', accent: '#ffd166', ink: '#2a160c'},
  human: {primary: '#f0b8a0', secondary: '#4f7cff', accent: '#ffd166', ink: '#20141a'},
  owl: {primary: '#b08cff', secondary: '#efe6ff', accent: '#ffd166', ink: '#1a1426'},
  alien: {primary: '#5ef2b8', secondary: '#d8fff2', accent: '#ff6ec7', ink: '#07231c'},
  custom: {primary: '#7c5cff', secondary: '#ffd166', accent: '#ff8fab', ink: '#16121f'},
};

const id = (value, allowed, fallback) => {
  const s = String(value || '').trim().toLowerCase();
  const hit = allowed.find((a) => a.toLowerCase() === s);
  return hit || fallback;
};

export function normalizePresenter(raw, {durationSeconds = 0, format = '9:16'} = {}) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const dur = Math.max(0, Number(durationSeconds) || 0);
  const custom = p.custom && typeof p.custom === 'object' ? p.custom : {};
  const voice = p.voice && typeof p.voice === 'object' ? p.voice : null;
  const duck = p.duck && typeof p.duck === 'object' ? p.duck : {};
  const colors = p.colors && typeof p.colors === 'object' ? p.colors : {};
  const character = id(p.character, PRESENTER_CHARACTER_IDS, 'mascot');
  const base = PRESENTER_COLORS[character] || PRESENTER_COLORS.mascot;
  const tooLong = dur > PRESENTER_MAX_SECONDS;
  return {
    enabled: p.enabled === true && !tooLong,
    disabledReason: tooLong ? 'The AI presenter is only available for clips up to 3 minutes.' : '',
    character,
    position: id(p.position, PRESENTER_POSITIONS, 'bottom-right'),
    size: id(p.size, PRESENTER_SIZES, 'M'),
    mode: id(p.mode, PRESENTER_MODES, 'explainer'),
    tone: id(p.tone, PRESENTER_TONES, 'simple'),
    script: String(p.script || '').slice(0, 1200),
    colors: {
      primary: String(colors.primary || base.primary).slice(0, 24),
      secondary: String(colors.secondary || base.secondary).slice(0, 24),
      accent: String(colors.accent || base.accent).slice(0, 24),
      ink: String(colors.ink || base.ink).slice(0, 24),
    },
    custom: {
      imageUrl: String(custom.imageUrl || '').slice(0, 2000),
      mouthClosedUrl: String(custom.mouthClosedUrl || '').slice(0, 2000),
      mouthOpenUrl: String(custom.mouthOpenUrl || '').slice(0, 2000),
      hasRights: custom.hasRights === true,
      name: String(custom.name || '').slice(0, 120),
    },
    voice: voice ? {
      audioUrl: String(voice.audioUrl || '').slice(0, 2000),
      text: String(voice.text || '').slice(0, 1200),
      alignment: normalizeAlignment(voice.alignment),
      captions: Array.isArray(voice.captions) ? voice.captions.slice(0, 2000) : [],
      voiceId: String(voice.voiceId || '').slice(0, 120),
      voiceName: String(voice.voiceName || '').slice(0, 120),
      model: String(voice.model || '').slice(0, 80),
    } : null,
    duck: {
      volume: clamp(Number(duck.volume ?? 0.15), 0, 1),
      windows: Array.isArray(duck.windows) ? duck.windows.slice(0, 500).map((w) => ({
        start: Math.max(0, Number(w?.start) || 0),
        end: Math.max(0, Number(w?.end) || 0),
      })).filter((w) => w.end > w.start) : [],
      muteDuringSpeech: duck.muteDuringSpeech === true,
    },
    format: String(format || '9:16'),
  };
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

// --------------------------- mouth shapes ---------------------------------

const WIDE_VOWELS = new Set(['a', 'e', 'æ', 'à', 'á', 'â', 'ä', 'å', 'è', 'é', 'ê', 'ë', 'ā', 'ă', 'ą']);
const ROUND_VOWELS = new Set(['o', 'u', 'w', 'ò', 'ó', 'ô', 'ö', 'ù', 'ú', 'û', 'ü', 'ø', 'ō', 'ū', 'ő', 'ű']);
const SMALL_VOWELS = new Set(['i', 'y', 'ì', 'í', 'î', 'ï', 'ý', 'ÿ', 'ı', 'ī']);

// Map a spoken character to a mouth shape by sound class. Vowels open the
// mouth, plosives close it, fricatives stay small, silence closes it.
export function mouthShapeForChar(ch) {
  const c = String(ch || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!c || /\s/.test(c)) return 'closed';
  if (WIDE_VOWELS.has(c)) return 'wide';
  if (ROUND_VOWELS.has(c)) return 'round';
  if (SMALL_VOWELS.has(c)) return 'small';
  if (/[mbp]/.test(c)) return 'closed';
  if (/[fvszcxh]/.test(c)) return 'small';
  if (/[!]/.test(c)) return 'smile';
  if (/[,.?;:'"\-–—]/.test(c)) return 'closed';
  return 'small';
}

export function normalizeAlignment(alignment) {
  if (!alignment || typeof alignment !== 'object') return null;
  const characters = alignment.characters || alignment.chars || [];
  const starts = alignment.character_start_times_seconds || alignment.char_start_times_seconds || alignment.start_times_seconds || alignment.startTimes || [];
  const ends = alignment.character_end_times_seconds || alignment.char_end_times_seconds || alignment.end_times_seconds || alignment.endTimes || [];
  const n = Math.min(characters.length, starts.length, ends.length);
  if (!n) return null;
  return {
    characters: characters.slice(0, n).map((c) => String(c)),
    startTimes: starts.slice(0, n).map((v) => Math.max(0, Number(v) || 0)),
    endTimes: ends.slice(0, n).map((v) => Math.max(0, Number(v) || 0)),
  };
}

export function alignmentCharAt(alignment, timeSec) {
  const a = normalizeAlignment(alignment);
  if (!a) return null;
  const t = Math.max(0, Number(timeSec) || 0);
  for (let i = a.characters.length - 1; i >= 0; i--) {
    if (t >= a.startTimes[i] && t < a.endTimes[i]) return a.characters[i];
  }
  // Between characters: keep the previous one briefly so the mouth does not
  // flicker to closed on every consonant gap.
  let prev = -1;
  for (let i = 0; i < a.characters.length; i++) {
    if (a.startTimes[i] <= t) prev = i;
    else break;
  }
  if (prev >= 0 && t - a.endTimes[prev] < 0.06) return a.characters[prev];
  return null;
}

const SHAPE_WEIGHT = {closed: 0, small: 1, wide: 2, round: 3, smile: 2};

// Smoothed mouth shape: look back a few frames and pick the strongest shape,
// with the newest frame winning ties.
/** @returns {'closed'|'small'|'wide'|'round'|'smile'} */
export function mouthShapeAt(alignment, timeSec, {fps = 30, smoothFrames = 3} = {}) {
  const frames = Math.max(1, Math.round(smoothFrames));
  const step = 1 / Math.max(1, fps);
  let best = 'closed';
  let bestWeight = -1;
  for (let i = 0; i < frames; i++) {
    const t = Math.max(0, Number(timeSec) - i * step);
    const ch = alignmentCharAt(alignment, t);
    const shape = ch ? mouthShapeForChar(ch) : 'closed';
    const weight = SHAPE_WEIGHT[shape] + (frames - i) / frames;
    if (weight > bestWeight) {
      bestWeight = weight;
      best = shape;
    }
  }
  return best;
}

/** @returns {'closed'|'small'|'wide'|'round'|'smile'} */
export function mouthShapeFromLoudness(level) {
  const v = clamp(Number(level) || 0, 0, 1);
  if (v < 0.08) return 'closed';
  if (v < 0.26) return 'small';
  if (v < 0.52) return 'wide';
  if (v < 0.78) return 'round';
  return 'wide';
}

// --------------------------- deterministic blink ---------------------------

export function seededRandom(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function blinkTimes(seed, fps, untilFrame) {
  const rand = seededRandom(seed);
  const limit = Math.max(0, Number(untilFrame) || 0);
  const out = [];
  let t = -2 * fps; // first blink a couple of seconds in
  while (t < limit) {
    const interval = 2.1 + rand() * 3.4;
    t += interval * fps;
    if (t > limit) break;
    const frames = Math.max(2, Math.round(fps * (0.1 + rand() * 0.1)));
    out.push({start: Math.round(t), frames});
  }
  return out;
}

// 0 = eyes open, 1 = fully closed.
export function blinkAmount(frame, seed, fps) {
  const f = Math.max(0, Math.floor(Number(frame) || 0));
  const times = blinkTimes(seed, fps, f);
  const hit = times.filter((b) => b.start <= f && f < b.start + b.frames).pop();
  if (!hit) return 0;
  const p = (f - hit.start) / Math.max(1, hit.frames);
  return Math.sin(p * Math.PI);
}

// --------------------------- idle motion -----------------------------------

export function idleMotion(frame, fps, seed = 7) {
  const t = (Number(frame) || 0) / Math.max(1, fps);
  const breath = Math.sin((t * Math.PI * 2) / 3.6);
  const bob = Math.sin((t * Math.PI * 2) / 2.8 + 0.7);
  const tilt = Math.sin((t * Math.PI * 2) / 5.1 + 1.4);
  const rand = seededRandom(seed);
  const gesturePeriod = 4.5 + rand() * 2.5;
  const gesture = Math.sin((t * Math.PI * 2) / gesturePeriod);
  return {
    breath,
    bob,
    tilt,
    gesture,
    scaleY: 1 + breath * 0.012,
    scaleX: 1 - breath * 0.008,
    headY: bob * 0.9,
    headRotate: tilt * 1.2,
    armRotate: gesture * 7,
  };
}

// --------------------------- layout & collisions ---------------------------

const SIZE_FACTOR = {S: 0.18, M: 0.24, L: 0.30};

export function presenterSizePx(size, canvasW, canvasH) {
  const key = PRESENTER_SIZES.includes(String(size)) ? String(size) : 'M';
  return Math.round(Math.min(Math.max(1, canvasW), Math.max(1, canvasH)) * SIZE_FACTOR[key]);
}

/**
 * @param {{canvasW: number, canvasH: number, position?: string, size?: string,
 *   safeAreas?: {top: number, bottom: number, left: number, right: number} | null}} input
 */
export function presenterRect({canvasW, canvasH, position = 'bottom-right', size = 'M', safeAreas = null}) {
  const w = Math.max(1, Number(canvasW) || 1);
  const h = Math.max(1, Number(canvasH) || 1);
  const sa = safeAreas || {top: h * 0.08, bottom: h * 0.12, left: w * 0.05, right: w * 0.05};
  const side = presenterSizePx(size, w, h);
  const margin = Math.round(Math.min(w, h) * 0.035);
  const pos = PRESENTER_POSITIONS.includes(String(position)) ? String(position) : 'bottom-right';
  const leftSide = pos.endsWith('left');
  const topSide = pos.startsWith('top');
  const x = leftSide ? sa.left + margin : w - sa.right - margin - side;
  const y = topSide ? sa.top + margin : h - sa.bottom - margin - side;
  return {x: Math.round(x), y: Math.round(y), w: side, h: side, right: Math.round(x + side), bottom: Math.round(y + side), position: pos, size};
}

export function rectsOverlap(a, b, gap = 0) {
  if (!a || !b) return false;
  const ah = Number(a.h) || 0;
  const bh = Number(b.h) || 0;
  if (ah <= 0 || bh <= 0) return false;
  return !(a.bottom + gap <= b.y || b.bottom + gap <= a.y || a.right + gap <= b.x || b.right + gap <= a.x);
}

// Push a caption/title block away from the presenter. Bottom presenters push
// the block up, top presenters push it down. The result always stays inside
// the safe area when there is room.
export function avoidObstacle(rect, obstacle, {canvasH = 0, safeTop = 0, safeBottom = 0, gap = 16} = {}) {
  if (!rect || !obstacle || !rectsOverlap(rect, obstacle, gap)) {
    return {...(rect || {}), moved: false, direction: ''};
  }
  const h = Math.max(1, Number(canvasH) || Number(rect.bottom) || 1);
  const top = Math.max(0, Number(safeTop) || 0);
  const bottom = Math.min(h, h - Math.max(0, Number(safeBottom) || 0));
  const blockH = Math.max(0, Number(rect.h) || 0);
  const obCenter = (Number(obstacle.y) + Number(obstacle.bottom)) / 2;
  const rectCenter = (Number(rect.y) + Number(rect.bottom)) / 2;
  const preferUp = obCenter >= rectCenter;
  const upY = Number(obstacle.y) - gap - blockH;
  const downY = Number(obstacle.bottom) + gap;
  const fitsUp = upY >= top;
  const fitsDown = downY + blockH <= bottom;
  let y = Number(rect.y) || 0;
  let direction = '';
  if (preferUp ? fitsUp : fitsDown) {
    y = preferUp ? upY : downY;
    direction = preferUp ? 'up' : 'down';
  } else if (fitsUp) {
    y = upY;
    direction = 'up';
  } else if (fitsDown) {
    y = downY;
    direction = 'down';
  } else {
    // No room on either side: keep the block inside the safe area.
    y = clamp(Number(rect.y) || 0, top, Math.max(top, bottom - blockH));
    direction = 'clamped';
  }
  return {...rect, y, bottom: y + blockH, moved: true, direction};
}

// Resolve all three overlays. Captions move first (they are the most important
// to keep readable), then the title. The presenter never moves.
export function resolvePresenterCollisions({presenterRect: pr, captionRect = null, titleRect = null, canvasH, safeTop = 0, safeBottom = 0, gap = 16}) {
  const out = {presenterRect: pr, captionRect: captionRect ? {...captionRect} : null, titleRect: titleRect ? {...titleRect} : null, moves: []};
  if (!pr) return out;
  if (out.captionRect) {
    const moved = avoidObstacle(out.captionRect, pr, {canvasH, safeTop, safeBottom, gap});
    out.captionRect = moved;
    if (moved.moved) out.moves.push('caption-' + moved.direction);
  }
  if (out.titleRect) {
    const moved = avoidObstacle(out.titleRect, pr, {canvasH, safeTop, safeBottom, gap});
    out.titleRect = moved;
    if (moved.moved) out.moves.push('title-' + moved.direction);
  }
  return out;
}

// --------------------------- explainer script -----------------------------

export function countSpokenWords(text, language = 'en') {
  const t = String(text || '').trim();
  if (!t) return 0;
  const code = String(language || 'en').toLowerCase();
  if (['ja', 'zh', 'ko', 'th'].some((c) => code.startsWith(c))) {
    return Array.from(t.replace(/[\s\p{P}]/gu, '')).length;
  }
  return t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export function maxExplainerWords(durationSeconds) {
  const dur = Math.max(0, Number(durationSeconds) || 0);
  return Math.max(4, Math.round(dur * 2.5));
}

export function validateExplainerScript(text, durationSeconds, language = 'en') {
  const words = countSpokenWords(text, language);
  const maxWords = maxExplainerWords(durationSeconds);
  const hardMax = Math.ceil(maxWords * 1.15);
  const minWords = Math.max(2, Math.round(maxWords * 0.35));
  if (!String(text || '').trim()) return {ok: false, words: 0, maxWords, hardMax, minWords, reason: 'The explainer script is empty.'};
  if (words > hardMax) return {ok: false, words, maxWords, hardMax, minWords, reason: `Too long for this clip: ${words} words, about ${hardMax} fit at 2.5 words/second.`};
  if (words < minWords) return {ok: false, words, maxWords, hardMax, minWords, reason: `Very short for this clip: ${words} words. Aim for about ${maxWords}.`};
  return {ok: true, words, maxWords, hardMax, minWords, reason: ''};
}

export function estimateExplainerChars(durationSeconds, script = '') {
  const text = String(script || '').trim();
  if (text) return text.length;
  const words = maxExplainerWords(durationSeconds);
  return Math.round(words * 5.4 + 6);
}

export function explainerOverFreeLimit(chars) {
  return (Number(chars) || 0) > PRESENTER_FREE_MONTHLY_CHARS;
}

export function buildExplainerPrompt({transcript = '', summary = '', aiQuery = '', tone = 'simple', language = 'en', durationSeconds = 30}) {
  const maxWords = maxExplainerWords(durationSeconds);
  const toneText = PRESENTER_TONE_LABELS[tone] || PRESENTER_TONE_LABELS.simple;
  return [
    'You write one short spoken line for an original cartoon AI presenter that explains a video clip.',
    `Tone: ${toneText}.`,
    `Language: ${language}. Write in that language only.`,
    `Hard limit: at most ${maxWords} words (about 2.5 words per second for ${Math.round(Number(durationSeconds) || 0)} seconds).`,
    'Use only facts found in the transcript or summary. Never invent names, numbers or quotes.',
    'The presenter is a cartoon character, not a real person. Do not imitate a real person or a copyrighted character.',
    'Return ONLY valid JSON: {"script":"the spoken line"}.',
    aiQuery ? `The user asked for: ${String(aiQuery).slice(0, 400)}` : '',
    summary ? `Video summary: ${String(summary).slice(0, 900)}` : '',
    transcript ? `Transcript of this clip: ${String(transcript).slice(0, 2400)}` : '',
  ].filter(Boolean).join('\n');
}

export function demoAlignment(text, {charsPerSecond = 13} = {}) {
  const chars = Array.from(String(text || ''));
  const per = 1 / Math.max(4, Number(charsPerSecond) || 13);
  const characters = [];
  const startTimes = [];
  const endTimes = [];
  let t = 0.12;
  for (const ch of chars) {
    const shape = mouthShapeForChar(ch);
    const dur = /\s/.test(ch) ? per * 0.4 : (shape === 'wide' || shape === 'round' ? per * 1.35 : per);
    characters.push(ch);
    startTimes.push(Math.round(t * 1000) / 1000);
    endTimes.push(Math.round((t + dur) * 1000) / 1000);
    t += dur;
  }
  return {characters, startTimes, endTimes};
}

export function alignmentFromCaptionTokens(captions) {
  const list = Array.isArray(captions) ? captions : [];
  const characters = [];
  const startTimes = [];
  const endTimes = [];
  for (const c of list) {
    const text = String(c?.text || '');
    if (!text) continue;
    const s = Math.max(0, Number(c?.startMs) || 0) / 1000;
    const e = Math.max(s + 0.02, Number(c?.endMs) || 0) / 1000;
    const chars = Array.from(text);
    const slot = (e - s) / Math.max(1, chars.length);
    chars.forEach((ch, i) => {
      characters.push(ch);
      startTimes.push(s + i * slot);
      endTimes.push(s + (i + 1) * slot);
    });
  }
  return characters.length ? {characters, startTimes, endTimes} : null;
}

// --------------------------- voice / ducking -------------------------------
export function speechWindowsFromAlignment(alignment, {pad = 0.1, minGap = 0.18} = {}) {
  const a = normalizeAlignment(alignment);
  if (!a) return [];
  const raw = [];
  for (let i = 0; i < a.characters.length; i++) {
    const ch = a.characters[i];
    if (!ch || !String(ch).trim()) continue;
    const s = Math.max(0, a.startTimes[i] - pad);
    const e = Math.max(s + 0.02, a.endTimes[i] + pad);
    const last = raw[raw.length - 1];
    if (last && s <= last.end + minGap) last.end = Math.max(last.end, e);
    else raw.push({start: s, end: e});
  }
  return raw.map((w) => ({start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000}));
}

export function volumeAtTime(windows, timeSec, {duckVolume = 0.15, muteDuringSpeech = false} = {}) {
  const t = Math.max(0, Number(timeSec) || 0);
  const hit = (Array.isArray(windows) ? windows : []).some((w) => t >= Number(w.start) && t <= Number(w.end));
  if (!hit) return 1;
  return muteDuringSpeech ? 0 : clamp(Number(duckVolume) || 0, 0, 1);
}

export function detectPresenterFallback(specs) {
  const list = Array.isArray(specs) ? specs : [];
  return list.some((s) => s && s.props && s.props.presenter && s.props.presenter.enabled === true);
}

export function presenterFallbackWarning(specs) {
  return detectPresenterFallback(specs)
    ? 'The AI presenter was skipped because the animated render failed; the clip was rendered with Fast (FFmpeg) instead.'
    : '';
}

export function presenterSummary(presenter) {
  const p = presenter && typeof presenter === 'object' ? presenter : {};
  if (!p.enabled) return 'Presenter off';
  const who = PRESENTER_CHARACTERS.find(([v]) => v === p.character)?.[1] || 'Presenter';
  const mode = p.mode === 'narrator' ? 'Narrator' : 'Explainer';
  return `${who} · ${PRESENTER_POSITION_LABELS[p.position] || 'Bottom right'} · ${p.size || 'M'} · ${mode}`;
}
