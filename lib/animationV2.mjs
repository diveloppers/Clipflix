// Visual pack v2 helpers: deterministic, seek-safe layout math shared by the
// Remotion components, the schema validator and the Node tests.
//
// Rules: no Math.random, no Date.now, no DOM. The same seed always produces the
// exact same drawing, so a frame can be rendered in any order.

import {seedFrom} from '../remotion/animation/vocab.mjs';

// Small deterministic 32-bit PRNG (mulberry32). Returns a function producing
// numbers in [0, 1). Seeded from a stable string, never from the clock.
export function seededRandom(seed) {
  let a = (typeof seed === 'number' ? seed : seedFrom(seed)) >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

// A wobbly offset for hand-drawn strokes. Deterministic from a string seed and
// an index, so every stroke wobbles the same way on every frame.
export function wobble(seed, index, amount = 1) {
  const rnd = seededRandom(`${seed}:${index}`);
  return (rnd() * 2 - 1) * amount;
}

// Evenly spaced crowd layout with seeded variation. Count is clamped to 3..30.
// Returns plain numbers only: x (0..1), scale, tone (0..1), phase (0..1),
// height and a pose id. The crowd component maps these to simple figures.
export function crowdLayout({count = 8, seed = 'crowd', mood = 'stand'} = {}) {
  const n = Math.max(3, Math.min(30, Math.round(Number(count) || 8)));
  const rnd = seededRandom(`crowd:${seed}:${mood}`);
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = i % 2; // two staggered rows for depth
    const spread = n > 1 ? i / (n - 1) : 0.5;
    out.push({
      x: Math.round((0.06 + spread * 0.88 + (rnd() - 0.5) * 0.03) * 1000) / 1000,
      y: Math.round((0.9 + row * 0.035) * 1000) / 1000,
      scale: Math.round((0.72 + rnd() * 0.26 - row * 0.08) * 1000) / 1000,
      tone: Math.round(rnd() * 1000) / 1000,
      phase: Math.round(rnd() * 1000) / 1000,
      height: Math.round((0.82 + rnd() * 0.3) * 1000) / 1000,
      outfit: Math.floor(rnd() * 6),
      pose: mood === 'walk' ? 'walk' : (mood === 'cheer' ? 'celebrate' : (mood === 'react' ? 'surprised' : 'idle')),
    });
  }
  return out;
}

// A sticker's life inside a scene: bouncy entry, wiggle window, exit.
export function stickerTimeline({at = 0.5, duration = 2, sceneDuration = 6} = {}) {
  const start = Math.max(0, Math.min(sceneDuration, Number(at) || 0));
  const end = Math.max(start + 0.2, Math.min(sceneDuration, start + (Number(duration) || 2)));
  return {
    start,
    end,
    entry: 0.45,
    exit: 0.3,
    wiggleStart: start + 0.45,
    wiggleEnd: Math.max(start + 0.5, end - 0.3),
  };
}

// Timeline marker positions for the overview timeline element. Events are
// normalized into 0.08..0.92 so labels never clip the frame. Deterministic.
export function timelineLayout(events = []) {
  const list = (Array.isArray(events) ? events : []).slice(0, 8);
  if (!list.length) return [];
  const times = list.map((e, i) => {
    const n = Number(e?.at);
    return Number.isFinite(n) ? n : i;
  });
  const min = Math.min(...times);
  const max = Math.max(...times);
  const span = max - min || 1;
  return list.map((e, i) => ({
    label: String(e?.label || ''),
    at: times[i],
    x: Math.round((0.08 + ((times[i] - min) / span) * 0.84) * 1000) / 1000,
  }));
}

// Music loop length per mood (seconds). The Python synthesizer writes loops of
// exactly these lengths so a loop is seamless and testable.
export const MUSIC_LOOP_SECONDS = {calm: 8, tense: 8, epic: 8, sad: 8, curious: 8, upbeat: 8};

export function musicLoopSeconds(mood) {
  return MUSIC_LOOP_SECONDS[String(mood)] || MUSIC_LOOP_SECONDS.calm;
}
