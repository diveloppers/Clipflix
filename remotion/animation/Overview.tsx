import React from 'react';
import {spring} from 'remotion';
import {pickId, OVERVIEW_IDS, WORLD_REGION_IDS} from './vocab.mjs';
import {timelineLayout} from '../../lib/animationV2.mjs';

// Overview shots: an animated world map drawn from original stylized vector
// continents, a country highlight that fills in with dropping pins, a dated
// timeline with a travelling camera, and a wide-to-scene zoom.
//
// All motion is a pure function of `frame`, so frames are seek safe and
// deterministic. No external map tiles or assets are used.

export type OverviewData = {type: string; region: string; title: string; events: Array<{label: string; at: number}>};

const clamp01 = (n: number) => Math.max(0, Math.min(1, Number(n) || 0));
const smoother = (a: number, b: number, t: number) => {
  const x = clamp01((t - a) / Math.max(0.0001, b - a));
  return x * x * (3 - 2 * x);
};

// Stylized, deliberately non-literal continents. They read as a world map at a
// glance without copying any real map data.
const CONTINENTS: Record<string, {d: string; cx: number; cy: number}> = {
  north_america: {cx: 250, cy: 320, d: 'M150 250 Q210 200 300 225 Q340 250 320 300 Q300 330 310 370 Q290 410 250 400 Q220 380 205 340 Q170 320 150 250 Z'},
  south_america: {cx: 300, cy: 540, d: 'M270 430 Q330 420 340 470 Q335 530 315 585 Q300 640 275 610 Q255 560 265 505 Q255 460 270 430 Z'},
  europe: {cx: 505, cy: 270, d: 'M455 235 Q500 205 550 230 Q565 255 540 280 Q515 300 485 290 Q455 295 445 265 Q445 245 455 235 Z'},
  africa: {cx: 520, cy: 425, d: 'M470 330 Q530 310 580 340 Q600 390 580 450 Q565 520 525 560 Q490 540 480 490 Q460 430 470 330 Z'},
  asia: {cx: 675, cy: 300, d: 'M560 240 Q640 195 735 220 Q810 240 815 300 Q790 350 740 370 Q700 395 660 370 Q610 350 590 310 Q565 285 560 240 Z'},
  oceania: {cx: 800, cy: 520, d: 'M755 495 Q805 470 845 500 Q860 535 825 560 Q785 570 765 540 Q745 515 755 495 Z'},
  antarctica: {cx: 500, cy: 720, d: 'M180 700 Q500 665 820 700 Q840 735 800 755 Q500 780 200 755 Q160 735 180 700 Z'},
};

function WorldMap({region, fillP, ink, soft, accent}: {region: string; fillP: number; ink: string; soft: string; accent: string}) {
  return (
    <g>
      {Object.entries(CONTINENTS).map(([id, c]) => {
        const active = id === region;
        return (
          <g key={id}>
            <path d={c.d} fill={active ? accent : soft} opacity={active ? 0.18 + 0.55 * fillP : 0.32} stroke={ink} strokeWidth={active ? 4 : 2.5} strokeLinejoin="round" />
            {active ? <path d={c.d} fill={accent} opacity={0.6 * fillP} /> : null}
          </g>
        );
      })}
      <ellipse cx={500} cy={480} rx={430} ry={260} fill="none" stroke={ink} strokeWidth={2} opacity={0.18} strokeDasharray="6 10" />
    </g>
  );
}

function Pin({x, y, p, ink, accent}: {x: number; y: number; p: number; ink: string; accent: string}) {
  if (p <= 0) return null;
  const drop = 1 - Math.pow(1 - clamp01(p), 3);
  const yy = y - 90 * drop;
  return (
    <g opacity={Math.min(1, p * 2)}>
      <circle cx={x} cy={y + 4} r={10 * drop} fill="rgba(0,0,0,.18)" />
      <path d={`M${x} ${yy} Q${x - 15} ${yy - 26} ${x} ${yy - 34} Q${x + 15} ${yy - 26} ${x} ${yy} Z`} fill={accent} stroke={ink} strokeWidth={2} />
      <circle cx={x} cy={yy - 22} r={5} fill="#fff" opacity={0.85} />
    </g>
  );
}

function Timeline({events, p, ink, accent, soft}: {events: Array<{label: string; at: number}>; p: number; ink: string; accent: string; soft: string}) {
  const marks = timelineLayout(events);
  if (!marks.length) return null;
  const y = 560;
  const x0 = 120;
  const x1 = 880;
  const focus = x0 + (x1 - x0) * clamp01(p);
  return (
    <g>
      <line x1={x0} y1={y} x2={x1} y2={y} stroke={ink} strokeWidth={5} strokeLinecap="round" opacity={0.55} />
      <line x1={x0} y1={y} x2={x0 + (x1 - x0) * clamp01(p)} y2={y} stroke={accent} strokeWidth={7} strokeLinecap="round" />
      {marks.map((m, i) => {
        const appear = clamp01((p * marks.length - i) * 1.6);
        if (appear <= 0) return null;
        const x = x0 + (x1 - x0) * m.x;
        const up = i % 2 === 0;
        return (
          <g key={i} opacity={appear}>
            <circle cx={x} cy={y} r={9 + 5 * (m.x === marks[marks.length - 1].x ? 1 : 0)} fill={ink} />
            <line x1={x} y1={up ? y - 12 : y + 12} x2={x} y2={up ? y - 42 : y + 42} stroke={ink} strokeWidth={3} opacity={0.5} />
            <text x={x} y={up ? y - 52 : y + 62} textAnchor="middle" fontSize={26} fontWeight={800} fill={ink}>{m.label.slice(0, 16)}</text>
            <text x={x} y={up ? y - 78 : y + 88} textAnchor="middle" fontSize={18} fill={soft}>{String(m.at).slice(0, 8)}</text>
          </g>
        );
      })}
      {/* travelling camera viewfinder */}
      <g transform={`translate(${focus} ${y})`} opacity={0.9}>
        <rect x={-58} y={-72} width={116} height={144} rx={14} fill="none" stroke={accent} strokeWidth={4} strokeDasharray="10 8" />
        <path d="M0 -84 L0 -72 M0 72 L0 84 M-70 0 L-58 0 M58 0 L70 0" stroke={accent} strokeWidth={4} strokeLinecap="round" />
      </g>
    </g>
  );
}

export const OverviewShot: React.FC<{
  overview?: OverviewData | null;
  frame?: number;
  fps?: number;
  durationInFrames?: number;
  theme: {ink: string; accent: string; muted: string};
  opacity?: number;
}> = ({overview, frame = 0, fps = 30, durationInFrames = 150, theme, opacity = 1}) => {
  if (!overview || typeof overview !== 'object') return null;
  const type = pickId(overview.type, OVERVIEW_IDS, 'world_map');
  const region = pickId(overview.region, WORLD_REGION_IDS, 'europe');
  const p = clamp01(frame / Math.max(1, durationInFrames - 1));
  const fillP = smoother(0.15, 0.6, p);

  if (type === 'timeline') {
    return (
      <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} opacity={opacity} aria-hidden="true">
        {overview.title ? <text x={500} y={180} textAnchor="middle" fontSize={44} fontWeight={900} fill={theme.ink}>{overview.title.slice(0, 28)}</text> : null}
        <Timeline events={overview.events} p={p} ink={theme.ink} accent={theme.accent} soft={theme.muted} />
      </svg>
    );
  }

  const zoom = type === 'zoom_into_scene';
  const scale = zoom ? 1 + 2.2 * smoother(0.25, 1, p) : 1;
  const fade = zoom ? 1 - smoother(0.62, 1, p) : 1;
  const cont = CONTINENTS[region] || CONTINENTS.europe;
  return (
    <svg viewBox="0 0 1000 1000" width="100%" height="100%" style={{position: 'absolute', inset: 0, pointerEvents: 'none'}} opacity={opacity} aria-hidden="true">
      <defs>
        <radialGradient id="ov-vignette" cx="50%" cy="50%" r="70%">
          <stop offset="0%" stopColor={theme.ink} stopOpacity={0} />
          <stop offset="100%" stopColor={theme.ink} stopOpacity={0.12} />
        </radialGradient>
      </defs>
      <g transform={`translate(500 500) scale(${scale}) translate(-500 -500)`} opacity={fade}>
        <WorldMap region={region} fillP={fillP} ink={theme.ink} soft={theme.muted} accent={theme.accent} />
        {type === 'country_highlight' ? (
          <g>
            {[0, 1, 2].map((i) => {
              const pp = spring({frame: frame - Math.round(fps * (0.35 + i * 0.18)), fps, config: {damping: 12, stiffness: 130}});
              const angle = (i / 3) * Math.PI * 2;
              return <Pin key={i} x={cont.cx + Math.cos(angle) * 30} y={cont.cy + Math.sin(angle) * 20} p={pp} ink={theme.ink} accent={theme.accent} />;
            })}
          </g>
        ) : null}
      </g>
      <rect width={1000} height={1000} fill="url(#ov-vignette)" />
      {overview.title ? <text x={500} y={920} textAnchor="middle" fontSize={40} fontWeight={900} fill={theme.ink} opacity={1 - (zoom ? smoother(0.4, 0.8, p) : 0)}>{overview.title.slice(0, 28)}</text> : null}
    </svg>
  );
};
