// Deterministic 2D rig math for the Animation Studio.
//
// Pure functions only: no React, no DOM, no Math.random. The Remotion rig
// component (remotion/animation/Rig.tsx) and the Node tests both import this
// file, so a pose always bends the same way in the gallery and in a render.

import {POSE_IDS, EMOTION_IDS, pickId, seedFrom} from '../remotion/animation/vocab.mjs';

// Skeleton proportions in a 200x200 local space. Origin is the hip joint.
export const SKELETON = {
  hipY: 128,
  torso: 44,
  neck: 10,
  headR: 15,
  shoulderWidth: 13,
  hipWidth: 8,
  upperArm: 22,
  lowerArm: 20,
  upperLeg: 24,
  lowerLeg: 24,
  foot: 7,
};

const DEG = Math.PI / 180;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const round = (n) => Math.round(n * 1000) / 1000;

// Angle convention: 0 points straight down, +90 points right, -90 left,
// 180 points up. This matches SVG's y-down coordinate space.
export function pointAt(origin, angleDeg, length) {
  const a = Number(angleDeg) * DEG;
  return {
    x: round(origin.x + Math.sin(a) * length),
    y: round(origin.y + Math.cos(a) * length),
  };
}

export function dist(a, b) {
  return Math.hypot((a?.x || 0) - (b?.x || 0), (a?.y || 0) - (b?.y || 0));
}

export function angleOf(from, to) {
  return Math.atan2((to?.x || 0) - (from?.x || 0), (to?.y || 0) - (from?.y || 0)) / DEG;
}

// --------------------------- joint limits ---------------------------------
// Elbows and knees only bend one way in a human silhouette. Shoulders and
// hips are wide but cannot spin a full circle.
export const JOINT_LIMITS = {
  shoulder: [-175, 175],
  elbow: [-150, 30],
  hip: [-100, 120],
  knee: [-150, 5],
  torso: [-35, 70],
  head: [-45, 45],
};

export function clampJoint(part, angle) {
  const lim = JOINT_LIMITS[part] || [-180, 180];
  return clamp(Number(angle) || 0, lim[0], lim[1]);
}

// ------------------------------ poses -------------------------------------
// Every pose is a set of joint angles. Missing values fall back to idle.
export const IDLE_POSE = {
  torso: 0, head: 0,
  lShoulder: -9, lElbow: 6, rShoulder: 9, rElbow: 6,
  lHip: 4, lKnee: 2, rHip: -4, rKnee: 2,
};

export const POSE_ANGLES = {
  idle: {},
  talk: {rShoulder: 34, rElbow: 58, lShoulder: -12, head: 3},
  point: {rShoulder: 74, rElbow: 2, lShoulder: -12, head: -4},
  wave: {rShoulder: 142, rElbow: -38, lShoulder: -10, head: -6},
  think: {rShoulder: 26, rElbow: 118, lShoulder: -14, head: -8, torso: -3},
  shrug: {lShoulder: -52, lElbow: 82, rShoulder: 52, rElbow: 82, head: 4},
  celebrate: {lShoulder: -150, lElbow: -18, rShoulder: 150, rElbow: -18, lHip: 14, rHip: -14, head: -8},
  sit: {torso: 8, lHip: 84, lKnee: -82, rHip: 78, rKnee: -76, lShoulder: -16, rShoulder: 16},
  walk: {lHip: 24, lKnee: 12, rHip: -22, rKnee: 26, lShoulder: -24, rShoulder: 24, lElbow: 10, rElbow: 10},
  run: {torso: 12, lHip: 42, lKnee: 52, rHip: -38, rKnee: 62, lShoulder: -44, rShoulder: 44, lElbow: 58, rElbow: 58},
  jump: {lHip: 36, lKnee: 54, rHip: -20, rKnee: 38, lShoulder: -128, rShoulder: 128, head: -4},
  fall: {torso: 26, lHip: 40, lKnee: 30, rHip: -34, rKnee: 24, lShoulder: -118, rShoulder: 118, head: 12},
  surprised: {lShoulder: -88, lElbow: -18, rShoulder: 88, rElbow: -18, head: -10, torso: -4},
  sad: {torso: 12, head: 16, lShoulder: -4, rShoulder: 4, lElbow: 14, rElbow: 14, lHip: 2, rHip: -2},
  angry: {torso: 10, head: -8, lShoulder: -28, lElbow: 36, rShoulder: 28, rElbow: 36, lHip: 12, rHip: -12},
  lift: {lShoulder: -156, lElbow: -12, rShoulder: 156, rElbow: -12, torso: -4, head: -6},
  throw: {rShoulder: 104, rElbow: 22, lShoulder: -34, lElbow: 46, torso: 8, rHip: -12},
  hands_up: {lShoulder: -164, lElbow: -6, rShoulder: 164, rElbow: -6, head: -4},
  bow: {torso: 58, head: 22, lShoulder: -6, rShoulder: 6, lElbow: 4, rElbow: 4},
  facepalm: {rShoulder: 22, rElbow: 132, head: 14, torso: 6, lShoulder: -8},
};

export function poseAngles(id) {
  const key = pickId(id, POSE_IDS, 'idle');
  return {...IDLE_POSE, ...(POSE_ANGLES[key] || {})};
}

export function interpolatePose(a, b, t) {
  const pa = poseAngles(a);
  const pb = poseAngles(b);
  const k = clamp(Number(t) || 0, 0, 1);
  const out = {};
  for (const key of Object.keys(IDLE_POSE)) {
    out[key] = round(pa[key] + (pb[key] - pa[key]) * k);
  }
  return out;
}

// ------------------------- forward kinematics -----------------------------
export function forwardKinematics(rawPose, {x = 100, y = SKELETON.hipY} = {}) {
  const pose = {
    torso: clampJoint('torso', rawPose?.torso),
    head: clampJoint('head', rawPose?.head),
    lShoulder: clampJoint('shoulder', rawPose?.lShoulder),
    lElbow: clampJoint('elbow', rawPose?.lElbow),
    rShoulder: clampJoint('shoulder', rawPose?.rShoulder),
    rElbow: clampJoint('elbow', rawPose?.rElbow),
    lHip: clampJoint('hip', rawPose?.lHip),
    lKnee: clampJoint('knee', rawPose?.lKnee),
    rHip: clampJoint('hip', rawPose?.rHip),
    rKnee: clampJoint('knee', rawPose?.rKnee),
  };
  const hip = {x, y};
  const chest = pointAt(hip, 180 + pose.torso, SKELETON.torso);
  const neck = pointAt(chest, 180 + pose.torso, SKELETON.neck);
  const head = pointAt(neck, 180 + pose.torso + pose.head, SKELETON.headR + 4);

  // Shoulders sit on the axis perpendicular to the leaned torso.
  const lShoulder = pointAt(chest, pose.torso - 90, SKELETON.shoulderWidth);
  const rShoulder = pointAt(chest, pose.torso + 90, SKELETON.shoulderWidth);

  const lElbow = pointAt(lShoulder, pose.torso + pose.lShoulder, SKELETON.upperArm);
  const lHand = pointAt(lElbow, pose.torso + pose.lShoulder + pose.lElbow, SKELETON.lowerArm);
  const rElbow = pointAt(rShoulder, pose.torso + pose.rShoulder, SKELETON.upperArm);
  const rHand = pointAt(rElbow, pose.torso + pose.rShoulder + pose.rElbow, SKELETON.lowerArm);

  const lHip = {x: hip.x - SKELETON.hipWidth, y: hip.y};
  const rHip = {x: hip.x + SKELETON.hipWidth, y: hip.y};
  const lKnee = pointAt(lHip, pose.lHip, SKELETON.upperLeg);
  const lFoot = pointAt(lKnee, pose.lHip + pose.lKnee, SKELETON.lowerLeg);
  const rKnee = pointAt(rHip, pose.rHip, SKELETON.upperLeg);
  const rFoot = pointAt(rKnee, pose.rHip + pose.rKnee, SKELETON.lowerLeg);

  return {
    hip, chest, neck, head,
    lShoulder, lElbow, lHand, rShoulder, rElbow, rHand,
    lHip, lKnee, lFoot, rHip, rKnee, rFoot,
    angles: pose,
    bounds: boundsOf([head, lHand, rHand, lFoot, rFoot, chest]),
  };
}

function boundsOf(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys)};
}

// ----------------------------- two-bone IK --------------------------------
// Solve a shoulder/elbow (or hip/knee) so the hand/foot reaches `target`.
// `bend` picks the elbow side: +1 bends one way, -1 the other. Unreachable
// targets are clamped to the nearest reachable point instead of stretching.
export function solveTwoBoneIK({root, target, l1, l2, bend = 1, limits = false}) {
  const a = {x: Number(root?.x) || 0, y: Number(root?.y) || 0};
  const t = {x: Number(target?.x) || 0, y: Number(target?.y) || 0};
  const minReach = Math.abs(l1 - l2) + 0.001;
  const maxReach = l1 + l2 - 0.001;
  const raw = dist(a, t);
  const d = clamp(raw, minReach, maxReach);
  const base = angleOf(a, t);
  const cosElbow = clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1);
  const elbowMag = Math.acos(cosElbow) / DEG;
  const elbowOffset = Math.atan2(l2 * Math.sin(elbowMag * DEG), l1 + l2 * Math.cos(elbowMag * DEG)) / DEG;
  const shoulder = base - bend * elbowOffset;
  const elbow = bend * elbowMag;
  const mid = pointAt(a, shoulder, l1);
  const end = pointAt(mid, shoulder + elbow, l2);
  return {
    root: a,
    mid,
    end,
    shoulder: limits ? clampJoint('shoulder', shoulder) : shoulder,
    elbow: limits ? clampJoint('elbow', elbow) : elbow,
    reachable: raw >= minReach && raw <= maxReach,
    distance: round(raw),
    clampedDistance: round(d),
  };
}

// ------------------------- procedural locomotion --------------------------
// A walk/run cycle from a phase 0..1. Used when the pose is walk or run.
export function locomotionPose(kind, phase) {
  const p = ((Number(phase) || 0) % 1 + 1) % 1;
  const run = kind === 'run';
  const swing = Math.sin(p * Math.PI * 2);
  const lift = Math.max(0, Math.cos(p * Math.PI * 2));
  const amp = run ? 40 : 22;
  const kneeAmp = run ? 60 : 26;
  return {
    torso: run ? 12 : 2,
    head: run ? -4 : 0,
    lShoulder: -swing * (run ? 48 : 22),
    rShoulder: swing * (run ? 48 : 22),
    lElbow: run ? 58 : 12,
    rElbow: run ? 58 : 12,
    lHip: swing * amp,
    rHip: -swing * amp,
    lKnee: Math.max(0, -swing) * kneeAmp + lift * (run ? 20 : 4),
    rKnee: Math.max(0, swing) * kneeAmp + lift * (run ? 20 : 4),
  };
}

// ------------------------- deterministic motion ---------------------------
export function blinkAmount(frame, seed, fps = 30) {
  const s = typeof seed === 'number' ? seed : seedFrom(seed);
  const period = Math.round((3.1 + (s % 9) * 0.27) * fps);
  const offset = s % Math.max(1, period);
  const phase = ((frame + offset) % period) / period;
  const blinkWindow = 0.11;
  if (phase > blinkWindow) return 0;
  const t = phase / blinkWindow;
  return round(Math.sin(t * Math.PI));
}

export function breathAmount(frame, seed, fps = 30) {
  const s = typeof seed === 'number' ? seed : seedFrom(seed);
  const period = (2.6 + (s % 5) * 0.18) * fps;
  return round(Math.sin((frame / period) * Math.PI * 2));
}

export function lookAt(head, target, maxDeg = 32) {
  if (!head || !target) return 0;
  const a = angleOf(head, target);
  // Convert to a small head turn: 0 is forward (down the screen).
  return round(clamp(a, -maxDeg, maxDeg) * 0.35);
}

export function dampedSpring({from = 0, to = 1, t = 0, stiffness = 120, damping = 16}) {
  const dt = Math.max(0, Number(t) || 0);
  const x0 = Number(from) || 0;
  const target = Number(to) || 0;
  const omega = Math.sqrt(stiffness);
  const zeta = damping / (2 * omega);
  const delta = x0 - target;
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    return round(target + Math.exp(-zeta * omega * dt) * (delta * Math.cos(omegaD * dt) + ((zeta * omega * delta) / omegaD) * Math.sin(omegaD * dt)));
  }
  return round(target + delta * Math.exp(-omega * dt) * (1 + omega * dt));
}

export function easeInOut(t) {
  const x = clamp(Number(t) || 0, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

// Emotion -> face shape ids used by the rig's face component.
export const EMOTION_FACES = {
  neutral: {brow: 0, mouth: 'flat', eye: 1},
  happy: {brow: -2, mouth: 'smile', eye: 1},
  sad: {brow: 4, mouth: 'frown', eye: 0.9},
  angry: {brow: -6, mouth: 'grit', eye: 0.85},
  surprised: {brow: -7, mouth: 'o', eye: 1.25},
  thinking: {brow: -2, mouth: 'side', eye: 0.95},
  scared: {brow: 6, mouth: 'wavy', eye: 1.2},
  excited: {brow: -3, mouth: 'grin', eye: 1.1},
};

export function emotionFace(id) {
  return EMOTION_FACES[pickId(id, EMOTION_IDS, 'neutral')] || EMOTION_FACES.neutral;
}

// Seeded mouth shape from text. Mirrors the presenter's character mapping so
// the stickman lip-syncs from narration word timings when alignment exists.
export function mouthForChar(ch) {
  const c = String(ch || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!c || /\s/.test(c)) return 'closed';
  if (/[aeæàáâäå]/.test(c)) return 'wide';
  if (/[ouòóôöùúûüø]/.test(c)) return 'round';
  if (/[iyìíîïýÿı]/.test(c)) return 'small';
  if (/[mbp]/.test(c)) return 'closed';
  if (/[fvszcxh]/.test(c)) return 'small';
  return 'small';
}
