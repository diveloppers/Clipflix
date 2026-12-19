'use client';

// Dev-only contact sheet for the Animation Studio rig, props and backgrounds.
// Open /dev/gallery while running `npm run dev` to check everything by eye.
import {Player} from '@remotion/player';
import {AnimationGallery} from '../../../remotion/animation/Gallery';
import {AnimationVideo} from '../../../remotion/compositions/AnimationVideo';
import {DEMO_ANIMATION_PLAN} from '../../../lib/animationDemo.mjs';
import {sceneDurations, totalFrames} from '../../../lib/animationPlan.mjs';

const DEMO_FRAMES = totalFrames(sceneDurations(DEMO_ANIMATION_PLAN));

export default function GalleryPage() {
  if (process.env.NODE_ENV === 'production') {
    return <main style={{padding: 24}}><h1>Not found</h1><p>This page is only available in development.</p></main>;
  }
  return (
    <main style={{padding: 16}}>
      <h1 style={{fontSize: 20, marginBottom: 12}}>Animation gallery (dev only)</h1>
      <p style={{opacity: 0.7, marginBottom: 16}}>Every pose, emotion, character, prop, background and visual pack v2 element on one page. Use this to spot broken limbs, floating feet or missing props.</p>
      <div style={{border: '1px solid #2a2a36', borderRadius: 12, overflow: 'hidden', maxWidth: 1200}}>
        <Player
          component={AnimationGallery}
          inputProps={{only: 'all'}}
          durationInFrames={1}
          compositionWidth={1920}
          compositionHeight={3600}
          fps={30}
          style={{width: '100%', aspectRatio: '1920 / 3600'}}
          controls={false}
          loop
          autoPlay
        />
      </div>
      <h2 style={{fontSize: 18, margin: '22px 0 8px'}}>One minute Visual pack v2 demo (free preview)</h2>
      <p style={{opacity: 0.7, marginBottom: 12}}>A full 60 second storyboard that uses every new element. It plays through the real composition, so no render credits are spent.</p>
      <div style={{border: '1px solid #2a2a36', borderRadius: 12, overflow: 'hidden', width: '100%', maxWidth: 360}}>
        <Player
          component={AnimationVideo}
          inputProps={{plan: DEMO_ANIMATION_PLAN, theme: 'light', accents: ['#ff5d5d', '#2f80ed', '#27ae60'], captionStyle: 'pop', captionSize: 'large', captionPosition: 'lower', showCaptions: true, font: 'poppins'}}
          durationInFrames={DEMO_FRAMES}
          compositionWidth={1080}
          compositionHeight={1920}
          fps={30}
          style={{width: '100%', aspectRatio: '9 / 16'}}
          controls={false}
          loop
          autoPlay
        />
      </div>
    </main>
  );
}
