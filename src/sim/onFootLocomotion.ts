import { clamp, lerp } from './math';
import type { Vec3 } from './math';
import type {
  OnFootControlInput,
  OnFootState,
  Pilot3DPoseKind,
  SurfaceMaterialKind,
} from './vehicleMode';

/** Fixed physics step used across Laminar-79 (120 Hz). */
export const ON_FOOT_FIXED_DT = 1 / 120;

/** Reference 1g surface acceleration (Aurelia / Gaia), in m/s². */
export const ON_FOOT_GRAVITY_REF = 9.81;

/** Canonical surface gravity values (m/s²) across the 6 gravity tiers. */
export const GRAVITY_TIERS = {
  pelagia: 5.6,
  orion: 6.67,
  borealis: 9.22,
  aurelia: 9.81,
  gaia: 9.81,
  vulcan: 10.98,
  sahara: 12.6,
} as const;

export const COYOTE_TIME_SEC = 0.135;
export const JUMP_BUFFER_SEC = 0.165;
export const ROLL_BUFFER_SEC = 0.3;
export const SPRINT_RAMP_SEC = 2.4;
export const SPRINT_MAX_SPEED_MPS = 8.8;
export const SPRINT_START_SPEED_MPS = 5.6;
export const WALK_SPEED_MPS = 4.4;
export const CROUCH_SPEED_MPS = 2.1;

export const DRY_DEPTH_THRESHOLD_M = 0.05;
export const HYDRO_SKIP_MIN_SPEED_MPS = 8.5;
export const HYDRO_SKIP_EXIT_SPEED_MPS = 7.6;
export const HYDRO_SKIP_MAX_DEPTH_M = 0.6;
export const WADE_EXIT_DEPTH_M = 1.1;
export const SWIM_ENTER_DEPTH_M = 1.15;
export const SWIM_SUBMERSION_OFFSET_M = 0.90;
export const SWIM_SPEED_MPS = 2.6;
export const SWIM_SPRINT_SPEED_MPS = 3.8;

/** Reference poses shared with the animated rig. */
export const SHARED_GAIT_DUTY = {
  idle: 1.0,
  walk: 0.62,
  jog: 0.36,
  sprint: 0.25,
  crouch: 0.68,
  wade: 0.64,
  slide: 0.9,
} as const;

export const SHARED_GAIT_STRIDE_M = {
  walk: 1.42,
  jog: 2.15,
  sprint: 2.6,
  crouch: 0.98,
  wade: 1.06,
  slide: 0.32,
  nominalStanceHalfSpan1g: 0.305,
} as const;

export const MAX_WALKABLE_SLOPE_DEG = 35;
export const SLIDE_BACK_SLOPE_DEG = 42;
export const WET_BOOT_MAX_STEPS = 6;

export const BASE_JUMP_VEL_MPS = 5.0;
const BASE_AIR_ACCEL_MPS2 = 16.5;
const BASE_FALL_THRESHOLD_MPS = 7.5;
const BASE_STRIDE_LENGTH_M = SHARED_GAIT_STRIDE_M.walk;
const QUICK_TURN_DURATION_SEC = 0.22;
const PIVOT_DURATION_SEC = 0.24;
const STICK_DOWN_MAX_M = 0.12;
const SKILL_ROLL_DURATION_SEC = 0.55;
const STUMBLE_DURATION_SEC = 0.45;
const MAX_PITCH_RAD = 1.45;
const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const SLIDE_ENTER_SPEED_MPS = 5.5;
const SLIDE_EXIT_SPEED_MPS = 2.8;
const MAX_DT_SEC = 0.05;
const MIN_GRAVITY_MPS2 = 0.5;
const MIN_IMPACT_COMPRESS_MPS = 1.8;

/**
 * Minimal structural terrain & water probe required by on-foot locomotion.
 * `SurfaceMaterialSample` from `./vehicleMode` satisfies this interface directly.
 */
export interface OnFootSurfaceProbe {
  kind: SurfaceMaterialKind;
  friction: number;
  dragCoeff: number;
  tempC: number;
  groundHeight: number;
  waterHeight: number;
  normal: Vec3;
}

/** Gravity-coupled biomechanical and ballistic parameters derived from `surfaceGravity`. */
export interface OnFootGravityProfile {
  surfaceGravity: number;
  gRatio: number;
  strideCadenceScale: number;
  strideLengthScale: number;
  jumpVelocityMps: number;
  expectedApexM: number;
  expectedHangTimeSec: number;
  airAccelMps2: number;
  fallThresholdMps: number;
  landingCompressionScale: number;
}

/**
 * Companion zero-GC state holding internal locomotion timers, input edge memory,
 * and kinematic hints that do not live directly on `OnFootState`.
 */
export interface OnFootLocomotionAux {
  sprintRampTimer: number;
  sprintRampFrac: number;
  airtimeSec: number;
  lastImpactSpeedMps: number;
  landingCompression: number;
  landingCompressionVel: number;
  bankLeanRad: number;
  pivotTimer: number;
  pivotActive: boolean;
  quickTurnRemainingRad: number;
  crouching: boolean;
  sliding: boolean;
  slopeDeg: number;
  slopeScramble: boolean;
  slopeSlidingBack: boolean;
  splashIntensity: number;
  lastFootSide: -1 | 1;
  poseKind: Pilot3DPoseKind;
  prevJumpHeld: boolean;
  prevCrouchHeld: boolean;
  prevQuickTurnHeld: boolean;
  prevYawForRate: number;
  yawRateRadSec: number;
  wasInWater: boolean;
  wasHydroSkipping: boolean;
  skimContactSec: number;
  wasGrounded: boolean;
  /** Synchronized half-span (m) traveled forward/back relative to hip during one locked stance. */
  stanceHalfSpanM: number;
}

/** Per-tick edge events populated into a caller-reused struct (zero allocations). */
export interface OnFootStepEvents {
  jumpedThisTick: boolean;
  landedThisTick: boolean;
  skillRollThisTick: boolean;
  stumbleThisTick: boolean;
  pivotTriggeredThisTick: boolean;
  footstepThisTick: boolean;
  footstepSide: -1 | 1;
  wetBootPrintThisTick: boolean;
  splashIntensity: number;
  impactSpeedMps: number;
  waterEnteredThisTick: boolean;
  waterExitedThisTick: boolean;
  hydroSkipStartedThisTick: boolean;
}

export interface OnFootAnglesOut {
  yaw: number;
  pitch: number;
}

export function createEmptyGravityProfile(): OnFootGravityProfile {
  return {
    surfaceGravity: ON_FOOT_GRAVITY_REF,
    gRatio: 1,
    strideCadenceScale: 1,
    strideLengthScale: 1,
    jumpVelocityMps: BASE_JUMP_VEL_MPS,
    expectedApexM: (BASE_JUMP_VEL_MPS * BASE_JUMP_VEL_MPS) / (2 * ON_FOOT_GRAVITY_REF),
    expectedHangTimeSec: (2 * BASE_JUMP_VEL_MPS) / ON_FOOT_GRAVITY_REF,
    airAccelMps2: BASE_AIR_ACCEL_MPS2,
    fallThresholdMps: BASE_FALL_THRESHOLD_MPS,
    landingCompressionScale: 1,
  };
}

export function createOnFootLocomotionAux(): OnFootLocomotionAux {
  return {
    sprintRampTimer: 0,
    sprintRampFrac: 0,
    airtimeSec: 0,
    lastImpactSpeedMps: 0,
    landingCompression: 0,
    landingCompressionVel: 0,
    bankLeanRad: 0,
    pivotTimer: 0,
    pivotActive: false,
    quickTurnRemainingRad: 0,
    crouching: false,
    sliding: false,
    slopeDeg: 0,
    slopeScramble: false,
    slopeSlidingBack: false,
    splashIntensity: 0,
    lastFootSide: 1,
    poseKind: 'standing_idle',
    prevJumpHeld: false,
    prevCrouchHeld: false,
    prevQuickTurnHeld: false,
    prevYawForRate: 0,
    yawRateRadSec: 0,
    wasInWater: false,
    wasHydroSkipping: false,
    skimContactSec: 0,
    wasGrounded: true,
    stanceHalfSpanM: 0,
  };
}

export function resetOnFootLocomotionAux(aux: OnFootLocomotionAux): void {
  aux.sprintRampTimer = 0;
  aux.sprintRampFrac = 0;
  aux.airtimeSec = 0;
  aux.lastImpactSpeedMps = 0;
  aux.landingCompression = 0;
  aux.landingCompressionVel = 0;
  aux.bankLeanRad = 0;
  aux.pivotTimer = 0;
  aux.pivotActive = false;
  aux.quickTurnRemainingRad = 0;
  aux.crouching = false;
  aux.sliding = false;
  aux.slopeDeg = 0;
  aux.slopeScramble = false;
  aux.slopeSlidingBack = false;
  aux.splashIntensity = 0;
  aux.lastFootSide = 1;
  aux.poseKind = 'standing_idle';
  aux.prevJumpHeld = false;
  aux.prevCrouchHeld = false;
  aux.prevQuickTurnHeld = false;
  aux.prevYawForRate = 0;
  aux.yawRateRadSec = 0;
  aux.wasInWater = false;
  aux.wasHydroSkipping = false;
  aux.skimContactSec = 0;
  aux.wasGrounded = true;
  aux.stanceHalfSpanM = 0;
}

export function createEmptyOnFootStepEvents(): OnFootStepEvents {
  return {
    jumpedThisTick: false,
    landedThisTick: false,
    skillRollThisTick: false,
    stumbleThisTick: false,
    pivotTriggeredThisTick: false,
    footstepThisTick: false,
    footstepSide: 1,
    wetBootPrintThisTick: false,
    splashIntensity: 0,
    impactSpeedMps: 0,
    waterEnteredThisTick: false,
    waterExitedThisTick: false,
    hydroSkipStartedThisTick: false,
  };
}

function clearStepEvents(ev: OnFootStepEvents): void {
  ev.jumpedThisTick = false;
  ev.landedThisTick = false;
  ev.skillRollThisTick = false;
  ev.stumbleThisTick = false;
  ev.pivotTriggeredThisTick = false;
  ev.footstepThisTick = false;
  ev.wetBootPrintThisTick = false;
  ev.splashIntensity = 0;
  ev.impactSpeedMps = 0;
  ev.waterEnteredThisTick = false;
  ev.waterExitedThisTick = false;
  ev.hydroSkipStartedThisTick = false;
}

/** Wrap an angle in radians onto (-π, π]. */
export function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let r = (rad + Math.PI) % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r - Math.PI;
}

/**
 * Unified jump launch velocity (m/s) shared across on-foot locomotion and parkour:
 * `v0 = 5.0 * clamp((9.81 / g) ** 0.08, 0.9, 1.12)`.
 */
export function computeUnifiedJumpVelocity(surfaceGravity: number): number {
  const g =
    Number.isFinite(surfaceGravity) && surfaceGravity >= MIN_GRAVITY_MPS2
      ? surfaceGravity
      : Number.isFinite(surfaceGravity) && surfaceGravity > 0
        ? MIN_GRAVITY_MPS2
        : ON_FOOT_GRAVITY_REF;
  const invRatio = ON_FOOT_GRAVITY_REF / g;
  return BASE_JUMP_VEL_MPS * clamp(Math.pow(invRatio, 0.08), 0.9, 1.12);
}

/**
 * Compute biomechanical & ballistic parameters coupled directly to `surfaceGravity`.
 * Zero heap allocations: writes into `out` and returns it.
 */
export function computeGravityLocomotionProfile(
  surfaceGravity: number,
  out: OnFootGravityProfile
): OnFootGravityProfile {
  const g =
    Number.isFinite(surfaceGravity) && surfaceGravity >= MIN_GRAVITY_MPS2
      ? surfaceGravity
      : Number.isFinite(surfaceGravity) && surfaceGravity > 0
        ? MIN_GRAVITY_MPS2
        : ON_FOOT_GRAVITY_REF;
  const gRatio = g / ON_FOOT_GRAVITY_REF;
  const invRatio = ON_FOOT_GRAVITY_REF / g;

  const strideCadenceScale = clamp(Math.sqrt(gRatio), 0.72, 1.2);
  const strideLengthScale = clamp(Math.pow(invRatio, 0.35), 0.85, 1.32);
  // Slight pushoff-work advantage in low-G (constant muscle stroke against lighter weight).
  const jumpVelocityMps = computeUnifiedJumpVelocity(g);
  const expectedApexM = (jumpVelocityMps * jumpVelocityMps) / (2 * g);
  const expectedHangTimeSec = (2 * jumpVelocityMps) / g;
  const airAccelMps2 = BASE_AIR_ACCEL_MPS2 * clamp(Math.pow(invRatio, 0.35), 0.82, 1.3);
  const fallThresholdMps = BASE_FALL_THRESHOLD_MPS * clamp(Math.pow(invRatio, 0.18), 0.82, 1.2);
  const landingCompressionScale = clamp(Math.pow(gRatio, 0.45), 0.65, 1.35);

  out.surfaceGravity = g;
  out.gRatio = gRatio;
  out.strideCadenceScale = strideCadenceScale;
  out.strideLengthScale = strideLengthScale;
  out.jumpVelocityMps = jumpVelocityMps;
  out.expectedApexM = expectedApexM;
  out.expectedHangTimeSec = expectedHangTimeSec;
  out.airAccelMps2 = airAccelMps2;
  out.fallThresholdMps = fallThresholdMps;
  out.landingCompressionScale = landingCompressionScale;
  return out;
}

/**
 * Zero-GC linear + shortest-arc interpolation between `prev*` and current state
 * for smooth rendering at display refresh rates above the 120 Hz physics tick.
 */
export function interpolateOnFootPose(
  outPos: Vec3,
  outAngles: OnFootAnglesOut,
  state: OnFootState,
  alpha: number
): void {
  const t = clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1);
  outPos.x = state.prevPos.x + (state.pos.x - state.prevPos.x) * t;
  outPos.y = state.prevPos.y + (state.pos.y - state.prevPos.y) * t;
  outPos.z = state.prevPos.z + (state.pos.z - state.prevPos.z) * t;

  const dYaw = wrapAngleRad(state.yaw - state.prevYaw);
  outAngles.yaw = wrapAngleRad(state.prevYaw + dYaw * t);
  outAngles.pitch = state.prevPitch + (state.pitch - state.prevPitch) * t;
}

// Module-private scratch profile (no cross-call retention, zero per-tick allocation).
const _scratchProfile: OnFootGravityProfile = createEmptyGravityProfile();

/**
 * Shared zero-GC ground contact landing resolver used by both the grounded-on-entry
 * path and the airborne descent contact tick so landing resolves immediately on contact.
 * Returns splash intensity produced when landing in the wading band.
 */
function resolveGroundLanding(
  state: OnFootState,
  aux: OnFootLocomotionAux,
  prof: OnFootGravityProfile,
  inWadeBand: boolean,
  impactSpeed: number,
  events?: OnFootStepEvents
): number {
  let splash = 0;
  aux.lastImpactSpeedMps = impactSpeed;
  state.lastLandingSeq = (state.lastLandingSeq ?? 0) + 1;
  if (events) {
    events.landedThisTick = true;
    events.impactSpeedMps = impactSpeed;
  }
  if (aux.airtimeSec >= 0.05 || impactSpeed >= MIN_IMPACT_COMPRESS_MPS) {
    const isHardLanding = !inWadeBand && impactSpeed >= prof.fallThresholdMps;
    if (isHardLanding) {
      if (state.rollBufferTimer > 0) {
        // Timed skill roll retains >= 85% horizontal speed.
        state.vel.x *= 0.9;
        state.vel.z *= 0.9;
        state.parkourVerb = 'skill_roll';
        state.verbTimer = SKILL_ROLL_DURATION_SEC;
        state.rollBufferTimer = 0;
        aux.landingCompression = clamp(
          (impactSpeed / 14.0) * prof.landingCompressionScale * 0.72,
          0,
          1
        );
        if (events) events.skillRollThisTick = true;
      } else {
        // Missed roll stumble drops horizontal speed by 52% (0.48 retained).
        state.vel.x *= 0.48;
        state.vel.z *= 0.48;
        state.parkourVerb = 'stumble';
        state.verbTimer = STUMBLE_DURATION_SEC;
        aux.sprintRampTimer = 0;
        aux.sprintRampFrac = 0;
        aux.landingCompression = clamp(
          (impactSpeed / 11.0) * prof.landingCompressionScale * 1.12,
          0,
          1
        );
        if (events) events.stumbleThisTick = true;
      }
    } else {
      aux.landingCompression = clamp(
        (impactSpeed / 12.0) * prof.landingCompressionScale,
        0,
        1
      );
    }
    if (inWadeBand) {
      splash = clamp(impactSpeed / 7.5, 0.25, 1.0);
    }
  }
  aux.airtimeSec = 0;
  return splash;
}

/**
 * Advance the 120 Hz pure-TS On-Foot Journeyman Locomotion physics by `dt` seconds.
 * Strictly zero-GC, zero-DOM, zero-Three.js.
 */
export function stepOnFootLocomotion(
  state: OnFootState,
  aux: OnFootLocomotionAux,
  input: OnFootControlInput,
  probe: OnFootSurfaceProbe,
  surfaceGravity: number,
  dt: number,
  events?: OnFootStepEvents
): void {
  if (events) clearStepEvents(events);
  if (!Number.isFinite(dt) || dt <= 0) return;
  const h = dt > MAX_DT_SEC ? MAX_DT_SEC : dt;

  // Save previous render-interpolation snapshot before mutating any pose field.
  state.prevPos.x = state.pos.x;
  state.prevPos.y = state.pos.y;
  state.prevPos.z = state.pos.z;
  state.prevYaw = state.yaw;
  state.prevPitch = state.pitch;

  // Sanitize external numeric inputs to guarantee zero NaN propagation.
  const groundH = Number.isFinite(probe.groundHeight) ? probe.groundHeight : 0;
  const waterH = Number.isFinite(probe.waterHeight) ? probe.waterHeight : groundH;
  const friction = Number.isFinite(probe.friction) ? clamp(probe.friction, 0.05, 1.5) : 0.6;
  const surfDrag = Number.isFinite(probe.dragCoeff) ? clamp(probe.dragCoeff, 0, 1.2) : 0.02;
  const tempC = Number.isFinite(probe.tempC) ? clamp(probe.tempC, -80, 140) : 18;

  let nx = Number.isFinite(probe.normal.x) ? probe.normal.x : 0;
  let ny = Number.isFinite(probe.normal.y) ? probe.normal.y : 1;
  let nz = Number.isFinite(probe.normal.z) ? probe.normal.z : 0;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-6) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 1;
    nz = 0;
  }
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  state.lastSurfaceNormal.x = nx;
  state.lastSurfaceNormal.y = ny;
  state.lastSurfaceNormal.z = nz;
  state.surfaceKind = probe.kind;
  state.groundHeight = groundH;
  state.waterHeight = waterH;

  // Gravity profile coupling.
  const prof = computeGravityLocomotionProfile(surfaceGravity, _scratchProfile);
  const g = prof.surfaceGravity;

  // Input sanitization & rising-edge detection.
  const lookYawDelta = Number.isFinite(input.lookYawDelta) ? input.lookYawDelta : 0;
  const lookPitchDelta = Number.isFinite(input.lookPitchDelta) ? input.lookPitchDelta : 0;
  const jumpHeld = Boolean(input.jump);
  const crouchHeld = Boolean(input.crouchOrSlide);
  const quickTurnHeld = Boolean(input.quickTurn);
  const sprintHeld = Boolean(input.sprint);

  const jumpPressed = jumpHeld && !aux.prevJumpHeld;
  const crouchPressed = crouchHeld && !aux.prevCrouchHeld;
  const quickTurnPressed = quickTurnHeld && !aux.prevQuickTurnHeld;

  aux.prevJumpHeld = jumpHeld;
  aux.prevCrouchHeld = crouchHeld;
  aux.prevQuickTurnHeld = quickTurnHeld;

  // Camera/body orientation with smooth 180° quick-turn.
  let yaw = state.yaw + lookYawDelta;
  state.prevWallTurnRad = state.wallTurnRad;
  if (quickTurnPressed && aux.quickTurnRemainingRad <= 0.01) {
    state.quickTurnTimer = QUICK_TURN_DURATION_SEC;
    aux.quickTurnRemainingRad = Math.PI;
    // Start the turn on the open side. The wall contact is cleared by
    // the kick on this tick, so preserve its sign for the whole arc.
    state.prevWallTurnRad = state.wallTurnRad = state.wallRunSide * Math.PI;
  }
  if (state.quickTurnTimer > 0 && aux.quickTurnRemainingRad > 0) {
    const stepFrac = Math.min(1, h / state.quickTurnTimer);
    const turnStep = aux.quickTurnRemainingRad * stepFrac;
    yaw += state.wallTurnRad < 0 ? -turnStep : turnStep;
    aux.quickTurnRemainingRad = Math.max(0, aux.quickTurnRemainingRad - turnStep);
    if (state.wallTurnRad) {
      state.wallTurnRad = Math.sign(state.wallTurnRad) * aux.quickTurnRemainingRad;
    }
    state.quickTurnTimer = Math.max(0, state.quickTurnTimer - h);
  } else {
    state.quickTurnTimer = 0;
    state.wallTurnRad = 0;
    aux.quickTurnRemainingRad = 0;
  }
  state.yaw = wrapAngleRad(yaw);
  state.pitch = clamp(state.pitch + lookPitchDelta, -MAX_PITCH_RAD, MAX_PITCH_RAD);

  const yawDelta = wrapAngleRad(state.yaw - aux.prevYawForRate);
  aux.prevYawForRate = state.yaw;
  const instYawRate = clamp(yawDelta / h, -12, 12);
  aux.yawRateRadSec += (instYawRate - aux.yawRateRadSec) * (1 - Math.exp(-14 * h));

  // Basis vectors matching Laminar-79 convention: yaw=0 faces -Z, right=+X.
  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;

  // Resolve movement axes (analog overrides digital when non-zero).
  let moveX = 0;
  let moveZ = 0;
  const hasAnalogX = typeof input.moveX === 'number' && Number.isFinite(input.moveX) && input.moveX !== 0;
  const hasAnalogZ = typeof input.moveZ === 'number' && Number.isFinite(input.moveZ) && input.moveZ !== 0;
  if (hasAnalogX || hasAnalogZ) {
    moveX = clamp(hasAnalogX ? input.moveX! : 0, -1, 1);
    moveZ = clamp(hasAnalogZ ? input.moveZ! : 0, -1, 1);
  } else {
    moveX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    moveZ = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
  }
  let moveMag = Math.hypot(moveX, moveZ);
  if (moveMag > 1) {
    moveX /= moveMag;
    moveZ /= moveMag;
    moveMag = 1;
  }
  const wishX = rightX * moveX + fwdX * moveZ;
  const wishZ = rightZ * moveX + fwdZ * moveZ;
  const wishMag = Math.hypot(wishX, wishZ);
  const wishUnitX = wishMag > 1e-5 ? wishX / wishMag : 0;
  const wishUnitZ = wishMag > 1e-5 ? wishZ / wishMag : 0;

  // Timers: jump buffer, roll buffer, verb timer, pivot timer, coyote.
  if (jumpPressed) {
    state.jumpBufferTimer = JUMP_BUFFER_SEC;
  } else {
    state.jumpBufferTimer = Math.max(0, state.jumpBufferTimer - h);
  }

  if (crouchPressed && (!state.grounded || aux.airtimeSec > 0.04)) {
    state.rollBufferTimer = ROLL_BUFFER_SEC;
  } else if (state.grounded && state.rollBufferTimer > 0) {
    state.rollBufferTimer = Math.max(0, state.rollBufferTimer - h);
  } else {
    state.rollBufferTimer = Math.max(0, state.rollBufferTimer - h);
  }

  if (state.verbTimer > 0) {
    state.verbTimer = Math.max(0, state.verbTimer - h);
    if (state.verbTimer <= 0 && (state.parkourVerb === 'skill_roll' || state.parkourVerb === 'stumble')) {
      state.parkourVerb = 'none';
    }
  }
  if (aux.pivotTimer > 0) {
    aux.pivotTimer = Math.max(0, aux.pivotTimer - h);
    if (aux.pivotTimer <= 0) aux.pivotActive = false;
  }

  // Strictly separate groundHeight vs waterHeight — never walk flat on deep water!
  const waterDepth = Math.max(0, waterH - groundH);
  state.waterDepth = waterDepth;

  const horizSpeedPre = Math.hypot(state.vel.x, state.vel.z);
  const isDeepWater = state.swimming
    ? waterDepth >= WADE_EXIT_DEPTH_M
    : waterDepth >= SWIM_ENTER_DEPTH_M;
  const isWetZone = waterDepth > DRY_DEPTH_THRESHOLD_M;
  const isAirborneAboveWater = state.pos.y > waterH - 0.12;

  // Evaluate hydro-skip eligibility in shallow lagoons (depth < 0.60m, >= 8.5 m/s, slide held).
  const canEnterHydroSkip =
    isWetZone &&
    !isDeepWater &&
    waterDepth < HYDRO_SKIP_MAX_DEPTH_M &&
    horizSpeedPre >= HYDRO_SKIP_MIN_SPEED_MPS &&
    crouchHeld;
  const canStayHydroSkip =
    aux.wasHydroSkipping &&
    isWetZone &&
    !isDeepWater &&
    waterDepth < HYDRO_SKIP_MAX_DEPTH_M &&
    horizSpeedPre >= HYDRO_SKIP_EXIT_SPEED_MPS &&
    crouchHeld;
  const wantHydroSkip = canEnterHydroSkip || canStayHydroSkip;

  const wasGrounded = state.grounded;
  const wasInWater = aux.wasInWater;
  const wasHydroSkipping = aux.wasHydroSkipping;
  aux.wasGrounded = wasGrounded;

  // Slope geometry from surface normal.
  const slopeCos = clamp(ny, 0, 1);
  const slopeRad = Math.acos(slopeCos);
  const slopeDeg = slopeRad * RAD_TO_DEG;
  aux.slopeDeg = slopeDeg;
  const downHorizLen = Math.hypot(nx, nz);
  const downX = downHorizLen > 1e-5 ? nx / downHorizLen : 0;
  const downZ = downHorizLen > 1e-5 ? nz / downHorizLen : 0;
  const uphillDot = wishMag > 1e-5 && downHorizLen > 1e-5 ? -(wishUnitX * downX + wishUnitZ * downZ) : 0;

  let justJumped = false;
  let splashIntensity = 0;

  // Check swimming vs wading vs hydro-skip vs dry land.
  if (isDeepWater && !isAirborneAboveWater) {
    // === SWIMMING ===
    state.swimming = true;
    state.wading = false;
    state.hydroSkipping = false;
    state.grounded = false;
    state.coyoteTimer = 0;
    state.wetBootSteps = WET_BOOT_MAX_STEPS;
    aux.crouching = false;
    aux.sliding = false;
    aux.slopeScramble = false;
    aux.slopeSlidingBack = false;
    aux.sprintRampTimer = 0;
    aux.sprintRampFrac = 0;
    if (state.parkourVerb === 'hydro_skip' || state.parkourVerb === 'slide' || state.parkourVerb === 'sprint_ramp') {
      state.parkourVerb = 'none';
      state.verbTimer = 0;
    }

    if (!wasInWater) {
      if (events) events.waterEnteredThisTick = true;
      splashIntensity = clamp(Math.abs(state.vel.y) / 8 + horizSpeedPre / 10, 0.35, 1.0);
    }

    // Target submerged buoyancy level: feet ~0.90m below surface (clamped above seafloor)
    // so pilot helmet crown/visor rides above waterline during surface swim.
    const targetSwimY = Math.max(groundH + 0.04, waterH - SWIM_SUBMERSION_OFFSET_M);
    const submergeDepth = waterH - state.pos.y;
    const buoyancyError = targetSwimY - state.pos.y;
    const buoyancyAccel =
      submergeDepth > 0
        ? crouchHeld
          // Active free-dive: near-neutral buoyancy so C/Ctrl dives smoothly 5-10m+ toward seafloor.
          ? clamp(buoyancyError * 0.15 - state.vel.y * 2.0, -g, 0.8)
          : clamp(buoyancyError * 18.0 - state.vel.y * 5.2, -g, g * 3.2)
        : -g;
    let swimVerticalInput = 0;
    if (jumpHeld) swimVerticalInput = 2.8;
    else if (crouchHeld) swimVerticalInput = -2.4;

    state.vel.y += (buoyancyAccel + swimVerticalInput * 2.2) * h;
    // Quadratic/linear fluid drag on vertical plunge.
    state.vel.y *= Math.exp(-3.2 * h);
    state.pos.y += state.vel.y * h;
    if (state.pos.y < groundH) {
      state.pos.y = groundH;
      if (state.vel.y < 0) state.vel.y = 0;
    }
    // Keep floating body under waterline unless actively stroking upward near shore.
    const maxSurfaceY = waterH - 0.15;
    if (state.pos.y > maxSurfaceY && submergeDepth > 0 && state.vel.y > 0) {
      state.vel.y *= Math.exp(-6.0 * h);
    }

    // Horizontal swim propulsion & fluid drag.
    const swimMax = sprintHeld ? SWIM_SPRINT_SPEED_MPS : SWIM_SPEED_MPS;
    const targetVx = wishX * swimMax;
    const targetVz = wishZ * swimMax;
    const swimResp = wishMag > 0.01 ? 4.2 : 2.8;
    const blend = 1 - Math.exp(-swimResp * h);
    state.vel.x += (targetVx - state.vel.x) * blend;
    state.vel.z += (targetVz - state.vel.z) * blend;
    state.pos.x += state.vel.x * h;
    state.pos.z += state.vel.z * h;

    const swimSpeed = Math.hypot(state.vel.x, state.vel.z);
    splashIntensity = Math.max(splashIntensity, clamp(swimSpeed / 4.2, 0.08, 0.65));
    aux.airtimeSec = 0;
    state.walkPhase = (state.walkPhase + (swimSpeed / 1.6) * Math.PI * h) % TWO_PI;
  } else if (
    wantHydroSkip &&
    state.pos.y <= waterH + 0.25 &&
    (wasHydroSkipping || state.vel.y <= 0.15)
  ) {
    // === HYDRO-SKIP SLIDE (shallow lagoon) ===
    state.hydroSkipping = true;
    state.wading = false;
    state.swimming = false;
    state.grounded = true;
    state.coyoteTimer = COYOTE_TIME_SEC;
    state.wetBootSteps = WET_BOOT_MAX_STEPS;
    aux.sliding = true;
    aux.crouching = false;
    aux.slopeScramble = false;
    aux.slopeSlidingBack = false;
    state.parkourVerb = 'hydro_skip';
    state.verbTimer = Math.max(state.verbTimer, 0.12);

    if (!wasHydroSkipping && events) events.hydroSkipStartedThisTick = true;
    if (!wasInWater && events) events.waterEnteredThisTick = true;

    // Gentle hydro-planing steering + low drag so the slide glides across the lagoon.
    const skipDrag = 0.28 + surfDrag * 0.6 + waterDepth * 0.35;
    const decay = Math.exp(-skipDrag * h);
    state.vel.x *= decay;
    state.vel.z *= decay;
    if (wishMag > 0.05) {
      // Allow subtle carving steer while skimming.
      state.vel.x += wishUnitX * 3.0 * h;
      state.vel.z += wishUnitZ * 3.0 * h;
    }

    // Jump off hydro-skip!
    if (state.jumpBufferTimer > 0) {
      state.vel.y = prof.jumpVelocityMps;
      state.grounded = false;
      state.hydroSkipping = false;
      state.coyoteTimer = 0;
      state.jumpBufferTimer = 0;
      state.parkourVerb = 'none';
      aux.sliding = false;
      justJumped = true;
      if (events) events.jumpedThisTick = true;
    } else {
      state.vel.y = 0;
      state.pos.y = waterH;
    }

    state.pos.x += state.vel.x * h;
    state.pos.z += state.vel.z * h;
    if (justJumped) state.pos.y += state.vel.y * h;

    const skipSpeed = Math.hypot(state.vel.x, state.vel.z);
    splashIntensity = clamp(skipSpeed / 10.5, 0.35, 1.0);
    aux.airtimeSec = 0;
  } else {
    // === DRY LAND, WADING, OR AIRBORNE ===
    state.swimming = false;
    state.hydroSkipping = false;

    const inWadeBand = isWetZone && !isDeepWater;
    const feetAtOrBelowGround = state.pos.y <= groundH + (wasGrounded && slopeDeg <= SLIDE_BACK_SLOPE_DEG ? STICK_DOWN_MAX_M : 0.02);

    if (feetAtOrBelowGround && state.vel.y <= 0.15) {
      // Grounded on bed (dry land or wading on groundHeight — never floating on water).
      if (!wasGrounded) {
        const landSplash = resolveGroundLanding(
          state,
          aux,
          prof,
          inWadeBand,
          Math.max(0, -state.vel.y),
          events
        );
        if (landSplash > splashIntensity) splashIntensity = landSplash;
      }

      state.grounded = true;
      state.pos.y = groundH;
      state.vel.y = 0;
      state.wading = inWadeBand;

      if (inWadeBand) {
        state.wetBootSteps = WET_BOOT_MAX_STEPS;
        if (!wasInWater && events) events.waterEnteredThisTick = true;
      } else if (wasInWater && events) {
        events.waterExitedThisTick = true;
      }

      // Slope checks: scramble up to 35° (slower), sliding back if > 42°.
      const slidingBack = !inWadeBand && slopeDeg > SLIDE_BACK_SLOPE_DEG;
      aux.slopeSlidingBack = slidingBack;
      aux.slopeScramble = !slidingBack && slopeDeg > 22 && uphillDot > 0.25 && wishMag > 0.1;

      if (!slidingBack) {
        state.coyoteTimer = COYOTE_TIME_SEC;
      } else {
        state.coyoteTimer = 0;
      }

      // Ground movement: crouch, slide, sprint ramp, wading drag, pivot detection.
      const lockedInLandingVerb =
        state.verbTimer > 0 &&
        (state.parkourVerb === 'skill_roll' || state.parkourVerb === 'stumble');

      const horizSpeed = Math.hypot(state.vel.x, state.vel.z);

      // Slide & crouch transitions on dry land.
      if (inWadeBand) {
        aux.sliding = false;
        aux.crouching = crouchHeld;
        if (state.parkourVerb === 'slide' || state.parkourVerb === 'hydro_skip') {
          state.parkourVerb = 'none';
        }
      } else if (lockedInLandingVerb) {
        aux.sliding = false;
        aux.crouching = false;
      } else if (crouchHeld) {
        if (
          (aux.sliding && horizSpeed >= SLIDE_EXIT_SPEED_MPS) ||
          (!aux.sliding && horizSpeed >= SLIDE_ENTER_SPEED_MPS)
        ) {
          aux.sliding = true;
          aux.crouching = false;
          state.parkourVerb = 'slide';
        } else {
          aux.sliding = false;
          aux.crouching = true;
          if (state.parkourVerb === 'slide' || state.parkourVerb === 'hydro_skip') {
            state.parkourVerb = 'none';
          }
        }
      } else {
        aux.sliding = false;
        aux.crouching = false;
        if (state.parkourVerb === 'slide' || state.parkourVerb === 'hydro_skip') {
          state.parkourVerb = 'none';
        }
      }

      // 180° plant-and-pivot detection when sharply reversing at running speed.
      if (!aux.sliding && !lockedInLandingVerb && horizSpeed >= 3.0 && wishMag > 0.35) {
        const velDotWish = (state.vel.x * wishUnitX + state.vel.z * wishUnitZ) / horizSpeed;
        if (velDotWish <= -0.65 && aux.pivotTimer <= 0) {
          aux.pivotActive = true;
          aux.pivotTimer = PIVOT_DURATION_SEC;
          aux.sprintRampTimer *= 0.25;
          if (events) events.pivotTriggeredThisTick = true;
        }
      }

      // Sprint ramp: 2.4s -> 8.8 m/s on dry/shallow ground when unobstructed.
      const sprintingActive =
        sprintHeld && moveMag > 0.25 && !aux.crouching && !aux.sliding && !lockedInLandingVerb && !slidingBack;
      if (sprintingActive && !inWadeBand) {
        aux.sprintRampTimer = Math.min(SPRINT_RAMP_SEC, aux.sprintRampTimer + h);
      } else if (sprintingActive && inWadeBand) {
        // Wading caps/erodes momentum buildup.
        aux.sprintRampTimer = Math.max(0, aux.sprintRampTimer - h * 1.2);
      } else {
        aux.sprintRampTimer = Math.max(0, aux.sprintRampTimer - h * 2.5);
      }
      aux.sprintRampFrac = aux.sprintRampTimer / SPRINT_RAMP_SEC;

      if (!lockedInLandingVerb && !aux.sliding) {
        if (sprintingActive && !inWadeBand && aux.sprintRampFrac > 0.01 && aux.sprintRampFrac < 0.999) {
          state.parkourVerb = 'sprint_ramp';
        } else if (state.parkourVerb === 'sprint_ramp' || state.parkourVerb === 'hydro_skip') {
          state.parkourVerb = 'none';
        }
      }

      // Target speed coupling: sprint ramp, crouch, wading depth drag, slope slowdown.
      let targetSpeed = WALK_SPEED_MPS * moveMag;
      if (aux.crouching) {
        targetSpeed = CROUCH_SPEED_MPS * moveMag;
      } else if (sprintingActive) {
        const rampSmooth = aux.sprintRampFrac * aux.sprintRampFrac * (3 - 2 * aux.sprintRampFrac);
        targetSpeed = lerp(SPRINT_START_SPEED_MPS, SPRINT_MAX_SPEED_MPS, rampSmooth) * moveMag;
      }

      // Wading depth speed penalty & hydrodynamic drag.
      let wadeDepthFrac = 0;
      if (inWadeBand) {
        wadeDepthFrac = clamp(
          (waterDepth - DRY_DEPTH_THRESHOLD_M) / (WADE_EXIT_DEPTH_M - DRY_DEPTH_THRESHOLD_M),
          0,
          1
        );
        targetSpeed *= lerp(0.92, 0.48, wadeDepthFrac);
      }

      // Slope speed factor (uphill scramble slowdown up to 35°, steeper to 42°).
      if (!slidingBack && slopeDeg > 12 && downHorizLen > 1e-5) {
        if (uphillDot > 0) {
          const steep01 = clamp((slopeDeg - 12) / (MAX_WALKABLE_SLOPE_DEG - 12), 0, 1);
          const extra01 = clamp(
            (slopeDeg - MAX_WALKABLE_SLOPE_DEG) / (SLIDE_BACK_SLOPE_DEG - MAX_WALKABLE_SLOPE_DEG),
            0,
            1
          );
          const slopeMul = lerp(1.0, 0.55, steep01) * lerp(1.0, 0.45, extra01);
          targetSpeed *= lerp(1.0, slopeMul, uphillDot);
        } else if (uphillDot < 0) {
          const downhillBonus = lerp(1.0, 1.12, clamp((slopeDeg - 12) / 23, 0, 1));
          targetSpeed *= lerp(1.0, downhillBonus, -uphillDot);
        }
      }

      // Apply horizontal inertia, sliding, or steep-slope slide-back.
      const grip = clamp(friction / 0.65, 0.22, 1.45);
      if (slidingBack) {
        // Steep slope (> 42°): remove uphill wish, accelerate downhill by gravity component.
        const wishDownDot = wishUnitX * downX + wishUnitZ * downZ;
        if (wishDownDot < 0 && wishMag > 0.01) {
          // Strip uphill drive.
          const latX = wishUnitX - wishDownDot * downX;
          const latZ = wishUnitZ - wishDownDot * downZ;
          state.vel.x += latX * 4.5 * h;
          state.vel.z += latZ * 4.5 * h;
        }
        const slideAccel = g * Math.sin(slopeRad) * (1.0 - Math.min(0.45, friction * 0.35));
        state.vel.x += downX * slideAccel * h;
        state.vel.z += downZ * slideAccel * h;
        const slideDamp = Math.exp(-(1.1 + surfDrag * 0.8) * h);
        state.vel.x *= slideDamp;
        state.vel.z *= slideDamp;
      } else if (lockedInLandingVerb) {
        // Preserve roll/stumble momentum with gentle friction decay.
        const damp = Math.exp(-(state.parkourVerb === 'skill_roll' ? 0.55 : 2.8) * h);
        state.vel.x *= damp;
        state.vel.z *= damp;
      } else if (aux.sliding) {
        const slideDamp = Math.exp(-(0.95 * grip + surfDrag * 0.6) * h);
        state.vel.x *= slideDamp;
        state.vel.z *= slideDamp;
        if (slopeDeg > 8 && downHorizLen > 1e-5) {
          const slopeSlideAccel = g * Math.sin(slopeRad) * 0.55;
          state.vel.x += downX * slopeSlideAccel * h;
          state.vel.z += downZ * slopeSlideAccel * h;
        }
      } else {
        const targetVx = wishUnitX * targetSpeed;
        const targetVz = wishUnitZ * targetSpeed;
        const accelBase = wishMag > 0.01 ? (aux.pivotTimer > 0 ? 18.0 : 10.5) : 13.0;
        const resp = accelBase * grip * (inWadeBand ? lerp(1.0, 0.72, wadeDepthFrac) : 1.0);
        const blend = 1 - Math.exp(-resp * h);
        state.vel.x += (targetVx - state.vel.x) * blend;
        state.vel.z += (targetVz - state.vel.z) * blend;

        // Extra hydrodynamic quadratic drag in wading band.
        if (inWadeBand) {
          const spd = Math.hypot(state.vel.x, state.vel.z);
          const hydroDrag = (1.2 + 3.2 * wadeDepthFrac + surfDrag) * (0.4 + spd * 0.14);
          const hydroDamp = Math.exp(-hydroDrag * h);
          state.vel.x *= hydroDamp;
          state.vel.z *= hydroDamp;
          splashIntensity = Math.max(splashIntensity, clamp((spd / 4.5) * (0.35 + wadeDepthFrac * 0.65), 0, 1));
        }
      }

      // Jump execution via input buffer + coyote time (blocked on > 42° slide-back slopes or stumble).
      if (!slidingBack && state.parkourVerb !== 'stumble' && state.jumpBufferTimer > 0 && state.coyoteTimer > 0) {
        state.vel.y = prof.jumpVelocityMps;
        state.grounded = false;
        state.coyoteTimer = 0;
        state.jumpBufferTimer = 0;
        aux.sliding = false;
        aux.crouching = false;
        justJumped = true;
        if (events) events.jumpedThisTick = true;
      }

      // Advance position.
      state.pos.x += state.vel.x * h;
      state.pos.z += state.vel.z * h;
      if (justJumped) {
        state.pos.y += state.vel.y * h;
      }

      // Advance stride gait phase & footstep / wet-boot tracking.
      const groundSpeed = Math.hypot(state.vel.x, state.vel.z);
      if (state.grounded && !aux.sliding && !lockedInLandingVerb && groundSpeed > 0.35) {
        const strideSplash = stepOnFootStridePhase(
          state,
          aux,
          groundSpeed,
          g,
          h,
          inWadeBand,
          wadeDepthFrac,
          events
        );
        if (strideSplash > splashIntensity) splashIntensity = strideSplash;
      }
    } else {
      // === AIRBORNE ===
      state.grounded = false;
      state.wading = false;
      aux.airtimeSec += h;
      aux.slopeScramble = false;
      aux.slopeSlidingBack = false;
      state.coyoteTimer = Math.max(0, state.coyoteTimer - h);

      // Emit waterExitedThisTick only if we don't immediately land back in wade band below.
      let emitWaterExit = wasInWater;

      // Coyote-window jump allowed if buffered before leaving ledge window.
      if (state.jumpBufferTimer > 0 && state.coyoteTimer > 0) {
        state.vel.y = prof.jumpVelocityMps;
        state.coyoteTimer = 0;
        state.jumpBufferTimer = 0;
        justJumped = true;
        if (events) events.jumpedThisTick = true;
      }

      // Gravity-coupled air steering (more responsive in low-G, heavier in high-G).
      if (wishMag > 0.01) {
        const curVx = state.vel.x;
        const curVz = state.vel.z;
        const maxAirSpeed = Math.max(Math.hypot(curVx, curVz), WALK_SPEED_MPS + 1.0);
        state.vel.x += wishUnitX * prof.airAccelMps2 * h;
        state.vel.z += wishUnitZ * prof.airAccelMps2 * h;
        const newSpd = Math.hypot(state.vel.x, state.vel.z);
        if (newSpd > maxAirSpeed && newSpd > 1e-5) {
          const clampScale = maxAirSpeed / newSpd;
          state.vel.x *= clampScale;
          state.vel.z *= clampScale;
        }
      }

      // Mild aerodynamic drag in air.
      const airDamp = Math.exp(-0.12 * h);
      state.vel.x *= airDamp;
      state.vel.z *= airDamp;

      // Ballistic integration under surfaceGravity.
      const prePosY = state.pos.y;
      const preVelY = state.vel.y;
      state.vel.y -= g * h;
      state.pos.x += state.vel.x * h;
      state.pos.y += state.vel.y * h;
      state.pos.z += state.vel.z * h;

      // Snap and resolve landing immediately on contact tick (no 1-tick delay).
      if (state.pos.y <= groundH && state.vel.y <= 0) {
        const contactSpeed =
          prePosY > groundH
            ? Math.sqrt(Math.max(0, preVelY * preVelY + 2 * g * (prePosY - groundH)))
            : Math.max(0, -state.vel.y);
        const landSplash = resolveGroundLanding(state, aux, prof, inWadeBand, contactSpeed, events);
        if (landSplash > splashIntensity) splashIntensity = landSplash;

        state.grounded = true;
        state.pos.y = groundH;
        state.vel.y = 0;
        state.wading = inWadeBand;
        if (inWadeBand) {
          state.wetBootSteps = WET_BOOT_MAX_STEPS;
          emitWaterExit = false;
          if (!wasInWater && events) events.waterEnteredThisTick = true;
        }
        const slidingBack = !inWadeBand && slopeDeg > SLIDE_BACK_SLOPE_DEG;
        aux.slopeSlidingBack = slidingBack;
        state.coyoteTimer = slidingBack ? 0 : COYOTE_TIME_SEC;

        // Execute buffered jump on exact contact tick (unless sliding back or stumbling).
        if (!slidingBack && state.parkourVerb !== 'stumble' && state.jumpBufferTimer > 0) {
          state.vel.y = prof.jumpVelocityMps;
          state.grounded = false;
          state.coyoteTimer = 0;
          state.jumpBufferTimer = 0;
          aux.sliding = false;
          aux.crouching = false;
          justJumped = true;
          state.pos.y += state.vel.y * h;
          if (events) events.jumpedThisTick = true;
        }
      }

      if (emitWaterExit && events) events.waterExitedThisTick = true;
    }
  }

  // Releasing slide and jumping on the same tick can leave the water via
  // the coyote branch. The plant ends even when the jump came from a buffer.
  if (!state.grounded && !state.swimming) {
    aux.sliding = false;
    if (state.parkourVerb === 'hydro_skip' || state.parkourVerb === 'slide' || state.parkourVerb === 'sprint_ramp') {
      state.parkourVerb = 'none';
      state.verbTimer = 0;
    }
  }
  aux.skimContactSec = state.hydroSkipping ? aux.skimContactSec + h : 0;

  // Bank-into-turn lean (rollRad) driven by yaw rate & lateral wish.
  const finalSpeed = Math.hypot(state.vel.x, state.vel.z);
  const targetLean =
    state.grounded && !state.swimming
      ? clamp(-(aux.yawRateRadSec * finalSpeed * 0.012 + moveX * finalSpeed * 0.011), -0.2, 0.2)
      : state.swimming
        ? clamp(-aux.yawRateRadSec * 0.04, -0.12, 0.12)
        : clamp(-moveX * 0.05, -0.1, 0.1);
  const leanBlend = 1 - Math.exp(-10 * h);
  aux.bankLeanRad += (targetLean - aux.bankLeanRad) * leanBlend;
  state.rollRad = aux.bankLeanRad;

  // Landing compression spring decay back to 0.
  const compStiff = 120;
  const compDamp = 18;
  const compAcc = -compStiff * aux.landingCompression - compDamp * aux.landingCompressionVel;
  aux.landingCompressionVel += compAcc * h;
  aux.landingCompression = clamp(aux.landingCompression + aux.landingCompressionVel * h, 0, 1);
  if (Math.abs(aux.landingCompression) < 0.002 && Math.abs(aux.landingCompressionVel) < 0.01) {
    aux.landingCompression = 0;
    aux.landingCompressionVel = 0;
  }

  // Update water transition flags & splash event.
  const nowInWater = state.wading || state.swimming || state.hydroSkipping;
  aux.wasInWater = nowInWater;
  aux.wasHydroSkipping = state.hydroSkipping;
  aux.splashIntensity = splashIntensity;
  if (events) events.splashIntensity = splashIntensity;

  // Physiological telemetry: thermal load, stamina, heartRateBpm, breathRateHz.
  const speedNorm = clamp(finalSpeed / SPRINT_MAX_SPEED_MPS, 0, 1.2);
  const heatTarget = clamp((tempC - 28) / 42, 0, 1);
  const frostBase = clamp((10 - tempC) / 45, 0, 1);
  const coldWaterBoost = nowInWater && tempC < 12 ? 0.18 : 0;
  const frostTarget = clamp(frostBase + coldWaterBoost, 0, 1);

  const thermalTau = heatTarget > state.heatLoad ? 6.0 : 10.0;
  state.heatLoad = clamp(state.heatLoad + (heatTarget - state.heatLoad) * (1 - Math.exp(-h / thermalTau)), 0, 1);
  const frostTau = frostTarget > state.frostLoad ? (nowInWater ? 4.0 : 8.0) : 12.0;
  state.frostLoad = clamp(
    state.frostLoad + (frostTarget - state.frostLoad) * (1 - Math.exp(-h / frostTau)),
    0,
    1
  );

  const exertion = clamp(
    speedNorm * 0.72 +
      (aux.slopeScramble ? 0.28 : 0) +
      (state.wading ? 0.18 : 0) +
      (state.swimming ? 0.32 : 0) +
      (justJumped ? 0.16 : 0) +
      (prof.gRatio - 1) * 0.12 * speedNorm,
    0,
    1.15
  );

  if (exertion > 0.65 || aux.slopeScramble || (state.swimming && sprintHeld)) {
    const drain = (0.045 * exertion + state.heatLoad * 0.02) * h;
    state.stamina = clamp(state.stamina - drain, 0, 1);
  } else {
    const recover = (0.095 * (1 - exertion * 0.5) * (1 - state.heatLoad * 0.25)) * h;
    state.stamina = clamp(state.stamina + recover, 0, 1);
  }

  const fatigue = 1 - state.stamina;
  const hrTarget = clamp(
    68 + exertion * 98 + state.heatLoad * 14 + state.frostLoad * 6 + fatigue * 12,
    56,
    195
  );
  const hrTau = hrTarget > state.heartRateBpm ? 3.2 : 8.0;
  state.heartRateBpm = clamp(
    state.heartRateBpm + (hrTarget - state.heartRateBpm) * (1 - Math.exp(-h / hrTau)),
    56,
    195
  );

  const breathTarget = clamp(
    0.25 + exertion * 0.48 + state.heatLoad * 0.08 + state.frostLoad * 0.05 + fatigue * 0.1,
    0.18,
    0.95
  );
  const breathTau = breathTarget > state.breathRateHz ? 2.5 : 6.0;
  state.breathRateHz = clamp(
    state.breathRateHz + (breathTarget - state.breathRateHz) * (1 - Math.exp(-h / breathTau)),
    0.18,
    0.95
  );

  // Sync flowSpeed telemetry baseline (parkourEngine can boost above 8.8 m/s).
  state.flowSpeed = Math.max(finalSpeed, state.flowSpeed * Math.exp(-4.0 * h));

  // Derive pilot pose hint cleanly from state.
  let pose: Pilot3DPoseKind = 'standing_idle';
  if (state.swimming) {
    pose = 'swimming';
  } else if (state.parkourVerb === 'skill_roll') {
    pose = 'skill_roll';
  } else if (state.parkourVerb === 'stumble') {
    pose = 'stumble';
  } else if (aux.sliding || state.hydroSkipping) {
    pose = 'sliding';
  } else if (!state.grounded) {
    pose = 'airborne_fall';
  } else if (state.wading) {
    pose = 'wading';
  } else if (aux.pivotTimer > 0) {
    pose = 'turn_pivot';
  } else if (aux.crouching) {
    pose = 'crouching';
  } else if (finalSpeed >= 6.2) {
    pose = 'sprinting';
  } else if (finalSpeed >= 3.2) {
    pose = 'jogging';
  } else if (finalSpeed >= 0.25) {
    pose = 'walking';
  }
  aux.poseKind = pose;
  updateOnFootContactTargets(state, aux);
}

/** Pilot3D total leg reach (thigh 0.425m + shin 0.390m = 0.815m). */
const PILOT_LEG_MAX_REACH_M = 0.815;
/** Redirect a shallow-water takeoff while the foot is still planing.
 * Resolve after parkour chooses the regular jump or the higher tucked jump.
 * A backward command brakes normally and a neutral jump keeps its trajectory. */
export function pushOffSkim(
  state: OnFootState, contactSec: number, forward: number, right: number
): boolean {
  if (contactSec < 0.05 || contactSec > 0.30 || state.grounded || state.vel.y <= 0) return false;
  const speed = Math.hypot(state.vel.x, state.vel.z);
  const effort = Math.hypot(forward, right);
  if (speed < HYDRO_SKIP_EXIT_SPEED_MPS || effort < 0.1) return false;
  const s = Math.sin(state.yaw);
  const c = Math.cos(state.yaw);
  const dx = c * right - s * forward;
  const dz = -s * right - c * forward;
  if (dx * state.vel.x + dz * state.vel.z < 0) return false;
  const impulse = 1.55 / Math.max(1, effort);
  const x = state.vel.x + dx * impulse;
  const z = state.vel.z + dz * impulse;
  const scale = Math.min(1, Math.max(speed, SPRINT_MAX_SPEED_MPS + 1.4) / Math.hypot(x, z));
  state.vel.x = x * scale;
  state.vel.z = z * scale;
  return true;
}

/** Lowered pelvis vertical clearance above ankle (0.60m) for reach envelope budgeting. */
const PILOT_LOWERED_PELVIS_DY_M = 0.60;
/**
 * Maximum horizontal stance half-span (m), bounded within `0.92 * sqrt(0.815^2 - 0.60^2) (~0.507m)`
 * and strictly below `0.92 * 0.60m (0.552m)` so lowered-pelvis IK never rips boots off the ground.
 */
const MAX_STANCE_HALF_SPAN_M = Math.min(
  0.50,
  0.92 * Math.sqrt(PILOT_LEG_MAX_REACH_M * PILOT_LEG_MAX_REACH_M - PILOT_LOWERED_PELVIS_DY_M * PILOT_LOWERED_PELVIS_DY_M)
);
/** Nominal 1g stance half-span (m): keeps Pelagia (1.61x) < 0.50m while matching upright gait. */
const NOMINAL_STANCE_HALF_SPAN_1G_M = SHARED_GAIT_STRIDE_M.nominalStanceHalfSpan1g;

// At running speed, extra distance comes from the flight portion of the
// stride. Keep the support foot within reach, and shorten its time on the
// ground as the step length grows. At 1 g this gives 3.56 contacts/s at
// 7.5 m/s, continuous through both walk/jog and jog/sprint transitions.
const TRAVEL_HALF_SPAN_M = .35;
export function travellingDutyFactor(speedMps: number): number {
  const contactsPerSecond = 2.06 + .20 * speedMps;
  return clamp(TRAVEL_HALF_SPAN_M * contactsPerSecond / Math.max(.1, speedMps), .12, SHARED_GAIT_DUTY.walk);
}

function resolveGaitPoseForStride(
  horizSpeed: number,
  crouching: boolean,
  inWadeBand: boolean,
  pivoting: boolean
): Pilot3DPoseKind {
  if (inWadeBand) return 'wading';
  if (pivoting) return 'turn_pivot';
  if (crouching) return 'crouching';
  if (horizSpeed >= 6.2) return 'sprinting';
  if (horizSpeed >= 3.2) return 'jogging';
  return 'walking';
}

/**
 * Advance stride gait phase & footstep / wet-boot tracking (zero-GC).
 * Shared by terrain locomotion and elevated parkour decks / wall-runs.
 * Returns any wading splash intensity emitted this tick.
 */
export function stepOnFootStridePhase(
  state: OnFootState,
  aux: OnFootLocomotionAux,
  horizSpeed: number,
  surfaceGravity: number,
  dt: number,
  inWadeBand: boolean,
  wadeDepthFrac: number,
  events?: OnFootStepEvents | null
): number {
  const h = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_DT_SEC) : 0;
  if (h <= 0 || !Number.isFinite(horizSpeed) || horizSpeed <= 0.35) return 0;

  const prof = computeGravityLocomotionProfile(surfaceGravity, _scratchProfile);
  const gaitPose = resolveGaitPoseForStride(
    horizSpeed,
    aux.crouching,
    inWadeBand,
    aux.pivotTimer > 0
  );
  const duty = resolveGaitDutyFactor(gaitPose, horizSpeed);
  // Couple step travel monotonically to gravity (slower loping steps in low-G, quicker in high-G)
  // while keeping locked-stance travel `2 * halfSpan` strictly inside Pilot3D's leg reach envelope.
  const gravityStepScale = prof.strideLengthScale / prof.strideCadenceScale;
  const travelling = gaitPose === 'walking' || gaitPose === 'jogging' || gaitPose === 'sprinting';
  const rawHalfSpan = travelling
    ? TRAVEL_HALF_SPAN_M / prof.strideCadenceScale
    : NOMINAL_STANCE_HALF_SPAN_1G_M * (aux.crouching ? 0.68 : 1.0) * gravityStepScale;
  const maxHalfSpan = clamp(rawHalfSpan, 0.08, MAX_STANCE_HALF_SPAN_M);
  const effStepLen = travelling ? maxHalfSpan / duty : Math.min(
    BASE_STRIDE_LENGTH_M * prof.strideLengthScale * (aux.crouching ? 0.68 : 1.0),
    maxHalfSpan / Math.max(0.15, duty)
  );
  // Exact 1:1 lock: distance traveled over locked duty window equals 2 * (effStepLen * duty).
  aux.stanceHalfSpanM = clamp(effStepLen * duty, 0.08, MAX_STANCE_HALF_SPAN_M);
  const dPhase = (horizSpeed / Math.max(0.25, effStepLen)) * Math.PI * h;
  const prevStepIdx = Math.floor(state.walkPhase / Math.PI);
  const nextPhase = state.walkPhase + dPhase;
  const nextStepIdx = Math.floor(nextPhase / Math.PI);
  let splash = 0;
  if (nextStepIdx > prevStepIdx) {
    const steps = nextStepIdx - prevStepIdx;
    aux.lastFootSide = aux.lastFootSide === 1 ? -1 : 1;
    if (events) {
      events.footstepThisTick = true;
      events.footstepSide = aux.lastFootSide;
    }
    if (inWadeBand) {
      state.wetBootSteps = WET_BOOT_MAX_STEPS;
      splash = clamp(0.28 + wadeDepthFrac * 0.55, 0.25, 0.9);
    } else if (state.wetBootSteps > 0) {
      state.wetBootSteps = Math.max(0, state.wetBootSteps - steps);
      if (events) events.wetBootPrintThisTick = true;
    }
  }
  state.walkPhase = nextPhase % TWO_PI;
  return splash;
}

function wrapUnit01(v: number): number {
  const r = v % 1;
  return r < 0 ? r + 1 : r;
}

function computeStanceLockWeight(u: number, dutyFactor: number): number {
  if (dutyFactor >= 1) return 1;
  if (dutyFactor <= 0) return 0;
  const edge = Math.min(0.06, dutyFactor * 0.25, (1 - dutyFactor) * 0.25);
  if (u < dutyFactor - edge) return 1;
  if (u < dutyFactor) {
    const t = (dutyFactor - u) / Math.max(1e-4, edge);
    return t * t * (3 - 2 * t);
  }
  if (u > 1 - edge) {
    const t = (u - (1 - edge)) / Math.max(1e-4, edge);
    return t * t * (3 - 2 * t);
  }
  return 0;
}

function resolveGaitDutyFactor(pose: Pilot3DPoseKind, speed: number): number {
  switch (pose) {
    case 'standing_idle':
      return SHARED_GAIT_DUTY.idle;
    case 'crouching':
      return SHARED_GAIT_DUTY.crouch;
    case 'wading':
      return SHARED_GAIT_DUTY.wade;
    case 'turn_pivot':
      return SHARED_GAIT_DUTY.walk;
    case 'walking':
    case 'jogging':
    case 'sprinting':
      return travellingDutyFactor(speed);
    default:
      if (speed < 0.25) return SHARED_GAIT_DUTY.idle;
      if (speed < 3.2) return SHARED_GAIT_DUTY.walk;
      if (speed < 6.2) return SHARED_GAIT_DUTY.jog;
      return SHARED_GAIT_DUTY.sprint;
  }
}

/**
 * Populate world-space stance foot targets (`footContactL/R`) and lock weights (`footLockL/R`)
 * from `walkPhase` + `dutyFactor` in place (zero-GC). Uses the local surface tangent plane
 * from `groundHeight` and `lastSurfaceNormal`; callers with exact deck/terrain height queries
 * may refine `footContactL.y` and `footContactR.y` immediately afterward.
 */
export function updateOnFootContactTargets(
  state: OnFootState,
  aux: OnFootLocomotionAux
): void {
  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;
  const halfStance = 0.11;

  const canPinFeet =
    state.grounded &&
    !state.swimming &&
    !state.hydroSkipping &&
    !aux.sliding &&
    state.parkourVerb !== 'skill_roll' &&
    state.parkourVerb !== 'stumble';

  const baseLx = state.pos.x - rightX * halfStance;
  const baseLz = state.pos.z - rightZ * halfStance;
  const baseRx = state.pos.x + rightX * halfStance;
  const baseRz = state.pos.z + rightZ * halfStance;

  if (!canPinFeet) {
    state.footLockL = 0;
    state.footLockR = 0;
    state.footContactL.x = baseLx;
    state.footContactL.y = state.pos.y;
    state.footContactL.z = baseLz;
    state.footContactR.x = baseRx;
    state.footContactR.y = state.pos.y;
    state.footContactR.z = baseRz;
    return;
  }

  const speed = Math.hypot(state.vel.x, state.vel.z);
  const duty = resolveGaitDutyFactor(aux.poseKind, speed);
  const phase = Number.isFinite(state.walkPhase) ? state.walkPhase : 0;
  const uL = wrapUnit01(phase / TWO_PI);
  const uR = wrapUnit01((phase + Math.PI) / TWO_PI);
  const lockL = computeStanceLockWeight(uL, duty);
  const lockR = computeStanceLockWeight(uR, duty);

  let foreL = 0;
  let foreR = 0;
  let dirX = fwdX;
  let dirZ = fwdZ;
  if (speed >= 0.25 && duty < 1) {
    dirX = state.vel.x / speed;
    dirZ = state.vel.z / speed;
    const halfSpan =
      aux.stanceHalfSpanM > 0
        ? clamp(aux.stanceHalfSpanM, 0.08, MAX_STANCE_HALF_SPAN_M)
        : clamp(
            NOMINAL_STANCE_HALF_SPAN_1G_M * (aux.crouching ? 0.68 : 1.0),
            0.08,
            MAX_STANCE_HALF_SPAN_M
          );
    // Align fore offset phase exactly with `computeStanceLockWeight > 0.5` rising edge (`1 - 0.5*edge`)
    // through falling edge (`duty - 0.5*edge`) so touchdown lead + locked travel match 1:1.
    const edge = Math.min(0.06, duty * 0.25, (1 - duty) * 0.25);
    const lockStart = 1 - 0.5 * edge;
    const invDuty = 1 / Math.max(0.12, duty);
    const invSwing = 1 / Math.max(0.15, 1 - duty);
    const uFromLockL = wrapUnit01(uL - lockStart);
    const uFromLockR = wrapUnit01(uR - lockStart);
    foreL =
      uFromLockL <= duty
        ? lerp(halfSpan, -halfSpan, uFromLockL * invDuty)
        : lerp(-halfSpan, halfSpan, (uFromLockL - duty) * invSwing);
    foreR =
      uFromLockR <= duty
        ? lerp(halfSpan, -halfSpan, uFromLockR * invDuty)
        : lerp(-halfSpan, halfSpan, (uFromLockR - duty) * invSwing);
  }

  const lx = baseLx + dirX * foreL;
  const lz = baseLz + dirZ * foreL;
  const rx = baseRx + dirX * foreR;
  const rz = baseRz + dirZ * foreR;

  const nx = Number.isFinite(state.lastSurfaceNormal.x) ? state.lastSurfaceNormal.x : 0;
  const ny = Number.isFinite(state.lastSurfaceNormal.y) && state.lastSurfaceNormal.y > 0.25 ? state.lastSurfaceNormal.y : 1;
  const nz = Number.isFinite(state.lastSurfaceNormal.z) ? state.lastSurfaceNormal.z : 0;
  const baseGroundY = Number.isFinite(state.groundHeight) ? state.groundHeight : state.pos.y;

  state.footContactL.x = lx;
  state.footContactL.y = baseGroundY - (nx * (lx - state.pos.x) + nz * (lz - state.pos.z)) / ny;
  state.footContactL.z = lz;
  state.footContactR.x = rx;
  state.footContactR.y = baseGroundY - (nx * (rx - state.pos.x) + nz * (rz - state.pos.z)) / ny;
  state.footContactR.z = rz;
  state.footLockL = lockL;
  state.footLockR = lockR;
}
