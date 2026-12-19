import React from 'react';
import {interpolate} from 'remotion';
import {pickId, CAMERA_MOVE_IDS, TRANSITION_IDS, TEXT_ANIMATIONS, CHART_TYPES, CALLOUT_TYPES} from './vocab.mjs';

const clamp01 = (n: number) => Math.max(0, Math.min(1, Number(n) || 0));

export type CameraProps = {
  move?: string;
  progress?: number;
  frame?: number;
  focusX?: number;
  children: React.ReactNode;
};

// Camera moves are pure transforms: zoom, pan, follow, shake, tilt.
export const Camera: React.FC<CameraProps> = ({move, progress = 0, frame = 0, focusX = 0.5, children}) => {
  const id = pickId(move, CAMERA_MOVE_IDS, 'static');
  const p = clamp01(progress);
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let rotate = 0;
  if (id === 'zoom_in') scale = 1 + 0.18 * p;
  else if (id === 'zoom_out') scale = 1.18 - 0.18 * p;
  else if (id === 'pan_left') { scale = 1.08; tx = (0.5 - p) * 6; }
  else if (id === 'pan_right') { scale = 1.08; tx = (p - 0.5) * 6; }
  else if (id === 'follow') { scale = 1.06; tx = (0.5 - focusX) * 10; ty = Math.sin(p * Math.PI) * -1.5; }
  else if (id === 'shake') { const s = Math.sin(frame * 1.7) * Math.cos(frame * 2.3); tx = s * 0.9; ty = Math.cos(frame * 2.1) * 0.7; rotate = s * 0.5; }
  else if (id === 'tilt') { rotate = -2 + 4 * p; scale = 1.04; }
  return (
    <div style={{position: 'absolute', inset: 0, overflow: 'hidden'}}>
      <div style={{position: 'absolute', inset: 0, transform: `translate(${tx}% , ${ty}%) scale(${scale}) rotate(${rotate}deg)`, transformOrigin: '50% 60%'}}>
        {children}
      </div>
    </div>
  );
};

// Enter transition style for a scene. `p` is 0..1 over the transition window.
export function transitionStyle(type: string, p: number): React.CSSProperties {
  const id = pickId(type, TRANSITION_IDS, 'fade');
  const t = clamp01(p);
  const eased = 1 - Math.pow(1 - t, 3);
  if (id === 'cut') return {};
  if (id === 'fade') return {opacity: eased};
  if (id === 'wipe') return {clipPath: `inset(0 ${Math.round((1 - eased) * 100)}% 0 0)`};
  if (id === 'push') return {transform: `translateX(${(1 - eased) * 100}%)`};
  if (id === 'iris') return {clipPath: `circle(${Math.round(eased * 78)}% at 50% 50%)`};
  if (id === 'slide') return {transform: `translateY(${(1 - eased) * 100}%)`};
  if (id === 'zoom_through') return {transform: `scale(${0.6 + eased * 0.4})`, opacity: eased};
  if (id === 'glitch') {
    const jitter = t < 1 ? Math.sin(t * 90) * (1 - t) * 14 : 0;
    return {transform: `translateX(${jitter}px)`, opacity: eased, filter: t < 1 ? 'hue-rotate(18deg)' : 'none'};
  }
  return {};
}

export type TextOverlay = {text: string; style: string; atWord: number};

export const KineticText: React.FC<{
  items?: TextOverlay[];
  activeWord?: number;
  frame?: number;
  theme: {ink: string; accent: string};
}> = ({items = [], activeWord = 0, frame = 0, theme}) => {
  const shown = (items || []).filter((it) => activeWord >= (Number(it.atWord) || 0));
  if (!shown.length) return null;
  return (
    <div style={{position: 'absolute', left: '10%', right: '10%', top: '12%', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center'}}>
      {shown.map((it, i) => {
        const style = pickId(it.style, TEXT_ANIMATIONS, 'pop');
        const chars = Math.max(0, Math.min(it.text.length, Math.round(it.text.length * clamp01((frame - i * 3) / 14))));
        if (style === 'typewriter') {
          return <div key={i} style={{fontFamily: 'sans-serif', fontWeight: 800, fontSize: 44, color: theme.ink, background: '#ffffffdd', padding: '8px 16px', borderRadius: 10}}>{it.text.slice(0, chars)}<span style={{opacity: 0.6}}>|</span></div>;
        }
        if (style === 'word') {
          const words = it.text.split(/\s+/);
          const n = Math.min(words.length, Math.max(1, Math.floor((frame - i * 3) / 4)));
          return <div key={i} style={{fontFamily: 'sans-serif', fontWeight: 850, fontSize: 44, color: theme.ink, textAlign: 'center'}}>{words.slice(0, n).join(' ')}</div>;
        }
        const pop = clamp01((frame - i * 3) / 9);
        return (
          <div key={i} style={{transform: `scale(${0.7 + pop * 0.3})`, opacity: pop, fontFamily: 'sans-serif', fontWeight: 900, fontSize: 46, color: theme.ink, textAlign: 'center', textShadow: '0 2px 0 #fff'}}>
            {it.text}
          </div>
        );
      })}
    </div>
  );
};

export type ChartData = {type: string; title: string; values: Array<{label: string; value: number}>} | null;

const BARS_COLORS = ['#ff6b6b', '#ffb703', '#48cae4', '#38b000', '#7b61ff', '#f15bb5', '#e9c46a', '#90e0ef'];

export const Chart: React.FC<{chart: ChartData; progress?: number; theme: {ink: string; accent: string; bg: string}}> = ({chart, progress = 0, theme}) => {
  if (!chart || !Array.isArray(chart.values) || !chart.values.length) return null;
  const type = pickId(chart.type, CHART_TYPES, 'bar');
  const values = chart.values.slice(0, 8);
  const max = Math.max(1, ...values.map((v) => Math.abs(Number(v.value) || 0)));
  const p = clamp01(progress);
  const W = 520;
  const H = 300;
  return (
    <div style={{position: 'absolute', right: '6%', top: '20%', width: '44%', background: theme.bg, border: `3px solid ${theme.ink}`, borderRadius: 16, padding: 14, boxShadow: '0 10px 24px rgba(0,0,0,.18)'}}>
      {chart.title ? <div style={{fontFamily: 'sans-serif', fontWeight: 800, fontSize: 22, color: theme.ink, marginBottom: 8}}>{chart.title}</div> : null}
      {type === 'counter' ? (
        <div style={{fontFamily: 'sans-serif', fontSize: 76, fontWeight: 900, color: theme.accent, textAlign: 'center', padding: '24px 0'}}>
          {Math.round((Number(values[0].value) || 0) * p)}
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%">
          {type === 'bar' && values.map((v, i) => {
            const bw = W / values.length;
            const h = (Math.abs(v.value) / max) * (H - 70) * p;
            return (
              <g key={i}>
                <rect x={i * bw + bw * 0.2} y={H - 40 - h} width={bw * 0.6} height={h} rx={6} fill={BARS_COLORS[i % BARS_COLORS.length]} />
                <text x={i * bw + bw / 2} y={H - 20} textAnchor="middle" fontSize={18} fill={theme.ink}>{v.label.slice(0, 8)}</text>
                <text x={i * bw + bw / 2} y={H - 48 - h} textAnchor="middle" fontSize={16} fontWeight={700} fill={theme.ink}>{v.value}</text>
              </g>
            );
          })}
          {type === 'line' && (() => {
            const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * (W - 40) + 20},${H - 40 - (Math.abs(v.value) / max) * (H - 90) * p}`);
            return <><polyline points={pts.join(' ')} fill="none" stroke={theme.accent} strokeWidth={5} strokeLinejoin="round" />{pts.map((pt, i) => { const [x, y] = pt.split(','); return <circle key={i} cx={x} cy={y} r={6} fill={theme.accent} />; })}</>;
          })()}
          {type === 'pie' && (() => {
            const total = values.reduce((n, v) => n + Math.abs(Number(v.value) || 0), 0) || 1;
            let acc = 0;
            const cx = W / 2; const cy = H / 2 - 10; const r = 100;
            return <>{values.map((v, i) => {
              const a0 = (acc / total) * Math.PI * 2 - Math.PI / 2;
              acc += Math.abs(Number(v.value) || 0);
              const a1 = (acc / total) * Math.PI * 2 - Math.PI / 2;
              const large = a1 - a0 > Math.PI ? 1 : 0;
              const d = `M${cx} ${cy} L${cx + Math.cos(a0) * r} ${cy + Math.sin(a0) * r} A${r} ${r} 0 ${large} 1 ${cx + Math.cos(a1) * r} ${cy + Math.sin(a1) * r} Z`;
              return <path key={i} d={d} fill={BARS_COLORS[i % BARS_COLORS.length]} opacity={0.4 + 0.6 * p} />;
            })}</>;
          })()}
        </svg>
      )}
    </div>
  );
};

export type CalloutData = {type: string; x: number; y: number; label: string};

export const Callouts: React.FC<{callouts?: CalloutData[]; theme: {ink: string; accent: string}; appear?: number}> = ({callouts = [], theme, appear = 1}) => {
  const list = (callouts || []).slice(0, 3);
  if (!list.length) return null;
  return (
    <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} aria-hidden="true">
      {list.map((c, i) => {
        const type = pickId(c.type, CALLOUT_TYPES, 'arrow');
        const x = clamp01(c.x) * 1000;
        const y = clamp01(c.y) * 1000;
        const o = clamp01(appear) * (1 - i * 0.1);
        if (type === 'highlight') return <g key={i} opacity={o}><rect x={x - 90} y={y - 44} width={180} height={88} rx={16} fill={theme.accent} opacity={0.3} /><rect x={x - 90} y={y - 44} width={180} height={88} rx={16} fill="none" stroke={theme.accent} strokeWidth={6} /></g>;
        if (type === 'circle') return <g key={i} opacity={o}><ellipse cx={x} cy={y} rx={96} ry={70} fill="none" stroke={theme.accent} strokeWidth={8} strokeDasharray="18 12" /></g>;
        return (
          <g key={i} opacity={o}>
            <path d={`M${x - 130} ${y - 110} Q ${x - 70} ${y - 80} ${x} ${y}`} fill="none" stroke={theme.ink} strokeWidth={7} strokeLinecap="round" />
            <path d={`M${x - 12} ${y - 18} L${x} ${y} L${x - 22} ${y - 4}`} fill="none" stroke={theme.ink} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
            {c.label ? <text x={x - 150} y={y - 124} textAnchor="end" fontSize={30} fontWeight={800} fill={theme.ink}>{c.label.slice(0, 24)}</text> : null}
          </g>
        );
      })}
    </svg>
  );
};

export const cameraProgress = (frame: number, durationInFrames: number) => interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
