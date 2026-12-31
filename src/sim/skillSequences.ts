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
  | 'GROUND-EFFECT SKIM'
  | 'APEX THREAD'
  | 'GRAVITY SLINGSHOT'
  | 'ORBITAL APEX'
  | 'SPEED VAULT'
  | 'KONG VAULT'
  | 'WALL-KICK CHAIN'
  | 'MOMENTUM ROLL'
  | 'SLIDE JUMP'
  | 'REBOUND'
  | 'HYDRO SKIP'
  | 'SPRING LAUNCH'
  | 'THERMAL VAULT'
  | 'VINE RELEASE'
  | 'KINETIC TRANSFER';

export type SkillTimingGrade = '' | 'CLEAN' | 'PERFECT';

export interface SkillSequenceState {
  chainRank: number; // 0..5
  chainTimer: number; // seconds remaining before active flow chain decays
  lastSequence: SkillSequenceId;
  timingGrade: SkillTimingGrade; // '' | 'CLEAN' | 'PERFECT' for most recent sequence
  timingGradeTimer: number; // seconds remaining before timingGrade badge clears
  lastWhipUnloadDelaySec: number; // elapsed seconds from carve unload to ignition (-1 when unknown)
  momentumCarryBonus: number; // 0..0.14 smooth attached-flow kinetic momentum carry bonus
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
  lastThreadIsArch: boolean; // true when last awarded APEX THREAD was an arch/bridge landmark
  // Internal anti-spam state (mutated in place, zero allocations)
  _refBankRad: number;
  _prevInShear: boolean;
  _snapUsed: boolean;
  _skimCooldown: number;
  _orbitalCooldown: number;
  _lastSnapTime: number;
  _lastGravityBoostTime: number;
  _gravitySlingshotCooldown: number;
  _whipUnloadStartTime: number;
  _prevWhipPrimed: boolean;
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
  whipUnloadAgeSec?: number; // optional exact seconds elapsed in carve === 'released' before ignition
  whipPrimed?: boolean; // optional fallback flag when carve === 'released'
  inShear: boolean;
  nearArchOrGap: boolean;
  threadId?: string;
  inPeriapsisSlingshot: boolean;
  tidalSaddleFactor?: number; // optional 0..1 micro-G tidal-saddle boost harvest factor
  inWaterfallMist: boolean;
  inThermalPlume: boolean;
  karmanFraction: number;
  reentryHeatFactor: number;
  verticalSpeed: number;
  signature: number;
  separationX?: number; // optional 0..1 attached-flow fraction (defaults to 1 when omitted)
  highDrag?: boolean; // optional explicit high-drag indicator
  speedVaultThisTick?: boolean; // optional on-foot parkour speed/kong vault edge
  wallKickThisTick?: boolean; // optional on-foot wall-kick chain edge
  momentumRollThisTick?: boolean; // optional on-foot timed skill/momentum roll edge
  kineticTransferThisTick?: boolean; // optional hot-swap transfer across aircraft/speeder/on-foot
}

const MAX_CHAIN_RANK = 5;
export const UNIFIED_CHAIN_WINDOW_SEC = 7.5;
export const MIN_TRANSFER_CHAIN_WINDOW_SEC = 6.0;
const CHAIN_WINDOW_SEC = UNIFIED_CHAIN_WINDOW_SEC;
const SNAP_WINDOW_SEC = 0.5;
const SNAP_BANK_DELTA_RAD = 0.65;
const PERFECT_SNAP_BANK_DELTA_RAD = 0.85;
const PERFECT_SNAP_YAW_ABS = 0.55;
const PERFECT_WHIP_WINDOW_SEC = 0.16;
const GRAVITY_SLINGSHOT_WINDOW_SEC = 2.5;
const GRAVITY_SLINGSHOT_COOLDOWN_SEC = 4.0;
const SKIM_MAX_AGL_M = 12.0;
const SKIM_MIN_SPEED_MS = 78.0;
const SKIM_REQUIRED_SEC = 0.35;
const THREAD_MIN_SPEED_MS = 65.0;
const THREAD_COOLDOWN_SEC = 3.5;
const SEQUENCE_FLASH_SEC = 1.8;
const MAX_MOMENTUM_CARRY = 0.14;
const ATTACHED_CARRY_SEP_THRESHOLD = 0.78;

function finiteOr(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function awardSequence(
  state: SkillSequenceState,
  id: SkillSequenceId,
  grade: SkillTimingGrade,
  boostGrant: number,
  crispnessBoost: number,
  fovKickTarget: number,
  speedPreserveImpulse: number
): void {
  state.chainRank = Math.min(MAX_CHAIN_RANK, state.chainRank + 1);
  state.chainTimer = CHAIN_WINDOW_SEC;
  state.lastSequence = id;
  state.timingGrade = grade;
  state.timingGradeTimer = SEQUENCE_FLASH_SEC;
  state.sequenceFlashTimer = SEQUENCE_FLASH_SEC;
  state.triggeredThisTick = true;
  state.boostGrant = clamp(Math.max(state.boostGrant, boostGrant), 0, 0.35);
  state.crispnessBoost = clamp(Math.max(state.crispnessBoost, crispnessBoost), 0, 0.25);
  state.fovKickTarget = clamp(Math.max(state.fovKickTarget, fovKickTarget), 0, 1);
  state.speedPreserveImpulse = Math.max(state.speedPreserveImpulse, speedPreserveImpulse);
}

/**
 * Records an externally detected parkour, speeder, or kinetic hot-swap sequence
 * directly onto the unified x1..x5 chain state (zero allocations).
 */
export function recordExternalSequence(
  state: SkillSequenceState,
  id: SkillSequenceId,
  grade: SkillTimingGrade = 'CLEAN',
  boostGrant = 0.14,
  crispnessBoost = 0.16,
  fovKickTarget = 0.55,
  speedPreserveImpulse = 1.6
): SkillSequenceState {
  state.chainRank = clamp(Math.floor(finiteOr(state.chainRank, 0)), 0, MAX_CHAIN_RANK);
  state.chainTimer = Math.max(0, finiteOr(state.chainTimer, 0));
  awardSequence(state, id, grade, boostGrant, crispnessBoost, fovKickTarget, speedPreserveImpulse);
  return state;
}

/**
 * Preserves an active unified flow chain across aircraft <-> speeder <-> on-foot
 * transfers, guaranteeing `chainTimer >= minTimerSec` (default 6.0 s) while clearing
 * single-tick edge pulses.
 */
export function preserveChainForTransfer(
  state: SkillSequenceState,
  minTimerSec = MIN_TRANSFER_CHAIN_WINDOW_SEC
): SkillSequenceState {
  const rank = clamp(Math.floor(finiteOr(state.chainRank, 0)), 0, MAX_CHAIN_RANK);
  const timer = Math.max(0, finiteOr(state.chainTimer, 0));
  const floorSec = Math.max(0, finiteOr(minTimerSec, MIN_TRANSFER_CHAIN_WINDOW_SEC));
  state.chainRank = rank;
  state.chainTimer = rank > 0 ? Math.max(timer, floorSec) : 0;
  state.triggeredThisTick = false;
  state.boostGrant = 0;
  state.speedPreserveImpulse = 0;
  return state;
}

/**
 * Decays unified chain/flash/timing timers by `dt` seconds outside aircraft `step()`
 * (zero allocations, used by speeder and on-foot loops).
 */
export function tickSkillSequenceTimers(
  state: SkillSequenceState,
  dt: number
): SkillSequenceState {
  const safeDt = clamp(finiteOr(dt, 0), 0, 0.1);
  state.triggeredThisTick = false;
  state.boostGrant = 0;
  state.speedPreserveImpulse = 0;
  state.sequenceFlashTimer = Math.max(0, finiteOr(state.sequenceFlashTimer, 0) - safeDt);
  state.crispnessBoost = Math.max(0, finiteOr(state.crispnessBoost, 0) - safeDt * 0.28);
  state.fovKickTarget = Math.max(0, finiteOr(state.fovKickTarget, 0) - safeDt * 1.4);
  state.timingGradeTimer = Math.max(0, finiteOr(state.timingGradeTimer, 0));
  if (state.timingGradeTimer > 0) {
    state.timingGradeTimer = Math.max(0, state.timingGradeTimer - safeDt);
    if (state.timingGradeTimer === 0) {
      state.timingGrade = '';
    }
  }
  state.chainTimer = Math.max(0, finiteOr(state.chainTimer, 0));
  if (state.chainTimer > 0) {
    state.chainTimer = Math.max(0, state.chainTimer - safeDt);
    if (state.chainTimer === 0) {
      state.chainRank = 0;
    }
  }
  return state;
}

export function createSkillSequenceState(): SkillSequenceState {
  return {
    chainRank: 0,
    chainTimer: 0,
    lastSequence: '',
    timingGrade: '',
    timingGradeTimer: 0,
    lastWhipUnloadDelaySec: -1,
    momentumCarryBonus: 0,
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
    lastThreadIsArch: false,
    _refBankRad: 0,
    _prevInShear: false,
    _snapUsed: true,
    _skimCooldown: 0,
    _orbitalCooldown: 0,
    _lastSnapTime: -999,
    _lastGravityBoostTime: -999,
    _gravitySlingshotCooldown: 0,
    _whipUnloadStartTime: -1,
    _prevWhipPrimed: false,
  };
}

export function resetSkillSequenceState(state: SkillSequenceState): SkillSequenceState {
  state.chainRank = 0;
  state.chainTimer = 0;
  state.lastSequence = '';
  state.timingGrade = '';
  state.timingGradeTimer = 0;
  state.lastWhipUnloadDelaySec = -1;
  state.momentumCarryBonus = 0;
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
  state.lastThreadIsArch = false;
  state._refBankRad = 0;
  state._prevInShear = false;
  state._snapUsed = true;
  state._skimCooldown = 0;
  state._orbitalCooldown = 0;
  state._lastSnapTime = -999;
  state._lastGravityBoostTime = -999;
  state._gravitySlingshotCooldown = 0;
  state._whipUnloadStartTime = -1;
  state._prevWhipPrimed = false;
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
  const sepX = clamp(finiteOr(input.separationX ?? 1, 1), 0, 1);
  const tidalSaddleFactor = clamp(finiteOr(input.tidalSaddleFactor ?? 0, 0), 0, 1);
  const whipPrimed = Boolean(input.whipPrimed);

  // Sanitize persistent numeric fields against external corruption
  state.chainRank = clamp(Math.floor(finiteOr(state.chainRank, 0)), 0, MAX_CHAIN_RANK);
  state.chainTimer = Math.max(0, finiteOr(state.chainTimer, 0));
  state.timingGradeTimer = Math.max(0, finiteOr(state.timingGradeTimer, 0));
  state.lastWhipUnloadDelaySec = finiteOr(state.lastWhipUnloadDelaySec, -1);
  state.momentumCarryBonus = clamp(finiteOr(state.momentumCarryBonus, 0), 0, MAX_MOMENTUM_CARRY);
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
  state._lastSnapTime = finiteOr(state._lastSnapTime, -999);
  state._lastGravityBoostTime = finiteOr(state._lastGravityBoostTime, -999);
  state._gravitySlingshotCooldown = Math.max(0, finiteOr(state._gravitySlingshotCooldown, 0));
  state._whipUnloadStartTime = finiteOr(state._whipUnloadStartTime, -1);

  // Clear one-tick pulse outputs
  state.triggeredThisTick = false;
  state.boostGrant = 0;
  state.speedPreserveImpulse = 0;

  // Decay timers cleanly
  state.sequenceFlashTimer = Math.max(0, state.sequenceFlashTimer - dt);
  if (state.timingGradeTimer > 0) {
    state.timingGradeTimer = Math.max(0, state.timingGradeTimer - dt);
    if (state.timingGradeTimer === 0) {
      state.timingGrade = '';
    }
  }
  state.threadCooldown = Math.max(0, state.threadCooldown - dt);
  state._skimCooldown = Math.max(0, state._skimCooldown - dt);
  state._orbitalCooldown = Math.max(0, state._orbitalCooldown - dt);
  state._gravitySlingshotCooldown = Math.max(0, state._gravitySlingshotCooldown - dt);
  state.crispnessBoost = Math.max(0, state.crispnessBoost - dt * 0.28);
  state.fovKickTarget = Math.max(0, state.fovKickTarget - dt * 1.4);

  if (karmanFraction < 0.85) {
    state.breakoutAwardedThisAscent = false;
  }

  // Track carve-unload rising edge as a fallback timer when whipUnloadAgeSec isn't supplied
  if (whipPrimed && !state._prevWhipPrimed) {
    state._whipUnloadStartTime = simTime;
  } else if (!whipPrimed && !input.whipTriggeredThisTick) {
    state._whipUnloadStartTime = -1;
  }
  state._prevWhipPrimed = whipPrimed;

  // Stall, decoherence, or G-LOC breaks the Kinetic Flow Chain and momentum carry immediately
  if (input.isStalled || input.decohered || input.glocActive) {
    state.chainRank = 0;
    state.chainTimer = 0;
    state.timingGrade = '';
    state.timingGradeTimer = 0;
    state.momentumCarryBonus = 0;
    state.skimAccumSec = 0;
    state.lastWhipTime = -999;
    state.lastWhipBankSign = 0;
    state.lastShearTime = -999;
    state._lastSnapTime = -999;
    state._lastGravityBoostTime = -999;
    state._whipUnloadStartTime = -1;
    state._prevWhipPrimed = false;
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

  // Track active periapsis slingshot or high-G tidal-saddle boost window
  const hasGravityBoost =
    Boolean(input.inPeriapsisSlingshot) ||
    (tidalSaddleFactor > 0.35 && Math.abs(gLoad) >= 2.2 && airspeed > 40);
  if (hasGravityBoost) {
    state._lastGravityBoostTime = simTime;
  }
  const dtGravity = simTime - state._lastGravityBoostTime;
  const recentGravityBoost = dtGravity >= 0 && dtGravity <= GRAVITY_SLINGSHOT_WINDOW_SEC;
  let gravitySlingshotAwardedThisTick = false;

  // 1. WHIP-CARVE SNAP (or direct combo into GRAVITY SLINGSHOT if inside/just off a gravity boost!)
  if (input.whipTriggeredThisTick) {
    let unloadDelaySec = -1;
    if (
      typeof input.whipUnloadAgeSec === 'number' &&
      Number.isFinite(input.whipUnloadAgeSec) &&
      input.whipUnloadAgeSec >= 0
    ) {
      unloadDelaySec = input.whipUnloadAgeSec;
    } else if (state._whipUnloadStartTime >= 0 && simTime >= state._whipUnloadStartTime) {
      unloadDelaySec = simTime - state._whipUnloadStartTime;
    }
    state.lastWhipUnloadDelaySec = unloadDelaySec;
    state._whipUnloadStartTime = -1;

    state.lastWhipTime = simTime;
    state.lastWhipBankSign = bankRad > 0.05 ? 1 : bankRad < -0.05 ? -1 : rollCmd >= 0 ? 1 : -1;
    state._refBankRad = bankRad;
    state._snapUsed = false;

    const isPerfectWhip = unloadDelaySec >= 0 && unloadDelaySec <= PERFECT_WHIP_WINDOW_SEC;
    if (recentGravityBoost && state._gravitySlingshotCooldown <= 0) {
      awardSequence(state, 'GRAVITY SLINGSHOT', 'PERFECT', 0.24, 0.22, 0.9, 3.6);
      state._gravitySlingshotCooldown = GRAVITY_SLINGSHOT_COOLDOWN_SEC;
      gravitySlingshotAwardedThisTick = true;
    } else if (isPerfectWhip) {
      awardSequence(state, 'WHIP-CARVE SNAP', 'PERFECT', 0.2, 0.19, 0.65, 2.4);
    } else {
      awardSequence(state, 'WHIP-CARVE SNAP', 'CLEAN', 0.12, 0.14, 0.45, 1.8);
    }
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
      const absBankDelta = Math.abs(bankDelta);
      const coordinatedYaw = Math.abs(yawCmd) >= 0.35 && bankDelta * yawCmd > 0;
      if (absBankDelta >= SNAP_BANK_DELTA_RAD && coordinatedYaw) {
        state._snapUsed = true;
        state._lastSnapTime = simTime;
        const isPerfectSnap =
          absBankDelta >= PERFECT_SNAP_BANK_DELTA_RAD &&
          Math.abs(yawCmd) >= PERFECT_SNAP_YAW_ABS;
        if (recentGravityBoost && state._gravitySlingshotCooldown <= 0) {
          awardSequence(state, 'GRAVITY SLINGSHOT', 'PERFECT', 0.24, 0.22, 0.9, 3.6);
          state._gravitySlingshotCooldown = GRAVITY_SLINGSHOT_COOLDOWN_SEC;
          gravitySlingshotAwardedThisTick = true;
        } else if (isPerfectSnap) {
          awardSequence(state, 'APEX SNAP-STRAFE', 'PERFECT', 0.2, 0.24, 0.78, 3.4);
        } else {
          awardSequence(state, 'APEX SNAP-STRAFE', 'CLEAN', 0.14, 0.22, 0.62, 2.8);
        }
      }
    } else {
      state._snapUsed = true;
    }
  }

  // 2b. GRAVITY SLINGSHOT (periapsis slingshot or high-G tidal-saddle boost directly after Whip-Carve or Snap-Strafe)
  if (hasGravityBoost && !gravitySlingshotAwardedThisTick && state._gravitySlingshotCooldown <= 0) {
    const dtLastWhip = simTime - state.lastWhipTime;
    const dtLastSnap = simTime - state._lastSnapTime;
    const recentWhipOrSnap =
      (dtLastWhip >= 0 && dtLastWhip <= GRAVITY_SLINGSHOT_WINDOW_SEC) ||
      (dtLastSnap >= 0 && dtLastSnap <= GRAVITY_SLINGSHOT_WINDOW_SEC);
    if (recentWhipOrSnap) {
      awardSequence(state, 'GRAVITY SLINGSHOT', 'PERFECT', 0.24, 0.22, 0.9, 3.6);
      state._gravitySlingshotCooldown = GRAVITY_SLINGSHOT_COOLDOWN_SEC;
      gravitySlingshotAwardedThisTick = true;
    }
  }

  // 3. HYDRO-SKIM SLINGSHOT (over water) / GROUND-EFFECT SKIM (over dry terrain) (< 12 m AGL at > 78 m/s for >= 0.35s then pulling up / climbing out)
  const overWater = Boolean(input.overWater);
  const skimming = agl >= -0.5 && agl < SKIM_MAX_AGL_M && airspeed > SKIM_MIN_SPEED_MS && state._skimCooldown <= 0;
  const skimSeqId: SkillSequenceId = overWater ? 'HYDRO-SKIM SLINGSHOT' : 'GROUND-EFFECT SKIM';
  const pullingUp =
    pitchCmd >= 0.35 || verticalSpeed >= 6.5 || (verticalSpeed >= 3.0 && signature >= 0.35);
  if (skimming) {
    state.skimAccumSec = Math.min(2.0, state.skimAccumSec + dt);
    if (state.skimAccumSec >= SKIM_REQUIRED_SEC && (pitchCmd >= 0.45 || verticalSpeed >= 7.5)) {
      awardSequence(state, skimSeqId, 'CLEAN', 0.18, 0.18, 0.72, 3.2);
      state.skimAccumSec = 0;
      state._skimCooldown = 3.0;
    }
  } else if (
    state.skimAccumSec >= SKIM_REQUIRED_SEC &&
    state._skimCooldown <= 0 &&
    pullingUp &&
    airspeed > 72
  ) {
    awardSequence(state, skimSeqId, 'CLEAN', 0.18, 0.18, 0.72, 3.2);
    state.skimAccumSec = 0;
    state._skimCooldown = 3.0;
  } else {
    state.skimAccumSec = Math.max(0, state.skimAccumSec - dt * 0.8);
  }

  // 4. APEX THREAD (arch/gap, periapsis slingshot, waterfall mist, or thermal plume > 65 m/s)
  let threadId = '';
  let threadIsArch = false;
  if (input.nearArchOrGap) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'arch';
    threadIsArch = true;
  } else if (input.inPeriapsisSlingshot && !gravitySlingshotAwardedThisTick) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'periapsis';
  } else if (input.inWaterfallMist) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'waterfall';
  } else if (input.inThermalPlume) {
    threadId = input.threadId && input.threadId.length > 0 ? input.threadId : 'thermal';
  }
  if (threadId.length > 0 && airspeed > THREAD_MIN_SPEED_MS) {
    if (threadId !== state.lastThreadId || state.threadCooldown <= 0) {
      awardSequence(state, 'APEX THREAD', 'CLEAN', 0.16, 0.16, 0.65, 2.5);
      state.lastThreadId = threadId;
      state.lastThreadIsArch = threadIsArch;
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
    awardSequence(state, 'ORBITAL APEX', 'PERFECT', 0.25, 0.25, 1.0, 4.5);
    state.breakoutAwardedThisAscent = true;
    state._orbitalCooldown = 2.0;
  } else if (
    state.orbitalApexArmed &&
    reentryHeatFactor <= 0.12 &&
    Math.abs(bankRad) < 0.55 &&
    Math.abs(gLoad) < 4.0 &&
    state._orbitalCooldown <= 0
  ) {
    awardSequence(state, 'ORBITAL APEX', 'PERFECT', 0.25, 0.25, 1.0, 4.5);
    state.reentryPeakHeat = 0;
    state.orbitalApexArmed = false;
    state._orbitalCooldown = 3.0;
  }

  // 5b. On-foot parkour & cross-mode kinetic transfer sequences (unified x1..x5 chain)
  if (input.kineticTransferThisTick) {
    awardSequence(state, 'KINETIC TRANSFER', 'PERFECT', 0.22, 0.22, 0.8, 2.4);
  } else if (input.wallKickThisTick) {
    awardSequence(state, 'WALL-KICK CHAIN', 'PERFECT', 0.18, 0.2, 0.72, 2.0);
  } else if (input.speedVaultThisTick) {
    awardSequence(state, 'SPEED VAULT', 'CLEAN', 0.12, 0.16, 0.55, 1.4);
  } else if (input.momentumRollThisTick) {
    awardSequence(state, 'MOMENTUM ROLL', 'CLEAN', 0.14, 0.15, 0.48, 1.6);
  }

  // 6. Smooth attached-flow Kinetic Momentum Carry (0..0.14) — zero exploit / perpetual-motion guard
  const highDrag =
    sepX <= ATTACHED_CARRY_SEP_THRESHOLD || airspeed < 45 || Boolean(input.highDrag);
  if (state.chainRank >= 1 && !highDrag) {
    const flowFactor = clamp((sepX - ATTACHED_CARRY_SEP_THRESHOLD) / (1 - ATTACHED_CARRY_SEP_THRESHOLD), 0.2, 1.0);
    const targetCarry = clamp((state.chainRank / MAX_CHAIN_RANK) * MAX_MOMENTUM_CARRY * flowFactor, 0, MAX_MOMENTUM_CARRY);
    const alpha = dt > 0 ? 1 - Math.exp(-dt / 0.85) : 0;
    state.momentumCarryBonus = clamp(
      state.momentumCarryBonus + (targetCarry - state.momentumCarryBonus) * alpha,
      0,
      MAX_MOMENTUM_CARRY
    );
  } else {
    state.momentumCarryBonus = Math.max(0, state.momentumCarryBonus - dt * 0.45);
  }

  return state;
}

