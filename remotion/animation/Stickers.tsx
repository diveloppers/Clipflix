import React from 'react';
import {spring} from 'remotion';
import {pickId, STICKER_IDS} from './vocab.mjs';
import {stickerTimeline} from '../../lib/animationV2.mjs';

// Pop-up stickers: 12 original vector badges with a bouncy spring entry, a
// playful wiggle and a clean exit. A sticker can be pinned to a canvas position
// or attached to a character (the Scene passes character anchors).
// Everything is computed from the frame, so it is seek safe and deterministic.

export type StickerData = {id: string; x: number; y: number; attachTo: string; at: number; duration: number};

const clamp01 = (n: number) => Math.max(0, Math.min(1, Number(n) || 0));

function Glyph({id, ink}: {id: string; ink: string}) {
  const s = {stroke: ink, strokeWidth: 7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none'};
  switch (id) {
    case 'tick': return <path d="M32 52 L45 65 L70 36" {...s} />;
    case 'cross': return <path d="M35 35 L65 65 M65 35 L35 65" {...s} />;
    case 'exclamation': return <g><path d="M50 30 L50 57" {...s} /><circle cx={50} cy={70} r={5} fill={ink} /></g>;
    case 'question': return <g><path d="M38 38 Q38 26 50 26 Q62 26 62 38 Q62 48 50 52 L50 58" {...s} /><circle cx={50} cy={70} r={5} fill={ink} /></g>;
    case 'star': return <polygon points="50,22 58,42 80,44 63,58 69,79 50,67 31,79 37,58 20,44 42,42" fill={ink} />;
    case 'heart': return <path d="M50 76 C26 58 30 34 50 44 C70 34 74 58 50 76 Z" fill={ink} />;
    case 'warning': return <g><path d="M50 26 L78 72 L22 72 Z" {...s} /><path d="M50 44 L50 58" {...s} /><circle cx={50} cy={65} r={3.5} fill={ink} /></g>;
    case 'money': return <g><circle cx={50} cy={50} r={20} {...s} /><text x={50} y={59} textAnchor="middle" fontSize={26} fontWeight={900} fill={ink}>$</text></g>;
    case 'lightbulb': return <g><circle cx={50} cy={42} r={16} {...s} /><path d="M42 58 L58 58 L56 68 L44 68 Z" fill={ink} /><path d="M50 22 L50 30 M36 30 L42 36 M64 30 L58 36" {...s} strokeWidth={4} /></g>;
    case 'clock': return <g><circle cx={50} cy={50} r={22} {...s} /><path d="M50 50 L50 34 M50 50 L62 56" {...s} strokeWidth={5} /></g>;
    case 'lock': return <g><rect x={32} y={48} width={36} height={30} rx={6} fill={ink} /><path d="M38 48 L38 38 Q38 24 50 24 Q62 24 62 38 L62 48" {...s} /></g>;
    case 'fire': return <path d="M50 78 Q30 70 34 50 Q36 38 46 30 Q44 46 52 48 Q60 50 58 34 Q72 46 70 60 Q68 74 50 78 Z" fill={ink} />;
    default: return <circle cx={50} cy={50} r={18} fill={ink} />;
  }
}

export const Stickers: React.FC<{
  stickers?: StickerData[];
  frame?: number;
  fps?: number;
  sceneDuration?: number;
  anchors?: Record<string, {x: number; y: number}>;
  theme: {ink: string; accent: string};
}> = ({stickers = [], frame = 0, fps = 30, sceneDuration = 6, anchors = {}, theme}) => {
  const list = (stickers || []).slice(0, 4);
  if (!list.length) return null;
  return (
    <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} aria-hidden="true">
      {list.map((st, i) => {
        const id = pickId(st.id, STICKER_IDS, 'star');
        const tl = stickerTimeline({at: st.at, duration: st.duration, sceneDuration});
        const t = frame / fps;
        if (t < tl.start || t > tl.end) return null;
        const entry = spring({frame: frame - Math.round(tl.start * fps), fps, config: {damping: 9, stiffness: 180, mass: 0.6}});
        const exit = clamp01((tl.end - t) / tl.exit);
        const anchor = st.attachTo && anchors[st.attachTo];
        const x = (anchor ? anchor.x : clamp01(st.x)) * 1000;
        const y = (anchor ? anchor.y : clamp01(st.y)) * 1000;
        const wiggle = t > tl.wiggleStart && t < tl.wiggleEnd ? Math.sin((t - tl.wiggleStart) * 14 + i) * 7 : 0;
        const bob = Math.sin((t - tl.start) * 5 + i) * 4;
        const scale = Math.max(0, entry) * (0.9 + 0.1 * Math.min(1, exit));
        const opacity = Math.min(1, entry * 2) * exit;
        return (
          <g key={i} transform={`translate(${x} ${y + bob}) rotate(${wiggle}) scale(${scale})`} opacity={opacity}>
            <circle cx={2} cy={4} r={46} fill="rgba(0,0,0,.16)" />
            <circle r={46} fill="#fff" stroke={theme.ink} strokeWidth={5} />
            <circle r={38} fill={theme.accent} opacity={0.16} />
            <g transform="translate(-50 -50)">
              <Glyph id={id} ink={theme.ink} />
            </g>
          </g>
        );
      })}
    </svg>
  );
};
