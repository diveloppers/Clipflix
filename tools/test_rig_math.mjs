// Rig math: forward kinematics, two-bone IK reach, joint limits, the
// procedural walk cycle and deterministic blink/breath.
import assert from 'node:assert/strict';
import {
  forwardKinematics, solveTwoBoneIK, clampJoint, poseAngles, interpolatePose,
  locomotionPose, blinkAmount, breathAmount, lookAt, dampedSpring, SKELETON, JOINT_LIMITS,
} from '../lib/rig.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name); throw e; }
}

test('all 20 poses produce finite joints', () => {
  for (const pose of ['idle', 'talk', 'point', 'wave', 'think', 'shrug', 'celebrate', 'sit', 'walk', 'run', 'jump', 'fall', 'surprised', 'sad', 'angry', 'lift', 'throw', 'hands_up', 'bow', 'facepalm']) {
    const k = forwardKinematics(poseAngles(pose));
    for (const [name, pt] of Object.entries(k)) {
      if (pt && typeof pt === 'object' && 'x' in pt) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), `${pose}.${name} is finite`);
      }
    }
  }
});

test('the head stays above the chest and the feet reach the ground', () => {
  const k = forwardKinematics(poseAngles('idle'));
  assert.ok(k.head.y < k.chest.y, 'head above chest');
  assert.ok(k.lFoot.y > SKELETON.hipY + 30, 'feet below hips');
  assert.ok(Math.abs(k.lFoot.y - k.rFoot.y) < 12, 'feet roughly level');
});

test('joint limits clamp impossible angles', () => {
  assert.equal(clampJoint('knee', 200), JOINT_LIMITS.knee[1]);
  assert.equal(clampJoint('elbow', 100), JOINT_LIMITS.elbow[1]);
  assert.equal(clampJoint('head', -999), JOINT_LIMITS.head[0]);
});

test('IK reaches a target inside the arm', () => {
  const root = {x: 100, y: 100};
  const target = {x: 130, y: 120};
  const ik = solveTwoBoneIK({root, target, l1: 22, l2: 20, bend: 1});
  assert.equal(ik.reachable, true);
  assert.ok(Math.hypot(ik.end.x - target.x, ik.end.y - target.y) < 0.01, 'end lands on the target');
});

test('IK clamps an unreachable target instead of stretching', () => {
  const root = {x: 100, y: 100};
  const ik = solveTwoBoneIK({root, target: {x: 400, y: 100}, l1: 22, l2: 20, bend: -1});
  assert.equal(ik.reachable, false);
  assert.ok(ik.clampedDistance <= 42);
  assert.ok(Math.hypot(ik.end.x - root.x, ik.end.y - root.y) <= 42.01);
});

test('IK with limits returns legal joint angles', () => {
  const ik = solveTwoBoneIK({root: {x: 0, y: 0}, target: {x: 10, y: 30}, l1: 22, l2: 20, bend: 1, limits: true});
  assert.ok(ik.shoulder >= JOINT_LIMITS.shoulder[0] && ik.shoulder <= JOINT_LIMITS.shoulder[1]);
  assert.ok(ik.elbow >= JOINT_LIMITS.elbow[0] && ik.elbow <= JOINT_LIMITS.elbow[1]);
});

test('walk and run cycles are deterministic and differ', () => {
  const a = locomotionPose('walk', 0.25);
  const b = locomotionPose('walk', 0.25);
  const c = locomotionPose('walk', 0.75);
  const run = locomotionPose('run', 0.25);
  assert.deepEqual(a, b);
  assert.notEqual(a.lHip, c.lHip);
  assert.ok(Math.abs(run.lHip) > Math.abs(a.lHip));
});

test('pose interpolation moves from A to B', () => {
  const start = interpolatePose('idle', 'wave', 0);
  const mid = interpolatePose('idle', 'wave', 0.5);
  const end = interpolatePose('idle', 'wave', 1);
  assert.equal(start.rShoulder, poseAngles('idle').rShoulder);
  assert.equal(end.rShoulder, poseAngles('wave').rShoulder);
  assert.ok(mid.rShoulder > start.rShoulder && mid.rShoulder < end.rShoulder);
});

test('blink and breath are seeded, bounded and deterministic', () => {
  for (let f = 0; f < 300; f++) {
    const b = blinkAmount(f, 'pip', 30);
    assert.ok(b >= 0 && b <= 1);
    assert.equal(b, blinkAmount(f, 'pip', 30));
    const br = breathAmount(f, 'pip', 30);
    assert.ok(br >= -1 && br <= 1);
  }
});

test('lookAt is clamped and spring is stable', () => {
  const a = lookAt({x: 100, y: 100}, {x: 500, y: 100});
  assert.ok(Math.abs(a) <= 32);
  const s = dampedSpring({from: 0, to: 1, t: 0.5});
  assert.ok(s >= 0 && s <= 1.2);
});

console.log(`\n${passed} rig math tests passed`);
