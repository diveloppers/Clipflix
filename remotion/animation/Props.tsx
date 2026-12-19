import React from 'react';
import {pickId, PROP_IDS} from './vocab.mjs';

// 40 original SVG props on a 100x100 canvas. Pure shapes, no external assets.
export const Prop: React.FC<{id?: string; color?: string; ink?: string; scale?: number}> = ({id, color = '#ffb703', ink = '#22212b', scale = 1}) => {
  const p = pickId(id, PROP_IDS, 'star');
  const c = color;
  const k = ink;
  const sw = 3;
  const body = () => {
    switch (p) {
      case 'book': return <><rect x={20} y={26} width={60} height={48} rx={5} fill={c} stroke={k} strokeWidth={sw} /><line x1={50} y1={26} x2={50} y2={74} stroke={k} strokeWidth={sw} /><line x1={28} y1={40} x2={44} y2={40} stroke={k} strokeWidth={2} /><line x1={28} y1={50} x2={44} y2={50} stroke={k} strokeWidth={2} /></>;
      case 'pencil': return <><rect x={42} y={20} width={16} height={46} rx={3} fill={c} stroke={k} strokeWidth={sw} /><path d="M42 66 L50 82 L58 66 Z" fill={k} /><rect x={42} y={16} width={16} height={8} rx={2} fill={k} /></>;
      case 'laptop': return <><rect x={20} y={30} width={60} height={38} rx={5} fill={c} stroke={k} strokeWidth={sw} /><rect x={26} y={36} width={48} height={26} rx={2} fill={k} opacity={0.18} /><path d="M14 68 L86 68 L80 76 L20 76 Z" fill={k} opacity={0.8} /></>;
      case 'phone': return <><rect x={36} y={16} width={28} height={66} rx={7} fill={c} stroke={k} strokeWidth={sw} /><rect x={41} y={24} width={18} height={44} rx={2} fill={k} opacity={0.18} /><circle cx={50} cy={74} r={3} fill={k} /></>;
      case 'coffee': return <><path d="M28 36 L72 36 L66 76 Q64 84 56 84 L44 84 Q36 84 34 76 Z" fill={c} stroke={k} strokeWidth={sw} /><path d="M72 44 Q88 44 84 60 Q82 70 70 66" fill="none" stroke={k} strokeWidth={sw} /><path d="M40 26 Q44 18 40 12 M54 26 Q58 18 54 12" fill="none" stroke={k} strokeWidth={2.5} opacity={0.6} /></>;
      case 'lightbulb': return <><circle cx={50} cy={42} r={22} fill={c} stroke={k} strokeWidth={sw} /><path d="M40 62 L60 62 L58 74 L42 74 Z" fill={k} opacity={0.8} /><line x1={42} y1={70} x2={58} y2={70} stroke={c} strokeWidth={2} /><path d="M50 24 L50 38 M40 32 L46 40 M60 32 L54 40" stroke={k} strokeWidth={2.5} /></>;
      case 'chart': return <><rect x={18} y={18} width={64} height={64} rx={4} fill="#fff" stroke={k} strokeWidth={sw} /><rect x={26} y={52} width={10} height={22} fill={c} /><rect x={42} y={42} width={10} height={32} fill={c} opacity={0.8} /><rect x={58} y={30} width={10} height={44} fill={c} opacity={0.6} /><path d="M26 36 L44 28 L62 22" fill="none" stroke={k} strokeWidth={2.5} /></>;
      case 'arrow': return <><path d="M20 50 L68 50 M54 36 L70 50 L54 64" fill="none" stroke={c} strokeWidth={8} strokeLinecap="round" strokeLinejoin="round" /></>;
      case 'star': return <Star cx={50} cy={50} r={32} fill={c} stroke={k} />;
      case 'heart': return <path d="M50 80 C18 56 24 26 50 42 C76 26 82 56 50 80 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'gear': return <><GearShape cx={50} cy={50} r={28} teeth={8} fill={c} stroke={k} /><circle cx={50} cy={50} r={10} fill={k} /></>;
      case 'clock': return <><circle cx={50} cy={50} r={30} fill="#fff" stroke={k} strokeWidth={sw} /><line x1={50} y1={50} x2={50} y2={30} stroke={k} strokeWidth={4} strokeLinecap="round" /><line x1={50} y1={50} x2={66} y2={56} stroke={k} strokeWidth={4} strokeLinecap="round" /><circle cx={50} cy={50} r={3} fill={k} /></>;
      case 'coin': return <><circle cx={50} cy={50} r={28} fill={c} stroke={k} strokeWidth={sw} /><circle cx={50} cy={50} r={20} fill="none" stroke={k} strokeWidth={1.5} opacity={0.5} /><text x={50} y={60} textAnchor="middle" fontSize={26} fontWeight={800} fill={k}>$</text></>;
      case 'key': return <><circle cx={34} cy={50} r={14} fill="none" stroke={c} strokeWidth={8} /><line x1={46} y1={50} x2={82} y2={50} stroke={c} strokeWidth={8} strokeLinecap="round" /><line x1={70} y1={50} x2={70} y2={64} stroke={c} strokeWidth={8} strokeLinecap="round" /><line x1={80} y1={50} x2={80} y2={62} stroke={c} strokeWidth={8} strokeLinecap="round" /></>;
      case 'magnifier': return <><circle cx={42} cy={42} r={22} fill="rgba(255,255,255,.5)" stroke={k} strokeWidth={6} /><line x1={58} y1={58} x2={80} y2={80} stroke={k} strokeWidth={9} strokeLinecap="round" /></>;
      case 'globe': return <><circle cx={50} cy={50} r={30} fill={c} stroke={k} strokeWidth={sw} /><ellipse cx={50} cy={50} rx={12} ry={30} fill="none" stroke={k} strokeWidth={1.6} /><line x1={20} y1={50} x2={80} y2={50} stroke={k} strokeWidth={1.6} /><path d="M26 34 Q50 44 74 34 M26 66 Q50 56 74 66" fill="none" stroke={k} strokeWidth={1.6} /></>;
      case 'rocket': return <><path d="M50 14 Q72 34 66 62 L50 76 L34 62 Q28 34 50 14 Z" fill={c} stroke={k} strokeWidth={sw} /><circle cx={50} cy={40} r={8} fill="#fff" stroke={k} strokeWidth={2} /><path d="M36 58 L24 74 L38 70 Z M64 58 L76 74 L62 70 Z" fill={k} opacity={0.7} /><path d="M44 76 Q50 92 56 76" fill={c} /></>;
      case 'cloud': return <path d="M24 64 Q10 64 12 50 Q14 38 28 40 Q30 24 48 26 Q62 24 66 38 Q82 36 84 50 Q86 64 70 64 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'sun': return <><circle cx={50} cy={50} r={20} fill={c} stroke={k} strokeWidth={sw} />{Array.from({length: 8}).map((_, i) => { const a = (Math.PI / 4) * i; return <line key={i} x1={50 + Math.cos(a) * 27} y1={50 + Math.sin(a) * 27} x2={50 + Math.cos(a) * 36} y2={50 + Math.sin(a) * 36} stroke={c} strokeWidth={5} strokeLinecap="round" />; })}</>;
      case 'moon': return <path d="M62 20 Q30 34 34 60 Q38 82 64 82 Q46 70 48 50 Q50 32 62 20 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'tree': return <><rect x={44} y={58} width={12} height={28} fill={k} opacity={0.7} /><circle cx={50} cy={44} r={24} fill={c} stroke={k} strokeWidth={sw} /><circle cx={34} cy={52} r={14} fill={c} opacity={0.85} /><circle cx={66} cy={52} r={14} fill={c} opacity={0.85} /></>;
      case 'house': return <><rect x={26} y={46} width={48} height={36} fill={c} stroke={k} strokeWidth={sw} /><path d="M18 48 L50 18 L82 48 Z" fill={k} opacity={0.75} /><rect x={42} y={60} width={16} height={22} fill={k} opacity={0.5} /><rect x={32} y={52} width={10} height={10} fill="#fff" opacity={0.7} /></>;
      case 'car': return <><rect x={14} y={46} width={72} height={24} rx={8} fill={c} stroke={k} strokeWidth={sw} /><path d="M28 46 L36 30 L64 30 L72 46 Z" fill={c} stroke={k} strokeWidth={sw} /><circle cx={32} cy={72} r={9} fill={k} /><circle cx={68} cy={72} r={9} fill={k} /><circle cx={32} cy={72} r={3} fill={c} /><circle cx={68} cy={72} r={3} fill={c} /></>;
      case 'ball': return <><circle cx={50} cy={50} r={28} fill={c} stroke={k} strokeWidth={sw} /><path d="M22 50 Q50 26 78 50 Q50 74 22 50" fill="none" stroke={k} strokeWidth={2} /></>;
      case 'trophy': return <><path d="M34 20 L66 20 L64 46 Q50 58 36 46 Z" fill={c} stroke={k} strokeWidth={sw} /><path d="M34 26 Q20 26 24 38 Q26 46 36 42 M66 26 Q80 26 76 38 Q74 46 64 42" fill="none" stroke={k} strokeWidth={3} /><rect x={46} y={54} width={8} height={14} fill={k} /><rect x={34} y={68} width={32} height={8} rx={3} fill={k} /></>;
      case 'target': return <><circle cx={50} cy={50} r={30} fill="#fff" stroke={k} strokeWidth={sw} /><circle cx={50} cy={50} r={20} fill={c} /><circle cx={50} cy={50} r={10} fill="#fff" /><circle cx={50} cy={50} r={4} fill={k} /></>;
      case 'flag': return <><line x1={30} y1={16} x2={30} y2={84} stroke={k} strokeWidth={6} strokeLinecap="round" /><path d="M30 20 L76 30 L30 44 Z" fill={c} stroke={k} strokeWidth={2} /></>;
      case 'box': return <><path d="M50 20 L82 34 L82 66 L50 82 L18 66 L18 34 Z" fill={c} stroke={k} strokeWidth={sw} /><path d="M18 34 L50 48 L82 34 M50 48 L50 82" fill="none" stroke={k} strokeWidth={2.5} opacity={0.6} /></>;
      case 'folder': return <path d="M16 32 L42 32 L48 40 L84 40 L84 74 Q84 80 78 80 L22 80 Q16 80 16 74 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'document': return <><path d="M28 14 L64 14 L76 28 L76 86 L28 86 Z" fill="#fff" stroke={k} strokeWidth={sw} /><path d="M64 14 L64 28 L76 28" fill="none" stroke={k} strokeWidth={2} /><line x1={36} y1={44} x2={66} y2={44} stroke={k} strokeWidth={2.5} /><line x1={36} y1={54} x2={66} y2={54} stroke={k} strokeWidth={2.5} /><line x1={36} y1={64} x2={56} y2={64} stroke={k} strokeWidth={2.5} /></>;
      case 'mic': return <><rect x={40} y={14} width={20} height={38} rx={10} fill={c} stroke={k} strokeWidth={sw} /><path d="M30 44 Q30 66 50 66 Q70 66 70 44" fill="none" stroke={k} strokeWidth={4} /><line x1={50} y1={66} x2={50} y2={82} stroke={k} strokeWidth={4} /><line x1={38} y1={84} x2={62} y2={84} stroke={k} strokeWidth={4} strokeLinecap="round" /></>;
      case 'camera': return <><rect x={18} y={32} width={64} height={42} rx={7} fill={c} stroke={k} strokeWidth={sw} /><circle cx={50} cy={53} r={13} fill={k} /><circle cx={50} cy={53} r={7} fill={c} opacity={0.6} /><rect x={62} y={24} width={16} height={10} rx={3} fill={k} /></>;
      case 'wrench': return <path d="M30 22 Q18 34 28 46 L58 76 Q66 84 74 76 Q82 68 74 60 L44 30 Q32 20 30 22 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'flask': return <><path d="M42 16 L58 16 L58 38 L74 74 Q78 84 66 84 L34 84 Q22 84 26 74 L42 38 Z" fill={c} stroke={k} strokeWidth={sw} /><path d="M32 66 Q50 58 68 66 L74 76 Q76 84 66 84 L34 84 Q24 84 26 76 Z" fill={k} opacity={0.3} /><circle cx={44} cy={70} r={3} fill="#fff" opacity={0.6} /><circle cx={58} cy={62} r={2} fill="#fff" opacity={0.6} /></>;
      case 'dna': return <>{[0, 1, 2, 3, 4, 5].map((i) => <g key={i}><circle cx={32 + (i % 2) * 36} cy={22 + i * 12} r={5} fill={c} /><circle cx={68 - (i % 2) * 36} cy={22 + i * 12} r={5} fill={k} opacity={0.6} /><line x1={32 + (i % 2) * 36} y1={22 + i * 12} x2={68 - (i % 2) * 36} y2={22 + i * 12} stroke={k} strokeWidth={2} opacity={0.4} /></g>)}</>;
      case 'atom': return <><circle cx={50} cy={50} r={6} fill={k} /><ellipse cx={50} cy={50} rx={30} ry={12} fill="none" stroke={c} strokeWidth={3} /><ellipse cx={50} cy={50} rx={30} ry={12} fill="none" stroke={c} strokeWidth={3} transform="rotate(60 50 50)" /><ellipse cx={50} cy={50} rx={30} ry={12} fill="none" stroke={c} strokeWidth={3} transform="rotate(-60 50 50)" /></>;
      case 'brain': return <path d="M50 24 Q34 14 26 30 Q14 38 22 52 Q14 66 30 72 Q38 86 52 76 Q66 86 74 72 Q86 64 76 50 Q86 36 72 30 Q64 14 50 24 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'eye': return <><path d="M14 50 Q50 16 86 50 Q50 84 14 50 Z" fill="#fff" stroke={k} strokeWidth={sw} /><circle cx={50} cy={50} r={16} fill={c} /><circle cx={50} cy={50} r={7} fill={k} /><circle cx={55} cy={45} r={3} fill="#fff" /></>;
      case 'hand': return <path d="M36 84 L30 52 Q28 44 34 43 Q39 43 41 50 L39 32 Q39 24 45 24 Q50 24 50 32 L50 26 Q50 18 56 18 Q62 18 62 26 L62 34 Q62 26 68 27 Q74 28 73 36 L72 58 Q70 76 58 84 Z" fill={c} stroke={k} strokeWidth={sw} />;
      case 'speech_bubble': return <><path d="M18 26 Q18 18 28 18 L72 18 Q82 18 82 28 L82 58 Q82 68 72 68 L44 68 L30 82 L32 68 L28 68 Q18 68 18 58 Z" fill={c} stroke={k} strokeWidth={sw} /><line x1={30} y1={38} x2={70} y2={38} stroke={k} strokeWidth={2.5} /><line x1={30} y1={50} x2={58} y2={50} stroke={k} strokeWidth={2.5} /></>;
      default: return <circle cx={50} cy={50} r={24} fill={c} stroke={k} strokeWidth={sw} />;
    }
  };
  return (
    <svg viewBox="0 0 100 100" width={100 * scale} height={100 * scale} aria-hidden="true">
      {body()}
    </svg>
  );
};

export function Star({cx, cy, r, fill, stroke}: {cx: number; cy: number; r: number; fill: string; stroke: string}) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${cx + Math.cos(a) * rr},${cy + Math.sin(a) * rr}`);
  }
  return <polygon points={pts.join(' ')} fill={fill} stroke={stroke} strokeWidth={3} strokeLinejoin="round" />;
}

function GearShape({cx, cy, r, teeth, fill, stroke}: {cx: number; cy: number; r: number; teeth: number; fill: string; stroke: string}) {
  const pts: string[] = [];
  for (let i = 0; i < teeth * 2; i++) {
    const rr = i % 2 === 0 ? r : r * 0.78;
    const a = (Math.PI / teeth) * i;
    pts.push(`${cx + Math.cos(a) * rr},${cy + Math.sin(a) * rr}`);
  }
  return <polygon points={pts.join(' ')} fill={fill} stroke={stroke} strokeWidth={3} strokeLinejoin="round" />;
}
