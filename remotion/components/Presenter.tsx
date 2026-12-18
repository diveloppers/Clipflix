import React from 'react';
import {Audio, Img, useCurrentFrame, useVideoConfig} from 'remotion';
import {useAudioData, visualizeAudio} from '@remotion/media-utils';
import {
  PRESENTER_COLORS,
  alignmentFromCaptionTokens,
  blinkAmount,
  demoAlignment,
  idleMotion,
  mouthShapeAt,
  mouthShapeFromLoudness,
  presenterRect,
} from '../../lib/presenter.mjs';
import {safeAreas} from '../layout';
import type {CaptionToken, Format, MouthShape, PresenterConfig} from '../props';
import {CHARACTER_COMPONENTS, type PresenterColors, type PresenterMotion} from './presenters/Characters';

const seedFor = (value: string) => Array.from(String(value || 'presenter')).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7);

const PresenterBody: React.FC<{
  presenter: PresenterConfig;
  mouth: MouthShape;
  level: number;
  frame: number;
  fps: number;
  width: number;
  height: number;
  format: Format;
}> = ({presenter, mouth, level, frame, fps, width, height, format}) => {
  const character = presenter.character || 'mascot';
  const seed = seedFor(character);
  const motion: PresenterMotion = idleMotion(frame, fps, seed);
  const blink = blinkAmount(frame, seed, fps);
  const base = PRESENTER_COLORS[character] || PRESENTER_COLORS.mascot;
  const colors: PresenterColors = {
    primary: presenter.colors?.primary || base.primary,
    secondary: presenter.colors?.secondary || base.secondary,
    accent: presenter.colors?.accent || base.accent,
    ink: presenter.colors?.ink || base.ink,
  };
  const rect = presenterRect({canvasW: width, canvasH: height, position: presenter.position, size: presenter.size, safeAreas: safeAreas(format, width, height)});
  const talking = mouth === 'wide' || mouth === 'round' || mouth === 'small';

  if (character === 'custom') {
    const custom = presenter.custom || {imageUrl: '', mouthClosedUrl: '', mouthOpenUrl: '', hasRights: false, name: ''};
    const src = talking && custom.mouthOpenUrl ? custom.mouthOpenUrl : (custom.mouthClosedUrl || custom.imageUrl);
    const bob = motion.bob * 2 + level * 6;
    const scale = 1 + motion.breath * 0.015 + level * 0.045;
    const tilt = motion.tilt * 1.5 + motion.gesture * 2 + level * 3;
    return (
      <div
        style={{
          position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h,
          transform: `translateY(${bob}px) scale(${scale}) rotate(${tilt}deg)`,
          transformOrigin: '50% 90%',
          filter: 'drop-shadow(0 8px 14px rgba(0,0,0,.35))',
        }}
      >
        {src ? <Img src={src} style={{width: '100%', height: '100%', objectFit: 'contain'}} /> : null}
        {!src ? (
          <div style={{width: '100%', height: '100%', borderRadius: '50%', background: colors.primary, display: 'flex', alignItems: 'center', justifyContent: 'center', color: colors.ink, fontWeight: 800}}>
            ?
          </div>
        ) : null}
      </div>
    );
  }

  const Character = CHARACTER_COMPONENTS[character as keyof typeof CHARACTER_COMPONENTS] || CHARACTER_COMPONENTS.mascot;
  return (
    <div
      style={{
        position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h,
        transform: `translateY(${motion.bob * 1.4}px) scale(${motion.scaleX} ${motion.scaleY})`,
        transformOrigin: '50% 88%',
        filter: 'drop-shadow(0 8px 14px rgba(0,0,0,.35))',
      }}
    >
      <Character mouth={mouth} blink={blink} motion={motion} colors={colors} />
    </div>
  );
};

// Only mounted when there is a voice URL, so useAudioData is never called with
// an empty source. Drives the mouth from loudness when no alignment exists.
const LoudnessMouth: React.FC<{src: string; children: (mouth: MouthShape, level: number) => React.ReactNode}> = ({src, children}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const audioData = useAudioData(src);
  let level = 0;
  if (audioData) {
    const samples = visualizeAudio({audioData, frame, fps, numberOfSamples: 1, smoothing: true});
    level = Math.max(0, Math.min(1, Number(samples[0]) || 0));
  }
  return <>{children(mouthShapeFromLoudness(level), level)}</>;
};

export const Presenter: React.FC<{presenter?: PresenterConfig | null; demo?: boolean; format?: Format; narrationUrl?: string; captions?: CaptionToken[]}> = ({presenter, demo = false, format = '9:16', narrationUrl = '', captions = []}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  if (!presenter || !presenter.enabled) return null;
  const audioUrl = String(presenter.voice?.audioUrl || '');
  const alignment = presenter.voice?.alignment
    || (demo ? demoAlignment(presenter.script || 'Hi! I explain this clip in a few words.') : null)
    || (presenter.mode === 'narrator' ? alignmentFromCaptionTokens(captions) : null);
  const audio = audioUrl ? <Audio src={audioUrl} /> : null;

  if (alignment) {
    const mouth = mouthShapeAt(alignment, frame / fps, {fps, smoothFrames: 3});
    return <>{audio}<PresenterBody presenter={presenter} mouth={mouth} level={mouth === 'closed' ? 0 : 0.5} frame={frame} fps={fps} width={width} height={height} format={format} /></>;
  }
  if (audioUrl) {
    return (
      <>
        {audio}
        <LoudnessMouth src={audioUrl}>
          {(mouth, level) => <PresenterBody presenter={presenter} mouth={mouth} level={level} frame={frame} fps={fps} width={width} height={height} format={format} />}
        </LoudnessMouth>
      </>
    );
  }
  if (narrationUrl) {
    return (
      <LoudnessMouth src={narrationUrl}>
        {(mouth, level) => <PresenterBody presenter={presenter} mouth={mouth} level={level} frame={frame} fps={fps} width={width} height={height} format={format} />}
      </LoudnessMouth>
    );
  }
  return <PresenterBody presenter={presenter} mouth='smile' level={0} frame={frame} fps={fps} width={width} height={height} format={format} />;
};
