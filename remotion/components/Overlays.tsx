import React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {captionFontFamily} from '../fonts';
import {getTheme, type ClipProps} from '../props';

export const HookTitle: React.FC<{
  text: string;
  theme: ClipProps['theme'];
  font: ClipProps['font'];
  language: ClipProps['language'];
}> = ({text, theme, font, language}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  if (!text) return null;
  const end = Math.min(durationInFrames, 3 * fps);
  if (frame >= end) return null;
  const enter = spring({frame, fps, config: {damping: 14, stiffness: 110}});
  const exit = interpolate(frame, [end - 12, end], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const pal = getTheme(theme);
  const rtl = language.dir === 'rtl';
  return (
    <div
      lang={language.lang || language.code}
      dir={rtl ? 'rtl' : 'ltr'}
      style={{
        position: 'absolute', left: '6%', right: '6%', top: '12%',
        textAlign: rtl ? 'right' : 'center',
        direction: rtl ? 'rtl' : 'ltr',
        opacity: enter * exit,
        transform: `translateY(${(1 - enter) * 40}px) scale(${0.9 + enter * 0.1})`,
        fontFamily: captionFontFamily(font, rtl),
        fontSize: 66,
        fontWeight: 800,
        lineHeight: 1.05,
        color: pal.accent,
        WebkitTextStroke: '2px #000',
        textShadow: `0 6px 22px ${pal.highlight}, 0 3px 10px #000`,
        whiteSpace: 'pre-wrap',
        unicodeBidi: 'plaintext',
      }}
    >
      {text}
    </div>
  );
};

export const LowerThird: React.FC<{name: string; theme: ClipProps['theme']; font: ClipProps['font']}> = ({name, theme, font}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  if (!name) return null;
  const enter = spring({frame: Math.max(0, frame - 10), fps, config: {damping: 18}});
  const pal = getTheme(theme);
  return (
    <div
      style={{
        position: 'absolute', left: '5%', bottom: '9%',
        opacity: enter,
        transform: `translateX(${(1 - enter) * -30}px)`,
        background: 'rgba(0,0,0,.55)',
        borderLeft: `4px solid ${pal.accent}`,
        padding: '8px 14px',
        borderRadius: 6,
        fontFamily: captionFontFamily(font, false),
        color: pal.text,
        fontSize: 30,
        fontWeight: 700,
        maxWidth: '70%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      {name}
    </div>
  );
};

export const CreditLine: React.FC<{text: string; theme: ClipProps['theme']}> = ({text, theme}) => {
  if (!text) return null;
  const pal = getTheme(theme);
  return (
    <div
      style={{
        position: 'absolute', right: '5%', top: '4%',
        color: pal.text, opacity: 0.75, fontSize: 22,
        fontFamily: 'sans-serif', textShadow: '0 2px 6px #000',
        maxWidth: '60%', textAlign: 'right',
      }}
    >
      {text}
    </div>
  );
};

export const ProgressBar: React.FC<{theme: ClipProps['theme']; visible: boolean}> = ({theme, visible}) => {
  const frame = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  if (!visible) return null;
  const pal = getTheme(theme);
  return (
    <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: 6, background: 'rgba(255,255,255,.18)'}}>
      <div style={{width: `${(frame / Math.max(1, durationInFrames - 1)) * 100}%`, height: '100%', background: pal.accent}} />
    </div>
  );
};
