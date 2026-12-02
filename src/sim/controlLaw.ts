import { nextFlightLawMode } from './avionics';
import { clamp } from './math';
import type { ControlState, CraftTierId, RawKeyState } from './types';

export function createInitialControlState(governorActive = true): ControlState {
  return {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0.58,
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
    qRef: 6800,
    trimRate: 0.42,
  },
  velvet_saucer: {
    tauAttack: 0.072,
    tauRelease: 0.058,
    throttleRate: 0.84,
    tauSpoolDown: 0.55,
    qRef: 8200,
    trimRate: 0.5,
  },
  stardust: {
    tauAttack: 0.06,
    tauRelease: 0.05,
    throttleRate: 0.96,
    tauSpoolDown: 0.48,
    qRef: 11000,
    trimRate: 0.6,
  },
};

function stepAxis(current: number, target: number, dt: number, tauAttack: number, tauRelease: number): number {
  const isReturning = target === 0 || Math.sign(target) !== Math.sign(current);
  const tau = isReturning ? tauRelease : tauAttack;
  const alpha = 1 - Math.exp(-dt / Math.max(0.01, tau));
  const next = current + (target - current) * alpha;
  return Math.abs(next) < 1e-4 && target === 0 ? 0 : clamp(next, -1, 1);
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

  // Dynamic pressure stiffness (0..1): stiffens physical stick feel & gently caps snap rate at high q
  const qStiffness = clamp((dynamicPressure - 1400) / tuning.qRef, 0, 1);
  state.qStiffness = qStiffness;
  const qRateScale = 1 - qStiffness * 0.24;

  const pitchTarget = (raw.pitchUp ? 1 : 0) - (raw.pitchDown ? 1 : 0);
  const rollTarget = (raw.rollRight ? 1 : 0) - (raw.rollLeft ? 1 : 0);
  const yawTarget = (raw.yawRight ? 1 : 0) - (raw.yawLeft ? 1 : 0);

  const effAttack = tuning.tauAttack / qRateScale;
  state.pitch = stepAxis(state.pitch, pitchTarget, dt, effAttack, tuning.tauRelease);
  state.roll = stepAxis(state.roll, rollTarget, dt, effAttack, tuning.tauRelease);
  state.yaw = stepAxis(state.yaw, yawTarget, dt, effAttack * 1.1, tuning.tauRelease * 1.1);

  // Active thrust quadrant with authentic turbine spool-down to 0.0 (literally 0 N unpowered glide/fall):
  // - Holding Shift (throttleUp) spools thrust up smoothly toward 1.0.
  // - Pressing X/C (throttleDown) cuts thrust rapidly to 0.0.
  // - Releasing Shift smoothly spools the engine down to 0.0 so craft glide & fall
  //   according to their real weight, size, shape, and local planetary/planetoid gravity.
  if (raw.throttleDown) {
    const cutAlpha = 1 - Math.exp(-dt / 0.14);
    state.throttle *= 1 - cutAlpha;
  } else if (raw.throttleUp) {
    state.throttle = clamp(state.throttle + tuning.throttleRate * dt, 0, 1);
  } else {
    const spoolAlpha = 1 - Math.exp(-dt / tuning.tauSpoolDown);
    state.throttle *= 1 - spoolAlpha;
  }
  if (!raw.throttleUp && state.throttle < 1e-4) {
    state.throttle = 0;
  }
  state.throttle = clamp(state.throttle, 0, 1);

  // Craft signature verb (Space) smooth ramp
  const sigTarget = raw.signature ? 1 : 0;
  state.signature = clamp(
    state.signature + (sigTarget - state.signature) * (1 - Math.exp(-dt / 0.055)),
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
    state.trimPitch = clamp(state.trimPitch + trimDir * rate * dt, -1, 1);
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
  state.stickShaker = clamp((1 - stallMargin) * 0.75 + buffet * 0.65, 0, 1);

  // Physical Honor Gesture: Wing-Rock Salute (rapid A-D-A or D-A-D within 1.1 seconds)
  state.wingRockSalutePulse = false;
  if (state._saluteTimer > 0) {
    state._saluteTimer = Math.max(0, state._saluteTimer - dt);
    if (state._saluteTimer === 0) {
      state._saluteSeq = 0;
      state._lastRollDir = 0;
    }
  }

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
