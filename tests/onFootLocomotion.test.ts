import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BASE_JUMP_VEL_MPS,
  COYOTE_TIME_SEC,
  GRAVITY_TIERS,
  HYDRO_SKIP_EXIT_SPEED_MPS,
  HYDRO_SKIP_MIN_SPEED_MPS,
  JUMP_BUFFER_SEC,
  ON_FOOT_FIXED_DT,
  ON_FOOT_GRAVITY_REF,
  ROLL_BUFFER_SEC,
  SHARED_GAIT_DUTY,
  SHARED_GAIT_STRIDE_M,
  SPRINT_MAX_SPEED_MPS,
  SPRINT_RAMP_SEC,
  SWIM_SUBMERSION_OFFSET_M,
  WET_BOOT_MAX_STEPS,
  computeGravityLocomotionProfile,
  computeUnifiedJumpVelocity,
  createEmptyGravityProfile,
  createEmptyOnFootStepEvents,
  createOnFootLocomotionAux,
  interpolateOnFootPose,
  stepOnFootLocomotion,
  stepOnFootStridePhase,
  wrapAngleRad,
} from '../src/sim/onFootLocomotion';
import type { OnFootSurfaceProbe } from '../src/sim/onFootLocomotion';
import {
  createEmptyLocomotionVisorTelemetry,
  createEmptyOnFootControl,
  createEmptyOnFootState,
} from '../src/sim/vehicleMode';

const DT = ON_FOOT_FIXED_DT;

function makeProbe(overrides: Partial<OnFootSurfaceProbe> = {}): OnFootSurfaceProbe {
  return {
    kind: 'rock',
    friction: 0.65,
    dragCoeff: 0.02,
    tempC: 18,
    groundHeight: 0,
    waterHeight: -10,
    normal: { x: 0, y: 1, z: 0 },
    ...overrides,
  };
}

function assertAllFinite(state: ReturnType<typeof createEmptyOnFootState>): void {
  const nums = [
    state.pos.x,
    state.pos.y,
    state.pos.z,
    state.prevPos.x,
    state.prevPos.y,
    state.prevPos.z,
    state.vel.x,
    state.vel.y,
    state.vel.z,
    state.yaw,
    state.prevYaw,
    state.pitch,
    state.prevPitch,
    state.rollRad,
    state.coyoteTimer,
    state.jumpBufferTimer,
    state.rollBufferTimer,
    state.verbTimer,
    state.flowMeter,
    state.flowSpeed,
    state.groundHeight,
    state.waterHeight,
    state.waterDepth,
    state.wetBootSteps,
    state.heatLoad,
    state.frostLoad,
    state.stamina,
    state.breathRateHz,
    state.heartRateBpm,
    state.walkPhase,
    state.quickTurnTimer,
    state.lastLandingSeq ?? 0,
  ];
  for (const n of nums) {
    expect(Number.isFinite(n)).toBe(true);
  }
}

function simulateJump(gravity: number): { apexM: number; hangTimeSec: number; peakImpactMps: number; peakCompression: number } {
  const state = createEmptyOnFootState();
  const aux = createOnFootLocomotionAux();
  const input = createEmptyOnFootControl();
  const probe = makeProbe();
  const ev = createEmptyOnFootStepEvents();

  // Settle on ground for 2 ticks.
  stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);
  stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);

  // Trigger jump on tick 3.
  input.jump = true;
  stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);
  expect(ev.jumpedThisTick).toBe(true);
  input.jump = false;

  let apexM = state.pos.y;
  let hangTimeSec = DT;
  let peakImpactMps = 0;
  let peakCompression = 0;

  for (let i = 0; i < 600; i++) {
    stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);
    if (state.pos.y > apexM) apexM = state.pos.y;
    if (ev.landedThisTick) {
      peakImpactMps = ev.impactSpeedMps;
      peakCompression = aux.landingCompression;
      break;
    }
    hangTimeSec += DT;
  }

  assertAllFinite(state);
  return { apexM, hangTimeSec, peakImpactMps, peakCompression };
}

function simulateDropLanding(gravity: number, dropHeightM: number, fixedImpactVy?: number) {
  const state = createEmptyOnFootState();
  const aux = createOnFootLocomotionAux();
  const input = createEmptyOnFootControl();
  const probe = makeProbe();
  const ev = createEmptyOnFootStepEvents();

  state.grounded = false;
  aux.airtimeSec = 0.2;
  if (fixedImpactVy !== undefined) {
    state.pos.y = 0.01;
    state.vel.y = -fixedImpactVy;
  } else {
    state.pos.y = dropHeightM;
    state.vel.y = 0;
  }

  let impactSpeed = 0;
  let peakComp = 0;
  for (let i = 0; i < 400; i++) {
    stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);
    if (aux.landingCompression > peakComp) peakComp = aux.landingCompression;
    if (ev.landedThisTick) {
      impactSpeed = ev.impactSpeedMps;
      break;
    }
  }
  return { impactSpeed, peakComp, parkourVerb: state.parkourVerb };
}

describe('onFootLocomotion — purity & zero-GC invariants', () => {
  it('imports only ./math and ./vehicleMode with zero three/DOM usage', () => {
    const src = readFileSync(
      resolve(__dirname, '../src/sim/onFootLocomotion.ts'),
      'utf8'
    );
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const imports = [...codeOnly.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.every((i) => i === './math' || i === './vehicleMode')).toBe(true);
    expect(codeOnly).not.toMatch(/['"]three['"]/);
    expect(codeOnly).not.toMatch(/\b(window|document|HTMLElement|requestAnimationFrame)\b/);
    // Ensure allocating math helpers are never imported or called.
    expect(codeOnly).not.toMatch(/\b(vAdd|vSub|vScale|vAddScaled|vNorm|vCross|vLerp|vClone|qMul)\b/);
  });

  it('performs zero per-tick object reference replacements across 10,000 ticks', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe();
    const ev = createEmptyOnFootStepEvents();

    const posRef = state.pos;
    const prevPosRef = state.prevPos;
    const velRef = state.vel;
    const normalRef = state.lastSurfaceNormal;

    input.forward = true;
    input.sprint = true;
    for (let i = 0; i < 10_000; i++) {
      input.jump = i % 240 === 10;
      input.crouchOrSlide = i % 360 > 320;
      input.lookYawDelta = Math.sin(i * 0.01) * 0.002;
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
    }

    expect(state.pos).toBe(posRef);
    expect(state.prevPos).toBe(prevPosRef);
    expect(state.vel).toBe(velRef);
    expect(state.lastSurfaceNormal).toBe(normalRef);
    assertAllFinite(state);
  });
});

describe('onFootLocomotion — gravity coupling across all 6 gravity tiers', () => {
  const tiers = [
    ['pelagia', GRAVITY_TIERS.pelagia],
    ['orion', GRAVITY_TIERS.orion],
    ['borealis', GRAVITY_TIERS.borealis],
    ['aurelia', GRAVITY_TIERS.aurelia],
    ['vulcan', GRAVITY_TIERS.vulcan],
    ['sahara', GRAVITY_TIERS.sahara],
  ] as const;

  it('scales profile metrics monotonically across Pelagia -> Sahara', () => {
    const prof = createEmptyGravityProfile();
    const profiles = tiers.map(([name, g]) => {
      computeGravityLocomotionProfile(g, prof);
      return { name, g, ...prof };
    });

    for (let i = 1; i < profiles.length; i++) {
      const prev = profiles[i - 1];
      const cur = profiles[i];
      expect(cur.strideCadenceScale).toBeGreaterThan(prev.strideCadenceScale);
      expect(cur.strideLengthScale).toBeLessThan(prev.strideLengthScale);
      expect(cur.jumpVelocityMps).toBeLessThan(prev.jumpVelocityMps);
      expect(cur.expectedApexM).toBeLessThan(prev.expectedApexM);
      expect(cur.expectedHangTimeSec).toBeLessThan(prev.expectedHangTimeSec);
      expect(cur.airAccelMps2).toBeLessThan(prev.airAccelMps2);
      expect(cur.fallThresholdMps).toBeLessThan(prev.fallThresholdMps);
      expect(cur.landingCompressionScale).toBeGreaterThan(prev.landingCompressionScale);
    }
  });

  it('Pelagia (0.57g) jump apex is >= 1.65x Aurelia (1.0g) and hang time is noticeably longer', () => {
    const pelagia = simulateJump(GRAVITY_TIERS.pelagia);
    const orion = simulateJump(GRAVITY_TIERS.orion);
    const borealis = simulateJump(GRAVITY_TIERS.borealis);
    const aurelia = simulateJump(GRAVITY_TIERS.aurelia);
    const vulcan = simulateJump(GRAVITY_TIERS.vulcan);
    const sahara = simulateJump(GRAVITY_TIERS.sahara);

    expect(pelagia.apexM / aurelia.apexM).toBeGreaterThanOrEqual(1.65);
    expect(pelagia.apexM).toBeGreaterThan(orion.apexM);
    expect(orion.apexM).toBeGreaterThan(borealis.apexM);
    expect(borealis.apexM).toBeGreaterThan(aurelia.apexM);
    expect(aurelia.apexM).toBeGreaterThan(vulcan.apexM);
    expect(vulcan.apexM).toBeGreaterThan(sahara.apexM);
    expect(pelagia.hangTimeSec).toBeGreaterThan(aurelia.hangTimeSec * 1.6);
    expect(sahara.hangTimeSec).toBeLessThan(aurelia.hangTimeSec);
  });

  it('Sahara (1.28g) produces heavier landing compression than Aurelia and Pelagia', () => {
    const pelagiaSameDrop = simulateDropLanding(GRAVITY_TIERS.pelagia, 2.0);
    const aureliaSameDrop = simulateDropLanding(GRAVITY_TIERS.aurelia, 2.0);
    const saharaSameDrop = simulateDropLanding(GRAVITY_TIERS.sahara, 2.0);

    expect(saharaSameDrop.impactSpeed).toBeGreaterThan(aureliaSameDrop.impactSpeed);
    expect(saharaSameDrop.peakComp).toBeGreaterThan(aureliaSameDrop.peakComp);
    expect(aureliaSameDrop.peakComp).toBeGreaterThan(pelagiaSameDrop.peakComp);

    const pelagiaSameVy = simulateDropLanding(GRAVITY_TIERS.pelagia, 0, 6.0);
    const aureliaSameVy = simulateDropLanding(GRAVITY_TIERS.aurelia, 0, 6.0);
    const saharaSameVy = simulateDropLanding(GRAVITY_TIERS.sahara, 0, 6.0);

    expect(saharaSameVy.peakComp).toBeGreaterThan(aureliaSameVy.peakComp);
    expect(aureliaSameVy.peakComp).toBeGreaterThan(pelagiaSameVy.peakComp);
  });

  it('couples stride cadence to gravity (slower loping steps on Pelagia, faster on Sahara)', () => {
    const countSteps = (gravity: number) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe();
      const ev = createEmptyOnFootStepEvents();
      input.forward = true;
      let steps = 0;
      for (let i = 0; i < 480; i++) {
        stepOnFootLocomotion(state, aux, input, probe, gravity, DT, ev);
        if (ev.footstepThisTick) steps++;
      }
      return steps;
    };

    const pSteps = countSteps(GRAVITY_TIERS.pelagia);
    const aSteps = countSteps(GRAVITY_TIERS.aurelia);
    const sSteps = countSteps(GRAVITY_TIERS.sahara);
    expect(pSteps).toBeLessThan(aSteps);
    expect(sSteps).toBeGreaterThan(aSteps);
  });
});

describe('onFootLocomotion — strict ground vs water separation (no Jesus-walking)', () => {
  it('treats depth <= 0.05m as dry land and decrements wetBootSteps 6 -> 0 step-by-step', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const ev = createEmptyOnFootStepEvents();

    // First wade in 0.40m water to soak boots.
    const wadeProbe = makeProbe({ kind: 'water', groundHeight: 0, waterHeight: 0.4 });
    input.forward = true;
    for (let i = 0; i < 30; i++) {
      stepOnFootLocomotion(state, aux, input, wadeProbe, GRAVITY_TIERS.aurelia, DT, ev);
    }
    expect(state.wading).toBe(true);
    expect(state.wetBootSteps).toBe(WET_BOOT_MAX_STEPS);

    // Transition to damp dry land (depth === 0.05m <= threshold).
    const dryProbe = makeProbe({ kind: 'sand', groundHeight: 0, waterHeight: 0.05 });
    const history: number[] = [state.wetBootSteps];
    let wetPrintCount = 0;
    for (let i = 0; i < 600 && state.wetBootSteps > 0; i++) {
      stepOnFootLocomotion(state, aux, input, dryProbe, GRAVITY_TIERS.aurelia, DT, ev);
      expect(state.wading).toBe(false);
      expect(state.swimming).toBe(false);
      expect(state.pos.y).toBeCloseTo(0, 6);
      if (ev.footstepThisTick) {
        history.push(state.wetBootSteps);
        if (ev.wetBootPrintThisTick) wetPrintCount++;
      }
    }

    expect(history).toEqual([6, 5, 4, 3, 2, 1, 0]);
    expect(wetPrintCount).toBe(6);

    // Additional footsteps keep wetBootSteps clamped at 0.
    for (let i = 0; i < 120; i++) {
      stepOnFootLocomotion(state, aux, input, dryProbe, GRAVITY_TIERS.aurelia, DT, ev);
    }
    expect(state.wetBootSteps).toBe(0);
  });

  it('fires wetBootPrintThisTick on the 6th step (1 -> 0) and preserves sticky flag on stepOnFootStridePhase', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const ev = createEmptyOnFootStepEvents();
    state.wetBootSteps = WET_BOOT_MAX_STEPS;
    state.walkPhase = 0;

    const history: number[] = [state.wetBootSteps];
    let wetPrintTicks = 0;
    let seventhStepWet = false;
    let stepsSeen = 0;
    for (let i = 0; i < 1000 && stepsSeen < 7; i++) {
      ev.footstepThisTick = false;
      ev.wetBootPrintThisTick = false;
      stepOnFootStridePhase(state, aux, 4.4, GRAVITY_TIERS.aurelia, DT, false, 0, ev);
      if (ev.footstepThisTick) {
        stepsSeen++;
        history.push(state.wetBootSteps);
        if (stepsSeen <= 6) {
          expect(ev.wetBootPrintThisTick, `step ${stepsSeen}`).toBe(true);
          if (ev.wetBootPrintThisTick) wetPrintTicks++;
        } else {
          seventhStepWet = ev.wetBootPrintThisTick;
        }
        // Calling stepOnFootStridePhase again on the same tick without clearing must keep flag sticky.
        if (stepsSeen === 6) {
          stepOnFootStridePhase(state, aux, 4.4, GRAVITY_TIERS.aurelia, DT, false, 0, ev);
          expect(ev.wetBootPrintThisTick).toBe(true);
        }
      }
    }

    expect(history).toEqual([6, 5, 4, 3, 2, 1, 0, 0]);
    expect(wetPrintTicks).toBe(6);
    expect(seventhStepWet).toBe(false);
  });

  it('wades on groundHeight with hydrodynamic drag and splash (never floats on waterHeight)', () => {
    const runSteadySpeed = (probe: OnFootSurfaceProbe) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const ev = createEmptyOnFootStepEvents();
      input.forward = true;
      input.sprint = true;
      let maxSplash = 0;
      for (let i = 0; i < 360; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
        if (ev.splashIntensity > maxSplash) maxSplash = ev.splashIntensity;
      }
      return {
        speed: Math.hypot(state.vel.x, state.vel.z),
        posY: state.pos.y,
        wading: state.wading,
        swimming: state.swimming,
        wetBootSteps: state.wetBootSteps,
        maxSplash,
      };
    };

    const dry = runSteadySpeed(makeProbe({ groundHeight: 0, waterHeight: -1 }));
    const wade = runSteadySpeed(makeProbe({ kind: 'water', groundHeight: 0, waterHeight: 0.75 }));

    expect(wade.wading).toBe(true);
    expect(wade.swimming).toBe(false);
    expect(wade.posY).toBeCloseTo(0, 5);
    expect(wade.speed).toBeLessThan(dry.speed * 0.65);
    expect(wade.maxSplash).toBeGreaterThan(0.2);
    expect(wade.wetBootSteps).toBe(WET_BOOT_MAX_STEPS);
  });

  it('triggers hydro-skip only when depth < 0.60m, speed >= 8.5 m/s, and slide held, and allows jumping out', () => {
    const lagoon = makeProbe({ kind: 'water', groundHeight: 0, waterHeight: 0.35 });

    // Too slow (8.4 m/s): must wade, not hydro-skip.
    const slowState = createEmptyOnFootState();
    const slowAux = createOnFootLocomotionAux();
    const slowInput = createEmptyOnFootControl();
    slowState.pos.y = 0;
    slowState.vel.z = -(HYDRO_SKIP_MIN_SPEED_MPS - 0.1);
    slowState.grounded = true;
    slowInput.crouchOrSlide = true;
    stepOnFootLocomotion(slowState, slowAux, slowInput, lagoon, GRAVITY_TIERS.aurelia, DT);
    expect(slowState.hydroSkipping).toBe(false);
    expect(slowState.wading).toBe(true);

    // At 8.5 m/s (rubric sprint margin): enters hydro-skip and holds down to > 7.6 m/s.
    const threshState = createEmptyOnFootState();
    const threshAux = createOnFootLocomotionAux();
    const threshInput = createEmptyOnFootControl();
    threshState.pos.y = 0;
    threshState.vel.z = -HYDRO_SKIP_MIN_SPEED_MPS;
    threshState.grounded = true;
    threshInput.crouchOrSlide = true;
    stepOnFootLocomotion(threshState, threshAux, threshInput, lagoon, GRAVITY_TIERS.aurelia, DT);
    expect(threshState.hydroSkipping).toBe(true);
    threshState.vel.z = -(HYDRO_SKIP_EXIT_SPEED_MPS + 0.1);
    stepOnFootLocomotion(threshState, threshAux, threshInput, lagoon, GRAVITY_TIERS.aurelia, DT);
    expect(threshState.hydroSkipping).toBe(true);
    threshState.vel.z = -(HYDRO_SKIP_EXIT_SPEED_MPS - 0.1);
    stepOnFootLocomotion(threshState, threshAux, threshInput, lagoon, GRAVITY_TIERS.aurelia, DT);
    expect(threshState.hydroSkipping).toBe(false);

    // Too deep (0.65m): must wade, not hydro-skip.
    const deepLagoon = makeProbe({ kind: 'water', groundHeight: 0, waterHeight: 0.65 });
    const deepState = createEmptyOnFootState();
    const deepAux = createOnFootLocomotionAux();
    const deepInput = createEmptyOnFootControl();
    deepState.vel.z = -8.8;
    deepState.grounded = true;
    deepInput.crouchOrSlide = true;
    stepOnFootLocomotion(deepState, deepAux, deepInput, deepLagoon, GRAVITY_TIERS.aurelia, DT);
    expect(deepState.hydroSkipping).toBe(false);
    expect(deepState.wading).toBe(true);

    // Fast (8.8 m/s), shallow (0.35m), slide held: enters hydro-skip on waterHeight!
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const ev = createEmptyOnFootStepEvents();
    state.vel.z = -8.8;
    state.grounded = true;
    input.crouchOrSlide = true;
    stepOnFootLocomotion(state, aux, input, lagoon, GRAVITY_TIERS.aurelia, DT, ev);
    expect(state.hydroSkipping).toBe(true);
    expect(state.wading).toBe(false);
    expect(state.swimming).toBe(false);
    expect(state.parkourVerb).toBe('hydro_skip');
    expect(state.pos.y).toBeCloseTo(0.35, 5);
    expect(ev.hydroSkipStartedThisTick).toBe(true);
    expect(ev.splashIntensity).toBeGreaterThan(0.35);

    // Jumping off hydro-skip breaks cleanly upward without getting re-captured.
    input.jump = true;
    stepOnFootLocomotion(state, aux, input, lagoon, GRAVITY_TIERS.aurelia, DT, ev);
    expect(ev.jumpedThisTick).toBe(true);
    expect(state.hydroSkipping).toBe(false);
    input.jump = false;
    for (let i = 0; i < 10; i++) {
      stepOnFootLocomotion(state, aux, input, lagoon, GRAVITY_TIERS.aurelia, DT, ev);
    }
    expect(state.pos.y).toBeGreaterThan(0.6);
    expect(state.hydroSkipping).toBe(false);
  });

  it('never walks flat on deep water (depth >= 1.15m): sinks via buoyancy and propels as swimming', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const ev = createEmptyOnFootStepEvents();
    const deepWater = makeProbe({ kind: 'water', groundHeight: -5, waterHeight: 2.0 });

    // Deliberately attempt to stand at exact waterHeight = 2.0.
    state.pos.y = 2.0;
    state.grounded = true;
    input.forward = true;

    let enteredWater = false;
    for (let i = 0; i < 360; i++) {
      stepOnFootLocomotion(state, aux, input, deepWater, GRAVITY_TIERS.aurelia, DT, ev);
      if (ev.waterEnteredThisTick) enteredWater = true;
    }

    expect(enteredWater).toBe(true);
    expect(state.swimming).toBe(true);
    expect(state.grounded).toBe(false);
    expect(state.wading).toBe(false);
    expect(state.hydroSkipping).toBe(false);
    expect(state.pos.y).toBeLessThan(deepWater.waterHeight - 0.8);
    expect(state.pos.y).toBeCloseTo(deepWater.waterHeight - SWIM_SUBMERSION_OFFSET_M, 1);
    expect(state.pos.z).toBeLessThan(-3.0);
    expect(aux.poseKind).toBe('swimming');
    assertAllFinite(state);

    // Hysteresis: approaching shoreline at 1.12m depth (between 1.10 and 1.15) keeps swimming without flicker.
    const hysteresisWater = makeProbe({ kind: 'water', groundHeight: 0.88, waterHeight: 2.0 });
    stepOnFootLocomotion(state, aux, input, hysteresisWater, GRAVITY_TIERS.aurelia, DT, ev);
    expect(state.swimming).toBe(true);

    // Stepping into 1.05m depth exits swimming into wading.
    const exitWater = makeProbe({ kind: 'water', groundHeight: 0.95, waterHeight: 2.0 });
    stepOnFootLocomotion(state, aux, input, exitWater, GRAVITY_TIERS.aurelia, DT, ev);
    expect(state.swimming).toBe(false);
  });
});

describe('onFootLocomotion — inertia, sprint ramp, slopes, pivot, quick-turn', () => {
  it('ramps sprint smoothly over 2.4s to 8.8 m/s', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe();
    input.forward = true;
    input.sprint = true;

    // At 0.5s still ramping below peak.
    for (let i = 0; i < Math.round(0.5 / DT); i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
    }
    const midSpeed = Math.hypot(state.vel.x, state.vel.z);
    expect(midSpeed).toBeGreaterThan(4.5);
    expect(midSpeed).toBeLessThan(SPRINT_MAX_SPEED_MPS - 0.5);
    expect(state.parkourVerb).toBe('sprint_ramp');

    // Past 2.4s reaches ~8.8 m/s.
    for (let i = 0; i < Math.round((SPRINT_RAMP_SEC + 0.4) / DT); i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
    }
    const peakSpeed = Math.hypot(state.vel.x, state.vel.z);
    expect(peakSpeed).toBeGreaterThan(8.55);
    expect(peakSpeed).toBeLessThanOrEqual(SPRINT_MAX_SPEED_MPS + 0.05);
  });

  it('detects 180° plant-and-pivot and banks into turns', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe();
    const ev = createEmptyOnFootStepEvents();

    // Run forward + turn left to bank.
    input.forward = true;
    input.sprint = true;
    input.lookYawDelta = 0.025;
    for (let i = 0; i < 120; i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
    }
    expect(Math.abs(state.rollRad)).toBeGreaterThan(0.05);

    // Reverse sharply 180°.
    input.lookYawDelta = 0;
    input.forward = false;
    input.back = true;
    let pivoted = false;
    let sawPivotPose = false;
    for (let i = 0; i < 30; i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
      if (ev.pivotTriggeredThisTick) {
        pivoted = true;
        sawPivotPose = aux.poseKind === 'turn_pivot';
        break;
      }
    }
    expect(pivoted).toBe(true);
    expect(sawPivotPose).toBe(true);
  });

  it('turns the visor away from either wall even after the kick clears contact', () => {
    for (const side of [-1, 1] as const) {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe();
      state.wallRunSide = side;
      input.quickTurn = true;
      for (let i = 0; i < 40; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
        state.wallRunSide = 0;
        expect(-side * Math.sin(state.yaw)).toBeLessThan(1e-5);
        expect(Math.abs(state.wallTurnRad)).toBeLessThanOrEqual(Math.abs(state.prevWallTurnRad));
      }
      expect(state.wallTurnRad).toBe(0);
      expect(Math.abs(state.yaw)).toBeCloseTo(Math.PI, 5);
    }
  });

  it('completes smooth 180° quick-turn', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe();
    input.quickTurn = true;
    stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
    input.quickTurn = false;
    for (let i = 0; i < 40; i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
    }
    expect(Math.abs(wrapAngleRad(state.yaw - Math.PI))).toBeLessThan(1e-4);
  });

  it('scrambles slowly up to 35° and slides back downhill above 42°', () => {
    const runOnSlope = (deg: number) => {
      const rad = (deg * Math.PI) / 180;
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      // Normal points toward +Z (so downhill is +Z, uphill is -Z = forward).
      const probe = makeProbe({
        normal: { x: 0, y: Math.cos(rad), z: Math.sin(rad) },
      });
      input.forward = true;
      for (let i = 0; i < 240; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
      }
      return {
        vz: state.vel.z,
        scramble: aux.slopeScramble,
        slidingBack: aux.slopeSlidingBack,
      };
    };

    const flat = runOnSlope(0);
    const scramble = runOnSlope(34);
    const tooSteep = runOnSlope(50);

    // Uphill (-Z) succeeds on flat & 34°, slower on 34°.
    expect(flat.vz).toBeLessThan(-3.5);
    expect(scramble.vz).toBeLessThan(-1.5);
    expect(Math.abs(scramble.vz)).toBeLessThan(Math.abs(flat.vz) * 0.72);
    expect(scramble.scramble).toBe(true);
    expect(scramble.slidingBack).toBe(false);

    // > 42° slides back downhill (+Z) even while holding forward uphill!
    expect(tooSteep.slidingBack).toBe(true);
    expect(tooSteep.vz).toBeGreaterThan(2.0);
  });
});

describe('onFootLocomotion — coyote time, jump buffer, roll buffer, determinism', () => {
  it('supports coyote time (0.135s) and rejects jump after expiration', () => {
    const tryCoyoteJump = (delaySec: number) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const ev = createEmptyOnFootStepEvents();

      // Grounded on ledge at y = 10.
      stepOnFootLocomotion(
        state,
        aux,
        input,
        makeProbe({ groundHeight: 10 }),
        GRAVITY_TIERS.aurelia,
        DT,
        ev
      );

      // Step off cliff (groundHeight = 0).
      const airTicks = Math.round(delaySec / DT);
      for (let i = 0; i < airTicks; i++) {
        stepOnFootLocomotion(
          state,
          aux,
          input,
          makeProbe({ groundHeight: 0 }),
          GRAVITY_TIERS.aurelia,
          DT,
          ev
        );
      }

      input.jump = true;
      stepOnFootLocomotion(
        state,
        aux,
        input,
        makeProbe({ groundHeight: 0 }),
        GRAVITY_TIERS.aurelia,
        DT,
        ev
      );
      return ev.jumpedThisTick;
    };

    expect(tryCoyoteJump(COYOTE_TIME_SEC * 0.7)).toBe(true);
    expect(tryCoyoteJump(COYOTE_TIME_SEC + 0.03)).toBe(false);
  });

  it('executes buffered jump (0.165s) on exact landing tick and expires past window', () => {
    const tryBufferedJump = (leadSec: number) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe();
      const ev = createEmptyOnFootStepEvents();

      // Place player falling at -5 m/s so touchdown happens after leadSec.
      const yStart = 5 * leadSec + 0.5 * GRAVITY_TIERS.aurelia * leadSec * leadSec;
      state.grounded = false;
      state.pos.y = yStart;
      state.vel.y = -5;
      aux.airtimeSec = 0.25;

      // Tap jump once midair.
      input.jump = true;
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
      input.jump = false;

      let jumpedOnLand = false;
      for (let i = 0; i < 120; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
        if (ev.jumpedThisTick) {
          jumpedOnLand = true;
          break;
        }
      }
      return jumpedOnLand;
    };

    expect(tryBufferedJump(JUMP_BUFFER_SEC * 0.55)).toBe(true);
    expect(tryBufferedJump(JUMP_BUFFER_SEC + 0.06)).toBe(false);
  });

  it('rewards timed skill roll (0.30s buffer) on hard landing and stumbles when missed', () => {
    const runHardLanding = (pressRollAtLeadSec: number | null) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe();
      const ev = createEmptyOnFootStepEvents();

      const preSpeed = 8.0;
      const fallVy = 10.0;
      state.grounded = false;
      state.vel.z = -preSpeed;
      state.vel.y = -fallVy;
      state.pos.y = pressRollAtLeadSec !== null
        ? fallVy * pressRollAtLeadSec + 0.5 * GRAVITY_TIERS.aurelia * pressRollAtLeadSec * pressRollAtLeadSec
        : 0.4;
      aux.airtimeSec = 0.4;

      if (pressRollAtLeadSec !== null) {
        input.crouchOrSlide = true;
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
        input.crouchOrSlide = false;
      }

      let skillRoll = false;
      let stumble = false;
      let speedAtLand = 0;
      for (let i = 0; i < 180; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
        if (ev.landedThisTick) {
          skillRoll = ev.skillRollThisTick;
          stumble = ev.stumbleThisTick;
          speedAtLand = Math.hypot(state.vel.x, state.vel.z);
          break;
        }
      }
      return { skillRoll, stumble, retention: speedAtLand / preSpeed };
    };

    const rolled = runHardLanding(ROLL_BUFFER_SEC * 0.5);
    expect(rolled.skillRoll).toBe(true);
    expect(rolled.stumble).toBe(false);
    expect(rolled.retention).toBeGreaterThanOrEqual(0.85);

    const missed = runHardLanding(null);
    expect(missed.skillRoll).toBe(false);
    expect(missed.stumble).toBe(true);
    expect(missed.retention).toBeGreaterThanOrEqual(0.4);
    expect(missed.retention).toBeLessThanOrEqual(0.55);
  });

  it('is strictly deterministic across repeated runs', () => {
    const run = () => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe();
      for (let i = 0; i < 360; i++) {
        input.forward = i < 250;
        input.sprint = i > 30 && i < 220;
        input.jump = i === 120 || i === 240;
        input.lookYawDelta = i % 15 === 0 ? 0.08 : 0;
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.vulcan, DT);
      }
      return { pos: { ...state.pos }, vel: { ...state.vel }, yaw: state.yaw, hr: state.heartRateBpm };
    };

    expect(run()).toEqual(run());
  });
});

describe('onFootLocomotion — interpolation, physiology, and NaN safety', () => {
  it('saves prevPos/prevYaw/prevPitch and interpolates shortest arc across ±π', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe();
    state.yaw = Math.PI - 0.1;
    state.pos.x = 1;
    state.pitch = 0.2;
    input.forward = true;
    input.lookYawDelta = 0.2;
    input.lookPitchDelta = 0.1;
    stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);

    expect(state.prevPos.x).toBe(1);
    expect(state.prevYaw).toBeCloseTo(Math.PI - 0.1, 6);
    expect(state.prevPitch).toBeCloseTo(0.2, 6);

    const outPos = { x: 0, y: 0, z: 0 };
    const outAng = { yaw: 0, pitch: 0 };
    interpolateOnFootPose(outPos, outAng, state, 0.5);
    expect(Math.abs(Math.abs(outAng.yaw) - Math.PI)).toBeLessThan(0.01);
    expect(outAng.pitch).toBeCloseTo(0.25, 6);
  });

  it('computes breathRateHz, heartRateBpm, heatLoad, and frostLoad from exertion & tempC', () => {
    const runEnv = (tempC: number, sprint: boolean) => {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe({ tempC });
      input.forward = sprint;
      input.sprint = sprint;
      for (let i = 0; i < 960; i++) {
        stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT);
      }
      return state;
    };

    const rest = runEnv(18, false);
    const vulcanSprint = runEnv(62, true);
    const borealisRest = runEnv(-22, false);

    expect(vulcanSprint.heartRateBpm).toBeGreaterThan(rest.heartRateBpm + 40);
    expect(vulcanSprint.breathRateHz).toBeGreaterThan(rest.breathRateHz + 0.2);
    expect(vulcanSprint.heatLoad).toBeGreaterThan(0.5);
    expect(vulcanSprint.frostLoad).toBe(0);
    expect(borealisRest.frostLoad).toBeGreaterThan(0.4);
    expect(borealisRest.heatLoad).toBe(0);
  });

  it('survives non-finite inputs without producing NaN', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    input.lookYawDelta = Number.NaN;
    input.lookPitchDelta = Number.POSITIVE_INFINITY;
    input.moveX = Number.NaN;
    const badProbe = makeProbe({
      groundHeight: Number.NaN,
      waterHeight: Number.POSITIVE_INFINITY,
      friction: Number.NaN,
      dragCoeff: Number.NaN,
      tempC: Number.NaN,
      normal: { x: Number.NaN, y: 0, z: 0 },
    });
    stepOnFootLocomotion(state, aux, input, badProbe, Number.NaN, DT);
    assertAllFinite(state);
    stepOnFootLocomotion(state, aux, input, badProbe, 0, Number.NaN);
    assertAllFinite(state);
  });
});

describe('onFootLocomotion — GR1 R2-FIX-A regressions', () => {
  it('defaults comfortRoll to true and initializes optional telemetry/control fields', () => {
    const state = createEmptyOnFootState();
    const visor = createEmptyLocomotionVisorTelemetry();
    const input = createEmptyOnFootControl();
    expect(state.comfortRoll).toBe(true);
    expect(visor.comfortRoll).toBe(true);
    expect(state.lastLandingSeq).toBe(0);
    expect(visor.worldAuroraFactor).toBe(0);
    expect(input.toolCycleDelta).toBe(0);
    expect(input.toolCancel).toBe(false);
    expect(input.toolSelect).toBeUndefined();
  });

  it('exports computeUnifiedJumpVelocity matching 5.0 * (9.81 / g) ** 0.08 across all tiers', () => {
    const prof = createEmptyGravityProfile();
    for (const g of Object.values(GRAVITY_TIERS)) {
      const expected = BASE_JUMP_VEL_MPS * Math.pow(ON_FOOT_GRAVITY_REF / g, 0.08);
      expect(computeUnifiedJumpVelocity(g)).toBeCloseTo(expected, 10);
      computeGravityLocomotionProfile(g, prof);
      expect(prof.jumpVelocityMps).toBeCloseTo(expected, 10);
    }
  });

  it('never sky-swims when spawning or dropping above deep water (including airtimeSec=0 or stale flags)', () => {
    const deepWater = makeProbe({ kind: 'water', groundHeight: -5, waterHeight: 2.0 });
    const scenarios = [
      { label: 'airborne airtime=0', grounded: false, swimming: false, startY: 205 },
      { label: 'stale grounded=true', grounded: true, swimming: false, startY: 205 },
      { label: 'stale swimming=true', grounded: false, swimming: true, startY: 50 },
    ];

    for (const sc of scenarios) {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const ev = createEmptyOnFootStepEvents();
      state.pos.y = sc.startY;
      state.grounded = sc.grounded;
      state.swimming = sc.swimming;
      aux.airtimeSec = 0;

      stepOnFootLocomotion(state, aux, input, deepWater, GRAVITY_TIERS.aurelia, DT, ev);
      expect(state.swimming, sc.label).toBe(false);
      expect(state.grounded, sc.label).toBe(false);
      expect(aux.poseKind, sc.label).toBe('airborne_fall');
      expect(state.vel.y, sc.label).toBeLessThan(0);

      // Fall ballistically until reaching waterH - 0.12, then enter swimming cleanly.
      let enteredTick = -1;
      for (let i = 1; i < 1200; i++) {
        const preY = state.pos.y;
        stepOnFootLocomotion(state, aux, input, deepWater, GRAVITY_TIERS.aurelia, DT, ev);
        if (preY > deepWater.waterHeight - 0.12) {
          expect(state.swimming, `${sc.label} tick ${i}`).toBe(false);
        }
        if (state.swimming) {
          enteredTick = i;
          break;
        }
      }
      expect(enteredTick, sc.label).toBeGreaterThan(0);
      expect(state.pos.y, sc.label).toBeLessThanOrEqual(deepWater.waterHeight - 0.12);
    }
  });

  it('never hydro-skips in mid-air above shallow water even with stale grounded=true', () => {
    const lagoon = makeProbe({ kind: 'water', groundHeight: 0, waterHeight: 0.35 });
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    state.pos.y = 205;
    state.grounded = true;
    state.vel.z = -8.8;
    input.crouchOrSlide = true;
    stepOnFootLocomotion(state, aux, input, lagoon, GRAVITY_TIERS.aurelia, DT);
    expect(state.hydroSkipping).toBe(false);
    expect(state.grounded).toBe(false);
    expect(aux.poseKind).toBe('airborne_fall');
  });

  it('snaps airborne descent landing immediately on contact tick with exact contact speed and monotonic lastLandingSeq', () => {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const input = createEmptyOnFootControl();
    const probe = makeProbe({ groundHeight: 0, waterHeight: -10 });
    const ev = createEmptyOnFootStepEvents();

    state.grounded = false;
    state.pos.y = 0.04;
    state.vel.y = -6.0;
    aux.airtimeSec = 0.5;

    stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
    const exactSpeed = Math.sqrt(36 + 2 * GRAVITY_TIERS.aurelia * 0.04);
    expect(ev.landedThisTick).toBe(true);
    expect(state.grounded).toBe(true);
    expect(state.pos.y).toBe(0);
    expect(state.vel.y).toBe(0);
    expect(state.lastLandingSeq).toBe(1);
    expect(ev.impactSpeedMps).toBeCloseTo(exactSpeed, 4);
    expect(aux.poseKind).not.toBe('airborne_fall');

    // Back-to-back hops increment lastLandingSeq monotonically.
    input.jump = true;
    stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
    input.jump = false;
    expect(ev.jumpedThisTick).toBe(true);
    for (let i = 0; i < 300; i++) {
      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
      if (ev.landedThisTick) break;
    }
    expect(state.lastLandingSeq).toBe(2);
    expect(state.grounded).toBe(true);
  });

  it('does not skip hard-landing stumble via same-tick buffered jump', () => {
    for (const startY of [0.01, 0.05]) {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      const probe = makeProbe({ groundHeight: 0, waterHeight: -10 });
      const ev = createEmptyOnFootStepEvents();

      state.grounded = false;
      state.pos.y = startY;
      state.vel.y = -10.0;
      state.vel.z = -8.0;
      aux.airtimeSec = 0.8;
      input.jump = true;

      stepOnFootLocomotion(state, aux, input, probe, GRAVITY_TIERS.aurelia, DT, ev);
      expect(ev.landedThisTick).toBe(true);
      expect(ev.stumbleThisTick).toBe(true);
      expect(ev.jumpedThisTick).toBe(false);
      expect(state.grounded).toBe(true);
      expect(state.parkourVerb).toBe('stumble');
      const retention = Math.hypot(state.vel.x, state.vel.z) / 8.0;
      expect(retention).toBeGreaterThanOrEqual(0.45);
      expect(retention).toBeLessThanOrEqual(0.5);
    }
  });
});

describe('onFootLocomotion — R4 stance reach sync & terrain mesh parity', () => {
  it('keeps locked stance foot targets pinned (slide < 0.015m) and within Pilot3D lowered-pelvis leg reach across Pelagia/Aurelia/Sahara', () => {
    const legMaxReach = 0.815; // thigh (0.425) + shin (0.390)
    const loweredDy = 0.6;
    const maxHorizAtLowered = Math.sqrt(legMaxReach * legMaxReach - loweredDy * loweredDy);
    const hipHalfW = 0.102;
    const probe = makeProbe({ kind: 'rock', friction: 0.7, groundHeight: 0, waterHeight: -10 });

    const cases = [
      { label: 'pelagia', g: GRAVITY_TIERS.pelagia },
      { label: 'aurelia', g: GRAVITY_TIERS.aurelia },
      { label: 'sahara', g: GRAVITY_TIERS.sahara },
    ] as const;

    const gaits = ['walk', 'crouch', 'jog', 'sprint'] as const;
    for (const { label, g } of cases) {
      for (const gait of gaits) {
        const state = createEmptyOnFootState();
        const aux = createOnFootLocomotionAux();
        const input = createEmptyOnFootControl();
        if (gait === 'walk') {
          input.moveZ = 0.5;
          state.vel.z = -2.2;
        } else {
          input.forward = true;
          input.sprint = gait === 'sprint';
          input.crouchOrSlide = gait === 'crouch';
        }

        let maxHipOff = 0;
        let maxTickTargetDrift = 0;
        let maxSoleGap = 0;
        let prevLockL = false;
        let prevLx = 0;
        let prevLz = 0;
        let lockedTicks = 0;
        let anchorLx = 0;
        let anchorLz = 0;

        for (let i = 0; i < 600; i++) {
          if (gait === 'walk') {
            // Hold steady true walking velocity (~2.2 m/s) to exercise duty = 0.62
            state.vel.z = -2.2;
          }
          stepOnFootLocomotion(state, aux, input, probe, g, DT);
          if (i < 300) continue;
          const lLocked = state.footLockL > 0.5;
          if (lLocked) {
            lockedTicks++;
            if (!prevLockL) {
              anchorLx = state.footContactL.x;
              anchorLz = state.footContactL.z;
            } else {
              const drift = Math.hypot(state.footContactL.x - prevLx, state.footContactL.z - prevLz);
              if (drift > maxTickTargetDrift) maxTickTargetDrift = drift;
            }
            const hipOff = Math.hypot(anchorLx - (state.pos.x - hipHalfW), anchorLz - state.pos.z);
            if (hipOff > maxHipOff) maxHipOff = hipOff;
            if (hipOff > maxHorizAtLowered) {
              const gap = Math.hypot(hipOff, loweredDy) - legMaxReach;
              if (gap > maxSoleGap) maxSoleGap = gap;
            }
            prevLx = state.footContactL.x;
            prevLz = state.footContactL.z;
          }
          prevLockL = lLocked;
        }

        expect(lockedTicks, `${label}/${gait} lockedTicks`).toBeGreaterThan(20);
        expect(maxHipOff, `${label}/${gait} hipOff`).toBeLessThanOrEqual(0.92 * 0.6);
        expect(maxHipOff, `${label}/${gait} loweredReach`).toBeLessThanOrEqual(0.92 * maxHorizAtLowered + 1e-3);
        expect(maxTickTargetDrift, `${label}/${gait} targetDrift`).toBeLessThan(0.015);
        expect(maxSoleGap, `${label}/${gait} soleGap`).toBeLessThanOrEqual(0.04);
      }
    }
  });

  it('keeps inner-grid mesh chords within <= 0.35m of heightAt() across all inner_mid secrets and approach corridors', async () => {
    const { TerrainField, getTerrainPreset } = await import('../src/sim/terrain');
    const { sampleRenderedInnerGridHeight } = await import('../src/sim/surface/surfacePhysicsData');
    const { SECRET_SITES } = await import('../src/sim/discoveryAtlas');
    const { SECRET_APPROACH_DEFS_A } = await import('../src/sim/surface/parkourCoursesA');
    const { SECRET_APPROACH_DEFS_B } = await import('../src/sim/surface/parkourCoursesB');

    const worldToBiome = {
      calibration: 'aurelia_mesa',
      twin_mirrors: 'saturnia_spires',
      roche_slingshot: 'orion_ridge',
      grand_harmonic: 'hyperion_trench',
      velvet_shear: 'calypso_canyon',
      vulcan_caldera: 'obsidian_caldera',
      borealis_fjord: 'aurora_fjord',
      free_flight: 'orrery_lab',
    } as const;
    const allApproaches = { ...SECRET_APPROACH_DEFS_A, ...SECRET_APPROACH_DEFS_B };

    for (const [worldId, biome] of Object.entries(worldToBiome) as [
      keyof typeof worldToBiome,
      (typeof worldToBiome)[keyof typeof worldToBiome],
    ][]) {
      const terrain = new TerrainField(getTerrainPreset(biome));
      for (const secret of SECRET_SITES.filter((s) => s.worldId === worldId && s.band === 'inner_mid')) {
        const exactY = terrain.heightAt(secret.pos.x, secret.pos.z);
        const meshY = sampleRenderedInnerGridHeight(terrain, secret.pos.x, secret.pos.z);
        expect(Math.abs(meshY - exactY), `${secret.id} chord delta`).toBeLessThanOrEqual(0.35);
      }
      for (const piece of allApproaches[worldId] ?? []) {
        const exactY = terrain.heightAt(piece.x, piece.z);
        const meshY = sampleRenderedInnerGridHeight(terrain, piece.x, piece.z);
        expect(Math.abs(meshY - exactY), `${piece.id} chord delta`).toBeLessThanOrEqual(0.35);
      }
      if (worldId === 'calibration') {
        const exactY = terrain.heightAt(-713.5, -1020);
        const meshY = sampleRenderedInnerGridHeight(terrain, -713.5, -1020);
        expect(Math.abs(meshY - exactY), 'shot15 (-713.5, -1020) chord delta').toBeLessThanOrEqual(0.05);
      }
    }

    // Outside inner grid span falls back cleanly to analytic heightAt()
    const aurelia = new TerrainField(getTerrainPreset('aurelia_mesa'));
    expect(sampleRenderedInnerGridHeight(aurelia, 3000, -3000)).toBe(aurelia.heightAt(3000, -3000));
  });
});

describe('onFootLocomotion — R5 free-dive, surface swim offset, shared gait constants & manualJets', () => {
  it('floats prone surface-swim equilibrium at waterHeight - 0.90m and free-dives 5-10m+ while crouchHeld', () => {
    expect(SWIM_SUBMERSION_OFFSET_M).toBe(0.9);
    const deepOcean = makeProbe({ kind: 'water', groundHeight: -15, waterHeight: 2.0 });

    for (const [label, g] of [
      ['pelagia', GRAVITY_TIERS.pelagia],
      ['gaia', GRAVITY_TIERS.gaia],
    ] as const) {
      const state = createEmptyOnFootState();
      const aux = createOnFootLocomotionAux();
      const input = createEmptyOnFootControl();
      state.pos.y = deepOcean.waterHeight - 0.2;
      state.swimming = true;
      state.grounded = false;

      // Settle at surface swim equilibrium without crouch.
      for (let i = 0; i < 360; i++) {
        stepOnFootLocomotion(state, aux, input, deepOcean, g, DT);
      }
      expect(state.pos.y, `${label} surface equilibrium`).toBeCloseTo(
        deepOcean.waterHeight - 0.9,
        1
      );

      // Hold C/Ctrl to free-dive well past old ~1.47m stall down into 5-10m+ depth band.
      input.crouchOrSlide = true;
      for (let i = 0; i < 960; i++) {
        stepOnFootLocomotion(state, aux, input, deepOcean, g, DT);
      }
      const diveDepth = deepOcean.waterHeight - state.pos.y;
      expect(diveDepth, `${label} diveDepth`).toBeGreaterThanOrEqual(8.0);
      expect(state.pos.y, `${label} above seafloor`).toBeGreaterThanOrEqual(deepOcean.groundHeight);

      // Release C/Ctrl to buoy smoothly back toward surface swim equilibrium.
      input.crouchOrSlide = false;
      for (let i = 0; i < 720; i++) {
        stepOnFootLocomotion(state, aux, input, deepOcean, g, DT);
      }
      expect(state.pos.y, `${label} return equilibrium`).toBeCloseTo(
        deepOcean.waterHeight - 0.9,
        1
      );
    }
  });

  it('exports SHARED_GAIT_DUTY and SHARED_GAIT_STRIDE_M as single source of truth', () => {
    expect(SHARED_GAIT_DUTY).toEqual({
      idle: 1.0,
      walk: 0.62,
      jog: 0.36,
      sprint: 0.25,
      crouch: 0.68,
      wade: 0.64,
      slide: 0.9,
    });
    expect(SHARED_GAIT_STRIDE_M).toEqual({
      walk: 1.42,
      jog: 2.15,
      sprint: 2.6,
      crouch: 0.98,
      wade: 1.06,
      slide: 0.32,
      nominalStanceHalfSpan1g: 0.305,
    });
  });

  it('manualJets defaults preserveBoost=false (Chorus bit-identical) and keeps boost when preserveBoost=true', async () => {
    const { manualJets } = await import('../src/sim/rendezvous');
    const { createEmptyRawKeys } = await import('../src/sim/controlLaw');
    const raw = {
      ...createEmptyRawKeys(),
      signature: true,
      boost: true,
      yawRight: true,
      throttleUp: true,
    };
    const prev = { x: 0, y: 0, z: 0 };

    const chorusOut = manualJets(raw, prev);
    expect(chorusOut.boost).toBe(false);
    expect(chorusOut.signature).toBe(false);
    expect(chorusOut.jets).toEqual({ x: 1, y: 0, z: 1 });

    const explicitFalse = manualJets(raw, prev, false);
    expect(explicitFalse.boost).toBe(false);
    expect(explicitFalse).toEqual(chorusOut);

    const soloOut = manualJets(raw, prev, true);
    expect(soloOut.boost).toBe(true);
    expect(soloOut.signature).toBe(false);
    expect(soloOut.jets).toEqual({ x: 1, y: 0, z: 1 });
  });
});


it('increases cadence smoothly as the pilot lengthens the stride', () => {
  function contacts(speed: number, gravity: number) {
    const state = createEmptyOnFootState();
    const aux = createOnFootLocomotionAux();
    const events = createEmptyOnFootStepEvents();
    let count = 0;
    for (let tick = 0; tick < 1200; tick++) {
      events.footstepThisTick = false;
      stepOnFootStridePhase(state, aux, speed, gravity, 1 / 120, false, 0, events);
      if (events.footstepThisTick) count++;
    }
    return count / 10;
  }
  const f = (v: number) => contacts(v, 9.81);
  const cadence = [1.4, 2.2, 3.19, 3.21, 4, 6.19, 6.21, 7.5, 10, 13.5].map(f);
  expect(cadence).toEqual([...cadence].sort((a,b) => a-b));
  expect(cadence[0]).toBeGreaterThanOrEqual(1.8);
  expect(cadence[0]).toBeLessThanOrEqual(2.4);
  expect(cadence[3] - cadence[2]).toBeLessThan(.2);
  expect(cadence[6] - cadence[5]).toBeLessThan(.2);
  expect(cadence[7]).toBeGreaterThan(3);
  expect(cadence[7]).toBeLessThan(4);
  expect(cadence[9]).toBeLessThan(5);
  expect(contacts(7.5, GRAVITY_TIERS.pelagia)).toBeLessThan(cadence[7]);
  expect(contacts(7.5, GRAVITY_TIERS.sahara)).toBeGreaterThan(cadence[7]);
});
