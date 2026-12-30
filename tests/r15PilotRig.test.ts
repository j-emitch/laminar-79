import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EmbodiedPilotRig } from '../src/cockpit/ikHands';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { buildCalibrationCourse } from '../src/sim/surface/parkourCoursesA';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';

const REPO_ROOT = path.resolve(__dirname, '..');
const DEG_TO_RAD = Math.PI / 180;
const DT_60 = 1 / 60;
const ON_FOOT_FIXED_DT = 1 / 120;
const TWO_PI = Math.PI * 2;

const BASE_PARAMS: Pilot3DPoseParams = {
  leanX: 0,
  leanZ: 0,
  crouch: 0,
  armReach: 0.15,
  windPull: 0,
  breathRateHz: 0.28,
  agsmActive: false,
  walkPhase: 0.4,
  airborne: false,
  sailSide: 1,
  boostLevel: 0,
};

function extractFunctionBody(src: string, signature: string): string {
  const start = src.indexOf(signature);
  expect(start, `missing ${signature}`).toBeGreaterThan(-1);
  const braceOpen = src.indexOf('{', start);
  let depth = 0;
  for (let i = braceOpen; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(braceOpen, i + 1);
    }
  }
  throw new Error(`unclosed function body for ${signature}`);
}

describe('Round 15 Wave 15A pilot 1P rig, hand poses, vault pre-reach & EmbodiedPilotRig chirality', () => {
  it('keeps both upperGroup meshes and elbow pads visible in 1P mode with exact bone lengths', () => {
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      const upL = rig.group.getObjectByName('pilot3d_arm_upper_l')!;
      const upR = rig.group.getObjectByName('pilot3d_arm_upper_r')!;
      const elL = rig.group.getObjectByName('pilot3d_elbow_l')!;
      const elR = rig.group.getObjectByName('pilot3d_elbow_r')!;
      const hL = rig.group.getObjectByName('pilot3d_hand_l')!;
      const hR = rig.group.getObjectByName('pilot3d_hand_r')!;

      expect(upL.visible).toBe(true);
      expect(upR.visible).toBe(true);

      const pA = new THREE.Vector3();
      const pB = new THREE.Vector3();
      for (const pose of ['standing_idle', 'crouching', 'sprinting', 'vaulting', 'wall_run_left'] as const) {
        for (let i = 0; i < 30; i++) {
          rig.setLocomotionContext({ eyePitchRad: -35 * DEG_TO_RAD });
          rig.update(pose, { ...BASE_PARAMS, airborne: pose === 'vaulting' || pose === 'wall_run_left' }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);
        expect(upL.visible, `${pose} left upperGroup`).toBe(true);
        expect(upR.visible, `${pose} right upperGroup`).toBe(true);
        expect(upL.getWorldPosition(pA).distanceTo(elL.getWorldPosition(pB))).toBeCloseTo(PILOT_RIG_METRICS.upperArmLen, 5);
        expect(elL.getWorldPosition(pA).distanceTo(hL.getWorldPosition(pB))).toBeCloseTo(PILOT_RIG_METRICS.foreArmLen, 5);
        expect(upR.getWorldPosition(pA).distanceTo(elR.getWorldPosition(pB))).toBeCloseTo(PILOT_RIG_METRICS.upperArmLen, 5);
        expect(elR.getWorldPosition(pA).distanceTo(hR.getWorldPosition(pB))).toBeCloseTo(PILOT_RIG_METRICS.foreArmLen, 5);
      }
    } finally {
      rig.dispose();
    }
  });

  it('drops speed-vault unpinned right hand to lower chest/hip counterbalance well below head height', () => {
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      for (let i = 0; i < 45; i++) {
        rig.update('vaulting', { ...BASE_PARAMS, walkPhase: 0.3 * TWO_PI, airborne: true }, DT_60, i * DT_60);
      }
      const hR = rig.group.getObjectByName('pilot3d_hand_r')!;
      const fR = rig.group.getObjectByName('pilot3d_fingers_r')!;
      expect(hR.position.y).toBeLessThan(PILOT_RIG_METRICS.headPivotY - 0.12);
      expect(hR.position.y).toBeGreaterThan(0.08);
      expect(fR.rotation.x).toBeGreaterThan(0.95);
    } finally {
      rig.dispose();
    }
  });

  it('pitches wall-run braced hands upward ~67° with thumbs forward and >= -0.2 vertically', () => {
    const rig = createPilot3DModel();
    const vs = buildVelvetShearCourse();
    const wallBase = vs.pieces.find((p) => p.kind === 'wall')!;
    const vHandQ = new THREE.Quaternion();
    const vFing = new THREE.Vector3();
    const vHp = new THREE.Vector3();
    const vTp = new THREE.Vector3();
    const vThumbDir = new THREE.Vector3();
    try {
      rig.setFirstPersonMode(true);
      for (const side of [-1, 1] as const) {
        const wallFaceX = side * 0.37;
        const wallPiece = {
          ...wallBase,
          x: wallFaceX + side * wallBase.obb.hx,
          z: -4,
          deckY: 4,
          obb: { ...wallBase.obb, cx: wallFaceX + side * wallBase.obb.hx, cy: 2, cz: -4, hy: 2, hz: 12 },
        };
        const st = createParkourState();
        const out = createParkourOutput();
        st.mode = 'wall_run';
        st.activePieceId = wallPiece.id;
        st.activePieceKind = wallPiece.kind;
        st.grounded = false;
        st.x = 0;
        st.y = 0;
        st.z = 0;
        st.vz = -8.2;
        st.yawRad = -side * 0.6;
        st.wallSideSign = side;
        st.wallFaceX = wallFaceX;
        st.wallFaceZ = 0;
        st.wallNormalX = -side;
        st.wallNormalZ = 0;
        st.wallDirX = 0;
        st.wallDirZ = -1;
        st.wallRunMaxDuration = 3.0;
        st.lastUpHeld = true;
        rig.resetContactPinState();
        rig.group.rotation.y = st.yawRad;
        for (let i = 0; i < 35; i++) {
          stepParkour(
            st,
            out,
            { moveForward: 1, moveRight: 0, yawRad: st.yawRad, upHeld: true, upPressed: false, downHeld: false, downPressed: false, quickTurnPressed: false },
            [wallPiece],
            () => 0,
            () => -500,
            9.81,
            DT_60
          );
          const tL = side < 0 ? { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ } : null;
          const tR = side > 0 ? { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ } : null;
          rig.group.position.set(st.x, st.y, st.z);
          rig.setLocomotionContext({
            eyePitchRad: 0,
            handTargetL: tL,
            handTargetR: tR,
            handLockL: tL ? 1 : 0,
            handLockR: tR ? 1 : 0,
            wallNormalX: st.wallNormalX,
            wallNormalZ: st.wallNormalZ,
            wallDirX: st.wallDirX,
            wallDirZ: st.wallDirZ,
            wallFaceX: st.wallFaceX,
            wallFaceZ: st.wallFaceZ,
          });
          rig.update(side < 0 ? 'wall_run_left' : 'wall_run_right', { ...BASE_PARAMS, walkPhase: i * 0.14, airborne: true }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);
        const sTag = side < 0 ? 'l' : 'r';
        const hObj = rig.group.getObjectByName(`pilot3d_hand_${sTag}`)!;
        const tObj = rig.group.getObjectByName(`pilot3d_thumb_${sTag}`)!;
        hObj.getWorldQuaternion(vHandQ);
        vFing.set(0, -1, 0).applyQuaternion(vHandQ);
        vThumbDir.subVectors(tObj.getWorldPosition(vTp), hObj.getWorldPosition(vHp)).normalize();
        const thumbDotDir = vThumbDir.x * st.wallDirX + vThumbDir.z * st.wallDirZ;
        expect(vFing.y).toBeGreaterThan(0.55);
        expect(thumbDotDir).toBeGreaterThan(0.4);
        expect(vThumbDir.y).toBeGreaterThanOrEqual(-0.2);
      }
    } finally {
      rig.dispose();
    }
  });

  it('keeps idle/crouch/gait hands rotated medially inward (palms facing thighs, thumbs forward)', () => {
    const rig = createPilot3DModel();
    const qL = new THREE.Quaternion();
    const qR = new THREE.Quaternion();
    const palmL = new THREE.Vector3();
    const palmR = new THREE.Vector3();
    const thumbL = new THREE.Vector3();
    const thumbR = new THREE.Vector3();
    try {
      for (const pose of ['standing_idle', 'crouching', 'walking', 'sprinting'] as const) {
        rig.resetContactPinState();
        for (let i = 0; i < 40; i++) {
          rig.update(pose, { ...BASE_PARAMS, crouch: pose === 'crouching' ? 0.55 : 0 }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);
        rig.group.getObjectByName('pilot3d_hand_l')!.getWorldQuaternion(qL);
        rig.group.getObjectByName('pilot3d_hand_r')!.getWorldQuaternion(qR);
        palmL.set(0, 0, -1).applyQuaternion(qL);
        palmR.set(0, 0, -1).applyQuaternion(qR);
        thumbL.set(-1, 0, 0).applyQuaternion(qL);
        thumbR.set(1, 0, 0).applyQuaternion(qR);
        expect(palmL.x, `${pose} palmL`).toBeGreaterThan(0.8);
        expect(palmR.x, `${pose} palmR`).toBeLessThan(-0.8);
        expect(thumbL.z, `${pose} thumbL`).toBeLessThan(-0.25);
        expect(thumbR.z, `${pose} thumbR`).toBeLessThan(-0.25);
      }
    } finally {
      rig.dispose();
    }
  });

  it('hoists ensureUncrossedFootTarget out of stepSingleFootPin for zero closures across update()', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'pilot3dModel.ts'), 'utf8');
    expect(src).not.toContain('const ensureUncrossedTarget =');
    for (const sig of [
      'function ensureUncrossedFootTarget(',
      'function stepSingleFootPin(',
      'function applyContactPinningAndSlope(',
      'function applyPoseAndKinematics(',
      'function applyFirstPersonShoulderPullback(',
      'function update(',
    ]) {
      const body = extractFunctionBody(src, sig);
      expect(body).not.toContain('=>');
      expect(body).not.toMatch(/return\s*\[/);
    }
  });

  it('drives symmetric vault_block pre-reach and live sprinting -> kong_vault dual palms', () => {
    const cal = buildCalibrationCourse();
    const blk = cal.pieces.find((p) => p.id === 'cal_vault_block_1')!;
    const kbY = blk.deckY - 1.08;
    const st = createParkourState();
    const out = createParkourOutput();
    st.mode = 'ground';
    st.grounded = true;
    st.x = blk.x;
    st.y = kbY;
    st.z = blk.z + blk.obb.hz + 2.4;
    st.vz = -8.2;
    st.lastUpHeld = true;

    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      rig.group.position.set(st.x, st.y, st.z);
      for (let i = 0; i < 24; i++) {
        rig.setLocomotionContext({ eyePitchRad: 0, grounded: true, forwardSpeedMps: 8.2 });
        rig.update('sprinting', { ...BASE_PARAMS, walkPhase: i * 0.14 }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
      }
      let preReachRightTicks = 0;
      let samples = 0;
      let minPalmDown = Infinity;
      let maxCurl = 0;
      let maxPron = 0;
      const vHandQ = new THREE.Quaternion();
      const vUpperQ = new THREE.Quaternion();
      const vForeQ = new THREE.Quaternion();
      const vPalm = new THREE.Vector3();
      const vUpperX = new THREE.Vector3();
      const vForeZ = new THREE.Vector3();

      for (let i = 0; i < 100; i++) {
        stepParkour(
          st,
          out,
          { moveForward: 1, moveRight: 0, yawRad: 0, upHeld: true, upPressed: false, downHeld: false, downPressed: false, quickTurnPressed: false },
          [blk],
          () => kbY,
          () => -500,
          9.81,
          ON_FOOT_FIXED_DT
        );
        if (st.mode === 'ground' && out.contactLockR > 0.01) {
          preReachRightTicks++;
          expect(out.contactLockR).toBeCloseTo(out.contactLockL, 4);
        }
        const inKong = (st.mode as string) === 'vault';
        const tV = inKong ? st.stateTimer / Math.max(0.08, st.vaultDuration) : 0;
        rig.group.position.set(st.x, st.y, st.z);
        const tL = out.contactLockL > 0.01 ? { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ } : null;
        const tR = out.contactLockR > 0.01 ? { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ } : null;
        rig.setLocomotionContext({
          eyePitchRad: 0,
          grounded: st.grounded,
          forwardSpeedMps: Math.hypot(st.vx, st.vz),
          handTargetL: tL,
          handTargetR: tR,
          handLockL: out.contactLockL,
          handLockR: out.contactLockR,
        });
        rig.update(
          inKong ? 'vaulting' : 'sprinting',
          { ...BASE_PARAMS, walkPhase: inKong ? tV * TWO_PI : (24 + i) * 0.14, airborne: !st.grounded },
          ON_FOOT_FIXED_DT,
          1 + i * ON_FOOT_FIXED_DT
        );
        if (inKong && tV >= 0.16 && tV <= 0.29) {
          samples++;
          rig.group.updateMatrixWorld(true);
          for (const sTag of ['l', 'r'] as const) {
            const hObj = rig.group.getObjectByName(`pilot3d_hand_${sTag}`)!;
            const fObj = rig.group.getObjectByName(`pilot3d_fingers_${sTag}`)!;
            const iObj = rig.group.getObjectByName(`pilot3d_index_${sTag}`)!;
            const uObj = rig.group.getObjectByName(`pilot3d_arm_upper_${sTag}`)!;
            const frObj = rig.group.getObjectByName(`pilot3d_arm_fore_${sTag}`)!;
            hObj.getWorldQuaternion(vHandQ);
            minPalmDown = Math.min(minPalmDown, -vPalm.set(0, 0, -1).applyQuaternion(vHandQ).y);
            maxCurl = Math.max(maxCurl, Math.abs(fObj.rotation.x), Math.abs(iObj.rotation.x));
            uObj.getWorldQuaternion(vUpperQ);
            frObj.getWorldQuaternion(vForeQ);
            maxPron = Math.max(
              maxPron,
              Math.abs(vForeZ.set(0, 0, 1).applyQuaternion(vForeQ).dot(vUpperX.set(1, 0, 0).applyQuaternion(vUpperQ)))
            );
          }
        }
      }

      expect(preReachRightTicks).toBeGreaterThan(0);
      expect(samples).toBeGreaterThan(0);
      expect(minPalmDown).toBeGreaterThanOrEqual(0.85);
      expect(maxCurl).toBeLessThanOrEqual(0.05);
      expect(maxPron).toBeLessThanOrEqual(0.05);
    } finally {
      rig.dispose();
    }
  });

  it('validates EmbodiedPilotRig hand chirality alongside Pilot3DModel', () => {
    const emb = new EmbodiedPilotRig();
    try {
      const embAny = emb as unknown as {
        leftArm: { handGroup: THREE.Group; thumbBasePivot: THREE.Object3D; fingers: Array<{ proxPivot: THREE.Object3D }> };
        rightArm: { handGroup: THREE.Group; thumbBasePivot: THREE.Object3D; fingers: Array<{ proxPivot: THREE.Object3D }> };
      };
      emb.group.updateMatrixWorld(true);
      const crossE = new THREE.Vector3(0, 0, -1).cross(new THREE.Vector3(0, -1, 0));
      const tL = embAny.leftArm.handGroup.worldToLocal(embAny.leftArm.thumbBasePivot.getWorldPosition(new THREE.Vector3()));
      const iL = embAny.leftArm.handGroup.worldToLocal(embAny.leftArm.fingers[0].proxPivot.getWorldPosition(new THREE.Vector3()));
      const tR = embAny.rightArm.handGroup.worldToLocal(embAny.rightArm.thumbBasePivot.getWorldPosition(new THREE.Vector3()));
      const iR = embAny.rightArm.handGroup.worldToLocal(embAny.rightArm.fingers[0].proxPivot.getWorldPosition(new THREE.Vector3()));
      expect(tL.dot(crossE)).toBeLessThan(-0.02);
      expect(tR.dot(crossE)).toBeGreaterThan(0.02);
      expect(Math.sign(iL.x)).toBe(Math.sign(tL.x));
      expect(Math.sign(iR.x)).toBe(Math.sign(tR.x));
    } finally {
      emb.dispose();
    }
  });
});
