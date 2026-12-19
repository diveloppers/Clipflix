import React, {useMemo} from 'react';
import {pickId, CROWD_MOOD_IDS, PALETTE, hexFor} from './vocab.mjs';
import {crowdLayout} from '../../lib/animationV2.mjs';

// Crowd scenes: 3 to 30 background stickmen or cartoon figures with seeded
// variation (height, color, outfit) that walk, stand, cheer or react.
//
// Drawn as one flat SVG of simple primitives (no per-figure components), so a
// full crowd stays cheap. Layout comes from crowdLayout(), which is seeded and
// deterministic: the same seed always draws the same crowd.

export type CrowdData = {count: number; mood: string; style: string};

export const Crowd: React.FC<{
  crowd?: CrowdData | null;
  frame?: number;
  fps?: number;
  seed?: string;
  theme: {ink: string; accent: string; muted: string};
  opacity?: number;
}> = ({crowd, frame = 0, fps = 30, seed = 'crowd', theme, opacity = 0.6}) => {
  const count = crowd ? Math.max(3, Math.min(30, Math.round(Number(crowd.count) || 8))) : 0;
  const mood = pickId(crowd?.mood, CROWD_MOOD_IDS, 'stand');
  const cartoon = crowd?.style === 'cartoon';
  const layout = useMemo(() => (count ? crowdLayout({count, seed, mood}) : []), [count, seed, mood]);
  if (!crowd || !layout.length) return null;
  const t = frame / fps;
  return (
    <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} opacity={opacity} aria-hidden="true">
      {layout.map((f, i) => {
        const x = f.x * 1000;
        const y = f.y * 1000;
        const h = 74 * f.height;
        const color = hexFor(PALETTE[Math.floor(f.tone * PALETTE.length) % PALETTE.length].id, theme.ink);
        const swing = mood === 'walk' ? Math.sin((t * 2.4 + f.phase) * Math.PI * 2) : 0;
        const bob = mood === 'cheer' ? Math.abs(Math.sin((t * 3 + f.phase) * Math.PI * 2)) * 6 : (mood === 'react' ? Math.sin(t * 6 + i) * 2 : 0);
        const headY = y - h + bob;
        const hipY = y - h * 0.45 + bob;
        const shoulderY = y - h * 0.78 + bob;
        const armUp = mood === 'cheer' || (mood === 'react' && i % 2 === 0);
        const armY = armUp ? headY - 6 : shoulderY + h * 0.16;
        const leg = h * 0.2;
        return (
          <g key={i} stroke={mood === 'stand' ? theme.muted : color} strokeWidth={cartoon ? 6 : 5} strokeLinecap="round" fill="none">
            {cartoon ? <rect x={x - h * 0.11} y={shoulderY} width={h * 0.22} height={h * 0.36} rx={h * 0.08} fill={color} opacity={0.5} stroke="none" /> : null}
            <circle cx={x} cy={headY} r={h * 0.12} fill={cartoon ? color : 'none'} stroke={color} strokeWidth={cartoon ? 4 : 5} />
            <line x1={x} y1={headY + h * 0.12} x2={x} y2={hipY} />
            <line x1={x} y1={shoulderY + h * 0.05} x2={x - h * 0.18} y2={armY + swing * 4} />
            <line x1={x} y1={shoulderY + h * 0.05} x2={x + h * 0.18} y2={armY - swing * 4} />
            <line x1={x} y1={hipY} x2={x - h * 0.12 - swing * leg * 0.4} y2={y} />
            <line x1={x} y1={hipY} x2={x + h * 0.12 + swing * leg * 0.4} y2={y} />
          </g>
        );
      })}
    </svg>
  );
};
