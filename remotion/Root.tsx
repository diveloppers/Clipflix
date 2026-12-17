import React from 'react';
import {Composition} from 'remotion';
import {ClipAnimated} from './compositions/ClipAnimated';
import {StoryAnimated} from './compositions/StoryAnimated';
import {clipDefaultProps, FORMAT_SIZES, storyDefaultProps, type ClipProps, type StoryProps} from './props';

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
  </>
);
