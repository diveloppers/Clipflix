// Long-form pacing for Animation Studio storyboards.
//
// A scene longer than 6 seconds needs a new visual beat (a camera move, a
// sticker, a text change or a new prop) at least every 6 seconds, otherwise
// long storytelling and documentary scenes feel static. The first scene is
// the hook and must run 8 to 15 seconds.
//
// Pure and deterministic: no clock, no random. The validator inserts safe
// default beats when the AI forgets one, and pads a short hook with
// `holdSeconds` instead of rewriting the narration.

import {WORDS_PER_SECOND, wordsOf} from './animationPlan.mjs';
import {SAFE_BEATS} from '../remotion/animation/vocab.mjs';

export const BEAT_INTERVAL_SECONDS = 6;
export const HOOK_MIN_SECONDS = 8;
export const HOOK_MAX_SECONDS = 15;

// Spoken length estimate for one scene, without its hold.
export function spokenSeconds(scene) {
  const words = wordsOf(scene?.narration).length;
  return Math.max(2, Math.round((words / WORDS_PER_SECOND) * 100) / 100);
}

// Final scene length: spoken estimate (or real audio) plus the hold.
export function pacedSceneSeconds(scene, realSeconds) {
  const hold = Math.max(0, Math.min(20, Number(scene?.holdSeconds) || 0));
  if (Number.isFinite(Number(realSeconds)) && Number(realSeconds) > 0.2) return Math.round((Number(realSeconds) + hold) * 100) / 100;
  return Math.round((spokenSeconds(scene) + hold) * 100) / 100;
}

const safeBeatAt = (index) => SAFE_BEATS[index % SAFE_BEATS.length];

// Enforce the hook length and the 6 second beat rule. Returns new scenes plus
// a list of human readable repairs. Never throws.
export function ensurePacing(scenes, {durations = null} = {}) {
  const repaired = [];
  const list = Array.isArray(scenes) ? scenes : [];
  const out = list.map((scene, i) => {
    const s = scene && typeof scene === 'object' ? scene : {};
    const hold0 = Math.max(0, Math.min(20, Number(s.holdSeconds) || 0));
    const real = Array.isArray(durations) ? durations[i] : null;
    const spoken = Number.isFinite(Number(real)) && Number(real) > 0.2
      ? Math.max(0.5, Number(real) - hold0)
      : spokenSeconds(s);
    let hold = hold0;
    if (i === 0) {
      if (spoken + hold < HOOK_MIN_SECONDS) {
        hold = Math.max(0, Math.round((HOOK_MIN_SECONDS - spoken) * 10) / 10);
        repaired.push(`hook: first scene padded to ${HOOK_MIN_SECONDS}s with a ${hold}s hold`);
      } else if (spoken > HOOK_MAX_SECONDS) {
        repaired.push(`hook: first scene is longer than ${HOOK_MAX_SECONDS}s (${spoken.toFixed(1)}s)`);
      }
    }
    const finalSeconds = spoken + hold;
    const beats = (Array.isArray(s.beats) ? s.beats : [])
      .filter((b) => b && Number.isFinite(Number(b.at)))
      .map((b) => ({at: Math.max(0, Number(b.at)), kind: String(b.kind || 'camera'), value: String(b.value || '')}))
      .slice(0, 8);
    for (let t = BEAT_INTERVAL_SECONDS; t < finalSeconds - 0.25; t += BEAT_INTERVAL_SECONDS) {
      if (beats.some((b) => Math.abs(b.at - t) < 1.2)) continue;
      const safe = safeBeatAt(i + beats.length);
      beats.push({at: Math.round(t * 10) / 10, kind: safe.kind, value: safe.value});
      repaired.push(`scene ${i + 1}: inserted ${safe.kind} beat at ${t}s`);
    }
    beats.sort((a, b) => a.at - b.at);
    return {...s, holdSeconds: hold, beats: beats.slice(0, 8)};
  });
  return {scenes: out, repaired};
}

// True when a scene already satisfies the beat rule (used by tests and by the
// prompt validator to explain what is missing).
export function sceneHasBeatsEverySixSeconds(scene, realSeconds) {
  const dur = pacedSceneSeconds(scene, realSeconds);
  const beats = Array.isArray(scene?.beats) ? scene.beats : [];
  for (let t = BEAT_INTERVAL_SECONDS; t < dur - 0.25; t += BEAT_INTERVAL_SECONDS) {
    if (!beats.some((b) => Math.abs(Number(b.at) - t) < 1.2)) return false;
  }
  return true;
}
