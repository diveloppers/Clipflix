import React from 'react';
import type {MouthShape} from '../../props';

export type PresenterColors = {primary: string; secondary: string; accent: string; ink: string};
export type PresenterMotion = {
  breath: number;
  bob: number;
  tilt: number;
  gesture: number;
  scaleY: number;
  scaleX: number;
  headY: number;
  headRotate: number;
  armRotate: number;
};

type CharacterProps = {
  mouth: MouthShape;
  blink: number;
  motion: PresenterMotion;
  colors: PresenterColors;
};

const stroke = (c: string, w = 4) => ({stroke: c, strokeWidth: w, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const});

export const Mouth: React.FC<{shape: MouthShape; colors: PresenterColors; x?: number; y?: number; scale?: number}> = ({shape, colors, x = 100, y = 126, scale = 1}) => {
  const fill = colors.ink;
  const tongue = colors.accent;
  const g = (children: React.ReactNode) => <g transform={`translate(${x} ${y}) scale(${scale})`}>{children}</g>;
  if (shape === 'small') return g(<><ellipse rx={6} ry={4.5} fill={fill} /><ellipse cy={1.5} rx={3.5} ry={2} fill={tongue} /></>);
  if (shape === 'wide') return g(<><ellipse rx={11} ry={9} fill={fill} /><ellipse cy={4} rx={6} ry={3} fill={tongue} /></>);
  if (shape === 'round') return g(<><circle r={8} fill={fill} /><circle cy={3} r={3.5} fill={tongue} /></>);
  if (shape === 'smile') return g(<path d="M-13 -3 Q0 12 13 -3" fill="none" {...stroke(fill, 4)} />);
  return g(<path d="M-12 0 Q0 4 12 0" fill="none" {...stroke(fill, 4)} />);
};

const Eyes: React.FC<{blink: number; colors: PresenterColors; x1?: number; x2?: number; y?: number; r?: number; pupil?: number}> = ({blink, colors, x1 = 82, x2 = 118, y = 100, r = 12, pupil = 5}) => {
  const lid = Math.max(0, Math.min(1, blink)) * r * 2;
  return (
    <>
      {[x1, x2].map((x) => (
        <g key={x}>
          <ellipse cx={x} cy={y} rx={r} ry={r} fill="#fff" />
          <circle cx={x + 1.5} cy={y + 1} r={pupil} fill={colors.ink} />
          <circle cx={x + 3.5} cy={y - 2} r={pupil * 0.32} fill="#fff" />
          <rect x={x - r} y={y - r} width={r * 2} height={lid} fill={colors.primary} />
          <path d={`M${x - r} ${y + r} Q${x} ${y + r + 5} ${x + r} ${y + r}`} fill="none" {...stroke(colors.ink, 2.5)} />
        </g>
      ))}
    </>
  );
};

const Brows: React.FC<{motion: PresenterMotion; colors: PresenterColors; y?: number; spread?: number}> = ({motion, colors, y = 82, spread = 18}) => {
  const lift = motion.bob * 3 + motion.gesture * 2;
  return (
    <>
      <path d={`M${100 - spread - 10} ${y - lift} Q${100 - spread} ${y - 5 - lift} ${100 - spread + 10} ${y - 2 - lift}`} fill="none" {...stroke(colors.ink, 4)} />
      <path d={`M${100 + spread - 10} ${y - 2 - lift} Q${100 + spread} ${y - 5 - lift} ${100 + spread + 10} ${y - lift}`} fill="none" {...stroke(colors.ink, 4)} />
    </>
  );
};

const Shadow: React.FC = () => <ellipse cx={100} cy={186} rx={46} ry={8} fill="rgba(0,0,0,.22)" />;

export const MascotPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Round mascot presenter">
    <Shadow />
    <g transform={`translate(100 110) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -110)`}>
      <ellipse cx={100} cy={150} rx={40} ry={32} fill={colors.primary} />
      <path d="M64 150 Q100 176 136 150" fill={colors.secondary} opacity={0.55} />
      <g transform={`rotate(${motion.armRotate} 60 150)`}><ellipse cx={56} cy={148} rx={10} ry={16} fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 140 150)`}><ellipse cx={144} cy={148} rx={10} ry={16} fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 105)`}>
        <circle cx={100} cy={105} r={48} fill={colors.primary} />
        <circle cx={86} cy={70} r={12} fill={colors.secondary} opacity={0.8} />
        <circle cx={116} cy={64} r={8} fill={colors.accent} opacity={0.85} />
        <Brows motion={motion} colors={colors} y={88} />
        <Eyes blink={blink} colors={colors} y={104} r={11} pupil={4.5} />
        <Mouth shape={mouth} colors={colors} y={130} />
        <circle cx={66} cy={120} r={7} fill={colors.accent} opacity={0.4} />
        <circle cx={134} cy={120} r={7} fill={colors.accent} opacity={0.4} />
      </g>
    </g>
  </svg>
);

export const RobotPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Friendly robot presenter">
    <Shadow />
    <g transform={`translate(100 110) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -110)`}>
      <rect x={68} y={146} width={64} height={34} rx={12} fill={colors.primary} />
      <rect x={82} y={154} width={36} height={16} rx={6} fill={colors.secondary} opacity={0.7} />
      <g transform={`rotate(${motion.armRotate} 58 150)`}><rect x={46} y={136} width={14} height={30} rx={7} fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 142 150)`}><rect x={140} y={136} width={14} height={30} rx={7} fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 100)`}>
        <line x1={100} y1={50} x2={100} y2={34} {...stroke(colors.ink, 4)} />
        <circle cx={100} cy={30} r={7} fill={colors.accent} />
        <rect x={52} y={54} width={96} height={88} rx={22} fill={colors.primary} />
        <rect x={62} y={66} width={76} height={52} rx={14} fill={colors.secondary} opacity={0.55} />
        <Brows motion={motion} colors={colors} y={86} spread={20} />
        <Eyes blink={blink} colors={colors} y={104} r={10} pupil={4} />
        <Mouth shape={mouth} colors={colors} y={132} scale={0.9} />
        <rect x={88} y={142} width={24} height={5} rx={2.5} fill={colors.ink} opacity={0.5} />
        <circle cx={56} cy={90} r={5} fill={colors.accent} />
        <circle cx={144} cy={90} r={5} fill={colors.accent} />
      </g>
    </g>
  </svg>
);

export const FoxPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Clever fox presenter">
    <Shadow />
    <g transform={`translate(100 112) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -112)`}>
      <ellipse cx={100} cy={152} rx={36} ry={30} fill={colors.primary} />
      <ellipse cx={100} cy={156} rx={20} ry={20} fill={colors.secondary} />
      <g transform={`rotate(${motion.armRotate} 62 150)`}><ellipse cx={58} cy={150} rx={9} ry={15} fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 138 150)`}><ellipse cx={142} cy={150} rx={9} ry={15} fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 105)`}>
        <path d="M58 82 L64 34 L94 66 Z" fill={colors.primary} />
        <path d="M142 82 L136 34 L106 66 Z" fill={colors.primary} />
        <path d="M64 74 L68 48 L86 68 Z" fill={colors.accent} />
        <path d="M136 74 L132 48 L114 68 Z" fill={colors.accent} />
        <ellipse cx={100} cy={104} rx={46} ry={42} fill={colors.primary} />
        <path d="M66 112 Q100 142 134 112 Q100 132 66 112" fill={colors.secondary} />
        <Brows motion={motion} colors={colors} y={86} spread={17} />
        <Eyes blink={blink} colors={colors} y={100} r={10} pupil={4} />
        <Mouth shape={mouth} colors={colors} y={124} />
        <ellipse cx={100} cy={116} rx={7} ry={5} fill={colors.ink} />
      </g>
    </g>
  </svg>
);

export const HumanPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Friendly host presenter">
    <Shadow />
    <g transform={`translate(100 110) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -110)`}>
      <path d="M60 190 Q62 148 100 144 Q138 148 140 190 Z" fill={colors.primary} />
      <path d="M88 146 L100 162 L112 146" fill={colors.secondary} />
      <g transform={`rotate(${motion.armRotate} 68 158)`}><rect x={56} y={150} width={13} height={34} rx={6.5} fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 132 158)`}><rect x={131} y={150} width={13} height={34} rx={6.5} fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 100)`}>
        <rect x={92} y={132} width={16} height={18} rx={7} fill={colors.secondary} />
        <ellipse cx={100} cy={100} rx={43} ry={48} fill={colors.secondary} />
        <path d="M57 92 Q60 48 100 46 Q140 48 143 92 Q132 64 100 64 Q68 64 57 92" fill={colors.ink} />
        <path d="M57 92 Q56 112 66 120" fill="none" {...stroke(colors.ink, 8)} />
        <path d="M143 92 Q144 112 134 120" fill="none" {...stroke(colors.ink, 8)} />
        <Brows motion={motion} colors={colors} y={88} spread={16} />
        <Eyes blink={blink} colors={colors} y={101} r={9} pupil={4} />
        <Mouth shape={mouth} colors={{...colors, accent: '#ff8fab'}} y={124} />
        <circle cx={72} cy={116} r={6} fill="#ff8fab" opacity={0.25} />
        <circle cx={128} cy={116} r={6} fill="#ff8fab" opacity={0.25} />
      </g>
    </g>
  </svg>
);

export const OwlPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Wise owl presenter">
    <Shadow />
    <g transform={`translate(100 110) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -110)`}>
      <ellipse cx={100} cy={146} rx={42} ry={36} fill={colors.primary} />
      <ellipse cx={100} cy={152} rx={26} ry={24} fill={colors.secondary} opacity={0.7} />
      <g transform={`rotate(${motion.armRotate} 58 148)`}><path d="M62 142 Q40 152 52 170 Q62 158 70 154 Z" fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 142 148)`}><path d="M138 142 Q160 152 148 170 Q138 158 130 154 Z" fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 100)`}>
        <path d="M56 70 Q60 38 100 38 Q140 38 144 70 L140 118 Q100 142 60 118 Z" fill={colors.primary} />
        <path d="M60 62 L72 40 L82 60 Z" fill={colors.primary} />
        <path d="M140 62 L128 40 L118 60 Z" fill={colors.primary} />
        <Brows motion={motion} colors={colors} y={82} spread={22} />
        <Eyes blink={blink} colors={colors} x1={82} x2={118} y={100} r={16} pupil={6} />
        <path d="M100 104 L90 118 L100 126 L110 118 Z" fill={colors.accent} />
        <Mouth shape={mouth} colors={colors} y={134} scale={0.8} />
      </g>
    </g>
  </svg>
);

export const AlienPresenter: React.FC<CharacterProps> = ({mouth, blink, motion, colors}) => (
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Curious alien presenter">
    <Shadow />
    <g transform={`translate(100 110) scale(${motion.scaleX} ${motion.scaleY}) translate(-100 -110)`}>
      <ellipse cx={100} cy={152} rx={30} ry={26} fill={colors.primary} />
      <g transform={`rotate(${motion.armRotate} 64 152)`}><ellipse cx={60} cy={150} rx={8} ry={14} fill={colors.primary} /></g>
      <g transform={`rotate(${-motion.armRotate} 136 152)`}><ellipse cx={140} cy={150} rx={8} ry={14} fill={colors.primary} /></g>
      <g transform={`translate(0 ${motion.headY}) rotate(${motion.headRotate} 100 100)`}>
        <line x1={70} y1={62} x2={58} y2={34} {...stroke(colors.primary, 5)} />
        <line x1={130} y1={62} x2={142} y2={34} {...stroke(colors.primary, 5)} />
        <circle cx={56} cy={30} r={7} fill={colors.accent} />
        <circle cx={144} cy={30} r={7} fill={colors.accent} />
        <path d="M54 92 Q56 46 100 46 Q144 46 146 92 Q146 136 100 140 Q54 136 54 92 Z" fill={colors.primary} />
        <path d="M68 80 Q86 66 100 70 Q114 66 132 80" fill="none" {...stroke(colors.ink, 3)} opacity={0.4} />
        <Brows motion={motion} colors={colors} y={82} spread={21} />
        <Eyes blink={blink} colors={colors} x1={80} x2={120} y={100} r={13} pupil={5} />
        <Mouth shape={mouth} colors={colors} y={126} />
        <circle cx={64} cy={118} r={5} fill={colors.accent} opacity={0.4} />
        <circle cx={136} cy={118} r={5} fill={colors.accent} opacity={0.4} />
      </g>
    </g>
  </svg>
);

export const CHARACTER_COMPONENTS = {
  mascot: MascotPresenter,
  robot: RobotPresenter,
  fox: FoxPresenter,
  human: HumanPresenter,
  owl: OwlPresenter,
  alien: AlienPresenter,
};
