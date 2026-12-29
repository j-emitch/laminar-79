import { describe, expect, it } from 'vitest';
import {
  ANATOMICAL_ROM_RAD,
  ELBOW_IK_LIMITS,
  KNEE_IK_LIMITS,
  PILOT_RIG_METRICS,
  clampAnkleAngles,
  clampElbowFlexion,
  clampHipAngles,
  clampKneeFlexion,
  clampWristAngles,
  computeForefootToeRoll,
  computeSlopePelvisAndAnkles,
  createArmSwingFKResult,
  createClavicleShoulderResult,
  createContactPinState,
  createForefootToeRollResult,
  createHipDrivenLegFKResult,
  createLimitedTwoBoneIKResult,
  createSlopePelvisAnkleResult,
  createSpineSplitResult,
  resetContactPinState,
  solveArmSwingFK,
  solveClavicleShoulder,
  solveHipDrivenLegFK,
  solveLimitedTwoBoneIK,
  splitSpineCounterRotation,
  stepContactPinning,
  type Vec3,
} from '../src/pilot/pilotIkRig';

const BONE_TOL_M = 0.001; // ±1 mm contract
const DEG = Math.PI / 180;

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

describe('pilotIkRig — bone conservation & anatomical ROM', () => {
  it('conserves exact leg & arm bone lengths within ±1 mm across 250+ extreme targets', () => {
    const out = createLimitedTwoBoneIKResult();
    const hip: Vec3 = { x: -PILOT_RIG_METRICS.hipHalfW, y: 0.892, z: 0 };
    const shoulder: Vec3 = { x: -PILOT_RIG_METRICS.shoulderOffsetX, y: 0.372, z: 0 };
    const kneePole: Vec3 = { x: -0.1, y: 0.05, z: -1 };
    const elbowPole: Vec3 = { x: -0.5, y: -0.3, z: 1 };

    let tested = 0;
    for (let ix = -2; ix <= 2; ix++) {
      for (let iy = -2; iy <= 3; iy++) {
        for (let iz = -2; iz <= 2; iz++) {
          const legTarget: Vec3 = {
            x: hip.x + ix * 0.45,
            y: hip.y - 0.55 + iy * 0.38,
            z: iz * 0.45,
          };
          solveLimitedTwoBoneIK(
            out,
            hip,
            legTarget,
            PILOT_RIG_METRICS.thighLen,
            PILOT_RIG_METRICS.shinLen,
            kneePole,
            KNEE_IK_LIMITS
          );
          expect(Math.abs(dist(out.rootPos, out.midPos) - PILOT_RIG_METRICS.thighLen)).toBeLessThanOrEqual(
            BONE_TOL_M
          );
          expect(Math.abs(dist(out.midPos, out.endPos) - PILOT_RIG_METRICS.shinLen)).toBeLessThanOrEqual(
            BONE_TOL_M
          );
          expect(Math.abs(out.upperLenActual - PILOT_RIG_METRICS.thighLen)).toBeLessThan(1e-6);
          expect(Math.abs(out.lowerLenActual - PILOT_RIG_METRICS.shinLen)).toBeLessThan(1e-6);
          expect(out.midFlexionRad).toBeGreaterThanOrEqual(0);
          expect(out.midFlexionRad).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.kneeFlexMax + 1e-6);

          // Hinge direction invariant: lower segment bends away from bendDir (zero hyperextension)
          const hingeDeltaDot = dot(
            {
              x: out.lowerDir.x - out.upperDir.x,
              y: out.lowerDir.y - out.upperDir.y,
              z: out.lowerDir.z - out.upperDir.z,
            },
            out.bendDir
          );
          expect(hingeDeltaDot).toBeLessThanOrEqual(1e-6);

          const armTarget: Vec3 = {
            x: shoulder.x + ix * 0.35,
            y: shoulder.y + iy * 0.3,
            z: iz * 0.35,
          };
          solveLimitedTwoBoneIK(
            out,
            shoulder,
            armTarget,
            PILOT_RIG_METRICS.upperArmLen,
            PILOT_RIG_METRICS.foreArmLen,
            elbowPole,
            ELBOW_IK_LIMITS
          );
          expect(Math.abs(dist(out.rootPos, out.midPos) - PILOT_RIG_METRICS.upperArmLen)).toBeLessThanOrEqual(
            BONE_TOL_M
          );
          expect(Math.abs(dist(out.midPos, out.endPos) - PILOT_RIG_METRICS.foreArmLen)).toBeLessThanOrEqual(
            BONE_TOL_M
          );
          expect(out.midFlexionRad).toBeGreaterThanOrEqual(0);
          expect(out.midFlexionRad).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.elbowFlexMax + 1e-6);
          tested += 2;
        }
      }
    }
    expect(tested).toBeGreaterThanOrEqual(250);
  });

  it('prevents knee/elbow hyperextension and enforces max flexion clamps on over/under reach', () => {
    const out = createLimitedTwoBoneIKResult();
    const hip: Vec3 = { x: 0, y: 1.0, z: 0 };
    const pole: Vec3 = { x: 0, y: 0, z: -1 };

    // Target 5 m below hip -> straight leg (0° flexion), never hyperextended, exact reach
    solveLimitedTwoBoneIK(
      out,
      hip,
      { x: 0, y: -4.0, z: 0 },
      PILOT_RIG_METRICS.thighLen,
      PILOT_RIG_METRICS.shinLen,
      pole,
      KNEE_IK_LIMITS
    );
    expect(out.clamped).toBe(true);
    expect(out.clampReason.maxReach).toBe(true);
    expect(out.midFlexionRad).toBe(0);
    expect(Math.abs(out.endPos.y - (1.0 - (PILOT_RIG_METRICS.thighLen + PILOT_RIG_METRICS.shinLen)))).toBeLessThan(
      1e-6
    );

    // Target right on top of hip -> clamped to 145° max knee flexion
    solveLimitedTwoBoneIK(
      out,
      hip,
      { x: 0, y: 0.99, z: 0 },
      PILOT_RIG_METRICS.thighLen,
      PILOT_RIG_METRICS.shinLen,
      pole,
      KNEE_IK_LIMITS
    );
    expect(out.clamped).toBe(true);
    expect(out.clampReason.maxFlexion).toBe(true);
    expect(out.midFlexionRad).toBeCloseTo(145 * DEG, 5);
    expect(Math.abs(out.upperLenActual - PILOT_RIG_METRICS.thighLen)).toBeLessThanOrEqual(BONE_TOL_M);
    expect(Math.abs(out.lowerLenActual - PILOT_RIG_METRICS.shinLen)).toBeLessThanOrEqual(BONE_TOL_M);

    // Elbow jammed onto shoulder -> clamped to 142° max elbow flexion
    solveLimitedTwoBoneIK(
      out,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: -0.02, z: 0 },
      PILOT_RIG_METRICS.upperArmLen,
      PILOT_RIG_METRICS.foreArmLen,
      { x: 0, y: 0, z: 1 },
      ELBOW_IK_LIMITS
    );
    expect(out.midFlexionRad).toBeCloseTo(142 * DEG, 5);
    expect(Math.abs(out.upperLenActual - PILOT_RIG_METRICS.upperArmLen)).toBeLessThanOrEqual(BONE_TOL_M);
    expect(Math.abs(out.lowerLenActual - PILOT_RIG_METRICS.foreArmLen)).toBeLessThanOrEqual(BONE_TOL_M);
  });

  it('keeps bend plane continuous (zero gimbal flip) across pole collinearity singularity', () => {
    const out = createLimitedTwoBoneIKResult();
    const root: Vec3 = { x: 0, y: 0.9, z: 0 };
    const pole: Vec3 = { x: 0, y: 0, z: -1 };
    const prevNormal: Vec3 = { x: 1, y: 0, z: 0 };

    // Sweep target directly through the pole axis (-Z) and back into +Z
    const steps = 160;
    for (let i = 0; i <= steps; i++) {
      const pitchDeg = -110 + (i / steps) * 220;
      const pitch = pitchDeg * DEG;
      const r = 0.62;
      const target: Vec3 = {
        x: 0.002 * Math.sin(i * 0.7),
        y: root.y - r * Math.cos(pitch),
        z: -r * Math.sin(pitch),
      };

      solveLimitedTwoBoneIK(
        out,
        root,
        target,
        PILOT_RIG_METRICS.thighLen,
        PILOT_RIG_METRICS.shinLen,
        pole,
        KNEE_IK_LIMITS,
        prevNormal
      );

      // No 180° flip allowed between adjacent frames
      const continuity = dot(prevNormal, out.bendNormal);
      expect(continuity).toBeGreaterThan(0.85);
      expect(Number.isFinite(out.midPos.x)).toBe(true);
      expect(Number.isFinite(out.endPos.y)).toBe(true);

      prevNormal.x = out.bendNormal.x;
      prevNormal.y = out.bendNormal.y;
      prevNormal.z = out.bendNormal.z;
    }

    // Also sweep through straight full extension (0° flexion) and back
    for (let i = 0; i <= 40; i++) {
      const distY = 0.65 + Math.sin((i / 40) * Math.PI) * 0.25;
      solveLimitedTwoBoneIK(
        out,
        root,
        { x: 0, y: root.y - distY, z: 0 },
        PILOT_RIG_METRICS.thighLen,
        PILOT_RIG_METRICS.shinLen,
        pole,
        KNEE_IK_LIMITS,
        prevNormal
      );
      expect(dot(prevNormal, out.bendNormal)).toBeGreaterThan(0.95);
      prevNormal.x = out.bendNormal.x;
      prevNormal.y = out.bendNormal.y;
      prevNormal.z = out.bendNormal.z;
    }
  });

  it('clamps hip, ankle, wrist (±30°), clavicle, spine split, and FK swing strictly inside ROM', () => {
    expect(clampKneeFlexion(-0.5)).toBe(0);
    expect(clampKneeFlexion(3.2)).toBeCloseTo(145 * DEG, 6);
    expect(clampElbowFlexion(-0.3)).toBe(0);
    expect(clampElbowFlexion(3.0)).toBeCloseTo(142 * DEG, 6);

    const hip = { flexionRad: 3.0, abductionRad: 2.0, axialRotRad: -2.0 };
    expect(clampHipAngles(hip, hip)).toBe(true);
    expect(hip.flexionRad).toBeCloseTo(125 * DEG, 6);
    expect(hip.abductionRad).toBeCloseTo(45 * DEG, 6);
    expect(hip.axialRotRad).toBeCloseTo(-40 * DEG, 6);

    const wrist = { flexionRad: 2.5, deviationRad: -1.2, twistRad: 3.0 };
    expect(clampWristAngles(wrist, wrist)).toBe(true);
    expect(wrist.deviationRad).toBeCloseTo(-30 * DEG, 6);
    wrist.deviationRad = 1.2;
    clampWristAngles(wrist, wrist);
    expect(wrist.deviationRad).toBeCloseTo(30 * DEG, 6);

    // Side-aware ankle inversion/eversion
    const ankleL = { pitchRad: 1.5, rollRad: -1.0, yawRad: 0.9 };
    const ankleR = { pitchRad: -1.5, rollRad: 1.0, yawRad: -0.9 };
    clampAnkleAngles(ankleL, ankleL, -1);
    clampAnkleAngles(ankleR, ankleR, 1);
    expect(ankleL.pitchRad).toBeCloseTo(28 * DEG, 6);
    expect(ankleL.rollRad).toBeCloseTo(-32 * DEG, 6); // left inversion
    expect(ankleR.pitchRad).toBeCloseTo(-48 * DEG, 6);
    expect(ankleR.rollRad).toBeCloseTo(32 * DEG, 6); // right inversion

    // Clavicle overhead shrug & forward protraction + exact clavicle length
    const clav = createClavicleShoulderResult();
    solveClavicleShoulder(clav, 1, { x: 0.25, y: 1.2, z: -0.6 });
    expect(clav.elevationRad).toBeGreaterThan(15 * DEG);
    expect(clav.elevationRad).toBeLessThanOrEqual(30 * DEG + 1e-6);
    expect(clav.protractionRad).toBeGreaterThan(5 * DEG);
    expect(clav.protractionRad).toBeLessThanOrEqual(28 * DEG + 1e-6);
    expect(Math.abs(clav.clavicleLenActual - PILOT_RIG_METRICS.clavicleLen)).toBeLessThanOrEqual(BONE_TOL_M);

    // 2-segment spine split: thoracic absorbs ~76% of yaw twist, lumbar stays <= ±12°
    const spine = createSpineSplitResult();
    splitSpineCounterRotation(spine, { pitch: -30 * DEG, yaw: 40 * DEG, roll: 10 * DEG }, -12 * DEG);
    expect(Math.abs(spine.thoracic.yaw)).toBeGreaterThan(Math.abs(spine.lumbar.yaw));
    expect(Math.abs(spine.lumbar.yaw)).toBeLessThanOrEqual(12 * DEG + 1e-6);
    expect(Math.abs(spine.thoracic.yaw)).toBeLessThanOrEqual(35 * DEG + 1e-6);
    expect(spine.thoracicCounterYawRad).toBeCloseTo(spine.totalAchieved.yaw + 12 * DEG, 6);

    // Extreme twist gets clamped
    splitSpineCounterRotation(spine, { pitch: -120 * DEG, yaw: 90 * DEG, roll: 80 * DEG }, 0);
    expect(spine.clamped).toBe(true);
    expect(spine.lumbar.yaw).toBeCloseTo(12 * DEG, 6);
    expect(spine.thoracic.yaw).toBeCloseTo(35 * DEG, 6);

    // Hip-driven FK leg swing conserves thigh & shin lengths & clamps hyperextension
    const legFk = createHipDrivenLegFKResult();
    solveHipDrivenLegFK(
      legFk,
      { x: 0.102, y: 0.892, z: 0 },
      { flexionRad: 140 * DEG, abductionRad: 10 * DEG, axialRotRad: 0 },
      -0.4, // attempted hyperextension!
      0.1,
      1
    );
    expect(legFk.clamped).toBe(true);
    expect(legFk.kneeFlexionRad).toBe(0);
    expect(legFk.hipAngles.flexionRad).toBeCloseTo(125 * DEG, 6);
    expect(Math.abs(dist(legFk.hipPos, legFk.kneePos) - PILOT_RIG_METRICS.thighLen)).toBeLessThanOrEqual(
      BONE_TOL_M
    );
    expect(Math.abs(dist(legFk.kneePos, legFk.anklePos) - PILOT_RIG_METRICS.shinLen)).toBeLessThanOrEqual(
      BONE_TOL_M
    );

    // FK arm swing conserves upper & forearm lengths & clamps elbow/wrist
    const armFk = createArmSwingFKResult();
    solveArmSwingFK(
      armFk,
      { x: 0.232, y: 0.372, z: 0 },
      70 * DEG,
      15 * DEG,
      0,
      160 * DEG,
      { flexionRad: 10 * DEG, deviationRad: 45 * DEG, twistRad: 0 },
      1
    );
    expect(armFk.clamped).toBe(true);
    expect(armFk.elbowFlexionRad).toBeCloseTo(142 * DEG, 6);
    expect(armFk.wristAngles.deviationRad).toBeCloseTo(30 * DEG, 6);
    expect(Math.abs(armFk.upperLenActual - PILOT_RIG_METRICS.upperArmLen)).toBeLessThanOrEqual(BONE_TOL_M);
    expect(Math.abs(armFk.foreLenActual - PILOT_RIG_METRICS.foreArmLen)).toBeLessThanOrEqual(BONE_TOL_M);
  });
});

describe('pilotIkRig — contact pinning (zero stance foot-slide)', () => {
  it('hard-locks with alpha = 1 at touchdown and produces 0.0 m drift across stance', () => {
    const pin = createContactPinState({ x: -0.14, y: 0.28, z: -0.45 });
    const plantTarget: Vec3 = { x: -0.14, y: 0.095, z: 0.0 };

    // Instant touchdown lock
    stepContactPinning(pin, plantTarget, true, 1 / 60);
    expect(pin.isPinned).toBe(true);
    expect(pin.contactLock).toBe(1);
    expect(pin.lastAlpha).toBe(1);
    expect(dist(pin.worldPos, plantTarget)).toBe(0);

    // Simulate 120 stance frames while upstream procedural target drifts by +0.35 m
    for (let i = 1; i <= 120; i++) {
      const driftingTarget: Vec3 = {
        x: plantTarget.x + Math.sin(i * 0.2) * 0.08,
        y: plantTarget.y + 0.02,
        z: plantTarget.z + i * 0.003,
      };
      stepContactPinning(pin, driftingTarget, true, 1 / 60);
      expect(pin.lastAlpha).toBe(1);
      expect(pin.contactLock).toBe(1);
      expect(dist(pin.worldPos, plantTarget)).toBe(0);
    }
    expect(pin.maxLockedDriftM).toBe(0);

    // Moving anchor mode (e.g. hand grabbing swinging vine) tracks at alpha = 1
    const vineTarget: Vec3 = { x: 0.2, y: 2.1, z: -1.4 };
    stepContactPinning(pin, vineTarget, true, 1 / 60, true);
    expect(pin.lastAlpha).toBe(1);
    expect(dist(pin.worldPos, vineTarget)).toBe(0);

    // Swing release eases smoothly with zero instant pop
    const swingTarget: Vec3 = { x: 0.2, y: 1.5, z: -2.2 };
    const startZ = pin.worldPos.z;
    stepContactPinning(pin, swingTarget, false, 1 / 60);
    expect(pin.isPinned).toBe(false);
    expect(pin.contactLock).toBeLessThan(1);
    expect(pin.contactLock).toBeGreaterThan(0.5);
    const frame1Move = Math.abs(pin.worldPos.z - startZ);
    expect(frame1Move).toBeGreaterThan(0);
    expect(frame1Move).toBeLessThan(Math.abs(swingTarget.z - startZ) * 0.25);

    let prevLock = pin.contactLock;
    for (let i = 0; i < 30; i++) {
      stepContactPinning(pin, swingTarget, false, 1 / 60);
      expect(pin.contactLock).toBeLessThanOrEqual(prevLock);
      prevLock = pin.contactLock;
    }
    expect(pin.contactLock).toBeLessThan(0.01);
    expect(dist(pin.worldPos, swingTarget)).toBeLessThan(0.02);

    resetContactPinState(pin, { x: 0, y: 0, z: 0 });
    expect(pin.isPinned).toBe(false);
    expect(pin.contactLock).toBe(0);
  });
});

describe('pilotIkRig — slope pelvis drop & forefoot toe-roll', () => {
  it('drops pelvis to min(footL.y, footR.y) and clamps ankle/slope angles to maxSlopeDeg & ROM', () => {
    const out = createSlopePelvisAnkleResult();
    const slopeRad = 25 * DEG;
    const uphillNormal: Vec3 = { x: 0, y: Math.cos(slopeRad), z: Math.sin(slopeRad) };

    // Left foot uphill (0.30 m), right foot downhill (0.00 m)
    computeSlopePelvisAndAnkles(
      { x: -0.14, y: 0.3, z: -0.35 },
      { x: 0.14, y: 0.0, z: 0.25 },
      uphillNormal,
      uphillNormal,
      35,
      out
    );
    expect(out.pelvisBaseY).toBeCloseTo(0.0, 6);
    expect(out.pelvisY).toBeCloseTo(PILOT_RIG_METRICS.nominalPelvisHeight, 6);
    expect(out.pelvisDropFromMeanY).toBeCloseTo(-0.15, 6);
    expect(out.footHeightDeltaY).toBeCloseTo(0.3, 6);
    expect(out.slopeClamped).toBe(false);
    expect(out.ankleAnglesL.pitchRad).toBeCloseTo(25 * DEG, 4);

    // Verify downhill leg stays comfortably reachable without hyperextension
    const downhillHip: Vec3 = { x: PILOT_RIG_METRICS.hipHalfW, y: out.pelvisY, z: 0 };
    expect(dist(downhillHip, out.ankleTargetR)).toBeLessThan(
      PILOT_RIG_METRICS.thighLen + PILOT_RIG_METRICS.shinLen + 0.05
    );

    // Steep 55° cliff gets clamped to maxSlopeDeg = 35° and ankle pitch clamped to +28° dorsiflexion
    const cliffRad = 55 * DEG;
    const cliffNormal: Vec3 = { x: 0, y: Math.cos(cliffRad), z: Math.sin(cliffRad) };
    computeSlopePelvisAndAnkles(
      { x: -0.14, y: -0.4, z: 0 },
      { x: 0.14, y: 0.1, z: -0.4 },
      cliffNormal,
      cliffNormal,
      35,
      out
    );
    expect(out.pelvisBaseY).toBeCloseTo(-0.4, 6);
    expect(out.slopeClamped).toBe(true);
    expect(out.clampedSlopeDegL).toBeCloseTo(35, 3);
    expect(out.ankleAnglesL.pitchRad).toBeCloseTo(28 * DEG, 5);
  });

  it('produces clip-free 3-rocker forefoot/toe-roll kinematics across stance [0..1]', () => {
    const out = createForefootToeRollResult();
    const ground: Vec3 = { x: 0.14, y: 0.25, z: -1.0 };

    // Heel strike (u = 0): toes pitched UP, heel anchored at groundY, zero toe bend
    computeForefootToeRoll(out, 0.0, ground);
    expect(out.footPitchRad).toBeGreaterThan(10 * DEG);
    expect(out.toeExtensionRad).toBe(0);
    const heelWorldY =
      out.ankleWorldPos.y -
      PILOT_RIG_METRICS.ankleHeight * Math.cos(out.footPitchRad) -
      PILOT_RIG_METRICS.footHeelBack * Math.sin(out.footPitchRad);
    expect(heelWorldY).toBeCloseTo(ground.y, 6);

    // Midstance (u = 0.38): foot flat, zero lift
    computeForefootToeRoll(out, 0.38, ground);
    expect(Math.abs(out.footPitchRad)).toBeLessThan(1e-4);
    expect(out.ankleLiftY).toBeCloseTo(0, 6);
    expect(out.ankleWorldPos.y).toBeCloseTo(ground.y + PILOT_RIG_METRICS.ankleHeight, 6);

    // Toe-off (u = 1.0): nose pitched DOWN, MTP toes dorsiflexed UP, ball anchored at groundY
    computeForefootToeRoll(out, 1.0, ground);
    expect(out.footPitchRad).toBeLessThan(-25 * DEG);
    expect(out.toeExtensionRad).toBeCloseTo(-out.footPitchRad, 6);
    expect(out.toeExtensionRad).toBeLessThanOrEqual(ANATOMICAL_ROM_RAD.toeExtensionMax + 1e-6);
    const b = -out.footPitchRad;
    const ballWorldY =
      out.ankleWorldPos.y -
      PILOT_RIG_METRICS.ankleHeight * Math.cos(b) -
      PILOT_RIG_METRICS.footBallFwd * Math.sin(b);
    expect(ballWorldY).toBeCloseTo(ground.y, 6);
    expect(out.ankleLiftY).toBeGreaterThan(0.03);

    // Continuity sweep (no snaps across 100 stance samples)
    let prevPitch = 0;
    for (let i = 0; i <= 100; i++) {
      computeForefootToeRoll(out, i / 100, ground);
      expect(out.ankleLiftY).toBeGreaterThanOrEqual(0);
      if (i > 0) {
        expect(Math.abs(out.footPitchRad - prevPitch)).toBeLessThan(0.04);
      }
      prevPitch = out.footPitchRad;
    }
  });

  it('survives NaN/Infinity inputs cleanly while keeping zero-GC out-param identity', () => {
    const out = createLimitedTwoBoneIKResult();
    const returned = solveLimitedTwoBoneIK(
      out,
      { x: Number.NaN, y: 0.9, z: Number.POSITIVE_INFINITY },
      { x: 0, y: Number.NaN, z: -0.5 },
      PILOT_RIG_METRICS.thighLen,
      PILOT_RIG_METRICS.shinLen,
      { x: 0, y: Number.NaN, z: -1 },
      KNEE_IK_LIMITS
    );
    expect(returned).toBe(out);
    expect(Number.isFinite(out.midPos.x)).toBe(true);
    expect(Number.isFinite(out.endPos.y)).toBe(true);
    expect(Math.abs(out.upperLenActual - PILOT_RIG_METRICS.thighLen)).toBeLessThanOrEqual(BONE_TOL_M);
    expect(Math.abs(out.lowerLenActual - PILOT_RIG_METRICS.shinLen)).toBeLessThanOrEqual(BONE_TOL_M);
  });
});
