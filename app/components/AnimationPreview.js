'use client';

import {useMemo} from 'react';
import {Player} from '@remotion/player';
import {AnimationVideo} from '../../remotion/compositions/AnimationVideo';
import {dimensionsFor, sceneDurations, wordsOf, WORDS_PER_SECOND} from '../../lib/animationPlan.mjs';

// Scene-by-scene browser preview. Costs nothing: no LLM, no render, no upload.
export default function AnimationPreview({
  plan, scene, narrationUrl = '', wordTimings = [], theme = 'light', accents = [],
  captionStyle = 'pop', captionSize = 'large', captionPosition = 'lower', showCaptions = true,
}) {
  const format = plan?.format || '9:16';
  const [width, height] = dimensionsFor(format);
  // Half-resolution preview and memoized storyboard objects: editing a scene
  // does not rebuild props for every other scene.
  const previewW = Math.max(180, Math.round(width / 2));
  const previewH = Math.max(180, Math.round((previewW * height) / width));
  const oneScene = useMemo(() => (scene ? {
    ...plan,
    scenes: [{...scene, id: scene.id || 'preview'}],
  } : plan), [plan, scene]);
  const duration = scene
    ? Math.max(2, Number(scene.duration_actual) || (wordsOf(scene.narration).length / WORDS_PER_SECOND))
    : Math.max(2, sceneDurations(plan).reduce((n, d) => n + d, 0));
  const durationInFrames = Math.max(30, Math.round(duration * 30));
  const inputProps = useMemo(() => ({
    plan: oneScene,
    narrationByScene: narrationUrl ? {[scene?.id || 'preview']: narrationUrl} : {},
    wordTimingsByScene: wordTimings?.length ? {[scene?.id || 'preview']: wordTimings} : {},
    audioDurations: scene?.duration_actual ? {[scene?.id || 'preview']: Number(scene.duration_actual)} : {},
    sfxByScene: {},
    theme, accents,
    captionStyle, captionSize, captionPosition, showCaptions,
    font: 'poppins',
  }), [oneScene, narrationUrl, wordTimings, scene, theme, accents, captionStyle, captionSize, captionPosition, showCaptions]);
  return (
    <div style={{width: '100%', maxWidth: format === '16:9' ? 520 : 320, margin: '0 auto'}}>
      <div style={{borderRadius: 14, overflow: 'hidden', border: '1px solid #2a2a36', background: '#050507', width: '100%', aspectRatio: `${width} / ${height}`}}>
        <Player
          component={AnimationVideo}
          inputProps={inputProps}
          durationInFrames={durationInFrames}
          compositionWidth={previewW}
          compositionHeight={previewH}
          fps={30}
          style={{width: '100%', height: '100%'}}
          controls
          loop
          autoPlay={false}
        />
      </div>
      <div className='tiny' style={{textAlign: 'center', marginTop: 6}}>Live preview · {format} · {duration.toFixed(1)}s · free</div>
    </div>
  );
}
