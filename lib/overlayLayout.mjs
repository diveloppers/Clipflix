export const FORMAT_SIZES = {
  '9:16': { w: 1080, h: 1920 },
  '1:1': { w: 1080, h: 1080 },
  '4:5': { w: 1080, h: 1350 },
  '16:9': { w: 1920, h: 1080 },
};

export const CAPTION_Y_PRESETS = [
  { id: 'top', label: 'Top', value: 12 },
  { id: 'upper', label: 'Upper', value: 30 },
  { id: 'middle', label: 'Middle', value: 50 },
  { id: 'lower', label: 'Lower', value: 66 },
  { id: 'bottom', label: 'Bottom', value: 82 },
];

// Defaults per format (percent from top of anchor rect).
export const DEFAULT_CAPTION_Y = {
  '9:16': 58,
  '1:1': 70,
  '4:5': 68,
  '16:9': 72,
};

export const DEFAULT_TITLE = {
  enabled: true,
  duration: 'full', // full | 3s | 10s
  position: 'top', // top | center | bottom
  style: 'pill', // pill | banner | plain
};

export function defaultOverlayForFormat(format) {
  const f = FORMAT_SIZES[format] ? format : '9:16';
  return {
    captionY: DEFAULT_CAPTION_Y[f],
    anchor: 'video',
    title: { ...DEFAULT_TITLE },
  };
}

export function normalizeTitleDuration(v) {
  const s = String(v || '').toLowerCase().trim();
  if (s === '3' || s === '3s' || s === 'first3' || s === 'first_3') return '3s';
  if (s === '10' || s === '10s' || s === 'first10' || s === 'first_10') return '10s';
  return 'full';
}

export function normalizeTitlePosition(v) {
  const s = String(v || '').toLowerCase().trim();
  if (s === 'center' || s === 'middle') return 'center';
  if (s === 'bottom') return 'bottom';
  return 'top';
}

export function normalizeTitleStyle(v) {
  const s = String(v || '').toLowerCase().trim();
  if (s === 'banner') return 'banner';
  if (s === 'plain' || s === 'bold') return 'plain';
  return 'pill';
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function normalizeCaptionY(v, format) {
  const n = Number(v);
  if (Number.isFinite(n)) return clamp(n, 5, 95);
  return DEFAULT_CAPTION_Y[FORMAT_SIZES[format] ? format : '9:16'];
}

export function normalizeAnchor(v) {
  return String(v || '').toLowerCase().trim() === 'canvas' ? 'canvas' : 'video';
}

// Resolve overlay config from options + per-project/per-format defaults + settings defaults.
// Priority: explicit option value > project overlay default for format > settings overlay_defaults > hard default.
export function resolveOverlayConfig(options = {}, format = '9:16', overlayDefaults = {}) {
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const optOverlay = (options && typeof options.overlay === 'object') ? options.overlay : {};
  const optTitle = (optOverlay.title && typeof optOverlay.title === 'object') ? optOverlay.title : {};
  const optCaption = (optOverlay.caption && typeof optOverlay.caption === 'object') ? optOverlay.caption : {};

  // settings/project defaults can be keyed by format or flat
  const fmtDefaults = (overlayDefaults && typeof overlayDefaults[f] === 'object') ? overlayDefaults[f] : {};
  const globalTitleDefaults = (overlayDefaults && typeof overlayDefaults.title === 'object') ? overlayDefaults.title : {};
  const fmtTitleDefaults = (fmtDefaults.title && typeof fmtDefaults.title === 'object') ? fmtDefaults.title : {};

  const titleEnabled = (typeof optTitle.enabled === 'boolean') ? optTitle.enabled
    : (typeof options.hookOverlay === 'boolean' ? options.hookOverlay : true);

  const titleDuration = normalizeTitleDuration(
    optTitle.duration ?? options.titleDuration ?? fmtTitleDefaults.duration ?? globalTitleDefaults.duration ?? DEFAULT_TITLE.duration
  );
  const titlePosition = normalizeTitlePosition(
    optTitle.position ?? options.titlePosition ?? fmtTitleDefaults.position ?? globalTitleDefaults.position ?? DEFAULT_TITLE.position
  );
  const titleStyle = normalizeTitleStyle(
    optTitle.style ?? options.titleStyle ?? fmtTitleDefaults.style ?? globalTitleDefaults.style ?? DEFAULT_TITLE.style
  );
  const titleText = typeof optTitle.text === 'string' ? optTitle.text : (typeof options.titleText === 'string' ? options.titleText : '');

  const captionY = normalizeCaptionY(
    optCaption.positionY ?? optCaption.y ?? options.captionPositionY ?? fmtDefaults.captionY ?? fmtDefaults.captionPositionY,
    f
  );
  const anchor = normalizeAnchor(
    optCaption.anchor ?? options.captionAnchor ?? fmtDefaults.anchor ?? 'video'
  );

  return {
    format: f,
    title: { enabled: titleEnabled, duration: titleDuration, position: titlePosition, style: titleStyle, text: titleText },
    caption: { positionY: captionY, anchor },
  };
}

export function titleDurationSeconds(duration, clipDurationSeconds) {
  if (duration === '3s') return 3;
  if (duration === '10s') return 10;
  // full
  const d = Number(clipDurationSeconds);
  return Number.isFinite(d) && d > 0 ? d : 9999;
}

// Compute the visible video rectangle inside the canvas.
// layoutMode: 'contain' (letterbox/blur bg, whole source visible) or 'cover' (crop-fill, canvas fully covered).
export function computeVisibleVideoRect(canvasW, canvasH, sourceW, sourceH, layoutMode = 'contain') {
  const cw = Math.max(1, Number(canvasW) || 1);
  const ch = Math.max(1, Number(canvasH) || 1);
  const sw = Math.max(1, Number(sourceW) || cw);
  const sh = Math.max(1, Number(sourceH) || ch);
  const scale = layoutMode === 'cover' ? Math.max(cw / sw, ch / sh) : Math.min(cw / sw, ch / sh);
  const w = sw * scale;
  const h = sh * scale;
  return {
    x: (cw - w) / 2,
    y: (ch - h) / 2,
    w,
    h,
    right: (cw - w) / 2 + w,
    bottom: (ch - h) / 2 + h,
  };
}

export function safeAreasForFormat(format, canvasW, canvasH) {
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const cw = Math.max(1, Number(canvasW) || FORMAT_SIZES[f].w);
  const ch = Math.max(1, Number(canvasH) || FORMAT_SIZES[f].h);
  // 9:16: keep clear of top 10% and bottom 18%.
  if (f === '9:16') {
    return { top: ch * 0.10, bottom: ch * 0.18, left: cw * 0.05, right: cw * 0.05 };
  }
  if (f === '4:5') {
    return { top: ch * 0.08, bottom: ch * 0.14, left: cw * 0.05, right: cw * 0.05 };
  }
  if (f === '1:1') {
    return { top: ch * 0.08, bottom: ch * 0.10, left: cw * 0.05, right: cw * 0.05 };
  }
  // 16:9: keep clear of bottom a bit and top a bit
  return { top: ch * 0.06, bottom: ch * 0.10, left: cw * 0.05, right: cw * 0.05 };
}

// Caption block rect. positionYPercent is where the TOP of the caption block sits
// within the anchor rect (0 = top of anchor, 100 = bottom of anchor).
export function computeCaptionRect({
  canvasW,
  canvasH,
  format = '9:16',
  positionYPercent,
  anchor = 'video',
  videoRect = null,
  captionBlockH = 0,
  captionBlockW = 0,
  safeAreas = null,
}) {
  const cw = Math.max(1, Number(canvasW) || 1);
  const ch = Math.max(1, Number(canvasH) || 1);
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const sa = safeAreas || safeAreasForFormat(f, cw, ch);
  const anchorRect = (anchor === 'video' && videoRect)
    ? videoRect
    : { x: 0, y: 0, w: cw, h: ch, right: cw, bottom: ch };

  const yPct = normalizeCaptionY(positionYPercent, f);
  const blockH = Math.max(0, Number(captionBlockH) || 0);
  const blockW = Math.max(0, Number(captionBlockW) || anchorRect.w * 0.9);
  const x = anchorRect.x + (anchorRect.w - blockW) / 2;
  let y = anchorRect.y + (anchorRect.h * yPct) / 100;

  // Clamp within anchor rect
  if (y + blockH > anchorRect.bottom) y = anchorRect.bottom - blockH;
  if (y < anchorRect.y) y = anchorRect.y;

  // Enforce safe areas (canvas-based)
  const minY = sa.top;
  const maxBottom = ch - sa.bottom;
  if (y < minY) y = minY;
  if (blockH > 0 && y + blockH > maxBottom) y = Math.max(minY, maxBottom - blockH);

  return { x, y, w: blockW, h: blockH, bottom: y + blockH, right: x + blockW, anchorRect, safeAreas: sa };
}

function estimateTitleLines(text) {
  const t = String(text || '').trim();
  if (!t) return 0;
  // rough: split by explicit newline or by length
  const explicit = t.split(/\n+/).filter(Boolean);
  if (explicit.length >= 2) return 2;
  return t.length > 28 ? 2 : 1;
}

export function computeTitleRect({
  canvasW,
  canvasH,
  format = '9:16',
  position = 'top',
  style = 'pill',
  text = '',
  fontSize = 0,
  safeAreas = null,
}) {
  const cw = Math.max(1, Number(canvasW) || 1);
  const ch = Math.max(1, Number(canvasH) || 1);
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const sa = safeAreas || safeAreasForFormat(f, cw, ch);
  const lines = Math.max(1, Math.min(2, estimateTitleLines(text) || 1));
  const fs = fontSize > 0 ? fontSize : Math.max(28, Math.round(cw * (f === '16:9' ? 0.045 : 0.058)));
  const lineH = fs * 1.15;
  const padY = style === 'plain' ? fs * 0.2 : fs * 0.55;
  const padX = style === 'plain' ? fs * 0.2 : fs * 0.8;
  const blockH = lineH * lines + padY * 2;
  const blockW = cw * (f === '16:9' ? 0.82 : 0.88);
  const x = (cw - blockW) / 2;

  let y;
  const pos = normalizeTitlePosition(position);
  if (pos === 'center') {
    y = (ch - blockH) / 2;
  } else if (pos === 'bottom') {
    y = ch - sa.bottom - blockH - ch * 0.04;
  } else {
    // top: inside safe area, a bit below top edge
    y = sa.top + ch * 0.02;
  }
  // clamp to safe
  if (y < sa.top) y = sa.top;
  if (y + blockH > ch - sa.bottom) y = Math.max(sa.top, ch - sa.bottom - blockH);

  return { x, y, w: blockW, h: blockH, bottom: y + blockH, right: x + blockW, lines, fontSize: fs, padX, padY, lineH, safeAreas: sa };
}

function rectsOverlap(a, b, gap = 0) {
  if (!a || !b) return false;
  const ah = Number(a.h) || 0;
  const bh = Number(b.h) || 0;
  if (ah <= 0 || bh <= 0) return false;
  return !(a.bottom + gap <= b.y || b.bottom + gap <= a.y || a.right + gap <= b.x || b.right + gap <= a.x);
}

// Collision engine: shift caption or title so they never overlap.
// Policy: keep title where user placed it unless it collides with caption and caption
// cannot move enough; prefer moving caption. Also keep both inside safe areas.
export function resolveCollision({
  canvasW,
  canvasH,
  format = '9:16',
  titleRect = null,
  captionRect = null,
  safeAreas = null,
}) {
  const cw = Math.max(1, Number(canvasW) || 1);
  const ch = Math.max(1, Number(canvasH) || 1);
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const sa = safeAreas || safeAreasForFormat(f, cw, ch);
  const title = titleRect ? { ...titleRect } : null;
  const caption = captionRect ? { ...captionRect } : null;
  const moves = [];

  if (!title || !caption || (title.h || 0) <= 0 || (caption.h || 0) <= 0) {
    return { titleRect: title, captionRect: caption, moved: false, moves };
  }

  const gap = Math.round(ch * 0.02);
  if (!rectsOverlap(title, caption, gap)) {
    return { titleRect: title, captionRect: caption, moved: false, moves };
  }

  // Try moving caption down below title
  const captionDownY = title.bottom + gap;
  const captionDownFits = captionDownY + caption.h <= ch - sa.bottom;
  // Try moving caption up above title
  const captionUpY = title.y - gap - caption.h;
  const captionUpFits = captionUpY >= sa.top;
  // Try moving title up
  const titleUpY = caption.y - gap - title.h;
  const titleUpFits = titleUpY >= sa.top;
  // Try moving title down
  const titleDownY = caption.bottom + gap;
  const titleDownFits = titleDownY + title.h <= ch - sa.bottom;

  // Prefer moving caption; choose direction that keeps it closer to original.
  const origCaptionY = caption.y;
  const captionCandidates = [];
  if (captionDownFits) captionCandidates.push({ y: captionDownY, dist: Math.abs(captionDownY - origCaptionY), who: 'caption-down' });
  if (captionUpFits) captionCandidates.push({ y: captionUpY, dist: Math.abs(captionUpY - origCaptionY), who: 'caption-up' });
  captionCandidates.sort((a, b) => a.dist - b.dist);

  if (captionCandidates.length) {
    caption.y = captionCandidates[0].y;
    caption.bottom = caption.y + caption.h;
    moves.push(captionCandidates[0].who);
    return { titleRect: title, captionRect: caption, moved: true, moves };
  }

  // Move title instead
  const origTitleY = title.y;
  const titleCandidates = [];
  if (titleUpFits) titleCandidates.push({ y: titleUpY, dist: Math.abs(titleUpY - origTitleY), who: 'title-up' });
  if (titleDownFits) titleCandidates.push({ y: titleDownY, dist: Math.abs(titleDownY - origTitleY), who: 'title-down' });
  titleCandidates.sort((a, b) => a.dist - b.dist);
  if (titleCandidates.length) {
    title.y = titleCandidates[0].y;
    title.bottom = title.y + title.h;
    moves.push(titleCandidates[0].who);
    return { titleRect: title, captionRect: caption, moved: true, moves };
  }

  // Last resort: shrink caption by pushing it up to fit below title if possible, else clamp
  if (captionDownY < ch - sa.bottom) {
    caption.y = captionDownY;
    caption.bottom = caption.y + caption.h;
    // may overflow bottom; caller can reduce font/block size
    moves.push('caption-forced-down');
    return { titleRect: title, captionRect: caption, moved: true, moves, overflow: true };
  }
  caption.y = Math.max(sa.top, Math.min(caption.y, ch - sa.bottom - caption.h));
  caption.bottom = caption.y + caption.h;
  moves.push('caption-clamped');
  return { titleRect: title, captionRect: caption, moved: true, moves, overflow: caption.bottom > ch - sa.bottom };
}

// Convenience: compute final layout for a format.
export function computeOverlayLayout({
  format = '9:16',
  canvasW,
  canvasH,
  sourceW,
  sourceH,
  layoutMode = 'contain', // contain=blur/letterbox, cover=crop-fill
  captionPositionY,
  anchor = 'video',
  captionBlockH = 0,
  captionBlockW = 0,
  titleText = '',
  titlePosition = 'top',
  titleStyle = 'pill',
  titleEnabled = true,
  titleFontSize = 0,
}) {
  const f = FORMAT_SIZES[format] ? format : '9:16';
  const cw = Math.max(1, Number(canvasW) || FORMAT_SIZES[f].w);
  const ch = Math.max(1, Number(canvasH) || FORMAT_SIZES[f].h);
  const sa = safeAreasForFormat(f, cw, ch);
  const videoRect = computeVisibleVideoRect(cw, ch, sourceW || cw, sourceH || ch, layoutMode);
  const anchorUsed = (anchor === 'canvas') ? 'canvas' : 'video';
  const captionRect = computeCaptionRect({
    canvasW: cw, canvasH: ch, format: f,
    positionYPercent: captionPositionY,
    anchor: anchorUsed,
    videoRect,
    captionBlockH,
    captionBlockW,
    safeAreas: sa,
  });
  const titleRect = titleEnabled && String(titleText || '').trim()
    ? computeTitleRect({ canvasW: cw, canvasH: ch, format: f, position: titlePosition, style: titleStyle, text: titleText, fontSize: titleFontSize, safeAreas: sa })
    : null;
  const resolved = resolveCollision({ canvasW: cw, canvasH: ch, format: f, titleRect, captionRect, safeAreas: sa });
  return {
    format: f,
    canvas: { w: cw, h: ch },
    safeAreas: sa,
    videoRect,
    anchor: anchorUsed,
    captionRect: resolved.captionRect,
    titleRect: resolved.titleRect,
    moved: resolved.moved,
    moves: resolved.moves,
    overflow: !!resolved.overflow,
  };
}
