'use client';

// Dev-only contact sheet for the Animation Studio rig, props and backgrounds.
// Open /dev/gallery while running `npm run dev` to check everything by eye.
import {Player} from '@remotion/player';
import {AnimationGallery} from '../../../remotion/animation/Gallery';

export default function GalleryPage() {
  if (process.env.NODE_ENV === 'production') {
    return <main style={{padding: 24}}><h1>Not found</h1><p>This page is only available in development.</p></main>;
  }
  return (
    <main style={{padding: 16}}>
      <h1 style={{fontSize: 20, marginBottom: 12}}>Animation gallery (dev only)</h1>
      <p style={{opacity: 0.7, marginBottom: 16}}>Every pose, emotion, character, prop and background on one page. Use this to spot broken limbs, floating feet or missing props.</p>
      <div style={{border: '1px solid #2a2a36', borderRadius: 12, overflow: 'hidden', maxWidth: 1200}}>
        <Player
          component={AnimationGallery}
          inputProps={{only: 'all'}}
          durationInFrames={1}
          compositionWidth={1920}
          compositionHeight={1080}
          fps={30}
          style={{width: '100%', aspectRatio: '16 / 9'}}
          controls={false}
          loop
          autoPlay
        />
      </div>
    </main>
  );
}
