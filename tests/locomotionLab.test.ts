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
  evaluateFirstPersonEyeClearance,
  runLocomotionLabReport,
  serializeLocomotionLabReport,
} from '../src/pilot/locomotionLab';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';
import { PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';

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
      if (r.id === 'slide') expect(r.travelSpeedMs).toBeGreaterThanOrEqual(7.5);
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

        for (const pitchDeg of [0, -82]) {
          const pitchRad = (pitchDeg * Math.PI) / 180;
          const down = pitchRad < 0 ? Math.sin(-pitchRad) : 0;
          const ret = model.getFirstPersonEyeWorldPos(eyePos, pitchRad);
          expect(ret).toBe(eyePos); // zero-GC: mutates and returns `out`
          eyeOff
            .set(
              DEFAULT_EYE_LOCAL_OFFSET.x,
              DEFAULT_EYE_LOCAL_OFFSET.y - down * 0.014,
              DEFAULT_EYE_LOCAL_OFFSET.z - down * DEFAULT_EYE_PITCH_FORWARD_SHIFT_M
            )
            .applyQuaternion(spineQuat);
          const expectedEye = headWorld.clone().add(eyeOff);
          expect(eyePos.distanceTo(expectedEye)).toBeLessThan(1e-5);

          let minDist = Infinity;
          model.group.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh) || obj.name === 'pilot3d_head_shadow_proxy') return;
            let p: THREE.Object3D | null = obj;
            while (p) {
              if (!p.visible) return;
              p = p.parent;
            }
            const pa = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
            for (let k = 0; k < pa.count; k++) {
              vTmp.fromBufferAttribute(pa, k).applyMatrix4(obj.matrixWorld);
              const d = vTmp.distanceTo(eyePos);
              if (d < minDist) minDist = d;
            }
          });
          expect(minDist, `1P visible mesh clearance for ${pose} at ${pitchDeg}°`).toBeGreaterThan(0.17);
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

  it('keeps locomotionLab.ts pure TypeScript (zero Three.js, DOM, Math.random, or Date.now)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'locomotionLab.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]three(?:\/|['"])/);
    expect(src).not.toMatch(/\b(document|window|HTMLElement|Math\.random|Date\.now|performance\.now)\b/);
  });
});
