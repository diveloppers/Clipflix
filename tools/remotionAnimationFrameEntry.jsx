// Browser entry used only by tools/test_animation_render_e2e.mjs.
// Renders one frame of the real AnimationVideo composition through the
// Remotion Player so Animation Studio can be verified end to end on platforms
// where Remotion's native renderer is unavailable.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';
import {AnimationVideo} from '../remotion/compositions/AnimationVideo';

const params = new URLSearchParams(window.location.search);
const frame = Math.max(0, Number(params.get('frame') || 0));
const props = JSON.parse(decodeURIComponent(params.get('props') || '{}'));
const width = Number(params.get('w') || 1080);
const height = Number(params.get('h') || 1920);
const scale = params.get('full') === '1' ? 1 : Math.min(360 / width, 640 / height);

function App() {
  return (
    <div style={{width: Math.round(width * scale), height: Math.round(height * scale), overflow: 'hidden', background: '#000'}}>
      <Player
        component={AnimationVideo}
        inputProps={props}
        durationInFrames={Number(props.durationInFrames) || 300}
        compositionWidth={width}
        compositionHeight={height}
        fps={30}
        autoPlay={false}
        loop={false}
        initialFrame={frame}
        style={{width: Math.round(width * scale), height: Math.round(height * scale)}}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
