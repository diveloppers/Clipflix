// Browser entry used only by tools/test_clip_render_remotion.mjs.
// Renders one frame of the real ClipAnimated composition through the Remotion
// Player so the animated engine can be verified on platforms where Remotion's
// native renderer compositor binary is unavailable.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';
import {ClipAnimated} from '../remotion/compositions/ClipAnimated';

const params = new URLSearchParams(window.location.search);
const frame = Math.max(0, Number(params.get('frame') || 0));
const props = JSON.parse(decodeURIComponent(params.get('props') || '{}'));
const width = Number(params.get('w') || 1080);
const height = Number(params.get('h') || 1920);
const scale = Math.min(540 / width, 960 / height);

function App() {
  return (
    <div style={{width: Math.round(width * scale), height: Math.round(height * scale), overflow: 'hidden', background: '#000'}}>
      <Player
        component={ClipAnimated}
        inputProps={props}
        durationInFrames={props.durationInFrames || 90}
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
