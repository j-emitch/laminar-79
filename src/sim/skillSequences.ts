/**
 * Pure-TypeScript Escalating x1..x5 Kinetic Flow Chain & Skill Sequence Module.
 *
 * Strictly zero Three.js, DOM, or WebAudio imports.
 * Zero per-tick heap allocations (in-place mutation on SkillSequenceState),
 * with full Number.isFinite guards on every numeric input and state field.
 */

import { clamp } from './math';

export type SkillSequenceId =
  | ''
  | 'WHIP-CARVE SNAP'
  | 'APEX SNAP-STRAFE'
  | 'HYDRO-SKIM SLINGSHOT'
  | 'APEX THREAD'
  | 'ORBITAL APEX';

export interface SkillSequenceState {
  chainRank: number; // 0..5
  chainTimer: number; // seconds remaining before active flow chain decays
  lastSequence: SkillSequenceId;
  sequenceFlashTimer: number; // seconds remaining for cockpit/HUD flash
  triggeredThisTick: boolean;
  boostGrant: number; // 0..0.35 one-tick boost capacitor grant
  crispnessBoost: number; // 0..0.25 decaying control crispness bonus
  fovKickTarget: number; // 0..1 decaying speed/FOV kick target
  speedPreserveImpulse: number; // m/s one-tick forward energy-preservation impulse
  skimAccumSec: number; // seconds accumulated below 12 m AGL above 78 m/s
  lastWhipTime: number; // simTime of last Whip-Carve Snap
  lastWhipBankSign: number; // -1, 0, or +1 bank sign at last Whip-Carve / Shear entry
  lastShearTime: number; // simTime of last shear crossing entry
  threadCooldown: number; // seconds before same landmark ID can re-trigger APEX THREAD
  reentryPeakHeat: number; // peak reentry heat factor recorded during current descent
  orbitalApexArmed: boolean; // true once reentryHeatFactor peak > 0.35
  breakoutAwardedThisAscent: boolean; // prevents repeat Karman breakout awards on one climb
  lastThreadId: string; // last awarded landmark/thread identifier
  // Internal anti-spam state (mutated in place, zero allocations)
  _refBankRad: number;
  _prevInShear: boolean;
  _snapUsed: boolean;
  _skimCooldown: number;
  _orbitalCooldown: number;
}

export interface SkillSequenceInput {
  dt: number;
  simTime: number;
  airspeed: number;
  agl: number;
  overWater: boolean;
  bankRad: number;
  yawCmd: number;
  rollCmd: number;
  pitchCmd: number;
  gLoad: number;
  isStalled: boolean;
  decohered: boolean;
  glocActive: boolean;
  whipTriggeredThisTick: boolean;
  inShear: boolean;
  nearArchOrGap: boolean;
  threadId?: string;
  inPeriapsisSlingshot: boolean;
  inWaterfallMist: boolean;
  inThermalPlume: boolean;
  karmanFraction: number;
  reentryHeatFactor: number;
  verticalSpeed: number;
  signature: number;
}

const MAX_CHAIN_RANK = 5;
const CHAIN_WINDOW_SEC = 7.5;
const SNAP_WINDOW_SEC = 0.5;
const SNAP_BANK_DELTA_RAD = 0.65;
const SKIM_MAX_AGL_M = 12.0;
const SKIM_MIN_SPEED_MS = 78.0;
const SKIM_REQUIRED_SEC = 0.35;
const THREAD_MIN_SPEED_MS = 65.0;
const THREAD_COOLDOWN_SEC = 3.5;
const SEQUENCE_FLASH_SEC = 1.8;

function finiteOr(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function awardSequence(
  state: SkillSequenceState,
  id: SkillSequenceId,
  boostGrant: number,
  crispnessBoost: number,
  fovKickTarget: number,
  speedPreserveImpulse: number
): void {
  state.chainRank = Math.min(MAX_CHAIN_RANK, state.chainRank + 1);
  state.chainTimer = CHAIN_WINDOW_SEC;
  state.lastSequence = id;
  state.sequenceFlashTimer = SEQUENCE_FLASH_SEC;
  state.triggeredThisTick = true;
  state.boostGrant = clamp(Math.max(state.boostGrant, boostGrant), 0, 0.35);
  state.crispnessBoost = clamp(Math.max(state.crispnessBoost, crispnessBoost), 0, 0.25);
  state.fovKickTarget = clamp(Math.max(state.fovKickTarget, fovKickTarget), 0, 1);
  state.speedPreserveImpulse = Math.max(state.speedPreserveImpulse, speedPreserveImpulse);
}

export function createSkillSequenceState(): SkillSequenceState {
  return {
    chainRank: 0,
    chainTimer: 0,
    lastSequence: '',
    sequenceFlashTimer: 0,
    triggeredThisTick: false,
    boostGrant: 0,
    crispnessBoost: 0,
    fovKickTarget: 0,
    speedPreserveImpulse: 0,
    skimAccumSec: 0,
    lastWhipTime: -999,
    lastWhipBankSign: 0,
    lastShearTime: -999,
    threadCooldown: 0,
    reentryPeakHeat: 0,
    orbitalApexArmed: false,
    breakoutAwardedThisAscent: false,
    lastThreadId: '',
    _refBankRad: 0,
    _prevInShear: false,
    _snapUsed: true,
    _skimCooldown: 0,
    _orbitalCooldown: 0,
  };
}

export function resetSkillSequenceState(state: SkillSequenceState): SkillSequenceState {
  state.chainRank = 0;
  state.chainTimer = 0;
  state.lastSequence = '';
  state.sequenceFlashTimer = 0;
  state.triggeredThisTick = false;
  state.boostGrant = 0;
  state.crispnessBoost = 0;
  state.fovKickTarget = 0;
  state.speedPreserveImpulse = 0;
  state.skimAccumSec = 0;
  state.lastWhipTime = -999;
  state.lastWhipBankSign = 0;
  state.lastShearTime = -999;
  state.threadCooldown = 0;
  state.reentryPeakHeat = 0;
  state.orbitalApexArmed = false;
  state.breakoutAwardedThisAscent = false;
  state.lastThreadId = '';
  state._refBankRad = 0;
  state._prevInShear = false;
  state._snapUsed = true;
  state._skimCooldown = 0;
  state._orbitalCooldown = 0;
  return state;
}

/**
 * Advances the x1..x5 Kinetic Flow Chain state machine strictly in place (zero allocations).
 */
export function stepSkillSequences(
  state: SkillSequenceState,
  input: SkillSequenceInput
): SkillSequenceState {
  const dt = clamp(finiteOr(input.dt, 0), 0, 0.1);
  const simTime = finiteOr(input.simTime, 0);
  const airspeed = Math.max(0, finiteOr(input.airspeed, 0));
  const agl = finiteOr(input.agl, 999);
  const bankRad = clamp(finiteOr(input.bankRad, 0), -Math.PI, Math.PI);
  const yawCmd = clamp(finiteOr(input.yawCmd, 0), -1, 1);
  const rollCmd = clamp(finiteOr(input.rollCmd, 0), -1, 1);
  const pitchCmd = clamp(finiteOr(input.pitchCmd, 0), -1, 1);
  const gLoad = finiteOr(input.gLoad, 1);
  const karmanFraction = Math.max(0, finiteOr(input.karmanFraction, 0));
  const reentryHeatFactor = clamp(finiteOr(input.reentryHeatFactor, 0), 0, 1);
  const verticalSpeed = finiteOr(input.verticalSpeed, 0);
  const signature = clamp(finiteOr(input.signature, 0), 0, 1);

  // Sanitize persistent numeric fields against external corruption
  state.chainRank = clamp(Math.floor(finiteOr(state.chainRank, 0)), 0, MAX_CHAIN_RANK);
  state.chainTimer = Math.max(0, finiteOr(state.chainTimer, 0));
  state.sequenceFlashTimer = Math.max(0, finiteOr(state.sequenceFlashTimer, 0));
  state.crispnessBoost = clamp(finiteOr(state.crispnessBoost, 0), 0, 0.25);
  state.fovKickTarget = clamp(finiteOr(state.fovKickTarget, 0), 0, 1);
  state.skimAccumSec = Math.max(0, finiteOr(state.skimAccumSec, 0));
  state.lastWhipTime = finiteOr(state.lastWhipTime, -999);
  state.lastWhipBankSign = finiteOr(state.lastWhipBankSign, 0);
  state.lastShearTime = finiteOr(state.lastShearTime, -999);
  state.threadCooldown = Math.max(0, finiteOr(state.threadCooldown, 0));
  state.reentryPeakHeat = clamp(finiteOr(state.reentryPeakHeat, 0), 0, 1);
  state._refBankRad = clamp(finiteOr(state._refBankRad, 0), -Math.PI, Math.PI);
  state._skimCooldown = Math.max(0, finiteOr(state._skimCooldown, 0));
  state._orbitalCooldown = Math.max(0, finiteOr(state._orbitalCooldown, 0));

  // Clear one-tick pulse outputs
  state.triggeredThisTick = false;
  state.boostGrant = 0;
  state.speedPreserveImpulse = 0;

  // Decay timers cleanly
  state.sequenceFlashTimer = Math.max(0, state.sequenceFlashTimer - dt);
  state.threadCooldown = Math.max(0, state.threadCooldown - dt);
  state._skimCooldown = Math.max(0, state._skimCooldown - dt);
  state._orbitalCooldown = Math.max(0, state._orbitalCooldown - dt);
  state.crispnessBoost = Math.max(0, state.crispnessBoost - dt * 0.28);
  state.fovKickTarget = Math.max(0, state.fovKickTarget - dt * 1.4);

  if (karmanFraction < 0.85) {
    state.breakoutAwardedThisAscent = false;
  }

  // Stall, decoherence, or G-LOC breaks the Kinetic Flow Chain immediately
  if (input.isStalled || input.decohered || input.glocActive) {
    state.chainRank = 0;
    state.chainTimer = 0;
    state.skimAccumSec = 0;
    state.lastWhipTime = -999;
    state.lastWhipBankSign = 0;
    state.lastShearTime = -999;
    state.reentryPeakHeat = 0;
    state.orbitalApexArmed = false;
    state._prevInShear = Boolean(input.inShear);
    state._snapUsed = true;
    return state;
  }

  if (state.chainTimer > 0) {
    state.chainTimer = Math.max(0, state.chainTimer - dt);
    if (state.chainTimer === 0) {
      state.chainRank = 0;
    }
  }

  // 1. WHIP-CARVE SNAP
  if (input.whipTriggeredThisTick) {
    state.lastWhipTime = simTime;
    state.lastWhipBankSign = bankRad > 0.05 ? 1 : bankRad < -0.05 ? -1 : rollCmd >= 0 ? 1 : -1;
    state._refBankRad = bankRad;
    state._snapUsed = false;
    awardSequence(state, 'WHIP-CARVE SNAP', 0.12, 0.14, 0.45, 1.8);
  }

  // Track rising edge of shear-layer crossing for APEX SNAP-STRAFE priming
  const inShear = Boolean(input.inShear);
  if (inShear && !state._prevInShear) {
    state.lastShearTime = simTime;
    if (!input.whipTriggeredThisTick) {
      state._refBankRad = bankRad;
      state._snapUsed = false;
      state.lastWhipBankSign = bankRad > 0.05 ? 1 : bankRad < -0.05 ? -1 : rollCmd >= 0 ? 1 : -1;
    }
  }
  state._prevInShear = inShear;

  // 2. APEX SNAP-STRAFE (bank reversal >= 0.65 rad + coordinated yaw flick within 0.50s of Whip or Shear)
  if (!state._snapUsed) {
    const dtWhip = simTime - state.lastWhipTime;
    const dtShear = simTime - state.lastShearTime;
    const inWhipWindow = dtWhip >= 0 && dtWhip <= SNAP_WINDOW_SEC;
    const inShearWindow = dtShear >= 0 && dtShear <= SNAP_WINDOW_SEC;
    if (inWhipWindow || inShearWindow) {
      const bankDelta = bankRad - state._refBankRad;
      const coordinatedYaw = Math.abs(yawCmd) >= 0.35 && bankDelta * yawCmd > 0;
      if (Math.abs(bankDelta) >= SNAP_BANK_DELTA_RAD && coordinatedYaw) {
        state._snapUsed = true;
        awardSequence(state, 'APEX SNAP-STRAFE', 0.14, 0.22, 0.62, 2.8);
      }
    } else {
      state._snapUsed = true;
    }
  }

  // 3. HYDRO-SKIM SLINGSHOT (< 12 m AGL at > 78 m/s for >= 0.35s then pulling up / climbing out)
  const overOrLow = Boolean(input.overWater) || agl < SKIM_MAX_AGL_M;
  const skimming = overOrLow && agl >= -0.5 && agl < SKIM_MAX_AGL_M && airspeed > SKIM_MIN_SPEED_MS && state._skimCooldown <= 0;
  const pullingUp =
    pitchCmd >= 0.35 || verticalSpeed >= 6.5 || (verticalSpeed >= 3.0 && signature >= 0.35);
  if (skimming) {
    state.skimAccumSec = Math.min(2.0, state.skimAccumSec + dt);
    if (state.skimAccumSec >= SKIM_REQUIRED_SEC && (pitchCmd >= 0.45 || verticalSpeed >= 7.5)) {
      awardSequence(state, 'HYDRO-SKIM SLINGSHOT', 0.18, 0.18, 0.72, 3.2);
      state.skimAccumSec = 0;
      state._skimCooldown = 3.0;
    }
  } else if (
    state.skimAccumSec >= SKIM_REQUIRED_SEC &&
    state._skimCooldown <= 0 &&
    pullingUp &&
    airspeed > 72
  ) {
    awardSequence(state, 'HYDRO-SKIM SLINGSHOT', 0.18, 0.18, 0.72, 3.2);
    state.skimAccumSec = 0;
    state._skimCooldown = 3.0;
  } else {
    state.skimAccumSec = Math.max(0, state.skimAccumSec - dt * 0.8);
  }

  // 4. APEX THREAD (arch/gap, periapsis slingshot, waterfall mist, or thermal plume > 65 m/s)
  let threadId = '';
  if (input.nearArchOrGap) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'arch';
  } else if (input.inPeriapsisSlingshot) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'periapsis';
  } else if (input.inWaterfallMist) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'waterfall';
  } else if (input.inThermalPlume) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'thermal';
  }
  if (threadId.length > 0 && airspeed > THREAD_MIN_SPEED_MS) {
    if (threadId !== state.lastThreadId || state.threadCooldown <= 0) {
      awardSequence(state, 'APEX THREAD', 0.16, 0.16, 0.65, 2.5);
      state.lastThreadId = threadId;
      state.threadCooldown = THREAD_COOLDOWN_SEC;
    }
  }

  // 5. ORBITAL APEX (Karman breakout with active chain >= 1, OR clean stabilized reentry recovery)
  if (reentryHeatFactor > state.reentryPeakHeat) {
    state.reentryPeakHeat = reentryHeatFactor;
  }
  if (state.reentryPeakHeat > 0.35) {
    state.orbitalApexArmed = true;
  } else if (reentryHeatFactor < 0.05) {
    state.reentryPeakHeat = Math.max(0, state.reentryPeakHeat - dt * 0.2);
  }

  if (
    karmanFraction >= 1.0 &&
    !state.breakoutAwardedThisAscent &&
    state.chainRank >= 1 &&
    state._orbitalCooldown <= 0
  ) {
    awardSequence(state, 'ORBITAL APEX', 0.25, 0.25, 1.0, 4.5);
    state.breakoutAwardedThisAscent = true;
    state._orbitalCooldown = 2.0;
  } else if (
    state.orbitalApexArmed &&
    reentryHeatFactor <= 0.12 &&
    Math.abs(bankRad) < 0.55 &&
    Math.abs(gLoad) < 4.0 &&
    state._orbitalCooldown <= 0
  ) {
    awardSequence(state, 'ORBITAL APEX', 0.25, 0.25, 1.0, 4.5);
    state.reentryPeakHeat = 0;
    state.orbitalApexArmed = false;
    state._orbitalCooldown = 3.0;
  }

  return state;
}
