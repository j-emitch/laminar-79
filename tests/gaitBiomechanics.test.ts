import { describe, expect, it } from 'vitest';
import {
  ALL_GAIT_REGIMES,
  GAIT_GRAVITY_MAX_MPS2,
  GAIT_GRAVITY_MIN_MPS2,
  GAIT_GRAVITY_REF_MPS2,
  createEmptyGaitFrame,
  createEmptyGaitParams,
  evaluateGaitFrame,
  getGaitRegimeParams,
  mapPoseToGaitRegime,
  type GaitFrame,
  type GaitRegime,
} from '../src/pilot/gaitBiomechanics';
import { GRAVITY_TIERS } from '../src/sim/onFootLocomotion';

const TWO_PI = Math.PI * 2;
const MAX_ELBOW_FLEX_RAD = (142 * Math.PI) / 180;
const MAX_WRIST_PITCH_RAD = (30 * Math.PI) / 180;

function extractNumericFields(frame: GaitFrame): number[] {
  return [
    frame.comBobY,
    frame.comSwayX,
    frame.comSurgeZ,
    frame.pelvisPitchRad,
    frame.pelvisYawRad,
    frame.pelvisRollRad,
    frame.thoraxPitchRad,
    frame.thoraxYawRad,
    frame.thoraxRollRad,
    frame.leftFoot.stanceWeight,
    frame.leftFoot.heelStrikeWeight,
    frame.leftFoot.footFlatWeight,
    frame.leftFoot.toeOffWeight,
    frame.leftFoot.strideOffsetZ,
    frame.leftFoot.liftY,
    frame.leftFoot.heelLiftY,
    frame.leftFoot.footPitchRad,
    frame.leftFoot.toeRollRad,
    frame.rightFoot.stanceWeight,
    frame.rightFoot.heelStrikeWeight,
    frame.rightFoot.footFlatWeight,
    frame.rightFoot.toeOffWeight,
    frame.rightFoot.strideOffsetZ,
    frame.rightFoot.liftY,
    frame.rightFoot.heelLiftY,
    frame.rightFoot.footPitchRad,
    frame.rightFoot.toeRollRad,
    frame.leftArm.shoulderSwingRad,
    frame.leftArm.shoulderAbductionRad,
    frame.leftArm.elbowFlexRad,
    frame.leftArm.wristPitchRad,
    frame.rightArm.shoulderSwingRad,
    frame.rightArm.shoulderAbductionRad,
    frame.rightArm.elbowFlexRad,
    frame.rightArm.wristPitchRad,
  ];
}

describe('gaitBiomechanics', () => {
  it('covers all 17 required movement regimes with complete finite parameters', () => {
    const expected: GaitRegime[] = [
      'idle',
      'walk',
      'jog',
      'sprint',
      'crouch',
      'slide',
      'wade',
      'swim',
      'low_g_bound',
      'wall_run_left',
      'wall_run_right',
      'wall_climb',
      'vault',
      'mantle',
      'skill_roll',
      'stumble',
      'vine_swing',
    ];
    expect(ALL_GAIT_REGIMES).toHaveLength(expected.length);
    for (const r of expected) {
      expect(ALL_GAIT_REGIMES).toContain(r);
      const p = getGaitRegimeParams(r, GAIT_GRAVITY_REF_MPS2);
      expect(p.regime).toBe(r);
      expect(p.cadenceHz).toBeGreaterThan(0);
      expect(Number.isFinite(p.strideLengthM)).toBe(true);
      expect(p.dutyFactor).toBeGreaterThanOrEqual(0);
      expect(p.dutyFactor).toBeLessThanOrEqual(1);
      expect(p.doubleSupportRatio).toBeGreaterThanOrEqual(0);
      expect(p.doubleSupportRatio).toBeLessThanOrEqual(1);
      expect(p.comBobM).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(p.torsoForwardLeanRad)).toBe(true);
      expect(p.pelvisYawAmpRad).toBeGreaterThanOrEqual(0);
      expect(p.pelvisRollAmpRad).toBeGreaterThanOrEqual(0);
      expect(p.thoracicCounterGain).toBeGreaterThan(0);
      expect(p.armSwingAmpRad).toBeGreaterThanOrEqual(0);
      expect(p.shoulderPhaseOffsetRad).toBeLessThan(p.elbowPhaseOffsetRad);
      expect(p.elbowPhaseOffsetRad).toBeLessThan(p.wristPhaseOffsetRad);
    }
  });

  it('maintains C0 and C1 loop continuity across phase = 0 vs 2π for all 17 regimes', () => {
    const eps = 1e-4;
    const f0 = createEmptyGaitFrame();
    const f2pi = createEmptyGaitFrame();
    const fm = createEmptyGaitFrame();
    const fp = createEmptyGaitFrame();
    const f2piM = createEmptyGaitFrame();
    const f2piP = createEmptyGaitFrame();
    const params = createEmptyGaitParams();

    for (const regime of ALL_GAIT_REGIMES) {
      for (const g of [GRAVITY_TIERS.pelagia, GRAVITY_TIERS.aurelia, GRAVITY_TIERS.sahara]) {
        getGaitRegimeParams(regime, g, params);

        evaluateGaitFrame(f0, params, 0);
        evaluateGaitFrame(f2pi, params, TWO_PI);

        const v0 = extractNumericFields(f0);
        const v2pi = extractNumericFields(f2pi);

        for (let i = 0; i < v0.length; i++) {
          expect(Number.isFinite(v0[i])).toBe(true);
          expect(Number.isFinite(v2pi[i])).toBe(true);
          expect(Math.abs(v0[i] - v2pi[i])).toBeLessThan(1e-6);
        }

        // First derivative continuity across seam (left deriv at 2π-eps vs right deriv at +eps)
        evaluateGaitFrame(fm, params, -eps);
        evaluateGaitFrame(fp, params, eps);
        evaluateGaitFrame(f2piM, params, TWO_PI - eps);
        evaluateGaitFrame(f2piP, params, TWO_PI + eps);

        const vm = extractNumericFields(fm);
        const vp = extractNumericFields(fp);
        const v2piM = extractNumericFields(f2piM);
        const v2piP = extractNumericFields(f2piP);

        for (let i = 0; i < v0.length; i++) {
          const dLeft = (v0[i] - vm[i]) / eps;
          const dRight = (vp[i] - v0[i]) / eps;
          const dSeamLeft = (v2pi[i] - v2piM[i]) / eps;
          const dSeamRight = (v2piP[i] - v2pi[i]) / eps;
          expect(Math.abs(dLeft - dRight)).toBeLessThan(1e-2);
          expect(Math.abs(dSeamLeft - dSeamRight)).toBeLessThan(1e-2);
          expect(Math.abs(dLeft - dSeamRight)).toBeLessThan(1e-2);
        }
      }
    }
  });

  it('has no interior C1 derivative spikes across the full [0, 2π) cycle', () => {
    const samples = 256;
    const h = 1e-4;
    const params = createEmptyGaitParams();
    const fPrev = createEmptyGaitFrame();
    const fMid = createEmptyGaitFrame();
    const fNext = createEmptyGaitFrame();

    for (const regime of ALL_GAIT_REGIMES) {
      getGaitRegimeParams(regime, GAIT_GRAVITY_REF_MPS2, params);
      for (let s = 0; s < samples; s++) {
        const phi = (s / samples) * TWO_PI;
        evaluateGaitFrame(fPrev, params, phi - h);
        evaluateGaitFrame(fMid, params, phi);
        evaluateGaitFrame(fNext, params, phi + h);
        const vp = extractNumericFields(fPrev);
        const vm = extractNumericFields(fMid);
        const vn = extractNumericFields(fNext);
        for (let i = 0; i < vm.length; i++) {
          const dL = (vm[i] - vp[i]) / h;
          const dR = (vn[i] - vm[i]) / h;
          // Bound second-derivative discontinuity (smoothness across stance/swing edges)
          expect(Math.abs(dR - dL)).toBeLessThan(0.25);
        }
      }
    }
  });

  it('scales cadence monotonically with surfaceGravity (Pelagia 0.57g < Aurelia 1.0g < Sahara 1.28g)', () => {
    const gPelagia = GRAVITY_TIERS.pelagia; // 5.60 m/s² (~0.57g)
    const gAurelia = GRAVITY_TIERS.aurelia; // 9.81 m/s² (1.00g)
    const gSahara = GRAVITY_TIERS.sahara;   // 12.60 m/s² (~1.28g)

    for (const regime of ALL_GAIT_REGIMES) {
      if (regime === 'idle') continue;
      const pLow = getGaitRegimeParams(regime, gPelagia);
      const pMid = getGaitRegimeParams(regime, gAurelia);
      const pHigh = getGaitRegimeParams(regime, gSahara);

      expect(pLow.cadenceHz).toBeLessThan(pMid.cadenceHz);
      expect(pMid.cadenceHz).toBeLessThan(pHigh.cadenceHz);

      // Stride length scales inversely for moving regimes (longer floaty strides in low-G)
      if (pMid.strideLengthM > 0) {
        expect(pLow.strideLengthM).toBeGreaterThan(pMid.strideLengthM);
        expect(pMid.strideLengthM).toBeGreaterThan(pHigh.strideLengthM);
      }

      // Vertical bob is taller in lower gravity
      expect(pLow.comBobM).toBeGreaterThan(pMid.comBobM);
      expect(pMid.comBobM).toBeGreaterThan(pHigh.comBobM);
    }

    // Clamp safety outside [5.60, 12.60] and NaN fallback
    expect(getGaitRegimeParams('walk', 1.0).surfaceGravity).toBe(GAIT_GRAVITY_MIN_MPS2);
    expect(getGaitRegimeParams('walk', 40.0).surfaceGravity).toBe(GAIT_GRAVITY_MAX_MPS2);
    expect(getGaitRegimeParams('walk', Number.NaN).surfaceGravity).toBe(GAIT_GRAVITY_REF_MPS2);
  });

  it('produces biomechanically consistent duty factors and double-support ratios', () => {
    const idle = getGaitRegimeParams('idle');
    expect(idle.dutyFactor).toBe(1);
    expect(idle.doubleSupportRatio).toBe(1);

    const walk = getGaitRegimeParams('walk');
    expect(walk.dutyFactor).toBeGreaterThan(0.5);
    expect(walk.dutyFactor).toBeLessThan(0.75);
    expect(walk.doubleSupportRatio).toBeCloseTo(2 * (walk.dutyFactor - 0.5), 6);
    expect(walk.flightPhaseRatio).toBe(0);

    const crouch = getGaitRegimeParams('crouch');
    expect(crouch.dutyFactor).toBeGreaterThan(walk.dutyFactor);
    expect(crouch.doubleSupportRatio).toBeGreaterThan(walk.doubleSupportRatio);

    const jog = getGaitRegimeParams('jog');
    const sprint = getGaitRegimeParams('sprint');
    const bound = getGaitRegimeParams('low_g_bound');
    expect(jog.dutyFactor).toBeLessThan(0.5);
    expect(sprint.dutyFactor).toBeLessThan(jog.dutyFactor);
    expect(bound.dutyFactor).toBeLessThan(sprint.dutyFactor);
    expect(jog.doubleSupportRatio).toBe(0);
    expect(sprint.doubleSupportRatio).toBe(0);
    expect(bound.doubleSupportRatio).toBe(0);
    expect(bound.flightPhaseRatio).toBeGreaterThan(sprint.flightPhaseRatio);

    const swim = getGaitRegimeParams('swim');
    const vine = getGaitRegimeParams('vine_swing');
    expect(swim.dutyFactor).toBe(0);
    expect(vine.dutyFactor).toBe(0);
    expect(swim.doubleSupportRatio).toBe(0);
    expect(vine.doubleSupportRatio).toBe(0);

    // Higher gravity shifts terrestrial duty factor upward (more stance needed)
    expect(getGaitRegimeParams('walk', GRAVITY_TIERS.sahara).dutyFactor).toBeGreaterThan(
      getGaitRegimeParams('walk', GRAVITY_TIERS.pelagia).dutyFactor
    );
  });

  it('exhibits proper shoulder -> elbow -> wrist distal lag timing in evaluated frames', () => {
    const N = 720;
    const frame = createEmptyGaitFrame();

    for (const regime of ALL_GAIT_REGIMES) {
      const p = getGaitRegimeParams(regime, GAIT_GRAVITY_REF_MPS2);
      expect(p.shoulderPhaseOffsetRad).toBe(0);
      expect(p.elbowPhaseOffsetRad).toBeGreaterThan(p.shoulderPhaseOffsetRad);
      expect(p.wristPhaseOffsetRad).toBeGreaterThan(p.elbowPhaseOffsetRad);

      let maxSh = -Infinity;
      let maxEl = -Infinity;
      let maxWr = -Infinity;
      let phaseSh = 0;
      let phaseEl = 0;
      let phaseWr = 0;

      for (let i = 0; i < N; i++) {
        const phi = (i / N) * TWO_PI;
        evaluateGaitFrame(frame, p, phi);

        // Anatomical ROM bounds on elbows & wrists
        expect(frame.leftArm.elbowFlexRad).toBeGreaterThanOrEqual(0);
        expect(frame.leftArm.elbowFlexRad).toBeLessThanOrEqual(MAX_ELBOW_FLEX_RAD + 1e-6);
        expect(frame.rightArm.elbowFlexRad).toBeGreaterThanOrEqual(0);
        expect(frame.rightArm.elbowFlexRad).toBeLessThanOrEqual(MAX_ELBOW_FLEX_RAD + 1e-6);
        expect(Math.abs(frame.leftArm.wristPitchRad)).toBeLessThanOrEqual(MAX_WRIST_PITCH_RAD + 1e-6);
        expect(Math.abs(frame.rightArm.wristPitchRad)).toBeLessThanOrEqual(MAX_WRIST_PITCH_RAD + 1e-6);

        if (frame.rightArm.shoulderSwingRad > maxSh) {
          maxSh = frame.rightArm.shoulderSwingRad;
          phaseSh = phi;
        }
        if (frame.rightArm.elbowFlexRad > maxEl) {
          maxEl = frame.rightArm.elbowFlexRad;
          phaseEl = phi;
        }
        if (frame.rightArm.wristPitchRad > maxWr) {
          maxWr = frame.rightArm.wristPitchRad;
          phaseWr = phi;
        }
      }

      const wrapLag = (a: number, b: number) => {
        let d = (b - a) % TWO_PI;
        if (d < 0) d += TWO_PI;
        return d;
      };

      const elLag = wrapLag(phaseSh, phaseEl);
      const wrLag = wrapLag(phaseEl, phaseWr);
      expect(elLag).toBeGreaterThan(0.15);
      expect(elLag).toBeCloseTo(p.elbowPhaseOffsetRad - p.shoulderPhaseOffsetRad, 1);
      expect(wrLag).toBeGreaterThan(0.15);
      expect(wrLag).toBeCloseTo(p.wristPhaseOffsetRad - p.elbowPhaseOffsetRad, 1);
    }
  });

  it('produces heel-strike -> foot-flat -> toe-off progression and forefoot bias on sprint', () => {
    const walk = getGaitRegimeParams('walk', GAIT_GRAVITY_REF_MPS2);
    const sprint = getGaitRegimeParams('sprint', GAIT_GRAVITY_REF_MPS2);
    const frame = createEmptyGaitFrame();

    // Walking stance sequence
    evaluateGaitFrame(frame, walk, 0.087 * TWO_PI);
    expect(frame.leftFoot.heelStrikeWeight).toBeGreaterThan(0.8);
    expect(frame.leftFoot.footPitchRad).toBeGreaterThan(0.15); // dorsiflexion (toes up)
    expect(frame.leftFoot.toeOffWeight).toBeLessThan(0.05);

    evaluateGaitFrame(frame, walk, 0.31 * TWO_PI);
    expect(frame.leftFoot.footFlatWeight).toBeGreaterThan(0.95);
    expect(Math.abs(frame.leftFoot.footPitchRad)).toBeLessThan(0.02);
    expect(frame.leftFoot.heelLiftY).toBeLessThan(0.002);

    evaluateGaitFrame(frame, walk, 0.52 * TWO_PI);
    expect(frame.leftFoot.toeOffWeight).toBeGreaterThan(0.9);
    expect(frame.leftFoot.footPitchRad).toBeLessThan(-0.35); // plantarflexion (push-off)
    expect(frame.leftFoot.heelLiftY).toBeGreaterThan(0.08);
    expect(frame.leftFoot.toeRollRad).toBeGreaterThan(0.5);

    // Mid-swing clears ground cleanly
    evaluateGaitFrame(frame, walk, 0.81 * TWO_PI);
    expect(frame.leftFoot.stanceWeight).toBe(0);
    expect(frame.leftFoot.liftY).toBeGreaterThan(walk.strideHeightM * 0.9);

    // Sprint uses forefoot strike bias (much flatter initial contact than walk)
    expect(sprint.forefootStrikeBias).toBeGreaterThan(walk.forefootStrikeBias);
    evaluateGaitFrame(frame, sprint, sprint.dutyFactor * 0.14 * TWO_PI);
    const sprintInitialPitch = frame.leftFoot.footPitchRad;
    evaluateGaitFrame(frame, walk, walk.dutyFactor * 0.14 * TWO_PI);
    expect(sprintInitialPitch).toBeLessThan(frame.leftFoot.footPitchRad * 0.2);
  });

  it('produces thoracic counter-rotation opposing pelvis yaw and mirrored wall-run bank rolls', () => {
    const walk = getGaitRegimeParams('walk');
    const frame = createEmptyGaitFrame();
    evaluateGaitFrame(frame, walk, 0.16);
    // At φ = 0.16, left hip is still forward (pelvisYaw < 0), thorax counter-rotates right (thoraxYaw > 0)
    expect(frame.pelvisYawRad).toBeLessThan(0);
    expect(frame.thoraxYawRad).toBeGreaterThan(0);

    const wrL = getGaitRegimeParams('wall_run_left');
    const wrR = getGaitRegimeParams('wall_run_right');
    expect(wrL.torsoRollOffsetRad).toBe(-wrR.torsoRollOffsetRad);
    expect(wrL.torsoRollOffsetRad).not.toBe(0);
  });

  it('models inverted-pendulum walk bob vs spring-mass run bounce and zero-GC out-param reuse', () => {
    const walk = getGaitRegimeParams('walk');
    const jog = getGaitRegimeParams('jog');
    const out = createEmptyGaitFrame();
    const leftFootRef = out.leftFoot;
    const rightArmRef = out.rightArm;

    // Walk: highest at mid-stance (φ = π/2), lowest at double-support (φ = 0)
    evaluateGaitFrame(out, walk, 0);
    const walkLow = out.comBobY;
    const ret = evaluateGaitFrame(out, walk, Math.PI * 0.5);
    const walkHigh = out.comBobY;
    expect(walkHigh).toBeGreaterThan(walkLow);
    expect(ret).toBe(out);
    expect(out.leftFoot).toBe(leftFootRef);
    expect(out.rightArm).toBe(rightArmRef);

    // Jog: lowest at mid-stance (φ = π * duty), highest at mid-flight
    evaluateGaitFrame(out, jog, Math.PI * jog.dutyFactor);
    const jogStanceY = out.comBobY;
    evaluateGaitFrame(out, jog, Math.PI * (jog.dutyFactor + 0.5));
    const jogFlightY = out.comBobY;
    expect(jogFlightY).toBeGreaterThan(jogStanceY);

    // NaN walkPhase safety
    evaluateGaitFrame(out, walk, Number.NaN);
    expect(out.walkPhase).toBe(0);
    expect(Number.isFinite(out.comBobY)).toBe(true);

    // Pose mapping helper
    expect(mapPoseToGaitRegime('walking')).toBe('walk');
    expect(mapPoseToGaitRegime('sprinting', GRAVITY_TIERS.pelagia, true)).toBe('low_g_bound');
    expect(mapPoseToGaitRegime('sprinting', GRAVITY_TIERS.aurelia, false)).toBe('sprint');
    expect(mapPoseToGaitRegime('vine_swing')).toBe('vine_swing');
    expect(mapPoseToGaitRegime('standing_idle')).toBe('idle');
  });
});
