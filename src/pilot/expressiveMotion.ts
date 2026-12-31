/**
 * Pure-TS, zero-GC Uncharted 4 / AC III expressive physicality layer.
 *
 * Coordinate convention (matches `src/pilot/pilot3dModel.ts`):
 * - Character local frame: facing `-Z`, `+Y` up, `+X` right, right-handed `'YXZ'` Euler.
 * - Pitch (`rotation.x`): negative leans forward (toward `-Z`), positive leans back (`+Z`).
 *   For head gaze, positive `rotation.x` tilts chin upward (`+Y`), negative looks downward.
 * - Yaw (`rotation.y`): positive turns left (nose `-Z` toward `-X`), negative turns right (`+X`).
 * - Roll (`rotation.z`): positive banks/tilts left (`+Y` toward `-X`), negative banks right (`+X`).
 *
 * Zero Three.js, zero DOM, zero per-tick allocations.
 */

export interface ExpressiveVec3 {
  x: number;
  y: number;
  z: number;
}

export interface ExpressiveMotionInput {
  /** Signed forward speed along facing axis (`-Z`), in m/s. */
  forwardSpeedMps: number;
  /** Signed lateral strafe speed along `+X` (right positive), in m/s. */
  lateralSpeedMps?: number;
  /** Optional world-space velocity (m/s) for vector-reversal pivot & auto-landing detection. */
  velX?: number;
  velY?: number;
  velZ?: number;
  /** Optional world-space horizontal desired movement direction. */
  wishDirX?: number;
  wishDirZ?: number;
  /** Facing yaw in radians (`0` faces `-Z`, `+` turns left). */
  yawRad: number;
  /** Facing yaw angular rate in rad/s (`+` turning left, `-` turning right). */
  yawRateRadSec: number;
  /** True when feet are supported by ground or parkour deck. */
  grounded: boolean;
  /** Optional override for airborne state (defaults to `!grounded`). */
  airborne?: boolean;
  crouching?: boolean;
  sliding?: boolean;
  wallRunning?: boolean;
  /** Surface gravitational acceleration in m/s² (clamped to `[1, 30]`). */
  surfaceGravityMs2: number;
  /**
   * Optional landing vertical speed (`vy < 0` on downward impact, m/s).
   * Rising-magnitude edge triggers squat once per impulse; or call `triggerLandingImpact()`.
   */
  landingImpulseVy?: number;
  /** Ground slope angle in degrees (`0..85`). Hand-brace activates at `>= 20°`. */
  slopeDeg?: number;
  /** Optional explicit uphill side (`-1` left / `-X`, `+1` right / `+X`). */
  slopeSideSign?: number;
  /** Optional uphill direction vector in character local frame. */
  slopeUpDirLocalX?: number;
  slopeUpDirLocalZ?: number;
  /** Airborne dust density `0..1` (Sahara `0.54`, Vulcan `0.56`). Visor shield triggers `> 0.35`. */
  dustIntensity?: number;
  /** Optional volcanic ash / ember density `0..1` combined via `max(dust, ash)`. */
  ashIntensity?: number;
  /** Ambient air temperature in °C (Borealis `-14°C`). Cold shiver/hunch triggers `< -5°C`. */
  tempC?: number;
  /** Optional ambient wind speed in m/s (boosts visor shield intensity subtly). */
  windSpeedMps?: number;
  /** Optional pilot world position (feet origin) for `headLookTarget` angle calculation. */
  pilotWorldPos?: ExpressiveVec3 | null;
  /** Optional world-space POI / landmark / parkour cue position to gaze-track. */
  headLookTarget?: ExpressiveVec3 | null;
  /** Optional `0..1` blend override for head gaze tracking (default `1`). */
  headLookWeight?: number;
  /** Explicit trigger for 180° plant-and-pivot choreography (e.g. quick-turn tap). */
  quickTurnTriggered?: boolean;
  /** Optional pivot turn direction (`+1` left, `-1` right). */
  pivotDirectionSign?: number;
  /** Optional monotonic clock in seconds (accumulates internally if omitted). */
  simTimeSec?: number;
}

export interface ExpressiveMotionState {
  initialized: boolean;
  clockSec: number;

  prevForwardSpeed: number;
  prevLateralSpeed: number;
  prevVelX: number;
  prevVelY: number;
  prevVelZ: number;
  prevYawRad: number;
  prevGrounded: boolean;
  prevQuickTurnTriggered: boolean;
  prevLandingImpulseMag: number;

  // Filtered horizontal accelerations for start/stop lean impulses
  filteredAccelFwd: number;
  filteredAccelLat: number;

  // Momentum pitch & roll spring-dampers
  momentumPitch: number;
  momentumPitchVel: number;
  momentumRoll: number;
  momentumRollVel: number;

  // Bank-into-turn roll state
  bankRoll: number;

  // 180° plant-and-pivot choreography state
  pivotActive: boolean;
  pivotElapsedSec: number;
  pivotDurationSec: number;
  pivotCooldownSec: number;
  pivotDirSign: number;
  pivotIntensity: number;
  pivotTurnAccumRad: number;
  pivotTurnDecayTimerSec: number;

  // Landing compression squat spring-damper
  landingSquat: number;
  landingSquatVel: number;
  landingPeakScale: number;

  // Steep-slope brace blend
  slopeBraceWeight: number;
  slopeBraceSide: number;

  // Weather idle blends
  visorShieldWeight: number;
  coldHunchWeight: number;

  // Head gaze tracking blends
  headLookWeight: number;
  headLookYaw: number;
  headLookPitch: number;

  // Smoothed combined offsets (used for final C1 guard if needed)
  lastPelvisDropY: number;
}

export interface ExpressiveMotionOutput {
  // Start/stop momentum lean (radians; negative pitch = forward lean)
  momentumPitchRad: number;
  momentumRollRad: number;

  // Bank-into-turn roll lean (radians; positive = bank left toward -X)
  bankRollRad: number;
  bankPelvisShiftXM: number;

  // 180° plant-and-pivot choreography
  pivotActive: boolean;
  pivotPhase: number;
  pivotWeight: number;
  pivotPelvisDropM: number;
  pivotPelvisShiftXM: number;
  pivotTorsoPitchRad: number;
  pivotTorsoAnticipationYawRad: number;
  pivotLagFollowThroughYawRad: number;
  pivotHeadLeadYawRad: number;
  pivotBankRollRad: number;

  // Steep-slope hand-brace reach (`slopeDeg >= 20°`)
  slopeBraceActive: boolean;
  slopeBraceWeight: number;
  slopeBraceSide: number;
  slopeTorsoPitchRad: number;
  slopeBraceHandTargetSpine: ExpressiveVec3;

  // Hard-landing compression squat
  landingSquat: number;
  landingPelvisDropM: number;
  landingTorsoPitchRad: number;
  landingHeadCounterPitchRad: number;
  landingKneeFlexBiasRad: number;
  landingArmFlare: number;

  // Weather-reactive idles
  visorShieldActive: boolean;
  visorShieldWeight: number;
  visorShieldHeadDuckRad: number;
  visorShieldTorsoTurnRad: number;
  visorShieldHandTargetSpine: ExpressiveVec3;

  coldShiverActive: boolean;
  coldHunchWeight: number;
  shoulderElevationOffsetM: number;
  shoulderShiverRad: number;
  coldTorsoHunchPitchRad: number;
  coldArmTuckWeight: number;

  // Helmet gaze-track toward nearest POI / landmark / parkour cue
  headLookActive: boolean;
  headLookWeight: number;
  headLookYawRad: number;
  headLookPitchRad: number;

  // Combined additive pose deltas ready for `pilot3dModel` / `pilotIkRig`
  pelvisOffset: ExpressiveVec3;
  pelvisRotOffset: ExpressiveVec3;
  spineRotOffset: ExpressiveVec3;
  headRotOffset: ExpressiveVec3;
}

// Physical thresholds & constants
export const STANDARD_GRAVITY_MS2 = 9.81;
export const MIN_SAFE_GRAVITY_MS2 = 1.0;
export const MAX_SAFE_GRAVITY_MS2 = 30.0;

export const SLOPE_BRACE_MIN_DEG = 20.0;
export const DUST_VISOR_THRESHOLD = 0.35;
export const COLD_SHIVER_THRESHOLD_C = -5.0;

const MAX_SUBSTEP_DT = 1 / 120;
const MAX_TOTAL_DT = 0.1;
const MAX_SUBSTEPS = 12;

const MAX_MOMENTUM_PITCH_RAD = 0.34;
const MAX_MOMENTUM_ROLL_RAD = 0.18;
const MAX_ACCEL_MPS2 = 42.0;

const MAX_BANK_ROLL_RAD = 0.38;
const BANK_TANH_GAIN = 0.9;

const PIVOT_MIN_SPEED_MPS = 1.8;
const PIVOT_REVERSAL_DOT_THRESHOLD = -0.55;
const PIVOT_YAW_ACCUM_THRESHOLD_RAD = 1.92; // ~110°
const PIVOT_COOLDOWN_SEC = 0.32;
const PIVOT_BASE_DURATION_SEC = 0.42;

const LANDING_MIN_VY_MPS = 1.5;
const MAX_LANDING_DROP_M = 0.34;
const MAX_LANDING_TORSO_PITCH_RAD = 0.42;

const HEAD_LOOK_MAX_YAW_RAD = 0.85;
const HEAD_LOOK_MIN_PITCH_RAD = -0.45;
const HEAD_LOOK_MAX_PITCH_RAD = 0.52;
const HEAD_LOOK_REAR_FADE_START_RAD = 1.48; // ~85°
const HEAD_LOOK_REAR_FADE_END_RAD = 2.09; // ~120°
const HEAD_LOOK_MIN_DIST_M = 0.4;
const HEAD_LOOK_GAIN = 0.78;
const PILOT_EYE_HEIGHT_M = 1.62;

// Spine-space targets matching `src/pilot/pilot3dModel.ts` (shoulders at ±0.232, 0.372, 0; head at 0, 0.478, 0)
const VISOR_SHIELD_HAND_X = -0.372;
const VISOR_SHIELD_HAND_Y = 0.628;
const VISOR_SHIELD_HAND_Z = -0.395;

const SLOPE_BRACE_ABS_X = 0.48;
const SLOPE_BRACE_Y = 0.16;
const SLOPE_BRACE_Z = -0.28;

const TWO_PI = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = rad % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function expBlendAlpha(ratePerSec: number, dt: number): number {
  if (dt <= 0) return 0;
  return 1 - Math.exp(-ratePerSec * dt);
}

function zeroVec3(v: ExpressiveVec3): void {
  v.x = 0;
  v.y = 0;
  v.z = 0;
}

/** Allocates a fresh internal state object (call once during initialization). */
export function createExpressiveMotionState(): ExpressiveMotionState {
  return {
    initialized: false,
    clockSec: 0,
    prevForwardSpeed: 0,
    prevLateralSpeed: 0,
    prevVelX: 0,
    prevVelY: 0,
    prevVelZ: 0,
    prevYawRad: 0,
    prevGrounded: true,
    prevQuickTurnTriggered: false,
    prevLandingImpulseMag: 0,
    filteredAccelFwd: 0,
    filteredAccelLat: 0,
    momentumPitch: 0,
    momentumPitchVel: 0,
    momentumRoll: 0,
    momentumRollVel: 0,
    bankRoll: 0,
    pivotActive: false,
    pivotElapsedSec: 0,
    pivotDurationSec: PIVOT_BASE_DURATION_SEC,
    pivotCooldownSec: 0,
    pivotDirSign: 1,
    pivotIntensity: 0,
    pivotTurnAccumRad: 0,
    pivotTurnDecayTimerSec: 0,
    landingSquat: 0,
    landingSquatVel: 0,
    landingPeakScale: 1,
    slopeBraceWeight: 0,
    slopeBraceSide: 1,
    visorShieldWeight: 0,
    coldHunchWeight: 0,
    headLookWeight: 0,
    headLookYaw: 0,
    headLookPitch: 0,
    lastPelvisDropY: 0,
  };
}

/** Resets all state fields in place with zero allocations. */
export function resetExpressiveMotionState(state: ExpressiveMotionState): void {
  state.initialized = false;
  state.clockSec = 0;
  state.prevForwardSpeed = 0;
  state.prevLateralSpeed = 0;
  state.prevVelX = 0;
  state.prevVelY = 0;
  state.prevVelZ = 0;
  state.prevYawRad = 0;
  state.prevGrounded = true;
  state.prevQuickTurnTriggered = false;
  state.prevLandingImpulseMag = 0;
  state.filteredAccelFwd = 0;
  state.filteredAccelLat = 0;
  state.momentumPitch = 0;
  state.momentumPitchVel = 0;
  state.momentumRoll = 0;
  state.momentumRollVel = 0;
  state.bankRoll = 0;
  state.pivotActive = false;
  state.pivotElapsedSec = 0;
  state.pivotDurationSec = PIVOT_BASE_DURATION_SEC;
  state.pivotCooldownSec = 0;
  state.pivotDirSign = 1;
  state.pivotIntensity = 0;
  state.pivotTurnAccumRad = 0;
  state.pivotTurnDecayTimerSec = 0;
  state.landingSquat = 0;
  state.landingSquatVel = 0;
  state.landingPeakScale = 1;
  state.slopeBraceWeight = 0;
  state.slopeBraceSide = 1;
  state.visorShieldWeight = 0;
  state.coldHunchWeight = 0;
  state.headLookWeight = 0;
  state.headLookYaw = 0;
  state.headLookPitch = 0;
  state.lastPelvisDropY = 0;
}

/** Allocates a reusable output buffer (call once during initialization). */
export function createExpressiveMotionOutput(): ExpressiveMotionOutput {
  return {
    momentumPitchRad: 0,
    momentumRollRad: 0,
    bankRollRad: 0,
    bankPelvisShiftXM: 0,
    pivotActive: false,
    pivotPhase: 0,
    pivotWeight: 0,
    pivotPelvisDropM: 0,
    pivotPelvisShiftXM: 0,
    pivotTorsoPitchRad: 0,
    pivotTorsoAnticipationYawRad: 0,
    pivotLagFollowThroughYawRad: 0,
    pivotHeadLeadYawRad: 0,
    pivotBankRollRad: 0,
    slopeBraceActive: false,
    slopeBraceWeight: 0,
    slopeBraceSide: 1,
    slopeTorsoPitchRad: 0,
    slopeBraceHandTargetSpine: { x: SLOPE_BRACE_ABS_X, y: SLOPE_BRACE_Y, z: SLOPE_BRACE_Z },
    landingSquat: 0,
    landingPelvisDropM: 0,
    landingTorsoPitchRad: 0,
    landingHeadCounterPitchRad: 0,
    landingKneeFlexBiasRad: 0,
    landingArmFlare: 0,
    visorShieldActive: false,
    visorShieldWeight: 0,
    visorShieldHeadDuckRad: 0,
    visorShieldTorsoTurnRad: 0,
    visorShieldHandTargetSpine: {
      x: VISOR_SHIELD_HAND_X,
      y: VISOR_SHIELD_HAND_Y,
      z: VISOR_SHIELD_HAND_Z,
    },
    coldShiverActive: false,
    coldHunchWeight: 0,
    shoulderElevationOffsetM: 0,
    shoulderShiverRad: 0,
    coldTorsoHunchPitchRad: 0,
    coldArmTuckWeight: 0,
    headLookActive: false,
    headLookWeight: 0,
    headLookYawRad: 0,
    headLookPitchRad: 0,
    pelvisOffset: { x: 0, y: 0, z: 0 },
    pelvisRotOffset: { x: 0, y: 0, z: 0 },
    spineRotOffset: { x: 0, y: 0, z: 0 },
    headRotOffset: { x: 0, y: 0, z: 0 },
  };
}

/**
 * Triggers a hard-landing compression squat impulse directly.
 * Safe against positive/negative `landingVy`, NaN, and extreme gravities.
 */
export function triggerLandingImpact(
  state: ExpressiveMotionState,
  landingVy: number,
  surfaceGravityMs2: number
): void {
  const safeVy = Math.abs(finiteOr(landingVy, 0));
  if (safeVy <= LANDING_MIN_VY_MPS) return;

  const g = clamp(finiteOr(surfaceGravityMs2, STANDARD_GRAVITY_MS2), MIN_SAFE_GRAVITY_MS2, MAX_SAFE_GRAVITY_MS2);
  // Heavier gravity increases leg load per impact speed; lighter gravity feels springier.
  const gravScale = clamp(Math.sqrt(g / STANDARD_GRAVITY_MS2), 0.72, 1.25);
  const speedNorm = clamp((safeVy - LANDING_MIN_VY_MPS) / 10.5, 0, 1.35);
  const targetDepth = clamp(speedNorm * gravScale, 0.04, 1.0);

  state.landingPeakScale = gravScale;
  // Inject downward spring velocity rather than snapping position instantaneously.
  const neededVel = targetDepth * 13.5;
  if (neededVel > state.landingSquatVel) {
    state.landingSquatVel = neededVel;
  }
}

/**
 * Triggers a 180° plant-and-pivot turn choreography sequence directly.
 * Zero snap: envelopes begin at `0` with zero slope at `phase = 0`.
 */
export function triggerPivotChoreography(
  state: ExpressiveMotionState,
  entrySpeedMps: number,
  directionSign = 1
): void {
  const speed = Math.abs(finiteOr(entrySpeedMps, 0));
  const dir = directionSign < 0 ? -1 : 1;
  state.pivotActive = true;
  state.pivotElapsedSec = 0;
  state.pivotDurationSec = clamp(PIVOT_BASE_DURATION_SEC + speed * 0.008, 0.38, 0.48);
  state.pivotCooldownSec = state.pivotDurationSec + PIVOT_COOLDOWN_SEC;
  state.pivotDirSign = dir;
  state.pivotIntensity = clamp(speed / 6.0, 0.45, 1.25);
  state.pivotTurnAccumRad = 0;
  state.pivotTurnDecayTimerSec = 0;
}

/**
 * Steps the expressive physicality state and populates `out` with zero allocations.
 */
export function stepExpressiveMotion(
  state: ExpressiveMotionState,
  input: ExpressiveMotionInput,
  out: ExpressiveMotionOutput,
  dt: number
): ExpressiveMotionOutput {
  const safeForward = clamp(finiteOr(input.forwardSpeedMps, 0), -60, 60);
  const safeLateral = clamp(finiteOr(input.lateralSpeedMps, 0), -60, 60);
  const safeYaw = wrapAngleRad(finiteOr(input.yawRad, 0));
  const safeYawRate = clamp(finiteOr(input.yawRateRadSec, 0), -20, 20);
  const safeG = clamp(
    finiteOr(input.surfaceGravityMs2, STANDARD_GRAVITY_MS2),
    MIN_SAFE_GRAVITY_MS2,
    MAX_SAFE_GRAVITY_MS2
  );
  const grounded = Boolean(input.grounded);
  const airborne = input.airborne !== undefined ? Boolean(input.airborne) : !grounded;
  const sliding = Boolean(input.sliding);
  const wallRunning = Boolean(input.wallRunning);
  const crouching = Boolean(input.crouching);

  const sinY = Math.sin(safeYaw);
  const cosY = Math.cos(safeYaw);
  // Default world velocity from forward/lateral speeds when explicit world vel isn't passed.
  const worldVelX =
    input.velX !== undefined
      ? clamp(finiteOr(input.velX, 0), -80, 80)
      : -sinY * safeForward + cosY * safeLateral;
  const worldVelY = input.velY !== undefined ? clamp(finiteOr(input.velY, 0), -120, 120) : 0;
  const worldVelZ =
    input.velZ !== undefined
      ? clamp(finiteOr(input.velZ, 0), -80, 80)
      : -cosY * safeForward - sinY * safeLateral;
  const horizSpeed = Math.hypot(worldVelX, worldVelZ);

  const safeDtRaw = Number.isFinite(dt) ? dt : 0;
  if (!state.initialized) {
    state.initialized = true;
    state.prevForwardSpeed = safeForward;
    state.prevLateralSpeed = safeLateral;
    state.prevVelX = worldVelX;
    state.prevVelY = worldVelY;
    state.prevVelZ = worldVelZ;
    state.prevYawRad = safeYaw;
    state.prevGrounded = grounded;
    state.prevQuickTurnTriggered = Boolean(input.quickTurnTriggered);
    state.prevLandingImpulseMag = Math.abs(finiteOr(input.landingImpulseVy, 0));
    if (input.simTimeSec !== undefined && Number.isFinite(input.simTimeSec)) {
      state.clockSec = input.simTimeSec;
    }
    writeOutputFromState(state, input, safeG, safeDtRaw, out);
    return out;
  }

  if (safeDtRaw <= 1e-6) {
    if (input.simTimeSec !== undefined && Number.isFinite(input.simTimeSec)) {
      state.clockSec = input.simTimeSec;
    }
    writeOutputFromState(state, input, safeG, 0, out);
    return out;
  }

  const totalDt = clamp(safeDtRaw, 0, MAX_TOTAL_DT);
  const clockOverride = input.simTimeSec !== undefined && Number.isFinite(input.simTimeSec);

  // Instantaneous linear accelerations computed once across the full frame delta.
  const rawAccelFwd = clamp((safeForward - state.prevForwardSpeed) / totalDt, -MAX_ACCEL_MPS2, MAX_ACCEL_MPS2);
  const rawAccelLat = clamp((safeLateral - state.prevLateralSpeed) / totalDt, -MAX_ACCEL_MPS2, MAX_ACCEL_MPS2);
  const yawDelta = wrapAngleRad(safeYaw - state.prevYawRad);

  // Edge detection for landing compression impulse.
  const explicitLandVy = finiteOr(input.landingImpulseVy, 0);
  const explicitLandMag = explicitLandVy < 0 ? -explicitLandVy : Math.abs(explicitLandVy);
  if (explicitLandMag > LANDING_MIN_VY_MPS && explicitLandMag > state.prevLandingImpulseMag + 0.5) {
    triggerLandingImpact(state, explicitLandMag, safeG);
  } else if (!state.prevGrounded && grounded && state.prevVelY < -LANDING_MIN_VY_MPS) {
    triggerLandingImpact(state, state.prevVelY, safeG);
  }
  state.prevLandingImpulseMag = explicitLandMag;

  // Detect 180° plant-and-pivot trigger (explicit button, wish reversal, signed flip, or rapid yaw sweep).
  const quickTurnPressed = Boolean(input.quickTurnTriggered) && !state.prevQuickTurnTriggered;
  state.prevQuickTurnTriggered = Boolean(input.quickTurnTriggered);

  if (Math.abs(yawDelta) > 0.005) {
    state.pivotTurnAccumRad += yawDelta;
    state.pivotTurnDecayTimerSec = 0.25;
  } else {
    state.pivotTurnDecayTimerSec = Math.max(0, state.pivotTurnDecayTimerSec - totalDt);
    if (state.pivotTurnDecayTimerSec <= 0) {
      state.pivotTurnAccumRad = 0;
    }
  }

  if (state.pivotCooldownSec <= 0 && !wallRunning && !sliding) {
    let shouldPivot = false;
    let pivotSpeed = Math.max(horizSpeed, Math.abs(state.prevForwardSpeed));
    let pivotDir = input.pivotDirectionSign !== undefined
      ? (input.pivotDirectionSign < 0 ? -1 : 1)
      : (safeYawRate !== 0 ? (safeYawRate > 0 ? 1 : -1) : -state.pivotDirSign);

    if (quickTurnPressed) {
      shouldPivot = true;
      pivotSpeed = Math.max(pivotSpeed, 3.2);
    } else if (grounded && input.wishDirX !== undefined && input.wishDirZ !== undefined) {
      const wx = finiteOr(input.wishDirX, 0);
      const wz = finiteOr(input.wishDirZ, 0);
      const wLen = Math.hypot(wx, wz);
      const prevSpeedH = Math.hypot(state.prevVelX, state.prevVelZ);
      const speedForDot = horizSpeed >= PIVOT_MIN_SPEED_MPS ? horizSpeed : prevSpeedH;
      const vx = horizSpeed >= PIVOT_MIN_SPEED_MPS ? worldVelX : state.prevVelX;
      const vz = horizSpeed >= PIVOT_MIN_SPEED_MPS ? worldVelZ : state.prevVelZ;
      if (wLen > 0.25 && speedForDot >= PIVOT_MIN_SPEED_MPS) {
        const dot = (vx * wx + vz * wz) / (speedForDot * wLen);
        if (dot <= PIVOT_REVERSAL_DOT_THRESHOLD) {
          shouldPivot = true;
          pivotSpeed = speedForDot;
          // Choose turn direction matching cross product so body pivots naturally into wish vector.
          const cross = vx * wz - vz * wx;
          if (Math.abs(cross) > 0.05) pivotDir = cross < 0 ? 1 : -1;
        }
      }
    }

    if (!shouldPivot && grounded && state.prevForwardSpeed >= 1.5 && safeForward <= -0.5) {
      shouldPivot = true;
      pivotSpeed = state.prevForwardSpeed;
    }

    if (!shouldPivot && grounded && horizSpeed >= 2.0 && Math.abs(state.pivotTurnAccumRad) >= PIVOT_YAW_ACCUM_THRESHOLD_RAD) {
      shouldPivot = true;
      pivotDir = state.pivotTurnAccumRad >= 0 ? 1 : -1;
    }

    if (shouldPivot) {
      triggerPivotChoreography(state, pivotSpeed, pivotDir);
    }
  }

  // Target values held constant across sub-steps for smooth integration.
  const gravFactor = clamp(Math.sqrt(safeG / STANDARD_GRAVITY_MS2), 0.78, 1.2);
  const bankGainMult = wallRunning ? 0.25 : sliding ? 0.55 : airborne ? 0.45 : 1.0;
  const centripetalRatio = (horizSpeed * safeYawRate) / safeG;
  // Positive yawRate (turning left) -> positive bankRoll (head tilts left toward -X).
  const targetBankRoll = MAX_BANK_ROLL_RAD * bankGainMult * Math.tanh(BANK_TANH_GAIN * centripetalRatio);

  // Steep-slope hand-brace target (`slopeDeg >= 20°`, strictly 0 below threshold).
  const slopeDeg = clamp(finiteOr(input.slopeDeg, 0), 0, 85);
  let targetSlopeWeight = 0;
  if (grounded && !sliding && !wallRunning && slopeDeg >= SLOPE_BRACE_MIN_DEG) {
    targetSlopeWeight = clamp((slopeDeg - SLOPE_BRACE_MIN_DEG) / 20.0, 0.08, 1.0);
  }
  const slopeLocalX = finiteOr(input.slopeUpDirLocalX, 0);
  let targetSlopeSide = state.slopeBraceSide;
  if (input.slopeSideSign !== undefined && Number.isFinite(input.slopeSideSign) && input.slopeSideSign !== 0) {
    targetSlopeSide = input.slopeSideSign < 0 ? -1 : 1;
  } else if (slopeLocalX < -0.25) {
    targetSlopeSide = -1;
  } else if (slopeLocalX > 0.25) {
    targetSlopeSide = 1;
  } else if (targetSlopeWeight > 0) {
    targetSlopeSide = 1;
  }
  state.slopeBraceSide = targetSlopeSide;

  // Weather-reactive idle attenuation (full up to brisk walk, soft during sprint, off on wall/slide).
  const idleAtten = wallRunning || sliding ? 0 : 1 - 0.8 * smoothstep(4.5, 9.5, horizSpeed);

  // Visor shield arm raise in Sahara dust (`0.54`) / Vulcan ash (`0.56` dust, `0.88` ember).
  const dust = clamp(finiteOr(input.dustIntensity, 0), 0, 1);
  const ash = clamp(finiteOr(input.ashIntensity, 0), 0, 1);
  const hazard = dust > ash ? dust : ash;
  const windMps = clamp(finiteOr(input.windSpeedMps, 0), 0, 50);
  let targetVisorWeight = 0;
  if (hazard > DUST_VISOR_THRESHOLD && !wallRunning && !sliding) {
    const hazardNorm = clamp((hazard - DUST_VISOR_THRESHOLD) / 0.45, 0.15, 1.0);
    const windBoost = 0.75 + 0.25 * clamp(windMps / 15.0, 0, 1);
    targetVisorWeight = clamp(hazardNorm * windBoost * idleAtten, 0, 1);
  }

  // Sub-zero shoulder shiver / hunch in Borealis (`tempC < -5°C`).
  const tempC = finiteOr(input.tempC, 18);
  let targetColdWeight = 0;
  if (tempC < COLD_SHIVER_THRESHOLD_C && !wallRunning && !sliding) {
    const coldNorm = clamp((COLD_SHIVER_THRESHOLD_C - tempC) / 18.0, 0.15, 1.0);
    targetColdWeight = clamp(coldNorm * idleAtten, 0, 1);
  }

  // Helmet gaze-track target angles computed in character local space.
  let targetLookWeight = 0;
  let targetLookYaw = 0;
  let targetLookPitch = 0;
  const lookTarget = input.headLookTarget;
  const callerLookWeight = clamp(finiteOr(input.headLookWeight, 1.0), 0, 1);
  if (lookTarget && callerLookWeight > 0.001) {
    const px = input.pilotWorldPos ? finiteOr(input.pilotWorldPos.x, 0) : 0;
    const py = input.pilotWorldPos ? finiteOr(input.pilotWorldPos.y, 0) : 0;
    const pz = input.pilotWorldPos ? finiteOr(input.pilotWorldPos.z, 0) : 0;
    const tx = finiteOr(lookTarget.x, px);
    const ty = finiteOr(lookTarget.y, py + PILOT_EYE_HEIGHT_M);
    const tz = finiteOr(lookTarget.z, pz);
    const dx = tx - px;
    const dy = ty - (py + (crouching ? 1.15 : PILOT_EYE_HEIGHT_M));
    const dz = tz - pz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > HEAD_LOOK_MIN_DIST_M) {
      // Laminar-79 basis: yaw = 0 faces -Z, right = +X.
      const fwdX = -sinY;
      const fwdZ = -cosY;
      const rightX = cosY;
      const rightZ = -sinY;
      const localFwd = dx * fwdX + dz * fwdZ;
      const localRight = dx * rightX + dz * rightZ;
      const horizDist = Math.hypot(localRight, localFwd);

      const relYaw = Math.atan2(-localRight, localFwd);
      const absYaw = Math.abs(relYaw);
      const rearFade = 1 - smoothstep(HEAD_LOOK_REAR_FADE_START_RAD, HEAD_LOOK_REAR_FADE_END_RAD, absYaw);
      if (rearFade > 0.001) {
        const relPitch = Math.atan2(dy, Math.max(horizDist, 1e-4));
        targetLookWeight = callerLookWeight * rearFade;
        targetLookYaw = clamp(relYaw * HEAD_LOOK_GAIN, -HEAD_LOOK_MAX_YAW_RAD, HEAD_LOOK_MAX_YAW_RAD);
        targetLookPitch = clamp(
          relPitch * HEAD_LOOK_GAIN,
          HEAD_LOOK_MIN_PITCH_RAD,
          HEAD_LOOK_MAX_PITCH_RAD
        );
      }
    }
  }

  // Sub-stepped integration keeps second-order springs unconditionally stable across variable dt.
  const steps = clamp(Math.ceil(totalDt / MAX_SUBSTEP_DT), 1, MAX_SUBSTEPS);
  const h = totalDt / steps;
  const accelFilterAlpha = expBlendAlpha(18.0, h);
  const bankAlpha = expBlendAlpha(11.5, h);
  const braceAlpha = expBlendAlpha(7.5, h);
  const visorAlpha = expBlendAlpha(4.2, h);
  const coldAlpha = expBlendAlpha(2.8, h);
  const lookAlpha = expBlendAlpha(6.2, h);

  // Landing recovery softens slightly under higher gravity.
  const squatStiffness = 78.0 / state.landingPeakScale;
  const squatDamping = 14.5;

  // Momentum lean spring (critically damped feel: ωn = 11 rad/s, ζ ≈ 0.91).
  const momStiffness = 122.0;
  const momDamping = 20.0;

  for (let i = 0; i < steps; i++) {
    state.filteredAccelFwd += (rawAccelFwd - state.filteredAccelFwd) * accelFilterAlpha;
    state.filteredAccelLat += (rawAccelLat - state.filteredAccelLat) * accelFilterAlpha;

    // Positive accelFwd (speeding up forward) -> negative pitch (forward lean toward -Z).
    // Negative accelFwd (hard stop / braking) -> positive pitch (backward counter-lean toward +Z).
    const pitchTarget = airborne
      ? 0
      : clamp(-state.filteredAccelFwd * 0.018 * gravFactor, -MAX_MOMENTUM_PITCH_RAD, MAX_MOMENTUM_PITCH_RAD);
    const pitchAcc = momStiffness * (pitchTarget - state.momentumPitch) - momDamping * state.momentumPitchVel;
    state.momentumPitchVel += pitchAcc * h;
    state.momentumPitch = clamp(
      state.momentumPitch + state.momentumPitchVel * h,
      -MAX_MOMENTUM_PITCH_RAD,
      MAX_MOMENTUM_PITCH_RAD
    );

    // Positive accelLat (accelerating right) -> negative roll (tilts top right toward +X).
    const rollTarget = airborne
      ? 0
      : clamp(-state.filteredAccelLat * 0.011 * gravFactor, -MAX_MOMENTUM_ROLL_RAD, MAX_MOMENTUM_ROLL_RAD);
    const rollAcc = momStiffness * (rollTarget - state.momentumRoll) - momDamping * state.momentumRollVel;
    state.momentumRollVel += rollAcc * h;
    state.momentumRoll = clamp(
      state.momentumRoll + state.momentumRollVel * h,
      -MAX_MOMENTUM_ROLL_RAD,
      MAX_MOMENTUM_ROLL_RAD
    );

    // Bank-into-turn smoothing.
    state.bankRoll += (targetBankRoll - state.bankRoll) * bankAlpha;

    // 180° plant-and-pivot timeline advance.
    if (state.pivotCooldownSec > 0) {
      state.pivotCooldownSec = Math.max(0, state.pivotCooldownSec - h);
    }
    if (state.pivotActive) {
      state.pivotElapsedSec += h;
      if (state.pivotElapsedSec >= state.pivotDurationSec) {
        state.pivotActive = false;
        state.pivotElapsedSec = 0;
        state.pivotIntensity = 0;
      }
    }

    // Hard-landing compression squat spring-damper (strictly non-negative, zero teleport snap).
    const squatAcc = -squatStiffness * state.landingSquat - squatDamping * state.landingSquatVel;
    state.landingSquatVel += squatAcc * h;
    state.landingSquat += state.landingSquatVel * h;
    if (state.landingSquat < 0) {
      state.landingSquat = 0;
      if (state.landingSquatVel < 0) state.landingSquatVel = 0;
    } else if (state.landingSquat > 1) {
      state.landingSquat = 1;
      if (state.landingSquatVel > 0) state.landingSquatVel = 0;
    }
    if (state.landingSquat < 0.0005 && Math.abs(state.landingSquatVel) < 0.002) {
      state.landingSquat = 0;
      state.landingSquatVel = 0;
    }

    // Smooth slope brace & weather idle blends.
    state.slopeBraceWeight += (targetSlopeWeight - state.slopeBraceWeight) * braceAlpha;
    state.visorShieldWeight += (targetVisorWeight - state.visorShieldWeight) * visorAlpha;
    state.coldHunchWeight += (targetColdWeight - state.coldHunchWeight) * coldAlpha;

    // Smooth head gaze tracking.
    state.headLookWeight += (targetLookWeight - state.headLookWeight) * lookAlpha;
    state.headLookYaw += (targetLookYaw - state.headLookYaw) * lookAlpha;
    state.headLookPitch += (targetLookPitch - state.headLookPitch) * lookAlpha;

    if (!clockOverride) {
      state.clockSec += h;
    }
  }

  if (clockOverride) {
    state.clockSec = input.simTimeSec!;
  }

  state.prevForwardSpeed = safeForward;
  state.prevLateralSpeed = safeLateral;
  state.prevVelX = worldVelX;
  state.prevVelY = worldVelY;
  state.prevVelZ = worldVelZ;
  state.prevYawRad = safeYaw;
  state.prevGrounded = grounded;

  writeOutputFromState(state, input, safeG, totalDt, out);
  return out;
}

function writeOutputFromState(
  state: ExpressiveMotionState,
  input: ExpressiveMotionInput,
  _safeG: number,
  _dt: number,
  out: ExpressiveMotionOutput
): void {
  // Momentum lean
  out.momentumPitchRad = state.momentumPitch;
  out.momentumRollRad = state.momentumRoll;

  // Bank-into-turn lean (shift pelvis toward inside of turn: left bank +Z -> -X shift)
  out.bankRollRad = state.bankRoll;
  out.bankPelvisShiftXM = -state.bankRoll * 0.14;

  // 180° plant-and-pivot 3-phase choreography (C1 zero-boundary envelopes)
  if (state.pivotActive && state.pivotDurationSec > 0) {
    const p = clamp(state.pivotElapsedSec / state.pivotDurationSec, 0, 1);
    const k = state.pivotIntensity;
    const dir = state.pivotDirSign;

    // Smooth bell weight: 0 at start & end with zero slope.
    const bell = Math.sin(Math.PI * p);
    const bell2 = bell * bell;

    // Weight-shift drop peaks during plant phase (~p = 0.28).
    const dropEnv = smoothstep(0.0, 0.26, p) * (1 - smoothstep(0.32, 0.96, p));
    const pelvisDrop = -0.115 * k * dropEnv;
    const pelvisShiftX = dir * 0.095 * k * dropEnv;

    // Torso braking pitch (positive = back) into forward drive pitch (negative = forward).
    const brakeEnv = Math.sin(Math.PI * clamp(p / 0.52, 0, 1));
    const driveEnv = p > 0.36 ? Math.sin(Math.PI * clamp((p - 0.36) / 0.64, 0, 1)) : 0;
    const torsoPitch = (0.19 * brakeEnv * brakeEnv - 0.16 * driveEnv * driveEnv) * k;

    // Anticipation twist (opposite target turn direction during plant) -> lag follow-through (overshoot).
    const anticEnv = Math.sin(Math.PI * clamp(p / 0.42, 0, 1));
    const followEnv = p > 0.40 ? Math.sin(Math.PI * clamp((p - 0.40) / 0.60, 0, 1)) : 0;
    const torsoAnticipationYaw = -dir * 0.36 * k * anticEnv * anticEnv;
    const lagFollowThroughYaw = dir * 0.22 * k * followEnv * followEnv;

    // Head leads the turn ahead of the shoulders for crisp readability.
    const headLeadEnv = Math.sin(Math.PI * clamp(p / 0.78, 0, 1));
    const headLeadYaw = dir * 0.32 * k * headLeadEnv * headLeadEnv;

    const pivotBank = dir * 0.14 * k * bell2;

    out.pivotActive = true;
    out.pivotPhase = p;
    out.pivotWeight = bell2;
    out.pivotPelvisDropM = pelvisDrop;
    out.pivotPelvisShiftXM = pelvisShiftX;
    out.pivotTorsoPitchRad = torsoPitch;
    out.pivotTorsoAnticipationYawRad = torsoAnticipationYaw;
    out.pivotLagFollowThroughYawRad = lagFollowThroughYaw;
    out.pivotHeadLeadYawRad = headLeadYaw;
    out.pivotBankRollRad = pivotBank;
  } else {
    out.pivotActive = false;
    out.pivotPhase = 0;
    out.pivotWeight = 0;
    out.pivotPelvisDropM = 0;
    out.pivotPelvisShiftXM = 0;
    out.pivotTorsoPitchRad = 0;
    out.pivotTorsoAnticipationYawRad = 0;
    out.pivotLagFollowThroughYawRad = 0;
    out.pivotHeadLeadYawRad = 0;
    out.pivotBankRollRad = 0;
  }

  // Steep-slope hand-brace reach (`slopeDeg >= 20°`)
  const braceW = clamp(state.slopeBraceWeight, 0, 1);
  const braceSide = state.slopeBraceSide < 0 ? -1 : 1;
  out.slopeBraceWeight = braceW;
  out.slopeBraceSide = braceSide;
  out.slopeBraceActive = braceW > 0.005 || finiteOr(input.slopeDeg, 0) >= SLOPE_BRACE_MIN_DEG;
  out.slopeTorsoPitchRad = -0.16 * braceW;
  out.slopeBraceHandTargetSpine.x = braceSide * SLOPE_BRACE_ABS_X;
  out.slopeBraceHandTargetSpine.y = SLOPE_BRACE_Y;
  out.slopeBraceHandTargetSpine.z = SLOPE_BRACE_Z;

  // Hard-landing compression squat
  const sq = clamp(state.landingSquat, 0, 1);
  out.landingSquat = sq;
  out.landingPelvisDropM = -MAX_LANDING_DROP_M * sq;
  out.landingTorsoPitchRad = -MAX_LANDING_TORSO_PITCH_RAD * sq;
  out.landingHeadCounterPitchRad = 0.22 * sq;
  out.landingKneeFlexBiasRad = 1.05 * sq;
  out.landingArmFlare = clamp(sq * 1.15, 0, 1);

  // Weather idle: visor shield arm raise (Sahara dust / Vulcan ash)
  const visorW = clamp(state.visorShieldWeight, 0, 1);
  out.visorShieldWeight = visorW;
  out.visorShieldActive = visorW > 0.01;
  out.visorShieldHeadDuckRad = -0.16 * visorW;
  out.visorShieldTorsoTurnRad = -0.22 * visorW;
  out.visorShieldHandTargetSpine.x = VISOR_SHIELD_HAND_X;
  out.visorShieldHandTargetSpine.y = VISOR_SHIELD_HAND_Y;
  out.visorShieldHandTargetSpine.z = VISOR_SHIELD_HAND_Z;

  // Weather idle: sub-zero shoulder shiver & hunch (Borealis `tempC < -5°C`)
  const coldW = clamp(state.coldHunchWeight, 0, 1);
  const t = state.clockSec;
  const shiverWave =
    Math.sin(t * TWO_PI * 8.3) * 0.55 +
    Math.sin(t * TWO_PI * 11.7 + 1.3) * 0.30 +
    Math.sin(t * TWO_PI * 5.9 + 2.7) * 0.15;
  const shiverBurst = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(t * 1.4), 2);
  const shiverSig = shiverWave * shiverBurst * coldW;

  out.coldHunchWeight = coldW;
  out.coldShiverActive = coldW > 0.01;
  out.shoulderElevationOffsetM = 0.028 * coldW + 0.004 * shiverSig;
  out.shoulderShiverRad = 0.018 * shiverSig;
  out.coldTorsoHunchPitchRad = -0.08 * coldW;
  out.coldArmTuckWeight = coldW;

  // Helmet gaze-track toward nearest POI / landmark / parkour cue
  const lookW = clamp(state.headLookWeight, 0, 1);
  out.headLookWeight = lookW;
  out.headLookActive = lookW > 0.01;
  out.headLookYawRad = state.headLookYaw * lookW;
  out.headLookPitchRad = state.headLookPitch * lookW;

  // Combined additive offsets
  zeroVec3(out.pelvisOffset);
  zeroVec3(out.pelvisRotOffset);
  zeroVec3(out.spineRotOffset);
  zeroVec3(out.headRotOffset);

  const pelvisDropY = clamp(out.pivotPelvisDropM + out.landingPelvisDropM, -0.40, 0);
  state.lastPelvisDropY = pelvisDropY;
  out.pelvisOffset.x = out.bankPelvisShiftXM + out.pivotPelvisShiftXM;
  out.pelvisOffset.y = pelvisDropY;
  out.pelvisOffset.z = 0;

  out.pelvisRotOffset.x = out.landingTorsoPitchRad * 0.25 + out.momentumPitchRad * 0.25;
  out.pelvisRotOffset.y = out.pivotTorsoAnticipationYawRad * 0.2;
  out.pelvisRotOffset.z = (out.bankRollRad + out.pivotBankRollRad + out.momentumRollRad) * 0.5;

  out.spineRotOffset.x =
    out.momentumPitchRad +
    out.pivotTorsoPitchRad +
    out.slopeTorsoPitchRad +
    out.landingTorsoPitchRad +
    out.coldTorsoHunchPitchRad +
    out.visorShieldHeadDuckRad * 0.25;
  out.spineRotOffset.y =
    out.pivotTorsoAnticipationYawRad +
    out.pivotLagFollowThroughYawRad +
    out.visorShieldTorsoTurnRad +
    out.shoulderShiverRad * 0.35;
  out.spineRotOffset.z =
    (out.bankRollRad + out.pivotBankRollRad + out.momentumRollRad) * 0.5 + out.shoulderShiverRad;

  out.headRotOffset.x =
    out.headLookPitchRad + out.landingHeadCounterPitchRad + out.visorShieldHeadDuckRad * 0.75;
  out.headRotOffset.y = out.headLookYawRad + out.pivotHeadLeadYawRad;
  out.headRotOffset.z = out.shoulderShiverRad * 0.25;
}
