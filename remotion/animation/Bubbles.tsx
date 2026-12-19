import React from 'react';
import {spring} from 'remotion';
import {pickId, BUBBLE_TYPE_IDS, NARRATOR_STYLE_IDS} from './vocab.mjs';

// Speech and thought bubbles that follow a character and type their text out,
// plus narrator caption boxes in three styles. Pure frame math: seek safe.

export type BubbleData = {type: string; character: string; text: string; style: string};

const clamp01 = (n: number) => Math.max(0, Math.min(1, Number(n) || 0));

function typed(text: string, p: number) {
  const s = String(text || '');
  const n = Math.round(s.length * clamp01(p));
  return s.slice(0, n);
}

function SpeechTail({ink, fill, thought}: {ink: string; fill: string; thought: boolean}) {
  if (thought) {
    return (
      <g>
        <circle cx={26} cy={70} r={9} fill={fill} stroke={ink} strokeWidth={3} />
        <circle cx={14} cy={86} r={6} fill={fill} stroke={ink} strokeWidth={3} />
        <circle cx={5} cy={98} r={4} fill={fill} stroke={ink} strokeWidth={3} />
      </g>
    );
  }
  return <path d="M22 66 L6 98 L40 70 Z" fill={fill} stroke={ink} strokeWidth={3} strokeLinejoin="round" />;
}

export const Bubbles: React.FC<{
  bubbles?: BubbleData[];
  frame?: number;
  fps?: number;
  anchors?: Record<string, {x: number; y: number}>;
  theme: {ink: string; accent: string; bg: string};
  format?: string;
}> = ({bubbles = [], frame = 0, fps = 30, anchors = {}, theme, format = '9:16'}) => {
  const list = (bubbles || []).slice(0, 2);
  if (!list.length) return null;
  const t = frame / fps;
  return (
    <div style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} aria-hidden="true">
      {list.map((b, i) => {
        const type = pickId(b.type, BUBBLE_TYPE_IDS, 'speech');
        const style = pickId(b.style, NARRATOR_STYLE_IDS, 'bar');
        const start = i * 0.35;
        const pop = spring({frame: frame - Math.round(start * fps), fps, config: {damping: 12, stiffness: 160}});
        const p = clamp01((t - start - 0.2) / Math.max(0.6, Math.min(3, b.text.length * 0.04)));
        const text = typed(b.text, p);
        const anchor = anchors[b.character] || Object.values(anchors)[0] || {x: 0.5, y: 0.4};

        if (type === 'narrator') {
          const base: React.CSSProperties = {position: 'absolute', left: '8%', right: '8%', bottom: format === '16:9' ? '9%' : '14%', fontFamily: 'sans-serif', fontWeight: 700, color: theme.ink, opacity: Math.min(1, pop * 1.6), transform: `translateY(${(1 - pop) * 18}px)`};
          if (style === 'card') {
            return <div key={i} style={{...base, left: '7%', right: 'auto', maxWidth: '62%', background: theme.bg, border: `3px solid ${theme.ink}`, borderRadius: 14, padding: '10px 16px', boxShadow: '0 8px 20px rgba(0,0,0,.18)'}}>{text}<span style={{opacity: 0.5}}>|</span></div>;
          }
          if (style === 'tape') {
            return <div key={i} style={{...base, left: '12%', right: 'auto', maxWidth: '70%', background: '#f7e7a1', color: '#2a251c', padding: '8px 18px', transform: `rotate(-1.4deg) translateY(${(1 - pop) * 18}px)`, boxShadow: '0 6px 14px rgba(0,0,0,.2)'}}>{text}<span style={{opacity: 0.5}}>|</span></div>;
          }
          return <div key={i} style={{...base, left: 0, right: 0, bottom: format === '16:9' ? '7%' : '12%', background: 'rgba(0,0,0,.62)', color: '#fff', padding: '10px 22px', borderLeft: `6px solid ${theme.accent}`}}>{text}<span style={{opacity: 0.5}}>|</span></div>;
        }

        const thought = type === 'thought';
        const bx = Math.min(0.72, Math.max(0.06, anchor.x - 0.12));
        const by = Math.max(0.08, anchor.y - 0.16);
        return (
          <div key={i} style={{position: 'absolute', left: `${bx * 100}%`, top: `${by * 100}%`, transform: `scale(${Math.max(0, pop)})`, transformOrigin: '0% 100%', maxWidth: format === '16:9' ? 320 : 230}}>
            <div style={{position: 'relative', background: thought ? '#fff' : '#fff', border: `3px solid ${theme.ink}`, borderRadius: thought ? 999 : 18, padding: '9px 14px', fontFamily: 'sans-serif', fontWeight: 700, fontSize: 20, lineHeight: 1.25, color: theme.ink, boxShadow: '0 6px 16px rgba(0,0,0,.16)'}}>
              {text}<span style={{opacity: 0.5}}>|</span>
            </div>
            <svg width={64} height={44} viewBox="0 0 64 44" style={{display: 'block', marginTop: -2, marginLeft: 12}}>
              <SpeechTail ink={theme.ink} fill="#fff" thought={thought} />
            </svg>
          </div>
        );
      })}
    </div>
  );
};
