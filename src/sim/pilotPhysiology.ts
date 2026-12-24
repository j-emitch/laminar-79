/**
 * Cohesive Two-Stage Visceral High-G & Ultra-High-G Stoll–Mosely Pilot Physiology Module (Item B).
 *
 * Pure TypeScript — zero Three.js, DOM, or WebAudio dependencies.
 * Strictly zero per-tick heap allocations (in-place mutation on PilotPhysiologyState),
 * with full Number.isFinite guards before every clamp.
 *
 * Three physically grounded flight-physiology bands:
 *  - Band 1 (3.2G .. 7.5G): Exhilarating High-G Adrenaline Zone — ZERO greyout or blackout!
 *    Drives visceral speed/vapor/headrest/anti-G-suit/O2-breathing immersion.
 *  - Band 2 (> 7.5G sustained +G, or < -2.6G sustained -G): Ultra-High-G Perfusion Drain —
 *    Stoll–Mosely cerebral perfusion reserve drains nonlinearly, triggering progressive
 *    greyout/tunnel vision (or negative-G redout) and muffled arterial heartbeat warning.
 *  - Band 3 (cerebralPerfusion <= 0): True G-LOC Blackout Incapacitation (~3.0s unconscious +
 *    1.2s ALOC wake-up bloom). Pilot hands go limp, controls slump asymmetrically, Boost locks
 *    out, and the craft genuinely departs into an aerodynamic stall or spiral dive for a
 *    dramatic wake-up recovery!
 */

import { clamp } from './math';

export const HIGH_G_ADRENALINE_START = 3.2;
export const ULTRA_G_DRAIN_THRESHOLD = 7.5;
export const NEG_G_REDOUT_THRESHOLD = -2.6;
// Game tuning: one full redout of warning, then about 2.8 s of continuous
// −15 g or 6.4 s of −7.5 g to spend a fresh pilot's remaining perfusion.
const REDOUT_EXPOSURE_TO_BLACKOUT = 16;
export const GLOC_INCAPACITATION_SEC = 3.0;
export const GLOC_WAKE_BLOOM_SEC = 1.25;
export const MOTOR_RECOVERY_SEC = 1.6;
export const AGSM_VALSALVA_PERIOD_SEC = 2.5;
export const DEFAULT_KARMAN_ALTITUDE_M = 1200;

export interface PilotPhysiologyState {
  // Shared 120 Hz respiratory clock for the mask, visor, shoulders and head.
  // Exertion is sensory only. It never modifies controls, loads or protection.
  breathCycle: number;
  exertion: number;
  cerebralPerfusion: number; // 1.0 = full arterial perfusion, 0.0 = G-LOC threshold
  adrenalineIntensity: number; // 0..1 visceral exhilaration intensity in 3.2G..7.5G sweet spot
  greyoutFactor: number; // 0..1 progressive tunnel-vision greyout (>7.5G perfusion drop)
  blackoutFactor: number; // 0..1 full visual blackout during G-LOC + ALOC wake bloom
  redoutFactor: number; // 0..1 negative-G venous redout haze (<-2.6G)
  earMuffleFactor: number; // 0..1 physiological audio low-pass muffling & heartbeat prominence
  glocActive: boolean; // True while pilot is unconscious (controls limp / unresponsive!)
  glocTimerSec: number; // Remaining unconsciousness duration (s)
  glocRecoveryTimerSec: number; // Remaining ALOC wake-up bloom duration (s)
  glocSlumpRollSign: 1 | -1; // Deterministic wing-drop slump direction captured on G-LOC entry
  glocEnteredThisTick: boolean; // One-tick edge when pilot blacks out
  glocWokeUpThisTick: boolean; // One-tick edge when pilot regains consciousness
  limpPitchCmd: number; // Slumped uncontrolled pitch command while glocActive (-1..+1)
  limpRollCmd: number; // Slumped asymmetric roll command while glocActive (-1..+1)
  limpYawCmd: number; // Slumped rudder drift while glocActive (-1..+1)
  agsmActive: boolean; // True while active Anti-G Straining Maneuver brace is engaged
  stamina: number; // 0..1 pilot muscular reserve for AGSM bracing
  heartRateBpm: number; // 58..195 bpm arterial pulse driven by G, AGSM & thermal stress
  breathRateHz: number; // 0.2..1.4 Hz respiration cadence
  thermalStress: number; // 0..1 cumulative cockpit thermal/re-entry stress
  motorSteadiness: number; // 0..1 pilot fine motor steadiness (drops on G-LOC, fatigue, heavy heat)
  motorRecoveryTimerSec: number; // Remaining ALOC motor steadiness ramp duration (s)
  agsmCycleSec: number; // 0..2.5s rhythmic AGSM Valsalva breathing cycle timer
}

export interface PilotPhysiologyInput {
  dt: number;
  gLoad: number; // Normal felt G-load (+1G level, >7.5G ultra-G, <-2.6G negative G)
  bankRad: number; // Current craft bank angle (rad, + = right wing down)
  aglM: number; // Current altitude above ground/water (m) for recoverable wake-up safeguard
  decohered: boolean;
  agsmBrace?: boolean; // KeyU active anti-G straining maneuver brace
  reentryHeatFactor?: number; // 0..1 normalized atmospheric re-entry heating
  ambientTempC?: number; // °C outside air temperature
  altitudeM?: number; // m geometric altitude
  karmanAltitudeM?: number; // Optional effective Karman altitude (m, defaults to 1200)
}

export function createPilotPhysiologyState(): PilotPhysiologyState {
  return {
    breathCycle: 0,
    exertion: 0,
    cerebralPerfusion: 1.0,
    adrenalineIntensity: 0,
    greyoutFactor: 0,
    blackoutFactor: 0,
    redoutFactor: 0,
    earMuffleFactor: 0,
    glocActive: false,
    glocTimerSec: 0,
    glocRecoveryTimerSec: 0,
    glocSlumpRollSign: 1,
    glocEnteredThisTick: false,
    glocWokeUpThisTick: false,
    limpPitchCmd: 0,
    limpRollCmd: 0,
    limpYawCmd: 0,
    agsmActive: false,
    stamina: 1.0,
    heartRateBpm: 72,
    breathRateHz: 0.25,
    thermalStress: 0,
    motorSteadiness: 1.0,
    motorRecoveryTimerSec: 0,
    agsmCycleSec: 0,
  };
}

export function resetPilotPhysiologyState(state: PilotPhysiologyState): PilotPhysiologyState {
  state.breathCycle = 0;
  state.exertion = 0;
  state.cerebralPerfusion = 1.0;
  state.adrenalineIntensity = 0;
  state.greyoutFactor = 0;
  state.blackoutFactor = 0;
  state.redoutFactor = 0;
  state.earMuffleFactor = 0;
  state.glocActive = false;
  state.glocTimerSec = 0;
  state.glocRecoveryTimerSec = 0;
  state.glocSlumpRollSign = 1;
  state.glocEnteredThisTick = false;
  state.glocWokeUpThisTick = false;
  state.limpPitchCmd = 0;
  state.limpRollCmd = 0;
  state.limpYawCmd = 0;
  state.agsmActive = false;
  state.stamina = 1.0;
  state.heartRateBpm = 72;
  state.breathRateHz = 0.25;
  state.thermalStress = 0;
  state.motorSteadiness = 1.0;
  state.motorRecoveryTimerSec = 0;
  state.agsmCycleSec = 0;
  return state;
}

/**
 * Advances the two-stage pilot G-physiology & G-LOC blackout state strictly in place on `state`
 * (zero heap allocations, full NaN/Infinity guards).
 */
export function stepPilotPhysiology(
  state: PilotPhysiologyState,
  input: PilotPhysiologyInput
): PilotPhysiologyState {
  const dt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.1) : 0;
  const gLoad = Number.isFinite(input.gLoad) ? input.gLoad : 1;
  const bankRad = Number.isFinite(input.bankRad) ? clamp(input.bankRad, -Math.PI, Math.PI) : 0;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 200;
  const agsmBrace = Boolean(input.agsmBrace);
  const reentryHeat = Number.isFinite(input.reentryHeatFactor)
    ? clamp(input.reentryHeatFactor!, 0, 1)
    : 0;
  const hasAmbientTemp = input.ambientTempC !== undefined && Number.isFinite(input.ambientTempC);
  const ambientTempC = hasAmbientTemp ? input.ambientTempC! : 15;
  const altitudeM =
    input.altitudeM !== undefined && Number.isFinite(input.altitudeM)
      ? Math.max(0, input.altitudeM)
      : aglM;

  // Sanitize state fields against external NaN corruption
  if (!Number.isFinite(state.cerebralPerfusion)) state.cerebralPerfusion = 1;
  if (!Number.isFinite(state.adrenalineIntensity)) state.adrenalineIntensity = 0;
  if (!Number.isFinite(state.greyoutFactor)) state.greyoutFactor = 0;
  if (!Number.isFinite(state.blackoutFactor)) state.blackoutFactor = 0;
  if (!Number.isFinite(state.redoutFactor)) state.redoutFactor = 0;
  if (!Number.isFinite(state.earMuffleFactor)) state.earMuffleFactor = 0;
  if (!Number.isFinite(state.glocTimerSec)) state.glocTimerSec = 0;
  if (!Number.isFinite(state.glocRecoveryTimerSec)) state.glocRecoveryTimerSec = 0;
  if (!Number.isFinite(state.stamina)) state.stamina = 1.0;
  if (!Number.isFinite(state.heartRateBpm)) state.heartRateBpm = 72;
  if (!Number.isFinite(state.breathRateHz)) state.breathRateHz = 0.25;
  if (!Number.isFinite(state.thermalStress)) state.thermalStress = 0;
  if (!Number.isFinite(state.motorSteadiness)) state.motorSteadiness = 1.0;
  if (!Number.isFinite(state.motorRecoveryTimerSec)) state.motorRecoveryTimerSec = 0;
  if (!Number.isFinite(state.agsmCycleSec)) state.agsmCycleSec = 0;

  state.glocEnteredThisTick = false;
  state.glocWokeUpThisTick = false;

  // Respiratory effort rises faster than it subsides. A sustained push
  // can leave the pilot panting even after the seat has unloaded.
  const previous = Number.isFinite(state.exertion) ? clamp(state.exertion, 0, 1) : 0;
  const demand = input.decohered ? 0 : Math.max(
    clamp((Math.abs(gLoad) - 2) / 4, 0, 1), 1 - state.cerebralPerfusion, state.redoutFactor,
  );
  state.exertion = previous + (demand - previous) * (1 - Math.exp(-dt / (demand > previous ? 0.32 : 2.6)));
  const phase = Number.isFinite(state.breathCycle) ? clamp(state.breathCycle, 0, 1) : 0;
  state.breathCycle = (phase + dt * (0.22 + 0.33 * state.exertion)) % 1;

  if (input.decohered) {
    state.glocActive = false;
    state.glocTimerSec = 0;
    state.glocRecoveryTimerSec = 0;
    state.motorRecoveryTimerSec = 0;
    state.agsmCycleSec = 0;
    state.agsmActive = false;
    state.cerebralPerfusion = clamp(state.cerebralPerfusion + dt * 0.65, 0, 1);
    state.stamina = clamp(state.stamina + dt * 0.4, 0, 1);
    state.motorSteadiness = clamp(state.motorSteadiness + dt * 0.75, 0, 1);
    state.adrenalineIntensity = Math.max(0, state.adrenalineIntensity - dt * 2.0);
    state.greyoutFactor = Math.max(0, state.greyoutFactor - dt * 1.5);
    state.blackoutFactor = Math.max(0, state.blackoutFactor - dt * 1.2);
    state.redoutFactor = Math.max(0, state.redoutFactor - dt * 1.8);
    state.earMuffleFactor = Math.max(0, state.earMuffleFactor - dt * 1.5);
    state.thermalStress = Math.max(0, state.thermalStress - dt * 0.8);
    state.heartRateBpm = clamp(state.heartRateBpm + (72 - state.heartRateBpm) * Math.min(1, dt * 1.8), 58, 195);
    state.breathRateHz = clamp(state.breathRateHz + (0.25 - state.breathRateHz) * Math.min(1, dt * 1.8), 0.2, 1.4);
    state.limpPitchCmd = 0;
    state.limpRollCmd = 0;
    state.limpYawCmd = 0;
    return state;
  }

  // 0. Thermal stress coupling (re-entry plasma heat + extreme cockpit ambient temps >38°C or <-5°C)
  const hotTempStress = ambientTempC > 38 ? clamp((ambientTempC - 38) / 28, 0, 0.75) : 0;
  const coldTempStress = ambientTempC < -5 ? clamp((-5 - ambientTempC) / 35, 0, 0.6) : 0;
  const targetThermal = clamp(Math.max(reentryHeat, hotTempStress, coldTempStress * 0.85), 0, 1);
  const thermalRate = targetThermal > state.thermalStress ? 1.8 : 0.45;
  state.thermalStress = clamp(
    state.thermalStress + (targetThermal - state.thermalStress) * (1 - Math.exp(-dt * thermalRate)),
    0,
    1
  );

  // 0b. Altitude-relative exosphere hypoxia / O2 demand (used by stamina, perfusion, motor steadiness & cardiorespiratory loop)
  const karmanAlt =
    input.karmanAltitudeM !== undefined && Number.isFinite(input.karmanAltitudeM) && input.karmanAltitudeM > 200
      ? input.karmanAltitudeM
      : DEFAULT_KARMAN_ALTITUDE_M;
  const altHypoxia = clamp((altitudeM - karmanAlt * 0.78) / (karmanAlt * 1.15), 0, 0.45);
  const exoO2Demand = clamp((altitudeM - karmanAlt * 0.82) / (karmanAlt * 0.35), 0, 1);

  // Active Anti-G Straining Maneuver (AGSM) brace: +1.4g +G threshold, 38% slower drain, costs stamina
  const canAgsm = agsmBrace && !state.glocActive && state.stamina > 0.05;
  state.agsmActive = canAgsm;
  if (canAgsm) {
    const exoDrainExtra = 0.06 * exoO2Demand;
    state.stamina = clamp(state.stamina - (0.19 + exoDrainExtra) * dt, 0, 1);
    if (state.stamina <= 0.05) {
      state.agsmActive = false;
      state.agsmCycleSec = 0;
    } else {
      state.agsmCycleSec = (state.agsmCycleSec + dt) % AGSM_VALSALVA_PERIOD_SEC;
    }
  } else {
    state.agsmCycleSec = 0;
    if (!agsmBrace && gLoad < 4.0) {
      const unloadFactor = clamp((4.0 - Math.max(0, gLoad)) / 3.0, 0.25, 1.0);
      const exoRecoveryScale = 1 - 0.45 * exoO2Demand;
      state.stamina = clamp(
        state.stamina + (0.14 + 0.10 * unloadFactor) * exoRecoveryScale * dt,
        0,
        1
      );
    }
  }

  // 1. Band 1 — Visceral High-G Adrenaline Sweet Spot (3.2G .. 7.5G+, NO vision dimming!)
  const rawAdrenaline = clamp((gLoad - HIGH_G_ADRENALINE_START) / 3.8, 0, 1);
  const adrenAlpha = 1 - Math.exp(-dt * 7.5);
  state.adrenalineIntensity = clamp(
    state.adrenalineIntensity + (rawAdrenaline - state.adrenalineIntensity) * adrenAlpha,
    0,
    1
  );

  // A push into redout is still a loaded maneuver. Use the same seat thresholds
  // for recovery, the wake transition and the visible response.
  const redoutLoad = gLoad < NEG_G_REDOUT_THRESHOLD;
  const overload = gLoad > ULTRA_G_DRAIN_THRESHOLD;
  const effectivePlusGThreshold = state.agsmActive
    ? ULTRA_G_DRAIN_THRESHOLD + 1.4
    : ULTRA_G_DRAIN_THRESHOLD;
  const effectiveOverload = gLoad > effectivePlusGThreshold;
  // The visible haze saturates, exposure does not. Integrate the fraction of
  // the crossing tick beyond full redout too. Releasing briefly clears only
  // the elapsed portion of the haze, even on an immediate second push.
  const redout = redoutLoad
    ? state.redoutFactor + (0.28 + (NEG_G_REDOUT_THRESHOLD - gLoad) * 0.45) * dt
    : state.redoutFactor - dt * 0.95;
  state.redoutFactor = clamp(redout, 0, 1);

  // 2. Band 2 & Band 3 — Ultra-High-G Stoll–Mosely Cerebral Perfusion & G-LOC Blackout
  const lowReserveHypoxia = clamp((0.6 - state.stamina) / 0.6, 0, 1);
  const highGHypoxia = clamp((Math.abs(gLoad) - 2.5) / 5.0, 0, 1);
  const agsmHypoxia = state.agsmActive ? 0.35 : 0;
  const hypoxicStrain = clamp(lowReserveHypoxia * 0.65 + highGHypoxia * 0.55 + agsmHypoxia, 0, 1);
  // Subtle sustained-exosphere ceiling (0.92 at 1G rested, down to ~0.58 under heavy G/AGSM + low reserve — never instant blackout)
  const hypoxiaPerfCap = 1.0 - exoO2Demand * (0.08 + 0.34 * hypoxicStrain);

  if (state.glocActive) {
    // Pilot is unconscious: timer counts down; perfusion gradually restores once G relaxes
    state.glocTimerSec = Math.max(0, state.glocTimerSec - dt);
    if (!redoutLoad && gLoad < 5.5) {
      state.cerebralPerfusion = clamp(state.cerebralPerfusion + dt * 0.24, 0, 0.68);
    }

    // Blackout ramps swiftly to full 1.0 total darkness while unconscious
    const blkAlpha = 1 - Math.exp(-dt * 9.5);
    state.blackoutFactor = clamp(state.blackoutFactor + (1.0 - state.blackoutFactor) * blkAlpha, 0, 1);
    state.greyoutFactor = clamp(Math.max(state.greyoutFactor, 0.85), 0, 1);
    state.earMuffleFactor = clamp(state.earMuffleFactor + (1.0 - state.earMuffleFactor) * blkAlpha, 0, 1);

    // The slump lasts only for the incapacitation interval. If the pilot is
    // still loaded afterwards, let the stick spring back through the engine's
    // input filter. Holding it aft until wake can sustain the blackout itself.
    const lowAltSafe = clamp((aglM - 40) / 45, 0, 1);
    const phaseFrac = clamp(state.glocTimerSec / GLOC_INCAPACITATION_SEC, 0, 1);
    if (phaseFrac > 0) {
      const pullProfile = phaseFrac > 0.36 ? 1.0 : 0.62;
      const rollProfile = phaseFrac > 0.36 ? 0.26 : 0.66;
      state.limpPitchCmd = pullProfile * (0.18 + 0.82 * lowAltSafe);
      state.limpRollCmd = state.glocSlumpRollSign * (rollProfile * (0.35 + 0.65 * lowAltSafe));
      state.limpYawCmd = state.glocSlumpRollSign * (phaseFrac > 0.36 ? 0.18 : 0.42);
    } else {
      state.limpPitchCmd = 0;
      state.limpRollCmd = 0;
      state.limpYawCmd = 0;
    }

    // Hold motor steadiness depressed while unconscious
    state.motorSteadiness = 0.25;
    state.motorRecoveryTimerSec = MOTOR_RECOVERY_SEC;

    if (state.glocTimerSec <= 0 && !redoutLoad && !overload) {
      state.glocActive = false;
      state.glocRecoveryTimerSec = GLOC_WAKE_BLOOM_SEC;
      state.motorRecoveryTimerSec = MOTOR_RECOVERY_SEC;
      state.motorSteadiness = 0.25;
      state.glocWokeUpThisTick = true;
      // Restore partial perfusion on wake-up so pilot isn't instantly re-blacked-out on frame 1 of recovery
      state.cerebralPerfusion = Math.max(state.cerebralPerfusion, 0.58);
    }
  } else {
    // Conscious pilot: integrate cerebral perfusion reserve
    if (effectiveOverload) {
      const excessG = gLoad - effectivePlusGThreshold;
      // Nonlinear Stoll-Mosely curve: 8.5G drains ~0.24/s (~4s), 9.5G drains ~0.65/s (~1.5s), 11G drains ~1.4/s (<0.8s)
      const drainScale = state.agsmActive ? 0.62 : 1.0;
      const drainPerSec = 0.24 * Math.pow(excessG, 1.45) * drainScale;
      state.cerebralPerfusion = clamp(state.cerebralPerfusion - drainPerSec * dt, 0, 1);
    } else if (redoutLoad) {
      const loss = Math.max(0, redout - 1) / REDOUT_EXPOSURE_TO_BLACKOUT;
      state.cerebralPerfusion = clamp(state.cerebralPerfusion - loss, 0, 1);
    } else if (gLoad < 5.6 && state.cerebralPerfusion < hypoxiaPerfCap) {
      // Rapid arterial re-perfusion once pilot unloads below 5.6G (capped at exosphere hypoxic ceiling)
      const unloadBonus = clamp((5.6 - Math.max(0, gLoad)) / 4.6, 0.2, 1.0);
      const recoverPerSec = 0.36 + unloadBonus * 0.42;
      state.cerebralPerfusion = Math.min(
        hypoxiaPerfCap,
        clamp(state.cerebralPerfusion + recoverPerSec * dt, 0, 1)
      );
    } else if (exoO2Demand > 0 && state.cerebralPerfusion > hypoxiaPerfCap) {
      // Gentle sustained-exosphere hypoxic perfusion drift (never instant blackout during short breakouts)
      const hypoAlpha = 1 - Math.exp(-dt * (0.22 + 0.14 * hypoxicStrain) * exoO2Demand);
      state.cerebralPerfusion = clamp(
        state.cerebralPerfusion + (hypoxiaPerfCap - state.cerebralPerfusion) * hypoAlpha,
        0,
        1
      );
    }

    // Trigger G-LOC blackout when perfusion hits 0.0!
    if (state.cerebralPerfusion <= 0.001) {
      const lowAltSafe = clamp((aglM - 40) / 45, 0, 1);
      state.cerebralPerfusion = 0;
      state.glocActive = true;
      state.agsmActive = false;
      state.agsmCycleSec = 0;
      state.glocTimerSec = GLOC_INCAPACITATION_SEC;
      state.glocRecoveryTimerSec = 0;
      state.motorRecoveryTimerSec = MOTOR_RECOVERY_SEC;
      state.motorSteadiness = 0.25;
      state.glocSlumpRollSign = bankRad >= 0 ? 1 : -1;
      state.glocEnteredThisTick = true;
      state.limpPitchCmd = 1.0 * (0.18 + 0.82 * lowAltSafe);
      state.limpRollCmd = state.glocSlumpRollSign * (0.62 * (0.35 + 0.65 * lowAltSafe));
      state.limpYawCmd = state.glocSlumpRollSign * 0.38;
      state.blackoutFactor = Math.max(state.blackoutFactor, 0.55);
      state.greyoutFactor = 1.0;
      state.earMuffleFactor = Math.max(state.earMuffleFactor, 0.72);
    } else {
      // Conscious ALOC wake-up bloom decay
      if (state.glocRecoveryTimerSec > 0) {
        state.glocRecoveryTimerSec = Math.max(0, state.glocRecoveryTimerSec - dt);
      }
      // Fine motor steadiness ramps smoothly back to 1.0 over ~1.6s after ALOC wake-up,
      // and dips slightly below 0.9 under extreme stamina exhaustion (<0.25), heavy heat (>0.7), or sustained exosphere hypoxia.
      if (state.motorRecoveryTimerSec > 0) {
        state.motorRecoveryTimerSec = Math.max(0, state.motorRecoveryTimerSec - dt);
      }
      const motorRecProgress = clamp(1 - state.motorRecoveryTimerSec / MOTOR_RECOVERY_SEC, 0, 1);
      const motorRecSmooth = motorRecProgress * motorRecProgress * (3 - 2 * motorRecProgress);
      const recoveryCap = 0.25 + 0.75 * motorRecSmooth;
      const fatigueDip =
        state.stamina < 0.25 ? clamp((0.25 - state.stamina) / 0.25, 0, 1) * 0.18 : 0;
      const thermalDip =
        state.thermalStress > 0.7 ? clamp((state.thermalStress - 0.7) / 0.3, 0, 1) * 0.16 : 0;
      const hypoxiaDip = exoO2Demand * (0.03 + 0.08 * hypoxicStrain);
      const steadyTarget = Math.min(clamp(1.0 - fatigueDip - thermalDip - hypoxiaDip, 0.72, 1.0), recoveryCap);
      const steadRate =
        state.motorRecoveryTimerSec > 0
          ? 14.0
          : steadyTarget < state.motorSteadiness
            ? 3.5
            : 5.0;
      const steadAlpha = 1 - Math.exp(-dt * steadRate);
      state.motorSteadiness = clamp(
        state.motorSteadiness + (steadyTarget - state.motorSteadiness) * steadAlpha,
        0.25,
        1.0
      );

      // Greyout ONLY engages once perfusion drops below 0.62 (STRICTLY 0 in the 3.2G..7.5G adrenaline zone!)
      const targetGrey =
        state.cerebralPerfusion < 0.62
          ? clamp((0.62 - state.cerebralPerfusion) / 0.54, 0, 1)
          : 0;
      const greyAlpha = 1 - Math.exp(-dt * (targetGrey > state.greyoutFactor ? 7.0 : 4.2));
      state.greyoutFactor = clamp(state.greyoutFactor + (targetGrey - state.greyoutFactor) * greyAlpha, 0, 1);

      // Blackout blooms smoothly back to 0 during wake-up recovery (or stays 0 when healthy)
      const targetBlackout =
        state.glocRecoveryTimerSec > 0
          ? clamp(Math.pow(state.glocRecoveryTimerSec / GLOC_WAKE_BLOOM_SEC, 1.35), 0, 0.92)
          : state.cerebralPerfusion < 0.14
            ? clamp((0.14 - state.cerebralPerfusion) / 0.14, 0, 0.45)
            : 0;
      const blkAlpha = 1 - Math.exp(-dt * 5.2);
      state.blackoutFactor = clamp(
        state.blackoutFactor + (targetBlackout - state.blackoutFactor) * blkAlpha,
        0,
        1
      );

      // Ear muffling follows greyout & blackout recovery
      const targetMuffle = clamp(Math.max(state.greyoutFactor * 0.78, state.blackoutFactor), 0, 1);
      const mufAlpha = 1 - Math.exp(-dt * 6.0);
      state.earMuffleFactor = clamp(
        state.earMuffleFactor + (targetMuffle - state.earMuffleFactor) * mufAlpha,
        0,
        1
      );

      state.limpPitchCmd = 0;
      state.limpRollCmd = 0;
      state.limpYawCmd = 0;
    }
  }

  // 3. Physiological Heart Rate & Respiration Rate (coupled to G-load, rhythmic AGSM Valsalva, thermal stress & exosphere cabin O2)
  const gStress = clamp((Math.abs(gLoad) - 1.5) / 7.5, 0, 1);
  const agsmExert = state.agsmActive ? 1.0 : 0.0;
  const valsalvaLoad = clamp((Math.abs(gLoad) - 1.5) / 5.0, 0.25, 1.0);
  const valsalvaWave =
    0.5 - 0.5 * Math.cos((state.agsmCycleSec / AGSM_VALSALVA_PERIOD_SEC) * Math.PI * 2);
  const valsalvaPulse = state.agsmActive ? Math.pow(valsalvaWave, 3.0) * valsalvaLoad : 0;

  const targetHr = state.glocActive
    ? 64 + state.thermalStress * 18
    : 72 +
      gStress * 58 +
      state.adrenalineIntensity * 28 +
      agsmExert * 34 +
      valsalvaPulse * 8 +
      state.thermalStress * 22 +
      (1 - state.cerebralPerfusion) * 24 +
      altHypoxia * 16 +
      exoO2Demand * 14;
  const clampedHr = clamp(targetHr, 58, 195);
  const hrAlpha = 1 - Math.exp(-dt * (clampedHr > state.heartRateBpm ? 2.6 : 0.75));
  state.heartRateBpm = clamp(state.heartRateBpm + (clampedHr - state.heartRateBpm) * hrAlpha, 58, 195);

  const targetBreath = state.glocActive
    ? 0.22
    : 0.25 +
      gStress * 0.34 +
      agsmExert * 0.42 +
      valsalvaPulse * 0.24 +
      state.thermalStress * 0.24 +
      state.adrenalineIntensity * 0.14 +
      altHypoxia * 0.18 +
      exoO2Demand * 0.14;
  const clampedBreath = clamp(targetBreath, 0.2, 1.4);
  const breathAlpha = 1 - Math.exp(-dt * (clampedBreath > state.breathRateHz ? 3.2 : 1.0));
  state.breathRateHz = clamp(
    state.breathRateHz + (clampedBreath - state.breathRateHz) * breathAlpha,
    0.2,
    1.4
  );

  return state;
}
