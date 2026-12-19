import React from 'react';
import {
  breathAmount, blinkAmount, forwardKinematics, locomotionPose, poseAngles, interpolatePose,
  solveTwoBoneIK, emotionFace, SKELETON,
} from '../../lib/rig.mjs';
import {characterById, hexFor, pickId, POSE_IDS, EMOTION_IDS, PROP_IDS, seedFrom} from './vocab.mjs';

export type MouthShape = 'closed' | 'small' | 'wide' | 'round' | 'smile';

export type RigProps = {
  character?: string;
  pose?: string;
  fromPose?: string;
  transition?: number;
  emotion?: string;
  mouth?: MouthShape;
  frame?: number;
  fps?: number;
  phase?: number;
  facing?: 1 | -1;
  prop?: string;
  handTarget?: {x: number; y: number} | null;
  scale?: number;
  x?: number;
  y?: number;
  showShadow?: boolean;
  lineColor?: string;
  accentColor?: string;
};

const HEAD_R = SKELETON.headR;

function Face({emotion, mouth, blink, cx, cy, cartoon, ink, accent}: {
  emotion: string; mouth: MouthShape; blink: number; cx: number; cy: number; cartoon: boolean; ink: string; accent: string;
}) {
  const f = emotionFace(emotion);
  const er = 3.4 * (f.eye || 1);
  const eyeY = cy - 3;
  const lid = Math.max(0, Math.min(1, blink)) * er * 2;
  const mouthFill = cartoon ? ink : ink;
  const renderMouth = () => {
    if (mouth === 'wide') return <ellipse cx={cx} cy={cy + 7} rx={5.4} ry={4.2} fill={mouthFill} />;
    if (mouth === 'round') return <circle cx={cx} cy={cy + 7} r={3.6} fill={mouthFill} />;
    if (mouth === 'small') return <ellipse cx={cx} cy={cy + 7} rx={3} ry={2.2} fill={mouthFill} />;
    if (mouth === 'smile' || f.mouth === 'smile') return <path d={`M${cx - 5} ${cy + 5} Q${cx} ${cy + 11} ${cx + 5} ${cy + 5}`} fill="none" stroke={mouthFill} strokeWidth={2.2} strokeLinecap="round" />;
    return <path d={`M${cx - 4} ${cy + 7} Q${cx} ${cy + 8.5} ${cx + 4} ${cy + 7}`} fill="none" stroke={mouthFill} strokeWidth={2} strokeLinecap="round" />;
  };
  return (
    <g>
      {[-1, 1].map((side) => (
        <g key={side}>
          <circle cx={cx + side * 5.6} cy={eyeY} r={er} fill="#fff" stroke={ink} strokeWidth={cartoon ? 1 : 1.2} />
          <circle cx={cx + side * 5.6 + 0.5} cy={eyeY + 0.4} r={er * 0.5} fill={ink} />
          <rect x={cx + side * 5.6 - er} y={eyeY - er} width={er * 2} height={lid} fill={cartoon ? '#fff' : 'none'} />
          {lid > 0 && <line x1={cx + side * 5.6 - er} y1={eyeY - er + lid} x2={cx + side * 5.6 + er} y2={eyeY - er + lid} stroke={ink} strokeWidth={1.6} strokeLinecap="round" />}
          <line
            x1={cx + side * 5.6 - 3}
            y1={eyeY - er - 2.4 + (f.brow || 0) * 0.3}
            x2={cx + side * 5.6 + 3}
            y2={eyeY - er - 2.4 - (f.brow || 0) * 0.3}
            stroke={ink}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </g>
      ))}
      {renderMouth()}
      {cartoon ? <circle cx={cx - 7} cy={cy + 3} r={2} fill={accent} opacity={0.25} /> : null}
      {cartoon ? <circle cx={cx + 7} cy={cy + 3} r={2} fill={accent} opacity={0.25} /> : null}
    </g>
  );
}

export const Rig: React.FC<RigProps> = ({
  character = 'pip',
  pose = 'idle',
  fromPose = '',
  transition = 1,
  emotion = 'neutral',
  mouth = 'closed',
  frame = 0,
  fps = 30,
  phase = 0,
  facing = 1,
  prop = '',
  handTarget = null,
  scale = 1,
  x = 0,
  y = 0,
  showShadow = true,
  lineColor = '',
  accentColor = '',
}) => {
  const preset = characterById(character) || characterById('pip')!;
  const cartoon = preset.kind === 'cartoon';
  const ink = lineColor || hexFor(preset.color, '#22212b');
  const accent = accentColor || hexFor(preset.accent, '#ff6b6b');
  const seed = seedFrom(preset.id + pose);
  const safePose = pickId(pose, POSE_IDS, 'idle');
  const safeEmotion = pickId(emotion, EMOTION_IDS, 'neutral');
  const blink = blinkAmount(frame, seed, fps);
  const breath = breathAmount(frame, seed, fps);
  const base = safePose === 'walk' || safePose === 'run'
    ? {...poseAngles('idle'), ...locomotionPose(safePose, phase)}
    : (fromPose && transition < 1
      ? interpolatePose(fromPose, safePose, transition)
      : poseAngles(safePose));
  const k = forwardKinematics(base);
  const hand = handTarget || (prop ? {x: k.rHand.x, y: k.rHand.y} : null);
  const ik = hand
    ? solveTwoBoneIK({root: k.rShoulder, target: hand, l1: SKELETON.upperArm, l2: SKELETON.lowerArm, bend: -1, limits: true})
    : null;
  const rElbow = ik ? ik.mid : k.rElbow;
  const rHand = ik ? ik.end : k.rHand;
  const limbW = cartoon ? 7.5 : 6.5;
  const strokeProps = {stroke: ink, strokeWidth: limbW, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const};
  const headY = k.head.y + breath * 0.4;
  const propId = pickId(prop, PROP_IDS, '');
  const breathScale = 1 + breath * 0.01;

  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {showShadow ? <ellipse cx={0} cy={SKELETON.hipY + 51} rx={34} ry={5} fill="rgba(0,0,0,.18)" /> : null}
      <g transform={`scale(${facing} 1) translate(0 ${SKELETON.hipY}) translate(0 ${-SKELETON.hipY})`}>
        <g transform={`translate(0 ${-breath * 0.6}) scale(1 ${breathScale}) translate(0 ${breath * 0.6})`}>
          {/* legs behind the torso */}
          <path d={`M${k.lHip.x} ${k.lHip.y} L${k.lKnee.x} ${k.lKnee.y} L${k.lFoot.x} ${k.lFoot.y}`} fill="none" {...strokeProps} />
          <path d={`M${k.rHip.x} ${k.rHip.y} L${k.rKnee.x} ${k.rKnee.y} L${k.rFoot.x} ${k.rFoot.y}`} fill="none" {...strokeProps} />
          <path d={`M${k.lFoot.x - 5} ${k.lFoot.y} L${k.lFoot.x + 6} ${k.lFoot.y}`} stroke={ink} strokeWidth={limbW * 0.8} strokeLinecap="round" />
          <path d={`M${k.rFoot.x - 5} ${k.rFoot.y} L${k.rFoot.x + 6} ${k.rFoot.y}`} stroke={ink} strokeWidth={limbW * 0.8} strokeLinecap="round" />

          {/* torso */}
          <line x1={k.hip.x} y1={k.hip.y} x2={k.chest.x} y2={k.chest.y} {...strokeProps} strokeWidth={cartoon ? 22 : limbW} />
          {cartoon ? (
            <g>
              <path d={`M${k.hip.x} ${k.hip.y - 1} L${k.chest.x} ${k.chest.y + 1}`} stroke={accent} strokeWidth={16} strokeLinecap="round" opacity={preset.outfit === 'none' ? 0 : 0.95} />
              <circle cx={k.chest.x} cy={k.chest.y + 2} r={12} fill={ink} />
              <circle cx={k.hip.x} cy={k.hip.y - 2} r={11} fill={ink} />
            </g>
          ) : null}

          {/* arms */}
          <path d={`M${k.lShoulder.x} ${k.lShoulder.y} L${k.lElbow.x} ${k.lElbow.y} L${k.lHand.x} ${k.lHand.y}`} fill="none" {...strokeProps} />
          <path d={`M${k.rShoulder.x} ${k.rShoulder.y} L${rElbow.x} ${rElbow.y} L${rHand.x} ${rHand.y}`} fill="none" {...strokeProps} />
          {cartoon ? <circle cx={k.lHand.x} cy={k.lHand.y} r={4} fill={ink} /> : null}
          {cartoon ? <circle cx={rHand.x} cy={rHand.y} r={4} fill={ink} /> : null}

          {/* head */}
          <g transform={`translate(0 ${headY - k.head.y})`}>
            <circle cx={k.head.x} cy={k.head.y} r={HEAD_R} fill={cartoon ? '#ffe8d6' : 'none'} stroke={ink} strokeWidth={cartoon ? 4 : limbW} />
            <Face emotion={safeEmotion} mouth={mouth} blink={blink} cx={k.head.x} cy={k.head.y} cartoon={cartoon} ink={ink} accent={accent} />
            {cartoon && preset.hair !== 'none' ? <Hair id={preset.hair} cx={k.head.x} cy={k.head.y} color={ink} /> : null}
            {cartoon && preset.hat !== 'none' ? <Hat id={preset.hat} cx={k.head.x} cy={k.head.y} color={accent} /> : null}
          </g>
        </g>
      </g>
      {propId ? <PropInHand id={propId} x={rHand.x - 100} y={rHand.y} color={accent} ink={ink} /> : null}
    </g>
  );
};

function Hair({id, cx, cy, color}: {id: string; cx: number; cy: number; color: string}) {
  const y = cy - HEAD_R;
  if (id === 'spiky') return <path d={`M${cx - 12} ${y + 4} L${cx - 8} ${y - 8} L${cx - 3} ${y} L${cx + 2} ${y - 10} L${cx + 6} ${y} L${cx + 12} ${y - 6} L${cx + 12} ${y + 6} Z`} fill={color} />;
  if (id === 'bun') return <><circle cx={cx} cy={y - 5} r={6} fill={color} /><path d={`M${cx - 13} ${cy - 8} Q${cx} ${y - 6} ${cx + 13} ${cy - 8}`} fill="none" stroke={color} strokeWidth={6} strokeLinecap="round" /></>;
  if (id === 'long') return <path d={`M${cx - 14} ${cy - 6} Q${cx - 16} ${cy + 20} ${cx - 8} ${cy + 22} L${cx + 8} ${cy + 22} Q${cx + 16} ${cy + 20} ${cx + 14} ${cy - 6} Q${cx} ${y - 8} ${cx - 14} ${cy - 6} Z`} fill={color} opacity={0.9} />;
  if (id === 'curly') return <g fill={color}>{[[-11, -2], [-6, -8], [0, -10], [6, -8], [11, -2]].map(([dx, dy]) => <circle key={dx} cx={cx + dx} cy={cy + dy - 4} r={5} />)}</g>;
  if (id === 'ponytail') return <><path d={`M${cx - 13} ${cy - 7} Q${cx} ${y - 6} ${cx + 13} ${cy - 7}`} fill="none" stroke={color} strokeWidth={6} strokeLinecap="round" /><path d={`M${cx + 13} ${cy - 6} Q${cx + 24} ${cy + 4} ${cx + 18} ${cy + 16}`} fill="none" stroke={color} strokeWidth={5} strokeLinecap="round" /></>;
  if (id === 'mohawk') return <path d={`M${cx - 4} ${y + 2} L${cx} ${y - 14} L${cx + 4} ${y + 2} Z`} fill={color} />;
  return <path d={`M${cx - 13} ${cy - 6} Q${cx - 14} ${y - 4} ${cx} ${y - 4} Q${cx + 14} ${y - 4} ${cx + 13} ${cy - 6} Q${cx} ${y + 2} ${cx - 13} ${cy - 6} Z`} fill={color} />;
}

function Hat({id, cx, cy, color}: {id: string; cx: number; cy: number; color: string}) {
  const y = cy - HEAD_R - 2;
  if (id === 'cap') return <><path d={`M${cx - 12} ${y + 4} Q${cx} ${y - 8} ${cx + 12} ${y + 4} Z`} fill={color} /><rect x={cx + 6} y={y + 2} width={14} height={4} rx={2} fill={color} /></>;
  if (id === 'beanie') return <path d={`M${cx - 12} ${y + 5} Q${cx - 12} ${y - 10} ${cx} ${y - 10} Q${cx + 12} ${y - 10} ${cx + 12} ${y + 5} Z`} fill={color} />;
  if (id === 'wizard') return <><path d={`M${cx - 13} ${y + 4} L${cx + 2} ${y - 22} L${cx + 14} ${y + 4} Z`} fill={color} /><ellipse cx={cx} cy={y + 4} rx={16} ry={4} fill={color} /></>;
  if (id === 'helmet') return <path d={`M${cx - 13} ${y + 6} Q${cx - 13} ${y - 10} ${cx} ${y - 10} Q${cx + 13} ${y - 10} ${cx + 13} ${y + 6} Z`} fill={color} opacity={0.85} />;
  if (id === 'headband') return <rect x={cx - 13} y={y + 2} width={26} height={5} rx={2.5} fill={color} />;
  if (id === 'crown') return <path d={`M${cx - 12} ${y + 5} L${cx - 12} ${y - 8} L${cx - 5} ${y} L${cx} ${y - 10} L${cx + 5} ${y} L${cx + 12} ${y - 8} L${cx + 12} ${y + 5} Z`} fill={color} />;
  if (id === 'glasses') return <g fill="none" stroke={color} strokeWidth={1.6}><circle cx={cx - 5.6} cy={cy - 3} r={4.4} /><circle cx={cx + 5.6} cy={cy - 3} r={4.4} /><line x1={cx - 1.2} y1={cy - 3} x2={cx + 1.2} y2={cy - 3} /></g>;
  return null;
}

// Small original prop glyphs, drawn in hand space. The full prop library is in
// Props.tsx; this is the hand-held subset used by the rig.
function PropInHand({id, x, y, color, ink}: {id: string; x: number; y: number; color: string; ink: string}) {
  const t = `translate(${x} ${y})`;
  if (id === 'book') return <g transform={t}><rect x={-9} y={-7} width={18} height={14} rx={2} fill={color} stroke={ink} strokeWidth={1.4} /><line x1={0} y1={-7} x2={0} y2={7} stroke={ink} strokeWidth={1.2} /></g>;
  if (id === 'pencil') return <g transform={t}><rect x={-2} y={-14} width={4} height={20} fill={color} stroke={ink} strokeWidth={1} /><path d="M-2 6 L0 11 L2 6 Z" fill={ink} /></g>;
  if (id === 'lightbulb') return <g transform={t}><circle cx={0} cy={-6} r={6} fill={color} stroke={ink} strokeWidth={1.2} /><rect x={-3} y={0} width={6} height={4} fill={ink} /></g>;
  if (id === 'chart') return <g transform={t}><rect x={-9} y={-9} width={18} height={16} rx={2} fill="#fff" stroke={ink} strokeWidth={1.2} /><rect x={-6} y={0} width={3} height={4} fill={color} /><rect x={-1} y={-3} width={3} height={7} fill={color} /><rect x={4} y={-6} width={3} height={10} fill={color} /></g>;
  if (id === 'star') return <Star transform={t} color={color} />;
  if (id === 'heart') return <path transform={t} d="M0 7 C-10 -1 -7 -9 0 -4 C7 -9 10 -1 0 7 Z" fill={color} />;
  if (id === 'trophy') return <g transform={t}><path d="M-6 -10 L6 -10 L5 -2 Q0 3 -5 -2 Z" fill={color} stroke={ink} strokeWidth={1} /><rect x={-2} y={2} width={4} height={5} fill={ink} /><rect x={-6} y={7} width={12} height={3} rx={1} fill={ink} /></g>;
  if (id === 'coin') return <g transform={t}><circle r={7} fill={color} stroke={ink} strokeWidth={1.2} /><text x={0} y={2} textAnchor="middle" fontSize={7} fontWeight={800} fill={ink}>$</text></g>;
  if (id === 'magnifier') return <g transform={t}><circle cx={-2} cy={-4} r={6} fill="none" stroke={ink} strokeWidth={2} /><line x1={2} y1={0} x2={8} y2={7} stroke={ink} strokeWidth={3} strokeLinecap="round" /></g>;
  if (id === 'mic') return <g transform={t}><rect x={-3} y={-12} width={6} height={12} rx={3} fill={color} stroke={ink} strokeWidth={1} /><path d="M-6 -4 Q-6 4 0 4 Q6 4 6 -4" fill="none" stroke={ink} strokeWidth={1.5} /><line x1={0} y1={4} x2={0} y2={9} stroke={ink} strokeWidth={1.5} /></g>;
  if (id === 'flag') return <g transform={t}><line x1={-6} y1={-12} x2={-6} y2={8} stroke={ink} strokeWidth={2} /><path d="M-6 -12 L8 -8 L-6 -3 Z" fill={color} /></g>;
  if (id === 'gear') return <Gear transform={t} color={color} ink={ink} />;
  if (id === 'clock') return <g transform={t}><circle r={8} fill="#fff" stroke={ink} strokeWidth={1.4} /><line x1={0} y1={0} x2={0} y2={-5} stroke={ink} strokeWidth={1.4} /><line x1={0} y1={0} x2={4} y2={1} stroke={ink} strokeWidth={1.4} /></g>;
  if (id === 'target') return <g transform={t}><circle r={8} fill="#fff" stroke={ink} strokeWidth={1.2} /><circle r={5} fill={color} /><circle r={2} fill="#fff" /></g>;
  // Generic fallback: a small original token so nothing is invisible.
  return <g transform={t}><circle r={6} fill={color} stroke={ink} strokeWidth={1.2} /></g>;
}

function Star({transform, color}: {transform: string; color: string}) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 8 : 3.6;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(Math.cos(a) * r).toFixed(2)},${(Math.sin(a) * r).toFixed(2)}`);
  }
  return <polygon transform={transform} points={pts.join(' ')} fill={color} />;
}

function Gear({transform, color, ink}: {transform: string; color: string; ink: string}) {
  return <g transform={transform}><circle r={6} fill={color} stroke={ink} strokeWidth={1} /><circle r={2.4} fill={ink} /></g>;
}
