import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { buildCalibrationCourse } from '../src/sim/surface/parkourCoursesA';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';

const REPO_ROOT = path.resolve(__dirname, '..');
const DEG_TO_RAD = Math.PI / 180;
const DT_60 = 1 / 60;
const ON_FOOT_FIXED_DT = 1 / 120;
const NEAR_PLANE_M = 0.13;
const TWO_PI = Math.PI * 2;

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

function extractFunctionBody(src: string, signature: string): string {
  const start = src.indexOf(signature);
  expect(start, `missing ${signature}`).toBeGreaterThan(-1);
  const braceOpen = src.indexOf('{', start);
  expect(braceOpen).toBeGreaterThan(start);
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

describe('Round 14 Wave 14A pilot rig, chirality, zero-GC & 100° FOV safety', () => {
  it('fixes left/right hand chirality in handGroup local space', () => {
    const rig = createPilot3DModel();
    try {
      rig.update('standing_idle', BASE_PARAMS, DT_60, 0);
      rig.group.updateMatrixWorld(true);

      const fingerDir = new THREE.Vector3(0, -1, 0);
      const palmN = new THREE.Vector3(0, 0, -1);
      const cross = new THREE.Vector3().crossVectors(fingerDir, palmN); // (+1, 0, 0)

      const handL = rig.group.getObjectByName('pilot3d_hand_l')!;
      const thumbL = rig.group.getObjectByName('pilot3d_thumb_l')!;
      const indexL = rig.group.getObjectByName('pilot3d_index_l')!;
      const handR = rig.group.getObjectByName('pilot3d_hand_r')!;
      const thumbR = rig.group.getObjectByName('pilot3d_thumb_r')!;
      const indexR = rig.group.getObjectByName('pilot3d_index_r')!;

      const thumbRelL = handL.worldToLocal(thumbL.getWorldPosition(new THREE.Vector3()));
      const indexRelL = handL.worldToLocal(indexL.getWorldPosition(new THREE.Vector3()));
      const thumbRelR = handR.worldToLocal(thumbR.getWorldPosition(new THREE.Vector3()));
      const indexRelR = handR.worldToLocal(indexR.getWorldPosition(new THREE.Vector3()));

      expect(thumbRelL.dot(cross)).toBeLessThan(-0.02);
      expect(thumbRelR.dot(cross)).toBeGreaterThan(0.02);
      expect(indexRelL.x).toBeLessThan(0);
      expect(indexRelR.x).toBeGreaterThan(0);
      expect(Math.sign(indexRelL.x)).toBe(Math.sign(thumbRelL.x));
      expect(Math.sign(indexRelR.x)).toBe(Math.sign(thumbRelR.x));
      expect(thumbL.rotation.z).toBeCloseTo(-0.58, 4);
      expect(thumbR.rotation.z).toBeCloseTo(0.58, 4);
    } finally {
      rig.dispose();
    }
  });

  it('enforces zero arrow-function closures and zero tuple returns across update() call graph', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'pilot3dModel.ts'), 'utf8');
    const signatures = [
      'function ensureUncrossedFootTarget(',
      'function stepSingleFootPin(',
      'function applyContactPinningAndSlope(',
      'function applyPoseAndKinematics(pose: Pilot3DPoseKind, params: Pilot3DPoseParams, dt: number): void',
      'function applyFirstPersonShoulderPullback(',
      'function update(',
    ];
    for (const sig of signatures) {
      const body = extractFunctionBody(src, sig);
      expect(body, `${sig} must contain zero arrow closures`).not.toContain('=>');
      expect(body, `${sig} must contain zero tuple returns`).not.toMatch(/return\s*\[/);
    }
    const vinePronIdx = src.indexOf('const vinePronActive =');
    expect(vinePronIdx).toBeGreaterThan(-1);
    const vinePronStmt = src.slice(vinePronIdx, src.indexOf(';', vinePronIdx) + 1);
    expect(vinePronStmt).toContain("pose === 'airborne_fall'");
    expect(vinePronStmt).toContain('!locState.grounded');
    expect(vinePronStmt).toContain('locState.handLockR > 0.05');
  });

  it('keeps contoured elbow armor shell on upperGroup (off pronating foreGroup) and <= 36 drawables', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'pilot3dModel.ts'), 'utf8');
    expect(src).toContain('const elbowPadGeo = new THREE.SphereGeometry(0.038, 10, 8);');
    expect(src).toContain('elbowPadGeo.scale(0.95, 1.10, 0.42);');
    expect(src).toContain(
      'addColoredPart(upperGroup, elbowPadGeo, COL_ARMOR, 0, -UPPER_ARM_LEN + 0.004, 0.023);'
    );
    expect(src).not.toContain(
      'addColoredPart(foreGroup, new THREE.BoxGeometry(0.064, 0.072, 0.034), COL_ARMOR, 0, 0, 0.036);'
    );

    const rig = createPilot3DModel();
    try {
      rig.update('standing_idle', BASE_PARAMS, DT_60, 0);
      const stats = rig.getDrawableStats();
      expect(stats.totalDrawables).toBeLessThanOrEqual(36);
    } finally {
      rig.dispose();
    }
  });

  it('passes 1P frustum clearance >= 0.17m and 0 near-plane straddling tris at real 100° Flow FOV', () => {
    const rig = createPilot3DModel();
    const vsCourse = buildVelvetShearCourse();
    const vineAnchor = vsCourse.pieces.find((p) => p.id === 'vs_vine_anchor_1') ?? vsCourse.pieces[0];
    const vineSt = createParkourState();
    const vineOut = createParkourOutput();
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

    try {
      rig.setFirstPersonMode(true);
      const tanHalfV = Math.tan(50 * DEG_TO_RAD); // 100° vertical FOV
      const tanHalfH = tanHalfV * (16 / 9);
      const eyePos = new THREE.Vector3();
      const v0 = new THREE.Vector3();
      const v1 = new THREE.Vector3();
      const v2 = new THREE.Vector3();
      const toCam = (p: THREE.Vector3, sinP: number, cosP: number) => {
        const dx = p.x - eyePos.x;
        const dy = p.y - eyePos.y;
        const dz = p.z - eyePos.z;
        return { x: dx, y: dy * cosP + dz * sinP, z: dy * sinP - dz * cosP };
      };

      const poses = [
        'standing_idle',
        'crouching',
        'sliding',
        'skill_roll',
        'vine_swing',
        'wall_run_left',
        'wall_run_right',
        'wall_climb',
        'mantling',
        'vaulting',
        'scanning',
        'hoverboard_stance',
        'windsurf_stance',
      ] as const;
      const pitches = [-82, -50, -34, -25, -12, 0, 20, 50, 82];

      let minEyeClearanceM = Infinity;
      let straddlingTris = 0;
      let worstPose = '';
      let worstPitch = 0;
      let worstMesh = '';
      let simTime = 0;

      for (const pose of poses) {
        let vineTL = { x: 0, y: 0, z: 0 };
        let vineTR = { x: 0, y: 0, z: 0 };
        rig.resetContactPinState();
        if (pose === 'vine_swing') {
          vineSt.mode = 'vine_swing';
          vineSt.activePieceId = vineAnchor.id;
          vineSt.activePieceKind = 'vine_anchor';
          vineSt.vineAnchorX = vineAnchor.x;
          vineSt.vineAnchorY = vineAnchor.obb.cy - vineAnchor.obb.hy + 0.04;
          vineSt.vineAnchorZ = vineAnchor.z;
          vineSt.vineDirX = 0;
          vineSt.vineDirZ = -1;
          vineSt.vineLength = vineAnchor.ropeLength || 7.2;
          vineSt.vineTheta = 0;
          vineSt.vineOmega = 0;
          vineSt.yawRad = 0;
          vineSt.stateTimer = 0.2;
          vineSt.lastUpHeld = true;
          stepParkour(vineSt, vineOut, inp, vsCourse.pieces, () => 0, () => -500, 9.81, DT_60);
          rig.group.position.set(vineSt.x, vineSt.y, vineSt.z);
          vineTL = { x: vineOut.handTargetLX, y: vineOut.handTargetLY, z: vineOut.handTargetLZ };
          vineTR = { x: vineOut.handTargetRX, y: vineOut.handTargetRY, z: vineOut.handTargetRZ };
        } else {
          rig.group.position.set(0, 0, 0);
        }
        rig.group.rotation.y = 0;

        for (let i = 0; i < 40; i++) {
          rig.setLocomotionContext(
            pose === 'vine_swing'
              ? { eyePitchRad: 0, handTargetL: vineTL, handTargetR: vineTR, handLockL: 1, handLockR: 1 }
              : pose === 'scanning'
                ? { eyePitchRad: 0, activeTool: 'scanner', scanPulse: 0.5 }
                : { eyePitchRad: 0 }
          );
          rig.update(
            pose,
            {
              ...BASE_PARAMS,
              crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
              airborne: pose === 'vine_swing' || pose === 'vaulting',
            },
            DT_60,
            (simTime += DT_60)
          );
        }

        for (const deg of pitches) {
          const pRad = deg * DEG_TO_RAD;
          const sinP = Math.sin(pRad);
          const cosP = Math.cos(pRad);
          rig.setLocomotionContext(
            pose === 'vine_swing'
              ? { eyePitchRad: pRad, handTargetL: vineTL, handTargetR: vineTR, handLockL: 1, handLockR: 1 }
              : pose === 'scanning'
                ? { eyePitchRad: pRad, activeTool: 'scanner', scanPulse: 0.5 }
                : { eyePitchRad: pRad }
          );
          rig.update(
            pose,
            {
              ...BASE_PARAMS,
              crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
              airborne: pose === 'vine_swing' || pose === 'vaulting',
            },
            DT_60,
            (simTime += DT_60)
          );
          rig.group.updateMatrixWorld(true);
          rig.getFirstPersonEyeWorldPos(eyePos, pRad);

          rig.group.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (
              !mesh.isMesh ||
              mesh.name === 'pilot3d_head_shadow_proxy' ||
              mesh.name === 'tool_vfx' ||
              !mesh.geometry
            ) {
              return;
            }
            let p: THREE.Object3D | null = mesh;
            while (p) {
              if (!p.visible) return;
              p = p.parent;
            }
            const pa = mesh.geometry.getAttribute('position');
            if (!pa) return;
            const readVert = (idx: number, dst: THREE.Vector3) => {
              const sk = mesh as THREE.SkinnedMesh;
              if (sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function') {
                sk.getVertexPosition(idx, dst).applyMatrix4(mesh.matrixWorld);
              } else {
                dst.set(pa.getX(idx), pa.getY(idx), pa.getZ(idx)).applyMatrix4(mesh.matrixWorld);
              }
            };
            for (let k = 0; k < pa.count; k++) {
              readVert(k, v0);
              const c = toCam(v0, sinP, cosP);
              if (c.z > 0 && Math.abs(c.x) <= c.z * tanHalfH && Math.abs(c.y) <= c.z * tanHalfV) {
                if (c.z < minEyeClearanceM) {
                  minEyeClearanceM = c.z;
                  worstPose = pose;
                  worstPitch = deg;
                  worstMesh = mesh.name || mesh.parent?.name || 'unnamed';
                }
              }
            }
            const ix = mesh.geometry.index;
            const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
            for (let t = 0; t < triCount; t++) {
              readVert(ix ? ix.getX(t * 3) : t * 3, v0);
              readVert(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, v1);
              readVert(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, v2);
              const c0 = toCam(v0, sinP, cosP);
              const c1 = toCam(v1, sinP, cosP);
              const c2 = toCam(v2, sinP, cosP);
              if (Math.min(c0.z, c1.z, c2.z) < NEAR_PLANE_M && Math.max(c0.z, c1.z, c2.z) > NEAR_PLANE_M) {
                const edges = [
                  [c0, c1],
                  [c1, c2],
                  [c2, c0],
                ] as const;
                for (let e = 0; e < 3; e++) {
                  const a = edges[e][0];
                  const b = edges[e][1];
                  if ((a.z < NEAR_PLANE_M && b.z >= NEAR_PLANE_M) || (b.z < NEAR_PLANE_M && a.z >= NEAR_PLANE_M)) {
                    const f = (NEAR_PLANE_M - a.z) / (b.z - a.z);
                    const ixX = a.x + (b.x - a.x) * f;
                    const ixY = a.y + (b.y - a.y) * f;
                    if (Math.abs(ixX) <= NEAR_PLANE_M * tanHalfH && Math.abs(ixY) <= NEAR_PLANE_M * tanHalfV) {
                      straddlingTris++;
                      break;
                    }
                  }
                }
              }
            }
          });
        }
      }

      expect(minEyeClearanceM, `worst=${worstPose}@${worstPitch}°(${worstMesh})`).toBeGreaterThanOrEqual(0.17);
      expect(straddlingTris).toBe(0);
    } finally {
      rig.dispose();
    }
  });

  it('orients both kong_vault hands palm-down with flattened fingers and no vine pronation', () => {
    const calCourse = buildCalibrationCourse();
    const block = calCourse.pieces.find((p) => p.id === 'cal_vault_block_1')!;
    const baseY = block.deckY - 1.08;
    const rig = createPilot3DModel();

    try {
      rig.setFirstPersonMode(true);
      rig.resetContactPinState();
      rig.group.position.set(block.x, baseY + 0.4, block.z + 0.35);
      rig.group.rotation.y = 0;

      const kL = { x: block.x - 0.22, y: block.deckY + 0.03, z: block.z };
      const kR = { x: block.x + 0.22, y: block.deckY + 0.03, z: block.z };
      let samples = 0;
      let minPalmDotDown = Infinity;
      let maxFingerCurl = 0;
      let maxPronAbs = 0;
      const vHandQ = new THREE.Quaternion();
      const vUpperQ = new THREE.Quaternion();
      const vForeQ = new THREE.Quaternion();
      const vPalm = new THREE.Vector3();
      const vUpperX = new THREE.Vector3();
      const vForeZ = new THREE.Vector3();

      for (let i = 0; i < 40; i++) {
        rig.setLocomotionContext({
          eyePitchRad: 0,
          grounded: false,
          forwardSpeedMps: 8.2,
          handTargetL: kL,
          handTargetR: kR,
          handLockL: 1,
          handLockR: 1,
        });
        rig.update(
          'vaulting',
          { ...BASE_PARAMS, walkPhase: 0.3 * TWO_PI, airborne: true },
          ON_FOOT_FIXED_DT,
          i * ON_FOOT_FIXED_DT
        );
        if (i >= 24) {
          samples++;
          rig.group.updateMatrixWorld(true);
          for (const sideTag of ['l', 'r'] as const) {
            const hObj = rig.group.getObjectByName(`pilot3d_hand_${sideTag}`)!;
            const fObj = rig.group.getObjectByName(`pilot3d_fingers_${sideTag}`)!;
            const iObj = rig.group.getObjectByName(`pilot3d_index_${sideTag}`)!;
            const tObj = rig.group.getObjectByName(`pilot3d_thumb_${sideTag}`)!;
            const uObj = rig.group.getObjectByName(`pilot3d_arm_upper_${sideTag}`)!;
            const frObj = rig.group.getObjectByName(`pilot3d_arm_fore_${sideTag}`)!;
            hObj.getWorldQuaternion(vHandQ);
            vPalm.set(0, 0, -1).applyQuaternion(vHandQ);
            minPalmDotDown = Math.min(minPalmDotDown, -vPalm.y);
            maxFingerCurl = Math.max(maxFingerCurl, Math.abs(fObj.rotation.x), Math.abs(iObj.rotation.x));
            expect(tObj.rotation.x).toBeCloseTo(-0.35, 3);
            uObj.getWorldQuaternion(vUpperQ);
            frObj.getWorldQuaternion(vForeQ);
            vUpperX.set(1, 0, 0).applyQuaternion(vUpperQ);
            vForeZ.set(0, 0, 1).applyQuaternion(vForeQ);
            maxPronAbs = Math.max(maxPronAbs, Math.abs(vForeZ.dot(vUpperX)));
          }
        }
      }

      expect(samples).toBeGreaterThan(0);
      expect(minPalmDotDown).toBeGreaterThanOrEqual(0.85);
      expect(maxFingerCurl).toBeLessThanOrEqual(0.05);
      expect(maxPronAbs).toBeLessThanOrEqual(0.05);
    } finally {
      rig.dispose();
    }
  });
});
