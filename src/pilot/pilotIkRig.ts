/**
 * Pure-TS, zero-GC analytic 2-bone IK, hip-driven FK swing, strict anatomical
 * joint ROM limits, stance/grab contact pinning, slope pelvis/ankle fitting,
 * and forefoot 3-rocker toe-roll math for the Laminar 79 pilot rig.
 *
 * Coordinate convention (matches src/pilot/pilot3dModel.ts exactly):
 * - Right-handed: +X right, +Y up, -Z forward
 * - Standing pilot ~1.78 m tall with boot soles at y = 0
 * - Zero Three.js and zero DOM dependencies
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPS = 1e-8;
const UNIT_EPS_SQ = 1e-12;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface JointAngles3 {
  /** Sagittal pitch around +X (radians) */
  pitch: number;
  /** Axial yaw around +Y (radians) */
  yaw: number;
  /** Coronal roll / lateral deviation around +Z (radians) */
  roll: number;
}

export interface HipAngles {
  /** Positive = forward flexion (-Z), negative = rearward extension (+Z) */
  flexionRad: number;
  /** Positive = lateral abduction (away from midline), negative = adduction */
  abductionRad: number;
  /** Positive = external rotation, negative = internal rotation */
  axialRotRad: number;
}

export interface AnkleAngles {
  /** Positive = dorsiflexion (toes up), negative = plantarflexion (toes down) */
  pitchRad: number;
  /** Positive = right-side tilt up (atan2(-n.x, n.y)) */
  rollRad: number;
  /** Toe-out/toe-in yaw around +Y */
  yawRad: number;
}

export interface WristAngles {
  /** Positive = palmar flexion, negative = dorsal extension */
  flexionRad: number;
  /** Radial/ulnar deviation strictly clamped to ±30° */
  deviationRad: number;
  /** Forearm pronation/supination twist */
  twistRad: number;
}

export interface ClavicleShoulderResult {
  /** Sternoclavicular elevation in radians (positive = shrug up) */
  elevationRad: number;
  /** Sternoclavicular protraction in radians (positive = forward toward -Z) */
  protractionRad: number;
  /** Solved acromioclavicular shoulder socket position in spine space */
  shoulderPos: Vec3;
  /** Actual clavicle segment length (equals clavicleLen) */
  clavicleLenActual: number;
  /** True if elevation or protraction hit anatomical limits */
  clamped: boolean;
}

export interface SpineSplitResult {
  lumbar: JointAngles3;
  thoracic: JointAngles3;
  /** Achieved combined spine rotation after anatomical clamping */
  totalAchieved: JointAngles3;
  /** Thoracic yaw minus pelvis yaw (useful for counter-rotation inspection) */
  thoracicCounterYawRad: number;
  /** True if either lumbar or thoracic hit ROM limits */
  clamped: boolean;
}

export interface LimitedTwoBoneIKLimits {
  /** Minimum flexion angle at mid joint (0 for knee & elbow = zero hyperextension) */
  readonly minFlexionRad: number;
  /** Maximum flexion angle at mid joint (145° knee, 142° elbow) */
  readonly maxFlexionRad: number;
  /** Optional soft extension margin in meters (default 0 for exact bone reach) */
  readonly softExtensionMarginM?: number;
}

export interface IKClampFlags {
  maxReach: boolean;
  minReach: boolean;
  maxFlexion: boolean;
  minFlexion: boolean;
  poleStabilized: boolean;
}

export interface LimitedTwoBoneIKResult {
  rootPos: Vec3;
  midPos: Vec3;
  endPos: Vec3;
  /** Stabilized unit normal of the bend plane (root->end × bendDir) */
  bendNormal: Vec3;
  /** Stabilized unit vector from chord toward mid joint (knee forward / elbow back) */
  bendDir: Vec3;
  /** Unit vector root -> mid */
  upperDir: Vec3;
  /** Unit vector mid -> end */
  lowerDir: Vec3;
  /** Flexion angle at mid joint (0 = straight, π = folded back), guaranteed in limits */
  midFlexionRad: number;
  /** Angle between upper segment and straight-down rest axis (-Y) */
  upperAngleRad: number;
  /** Distance between requested targetPos and achieved endPos (meters) */
  targetErrorM: number;
  /** Exact distance |midPos - rootPos| */
  upperLenActual: number;
  /** Exact distance |endPos - midPos| */
  lowerLenActual: number;
  /** True if any reach or ROM clamp triggered */
  clamped: boolean;
  clampReason: IKClampFlags;
}

export interface HipDrivenLegFKResult {
  hipPos: Vec3;
  kneePos: Vec3;
  anklePos: Vec3;
  thighDir: Vec3;
  shinDir: Vec3;
  kneeBendNormal: Vec3;
  hipAngles: HipAngles;
  kneeFlexionRad: number;
  anklePitchRad: number;
  thighLenActual: number;
  shinLenActual: number;
  clamped: boolean;
}

export interface ArmSwingFKResult {
  shoulderPos: Vec3;
  elbowPos: Vec3;
  wristPos: Vec3;
  upperDir: Vec3;
  foreDir: Vec3;
  elbowBendNormal: Vec3;
  flexionRad: number;
  abductionRad: number;
  axialRotRad: number;
  elbowFlexionRad: number;
  wristAngles: WristAngles;
  upperLenActual: number;
  foreLenActual: number;
  clamped: boolean;
}

export interface ContactPinState {
  /** Current solved effector position in world space */
  worldPos: Vec3;
  /** World-space position locked at contact onset */
  anchorWorldPos: Vec3;
  /** 1.0 during active stance/grab, smoothly eased toward 0.0 during swing */
  contactLock: number;
  /** True while hard-locked to stance/grab contact */
  isPinned: boolean;
  /** Blending alpha applied on last step (strictly 1.0 on stance/grab frames) */
  lastAlpha: number;
  /** Maximum drift recorded while continuously pinned to a static anchor (m) */
  maxLockedDriftM: number;
  initialized: boolean;
}

export interface SlopePelvisAnkleResult {
  /** min(footL.y, footR.y): pelvis reference drops to the lower foot on slopes */
  pelvisBaseY: number;
  /** Final pelvis center Y (= min(footL.y, footR.y) + nominalPelvisHeight) */
  pelvisY: number;
  /** Signed vertical drop relative to mean foot height (<= 0) */
  pelvisDropFromMeanY: number;
  /** Total height separation between uphill and downhill feet (>= 0) */
  footHeightDeltaY: number;
  /** Subtle pelvic tilt pitch (rad) matching slope */
  pelvisTiltPitchRad: number;
  /** Subtle pelvic tilt roll (rad) matching cross-slope */
  pelvisTiltRollRad: number;
  /** Ankle center target aligned along left clamped normal */
  ankleTargetL: Vec3;
  /** Ankle center target aligned along right clamped normal */
  ankleTargetR: Vec3;
  /** Clamped anatomical ankle orientation for left foot */
  ankleAnglesL: AnkleAngles;
  /** Clamped anatomical ankle orientation for right foot */
  ankleAnglesR: AnkleAngles;
  /** Raw surface slope angles (degrees) */
  rawSlopeDegL: number;
  rawSlopeDegR: number;
  /** Surface slope angles clamped to maxSlopeDeg (degrees) */
  clampedSlopeDegL: number;
  clampedSlopeDegR: number;
  /** True if either foot normal exceeded maxSlopeDeg */
  slopeClamped: boolean;
}

export interface ForefootToeRollResult {
  /** Normalized stance fraction clamped to [0, 1] */
  stanceU: number;
  /** Heel rocker contribution [0, 1] */
  heelWeight: number;
  /** Midstance foot-flat contribution [0, 1] */
  flatWeight: number;
  /** Forefoot / toe-off rocker contribution [0, 1] */
  toeOffWeight: number;
  /** Boot pitch around +X: positive = heel-strike toes up, negative = toe-off nose down */
  footPitchRad: number;
  /** MTP toe dorsiflexion angle in radians (positive = toes bend up, strictly in [0, 60°]) */
  toeExtensionRad: number;
  /** Ground contact pivot offset along local Z (+heel, 0 mid, -ball) */
  pivotOffsetZ: number;
  /** Exact rigid-body ankle lift above neutral ankleHeight so sole never clips ground (>= 0) */
  ankleLiftY: number;
  /** Exact local Z shift of ankle relative to grounded sole contact center */
  ankleShiftZ: number;
  /** Solved ankle position in world space accounting for lift & shift */
  ankleWorldPos: Vec3;
}

/** Exact anatomical segment lengths matching src/pilot/pilot3dModel.ts (~1.78 m pilot). */
export const PILOT_RIG_METRICS = {
  ankleHeight: 0.095,
  shinLen: 0.39,
  thighLen: 0.425,
  hipHalfW: 0.102,
  nominalPelvisHeight: 0.892,
  spineOffsetY: 0.095,
  lumbarFraction: 0.45,
  thoracicFraction: 0.55,
  clavicleBaseOffsetX: 0.097,
  clavicleLen: 0.135,
  shoulderOffsetX: 0.232,
  shoulderOffsetY: 0.372,
  upperArmLen: 0.305,
  foreArmLen: 0.275,
  headPivotY: 0.478,
  footHeelBack: 0.086,
  footBallFwd: 0.115,
  footToeFwd: 0.169,
} as const;

/** Strict human joint Range-Of-Motion limits in degrees (source of truth). */
export const ANATOMICAL_ROM_DEG = {
  kneeFlexMin: 0,
  kneeFlexMax: 145,
  elbowFlexMin: 0,
  elbowFlexMax: 142,
  hipFlexMax: 125,
  hipExtMax: 30,
  hipAbdMax: 45,
  hipAddMax: 25,
  hipInternalRotMax: 40,
  hipExternalRotMax: 45,
  ankleDorsiflexMax: 28,
  anklePlantarflexMax: 48,
  ankleInversionMax: 32,
  ankleEversionMax: 22,
  ankleYawMax: 18,
  wristFlexMax: 70,
  wristExtMax: 65,
  wristDeviationMax: 30,
  wristTwistMax: 80,
  clavicleElevationMin: -10,
  clavicleElevationMax: 30,
  clavicleProtractionMin: -20,
  clavicleProtractionMax: 28,
  shoulderFlexMax: 175,
  shoulderExtMax: 55,
  shoulderAbdMax: 170,
  lumbarFlexMax: 35,
  lumbarExtMax: 18,
  lumbarYawMax: 12,
  lumbarLateralMax: 18,
  thoracicFlexMax: 30,
  thoracicExtMax: 15,
  thoracicYawMax: 35,
  thoracicLateralMax: 22,
  toeExtensionMax: 60,
  toeFlexionMax: 30,
} as const;

/** Strict human joint Range-Of-Motion limits in radians. */
export const ANATOMICAL_ROM_RAD = {
  kneeFlexMin: ANATOMICAL_ROM_DEG.kneeFlexMin * DEG_TO_RAD,
  kneeFlexMax: ANATOMICAL_ROM_DEG.kneeFlexMax * DEG_TO_RAD,
  elbowFlexMin: ANATOMICAL_ROM_DEG.elbowFlexMin * DEG_TO_RAD,
  elbowFlexMax: ANATOMICAL_ROM_DEG.elbowFlexMax * DEG_TO_RAD,
  hipFlexMax: ANATOMICAL_ROM_DEG.hipFlexMax * DEG_TO_RAD,
  hipExtMax: ANATOMICAL_ROM_DEG.hipExtMax * DEG_TO_RAD,
  hipAbdMax: ANATOMICAL_ROM_DEG.hipAbdMax * DEG_TO_RAD,
  hipAddMax: ANATOMICAL_ROM_DEG.hipAddMax * DEG_TO_RAD,
  hipInternalRotMax: ANATOMICAL_ROM_DEG.hipInternalRotMax * DEG_TO_RAD,
  hipExternalRotMax: ANATOMICAL_ROM_DEG.hipExternalRotMax * DEG_TO_RAD,
  ankleDorsiflexMax: ANATOMICAL_ROM_DEG.ankleDorsiflexMax * DEG_TO_RAD,
  anklePlantarflexMax: ANATOMICAL_ROM_DEG.anklePlantarflexMax * DEG_TO_RAD,
  ankleInversionMax: ANATOMICAL_ROM_DEG.ankleInversionMax * DEG_TO_RAD,
  ankleEversionMax: ANATOMICAL_ROM_DEG.ankleEversionMax * DEG_TO_RAD,
  ankleYawMax: ANATOMICAL_ROM_DEG.ankleYawMax * DEG_TO_RAD,
  wristFlexMax: ANATOMICAL_ROM_DEG.wristFlexMax * DEG_TO_RAD,
  wristExtMax: ANATOMICAL_ROM_DEG.wristExtMax * DEG_TO_RAD,
  wristDeviationMax: ANATOMICAL_ROM_DEG.wristDeviationMax * DEG_TO_RAD,
  wristTwistMax: ANATOMICAL_ROM_DEG.wristTwistMax * DEG_TO_RAD,
  clavicleElevationMin: ANATOMICAL_ROM_DEG.clavicleElevationMin * DEG_TO_RAD,
  clavicleElevationMax: ANATOMICAL_ROM_DEG.clavicleElevationMax * DEG_TO_RAD,
  clavicleProtractionMin: ANATOMICAL_ROM_DEG.clavicleProtractionMin * DEG_TO_RAD,
  clavicleProtractionMax: ANATOMICAL_ROM_DEG.clavicleProtractionMax * DEG_TO_RAD,
  shoulderFlexMax: ANATOMICAL_ROM_DEG.shoulderFlexMax * DEG_TO_RAD,
  shoulderExtMax: ANATOMICAL_ROM_DEG.shoulderExtMax * DEG_TO_RAD,
  shoulderAbdMax: ANATOMICAL_ROM_DEG.shoulderAbdMax * DEG_TO_RAD,
  lumbarFlexMax: ANATOMICAL_ROM_DEG.lumbarFlexMax * DEG_TO_RAD,
  lumbarExtMax: ANATOMICAL_ROM_DEG.lumbarExtMax * DEG_TO_RAD,
  lumbarYawMax: ANATOMICAL_ROM_DEG.lumbarYawMax * DEG_TO_RAD,
  lumbarLateralMax: ANATOMICAL_ROM_DEG.lumbarLateralMax * DEG_TO_RAD,
  thoracicFlexMax: ANATOMICAL_ROM_DEG.thoracicFlexMax * DEG_TO_RAD,
  thoracicExtMax: ANATOMICAL_ROM_DEG.thoracicExtMax * DEG_TO_RAD,
  thoracicYawMax: ANATOMICAL_ROM_DEG.thoracicYawMax * DEG_TO_RAD,
  thoracicLateralMax: ANATOMICAL_ROM_DEG.thoracicLateralMax * DEG_TO_RAD,
  toeExtensionMax: ANATOMICAL_ROM_DEG.toeExtensionMax * DEG_TO_RAD,
  toeFlexionMax: ANATOMICAL_ROM_DEG.toeFlexionMax * DEG_TO_RAD,
} as const;

export const KNEE_IK_LIMITS: LimitedTwoBoneIKLimits = {
  minFlexionRad: ANATOMICAL_ROM_RAD.kneeFlexMin,
  maxFlexionRad: ANATOMICAL_ROM_RAD.kneeFlexMax,
  softExtensionMarginM: 0,
};

export const ELBOW_IK_LIMITS: LimitedTwoBoneIKLimits = {
  minFlexionRad: ANATOMICAL_ROM_RAD.elbowFlexMin,
  maxFlexionRad: ANATOMICAL_ROM_RAD.elbowFlexMax,
  softExtensionMarginM: 0,
};

// ── Pre-allocated module scratch vectors (strictly zero-GC) ──────────
const sDiff: Vec3 = { x: 0, y: 0, z: 0 };
const sDir: Vec3 = { x: 0, y: -1, z: 0 };
const sPolePerp: Vec3 = { x: 0, y: 0, z: 0 };
const sPoleNorm: Vec3 = { x: 0, y: 0, z: 0 };
const sPrevNorm: Vec3 = { x: 0, y: 0, z: 0 };
const sFallbackBend: Vec3 = { x: 0, y: 0, z: 0 };
const sCrossA: Vec3 = { x: 0, y: 0, z: 0 };
const sMidRaw: Vec3 = { x: 0, y: 0, z: 0 };
const sEndRaw: Vec3 = { x: 0, y: 0, z: 0 };
const sRootSafe: Vec3 = { x: 0, y: 0, z: 0 };
const sTargetSafe: Vec3 = { x: 0, y: 0, z: 0 };
const sNormalL: Vec3 = { x: 0, y: 1, z: 0 };
const sNormalR: Vec3 = { x: 0, y: 1, z: 0 };
const sClampedNL: Vec3 = { x: 0, y: 1, z: 0 };
const sClampedNR: Vec3 = { x: 0, y: 1, z: 0 };

const DEFAULT_UP: Vec3 = { x: 0, y: 1, z: 0 };
const DEFAULT_DOWN: Vec3 = { x: 0, y: -1, z: 0 };
const DEFAULT_RIGHT: Vec3 = { x: 1, y: 0, z: 0 };
const DEFAULT_BACK: Vec3 = { x: 0, y: 0, z: 1 };

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

function smoothRange(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < EPS) return x >= edge1 ? 1 : 0;
  return smoothstep01((x - edge0) / denom);
}

function setVec3(dst: Vec3, x: number, y: number, z: number): void {
  dst.x = x;
  dst.y = y;
  dst.z = z;
}

function copyVec3(dst: Vec3, src: Vec3): void {
  dst.x = finiteOr(src.x, 0);
  dst.y = finiteOr(src.y, 0);
  dst.z = finiteOr(src.z, 0);
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function lenSq3(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function cross3(out: Vec3, a: Vec3, b: Vec3): void {
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const bx = b.x;
  const by = b.y;
  const bz = b.z;
  out.x = ay * bz - az * by;
  out.y = az * bx - ax * bz;
  out.z = ax * by - ay * bx;
}

function normalizeInto(out: Vec3, v: Vec3, fallback: Vec3): number {
  const x = finiteOr(v.x, 0);
  const y = finiteOr(v.y, 0);
  const z = finiteOr(v.z, 0);
  const lsq = x * x + y * y + z * z;
  if (lsq <= UNIT_EPS_SQ) {
    out.x = fallback.x;
    out.y = fallback.y;
    out.z = fallback.z;
    return 0;
  }
  const len = Math.sqrt(lsq);
  const inv = 1 / len;
  out.x = x * inv;
  out.y = y * inv;
  out.z = z * inv;
  return len;
}

// ── Factory Helpers (allocate once at startup for zero-GC loops) ─────

export function createLimitedTwoBoneIKResult(): LimitedTwoBoneIKResult {
  return {
    rootPos: { x: 0, y: 0, z: 0 },
    midPos: { x: 0, y: -0.4, z: 0 },
    endPos: { x: 0, y: -0.8, z: 0 },
    bendNormal: { x: 1, y: 0, z: 0 },
    bendDir: { x: 0, y: 0, z: -1 },
    upperDir: { x: 0, y: -1, z: 0 },
    lowerDir: { x: 0, y: -1, z: 0 },
    midFlexionRad: 0,
    upperAngleRad: 0,
    targetErrorM: 0,
    upperLenActual: 0,
    lowerLenActual: 0,
    clamped: false,
    clampReason: {
      maxReach: false,
      minReach: false,
      maxFlexion: false,
      minFlexion: false,
      poleStabilized: false,
    },
  };
}

export function createClavicleShoulderResult(): ClavicleShoulderResult {
  return {
    elevationRad: 0,
    protractionRad: 0,
    shoulderPos: { x: 0, y: 0, z: 0 },
    clavicleLenActual: PILOT_RIG_METRICS.clavicleLen,
    clamped: false,
  };
}

export function createSpineSplitResult(): SpineSplitResult {
  return {
    lumbar: { pitch: 0, yaw: 0, roll: 0 },
    thoracic: { pitch: 0, yaw: 0, roll: 0 },
    totalAchieved: { pitch: 0, yaw: 0, roll: 0 },
    thoracicCounterYawRad: 0,
    clamped: false,
  };
}

export function createHipDrivenLegFKResult(): HipDrivenLegFKResult {
  return {
    hipPos: { x: 0, y: 0, z: 0 },
    kneePos: { x: 0, y: 0, z: 0 },
    anklePos: { x: 0, y: 0, z: 0 },
    thighDir: { x: 0, y: -1, z: 0 },
    shinDir: { x: 0, y: -1, z: 0 },
    kneeBendNormal: { x: 1, y: 0, z: 0 },
    hipAngles: { flexionRad: 0, abductionRad: 0, axialRotRad: 0 },
    kneeFlexionRad: 0,
    anklePitchRad: 0,
    thighLenActual: PILOT_RIG_METRICS.thighLen,
    shinLenActual: PILOT_RIG_METRICS.shinLen,
    clamped: false,
  };
}

export function createArmSwingFKResult(): ArmSwingFKResult {
  return {
    shoulderPos: { x: 0, y: 0, z: 0 },
    elbowPos: { x: 0, y: 0, z: 0 },
    wristPos: { x: 0, y: 0, z: 0 },
    upperDir: { x: 0, y: -1, z: 0 },
    foreDir: { x: 0, y: -1, z: 0 },
    elbowBendNormal: { x: -1, y: 0, z: 0 },
    flexionRad: 0,
    abductionRad: 0,
    axialRotRad: 0,
    elbowFlexionRad: 0,
    wristAngles: { flexionRad: 0, deviationRad: 0, twistRad: 0 },
    upperLenActual: PILOT_RIG_METRICS.upperArmLen,
    foreLenActual: PILOT_RIG_METRICS.foreArmLen,
    clamped: false,
  };
}

export function createContactPinState(initialPos?: Vec3): ContactPinState {
  const x = initialPos ? finiteOr(initialPos.x, 0) : 0;
  const y = initialPos ? finiteOr(initialPos.y, 0) : 0;
  const z = initialPos ? finiteOr(initialPos.z, 0) : 0;
  return {
    worldPos: { x, y, z },
    anchorWorldPos: { x, y, z },
    contactLock: 0,
    isPinned: false,
    lastAlpha: 0,
    maxLockedDriftM: 0,
    initialized: initialPos !== undefined,
  };
}

export function createSlopePelvisAnkleResult(): SlopePelvisAnkleResult {
  return {
    pelvisBaseY: 0,
    pelvisY: PILOT_RIG_METRICS.nominalPelvisHeight,
    pelvisDropFromMeanY: 0,
    footHeightDeltaY: 0,
    pelvisTiltPitchRad: 0,
    pelvisTiltRollRad: 0,
    ankleTargetL: { x: 0, y: PILOT_RIG_METRICS.ankleHeight, z: 0 },
    ankleTargetR: { x: 0, y: PILOT_RIG_METRICS.ankleHeight, z: 0 },
    ankleAnglesL: { pitchRad: 0, rollRad: 0, yawRad: 0 },
    ankleAnglesR: { pitchRad: 0, rollRad: 0, yawRad: 0 },
    rawSlopeDegL: 0,
    rawSlopeDegR: 0,
    clampedSlopeDegL: 0,
    clampedSlopeDegR: 0,
    slopeClamped: false,
  };
}

export function createForefootToeRollResult(): ForefootToeRollResult {
  return {
    stanceU: 0,
    heelWeight: 0,
    flatWeight: 1,
    toeOffWeight: 0,
    footPitchRad: 0,
    toeExtensionRad: 0,
    pivotOffsetZ: 0,
    ankleLiftY: 0,
    ankleShiftZ: 0,
    ankleWorldPos: { x: 0, y: PILOT_RIG_METRICS.ankleHeight, z: 0 },
  };
}

// ── Anatomical Joint Limit Clampers ──────────────────────────────────

/** Clamps knee flexion strictly to [0°, 145°] (zero hyperextension). */
export function clampKneeFlexion(rad: number): number {
  return clamp(finiteOr(rad, 0), ANATOMICAL_ROM_RAD.kneeFlexMin, ANATOMICAL_ROM_RAD.kneeFlexMax);
}

/** Clamps elbow flexion strictly to [0°, 142°] (zero hyperextension). */
export function clampElbowFlexion(rad: number): number {
  return clamp(finiteOr(rad, 0), ANATOMICAL_ROM_RAD.elbowFlexMin, ANATOMICAL_ROM_RAD.elbowFlexMax);
}

/** Clamps hip flexion/extension, abduction/adduction, and axial rotation. */
export function clampHipAngles(out: HipAngles, src: HipAngles): boolean {
  const f = finiteOr(src.flexionRad, 0);
  const a = finiteOr(src.abductionRad, 0);
  const r = finiteOr(src.axialRotRad, 0);
  out.flexionRad = clamp(f, -ANATOMICAL_ROM_RAD.hipExtMax, ANATOMICAL_ROM_RAD.hipFlexMax);
  out.abductionRad = clamp(a, -ANATOMICAL_ROM_RAD.hipAddMax, ANATOMICAL_ROM_RAD.hipAbdMax);
  out.axialRotRad = clamp(
    r,
    -ANATOMICAL_ROM_RAD.hipInternalRotMax,
    ANATOMICAL_ROM_RAD.hipExternalRotMax
  );
  return out.flexionRad !== f || out.abductionRad !== a || out.axialRotRad !== r;
}

/**
 * Clamps ankle dorsiflexion/plantarflexion, side-aware inversion/eversion, and yaw.
 * `side`: -1 for left foot, +1 for right foot.
 * Roll convention: +roll = right side lifted (atan2(-n.x, n.y) for facing -Z).
 */
export function clampAnkleAngles(out: AnkleAngles, src: AnkleAngles, side: -1 | 1): boolean {
  const p = finiteOr(src.pitchRad, 0);
  const r = finiteOr(src.rollRad, 0);
  const y = finiteOr(src.yawRad, 0);

  out.pitchRad = clamp(p, -ANATOMICAL_ROM_RAD.anklePlantarflexMax, ANATOMICAL_ROM_RAD.ankleDorsiflexMax);
  // Right foot (+1): +roll is inversion (sole turns inward), -roll is eversion.
  // Left foot (-1): -roll is inversion, +roll is eversion.
  const minRoll = side > 0 ? -ANATOMICAL_ROM_RAD.ankleEversionMax : -ANATOMICAL_ROM_RAD.ankleInversionMax;
  const maxRoll = side > 0 ? ANATOMICAL_ROM_RAD.ankleInversionMax : ANATOMICAL_ROM_RAD.ankleEversionMax;
  out.rollRad = clamp(r, minRoll, maxRoll);
  out.yawRad = clamp(y, -ANATOMICAL_ROM_RAD.ankleYawMax, ANATOMICAL_ROM_RAD.ankleYawMax);

  return out.pitchRad !== p || out.rollRad !== r || out.yawRad !== y;
}

/** Clamps wrist flexion/extension, strict ±30° radial/ulnar deviation, and twist. */
export function clampWristAngles(out: WristAngles, src: WristAngles): boolean {
  const f = finiteOr(src.flexionRad, 0);
  const d = finiteOr(src.deviationRad, 0);
  const t = finiteOr(src.twistRad, 0);

  out.flexionRad = clamp(f, -ANATOMICAL_ROM_RAD.wristExtMax, ANATOMICAL_ROM_RAD.wristFlexMax);
  out.deviationRad = clamp(
    d,
    -ANATOMICAL_ROM_RAD.wristDeviationMax,
    ANATOMICAL_ROM_RAD.wristDeviationMax
  );
  out.twistRad = clamp(t, -ANATOMICAL_ROM_RAD.wristTwistMax, ANATOMICAL_ROM_RAD.wristTwistMax);

  return out.flexionRad !== f || out.deviationRad !== d || out.twistRad !== t;
}

// ── Pole-Stable Analytic 2-Bone IK Solver ────────────────────────────

/**
 * Computes a deterministic perpendicular fallback normal orthogonal to `dir`.
 */
function pickOrthogonalNormal(out: Vec3, dir: Vec3): void {
  const ref = Math.abs(dir.x) < 0.85 ? DEFAULT_RIGHT : DEFAULT_BACK;
  cross3(out, dir, ref);
  normalizeInto(out, out, DEFAULT_RIGHT);
}

/**
 * Pure-TS, zero-GC analytic 2-bone IK solver with strict flexion ROM clamps,
 * exact bone-length conservation (< 1e-12 m, far inside ±1 mm), and
 * continuous pole-plane stabilization (zero 180° gimbal flip near collinearity).
 *
 * Flexion convention:
 * - 0 rad = straight limb (upperDir == lowerDir)
 * - > 0 rad = bent in hinge direction (knee projects forward along bendDir,
 *   elbow projects back along bendDir)
 */
export function solveLimitedTwoBoneIK(
  out: LimitedTwoBoneIKResult,
  rootPos: Vec3,
  targetPos: Vec3,
  upperLen: number,
  lowerLen: number,
  poleDir: Vec3,
  limits: LimitedTwoBoneIKLimits,
  prevBendNormal?: Vec3 | null,
  fallbackBendNormal?: Vec3 | null
): LimitedTwoBoneIKResult {
  const a = Math.max(1e-4, finiteOr(upperLen, PILOT_RIG_METRICS.thighLen));
  const b = Math.max(1e-4, finiteOr(lowerLen, PILOT_RIG_METRICS.shinLen));

  const minFlex = clamp(finiteOr(limits.minFlexionRad, 0), 0, Math.PI - 0.01);
  const maxFlex = clamp(finiteOr(limits.maxFlexionRad, ANATOMICAL_ROM_RAD.kneeFlexMax), minFlex, Math.PI - 0.01);
  const softMargin = Math.max(0, finiteOr(limits.softExtensionMarginM ?? 0, 0));

  copyVec3(sRootSafe, rootPos);
  copyVec3(sTargetSafe, targetPos);
  copyVec3(out.rootPos, sRootSafe);

  const flags = out.clampReason;
  flags.maxReach = false;
  flags.minReach = false;
  flags.maxFlexion = false;
  flags.minFlexion = false;
  flags.poleStabilized = false;

  // Law-of-cosines reach bounds derived directly from flexion limits:
  // d^2 = a^2 + b^2 + 2ab * cos(flexion)
  const dMinRom = Math.sqrt(Math.max(0, a * a + b * b + 2 * a * b * Math.cos(maxFlex)));
  const dMaxRom = Math.sqrt(Math.max(0, a * a + b * b + 2 * a * b * Math.cos(minFlex)));
  const dMin = Math.max(Math.abs(a - b) + 1e-6, dMinRom);
  const dMax = Math.max(dMin, Math.min(a + b, dMaxRom - softMargin));

  sDiff.x = sTargetSafe.x - sRootSafe.x;
  sDiff.y = sTargetSafe.y - sRootSafe.y;
  sDiff.z = sTargetSafe.z - sRootSafe.z;

  const rawDist = Math.hypot(sDiff.x, sDiff.y, sDiff.z);
  if (rawDist > 1e-7) {
    const inv = 1 / rawDist;
    sDir.x = sDiff.x * inv;
    sDir.y = sDiff.y * inv;
    sDir.z = sDiff.z * inv;
  } else {
    setVec3(sDir, DEFAULT_DOWN.x, DEFAULT_DOWN.y, DEFAULT_DOWN.z);
  }

  let d = rawDist;
  if (rawDist > dMax + 1e-12) {
    d = dMax;
    if (rawDist > a + b + 1e-12) {
      flags.maxReach = true;
    } else if (minFlex > 0 || softMargin > 0) {
      flags.minFlexion = true;
    } else {
      flags.maxReach = true;
    }
  } else if (rawDist < dMin - 1e-12) {
    d = dMin;
    if (rawDist < Math.abs(a - b)) {
      flags.minReach = true;
    }
    flags.maxFlexion = true;
  }

  // Law of cosines for mid-joint projection along chord (along) and perpendicular height (perp)
  const along = (a * a - b * b + d * d) / (2 * d);
  const perpSq = Math.max(0, a * a - along * along);
  const perp = Math.sqrt(perpSq);

  // Establish continuous previous bend normal for gimbal-free pole stabilization
  let hasPrevNormal = false;
  if (prevBendNormal && lenSq3(prevBendNormal) > 1e-6) {
    normalizeInto(sPrevNorm, prevBendNormal, DEFAULT_RIGHT);
    hasPrevNormal = true;
  } else if (fallbackBendNormal && lenSq3(fallbackBendNormal) > 1e-6) {
    normalizeInto(sPrevNorm, fallbackBendNormal, DEFAULT_RIGHT);
    hasPrevNormal = true;
  }

  if (hasPrevNormal) {
    // bendNormal × ikDir recovers previous bendDir projected perpendicular to current chord
    cross3(sFallbackBend, sPrevNorm, sDir);
    if (lenSq3(sFallbackBend) <= 1e-6) {
      // Chord became parallel to previous bendNormal: rotate smoothly via fallback axis
      pickOrthogonalNormal(sCrossA, sDir);
      cross3(sFallbackBend, sCrossA, sDir);
      normalizeInto(sFallbackBend, sFallbackBend, DEFAULT_BACK);
      flags.poleStabilized = true;
    } else {
      normalizeInto(sFallbackBend, sFallbackBend, DEFAULT_BACK);
    }
  } else {
    pickOrthogonalNormal(sPrevNorm, sDir);
    cross3(sFallbackBend, sPrevNorm, sDir);
    normalizeInto(sFallbackBend, sFallbackBend, DEFAULT_BACK);
  }

  // Project pole direction onto plane perpendicular to chord
  const poleLenSq = lenSq3(poleDir);
  if (poleLenSq <= 1e-10) {
    copyVec3(out.bendDir, sFallbackBend);
    flags.poleStabilized = true;
  } else {
    const poleDot = dot3(poleDir, sDir);
    sPolePerp.x = finiteOr(poleDir.x, 0) - poleDot * sDir.x;
    sPolePerp.y = finiteOr(poleDir.y, 0) - poleDot * sDir.y;
    sPolePerp.z = finiteOr(poleDir.z, 0) - poleDot * sDir.z;

    const sinSq = lenSq3(sPolePerp) / poleLenSq;
    if (sinSq <= 0.01) {
      // Within ~5.7° of collinearity: keep previous stable plane (zero 180° flip!)
      copyVec3(out.bendDir, sFallbackBend);
      flags.poleStabilized = true;
    } else {
      normalizeInto(sPoleNorm, sPolePerp, sFallbackBend);
      // If crossing near the singularity cone AND flipping opposite to previous bend dir,
      // stay anchored in the continuous stabilized plane until clearly separated.
      const alignPrev = dot3(sPoleNorm, sFallbackBend);
      if (sinSq < 0.16 && hasPrevNormal) {
        const w = smoothRange(0.01, 0.16, sinSq);
        // Prevent sign flip inside the transition cone
        if (alignPrev < 0) {
          copyVec3(out.bendDir, sFallbackBend);
        } else {
          out.bendDir.x = sFallbackBend.x + (sPoleNorm.x - sFallbackBend.x) * w;
          out.bendDir.y = sFallbackBend.y + (sPoleNorm.y - sFallbackBend.y) * w;
          out.bendDir.z = sFallbackBend.z + (sPoleNorm.z - sFallbackBend.z) * w;
          normalizeInto(out.bendDir, out.bendDir, sFallbackBend);
        }
        flags.poleStabilized = true;
      } else {
        copyVec3(out.bendDir, sPoleNorm);
      }
    }
  }

  // Orthonormalize bendNormal = normalize(ikDir × bendDir)
  cross3(out.bendNormal, sDir, out.bendDir);
  if (lenSq3(out.bendNormal) <= 1e-8) {
    copyVec3(out.bendNormal, sPrevNorm);
  } else {
    normalizeInto(out.bendNormal, out.bendNormal, sPrevNorm);
  }

  // Recompute raw triangle vertices
  sMidRaw.x = sRootSafe.x + along * sDir.x + perp * out.bendDir.x;
  sMidRaw.y = sRootSafe.y + along * sDir.y + perp * out.bendDir.y;
  sMidRaw.z = sRootSafe.z + along * sDir.z + perp * out.bendDir.z;

  sEndRaw.x = sRootSafe.x + d * sDir.x;
  sEndRaw.y = sRootSafe.y + d * sDir.y;
  sEndRaw.z = sRootSafe.z + d * sDir.z;

  // Derive unit segment directions and reconstruct mid/end strictly from exact bone lengths
  sCrossA.x = sMidRaw.x - sRootSafe.x;
  sCrossA.y = sMidRaw.y - sRootSafe.y;
  sCrossA.z = sMidRaw.z - sRootSafe.z;
  normalizeInto(out.upperDir, sCrossA, sDir);

  out.midPos.x = sRootSafe.x + a * out.upperDir.x;
  out.midPos.y = sRootSafe.y + a * out.upperDir.y;
  out.midPos.z = sRootSafe.z + a * out.upperDir.z;

  sCrossA.x = sEndRaw.x - out.midPos.x;
  sCrossA.y = sEndRaw.y - out.midPos.y;
  sCrossA.z = sEndRaw.z - out.midPos.z;
  normalizeInto(out.lowerDir, sCrossA, sDir);

  out.endPos.x = out.midPos.x + b * out.lowerDir.x;
  out.endPos.y = out.midPos.y + b * out.lowerDir.y;
  out.endPos.z = out.midPos.z + b * out.lowerDir.z;

  // Exact achieved bone lengths & flexion angle (clamped for floating-point edge precision)
  out.upperLenActual = dist3(out.rootPos, out.midPos);
  out.lowerLenActual = dist3(out.midPos, out.endPos);
  const cosFlex = clamp(dot3(out.upperDir, out.lowerDir), -1, 1);
  out.midFlexionRad = clamp(Math.acos(cosFlex), minFlex, maxFlex);
  const cosUpperDown = clamp(-out.upperDir.y, -1, 1);
  out.upperAngleRad = Math.acos(cosUpperDown);
  out.targetErrorM = dist3(sTargetSafe, out.endPos);

  out.clamped =
    flags.maxReach || flags.minReach || flags.maxFlexion || flags.minFlexion;

  return out;
}

// ── Clavicle / Scapulohumeral Rhythm Solver ──────────────────────────

/**
 * Models sternoclavicular elevation & protraction driven by the arm target in spine space.
 * Gives natural overhead shrug (+30° max) and forward reach protraction (+28° max)
 * while strictly conserving clavicle length.
 */
export function solveClavicleShoulder(
  out: ClavicleShoulderResult,
  side: -1 | 1,
  targetInSpine: Vec3,
  clavicleBaseOffsetX: number = PILOT_RIG_METRICS.clavicleBaseOffsetX,
  shoulderOffsetY: number = PILOT_RIG_METRICS.shoulderOffsetY,
  clavicleLen: number = PILOT_RIG_METRICS.clavicleLen,
  upperArmLen: number = PILOT_RIG_METRICS.upperArmLen,
  foreArmLen: number = PILOT_RIG_METRICS.foreArmLen
): ClavicleShoulderResult {
  const tx = finiteOr(targetInSpine.x, side * (clavicleBaseOffsetX + clavicleLen));
  const ty = finiteOr(targetInSpine.y, shoulderOffsetY - 0.35);
  const tz = finiteOr(targetInSpine.z, -0.1);

  const bx = side * Math.max(0, finiteOr(clavicleBaseOffsetX, PILOT_RIG_METRICS.clavicleBaseOffsetX));
  const by = finiteOr(shoulderOffsetY, PILOT_RIG_METRICS.shoulderOffsetY);
  const cLen = Math.max(0.02, finiteOr(clavicleLen, PILOT_RIG_METRICS.clavicleLen));
  const maxArmReach = Math.max(0.1, upperArmLen + foreArmLen);

  const dx = tx - bx;
  const dy = ty - by;
  const dz = tz;
  const reach = Math.hypot(dx, dy, dz);

  // Scapulohumeral elevation begins gently above shoulder horizon and assists overhead reach
  const armRaiseAngle = Math.atan2(dy, Math.hypot(dx, dz) + 0.05);
  const rawElev =
    armRaiseAngle > 0
      ? armRaiseAngle * 0.36
      : armRaiseAngle * 0.12;
  // Extra lift when reaching far above head
  const overheadAssist = clamp((reach / maxArmReach - 0.72) * 0.35, 0, 0.25) * Math.max(0, dy / (reach + 0.1));
  const unclampedElev = rawElev + overheadAssist;

  // Forward reach (-Z) protracts clavicle; reaching behind (+Z) retracts clavicle
  const reachBias = clamp((reach / maxArmReach - 0.62) * 0.48, -0.1, 0.35);
  const forwardRatio = clamp(-dz / (Math.hypot(dx, dz) + 0.15), -1, 1);
  const crossBody = clamp((-side * dx) / (maxArmReach * 0.9), 0, 0.35);
  const unclampedProt = forwardRatio * (0.18 + reachBias) + crossBody * 0.22;

  out.elevationRad = clamp(
    unclampedElev,
    ANATOMICAL_ROM_RAD.clavicleElevationMin,
    ANATOMICAL_ROM_RAD.clavicleElevationMax
  );
  out.protractionRad = clamp(
    unclampedProt,
    ANATOMICAL_ROM_RAD.clavicleProtractionMin,
    ANATOMICAL_ROM_RAD.clavicleProtractionMax
  );
  out.clamped =
    out.elevationRad !== unclampedElev || out.protractionRad !== unclampedProt;

  const cosE = Math.cos(out.elevationRad);
  const sinE = Math.sin(out.elevationRad);
  const cosP = Math.cos(out.protractionRad);
  const sinP = Math.sin(out.protractionRad);

  // Clavicle vector rotates laterally (side * +X) forward (-Z) and up (+Y)
  out.shoulderPos.x = bx + side * cLen * cosE * cosP;
  out.shoulderPos.y = by + cLen * sinE;
  out.shoulderPos.z = -cLen * cosE * sinP;
  out.clavicleLenActual = Math.hypot(
    out.shoulderPos.x - bx,
    out.shoulderPos.y - by,
    out.shoulderPos.z
  );
  return out;
}

// ── 2-Segment Lumbar + Thoracic Spine Counter-Rotation Split ─────────

/**
 * Splits a desired torso rotation `(pitch, yaw, roll)` into biomechanically
 * accurate lumbar and thoracic segments, giving thoracic ~76% of axial twist
 * (counter-rotation) and lumbar ~55% of sagittal flex/ext.
 */
export function splitSpineCounterRotation(
  out: SpineSplitResult,
  desiredTorsoRot: JointAngles3,
  pelvisYawRad: number = 0
): SpineSplitResult {
  const dp = finiteOr(desiredTorsoRot.pitch, 0);
  const dy = finiteOr(desiredTorsoRot.yaw, 0);
  const dr = finiteOr(desiredTorsoRot.roll, 0);
  const pYaw = finiteOr(pelvisYawRad, 0);

  // Flexion/extension pitch: 55% lumbar, 45% thoracic
  const lPitchRaw = dp * 0.55;
  const tPitchRaw = dp * 0.45;
  // Axial yaw counter-rotation: 24% lumbar, 76% thoracic (matches real spine mobility!)
  const lYawRaw = dy * 0.24;
  const tYawRaw = dy * 0.76;
  // Lateral bend roll: 45% lumbar, 55% thoracic
  const lRollRaw = dr * 0.45;
  const tRollRaw = dr * 0.55;

  // Pitch convention (facing -Z, +X right): -pitch leans forward (flexion), +pitch leans back (extension)
  out.lumbar.pitch = clamp(lPitchRaw, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax);
  out.lumbar.yaw = clamp(lYawRaw, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax);
  out.lumbar.roll = clamp(lRollRaw, -ANATOMICAL_ROM_RAD.lumbarLateralMax, ANATOMICAL_ROM_RAD.lumbarLateralMax);

  out.thoracic.pitch = clamp(tPitchRaw, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax);
  out.thoracic.yaw = clamp(tYawRaw, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax);
  out.thoracic.roll = clamp(tRollRaw, -ANATOMICAL_ROM_RAD.thoracicLateralMax, ANATOMICAL_ROM_RAD.thoracicLateralMax);

  out.totalAchieved.pitch = out.lumbar.pitch + out.thoracic.pitch;
  out.totalAchieved.yaw = out.lumbar.yaw + out.thoracic.yaw;
  out.totalAchieved.roll = out.lumbar.roll + out.thoracic.roll;
  out.thoracicCounterYawRad = out.totalAchieved.yaw - pYaw;

  out.clamped =
    out.lumbar.pitch !== lPitchRaw ||
    out.lumbar.yaw !== lYawRaw ||
    out.lumbar.roll !== lRollRaw ||
    out.thoracic.pitch !== tPitchRaw ||
    out.thoracic.yaw !== tYawRaw ||
    out.thoracic.roll !== tRollRaw;

  return out;
}

// ── Hip-Driven Forward Kinematics Leg & Arm Swing ────────────────────

/**
 * Hip-driven FK leg swing (ideal for swing phase, vaults, aerial tucks, kicks).
 * Enforces strict hip and knee (0°..145°) ROM limits and exact bone lengths.
 */
export function solveHipDrivenLegFK(
  out: HipDrivenLegFKResult,
  hipPos: Vec3,
  hipAngles: HipAngles,
  kneeFlexionRad: number,
  anklePitchRad: number,
  side: -1 | 1,
  thighLen: number = PILOT_RIG_METRICS.thighLen,
  shinLen: number = PILOT_RIG_METRICS.shinLen
): HipDrivenLegFKResult {
  const a = Math.max(1e-4, finiteOr(thighLen, PILOT_RIG_METRICS.thighLen));
  const b = Math.max(1e-4, finiteOr(shinLen, PILOT_RIG_METRICS.shinLen));

  copyVec3(out.hipPos, hipPos);
  const hipClamped = clampHipAngles(out.hipAngles, hipAngles);
  const rawKnee = finiteOr(kneeFlexionRad, 0);
  out.kneeFlexionRad = clampKneeFlexion(rawKnee);
  const rawAnkle = finiteOr(anklePitchRad, 0);
  out.anklePitchRad = clamp(
    rawAnkle,
    -ANATOMICAL_ROM_RAD.anklePlantarflexMax,
    ANATOMICAL_ROM_RAD.ankleDorsiflexMax
  );
  out.clamped = hipClamped || out.kneeFlexionRad !== rawKnee || out.anklePitchRad !== rawAnkle;

  const flex = out.hipAngles.flexionRad;
  const abd = side * out.hipAngles.abductionRad;
  const rotY = side * out.hipAngles.axialRotRad;

  // Thigh vector starting from straight down (0, -1, 0):
  // 1) Flex forward around +X (+flex moves -Y toward -Z)
  const tx0 = 0;
  const ty0 = -Math.cos(flex);
  const tz0 = -Math.sin(flex);

  // 2) Abduct around Z (+abd moves -Y toward side * +X)
  const cosA = Math.cos(abd);
  const sinA = Math.sin(abd);
  const tx1 = tx0 * cosA - ty0 * sinA;
  const ty1 = tx0 * sinA + ty0 * cosA;
  const tz1 = tz0;

  // 3) Axial rotation around Y
  const cosR = Math.cos(rotY);
  const sinR = Math.sin(rotY);
  out.thighDir.x = tx1 * cosR + tz1 * sinR;
  out.thighDir.y = ty1;
  out.thighDir.z = -tx1 * sinR + tz1 * cosR;
  normalizeInto(out.thighDir, out.thighDir, DEFAULT_DOWN);

  out.kneePos.x = out.hipPos.x + a * out.thighDir.x;
  out.kneePos.y = out.hipPos.y + a * out.thighDir.y;
  out.kneePos.z = out.hipPos.z + a * out.thighDir.z;

  // Knee flexion bends the shin backward (+Z relative to thigh forward axis)
  const shinFlex = flex - out.kneeFlexionRad;
  const sx0 = 0;
  const sy0 = -Math.cos(shinFlex);
  const sz0 = -Math.sin(shinFlex);

  const sx1 = sx0 * cosA - sy0 * sinA;
  const sy1 = sx0 * sinA + sy0 * cosA;
  const sz1 = sz0;

  out.shinDir.x = sx1 * cosR + sz1 * sinR;
  out.shinDir.y = sy1;
  out.shinDir.z = -sx1 * sinR + sz1 * cosR;
  normalizeInto(out.shinDir, out.shinDir, DEFAULT_DOWN);

  out.anklePos.x = out.kneePos.x + b * out.shinDir.x;
  out.anklePos.y = out.kneePos.y + b * out.shinDir.y;
  out.anklePos.z = out.kneePos.z + b * out.shinDir.z;

  // Knee bend plane normal (+X in neutral facing -Z)
  out.kneeBendNormal.x = cosR;
  out.kneeBendNormal.y = 0;
  out.kneeBendNormal.z = -sinR;
  normalizeInto(out.kneeBendNormal, out.kneeBendNormal, DEFAULT_RIGHT);

  out.thighLenActual = dist3(out.hipPos, out.kneePos);
  out.shinLenActual = dist3(out.kneePos, out.anklePos);
  return out;
}

/**
 * Forward Kinematics arm swing with strict elbow (0°..142°) and wrist (±30° deviation) limits.
 */
export function solveArmSwingFK(
  out: ArmSwingFKResult,
  shoulderPos: Vec3,
  flexionRad: number,
  abductionRad: number,
  axialRotRad: number,
  elbowFlexionRad: number,
  wristAngles: WristAngles,
  side: -1 | 1,
  upperArmLen: number = PILOT_RIG_METRICS.upperArmLen,
  foreArmLen: number = PILOT_RIG_METRICS.foreArmLen
): ArmSwingFKResult {
  const a = Math.max(1e-4, finiteOr(upperArmLen, PILOT_RIG_METRICS.upperArmLen));
  const b = Math.max(1e-4, finiteOr(foreArmLen, PILOT_RIG_METRICS.foreArmLen));

  copyVec3(out.shoulderPos, shoulderPos);
  const fRaw = finiteOr(flexionRad, 0);
  const abRaw = finiteOr(abductionRad, 0);
  const axRaw = finiteOr(axialRotRad, 0);
  const eRaw = finiteOr(elbowFlexionRad, 0);

  out.flexionRad = clamp(fRaw, -ANATOMICAL_ROM_RAD.shoulderExtMax, ANATOMICAL_ROM_RAD.shoulderFlexMax);
  out.abductionRad = clamp(abRaw, -35 * DEG_TO_RAD, ANATOMICAL_ROM_RAD.shoulderAbdMax);
  out.axialRotRad = clamp(axRaw, -90 * DEG_TO_RAD, 90 * DEG_TO_RAD);
  out.elbowFlexionRad = clampElbowFlexion(eRaw);
  const wristClamped = clampWristAngles(out.wristAngles, wristAngles);

  out.clamped =
    wristClamped ||
    out.flexionRad !== fRaw ||
    out.abductionRad !== abRaw ||
    out.axialRotRad !== axRaw ||
    out.elbowFlexionRad !== eRaw;

  const abd = side * out.abductionRad;
  const rotY = side * out.axialRotRad;
  const cosA = Math.cos(abd);
  const sinA = Math.sin(abd);
  const cosR = Math.cos(rotY);
  const sinR = Math.sin(rotY);

  // Upper arm: forward flexion raises arm forward toward -Z
  const ux0 = 0;
  const uy0 = -Math.cos(out.flexionRad);
  const uz0 = -Math.sin(out.flexionRad);

  const ux1 = ux0 * cosA - uy0 * sinA;
  const uy1 = ux0 * sinA + uy0 * cosA;
  out.upperDir.x = ux1 * cosR + uz0 * sinR;
  out.upperDir.y = uy1;
  out.upperDir.z = -ux1 * sinR + uz0 * cosR;
  normalizeInto(out.upperDir, out.upperDir, DEFAULT_DOWN);

  out.elbowPos.x = out.shoulderPos.x + a * out.upperDir.x;
  out.elbowPos.y = out.shoulderPos.y + a * out.upperDir.y;
  out.elbowPos.z = out.shoulderPos.z + a * out.upperDir.z;

  // Elbow flexion bends forearm FORWARD toward -Z (opposite sign to knee!)
  const foreFlex = out.flexionRad + out.elbowFlexionRad;
  const fx0 = 0;
  const fy0 = -Math.cos(foreFlex);
  const fz0 = -Math.sin(foreFlex);

  const fx1 = fx0 * cosA - fy0 * sinA;
  const fy1 = fx0 * sinA + fy0 * cosA;
  out.foreDir.x = fx1 * cosR + fz0 * sinR;
  out.foreDir.y = fy1;
  out.foreDir.z = -fx1 * sinR + fz0 * cosR;
  normalizeInto(out.foreDir, out.foreDir, DEFAULT_DOWN);

  out.wristPos.x = out.elbowPos.x + b * out.foreDir.x;
  out.wristPos.y = out.elbowPos.y + b * out.foreDir.y;
  out.wristPos.z = out.elbowPos.z + b * out.foreDir.z;

  out.elbowBendNormal.x = -cosR;
  out.elbowBendNormal.y = 0;
  out.elbowBendNormal.z = sinR;
  normalizeInto(out.elbowBendNormal, out.elbowBendNormal, { x: -1, y: 0, z: 0 });

  out.upperLenActual = dist3(out.shoulderPos, out.elbowPos);
  out.foreLenActual = dist3(out.elbowPos, out.wristPos);
  return out;
}

// ── Stance & Grab Contact Pinning (Zero Foot-Slide!) ─────────────────

/**
 * Contact pinning controller replacing uniform `exp(-9*dt)` smoothing:
 * - While `contactActive === true`: `alpha = 1` instant hard lock (`contactLock = 1`).
 *   If `followMovingAnchor === false` (default stance pinning), `worldPos` remains
 *   glued to the touchdown `anchorWorldPos` for literal `0.0 m` foot-slide even if
 *   the upstream animation target drifts.
 *   If `followMovingAnchor === true` (e.g., hand grabbing a swinging vine handle),
 *   `worldPos` hard-locks instantaneously to `targetWorld` every tick (`alpha = 1`).
 * - While `contactActive === false`: `contactLock` smoothly decays toward 0 and
 *   `worldPos` blends smoothly toward the swing `targetWorld` with eased release
 *   (zero liftoff pop, zero rubber-banding).
 */
export const DEFAULT_STANCE_PIN_MAX_DRIFT_M = 0.3;
export const DEFAULT_STANCE_PIN_MAX_YAW_DELTA_RAD = (40 * Math.PI) / 180;
export const STANCE_PIN_LEFT_MIDLINE_X = -0.02;
export const STANCE_PIN_RIGHT_MIDLINE_X = 0.02;

export interface StancePinReanchorResult {
  shouldReanchor: boolean;
  reason: 'none' | 'midline_cross' | 'drift' | 'yaw_turn';
  driftM: number;
  absYawDeltaRad: number;
}

/** Wrap signed angular delta into [-pi, pi]. */
function wrapSignedAngleRad(rad: number): number {
  let d = rad % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Pure-TS guard determining when a static stance pin should release & replant
 * onto the rotated stance target (preventing crossed idle legs on in-place turns
 * or stale pins left behind after large drifts/teleports).
 */
export function evaluateStancePinReanchor(
  pinState: ContactPinState,
  targetWorld: Vec3,
  pinLocalPos: Vec3,
  bodyYawDeltaRad: number,
  side: 'left' | 'right',
  checkMidline: boolean = true,
  maxDriftM: number = DEFAULT_STANCE_PIN_MAX_DRIFT_M,
  maxYawDeltaRad: number = DEFAULT_STANCE_PIN_MAX_YAW_DELTA_RAD,
  out: StancePinReanchorResult = {
    shouldReanchor: false,
    reason: 'none',
    driftM: 0,
    absYawDeltaRad: 0,
  }
): StancePinReanchorResult {
  const driftM = Math.hypot(
    pinState.anchorWorldPos.x - finiteOr(targetWorld.x, pinState.anchorWorldPos.x),
    pinState.anchorWorldPos.y - finiteOr(targetWorld.y, pinState.anchorWorldPos.y),
    pinState.anchorWorldPos.z - finiteOr(targetWorld.z, pinState.anchorWorldPos.z)
  );
  const absYawDeltaRad = Math.abs(wrapSignedAngleRad(finiteOr(bodyYawDeltaRad, 0)));
  out.driftM = driftM;
  out.absYawDeltaRad = absYawDeltaRad;

  if (!pinState.initialized || !pinState.isPinned) {
    out.shouldReanchor = false;
    out.reason = 'none';
    return out;
  }

  if (
    checkMidline &&
    ((side === 'left' && pinLocalPos.x > STANCE_PIN_LEFT_MIDLINE_X) ||
      (side === 'right' && pinLocalPos.x < STANCE_PIN_RIGHT_MIDLINE_X))
  ) {
    out.shouldReanchor = true;
    out.reason = 'midline_cross';
    return out;
  }

  if (Number.isFinite(maxDriftM) && driftM > maxDriftM) {
    out.shouldReanchor = true;
    out.reason = 'drift';
    return out;
  }

  if (Number.isFinite(maxYawDeltaRad) && absYawDeltaRad > maxYawDeltaRad) {
    out.shouldReanchor = true;
    out.reason = 'yaw_turn';
    return out;
  }

  out.shouldReanchor = false;
  out.reason = 'none';
  return out;
}

export function stepContactPinning(
  pinState: ContactPinState,
  targetWorld: Vec3,
  contactActive: boolean,
  dt: number,
  followMovingAnchor: boolean = false,
  releaseRate: number = 14.0,
  maxAnchorDriftM: number = Infinity
): ContactPinState {
  const safeDt = clamp(finiteOr(dt, 0), 0, 0.25);
  const safeRate = Math.max(1.0, finiteOr(releaseRate, 14.0));
  const tx = finiteOr(targetWorld.x, pinState.worldPos.x);
  const ty = finiteOr(targetWorld.y, pinState.worldPos.y);
  const tz = finiteOr(targetWorld.z, pinState.worldPos.z);

  if (!pinState.initialized) {
    setVec3(pinState.worldPos, tx, ty, tz);
    setVec3(pinState.anchorWorldPos, tx, ty, tz);
    pinState.contactLock = contactActive ? 1 : 0;
    pinState.isPinned = contactActive;
    pinState.lastAlpha = contactActive ? 1 : 0;
    pinState.maxLockedDriftM = 0;
    pinState.initialized = true;
    return pinState;
  }

  if (contactActive) {
    const anchorTargetDrift = Math.hypot(
      pinState.anchorWorldPos.x - tx,
      pinState.anchorWorldPos.y - ty,
      pinState.anchorWorldPos.z - tz
    );
    const exceedMaxDrift =
      pinState.isPinned &&
      !followMovingAnchor &&
      Number.isFinite(maxAnchorDriftM) &&
      anchorTargetDrift > maxAnchorDriftM;
    if (!pinState.isPinned || exceedMaxDrift) {
      // Fresh touchdown / grab onset / drift re-anchor: instant hard lock (alpha = 1)!
      setVec3(pinState.anchorWorldPos, tx, ty, tz);
      setVec3(pinState.worldPos, tx, ty, tz);
      pinState.maxLockedDriftM = 0;
    } else if (followMovingAnchor) {
      // Moving contact (e.g. swinging vine / moving handhold): track target at alpha = 1
      setVec3(pinState.anchorWorldPos, tx, ty, tz);
      setVec3(pinState.worldPos, tx, ty, tz);
    } else {
      // Static stance pin: measure drift against anchor (strictly 0.0!) and enforce lock
      const prevX = pinState.worldPos.x;
      const prevY = pinState.worldPos.y;
      const prevZ = pinState.worldPos.z;
      setVec3(
        pinState.worldPos,
        pinState.anchorWorldPos.x,
        pinState.anchorWorldPos.y,
        pinState.anchorWorldPos.z
      );
      const drift = Math.hypot(
        pinState.worldPos.x - prevX,
        pinState.worldPos.y - prevY,
        pinState.worldPos.z - prevZ
      );
      if (drift > pinState.maxLockedDriftM) {
        pinState.maxLockedDriftM = drift;
      }
    }
    pinState.contactLock = 1;
    pinState.isPinned = true;
    pinState.lastAlpha = 1;
    return pinState;
  }

  // Swing / released state: smooth eased release toward targetWorld
  pinState.isPinned = false;
  if (safeDt <= 0) {
    pinState.lastAlpha = 0;
    return pinState;
  }

  pinState.contactLock = pinState.contactLock * Math.exp(-safeRate * safeDt);
  if (pinState.contactLock < 1e-4) {
    pinState.contactLock = 0;
  }
  const releaseProgress = 1 - pinState.contactLock;
  const baseBlend = 1 - Math.exp(-(safeRate * 1.35) * safeDt);
  const easedAlpha = clamp(baseBlend * (0.25 + 0.75 * releaseProgress), 0, 1);

  pinState.worldPos.x += (tx - pinState.worldPos.x) * easedAlpha;
  pinState.worldPos.y += (ty - pinState.worldPos.y) * easedAlpha;
  pinState.worldPos.z += (tz - pinState.worldPos.z) * easedAlpha;
  pinState.lastAlpha = easedAlpha;
  return pinState;
}

/** Resets a contact pin state cleanly (e.g. teleport / respawn / mode swap). */
export function resetContactPinState(pinState: ContactPinState, pos: Vec3): void {
  copyVec3(pinState.worldPos, pos);
  copyVec3(pinState.anchorWorldPos, pos);
  pinState.contactLock = 0;
  pinState.isPinned = false;
  pinState.lastAlpha = 0;
  pinState.maxLockedDriftM = 0;
  pinState.initialized = true;
}

// ── Slope Pelvis Drop & Ankle Surface Alignment ──────────────────────

function clampNormalToSlope(
  outNormal: Vec3,
  srcNormal: Vec3,
  maxSlopeRad: number
): { rawDeg: number; clampedDeg: number; clamped: boolean } {
  normalizeInto(outNormal, srcNormal, DEFAULT_UP);
  // Ensure normal faces upward hemisphere
  if (outNormal.y < 0) {
    outNormal.x = -outNormal.x;
    outNormal.y = -outNormal.y;
    outNormal.z = -outNormal.z;
  }
  const cosAngle = clamp(outNormal.y, -1, 1);
  const rawAngle = Math.acos(cosAngle);
  if (rawAngle <= maxSlopeRad || rawAngle < 1e-6) {
    return {
      rawDeg: rawAngle * RAD_TO_DEG,
      clampedDeg: rawAngle * RAD_TO_DEG,
      clamped: false,
    };
  }
  const horizLen = Math.hypot(outNormal.x, outNormal.z);
  if (horizLen < 1e-6) {
    setVec3(outNormal, 0, 1, 0);
    return { rawDeg: 0, clampedDeg: 0, clamped: false };
  }
  const sinC = Math.sin(maxSlopeRad);
  const cosC = Math.cos(maxSlopeRad);
  const scaleH = sinC / horizLen;
  outNormal.x *= scaleH;
  outNormal.y = cosC;
  outNormal.z *= scaleH;
  return {
    rawDeg: rawAngle * RAD_TO_DEG,
    clampedDeg: maxSlopeRad * RAD_TO_DEG,
    clamped: true,
  };
}

/**
 * Drops pelvis height to `min(footL.y, footR.y)` on sloped or uneven terrain so the
 * downhill leg never floats or hyperextends, and computes surface-aligned ankle angles
 * strictly bounded by `maxSlopeDeg` and anatomical ankle ROM.
 *
 * Pass a reusable `out` result in hot loops for strict zero-GC execution.
 */
export function computeSlopePelvisAndAnkles(
  footL: Vec3,
  footR: Vec3,
  normalL: Vec3,
  normalR: Vec3,
  maxSlopeDeg: number = 35,
  out: SlopePelvisAnkleResult = createSlopePelvisAnkleResult(),
  nominalPelvisHeight: number = PILOT_RIG_METRICS.nominalPelvisHeight,
  ankleHeight: number = PILOT_RIG_METRICS.ankleHeight
): SlopePelvisAnkleResult {
  const safeMaxDeg = clamp(finiteOr(maxSlopeDeg, 35), 0, 75);
  const maxSlopeRad = safeMaxDeg * DEG_TO_RAD;
  const safeNomPelvis = Math.max(0.25, finiteOr(nominalPelvisHeight, PILOT_RIG_METRICS.nominalPelvisHeight));
  const safeAnkleH = Math.max(0.02, finiteOr(ankleHeight, PILOT_RIG_METRICS.ankleHeight));

  const lx = finiteOr(footL.x, -PILOT_RIG_METRICS.hipHalfW);
  const ly = finiteOr(footL.y, 0);
  const lz = finiteOr(footL.z, 0);
  const rx = finiteOr(footR.x, PILOT_RIG_METRICS.hipHalfW);
  const ry = finiteOr(footR.y, 0);
  const rz = finiteOr(footR.z, 0);

  copyVec3(sNormalL, normalL);
  copyVec3(sNormalR, normalR);
  const slopeL = clampNormalToSlope(sClampedNL, sNormalL, maxSlopeRad);
  const slopeR = clampNormalToSlope(sClampedNR, sNormalR, maxSlopeRad);

  const minFootY = Math.min(ly, ry);
  const maxFootY = Math.max(ly, ry);
  const meanFootY = 0.5 * (ly + ry);

  // Drop pelvis strictly to min(footL.y, footR.y)
  out.pelvisBaseY = minFootY;
  out.pelvisY = minFootY + safeNomPelvis;
  out.pelvisDropFromMeanY = minFootY - meanFootY;
  out.footHeightDeltaY = maxFootY - minFootY;

  out.rawSlopeDegL = slopeL.rawDeg;
  out.rawSlopeDegR = slopeR.rawDeg;
  out.clampedSlopeDegL = slopeL.clampedDeg;
  out.clampedSlopeDegR = slopeR.clampedDeg;
  out.slopeClamped = slopeL.clamped || slopeR.clamped;

  // Surface-aligned ankle pitch & roll (facing -Z, +Y up, +X right)
  const rawPitchL = Math.atan2(sClampedNL.z, Math.max(1e-4, sClampedNL.y));
  const rawRollL = Math.atan2(-sClampedNL.x, Math.max(1e-4, sClampedNL.y));
  const rawPitchR = Math.atan2(sClampedNR.z, Math.max(1e-4, sClampedNR.y));
  const rawRollR = Math.atan2(-sClampedNR.x, Math.max(1e-4, sClampedNR.y));

  out.ankleAnglesL.pitchRad = rawPitchL;
  out.ankleAnglesL.rollRad = rawRollL;
  out.ankleAnglesL.yawRad = 0;
  clampAnkleAngles(out.ankleAnglesL, out.ankleAnglesL, -1);

  out.ankleAnglesR.pitchRad = rawPitchR;
  out.ankleAnglesR.rollRad = rawRollR;
  out.ankleAnglesR.yawRad = 0;
  clampAnkleAngles(out.ankleAnglesR, out.ankleAnglesR, 1);

  // Position ankle centers above foot sole contacts along clamped terrain normals
  out.ankleTargetL.x = lx + sClampedNL.x * safeAnkleH;
  out.ankleTargetL.y = ly + sClampedNL.y * safeAnkleH;
  out.ankleTargetL.z = lz + sClampedNL.z * safeAnkleH;

  out.ankleTargetR.x = rx + sClampedNR.x * safeAnkleH;
  out.ankleTargetR.y = ry + sClampedNR.y * safeAnkleH;
  out.ankleTargetR.z = rz + sClampedNR.z * safeAnkleH;

  // Subtle pelvis tilt matching average surface slope (clamped gently for upright posture)
  const avgPitch = 0.5 * (out.ankleAnglesL.pitchRad + out.ankleAnglesR.pitchRad);
  const avgRoll = 0.5 * (out.ankleAnglesL.rollRad + out.ankleAnglesR.rollRad);
  out.pelvisTiltPitchRad = clamp(avgPitch * 0.2, -10 * DEG_TO_RAD, 10 * DEG_TO_RAD);
  out.pelvisTiltRollRad = clamp(avgRoll * 0.25, -10 * DEG_TO_RAD, 10 * DEG_TO_RAD);

  return out;
}

// ── Forefoot / 3-Rocker Toe-Roll Helper ──────────────────────────────

/**
 * Evaluates human 3-rocker forefoot/toe-roll kinematics across normalized stance
 * progress `stanceU ∈ [0, 1]`:
 * - `[0.00..0.22]` Heel-strike rocker: toes pitched UP (+dorsiflexion), pivots on heel
 * - `[0.22..0.55]` Midstance: sole flat on ground, zero lift
 * - `[0.55..1.00]` Forefoot / toe-off rocker: heel lifts cleanly, MTP toes dorsiflex up
 *   while ball-of-foot stays planted (zero floor clipping!).
 */
export function computeForefootToeRoll(
  out: ForefootToeRollResult,
  stanceU: number,
  footGroundPos: Vec3,
  peakHeelStrikeDeg: number = 18,
  peakToeOffDeg: number = 34,
  ankleHeight: number = PILOT_RIG_METRICS.ankleHeight,
  heelBack: number = PILOT_RIG_METRICS.footHeelBack,
  ballFwd: number = PILOT_RIG_METRICS.footBallFwd
): ForefootToeRollResult {
  const u = clamp(finiteOr(stanceU, 0.5), 0, 1);
  const heelRadMax = clamp(finiteOr(peakHeelStrikeDeg, 18), 0, ANATOMICAL_ROM_DEG.ankleDorsiflexMax) * DEG_TO_RAD;
  const toeRadMax = clamp(finiteOr(peakToeOffDeg, 34), 0, ANATOMICAL_ROM_DEG.toeExtensionMax) * DEG_TO_RAD;
  const safeAnkleH = Math.max(0.02, finiteOr(ankleHeight, PILOT_RIG_METRICS.ankleHeight));
  const safeHeel = Math.max(0.02, finiteOr(heelBack, PILOT_RIG_METRICS.footHeelBack));
  const safeBall = Math.max(0.02, finiteOr(ballFwd, PILOT_RIG_METRICS.footBallFwd));

  out.stanceU = u;

  // Smooth C1 rocker weights summing naturally across the stance phase
  const heelW = 1 - smoothRange(0.02, 0.24, u);
  const toeW = smoothRange(0.54, 0.96, u);
  const flatW = clamp(1 - Math.max(heelW, toeW), 0, 1);

  out.heelWeight = heelW;
  out.toeOffWeight = toeW;
  out.flatWeight = flatW;

  // Pitch: +angle raises toes (heel strike), -angle raises heel (toe-off)
  const heelPitch = heelW * heelRadMax;
  const toePitch = -toeW * toeRadMax;
  out.footPitchRad = heelPitch + toePitch;

  // MTP toe dorsiflexion stays 0 on heel/flat, matches boot nose-down angle during toe-off
  out.toeExtensionRad = clamp(toeW * toeRadMax, 0, ANATOMICAL_ROM_RAD.toeExtensionMax);

  // Rigid-body ankle height & Z shift ensuring sole contact pivot never dips below y = groundY
  if (out.footPitchRad > 1e-5) {
    // Pivoting around heel at local (0, -ankleHeight, +heelBack)
    const a = out.footPitchRad;
    const rotatedY = safeAnkleH * Math.cos(a) + safeHeel * Math.sin(a);
    const rotatedZ = safeAnkleH * Math.sin(a) - safeHeel * Math.cos(a);
    out.pivotOffsetZ = safeHeel;
    out.ankleLiftY = Math.max(0, rotatedY - safeAnkleH);
    out.ankleShiftZ = rotatedZ + safeHeel;
  } else if (out.footPitchRad < -1e-5) {
    // Pivoting around ball-of-foot at local (0, -ankleHeight, -ballFwd)
    const b = -out.footPitchRad;
    const rotatedY = safeAnkleH * Math.cos(b) + safeBall * Math.sin(b);
    const rotatedZ = -safeAnkleH * Math.sin(b) + safeBall * Math.cos(b);
    out.pivotOffsetZ = -safeBall;
    out.ankleLiftY = Math.max(0, rotatedY - safeAnkleH);
    out.ankleShiftZ = rotatedZ - safeBall;
  } else {
    out.pivotOffsetZ = 0;
    out.ankleLiftY = 0;
    out.ankleShiftZ = 0;
  }

  out.ankleWorldPos.x = finiteOr(footGroundPos.x, 0);
  out.ankleWorldPos.y = finiteOr(footGroundPos.y, 0) + safeAnkleH + out.ankleLiftY;
  out.ankleWorldPos.z = finiteOr(footGroundPos.z, 0) + out.ankleShiftZ;

  return out;
}
