import React from 'react';
import {Composition} from 'remotion';

const Placeholder: React.FC = () => <div style={{color: 'white'}}>ClipFlix Remotion</div>;

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="ClipAnimated" component={Placeholder} durationInFrames={30} fps={30} width={1080} height={1920} defaultProps={{}} />
    <Composition id="StoryAnimated" component={Placeholder} durationInFrames={30} fps={30} width={1080} height={1920} defaultProps={{}} />
  </>
);
