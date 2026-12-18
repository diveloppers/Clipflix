import React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {captionFontFamily} from '../fonts';
import {getTheme, type ClipProps, type PresenterConfig} from '../props';
import {resolveCaptionLayout, resolveTitleLayout, type OverlayLayoutInput} from '../layout';
import {avoidObstacle, presenterRect} from '../../lib/presenter.mjs';

export const HookTitle: React.FC<{
  text: string;
  theme: ClipProps['theme'];
  font: ClipProps['font'];
  language: ClipProps['language'];
  titleDuration?: ClipProps['titleDuration'];
  titlePosition?: ClipProps['titlePosition'];
  titleStyle?: ClipProps['titleStyle'];
  format?: ClipProps['format'];
  captionPositionY?: number;
  captionAnchor?: ClipProps['captionAnchor'];
  captionLines?: number;
  captionFontSize?: number;
  cropMode?: 'face' | 'blur';
  presenter?: PresenterConfig;
}> = ({text, theme, font, language, titleDuration = 'full', titlePosition = 'top', titleStyle = 'pill', format = '9:16', captionPositionY, captionAnchor = 'video', captionLines = 2, captionFontSize = 62, cropMode = 'blur', presenter}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames, width, height} = useVideoConfig();
  if (!text) return null;

  const totalSec = durationInFrames / Math.max(1, fps);
  const durSec = titleDuration === '3s' ? 3 : titleDuration === '10s' ? 10 : totalSec;
  const end = Math.min(durationInFrames, Math.round(durSec * fps));
  if (frame >= end) return null;

  const enter = spring({frame, fps, config: {damping: 14, stiffness: 110}});
  const exit = interpolate(frame, [Math.max(0, end - 12), end], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const pal = getTheme(theme);
  const rtl = language.dir === 'rtl';

  const layoutInput: OverlayLayoutInput = {
    format,
    canvasW: width,
    canvasH: height,
    captionPositionY,
    captionAnchor,
    titlePosition,
    titleStyle,
    titleEnabled: true,
    captionLines,
    captionFontSize,
    cropMode,
  };
  const title = resolveTitleLayout(layoutInput, text);
  const caption = resolveCaptionLayout(layoutInput);
  // collision: if overlapping, push title or caption (caption layout already computed; we nudge title)
  let titleY = title.y;
  const gap = Math.round(height * 0.02);
  const titleBottom = titleY + title.h;
  const capTop = caption.y;
  const capBottom = caption.y + caption.h;
  const overlaps = !(titleBottom + gap <= capTop || capBottom + gap <= titleY);
  if (overlaps) {
    // prefer moving title up if caption is below middle, else move title down
    if (titlePosition === 'top') {
      // try move title up a bit (already at top safe) then shrink/move caption not our job; nudge title above
      const up = capTop - gap - title.h;
      const down = capBottom + gap;
      const safeTop = height * (format === '9:16' ? 0.10 : 0.07);
      const safeBottom = height - height * (format === '9:16' ? 0.18 : format === '4:5' ? 0.14 : 0.10);
      if (up >= safeTop) titleY = up;
      else if (down + title.h <= safeBottom) titleY = down;
    } else if (titlePosition === 'bottom') {
      const up = capTop - gap - title.h;
      const safeTop = height * (format === '9:16' ? 0.10 : 0.07);
      if (up >= safeTop) titleY = up;
    } else {
      const down = capBottom + gap;
      const safeBottom = height - height * (format === '9:16' ? 0.18 : format === '4:5' ? 0.14 : 0.10);
      if (down + title.h <= safeBottom) titleY = down;
      else {
        const up = capTop - gap - title.h;
        const safeTop = height * (format === '9:16' ? 0.10 : 0.07);
        if (up >= safeTop) titleY = up;
      }
    }
  }

  if (presenter?.enabled) {
    const sa = title.safeAreas;
    const pr = presenterRect({canvasW: width, canvasH: height, position: presenter.position, size: presenter.size, safeAreas: sa});
    const moved = avoidObstacle(
      {x: width * 0.06, y: titleY, w: width * 0.88, h: title.h, right: width * 0.94, bottom: titleY + title.h},
      pr,
      {canvasH: height, safeTop: sa.top, safeBottom: sa.bottom, gap: Math.round(height * 0.015)},
    );
    titleY = moved.y;
  }

  // auto-shrink font to fit 2 lines
  const maxWidth = width * 0.86;
  let fontSize = title.fontSize;
  const approxCharW = fontSize * 0.56;
  const maxCharsPerLine = Math.max(8, Math.floor(maxWidth / approxCharW));
  const lines = wrapLines(text, maxCharsPerLine, 2);
  // shrink if still too wide
  const longest = Math.max(...lines.map((l) => l.length), 1);
  if (longest * approxCharW > maxWidth) {
    fontSize = Math.max(24, Math.floor(maxWidth / (longest * 0.56)));
  }

  const baseText: React.CSSProperties = {
    fontFamily: captionFontFamily(font, rtl),
    fontSize,
    fontWeight: 800,
    lineHeight: 1.08,
    color: titleStyle === 'plain' ? pal.accent : pal.text,
    whiteSpace: 'pre-wrap',
    unicodeBidi: 'plaintext',
    textAlign: rtl ? 'right' : 'center',
    direction: rtl ? 'rtl' : 'ltr',
    maxWidth: '100%',
  };

  const inner = (
    <div style={baseText}>
      {lines.map((line, i) => <div key={i}>{line}</div>)}
    </div>
  );

  const styleWrap: React.CSSProperties = {
    position: 'absolute',
    left: '6%',
    right: '6%',
    top: titleY,
    display: 'flex',
    justifyContent: 'center',
    opacity: enter * exit,
    transform: `translateY(${(1 - enter) * 30}px) scale(${0.96 + enter * 0.04})`,
    pointerEvents: 'none',
  };

  if (titleStyle === 'plain') {
    return (
      <div lang={language.lang || language.code} dir={rtl ? 'rtl' : 'ltr'} style={styleWrap}>
        <div style={{...baseText, WebkitTextStroke: '2px #000', textShadow: `0 6px 22px ${pal.highlight}, 0 3px 10px #000`}}>
          {lines.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      </div>
    );
  }

  if (titleStyle === 'banner') {
    return (
      <div lang={language.lang || language.code} dir={rtl ? 'rtl' : 'ltr'} style={{...styleWrap, left: 0, right: 0}}>
        <div style={{width: '100%', background: 'rgba(0,0,0,0.72)', borderTop: `3px solid ${pal.accent}`, borderBottom: `3px solid ${pal.accent}`, padding: `${Math.round(fontSize * 0.28)}px 8%`, boxSizing: 'border-box'}}>
          {inner}
        </div>
      </div>
    );
  }

  // pill
  return (
    <div lang={language.lang || language.code} dir={rtl ? 'rtl' : 'ltr'} style={styleWrap}>
      <div style={{background: 'rgba(0,0,0,0.62)', border: `2px solid ${pal.accent}`, borderRadius: 999, padding: `${Math.round(fontSize * 0.35)}px ${Math.round(fontSize * 0.8)}px`, maxWidth: '100%', boxShadow: '0 6px 24px rgba(0,0,0,0.35)'}}>
        {inner}
      </div>
    </div>
  );
};

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const raw = String(text || '').trim().replace(/\s+/g, ' ');
  if (!raw) return [];
  const words = raw.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (next.length <= maxCharsPerLine || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  else if (cur && lines.length >= maxLines) {
    // append remainder to last line and let shrink handle it
    lines[lines.length - 1] = (lines[lines.length - 1] + ' ' + cur).trim();
  }
  // If we broke early, append remaining words to last line
  const used = lines.join(' ').split(/\s+/).filter(Boolean).length;
  if (used < words.length && lines.length) {
    const rest = words.slice(used).join(' ');
    lines[lines.length - 1] = (lines[lines.length - 1] + ' ' + rest).trim();
  }
  return lines.slice(0, maxLines);
}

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
