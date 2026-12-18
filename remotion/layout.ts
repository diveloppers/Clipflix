import type {Format} from './props';

export const FORMAT_SIZES: Record<Format, {w: number; h: number}> = {
  '9:16': {w: 1080, h: 1920},
  '1:1': {w: 1080, h: 1080},
  '4:5': {w: 1080, h: 1350},
  '16:9': {w: 1920, h: 1080},
};

export const DEFAULT_CAPTION_Y: Record<Format, number> = {
  '9:16': 58,
  '1:1': 70,
  '4:5': 68,
  '16:9': 72,
};

export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export function defaultCaptionY(format: Format): number {
  return DEFAULT_CAPTION_Y[format] ?? 66;
}

export function safeAreas(format: Format, canvasW: number, canvasH: number) {
  if (format === '9:16') return {top: canvasH * 0.10, bottom: canvasH * 0.18, left: canvasW * 0.05, right: canvasW * 0.05};
  if (format === '4:5') return {top: canvasH * 0.08, bottom: canvasH * 0.14, left: canvasW * 0.05, right: canvasW * 0.05};
  if (format === '1:1') return {top: canvasH * 0.08, bottom: canvasH * 0.10, left: canvasW * 0.05, right: canvasW * 0.05};
  return {top: canvasH * 0.06, bottom: canvasH * 0.10, left: canvasW * 0.05, right: canvasW * 0.05};
}

export function computeVisibleVideoRect(
  canvasW: number,
  canvasH: number,
  sourceW: number,
  sourceH: number,
  layoutMode: 'contain' | 'cover',
) {
  const cw = Math.max(1, canvasW);
  const ch = Math.max(1, canvasH);
  const sw = Math.max(1, sourceW || cw);
  const sh = Math.max(1, sourceH || ch);
  const scale = layoutMode === 'cover' ? Math.max(cw / sw, ch / sh) : Math.min(cw / sw, ch / sh);
  const w = sw * scale;
  const h = sh * scale;
  const x = (cw - w) / 2;
  const y = (ch - h) / 2;
  return {x, y, w, h, right: x + w, bottom: y + h};
}

export type OverlayLayoutInput = {
  format: Format;
  canvasW: number;
  canvasH: number;
  captionPositionY?: number;
  captionAnchor?: 'video' | 'canvas';
  titlePosition?: 'top' | 'center' | 'bottom';
  titleStyle?: 'pill' | 'banner' | 'plain';
  titleEnabled?: boolean;
  captionLines?: number;
  captionFontSize?: number;
  cropMode?: 'face' | 'blur';
  sourceW?: number;
  sourceH?: number;
};

export function getVideoRect(input: OverlayLayoutInput) {
  // In our renderer: face/crop modes fill the frame; blur mode contains/letterboxes.
  // 16:9 output is always cover.
  const mode: 'contain' | 'cover' = (input.format === '16:9' || input.cropMode === 'face') ? 'cover' : 'contain';
  return computeVisibleVideoRect(input.canvasW, input.canvasH, input.sourceW || input.canvasW, input.sourceH || input.canvasH, mode);
}

export function resolveCaptionLayout(input: OverlayLayoutInput) {
  const f = input.format;
  const sa = safeAreas(f, input.canvasW, input.canvasH);
  const video = getVideoRect(input);
  const anchorRect = input.captionAnchor === 'canvas' ? {x: 0, y: 0, w: input.canvasW, h: input.canvasH, bottom: input.canvasH} : video;
  const yPct = clamp(Number(input.captionPositionY ?? defaultCaptionY(f)), 5, 95);
  const lines = Math.max(1, Math.min(3, Number(input.captionLines || 2)));
  const fontSize = Math.max(18, Number(input.captionFontSize || 62));
  const blockH = lines * fontSize * 1.18 + fontSize * 0.4;
  let y = anchorRect.y + (anchorRect.h * yPct) / 100;
  const minY = sa.top;
  const maxBottom = input.canvasH - sa.bottom;
  if (y < minY) y = minY;
  if (y + blockH > maxBottom) y = Math.max(minY, maxBottom - blockH);
  if (y + blockH > anchorRect.bottom) y = Math.max(anchorRect.y, anchorRect.bottom - blockH);
  if (y < anchorRect.y) y = anchorRect.y;
  // re-clamp to safe
  if (y < minY) y = minY;
  if (y + blockH > maxBottom) y = Math.max(minY, maxBottom - blockH);
  return {y, h: blockH, blockH, fontSize, lines, safeAreas: sa, anchorRect, videoRect: video};
}

export function resolveTitleLayout(input: OverlayLayoutInput, text: string) {
  const f = input.format;
  const sa = safeAreas(f, input.canvasW, input.canvasH);
  const fs = Math.max(28, Math.round(input.canvasW * (f === '16:9' ? 0.045 : 0.058)));
  const t = String(text || '').trim();
  const lines = !t ? 0 : (t.length > 28 || t.includes('\n') ? 2 : 1);
  const lineH = fs * 1.15;
  const padY = input.titleStyle === 'plain' ? fs * 0.2 : fs * 0.55;
  const blockH = Math.max(lineH, lineH * Math.max(1, lines) + padY * 2);
  let y: number;
  if (input.titlePosition === 'center') y = (input.canvasH - blockH) / 2;
  else if (input.titlePosition === 'bottom') y = input.canvasH - sa.bottom - blockH - input.canvasH * 0.04;
  else y = sa.top + input.canvasH * 0.02;
  if (y < sa.top) y = sa.top;
  if (y + blockH > input.canvasH - sa.bottom) y = Math.max(sa.top, input.canvasH - sa.bottom - blockH);
  return {y, h: blockH, blockH, fontSize: fs, lines: Math.max(1, lines), safeAreas: sa};
}
