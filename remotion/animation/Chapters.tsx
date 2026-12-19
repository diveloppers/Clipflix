import React from 'react';
import {spring} from 'remotion';
import {pickId, CHAPTER_DESIGN_IDS} from './vocab.mjs';

// Chapter title cards (4 designs), an optional thin chapter progress bar, and a
// lower third for names and places. All motion is frame based and seek safe.

export type ChapterData = {number: number; title: string; subtitle: string; design: string; progress: boolean};
export type LowerThirdData = {name: string; place: string};

export const ChapterCard: React.FC<{
  chapter?: ChapterData | null;
  frame?: number;
  fps?: number;
  durationInFrames?: number;
  theme: {ink: string; accent: string; bg: string};
  format?: string;
}> = ({chapter, frame = 0, fps = 30, durationInFrames = 150, theme, format = '9:16'}) => {
  if (!chapter) return null;
  const design = pickId(chapter.design, CHAPTER_DESIGN_IDS, 'bold');
  const pop = spring({frame, fps, config: {damping: 16, stiffness: 120}});
  const slide = (1 - pop) * 40;
  const number = Math.max(1, Math.round(Number(chapter.number) || 1));
  const progress = Math.max(0, Math.min(1, frame / Math.max(1, durationInFrames - 1)));
  const title = String(chapter.title || '').slice(0, 60);
  const subtitle = String(chapter.subtitle || '').slice(0, 80);
  const wide = format === '16:9';

  const bar = chapter.progress ? (
    <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: 5, background: `${theme.ink}22`}}>
      <div style={{height: '100%', width: `${progress * 100}%`, background: theme.accent}} />
    </div>
  ) : null;

  if (design === 'minimal') {
    return (
      <div style={{position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', opacity: Math.min(1, pop), fontFamily: 'sans-serif', color: theme.ink}}>
        <div style={{fontSize: wide ? 26 : 22, letterSpacing: 6, fontWeight: 700, opacity: 0.7}}>CHAPTER {String(number).padStart(2, '0')}</div>
        <div style={{width: 70, height: 2, background: theme.accent, margin: '14px 0'}} />
        <div style={{fontSize: wide ? 54 : 42, fontWeight: 800, textAlign: 'center', maxWidth: '80%', transform: `translateY(${slide}px)`}}>{title}</div>
        {subtitle ? <div style={{fontSize: 20, marginTop: 10, opacity: 0.65}}>{subtitle}</div> : null}
        {bar}
      </div>
    );
  }
  if (design === 'badge') {
    return (
      <div style={{position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 22, opacity: Math.min(1, pop), fontFamily: 'sans-serif', color: theme.ink, padding: '0 8%'}}>
        <div style={{width: wide ? 150 : 120, height: wide ? 150 : 120, borderRadius: '50%', background: theme.accent, color: theme.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: wide ? 58 : 46, fontWeight: 900, flex: '0 0 auto', transform: `scale(${0.6 + pop * 0.4})`}}>{number}</div>
        <div style={{minWidth: 0}}>
          <div style={{fontSize: wide ? 50 : 38, fontWeight: 900, lineHeight: 1.05}}>{title}</div>
          {subtitle ? <div style={{fontSize: 20, marginTop: 6, opacity: 0.65}}>{subtitle}</div> : null}
        </div>
        {bar}
      </div>
    );
  }
  if (design === 'underline') {
    return (
      <div style={{position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 10%', opacity: Math.min(1, pop), fontFamily: 'sans-serif', color: theme.ink}}>
        <div style={{fontSize: 20, fontWeight: 800, color: theme.accent}}>{String(number).padStart(2, '0')}</div>
        <div style={{fontSize: wide ? 60 : 46, fontWeight: 900, lineHeight: 1.05, transform: `translateY(${slide}px)`}}>{title}</div>
        <svg viewBox="0 0 300 20" width="300" height="20" style={{marginTop: 4, maxWidth: '70%'}} aria-hidden="true">
          <path d="M4 14 Q80 4 150 12 T296 8" fill="none" stroke={theme.accent} strokeWidth={7} strokeLinecap="round" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - progress} />
        </svg>
        {subtitle ? <div style={{fontSize: 20, marginTop: 6, opacity: 0.65}}>{subtitle}</div> : null}
        {bar}
      </div>
    );
  }
  // bold
  return (
    <div style={{position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', padding: '0 7%', boxSizing: 'border-box', opacity: Math.min(1, pop), fontFamily: 'sans-serif'}}>
      <div style={{background: theme.accent, color: theme.bg, padding: wide ? '26px 44px' : '22px 30px', maxWidth: '78%', transform: `translateX(${-slide}px) rotate(-1deg)`, boxShadow: '0 12px 30px rgba(0,0,0,.25)'}}>
        <div style={{fontSize: 18, fontWeight: 800, letterSpacing: 3, opacity: 0.8}}>CHAPTER {number}</div>
        <div style={{fontSize: wide ? 58 : 44, fontWeight: 900, lineHeight: 1.05, marginTop: 4}}>{title}</div>
        {subtitle ? <div style={{fontSize: 19, marginTop: 8, opacity: 0.85}}>{subtitle}</div> : null}
      </div>
      {bar}
    </div>
  );
};

export const LowerThird: React.FC<{
  lowerThird?: LowerThirdData | null;
  frame?: number;
  fps?: number;
  theme: {ink: string; accent: string; bg: string};
  format?: string;
}> = ({lowerThird, frame = 0, fps = 30, theme, format = '9:16'}) => {
  if (!lowerThird) return null;
  const pop = spring({frame, fps, config: {damping: 18, stiffness: 130}});
  const wide = format === '16:9';
  return (
    <div style={{position: 'absolute', left: wide ? '6%' : '7%', bottom: wide ? '10%' : '13%', transform: `translateX(${(1 - pop) * -60}px)`, opacity: Math.min(1, pop * 1.5), fontFamily: 'sans-serif', pointerEvents: 'none'}} aria-hidden="true">
      <div style={{background: 'rgba(0,0,0,.7)', color: '#fff', padding: wide ? '12px 22px' : '10px 18px', borderLeft: `6px solid ${theme.accent}`, borderRadius: 4, minWidth: 170}}>
        <div style={{fontSize: wide ? 26 : 22, fontWeight: 800, lineHeight: 1.1}}>{String(lowerThird.name || '').slice(0, 60)}</div>
        {lowerThird.place ? <div style={{fontSize: wide ? 16 : 14, opacity: 0.75, marginTop: 2}}>{String(lowerThird.place).slice(0, 60)}</div> : null}
      </div>
    </div>
  );
};
