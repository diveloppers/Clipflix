import React, {useMemo} from 'react';
import {createTikTokStyleCaptions, type TikTokPage, type TikTokToken} from '@remotion/captions';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {captionFontFamily} from '../fonts';
import {CAPTION_SIZE_PX, getTheme, type CaptionPreset, type CaptionToken, type ClipProps, type PresenterConfig} from '../props';
import {defaultCaptionY, resolveCaptionLayout, resolveTitleLayout} from '../layout';
import {avoidObstacle, presenterRect} from '../../lib/presenter.mjs';
import {captionPages} from '../../lib/animationPlan.mjs';

const sizeScale = (size: ClipProps['captionSize']): number =>
  ({small: 0.66, medium: 0.82, large: 1, xl: 1.2} as Record<ClipProps['captionSize'], number>)[size] || 1;

function findPage(pages: TikTokPage[], tMs: number): {page: TikTokPage; index: number} | null {
  for (let i = pages.length - 1; i >= 0; i--) {
    const page = pages[i];
    if (tMs >= page.startMs && tMs < page.startMs + page.durationMs) return {page, index: i};
  }
  return null;
}

function activeTokenIndex(tokens: TikTokToken[], tMs: number): number {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tMs >= tokens[i].fromMs) return i;
  }
  return 0;
}

export const CaptionLayer: React.FC<{
  captions: CaptionToken[];
  preset: CaptionPreset;
  captionSize: ClipProps['captionSize'];
  theme: ClipProps['theme'];
  font: ClipProps['font'];
  language: ClipProps['language'];
  emojis: Record<string, string>;
  showEmojis: boolean;
  format?: ClipProps['format'];
  captionPositionY?: number;
  captionAnchor?: ClipProps['captionAnchor'];
  cropMode?: 'face' | 'blur';
  titleEnabled?: boolean;
  titleText?: string;
  titlePosition?: ClipProps['titlePosition'];
  titleStyle?: ClipProps['titleStyle'];
  presenter?: PresenterConfig;
  paging?: 'tiktok' | 'words';
}> = ({captions, preset, captionSize, theme, font, language, emojis, showEmojis, format = '9:16', captionPositionY, captionAnchor = 'video', cropMode = 'blur', titleEnabled = false, titleText = '', titlePosition = 'top', titleStyle = 'pill', presenter, paging = 'tiktok'}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const pal = getTheme(theme);
  const rtl = language.dir === 'rtl';
  const pages = useMemo(
    () => (paging === 'words'
      ? captionPages(captions, {minWords: 2, maxWords: 4, maxMs: 1500})
      : createTikTokStyleCaptions({captions, combineTokensWithinMilliseconds: 950}).pages),
    [captions, paging],
  );
  const hit = findPage(pages, (frame / fps) * 1000);
  if (!hit) return null;

  const {page, index} = hit;
  const pageProgress = interpolate((frame / fps) * 1000, [page.startMs, page.startMs + page.durationMs], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const active = activeTokenIndex(page.tokens, (frame / fps) * 1000);
  const fontSize = Math.round(CAPTION_SIZE_PX[captionSize] * sizeScale(captionSize) * (width < 720 ? 0.8 : 1));
  const family = captionFontFamily(font, rtl);
  const emoji = showEmojis ? (emojis[String(index)] || emojis[index] || '') : '';

  const yPct = typeof captionPositionY === 'number' ? captionPositionY : defaultCaptionY(format);
  const capLayout = resolveCaptionLayout({format, canvasW: width, canvasH: height, captionPositionY: yPct, captionAnchor, captionLines: 2, captionFontSize: fontSize, cropMode});
  let captionTop = capLayout.y;
  if (titleEnabled && titleText) {
    const tLayout = resolveTitleLayout({format, canvasW: width, canvasH: height, titlePosition, titleStyle, titleEnabled: true, captionLines: 2, captionFontSize: fontSize, cropMode}, titleText);
    const gap = Math.round(height * 0.02);
    const tBottom = tLayout.y + tLayout.h;
    const cBottom = captionTop + capLayout.blockH;
    const overlaps = !(tBottom + gap <= captionTop || cBottom + gap <= tLayout.y);
    if (overlaps) {
      const sa = capLayout.safeAreas;
      const downY = tBottom + gap;
      const upY = tLayout.y - gap - capLayout.blockH;
      if (downY + capLayout.blockH <= height - sa.bottom) captionTop = downY;
      else if (upY >= sa.top) captionTop = upY;
    }
  }

  if (presenter?.enabled) {
    const sa = capLayout.safeAreas;
    const pr = presenterRect({canvasW: width, canvasH: height, position: presenter.position, size: presenter.size, safeAreas: sa});
    const moved = avoidObstacle(
      {x: width * 0.05, y: captionTop, w: width * 0.9, h: capLayout.blockH, right: width * 0.95, bottom: captionTop + capLayout.blockH},
      pr,
      {canvasH: height, safeTop: sa.top, safeBottom: sa.bottom, gap: Math.round(height * 0.015)},
    );
    captionTop = moved.y;
  }

  const textStyle: React.CSSProperties = {
    fontFamily: family,
    fontSize,
    fontWeight: 700,
    lineHeight: 1.08,
    letterSpacing: rtl ? 0 : 0.3,
    whiteSpace: 'pre-wrap',
    unicodeBidi: 'plaintext',
    WebkitTextStroke: `${Math.max(1.5, fontSize / 34)}px #000`,
    textShadow: '0 4px 14px rgba(0,0,0,.75)',
  };

  const tokenView = (token: TikTokToken, i: number) => {
    const isActive = i === active;
    let style: React.CSSProperties = {color: pal.text};
    if (preset === 'pop') {
      style = {
        color: isActive ? pal.accent : pal.text,
        display: 'inline-block',
        transform: isActive ? `scale(${1 + 0.1 * (1 - Math.abs(pageProgress - 0.5) * 2)})` : 'scale(1)',
      };
    } else if (preset === 'karaoke') {
      style = {color: isActive ? pal.accent : pal.text};
    } else if (preset === 'box') {
      style = isActive
        ? {color: pal.bg, background: pal.accent, borderRadius: fontSize * 0.18, padding: `0 ${fontSize * 0.08}px`, boxDecorationBreak: 'clone'}
        : {color: pal.text};
    } else if (preset === 'bounce') {
      const lift = isActive ? Math.sin(pageProgress * Math.PI) * fontSize * 0.18 : 0;
      style = {color: isActive ? pal.highlight : pal.text, display: 'inline-block', transform: `translateY(${-lift}px)`};
    } else if (preset === 'typewriter') {
      const before = page.tokens.slice(0, i).reduce((n, t) => n + t.text.length, 0);
      const chars = Math.max(0, Math.min(token.text.length, Math.floor(pageProgress * page.text.length) - before));
      return <span key={i} style={{...style, color: pal.text}}>{token.text.slice(0, chars)}</span>;
    }
    return <span key={i} style={style}>{token.text}</span>;
  };

  return (
    <div
      style={{
        position: 'absolute',
        left: '5%', right: '5%',
        top: captionTop,
        display: 'flex', flexDirection: 'column', alignItems: rtl ? 'flex-end' : 'center',
        direction: rtl ? 'rtl' : 'ltr',
        textAlign: rtl ? 'right' : 'center',
      }}
      lang={language.lang || language.code}
      dir={rtl ? 'rtl' : 'ltr'}
    >
      {emoji && (
        <div style={{fontSize: fontSize * 0.9, lineHeight: 1, marginBottom: 8, transform: `scale(${0.9 + 0.2 * Math.sin(pageProgress * Math.PI)})`}}>
          {emoji}
        </div>
      )}
      <div style={{...textStyle, maxWidth: '100%', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden'}}>{page.tokens.map(tokenView)}</div>
      {preset === 'karaoke' && (
        <div style={{width: '100%', height: Math.max(4, fontSize * 0.09), background: 'rgba(255,255,255,.25)', borderRadius: 99, marginTop: 10, overflow: 'hidden'}}>
          <div style={{width: `${pageProgress * 100}%`, height: '100%', background: pal.accent}} />
        </div>
      )}
    </div>
  );
};
