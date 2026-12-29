import { describe, expect, it } from 'vitest';
import {
  BASE_HEAD_Y,
  BASE_HEAD_Z,
  ON_FOOT_BASE_FOV_DEG,
  ON_FOOT_COMFORT_ROLL_CANT_RAD,
  ON_FOOT_COMFORT_ROLL_DIP_RAD,
  ON_FOOT_FOV_PUNCH_DECAY_SEC,
  ON_FOOT_MAX_CANT_RATE_RAD_S,
  ON_FOOT_MAX_FOV_DEG,
  ON_FOOT_MAX_VERTICAL_BOB_M,
  ON_FOOT_ROLL_DURATION_SEC,
  ON_FOOT_STANDING_EYE_HEIGHT_M,
  createOnFootHeadOutput,
  createOnFootHeadState,
  createPilotHeadState,
  resetOnFootHeadState,
  rotateBinauralPan,
  stepOnFootHeadKinematics,
  stepPilotHeadKinematics,
  type OnFootHeadInput,
} from '../src/cockpit/headKinematics';
import {
  createEmptyGaitFrame,
  createEmptyGaitParams,
  evaluateGaitFrame,
  getGaitRegimeParams,
} from '../src/pilot/gaitBiomechanics';

const DEG = Math.PI / 180;

function makeInput(overrides: Partial<OnFootHeadInput> = {}): OnFootHeadInput {
  return {
    speedMs: 0,
    walkPhase: 0,
    grounded: true,
    bodyYawRad: 0,
    lookYawRad: 0,
    lookPitchRad: 0,
    ...overrides,
  };
}

describe('On-Foot 1P Head Kinematics (Mirror\'s Edge anti-nausea)', () => {
  it('1. VOR-damped vertical stride bob matches walk (0.004–0.008 m) & sprint (0.010–0.024 m, <= 0.025 m) synced to walkPhase', () => {
    const dt = 1 / 120;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    // Warm up walk bob to steady state
    let minWalkY = Infinity;
    let maxWalkY = -Infinity;
    let phase = 0;
    for (let i = 0; i < 240; i++) {
      phase += dt * 7.5;
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 4.0, walkPhase: phase, grounded: true }), dt);
      if (i >= 120) {
        if (out.bobOffsetY < minWalkY) minWalkY = out.bobOffsetY;
        if (out.bobOffsetY > maxWalkY) maxWalkY = out.bobOffsetY;
      }
    }
    const walkHalfAmp = Math.max(Math.abs(minWalkY), Math.abs(maxWalkY));
    const walkP2P = maxWalkY - minWalkY;
    expect(walkHalfAmp).toBeGreaterThanOrEqual(0.0039);
    expect(walkHalfAmp).toBeLessThanOrEqual(0.008);
    expect(walkP2P).toBeGreaterThanOrEqual(0.004);
    expect(walkP2P).toBeLessThanOrEqual(0.0081);

    // Phase sync check: lowest at walkPhase = 0 (heel strike), highest at walkPhase = PI/2 (mid-stance)
    stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 4.0, walkPhase: 0, grounded: true }), 0);
    const lowBob = out.bobOffsetY;
    const lowPitch = out.pitchRad;
    stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 4.0, walkPhase: Math.PI / 2, grounded: true }), 0);
    const highBob = out.bobOffsetY;
    const highPitch = out.pitchRad;
    expect(highBob).toBeGreaterThan(lowBob);
    // VOR counter-pitch opposes vertical bob to stabilize horizon
    expect(highPitch).toBeLessThan(lowPitch);
    // Lateral sway synced to sin(walkPhase)
    expect(out.offsetX).toBeGreaterThan(0);

    // Sprint bob at max speed + max Flow: strictly in 0.010–0.024 m and <= 0.025 m
    resetOnFootHeadState(state);
    let minSprintY = Infinity;
    let maxSprintY = -Infinity;
    phase = 0;
    for (let i = 0; i < 240; i++) {
      phase += dt * 11.0;
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({ speedMs: 13.5, isSprinting: true, flowFactor: 1.0, walkPhase: phase, grounded: true }),
        dt
      );
      if (i >= 120) {
        if (out.bobOffsetY < minSprintY) minSprintY = out.bobOffsetY;
        if (out.bobOffsetY > maxSprintY) maxSprintY = out.bobOffsetY;
        expect(Math.abs(out.bobOffsetY)).toBeLessThanOrEqual(ON_FOOT_MAX_VERTICAL_BOB_M);
      }
    }
    const sprintHalfAmp = Math.max(Math.abs(minSprintY), Math.abs(maxSprintY));
    const sprintP2P = maxSprintY - minSprintY;
    expect(sprintHalfAmp).toBeGreaterThanOrEqual(0.010);
    expect(sprintHalfAmp).toBeLessThanOrEqual(0.024);
    expect(sprintP2P).toBeGreaterThanOrEqual(0.010);
    expect(sprintP2P).toBeLessThanOrEqual(0.0245);
    expect(sprintP2P).toBeLessThanOrEqual(ON_FOOT_MAX_VERTICAL_BOB_M);

    // Idle respiration reuses breathPhase progression
    resetOnFootHeadState(state);
    const p0 = out.breathPhase;
    for (let i = 0; i < 60; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 0, grounded: true, breathRateHz: 0.5 }), 1 / 60);
    }
    expect(out.breathPhase).not.toBe(p0);
    expect(out.breathPhase).toBeGreaterThan(2.5);
    expect(out.breathPhase).toBeLessThan(3.8);

    // Swimming and airborne suppress ground stride bob
    for (let i = 0; i < 120; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 6.0, grounded: false, isSwimming: true, walkPhase: i * 0.2 }), dt);
    }
    expect(Math.abs(out.bobOffsetY)).toBeLessThan(0.0025);
  });

  it('2. Wall-run horizon cant stays in 8°–14° (0.14–0.244 rad) with angular rate capped <= 120°/s (2.09 rad/s)', () => {
    const dt = 1 / 120;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    let prevRoll = 0;
    let maxRate = 0;
    // Right wall (+1) -> tilt head left (+rollRad)
    for (let i = 0; i < 120; i++) {
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({ speedMs: 8.8, grounded: false, wallRunSide: 1, flowFactor: 0.4, walkPhase: i * 0.12 }),
        dt
      );
      const rate = Math.abs(out.rollRad - prevRoll) / dt;
      if (rate > maxRate) maxRate = rate;
      prevRoll = out.rollRad;
    }
    expect(out.rollRad).toBeGreaterThanOrEqual(8 * DEG);
    expect(out.rollRad).toBeLessThanOrEqual(14 * DEG);
    expect(out.rollRad).toBeGreaterThanOrEqual(0.14);
    expect(out.rollRad).toBeLessThanOrEqual(0.244);

    // Abrupt wall-to-wall flip (+1 -> -1) must remain strictly <= 120°/s (2.09 rad/s)
    for (let i = 0; i < 120; i++) {
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({ speedMs: 12.0, grounded: false, wallRunSide: -1, flowFactor: 1.0, walkPhase: i * 0.12 }),
        dt
      );
      const rate = Math.abs(out.rollRad - prevRoll) / dt;
      if (rate > maxRate) maxRate = rate;
      prevRoll = out.rollRad;
    }
    expect(out.rollRad).toBeLessThanOrEqual(-8 * DEG);
    expect(out.rollRad).toBeGreaterThanOrEqual(-14 * DEG);
    expect(maxRate).toBeLessThanOrEqual(120 * DEG);
    expect(maxRate).toBeLessThanOrEqual(2.09);
    expect(maxRate).toBeGreaterThan(0.5);
    expect(ON_FOOT_MAX_CANT_RATE_RAD_S).toBeLessThanOrEqual(2.09);
  });

  it('3. Slide smoothly drops eye height into 0.72–0.82 m with subtle cant and recovers cleanly to 1.62 m', () => {
    const dt = 1 / 120;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    let minEyeM = Infinity;
    for (let i = 0; i < 120; i++) {
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({ speedMs: 9.0, grounded: true, isSliding: true, slideCantSign: 1 }),
        dt
      );
      if (out.eyeHeightM < minEyeM) minEyeM = out.eyeHeightM;
    }
    expect(out.eyeHeightM).toBeGreaterThanOrEqual(0.72);
    expect(out.eyeHeightM).toBeLessThanOrEqual(0.82);
    expect(minEyeM).toBeGreaterThanOrEqual(0.72);
    expect(out.eyeOffsetY).toBeCloseTo(out.eyeHeightM - ON_FOOT_STANDING_EYE_HEIGHT_M, 5);
    expect(out.eyeOffsetY).toBeLessThan(-0.8);
    expect(out.rollRad).toBeGreaterThan(0.04);
    expect(out.rollRad).toBeLessThan(0.12);

    // Stand back up
    for (let i = 0; i < 150; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 4.0, grounded: true, isSliding: false }), dt);
    }
    expect(out.eyeHeightM).toBeCloseTo(ON_FOOT_STANDING_EYE_HEIGHT_M, 2);
    expect(Math.abs(out.rollRad)).toBeLessThan(0.005);
  });

  it('4. Comfort Roll (default) stays <= 68° dipped pitch (-1.187 rad) with ±18° cant and zero inversion', () => {
    const dt = 1 / 120;
    for (const dir of [1, -1] as const) {
      const state = createOnFootHeadState();
      const out = createOnFootHeadOutput();
      let minPitch = 0;
      let peakAbsCant = 0;
      let prevCant = 0;
      let maxCantRate = 0;

      for (let i = 0; i < 90; i++) {
        stepOnFootHeadKinematics(
          state,
          out,
          makeInput({ speedMs: 8.5, grounded: true, rollActive: true, rollDirection: dir }),
          dt
        );
        if (out.rollPitchOffsetRad < minPitch) minPitch = out.rollPitchOffsetRad;
        if (Math.abs(out.rollRad) > peakAbsCant) peakAbsCant = Math.abs(out.rollRad);
        const rate = Math.abs(out.rollRad - prevCant) / dt;
        if (rate > maxCantRate) maxCantRate = rate;
        prevCant = out.rollRad;
        expect(out.rollInverted).toBe(false);
        expect(out.rollPitchOffsetRad).toBeGreaterThanOrEqual(-68 * DEG);
        expect(out.rollPitchOffsetRad).toBeGreaterThanOrEqual(-1.187);
      }
      expect(minPitch).toBeCloseTo(-ON_FOOT_COMFORT_ROLL_DIP_RAD, 2);
      expect(minPitch).toBeLessThan(-1.0);
      expect(peakAbsCant).toBeCloseTo(ON_FOOT_COMFORT_ROLL_CANT_RAD, 2);
      expect(peakAbsCant).toBeLessThanOrEqual(18 * DEG + 1e-4);
      expect(maxCantRate).toBeLessThanOrEqual(120 * DEG);
      // Returns cleanly to upright at end of roll
      expect(Math.abs(out.rollPitchOffsetRad)).toBeLessThan(1e-4);
      expect(Math.abs(out.rollRad)).toBeLessThan(0.01);
    }
  });

  it('5. Veteran 360° Roll smoothly completes full pitch tuck with <= 0.18 s inverted dwell', () => {
    const dt = 1 / 120;
    // Test default duration AND oversized duration (which must clamp so inverted dwell stays <= 0.18 s)
    for (const requestedDur of [ON_FOOT_ROLL_DURATION_SEC, 2.0]) {
      const state = createOnFootHeadState();
      const out = createOnFootHeadOutput();
      let minPitch = 0;
      let invertedFrames = 0;
      let maxPitchStep = 0;
      let prevPitch = 0;
      let sawActive = false;

      for (let i = 0; i < 110; i++) {
        stepOnFootHeadKinematics(
          state,
          out,
          makeInput({
            speedMs: 8.5,
            grounded: true,
            rollActive: true,
            veteranRoll: true,
            rollDurationSec: requestedDur,
          }),
          dt
        );
        if (out.rollPitchOffsetRad < -0.1) sawActive = true;
        if (out.rollPitchOffsetRad < minPitch) minPitch = out.rollPitchOffsetRad;
        if (out.rollInverted) invertedFrames++;
        if (sawActive && out.rollPitchOffsetRad < -0.05) {
          const step = Math.abs(out.rollPitchOffsetRad - prevPitch);
          if (step > maxPitchStep) maxPitchStep = step;
        }
        prevPitch = out.rollPitchOffsetRad;
      }

      const invertedDwellSec = invertedFrames * dt;
      expect(minPitch).toBeLessThan(-Math.PI * 1.9);
      expect(minPitch).toBeGreaterThanOrEqual(-Math.PI * 2 - 1e-4);
      expect(invertedDwellSec).toBeGreaterThan(0.08);
      expect(invertedDwellSec).toBeLessThanOrEqual(0.18);
      // Smooth continuous pitch progression (no teleport snap into inversion)
      expect(maxPitchStep / dt).toBeLessThan(26);
      // Settles cleanly back to 0 without unwinding backward
      expect(out.rollInverted).toBe(false);
      expect(out.rollPitchOffsetRad).toBe(0);
    }
  });

  it('6. Landing compression shock scales strictly with impact vy and surfaceGravity', () => {
    const dt = 1 / 120;
    const measurePeakDrop = (vy: number, gravity: number): number => {
      const state = createOnFootHeadState();
      const out = createOnFootHeadOutput();
      let minOffset = 0;
      for (let i = 0; i < 90; i++) {
        stepOnFootHeadKinematics(
          state,
          out,
          makeInput({
            grounded: true,
            landingImpactVy: i === 0 ? vy : 0,
            surfaceGravity: gravity,
          }),
          dt
        );
        if (out.impactOffsetY < minOffset) minOffset = out.impactOffsetY;
      }
      // Recovers cleanly back toward 0
      expect(Math.abs(out.impactOffsetY)).toBeLessThan(0.005);
      return -minOffset;
    };

    const soft = measurePeakDrop(-4.0, 9.81);
    const hard = measurePeakDrop(-10.0, 9.81);
    const heavy = measurePeakDrop(-14.0, 9.81);
    expect(soft).toBeGreaterThan(0.015);
    expect(hard).toBeGreaterThan(soft * 1.5);
    expect(heavy).toBeGreaterThan(hard * 1.15);

    const pelagia = measurePeakDrop(-10.0, 5.60);
    const aurelia = measurePeakDrop(-10.0, 9.81);
    const sahara = measurePeakDrop(-10.0, 12.60);
    expect(pelagia).toBeLessThan(aurelia);
    expect(sahara).toBeGreaterThan(aurelia);
  });

  it('7. Dynamic FOV kick: base 86°, Flow +4°..+10° (<= 100°), vault/wall-kick punch +2.5°..+4.0° decaying over ~0.35 s', () => {
    const dt = 1 / 60;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    // Base idle FOV = 86°
    stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 0, flowFactor: 0 }), dt);
    expect(out.fovDeg).toBeCloseTo(ON_FOOT_BASE_FOV_DEG, 4);

    // Low Flow (~0.05) -> >= +4° above base once settled
    for (let i = 0; i < 60; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 11.5, flowFactor: 0.05 }), dt);
    }
    expect(out.fovDeg - ON_FOOT_BASE_FOV_DEG).toBeGreaterThanOrEqual(4.0);
    expect(out.fovDeg - ON_FOOT_BASE_FOV_DEG).toBeLessThanOrEqual(10.0);

    // Full Flow (1.0) -> +10° above base (96°)
    for (let i = 0; i < 90; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 13.5, flowFactor: 1.0 }), dt);
    }
    expect(out.fovDeg).toBeCloseTo(96.0, 2);

    // Vault/wall-kick micro-punch at full Flow hits 100° hard cap and never exceeds it
    stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 13.5, flowFactor: 1.0, vaultKickPulse: 1.0 }), dt);
    expect(out.fovDeg).toBeLessThanOrEqual(ON_FOOT_MAX_FOV_DEG);
    expect(out.fovDeg).toBeCloseTo(100.0, 2);

    // Isolated punch from base 86° hits +2.5°..+4.0° and decays completely over ~0.35 s
    resetOnFootHeadState(state);
    stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 6.0, flowFactor: 0, vaultKickPulse: 0.5 }), dt);
    const punchPeak = out.fovDeg - ON_FOOT_BASE_FOV_DEG;
    expect(punchPeak).toBeGreaterThanOrEqual(2.5);
    expect(punchPeak).toBeLessThanOrEqual(4.0);

    // Mid-decay (~0.175 s)
    const halfSteps = Math.round((ON_FOOT_FOV_PUNCH_DECAY_SEC * 0.5) / dt);
    for (let i = 0; i < halfSteps; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 6.0, flowFactor: 0, vaultKickPulse: 0 }), dt);
    }
    const midPunch = out.fovDeg - ON_FOOT_BASE_FOV_DEG;
    expect(midPunch).toBeGreaterThan(0.2);
    expect(midPunch).toBeLessThan(punchPeak * 0.5);

    // Complete decay after ~0.35 s
    for (let i = 0; i < halfSteps + 4; i++) {
      stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 6.0, flowFactor: 0, vaultKickPulse: 0 }), dt);
    }
    expect(out.fovDeg).toBeCloseTo(ON_FOOT_BASE_FOV_DEG, 4);
  });

  it('8. Emits live totalHeadYawRad and orthonormal rotateBinauralPan forward/right for journeymanAudio', () => {
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    // Source dead ahead (0, +1); turn body +30° left and head +15° left -> +45° total left
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({
        bodyYawRad: 30 * DEG,
        lookYawRad: 15 * DEG,
        soundRight: 0,
        soundForward: 1,
      }),
      1 / 60
    );
    expect(out.totalHeadYawRad).toBeCloseTo(45 * DEG, 5);
    expect(out.yawRad).toBeCloseTo(out.totalHeadYawRad, 6);
    expect(out.binauralRight).toBeCloseTo(rotateBinauralPan(0, 1, out.totalHeadYawRad, 1.0), 6);
    expect(out.binauralRight).toBeCloseTo(Math.SQRT1_2, 4);
    expect(out.binauralForward).toBeCloseTo(Math.SQRT1_2, 4);
    expect(out.binauralPan).toBeCloseTo(Math.SQRT1_2, 4);
    expect(Math.hypot(out.binauralRight, out.binauralForward)).toBeCloseTo(1.0, 5);

    // Port source (-1, 0) while looking +90° left centers at 0 with forward = +1
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({
        bodyYawRad: Math.PI * 0.75,
        lookYawRad: -Math.PI * 0.25,
        soundRight: -1,
        soundForward: 0,
      }),
      1 / 60
    );
    expect(out.binauralRight).toBeCloseTo(0, 5);
    expect(out.binauralForward).toBeCloseTo(1, 5);
    expect(out.binauralPan).toBeCloseTo(0, 5);

    // Wrap across ±PI cleanly
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({
        bodyYawRad: Math.PI - 0.1,
        lookYawRad: 0.3,
        soundRight: 0,
        soundForward: 1,
      }),
      1 / 60
    );
    expect(out.totalHeadYawRad).toBeGreaterThanOrEqual(-Math.PI);
    expect(out.totalHeadYawRad).toBeLessThanOrEqual(Math.PI);
    expect(out.totalHeadYawRad).toBeCloseTo(-Math.PI + 0.2, 5);
  });

  it('9. Zero-GC out-param reuse, zero-NaN stability under corrupted state/inputs, and aircraft headKinematics untouched', () => {
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();
    const ret = stepOnFootHeadKinematics(state, out, makeInput({ speedMs: 5, walkPhase: 1 }), 1 / 60);
    expect(ret).toBe(out);

    // Corrupt every state field and input with NaN/Infinity
    state.eyeHeightM = Number.NaN;
    state.eyeHeightVel = Number.POSITIVE_INFINITY;
    state.impactOffsetY = Number.NaN;
    state.impactVelY = Number.NEGATIVE_INFINITY;
    state.impactPitchRad = Number.NaN;
    state.impactPitchVel = Number.NaN;
    state.cantRad = Number.POSITIVE_INFINITY;
    state.bobOffsetY = Number.NaN;
    state.bobOffsetX = Number.NaN;
    state.bobPitchRad = Number.NaN;
    state.bobAmpSmooth = Number.NaN;
    state.bobBlend = Number.NaN;
    state.breathPhase = Number.NaN;
    state.rollTimerSec = Number.NaN;
    state.rollPitchRad = Number.NaN;
    state.rollCantRad = Number.NaN;
    state.flowFovBoostDeg = Number.NaN;
    state.fovPunchPeakDeg = Number.NaN;
    state.fovPunchTimerSec = Number.NaN;
    state.prevLandingImpactSpeed = Number.NaN;
    state.prevLandingEventSeq = Number.NaN;
    state.prevVaultKickPulse = Number.NaN;

    stepOnFootHeadKinematics(
      state,
      out,
      {
        speedMs: Number.NaN,
        walkPhase: Number.POSITIVE_INFINITY,
        grounded: true,
        wallRunSide: Number.NaN,
        slideCantSign: Number.NaN,
        rollActive: true,
        rollProgress: Number.NaN,
        rollDurationSec: Number.NaN,
        rollDirection: Number.NaN,
        landingImpactVy: Number.NEGATIVE_INFINITY,
        landingEventSeq: Number.NaN,
        dutyFactor: Number.NaN,
        surfaceGravity: Number.NaN,
        flowFactor: Number.NaN,
        vaultKickPulse: Number.NaN,
        breathRateHz: Number.NaN,
        bodyYawRad: Number.NaN,
        lookYawRad: Number.NaN,
        lookPitchRad: Number.NaN,
        soundRight: Number.NaN,
        soundForward: Number.POSITIVE_INFINITY,
      },
      Number.NaN
    );

    for (const [k, v] of Object.entries(out)) {
      if (typeof v === 'number') {
        expect(Number.isFinite(v), `out.${k} must be finite`).toBe(true);
      }
    }
    expect(out.fovDeg).toBeGreaterThanOrEqual(ON_FOOT_BASE_FOV_DEG);
    expect(out.fovDeg).toBeLessThanOrEqual(ON_FOOT_MAX_FOV_DEG);

    // Aircraft headKinematics baseline sanity
    const airState = createPilotHeadState();
    stepPilotHeadKinematics(airState, {
      gLoad: 1,
      longAccelG: 0,
      bankRad: 0,
      rollCmd: 0,
      yawCmd: 0,
      alphaRad: 0,
      betaRad: 0,
      buffet: 0,
      rotorTurbulence: 0,
      targetGlanceYaw: 0,
      targetHeadLookYaw: 0,
      targetHeadLookPitch: 0,
      dt: 1 / 60,
      simTime: 0,
    });
    expect(airState.camY).toBeCloseTo(BASE_HEAD_Y, 5);
    expect(airState.camZ).toBeCloseTo(BASE_HEAD_Z, 5);
  });

  it('10. Sprint bob phase aligns with gaitBiomechanics comBobY when dutyFactor is supplied', () => {
    const dt = 1 / 120;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();
    const gp = createEmptyGaitParams();
    getGaitRegimeParams('sprint', 9.81, gp);
    const gf = createEmptyGaitFrame();

    // Warm up sprint bob amplitude
    for (let i = 0; i < 180; i++) {
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({
          speedMs: 8.8,
          isSprinting: true,
          dutyFactor: gp.dutyFactor,
          walkPhase: i * 0.08,
          grounded: true,
        }),
        dt
      );
    }

    // Verify exact phase correlation across the full [0, 2π) sprint cycle
    let dot = 0;
    let normHead = 0;
    let normGait = 0;
    for (let k = 0; k < 64; k++) {
      const phi = (k / 64) * Math.PI * 2;
      evaluateGaitFrame(gf, gp, phi);
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({
          speedMs: 8.8,
          isSprinting: true,
          dutyFactor: gp.dutyFactor,
          walkPhase: phi,
          grounded: true,
        }),
        0
      );
      dot += out.bobOffsetY * gf.comBobY;
      normHead += out.bobOffsetY * out.bobOffsetY;
      normGait += gf.comBobY * gf.comBobY;
    }
    const corr = dot / Math.sqrt(normHead * normGait);
    expect(corr).toBeGreaterThan(0.999);

    // Explicitly check mid-stance trough (phi = pi * duty) vs flight crest (+pi/2)
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({
        speedMs: 8.8,
        isSprinting: true,
        dutyFactor: gp.dutyFactor,
        walkPhase: Math.PI * gp.dutyFactor,
        grounded: true,
      }),
      0
    );
    const troughY = out.bobOffsetY;
    const troughPitch = out.pitchRad;
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({
        speedMs: 8.8,
        isSprinting: true,
        dutyFactor: gp.dutyFactor,
        walkPhase: Math.PI * gp.dutyFactor + Math.PI * 0.5,
        grounded: true,
      }),
      0
    );
    expect(out.bobOffsetY).toBeGreaterThan(troughY);
    expect(out.pitchRad).toBeLessThan(troughPitch);
  });

  it('11. Monotonic landingEventSeq triggers back-to-back hop shocks even while landingImpactVy is still decaying', () => {
    const dt = 1 / 120;
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();

    // First landing: seq 0 -> 1, vy = -10 m/s
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({ grounded: true, landingImpactVy: -10.0, landingEventSeq: 1 }),
      dt
    );
    const v1 = state.impactVelY;
    expect(v1).toBeLessThan(-1.5);

    // Next 20 frames (~0.17s): impact speed decays linearly, still well above 0.25 m/s, seq unchanged = 1
    let minVelWithoutIncrement = 0;
    for (let i = 0; i < 20; i++) {
      const decayingVy = -(10.0 - (i + 1) * 8 * dt);
      expect(Math.abs(decayingVy)).toBeGreaterThan(5.0);
      stepOnFootHeadKinematics(
        state,
        out,
        makeInput({ grounded: true, landingImpactVy: decayingVy, landingEventSeq: 1 }),
        dt
      );
      if (state.impactVelY < minVelWithoutIncrement) minVelWithoutIncrement = state.impactVelY;
    }
    // No duplicate trigger while seq stays at 1
    expect(minVelWithoutIncrement).toBeGreaterThan(v1);

    // Second hop while decayingVy is still ~8.6 m/s (would have been swallowed without seq!)
    const velBeforeSecond = state.impactVelY;
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({ grounded: true, landingImpactVy: -9.5, landingEventSeq: 2 }),
      dt
    );
    expect(state.impactVelY).toBeLessThan(velBeforeSecond - 1.5);

    // Sequence reset (e.g., respawn) without resetOnFootHeadState must not fire phantom shock
    const velBeforeReset = state.impactVelY;
    stepOnFootHeadKinematics(
      state,
      out,
      makeInput({ grounded: true, landingImpactVy: -9.5, landingEventSeq: 0 }),
      dt
    );
    expect(state.impactVelY).toBeGreaterThan(velBeforeReset);
  });
});
