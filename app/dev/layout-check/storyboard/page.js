'use client';

import AnimationStoryboard from '../../../../app/components/AnimationStoryboard';
import {STICKMAN_CHARACTERS} from '../../../../remotion/animation/vocab.mjs';

const character = STICKMAN_CHARACTERS[0]?.id || 'alex';

const PROJECT = {
  id: 'layout-sample',
  title: 'Layout sample animation',
  status: 'storyboard_ready',
  options: {
    outputType: 'animation',
    animation: {
      style: 'stickman',
      format: '9:16',
      theme: 'light',
      accents: ['#ff5d5d'],
      captions: {enabled: true, style: 'pop', size: 'large', position: 'lower'},
    },
  },
  storyboard: {
    version: 1,
    mode: 'animation',
    title: 'How volcanoes work',
    meta: {mode: 'animation', style: 'stickman', format: '9:16', targetSeconds: 30},
    scenes: [
      {
        id: 's1', narration: 'A volcano is an opening in the Earth where hot rock can escape.',
        background: 'outdoor', characters: [{character, pose: 'talk', emotion: 'neutral', actions: []}],
        props: [], camera: 'static', transition: 'fade', sfx: [], mood: 'curious',
      },
      {
        id: 's2', narration: 'Pressure builds underground until magma pushes up and out.',
        background: 'mountain', characters: [{character, pose: 'point', emotion: 'surprised', actions: []}],
        props: [], camera: 'zoom_in', transition: 'fade', sfx: ['rise'], mood: 'dramatic',
      },
      {
        id: 's3', narration: 'After the eruption, the lava cools and becomes new rock.',
        background: 'whiteboard', characters: [{character, pose: 'celebrate', emotion: 'happy', actions: []}],
        props: [], camera: 'static', transition: 'fade', sfx: ['pop'], mood: 'happy',
      },
    ],
  },
};

export default function StoryboardFixturePage() {
  return (
    <div className='wrap'>
      <AnimationStoryboard
        project={PROJECT}
        busy={false}
        onStart={() => {}}
        onReload={async () => {}}
        showToast={() => {}}
      />
    </div>
  );
}
