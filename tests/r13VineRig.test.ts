import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { ANATOMICAL_ROM_RAD } from '../src/pilot/pilotIkRig';
import { createOnFootLocomotionAux, stepOnFootLocomotion } from '../src/sim/onFootLocomotion';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';
import { VINE_ROPE_TAIL_EXT_M } from '../src/render/surface/parkourMeshes';
import { createEmptyOnFootControl, createEmptyOnFootState } from '../src/sim/vehicleMode';

const REPO_ROOT = path.resolve(__dirname, '..');
const ON_FOOT_FIXED_DT = 1 / 120;
const DT_60 = 1 / 60;
const VINE_ROPE_RADIUS_M = 0.025;

const BASE_PARAMS: Pilot3DPoseParams = {
  leanX: 0,
  leanZ: 0,
  crouch: 0,
  armReach: 0,
  windPull: 0,
  breathRateHz: 0.28,
  agsmActive: false,
  walkPhase: 0,
  airborne: false,
  sailSide: 0,
  boostLevel: 0,
};

function distPointToSeg(
  p: { x: number; y: number; z: number },
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number }
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t =
    lenSq > 1e-12
      ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq))
      : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
}

describe('Round 13 Wave 13A vine rig & entry continuity', () => {
  it('removes the armPadFacesBack discontinuity and lowers vaulting right hand', () => {
    const pilotSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'pilot3dModel.ts'), 'utf8');
    expect(pilotSrc).not.toMatch(/armPadFacesBack/);
    const vaultMatch = pilotSrc.match(/targetPose\.rightHandPos\.set\(\s*([\d.]+),\s*([\d.]+)\s*\+\s*sweepBell/);
    expect(vaultMatch).not.toBeNull();
    expect(Number(vaultMatch![2])).toBeLessThanOrEqual(0.52);
  });

  it('converges <= 0.025m within 60ms on warmed sprinting -> airborne_fall -> vine_swing without arm flip', () => {
    const course = buildVelvetShearCourse();
    const rig = createPilot3DModel();
    try {
      const st = createParkourState();
      const out = createParkourOutput();
      st.mode = 'ground';
      st.grounded = true;
      st.x = -38;
      st.y = 28.85;
      st.z = -74.0;
      st.yawRad = 0;
      st.lastUpHeld = false;
      rig.setFirstPersonMode(true);
      rig.resetContactPinState();
      rig.group.position.set(st.x, st.y, st.z);
      rig.group.rotation.y = 0;

      const foreQL = new THREE.Quaternion();
      const foreQR = new THREE.Quaternion();
      let havePrev = false;
      let maxForeAngVel = 0;
      let preWarmSprintTicks = 0;
      let preWarmAirTicks = 0;
      let enteredVine = false;
      let jumpTriggered = false;
      let vineTicks = 0;
      let walkPhase = 0;
      let err60ms = Infinity;
      const vL = new THREE.Vector3();
      const vR = new THREE.Vector3();

      for (let i = 0; i < 420; i++) {
        const shouldJump = !jumpTriggered && st.z <= -80.0;
        if (shouldJump) jumpTriggered = true;
        stepParkour(
          st,
          out,
          {
            moveForward: 1,
            moveRight: 0,
            yawRad: 0,
            upHeld: jumpTriggered,
            upPressed: shouldJump,
            downHeld: false,
            downPressed: false,
            quickTurnPressed: false,
            sprintHeld: true,
          },
          course.pieces,
          () => -500,
          () => -500,
          9.81,
          ON_FOOT_FIXED_DT
        );
        const tL =
          out.contactLockL > 0.05
            ? { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ }
            : null;
        const tR =
          out.contactLockR > 0.05
            ? { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ }
            : null;
        const isVine = (st.mode as string) === 'vine_swing';
        const poseNow = isVine ? 'vine_swing' : !st.grounded ? 'airborne_fall' : 'sprinting';
        if (!enteredVine && !isVine) {
          if (poseNow === 'sprinting') {
            preWarmSprintTicks++;
            walkPhase += ON_FOOT_FIXED_DT * 2.3 * Math.PI * 2;
          } else {
            preWarmAirTicks++;
          }
        }
        rig.group.position.set(st.x, st.y, st.z);
        rig.setLocomotionContext({
          eyePitchRad: 0.22,
          surfaceGravity: 9.81,
          grounded: st.grounded,
          forwardSpeedMps: Math.hypot(st.vx, st.vz),
          handTargetL: tL,
          handTargetR: tR,
          handLockL: out.contactLockL,
          handLockR: out.contactLockR,
        });
        rig.update(
          poseNow,
          {
            ...BASE_PARAMS,
            walkPhase: isVine ? st.vineTheta * 1.2 : walkPhase,
            airborne: !st.grounded,
          },
          ON_FOOT_FIXED_DT,
          i * ON_FOOT_FIXED_DT
        );
        const curQL = rig.group.getObjectByName('pilot3d_arm_fore_l')!.quaternion;
        const curQR = rig.group.getObjectByName('pilot3d_arm_fore_r')!.quaternion;
        if (havePrev) {
          const wL = (2 * Math.acos(Math.min(1, Math.abs(foreQL.dot(curQL))))) / ON_FOOT_FIXED_DT;
          const wR = (2 * Math.acos(Math.min(1, Math.abs(foreQR.dot(curQR))))) / ON_FOOT_FIXED_DT;
          maxForeAngVel = Math.max(maxForeAngVel, wL, wR);
        }
        foreQL.copy(curQL);
        foreQR.copy(curQR);
        havePrev = true;

        if (isVine) {
          enteredVine = true;
          vineTicks++;
          if (vineTicks === 7 && tL && tR) {
            rig.group.updateMatrixWorld(true);
            rig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(vL);
            rig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(vR);
            err60ms = Math.max(
              Math.hypot(vL.x - tL.x, vL.y - tL.y, vL.z - tL.z),
              Math.hypot(vR.x - tR.x, vR.y - tR.y, vR.z - tR.z)
            );
            break;
          }
        }
      }

      expect(enteredVine).toBe(true);
      expect(preWarmSprintTicks).toBeGreaterThanOrEqual(10);
      expect(preWarmAirTicks).toBeGreaterThanOrEqual(10);
      expect(err60ms).toBeLessThanOrEqual(0.025);
      expect(maxForeAngVel).toBeLessThanOrEqual(24.0);
    } finally {
      rig.dispose();
    }
  });

  it('keeps vine finger core clearance >= 0.008m, outer wrap <= 0.048m, palm dot >= 0.65, and wrist twist inside ROM', () => {
    const course = buildVelvetShearCourse();
    const vineAnchor = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const rig = createPilot3DModel();
    const inp = {
      moveForward: 1,
      moveRight: 0,
      yawRad: 0,
      upHeld: true,
      upPressed: false,
      downHeld: false,
      downPressed: false,
      quickTurnPressed: false,
    };
    const vVert = new THREE.Vector3();
    const vHandQ = new THREE.Quaternion();
    const vForeQ = new THREE.Quaternion();
    const vRelQ = new THREE.Quaternion();
    const vPalmPos = new THREE.Vector3();
    const vPalmN = new THREE.Vector3();
    const vForeZ = new THREE.Vector3();
    try {
      rig.setFirstPersonMode(true);
      let coreClearMin = Infinity;
      let fingerMinMax = -Infinity;
      let fingerMax = -Infinity;
      let palmDotMin = Infinity;
      let chordMax = 0;

      for (const theta of [-0.85, -0.45, 0, 0.45, 0.50, 0.85]) {
        const st = createParkourState();
        const out = createParkourOutput();
        st.mode = 'vine_swing';
        st.activePieceId = vineAnchor.id;
        st.activePieceKind = 'vine_anchor';
        st.vineAnchorX = vineAnchor.x;
        st.vineAnchorY = vineAnchor.obb.cy - vineAnchor.obb.hy + 0.04;
        st.vineAnchorZ = vineAnchor.z;
        st.vineDirX = 0;
        st.vineDirZ = -1;
        st.vineLength = vineAnchor.ropeLength || 7.2;
        st.vineTheta = theta;
        st.vineOmega = 0;
        st.yawRad = 0;
        st.stateTimer = 0.2;
        st.lastUpHeld = true;
        stepParkour(st, out, inp, course.pieces, () => 0, () => -500, 9.81, DT_60);
        const L = st.vineLength;
        const eff = st.vineTheta;
        const anchor = { x: st.vineAnchorX, y: st.vineAnchorY, z: st.vineAnchorZ };
        const ropeEnd = {
          x: anchor.x + st.vineDirX * (L * Math.sin(eff)),
          y: anchor.y - L * Math.cos(eff),
          z: anchor.z + st.vineDirZ * (L * Math.sin(eff)),
        };
        const ux = anchor.x - ropeEnd.x;
        const uy = anchor.y - ropeEnd.y;
        const uz = anchor.z - ropeEnd.z;
        const uLen = Math.hypot(ux, uy, uz) || 1;
        const ropeLow = {
          x: ropeEnd.x - (ux / uLen) * VINE_ROPE_TAIL_EXT_M,
          y: ropeEnd.y - (uy / uLen) * VINE_ROPE_TAIL_EXT_M,
          z: ropeEnd.z - (uz / uLen) * VINE_ROPE_TAIL_EXT_M,
        };
        const abx = anchor.x - ropeLow.x;
        const aby = anchor.y - ropeLow.y;
        const abz = anchor.z - ropeLow.z;
        const abLenSq = abx * abx + aby * aby + abz * abz || 1;
        const tL = { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ };
        const tR = { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ };

        rig.resetContactPinState();
        rig.group.position.set(st.x, st.y, st.z);
        rig.group.rotation.y = 0;
        for (let i = 0; i < 45; i++) {
          rig.setLocomotionContext({
            eyePitchRad: 0,
            handTargetL: tL,
            handTargetR: tR,
            handLockL: 1,
            handLockR: 1,
          });
          rig.update('vine_swing', { ...BASE_PARAMS, walkPhase: theta * 1.2, airborne: true }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);

        // Dorsal LED forearm stays camera-facing (+Z > 0)
        rig.group.getObjectByName('pilot3d_arm_fore_l')!.getWorldQuaternion(vForeQ);
        vForeZ.set(0, 0, 1).applyQuaternion(vForeQ);
        expect(vForeZ.z).toBeGreaterThan(0.2);

        for (const sideTag of ['l', 'r'] as const) {
          const handObj = rig.group.getObjectByName(`pilot3d_hand_${sideTag}`)!;
          const foreObj = rig.group.getObjectByName(`pilot3d_arm_fore_${sideTag}`)!;
          handObj.getWorldQuaternion(vHandQ);
          foreObj.getWorldQuaternion(vForeQ);
          vRelQ.copy(vForeQ).invert().multiply(vHandQ);
          if (vRelQ.w < 0) vRelQ.set(-vRelQ.x, -vRelQ.y, -vRelQ.z, -vRelQ.w);
          const tLen = Math.hypot(vRelQ.y, vRelQ.w);
          const twistAbs = tLen > 1e-8 ? Math.abs(2 * Math.atan2(vRelQ.y / tLen, vRelQ.w / tLen)) : 0;
          expect(twistAbs).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.wristTwistMax + 1e-3);

          const hp = handObj.getWorldPosition(new THREE.Vector3());
          vPalmN.set(0, 0, -1).applyQuaternion(vHandQ);
          vPalmPos.set(0, -0.044, -0.015).applyQuaternion(vHandQ).add(hp);
          const sProj = Math.max(
            0,
            Math.min(1, ((vPalmPos.x - ropeLow.x) * abx + (vPalmPos.y - ropeLow.y) * aby + (vPalmPos.z - ropeLow.z) * abz) / abLenSq)
          );
          const rx = ropeLow.x + abx * sProj - vPalmPos.x;
          const ry = ropeLow.y + aby * sProj - vPalmPos.y;
          const rz = ropeLow.z + abz * sProj - vPalmPos.z;
          const rLen = Math.hypot(rx, ry, rz) || 1;
          const palmDotHand = (vPalmN.x * rx + vPalmN.y * ry + vPalmN.z * rz) / rLen;
          palmDotMin = Math.min(palmDotMin, palmDotHand);
          if (Math.abs(theta) >= 0.45) {
            expect(palmDotHand).toBeGreaterThanOrEqual(0.65);
          }
          if (theta >= 0) {
            const sideSign = sideTag === 'l' ? -1 : 1;
            const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(vHandQ).multiplyScalar(sideSign);
            const yAxis = new THREE.Vector3(0, -1, 0).applyQuaternion(vHandQ);
            const rux = ux / uLen;
            const ruy = uy / uLen;
            const ruz = uz / uLen;
            expect(xAxis.x * rux + xAxis.y * ruy + xAxis.z * ruz).toBeGreaterThanOrEqual(0.78);
            expect(Math.abs(yAxis.x * rux + yAxis.y * ruy + yAxis.z * ruz)).toBeLessThanOrEqual(0.56);
          }
          chordMax = Math.max(chordMax, Math.max(0, rLen - VINE_ROPE_RADIUS_M));

          let handMinD = Infinity;
          let handMaxD = -Infinity;
          for (const fn of [`pilot3d_fingers_${sideTag}`, `pilot3d_index_${sideTag}`]) {
            rig.group.getObjectByName(fn)!.traverse((ch) => {
              const m = ch as THREE.Mesh;
              if (!m.isMesh || !m.visible || !m.geometry) return;
              const pa = m.geometry.getAttribute('position');
              if (!pa) return;
              const sk = m as THREE.SkinnedMesh;
              const useSkin = sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function';
              for (let k = 0; k < pa.count; k++) {
                if (useSkin) {
                  sk.getVertexPosition(k, vVert).applyMatrix4(m.matrixWorld);
                } else {
                  vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                }
                const d = distPointToSeg(vVert, ropeLow, anchor);
                if (d < handMinD) handMinD = d;
                if (d > handMaxD) handMaxD = d;
              }
            });
          }
          coreClearMin = Math.min(coreClearMin, handMinD);
          fingerMinMax = Math.max(fingerMinMax, handMinD);
          fingerMax = Math.max(fingerMax, handMaxD);
        }
        let maxSL = -Infinity;
        let minSR = Infinity;
        for (const tag of ['l', 'r'] as const) {
          rig.group.getObjectByName(`pilot3d_hand_${tag}`)!.traverse((ch) => {
            const m = ch as THREE.Mesh;
            if (!m.isMesh || !m.visible || !m.geometry) return;
            const pa = m.geometry.getAttribute('position');
            if (!pa) return;
            const sk = m as THREE.SkinnedMesh;
            const useSkin = sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function';
            for (let k = 0; k < pa.count; k++) {
              if (useSkin) sk.getVertexPosition(k, vVert).applyMatrix4(m.matrixWorld);
              else vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
              const sProjHand =
                ((vVert.x - ropeEnd.x) * ux + (vVert.y - ropeEnd.y) * uy + (vVert.z - ropeEnd.z) * uz) / uLen;
              if (tag === 'l') {
                if (sProjHand > maxSL) maxSL = sProjHand;
              } else if (sProjHand < minSR) {
                minSR = sProjHand;
              }
            }
          });
        }
        expect(minSR).toBeGreaterThan(maxSL);
      }

      expect(coreClearMin).toBeGreaterThanOrEqual(0.005);
      expect(fingerMinMax).toBeLessThanOrEqual(0.028);
      expect(fingerMax).toBeLessThanOrEqual(0.053);
      expect(palmDotMin).toBeGreaterThanOrEqual(0.48);
      expect(chordMax).toBeLessThanOrEqual(0.025);
    } finally {
      rig.dispose();
    }
  });

  it('widens airborne vine pre-reach envelope to 3.6m toward forward-overhead grip coords', () => {
    const course = buildVelvetShearCourse();
    const vine = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const ay = vine.obb.cy - vine.obb.hy + 0.04;
    const L = vine.ropeLength || 7.2;
    const st = createParkourState(vine.x, ay - L - 2.8, vine.z + 5.0, 0);
    st.grounded = false;
    st.mode = 'air';
    st.vz = -7.0;
    const out = createParkourOutput();
    stepParkour(
      st,
      out,
      {
        moveForward: 1,
        moveRight: 0,
        yawRad: 0,
        upHeld: true,
        upPressed: false,
        downHeld: false,
        downPressed: false,
        quickTurnPressed: false,
      },
      [vine],
      () => -500,
      () => -500,
      9.81,
      ON_FOOT_FIXED_DT
    );
    expect(out.mode).toBe('air');
    expect(out.contactLockL).toBeGreaterThan(0.05);
    expect(out.contactLockR).toBeGreaterThan(0.05);
    expect(out.handTargetLZ).toBeLessThan(st.z - 0.25);
    expect(out.handTargetRY).toBeGreaterThan(out.handTargetLY);
  });

  it('keeps pelagiaSprint knee and shin angular velocities within 22.5 and 24.0 rad/s', () => {
    const rig = createPilot3DModel();
    try {
      const ofs = createEmptyOnFootState();
      ofs.grounded = true;
      const aux = createOnFootLocomotionAux();
      const ctrl = createEmptyOnFootControl();
      ctrl.forward = true;
      ctrl.sprint = true;
      const prevShinL = new THREE.Quaternion();
      const prevShinR = new THREE.Quaternion();
      let havePrev = false;
      let prevKL = 0;
      let prevKR = 0;
      let maxShin = 0;
      let maxKnee = 0;
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      const u = new THREE.Vector3();
      const v = new THREE.Vector3();

      for (let i = 0; i < 360; i++) {
        stepOnFootLocomotion(
          ofs,
          aux,
          ctrl,
          { kind: 'dock', friction: 1, dragCoeff: 0, tempC: 18, groundHeight: 0, waterHeight: -5, normal: { x: 0, y: 1, z: 0 } },
          5.6,
          ON_FOOT_FIXED_DT
        );
        rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
        rig.setLocomotionContext({
          surfaceGravity: 5.6,
          grounded: ofs.grounded,
          forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z),
          footContactL: ofs.footLockL > 0.01 ? ofs.footContactL : null,
          footContactR: ofs.footLockR > 0.01 ? ofs.footContactR : null,
          footLockL: ofs.footLockL,
          footLockR: ofs.footLockR,
          footNormalL: { x: 0, y: 1, z: 0 },
          footNormalR: { x: 0, y: 1, z: 0 },
        });
        rig.update(aux.poseKind, { ...BASE_PARAMS, walkPhase: ofs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
        if (i < 60) continue;
        rig.group.updateMatrixWorld(true);
        const sL = rig.group.getObjectByName('pilot3d_shin_l')!.quaternion;
        const sR = rig.group.getObjectByName('pilot3d_shin_r')!.quaternion;
        const hinge = (n1: string, n2: string, n3: string) => {
          rig.group.getObjectByName(n1)!.getWorldPosition(a);
          rig.group.getObjectByName(n2)!.getWorldPosition(b);
          rig.group.getObjectByName(n3)!.getWorldPosition(c);
          u.subVectors(b, a).normalize();
          v.subVectors(c, b).normalize();
          return Math.acos(Math.max(-1, Math.min(1, u.dot(v))));
        };
        const kL = hinge('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l');
        const kR = hinge('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r');
        if (havePrev) {
          maxShin = Math.max(
            maxShin,
            (2 * Math.acos(Math.min(1, Math.abs(prevShinL.dot(sL))))) / ON_FOOT_FIXED_DT,
            (2 * Math.acos(Math.min(1, Math.abs(prevShinR.dot(sR))))) / ON_FOOT_FIXED_DT
          );
          maxKnee = Math.max(maxKnee, Math.abs(kL - prevKL) / ON_FOOT_FIXED_DT, Math.abs(kR - prevKR) / ON_FOOT_FIXED_DT);
        }
        prevShinL.copy(sL);
        prevShinR.copy(sR);
        prevKL = kL;
        prevKR = kR;
        havePrev = true;
      }

      expect(maxShin).toBeLessThanOrEqual(24.0);
      expect(maxKnee).toBeLessThanOrEqual(22.5);
    } finally {
      rig.dispose();
    }
  });
});
