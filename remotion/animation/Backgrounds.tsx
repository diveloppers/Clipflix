import React from 'react';
import {pickId, BACKGROUND_IDS} from './vocab.mjs';

export type BackgroundTheme = {bg: string; ink: string; accent: string; muted: string; dark?: boolean};

const GROUND = 780;
const W = 1000;
const H = 1000;

// 12 original procedural SVG backgrounds. Layers move at different speeds for
// parallax: `p` is 0..1 across the scene. No external images or assets.
export const Background: React.FC<{id?: string; p?: number; theme: BackgroundTheme}> = ({id, p = 0, theme}) => {
  const bg = pickId(id, BACKGROUND_IDS, 'whiteboard');
  const t = Math.max(0, Math.min(1, Number(p) || 0));
  const drift = (amp: number) => (t - 0.5) * amp;
  const line = theme.ink;
  const accent = theme.accent;
  const soft = theme.muted;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width={W} height={H} fill={theme.bg} />
      {bg === 'whiteboard' && (
        <g>
          <rect x={40} y={40} width={W - 80} height={H - 160} rx={18} fill="none" stroke={soft} strokeWidth={6} opacity={0.5} />
          <line x1={70} y1={H - 120} x2={W - 70} y2={H - 120} stroke={soft} strokeWidth={4} opacity={0.35} />
          <g transform={`translate(${drift(30)} 0)`} opacity={0.28}>
            <path d="M160 300 Q 260 210 360 300 T 560 300" fill="none" stroke={accent} strokeWidth={9} strokeLinecap="round" />
            <circle cx={700} cy={260} r={60} fill="none" stroke={accent} strokeWidth={7} />
            <path d="M640 380 L 780 380 M 640 420 L 740 420" stroke={accent} strokeWidth={8} strokeLinecap="round" />
          </g>
        </g>
      )}
      {bg === 'room' && (
        <g>
          <rect x={0} y={0} width={W} height={GROUND} fill={theme.bg} />
          <rect x={0} y={GROUND} width={W} height={H - GROUND} fill={soft} opacity={0.18} />
          <g transform={`translate(${drift(16)} 0)`}>
            <rect x={120} y={260} width={220} height={300} rx={10} fill={soft} opacity={0.25} stroke={line} strokeWidth={5} />
            <line x1={230} y1={260} x2={230} y2={560} stroke={line} strokeWidth={5} />
            <line x1={120} y1={410} x2={340} y2={410} stroke={line} strokeWidth={5} />
            <rect x={640} y={430} width={260} height={340} rx={20} fill={accent} opacity={0.25} stroke={line} strokeWidth={5} />
            <rect x={690} y={500} width={160} height={90} rx={14} fill={accent} opacity={0.5} />
            <rect x={720} y={610} width={100} height={70} rx={10} fill={soft} opacity={0.4} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={5} opacity={0.5} />
        </g>
      )}
      {bg === 'office' && (
        <g>
          <rect x={0} y={GROUND} width={W} height={H - GROUND} fill={soft} opacity={0.16} />
          <g transform={`translate(${drift(20)} 0)`}>
            <rect x={100} y={330} width={360} height={220} rx={12} fill={accent} opacity={0.18} stroke={line} strokeWidth={5} />
            <rect x={140} y={360} width={120} height={80} rx={8} fill={accent} opacity={0.45} />
            <rect x={290} y={360} width={130} height={80} rx={8} fill={accent} opacity={0.3} />
            <rect x={580} y={500} width={340} height={280} rx={16} fill={soft} opacity={0.28} stroke={line} strokeWidth={5} />
            <line x1={640} y1={560} x2={860} y2={560} stroke={line} strokeWidth={6} opacity={0.5} />
            <line x1={640} y1={610} x2={820} y2={610} stroke={line} strokeWidth={6} opacity={0.35} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={5} opacity={0.5} />
        </g>
      )}
      {bg === 'street' && (
        <g>
          <rect x={0} y={0} width={W} height={520} fill={theme.bg} />
          <g transform={`translate(${drift(28)} 0)`} opacity={0.55}>
            {[80, 240, 420, 620, 800].map((x, i) => <rect key={x} x={x} y={240 + (i % 3) * 40} width={130} height={300} rx={8} fill={soft} opacity={0.5} />)}
          </g>
          <rect x={0} y={520} width={W} height={H - 520} fill={soft} opacity={0.22} />
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={6} opacity={0.5} />
          {[120, 320, 520, 720, 920].map((x) => <rect key={x} x={x + drift(40)} y={GROUND - 70} width={10} height={70} rx={5} fill={line} opacity={0.35} />)}
          <g transform={`translate(${700 - drift(60)} 0)`}>
            <rect x={0} y={640} width={180} height={80} rx={20} fill={accent} opacity={0.55} />
            <circle cx={40} cy={730} r={22} fill={line} opacity={0.6} />
            <circle cx={140} cy={730} r={22} fill={line} opacity={0.6} />
          </g>
        </g>
      )}
      {bg === 'city_skyline' && (
        <g>
          <g transform={`translate(${drift(20)} 0)`} opacity={0.35}>
            {[40, 160, 300, 430, 560, 700, 830].map((x, i) => <rect key={x} x={x} y={280 + (i % 4) * 50} width={110} height={500} rx={6} fill={soft} />)}
          </g>
          <g transform={`translate(${drift(55)} 0)`} opacity={0.6}>
            {[20, 190, 360, 520, 680, 850].map((x, i) => (
              <g key={x}>
                <rect x={x} y={400 + (i % 3) * 60} width={150} height={380} rx={6} fill={line} opacity={0.22} />
                {[0, 1, 2, 3, 4].map((r) => [0, 1, 2].map((c) => <rect key={`${r}-${c}`} x={x + 22 + c * 38} y={430 + (i % 3) * 60 + r * 55} width={18} height={24} rx={3} fill={accent} opacity={(r + c + i) % 3 ? 0.25 : 0.7} />))}
              </g>
            ))}
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={6} opacity={0.45} />
        </g>
      )}
      {bg === 'forest' && (
        <g>
          <rect x={0} y={0} width={W} height={H} fill={theme.bg} />
          <g transform={`translate(${drift(18)} 0)`} opacity={0.35}>
            {[100, 300, 500, 700, 900].map((x, i) => <rect key={x} x={x} y={300 + (i % 3) * 40} width={40} height={500} fill={soft} />)}
          </g>
          <g transform={`translate(${drift(40)} 0)`}>
            {[60, 250, 460, 670, 860].map((x, i) => (
              <g key={x}>
                <rect x={x} y={430 + (i % 2) * 50} width={30} height={360} fill={line} opacity={0.4} />
                <circle cx={x + 15} cy={390 + (i % 2) * 50} r={110} fill={accent} opacity={0.16 + (i % 3) * 0.05} />
                <circle cx={x - 40} cy={430 + (i % 2) * 50} r={70} fill={accent} opacity={0.13} />
              </g>
            ))}
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={6} opacity={0.4} />
        </g>
      )}
      {bg === 'space' && (
        <g>
          <rect width={W} height={H} fill={theme.dark ? '#070713' : '#0b1026'} />
          {Array.from({length: 70}).map((_, i) => {
            const x = (i * 137.5) % W;
            const y = (i * 89.3) % 700;
            return <circle key={i} cx={x + drift((i % 5) * 3)} cy={y} r={(i % 4) === 0 ? 3 : 1.6} fill="#fff" opacity={0.4 + (i % 5) * 0.12} />;
          })}
          <circle cx={760 - drift(30)} cy={230} r={120} fill={accent} opacity={0.22} />
          <circle cx={760 - drift(30)} cy={230} r={90} fill={accent} opacity={0.3} />
          <g transform={`translate(${220 + drift(50)} 0)`}>
            <ellipse cx={0} cy={0} rx={120} ry={28} fill="none" stroke={soft} strokeWidth={10} opacity={0.5} transform="rotate(-18)" />
            <circle cx={0} cy={0} r={80} fill={accent} opacity={0.5} />
            <circle cx={-20} cy={-18} r={24} fill={theme.bg} opacity={0.25} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={4} opacity={0.15} />
        </g>
      )}
      {bg === 'stage' && (
        <g>
          <rect x={0} y={0} width={W} height={H} fill={theme.bg} />
          <path d={`M0 0 L 120 0 L 120 ${GROUND} L 0 ${GROUND} Z`} fill={line} opacity={0.25} />
          <path d={`M${W} 0 L ${W - 120} 0 L ${W - 120} ${GROUND} L ${W} ${GROUND} Z`} fill={line} opacity={0.25} />
          <path d="M0 0 Q 500 260 1000 0" fill={accent} opacity={0.16} />
          <ellipse cx={500} cy={GROUND + 40} rx={430} ry={70} fill={accent} opacity={0.25} />
          <g transform={`translate(${drift(22)} 0)`}>
            <circle cx={500} cy={120} r={90} fill={accent} opacity={0.3} />
            <circle cx={500} cy={120} r={55} fill={accent} opacity={0.45} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={6} opacity={0.5} />
        </g>
      )}
      {bg === 'classroom' && (
        <g>
          <rect x={0} y={0} width={W} height={GROUND} fill={theme.bg} />
          <g transform={`translate(${drift(18)} 0)`}>
            <rect x={180} y={120} width={640} height={330} rx={12} fill={soft} opacity={0.18} stroke={line} strokeWidth={8} />
            <line x1={230} y1={210} x2={600} y2={210} stroke={accent} strokeWidth={8} opacity={0.5} strokeLinecap="round" />
            <line x1={230} y1={270} x2={520} y2={270} stroke={accent} strokeWidth={8} opacity={0.35} strokeLinecap="round" />
            <path d="M640 330 Q 700 260 760 330" fill="none" stroke={accent} strokeWidth={8} opacity={0.45} strokeLinecap="round" />
          </g>
          <rect x={0} y={GROUND} width={W} height={H - GROUND} fill={soft} opacity={0.16} />
          {[120, 380, 640].map((x) => <rect key={x} x={x} y={GROUND - 10} width={200} height={16} rx={6} fill={line} opacity={0.3} />)}
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={5} opacity={0.4} />
        </g>
      )}
      {bg === 'kitchen' && (
        <g>
          <rect x={0} y={0} width={W} height={GROUND} fill={theme.bg} />
          <g transform={`translate(${drift(14)} 0)`}>
            <rect x={80} y={GROUND - 180} width={380} height={180} rx={10} fill={soft} opacity={0.35} stroke={line} strokeWidth={5} />
            <rect x={560} y={GROUND - 230} width={360} height={230} rx={10} fill={accent} opacity={0.18} stroke={line} strokeWidth={5} />
            <circle cx={710} cy={GROUND - 120} r={60} fill={line} opacity={0.25} />
            <circle cx={710} cy={GROUND - 120} r={40} fill={accent} opacity={0.35} />
            <rect x={130} y={GROUND - 230} width={90} height={50} rx={8} fill={accent} opacity={0.4} />
            <rect x={260} y={GROUND - 230} width={90} height={50} rx={8} fill={accent} opacity={0.3} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={5} opacity={0.45} />
        </g>
      )}
      {bg === 'desert' && (
        <g>
          <rect x={0} y={0} width={W} height={H} fill={theme.bg} />
          <circle cx={760 - drift(14)} cy={220} r={110} fill={accent} opacity={0.55} />
          <g transform={`translate(${drift(30)} 0)`}>
            <path d={`M-50 ${GROUND} Q 200 520 480 ${GROUND} Z`} fill={soft} opacity={0.45} />
            <path d={`M420 ${GROUND} Q 700 480 1050 ${GROUND} Z`} fill={soft} opacity={0.3} />
          </g>
          <g transform={`translate(${drift(55)} 0)`}>
            <path d={`M-20 ${GROUND} Q 260 640 540 ${GROUND} Z`} fill={accent} opacity={0.25} />
            <path d={`M520 ${GROUND} Q 780 620 1030 ${GROUND} Z`} fill={accent} opacity={0.18} />
            <rect x={840} y={GROUND - 180} width={26} height={180} fill={line} opacity={0.35} />
            <path d={`M830 ${GROUND - 150} Q 810 ${GROUND - 190} 844 ${GROUND - 190} Q 868 ${GROUND - 186} 856 ${GROUND - 150}`} fill={line} opacity={0.35} />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={5} opacity={0.4} />
        </g>
      )}
      {bg === 'abstract_gradient' && (
        <g>
          <defs>
            <radialGradient id="ag1" cx="30%" cy="20%" r="80%">
              <stop offset="0%" stopColor={accent} stopOpacity={0.55} />
              <stop offset="100%" stopColor={theme.bg} stopOpacity={1} />
            </radialGradient>
            <radialGradient id="ag2" cx="80%" cy="80%" r="70%">
              <stop offset="0%" stopColor={soft} stopOpacity={0.5} />
              <stop offset="100%" stopColor={theme.bg} stopOpacity={0} />
            </radialGradient>
          </defs>
          <rect width={W} height={H} fill="url(#ag1)" />
          <rect width={W} height={H} fill="url(#ag2)" />
          <g transform={`translate(${drift(50)} 0)`} opacity={0.4}>
            <circle cx={220} cy={300} r={160} fill="none" stroke={accent} strokeWidth={12} />
            <circle cx={780} cy={540} r={220} fill="none" stroke={soft} strokeWidth={10} />
            <rect x={400} y={200} width={220} height={220} rx={40} fill="none" stroke={accent} strokeWidth={10} transform="rotate(18 510 310)" />
          </g>
          <line x1={0} y1={GROUND} x2={W} y2={GROUND} stroke={line} strokeWidth={4} opacity={0.2} />
        </g>
      )}
      {/* ground line for every scene */}
      <line x1={0} y1={GROUND + 2} x2={W} y2={GROUND + 2} stroke={line} strokeWidth={3} opacity={0.25} />
    </svg>
  );
};

export const GROUND_Y = GROUND;
