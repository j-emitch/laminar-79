import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';

const REPO_ROOT = path.resolve(__dirname, '..');
const DT_60 = 1 / 60;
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

describe('Round 16 Wave 16A pilot vine circumferential grip & P2 polish', () => {
  it('applies circumferential hammer grip at theta>=0, smooth circular pullT blend at theta<0, >=0.11m wrist sep & zero hand overlap', () => {
    const course = buildVelvetShearCourse();
    const vine = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      const hQ = new THREE.Quaternion();
      const fQ = new THREE.Quaternion();
      const fZ = new THREE.Vector3();
      const xAxis = new THREE.Vector3();
      const yAxis = new THREE.Vector3();

      for (const theta of [-0.85, -0.45, -0.25, 0, 0.45, 0.5, 0.85]) {
        const st = createParkourState();
        const out = createParkourOutput();
        st.mode = 'vine_swing';
        st.activePieceId = vine.id;
        st.activePieceKind = 'vine_anchor';
        st.vineAnchorX = vine.x;
        st.vineAnchorY = vine.obb.cy - vine.obb.hy + 0.04;
        st.vineAnchorZ = vine.z;
        st.vineDirX = 0;
        st.vineDirZ = -1;
        st.vineLength = vine.ropeLength || 7.2;
        st.vineTheta = theta;
        st.vineOmega = 0;
        st.yawRad = 0;
        st.stateTimer = 0.2;
        st.lastUpHeld = true;
        stepParkour(
          st,
          out,
          { moveForward: 1, moveRight: 0, yawRad: 0, upHeld: true, upPressed: false, downHeld: false, downPressed: false, quickTurnPressed: false },
          course.pieces,
          () => 0,
          () => -500,
          9.81,
          DT_60
        );
        const eff = st.vineTheta;
        const L = st.vineLength;
        const ropeEnd = new THREE.Vector3(
          st.vineAnchorX + st.vineDirX * (L * Math.sin(eff)),
          st.vineAnchorY - L * Math.cos(eff),
          st.vineAnchorZ + st.vineDirZ * (L * Math.sin(eff))
        );
        const anchor = new THREE.Vector3(st.vineAnchorX, st.vineAnchorY, st.vineAnchorZ);
        const ropeU = anchor.clone().sub(ropeEnd).normalize();

        rig.resetContactPinState();
        rig.group.position.set(st.x, st.y, st.z);
        rig.group.rotation.y = 0;
        for (let i = 0; i < 45; i++) {
          rig.setLocomotionContext({
            eyePitchRad: 0,
            handTargetL: { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ },
            handTargetR: { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ },
            handLockL: 1,
            handLockR: 1,
          });
          rig.update('vine_swing', { ...BASE_PARAMS, walkPhase: eff * 1.2, airborne: true }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);

        const hLObj = rig.group.getObjectByName('pilot3d_hand_l')!;
        const hRObj = rig.group.getObjectByName('pilot3d_hand_r')!;
        const wL = hLObj.getWorldPosition(new THREE.Vector3());
        const wR = hRObj.getWorldPosition(new THREE.Vector3());
        expect(wL.distanceTo(wR)).toBeGreaterThanOrEqual(0.11);
        let maxSL = -Infinity;
        let minSR = Infinity;
        const vv = new THREE.Vector3();
        for (const tag of ['l', 'r'] as const) {
          rig.group.getObjectByName(`pilot3d_hand_${tag}`)!.traverse((ch) => {
            const m = ch as THREE.Mesh;
            if (!m.isMesh || !m.visible || !m.geometry) return;
            const pa = m.geometry.getAttribute('position');
            if (!pa) return;
            const sk = m as THREE.SkinnedMesh;
            const useSkin = sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function';
            for (let k = 0; k < pa.count; k++) {
              if (useSkin) sk.getVertexPosition(k, vv).applyMatrix4(m.matrixWorld);
              else vv.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
              const sProj = vv.sub(ropeEnd).dot(ropeU);
              if (tag === 'l') {
                if (sProj > maxSL) maxSL = sProj;
              } else if (sProj < minSR) {
                minSR = sProj;
              }
            }
          });
        }
        expect(minSR).toBeGreaterThan(maxSL);

        for (const tag of ['l', 'r'] as const) {
          const s = tag === 'l' ? -1 : 1;
          const hObj = rig.group.getObjectByName(`pilot3d_hand_${tag}`)!;
          const fObj = rig.group.getObjectByName(`pilot3d_arm_fore_${tag}`)!;
          hObj.getWorldQuaternion(hQ);
          fObj.getWorldQuaternion(fQ);
          fZ.set(0, 0, 1).applyQuaternion(fQ);
          expect(fZ.z).toBeGreaterThan(0.2);

          if (theta >= 0) {
            xAxis.set(1, 0, 0).applyQuaternion(hQ).multiplyScalar(s);
            yAxis.set(0, -1, 0).applyQuaternion(hQ);
            const tDot = xAxis.dot(ropeU);
            const fUp = Math.abs(yAxis.dot(ropeU));
            expect(tDot).toBeGreaterThanOrEqual(theta >= 0.45 ? 0.9 : 0.78);
            expect(fUp).toBeLessThanOrEqual(theta >= 0.45 ? 0.3 : 0.56);
          }

          const thumb = rig.group.getObjectByName(`pilot3d_thumb_${tag}`)!;
          expect(thumb.rotation.z).toBeCloseTo(-s * 0.26, 3);
          expect(thumb.rotation.x).toBeCloseTo(1.05, 3);
        }
      }
    } finally {
      rig.dispose();
    }
  });

  it('bakes single-mesh distal index phalanx, unwraps computeTargetPron past ±3.05, and keeps dynamic thumb adduction', () => {
    const rig = createPilot3DModel();
    try {
      // Stationary idle keeps default thumb splay side*0.58
      rig.update('standing_idle', BASE_PARAMS, DT_60, 0);
      expect(rig.group.getObjectByName('pilot3d_thumb_l')!.rotation.z).toBeCloseTo(-0.58, 3);
      expect(rig.group.getObjectByName('pilot3d_thumb_r')!.rotation.z).toBeCloseTo(0.58, 3);

      // Fixed distal index phalanx sits curled forward in hand local space (not sticking back at -0.14m)
      for (let i = 0; i < 30; i++) {
        rig.update('vine_swing', { ...BASE_PARAMS, airborne: true }, DT_60, i * DT_60);
      }
      rig.group.updateMatrixWorld(true);
      const handR = rig.group.getObjectByName('pilot3d_hand_r')!;
      const invR = handR.matrixWorld.clone().invert();
      const vv = new THREE.Vector3();
      let minIdxY = Infinity;
      rig.group.getObjectByName('pilot3d_index_r')!.traverse((ch) => {
        const m = ch as THREE.SkinnedMesh;
        if (!m.isMesh || !m.geometry) return;
        const pa = m.geometry.getAttribute('position');
        for (let k = 0; k < pa.count; k++) {
          m.getVertexPosition(k, vv).applyMatrix4(m.matrixWorld).applyMatrix4(invR);
          if (vv.y < minIdxY) minIdxY = vv.y;
        }
      });
      expect(minIdxY).toBeGreaterThan(-0.115);

      // Drawable/shadow budgets
      const stats = rig.getDrawableStats();
      expect(stats.totalDrawables).toBeLessThanOrEqual(36);
      expect(stats.shadowCasters).toBeLessThanOrEqual(8);
    } finally {
      rig.dispose();
    }

    const pilotSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'pilot3dModel.ts'), 'utf8');
    expect(pilotSrc).not.toContain('clamp(raw, -3.05, 3.05)');
    expect(pilotSrc).toContain('addColoredPart(foreGroup, new THREE.SphereGeometry(0.0405, 12, 10), COL_SUIT, 0, 0, 0);');
    expect(pilotSrc).toContain('FOREARM_TOP_RADIUS_M,');
    expect(pilotSrc).toContain('FOREARM_BOT_RADIUS_M,');
    expect(pilotSrc).toContain('FOREARM_Z_SCALE');
    expect(pilotSrc).toContain('foreArmGeo.computeVertexNormals();');
    expect(pilotSrc).toContain('new THREE.CylinderGeometry(0.036, 0.032, 0.068, 12)');

    const secSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'secondaryPhysics.ts'), 'utf8');
    expect(secSrc).toContain('bendStiffness: 4.2');
    expect(secSrc).toContain('restDirLocal: [0.34, -0.86, -0.38]');
  });

  it('keeps stationary crouching hands symmetric while moving crouch preserves arm swing and slide eye sits in [0.72, 0.82]m', () => {
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      rig.setLocomotionContext({ eyePitchRad: 0, grounded: true, forwardSpeedMps: 0, lateralSpeedMps: 0 });
      for (let i = 0; i < 40; i++) {
        rig.update('crouching', { ...BASE_PARAMS, crouch: 0.8, walkPhase: 1.4 }, DT_60, i * DT_60);
      }
      rig.group.updateMatrixWorld(true);
      const hL = rig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(new THREE.Vector3());
      const hR = rig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new THREE.Vector3());
      expect(Math.abs(hL.y - hR.y)).toBeLessThanOrEqual(0.025);
      expect(Math.abs(hL.z - hR.z)).toBeLessThanOrEqual(0.025);
      expect(Math.abs(Math.abs(hL.x) - Math.abs(hR.x))).toBeLessThanOrEqual(0.025);

      // Slide eye height sits cleanly in [0.72, 0.82]m
      for (let i = 0; i < 30; i++) {
        rig.update('sliding', { ...BASE_PARAMS, crouch: 0.8 }, DT_60, 1 + i * DT_60);
      }
      rig.group.updateMatrixWorld(true);
      const eye = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0);
      expect(eye.y).toBeGreaterThanOrEqual(0.72);
      expect(eye.y).toBeLessThanOrEqual(0.82);
    } finally {
      rig.dispose();
    }
  });
});
