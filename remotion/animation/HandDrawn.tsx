import React from 'react';
import {pickId, HAND_DRAWN_IDS} from './vocab.mjs';
import {seededRandom} from '../../lib/animationV2.mjs';

// Hand-drawn reveal: every mark is an original SVG path that draws itself with
// stroke-dashoffset. A seeded wobble makes the stroke look drawn by a person.
// Everything is a pure function of the frame, so any frame can be rendered in
// any order (seek safe) and two renders of the same frame are identical.

export type HandDrawnItem = {type: string; text: string; x: number; y: number};

const clamp01 = (n: number) => Math.max(0, Math.min(1, Number(n) || 0));

// A slightly wobbly straight line as a path.
function wavyLine(x1: number, y1: number, x2: number, y2: number, seed: string, amp = 2.4) {
  const steps = 7;
  const rnd = seededRandom(seed);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  let d = `M${x1.toFixed(1)} ${y1.toFixed(1)}`;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const j = (rnd() - 0.5) * amp * (i === steps ? 0.3 : 1);
    d += ` L${(x1 + dx * t + nx * j).toFixed(1)} ${(y1 + dy * t + ny * j).toFixed(1)}`;
  }
  return d;
}

// Hand-drawn ellipse from four wobbly cubic segments.
function wavyEllipse(cx: number, cy: number, rx: number, ry: number, seed: string) {
  const rnd = seededRandom(seed);
  const k = 0.5523;
  const j = () => (rnd() - 0.5) * 6;
  const p = (x: number, y: number) => `${(x + j()).toFixed(1)} ${(y + j()).toFixed(1)}`;
  return [
    `M${p(cx + rx, cy)}`,
    `C${p(cx + rx, cy + ry * k)} ${p(cx + rx * k, cy + ry)} ${p(cx, cy + ry)}`,
    `C${p(cx - rx * k, cy + ry)} ${p(cx - rx, cy + ry * k)} ${p(cx - rx, cy)}`,
    `C${p(cx - rx, cy - ry * k)} ${p(cx - rx * k, cy - ry)} ${p(cx, cy - ry)}`,
    `C${p(cx + rx * k, cy - ry)} ${p(cx + rx, cy - ry * k)} ${p(cx + rx, cy)}`,
  ].join(' ');
}

function markPaths(type: string, x: number, y: number, seed: string) {
  if (type === 'circle') return [wavyEllipse(x, y, 105, 68, seed)];
  if (type === 'box') {
    const w = 120;
    const h = 55;
    return [
      wavyLine(x - w, y - h, x + w, y - h, seed + ':t'),
      wavyLine(x + w, y - h, x + w, y + h, seed + ':r'),
      wavyLine(x + w, y + h, x - w, y + h, seed + ':b'),
      wavyLine(x - w, y + h, x - w, y - h, seed + ':l'),
    ];
  }
  if (type === 'arrow') {
    return [
      wavyLine(x - 130, y + 30, x + 110, y - 20, seed + ':shaft'),
      wavyLine(x + 110, y - 20, x + 78, y - 34, seed + ':h1'),
      wavyLine(x + 110, y - 20, x + 84, y + 2, seed + ':h2'),
    ];
  }
  if (type === 'line') return [wavyLine(x - 140, y, x + 140, y, seed + ':line')];
  // underline (and the stroke under handwritten text)
  return [
    wavyLine(x - 120, y + 18, x + 120, y + 14, seed + ':u1'),
    wavyLine(x - 110, y + 25, x + 104, y + 22, seed + ':u2'),
  ];
}

// Where the pen tip is at progress p, per mark type. Keeps the drawing hand on
// the stroke instead of floating somewhere else.
function penTip(type: string, x: number, y: number, p: number) {
  if (type === 'circle') {
    const a = p * Math.PI * 2 - Math.PI / 2;
    return {x: x + Math.cos(a) * 105, y: y + Math.sin(a) * 68};
  }
  if (type === 'box') {
    const w = 120;
    const h = 55;
    const per = 4 * (w + h);
    let d = p * per;
    if (d < 2 * w) return {x: x - w + d, y: y - h};
    d -= 2 * w;
    if (d < 2 * h) return {x: x + w, y: y - h + d};
    d -= 2 * h;
    if (d < 2 * w) return {x: x + w - d, y: y + h};
    d -= 2 * w;
    return {x: x - w, y: y + h - d};
  }
  if (type === 'arrow') return {x: x - 130 + 240 * p, y: y + 30 - 50 * p};
  if (type === 'line') return {x: x - 140 + 280 * p, y};
  return {x: x - 120 + 240 * p, y: y + 18};
}

export const HandDrawn: React.FC<{
  items?: HandDrawnItem[];
  frame?: number;
  fps?: number;
  theme: {ink: string; accent: string};
  showHand?: boolean;
  opacity?: number;
}> = ({items = [], frame = 0, fps = 30, theme, showHand = false, opacity = 1}) => {
  const list = (items || []).slice(0, 3);
  if (!list.length) return null;
  const perItem = Math.round(fps * 1.0);
  return (
    <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} aria-hidden="true">
      {list.map((item, i) => {
        const type = pickId(item.type, HAND_DRAWN_IDS, 'underline');
        const x = clamp01(item.x) * 1000;
        const y = clamp01(item.y) * 1000;
        const start = i * perItem;
        const p = clamp01((frame - start) / Math.max(1, perItem * 0.8));
        if (p <= 0) return null;
        const seed = `hd:${type}:${i}:${Math.round(x)}:${Math.round(y)}`;
        const paths = markPaths(type, x, y, seed);
        const tip = penTip(type, x, y, p);
        const text = String(item.text || '').slice(0, 40);
        const fontSize = 52;
        const textWidth = text ? Math.min(560, text.length * fontSize * 0.56) : 0;
        return (
          <g key={i} opacity={opacity}>
            {type === 'text' && text ? (
              <g>
                <defs>
                  <clipPath id={`hd-clip-${i}`}>
                    <rect x={x - textWidth / 2} y={y - fontSize} width={textWidth * p} height={fontSize * 1.6} />
                  </clipPath>
                </defs>
                <text x={x} y={y} textAnchor="middle" fontSize={fontSize} fontWeight={700} fill={theme.ink}
                  style={{fontFamily: "'Bradley Hand', 'Comic Sans MS', 'Bangers', cursive"}} clipPath={`url(#hd-clip-${i})`}>
                  {text}
                </text>
              </g>
            ) : null}
            {paths.map((d, k) => (
              <path key={k} d={d} fill="none" stroke={k === 0 ? theme.accent : theme.ink} strokeWidth={k === 0 ? 6 : 4.5}
                strokeLinecap="round" strokeLinejoin="round" pathLength={1}
                strokeDasharray="1" strokeDashoffset={1 - p} />
            ))}
            {showHand && p < 1 ? (
              <g transform={`translate(${tip.x} ${tip.y}) rotate(${-28 + Math.sin(p * 12) * 4})`}>
                <path d="M0 0 L0 -46" stroke={theme.ink} strokeWidth={7} strokeLinecap="round" />
                <path d="M0 0 L-6 -14 L6 -14 Z" fill={theme.ink} />
                <circle cx={0} cy={-58} r={13} fill="none" stroke={theme.ink} strokeWidth={7} />
                <path d="M-13 -58 Q-26 -70 -20 -84 M13 -58 Q26 -70 20 -84" fill="none" stroke={theme.ink} strokeWidth={6} strokeLinecap="round" />
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
};
