// Turns a saved Animation Studio project into the render spec used by the
// detached Remotion sandbox script. Pure JSON: no code from the AI ever runs.

import {estimateAnimationRenderSeconds, dimensionsFor, sceneDurations} from './animationPlan.mjs';
import {populatePlan} from './animationSchema.mjs';

function wordTimings(scene) {
  const raw = Array.isArray(scene?.word_timings) ? scene.word_timings : [];
  return raw.map((w) => ({
    word: String(w?.word || w?.text || ''),
    start: Math.max(0, Number(w?.start) || 0),
    end: Math.max(0, Number(w?.end) || 0),
  })).filter((w) => w.word);
}

export function buildAnimationRenderSpec(project) {
  const options = project?.options && typeof project.options === 'object' ? project.options : {};
  const animation = options.animation && typeof options.animation === 'object' ? options.animation : {};
  const storyboard = project?.storyboard && typeof project.storyboard === 'object' ? project.storyboard : {};
  const scenes = Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
  const format = String(animation.format || storyboard?.meta?.format || '9:16');
  const plan = populatePlan({
    // saved charts are already validated; keep them for rendering
    version: 1,
    title: storyboard.title || project?.title || 'Animation',
    style: animation.style || storyboard?.meta?.style || 'stickman',
    format,
    targetSeconds: Number(animation.lengthSec) || Number(storyboard?.meta?.targetSeconds) || 60,
    language: String(animation.language || storyboard?.meta?.language || options.language || 'en'),
    style_guide: storyboard.style_guide || {},
    scenes,
  }, {preserveCharts: true});
  const narrationByScene = {};
  const wordTimingsByScene = {};
  const audioDurations = {};
  const sfxByScene = {};
  for (const scene of plan.scenes) {
    const id = scene.id;
    const source = String(scene.mix_path || scene.audio_path || '');
    if (source) narrationByScene[id] = source;
    const timings = wordTimings(scene);
    if (timings.length) wordTimingsByScene[id] = timings;
    const dur = Number(scene.duration_actual || scene.audioDuration || 0);
    if (dur > 0) audioDurations[id] = dur;
    if (scene.sfx_assets && typeof scene.sfx_assets === 'object') sfxByScene[id] = scene.sfx_assets;
  }
  const captions = animation.captions && typeof animation.captions === 'object' ? animation.captions : {};
  const props = {
    plan,
    narrationByScene,
    wordTimingsByScene,
    audioDurations,
    sfxByScene,
    theme: String(animation.theme || 'light'),
    accents: Array.isArray(animation.accents) ? animation.accents.slice(0, 3) : [],
    captionStyle: String(captions.style || 'pop'),
    captionSize: String(captions.size || 'large'),
    captionPosition: String(captions.position || 'lower'),
    showCaptions: captions.enabled !== false,
    font: String(captions.font || 'poppins'),
    crossfadeSeconds: 0,
  };
  const durations = sceneDurations(plan, audioDurations);
  const estimateSeconds = estimateAnimationRenderSeconds(plan, {style: plan.style, format, durations});
  const [width, height] = dimensionsFor(format);
  return {format, width, height, props, estimateSeconds};
}

export function animationRenderOptions(project) {
  const spec = buildAnimationRenderSpec(project);
  return {
    kind: 'animation',
    specs: [spec],
    estimateSeconds: spec.estimateSeconds,
  };
}
