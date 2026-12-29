import { describe, expect, it } from 'vitest';
import {
  COLD_SHIVER_THRESHOLD_C,
  DUST_VISOR_THRESHOLD,
  SLOPE_BRACE_MIN_DEG,
  createExpressiveMotionOutput,
  createExpressiveMotionState,
  resetExpressiveMotionState,
  stepExpressiveMotion,
  triggerLandingImpact,
  type ExpressiveMotionInput,
  type ExpressiveMotionOutput,
} from '../src/pilot/expressiveMotion';

const DT_120 = 1 / 120;
const SHOULDER_X = 0.232;
const SHOULDER_Y = 0.372;
const ARM_MAX_REACH = 0.305 + 0.275;

const G_PELAGIA = 5.6;
const G_AURELIA = 9.81;
const G_SAHARA = 12.6;

function baseInput(overrides: Partial<ExpressiveMotionInput> = {}): ExpressiveMotionInput {
  return {
    forwardSpeedMps: 0,
    lateralSpeedMps: 0,
    yawRad: 0,
    yawRateRadSec: 0,
    grounded: true,
    surfaceGravityMs2: G_AURELIA,
    slopeDeg: 0,
    dustIntensity: 0,
    ashIntensity: 0,
    tempC: 15,
    windSpeedMps: 2,
    headLookTarget: null,
    ...overrides,
  };
}

function assertAllFinite(out: ExpressiveMotionOutput): void {
  const nums: number[] = [
    out.momentumPitchRad,
    out.momentumRollRad,
    out.bankRollRad,
    out.bankPelvisShiftXM,
    out.pivotPhase,
    out.pivotWeight,
    out.pivotPelvisDropM,
    out.pivotPelvisShiftXM,
    out.pivotTorsoPitchRad,
    out.pivotTorsoAnticipationYawRad,
    out.pivotLagFollowThroughYawRad,
    out.pivotHeadLeadYawRad,
    out.pivotBankRollRad,
    out.slopeBraceWeight,
    out.slopeBraceSide,
    out.slopeTorsoPitchRad,
    out.slopeBraceHandTargetSpine.x,
    out.slopeBraceHandTargetSpine.y,
    out.slopeBraceHandTargetSpine.z,
    out.landingSquat,
    out.landingPelvisDropM,
    out.landingTorsoPitchRad,
    out.landingHeadCounterPitchRad,
    out.landingKneeFlexBiasRad,
    out.landingArmFlare,
    out.visorShieldWeight,
    out.visorShieldHeadDuckRad,
    out.visorShieldTorsoTurnRad,
    out.visorShieldHandTargetSpine.x,
    out.visorShieldHandTargetSpine.y,
    out.visorShieldHandTargetSpine.z,
    out.coldHunchWeight,
    out.shoulderElevationOffsetM,
    out.shoulderShiverRad,
    out.coldTorsoHunchPitchRad,
    out.coldArmTuckWeight,
    out.headLookWeight,
    out.headLookYawRad,
    out.headLookPitchRad,
    out.pelvisOffset.x,
    out.pelvisOffset.y,
    out.pelvisOffset.z,
    out.pelvisRotOffset.x,
    out.pelvisRotOffset.y,
    out.pelvisRotOffset.z,
    out.spineRotOffset.x,
    out.spineRotOffset.y,
    out.spineRotOffset.z,
    out.headRotOffset.x,
    out.headRotOffset.y,
    out.headRotOffset.z,
  ];
  for (const n of nums) {
    expect(Number.isFinite(n)).toBe(true);
  }
}

describe('expressiveMotion — start/stop momentum lean', () => {
  it('leans forward on acceleration and counter-leans backward on deceleration', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    // Seed idle
    stepExpressiveMotion(state, baseInput({ forwardSpeedMps: 0 }), out, DT_120);
    expect(out.momentumPitchRad).toBe(0);

    // Accelerate 0 -> 8 m/s over 0.25s (32 m/s² peak ramp)
    let minPitchAccel = 0;
    for (let i = 1; i <= 30; i++) {
      const spd = (i / 30) * 8.0;
      stepExpressiveMotion(state, baseInput({ forwardSpeedMps: spd }), out, DT_120);
      if (out.momentumPitchRad < minPitchAccel) minPitchAccel = out.momentumPitchRad;
    }
    expect(minPitchAccel).toBeLessThan(-0.08);
    expect(out.spineRotOffset.x).toBeLessThan(-0.08);

    // Steady cruise relaxes lean back toward 0
    for (let i = 0; i < 120; i++) {
      stepExpressiveMotion(state, baseInput({ forwardSpeedMps: 8.0 }), out, DT_120);
    }
    expect(Math.abs(out.momentumPitchRad)).toBeLessThan(0.015);

    // Hard stop 8 -> 0 m/s over 0.20s produces backward counter-lean (+pitch)
    let maxPitchDecel = 0;
    for (let i = 1; i <= 30; i++) {
      const spd = Math.max(0, 8.0 * (1 - i / 24));
      stepExpressiveMotion(state, baseInput({ forwardSpeedMps: spd }), out, DT_120);
      if (out.momentumPitchRad > maxPitchDecel) maxPitchDecel = out.momentumPitchRad;
    }
    expect(maxPitchDecel).toBeGreaterThan(0.08);
    expect(out.spineRotOffset.x).toBeGreaterThan(0.04);
  });

  it('produces lateral roll tilt on lateral acceleration impulses without cold-start snap', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    // Cold start already moving must not trigger a fake impulse
    stepExpressiveMotion(state, baseInput({ forwardSpeedMps: 8.0, lateralSpeedMps: 4.0 }), out, DT_120);
    expect(out.momentumPitchRad).toBe(0);
    expect(out.momentumRollRad).toBe(0);

    // Fresh acceleration to the right (+X) tilts top toward +X (negative rotZ)
    resetExpressiveMotionState(state);
    stepExpressiveMotion(state, baseInput({ lateralSpeedMps: 0 }), out, DT_120);
    let minRoll = 0;
    for (let i = 1; i <= 24; i++) {
      stepExpressiveMotion(state, baseInput({ lateralSpeedMps: (i / 24) * 5.0 }), out, DT_120);
      if (out.momentumRollRad < minRoll) minRoll = out.momentumRollRad;
    }
    expect(minRoll).toBeLessThan(-0.04);
  });
});

describe('expressiveMotion — 180° plant-and-pivot choreography', () => {
  it('triggers on velocity-vs-wish reversal with weight-shift drop, anticipation, and lag follow-through', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    // Running forward (-Z) at 7 m/s
    for (let i = 0; i < 10; i++) {
      stepExpressiveMotion(
        state,
        baseInput({ forwardSpeedMps: 7.0, velX: 0, velZ: -7.0, wishDirX: 0, wishDirZ: -1 }),
        out,
        DT_120
      );
    }
    expect(out.pivotActive).toBe(false);

    // Reverse input wish straight backward (+Z)
    stepExpressiveMotion(
      state,
      baseInput({ forwardSpeedMps: 7.0, velX: 0, velZ: -7.0, wishDirX: 0.1, wishDirZ: 1.0 }),
      out,
      DT_120
    );
    expect(out.pivotActive).toBe(true);

    let minPelvisDrop = 0;
    let earlyAnticYaw = 0;
    let lateFollowYaw = 0;
    let peakHeadLead = 0;

    for (let i = 0; i < 90; i++) {
      stepExpressiveMotion(
        state,
        baseInput({ forwardSpeedMps: 4.0, velX: 0, velZ: 3.0, wishDirX: 0, wishDirZ: 1.0 }),
        out,
        DT_120
      );
      if (out.pivotActive) {
        if (out.pivotPelvisDropM < minPelvisDrop) minPelvisDrop = out.pivotPelvisDropM;
        if (out.pivotPhase < 0.35 && Math.abs(out.pivotTorsoAnticipationYawRad) > Math.abs(earlyAnticYaw)) {
          earlyAnticYaw = out.pivotTorsoAnticipationYawRad;
        }
        if (out.pivotPhase > 0.55 && Math.abs(out.pivotLagFollowThroughYawRad) > Math.abs(lateFollowYaw)) {
          lateFollowYaw = out.pivotLagFollowThroughYawRad;
        }
        if (Math.abs(out.pivotHeadLeadYawRad) > Math.abs(peakHeadLead)) {
          peakHeadLead = out.pivotHeadLeadYawRad;
        }
      }
    }

    expect(minPelvisDrop).toBeLessThan(-0.06);
    expect(Math.abs(earlyAnticYaw)).toBeGreaterThan(0.15);
    expect(Math.abs(lateFollowYaw)).toBeGreaterThan(0.08);
    // Anticipation opposes turn direction while follow-through and head lead align with turn direction
    expect(earlyAnticYaw * lateFollowYaw).toBeLessThan(0);
    expect(earlyAnticYaw * peakHeadLead).toBeLessThan(0);
    // Choreography settles cleanly back to 0
    expect(out.pivotActive).toBe(false);
    expect(out.pivotPelvisDropM).toBe(0);
    expect(out.pivotTorsoAnticipationYawRad).toBe(0);
    expect(out.pivotLagFollowThroughYawRad).toBe(0);
  });

  it('triggers via explicit quickTurnTriggered and respects cooldown when held', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    stepExpressiveMotion(state, baseInput({ forwardSpeedMps: 4.0 }), out, DT_120);
    stepExpressiveMotion(
      state,
      baseInput({ forwardSpeedMps: 4.0, quickTurnTriggered: true, pivotDirectionSign: -1 }),
      out,
      DT_120
    );
    expect(out.pivotActive).toBe(true);

    // Hold button down across the entire sequence: must finish without re-triggering
    for (let i = 0; i < 100; i++) {
      stepExpressiveMotion(
        state,
        baseInput({ forwardSpeedMps: 4.0, quickTurnTriggered: true, pivotDirectionSign: -1 }),
        out,
        DT_120
      );
    }
    expect(out.pivotActive).toBe(false);
  });

  it('triggers on rapid signed forwardSpeed flip (+6 -> -2)', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();
    stepExpressiveMotion(state, baseInput({ forwardSpeedMps: 6.0 }), out, DT_120);
    stepExpressiveMotion(state, baseInput({ forwardSpeedMps: -2.0 }), out, DT_120);
    expect(out.pivotActive).toBe(true);
  });
});

describe('expressiveMotion — bank-into-turn roll lean', () => {
  it('banks left on positive yawRate, right on negative yawRate, and scales inversely with gravity', () => {
    const settleBank = (speed: number, yawRate: number, gravity: number): number => {
      const state = createExpressiveMotionState();
      const out = createExpressiveMotionOutput();
      for (let i = 0; i < 120; i++) {
        stepExpressiveMotion(
          state,
          baseInput({ forwardSpeedMps: speed, yawRateRadSec: yawRate, surfaceGravityMs2: gravity }),
          out,
          DT_120
        );
      }
      return out.bankRollRad;
    };

    const leftAurelia = settleBank(7.0, 1.0, G_AURELIA);
    const rightAurelia = settleBank(7.0, -1.0, G_AURELIA);
    const leftPelagia = settleBank(7.0, 1.0, G_PELAGIA);
    const leftSahara = settleBank(7.0, 1.0, G_SAHARA);
    const stationary = settleBank(0, 1.5, G_AURELIA);

    expect(leftAurelia).toBeGreaterThan(0.1);
    expect(rightAurelia).toBeLessThan(-0.1);
    expect(leftAurelia).toBeCloseTo(-rightAurelia, 4);
    expect(stationary).toBe(0);

    // Lower gravity -> deeper bank angle for identical speed & turn rate
    expect(leftPelagia).toBeGreaterThan(leftAurelia);
    expect(leftAurelia).toBeGreaterThan(leftSahara);
  });
});

describe('expressiveMotion — steep-slope hand-brace reach', () => {
  it('stays inactive below 20° and activates at >= 20° on the uphill side within arm reach', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    for (let i = 0; i < 90; i++) {
      stepExpressiveMotion(state, baseInput({ slopeDeg: SLOPE_BRACE_MIN_DEG - 0.5 }), out, DT_120);
    }
    expect(out.slopeBraceActive).toBe(false);
    expect(out.slopeBraceWeight).toBe(0);

    // Exact 20° threshold activates
    for (let i = 0; i < 90; i++) {
      stepExpressiveMotion(state, baseInput({ slopeDeg: SLOPE_BRACE_MIN_DEG, slopeSideSign: -1 }), out, DT_120);
    }
    expect(out.slopeBraceActive).toBe(true);
    expect(out.slopeBraceWeight).toBeGreaterThan(0.05);
    expect(out.slopeBraceSide).toBe(-1);
    expect(out.slopeBraceHandTargetSpine.x).toBeLessThan(0);

    // Steep 38° slope ramps higher and stays strictly inside arm reach from right shoulder
    for (let i = 0; i < 90; i++) {
      stepExpressiveMotion(state, baseInput({ slopeDeg: 38, slopeUpDirLocalX: 0.8 }), out, DT_120);
    }
    expect(out.slopeBraceWeight).toBeGreaterThan(0.8);
    expect(out.slopeBraceSide).toBe(1);
    const dx = out.slopeBraceHandTargetSpine.x - SHOULDER_X;
    const dy = out.slopeBraceHandTargetSpine.y - SHOULDER_Y;
    const dz = out.slopeBraceHandTargetSpine.z;
    expect(Math.hypot(dx, dy, dz)).toBeLessThanOrEqual(ARM_MAX_REACH);

    // Sliding disables hand-brace smoothly
    for (let i = 0; i < 120; i++) {
      stepExpressiveMotion(state, baseInput({ slopeDeg: 38, sliding: true }), out, DT_120);
    }
    expect(out.slopeBraceWeight).toBeLessThan(0.01);
  });
});

describe('expressiveMotion — hard-landing compression squat', () => {
  it('scales peak squat monotonically with |landingVy| and surfaceGravity', () => {
    const peakSquat = (vy: number, gravity: number): number => {
      const state = createExpressiveMotionState();
      const out = createExpressiveMotionOutput();
      stepExpressiveMotion(state, baseInput({ surfaceGravityMs2: gravity }), out, DT_120);
      triggerLandingImpact(state, vy, gravity);
      let peak = 0;
      for (let i = 0; i < 90; i++) {
        stepExpressiveMotion(state, baseInput({ surfaceGravityMs2: gravity }), out, DT_120);
        if (out.landingSquat > peak) peak = out.landingSquat;
      }
      // Recovers back near standing
      expect(out.landingSquat).toBeLessThan(0.08);
      return peak;
    };

    const soft = peakSquat(-3.0, G_AURELIA);
    const med = peakSquat(-7.0, G_AURELIA);
    const hard = peakSquat(-11.0, G_AURELIA);
    expect(soft).toBeGreaterThan(0.02);
    expect(med).toBeGreaterThan(soft);
    expect(hard).toBeGreaterThan(med);

    const pelagia = peakSquat(-8.0, G_PELAGIA);
    const aurelia = peakSquat(-8.0, G_AURELIA);
    const sahara = peakSquat(-8.0, G_SAHARA);
    expect(pelagia).toBeLessThan(aurelia);
    expect(aurelia).toBeLessThan(sahara);
  });

  it('auto-detects airborne-to-grounded touchdown and deduplicates held landingImpulseVy', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    // Airborne falling at -9 m/s
    stepExpressiveMotion(state, baseInput({ grounded: false, velY: -9.0 }), out, DT_120);
    // Touchdown
    stepExpressiveMotion(state, baseInput({ grounded: true, velY: 0 }), out, DT_120);
    let peakDrop = 0;
    let peakCounterPitch = 0;
    for (let i = 0; i < 40; i++) {
      stepExpressiveMotion(state, baseInput({ grounded: true, velY: 0 }), out, DT_120);
      if (out.landingPelvisDropM < peakDrop) peakDrop = out.landingPelvisDropM;
      if (out.landingHeadCounterPitchRad > peakCounterPitch) peakCounterPitch = out.landingHeadCounterPitchRad;
    }
    expect(peakDrop).toBeLessThan(-0.1);
    expect(peakCounterPitch).toBeGreaterThan(0.05);

    // Held constant landingImpulseVy triggers only once and decays cleanly
    const state2 = createExpressiveMotionState();
    const out2 = createExpressiveMotionOutput();
    stepExpressiveMotion(state2, baseInput({ landingImpulseVy: 0 }), out2, DT_120);
    for (let i = 0; i < 180; i++) {
      stepExpressiveMotion(state2, baseInput({ landingImpulseVy: -9.0 }), out2, DT_120);
    }
    expect(out2.landingSquat).toBeLessThan(0.02);
  });
});

describe('expressiveMotion — weather-reactive idles', () => {
  it('stays neutral at or below exact thresholds in Aurelia conditions', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();
    for (let i = 0; i < 120; i++) {
      stepExpressiveMotion(
        state,
        baseInput({ dustIntensity: DUST_VISOR_THRESHOLD, ashIntensity: 0, tempC: COLD_SHIVER_THRESHOLD_C }),
        out,
        DT_120
      );
    }
    expect(out.visorShieldActive).toBe(false);
    expect(out.visorShieldWeight).toBe(0);
    expect(out.coldShiverActive).toBe(false);
    expect(out.coldHunchWeight).toBe(0);
    expect(out.shoulderElevationOffsetM).toBe(0);
  });

  it('raises visor shield arm in Sahara dust and stronger in Vulcan ash', () => {
    const runWeather = (dust: number, ash: number, tempC: number, wind: number): ExpressiveMotionOutput => {
      const state = createExpressiveMotionState();
      const out = createExpressiveMotionOutput();
      for (let i = 0; i < 180; i++) {
        stepExpressiveMotion(
          state,
          baseInput({ dustIntensity: dust, ashIntensity: ash, tempC, windSpeedMps: wind }),
          out,
          DT_120
        );
      }
      return out;
    };

    const sahara = runWeather(0.54, 0.0, 44, 12);
    const vulcan = runWeather(0.56, 0.88, 52, 10);

    expect(sahara.visorShieldActive).toBe(true);
    expect(sahara.visorShieldWeight).toBeGreaterThan(0.35);
    expect(sahara.coldShiverActive).toBe(false);

    expect(vulcan.visorShieldActive).toBe(true);
    expect(vulcan.visorShieldWeight).toBeGreaterThan(sahara.visorShieldWeight);
    expect(vulcan.coldShiverActive).toBe(false);

    // Shield hand target is reachable from left shoulder (-0.232, 0.372, 0)
    const dx = sahara.visorShieldHandTargetSpine.x - -SHOULDER_X;
    const dy = sahara.visorShieldHandTargetSpine.y - SHOULDER_Y;
    const dz = sahara.visorShieldHandTargetSpine.z;
    expect(Math.hypot(dx, dy, dz)).toBeLessThanOrEqual(ARM_MAX_REACH);
  });

  it('activates shoulder hunch and oscillating shiver tremor in Borealis sub-zero (-14°C)', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    let minShiver = Infinity;
    let maxShiver = -Infinity;
    for (let i = 0; i < 240; i++) {
      stepExpressiveMotion(
        state,
        baseInput({ dustIntensity: 0, tempC: -14, windSpeedMps: 8 }),
        out,
        DT_120
      );
      if (i > 120) {
        if (out.shoulderShiverRad < minShiver) minShiver = out.shoulderShiverRad;
        if (out.shoulderShiverRad > maxShiver) maxShiver = out.shoulderShiverRad;
      }
    }

    expect(out.coldShiverActive).toBe(true);
    expect(out.visorShieldActive).toBe(false);
    expect(out.coldHunchWeight).toBeGreaterThan(0.4);
    expect(out.shoulderElevationOffsetM).toBeGreaterThan(0.01);
    expect(minShiver).toBeLessThan(-0.002);
    expect(maxShiver).toBeGreaterThan(0.002);
  });
});

describe('expressiveMotion — helmet gaze-track', () => {
  it('tracks targets left/right and up/down respecting yaw, clamps limits, and fades rear targets', () => {
    const track = (
      target: { x: number; y: number; z: number },
      yawRad = 0,
      pilotPos = { x: 0, y: 0, z: 0 }
    ): ExpressiveMotionOutput => {
      const state = createExpressiveMotionState();
      const out = createExpressiveMotionOutput();
      for (let i = 0; i < 120; i++) {
        stepExpressiveMotion(
          state,
          baseInput({ yawRad, pilotWorldPos: pilotPos, headLookTarget: target }),
          out,
          DT_120
        );
      }
      return out;
    };

    const leftHigh = track({ x: -6, y: 5, z: -10 });
    expect(leftHigh.headLookActive).toBe(true);
    expect(leftHigh.headLookYawRad).toBeGreaterThan(0.2);
    expect(leftHigh.headLookPitchRad).toBeGreaterThan(0.1);

    const rightLow = track({ x: 6, y: 0, z: -10 });
    expect(rightLow.headLookYawRad).toBeLessThan(-0.2);
    expect(rightLow.headLookPitchRad).toBeLessThan(-0.05);

    // Facing right (-PI/2 faces +X): target at (+10, 1.62, -4) is ahead-left!
    const turned = track({ x: 10, y: 1.62, z: -4 }, -Math.PI / 2);
    expect(turned.headLookYawRad).toBeGreaterThan(0.15);

    // Target directly behind (+Z when yaw = 0) fades cleanly to 0
    const rear = track({ x: 0, y: 1.62, z: 12 });
    expect(rear.headLookWeight).toBeLessThan(0.01);
    expect(Math.abs(rear.headLookYawRad)).toBeLessThan(0.01);

    // Target straight overhead stays within anatomical clamps
    const extreme = track({ x: -20, y: 80, z: -2 });
    expect(Math.abs(extreme.headLookYawRad)).toBeLessThanOrEqual(0.851);
    expect(extreme.headLookPitchRad).toBeLessThanOrEqual(0.521);

    // Target inside minimum radius does not blow up
    const close = track({ x: 0.05, y: 1.62, z: -0.05 });
    expect(close.headLookWeight).toBe(0);
    assertAllFinite(close);
  });
});

describe('expressiveMotion — smooth blending & NaN immunity', () => {
  it('blends smoothly with zero single-tick snaps under abrupt state transitions', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    stepExpressiveMotion(state, baseInput(), out, DT_120);
    let prevPelvisY = out.pelvisOffset.y;
    let prevSpineX = out.spineRotOffset.x;
    let prevSpineZ = out.spineRotOffset.z;
    let prevHeadY = out.headRotOffset.y;

    let maxDPelvisY = 0;
    let maxDSpineX = 0;
    let maxDSpineZ = 0;
    let maxDHeadY = 0;

    for (let i = 1; i <= 240; i++) {
      let input: ExpressiveMotionInput;
      if (i < 40) {
        input = baseInput({ forwardSpeedMps: 8.5, yawRateRadSec: 1.2, slopeDeg: 35, dustIntensity: 0.7 });
      } else if (i < 80) {
        input = baseInput({
          forwardSpeedMps: 0,
          yawRateRadSec: -1.5,
          slopeDeg: 0,
          tempC: -18,
          headLookTarget: { x: -8, y: 3, z: -8 },
          quickTurnTriggered: i === 42,
        });
      } else if (i === 85) {
        input = baseInput({ landingImpulseVy: -12.0, surfaceGravityMs2: G_SAHARA });
      } else {
        input = baseInput({
          forwardSpeedMps: 5.0,
          headLookTarget: i < 140 ? { x: 8, y: 1, z: -8 } : null,
          dustIntensity: 0.0,
          tempC: 20,
        });
      }

      stepExpressiveMotion(state, input, out, DT_120);
      assertAllFinite(out);

      maxDPelvisY = Math.max(maxDPelvisY, Math.abs(out.pelvisOffset.y - prevPelvisY));
      maxDSpineX = Math.max(maxDSpineX, Math.abs(out.spineRotOffset.x - prevSpineX));
      maxDSpineZ = Math.max(maxDSpineZ, Math.abs(out.spineRotOffset.z - prevSpineZ));
      maxDHeadY = Math.max(maxDHeadY, Math.abs(out.headRotOffset.y - prevHeadY));

      prevPelvisY = out.pelvisOffset.y;
      prevSpineX = out.spineRotOffset.x;
      prevSpineZ = out.spineRotOffset.z;
      prevHeadY = out.headRotOffset.y;
    }

    // Strict per-frame continuity bounds at 120 Hz (zero snap spikes)
    expect(maxDPelvisY).toBeLessThan(0.05);
    expect(maxDSpineX).toBeLessThan(0.08);
    expect(maxDSpineZ).toBeLessThan(0.05);
    expect(maxDHeadY).toBeLessThan(0.08);
  });

  it('survives NaN, Infinity, extreme velocities, invalid gravity, and bad dt with zero NaN outputs', () => {
    const state = createExpressiveMotionState();
    const out = createExpressiveMotionOutput();

    const hostileInputs: Array<[ExpressiveMotionInput, number]> = [
      [
        {
          forwardSpeedMps: Number.NaN,
          lateralSpeedMps: Number.POSITIVE_INFINITY,
          velX: Number.NEGATIVE_INFINITY,
          velY: Number.NaN,
          velZ: Number.NaN,
          wishDirX: Number.NaN,
          wishDirZ: Number.POSITIVE_INFINITY,
          yawRad: Number.NaN,
          yawRateRadSec: Number.POSITIVE_INFINITY,
          grounded: true,
          surfaceGravityMs2: Number.NaN,
          landingImpulseVy: Number.NEGATIVE_INFINITY,
          slopeDeg: Number.NaN,
          slopeSideSign: Number.NaN,
          dustIntensity: Number.NaN,
          ashIntensity: Number.POSITIVE_INFINITY,
          tempC: Number.NEGATIVE_INFINITY,
          windSpeedMps: Number.NaN,
          pilotWorldPos: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
          headLookTarget: { x: Number.POSITIVE_INFINITY, y: Number.NaN, z: -10 },
          headLookWeight: Number.NaN,
          simTimeSec: Number.NaN,
        },
        DT_120,
      ],
      [baseInput({ surfaceGravityMs2: -99, forwardSpeedMps: 9999 }), 5.0],
      [baseInput({ surfaceGravityMs2: 0, forwardSpeedMps: -9999 }), -2.0],
      [baseInput({ forwardSpeedMps: 4.0 }), Number.NaN],
      [baseInput({ forwardSpeedMps: 4.0 }), 0],
    ];

    for (const [inp, dt] of hostileInputs) {
      stepExpressiveMotion(state, inp, out, dt);
      assertAllFinite(out);
    }
    triggerLandingImpact(state, Number.NaN, Number.NaN);
    stepExpressiveMotion(state, baseInput(), out, DT_120);
    assertAllFinite(out);
  });
});
