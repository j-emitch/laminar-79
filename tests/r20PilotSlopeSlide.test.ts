import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { ANATOMICAL_ROM_RAD, PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';
import {
  FP_EYE_DOWN_DROP_M,
  FP_EYE_DOWN_FORWARD_SHIFT_M,
  FP_EYE_OFFSET_Y,
  FP_EYE_OFFSET_Z,
  ON_FOOT_NEAR_PLANE_M,
} from '../src/pilot/pilotConstants';
import {
  ON_FOOT_FIXED_DT,
  createOnFootLocomotionAux,
  stepOnFootLocomotion,
} from '../src/sim/onFootLocomotion';
import { createEmptyOnFootControl, createEmptyOnFootState } from '../src/sim/vehicleMode';

const DEG_TO_RAD = Math.PI / 180;
const ROM_EPS = 1e-4;

const BASE_PARAMS: Pilot3DPoseParams = {
  leanX: 0,
  leanZ: 0,
  crouch: 0,
  armReach: 0.15,
  sailSide: 1,
  windPull: 0,
  walkPhase: 0.4,
  breathRateHz: 0.3,
  agsmActive: false,
  boostLevel: 0,
  airborne: false,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function measureDownhillTreadmill(mode: 'walk' | 'jog' | 'sprint', slopeDeg: number) {
  const rig = createPilot3DModel();
  const ofs = createEmptyOnFootState();
  ofs.grounded = true;
  const aux = createOnFootLocomotionAux();
  const ctrl = createEmptyOnFootControl();
  ctrl.forward = true;
  ctrl.sprint = mode === 'sprint';
  if (mode === 'walk') ctrl.moveZ = 0.5;

  const sRad = slopeDeg * DEG_TO_RAD;
  const surfNormal = { x: 0, y: Math.cos(sRad), z: Math.sin(sRad) };
  const slopeNormalVec = new THREE.Vector3(0, Math.cos(sRad), Math.sin(sRad));
  const slopeFwdTangent = new THREE.Vector3(0, Math.sin(sRad), -Math.cos(sRad));
  const groundAt = (z: number) => (slopeDeg === 0 ? 0 : -z * Math.tan(sRad));

  const tmpH = new THREE.Vector3();
  const tmpK = new THREE.Vector3();
  const tmpA = new THREE.Vector3();
  const tmpU = new THREE.Vector3();
  const tmpV = new THREE.Vector3();
  const tmpW = new THREE.Vector3();
  const invQ = new THREE.Quaternion();
  const ankleLocal = new THREE.Vector3();
  const anchorWorld = new THREE.Vector3();
  const prevQ = new Map<string, THREE.Quaternion>();

  let prevKneeL: number | null = null;
  let prevKneeR: number | null = null;
  let maxKneeAngVel = 0;
  let maxShinAngVel = 0;
  let maxSlide = 0;
  let maxSkate = 0;
  let maxGap = 0;
  let pinL: { x: number; z: number } | null = null;
  let pinR: { x: number; z: number } | null = null;
  let prevL: { x: number; z: number } | null = null;
  let prevR: { x: number; z: number } | null = null;

  const hinge = (a: string, b: string, c: string) => {
    rig.group.getObjectByName(a)!.getWorldPosition(tmpH);
    rig.group.getObjectByName(b)!.getWorldPosition(tmpK);
    rig.group.getObjectByName(c)!.getWorldPosition(tmpA);
    tmpU.subVectors(tmpK, tmpH).normalize();
    tmpV.subVectors(tmpA, tmpK).normalize();
    return Math.acos(clamp(tmpU.dot(tmpV), -1, 1));
  };

  const evalContact = (bootName: string) => {
    const boot = rig.group.getObjectByName(bootName)!;
    boot.getWorldPosition(tmpA);
    invQ.copy(rig.group.quaternion).invert();
    ankleLocal.copy(tmpA).sub(rig.group.position).applyQuaternion(invQ);
    const pRocker = boot.rotation.x - sRad;
    let shiftZ = 0;
    let liftY = 0;
    if (pRocker > 1e-4) {
      liftY = Math.max(
        0,
        PILOT_RIG_METRICS.ankleHeight * Math.cos(pRocker) +
          PILOT_RIG_METRICS.footHeelBack * Math.sin(pRocker) -
          PILOT_RIG_METRICS.ankleHeight,
      );
      shiftZ =
        PILOT_RIG_METRICS.ankleHeight * Math.sin(pRocker) -
        PILOT_RIG_METRICS.footHeelBack * Math.cos(pRocker) +
        PILOT_RIG_METRICS.footHeelBack;
    } else if (pRocker < -1e-4) {
      const b = -pRocker;
      liftY = Math.max(
        0,
        PILOT_RIG_METRICS.ankleHeight * Math.cos(b) +
          PILOT_RIG_METRICS.footBallFwd * Math.sin(b) -
          PILOT_RIG_METRICS.ankleHeight,
      );
      shiftZ =
        -PILOT_RIG_METRICS.ankleHeight * Math.sin(b) +
        PILOT_RIG_METRICS.footBallFwd * Math.cos(b) -
        PILOT_RIG_METRICS.footBallFwd;
    }
    ankleLocal.addScaledVector(slopeNormalVec, -(PILOT_RIG_METRICS.ankleHeight + liftY));
    ankleLocal.addScaledVector(slopeFwdTangent, shiftZ);
    anchorWorld.copy(ankleLocal).applyQuaternion(rig.group.quaternion).add(rig.group.position);
    const toeObj = rig.group.getObjectByName(
      bootName === 'pilot3d_boot_l' ? 'pilot3d_toe_l' : 'pilot3d_toe_r',
    )!;
    const heelW = tmpU
      .set(0, -PILOT_RIG_METRICS.ankleHeight, PILOT_RIG_METRICS.footHeelBack)
      .applyMatrix4(boot.matrixWorld);
    const ballW = tmpV
      .set(0, -PILOT_RIG_METRICS.ankleHeight, -PILOT_RIG_METRICS.footBallFwd)
      .applyMatrix4(boot.matrixWorld);
    const toeW = tmpW
      .set(0, 0, -(PILOT_RIG_METRICS.footToeFwd - PILOT_RIG_METRICS.footBallFwd))
      .applyMatrix4(toeObj.matrixWorld);
    return {
      x: anchorWorld.x,
      z: anchorWorld.z,
      gap: Math.min(heelW.y - groundAt(heelW.z), ballW.y - groundAt(ballW.z), toeW.y - groundAt(toeW.z)),
    };
  };

  try {
    for (let i = 0; i < 600; i++) {
      const surface = {
        kind: 'dock' as const,
        friction: 1.0,
        dragCoeff: 0,
        tempC: 18,
        groundHeight: groundAt(ofs.pos.z),
        waterHeight: -500,
        normal: surfNormal,
      };
      stepOnFootLocomotion(ofs, aux, ctrl, surface, 9.81, ON_FOOT_FIXED_DT);
      rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
      rig.group.rotation.y = ofs.yaw;
      rig.setLocomotionContext({
        surfaceGravity: 9.81,
        grounded: ofs.grounded,
        slopeDeg,
        forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z),
        footContactL: ofs.grounded && ofs.footLockL > 0 ? ofs.footContactL : null,
        footContactR: ofs.grounded && ofs.footLockR > 0 ? ofs.footContactR : null,
        footLockL: ofs.grounded ? ofs.footLockL : 0,
        footLockR: ofs.grounded ? ofs.footLockR : 0,
        footNormalL: ofs.lastSurfaceNormal,
        footNormalR: ofs.lastSurfaceNormal,
      });
      rig.update(aux.poseKind, { ...BASE_PARAMS, walkPhase: ofs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
      if (i < 60) continue;
      rig.group.updateMatrixWorld(true);

      const kL = hinge('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l');
      const kR = hinge('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r');
      if (prevKneeL !== null && prevKneeR !== null) {
        maxKneeAngVel = Math.max(
          maxKneeAngVel,
          Math.abs(kL - prevKneeL) / ON_FOOT_FIXED_DT,
          Math.abs(kR - prevKneeR) / ON_FOOT_FIXED_DT,
        );
      }
      prevKneeL = kL;
      prevKneeR = kR;

      for (const shinName of ['pilot3d_shin_l', 'pilot3d_shin_r'] as const) {
        const q = rig.group.getObjectByName(shinName)!.quaternion;
        const pq = prevQ.get(shinName);
        if (pq) {
          maxShinAngVel = Math.max(
            maxShinAngVel,
            (2 * Math.acos(clamp(Math.abs(q.dot(pq)), 0, 1))) / ON_FOOT_FIXED_DT,
          );
          pq.copy(q);
        } else {
          prevQ.set(shinName, q.clone());
        }
      }

      const cL = evalContact('pilot3d_boot_l');
      if (ofs.footLockL > 0.5) {
        if (!pinL) pinL = { x: cL.x, z: cL.z };
        else {
          maxSlide = Math.max(maxSlide, Math.hypot(cL.x - pinL.x, cL.z - pinL.z));
          if (prevL) maxSkate = Math.max(maxSkate, Math.hypot(cL.x - prevL.x, cL.z - prevL.z) / ON_FOOT_FIXED_DT);
        }
        maxGap = Math.max(maxGap, Math.abs(cL.gap));
        prevL = { x: cL.x, z: cL.z };
      } else {
        pinL = null;
        prevL = null;
      }
      const cR = evalContact('pilot3d_boot_r');
      if (ofs.footLockR > 0.5) {
        if (!pinR) pinR = { x: cR.x, z: cR.z };
        else {
          maxSlide = Math.max(maxSlide, Math.hypot(cR.x - pinR.x, cR.z - pinR.z));
          if (prevR) maxSkate = Math.max(maxSkate, Math.hypot(cR.x - prevR.x, cR.z - prevR.z) / ON_FOOT_FIXED_DT);
        }
        maxGap = Math.max(maxGap, Math.abs(cR.gap));
        prevR = { x: cR.x, z: cR.z };
      } else {
        pinR = null;
        prevR = null;
      }
    }
  } finally {
    rig.dispose();
  }
  return { maxKneeAngVel, maxShinAngVel, maxSlide, maxSkate, maxGap };
}

function sweepLoadedSpeeder(
  pose: 'hoverboard_stance' | 'windsurf_stance',
  params: Pilot3DPoseParams,
  fovDeg: number,
  neutralRad: number,
) {
  const rig = createPilot3DModel();
  rig.setFirstPersonMode(true);
  const eyePos = new THREE.Vector3();
  const v0 = new THREE.Vector3();
  const tanHalfV = Math.tan(fovDeg * 0.5 * DEG_TO_RAD);
  const tanHalfH = tanHalfV * (16 / 9);
  const nearPlane = ON_FOOT_NEAR_PLANE_M;
  const pitches = [-82, -72, -62, -52, -50, -45, -42, -32, -26, -25, -22, -12, -2, 0, 10, 20, 30, 40, 50, 60, 70, 82];
  let minZ = Infinity;
  let straddlingTris = 0;

  try {
    for (let i = 0; i < 45; i++) {
      rig.setLocomotionContext({ eyePitchRad: 0 });
      rig.update(pose, params, 1 / 60, i / 60);
    }
    const scanAt = (pRad: number) => {
      const sinP = Math.sin(pRad);
      const cosP = Math.cos(pRad);
      rig.setLocomotionContext({ eyePitchRad: pRad });
      rig.update(pose, params, 1 / 60, 1 + Math.abs(pRad));
      rig.group.updateMatrixWorld(true);
      rig.getFirstPersonEyeWorldPos(eyePos, pRad);
      const toCam = (p: THREE.Vector3) => {
        const dx = p.x - eyePos.x;
        const dy = p.y - eyePos.y;
        const dz = p.z - eyePos.z;
        return { x: dx, y: dy * cosP + dz * sinP, z: dy * sinP - dz * cosP };
      };
      rig.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh & {
          getVertexPosition?: (idx: number, dst: THREE.Vector3) => THREE.Vector3;
        };
        if (!mesh.isMesh || mesh.name === 'pilot3d_head_shadow_proxy' || mesh.name === 'tool_vfx' || !mesh.geometry) {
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
          if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && typeof mesh.getVertexPosition === 'function') {
            mesh.getVertexPosition(idx, dst).applyMatrix4(mesh.matrixWorld);
          } else {
            dst.set(pa.getX(idx), pa.getY(idx), pa.getZ(idx)).applyMatrix4(mesh.matrixWorld);
          }
        };
        // Use the same transformed vertices for the depth and triangle checks.
        const points = new Array<ReturnType<typeof toCam>>(pa.count);
        for (let k = 0; k < pa.count; k++) {
          readVert(k, v0);
          const c = toCam(v0);
          points[k] = c;
          if (c.z > 0 && Math.abs(c.x) <= c.z * tanHalfH && Math.abs(c.y) <= c.z * tanHalfV) {
            if (c.z < minZ) minZ = c.z;
          }
        }
        const ix = mesh.geometry.index;
        const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
        for (let t = 0; t < triCount; t++) {
          const c0 = points[ix ? ix.getX(t * 3) : t * 3];
          const c1 = points[ix ? ix.getX(t * 3 + 1) : t * 3 + 1];
          const c2 = points[ix ? ix.getX(t * 3 + 2) : t * 3 + 2];
          if (Math.min(c0.z, c1.z, c2.z) < nearPlane && Math.max(c0.z, c1.z, c2.z) > nearPlane) {
            const edges: readonly [typeof c0, typeof c0][] = [
              [c0, c1],
              [c1, c2],
              [c2, c0],
            ];
            for (let e = 0; e < 3; e++) {
              const a = edges[e][0];
              const b = edges[e][1];
              if ((a.z < nearPlane && b.z >= nearPlane) || (b.z < nearPlane && a.z >= nearPlane)) {
                const f = (nearPlane - a.z) / (b.z - a.z);
                const ixX = a.x + (b.x - a.x) * f;
                const ixY = a.y + (b.y - a.y) * f;
                if (Math.abs(ixX) <= nearPlane * tanHalfH && Math.abs(ixY) <= nearPlane * tanHalfV) {
                  straddlingTris++;
                  break;
                }
              }
            }
          }
        }
      });
    };
    for (const pd of pitches) {
      scanAt(pd * DEG_TO_RAD);
    }
    scanAt(neutralRad);
    const head = rig.group.getObjectByName('pilot3d_head')!.getWorldPosition(v0);
    return { minZ, straddlingTris, height: eyePos.y, shoulderOffset: eyePos.x - head.x };
  } finally {
    rig.dispose();
  }
}

describe('Round 20 pilot downhill slope, slide spine ROM & loaded 1P speeder clearance', () => {
  it('keeps both soles above a flat deck when starting a slide on either step', () => {
    const rig = createPilot3DModel();
    const dt = 1 / 60;
    const bootL = rig.group.getObjectByName('pilot3d_boot_l')!;
    const bootR = rig.group.getObjectByName('pilot3d_boot_r')!;
    const foot = new THREE.Vector3();
    const eye = new THREE.Vector3();
    const { ankleHeight, footBallFwd, footHeelBack } = PILOT_RIG_METRICS;
    const speed = 7.5;
    let simTime = 0;
    try {
      rig.setFirstPersonMode(true);
      rig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: speed });
      for (let stride = 0; stride < 12; stride++) {
        const phase = stride * Math.PI / 6;
        for (let i = 30; i >= 0; i--) {
          const walkPhase = phase - i * (11 * dt);
          rig.update('sprinting', { ...BASE_PARAMS, walkPhase }, dt, simTime += dt);
        }
        for (let i = 1; i <= 12; i++) {
          rig.update('sliding', { ...BASE_PARAMS, crouch: 0.8, walkPhase: phase }, dt, simTime += dt);
          rig.group.updateMatrixWorld(true);
          for (const boot of [bootL, bootR]) {
            for (const z of [footHeelBack, -footBallFwd]) {
              foot.set(0, -ankleHeight, z).applyMatrix4(boot.matrixWorld);
              expect(foot.y, `phase ${stride}, frame ${i}, ${boot.name}`).toBeGreaterThanOrEqual(-0.001);
            }
          }
          if (i === 6) {
            rig.getFirstPersonEyeWorldPos(eye, 0);
            expect(eye.y).toBeGreaterThanOrEqual(0.72);
            expect(eye.y).toBeLessThanOrEqual(0.82);
          }
        }
      }
    } finally {
      rig.dispose();
    }
  });

  it('keeps downhill -10/-15/-20 deg walk, jog & sprint <= 24.0 rad/s with clean stance contact', () => {
    for (const slopeDeg of [-10, -15, -20] as const) {
      for (const mode of ['walk', 'jog', 'sprint'] as const) {
        const res = measureDownhillTreadmill(mode, slopeDeg);
        expect(res.maxKneeAngVel, `${slopeDeg}deg ${mode} knee`).toBeLessThanOrEqual(24.0);
        expect(res.maxShinAngVel, `${slopeDeg}deg ${mode} shin`).toBeLessThanOrEqual(24.0);
        expect(res.maxSlide, `${slopeDeg}deg ${mode} slide`).toBeLessThan(0.015);
        expect(res.maxSkate, `${slopeDeg}deg ${mode} skate`).toBeLessThan(0.35);
        expect(res.maxGap, `${slopeDeg}deg ${mode} gap`).toBeLessThanOrEqual(0.04);
      }
    }
    // Uphill +20 deg & flat stay unaffected and green
    for (const slopeDeg of [0, 20] as const) {
      const res = measureDownhillTreadmill('sprint', slopeDeg);
      expect(res.maxKneeAngVel, `${slopeDeg}deg sprint knee`).toBeLessThanOrEqual(24.0);
      expect(res.maxSlide).toBeLessThan(0.015);
      expect(res.maxGap).toBeLessThanOrEqual(0.04);
    }
  }, 30_000);

  it('clamps sliding lumbar & thoracic spine strictly to ANATOMICAL_ROM_RAD across full braking inhale/exhale', () => {
    const rig = createPilot3DModel();
    const dt = 1 / 60;
    let maxThoX = -Infinity;
    let maxLumX = -Infinity;
    try {
      rig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 8.8 });
      for (let i = 0; i < 60; i++) {
        rig.update('sprinting', { ...BASE_PARAMS, walkPhase: i * 0.07 }, dt, 1.0 + i * dt);
      }
      for (let i = 0; i < 210; i++) {
        const slideSpeedMps = 8.8 + (2.5 - 8.8) * Math.min(1, i / 180);
        rig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: slideSpeedMps });
        rig.update('sliding', { ...BASE_PARAMS, crouch: 0.8 }, dt, 2.0 + i * dt);
        const lum = rig.group.getObjectByName('pilot3d_lumbar')!.rotation;
        const tho = rig.group.getObjectByName('pilot3d_thoracic')!.rotation;
        maxLumX = Math.max(maxLumX, lum.x);
        maxThoX = Math.max(maxThoX, tho.x);
        expect(lum.x).toBeGreaterThanOrEqual(-ANATOMICAL_ROM_RAD.lumbarFlexMax - ROM_EPS);
        expect(lum.x).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.lumbarExtMax + ROM_EPS);
        expect(Math.abs(lum.y)).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.lumbarYawMax + ROM_EPS);
        expect(Math.abs(lum.z)).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.lumbarLateralMax + ROM_EPS);
        expect(tho.x).toBeGreaterThanOrEqual(-ANATOMICAL_ROM_RAD.thoracicFlexMax - ROM_EPS);
        expect(tho.x).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.thoracicExtMax + ROM_EPS);
        expect(Math.abs(tho.y)).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.thoracicYawMax + ROM_EPS);
        expect(Math.abs(tho.z)).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.thoracicLateralMax + ROM_EPS);
      }
      expect(maxThoX).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.thoracicExtMax + ROM_EPS);
      expect(maxLumX).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.lumbarExtMax + ROM_EPS);

      // Verify 1P slide eye stays inside [0.72, 0.82] m
      rig.setFirstPersonMode(true);
      rig.setLocomotionContext({ eyePitchRad: 0, surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 5.5 });
      for (let i = 0; i < 30; i++) {
        rig.update('sliding', { ...BASE_PARAMS, crouch: 0.8 }, dt, 6.0 + i * dt);
      }
      rig.group.updateMatrixWorld(true);
      const slideEye = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0);
      expect(slideEye.y).toBeGreaterThanOrEqual(0.72);
      expect(slideEye.y).toBeLessThanOrEqual(0.82);
    } finally {
      rig.dispose();
    }
  });

  it('keeps loaded 1P hoverboard and windsurf stances >= 0.170 m clear with 0 straddling tris at 100 and 86 deg FOV', () => {
    const configs = [
      {
        name: 'hoverboard_loaded',
        pose: 'hoverboard_stance' as const,
        neutralRad: -0.26,
        params: { ...BASE_PARAMS, leanX: 1, leanZ: 0.6, crouch: 0.5 },
      },
      {
        name: 'windsurf_starboard_loaded',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: {
          ...BASE_PARAMS,
          sailSide: 1,
          windPull: 0.9,
          boomLeftLocal: { x: 0.24, y: 1.24, z: -0.32 },
          boomRightLocal: { x: 0.24, y: 1.24, z: 0.04 },
        },
      },
      {
        name: 'windsurf_port_loaded',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: {
          ...BASE_PARAMS,
          sailSide: -1,
          windPull: 0.9,
          boomLeftLocal: { x: -0.24, y: 1.24, z: 0.04 },
          boomRightLocal: { x: -0.24, y: 1.24, z: -0.32 },
        },
      },
    ];
    for (const fovDeg of [100, 86] as const) {
      for (const cfg of configs) {
        // During a mount the hands can reach the boom before the signed
        // cross-step is active. Check that pose and both fully loaded tacks.
        const isWs = cfg.pose === 'windsurf_stance';
        for (const tackTrim of isWs ? [undefined, cfg.params.sailSide] : [undefined]) {
          const params = tackTrim === undefined ? cfg.params : { ...cfg.params, tackTrim };
          const res = sweepLoadedSpeeder(cfg.pose, params, fovDeg, cfg.neutralRad);
          const label = `${cfg.name} fov=${fovDeg} trim=${tackTrim ?? 'mount'}`;
          expect(Number.isFinite(res.minZ), label).toBe(true);
          expect(res.minZ, label).toBeGreaterThan(0.17);
          expect(res.straddlingTris, label).toBe(0);
          // The bent hover stance lowers the eye. The sail shifts the
          // view to the windward shoulder without changing standing height.
          expect(res.height, label).toBeCloseTo(isWs ? 1.7 : 1.6, 1);
          expect(res.shoulderOffset, label).toBeCloseTo(-.20805 * (tackTrim ?? 0), 5);
        }
      }
    }

    // Verify neutral speeder 1P eye offset follows the smooth R21 lookdown clearance curve
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(true);
      for (const [pose, neutralRad] of [
        ['hoverboard_stance', -0.26],
        ['windsurf_stance', -0.12],
      ] as const) {
        for (let i = 0; i < 30; i++) {
          rig.setLocomotionContext({ eyePitchRad: neutralRad });
          rig.update(pose, BASE_PARAMS, 1 / 60, i / 60);
        }
        rig.group.updateMatrixWorld(true);
        const headPos = rig.group.getObjectByName('pilot3d_head')!.getWorldPosition(new THREE.Vector3());
        const eyePos = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), neutralRad);
        const down = Math.sin(-neutralRad);
        const isWs = pose === 'windsurf_stance';
        const start = isWs ? 0.0 : 0.08;
        const t = clamp((start - neutralRad) / (0.244 + start), 0, 1);
        const s = t * t * (3 - 2 * t);
        const lean = clamp((-neutralRad - .02) / .72, 0, 1);
        const shoulder = lean * lean * (3 - 2 * lean);
        const lift = isWs ? .228 + s * .041 + shoulder * .080 : .202 + s * .051;
        const aft = isWs ? .181 + s * .025 + shoulder * .026 : .098 + s * .020;
        expect(eyePos.y - headPos.y).toBeCloseTo(FP_EYE_OFFSET_Y + lift - down * FP_EYE_DOWN_DROP_M, 5);
        expect(eyePos.z - headPos.z).toBeCloseTo(FP_EYE_OFFSET_Z + aft - down * FP_EYE_DOWN_FORWARD_SHIFT_M, 5);
      }
    } finally {
      rig.dispose();
    }
  });
});
