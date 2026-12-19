import React from 'react';
import {Composition} from 'remotion';
import {ClipAnimated} from './compositions/ClipAnimated';
import {StoryAnimated} from './compositions/StoryAnimated';
import {AnimationVideo, type AnimationVideoProps} from './compositions/AnimationVideo';
import {AnimationGallery} from './animation/Gallery';
import {clipDefaultProps, FORMAT_SIZES, storyDefaultProps, type ClipProps, type StoryProps} from './props';
import {dimensionsFor, sceneDurations, totalFrames} from '../lib/animationPlan.mjs';

const animationDefaultProps: AnimationVideoProps = {
  plan: {
    title: 'Animation Studio sample',
    style: 'stickman',
    format: '9:16',
    targetSeconds: 30,
    language: 'en',
    scenes: [
      {
        id: 's1',
        narration: 'Every great idea starts with a question.',
        background: 'whiteboard',
        characters: [{character: 'pip', pose: 'think', emotion: 'thinking', actions: []}],
        props: ['lightbulb'],
        camera: 'zoom_in',
        text: [{text: 'Every great idea', style: 'pop', atWord: 0}],
        chart: null,
        callouts: [],
        transition: 'fade',
        sfx: ['pop'],
        mood: 'curious',
      },
      {
        id: 's2',
        narration: 'Then we test it, step by step.',
        background: 'office',
        characters: [{character: 'juno', pose: 'walk', emotion: 'happy', actions: []}],
        props: ['chart'],
        camera: 'pan_right',
        text: [],
        chart: null,
        callouts: [],
        transition: 'wipe',
        sfx: ['whoosh'],
        mood: 'focused',
      },
    ],
  },
  accents: ['#ff6b6b', '#ffb703', '#48cae4'],
  theme: 'light',
  captionStyle: 'pop',
  captionSize: 'large',
  captionPosition: 'lower',
  showCaptions: true,
  font: 'poppins',
};

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="ClipAnimated"
      component={ClipAnimated}
      fps={30}
      durationInFrames={clipDefaultProps.durationInFrames}
      width={1080}
      height={1920}
      defaultProps={clipDefaultProps}
      calculateMetadata={({props}: {props: ClipProps}) => {
        const [width, height] = FORMAT_SIZES[props.format] || [1080, 1920];
        return {durationInFrames: props.durationInFrames, fps: 30, width, height};
      }}
    />
    <Composition
      id="StoryAnimated"
      component={StoryAnimated}
      fps={30}
      durationInFrames={storyDefaultProps.durationInFrames}
      width={1080}
      height={1920}
      defaultProps={storyDefaultProps}
      calculateMetadata={({props}: {props: StoryProps}) => {
        const [width, height] = FORMAT_SIZES[props.format] || [1080, 1920];
        return {durationInFrames: props.durationInFrames, fps: 30, width, height};
      }}
    />
    <Composition
      id="AnimationVideo"
      component={AnimationVideo}
      fps={30}
      durationInFrames={30 * 30}
      width={1080}
      height={1920}
      defaultProps={animationDefaultProps}
      calculateMetadata={({props}: {props: AnimationVideoProps}) => {
        const durations = sceneDurations(props.plan, props.audioDurations || {});
        const [width, height] = dimensionsFor(props.plan?.format || '9:16');
        return {durationInFrames: totalFrames(durations), fps: 30, width, height};
      }}
    />
    <Composition
      id="AnimationGallery"
      component={AnimationGallery}
      fps={30}
      durationInFrames={1}
      width={1920}
      height={1080}
      defaultProps={{only: 'all'}}
    />
  </>
);
