// Shared Animation Studio planning helpers: word counts, scene timing from
// real audio, captions, and render estimates. Used by the browser UI, the
// Remotion composition and the Python pipeline (mirrored estimates).

import {ANIMATION_FORMAT_SIZES, ANIMATION_MAX_SECONDS, ANIMATION_3D_MAX_SECONDS} from '../remotion/animation/vocab.mjs';

export const ANIMATION_FPS = 30;
export const WORDS_PER_SECOND = 2.5;

export function wordsOf(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean);
}

export function wordCountOf(plan) {
  return (plan?.scenes || []).reduce((n, s) => n + wordsOf(s?.narration).length, 0);
}

export function estimateVoiceChars(plan) {
  return (plan?.scenes || []).reduce((n, s) => n + String(s?.narration || '').trim().length, 0);
}

export function estimateDurationSeconds(plan) {
  return Math.max(1, wordCountOf(plan) / WORDS_PER_SECOND);
}

// Scene length comes from the real narration audio when it exists. Only when
// audio is missing do we fall back to a words-per-second estimate.
/** @param {any} plan @param {Record<string, number>} [audioDurations] @returns {number[]} */
export function sceneDurations(plan, audioDurations = {}) {
  return (plan?.scenes || []).map((s, i) => {
    const key = s.id || `s${i + 1}`;
    const hold = Math.max(0, Math.min(20, Number(s.holdSeconds) || 0));
    const real = Number(audioDurations[key] ?? s.duration_actual ?? s.audioDuration ?? 0);
    if (Number.isFinite(real) && real > 0.2) return Math.round((real + hold) * 100) / 100;
    return Math.max(2, Math.round((wordsOf(s.narration).length / WORDS_PER_SECOND) * 100) / 100) + hold;
  });
}

/** @param {number[]} durations @param {number} [crossfade] @returns {number[]} */
export function sceneStarts(durations, crossfade = 0) {
  const out = [];
  let cursor = 0;
  for (let i = 0; i < durations.length; i++) {
    out.push(cursor);
    cursor += Math.max(1 / ANIMATION_FPS, durations[i] - (i < durations.length - 1 ? crossfade : 0));
  }
  return out;
}

export function totalFrames(durations, fps = ANIMATION_FPS) {
  const total = durations.reduce((n, d) => n + d, 0);
  return Math.max(1, Math.round(total * fps));
}

// Resolve an action cue to seconds inside its scene.
/** @param {any} action @param {{wordTimings?: any[], sceneDuration?: number}} [ctx] @returns {number} */
export function resolveActionTime(action, {wordTimings = [], sceneDuration = 4} = {}) {
  const at = action?.at || {};
  if (at.type === 'word') {
    const requested = Math.max(0, Math.round(Number(at.wordIndex) || 0));
    if (!wordTimings.length) {
      // No alignment: approximate from the word index at 2.5 words/s.
      return Math.max(0, Math.min(sceneDuration, requested / WORDS_PER_SECOND));
    }
    const idx = Math.min(wordTimings.length - 1, requested);
    const w = wordTimings[idx];
    if (w) return Math.max(0, Math.min(sceneDuration, Number(w.start) || 0));
    return Math.max(0, Math.min(sceneDuration, idx / WORDS_PER_SECOND));
  }
  return Math.max(0, Math.min(sceneDuration, Number(at.seconds) || 0));
}

// The active character action at time t (the last cue that already happened).
export function activeAction(actions, t, ctx) {
  let active = null;
  for (const a of actions || []) {
    const at = resolveActionTime(a, ctx);
    if (at <= t) active = {...a, startedAt: at};
  }
  return active;
}

export function wordIndexAt(wordTimings, t) {
  let idx = 0;
  for (let i = 0; i < (wordTimings || []).length; i++) {
    if (Number(wordTimings[i].start) <= t) idx = i;
  }
  return idx;
}

// Build caption tokens from real word timings, or from an even estimate.
/** @param {any} plan @param {{wordTimingsByScene?: Record<string, any[]>, offsetByScene?: number[]}} [ctx] @returns {any[]} */
export function planCaptions(plan, {wordTimingsByScene = {}, offsetByScene = []} = {}) {
  const out = [];
  (plan?.scenes || []).forEach((s, i) => {
    const offset = Number(offsetByScene[i] || 0);
    const timings = wordTimingsByScene[s.id || `s${i + 1}`];
    const captionWords = s.caption_text ? wordsOf(s.caption_text) : [];
    if (captionWords.length) {
      // Translated captions: keep the original timing span and spread the
      // translated words across it so the sync stays close.
      let startSec = offset;
      let endSec = offset + Math.max(1, wordsOf(s.narration).length / WORDS_PER_SECOND);
      if (Array.isArray(timings) && timings.length) {
        startSec = offset + (Number(timings[0].start) || 0);
        endSec = offset + (Number(timings[timings.length - 1].end) || startSec + 1);
      }
      const span = Math.max(0.4, endSec - startSec);
      captionWords.forEach((w, wi) => {
        out.push({
          text: w + ' ',
          startMs: Math.round((startSec + (wi / captionWords.length) * span) * 1000),
          endMs: Math.round((startSec + ((wi + 1) / captionWords.length) * span) * 1000),
          timestampMs: null,
          confidence: null,
        });
      });
      return;
    }
    if (Array.isArray(timings) && timings.length) {
      for (const w of timings) {
        out.push({
          text: (String(w.word || '').trim() ? String(w.word) : ' ') + ' ',
          startMs: Math.round((offset + Number(w.start || 0)) * 1000),
          endMs: Math.round((offset + Number(w.end || 0)) * 1000),
          timestampMs: null,
          confidence: null,
        });
      }
    } else {
      const words = wordsOf(s.narration);
      const dur = Math.max(1, words.length / WORDS_PER_SECOND);
      words.forEach((w, wi) => {
        out.push({
          text: w + ' ',
          startMs: Math.round((offset + (wi / Math.max(1, words.length)) * dur) * 1000),
          endMs: Math.round((offset + ((wi + 1) / Math.max(1, words.length)) * dur) * 1000),
          timestampMs: null,
          confidence: null,
        });
      });
    }
  });
  return out;
}

// Group caption tokens into small pages: 2-4 words, about 1.5 seconds each and
// at most two lines. Long narration with no pauses must never become one page.
/** @param {any[]} tokens @param {{minWords?: number, maxWords?: number, maxMs?: number, gapMs?: number}} [opts] */
export function captionPages(tokens, opts = {}) {
  const minWords = Math.max(1, Number(opts.minWords) || 2);
  const maxWords = Math.max(minWords, Number(opts.maxWords) || 4);
  const maxMs = Math.max(400, Number(opts.maxMs) || 1500);
  const gapMs = Math.max(0, Number(opts.gapMs) || 600);
  const list = (tokens || []).filter((t) => t && String(t.text || '').trim());
  const pages = [];
  let i = 0;
  while (i < list.length) {
    const page = [list[i]];
    const startMs = Number(list[i].startMs) || 0;
    i += 1;
    while (i < list.length && page.length < maxWords) {
      const prev = page[page.length - 1];
      const next = list[i];
      const nextStart = Number(next.startMs) || 0;
      const elapsed = nextStart - startMs;
      const gap = nextStart - (Number(prev.endMs) || nextStart);
      if (page.length >= minWords && (elapsed > maxMs || gap > gapMs)) break;
      if (elapsed > maxMs * 1.6) break;
      page.push(next);
      i += 1;
    }
    const last = page[page.length - 1];
    const endMs = Math.max(Number(last.endMs) || startMs + 300, startMs + 300);
    pages.push({
      startMs,
      durationMs: endMs - startMs,
      text: page.map((t) => t.text).join(''),
      tokens: page,
    });
  }
  return pages;
}

export function dimensionsFor(format) {
  return ANIMATION_FORMAT_SIZES[String(format)] || ANIMATION_FORMAT_SIZES['9:16'];
}

// Conservative estimate for the Hobby 4-vCPU sandbox. The 3D beta is much
// slower and only allowed when a 60s render estimates under 15 minutes.
export function estimateAnimationRenderSeconds(plan, {style = plan?.style || 'stickman', format = plan?.format || '9:16', durations = null} = {}) {
  const durs = durations || sceneDurations(plan);
  const seconds = durs.reduce((n, d) => n + d, 0);
  const scenes = durs.length;
  const [w, h] = dimensionsFor(format);
  const pixels = Math.max(0.25, (w * h) / (1080 * 1920));
  const is3d = style === '3d';
  const perSecond = is3d ? 6.5 : 1.15;
  const perScene = is3d ? 6 : 1.8;
  return Math.round((seconds * perSecond * pixels + scenes * perScene + 18) * 1.15);
}

export function animationStyleLimit(style) {
  return style === '3d' ? ANIMATION_3D_MAX_SECONDS : ANIMATION_MAX_SECONDS;
}

export function estimate3dAllowed(renderSeconds) {
  return Number(renderSeconds) > 0 && Number(renderSeconds) <= 15 * 60;
}
