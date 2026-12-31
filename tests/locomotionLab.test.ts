import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EYE_CLEARANCE_MARGIN_M,
  DEFAULT_EYE_LOCAL_OFFSET,
  DEFAULT_EYE_PITCH_FORWARD_SHIFT_M,
  DEFAULT_LAB_THRESHOLDS,
  DEFAULT_NEAR_PLANE_M,
  LAB_REGIME_IDS,
  auditGlslMacroBalance,
  computeEyeSteepDownExtraShiftM,
  evaluateFirstPersonEyeClearance,
  runLocomotionLabReport,
  runRealRigChecks,
  serializeLocomotionLabReport,
  type RealRigChecksSummary,
} from '../src/pilot/locomotionLab';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';
import { PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';
import {
  DEFAULT_PILOT_ANCHORS,
  DEFAULT_PILOT_BACKPACK_AABB,
  DEFAULT_PILOT_TORSO_CAPSULE,
  createPilotSecondaryState,
  isPointInsideAABB,
  readChainNode,
  stepPilotSecondaryPhysics,
} from '../src/pilot/secondaryPhysics';
import {
  ON_FOOT_FIXED_DT,
  createOnFootLocomotionAux,
  stepOnFootLocomotion,
} from '../src/sim/onFootLocomotion';
import {
  createEmptyOnFootControl,
  createEmptyOnFootState,
} from '../src/sim/vehicleMode';
import {
  createParkourOutput,
  createParkourState,
  stepParkour,
} from '../src/sim/parkourEngine';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';
import { ON_FOOT_BASE_FOV_DEG } from '../src/cockpit/headKinematics';
import {
  FP_EYE_OFFSET_Z,
  ON_FOOT_NEAR_PLANE_M,
  SCARF_VERT_COUNT,
  SCARF_VERT_START,
  VINE_ROPE_RADIUS_M,
} from '../src/pilot/pilotConstants';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Animation & Locomotion Lab', () => {
  it('passes all 8 hard kinematic checks across all 14 regimes at 120 Hz with 1.0x angular velocity limit', () => {
    const report = runLocomotionLabReport();

    if (!report.passed) {
      // Surface exact failures immediately if any real module regresses.
      console.error('LocomotionLab failures:', JSON.stringify(report.failures, null, 2));
    }

    expect(report.schemaVersion).toBe('1.0.0');
    expect(report.labName).toBe('laminar-79-locomotion-lab');
    expect(DEFAULT_NEAR_PLANE_M).toBe(0.13);
    expect(report.config.nearPlaneM).toBe(0.13);
    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.failures).toHaveLength(0);
    expect(report.romViolations).toHaveLength(0);

    // Every single required regime is evaluated with no silent multiplier relaxation or artificial speed clamps.
    expect(report.regimes.map((r) => r.id)).toEqual([...LAB_REGIME_IDS]);
    for (const r of report.regimes) {
      expect(r.checks.angularVelocity.limit).toBe(DEFAULT_LAB_THRESHOLDS.maxJointAngularVelRadS);
      expect(r.passed).toBe(true);
      expect(r.sampleCount).toBeGreaterThanOrEqual(48);
      expect(r.nanCount).toBe(0);
      expect(r.romViolationCount).toBe(0);
      expect(r.maxBoneLengthErrorM).toBeLessThanOrEqual(0.001);
      if (r.id === 'walk') expect(r.travelSpeedMs).toBeGreaterThan(1.3);
      if (r.id === 'sprint') expect(r.travelSpeedMs).toBeGreaterThan(5.5);
      if (r.id === 'slide') {
        expect(r.travelSpeedMs).toBeGreaterThanOrEqual(7.5);
        expect(r.maxPelvisYM).toBeLessThanOrEqual(0.30);
      }
      if (r.id === 'skill_roll') expect(r.maxJointAngularVelRadS).toBeLessThanOrEqual(21.5);
      if (r.checks.footSlide.limit > 0 && (r.id === 'walk' || r.id === 'jog' || r.id === 'sprint' || r.id === 'crouch' || r.id === 'wade' || r.id === 'turn_pivot' || r.id === 'wall_run_l' || r.id === 'wall_run_r' || r.id === 'wall_climb')) {
        expect(r.maxFootSlideM).toBeLessThan(0.015);
        expect(r.maxSkateSpeedMs).toBeLessThan(0.35);
      }
      if (r.id === 'walk' || r.id === 'jog' || r.id === 'sprint' || r.id === 'crouch' || r.id === 'slide' || r.id === 'skill_roll' || r.id === 'wade' || r.id === 'turn_pivot') {
        expect(r.maxGroundedSoleGapM).toBeLessThanOrEqual(0.04);
      }
      if (r.isCyclic) {
        expect(r.c1PosError).toBeLessThanOrEqual(DEFAULT_LAB_THRESHOLDS.c1PosTolerance);
        expect(r.c1DerivError).toBeLessThanOrEqual(DEFAULT_LAB_THRESHOLDS.c1DerivTolerance);
      }
    }

    // Aggregates summary
    expect(report.aggregates.maxFootSlideM).toBeLessThan(0.015);
    expect(report.aggregates.maxSkateSpeedMs).toBeLessThan(0.35);
    expect(report.aggregates.maxGroundedSoleGapM).toBeLessThanOrEqual(0.04);
    expect(report.aggregates.maxBoneLengthErrorM).toBeLessThanOrEqual(0.001);
    expect(report.aggregates.maxJointAngularVelRadS).toBeLessThanOrEqual(22.0);
    expect(report.aggregates.totalRomViolations).toBe(0);

    // Secondary physics under 35 m/s gust + 12 m/s drop impulse
    expect(report.secondaryPhysics.passed).toBe(true);
    expect(report.secondaryPhysics.allFinite).toBe(true);
    expect(report.secondaryPhysics.gustWindMs).toBeCloseTo(35, 0);
    expect(report.secondaryPhysics.dropImpulseMs).toBe(12);
    expect(report.secondaryPhysics.maxO2EndpointErrorM).toBeLessThanOrEqual(0.002);
    expect(report.secondaryPhysics.gravityDroopOrdered).toBe(true);
    expect(report.secondaryPhysics.chains).toHaveLength(5);

    // 1P eye clearance > nearPlane (0.13) + 0.04 m = 0.17 m across [-82°, +82°] and all 4 poses
    expect(report.eyeClearance.passed).toBe(true);
    expect(report.eyeClearance.hoseHiddenIn1P).toBe(true);
    expect(report.eyeClearance.nearPlaneM).toBe(0.13);
    expect(report.eyeClearance.pitchMinDeg).toBe(-82);
    expect(report.eyeClearance.pitchMaxDeg).toBe(82);
    expect(report.eyeClearance.worstPitchDeg).toBe(-82); // downward ray sign verification
    expect(report.eyeClearance.poses.map((p) => p.pose)).toEqual([
      'standing',
      'crouch',
      'slide',
      'skill_roll',
    ]);
    expect(report.eyeClearance.minClearanceM).toBeGreaterThan(
      DEFAULT_NEAR_PLANE_M + DEFAULT_EYE_CLEARANCE_MARGIN_M
    );

    // Expressive physicality checks
    expect(report.expressive.passed).toBe(true);
    expect(report.expressive.pivotTriggered).toBe(true);
    expect(report.expressive.slopeBraceTriggered).toBe(true);
    expect(report.expressive.visorShieldTriggered).toBe(true);
    expect(report.expressive.coldShiverTriggered).toBe(true);
    expect(report.expressive.landingSquatScaledWithGravity).toBe(true);
    expect(report.expressive.slopePelvisDropVerified).toBe(true);
  });

  it('produces byte-identical deterministic JSON scorecards consumable by Playwright/Blind Graders', () => {
    const r1 = runLocomotionLabReport();
    const r2 = runLocomotionLabReport();
    const s1 = serializeLocomotionLabReport(r1);
    const s2 = serializeLocomotionLabReport(r2);
    expect(s1).toBe(s2);

    const parsed = JSON.parse(s1);
    expect(parsed.summary.totalRegimes).toBe(14);
    expect(parsed.config.nearPlaneM).toBe(0.13);
    expect(Array.isArray(parsed.eyeClearance.samples)).toBe(true);
    expect(parsed.eyeClearance.samples.length).toBe(83); // -82..+82 step 2
    expect(parsed.eyeClearance.poses).toHaveLength(4);
  });

  it('passes across Pelagia (0.57g), Aurelia (1.0g), and Sahara (1.28g) gravity tiers for all 14 regimes', () => {
    for (const g of [5.6, 9.81, 12.6]) {
      const report = runLocomotionLabReport({
        gravityMs2: g,
      });
      if (!report.passed) {
        console.error(`Gravity ${g} failures:`, JSON.stringify(report.failures, null, 2));
      }
      expect(report.regimes).toHaveLength(14);
      expect(report.passed).toBe(true);
      expect(report.score).toBe(100);
      expect(report.aggregates.maxJointAngularVelRadS).toBeLessThanOrEqual(22.0);
    }
  });

  it('detects injected foot-slide, bone-stretch, ROM hyperextension, snap spikes, and NaN faults', () => {
    // 1. Foot-slide + skate-speed fault
    const slideReport = runLocomotionLabReport({
      regimes: ['walk'],
      footPinModifier: (_r, side, frameIdx, pin) => {
        if (side === 'left' && pin.isPinned && frameIdx > 5 && frameIdx < 20) {
          pin.worldPos.z -= (frameIdx - 5) * 0.008;
        }
      },
    });
    expect(slideReport.passed).toBe(false);
    expect(slideReport.regimes[0].checks.footSlide.passed).toBe(false);
    expect(slideReport.regimes[0].checks.skateSpeed.passed).toBe(false);

    // 2. Bone-length conservation fault (> 1 mm)
    const boneReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'leftLeg' && frameIdx === 10) {
          res.upperLenActual += 0.015;
        }
      },
    });
    expect(boneReport.passed).toBe(false);
    expect(boneReport.regimes[0].checks.boneLength.passed).toBe(false);

    // 3. Knee hyperextension ROM fault
    const romReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'rightLeg' && frameIdx === 12) {
          res.midFlexionRad = -0.25;
        }
      },
    });
    expect(romReport.passed).toBe(false);
    expect(romReport.regimes[0].checks.romCompliance.passed).toBe(false);
    expect(romReport.romViolations.length).toBeGreaterThanOrEqual(1);
    expect(romReport.romViolations[0].joint).toBe('kneeR');

    // 4. Angular-velocity snap spike fault
    const snapReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'leftArm' && frameIdx === 15) {
          res.midFlexionRad = 1.8;
        }
      },
    });
    expect(snapReport.passed).toBe(false);
    expect(snapReport.regimes[0].checks.angularVelocity.passed).toBe(false);

    // 5. NaN fault
    const nanReport = runLocomotionLabReport({
      regimes: ['walk'],
      gaitFrameModifier: (_r, frameIdx, frame) => {
        if (frameIdx === 3) {
          frame.pelvisYawRad = Number.NaN;
        }
      },
    });
    expect(nanReport.passed).toBe(false);
    expect(nanReport.regimes[0].checks.finiteOutputs.passed).toBe(false);
  });

  it('detects 1P eye-to-body clipping, downward pitch ray sign, old z=0 eye bug, and visible hoseMesh honestly', () => {
    // Cranial camera clears > 0.17 m at nearPlane = 0.13 across [-82°, +82°] and all 4 poses
    const clean = evaluateFirstPersonEyeClearance(0.13, 0.04, -82, 82);
    expect(clean.passed).toBe(true);
    expect(clean.hoseHiddenIn1P).toBe(true);
    expect(clean.worstPitchDeg).toBe(-82);
    expect(clean.minClearanceM).toBeGreaterThan(0.17);
    expect(clean.poses.map((p) => p.pose)).toEqual([
      'standing',
      'crouch',
      'slide',
      'skill_roll',
    ]);
    for (const pose of clean.poses) {
      expect(pose.passed).toBe(true);
      expect(pose.minClearanceM).toBeGreaterThan(0.17);
    }

    // Leaving pilot3d_o2_hose visible in 1P must FAIL immediately
    const hoseVisibleReport = runLocomotionLabReport({
      regimes: ['walk'],
      hoseMeshVisible: true,
    });
    expect(hoseVisibleReport.passed).toBe(false);
    expect(hoseVisibleReport.eyeClearance.passed).toBe(false);
    expect(hoseVisibleReport.eyeClearance.hoseHiddenIn1P).toBe(false);

    // Regressing to unshifted z=0 runtime eye at nearPlane=0.13 must FAIL (< 0.13 m)
    const runtimeZ0 = evaluateFirstPersonEyeClearance(
      0.13,
      0.04,
      -82,
      82,
      2,
      { x: 0, y: 0.155, z: 0 },
      0
    );
    expect(runtimeZ0.passed).toBe(false);
    expect(runtimeZ0.worstPitchDeg).toBe(-82);
    expect(runtimeZ0.minClearanceM).toBeLessThan(0.13);

    // Old lab offset z=-0.092 must also honestly FAIL at nearPlane=0.13 (<= 0.17 m)
    const oldLabOffset = evaluateFirstPersonEyeClearance(
      0.13,
      0.04,
      -82,
      82,
      2,
      { x: 0, y: 0.165, z: -0.092 },
      0.032
    );
    expect(oldLabOffset.passed).toBe(false);
    expect(oldLabOffset.minClearanceM).toBeLessThanOrEqual(0.17);

    // Inflating near plane beyond physical clearance must also FAIL
    const hugeNear = runLocomotionLabReport({
      regimes: ['walk'],
      nearPlaneM: 0.35,
    });
    expect(hugeNear.passed).toBe(false);
    expect(hugeNear.eyeClearance.passed).toBe(false);
  });

  it('verifies the real createPilot3DModel() rig (bones, hand-pin release, hose corrugation, 1P hide & >0.17m clearance)', () => {
    const model = createPilot3DModel();
    const baseParams = {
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
    const getPos = (name: string): THREE.Vector3 => {
      const obj = model.group.getObjectByName(name);
      expect(obj, `missing node ${name}`).toBeTruthy();
      const v = new THREE.Vector3();
      obj!.getWorldPosition(v);
      return v;
    };

    try {
      // 1. Bone-length conservation across 5 dynamic poses (<= 1 mm)
      let simTime = 0;
      const dt = 1 / 60;
      let maxBoneErr = 0;
      for (const pose of ['walking', 'sprinting', 'crouching', 'sliding', 'skill_roll'] as const) {
        for (let i = 0; i < 40; i++) {
          simTime += dt;
          model.update(
            pose,
            {
              ...baseParams,
              walkPhase: i * 0.18,
              crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
            },
            dt,
            simTime
          );
        }
        model.group.updateMatrixWorld(true);
        maxBoneErr = Math.max(
          maxBoneErr,
          Math.abs(getPos('pilot3d_thigh_l').distanceTo(getPos('pilot3d_knee_l')) - PILOT_RIG_METRICS.thighLen),
          Math.abs(getPos('pilot3d_knee_l').distanceTo(getPos('pilot3d_boot_l')) - PILOT_RIG_METRICS.shinLen),
          Math.abs(getPos('pilot3d_thigh_r').distanceTo(getPos('pilot3d_knee_r')) - PILOT_RIG_METRICS.thighLen),
          Math.abs(getPos('pilot3d_knee_r').distanceTo(getPos('pilot3d_boot_r')) - PILOT_RIG_METRICS.shinLen),
          Math.abs(getPos('pilot3d_arm_upper_l').distanceTo(getPos('pilot3d_elbow_l')) - PILOT_RIG_METRICS.upperArmLen),
          Math.abs(getPos('pilot3d_elbow_l').distanceTo(getPos('pilot3d_hand_l')) - PILOT_RIG_METRICS.foreArmLen),
          Math.abs(getPos('pilot3d_arm_upper_r').distanceTo(getPos('pilot3d_elbow_r')) - PILOT_RIG_METRICS.upperArmLen),
          Math.abs(getPos('pilot3d_elbow_r').distanceTo(getPos('pilot3d_hand_r')) - PILOT_RIG_METRICS.foreArmLen)
        );
      }
      expect(maxBoneErr).toBeLessThanOrEqual(0.001);

      // 2. Hand contact-pin release clears stale grab (< 0.01 m on re-grab)
      model.setLocomotionContext({ handTargetL: { x: -0.3, y: 1.4, z: -0.25 }, handLockL: 1 });
      for (let i = 0; i < 10; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
      model.setLocomotionContext({ handTargetL: null, handLockL: 0 });
      for (let i = 0; i < 5; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
      const regrab = { x: -0.28, y: 1.25, z: -0.38 };
      model.setLocomotionContext({ handTargetL: regrab, handLockL: 1 });
      for (let i = 0; i < 10; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
      model.group.updateMatrixWorld(true);
      const handL = getPos('pilot3d_hand_l');
      expect(handL.distanceTo(new THREE.Vector3(regrab.x, regrab.y, regrab.z))).toBeLessThan(0.01);

      // 3. Un-aliased O2 hose corrugation across interior rings
      model.setLocomotionContext(null);
      model.setFirstPersonMode(false);
      model.update('standing_idle', baseParams, dt, (simTime += dt));
      const hose = model.group.getObjectByName('pilot3d_o2_hose') as THREE.Mesh;
      expect(hose).toBeTruthy();
      expect(hose.visible).toBe(true);
      const posAttr = hose.geometry.getAttribute('position') as THREE.BufferAttribute;
      const radial = 8;
      const ringCount = posAttr.count / radial;
      expect(ringCount).toBeGreaterThanOrEqual(49);
      let minRadius = Infinity;
      let maxRadius = -Infinity;
      for (let r = 4; r < ringCount - 4; r++) {
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (let j = 0; j < radial; j++) {
          const idx = r * radial + j;
          cx += posAttr.getX(idx);
          cy += posAttr.getY(idx);
          cz += posAttr.getZ(idx);
        }
        cx /= radial;
        cy /= radial;
        cz /= radial;
        let avg = 0;
        for (let j = 0; j < radial; j++) {
          const idx = r * radial + j;
          avg += Math.hypot(posAttr.getX(idx) - cx, posAttr.getY(idx) - cy, posAttr.getZ(idx) - cz);
        }
        avg /= radial;
        if (avg < minRadius) minRadius = avg;
        if (avg > maxRadius) maxRadius = avg;
      }
      expect(minRadius).toBeLessThan(0.0122);
      expect(maxRadius).toBeGreaterThan(0.0168);

      // 4. Hidden 1P hoseMesh & secondary chains while headShadowProxy stays live
      model.setFirstPersonMode(true);
      const sec = model.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
      const headShadowProxy = model.group.getObjectByName('pilot3d_head_shadow_proxy') as THREE.Mesh;
      expect(hose.visible).toBe(false);
      expect(sec.visible).toBe(false);
      expect(headShadowProxy.visible).toBe(true);
      expect(headShadowProxy.castShadow).toBe(true);

      // 5. Real 3D visible-mesh clearance > 0.17 m at nearPlane = 0.13 across all 4 poses at 0° and -82°
      //    using the shared zero-GC Pilot3DModel.getFirstPersonEyeWorldPos(out, pitchRad) helper.
      const spine = model.group.getObjectByName('pilot3d_spine')!;
      const headWorld = new THREE.Vector3();
      const spineQuat = new THREE.Quaternion();
      const eyePos = new THREE.Vector3();
      const vTmp = new THREE.Vector3();
      const eyeOff = new THREE.Vector3();
      for (const pose of ['standing_idle', 'crouching', 'sliding', 'skill_roll'] as const) {
        for (let i = 0; i < 60; i++) {
          simTime += dt;
          model.update(
            pose,
            {
              ...baseParams,
              crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
            },
            dt,
            simTime
          );
        }
        model.group.updateMatrixWorld(true);
        model.headPivot.getWorldPosition(headWorld);
        spine.getWorldQuaternion(spineQuat);

        for (const pitchDeg of [0, -25, -45, -82]) {
          const pitchRad = (pitchDeg * Math.PI) / 180;
          model.setLocomotionContext({ eyePitchRad: pitchRad });
          model.update(
            pose,
            {
              ...baseParams,
              crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
            },
            dt,
            (simTime += dt)
          );
          model.group.updateMatrixWorld(true);
          model.headPivot.getWorldPosition(headWorld);
          model.headPivot.getWorldQuaternion(spineQuat);
          const down = pitchRad < 0 ? Math.sin(-pitchRad) : 0;
          const slideExtraFwd = pose === 'sliding' ? 0.12 : 0;
          const ret = model.getFirstPersonEyeWorldPos(eyePos, pitchRad);
          expect(ret).toBe(eyePos); // zero-GC: mutates and returns `out`
          eyeOff
            .set(
              DEFAULT_EYE_LOCAL_OFFSET.x,
              DEFAULT_EYE_LOCAL_OFFSET.y - down * 0.014,
              DEFAULT_EYE_LOCAL_OFFSET.z -
                slideExtraFwd -
                down * DEFAULT_EYE_PITCH_FORWARD_SHIFT_M -
                computeEyeSteepDownExtraShiftM(pitchRad)
            )
            .applyQuaternion(spineQuat);
          const expectedEye = headWorld.clone().add(eyeOff);
          expect(eyePos.distanceTo(expectedEye)).toBeLessThan(1e-5);

          const sinP = Math.sin(pitchRad);
          const cosP = Math.cos(pitchRad);
          const tanV = Math.tan((100 * 0.5 * Math.PI) / 180);
          const tanH = tanV * (16 / 9);
          let minZInFov = Infinity;
          let straddleTris = 0;
          const v1 = new THREE.Vector3();
          const v2 = new THREE.Vector3();
          const toCam = (p: THREE.Vector3) => {
            const dx = p.x - eyePos.x;
            const dy = p.y - eyePos.y;
            const dz = p.z - eyePos.z;
            return { x: dx, y: dy * cosP + dz * sinP, z: dy * sinP - dz * cosP };
          };
          model.group.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh) || obj.name === 'pilot3d_head_shadow_proxy' || obj.name === 'tool_vfx') return;
            let p: THREE.Object3D | null = obj;
            while (p) {
              if (!p.visible) return;
              p = p.parent;
            }
            const pa = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
            const readV = (idx: number, dst: THREE.Vector3) => {
              if (obj instanceof THREE.SkinnedMesh) {
                obj.getVertexPosition(idx, dst).applyMatrix4(obj.matrixWorld);
              } else {
                dst.fromBufferAttribute(pa, idx).applyMatrix4(obj.matrixWorld);
              }
            };
            for (let k = 0; k < pa.count; k++) {
              readV(k, vTmp);
              const c = toCam(vTmp);
              if (c.z > 0 && Math.abs(c.x) <= c.z * tanH && Math.abs(c.y) <= c.z * tanV && c.z < minZInFov) {
                minZInFov = c.z;
              }
            }
            const ix = obj.geometry.index;
            const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
            for (let t = 0; t < triCount; t++) {
              readV(ix ? ix.getX(t * 3) : t * 3, vTmp);
              readV(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, v1);
              readV(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, v2);
              const c0 = toCam(vTmp);
              const c1 = toCam(v1);
              const c2 = toCam(v2);
              if (Math.min(c0.z, c1.z, c2.z) < 0.13 && Math.max(c0.z, c1.z, c2.z) > 0.13) {
                for (const [a, b] of [[c0, c1], [c1, c2], [c2, c0]] as const) {
                  if ((a.z < 0.13 && b.z >= 0.13) || (b.z < 0.13 && a.z >= 0.13)) {
                    const f = (0.13 - a.z) / (b.z - a.z);
                    if (Math.abs(a.x + (b.x - a.x) * f) <= 0.13 * tanH && Math.abs(a.y + (b.y - a.y) * f) <= 0.13 * tanV) {
                      straddleTris++;
                      break;
                    }
                  }
                }
              }
            }
          });
          expect(minZInFov, `1P frustum Z clearance for ${pose} at ${pitchDeg}°`).toBeGreaterThan(0.17);
          expect(straddleTris, `1P near-plane straddling tris for ${pose} at ${pitchDeg}°`).toBe(0);
        }
      }

      // 6. Independent index finger pivots curl separately on scanner/trigger poses with drawables <= 36
      expect(model.getDrawableStats().totalDrawables).toBeLessThanOrEqual(36);
      model.setLocomotionContext({ activeTool: 'scanner', scanPulse: 0.25 });
      for (let i = 0; i < 30; i++) model.update('scanning', baseParams, dt, (simTime += dt));
      const indexR = model.group.getObjectByName('pilot3d_index_r')!;
      const fingersR = model.group.getObjectByName('pilot3d_fingers_r')!;
      const indexL = model.group.getObjectByName('pilot3d_index_l')!;
      const fingersL = model.group.getObjectByName('pilot3d_fingers_l')!;
      expect(indexR).toBeTruthy();
      expect(indexL).toBeTruthy();
      expect(Math.abs(indexR.rotation.x - fingersR.rotation.x)).toBeGreaterThan(0.1);
      expect(Math.abs(indexL.rotation.x - fingersL.rotation.x)).toBeGreaterThan(0.05);

      const labClearance = evaluateFirstPersonEyeClearance(
        DEFAULT_NEAR_PLANE_M,
        DEFAULT_EYE_CLEARANCE_MARGIN_M,
        -82,
        82,
        2,
        DEFAULT_EYE_LOCAL_OFFSET,
        DEFAULT_EYE_PITCH_FORWARD_SHIFT_M,
        { hoseMeshVisible: hose.visible }
      );
      expect(labClearance.passed).toBe(true);
      expect(labClearance.minClearanceM).toBeGreaterThan(0.17);
    } finally {
      model.dispose();
    }
  });

  it('guards every onBeforeCompile hook on createPilot3DModel() against defined(NUM_*_LIGHTS) and unbalanced #if/#endif', () => {
    // Sanity check detector rejects both failure modes
    expect(auditGlslMacroBalance('#if defined(NUM_DIR_LIGHTS) && NUM_DIR_LIGHTS > 0\n#endif').valid).toBe(false);
    expect(auditGlslMacroBalance('#if defined(NUM_HEMI_LIGHTS)\n#endif').valid).toBe(false);
    expect(auditGlslMacroBalance('#if NUM_DIR_LIGHTS > 0\nvec3 a;').valid).toBe(false);
    expect(auditGlslMacroBalance('#endif\n#if NUM_DIR_LIGHTS > 0\n#endif').valid).toBe(false);
    expect(auditGlslMacroBalance('#if NUM_DIR_LIGHTS > 0\n#else\n#endif').valid).toBe(true);

    const model = createPilot3DModel();
    try {
      const seenMats = new Set<THREE.Material>();
      let inspectedHooks = 0;
      let fresnelInjected = 0;
      model.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat || seenMats.has(mat)) continue;
          seenMats.add(mat);
          if (mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
            inspectedHooks++;
            const srcCheck = auditGlslMacroBalance(mat.onBeforeCompile.toString());
            expect(srcCheck.hasDefinedNumLights, `${mat.name || mat.type} hook source has defined(NUM_*_LIGHTS)`).toBe(false);

            const mockShader = {
              uniforms: {},
              vertexShader: '#include <common>',
              fragmentShader: '#include <common>\n#include <emissivemap_fragment>',
            } as unknown as THREE.WebGLProgramParametersWithUniforms;
            mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);

            const vAudit = auditGlslMacroBalance(mockShader.vertexShader);
            const fAudit = auditGlslMacroBalance(mockShader.fragmentShader);
            expect(vAudit.valid, `${mat.name || mat.type} vertexShader GLSL macro audit`).toBe(true);
            expect(fAudit.valid, `${mat.name || mat.type} fragmentShader GLSL macro audit`).toBe(true);
            if (mockShader.fragmentShader.includes('evalSuitVisorFresnelRim')) {
              fresnelInjected++;
            }
          }
        }
      });
      expect(inspectedHooks).toBeGreaterThanOrEqual(2);
      expect(fresnelInjected).toBeGreaterThanOrEqual(2);
    } finally {
      model.dispose();
    }
  });

  it('keeps idle yaw turn uncrossed, resets pins cleanly, passes live sim->rig treadmill, and keeps -82° boot sightline clear', () => {
    const baseParams = {
      leanX: 0,
      leanZ: 0,
      crouch: 0,
      armReach: 0,
      sailSide: 1,
      windPull: 0,
      walkPhase: 0,
      breathRateHz: 0.28,
      agsmActive: false,
      boostLevel: 0,
      airborne: false,
    };
    const dt = 1 / 60;

    // 1. Idle yaw turn 0 -> PI + 0.42 (must NOT cross legs even with stale world footContactL/R)
    const yawRig = createPilot3DModel();
    try {
      yawRig.group.position.set(0, 0, 0);
      yawRig.group.rotation.y = 0;
      yawRig.setLocomotionContext({
        surfaceGravity: 9.81,
        grounded: true,
        footContactL: { x: -0.11, y: 0, z: 0 },
        footContactR: { x: 0.11, y: 0, z: 0 },
        footLockL: 1,
        footLockR: 1,
      });
      for (let i = 0; i < 10; i++) yawRig.update('standing_idle', baseParams, dt, i * dt);
      yawRig.group.rotation.y = Math.PI + 0.42;
      for (let i = 10; i < 25; i++) yawRig.update('standing_idle', baseParams, dt, i * dt);
      yawRig.group.updateMatrixWorld(true);
      const invQ = yawRig.group.quaternion.clone().invert();
      const bootLLocal = yawRig.group
        .getObjectByName('pilot3d_boot_l')!
        .getWorldPosition(new THREE.Vector3())
        .sub(yawRig.group.position)
        .applyQuaternion(invQ);
      const bootRLocal = yawRig.group
        .getObjectByName('pilot3d_boot_r')!
        .getWorldPosition(new THREE.Vector3())
        .sub(yawRig.group.position)
        .applyQuaternion(invQ);
      expect(bootLLocal.x).toBeLessThan(-0.05);
      expect(bootRLocal.x).toBeGreaterThan(0.05);

      // resetContactPinState clears stale pins cleanly for teleport/deploy
      yawRig.resetContactPinState();
      yawRig.group.position.set(25, 0, -40);
      yawRig.group.rotation.y = 0;
      yawRig.setLocomotionContext({
        surfaceGravity: 9.81,
        grounded: true,
        footContactL: { x: 24.89, y: 0, z: -40 },
        footContactR: { x: 25.11, y: 0, z: -40 },
        footLockL: 1,
        footLockR: 1,
      });
      yawRig.update('standing_idle', baseParams, dt, 1.0);
      yawRig.group.updateMatrixWorld(true);
      const postResetL = yawRig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new THREE.Vector3());
      expect(postResetL.distanceTo(new THREE.Vector3(24.89, PILOT_RIG_METRICS.ankleHeight, -40))).toBeLessThan(0.02);
    } finally {
      yawRig.dispose();
    }

    // 2. Live stepOnFootLocomotion -> Pilot3DModel treadmill (walk, jog, sprint at 120 Hz)
    const flatSurface = {
      kind: 'dock' as const,
      friction: 1.0,
      dragCoeff: 0,
      tempC: 18,
      groundHeight: 0,
      waterHeight: -5,
      normal: { x: 0, y: 1, z: 0 },
    };
    for (const mode of ['walk', 'jog', 'sprint'] as const) {
      const ofs = createEmptyOnFootState();
      ofs.grounded = true;
      const aux = createOnFootLocomotionAux();
      const rig = createPilot3DModel();
      const ctrl = createEmptyOnFootControl();
      ctrl.forward = true;
      ctrl.sprint = mode === 'sprint';
      if (mode === 'walk') ctrl.moveZ = 0.5;
      let maxSlide = 0;
      let maxSkate = 0;
      let maxGap = 0;
      let pinL: { x: number; z: number } | null = null;
      let pinR: { x: number; z: number } | null = null;
      let prevL: { x: number; z: number } | null = null;
      let prevR: { x: number; z: number } | null = null;
      const tmpW = new THREE.Vector3();
      const tmpLocal = new THREE.Vector3();
      const tmpInvQ = new THREE.Quaternion();
      const tmpHeel = new THREE.Vector3();
      const tmpBall = new THREE.Vector3();
      const tmpToe = new THREE.Vector3();
      const readSoleContact = (bootName: string) => {
        const boot = rig.group.getObjectByName(bootName)!;
        const toeName = bootName === 'pilot3d_boot_l' ? 'pilot3d_toe_l' : 'pilot3d_toe_r';
        const toe = rig.group.getObjectByName(toeName)!;
        boot.getWorldPosition(tmpW);
        tmpInvQ.copy(rig.group.quaternion).invert();
        tmpLocal.copy(tmpW).sub(rig.group.position).applyQuaternion(tmpInvQ);
        const p = boot.rotation.x;
        let shiftZ = 0;
        if (p > 1e-4) {
          shiftZ = PILOT_RIG_METRICS.ankleHeight * Math.sin(p) - PILOT_RIG_METRICS.footHeelBack * Math.cos(p) + PILOT_RIG_METRICS.footHeelBack;
        } else if (p < -1e-4) {
          const b = -p;
          shiftZ = -PILOT_RIG_METRICS.ankleHeight * Math.sin(b) + PILOT_RIG_METRICS.footBallFwd * Math.cos(b) - PILOT_RIG_METRICS.footBallFwd;
        }
        tmpLocal.z -= shiftZ;
        tmpLocal.applyQuaternion(rig.group.quaternion).add(rig.group.position);
        const heelY = tmpHeel.set(0, -PILOT_RIG_METRICS.ankleHeight, PILOT_RIG_METRICS.footHeelBack).applyMatrix4(boot.matrixWorld).y;
        const ballY = tmpBall.set(0, -PILOT_RIG_METRICS.ankleHeight, -PILOT_RIG_METRICS.footBallFwd).applyMatrix4(boot.matrixWorld).y;
        const toeY = tmpToe.set(0, 0, -(PILOT_RIG_METRICS.footToeFwd - PILOT_RIG_METRICS.footBallFwd)).applyMatrix4(toe.matrixWorld).y;
        return { x: tmpLocal.x, z: tmpLocal.z, soleMinY: Math.min(heelY, ballY, toeY) };
      };
      try {
        for (let i = 0; i < 600; i++) {
          stepOnFootLocomotion(ofs, aux, ctrl, flatSurface, 9.81, ON_FOOT_FIXED_DT);
          rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
          rig.group.rotation.y = ofs.yaw;
          const spd = Math.hypot(ofs.vel.x, ofs.vel.z);
          rig.setLocomotionContext({
            surfaceGravity: 9.81,
            grounded: ofs.grounded,
            forwardSpeedMps: spd,
            footContactL: ofs.grounded && ofs.footLockL > 0 ? ofs.footContactL : null,
            footContactR: ofs.grounded && ofs.footLockR > 0 ? ofs.footContactR : null,
            footLockL: ofs.grounded ? ofs.footLockL : 0,
            footLockR: ofs.grounded ? ofs.footLockR : 0,
            footNormalL: ofs.lastSurfaceNormal,
            footNormalR: ofs.lastSurfaceNormal,
          });
          rig.update(aux.poseKind, { ...baseParams, walkPhase: ofs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
          if (i < 300) continue;
          rig.group.updateMatrixWorld(true);
          const cL = readSoleContact('pilot3d_boot_l');
          if (ofs.footLockL > 0.5) {
            if (!pinL) pinL = { x: cL.x, z: cL.z };
            else {
              maxSlide = Math.max(maxSlide, Math.hypot(cL.x - pinL.x, cL.z - pinL.z));
              if (prevL) maxSkate = Math.max(maxSkate, Math.hypot(cL.x - prevL.x, cL.z - prevL.z) / ON_FOOT_FIXED_DT);
            }
            maxGap = Math.max(maxGap, Math.abs(cL.soleMinY));
            prevL = { x: cL.x, z: cL.z };
          } else {
            pinL = null;
            prevL = null;
          }
          const cR = readSoleContact('pilot3d_boot_r');
          if (ofs.footLockR > 0.5) {
            if (!pinR) pinR = { x: cR.x, z: cR.z };
            else {
              maxSlide = Math.max(maxSlide, Math.hypot(cR.x - pinR.x, cR.z - pinR.z));
              if (prevR) maxSkate = Math.max(maxSkate, Math.hypot(cR.x - prevR.x, cR.z - prevR.z) / ON_FOOT_FIXED_DT);
            }
            maxGap = Math.max(maxGap, Math.abs(cR.soleMinY));
            prevR = { x: cR.x, z: cR.z };
          } else {
            pinR = null;
            prevR = null;
          }
        }
      } finally {
        rig.dispose();
      }
      expect(maxSlide, `${mode} maxSlideM`).toBeLessThan(0.015);
      expect(maxSkate, `${mode} maxSkateMs`).toBeLessThan(0.35);
      expect(maxGap, `${mode} maxSoleGapM`).toBeLessThanOrEqual(0.04);
    }

    // 3. Standing -82° downward raycast boot-sightline check (chest continuously recessed via eyePitchRad, never hidden pop; shadows intact)
    const sightRig = createPilot3DModel();
    try {
      sightRig.setFirstPersonMode(true);
      sightRig.setLocomotionContext({ eyePitchRad: (-82 * Math.PI) / 180 });
      for (let i = 0; i < 60; i++) sightRig.update('standing_idle', baseParams, dt, i * dt);
      const eyePos = new THREE.Vector3();
      sightRig.getFirstPersonEyeWorldPos(eyePos, (-82 * Math.PI) / 180);
      sightRig.group.updateMatrixWorld(true);
      expect(sightRig.getDrawableStats().shadowCasters).toBe(8);
      expect(sightRig.getDrawableStats().visibleShadowCasters).toBe(7);
      expect(sightRig.group.getObjectByName('pilot3d_chest_armor')!.visible).toBe(true);

      const visMeshes: THREE.Object3D[] = [];
      sightRig.group.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || obj.name === 'pilot3d_head_shadow_proxy') return;
        let p: THREE.Object3D | null = obj;
        while (p) {
          if (!p.visible) return;
          p = p.parent;
        }
        visMeshes.push(obj);
      });
      const rc = new THREE.Raycaster();
      const firstHitName = (target: THREE.Vector3): string => {
        rc.set(eyePos, target.clone().sub(eyePos).normalize());
        const hits = rc.intersectObjects(visMeshes, false);
        if (hits.length === 0) return 'NONE';
        let cur: THREE.Object3D | null = hits[0].object;
        while (cur && !cur.name.startsWith('pilot3d_')) cur = cur.parent;
        if (cur?.name === 'pilot3d_boot_mesh_l') return 'pilot3d_boot_l';
        if (cur?.name === 'pilot3d_boot_mesh_r') return 'pilot3d_boot_r';
        return cur?.name || 'unnamed';
      };
      const bootLTarget = sightRig.group
        .getObjectByName('pilot3d_boot_l')!
        .getWorldPosition(new THREE.Vector3())
        .add(new THREE.Vector3(0, -0.05, -0.14));
      const bootRTarget = sightRig.group
        .getObjectByName('pilot3d_boot_r')!
        .getWorldPosition(new THREE.Vector3())
        .add(new THREE.Vector3(0, -0.05, -0.14));
      expect(firstHitName(bootLTarget)).toBe('pilot3d_boot_l');
      expect(firstHitName(bootRTarget)).toBe('pilot3d_boot_r');

      // Restoring level pitch keeps chest armor visible and returns position.z -> 0
      sightRig.setLocomotionContext({ eyePitchRad: 0 });
      sightRig.update('standing_idle', baseParams, dt, 1.0);
      expect(sightRig.group.getObjectByName('pilot3d_chest_armor')!.visible).toBe(true);
      expect(sightRig.group.getObjectByName('pilot3d_chest_armor')!.position.z).toBeCloseTo(0, 5);

      // 4. 1P headPivot suppresses comBobY (3P stays fixed at 0.478, 1P counter-shifts)
      let min1P = Infinity;
      let max1P = -Infinity;
      for (let i = 0; i < 90; i++) {
        sightRig.update('sprinting', { ...baseParams, walkPhase: i * 0.14 }, dt, i * dt);
        if (i < 30) continue;
        min1P = Math.min(min1P, sightRig.headPivot.position.y);
        max1P = Math.max(max1P, sightRig.headPivot.position.y);
      }
      expect(max1P - min1P).toBeGreaterThan(0.01);

      // 5. All 4 tools wire ikAimTarget/ikAimWeight and independent index curl
      for (const tool of ['scanner', 'rangefinder', 'grapple', 'repair'] as const) {
        sightRig.setLocomotionContext({
          activeTool: tool,
          scanPulse: 0.4,
          grappleLatched: tool === 'grapple',
          repairProgress: tool === 'repair' ? 0.5 : 0,
          ikAimTarget: { x: 0.25, y: 1.45, z: -2.5 },
          ikAimWeight: 0.9,
        });
        for (let i = 0; i < 15; i++) sightRig.update('standing_idle', baseParams, dt, 2 + i * dt);
        const handR = sightRig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new THREE.Vector3());
        expect(handR.z, `${tool} aims forward`).toBeLessThan(-0.2);
        const idxR = sightRig.group.getObjectByName('pilot3d_index_r')!;
        const finR = sightRig.group.getObjectByName('pilot3d_fingers_r')!;
        expect(Math.abs(idxR.rotation.x - finR.rotation.x), `${tool} index curl`).toBeGreaterThan(0.1);
      }
    } finally {
      sightRig.dispose();
    }

    // 6. Slope ankle alignment across yaws {0, +90°, 180°, -90°}
    const slopeRad = (20 * Math.PI) / 180;
    const slopeWorldN = { x: 0, y: Math.cos(slopeRad), z: Math.sin(slopeRad) };
    const slopeVec = new THREE.Vector3(slopeWorldN.x, slopeWorldN.y, slopeWorldN.z);
    for (const yaw of [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5]) {
      const sRig = createPilot3DModel();
      try {
        sRig.group.position.set(0, 0, 0);
        sRig.group.rotation.y = yaw;
        sRig.setLocomotionContext({
          surfaceGravity: 9.81,
          grounded: true,
          slopeDeg: 20,
          footContactL: { x: -0.11, y: 0, z: 0 },
          footContactR: { x: 0.11, y: 0, z: 0 },
          footLockL: 1,
          footLockR: 1,
          footNormalL: slopeWorldN,
          footNormalR: slopeWorldN,
        });
        for (let i = 0; i < 30; i++) sRig.update('standing_idle', baseParams, dt, i * dt);
        const bootUp = new THREE.Vector3(0, 1, 0).applyQuaternion(
          sRig.group.getObjectByName('pilot3d_boot_l')!.getWorldQuaternion(new THREE.Quaternion())
        );
        const errDeg = (Math.acos(Math.max(-1, Math.min(1, bootUp.dot(slopeVec)))) * 180) / Math.PI;
        expect(errDeg, `slope yaw ${yaw}`).toBeLessThanOrEqual(3.0);
      } finally {
        sRig.dispose();
      }
    }

    // 7. Scarf anchor sits flush on right shoulder/pack collar clasp outside pack AABB by <= 0.010m
    expect(isPointInsideAABB(DEFAULT_PILOT_ANCHORS.scarfTether, DEFAULT_PILOT_BACKPACK_AABB, 0)).toBe(false);
    expect(DEFAULT_PILOT_ANCHORS.scarfTether.x - DEFAULT_PILOT_BACKPACK_AABB.max.x).toBeGreaterThan(0);
    expect(DEFAULT_PILOT_ANCHORS.scarfTether.x - DEFAULT_PILOT_BACKPACK_AABB.max.x).toBeLessThanOrEqual(0.010);

    // 8. runLocomotionLabReport counts realRigChecks failures in score/failedChecks
    const failingRealRig: RealRigChecksSummary = {
      passed: false,
      totalDrawables: 36,
      maxBoneLengthErrorM: 0,
      handRegrabErrorM: 0,
      hoseHiddenIn1P: true,
      secondaryHiddenIn1P: true,
      headShadowProxyCastShadow: true,
      minEyeClearanceM: 0.2,
      shaderMacrosValid: true,
      independentIndexPivots: true,
      liveTreadmillPassed: false,
      liveWalkMaxSlideM: 0.3,
      liveWalkMaxSkateMs: 3.0,
      liveWalkMaxSoleGapM: 0.25,
      liveJogMaxSlideM: 0,
      liveJogMaxSkateMs: 0,
      liveJogMaxSoleGapM: 0,
      liveSprintMaxSlideM: 0,
      liveSprintMaxSkateMs: 0,
      liveSprintMaxSoleGapM: 0,
      idleYawTurnPassed: true,
      idleYawBootLLocalX: -0.138,
      idleYawBootRLocalX: 0.138,
      bootSightlinePassed: false,
      bootSightlineHits: {
        bootL: 'pilot3d_spine',
        bootR: 'pilot3d_chest_armor',
        bootLBlockedByTorso: true,
        bootRBlockedByTorso: true,
      },
      slopeYawAlignedPassed: true,
      slopeYawMaxErrDeg: 2.35,
    };
    const scored = runLocomotionLabReport({ regimes: ['walk'], realRigChecks: failingRealRig });
    expect(scored.passed).toBe(false);
    expect(scored.summary.failedChecks).toBe(2);
    expect(scored.score).toBeLessThan(100);
    expect(scored.failures.map((f) => f.check)).toEqual(['liveTreadmill', 'bootSightline']);
  });

  it('passes R5 backpack collider, scanner pulse forwarding, 1P slide/scan/vault visibility, 2-segment spine, and MTP toe hinges', () => {
    const dt = 1 / 60;
    const baseParams = {
      leanX: 0,
      leanZ: 0,
      crouch: 0,
      armReach: 0,
      sailSide: 1,
      windPull: 0,
      walkPhase: 0,
      breathRateHz: 0.28,
      agsmActive: false,
      boostLevel: 0,
      airborne: false,
    };

    // 1. Backpack AABB collider 0 violations across -Z tailwind, ±X crosswind, and braking
    const secState = createPilotSecondaryState(DEFAULT_PILOT_ANCHORS);
    const node = { x: 0, y: 0, z: 0 };
    let violations = 0;
    let maxSegErr = 0;
    for (let i = 0; i < 300; i++) {
      const wind =
        i < 100 ? { x: 0, y: 0, z: -35 } : i < 200 ? { x: 35, y: 0, z: -12 } : { x: -35, y: 0, z: -12 };
      const accel = i >= 220 ? { x: 0, y: 0, z: 32 } : { x: 0, y: 0, z: 0 };
      stepPilotSecondaryPhysics(
        secState,
        {
          anchors: DEFAULT_PILOT_ANCHORS,
          wind,
          velocity: i >= 220 ? { x: 0, y: 0, z: -12 } : { x: 0, y: 0, z: 0 },
          acceleration: accel,
          surfaceGravity: 9.81,
          bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
          backpackBox: DEFAULT_PILOT_BACKPACK_AABB,
        },
        dt
      );
      for (let k = 1; k < secState.scarfTether.nodeCount; k++) {
        readChainNode(secState.scarfTether, k, node);
        if (isPointInsideAABB(node, DEFAULT_PILOT_BACKPACK_AABB, 0)) violations++;
      }
      for (let k = 0; k < secState.scarfTether.nodeCount - 1; k++) {
        const a = k * 3;
        const b = a + 3;
        const d = Math.hypot(
          secState.scarfTether.positions[b] - secState.scarfTether.positions[a],
          secState.scarfTether.positions[b + 1] - secState.scarfTether.positions[a + 1],
          secState.scarfTether.positions[b + 2] - secState.scarfTether.positions[a + 2]
        );
        maxSegErr = Math.max(maxSegErr, Math.abs(d - secState.scarfTether.segmentLength));
      }
    }
    expect(violations).toBe(0);
    expect(maxSegErr).toBeLessThanOrEqual(0.012);

    const rig = createPilot3DModel();
    try {
      // 2. Drawable & shadow budget strictly preserved with 2-segment spine + dual MTP toe hinges
      const stats = rig.getDrawableStats();
      expect(stats.totalDrawables).toBeLessThanOrEqual(36);
      expect(stats.shadowCasters).toBe(8);
      expect(stats.visibleShadowCasters).toBe(7);

      // 3. Monotonic scannerPulseRadiusM forwarding -> tool_vfx outward expansion & -Z travel
      const vfx = rig.group.getObjectByName('tool_vfx')!;
      let prevScaleX = -Infinity;
      let prevPosZ = Infinity;
      for (let k = 0; k < 6; k++) {
        rig.setLocomotionContext({
          activeTool: 'scanner',
          scanPulse: 1.0 - k * 0.15,
          scannerPulseRadiusM: 4 + k * 8,
        });
        rig.update('scanning', baseParams, dt, k * dt);
        expect(vfx.visible).toBe(true);
        expect(vfx.scale.x).toBeGreaterThan(prevScaleX);
        expect(vfx.position.z).toBeLessThan(prevPosZ);
        prevScaleX = vfx.scale.x;
        prevPosZ = vfx.position.z;
      }

      // 4. 1P slide eye [0.72, 0.82]m + lead boot z in [-0.88, -0.78]m, vault hands forward in FOV
      rig.setFirstPersonMode(true);
      rig.setLocomotionContext(null);
      const eye = new THREE.Vector3();
      for (let i = 0; i < 60; i++) rig.update('sliding', { ...baseParams, crouch: 0.8 }, dt, i * dt);
      rig.group.updateMatrixWorld(true);
      rig.getFirstPersonEyeWorldPos(eye, 0);
      expect(eye.y).toBeGreaterThanOrEqual(0.72);
      expect(eye.y).toBeLessThanOrEqual(0.82);
      const slideBootL = rig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new THREE.Vector3());
      expect(slideBootL.z).toBeGreaterThanOrEqual(-0.88);
      expect(slideBootL.z).toBeLessThanOrEqual(-0.78);

      for (const u of [0.05, 0.25, 0.45, 0.65]) {
        for (let i = 0; i < 60; i++) {
          rig.update('vaulting', { ...baseParams, airborne: true, walkPhase: u * Math.PI * 2 }, dt, 1 + i * dt);
        }
        rig.group.updateMatrixWorld(true);
        rig.getFirstPersonEyeWorldPos(eye, 0);
        const hL = rig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(new THREE.Vector3()).sub(eye);
        const hRObj = rig.group.getObjectByName('pilot3d_hand_r')!;
        expect(hL.z).toBeLessThan(-0.18);
        expect(hRObj.position.y).toBeLessThan(0.478 - 0.12);
      }

      // 5. Pure getFirstPersonEyeWorldPos + continuous chest recess over -8° -> -82°
      const chest = rig.group.getObjectByName('pilot3d_chest_armor')!;
      rig.setLocomotionContext({ eyePitchRad: 0 });
      rig.update('standing_idle', baseParams, dt, 2.0);
      const zBefore = chest.position.z;
      rig.getFirstPersonEyeWorldPos(eye, (-82 * Math.PI) / 180);
      expect(chest.visible).toBe(true);
      expect(chest.position.z).toBe(zBefore);
      let prevChestZ = -Infinity;
      for (const deg of [-8, -12, -16, -20, -25, -35, -45, -50, -82]) {
        rig.setLocomotionContext({ eyePitchRad: (deg * Math.PI) / 180 });
        rig.update('standing_idle', baseParams, dt, 2.1);
        expect(chest.visible).toBe(true);
        expect(chest.position.z).toBeGreaterThanOrEqual(prevChestZ - 1e-5);
        prevChestZ = chest.position.z;
      }
      expect(chest.position.z).toBeGreaterThan(0.1);

      // 6. True 2-segment spine differential yaw + articulated MTP toePivot (> 0.25 rad at toe-off)
      rig.setFirstPersonMode(false);
      rig.setLocomotionContext(null);
      const lumbar = rig.group.getObjectByName('pilot3d_lumbar')!;
      const thoracic = rig.group.getObjectByName('pilot3d_thoracic')!;
      const toeL = rig.group.getObjectByName('pilot3d_toe_l')!;
      let maxLumbarYaw = 0;
      let maxThoracicYaw = 0;
      let maxToeExt = 0;
      for (let i = 0; i < 120; i++) {
        rig.update('sprinting', { ...baseParams, walkPhase: i * 0.12 }, dt, 3 + i * dt);
        if (i < 30) continue;
        maxLumbarYaw = Math.max(maxLumbarYaw, Math.abs(lumbar.rotation.y));
        maxThoracicYaw = Math.max(maxThoracicYaw, Math.abs(thoracic.rotation.y));
        maxToeExt = Math.max(maxToeExt, toeL.rotation.x);
      }
      expect(maxLumbarYaw).toBeGreaterThan(0.01);
      expect(maxThoracicYaw).toBeGreaterThan(maxLumbarYaw * 2);
      expect(maxToeExt).toBeGreaterThan(0.25);
    } finally {
      rig.dispose();
    }
  });

  it('passes R7 vine chord IK, 100ms sprint->slide entry, rendered scarf vertices, toe rate limit, transitions, and scorecard gates', () => {
    const dt = 1 / 60;
    const DEG = Math.PI / 180;
    const baseParams = {
      leanX: 0,
      leanZ: 0,
      crouch: 0,
      armReach: 0.15,
      sailSide: 1,
      windPull: 0,
      walkPhase: 0,
      breathRateHz: 0.3,
      agsmActive: false,
      boostLevel: 0,
      airborne: false,
    };

    const rig = createPilot3DModel();
    try {
      // 1. vine_swing 1P & 3P driven by REAL stepParkour outputs across theta ∈ [-0.85, +0.85]
      const vsCourse = buildVelvetShearCourse();
      const vinePiece = vsCourse.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
      const pState = createParkourState();
      const pOut = createParkourOutput();
      const pInp = {
        moveForward: 1,
        moveRight: 0,
        yawRad: 0,
        upHeld: true,
        upPressed: false,
        downHeld: false,
        downPressed: false,
        quickTurnPressed: false,
      };
      expect(DEFAULT_NEAR_PLANE_M).toBe(ON_FOOT_NEAR_PLANE_M);
      expect(DEFAULT_EYE_LOCAL_OFFSET.z).toBe(FP_EYE_OFFSET_Z);
      const VINE_R = VINE_ROPE_RADIUS_M;
      const tanHalfV = Math.tan(ON_FOOT_BASE_FOV_DEG * 0.5 * DEG);
      const onFootTanHalfV = tanHalfV;
      const onFootTanHalfH = onFootTanHalfV * (16 / 9);
      const distPointToSeg = (
        p: { x: number; y: number; z: number },
        a: { x: number; y: number; z: number },
        b: { x: number; y: number; z: number }
      ) => {
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const abz = b.z - a.z;
        const lenSq = abx * abx + aby * aby + abz * abz;
        const t = lenSq > 1e-12
          ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq))
          : 0;
        return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
      };
      for (const fp of [true, false]) {
        rig.setFirstPersonMode(fp);
        for (const theta of [-0.85, -0.45, 0, 0.45, 0.50, 0.85]) {
          pState.mode = 'vine_swing';
          pState.activePieceId = vinePiece.id;
          pState.activePieceKind = 'vine_anchor';
          pState.vineAnchorX = vinePiece.x;
          pState.vineAnchorY = vinePiece.obb.cy - vinePiece.obb.hy + 0.04;
          pState.vineAnchorZ = vinePiece.z;
          pState.vineDirX = 0;
          pState.vineDirZ = -1;
          pState.vineLength = vinePiece.ropeLength || 7.2;
          pState.vineTheta = theta;
          pState.vineOmega = 0;
          pState.yawRad = 0;
          pState.stateTimer = 0.2;
          pState.lastUpHeld = true;
          stepParkour(pState, pOut, pInp, vsCourse.pieces, () => 0, () => -500, 9.81, dt);
          const L = pState.vineLength;
          const effTheta = pState.vineTheta;
          const anchor = { x: pState.vineAnchorX, y: pState.vineAnchorY, z: pState.vineAnchorZ };
          const ropeEnd = {
            x: anchor.x + pState.vineDirX * L * Math.sin(effTheta),
            y: anchor.y - L * Math.cos(effTheta),
            z: anchor.z + pState.vineDirZ * L * Math.sin(effTheta),
          };
          const ux = anchor.x - ropeEnd.x, uy = anchor.y - ropeEnd.y, uz = anchor.z - ropeEnd.z;
          const uLen = Math.hypot(ux, uy, uz) || 1;
          const unx = ux / uLen, uny = uy / uLen, unz = uz / uLen;
          const ropeGripLow = {
            x: ropeEnd.x - unx * 0.06,
            y: ropeEnd.y - uny * 0.06,
            z: ropeEnd.z - unz * 0.06,
          };
          const tL = { x: pOut.handTargetLX, y: pOut.handTargetLY, z: pOut.handTargetLZ };
          const tR = { x: pOut.handTargetRX, y: pOut.handTargetRY, z: pOut.handTargetRZ };
          rig.resetContactPinState();
          rig.group.position.set(pState.x, pState.y, pState.z);
          rig.group.rotation.y = pState.yawRad;
          for (let i = 0; i < 45; i++) {
            rig.setLocomotionContext({ eyePitchRad: 0, handTargetL: tL, handTargetR: tR, handLockL: 1, handLockR: 1 });
            rig.update('vine_swing', { ...baseParams, walkPhase: theta * 1.2, airborne: true }, dt, i * dt);
          }
          rig.group.updateMatrixWorld(true);
          const hL = rig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(new THREE.Vector3());
          const hR = rig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new THREE.Vector3());
          expect(hL.distanceTo(new THREE.Vector3(tL.x, tL.y, tL.z))).toBeLessThanOrEqual(0.025);
          expect(hR.distanceTo(new THREE.Vector3(tR.x, tR.y, tR.z))).toBeLessThanOrEqual(0.025);
          const shL = rig.group.getObjectByName('pilot3d_arm_upper_l')!.getWorldPosition(new THREE.Vector3());
          const elL = rig.group.getObjectByName('pilot3d_elbow_l')!.getWorldPosition(new THREE.Vector3());
          const shR = rig.group.getObjectByName('pilot3d_arm_upper_r')!.getWorldPosition(new THREE.Vector3());
          const elR = rig.group.getObjectByName('pilot3d_elbow_r')!.getWorldPosition(new THREE.Vector3());
          const elbDeg = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) =>
            (Math.acos(Math.max(-1, Math.min(1, b.clone().sub(a).normalize().dot(c.clone().sub(b).normalize())))) * 180) / Math.PI;
          expect(elbDeg(shL, elL, hL)).toBeGreaterThanOrEqual(22);
          expect(elbDeg(shR, elR, hR)).toBeGreaterThanOrEqual(22);
          const hLq = rig.group.getObjectByName('pilot3d_hand_l')!.getWorldQuaternion(new THREE.Quaternion());
          const hRq = rig.group.getObjectByName('pilot3d_hand_r')!.getWorldQuaternion(new THREE.Quaternion());
          const palmL = new THREE.Vector3(0, -0.044, -0.015).applyQuaternion(hLq).add(hL);
          const palmR = new THREE.Vector3(0, -0.044, -0.015).applyQuaternion(hRq).add(hR);
          expect(Math.max(0, distPointToSeg(palmL, ropeGripLow, anchor) - VINE_R)).toBeLessThanOrEqual(0.025);
          expect(Math.max(0, distPointToSeg(palmR, ropeGripLow, anchor) - VINE_R)).toBeLessThanOrEqual(0.025);
          const zRopeAtL = ropeEnd.z + unz * ((hL.y - ropeEnd.y) / Math.max(1e-4, uny));
          const zRopeAtR = ropeEnd.z + unz * ((hR.y - ropeEnd.y) / Math.max(1e-4, uny));
          expect(hL.z).toBeGreaterThan(zRopeAtL);
          expect(hR.z).toBeGreaterThan(zRopeAtR);
          if (fp) {
            const eye = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0);
            expect(Math.max(0, distPointToSeg(eye, ropeEnd, anchor) - VINE_R)).toBeGreaterThanOrEqual(0.32);
            const yNdcL = (hL.y - eye.y) / (Math.max(1e-4, -(hL.z - eye.z)) * tanHalfV);
            const yNdcR = (hR.y - eye.y) / (Math.max(1e-4, -(hR.z - eye.z)) * tanHalfV);
            expect(yNdcL).toBeGreaterThanOrEqual(-0.55);
            expect(yNdcL).toBeLessThanOrEqual(0.25);
            expect(yNdcR).toBeGreaterThanOrEqual(-0.55);
            expect(yNdcR).toBeLessThanOrEqual(0.25);
            let maxWidthPct = 0;
            for (let sLen = 0; sLen <= L; sLen += 0.05) {
              const px = ropeEnd.x + unx * sLen;
              const py = ropeEnd.y + uny * sLen;
              const pz = ropeEnd.z + unz * sLen;
              const cz = -(pz - eye.z);
              if (cz > 0.13 && Math.abs(py - eye.y) <= cz * onFootTanHalfV && Math.abs(px - eye.x) <= cz * onFootTanHalfH) {
                maxWidthPct = Math.max(maxWidthPct, (VINE_R / (cz * onFootTanHalfH)) * 100);
              }
            }
            expect(maxWidthPct).toBeLessThanOrEqual(theta <= 0.50 ? 4.5 : 5.5);
          }
        }
      }
      rig.group.position.set(0, 0, 0);
      rig.group.rotation.y = 0;

      // 2. 100ms post-entry sprint -> slide framing (eyeY ∈ [0.72, 0.82]m and bootL yNdc ∈ [-0.72, -0.20])
      const flatSurf = {
        kind: 'dock' as const,
        friction: 1.0,
        dragCoeff: 0,
        tempC: 18,
        groundHeight: 0,
        waterHeight: -5,
        normal: { x: 0, y: 1, z: 0 },
      };
      const ofs = createEmptyOnFootState();
      ofs.grounded = true;
      const aux = createOnFootLocomotionAux();
      const ctrl = createEmptyOnFootControl();
      ctrl.forward = true;
      ctrl.sprint = true;
      rig.setFirstPersonMode(true);
      rig.resetContactPinState();
      for (let i = 0; i < 120; i++) {
        stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
        rig.setLocomotionContext({ eyePitchRad: 0, surfaceGravity: 9.81, grounded: ofs.grounded, forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z) });
        if (i % 2 === 0) rig.update(aux.poseKind, { ...baseParams, walkPhase: ofs.walkPhase }, dt, (i / 2) * dt);
      }
      ctrl.crouchOrSlide = true;
      ctrl.sprint = false;
      for (let k = 1; k <= 6; k++) {
        stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
        stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
        rig.setLocomotionContext({ eyePitchRad: 0, surfaceGravity: 9.81, grounded: ofs.grounded, forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z) });
        rig.update(aux.poseKind, { ...baseParams, crouch: 0.8, walkPhase: ofs.walkPhase }, dt, 1 + k * dt);
      }
      expect(aux.poseKind).toBe('sliding');
      rig.group.updateMatrixWorld(true);
      const eye100 = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0);
      const bootL100 = rig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new THREE.Vector3());
      const yNdc100 = (bootL100.y - eye100.y) / (-(bootL100.z - eye100.z) * tanHalfV);
      expect(eye100.y).toBeGreaterThanOrEqual(0.72);
      expect(eye100.y).toBeLessThanOrEqual(0.82);
      expect(yNdc100).toBeGreaterThanOrEqual(-0.58);
      expect(yNdc100).toBeLessThanOrEqual(-0.20);

      // 2B. Post-slide wall_run_left/right flush palm (>= 0.85), pen ∈ [-0.025, 0.005]m, & 1P FOV bounds
      rig.setFirstPersonMode(true);
      const wallBase = vsCourse.pieces.find((p) => p.kind === 'wall')!;
      for (const side of [-1, 1] as const) {
        const wallFaceX = side * 0.37;
        const wallCenterX = wallFaceX + side * wallBase.obb.hx;
        const wallPiece = {
          ...wallBase,
          x: wallCenterX,
          z: -4,
          deckY: 4,
          obb: { ...wallBase.obb, cx: wallCenterX, cy: 2, cz: -4, hy: 2, hz: 12 },
        };
        pState.mode = 'wall_run';
        pState.activePieceId = wallPiece.id;
        pState.activePieceKind = wallPiece.kind;
        pState.grounded = false;
        pState.x = 0;
        pState.y = 0;
        pState.z = 0;
        pState.vx = 0;
        pState.vy = 0;
        pState.vz = -8.2;
        pState.yawRad = 0;
        pState.wallSideSign = side;
        pState.wallFaceX = wallFaceX;
        pState.wallFaceZ = 0;
        pState.wallNormalX = -side;
        pState.wallNormalZ = 0;
        pState.wallDirX = 0;
        pState.wallDirZ = -1;
        pState.wallRunMaxDuration = 3.0;
        pState.stateTimer = 0.2;
        pState.lastUpHeld = true;
        stepParkour(pState, pOut, pInp, [wallPiece], () => 0, () => -500, 9.81, dt);
        const tL = side < 0 ? { x: pOut.handTargetLX, y: pOut.handTargetLY, z: pOut.handTargetLZ } : null;
        const tR = side > 0 ? { x: pOut.handTargetRX, y: pOut.handTargetRY, z: pOut.handTargetRZ } : null;
        rig.resetContactPinState();
        rig.group.position.set(pState.x, pState.y, pState.z);
        rig.group.rotation.y = 0;
        for (let i = 0; i < 45; i++) {
          rig.setLocomotionContext({ eyePitchRad: 0, handTargetL: tL, handTargetR: tR, handLockL: tL ? 1 : 0, handLockR: tR ? 1 : 0 });
          rig.update(side < 0 ? 'wall_run_left' : 'wall_run_right', { ...baseParams, airborne: true, walkPhase: 0 }, dt, 10 + i * dt);
        }
        rig.group.updateMatrixWorld(true);
        const handObj = rig.group.getObjectByName(side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r')!;
        const foreObj = rig.group.getObjectByName(side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r')!;
        const hPos = handObj.getWorldPosition(new THREE.Vector3());
        const eyeW = rig.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0);
        const dzH = -(hPos.z - eyeW.z);
        const sx = 0.5 + 0.5 * ((hPos.x - eyeW.x) / (dzH * onFootTanHalfH));
        const sy = 0.5 - 0.5 * ((hPos.y - eyeW.y) / (dzH * onFootTanHalfV));
        expect(sx, `wall_run_${side < 0 ? 'l' : 'r'} sx`).toBeGreaterThanOrEqual(0.02);
        expect(sx, `wall_run_${side < 0 ? 'l' : 'r'} sx`).toBeLessThanOrEqual(0.98);
        expect(sy, `wall_run_${side < 0 ? 'l' : 'r'} sy`).toBeGreaterThanOrEqual(0.05);
        expect(sy, `wall_run_${side < 0 ? 'l' : 'r'} sy`).toBeLessThanOrEqual(0.98);
        const palmW = new THREE.Vector3(0, 0, -1).applyQuaternion(handObj.getWorldQuaternion(new THREE.Quaternion()));
        expect(palmW.x * side, `wall_run_${side < 0 ? 'l' : 'r'} palm dot`).toBeGreaterThanOrEqual(0.85);
        let maxPen = -Infinity;
        const vTmp = new THREE.Vector3();
        for (const obj of [handObj, foreObj]) {
          obj.traverse((ch) => {
            if (!(ch instanceof THREE.Mesh) || !ch.visible || ch.name === 'pilot3d_head_shadow_proxy') return;
            const pa = ch.geometry.getAttribute('position');
            for (let k = 0; k < pa.count; k++) {
              vTmp.fromBufferAttribute(pa, k).applyMatrix4(ch.matrixWorld);
              maxPen = Math.max(maxPen, side > 0 ? vTmp.x - wallFaceX : wallFaceX - vTmp.x);
            }
          });
        }
        expect(maxPen, `wall_run_${side < 0 ? 'l' : 'r'} max pen`).toBeGreaterThanOrEqual(-0.025);
        expect(maxPen, `wall_run_${side < 0 ? 'l' : 'r'} max pen`).toBeLessThanOrEqual(0.005);
      }

      // 2C. Raised 1P idle tool stance (repair/grapple/rangefinder) & tightened scanner grip
      rig.setFirstPersonMode(true);
      rig.group.position.set(0, 0, 0);
      rig.group.rotation.y = 0;
      for (const tool of ['scanner', 'repair', 'grapple', 'rangefinder'] as const) {
        rig.resetContactPinState();
        rig.setLocomotionContext({ activeTool: tool, scanPulse: 0 });
        for (let i = 0; i < 40; i++) rig.update('standing_idle', baseParams, dt, 12 + i * dt);
        rig.group.updateMatrixWorld(true);
        const hR = rig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new THREE.Vector3());
        expect(hR.y, `${tool} idle raised hand Y`).toBeGreaterThan(1.15);
        expect(hR.z, `${tool} idle raised hand Z`).toBeLessThan(-0.35);
        if (tool === 'scanner') {
          const fingerCurlR = rig.group.getObjectByName('pilot3d_fingers_r')!.rotation.x / 1.15;
          const indexCurlR = rig.group.getObjectByName('pilot3d_index_r')!.rotation.x / 1.15;
          expect(indexCurlR).toBeGreaterThanOrEqual(0.74);
          expect(fingerCurlR).toBeGreaterThanOrEqual(0.78);
        }
      }

      // 3. Rendered Catmull-Rom scarf mesh vertices stay outside DEFAULT_PILOT_BACKPACK_AABB (0 hits),
      //    root stays <= 0.015m from anchor, and dorsal chevron stays clear under [-6, +6] m/s wind
      rig.setFirstPersonMode(false);
      const secMesh = rig.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
      const sPa = secMesh.geometry.getAttribute('position');
      let renderedHits = 0;
      let maxRootGap = 0;
      for (let i = 0; i < 240; i++) {
        const wind = i < 80 ? { x: 0, y: 0, z: -35 } : i < 160 ? { x: 35, y: 0, z: -12 } : { x: -35, y: 0, z: -12 };
        const accel = i >= 180 ? { x: 0, y: 0, z: 32 } : { x: 0, y: 0, z: 0 };
        rig.setLocomotionContext({
          surfaceGravity: 9.81,
          wind,
          velocity: i >= 180 ? { x: 0, y: 0, z: -12 } : { x: 0, y: 0, z: 0 },
          acceleration: accel,
        });
        rig.update('standing_idle', baseParams, dt, 2 + i * dt);
        const mx = 0.5 * (sPa.getX(72) + sPa.getX(74));
        const my = 0.5 * (sPa.getY(72) + sPa.getY(74));
        const mz = 0.5 * (sPa.getZ(72) + sPa.getZ(74));
        maxRootGap = Math.max(
          maxRootGap,
          Math.hypot(
            mx - DEFAULT_PILOT_ANCHORS.scarfTether.x,
            my - DEFAULT_PILOT_ANCHORS.scarfTether.y,
            mz - DEFAULT_PILOT_ANCHORS.scarfTether.z
          )
        );
        for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
          if (isPointInsideAABB({ x: sPa.getX(k), y: sPa.getY(k), z: sPa.getZ(k) }, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
            renderedHits++;
          }
        }
      }
      expect(renderedHits).toBe(0);
      expect(maxRootGap).toBeLessThanOrEqual(0.015);
      let chevronHits = 0;
      for (const wx of [-6, 0, 6]) {
        for (const wz of [-6, 0, 6]) {
          for (let i = 0; i < 60; i++) {
            rig.setLocomotionContext({ surfaceGravity: 9.81, wind: { x: wx, y: 0, z: wz } });
            rig.update('standing_idle', baseParams, dt, 6 + i * dt);
            if (i < 25) continue;
            for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
              const px = sPa.getX(k), py = sPa.getY(k), pz = sPa.getZ(k);
              if (Math.abs(px) < 0.10 && py >= 0.14 && py <= 0.36 && pz > 0.24) chevronHits++;
            }
          }
        }
      }
      expect(chevronHits).toBe(0);

      // 4. Rate-limited MTP toe hinges stay <= 16 rad/s even on steep 20° uphill sprint
      const slopeRad = 20 * DEG;
      const slopeN = { x: 0, y: Math.cos(slopeRad), z: Math.sin(slopeRad) };
      const sOfs = createEmptyOnFootState();
      sOfs.grounded = true;
      const sAux = createOnFootLocomotionAux();
      const sCtrl = createEmptyOnFootControl();
      sCtrl.forward = true;
      sCtrl.sprint = true;
      let prevToeL: number | null = null;
      let prevToeR: number | null = null;
      let maxToeRate = 0;
      rig.resetContactPinState();
      for (let i = 0; i < 420; i++) {
        stepOnFootLocomotion(sOfs, sAux, sCtrl, { ...flatSurf, groundHeight: -sOfs.pos.z * Math.tan(slopeRad), normal: slopeN }, 9.81, ON_FOOT_FIXED_DT);
        rig.group.position.set(sOfs.pos.x, sOfs.pos.y, sOfs.pos.z);
        rig.setLocomotionContext({
          surfaceGravity: 9.81,
          grounded: true,
          slopeDeg: 20,
          forwardSpeedMps: Math.hypot(sOfs.vel.x, sOfs.vel.z),
          footContactL: sOfs.footLockL > 0 ? sOfs.footContactL : null,
          footContactR: sOfs.footLockR > 0 ? sOfs.footContactR : null,
          footLockL: sOfs.footLockL,
          footLockR: sOfs.footLockR,
          footNormalL: sOfs.lastSurfaceNormal,
          footNormalR: sOfs.lastSurfaceNormal,
        });
        rig.update(sAux.poseKind, { ...baseParams, walkPhase: sOfs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
        if (i < 240) continue;
        const tl = rig.group.getObjectByName('pilot3d_toe_l')!.rotation.x;
        const tr = rig.group.getObjectByName('pilot3d_toe_r')!.rotation.x;
        if (prevToeL !== null) maxToeRate = Math.max(maxToeRate, Math.abs(tl - prevToeL) / ON_FOOT_FIXED_DT);
        if (prevToeR !== null) maxToeRate = Math.max(maxToeRate, Math.abs(tr - prevToeR) / ON_FOOT_FIXED_DT);
        prevToeL = tl;
        prevToeR = tr;
      }
      expect(maxToeRate).toBeLessThanOrEqual(16.01);
    } finally {
      rig.dispose();
    }

    // 5. New realRigChecks fields fail scorecard honestly when violated
    const badR7: RealRigChecksSummary = {
      passed: false,
      totalDrawables: 36,
      maxBoneLengthErrorM: 0,
      handRegrabErrorM: 0,
      handTargetIkPassed: false,
      maxHandTargetIkErrorM: 0.08,
      vineRopeChordMaxDistM: 0.05,
      vineEyeMinClearanceM: 0.22,
      vineMaxWidthPct: 6.2,
      vineMaxWidthApexPct: 6.5,
      vineMaxWidthPitch22Pct: 6.8,
      vineMinElbowDeg: 10,
      vineHandsInFrontOfRope: false,
      wallRunPalmDot: -0.7,
      wallRunMaxPenetrationM: 0.03,
      wallRunHandInFov: false,
      vaultPalmDownY: -0.2,
      speedVaultLiveMaxErrM: 0.09,
      speedVaultHandInFov: false,
      hoseHiddenIn1P: true,
      secondaryHiddenIn1P: true,
      headShadowProxyCastShadow: true,
      minEyeClearanceM: 0.2,
      shaderMacrosValid: true,
      independentIndexPivots: true,
      liveTreadmillPassed: true,
      liveWalkMaxSlideM: 0,
      liveWalkMaxSkateMs: 0,
      liveWalkMaxSoleGapM: 0,
      liveJogMaxSlideM: 0,
      liveJogMaxSkateMs: 0,
      liveJogMaxSoleGapM: 0,
      liveSprintMaxSlideM: 0,
      liveSprintMaxSkateMs: 0,
      liveSprintMaxSoleGapM: 0,
      slideEntry100msPassed: false,
      slideEntry100msEyeYM: 0.9,
      slideEntry100msBootLYNdc: -0.95,
      renderedScarfBackpackViolations: 2,
      scarfRootGapM: 0.04,
      scarfChevronViolations: 3,
      liveTransitionsPassed: false,
      idleYawTurnPassed: true,
      idleYawBootLLocalX: -0.138,
      idleYawBootRLocalX: 0.138,
      bootSightlinePassed: true,
      bootSightlineHits: {
        bootL: 'pilot3d_boot_mesh_l',
        bootR: 'pilot3d_boot_mesh_r',
        bootLBlockedByTorso: false,
        bootRBlockedByTorso: false,
      },
      slopeYawAlignedPassed: true,
      slopeYawMaxErrDeg: 2.0,
    };
    const r7Fail = runLocomotionLabReport({ regimes: ['walk'], realRigChecks: badR7 });
    expect(r7Fail.passed).toBe(false);
    expect(r7Fail.failures.map((f) => f.check)).toEqual([
      'handTargetIk',
      'vineMaxWidthPct',
      'vineMaxWidthApexPct',
      'vineMinElbowDeg',
      'vineMaxWidthPitch22',
      'vineHandsInFrontOfRope',
      'vineEyeMinClearance',
      'wallRunPalmDot',
      'wallRunMaxPenetration',
      'wallRunHandInFov',
      'vaultPalmDownY',
      'speedVaultLiveMaxErr',
      'speedVaultHandInFov',
      'slideEntry100ms',
      'renderedScarfBackpack',
      'scarfRootAttachment',
      'scarfChevronClearance',
      'liveTransitions',
    ]);

    const r13Fail = runLocomotionLabReport({
      regimes: ['walk'],
      realRigChecks: {
        ...badR7,
        frustumPoseCount: 18,
        vineLiveConvergeErr60msM: 0.04,
        vineLivePreWarmAirTicks: 4,
        vineFingerCoreClearMinM: 0.003,
      },
    });
    expect(r13Fail.passed).toBe(false);
    expect(r13Fail.failures.map((f) => f.check)).toEqual(
      expect.arrayContaining([
        'frustumPoseCount',
        'vineLiveConvergeErr60ms',
        'vineLivePreWarmAirTicks',
        'vineFingerCoreClearMin',
      ])
    );
  });

  it('passes multi-phase runRealRigChecks() 1P frustum, vine forearm clearance, and freestyle swim gates', async () => {
    const rrc = await runRealRigChecks();
    expect(rrc.frustumPoseCount).toBeGreaterThanOrEqual(23);
    expect(rrc.nearPlaneStraddlingTris).toBe(0);
    expect(rrc.minEyeClearanceM).toBeGreaterThanOrEqual(0.175);
    expect(rrc.vineMinHandToOppForeSurfaceM).toBeGreaterThanOrEqual(0.012);
    expect(rrc.swimStrokePassed).toBe(true);
  }, 120_000);

  it('keeps locomotionLab.ts pure TypeScript (zero Three.js, DOM, Math.random, or Date.now)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'locomotionLab.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]three(?:\/|['"])/);
    expect(src).not.toMatch(/\b(document|window|HTMLElement|Math\.random|Date\.now|performance\.now)\b/);
  });
});
