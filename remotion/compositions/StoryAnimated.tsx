import React, {useMemo} from 'react';
import {AbsoluteFill, Audio, Img, interpolate, Sequence, useCurrentFrame, useVideoConfig} from 'remotion';
import {CaptionLayer} from '../components/CaptionLayer';
import {CreditLine, ProgressBar} from '../components/Overlays';
import {Presenter} from '../components/Presenter';
import {captionFontFamily, FontLoader} from '../fonts';
import {CAPTION_SIZE_PX, getTheme, type KenBurns, type StoryProps} from '../props';
import {volumeAtTime} from '../../lib/presenter.mjs';

const kenBurnsStyle = (kind: KenBurns, p: number): React.CSSProperties => {
  if (kind === 'zoom-out') return {transform: `scale(${1.16 - p * 0.12})`};
  if (kind === 'pan-left') return {transform: `scale(1.1) translateX(${(0.5 - p) * 8}%)`};
  if (kind === 'pan-right') return {transform: `scale(1.1) translateX(${(p - 0.5) * 8}%)`};
  return {transform: `scale(${1.04 + p * 0.12})`};
};

const Scene: React.FC<{
  src: string;
  narrationUrl: string;
  durationInFrames: number;
  caption: string;
  kenBurns: KenBurns;
  crossfade: number;
  first: boolean;
  last: boolean;
  theme: StoryProps['theme'];
  startFrame: number;
  duckWindows?: Array<{start: number; end: number}>;
  duckVolume?: number;
  muteDuringSpeech?: boolean;
}> = ({src, narrationUrl, durationInFrames, caption, kenBurns, crossfade, first, last, theme, startFrame, duckWindows = [], duckVolume = 0.15, muteDuringSpeech = false}) => {
  const frame = useCurrentFrame();
  const pal = getTheme(theme);
  const progress = interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const fadeIn = first ? 1 : interpolate(frame, [0, crossfade], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const fadeOut = last ? 1 : interpolate(frame, [durationInFrames - crossfade, durationInFrames], [1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const opacity = Math.min(fadeIn, fadeOut);
  return (
    <AbsoluteFill style={{opacity, background: pal.bg}}>
      <Img src={src} style={{width: '100%', height: '100%', objectFit: 'cover', ...kenBurnsStyle(kenBurns, progress)}} />
      {narrationUrl ? (
        <Audio
          src={narrationUrl}
          volume={duckWindows.length
            ? (f: number) => volumeAtTime(duckWindows, (startFrame + f) / 30, {duckVolume, muteDuringSpeech})
            : 1}
        />
      ) : null}
      {caption ? (
        <div
          style={{
            position: 'absolute', left: '6%', right: '6%', bottom: '10%',
            textAlign: 'center', color: pal.text,
            fontFamily: 'sans-serif', fontSize: CAPTION_SIZE_PX.large * 0.7,
            fontWeight: 700, WebkitTextStroke: '2px #000', textShadow: '0 3px 12px #000',
          }}
        >
          {caption}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const StoryAnimated: React.FC<StoryProps> = (props) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const pal = getTheme(props.theme);
  const rtl = props.language.dir === 'rtl';
  const crossfade = Math.min(props.crossfadeFrames, 30);
  const starts = useMemo(() => {
    const out: number[] = [];
    let cursor = 0;
    props.scenes.forEach((scene, i) => {
      out.push(cursor);
      cursor += Math.max(1, scene.durationInFrames) - (i < props.scenes.length - 1 ? crossfade : 0);
    });
    return out;
  }, [props.scenes, crossfade]);

  const introOpacity = interpolate(frame, [0, fps * 0.35, fps * 1.2, fps * 1.7], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const outroStart = Math.max(0, props.durationInFrames - fps * 1.6);
  const outroOpacity = interpolate(frame, [outroStart, outroStart + fps * 0.4], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });

  return (
    <FontLoader font={props.font} rtl={rtl}>
    <AbsoluteFill style={{background: pal.bg}}>
      {props.scenes.map((scene, i) => (
        <Sequence key={i} from={starts[i]} durationInFrames={scene.durationInFrames} layout="none">
          <Scene
            src={scene.imageUrl}
            narrationUrl={scene.narrationUrl}
            durationInFrames={scene.durationInFrames}
            caption={props.captions.length ? '' : scene.caption}
            kenBurns={scene.kenBurns}
            crossfade={crossfade}
            first={i === 0}
            last={i === props.scenes.length - 1}
            theme={props.theme}
            startFrame={starts[i]}
            duckWindows={props.presenter?.enabled ? (props.presenter.duck?.windows || []) : []}
            duckVolume={props.presenter?.duck?.volume ?? 0.15}
            muteDuringSpeech={!!props.presenter?.duck?.muteDuringSpeech}
          />
        </Sequence>
      ))}
      {props.captions.length > 0 && (
        <CaptionLayer
          captions={props.captions}
          preset={props.captionPreset}
          captionSize={props.captionSize}
          theme={props.theme}
          font={props.font}
          language={props.language}
          emojis={{}}
          showEmojis={false}
          format={props.format}
          presenter={props.presenter}
        />
      )}
      <Presenter presenter={props.presenter} format={props.format} narrationUrl={props.scenes.find((s) => s.narrationUrl)?.narrationUrl || ''} captions={props.captions} />
      {props.introTitle && (
        <AbsoluteFill
          dir={rtl ? 'rtl' : 'ltr'}
          style={{
            opacity: introOpacity, background: pal.bg, alignItems: 'center', justifyContent: 'center',
            fontFamily: captionFontFamily(props.font, rtl), fontSize: 78, fontWeight: 800,
            color: pal.accent, textAlign: 'center', padding: '8%', whiteSpace: 'pre-wrap',
          }}
        >
          {props.introTitle}
        </AbsoluteFill>
      )}
      {props.outroText && (
        <AbsoluteFill
          style={{
            opacity: outroOpacity, background: pal.bg, alignItems: 'center', justifyContent: 'center',
            fontFamily: captionFontFamily(props.font, rtl), fontSize: 64, fontWeight: 800,
            color: pal.text, textAlign: 'center', padding: '8%', whiteSpace: 'pre-wrap',
          }}
        >
          {props.outroText}
        </AbsoluteFill>
      )}
      <CreditLine text={props.creditLine} theme={props.theme} />
      <ProgressBar theme={props.theme} visible />
    </AbsoluteFill>
    </FontLoader>
  );
};
