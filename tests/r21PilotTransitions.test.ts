import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { ANATOMICAL_ROM_RAD, PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';
import { ON_FOOT_NEAR_PLANE_M } from '../src/pilot/pilotConstants';
import {
  ON_FOOT_FIXED_DT,
  createOnFootLocomotionAux,
  stepOnFootLocomotion,
} from '../src/sim/onFootLocomotion';
import {
  createEmptyBoardingState,
  createEmptyOnFootControl,
  createEmptyOnFootState,
  type Pilot3DPoseKind,
} from '../src/sim/vehicleMode';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';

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

const TRACKED_JOINTS = [
  'pilot3d_pelvis',
  'pilot3d_head',
  'pilot3d_thigh_l',
  'pilot3d_thigh_r',
  'pilot3d_shin_l',
  'pilot3d_shin_r',
  'pilot3d_boot_l',
  'pilot3d_boot_r',
  'pilot3d_toe_l',
  'pilot3d_toe_r',
  'pilot3d_arm_upper_l',
  'pilot3d_arm_upper_r',
  'pilot3d_arm_fore_l',
  'pilot3d_arm_fore_r',
  'pilot3d_hand_l',
  'pilot3d_hand_r',
  'pilot3d_lumbar',
  'pilot3d_thoracic',
] as const;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function measureTreadmill(mode: 'walk' | 'jog' | 'sprint', gravity: number, slopeDeg: number) {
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
  let maxJointAngVel = 0;
  let worstJoint = 'none';
  let romViol = 0;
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

  const checkRom = (v: number, lo: number, hi: number) => {
    if (!Number.isFinite(v) || v < lo - ROM_EPS || v > hi + ROM_EPS) romViol++;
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
      stepOnFootLocomotion(
        ofs,
        aux,
        ctrl,
        {
          kind: 'dock',
          friction: 1.0,
          dragCoeff: 0,
          tempC: 18,
          groundHeight: groundAt(ofs.pos.z),
          waterHeight: -500,
          normal: surfNormal,
        },
        gravity,
        ON_FOOT_FIXED_DT,
      );
      rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
      rig.group.rotation.y = ofs.yaw;
      rig.setLocomotionContext({
        surfaceGravity: gravity,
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
      checkRom(kL, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
      checkRom(kR, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
      if (prevKneeL !== null && prevKneeR !== null) {
        const wL = Math.abs(kL - prevKneeL) / ON_FOOT_FIXED_DT;
        const wR = Math.abs(kR - prevKneeR) / ON_FOOT_FIXED_DT;
        if (wL > maxJointAngVel) { maxJointAngVel = wL; worstJoint = 'pilot3d_knee_l'; }
        if (wR > maxJointAngVel) { maxJointAngVel = wR; worstJoint = 'pilot3d_knee_r'; }
      }
      prevKneeL = kL;
      prevKneeR = kR;

      for (const nm of TRACKED_JOINTS) {
        const q = rig.group.getObjectByName(nm)!.quaternion;
        const pq = prevQ.get(nm);
        if (pq) {
          const w = (2 * Math.acos(clamp(Math.abs(q.dot(pq)), 0, 1))) / ON_FOOT_FIXED_DT;
          if (w > maxJointAngVel) { maxJointAngVel = w; worstJoint = nm; }
          pq.copy(q);
        } else {
          prevQ.set(nm, q.clone());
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
  return { maxJointAngVel, worstJoint, romViol, maxSlide, maxSkate, maxGap };
}

function measureGaitExit(
  slopeDeg: number,
  entryMode: 'walk' | 'sprint',
  exitPose: Pilot3DPoseKind,
  warmupTicks = 180,
) {
  const rig = createPilot3DModel();
  const ofs = createEmptyOnFootState();
  ofs.grounded = true;
  const aux = createOnFootLocomotionAux();
  const ctrl = createEmptyOnFootControl();
  ctrl.forward = true;
  ctrl.sprint = entryMode === 'sprint';
  if (entryMode === 'walk') ctrl.moveZ = 0.5;
  const sRad = slopeDeg * DEG_TO_RAD;
  const surfNormal = { x: 0, y: Math.cos(sRad), z: Math.sin(sRad) };
  const groundAt = (z: number) => (slopeDeg === 0 ? 0 : -z * Math.tan(sRad));

  const prevQ = new Map<string, THREE.Quaternion>();
  const tmpH = new THREE.Vector3();
  const tmpK = new THREE.Vector3();
  const tmpA = new THREE.Vector3();
  const tmpU = new THREE.Vector3();
  const tmpV = new THREE.Vector3();
  const hinge = (a: string, b: string, c: string) => {
    rig.group.getObjectByName(a)!.getWorldPosition(tmpH);
    rig.group.getObjectByName(b)!.getWorldPosition(tmpK);
    rig.group.getObjectByName(c)!.getWorldPosition(tmpA);
    tmpU.subVectors(tmpK, tmpH).normalize();
    tmpV.subVectors(tmpA, tmpK).normalize();
    return Math.acos(clamp(tmpU.dot(tmpV), -1, 1));
  };

  let maxPelStep = 0;
  let maxPelHorizStep = 0;
  let maxEyeStep = 0;
  let maxJointAngVel = 0;
  let worstJoint = 'none';
  let romViol = 0;

  try {
    for (let i = 0; i < warmupTicks; i++) {
      stepOnFootLocomotion(
        ofs,
        aux,
        ctrl,
        {
          kind: 'dock',
          friction: 1.0,
          dragCoeff: 0,
          tempC: 18,
          groundHeight: groundAt(ofs.pos.z),
          waterHeight: -500,
          normal: surfNormal,
        },
        9.81,
        ON_FOOT_FIXED_DT,
      );
      rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
      rig.group.rotation.y = ofs.yaw;
      rig.setLocomotionContext({
        surfaceGravity: 9.81,
        grounded: true,
        slopeDeg,
        forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z),
        footContactL: ofs.footLockL > 0 ? ofs.footContactL : null,
        footContactR: ofs.footLockR > 0 ? ofs.footContactR : null,
        footLockL: ofs.footLockL,
        footLockR: ofs.footLockR,
        footNormalL: ofs.lastSurfaceNormal,
        footNormalR: ofs.lastSurfaceNormal,
      });
      rig.update(aux.poseKind, { ...BASE_PARAMS, walkPhase: ofs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
    }

    rig.setFirstPersonMode(true);
    rig.group.updateMatrixWorld(true);
    const pel = rig.group.getObjectByName('pilot3d_pelvis')!;
    const prevPel = pel.position.clone();
    const eye = new THREE.Vector3();
    const prevEye = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0).sub(rig.group.position);
    for (const nm of TRACKED_JOINTS) {
      prevQ.set(nm, rig.group.getObjectByName(nm)!.quaternion.clone());
    }
    let prevK = [
      hinge('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l'),
      hinge('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r'),
      hinge('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l'),
      hinge('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r'),
    ];

    for (let i = 0; i < 60; i++) {
      rig.setLocomotionContext({
        surfaceGravity: 9.81,
        grounded: exitPose !== 'airborne_fall' && exitPose !== 'vaulting',
        slopeDeg: exitPose === 'airborne_fall' ? 0 : slopeDeg,
        forwardSpeedMps: exitPose === 'standing_idle' ? 0 : 6.0,
        footLockL: 0,
        footLockR: 0,
        footContactL: null,
        footContactR: null,
      });
      rig.update(
        exitPose,
        {
          ...BASE_PARAMS,
          crouch: exitPose === 'sliding' ? 0.8 : exitPose === 'crouching' ? 0.55 : 0,
          airborne: exitPose === 'airborne_fall' || exitPose === 'vaulting',
        },
        ON_FOOT_FIXED_DT,
        2 + i * ON_FOOT_FIXED_DT,
      );
      rig.group.updateMatrixWorld(true);
      const dPel = pel.position.distanceTo(prevPel);
      const dPelH = Math.hypot(pel.position.x - prevPel.x, pel.position.z - prevPel.z);
      if (dPel > maxPelStep) maxPelStep = dPel;
      if (dPelH > maxPelHorizStep) maxPelHorizStep = dPelH;
      prevPel.copy(pel.position);

      const curEye = rig.getFirstPersonEyeWorldPos(eye, 0).sub(rig.group.position);
      const dEye = curEye.distanceTo(prevEye);
      if (dEye > maxEyeStep) maxEyeStep = dEye;
      prevEye.copy(curEye);

      const ks = [
        hinge('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l'),
        hinge('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r'),
        hinge('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l'),
        hinge('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r'),
      ];
      for (let m = 0; m < 2; m++) {
        if (!Number.isFinite(ks[m]) || ks[m] < -ROM_EPS || ks[m] > ANATOMICAL_ROM_RAD.kneeFlexMax + ROM_EPS) romViol++;
      }
      for (let m = 2; m < 4; m++) {
        if (!Number.isFinite(ks[m]) || ks[m] < -ROM_EPS || ks[m] > ANATOMICAL_ROM_RAD.elbowFlexMax + ROM_EPS) romViol++;
      }
      for (let m = 0; m < 4; m++) {
        const w = Math.abs(ks[m] - prevK[m]) / ON_FOOT_FIXED_DT;
        if (w > maxJointAngVel) { maxJointAngVel = w; worstJoint = `hinge_${m}`; }
      }
      prevK = ks;

      for (const nm of TRACKED_JOINTS) {
        const q = rig.group.getObjectByName(nm)!.quaternion;
        const pq = prevQ.get(nm)!;
        const w = (2 * Math.acos(clamp(Math.abs(q.dot(pq)), 0, 1))) / ON_FOOT_FIXED_DT;
        if (w > maxJointAngVel) { maxJointAngVel = w; worstJoint = nm; }
        pq.copy(q);
      }

      const lum = rig.group.getObjectByName('pilot3d_lumbar')!.rotation;
      const tho = rig.group.getObjectByName('pilot3d_thoracic')!.rotation;
      if (lum.x < -ANATOMICAL_ROM_RAD.lumbarFlexMax - ROM_EPS || lum.x > ANATOMICAL_ROM_RAD.lumbarExtMax + ROM_EPS) romViol++;
      if (Math.abs(lum.y) > ANATOMICAL_ROM_RAD.lumbarYawMax + ROM_EPS) romViol++;
      if (Math.abs(lum.z) > ANATOMICAL_ROM_RAD.lumbarLateralMax + ROM_EPS) romViol++;
      if (tho.x < -ANATOMICAL_ROM_RAD.thoracicFlexMax - ROM_EPS || tho.x > ANATOMICAL_ROM_RAD.thoracicExtMax + ROM_EPS) romViol++;
      if (Math.abs(tho.y) > ANATOMICAL_ROM_RAD.thoracicYawMax + ROM_EPS) romViol++;
      if (Math.abs(tho.z) > ANATOMICAL_ROM_RAD.thoracicLateralMax + ROM_EPS) romViol++;
    }
  } finally {
    rig.dispose();
  }
  return { maxPelStep, maxPelHorizStep, maxEyeStep, maxJointAngVel, worstJoint, romViol };
}

function sweepSpeeder1P(
  pose: 'hoverboard_stance' | 'windsurf_stance',
  params: Pilot3DPoseParams,
  fovDeg: number,
  neutralRad: number,
) {
  const rig = createPilot3DModel();
  rig.setFirstPersonMode(true);
  const eyePos = new THREE.Vector3();
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const tanHalfV = Math.tan(fovDeg * 0.5 * DEG_TO_RAD);
  const tanHalfH = tanHalfV * (16 / 9);
  const nearPlane = ON_FOOT_NEAR_PLANE_M;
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
        for (let k = 0; k < pa.count; k++) {
          readVert(k, v0);
          const c = toCam(v0);
          if (c.z > 0 && Math.abs(c.x) <= c.z * tanHalfH && Math.abs(c.y) <= c.z * tanHalfV && c.z < minZ) {
            minZ = c.z;
          }
        }
        const ix = mesh.geometry.index;
        const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
        for (let t = 0; t < triCount; t++) {
          readVert(ix ? ix.getX(t * 3) : t * 3, v0);
          readVert(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, v1);
          readVert(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, v2);
          const c0 = toCam(v0);
          const c1 = toCam(v1);
          const c2 = toCam(v2);
          if (Math.min(c0.z, c1.z, c2.z) < nearPlane && Math.max(c0.z, c1.z, c2.z) > nearPlane) {
            for (const [a, b] of [[c0, c1], [c1, c2], [c2, c0]] as const) {
              if ((a.z < nearPlane && b.z >= nearPlane) || (b.z < nearPlane && a.z >= nearPlane)) {
                const f = (nearPlane - a.z) / (b.z - a.z);
                if (
                  Math.abs(a.x + (b.x - a.x) * f) <= nearPlane * tanHalfH &&
                  Math.abs(a.y + (b.y - a.y) * f) <= nearPlane * tanHalfV
                ) {
                  straddlingTris++;
                  break;
                }
              }
            }
          }
        }
      });
    };
    for (let pd = -82; pd <= 82; pd += 2) scanAt(pd * DEG_TO_RAD);
    scanAt(neutralRad);
  } finally {
    rig.dispose();
  }
  return { minZ, straddlingTris };
}

describe('Round 21 pilot gait exits, low-g slopes & real speederScene 1P clearance', () => {
  it('eliminates cyclic-gait exit pelvis & 1P eye teleports across multi-phase -20/0/+20 deg walk & sprint exits', () => {
    for (const warmupTicks of [150, 165, 180, 195] as const) {
      for (const slopeDeg of [-20, 0, 20] as const) {
        for (const entryMode of ['walk', 'sprint'] as const) {
          for (const exitPose of ['standing_idle', 'sliding', 'airborne_fall', 'crouching', 'vaulting'] as const) {
            const res = measureGaitExit(slopeDeg, entryMode, exitPose, warmupTicks);
            if (exitPose === 'sliding') {
              // sliding drops/reclines pelvis rapidly for 100ms slide framing; horizontal Z/X offset must not teleport
              expect(res.maxPelHorizStep, `t=${warmupTicks} ${slopeDeg}deg ${entryMode}->sliding horiz step`).toBeLessThanOrEqual(0.025);
            } else {
              expect(res.maxPelStep, `t=${warmupTicks} ${slopeDeg}deg ${entryMode}->${exitPose} pel step`).toBeLessThanOrEqual(0.025);
              expect(res.maxEyeStep, `t=${warmupTicks} ${slopeDeg}deg ${entryMode}->${exitPose} eye step`).toBeLessThanOrEqual(0.03);
            }
            expect(res.maxJointAngVel, `t=${warmupTicks} ${slopeDeg}deg ${entryMode}->${exitPose} w (${res.worstJoint})`).toBeLessThanOrEqual(24.0);
            expect(res.romViol, `t=${warmupTicks} ${slopeDeg}deg ${entryMode}->${exitPose} rom`).toBe(0);
          }
        }
      }
    }
  }, 45_000);

  it('keeps Pelagia (5.60) and Orion (6.67) +/-10..20 deg walk, jog & sprint <= 23.5 rad/s with clean stance contact', () => {
    for (const [label, g] of [['Pelagia', 5.6], ['Orion', 6.67]] as const) {
      for (const slopeDeg of [-20, -15, -10, 10, 15, 20] as const) {
        for (const mode of ['walk', 'jog', 'sprint'] as const) {
          const res = measureTreadmill(mode, g, slopeDeg);
          expect(res.maxJointAngVel, `${label} ${slopeDeg}deg ${mode} (${res.worstJoint})`).toBeLessThanOrEqual(23.5);
          expect(res.romViol, `${label} ${slopeDeg}deg ${mode} rom`).toBe(0);
          expect(res.maxSlide, `${label} ${slopeDeg}deg ${mode} slide`).toBeLessThan(0.015);
          expect(res.maxSkate, `${label} ${slopeDeg}deg ${mode} skate`).toBeLessThan(0.35);
          expect(res.maxGap, `${label} ${slopeDeg}deg ${mode} gap`).toBeLessThanOrEqual(0.04);
        }
      }
    }
  }, 30_000);

  it('keeps real speederScene.ts hoverboard & foiling windsurf 1P stances >= 0.178 m clear with 0 straddling tris at 86/94/100 deg FOV', () => {
    const configs = [
      {
        name: 'hb_carve_boost_charge',
        pose: 'hoverboard_stance' as const,
        neutralRad: -0.14,
        params: { ...BASE_PARAMS, crouch: 0.85, leanX: 1, leanZ: 0.6, armReach: 0.4 },
      },
      {
        name: 'hb_max_pitch_fwd',
        pose: 'hoverboard_stance' as const,
        neutralRad: -0.14,
        params: { ...BASE_PARAMS, crouch: 0.85, leanX: 1, leanZ: 1, armReach: 0.4 },
      },
      {
        name: 'hb_max_airborne',
        pose: 'hoverboard_stance' as const,
        neutralRad: -0.14,
        params: { ...BASE_PARAMS, crouch: 0.85, leanX: 1, leanZ: 1, armReach: 0.4, airborne: true },
      },
      {
        name: 'ws_foiling_stbd',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: {
          ...BASE_PARAMS,
          sailSide: 1,
          crouch: 0.53,
          windPull: 1.0,
          armReach: 1.0,
          leanX: 0.8,
          leanZ: 0.35,
          boomLeftLocal: { x: 0.24, y: 1.24, z: -0.32 },
          boomRightLocal: { x: 0.24, y: 1.24, z: 0.04 },
        },
      },
      {
        name: 'ws_foiling_port',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: {
          ...BASE_PARAMS,
          sailSide: -1,
          crouch: 0.53,
          windPull: 1.0,
          armReach: 1.0,
          leanX: -0.8,
          leanZ: 0.35,
          boomLeftLocal: { x: -0.24, y: 1.24, z: 0.04 },
          boomRightLocal: { x: -0.24, y: 1.24, z: -0.32 },
        },
      },
      {
        name: 'ws_foiling_stbd_neglean',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: {
          ...BASE_PARAMS,
          sailSide: 1,
          crouch: 0.53,
          windPull: 1.0,
          armReach: 1.0,
          leanX: -0.8,
          leanZ: 0.35,
          boomLeftLocal: { x: 0.24, y: 1.24, z: -0.32 },
          boomRightLocal: { x: 0.24, y: 1.24, z: 0.04 },
        },
      },
      {
        name: 'ws_foiling_noboom',
        pose: 'windsurf_stance' as const,
        neutralRad: -0.12,
        params: { ...BASE_PARAMS, sailSide: 1, crouch: 0.53, windPull: 1.0, armReach: 1.0, leanX: 0.8, leanZ: 0.35 },
      },
    ];
    for (const fovDeg of [86, 94, 100] as const) {
      for (const cfg of configs) {
        const res = sweepSpeeder1P(cfg.pose, cfg.params, fovDeg, cfg.neutralRad);
        expect(res.minZ, `${cfg.name} fov=${fovDeg}`).toBeGreaterThanOrEqual(0.178);
        expect(res.straddlingTris, `${cfg.name} fov=${fovDeg} strad`).toBe(0);
      }
    }
  }, 30_000);

  it('keeps live mounted createSpeederScene() 1P clearance >= 0.178 m with 0 straddling tris under real roll/pitch (+roll*0.45 camera)', () => {
    const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const terrain = new RegionTerrain(enc.terrainConfig);
    const scene = createSpeederScene();
    scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);
    const groundY = terrain.heightAt(0, 0);
    const trans = createEmptyBoardingState();
    const camOut: SpeederSceneCameraOut = {
      active: false,
      pos: { x: 0, y: 0, z: 0 },
      lookAt: { x: 0, y: 0, z: 0 },
      fovDeg: 94,
    };
    const eyePos = new THREE.Vector3();
    const camEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    const camQuat = new THREE.Quaternion();
    const invCamQuat = new THREE.Quaternion();
    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const c0 = new THREE.Vector3();
    const c1 = new THREE.Vector3();
    const c2 = new THREE.Vector3();
    const nearPlane = ON_FOOT_NEAR_PLANE_M;
    const dt = 1 / 60;
    let pilotGroup: THREE.Object3D | null = null;
    scene.root.traverse((o) => {
      if (o.name === 'pilot3d_pelvis' && o.parent) pilotGroup = o.parent;
    });
    expect(pilotGroup).not.toBeNull();

    const toCam = (src: THREE.Vector3, dst: THREE.Vector3) => {
      dst.copy(src).sub(eyePos).applyQuaternion(invCamQuat);
      dst.z = -dst.z;
      return dst;
    };

    const eyePitchesDeg = [-82, -65, -50, -35, -25, -16, -8, -4, 0, 8, 20];
    const fovs = [86, 94, 100];
    const idleWs = createWindsurfState({ x: 0, y: groundY + 1, z: 0 }, 0);
    const idleHb = createHoverboardState({ x: 0, y: groundY + 1, z: 0 }, 0);

    const checkMounted = (
      label: string,
      isHb: boolean,
      hb: ReturnType<typeof createHoverboardState>,
      ws: ReturnType<typeof createWindsurfState>,
      rollRad: number,
    ) => {
      for (let i = 0; i < 30; i++) {
        scene.update(
          {
            mode: isHb ? 'hoverboard' : 'windsurf',
            transition: trans,
            hoverboard: hb,
            windsurf: ws,
            hoverDeployAlpha: isHb ? 1 : 0,
            windsurfRigRaiseAlpha: isHb ? 0 : 1,
            tierAccentHex: 0x38bdf8,
            biome: enc.terrainConfig.biome,
            terrain,
            climate: enc.climateConfig,
            docks: [],
            cameraMode: 'chase',
            firstPerson: true,
            eyePitchRad: 0,
            dt,
            simTime: 1 + i * dt,
          },
          camOut,
        );
      }
      for (const pd of eyePitchesDeg) {
        const pRad = pd * DEG_TO_RAD;
        scene.update(
          {
            mode: isHb ? 'hoverboard' : 'windsurf',
            transition: trans,
            hoverboard: hb,
            windsurf: ws,
            hoverDeployAlpha: isHb ? 1 : 0,
            windsurfRigRaiseAlpha: isHb ? 0 : 1,
            tierAccentHex: 0x38bdf8,
            biome: enc.terrainConfig.biome,
            terrain,
            climate: enc.climateConfig,
            docks: [],
            cameraMode: 'chase',
            firstPerson: true,
            eyePitchRad: pRad,
            dt,
            simTime: 2 + Math.abs(pRad),
          },
          camOut,
        );
        scene.root.updateMatrixWorld(true);
        scene.getFirstPersonEyeWorldPos(eyePos, pRad);
        // Matches src/main.ts positive-sign camera roll (+hb.roll * 0.45 / +ws.heelRad * 0.45)
        camEuler.set(pRad, 0, rollRad * 0.45, 'YXZ');
        camQuat.setFromEuler(camEuler);
        invCamQuat.copy(camQuat).invert();
        for (const fovDeg of fovs) {
          const tanHalfV = Math.tan(fovDeg * 0.5 * DEG_TO_RAD);
          const tanHalfH = tanHalfV * (16 / 9);
          let minZ = Infinity;
          let strad = 0;
          pilotGroup!.traverse((obj) => {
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
            const readV = (idx: number, dst: THREE.Vector3) => {
              if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && typeof mesh.getVertexPosition === 'function') {
                mesh.getVertexPosition(idx, dst).applyMatrix4(mesh.matrixWorld);
              } else {
                dst.set(pa.getX(idx), pa.getY(idx), pa.getZ(idx)).applyMatrix4(mesh.matrixWorld);
              }
            };
            for (let k = 0; k < pa.count; k++) {
              readV(k, v0);
              toCam(v0, c0);
              if (c0.z > 0 && Math.abs(c0.x) <= c0.z * tanHalfH && Math.abs(c0.y) <= c0.z * tanHalfV && c0.z < minZ) {
                minZ = c0.z;
              }
            }
            const ix = mesh.geometry.index;
            const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
            for (let t = 0; t < triCount; t++) {
              readV(ix ? ix.getX(t * 3) : t * 3, v0);
              readV(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, v1);
              readV(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, v2);
              toCam(v0, c0);
              toCam(v1, c1);
              toCam(v2, c2);
              if (Math.min(c0.z, c1.z, c2.z) < nearPlane && Math.max(c0.z, c1.z, c2.z) > nearPlane) {
                for (const [a, b] of [
                  [c0, c1],
                  [c1, c2],
                  [c2, c0],
                ] as const) {
                  if ((a.z < nearPlane && b.z >= nearPlane) || (b.z < nearPlane && a.z >= nearPlane)) {
                    const f = (nearPlane - a.z) / (b.z - a.z);
                    if (
                      Math.abs(a.x + (b.x - a.x) * f) <= nearPlane * tanHalfH &&
                      Math.abs(a.y + (b.y - a.y) * f) <= nearPlane * tanHalfV
                    ) {
                      strad++;
                      break;
                    }
                  }
                }
              }
            }
          });
          expect(minZ, `${label} eyeP=${pd} fov=${fovDeg}`).toBeGreaterThanOrEqual(0.178);
          expect(strad, `${label} eyeP=${pd} fov=${fovDeg} strad`).toBe(0);
        }
      }
    };

    try {
      for (const pitch of [-0.25, 0.0, 0.35, 0.60]) {
        for (const roll of [-0.55, 0.55]) {
          for (const carve of [-1, 1]) {
            const hb = createHoverboardState({ x: 0, y: groundY + 1, z: 0 }, 0);
            hb.active = true;
            hb.pitch = pitch;
            hb.roll = roll;
            hb.carveAngle = carve;
            hb.boostLevel = 1.0;
            hb.charge = 1.0;
            hb.vel = { x: 0, y: 0, z: -30 };
            checkMounted(`hb p=${pitch} r=${roll} c=${carve}`, true, hb, idleWs, roll);
          }
        }
      }
      for (const sailAngle of [-0.6, 0.6]) {
        for (const pitch of [-0.20, 0.25]) {
          for (const heel of [-0.55, 0.55]) {
            const ws = createWindsurfState({ x: 0, y: groundY + 1, z: 0 }, 0);
            ws.active = true;
            ws.foiling = true;
            ws.isOverWater = true;
            ws.foilHeightM = 0.6;
            ws.sailAngleRad = sailAngle;
            ws.pitchRad = pitch;
            ws.heelRad = heel;
            ws.apparentWindSpeed = 24;
            ws.vel = { x: 0, y: 0, z: -26 };
            checkMounted(`ws s=${sailAngle} p=${pitch} h=${heel}`, false, idleHb, ws, heel);
          }
        }
      }
    } finally {
      scene.dispose();
    }
  }, 60_000);
});
