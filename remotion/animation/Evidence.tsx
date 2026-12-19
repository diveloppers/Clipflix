import React from 'react';
import {spring} from 'remotion';
import {pickId, EVIDENCE_IDS} from './vocab.mjs';

// Evidence cards: newspaper clipping, document with highlighted lines, sticky
// note, photo frame (empty frame with a drawn icon), letter and poster. Each
// slides or drops in with a slight rotation and a drop shadow.
// Deterministic: rotation and timing come from the index, never the clock.

export type EvidenceData = {type: string; title: string; lines: string[]};

const ROTATION: Record<string, number> = {newspaper: -2.2, document: 1.4, sticky_note: -3.5, photo_frame: 2.4, letter: -1.2, poster: 1.8};

function PaperLines({lines, ink, accent, wide = false}: {lines: string[]; ink: string; accent: string; wide?: boolean}) {
  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: 5}}>
      {(lines.length ? lines : ['', '', '']).slice(0, 4).map((line, i) => (
        <div key={i} style={{position: 'relative', height: 10, width: wide ? '100%' : `${92 - i * 9}%`}}>
          <div style={{position: 'absolute', inset: 0, background: ink, opacity: line ? 0.08 : 0.06, borderRadius: 3}} />
          {i === 1 ? <div style={{position: 'absolute', left: -3, right: 8, top: 1, bottom: 1, background: accent, opacity: 0.35, borderRadius: 2}} /> : null}
          {line ? <div style={{position: 'absolute', inset: 0, fontSize: 9, lineHeight: '10px', color: ink, fontWeight: 600, overflow: 'hidden', whiteSpace: 'nowrap'}}>{line}</div> : null}
        </div>
      ))}
    </div>
  );
}

function DrawnPhoto({ink, accent}: {ink: string; accent: string}) {
  return (
    <svg viewBox="0 0 100 70" width="100%" height="100%" aria-hidden="true">
      <rect x={4} y={4} width={92} height={62} rx={3} fill="none" stroke={ink} strokeWidth={2} opacity={0.4} />
      <circle cx={72} cy={22} r={8} fill={accent} opacity={0.8} />
      <path d="M8 58 L34 30 L52 48 L64 36 L92 58 Z" fill={ink} opacity={0.25} />
      <path d="M8 58 L34 34 L50 50 L63 38 L92 58" fill="none" stroke={ink} strokeWidth={2} opacity={0.5} />
    </svg>
  );
}

export const Evidence: React.FC<{
  evidence?: EvidenceData[];
  frame?: number;
  fps?: number;
  theme: {ink: string; accent: string; bg: string};
  format?: string;
}> = ({evidence = [], frame = 0, fps = 30, theme, format = '9:16'}) => {
  const list = (evidence || []).slice(0, 2);
  if (!list.length) return null;
  const portrait = format !== '16:9';
  return (
    <div style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} aria-hidden="true">
      {list.map((e, i) => {
        const type = pickId(e.type, EVIDENCE_IDS, 'sticky_note');
        const enter = spring({frame: frame - Math.round(fps * (0.15 + i * 0.25)), fps, config: {damping: 14, stiffness: 120}});
        const rot = (ROTATION[type] || 0) + Math.sin(i) * 0.6;
        const width = portrait ? (format === '1:1' ? 300 : 290) : 330;
        const top = portrait ? 170 + i * 210 : 150 + i * 190;
        const left = portrait ? 24 : 40 + i * 60;
        const common: React.CSSProperties = {
          position: 'absolute', left, top, width,
          transform: `translateY(${(1 - enter) * -36}px) rotate(${rot}deg)`,
          opacity: Math.min(1, enter * 1.8),
          boxShadow: '0 12px 26px rgba(0,0,0,.22)',
          color: theme.ink,
          fontFamily: 'sans-serif',
        };
        if (type === 'newspaper') {
          return (
            <div key={i} style={{...common, background: '#f3efe4', border: `2px solid ${theme.ink}`, padding: 10}}>
              <div style={{textAlign: 'center', fontWeight: 900, fontSize: 15, letterSpacing: 1, borderBottom: `3px double ${theme.ink}`, paddingBottom: 3, marginBottom: 6}}>THE DAILY CLIP</div>
              <div style={{fontWeight: 900, fontSize: 16, lineHeight: 1.1, marginBottom: 5}}>{e.title || 'A headline from the story'}</div>
              <PaperLines lines={e.lines} ink={theme.ink} accent={theme.accent} wide />
            </div>
          );
        }
        if (type === 'document') {
          return (
            <div key={i} style={{...common, background: '#fff', border: `2px solid ${theme.ink}`, borderRadius: 4, padding: 12}}>
              <div style={{fontWeight: 800, fontSize: 13, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.6}}>{e.title || 'Document'}</div>
              <PaperLines lines={e.lines} ink={theme.ink} accent={theme.accent} wide />
              <div style={{height: 8}} />
              <PaperLines lines={['', '']} ink={theme.ink} accent={theme.accent} wide />
            </div>
          );
        }
        if (type === 'sticky_note') {
          return (
            <div key={i} style={{...common, background: '#ffe98a', padding: 12, width: width * 0.8, minHeight: 120}}>
              <div style={{fontWeight: 900, fontSize: 15, marginBottom: 6}}>{e.title || 'Remember!'}</div>
              {(e.lines.length ? e.lines : ['', '']).slice(0, 3).map((l, k) => <div key={k} style={{fontSize: 11, fontWeight: 600, opacity: 0.8, marginBottom: 4}}>{l || '\u00a0'}</div>)}
            </div>
          );
        }
        if (type === 'photo_frame') {
          return (
            <div key={i} style={{...common, background: '#fff', padding: 10, border: `3px solid ${theme.ink}`}}>
              <div style={{height: 130, background: '#f4f1ea', border: `1px solid ${theme.ink}22`}}><DrawnPhoto ink={theme.ink} accent={theme.accent} /></div>
              <div style={{textAlign: 'center', fontSize: 11, fontWeight: 700, marginTop: 6, opacity: 0.75}}>{e.title || 'Photo'}</div>
            </div>
          );
        }
        if (type === 'letter') {
          return (
            <div key={i} style={{...common, background: '#fdf8ec', border: `1px solid ${theme.ink}55`, padding: 14}}>
              <div style={{position: 'absolute', right: 10, top: 10, width: 34, height: 40, border: `2px dashed ${theme.ink}`, opacity: 0.6}} />
              <div style={{fontSize: 12, fontWeight: 700, marginBottom: 8}}>{e.title || 'Dear reader,'}</div>
              <PaperLines lines={e.lines} ink={theme.ink} accent={theme.accent} wide />
              <div style={{marginTop: 10, fontSize: 11, fontStyle: 'italic', opacity: 0.7}}>With thanks</div>
            </div>
          );
        }
        return (
          <div key={i} style={{...common, background: theme.accent, border: `4px solid ${theme.ink}`, padding: 16, textAlign: 'center'}}>
            <div style={{fontSize: 10, fontWeight: 800, letterSpacing: 2, opacity: 0.7}}>PRESENTS</div>
            <div style={{fontWeight: 900, fontSize: 24, lineHeight: 1.05, margin: '6px 0 8px'}}>{e.title || 'The Big Story'}</div>
            {(e.lines.length ? e.lines : ['']).slice(0, 2).map((l, k) => <div key={k} style={{fontSize: 10, fontWeight: 700, opacity: 0.8}}>{l}</div>)}
            <div style={{marginTop: 8, fontSize: 18}}>✦</div>
          </div>
        );
      })}
    </div>
  );
};
