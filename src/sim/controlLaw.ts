import { nextFlightLawMode } from './avionics';
import { CRAFT_SPECS } from './craftSpecs';
import { clamp } from './math';
import { shapeControlAxis } from './propulsion';
import type { ControlState, CraftTierId, RawKeyState } from './types';

export function createInitialControlState(governorActive = true): ControlState {
  return {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0.58,
    throttleLever: 0.58,
    boostRequested: false,
    signature: 0,
    resonanceLock: false,
    firePressed: false,
    governorActive,
    qStiffness: 0,
    stickShaker: 0,
    wingRockSalutePulse: false,
    saluteProgress: 0,
    _saluteSeq: 0,
    _saluteTimer: 0,
    _lastRollDir: 0,
    _prevFireRaw: false,
    trimPitch: 0,
    trimWheelAngle: 0,
    trimRateDir: 0,
    trimResetPulse: false,
    fireHeld: false,
    sasAuthority: 0,
    antiIceEnabled: false,
    flightLaw: governorActive ? 'SAS' : 'DIRECT',
    _holdPitchRad: 0,
    _holdBankRad: 0,
    _holdEngaged: false,
    _rawPitch: 0,
    _rawRoll: 0,
    _rawYaw: 0,
  };
}

export function createEmptyRawKeys(): RawKeyState {
  return {
    pitchUp: false,
    pitchDown: false,
    rollLeft: false,
    rollRight: false,
    yawLeft: false,
    yawRight: false,
    throttleUp: false,
    throttleDown: false,
    signature: false,
    resonanceLock: false,
    fireDisc: false,
    toggleGovernor: false,
    toggleAntiIce: false,
    cycleFlightLaw: false,
    trimUp: false,
    trimDown: false,
    trimReset: false,
  };
}

interface ControlTuning {
  tauAttack: number; // Hold ease-in time constant (s) ~60-85ms
  tauRelease: number; // Spring-return time constant (s) ~50-68ms
  throttleRate: number; // Active thrust spool-up rate while holding Shift (1/s)
  tauSpoolDown: number; // Realistic turbine spool-down time constant to 0.0 when Shift is released (s)
  qRef: number; // Reference dynamic pressure where yoke feels noticeably stiff (Pa)
  trimRate: number; // Trim wheel slew rate (full-scale fraction per second)
}

const TIER_TUNING: Record<CraftTierId, ControlTuning> = {
  sol_drifter: {
    tauAttack: 0.085,
    tauRelease: 0.068,
    throttleRate: 0.72,
    tauSpoolDown: 0.58,
    qRef: CRAFT_SPECS.sol_drifter.qRef,
    trimRate: 0.42,
  },
  velvet_saucer: {
    tauAttack: 0.072,
    tauRelease: 0.058,
    throttleRate: 0.84,
    tauSpoolDown: 0.55,
    qRef: CRAFT_SPECS.velvet_saucer.qRef,
    trimRate: 0.5,
  },
  stardust: {
    tauAttack: 0.06,
    tauRelease: 0.05,
    throttleRate: 0.96,
    tauSpoolDown: 0.48,
    qRef: CRAFT_SPECS.stardust.qRef,
    trimRate: 0.6,
  },
  chronos_dart: {
    tauAttack: 0.052,
    tauRelease: 0.044,
    throttleRate: 1.04,
    tauSpoolDown: 0.44,
    qRef: CRAFT_SPECS.chronos_dart.qRef,
    trimRate: 0.64,
  },
};

function stepAxis(current: number, target: number, dt: number, tauAttack: number, tauRelease: number): number {
  const isReturning = target === 0 || Math.sign(target) !== Math.sign(current);
  // Opposite pressure actively recenters the stick. Keep a neutral release and first tap unchanged.
  const tau = current * target < 0 ? tauRelease * 0.75 : isReturning ? tauRelease : tauAttack;
  const alpha = 1 - Math.exp(-dt / Math.max(0.01, tau));
  const next = current + (target - current) * alpha;
  return Math.abs(next) < 1e-4 && target === 0 ? 0 : clamp(next, -1, 1);
}

/** Spool from the current drive output towards a fixed lever setting. */
export function spoolThrottle(throttle: number, lever: number, dt: number): number {
  const tau = lever >= throttle ? 0.22 : 0.34;
  const alpha = dt > 0 ? 1 - Math.exp(-dt / tau) : 1;
  const next = clamp(throttle + (lever - throttle) * alpha, 0, 1);
  return lever <= 1e-4 && next < 1e-4 ? 0 : next;
}

/**
 * Shared Keyboard -> Continuous Control Law.
 * Used identically by both the human player and AI virtual key-presses
 * so fairness and physical maneuverability parity hold by construction.
 */
export function updateControlLaw(
  state: ControlState,
  raw: RawKeyState,
  dt: number,
  tier: CraftTierId,
  dynamicPressure: number,
  buffet: number,
  stallMargin: number,
  governorCanToggle: boolean
): void {
  const tuning = TIER_TUNING[tier];
  const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
  const safeQ = Number.isFinite(dynamicPressure) ? Math.max(0, dynamicPressure) : 0;
  const safeBuffet = Number.isFinite(buffet) ? clamp(buffet, 0, 1) : 0;
  const safeStallMargin = Number.isFinite(stallMargin) ? clamp(stallMargin, 0, 1) : 1;

  // Dynamic pressure stiffness (0..1): stiffens physical stick feel & gently caps snap rate at high q
  // Waverider active trim preserves crisper high-q control authority on chronos_dart.
  const qStiffness = clamp((safeQ - 1400) / tuning.qRef, 0, 1);
  state.qStiffness = qStiffness;
  const qRateScale = 1 - qStiffness * (tier === 'chronos_dart' ? 0.16 : 0.24);

  const pitchTarget = (raw.pitchUp ? 1 : 0) - (raw.pitchDown ? 1 : 0);
  state.pitchCommand = pitchTarget;
  const rollTarget = (raw.rollRight ? 1 : 0) - (raw.rollLeft ? 1 : 0);
  const yawTarget = (raw.yawRight ? 1 : 0) - (raw.yawLeft ? 1 : 0);

  const effAttack = tuning.tauAttack / qRateScale;
  // Integrate linear internal stick axes cleanly to full [-1, +1] authority, then apply odd-symmetric
  // progressive shaping (silky micro-precision near center + crisp full-deflection snap, zero fixed-point sag!)
  const prevRawPitch = typeof state._rawPitch === 'number' && Number.isFinite(state._rawPitch) ? state._rawPitch : state.pitch;
  const prevRawRoll = typeof state._rawRoll === 'number' && Number.isFinite(state._rawRoll) ? state._rawRoll : state.roll;
  const prevRawYaw = typeof state._rawYaw === 'number' && Number.isFinite(state._rawYaw) ? state._rawYaw : state.yaw;
  // A mechanical short throw precedes the spring, pressure stiffness and
  // nonlinear linkage. Release timing and all steering remain manual.
  if (tier === 'stardust') {
    state.shortThrow = Boolean(raw.finePitch || raw.fineRoll);
    state.meteredPitch = Boolean(raw.meteredPitch);
  }
  const pitchTravel = tier === 'stardust' && raw.finePitch ? 0.4 : 1;
  const rollTravel = tier === 'stardust' && raw.fineRoll ? 0.56 : 1;
  state._rawPitch = stepAxis(prevRawPitch, pitchTarget * pitchTravel, safeDt, effAttack, tuning.tauRelease);
  state._rawRoll = stepAxis(prevRawRoll, rollTarget * rollTravel, safeDt, effAttack, tuning.tauRelease);
  state._rawYaw = stepAxis(prevRawYaw, yawTarget, safeDt, effAttack * 1.1, tuning.tauRelease * 1.1);
  state.pitch = shapeControlAxis(state._rawPitch);
  state.roll = shapeControlAxis(state._rawRoll);
  state.yaw = shapeControlAxis(state._rawYaw);

  // Persistent Smooth Throttle Quadrant vs Legacy Momentary Spool-Down:
  // - In 'persistent' mode (default for human pilots): Shift advances `throttleLever` and HOLDS that
  //   exact power setting on release; X retards `throttleLever` and holds (all the way down to 0% IDLE GLIDE);
  //   `throttleCut` snaps lever immediately to 0.0. Live engine `throttle` spools smoothly toward `throttleLever`.
  // - In 'momentary' mode (default when omitted for legacy tests / AI): preserves exact turbine spool-down to 0.0.
  if (raw.throttleMode === 'persistent') {
    const safeCurThrottle = Number.isFinite(state.throttle) ? clamp(state.throttle, 0, 1) : 0;
    let lever =
      typeof state.throttleLever === 'number' && Number.isFinite(state.throttleLever)
        ? clamp(state.throttleLever, 0, 1)
        : safeCurThrottle;
    if (raw.throttleCut) {
      lever = 0;
    } else if (raw.throttleDown) {
      lever = clamp(lever - 0.95 * safeDt, 0, 1);
    } else if (raw.throttleUp) {
      lever = clamp(lever + tuning.throttleRate * safeDt, 0, 1);
    }
    state.throttleLever = lever;

    state.throttle = spoolThrottle(safeCurThrottle, lever, safeDt);
  } else {
    if (raw.throttleDown || raw.throttleCut) {
      const cutAlpha = 1 - Math.exp(-safeDt / 0.14);
      state.throttle *= 1 - cutAlpha;
    } else if (raw.throttleUp) {
      state.throttle = clamp(state.throttle + tuning.throttleRate * safeDt, 0, 1);
    } else {
      const spoolAlpha = 1 - Math.exp(-safeDt / tuning.tauSpoolDown);
      state.throttle *= 1 - spoolAlpha;
    }
    if (!raw.throttleUp && state.throttle < 1e-4) {
      state.throttle = 0;
    }
    state.throttle = clamp(state.throttle, 0, 1);
    state.throttleLever = state.throttle;
  }

  state.boostRequested = Boolean(raw.boost);

  // Craft signature verb (Space) smooth ramp
  const sigTarget = raw.signature ? 1 : 0;
  state.signature = clamp(
    state.signature + (sigTarget - state.signature) * (1 - Math.exp(-safeDt / 0.055)),
    0,
    1
  );

  // Resonance lock (hold) & Harmonic Disc edge/repeat trigger
  state.resonanceLock = raw.resonanceLock;
  state.firePressed = raw.fireDisc && !state._prevFireRaw;
  state._prevFireRaw = raw.fireDisc;
  state.fireHeld = raw.fireDisc;

  // Physical pitch-trim wheel (T = nose-up, G = nose-down). The wheel winds a trim tab that biases
  // the elevator / Coandă rim balance in the aero model — it never bypasses the airflow.
  const trimDir = (raw.trimUp ? 1 : 0) - (raw.trimDown ? 1 : 0);
  state.trimRateDir = trimDir;
  if (trimDir !== 0) {
    // Vernier near neutral cruise for fine hands-off dialing; accelerates smoothly when wound out
    const rate = tuning.trimRate * (0.48 + 0.52 * Math.min(1, Math.abs(state.trimPitch) * 1.85));
    const prev = state.trimPitch;
    state.trimPitch = clamp(state.trimPitch + trimDir * rate * safeDt, -1, 1);
    state.trimWheelAngle += (state.trimPitch - prev) * 14.0;
  }
  // B: auto-trim request (the engine solves the level-flight trim and applies it)
  state.trimResetPulse = Boolean(raw.trimReset);

  if (raw.toggleAntiIce) {
    state.antiIceEnabled = !state.antiIceEnabled;
  }

  if (raw.cycleFlightLaw) {
    state.flightLaw = nextFlightLawMode(state.flightLaw);
    state.governorActive = state.flightLaw !== 'DIRECT';
    if (state.flightLaw !== 'TRIM_HOLD') {
      state._holdEngaged = false;
    }
  } else if (raw.toggleGovernor && governorCanToggle) {
    state.governorActive = !state.governorActive;
    state.flightLaw = state.governorActive ? 'SAS' : 'DIRECT';
    state._holdEngaged = false;
  }

  // Stick shaker amplitude driven by real aerodynamic stall margin & buffet
  state.stickShaker = clamp((1 - safeStallMargin) * 0.75 + safeBuffet * 0.65, 0, 1);

  // Physical Honor Gesture: Wing-Rock Salute (rapid A-D-A or D-A-D within 1.1 seconds)
  state.wingRockSalutePulse = false;
  if (state._saluteTimer > 0) {
    state._saluteTimer = Math.max(0, state._saluteTimer - safeDt);
    if (state._saluteTimer === 0) {
      state._saluteSeq = 0;
      state._lastRollDir = 0;
    }
  }

  // Keep the last direction during a held third stroke and pauses within
  // a salute. Once the completed stroke is released, either wing can lead
  // a fresh signal, even if the first gesture was too shallow to be seen.
  if (rollTarget === 0 && state._saluteSeq === 0) state._lastRollDir = 0;
  if (rollTarget !== 0 && rollTarget !== state._lastRollDir) {
    if (state._saluteSeq === 0) {
      state._saluteSeq = 1;
      state._saluteTimer = 1.15;
    } else if (state._saluteTimer > 0) {
      state._saluteSeq += 1;
      state._saluteTimer = 0.85;
      if (state._saluteSeq >= 3) {
        state.wingRockSalutePulse = true;
        state._saluteSeq = 0;
        state._saluteTimer = 0;
      }
    }
    state._lastRollDir = rollTarget;
  }
  state.saluteProgress = state._saluteSeq / 3;
}
