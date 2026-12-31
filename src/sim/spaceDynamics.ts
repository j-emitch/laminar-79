/**
 * Pure-TypeScript, zero-Three.js, zero-GC D8 Space Flight & Atmospheric Entry/Exit physics helpers.
 *
 * Strictly additive helper contracts designed to be gated to `expedition && !isChorus` by callers
 * without altering `passage.ts`, `aero.ts`, `highOrbit.ts`, or any 26-leg crewJourney physics.
 *
 * Conventions:
 * - Zero Three.js / DOM / WebAudio imports (only `./math`).
 * - Stateful `step*` helpers mutate caller-owned state in place and return it (zero heap allocation).
 * - Pure `compute*` helpers accept an optional `out` struct for zero-GC 120 Hz callers.
 * - All inputs are sanitized against NaN / Infinity / negative degenerate values.
 */

import { clamp, smoothstep } from './math';

export const STD_GRAVITY_MS2 = 9.80665;
export const DEFAULT_MAX_Q_REF_PA = 14500;
export const DEFAULT_PLANET_RADIUS_M = 6_371_000;
export const DEFAULT_SCALE_HEIGHT_M = 8_500;
// Sized so at 1.0–1.25x Kármán the curved planetary limb crests at ~13.1°–15.7° below horizontal
// (clearly above the cockpit dash cutout instead of buried at ~30°).
export const VISUAL_REF_RADIUS_M = 45_000;
export const REF_KARMAN_ALT_M = 1_200;

export const MACH_BOOM_CROSS_THRESHOLD = 1.0;
export const MACH_BOOM_REARM_THRESHOLD = 0.94;
export const MACH_BOOM_MIN_RHO = 0.02;

export const VHF_BLACKOUT_ON_HEAT = 0.42;
export const VHF_BLACKOUT_OFF_HEAT = 0.30;

// ---------------------------------------------------------------------------
// 1. Mach-1 Sonic Boom Hysteresis Edge Detector
// ---------------------------------------------------------------------------

export interface MachBoomDetectorState {
  armed: boolean;
  prevMach: number;
  supersonic: boolean;
  sonicBoomCrossedThisTick: boolean;
  boomStrength: number; // 0..1 intensity scaled by atmospheric density on crossing tick
  boomCount: number;
}

export function createMachBoomDetectorState(): MachBoomDetectorState {
  return {
    armed: true,
    prevMach: 0,
    supersonic: false,
    sonicBoomCrossedThisTick: false,
    boomStrength: 0,
    boomCount: 0,
  };
}

export function resetMachBoomDetectorState(state: MachBoomDetectorState): MachBoomDetectorState {
  state.armed = true;
  state.prevMach = 0;
  state.supersonic = false;
  state.sonicBoomCrossedThisTick = false;
  state.boomStrength = 0;
  state.boomCount = 0;
  return state;
}

/**
 * Hysteresis-guarded Mach-1 sonic boom edge detector.
 * Emits `sonicBoomCrossedThisTick = true` strictly when `rho > 0.02` kg/m³ (vacuum suppressed),
 * armed, and entering the supersonic regime (`mach >= 1.0`). Re-arms only when `mach < 0.94`.
 */
export function stepMachBoomDetector(
  state: MachBoomDetectorState,
  machNumber: number,
  rho: number
): MachBoomDetectorState {
  const mach = Number.isFinite(machNumber) ? Math.max(0, machNumber) : 0;
  const safeRho = Number.isFinite(rho) ? Math.max(0, rho) : 0;
  const prevSupersonic = state.supersonic;
  const prevMach = Number.isFinite(state.prevMach) ? state.prevMach : 0;

  state.sonicBoomCrossedThisTick = false;
  state.boomStrength = 0;

  if (mach < MACH_BOOM_REARM_THRESHOLD) {
    state.armed = true;
  }

  const inShockRegime = mach >= MACH_BOOM_CROSS_THRESHOLD && safeRho > MACH_BOOM_MIN_RHO;
  if (state.armed && inShockRegime && (prevMach < MACH_BOOM_CROSS_THRESHOLD || !prevSupersonic)) {
    state.sonicBoomCrossedThisTick = true;
    state.armed = false;
    state.boomStrength = clamp(
      (safeRho - MACH_BOOM_MIN_RHO) / (0.65 - MACH_BOOM_MIN_RHO),
      0.08,
      1.0
    );
    state.boomCount += 1;
  }

  state.supersonic = inShockRegime;
  state.prevMach = mach;
  return state;
}

// ---------------------------------------------------------------------------
// 2. High-Altitude Mach-1 Assist Envelope
// ---------------------------------------------------------------------------

export type HighAltMachRegime = 'NONE' | 'CLIMB_BOOST' | 'CHRONOS_DIVE' | 'STEEP_REENTRY';

export interface HighAltMachAssistResult {
  assistFactor: number; // 0..1 normalized assist envelope
  extraAccelMs2: number; // 0..46 m/s² supplemental axial acceleration
  waveDragScale: number; // 1.0 (inactive) -> 0.28 (full high-alt assist)
  targetSpeedMs: number; // 0 (inactive), else 295..330 m/s (or >= 1.04..1.09 * speedOfSoundMs when provided)
  active: boolean;
  regime: HighAltMachRegime;
}

export function createHighAltMachAssistResult(): HighAltMachAssistResult {
  return {
    assistFactor: 0,
    extraAccelMs2: 0,
    waveDragScale: 1,
    targetSpeedMs: 0,
    active: false,
    regime: 'NONE',
  };
}

/**
 * Enables high-altitude climb boost (`altM > 0.55 * karmanM`), Chronos-X shock dive, and steep
 * atmospheric reentry (`altM >= 0.60 * karmanM`, `vy < -34`, and `speedMs >= 110` when provided)
 * to genuinely exceed Mach 1.0 (295–330 m/s, or scaled to local `speedOfSoundMs` when provided)
 * without altering low-altitude flight.
 */
export function computeHighAltMachAssist(
  altM: number,
  karmanM: number,
  boostActive: boolean,
  isChronos: boolean,
  verticalSpeed: number,
  out?: HighAltMachAssistResult,
  speedMs?: number,
  speedOfSoundMs?: number
): HighAltMachAssistResult {
  const safeAlt = Number.isFinite(altM) ? Math.max(0, altM) : 0;
  const safeKarman = Number.isFinite(karmanM) && karmanM > 200 ? karmanM : REF_KARMAN_ALT_M;
  const safeVy = Number.isFinite(verticalSpeed) ? verticalSpeed : 0;
  const safeSpeed =
    speedMs === undefined ? 0 : Number.isFinite(speedMs) ? Math.max(0, speedMs) : 0;
  const reentrySpeedGate = speedMs === undefined ? 1 : safeSpeed >= 110 ? smoothstep(110, 120, safeSpeed) : 0;
  const altFrac = safeAlt / safeKarman;

  // High-altitude orbital interface taper keeps climb/reentry assist strongest around 0.55..1.15 * karman.
  const interfaceTaper = 1 - smoothstep(1.15, 1.50, altFrac);

  const climbFactor =
    boostActive && altFrac > 0.55
      ? smoothstep(0.55, 0.78, altFrac) * interfaceTaper
      : 0;

  // Chronos-X shock dive activates strictly above troposphere (> 0.38 * karman) during steep descents.
  const chronosDiveFactor =
    isChronos && altFrac > 0.38 && safeVy < -18
      ? smoothstep(0.38, 0.62, altFrac) * smoothstep(18, 48, -safeVy) * interfaceTaper
      : 0;

  // Steep reentry shock assist aligns with passage.ts STEEP sink threshold (vy < -42 m/s),
  // requiring alt >= 0.60 * karman (and speed >= 110 m/s when provided) to exclude subsonic dives.
  const reentryFactor =
    altFrac >= 0.60 && safeVy < -34 && reentrySpeedGate > 0
      ? smoothstep(0.60, 0.78, altFrac) *
        smoothstep(34, 58, -safeVy) *
        reentrySpeedGate *
        interfaceTaper
      : 0;

  const assistFactor = clamp(Math.max(climbFactor, chronosDiveFactor, reentryFactor), 0, 1);

  let regime: HighAltMachRegime = 'NONE';
  if (assistFactor > 0) {
    if (reentryFactor >= climbFactor && reentryFactor >= chronosDiveFactor) {
      regime = 'STEEP_REENTRY';
    } else if (chronosDiveFactor >= climbFactor) {
      regime = 'CHRONOS_DIVE';
    } else {
      regime = 'CLIMB_BOOST';
    }
  }

  const active = assistFactor > 0;
  const extraAccelMs2 = active
    ? regime === 'STEEP_REENTRY'
      ? 46 * assistFactor
      : 98 * assistFactor
    : 0;
  const waveDragScale = 1 - 0.72 * assistFactor;
  const machFloorMs =
    speedOfSoundMs !== undefined && Number.isFinite(speedOfSoundMs) && speedOfSoundMs > 200
      ? speedOfSoundMs * (1.05 + 0.05 * assistFactor)
      : 0;
  const targetSpeedMs = active ? Math.max(295 + 35 * assistFactor, machFloorMs) : 0;

  const target = out ?? createHighAltMachAssistResult();
  target.assistFactor = assistFactor;
  target.extraAccelMs2 = extraAccelMs2;
  target.waveDragScale = waveDragScale;
  target.targetSpeedMs = targetSpeedMs;
  target.active = active;
  target.regime = regime;
  return target;
}

// ---------------------------------------------------------------------------
// 3. Max-Q Structural Load Envelope
// ---------------------------------------------------------------------------

export interface MaxQEnvelopeResult {
  normalizedLoad: number; // 0..1.5 (q / maxQRefPa)
  structuralRumble: number; // 0..1 airframe buffeting rumble
  condensationCollar: number; // 0..1 vapor condensation collar factor
  overstressed: boolean; // true when normalizedLoad > 1.0
}

export function createMaxQEnvelopeResult(): MaxQEnvelopeResult {
  return {
    normalizedLoad: 0,
    structuralRumble: 0,
    condensationCollar: 0,
    overstressed: false,
  };
}

/**
 * Evaluates normalized Max-Q structural load (0..1.5), cabin structural rumble, and
 * Prandtl-Glauert condensation collar intensity from dynamic pressure `q`.
 */
export function computeMaxQEnvelope(
  dynamicPressurePa: number,
  maxQRefPa: number,
  out?: MaxQEnvelopeResult
): MaxQEnvelopeResult {
  const safeQ = Number.isFinite(dynamicPressurePa) ? Math.max(0, dynamicPressurePa) : 0;
  const safeRef = Number.isFinite(maxQRefPa) && maxQRefPa > 0 ? maxQRefPa : DEFAULT_MAX_Q_REF_PA;

  const normalizedLoad = clamp(safeQ / safeRef, 0, 1.5);
  const structuralRumble = smoothstep(0.55, 1.25, normalizedLoad);
  const condensationCollar =
    smoothstep(0.68, 0.98, normalizedLoad) * (1 - 0.18 * smoothstep(1.22, 1.5, normalizedLoad));

  const target = out ?? createMaxQEnvelopeResult();
  target.normalizedLoad = normalizedLoad;
  target.structuralRumble = structuralRumble;
  target.condensationCollar = condensationCollar;
  target.overstressed = normalizedLoad > 1.0;
  return target;
}

// ---------------------------------------------------------------------------
// 4. Solo Atmospheric Reentry Forces (STEEP braking surge / SHALLOW skip lift)
// ---------------------------------------------------------------------------

export interface ReentryForcesResult {
  dragSurgeAccel: number; // >= 0 braking deceleration magnitude (m/s²), opposing velocity
  skipLiftAccel: number; // >= 0 upward Apollo-style lift skip-rebound acceleration (m/s²)
  heatDelta: number; // >= 0 normalized thermal heating delta hint (0..1)
  gLoadHint: number; // >= 0 felt reentry deceleration/lift G-load contribution
}

export function createReentryForcesResult(): ReentryForcesResult {
  return {
    dragSurgeAccel: 0,
    skipLiftAccel: 0,
    heatDelta: 0,
    gLoadHint: 0,
  };
}

/**
 * Computes solo atmospheric reentry braking surge and Apollo-style bank-modulated skip lift.
 * Strictly zeroed in chorus, in vacuum, above the bounce or below entry thresholds.
 * - Drag surge / heating / steep reentry: requires `heatFactor >= 0.15 && speed >= 95`.
 * - `STEEP` entry (`vy < -42`, or `heatFactor > 0.58 && vy < -20`): 4–6G braking surge at `heat >= 0.35 && speed >= 115`.
 * - `SHALLOW` entry: bank-modulated skip targeting `2.56 + 0.22 * heatFactor` normal G.
 *   Lift fades on the rebound from +0.2 to +3.2 m/s and at high positive aerodynamic load.
 */
export function computeReentryForces(
  vy: number,
  speed: number,
  rho: number,
  bankAbsRad: number,
  heatFactor: number,
  isChorus: boolean,
  out?: ReentryForcesResult,
  aeroNormalG?: number
): ReentryForcesResult {
  const target = out ?? createReentryForcesResult();
  if (isChorus) {
    target.dragSurgeAccel = 0;
    target.skipLiftAccel = 0;
    target.heatDelta = 0;
    target.gLoadHint = 0;
    return target;
  }

  const safeVy = Number.isFinite(vy) ? vy : 0;
  const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  const safeRho = Number.isFinite(rho) ? Math.max(0, rho) : 0;
  const safeBank = Number.isFinite(bankAbsRad) ? clamp(Math.abs(bankAbsRad), 0, Math.PI) : 0;
  const safeHeat = Number.isFinite(heatFactor) ? clamp(heatFactor, 0, 1) : 0;

  const atmoGate = smoothstep(0.01, 0.25, safeRho);
  const descentGate = safeVy < 0 ? smoothstep(0, 1.5, -safeVy) : 0;
  const skipVertexGate = 1 - smoothstep(0.2, 3.2, safeVy);

  if (
    atmoGate <= 0 ||
    (descentGate <= 0 && skipVertexGate <= 0) ||
    safeSpeed < 95 ||
    safeHeat < 0.10
  ) {
    target.dragSurgeAccel = 0;
    target.skipLiftAccel = 0;
    target.heatDelta = 0;
    target.gLoadHint = 0;
    return target;
  }

  const speedRamp = smoothstep(95, 115, safeSpeed);
  const reentryGate =
    safeHeat >= 0.15
      ? atmoGate * descentGate * smoothstep(0.15, 0.35, safeHeat) * speedRamp
      : 0;
  const skipGate = atmoGate * skipVertexGate * smoothstep(0.10, 0.22, safeHeat) * speedRamp;

  // Matches evaluateEntryCorridor() thresholds in src/sim/passage.ts without importing passage.ts.
  const steepVyBlend = smoothstep(38, 42, -safeVy);
  const steepHeatBlend =
    safeHeat > 0.5 ? smoothstep(0.50, 0.58, safeHeat) * smoothstep(14, 20, -safeVy) : 0;
  const steepBlend = Math.max(steepVyBlend, steepHeatBlend);

  const shallowBlend = (1 - steepBlend) * (1 - smoothstep(6, 10, -safeVy));

  const optimalWeight = clamp(1 - steepBlend - shallowBlend, 0, 1);

  // Apollo lift-vector roll modulation: wings level (0 rad) = 1.0 upward lift, 90° bank = 0.
  const bankLift = clamp(Math.cos(safeBank), 0, 1);

  // STEEP entry: 4.0–5.85G braking surge (combined vector magnitude stays strictly within 4–6G).
  const steepIntensity = clamp(
    0.45 * smoothstep(20, 75, -safeVy) +
      0.35 * safeHeat +
      0.20 * smoothstep(100, 260, safeSpeed),
    0,
    1
  );
  const steepDragG = 4.0 + 1.85 * steepIntensity;
  const steepSkipG = 0.15 * bankLift;

  // SHALLOW entry: gentle drag with density-compensated Apollo lifting-body normal-G normalization
  // so total felt G stays inside 2.35–2.95G across planetary atmospheric densities and through
  // the bounce apex while preserving linear roll-bank lift modulation (wings level = 1.0, 90° bank = 0).
  const shallowDragG = 0.35 + 0.35 * safeHeat;
  const estAeroNormalG =
    aeroNormalG !== undefined && Number.isFinite(aeroNormalG)
      ? aeroNormalG
      : (0.5 * safeRho * safeSpeed * safeSpeed) / 4800;
  const targetShallowNormalG = 2.56 + 0.22 * safeHeat;
  const shallowNormalGScale =
    estAeroNormalG > 2.45
      ? clamp(1 - (estAeroNormalG - 2.45) / 0.85, 0.0, 1.0)
      : 1.0;
  // The velocity vector turns up before the nose does. Downforce during that interval
  // can cancel the skip entirely. Counter it within a 5 G total lift budget, retaining
  // the 2.6 G cushion limit and applying the same bank/exit gates to both components.
  const cushionG = clamp(targetShallowNormalG - Math.max(0, estAeroNormalG), 0.25, 2.60);
  const adverseLiftG = clamp(-estAeroNormalG, 0, 2.40);
  const shallowSkipG = (cushionG + adverseLiftG) * bankLift * shallowNormalGScale;

  // OPTIMAL corridor: balanced deceleration and mild bank-steerable lift.
  const optT = smoothstep(8, 38, -safeVy);
  const optimalDragG = 1.2 + 1.6 * optT;
  const optimalSkipG = (0.5 + 0.4 * (1 - optT)) * bankLift;

  const dragG =
    (steepDragG * steepBlend + shallowDragG * shallowBlend + optimalDragG * optimalWeight) *
    reentryGate;
  const skipG =
    (steepSkipG * steepBlend + optimalSkipG * optimalWeight) * reentryGate +
    shallowSkipG * shallowBlend * skipGate;

  const dragSurgeAccel = dragG * STD_GRAVITY_MS2;
  const skipLiftAccel = skipG * STD_GRAVITY_MS2;
  const gLoadHint = Math.hypot(dragG, skipG);
  const heatDelta = clamp(
    (0.08 * shallowBlend + 0.22 * optimalWeight + 0.56 * steepBlend) *
      reentryGate *
      clamp(safeSpeed / 220, 0.2, 1.35) *
      (0.6 + 0.4 * safeHeat),
    0,
    1
  );

  target.dragSurgeAccel = dragSurgeAccel;
  target.skipLiftAccel = skipLiftAccel;
  target.heatDelta = heatDelta;
  target.gLoadHint = gLoadHint;
  return target;
}

// ---------------------------------------------------------------------------
// 5. VHF Plasma Blackout Hysteresis State Machine
// ---------------------------------------------------------------------------

export interface VhfPlasmaBlackoutState {
  blackoutActive: boolean;
  blackoutEnteredThisTick: boolean;
  carrierReacquiredThisTick: boolean;
  signalStrength: number; // 1.0 clear -> 0.0 full plasma attenuation
  blackoutEvents: number;
}

export function createVhfPlasmaBlackoutState(): VhfPlasmaBlackoutState {
  return {
    blackoutActive: false,
    blackoutEnteredThisTick: false,
    carrierReacquiredThisTick: false,
    signalStrength: 1,
    blackoutEvents: 0,
  };
}

export function resetVhfPlasmaBlackoutState(
  state: VhfPlasmaBlackoutState
): VhfPlasmaBlackoutState {
  state.blackoutActive = false;
  state.blackoutEnteredThisTick = false;
  state.carrierReacquiredThisTick = false;
  state.signalStrength = 1;
  state.blackoutEvents = 0;
  return state;
}

/**
 * Hysteresis-guarded VHF plasma ionization blackout state machine.
 * - Turns ON when `heatFactor >= 0.42`.
 * - Clears OFF when `heatFactor < 0.30`, emitting `carrierReacquiredThisTick` for squelch pop.
 * - Strictly disabled when `isChorus` is true (always clear, never emits edges).
 */
export function stepVhfPlasmaBlackout(
  state: VhfPlasmaBlackoutState,
  heatFactor: number,
  isChorus: boolean
): VhfPlasmaBlackoutState {
  state.blackoutEnteredThisTick = false;
  state.carrierReacquiredThisTick = false;

  if (isChorus) {
    state.blackoutActive = false;
    state.signalStrength = 1;
    return state;
  }

  const h = Number.isFinite(heatFactor) ? clamp(heatFactor, 0, 1) : 0;

  if (!state.blackoutActive) {
    if (h >= VHF_BLACKOUT_ON_HEAT) {
      state.blackoutActive = true;
      state.blackoutEnteredThisTick = true;
      state.blackoutEvents += 1;
      state.signalStrength = 0;
    } else {
      state.signalStrength = 1 - 0.35 * smoothstep(0.24, VHF_BLACKOUT_ON_HEAT, h);
    }
  } else if (h < VHF_BLACKOUT_OFF_HEAT) {
    state.blackoutActive = false;
    state.carrierReacquiredThisTick = true;
    state.signalStrength = 1;
  } else {
    state.signalStrength = 0;
  }

  return state;
}

// ---------------------------------------------------------------------------
// 6. Cloud Punch-Through Derivative & Stratum Crossing Detector
// ---------------------------------------------------------------------------

export type CloudPunchEvent = 'NONE' | 'ENTER_BASE' | 'EXIT_TOP' | 'EXIT_BASE' | 'ENTER_TOP';

export interface CloudPunchThroughState {
  initialized: boolean;
  prevInCloudFactor: number;
  prevAltM: number;
  inCloudRate: number; // d(inCloudFactor)/dt (1/s)
  whiteoutBloom: number; // 0..1 decaying glare flash
  canopyMoistureBurst: number; // 0..1 decaying canopy droplet burst
  breakoutImpulse: number; // 0..1 decaying breakout impulse on cloud exit
  punchedOutThisTick: boolean;
  punchedInThisTick: boolean;
  lastEvent: CloudPunchEvent;
  cooldownSec: number;
}

export function createCloudPunchThroughState(): CloudPunchThroughState {
  return {
    initialized: false,
    prevInCloudFactor: 0,
    prevAltM: 0,
    inCloudRate: 0,
    whiteoutBloom: 0,
    canopyMoistureBurst: 0,
    breakoutImpulse: 0,
    punchedOutThisTick: false,
    punchedInThisTick: false,
    lastEvent: 'NONE',
    cooldownSec: 0,
  };
}

export function resetCloudPunchThroughState(
  state: CloudPunchThroughState
): CloudPunchThroughState {
  state.initialized = false;
  state.prevInCloudFactor = 0;
  state.prevAltM = 0;
  state.inCloudRate = 0;
  state.whiteoutBloom = 0;
  state.canopyMoistureBurst = 0;
  state.breakoutImpulse = 0;
  state.punchedOutThisTick = false;
  state.punchedInThisTick = false;
  state.lastEvent = 'NONE';
  state.cooldownSec = 0;
  return state;
}

/**
 * Derivative detector (`d(inCloudFactor)/dt`) + cloud stratum crossing detector producing
 * whiteout bloom flash, canopy moisture burst, and breakout impulse envelopes.
 */
export function stepCloudPunchThrough(
  state: CloudPunchThroughState,
  inCloudFactor: number,
  altM: number,
  cloudBaseY: number,
  cloudTopY: number,
  dt: number
): CloudPunchThroughState {
  const cloud = Number.isFinite(inCloudFactor) ? clamp(inCloudFactor, 0, 1) : 0;
  const alt = Number.isFinite(altM) ? altM : 0;
  const baseY = Number.isFinite(cloudBaseY) ? cloudBaseY : 365;
  const topY = Number.isFinite(cloudTopY) && cloudTopY > baseY + 1 ? cloudTopY : baseY + 200;
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

  state.punchedOutThisTick = false;
  state.punchedInThisTick = false;

  if (!state.initialized) {
    state.initialized = true;
    state.prevInCloudFactor = cloud;
    state.prevAltM = alt;
    state.inCloudRate = 0;
    return state;
  }

  if (safeDt > 0) {
    state.cooldownSec = Math.max(0, state.cooldownSec - safeDt);
    state.whiteoutBloom *= Math.exp(-safeDt * 3.8);
    state.canopyMoistureBurst *= Math.exp(-safeDt * 1.4);
    state.breakoutImpulse *= Math.exp(-safeDt * 2.6);
    if (state.whiteoutBloom < 1e-4) state.whiteoutBloom = 0;
    if (state.canopyMoistureBurst < 1e-4) state.canopyMoistureBurst = 0;
    if (state.breakoutImpulse < 1e-4) state.breakoutImpulse = 0;
  }

  const rate = safeDt > 1e-5 ? clamp((cloud - state.prevInCloudFactor) / safeDt, -25, 25) : 0;
  state.inCloudRate = rate;

  const crossedBaseUp = state.prevAltM <= baseY && alt > baseY;
  const crossedBaseDown = state.prevAltM >= baseY && alt < baseY;
  const crossedTopUp = state.prevAltM <= topY && alt > topY;
  const crossedTopDown = state.prevAltM >= topY && alt < topY;

  const rateEnter = state.cooldownSec <= 0 && rate > 1.8 && cloud >= 0.45 && state.prevInCloudFactor < 0.45;
  const stratumEnter = (crossedBaseUp || crossedTopDown) && cloud >= 0.30;

  const rateExit = state.cooldownSec <= 0 && rate < -1.8 && state.prevInCloudFactor >= 0.45 && cloud < 0.45;
  const stratumExit = (crossedTopUp || crossedBaseDown) && state.prevInCloudFactor >= 0.25;

  if (stratumExit || (!stratumEnter && rateExit)) {
    state.punchedOutThisTick = true;
    state.lastEvent = crossedBaseDown ? 'EXIT_BASE' : 'EXIT_TOP';
    const topBonus = crossedBaseDown ? 0.78 : 1.0;
    const strength = clamp(
      (0.5 + 0.5 * Math.max(smoothstep(1.5, 6.0, -rate), state.prevInCloudFactor)) * topBonus,
      0.4,
      1.0
    );
    state.whiteoutBloom = Math.max(state.whiteoutBloom, strength);
    state.canopyMoistureBurst = Math.max(state.canopyMoistureBurst, strength * 0.65);
    state.breakoutImpulse = Math.max(state.breakoutImpulse, strength);
    state.cooldownSec = 0.12;
  } else if (stratumEnter || rateEnter) {
    state.punchedInThisTick = true;
    state.lastEvent = crossedTopDown ? 'ENTER_TOP' : 'ENTER_BASE';
    const strength = clamp(0.45 + 0.55 * Math.max(smoothstep(1.5, 6.0, rate), cloud), 0.45, 1.0);
    state.whiteoutBloom = Math.max(state.whiteoutBloom, strength * 0.72);
    state.canopyMoistureBurst = Math.max(state.canopyMoistureBurst, strength);
    state.cooldownSec = 0.12;
  }

  state.prevInCloudFactor = cloud;
  state.prevAltM = alt;
  return state;
}

// ---------------------------------------------------------------------------
// 7. Curved Planetary Horizon & Atmosphere Limb Params for expeditionSky.ts
// ---------------------------------------------------------------------------

export interface CurvedHorizonParams {
  rVisM: number; // Effective visual planetary radius R_vis (m)
  hEffM: number; // Effective curved-horizon altitude h_eff (m)
  sinTheta: number; // Exact angular limb ratio sin(θ) = R_vis / (R_vis + h_eff), in (0, 1]
  horizonDipRad: number; // Limb depression angle below horizontal: acos(sinTheta) (rad)
  rayleighBlend: number; // 1.0 sea-level blue scatter -> 0.0 vacuum
  starfieldBlend: number; // 0.0 daylight haze -> 1.0 deep orbital starfield
  limbGlow: number; // 0..1 Fresnel atmospheric horizon halo intensity
}

export function createCurvedHorizonParams(): CurvedHorizonParams {
  return {
    rVisM: VISUAL_REF_RADIUS_M,
    hEffM: 0,
    sinTheta: 1,
    horizonDipRad: 0,
    rayleighBlend: 1,
    starfieldBlend: 0,
    limbGlow: 0,
  };
}

/**
 * Computes angular planetary limb depression `sin(θ) = R_vis / (R_vis + h_eff)` plus
 * Rayleigh scattering, starfield emergence, and horizon Fresnel limb halo blends for `expeditionSky.ts`.
 */
export function computeCurvedHorizonParams(
  altM: number,
  planetRadiusM: number,
  scaleHeightM: number,
  out?: CurvedHorizonParams
): CurvedHorizonParams {
  const safeAlt = Number.isFinite(altM) ? Math.max(0, altM) : 0;
  const safeR =
    Number.isFinite(planetRadiusM) && planetRadiusM > 0 ? planetRadiusM : DEFAULT_PLANET_RADIUS_M;
  const safeH =
    Number.isFinite(scaleHeightM) && scaleHeightM > 0 ? scaleHeightM : DEFAULT_SCALE_HEIGHT_M;

  const rVisM = Math.max(500, safeR * (VISUAL_REF_RADIUS_M / DEFAULT_PLANET_RADIUS_M));
  const hEffM =
    safeAlt > 0
      ? Math.pow(safeAlt / REF_KARMAN_ALT_M, 1.65) *
        REF_KARMAN_ALT_M *
        clamp(DEFAULT_SCALE_HEIGHT_M / safeH, 0.5, 2.0)
      : 0;

  const sinTheta = rVisM / (rVisM + hEffM);
  const horizonDipRad = Math.acos(clamp(sinTheta, -1, 1));

  const atmoScaleAlt = REF_KARMAN_ALT_M * clamp(safeH / DEFAULT_SCALE_HEIGHT_M, 0.65, 1.5);
  const rayleighBlend = clamp(1 - smoothstep(0.25 * atmoScaleAlt, 1.05 * atmoScaleAlt, safeAlt), 0, 1);
  const starfieldBlend = clamp(smoothstep(0.32 * atmoScaleAlt, 1.0 * atmoScaleAlt, safeAlt), 0, 1);
  const limbGlow = clamp(
    smoothstep(0.18 * atmoScaleAlt, 0.85 * atmoScaleAlt, safeAlt) *
      (1 - 0.55 * smoothstep(1.8 * atmoScaleAlt, 4.0 * atmoScaleAlt, safeAlt)),
    0,
    1
  );

  const target = out ?? createCurvedHorizonParams();
  target.rVisM = rVisM;
  target.hEffM = hEffM;
  target.sinTheta = sinTheta;
  target.horizonDipRad = horizonDipRad;
  target.rayleighBlend = rayleighBlend;
  target.starfieldBlend = starfieldBlend;
  target.limbGlow = limbGlow;
  return target;
}
