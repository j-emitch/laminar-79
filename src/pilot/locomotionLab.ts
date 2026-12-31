/**
 * Deterministic Animation & Locomotion Lab evaluating the pilot animation stack
 * (`gaitBiomechanics`, `pilotIkRig`, `secondaryPhysics`, `expressiveMotion`)
 * across all 14 locomotion regimes.
 *
 * Pure TypeScript — zero Three.js, zero DOM, zero wall-clock or random calls.
 * Produces a deterministic, structured JSON scorecard consumable by headless
 * Playwright checks, Blind Graders, and Vitest regression tests.
 */

import {
  GAIT_GRAVITY_REF_MPS2,
  createEmptyGaitFrame,
  createEmptyGaitParams,
  evaluateGaitFrame,
  getGaitRegimeParams,
  type GaitFrame,
  type GaitParams,
  type GaitRegime,
} from './gaitBiomechanics';
import {
  ANATOMICAL_ROM_RAD,
  ELBOW_IK_LIMITS,
  KNEE_IK_LIMITS,
  PILOT_RIG_METRICS,
  computeForefootToeRoll,
  computeSlopePelvisAndAnkles,
  createContactPinState,
  createForefootToeRollResult,
  createLimitedTwoBoneIKResult,
  createSlopePelvisAnkleResult,
  createSpineSplitResult,
  resetContactPinState,
  solveLimitedTwoBoneIK,
  splitSpineCounterRotation,
  stepContactPinning,
  type ContactPinState,
  type LimitedTwoBoneIKResult,
  type Vec3,
} from './pilotIkRig';
import {
  DEFAULT_PILOT_ANCHORS,
  DEFAULT_PILOT_BACKPACK_AABB,
  DEFAULT_PILOT_TORSO_CAPSULE,
  SECONDARY_CHAIN_NAMES,
  computeChainMaxSegmentError,
  createPilotSecondaryState,
  isChainFinite,
  isPointInsideAABB,
  readChainNode,
  resetPilotSecondaryState,
  stepPilotSecondaryPhysics,
  type SecondaryChainName,
} from './secondaryPhysics';
import {
  COLD_SHIVER_THRESHOLD_C,
  DUST_VISOR_THRESHOLD,
  SLOPE_BRACE_MIN_DEG,
  createExpressiveMotionOutput,
  createExpressiveMotionState,
  resetExpressiveMotionState,
  stepExpressiveMotion,
  triggerLandingImpact,
  triggerPivotChoreography,
} from './expressiveMotion';

import {
  ON_FOOT_FIXED_DT,
  createOnFootLocomotionAux,
  stepOnFootLocomotion,
} from '../sim/onFootLocomotion';
import {
  createEmptyOnFootControl,
  createEmptyOnFootState,
} from '../sim/vehicleMode';
import {
  createParkourOutput,
  createParkourState,
  stepParkour,
} from '../sim/parkourEngine';
import { buildCalibrationCourse } from '../sim/surface/parkourCoursesA';
import { buildVelvetShearCourse } from '../sim/surface/parkourCoursesB';
import {
  ON_FOOT_BASE_FOV_DEG,
  ON_FOOT_MAX_FOV_DEG,
} from '../cockpit/headKinematics';
import {
  FOREARM_BOT_RADIUS_M,
  FOREARM_TOP_RADIUS_M,
  FOREARM_Z_SCALE,
  FP_EYE_DOWN_DROP_M,
  FP_EYE_DOWN_FORWARD_SHIFT_M,
  FP_EYE_OFFSET_X,
  FP_EYE_OFFSET_Y,
  FP_EYE_OFFSET_Z,
  FP_EYE_SLIDE_EXTRA_FWD_M,
  FP_EYE_STEEP_DOWN_END_RAD,
  FP_EYE_STEEP_DOWN_EXTRA_FWD_M,
  FP_EYE_STEEP_DOWN_START_RAD,
  ON_FOOT_NEAR_PLANE_M,
  SCARF_BASE_WIDTH_M,
  SCARF_TIP_WIDTH_M,
  SCARF_VERT_COUNT,
  SCARF_VERT_START,
  evalScarfTwistRad,
} from './pilotConstants';

// ── Constants & Canonical Regime List ────────────────────────────────

export const LOCOMOTION_LAB_SCHEMA_VERSION = '1.0.0';
export const DEFAULT_LAB_SAMPLE_RATE_HZ = 120;
export const DEFAULT_NEAR_PLANE_M = ON_FOOT_NEAR_PLANE_M;
export const DEFAULT_EYE_CLEARANCE_MARGIN_M = 0.04;
export const DEFAULT_EYE_LOCAL_OFFSET: Readonly<Vec3> = {
  x: FP_EYE_OFFSET_X,
  y: FP_EYE_OFFSET_Y,
  z: FP_EYE_OFFSET_Z,
};
export const DEFAULT_EYE_PITCH_FORWARD_SHIFT_M = FP_EYE_DOWN_FORWARD_SHIFT_M;
export const DEFAULT_EYE_STEEP_DOWN_START_RAD = FP_EYE_STEEP_DOWN_START_RAD;
export const DEFAULT_EYE_STEEP_DOWN_END_RAD = FP_EYE_STEEP_DOWN_END_RAD;
export const DEFAULT_EYE_STEEP_DOWN_EXTRA_FWD_M = FP_EYE_STEEP_DOWN_EXTRA_FWD_M;
export const DEFAULT_EYE_PITCH_MIN_DEG = -82;
export const DEFAULT_EYE_PITCH_MAX_DEG = 82;
export const DEFAULT_GUST_SPEED_MS = 35;
export const DEFAULT_DROP_IMPULSE_MS = 12;

/** Matches pilot3dModel.ts steep-downward look pitch extra forward shift for clear boot sightlines. */
export function computeEyeSteepDownExtraShiftM(pitchRad: number): number {
  if (!Number.isFinite(pitchRad) || pitchRad >= -DEFAULT_EYE_STEEP_DOWN_START_RAD) return 0;
  const t = Math.max(
    0,
    Math.min(
      1,
      (-pitchRad - DEFAULT_EYE_STEEP_DOWN_START_RAD) /
        (DEFAULT_EYE_STEEP_DOWN_END_RAD - DEFAULT_EYE_STEEP_DOWN_START_RAD)
    )
  );
  return t * t * (3 - 2 * t) * DEFAULT_EYE_STEEP_DOWN_EXTRA_FWD_M;
}

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ROM_EPS_RAD = 1e-4;

export const LAB_REGIME_IDS = [
  'walk',
  'jog',
  'sprint',
  'crouch',
  'slide',
  'wall_run_l',
  'wall_run_r',
  'wall_climb',
  'vault',
  'mantle',
  'skill_roll',
  'wade',
  'swim',
  'turn_pivot',
] as const;

export type LabRegimeId = (typeof LAB_REGIME_IDS)[number];

export type LabContactPlane = 'ground' | 'wall_left' | 'wall_right' | 'wall_front' | 'water' | 'none';

export interface LabRegimeSpec {
  id: LabRegimeId;
  gaitRegime: GaitRegime;
  isCyclic: boolean;
  contactPlane: LabContactPlane;
  nominalSpeedMs: number;
  stanceLockActive: boolean;
  groundGapChecked: boolean;
  grounded: boolean;
  crouching: boolean;
  sliding: boolean;
  wallRunning: boolean;
  slopeDeg: number;
  yawRateRadSec: number;
  cycles: number;
  landingVy?: number;
  triggerPivot?: boolean;
  dustIntensity?: number;
  tempC?: number;
}

export const LAB_REGIME_SPECS: Readonly<Record<LabRegimeId, LabRegimeSpec>> = {
  walk: {
    id: 'walk',
    gaitRegime: 'walk',
    isCyclic: true,
    contactPlane: 'ground',
    nominalSpeedMs: 1.5,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  jog: {
    id: 'jog',
    gaitRegime: 'jog',
    isCyclic: true,
    contactPlane: 'ground',
    nominalSpeedMs: 4.2,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  sprint: {
    id: 'sprint',
    gaitRegime: 'sprint',
    isCyclic: true,
    contactPlane: 'ground',
    nominalSpeedMs: 8.8,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  crouch: {
    id: 'crouch',
    gaitRegime: 'crouch',
    isCyclic: true,
    contactPlane: 'ground',
    nominalSpeedMs: 1.8,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: true,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  slide: {
    id: 'slide',
    gaitRegime: 'slide',
    isCyclic: false,
    contactPlane: 'ground',
    nominalSpeedMs: 8.2,
    stanceLockActive: false,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: true,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 1,
  },
  wall_run_l: {
    id: 'wall_run_l',
    gaitRegime: 'wall_run_left',
    isCyclic: false,
    contactPlane: 'wall_left',
    nominalSpeedMs: 8.6,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: true,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  wall_run_r: {
    id: 'wall_run_r',
    gaitRegime: 'wall_run_right',
    isCyclic: false,
    contactPlane: 'wall_right',
    nominalSpeedMs: 8.6,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: true,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  wall_climb: {
    id: 'wall_climb',
    gaitRegime: 'wall_climb',
    isCyclic: false,
    contactPlane: 'wall_front',
    nominalSpeedMs: 3.4,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: true,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  vault: {
    id: 'vault',
    gaitRegime: 'vault',
    isCyclic: false,
    contactPlane: 'none',
    nominalSpeedMs: 8.4,
    stanceLockActive: false,
    groundGapChecked: false,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 1,
  },
  mantle: {
    id: 'mantle',
    gaitRegime: 'mantle',
    isCyclic: false,
    contactPlane: 'none',
    nominalSpeedMs: 2.4,
    stanceLockActive: false,
    groundGapChecked: false,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 1,
  },
  skill_roll: {
    id: 'skill_roll',
    gaitRegime: 'skill_roll',
    isCyclic: false,
    contactPlane: 'ground',
    nominalSpeedMs: 7.6,
    stanceLockActive: false,
    groundGapChecked: true,
    grounded: true,
    crouching: true,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 1,
    landingVy: -9.5,
  },
  wade: {
    id: 'wade',
    gaitRegime: 'wade',
    isCyclic: true,
    contactPlane: 'ground',
    nominalSpeedMs: 2.0,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  swim: {
    id: 'swim',
    gaitRegime: 'swim',
    isCyclic: true,
    contactPlane: 'water',
    nominalSpeedMs: 3.2,
    stanceLockActive: false,
    groundGapChecked: false,
    grounded: false,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 0,
    cycles: 2,
  },
  turn_pivot: {
    id: 'turn_pivot',
    gaitRegime: 'walk',
    isCyclic: false,
    contactPlane: 'ground',
    nominalSpeedMs: 5.8,
    stanceLockActive: true,
    groundGapChecked: true,
    grounded: true,
    crouching: false,
    sliding: false,
    wallRunning: false,
    slopeDeg: 0,
    yawRateRadSec: 4.5,
    cycles: 1,
    triggerPivot: true,
  },
};

// ── Thresholds, Config & Scorecard Types ─────────────────────────────

export interface LocomotionLabThresholds {
  /** Max allowed horizontal foot displacement during stance lock (strictly `<`, default 0.015 m). */
  maxFootSlideM: number;
  /** Max allowed instantaneous foot skate speed during stance lock (strictly `<`, default 0.35 m/s). */
  maxSkateSpeedMs: number;
  /** Max allowed vertical/normal gap between sole and contact plane when grounded (`<=`, default 0.04 m). */
  maxGroundedSoleGapM: number;
  /** Max allowed segment length deviation (`<=`, default 0.001 m = ±1 mm). */
  boneLengthToleranceM: number;
  /** Max allowed joint angular velocity across 120 Hz frames (`<=`, default 24 rad/s). */
  maxJointAngularVelRadS: number;
  /** Max allowed C0 value discontinuity at cyclic loop seam (`phase = 0` vs `2π`). */
  c1PosTolerance: number;
  /** Max allowed C1 first-derivative discontinuity at cyclic loop seam (`phase = 0` vs `2π`). */
  c1DerivTolerance: number;
  /** Max allowed secondary-physics segment-length error under gust/drop (`<=`, default 0.012 m). */
  maxSecondarySegmentErrorM: number;
  /** Max allowed dual-pinned O2 hose endpoint drift (`<=`, default 0.002 m). */
  maxO2EndpointErrorM: number;
  /** Max allowed node excursion radius from its root anchor under 35 m/s gust (`<=`, default 1.2 m). */
  maxSecondaryExcursionM: number;
  /** Minimum extra clearance above `nearPlane` for 1P eye-to-body mesh (`>`, default 0.04 m). */
  eyeClearanceMarginM: number;
}

export const DEFAULT_LAB_THRESHOLDS: Readonly<LocomotionLabThresholds> = {
  maxFootSlideM: 0.015,
  maxSkateSpeedMs: 0.35,
  maxGroundedSoleGapM: 0.04,
  boneLengthToleranceM: 0.001,
  maxJointAngularVelRadS: 24.0,
  c1PosTolerance: 0.005,
  c1DerivTolerance: 0.08,
  maxSecondarySegmentErrorM: 0.012,
  maxO2EndpointErrorM: 0.002,
  maxSecondaryExcursionM: 1.2,
  eyeClearanceMarginM: DEFAULT_EYE_CLEARANCE_MARGIN_M,
};

export interface LabCheckResult {
  passed: boolean;
  measured: number;
  limit: number;
  unit: string;
  detail?: string;
}

export interface LabRomViolation {
  regime: LabRegimeId;
  frame: number;
  joint: string;
  angleRad: number;
  minRad: number;
  maxRad: number;
}

export interface LabFailureEntry {
  scope: string;
  check: string;
  measured: number;
  limit: number;
  unit: string;
  message: string;
}

export interface RegimeLabReport {
  id: LabRegimeId;
  gaitRegime: GaitRegime;
  isCyclic: boolean;
  contactPlane: LabContactPlane;
  sampleCount: number;
  cadenceHz: number;
  strideLengthM: number;
  dutyFactor: number;
  travelSpeedMs: number;
  minPelvisYM: number;
  maxPelvisYM: number;
  passed: boolean;
  maxFootSlideM: number;
  maxSkateSpeedMs: number;
  maxGroundedSoleGapM: number;
  maxBoneLengthErrorM: number;
  maxJointAngularVelRadS: number;
  worstAngularJoint: string;
  romViolationCount: number;
  c1PosError: number;
  c1DerivError: number;
  c1WorstChannel: string;
  nanCount: number;
  checks: {
    footSlide: LabCheckResult;
    skateSpeed: LabCheckResult;
    groundedSoleGap: LabCheckResult;
    boneLength: LabCheckResult;
    angularVelocity: LabCheckResult;
    romCompliance: LabCheckResult;
    c1LoopContinuity: LabCheckResult;
    finiteOutputs: LabCheckResult;
  };
}

export interface SecondaryChainLabMetrics {
  name: SecondaryChainName;
  finite: boolean;
  maxSegmentErrorM: number;
  maxExcursionM: number;
  maxNodeSpeedMs: number;
  endpointDriftStartM: number;
  endpointDriftEndM: number;
  droopPelagiaM: number;
  droopAureliaM: number;
  droopSaharaM: number;
}

export interface SecondaryPhysicsLabReport {
  passed: boolean;
  gustWindMs: number;
  dropImpulseMs: number;
  allFinite: boolean;
  maxSegmentErrorM: number;
  maxO2EndpointErrorM: number;
  maxExcursionM: number;
  backpackViolations: number;
  postGustEnergyRatio: number;
  gravityDroopOrdered: boolean;
  chains: SecondaryChainLabMetrics[];
  checks: {
    finiteUnderStress: LabCheckResult;
    segmentStability: LabCheckResult;
    o2DualPinExactness: LabCheckResult;
    noExplosion: LabCheckResult;
    backpackCollider: LabCheckResult;
    dampingRecovery: LabCheckResult;
  };
}

export type EyeClearancePoseId = 'standing' | 'crouch' | 'slide' | 'skill_roll';

export interface EyeClearanceSample {
  pitchDeg: number;
  minClearanceM: number;
  closestPart: string;
}

export interface EyeClearancePoseReport {
  pose: EyeClearancePoseId;
  spinePitchDeg: number;
  passed: boolean;
  minClearanceM: number;
  worstPitchDeg: number;
  closestPart: string;
}

export interface EyeClearanceLabReport {
  passed: boolean;
  nearPlaneM: number;
  requiredClearanceM: number;
  hoseHiddenIn1P: boolean;
  pitchMinDeg: number;
  pitchMaxDeg: number;
  sampleCount: number;
  minClearanceM: number;
  worstPitchDeg: number;
  worstPose: EyeClearancePoseId;
  closestPart: string;
  poses: EyeClearancePoseReport[];
  samples: EyeClearanceSample[];
}

export interface ExpressiveLabReport {
  passed: boolean;
  allFinite: boolean;
  pivotTriggered: boolean;
  pivotMaxPelvisDropM: number;
  slopeBraceTriggered: boolean;
  visorShieldTriggered: boolean;
  coldShiverTriggered: boolean;
  landingSquatScaledWithGravity: boolean;
  slopePelvisDropVerified: boolean;
}

export interface LocomotionLabCheckAggregates {
  maxFootSlideM: number;
  maxSkateSpeedMs: number;
  maxGroundedSoleGapM: number;
  maxBoneLengthErrorM: number;
  maxJointAngularVelRadS: number;
  totalRomViolations: number;
  maxC1PosError: number;
  maxC1DerivError: number;
  maxSecondarySegmentErrorM: number;
  maxO2EndpointErrorM: number;
  minEyeClearanceM: number;
}

export interface LocomotionLabConfigSnapshot {
  sampleRateHz: number;
  dtSec: number;
  gravityMs2: number;
  nearPlaneM: number;
  eyePitchMinDeg: number;
  eyePitchMaxDeg: number;
  gustWindMs: number;
  dropImpulseMs: number;
  regimes: LabRegimeId[];
  thresholds: LocomotionLabThresholds;
}

export interface RealRigChecksSummary {
  passed: boolean;
  totalDrawables: number;
  maxBoneLengthErrorM: number;
  handRegrabErrorM: number;
  handTargetIkPassed?: boolean;
  maxHandTargetIkErrorM?: number;
  vineRopeChordMaxDistM?: number;
  vineEyeMinClearanceM?: number;
  vineMaxWidthPct?: number;
  vineMaxWidthApexPct?: number;
  vineMaxWidthPitch22Pct?: number;
  vineMinElbowDeg?: number;
  vinePalmTowardRopeDot?: number;
  vineOuterPalmDotMin?: number;
  vineCircumThumbDotMin?: number;
  vineCircumFingerUpMax?: number;
  vineMinWristSepM?: number;
  vineHandOverlapCount?: number;
  vineMinHandToOppForeM?: number;
  vineMinHandToOppForeSurfaceM?: number;
  stationaryCrouchSymmetryPassed?: boolean;
  vineThumbUpValid?: boolean;
  vineMinThumbUpDotL?: number;
  vineMinThumbUpDotR?: number;
  vineFingerMinDistM?: number;
  vineFingerMaxDistM?: number;
  vineFingerCoreClearMinM?: number;
  vineLiveConvergeErr60msM?: number;
  vineLivePreWarmAirTicks?: number;
  vineLivePreWarmSprintTicks?: number;
  vineHandsInFrontOfRope?: boolean;
  vineHandsMinYNdc?: number;
  vineHandsMaxYNdc?: number;
  wallRunPalmDot?: number;
  wallRunThumbValid?: boolean;
  wallRunMinThumbDirDot?: number;
  wallRunMinThumbY?: number;
  wallRunMaxGap?: number;
  wallRunMaxPenetrationM?: number;
  wallRunHandInFov?: boolean;
  vaultPalmDownY?: number;
  speedVaultLiveMaxErrM?: number;
  speedVaultMinHandClearanceM?: number;
  speedVaultHandInFov?: boolean;
  speedVaultRightHandLowValid?: boolean;
  speedVaultRightHandMaxSpineY?: number;
  upperArmsVisibleIn1P?: boolean;
  handChiralityValid?: boolean;
  handChiralityDotL?: number;
  handChiralityDotR?: number;
  embodiedChiralityValid?: boolean;
  embodiedChiralityDotL?: number;
  embodiedChiralityDotR?: number;
  kongVaultDualPalmValid?: boolean;
  kongVaultPreReachRightTicks?: number;
  kongVaultMinPalmDownDot?: number;
  kongVaultMaxFingerCurlRad?: number;
  kongVaultMaxForePronAbsRad?: number;
  vineLiveArmKinematicsValid?: boolean;
  vineLiveMaxArmAngVelRadS?: number;
  vineLiveArmRomViolations?: number;
  hoseHiddenIn1P: boolean;
  secondaryHiddenIn1P: boolean;
  headShadowProxyCastShadow: boolean;
  minEyeClearanceM: number;
  eyeClearancePitchCount?: number;
  nearPlaneStraddlingTris?: number;
  frustumPoseCount?: number;
  liveSpeederFrustumPassed?: boolean;
  liveSpeederFrustumMinZM?: number;
  liveSpeederFrustumStraddlingTris?: number;
  chestContinuousRecessPassed?: boolean;
  shaderMacrosValid: boolean;
  independentIndexPivots: boolean;
  liveTreadmillPassed: boolean;
  trackedLiveJointCount?: number;
  liveWalkMaxSlideM: number;
  liveWalkMaxSkateMs: number;
  liveWalkMaxSoleGapM: number;
  liveJogMaxSlideM: number;
  liveJogMaxSkateMs: number;
  liveJogMaxSoleGapM: number;
  liveSprintMaxSlideM: number;
  liveSprintMaxSkateMs: number;
  liveSprintMaxSoleGapM: number;
  liveMaxKneeAngVelRadS?: number;
  liveMaxJointAngVelRadS?: number;
  liveWorstJoint?: string;
  liveRomViolations?: number;
  multiGravityTreadmillPassed?: boolean;
  pelagiaMaxSlideM?: number;
  pelagiaSprintMaxKneeAngVelRadS?: number;
  saharaMaxSlideM?: number;
  slope20MaxSlideM?: number;
  slope20SprintMaxSkateMs?: number;
  slope20SprintMaxSoleGapM?: number;
  slopeNeg20MaxSlideM?: number;
  slopeNeg20SprintMaxSoleGapM?: number;
  slideCrouchParityPassed?: boolean;
  slideEyeYM?: number;
  slideBootLZ?: number;
  slideEntry100msPassed?: boolean;
  slideEntry100msEyeYM?: number;
  slideEntry100msBootLYNdc?: number;
  slideScarfMinYM?: number;
  spineSplitPassed?: boolean;
  lumbarYawRad?: number;
  thoracicYawRad?: number;
  toeRollPassed?: boolean;
  maxToeOffPitchRad?: number;
  scannerPulseMonotonicPassed?: boolean;
  backpackViolations?: number;
  scarfEdgeViolations?: number;
  renderedScarfBackpackViolations?: number;
  scarfRootGapM?: number;
  scarfChevronViolations?: number;
  scarfRootVisibilityPassed?: boolean;
  scarfRootMinWidthXM?: number;
  swimStrokePassed?: boolean;
  swimStrokeRangeYM?: number;
  swimStrokeMaxAbsXM?: number;
  swimStrokeOppCorr?: number;
  swimStrokeRomViolations?: number;
  liveTransitionsPassed?: boolean;
  liveTransitionsMaxJointAngVelRadS?: number;
  liveTransitionsMaxPelvisStepM?: number;
  liveTransitionsMaxEyeStepM?: number;
  liveTransitionsWorstJoint?: string;
  liveTransitionsRomViolations?: number;
  idleYawTurnPassed: boolean;
  idleYawBootLLocalX: number;
  idleYawBootRLocalX: number;
  bootSightlinePassed: boolean;
  bootSightlineHits: {
    bootL: string;
    bootR: string;
    bootLBlockedByTorso: boolean;
    bootRBlockedByTorso: boolean;
  };
  slopeYawAlignedPassed: boolean;
  slopeYawMaxErrDeg: number;
}

export interface LocomotionLabReport {
  schemaVersion: string;
  labName: 'laminar-79-locomotion-lab';
  commit?: string;
  passed: boolean;
  score: number;
  config: LocomotionLabConfigSnapshot;
  summary: {
    totalRegimes: number;
    passedRegimes: number;
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    totalSamples: number;
    totalRomViolations: number;
  };
  aggregates: LocomotionLabCheckAggregates;
  regimes: RegimeLabReport[];
  secondaryPhysics: SecondaryPhysicsLabReport;
  eyeClearance: EyeClearanceLabReport;
  expressive: ExpressiveLabReport;
  realRigChecks?: RealRigChecksSummary;
  romViolations: LabRomViolation[];
  failures: LabFailureEntry[];
}

export interface RunLocomotionLabOptions {
  sampleRateHz?: number;
  gravityMs2?: number;
  nearPlaneM?: number;
  eyePitchMinDeg?: number;
  eyePitchMaxDeg?: number;
  eyePitchStepDeg?: number;
  /** Optional eye offset in `headPivot` local space (`pilot3dModel.ts`: head at y = 0.478). */
  eyeLocalOffset?: Readonly<Vec3>;
  /** Optional downward-pitch forward neck lean offset (m). */
  eyePitchForwardShiftM?: number;
  /** Optional flag indicating whether `pilot3d_o2_hose` is left visible in 1P (fails audit if true). */
  hoseMeshVisible?: boolean;
  /** Optional subset of 1P poses to audit (defaults to standing, crouch, slide, skill_roll). */
  eyePoses?: readonly EyeClearancePoseId[];
  gustWindMs?: number;
  dropImpulseMs?: number;
  regimes?: readonly LabRegimeId[];
  thresholds?: Partial<LocomotionLabThresholds>;
  /** Optional real-rig summary attached to the report without breaking pure-TS execution. */
  realRigChecks?: RealRigChecksSummary;
  /** Optional hook allowing tests to inject adversarial gait frames for validator verification. */
  gaitFrameModifier?: (regime: LabRegimeId, frameIndex: number, frame: GaitFrame) => void;
  /** Optional hook allowing tests to inject adversarial IK results for validator verification. */
  ikResultModifier?: (
    regime: LabRegimeId,
    limb: 'leftLeg' | 'rightLeg' | 'leftArm' | 'rightArm',
    frameIndex: number,
    res: LimitedTwoBoneIKResult
  ) => void;
  /** Optional hook allowing tests to override pinned foot positions to verify slide detection. */
  footPinModifier?: (regime: LabRegimeId, side: 'left' | 'right', frameIndex: number, pin: ContactPinState) => void;
  /** Optional hook allowing tests to override secondary-physics stress wind vector. */
  secondaryWindOverride?: Readonly<Vec3>;
}

// ── Math & Helper Utilities ──────────────────────────────────────────

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleRad(rad: number): number {
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

function angleDeltaAbs(a: number, b: number): number {
  return Math.abs(wrapAngleRad(b - a));
}

function dist3(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isVec3Finite(v: Readonly<Vec3>): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function roundMetric(v: number): number {
  if (!Number.isFinite(v)) return v;
  return Math.round(v * 1e6) / 1e6;
}

// ── 1P Eye-to-Body Mesh Clearance Evaluator ──────────────────────────
// Visible-only geometry envelopes copied from `src/pilot/pilot3dModel.ts` in `spinePivot` space:
// facing -Z, +Y up, +X right. Head/neck visual groups (`headVisualGroup`, `neckVisualGroup`)
// and `pilot3d_o2_hose` are expected to be hidden in 1P view.

interface BodyEllipsoidVolume {
  name: string;
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
}

interface BodyBoxVolume {
  name: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const PILOT_TORSO_VOLUMES: readonly BodyEllipsoidVolume[] = [
  // Torso lathe shell (max radius 0.205 * scale(1.13, 1.0, 0.72) centered near y = 0.28)
  { name: 'torso_shell', cx: 0, cy: 0.275, cz: 0, rx: 0.232, ry: 0.163, rz: 0.148 },
  // Left/right shoulder armor pads near SHOULDER_OFFSET_X = 0.232, SHOULDER_OFFSET_Y = 0.372
  { name: 'shoulder_pad_l', cx: -0.232, cy: 0.372, cz: 0, rx: 0.085, ry: 0.075, rz: 0.078 },
  { name: 'shoulder_pad_r', cx: 0.232, cy: 0.372, cz: 0, rx: 0.085, ry: 0.075, rz: 0.078 },
];

const PILOT_CHEST_BOX_VOLUMES: readonly BodyBoxVolume[] = [
  // Front contoured chest plate (z = -0.138, depth = 0.028, bevel = 0.012 -> front -0.150 / back -0.098)
  { name: 'chest_plate', minX: -0.155, maxX: 0.155, minY: 0.183, maxY: 0.393, minZ: -0.150, maxZ: -0.098 },
  // Chest life-support mini telemetry pack (center 0, 0.245, -0.158; size 0.142 x 0.092 x 0.038)
  { name: 'chest_box', minX: -0.071, maxX: 0.071, minY: 0.199, maxY: 0.291, minZ: -0.184, maxZ: -0.139 },
  // Dorsal backpack shell behind torso
  { name: 'backpack_shell', minX: -0.145, maxX: 0.145, minY: 0.09, maxY: 0.42, minZ: 0.115, maxZ: 0.235 },
];

// Bounds of `pilot3d_o2_hose` in `spinePivot` local space when improperly left visible in 1P
const PILOT_O2_HOSE_VOLUME: BodyBoxVolume = {
  name: 'pilot3d_o2_hose',
  minX: 0.054,
  maxX: 0.177,
  minY: 0.221,
  maxY: 0.550,
  minZ: -0.213,
  maxZ: -0.094,
};

export const DEFAULT_EYE_CLEARANCE_POSES: readonly EyeClearancePoseId[] = [
  'standing',
  'crouch',
  'slide',
  'skill_roll',
];

// Spine world pitch angles (deg) measured from `createPilot3DModel()` for each audited 1P pose
const EYE_CLEARANCE_POSE_SPINE_PITCH_DEG: Readonly<Record<EyeClearancePoseId, number>> = {
  standing: 0,
  crouch: -21.7,
  slide: 42.0,
  skill_roll: -72.4,
};

/** Conservative signed distance from point to axis-aligned box (negative = inside). */
function sdfPointToBox(px: number, py: number, pz: number, b: BodyBoxVolume): number {
  const dx = Math.max(b.minX - px, 0, px - b.maxX);
  const dy = Math.max(b.minY - py, 0, py - b.maxY);
  const dz = Math.max(b.minZ - pz, 0, pz - b.maxZ);
  if (dx > 0 || dy > 0 || dz > 0) {
    return Math.hypot(dx, dy, dz);
  }
  const ix = Math.min(px - b.minX, b.maxX - px);
  const iy = Math.min(py - b.minY, b.maxY - py);
  const iz = Math.min(pz - b.minZ, b.maxZ - pz);
  return -Math.min(ix, iy, iz);
}

/** Conservative signed distance from point to axis-aligned ellipsoid. */
function sdfPointToEllipsoid(px: number, py: number, pz: number, e: BodyEllipsoidVolume): number {
  const qx = (px - e.cx) / e.rx;
  const qy = (py - e.cy) / e.ry;
  const qz = (pz - e.cz) / e.rz;
  const k0 = Math.hypot(qx, qy, qz);
  if (k0 < 1e-9) {
    return -Math.min(e.rx, e.ry, e.rz);
  }
  const k1 = Math.hypot(qx / e.rx, qy / e.ry, qz / e.rz);
  return (k0 * (k0 - 1)) / Math.max(k1, 1e-9);
}

function closestVisible1PBodyDistance(
  px: number,
  py: number,
  pz: number,
  includeO2Hose: boolean
): { dist: number; part: string } {
  let minDist = Infinity;
  let part = 'none';

  for (let i = 0; i < PILOT_TORSO_VOLUMES.length; i++) {
    const d = sdfPointToEllipsoid(px, py, pz, PILOT_TORSO_VOLUMES[i]);
    if (d < minDist) {
      minDist = d;
      part = PILOT_TORSO_VOLUMES[i].name;
    }
  }
  for (let i = 0; i < PILOT_CHEST_BOX_VOLUMES.length; i++) {
    const d = sdfPointToBox(px, py, pz, PILOT_CHEST_BOX_VOLUMES[i]);
    if (d < minDist) {
      minDist = d;
      part = PILOT_CHEST_BOX_VOLUMES[i].name;
    }
  }
  if (includeO2Hose) {
    const d = sdfPointToBox(px, py, pz, PILOT_O2_HOSE_VOLUME);
    if (d < minDist) {
      minDist = d;
      part = PILOT_O2_HOSE_VOLUME.name;
    }
  }
  return { dist: minDist, part };
}

export interface EyeClearanceAuditOptions {
  /** True if `pilot3d_o2_hose` is left visible in 1P view (explicitly fails the audit). */
  hoseMeshVisible?: boolean;
  /** Poses to audit (default: standing, crouch, slide, skill_roll). */
  poses?: readonly EyeClearancePoseId[];
  /** Optional override for steep-downward extra forward shift (m). */
  eyeSteepDownExtraFwdM?: number;
}

/**
 * Evaluates 1P eye-to-visible-body mesh clearance across camera pitch `[pitchMinDeg, pitchMaxDeg]`
 * and across standing, crouch, slide, and skill_roll poses, failing if `nearPlane + margin` is violated
 * or if `pilot3d_o2_hose` is left visible in 1P.
 */
export function evaluateFirstPersonEyeClearance(
  nearPlaneM: number = DEFAULT_NEAR_PLANE_M,
  marginM: number = DEFAULT_EYE_CLEARANCE_MARGIN_M,
  pitchMinDeg: number = DEFAULT_EYE_PITCH_MIN_DEG,
  pitchMaxDeg: number = DEFAULT_EYE_PITCH_MAX_DEG,
  pitchStepDeg: number = 2,
  eyeLocalOffset: Readonly<Vec3> = DEFAULT_EYE_LOCAL_OFFSET,
  eyePitchForwardShiftM: number = DEFAULT_EYE_PITCH_FORWARD_SHIFT_M,
  options: EyeClearanceAuditOptions = {}
): EyeClearanceLabReport {
  const safeNear = Number.isFinite(nearPlaneM) ? Math.max(0.01, nearPlaneM) : DEFAULT_NEAR_PLANE_M;
  const safeMargin = Number.isFinite(marginM) ? Math.max(0, marginM) : DEFAULT_EYE_CLEARANCE_MARGIN_M;
  const requiredClearanceM = safeNear + safeMargin;
  const step = Math.max(0.5, Number.isFinite(pitchStepDeg) ? pitchStepDeg : 2);
  const hoseMeshVisible = Boolean(options.hoseMeshVisible);
  const hoseHiddenIn1P = !hoseMeshVisible;
  const useDefaultSteepShift =
    options.eyeSteepDownExtraFwdM !== undefined
      ? options.eyeSteepDownExtraFwdM
      : eyePitchForwardShiftM === DEFAULT_EYE_PITCH_FORWARD_SHIFT_M && eyeLocalOffset.z <= -0.12
        ? DEFAULT_EYE_STEEP_DOWN_EXTRA_FWD_M
        : 0;
  const steepScale =
    DEFAULT_EYE_STEEP_DOWN_EXTRA_FWD_M > 0
      ? useDefaultSteepShift / DEFAULT_EYE_STEEP_DOWN_EXTRA_FWD_M
      : 0;
  const poseIds: readonly EyeClearancePoseId[] =
    options.poses && options.poses.length > 0 ? options.poses : DEFAULT_EYE_CLEARANCE_POSES;

  const samples: EyeClearanceSample[] = [];
  const poses: EyeClearancePoseReport[] = [];
  let minClearanceM = Infinity;
  let worstPitchDeg = 0;
  let worstPose: EyeClearancePoseId = poseIds[0];
  let closestPart = 'none';

  for (let pIdx = 0; pIdx < poseIds.length; pIdx++) {
    const pose = poseIds[pIdx];
    const spinePitchDeg = EYE_CLEARANCE_POSE_SPINE_PITCH_DEG[pose];
    let poseMinClearance = Infinity;
    let poseWorstPitch = 0;
    let poseClosestPart = 'none';

    for (let pitchDeg = pitchMinDeg; pitchDeg <= pitchMaxDeg + 1e-6; pitchDeg += step) {
      const clampedPitchDeg = Math.min(pitchDeg, pitchMaxDeg);
      // Transform world look pitch into spine-relative neck pitch envelope
      const relPitchDeg = clamp(clampedPitchDeg - spinePitchDeg, pitchMinDeg, pitchMaxDeg);
      const pitchRad = relPitchDeg * DEG_TO_RAD;
      // Slight forward cranial shift when pitching downward or sliding to look at boots / footing.
      const downFactor = relPitchDeg < 0 ? Math.sin(-pitchRad) : 0;
      const steepExtra = computeEyeSteepDownExtraShiftM(pitchRad) * steepScale;
      const slideExtra = pose === 'slide' ? FP_EYE_SLIDE_EXTRA_FWD_M : 0;
      const eyeX = eyeLocalOffset.x;
      const eyeY = PILOT_RIG_METRICS.headPivotY + eyeLocalOffset.y - downFactor * FP_EYE_DOWN_DROP_M;
      const eyeZ = eyeLocalOffset.z - slideExtra - downFactor * eyePitchForwardShiftM - steepExtra;

      // Sample both eye origin and forward near-plane midpoint along view ray.
      const eyeDist = closestVisible1PBodyDistance(eyeX, eyeY, eyeZ, hoseMeshVisible);
      const rayY = Math.sin(pitchRad); // pitch < 0 looks DOWN toward -Y
      const rayZ = -Math.cos(pitchRad); // pitch = 0 looks forward toward -Z
      const nearCheck = closestVisible1PBodyDistance(
        eyeX,
        eyeY + rayY * (safeNear * 0.5),
        eyeZ + rayZ * (safeNear * 0.5),
        hoseMeshVisible
      );
      const effective =
        eyeDist.dist <= nearCheck.dist ? eyeDist : { dist: nearCheck.dist, part: nearCheck.part };

      if (pIdx === 0) {
        samples.push({
          pitchDeg: roundMetric(clampedPitchDeg),
          minClearanceM: roundMetric(effective.dist),
          closestPart: effective.part,
        });
      }
      if (effective.dist < poseMinClearance) {
        poseMinClearance = effective.dist;
        poseWorstPitch = clampedPitchDeg;
        poseClosestPart = effective.part;
      }
      if (effective.dist < minClearanceM) {
        minClearanceM = effective.dist;
        worstPitchDeg = clampedPitchDeg;
        worstPose = pose;
        closestPart = effective.part;
      }
      if (clampedPitchDeg >= pitchMaxDeg) break;
    }

    poses.push({
      pose,
      spinePitchDeg,
      passed:
        hoseHiddenIn1P &&
        Number.isFinite(poseMinClearance) &&
        poseMinClearance > requiredClearanceM,
      minClearanceM: roundMetric(poseMinClearance),
      worstPitchDeg: roundMetric(poseWorstPitch),
      closestPart: poseClosestPart,
    });
  }

  return {
    passed:
      hoseHiddenIn1P &&
      Number.isFinite(minClearanceM) &&
      minClearanceM > requiredClearanceM,
    nearPlaneM: roundMetric(safeNear),
    requiredClearanceM: roundMetric(requiredClearanceM),
    hoseHiddenIn1P,
    pitchMinDeg,
    pitchMaxDeg,
    sampleCount: samples.length,
    minClearanceM: roundMetric(minClearanceM),
    worstPitchDeg: roundMetric(worstPitchDeg),
    worstPose,
    closestPart,
    poses,
    samples,
  };
}

// ── C1 Loop-Seam Continuity Evaluator ────────────────────────────────

const C1_EPS_RAD = 1e-4;

interface C1ChannelMetrics {
  posError: number;
  derivError: number;
  worstChannel: string;
}

function compareGaitFramesC1(
  params: GaitParams,
  frameA: GaitFrame,
  frameB: GaitFrame,
  frameAp: GaitFrame,
  frameBm: GaitFrame
): C1ChannelMetrics {
  evaluateGaitFrame(frameA, params, 0);
  evaluateGaitFrame(frameB, params, TWO_PI);
  evaluateGaitFrame(frameAp, params, C1_EPS_RAD);
  evaluateGaitFrame(frameBm, params, TWO_PI - C1_EPS_RAD);

  let maxPosErr = 0;
  let maxDerivErr = 0;
  let worstChannel = 'none';

  const checkScalar = (name: string, v0: number, v1: number, v0p: number, v1m: number): void => {
    const posErr = Math.abs(v0 - v1);
    const d0 = (v0p - v0) / C1_EPS_RAD;
    const d1 = (v1 - v1m) / C1_EPS_RAD;
    const derivErr = Math.abs(d0 - d1);
    if (posErr > maxPosErr) {
      maxPosErr = posErr;
      worstChannel = name;
    }
    if (derivErr > maxDerivErr) {
      maxDerivErr = derivErr;
      if (posErr >= maxPosErr * 0.5) {
        worstChannel = name;
      }
    }
  };

  checkScalar('comBobY', frameA.comBobY, frameB.comBobY, frameAp.comBobY, frameBm.comBobY);
  checkScalar('comSwayX', frameA.comSwayX, frameB.comSwayX, frameAp.comSwayX, frameBm.comSwayX);
  checkScalar('comSurgeZ', frameA.comSurgeZ, frameB.comSurgeZ, frameAp.comSurgeZ, frameBm.comSurgeZ);
  checkScalar('pelvisPitchRad', frameA.pelvisPitchRad, frameB.pelvisPitchRad, frameAp.pelvisPitchRad, frameBm.pelvisPitchRad);
  checkScalar('pelvisYawRad', frameA.pelvisYawRad, frameB.pelvisYawRad, frameAp.pelvisYawRad, frameBm.pelvisYawRad);
  checkScalar('pelvisRollRad', frameA.pelvisRollRad, frameB.pelvisRollRad, frameAp.pelvisRollRad, frameBm.pelvisRollRad);
  checkScalar('thoraxPitchRad', frameA.thoraxPitchRad, frameB.thoraxPitchRad, frameAp.thoraxPitchRad, frameBm.thoraxPitchRad);
  checkScalar('thoraxYawRad', frameA.thoraxYawRad, frameB.thoraxYawRad, frameAp.thoraxYawRad, frameBm.thoraxYawRad);
  checkScalar('thoraxRollRad', frameA.thoraxRollRad, frameB.thoraxRollRad, frameAp.thoraxRollRad, frameBm.thoraxRollRad);

  const checkFoot = (prefix: string, a: GaitFrame['leftFoot'], b: GaitFrame['leftFoot'], ap: GaitFrame['leftFoot'], bm: GaitFrame['leftFoot']): void => {
    checkScalar(`${prefix}.stanceWeight`, a.stanceWeight, b.stanceWeight, ap.stanceWeight, bm.stanceWeight);
    checkScalar(`${prefix}.heelStrikeWeight`, a.heelStrikeWeight, b.heelStrikeWeight, ap.heelStrikeWeight, bm.heelStrikeWeight);
    checkScalar(`${prefix}.footFlatWeight`, a.footFlatWeight, b.footFlatWeight, ap.footFlatWeight, bm.footFlatWeight);
    checkScalar(`${prefix}.toeOffWeight`, a.toeOffWeight, b.toeOffWeight, ap.toeOffWeight, bm.toeOffWeight);
    checkScalar(`${prefix}.strideOffsetZ`, a.strideOffsetZ, b.strideOffsetZ, ap.strideOffsetZ, bm.strideOffsetZ);
    checkScalar(`${prefix}.liftY`, a.liftY, b.liftY, ap.liftY, bm.liftY);
    checkScalar(`${prefix}.heelLiftY`, a.heelLiftY, b.heelLiftY, ap.heelLiftY, bm.heelLiftY);
    checkScalar(`${prefix}.footPitchRad`, a.footPitchRad, b.footPitchRad, ap.footPitchRad, bm.footPitchRad);
    checkScalar(`${prefix}.toeRollRad`, a.toeRollRad, b.toeRollRad, ap.toeRollRad, bm.toeRollRad);
  };

  checkFoot('leftFoot', frameA.leftFoot, frameB.leftFoot, frameAp.leftFoot, frameBm.leftFoot);
  checkFoot('rightFoot', frameA.rightFoot, frameB.rightFoot, frameAp.rightFoot, frameBm.rightFoot);

  const checkArm = (prefix: string, a: GaitFrame['leftArm'], b: GaitFrame['leftArm'], ap: GaitFrame['leftArm'], bm: GaitFrame['leftArm']): void => {
    checkScalar(`${prefix}.shoulderSwingRad`, a.shoulderSwingRad, b.shoulderSwingRad, ap.shoulderSwingRad, bm.shoulderSwingRad);
    checkScalar(`${prefix}.shoulderAbductionRad`, a.shoulderAbductionRad, b.shoulderAbductionRad, ap.shoulderAbductionRad, bm.shoulderAbductionRad);
    checkScalar(`${prefix}.elbowFlexRad`, a.elbowFlexRad, b.elbowFlexRad, ap.elbowFlexRad, bm.elbowFlexRad);
    checkScalar(`${prefix}.wristPitchRad`, a.wristPitchRad, b.wristPitchRad, ap.wristPitchRad, bm.wristPitchRad);
  };

  checkArm('leftArm', frameA.leftArm, frameB.leftArm, frameAp.leftArm, frameBm.leftArm);
  checkArm('rightArm', frameA.rightArm, frameB.rightArm, frameAp.rightArm, frameBm.rightArm);

  return {
    posError: maxPosErr,
    derivError: maxDerivErr,
    worstChannel,
  };
}

// ── Secondary Physics Stress Test (35 m/s Gust + 12 m/s Drop) ────────

function measureRestingDroop(gravityMs2: number, dt: number): Record<SecondaryChainName, number> {
  const secState = createPilotSecondaryState(DEFAULT_PILOT_ANCHORS);
  const input = {
    anchors: DEFAULT_PILOT_ANCHORS,
    wind: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    surfaceGravity: gravityMs2,
    bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
    frameMode: 'local' as const,
  };
  for (let i = 0; i < 240; i++) {
    stepPilotSecondaryPhysics(secState, input, dt);
  }
  const droops = {} as Record<SecondaryChainName, number>;
  for (let c = 0; c < SECONDARY_CHAIN_NAMES.length; c++) {
    const name = SECONDARY_CHAIN_NAMES[c];
    const chain = secState[name];
    const pos = chain.positions;
    const n = chain.nodeCount;
    if (chain.dualPinned) {
      const endY = 0.5 * (pos[1] + pos[(n - 1) * 3 + 1]);
      let minY = pos[1];
      for (let i = 1; i < n - 1; i++) {
        if (pos[i * 3 + 1] < minY) minY = pos[i * 3 + 1];
      }
      droops[name] = endY - minY;
    } else {
      droops[name] = pos[1] - pos[(n - 1) * 3 + 1];
    }
  }
  return droops;
}

function evaluateSecondaryPhysicsStress(
  dt: number,
  gustWindMs: number,
  dropImpulseMs: number,
  thresholds: LocomotionLabThresholds,
  windOverride?: Readonly<Vec3>
): SecondaryPhysicsLabReport {
  const state = createPilotSecondaryState(DEFAULT_PILOT_ANCHORS);
  const prevPositions = SECONDARY_CHAIN_NAMES.map((name) => new Float64Array(state[name].positions));
  const nodeTmp: Vec3 = { x: 0, y: 0, z: 0 };

  const chainMaxSegErr: number[] = SECONDARY_CHAIN_NAMES.map(() => 0);
  const chainMaxExcursion: number[] = SECONDARY_CHAIN_NAMES.map(() => 0);
  const chainMaxSpeed: number[] = SECONDARY_CHAIN_NAMES.map(() => 0);
  const chainFinite: boolean[] = SECONDARY_CHAIN_NAMES.map(() => true);
  let o2DriftStartM = 0;
  let o2DriftEndM = 0;

  const anchorFor = (name: SecondaryChainName): Readonly<Vec3> => {
    switch (name) {
      case 'antenna':
        return DEFAULT_PILOT_ANCHORS.antenna;
      case 'scarfTether':
        return DEFAULT_PILOT_ANCHORS.scarfTether;
      case 'strapL':
        return DEFAULT_PILOT_ANCHORS.strapL;
      case 'strapR':
        return DEFAULT_PILOT_ANCHORS.strapR;
      case 'o2Hose':
        return DEFAULT_PILOT_ANCHORS.o2HoseStart;
    }
  };

  // Diagonal 35 m/s gust split across +X/+Z with subtle updraft, plus -Z tailwind, ±X crosswind, and braking.
  const gustX = windOverride ? windOverride.x : gustWindMs * 0.78;
  const gustY = windOverride ? windOverride.y : gustWindMs * 0.14;
  const gustZ = windOverride ? windOverride.z : gustWindMs * 0.61;

  // Phase 1: settle (0.5 s), Phase 2: diagonal gust + drop (1.0 s), Phase 3: -Z tailwind (0.5 s),
  // Phase 4: +X crosswind (0.5 s), Phase 5: -X crosswind (0.5 s), Phase 6: braking (0.5 s), Phase 7: calm recovery (1.5 s)
  const settleSteps = Math.round(0.5 / dt);
  const gustSteps = Math.round(1.0 / dt);
  const tailSteps = Math.round(0.5 / dt);
  const crossSteps = Math.round(0.5 / dt);
  const brakeSteps = Math.round(0.5 / dt);
  const recoverSteps = Math.round(1.5 / dt);
  const tailStart = settleSteps + gustSteps;
  const crossPStart = tailStart + tailSteps;
  const crossNStart = crossPStart + crossSteps;
  const brakeStart = crossNStart + crossSteps;
  const recoverStart = brakeStart + brakeSteps;
  const totalSteps = recoverStart + recoverSteps;

  let gustPeakKE = 0;
  let endKE = 0;
  let backpackViolations = 0;

  const calmWind: Vec3 = { x: 0, y: 0, z: 0 };
  const gustWind: Vec3 = { x: gustX, y: gustY, z: gustZ };
  const tailWind: Vec3 = { x: 0, y: 0, z: -gustWindMs };
  const crossPWind: Vec3 = { x: gustWindMs, y: 0, z: -12 };
  const crossNWind: Vec3 = { x: -gustWindMs, y: 0, z: -12 };
  const zeroVec: Vec3 = { x: 0, y: 0, z: 0 };
  const brakeVel: Vec3 = { x: 0, y: 0, z: -12 };
  const brakeAccel: Vec3 = { x: 0, y: 0, z: 32 };
  const secInput = {
    anchors: DEFAULT_PILOT_ANCHORS,
    wind: calmWind,
    velocity: zeroVec,
    acceleration: zeroVec,
    surfaceGravity: GAIT_GRAVITY_REF_MPS2,
    bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
    backpackBox: DEFAULT_PILOT_BACKPACK_AABB,
    landingDropImpulse: 0,
    flowRatio: 0,
    frameMode: 'local' as const,
  };

  for (let step = 0; step < totalSteps; step++) {
    const inGust = step >= settleSteps && step < tailStart;
    const inTail = step >= tailStart && step < crossPStart;
    const inCrossP = step >= crossPStart && step < crossNStart;
    const inCrossN = step >= crossNStart && step < brakeStart;
    const inBrake = step >= brakeStart && step < recoverStart;
    const inStress = inGust || inTail || inCrossP || inCrossN || inBrake;
    const isDropTick = step === settleSteps;

    if (inGust) {
      secInput.wind = gustWind;
      secInput.velocity = zeroVec;
      secInput.acceleration = zeroVec;
    } else if (inTail) {
      secInput.wind = tailWind;
      secInput.velocity = zeroVec;
      secInput.acceleration = zeroVec;
    } else if (inCrossP) {
      secInput.wind = crossPWind;
      secInput.velocity = zeroVec;
      secInput.acceleration = zeroVec;
    } else if (inCrossN) {
      secInput.wind = crossNWind;
      secInput.velocity = zeroVec;
      secInput.acceleration = zeroVec;
    } else if (inBrake) {
      secInput.wind = calmWind;
      secInput.velocity = brakeVel;
      secInput.acceleration = brakeAccel;
    } else {
      secInput.wind = calmWind;
      secInput.velocity = zeroVec;
      secInput.acceleration = zeroVec;
    }
    secInput.landingDropImpulse = isDropTick ? dropImpulseMs : 0;
    secInput.flowRatio = inStress ? 0.85 : 0;

    for (let c = 0; c < SECONDARY_CHAIN_NAMES.length; c++) {
      const chain = state[SECONDARY_CHAIN_NAMES[c]];
      prevPositions[c].set(chain.positions);
    }

    stepPilotSecondaryPhysics(state, secInput, dt);

    let stepKE = 0;
    for (let c = 0; c < SECONDARY_CHAIN_NAMES.length; c++) {
      const name = SECONDARY_CHAIN_NAMES[c];
      const chain = state[name];
      if (!isChainFinite(chain)) {
        chainFinite[c] = false;
        continue;
      }

      const segErr = computeChainMaxSegmentError(chain);
      if (segErr > chainMaxSegErr[c]) chainMaxSegErr[c] = segErr;

      const root = anchorFor(name);
      const prev = prevPositions[c];
      for (let i = 0; i < chain.nodeCount; i++) {
        readChainNode(chain, i, nodeTmp);
        if (name === 'scarfTether' && i >= 1 && isPointInsideAABB(nodeTmp, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
          backpackViolations++;
        }
        if (name === 'scarfTether' && i < chain.nodeCount - 1) {
          const baseA = i * 3;
          const baseB = baseA + 3;
          const ax = chain.positions[baseA], ay = chain.positions[baseA + 1], az = chain.positions[baseA + 2];
          const bx = chain.positions[baseB], by = chain.positions[baseB + 1], bz = chain.positions[baseB + 2];
          const midPt = { x: 0.5 * (ax + bx), y: 0.5 * (ay + by), z: 0.5 * (az + bz) };
          if (isPointInsideAABB(midPt, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
            backpackViolations++;
          }
          const dx = bx - ax, dy = by - ay, dz = bz - az;
          const tLen = Math.hypot(dx, dy, dz) || 1;
          const tx = dx / tLen, ty = dy / tLen, tz = dz / tLen;
          let sx = 0;
          let sy = Math.abs(tx) < 0.92 ? tz : 1;
          let sz = Math.abs(tx) < 0.92 ? -ty : 0;
          const sLen = Math.hypot(sx, sy, sz) || 1;
          sx /= sLen; sy /= sLen; sz /= sLen;
          const hw = 0.5 * (0.048 + (0.072 - 0.048) * ((i + 0.5) / (chain.nodeCount - 1)));
          if (
            isPointInsideAABB({ x: midPt.x - sx * hw, y: midPt.y - sy * hw, z: midPt.z - sz * hw }, DEFAULT_PILOT_BACKPACK_AABB, 0) ||
            isPointInsideAABB({ x: midPt.x + sx * hw, y: midPt.y + sy * hw, z: midPt.z + sz * hw }, DEFAULT_PILOT_BACKPACK_AABB, 0)
          ) {
            backpackViolations++;
          }
        }
        const exc = dist3(nodeTmp, root);
        if (exc > chainMaxExcursion[c]) chainMaxExcursion[c] = exc;
        const base = i * 3;
        const speed =
          Math.hypot(nodeTmp.x - prev[base], nodeTmp.y - prev[base + 1], nodeTmp.z - prev[base + 2]) / dt;
        if (speed > chainMaxSpeed[c]) chainMaxSpeed[c] = speed;
        stepKE += speed * speed;
      }

      if (name === 'o2Hose') {
        readChainNode(chain, 0, nodeTmp);
        const dStart = dist3(nodeTmp, DEFAULT_PILOT_ANCHORS.o2HoseStart);
        readChainNode(chain, chain.nodeCount - 1, nodeTmp);
        const dEnd = dist3(nodeTmp, DEFAULT_PILOT_ANCHORS.o2HoseEnd);
        if (dStart > o2DriftStartM) o2DriftStartM = dStart;
        if (dEnd > o2DriftEndM) o2DriftEndM = dEnd;
      }
    }

    if (inStress && stepKE > gustPeakKE) gustPeakKE = stepKE;
    if (step === totalSteps - 1) endKE = stepKE;
  }

  const pelagiaDroop = measureRestingDroop(5.6, dt);
  const aureliaDroop = measureRestingDroop(9.81, dt);
  const saharaDroop = measureRestingDroop(12.6, dt);
  // Check gravity droop ordering on scarfTether (flexible drape: Sahara > Aurelia > Pelagia).
  const gravityDroopOrdered =
    saharaDroop.scarfTether > aureliaDroop.scarfTether &&
    aureliaDroop.scarfTether > pelagiaDroop.scarfTether;

  const chains: SecondaryChainLabMetrics[] = SECONDARY_CHAIN_NAMES.map((name, idx) => ({
    name,
    finite: chainFinite[idx],
    maxSegmentErrorM: roundMetric(chainMaxSegErr[idx]),
    maxExcursionM: roundMetric(chainMaxExcursion[idx]),
    maxNodeSpeedMs: roundMetric(chainMaxSpeed[idx]),
    endpointDriftStartM: name === 'o2Hose' ? roundMetric(o2DriftStartM) : 0,
    endpointDriftEndM: name === 'o2Hose' ? roundMetric(o2DriftEndM) : 0,
    droopPelagiaM: roundMetric(pelagiaDroop[name]),
    droopAureliaM: roundMetric(aureliaDroop[name]),
    droopSaharaM: roundMetric(saharaDroop[name]),
  }));

  const allFinite = chainFinite.every(Boolean);
  const maxSegmentErrorM = Math.max(...chainMaxSegErr);
  const maxO2EndpointErrorM = Math.max(o2DriftStartM, o2DriftEndM);
  const maxExcursionM = Math.max(...chainMaxExcursion);
  const postGustEnergyRatio = gustPeakKE > 1e-9 ? endKE / gustPeakKE : 0;

  const checks = {
    finiteUnderStress: {
      passed: allFinite,
      measured: allFinite ? 0 : 1,
      limit: 0,
      unit: 'non_finite_chains',
    },
    segmentStability: {
      passed: Number.isFinite(maxSegmentErrorM) && maxSegmentErrorM <= thresholds.maxSecondarySegmentErrorM,
      measured: roundMetric(maxSegmentErrorM),
      limit: thresholds.maxSecondarySegmentErrorM,
      unit: 'm',
    },
    o2DualPinExactness: {
      passed: Number.isFinite(maxO2EndpointErrorM) && maxO2EndpointErrorM <= thresholds.maxO2EndpointErrorM,
      measured: roundMetric(maxO2EndpointErrorM),
      limit: thresholds.maxO2EndpointErrorM,
      unit: 'm',
    },
    noExplosion: {
      passed: Number.isFinite(maxExcursionM) && maxExcursionM <= thresholds.maxSecondaryExcursionM,
      measured: roundMetric(maxExcursionM),
      limit: thresholds.maxSecondaryExcursionM,
      unit: 'm',
    },
    backpackCollider: {
      passed: backpackViolations === 0,
      measured: backpackViolations,
      limit: 0,
      unit: 'penetrations',
    },
    dampingRecovery: {
      passed: Number.isFinite(postGustEnergyRatio) && postGustEnergyRatio < 0.25,
      measured: roundMetric(postGustEnergyRatio),
      limit: 0.25,
      unit: 'ratio',
    },
  };

  const passed =
    checks.finiteUnderStress.passed &&
    checks.segmentStability.passed &&
    checks.o2DualPinExactness.passed &&
    checks.noExplosion.passed &&
    checks.backpackCollider.passed &&
    checks.dampingRecovery.passed;

  return {
    passed,
    gustWindMs: roundMetric(Math.hypot(gustX, gustY, gustZ)),
    dropImpulseMs: roundMetric(dropImpulseMs),
    allFinite,
    maxSegmentErrorM: roundMetric(maxSegmentErrorM),
    maxO2EndpointErrorM: roundMetric(maxO2EndpointErrorM),
    maxExcursionM: roundMetric(maxExcursionM),
    backpackViolations,
    postGustEnergyRatio: roundMetric(postGustEnergyRatio),
    gravityDroopOrdered,
    chains,
    checks,
  };
}

// ── Expressive Motion & Slope Pelvis Sanity Checks ───────────────────

function evaluateExpressiveChecks(dt: number, gravityMs2: number): ExpressiveLabReport {
  const state = createExpressiveMotionState();
  const out = createExpressiveMotionOutput();

  // 1. 180° pivot choreography trigger
  triggerPivotChoreography(state, 6.2, 1);
  let pivotMaxDrop = 0;
  let pivotTriggered = false;
  let allFinite = true;
  for (let i = 0; i < 60; i++) {
    stepExpressiveMotion(
      state,
      {
        forwardSpeedMps: 4.5,
        yawRad: 0,
        yawRateRadSec: 4.0,
        grounded: true,
        surfaceGravityMs2: gravityMs2,
      },
      out,
      dt
    );
    if (out.pivotActive) pivotTriggered = true;
    if (-out.pivotPelvisDropM > pivotMaxDrop) pivotMaxDrop = -out.pivotPelvisDropM;
    if (
      !Number.isFinite(out.pivotPelvisDropM) ||
      !Number.isFinite(out.momentumPitchRad) ||
      !Number.isFinite(out.bankRollRad)
    ) {
      allFinite = false;
    }
  }

  // 2. Slope brace (>= 20°) + Sahara dust visor (> 0.35) + Borealis cold (< -5°C)
  resetExpressiveMotionState(state);
  let slopeBraceTriggered = false;
  let visorShieldTriggered = false;
  let coldShiverTriggered = false;
  for (let i = 0; i < 90; i++) {
    stepExpressiveMotion(
      state,
      {
        forwardSpeedMps: 1.5,
        yawRad: 0,
        yawRateRadSec: 0,
        grounded: true,
        surfaceGravityMs2: 12.6,
        slopeDeg: SLOPE_BRACE_MIN_DEG + 10,
        dustIntensity: DUST_VISOR_THRESHOLD + 0.25,
        tempC: COLD_SHIVER_THRESHOLD_C - 9,
      },
      out,
      dt
    );
    if (out.slopeBraceActive) slopeBraceTriggered = true;
    if (out.visorShieldActive) visorShieldTriggered = true;
    if (out.coldShiverActive) coldShiverTriggered = true;
  }

  // 3. Hard-landing squat scales with gravity (Sahara > Pelagia at identical impact vy)
  const measureSquatPeak = (g: number): number => {
    resetExpressiveMotionState(state);
    triggerLandingImpact(state, -10.0, g);
    let peak = 0;
    for (let i = 0; i < 60; i++) {
      stepExpressiveMotion(
        state,
        { forwardSpeedMps: 0, yawRad: 0, yawRateRadSec: 0, grounded: true, surfaceGravityMs2: g },
        out,
        dt
      );
      if (-out.landingPelvisDropM > peak) peak = -out.landingPelvisDropM;
    }
    return peak;
  };
  const squatPelagia = measureSquatPeak(5.6);
  const squatSahara = measureSquatPeak(12.6);
  const landingSquatScaledWithGravity = squatSahara > squatPelagia;

  // 4. Slope pelvis drop helper verifies pelvis base tracks min(footL.y, footR.y)
  const slopeOut = createSlopePelvisAnkleResult();
  computeSlopePelvisAndAnkles(
    { x: -PILOT_RIG_METRICS.hipHalfW, y: 0.35, z: -0.2 },
    { x: PILOT_RIG_METRICS.hipHalfW, y: -0.15, z: 0.2 },
    { x: 0, y: Math.cos(25 * DEG_TO_RAD), z: Math.sin(25 * DEG_TO_RAD) },
    { x: 0, y: Math.cos(25 * DEG_TO_RAD), z: Math.sin(25 * DEG_TO_RAD) },
    35,
    slopeOut
  );
  const slopePelvisDropVerified = Math.abs(slopeOut.pelvisBaseY - -0.15) <= 1e-6;

  const passed =
    allFinite &&
    pivotTriggered &&
    pivotMaxDrop > 0.01 &&
    slopeBraceTriggered &&
    visorShieldTriggered &&
    coldShiverTriggered &&
    landingSquatScaledWithGravity &&
    slopePelvisDropVerified;

  return {
    passed,
    allFinite,
    pivotTriggered,
    pivotMaxPelvisDropM: roundMetric(pivotMaxDrop),
    slopeBraceTriggered,
    visorShieldTriggered,
    coldShiverTriggered,
    landingSquatScaledWithGravity,
    slopePelvisDropVerified,
  };
}

// ── Per-Regime Deterministic 120 Hz Kinematic Evaluation ─────────────

function contactPlaneCoords(
  plane: LabContactPlane,
  pos: Readonly<Vec3>
): { tangA: number; tangB: number; normalGap: number } {
  switch (plane) {
    case 'wall_left':
      return { tangA: pos.y, tangB: pos.z, normalGap: pos.x - (-0.42) };
    case 'wall_right':
      return { tangA: pos.y, tangB: pos.z, normalGap: 0.42 - pos.x };
    case 'wall_front':
      return { tangA: pos.x, tangB: pos.y, normalGap: pos.z - (-0.42) };
    case 'ground':
    case 'water':
    case 'none':
      return { tangA: pos.x, tangB: pos.z, normalGap: pos.y };
  }
}

function evaluateSingleRegime(
  spec: LabRegimeSpec,
  dt: number,
  gravityMs2: number,
  thresholds: LocomotionLabThresholds,
  romViolations: LabRomViolation[],
  options: RunLocomotionLabOptions
): RegimeLabReport {
  const gaitParams = createEmptyGaitParams();
  getGaitRegimeParams(spec.gaitRegime, gravityMs2, gaitParams);

  const gaitFrame = createEmptyGaitFrame();
  const c1A = createEmptyGaitFrame();
  const c1B = createEmptyGaitFrame();
  const c1Ap = createEmptyGaitFrame();
  const c1Bm = createEmptyGaitFrame();

  const exprState = createExpressiveMotionState();
  const exprOut = createExpressiveMotionOutput();
  const spineOut = createSpineSplitResult();
  const toeRollL = createForefootToeRollResult();
  const toeRollR = createForefootToeRollResult();

  const pinL = createContactPinState();
  const pinR = createContactPinState();
  const legIKL = createLimitedTwoBoneIKResult();
  const legIKR = createLimitedTwoBoneIKResult();
  const armIKL = createLimitedTwoBoneIKResult();
  const armIKR = createLimitedTwoBoneIKResult();

  const prevKneeBendNormalL: Vec3 = { x: 1, y: 0, z: 0 };
  const prevKneeBendNormalR: Vec3 = { x: 1, y: 0, z: 0 };
  const prevElbowBendNormalL: Vec3 = { x: -1, y: 0, z: 0 };
  const prevElbowBendNormalR: Vec3 = { x: -1, y: 0, z: 0 };

  const kneePole: Vec3 = { x: 0, y: 0, z: -1 };
  const elbowPoleL: Vec3 = { x: -0.35, y: -0.1, z: 0.92 };
  const elbowPoleR: Vec3 = { x: 0.35, y: -0.1, z: 0.92 };

  const hipL: Vec3 = { x: -PILOT_RIG_METRICS.hipHalfW, y: 0, z: 0 };
  const hipR: Vec3 = { x: PILOT_RIG_METRICS.hipHalfW, y: 0, z: 0 };
  const rawFootL: Vec3 = { x: -PILOT_RIG_METRICS.hipHalfW, y: 0, z: 0 };
  const rawFootR: Vec3 = { x: PILOT_RIG_METRICS.hipHalfW, y: 0, z: 0 };
  const ankleTargetL: Vec3 = { x: 0, y: 0, z: 0 };
  const ankleTargetR: Vec3 = { x: 0, y: 0, z: 0 };
  const shoulderL: Vec3 = { x: -PILOT_RIG_METRICS.shoulderOffsetX, y: 0, z: 0 };
  const shoulderR: Vec3 = { x: PILOT_RIG_METRICS.shoulderOffsetX, y: 0, z: 0 };
  const handTargetL: Vec3 = { x: 0, y: 0, z: 0 };
  const handTargetR: Vec3 = { x: 0, y: 0, z: 0 };
  const footGroundRefL: Vec3 = { x: 0, y: 0, z: 0 };
  const footGroundRefR: Vec3 = { x: 0, y: 0, z: 0 };
  const achievedSoleL: Vec3 = { x: 0, y: 0, z: 0 };
  const achievedSoleR: Vec3 = { x: 0, y: 0, z: 0 };
  const desiredTorsoRot = { pitch: 0, yaw: 0, roll: 0 };

  const maxLegReach = (PILOT_RIG_METRICS.thighLen + PILOT_RIG_METRICS.shinLen) * 0.992;
  const maxArmReach = (PILOT_RIG_METRICS.upperArmLen + PILOT_RIG_METRICS.foreArmLen) * 0.97;

  // Measure true runtime gait speeds and stance spans directly from gaitBiomechanics (no 0.96/4.32 speed clamps).
  const effectiveCadenceHz =
    spec.id === 'turn_pivot' ? Math.max(gaitParams.cadenceHz, 0.95) : Math.max(gaitParams.cadenceHz, 0.5);
  const clampedDuty = clamp(gaitParams.dutyFactor, 0.18, 0.85);
  const stanceDurationSec = clampedDuty / effectiveCadenceHz;
  const travelSpeedMs =
    spec.sliding
      ? spec.nominalSpeedMs
      : gaitParams.speedRefMps > 0.1
        ? gaitParams.speedRefMps
        : spec.nominalSpeedMs;
  const stanceSpanM = travelSpeedMs * stanceDurationSec;
  const cycleDurationSec = 1 / effectiveCadenceHz;
  const sampleCount = Math.max(48, Math.round((cycleDurationSec * spec.cycles) / dt));

  if (spec.triggerPivot) {
    triggerPivotChoreography(exprState, spec.nominalSpeedMs, 1);
  }
  if (spec.landingVy !== undefined) {
    triggerLandingImpact(exprState, spec.landingVy, gravityMs2);
  }

  let pilotZ = 0;
  let pilotY = 0;
  let minPelvisYM = Infinity;
  let maxPelvisYM = -Infinity;
  let prevContactL = false;
  let prevContactR = false;
  let stanceStartAL = 0;
  let stanceStartBL = 0;
  let stanceStartAR = 0;
  let stanceStartBR = 0;
  let prevStanceAL = 0;
  let prevStanceBL = 0;
  let prevStanceAR = 0;
  let prevStanceBR = 0;
  let prevToeRollU_L = 0.5;
  let prevToeRollU_R = 0.5;

  let maxFootSlideM = 0;
  let maxSkateSpeedMs = 0;
  let maxGroundedSoleGapM = 0;
  let maxBoneLengthErrorM = 0;
  let maxJointAngularVelRadS = 0;
  let worstAngularJoint = 'none';
  let regimeRomViolations = 0;
  let nanCount = 0;

  const prevAngles = new Float64Array(12);
  let hasPrevAngles = false;
  const currAngles = new Float64Array(12);
  const jointNames = [
    'kneeL',
    'kneeR',
    'elbowL',
    'elbowR',
    'pelvisPitch',
    'pelvisYaw',
    'pelvisRoll',
    'thoraxPitch',
    'thoraxYaw',
    'thoraxRoll',
    'anklePitchL',
    'anklePitchR',
  ];

  const checkRom = (frame: number, joint: string, angle: number, min: number, max: number): void => {
    if (!Number.isFinite(angle)) {
      nanCount++;
      return;
    }
    if (angle < min - ROM_EPS_RAD || angle > max + ROM_EPS_RAD) {
      regimeRomViolations++;
      romViolations.push({
        regime: spec.id,
        frame,
        joint,
        angleRad: roundMetric(angle),
        minRad: roundMetric(min),
        maxRad: roundMetric(max),
      });
    }
  };

  const checkBone = (res: LimitedTwoBoneIKResult, upperExp: number, lowerExp: number): void => {
    if (!isVec3Finite(res.rootPos) || !isVec3Finite(res.midPos) || !isVec3Finite(res.endPos)) {
      nanCount++;
      return;
    }
    const upperActual = dist3(res.rootPos, res.midPos);
    const lowerActual = dist3(res.midPos, res.endPos);
    const err = Math.max(
      Math.abs(upperActual - upperExp),
      Math.abs(lowerActual - lowerExp),
      Math.abs(res.upperLenActual - upperExp),
      Math.abs(res.lowerLenActual - lowerExp)
    );
    if (err > maxBoneLengthErrorM) maxBoneLengthErrorM = err;
  };

  const wallOffset = 0.42;

  for (let i = 0; i < sampleCount; i++) {
    const t = i * dt;
    const walkPhase = (t * effectiveCadenceHz * TWO_PI) % TWO_PI;

    evaluateGaitFrame(gaitFrame, gaitParams, walkPhase);
    if (options.gaitFrameModifier) {
      options.gaitFrameModifier(spec.id, i, gaitFrame);
    }

    // Verify every gait frame scalar is strictly finite so upstream NaNs are always flagged.
    if (
      !Number.isFinite(gaitFrame.comBobY) ||
      !Number.isFinite(gaitFrame.comSwayX) ||
      !Number.isFinite(gaitFrame.comSurgeZ) ||
      !Number.isFinite(gaitFrame.pelvisPitchRad) ||
      !Number.isFinite(gaitFrame.pelvisYawRad) ||
      !Number.isFinite(gaitFrame.pelvisRollRad) ||
      !Number.isFinite(gaitFrame.thoraxPitchRad) ||
      !Number.isFinite(gaitFrame.thoraxYawRad) ||
      !Number.isFinite(gaitFrame.thoraxRollRad) ||
      !Number.isFinite(gaitFrame.leftFoot.strideOffsetZ) ||
      !Number.isFinite(gaitFrame.rightFoot.strideOffsetZ) ||
      !Number.isFinite(gaitFrame.leftFoot.liftY) ||
      !Number.isFinite(gaitFrame.rightFoot.liftY) ||
      !Number.isFinite(gaitFrame.leftFoot.footPitchRad) ||
      !Number.isFinite(gaitFrame.rightFoot.footPitchRad) ||
      !Number.isFinite(gaitFrame.leftArm.elbowFlexRad) ||
      !Number.isFinite(gaitFrame.rightArm.elbowFlexRad)
    ) {
      nanCount++;
    }

    // Advance pilot root smoothly along forward axis (-Z) or upward (+Y for wall climb)
    if (spec.contactPlane === 'wall_front') {
      pilotY += travelSpeedMs * dt;
    } else {
      pilotZ -= travelSpeedMs * dt;
    }

    stepExpressiveMotion(
      exprState,
      {
        forwardSpeedMps: travelSpeedMs,
        yawRad: 0,
        yawRateRadSec: spec.yawRateRadSec,
        grounded: spec.grounded,
        crouching: spec.crouching,
        sliding: spec.sliding,
        wallRunning: spec.wallRunning,
        surfaceGravityMs2: gravityMs2,
        slopeDeg: spec.slopeDeg,
        dustIntensity: spec.dustIntensity,
        tempC: spec.tempC,
      },
      exprOut,
      dt
    );

    const contactL = spec.stanceLockActive && gaitFrame.leftFoot.inStance;
    const contactR = spec.stanceLockActive && gaitFrame.rightFoot.inStance;

    // Normalized stance rocker progress; smoothly returns from 1.0 -> 0.5 -> 0.0 during swing.
    const computeContinuousRockerU = (foot: GaitFrame['leftFoot'], prevU: number): number => {
      if (gaitParams.dutyFactor <= 0.01) return 0.5;
      if (foot.inStance) {
        return clamp(foot.cycleU / gaitParams.dutyFactor, 0, 1);
      }
      const swingSpan = Math.max(0.05, 1 - gaitParams.dutyFactor);
      const swingU = clamp((foot.cycleU - gaitParams.dutyFactor) / swingSpan, 0, 1);
      const target = 0.5 * (1 - Math.cos(Math.PI * (1 - swingU))) * 0.5;
      return prevU + (target - prevU) * Math.min(1, dt * 10);
    };

    const stanceProgressL = computeContinuousRockerU(gaitFrame.leftFoot, prevToeRollU_L);
    const stanceProgressR = computeContinuousRockerU(gaitFrame.rightFoot, prevToeRollU_R);
    prevToeRollU_L = stanceProgressL;
    prevToeRollU_R = stanceProgressR;

    const placeRawFoot = (
      dst: Vec3,
      sideSign: -1 | 1,
      foot: GaitFrame['leftFoot'],
      contact: boolean,
      justLanded: boolean
    ): void => {
      let zOffset: number;
      let lift = 0;
      if (contact) {
        zOffset = justLanded ? -stanceSpanM * 0.5 : clamp(foot.strideOffsetZ, -stanceSpanM * 0.5, stanceSpanM * 0.5);
        lift = 0;
      } else if (spec.stanceLockActive && gaitParams.dutyFactor < 0.99) {
        const swingSpan = Math.max(0.05, 1 - gaitParams.dutyFactor);
        const swingU = clamp((foot.cycleU - gaitParams.dutyFactor) / swingSpan, 0, 1);
        zOffset = stanceSpanM * 0.5 * Math.cos(Math.PI * swingU);
        const arch = 0.5 * (1 - Math.cos(TWO_PI * swingU));
        lift = Math.min(Math.max(0.04, gaitParams.strideHeightM), 0.20) * arch;
      } else if (spec.sliding) {
        // Extended baseball-slide feet stay forward of the reclined 0.18m pelvis inside knee ROM
        zOffset = sideSign < 0 ? -0.68 : -0.34;
        lift = 0;
      } else {
        zOffset = clamp(foot.strideOffsetZ, -0.32, 0.32);
        lift = clamp(foot.liftY, 0, 0.24);
      }

      if (spec.contactPlane === 'wall_left') {
        dst.x = -wallOffset + lift;
        dst.y = sideSign * PILOT_RIG_METRICS.hipHalfW * 0.6 + 0.05;
        dst.z = pilotZ + zOffset;
      } else if (spec.contactPlane === 'wall_right') {
        dst.x = wallOffset - lift;
        dst.y = sideSign * PILOT_RIG_METRICS.hipHalfW * 0.6 + 0.05;
        dst.z = pilotZ + zOffset;
      } else if (spec.contactPlane === 'wall_front') {
        dst.x = sideSign * PILOT_RIG_METRICS.hipHalfW;
        dst.y = pilotY - zOffset;
        dst.z = -wallOffset + lift;
      } else {
        dst.x = sideSign * PILOT_RIG_METRICS.hipHalfW;
        dst.y = lift;
        dst.z = pilotZ + zOffset;
      }
    };

    const justLandedL = contactL && !prevContactL;
    const justLandedR = contactR && !prevContactR;

    placeRawFoot(rawFootL, -1, gaitFrame.leftFoot, contactL, justLandedL);
    placeRawFoot(rawFootR, 1, gaitFrame.rightFoot, contactR, justLandedR);

    if (i === 0) {
      // Seed initially-in-stance feet cleanly at their exact mid-cycle progress offset along stance.
      if (contactL) {
        const sU = clamp(gaitFrame.leftFoot.cycleU / Math.max(0.01, gaitParams.dutyFactor), 0, 1);
        if (spec.contactPlane === 'wall_front') {
          rawFootL.y = pilotY + (0.5 - sU) * stanceSpanM;
        } else {
          rawFootL.z = pilotZ + (-0.5 + sU) * stanceSpanM;
        }
      }
      if (contactR) {
        const sU = clamp(gaitFrame.rightFoot.cycleU / Math.max(0.01, gaitParams.dutyFactor), 0, 1);
        if (spec.contactPlane === 'wall_front') {
          rawFootR.y = pilotY + (0.5 - sU) * stanceSpanM;
        } else {
          rawFootR.z = pilotZ + (-0.5 + sU) * stanceSpanM;
        }
      }
      resetContactPinState(pinL, rawFootL);
      resetContactPinState(pinR, rawFootR);
      if (contactL) {
        pinL.isPinned = true;
        pinL.contactLock = 1;
      }
      if (contactR) {
        pinR.isPinned = true;
        pinR.contactLock = 1;
      }
    } else if (spec.stanceLockActive) {
      stepContactPinning(pinL, rawFootL, contactL, dt, false, 36);
      stepContactPinning(pinR, rawFootR, contactR, dt, false, 36);
    } else {
      resetContactPinState(pinL, rawFootL);
      resetContactPinState(pinR, rawFootR);
    }

    if (options.footPinModifier) {
      options.footPinModifier(spec.id, 'left', i, pinL);
      options.footPinModifier(spec.id, 'right', i, pinR);
    }

    // Apply 3-rocker forefoot/toe-roll heel lift while grounded in stance.
    const groundActive = spec.contactPlane === 'ground';
    if (groundActive) {
      footGroundRefL.x = pinL.worldPos.x;
      footGroundRefL.y = 0;
      footGroundRefL.z = pinL.worldPos.z;
      footGroundRefR.x = pinR.worldPos.x;
      footGroundRefR.y = 0;
      footGroundRefR.z = pinR.worldPos.z;
      computeForefootToeRoll(toeRollL, stanceProgressL, footGroundRefL);
      computeForefootToeRoll(toeRollR, stanceProgressR, footGroundRefR);

      ankleTargetL.x = pinL.worldPos.x;
      ankleTargetL.y = contactL
        ? toeRollL.ankleWorldPos.y
        : Math.max(PILOT_RIG_METRICS.ankleHeight, pinL.worldPos.y + PILOT_RIG_METRICS.ankleHeight + toeRollL.ankleLiftY);
      ankleTargetL.z = pinL.worldPos.z + toeRollL.ankleShiftZ;

      ankleTargetR.x = pinR.worldPos.x;
      ankleTargetR.y = contactR
        ? toeRollR.ankleWorldPos.y
        : Math.max(PILOT_RIG_METRICS.ankleHeight, pinR.worldPos.y + PILOT_RIG_METRICS.ankleHeight + toeRollR.ankleLiftY);
      ankleTargetR.z = pinR.worldPos.z + toeRollR.ankleShiftZ;
    } else if (spec.contactPlane === 'wall_left') {
      ankleTargetL.x = pinL.worldPos.x + PILOT_RIG_METRICS.ankleHeight;
      ankleTargetL.y = pinL.worldPos.y;
      ankleTargetL.z = pinL.worldPos.z;
      ankleTargetR.x = pinR.worldPos.x + PILOT_RIG_METRICS.ankleHeight;
      ankleTargetR.y = pinR.worldPos.y;
      ankleTargetR.z = pinR.worldPos.z;
    } else if (spec.contactPlane === 'wall_right') {
      ankleTargetL.x = pinL.worldPos.x - PILOT_RIG_METRICS.ankleHeight;
      ankleTargetL.y = pinL.worldPos.y;
      ankleTargetL.z = pinL.worldPos.z;
      ankleTargetR.x = pinR.worldPos.x - PILOT_RIG_METRICS.ankleHeight;
      ankleTargetR.y = pinR.worldPos.y;
      ankleTargetR.z = pinR.worldPos.z;
    } else if (spec.contactPlane === 'wall_front') {
      ankleTargetL.x = pinL.worldPos.x;
      ankleTargetL.y = pinL.worldPos.y;
      ankleTargetL.z = pinL.worldPos.z + PILOT_RIG_METRICS.ankleHeight;
      ankleTargetR.x = pinR.worldPos.x;
      ankleTargetR.y = pinR.worldPos.y;
      ankleTargetR.z = pinR.worldPos.z + PILOT_RIG_METRICS.ankleHeight;
    } else {
      ankleTargetL.x = pinL.worldPos.x;
      ankleTargetL.y = pinL.worldPos.y + PILOT_RIG_METRICS.ankleHeight;
      ankleTargetL.z = pinL.worldPos.z;
      ankleTargetR.x = pinR.worldPos.x;
      ankleTargetR.y = pinR.worldPos.y + PILOT_RIG_METRICS.ankleHeight;
      ankleTargetR.z = pinR.worldPos.z;
    }

    // Derive pelvis height from true rig nominalPelvisHeight (0.892 m) and stance triangle geometry
    // (no hardcoded 0.74 m clamp). Keeps knees inside 95% reach across the full stride span.
    let pelvisX = clamp(gaitFrame.comSwayX, -0.03, 0.03);
    let pelvisY: number = PILOT_RIG_METRICS.nominalPelvisHeight;
    let pelvisZ = pilotZ;

    if (spec.contactPlane === 'wall_left') {
      pelvisX = 0.14;
      pelvisY = 0.05 + gaitFrame.comBobY * 0.35;
    } else if (spec.contactPlane === 'wall_right') {
      pelvisX = -0.14;
      pelvisY = 0.05 + gaitFrame.comBobY * 0.35;
    } else if (spec.contactPlane === 'wall_front') {
      pelvisX = 0;
      pelvisY = pilotY;
      pelvisZ = 0.18;
    } else {
      const crouchOffset =
        spec.id === 'crouch'
          ? 0.24
          : spec.id === 'wade'
            ? 0.10
            : spec.id === 'sprint'
              ? 0.05
              : spec.id === 'jog'
                ? 0.025
                : spec.sliding
                  ? 0.712
                  : spec.id === 'skill_roll'
                    ? 0.28
                    : spec.id === 'mantle'
                      ? 0.18
                      : spec.id === 'vault'
                        ? 0.16
                        : spec.id === 'swim'
                          ? 0.12
                          : 0;
      const nominalPoseY = PILOT_RIG_METRICS.nominalPelvisHeight - crouchOffset;
      const halfSpan = spec.stanceLockActive ? stanceSpanM * 0.5 : 0;
      const geomReachY =
        halfSpan > 0
          ? PILOT_RIG_METRICS.ankleHeight +
            Math.sqrt(
              Math.max(
                0.04,
                (maxLegReach * 0.95) * (maxLegReach * 0.95) -
                  Math.min(maxLegReach * 0.85, halfSpan) * Math.min(maxLegReach * 0.85, halfSpan)
              )
            )
          : nominalPoseY;
      const landingDrop = Math.max(-0.08, exprOut.landingPelvisDropM * 0.35);
      const minFloorY = spec.sliding ? 0.16 : 0.46;
      pelvisY = Math.max(minFloorY, Math.min(nominalPoseY, geomReachY) + gaitFrame.comBobY * 0.65 + landingDrop);
      // Continuous soft vertical headroom ceiling only (never teleports Z!)
      if (contactL) {
        const hL = Math.hypot(ankleTargetL.x - (pelvisX - PILOT_RIG_METRICS.hipHalfW), ankleTargetL.z - pelvisZ);
        if (hL < maxLegReach) {
          const maxYL = ankleTargetL.y + Math.sqrt(Math.max(0.04, maxLegReach * maxLegReach - hL * hL));
          if (pelvisY > maxYL) pelvisY = maxYL;
        }
      }
      if (contactR) {
        const hR = Math.hypot(ankleTargetR.x - (pelvisX + PILOT_RIG_METRICS.hipHalfW), ankleTargetR.z - pelvisZ);
        if (hR < maxLegReach) {
          const maxYR = ankleTargetR.y + Math.sqrt(Math.max(0.04, maxLegReach * maxLegReach - hR * hR));
          if (pelvisY > maxYR) pelvisY = maxYR;
        }
      }
    }
    if (pelvisY < minPelvisYM) minPelvisYM = pelvisY;
    if (pelvisY > maxPelvisYM) maxPelvisYM = pelvisY;

    hipL.x = pelvisX - PILOT_RIG_METRICS.hipHalfW;
    hipL.y = pelvisY;
    hipL.z = pelvisZ;
    hipR.x = pelvisX + PILOT_RIG_METRICS.hipHalfW;
    hipR.y = pelvisY;
    hipR.z = pelvisZ;

    // Solve Legs via strict ROM-limited 2-bone IK
    solveLimitedTwoBoneIK(
      legIKL,
      hipL,
      ankleTargetL,
      PILOT_RIG_METRICS.thighLen,
      PILOT_RIG_METRICS.shinLen,
      kneePole,
      KNEE_IK_LIMITS,
      prevKneeBendNormalL,
      prevKneeBendNormalL
    );
    solveLimitedTwoBoneIK(
      legIKR,
      hipR,
      ankleTargetR,
      PILOT_RIG_METRICS.thighLen,
      PILOT_RIG_METRICS.shinLen,
      kneePole,
      KNEE_IK_LIMITS,
      prevKneeBendNormalR,
      prevKneeBendNormalR
    );

    if (options.ikResultModifier) {
      options.ikResultModifier(spec.id, 'leftLeg', i, legIKL);
      options.ikResultModifier(spec.id, 'rightLeg', i, legIKR);
    }

    prevKneeBendNormalL.x = legIKL.bendNormal.x;
    prevKneeBendNormalL.y = legIKL.bendNormal.y;
    prevKneeBendNormalL.z = legIKL.bendNormal.z;
    prevKneeBendNormalR.x = legIKR.bendNormal.x;
    prevKneeBendNormalR.y = legIKR.bendNormal.y;
    prevKneeBendNormalR.z = legIKR.bendNormal.z;

    // Solve Arms driven by gait distal-lag swing angles -> hand targets inside shoulder ROM reach
    const armTargetFromGait = (
      dst: Vec3,
      sh: Vec3,
      arm: GaitFrame['leftArm'],
      sideSign: -1 | 1
    ): void => {
      const reachFrac = clamp(Math.cos(arm.elbowFlexRad * 0.5), 0.35, 0.92);
      const reach = maxArmReach * reachFrac;
      const swingPitch = arm.shoulderSwingRad;
      const abd = arm.shoulderAbductionRad;
      dst.x = sh.x + sideSign * Math.sin(abd) * reach;
      dst.y = sh.y - Math.cos(swingPitch) * Math.cos(abd) * reach;
      dst.z = sh.z - Math.sin(swingPitch) * reach;
    };

    shoulderL.y = pelvisY + PILOT_RIG_METRICS.spineOffsetY + PILOT_RIG_METRICS.shoulderOffsetY;
    shoulderL.z = pelvisZ;
    shoulderR.y = shoulderL.y;
    shoulderR.z = pelvisZ;

    armTargetFromGait(handTargetL, shoulderL, gaitFrame.leftArm, -1);
    armTargetFromGait(handTargetR, shoulderR, gaitFrame.rightArm, 1);

    solveLimitedTwoBoneIK(
      armIKL,
      shoulderL,
      handTargetL,
      PILOT_RIG_METRICS.upperArmLen,
      PILOT_RIG_METRICS.foreArmLen,
      elbowPoleL,
      ELBOW_IK_LIMITS,
      prevElbowBendNormalL,
      prevElbowBendNormalL
    );
    solveLimitedTwoBoneIK(
      armIKR,
      shoulderR,
      handTargetR,
      PILOT_RIG_METRICS.upperArmLen,
      PILOT_RIG_METRICS.foreArmLen,
      elbowPoleR,
      ELBOW_IK_LIMITS,
      prevElbowBendNormalR,
      prevElbowBendNormalR
    );

    if (options.ikResultModifier) {
      options.ikResultModifier(spec.id, 'leftArm', i, armIKL);
      options.ikResultModifier(spec.id, 'rightArm', i, armIKR);
    }

    prevElbowBendNormalL.x = armIKL.bendNormal.x;
    prevElbowBendNormalL.y = armIKL.bendNormal.y;
    prevElbowBendNormalL.z = armIKL.bendNormal.z;
    prevElbowBendNormalR.x = armIKR.bendNormal.x;
    prevElbowBendNormalR.y = armIKR.bendNormal.y;
    prevElbowBendNormalR.z = armIKR.bendNormal.z;

    // 2-segment spine split check
    desiredTorsoRot.pitch = gaitFrame.thoraxPitchRad;
    desiredTorsoRot.yaw = gaitFrame.thoraxYawRad;
    desiredTorsoRot.roll = gaitFrame.thoraxRollRad;
    splitSpineCounterRotation(spineOut, desiredTorsoRot, gaitFrame.pelvisYawRad);

    // Check #3: Bone-length conservation (±0.001 m)
    checkBone(legIKL, PILOT_RIG_METRICS.thighLen, PILOT_RIG_METRICS.shinLen);
    checkBone(legIKR, PILOT_RIG_METRICS.thighLen, PILOT_RIG_METRICS.shinLen);
    checkBone(armIKL, PILOT_RIG_METRICS.upperArmLen, PILOT_RIG_METRICS.foreArmLen);
    checkBone(armIKR, PILOT_RIG_METRICS.upperArmLen, PILOT_RIG_METRICS.foreArmLen);

    // Compute achieved planted sole contact point by inverting the rigid-body toe-roll pivot offset!
    const offsetAnkleToSole = (
      dst: Vec3,
      ankle: Readonly<Vec3>,
      toeRollAnkleY: number,
      toeRollShiftZ: number
    ): void => {
      dst.x = ankle.x;
      dst.y = ankle.y;
      dst.z = ankle.z;
      if (spec.contactPlane === 'wall_left') {
        dst.x = ankle.x - PILOT_RIG_METRICS.ankleHeight;
      } else if (spec.contactPlane === 'wall_right') {
        dst.x = ankle.x + PILOT_RIG_METRICS.ankleHeight;
      } else if (spec.contactPlane === 'wall_front') {
        dst.z = ankle.z - PILOT_RIG_METRICS.ankleHeight;
      } else {
        dst.y = ankle.y - toeRollAnkleY;
        dst.z = ankle.z - toeRollShiftZ;
      }
    };

    const soleSubYL = groundActive ? PILOT_RIG_METRICS.ankleHeight + toeRollL.ankleLiftY : PILOT_RIG_METRICS.ankleHeight;
    const soleSubYR = groundActive ? PILOT_RIG_METRICS.ankleHeight + toeRollR.ankleLiftY : PILOT_RIG_METRICS.ankleHeight;
    const soleSubZL = groundActive ? toeRollL.ankleShiftZ : 0;
    const soleSubZR = groundActive ? toeRollR.ankleShiftZ : 0;
    offsetAnkleToSole(achievedSoleL, legIKL.endPos, soleSubYL, soleSubZL);
    offsetAnkleToSole(achievedSoleR, legIKR.endPos, soleSubYR, soleSubZR);

    // Check #1: Foot slide during stance & skate speed
    const cL = contactPlaneCoords(spec.contactPlane, achievedSoleL);
    const cR = contactPlaneCoords(spec.contactPlane, achievedSoleR);

    if (contactL) {
      if (!prevContactL || i === 0) {
        stanceStartAL = cL.tangA;
        stanceStartBL = cL.tangB;
      } else {
        const slideDist = Math.hypot(cL.tangA - stanceStartAL, cL.tangB - stanceStartBL);
        const skateSpeed = Math.hypot(cL.tangA - prevStanceAL, cL.tangB - prevStanceBL) / dt;
        if (slideDist > maxFootSlideM) maxFootSlideM = slideDist;
        if (skateSpeed > maxSkateSpeedMs) maxSkateSpeedMs = skateSpeed;
      }
      prevStanceAL = cL.tangA;
      prevStanceBL = cL.tangB;
    }

    if (contactR) {
      if (!prevContactR || i === 0) {
        stanceStartAR = cR.tangA;
        stanceStartBR = cR.tangB;
      } else {
        const slideDist = Math.hypot(cR.tangA - stanceStartAR, cR.tangB - stanceStartBR);
        const skateSpeed = Math.hypot(cR.tangA - prevStanceAR, cR.tangB - prevStanceBR) / dt;
        if (slideDist > maxFootSlideM) maxFootSlideM = slideDist;
        if (skateSpeed > maxSkateSpeedMs) maxSkateSpeedMs = skateSpeed;
      }
      prevStanceAR = cR.tangA;
      prevStanceBR = cR.tangB;
    }

    // Check #2: Grounded / wall sole gap <= 0.04 m
    // For skill_roll, evaluate sole contact during stance/landing phases (not airborne shoulder-roll tuck).
    if (spec.groundGapChecked) {
      if (spec.id === 'skill_roll') {
        if (gaitFrame.leftFoot.inStance && Math.abs(cL.normalGap) > maxGroundedSoleGapM) {
          maxGroundedSoleGapM = Math.abs(cL.normalGap);
        }
        if (gaitFrame.rightFoot.inStance && Math.abs(cR.normalGap) > maxGroundedSoleGapM) {
          maxGroundedSoleGapM = Math.abs(cR.normalGap);
        }
      } else {
        const gapL = contactL || !spec.stanceLockActive ? Math.abs(cL.normalGap) : 0;
        const gapR = contactR || !spec.stanceLockActive ? Math.abs(cR.normalGap) : 0;
        const frameGap = spec.stanceLockActive
          ? Math.max(gapL, gapR)
          : Math.min(Math.abs(cL.normalGap), Math.abs(cR.normalGap));
        if (frameGap > maxGroundedSoleGapM) maxGroundedSoleGapM = frameGap;
      }
    }

    // Check #5: 100% anatomical ROM compliance
    checkRom(i, 'kneeL', legIKL.midFlexionRad, ANATOMICAL_ROM_RAD.kneeFlexMin, ANATOMICAL_ROM_RAD.kneeFlexMax);
    checkRom(i, 'kneeR', legIKR.midFlexionRad, ANATOMICAL_ROM_RAD.kneeFlexMin, ANATOMICAL_ROM_RAD.kneeFlexMax);
    checkRom(i, 'elbowL', armIKL.midFlexionRad, ANATOMICAL_ROM_RAD.elbowFlexMin, ANATOMICAL_ROM_RAD.elbowFlexMax);
    checkRom(i, 'elbowR', armIKR.midFlexionRad, ANATOMICAL_ROM_RAD.elbowFlexMin, ANATOMICAL_ROM_RAD.elbowFlexMax);
    checkRom(i, 'wristL', gaitFrame.leftArm.wristPitchRad, -ANATOMICAL_ROM_RAD.wristDeviationMax, ANATOMICAL_ROM_RAD.wristDeviationMax);
    checkRom(i, 'wristR', gaitFrame.rightArm.wristPitchRad, -ANATOMICAL_ROM_RAD.wristDeviationMax, ANATOMICAL_ROM_RAD.wristDeviationMax);
    checkRom(i, 'lumbarPitch', spineOut.lumbar.pitch, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax);
    checkRom(i, 'lumbarYaw', spineOut.lumbar.yaw, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax);
    checkRom(i, 'thoracicPitch', spineOut.thoracic.pitch, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax);
    checkRom(i, 'thoracicYaw', spineOut.thoracic.yaw, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax);

    // Check #4: Joint angular-velocity snap spikes across 120 Hz frames
    currAngles[0] = legIKL.midFlexionRad;
    currAngles[1] = legIKR.midFlexionRad;
    currAngles[2] = armIKL.midFlexionRad;
    currAngles[3] = armIKR.midFlexionRad;
    currAngles[4] = gaitFrame.pelvisPitchRad;
    currAngles[5] = gaitFrame.pelvisYawRad;
    currAngles[6] = gaitFrame.pelvisRollRad;
    currAngles[7] = gaitFrame.thoraxPitchRad;
    currAngles[8] = gaitFrame.thoraxYawRad;
    currAngles[9] = gaitFrame.thoraxRollRad;
    currAngles[10] = gaitFrame.leftFoot.footPitchRad;
    currAngles[11] = gaitFrame.rightFoot.footPitchRad;

    if (hasPrevAngles) {
      for (let j = 0; j < currAngles.length; j++) {
        const vel = angleDeltaAbs(prevAngles[j], currAngles[j]) / dt;
        if (vel > maxJointAngularVelRadS) {
          maxJointAngularVelRadS = vel;
          worstAngularJoint = jointNames[j];
        }
      }
    }
    prevAngles.set(currAngles);
    hasPrevAngles = true;

    prevContactL = contactL;
    prevContactR = contactR;
  }

  // Check #6: C1 loop-seam continuity across cyclic gaits
  const c1 = spec.isCyclic
    ? compareGaitFramesC1(gaitParams, c1A, c1B, c1Ap, c1Bm)
    : { posError: 0, derivError: 0, worstChannel: 'n/a_non_cyclic' };

  const angVelLimit = thresholds.maxJointAngularVelRadS;

  const checks = {
    footSlide: {
      passed: !spec.stanceLockActive || maxFootSlideM < thresholds.maxFootSlideM,
      measured: roundMetric(maxFootSlideM),
      limit: thresholds.maxFootSlideM,
      unit: 'm',
    },
    skateSpeed: {
      passed: !spec.stanceLockActive || maxSkateSpeedMs < thresholds.maxSkateSpeedMs,
      measured: roundMetric(maxSkateSpeedMs),
      limit: thresholds.maxSkateSpeedMs,
      unit: 'm/s',
    },
    groundedSoleGap: {
      passed: !spec.groundGapChecked || maxGroundedSoleGapM <= thresholds.maxGroundedSoleGapM,
      measured: roundMetric(maxGroundedSoleGapM),
      limit: thresholds.maxGroundedSoleGapM,
      unit: 'm',
    },
    boneLength: {
      passed: maxBoneLengthErrorM <= thresholds.boneLengthToleranceM,
      measured: roundMetric(maxBoneLengthErrorM),
      limit: thresholds.boneLengthToleranceM,
      unit: 'm',
    },
    angularVelocity: {
      passed: maxJointAngularVelRadS <= angVelLimit,
      measured: roundMetric(maxJointAngularVelRadS),
      limit: angVelLimit,
      unit: 'rad/s',
      detail: worstAngularJoint,
    },
    romCompliance: {
      passed: regimeRomViolations === 0,
      measured: regimeRomViolations,
      limit: 0,
      unit: 'violations',
    },
    c1LoopContinuity: {
      passed:
        !spec.isCyclic ||
        (c1.posError <= thresholds.c1PosTolerance && c1.derivError <= thresholds.c1DerivTolerance),
      measured: roundMetric(Math.max(c1.posError, c1.derivError)),
      limit: thresholds.c1DerivTolerance,
      unit: 'err',
      detail: `pos=${roundMetric(c1.posError)} deriv=${roundMetric(c1.derivError)} ch=${c1.worstChannel}`,
    },
    finiteOutputs: {
      passed: nanCount === 0,
      measured: nanCount,
      limit: 0,
      unit: 'non_finite',
    },
  };

  const passed =
    checks.footSlide.passed &&
    checks.skateSpeed.passed &&
    checks.groundedSoleGap.passed &&
    checks.boneLength.passed &&
    checks.angularVelocity.passed &&
    checks.romCompliance.passed &&
    checks.c1LoopContinuity.passed &&
    checks.finiteOutputs.passed;

  return {
    id: spec.id,
    gaitRegime: spec.gaitRegime,
    isCyclic: spec.isCyclic,
    contactPlane: spec.contactPlane,
    sampleCount,
    cadenceHz: roundMetric(gaitParams.cadenceHz),
    strideLengthM: roundMetric(gaitParams.strideLengthM),
    dutyFactor: roundMetric(gaitParams.dutyFactor),
    travelSpeedMs: roundMetric(travelSpeedMs),
    minPelvisYM: roundMetric(Number.isFinite(minPelvisYM) ? minPelvisYM : 0),
    maxPelvisYM: roundMetric(Number.isFinite(maxPelvisYM) ? maxPelvisYM : 0),
    passed,
    maxFootSlideM: roundMetric(maxFootSlideM),
    maxSkateSpeedMs: roundMetric(maxSkateSpeedMs),
    maxGroundedSoleGapM: roundMetric(maxGroundedSoleGapM),
    maxBoneLengthErrorM: roundMetric(maxBoneLengthErrorM),
    maxJointAngularVelRadS: roundMetric(maxJointAngularVelRadS),
    worstAngularJoint,
    romViolationCount: regimeRomViolations,
    c1PosError: roundMetric(c1.posError),
    c1DerivError: roundMetric(c1.derivError),
    c1WorstChannel: c1.worstChannel,
    nanCount,
    checks,
  };
}

// ── Public Entry Point & Serialization ───────────────────────────────

/**
 * Runs the full deterministic Animation & Locomotion Lab across all 14 regimes,
 * secondary physics gust+drop stress, expressive physicality checks, and 1P eye clearance.
 */
export function runLocomotionLabReport(options: RunLocomotionLabOptions = {}): LocomotionLabReport {
  const sampleRateHz = Math.max(60, options.sampleRateHz ?? DEFAULT_LAB_SAMPLE_RATE_HZ);
  const dt = 1 / sampleRateHz;
  const gravityMs2 = options.gravityMs2 ?? GAIT_GRAVITY_REF_MPS2;
  const nearPlaneM = options.nearPlaneM ?? DEFAULT_NEAR_PLANE_M;
  const eyePitchMinDeg = options.eyePitchMinDeg ?? DEFAULT_EYE_PITCH_MIN_DEG;
  const eyePitchMaxDeg = options.eyePitchMaxDeg ?? DEFAULT_EYE_PITCH_MAX_DEG;
  const eyePitchStepDeg = options.eyePitchStepDeg ?? 2;
  const gustWindMs = options.gustWindMs ?? DEFAULT_GUST_SPEED_MS;
  const dropImpulseMs = options.dropImpulseMs ?? DEFAULT_DROP_IMPULSE_MS;
  const selectedRegimes: LabRegimeId[] = options.regimes
    ? [...options.regimes]
    : [...LAB_REGIME_IDS];

  const thresholds: LocomotionLabThresholds = {
    ...DEFAULT_LAB_THRESHOLDS,
    ...(options.thresholds ?? {}),
  };

  const romViolations: LabRomViolation[] = [];
  const failures: LabFailureEntry[] = [];
  const regimes: RegimeLabReport[] = [];

  let totalSamples = 0;
  let totalChecks = 0;
  let passedChecks = 0;

  let aggFootSlide = 0;
  let aggSkateSpeed = 0;
  let aggSoleGap = 0;
  let aggBoneErr = 0;
  let aggAngVel = 0;
  let aggC1Pos = 0;
  let aggC1Deriv = 0;

  for (let i = 0; i < selectedRegimes.length; i++) {
    const spec = LAB_REGIME_SPECS[selectedRegimes[i]];
    const r = evaluateSingleRegime(spec, dt, gravityMs2, thresholds, romViolations, options);
    regimes.push(r);
    totalSamples += r.sampleCount;

    if (r.maxFootSlideM > aggFootSlide) aggFootSlide = r.maxFootSlideM;
    if (r.maxSkateSpeedMs > aggSkateSpeed) aggSkateSpeed = r.maxSkateSpeedMs;
    if (r.maxGroundedSoleGapM > aggSoleGap) aggSoleGap = r.maxGroundedSoleGapM;
    if (r.maxBoneLengthErrorM > aggBoneErr) aggBoneErr = r.maxBoneLengthErrorM;
    if (r.maxJointAngularVelRadS > aggAngVel) aggAngVel = r.maxJointAngularVelRadS;
    if (r.c1PosError > aggC1Pos) aggC1Pos = r.c1PosError;
    if (r.c1DerivError > aggC1Deriv) aggC1Deriv = r.c1DerivError;

    for (const [checkName, res] of Object.entries(r.checks)) {
      totalChecks++;
      if (res.passed) {
        passedChecks++;
      } else {
        failures.push({
          scope: `regime:${r.id}`,
          check: checkName,
          measured: res.measured,
          limit: res.limit,
          unit: res.unit,
          message: `${r.id}.${checkName} failed: ${res.measured} ${res.unit} vs limit ${res.limit} ${res.unit}${res.detail ? ` (${res.detail})` : ''}`,
        });
      }
    }
  }

  const secondaryPhysics = evaluateSecondaryPhysicsStress(
    dt,
    gustWindMs,
    dropImpulseMs,
    thresholds,
    options.secondaryWindOverride
  );
  for (const [checkName, res] of Object.entries(secondaryPhysics.checks)) {
    totalChecks++;
    if (res.passed) {
      passedChecks++;
    } else {
      failures.push({
        scope: 'secondaryPhysics',
        check: checkName,
        measured: res.measured,
        limit: res.limit,
        unit: res.unit,
        message: `secondaryPhysics.${checkName} failed: ${res.measured} ${res.unit} vs limit ${res.limit} ${res.unit}`,
      });
    }
  }

  const eyeClearance = evaluateFirstPersonEyeClearance(
    nearPlaneM,
    thresholds.eyeClearanceMarginM,
    eyePitchMinDeg,
    eyePitchMaxDeg,
    eyePitchStepDeg,
    options.eyeLocalOffset,
    options.eyePitchForwardShiftM,
    { hoseMeshVisible: options.hoseMeshVisible, poses: options.eyePoses }
  );
  totalChecks++;
  if (eyeClearance.passed) {
    passedChecks++;
  } else {
    const hoseNote = eyeClearance.hoseHiddenIn1P ? '' : ' [pilot3d_o2_hose visible in 1P]';
    failures.push({
      scope: 'eyeClearance1P',
      check: eyeClearance.hoseHiddenIn1P ? 'minClearance' : 'hoseHiddenIn1P',
      measured: eyeClearance.minClearanceM,
      limit: eyeClearance.requiredClearanceM,
      unit: 'm',
      message: `eyeClearance1P failed in pose ${eyeClearance.worstPose} at pitch ${eyeClearance.worstPitchDeg}° (${eyeClearance.closestPart}): ${eyeClearance.minClearanceM} m <= ${eyeClearance.requiredClearanceM} m${hoseNote}`,
    });
  }

  const expressive = evaluateExpressiveChecks(dt, gravityMs2);
  totalChecks++;
  if (expressive.passed) {
    passedChecks++;
  } else {
    failures.push({
      scope: 'expressiveMotion',
      check: 'physicalityMatrix',
      measured: 0,
      limit: 1,
      unit: 'bool',
      message: 'expressiveMotion physicality matrix failed',
    });
  }

  if (options.realRigChecks) {
    const rrc = options.realRigChecks;
    const recordRealRig = (check: string, ok: boolean, measured: number, limit: number, unit: string, message: string): void => {
      totalChecks++;
      if (ok) {
        passedChecks++;
      } else {
        failures.push({
          scope: 'realRigChecks',
          check,
          measured,
          limit,
          unit,
          message,
        });
      }
    };
    recordRealRig(
      'drawables',
      rrc.totalDrawables <= 36,
      rrc.totalDrawables,
      36,
      'drawables',
      `realRig drawables ${rrc.totalDrawables} > 36`
    );
    recordRealRig(
      'boneLength',
      rrc.maxBoneLengthErrorM <= 0.001,
      rrc.maxBoneLengthErrorM,
      0.001,
      'm',
      `realRig maxBoneLengthErrorM ${rrc.maxBoneLengthErrorM} > 0.001`
    );
    recordRealRig(
      'handRegrab',
      rrc.handRegrabErrorM < 0.01,
      rrc.handRegrabErrorM,
      0.01,
      'm',
      `realRig handRegrabErrorM ${rrc.handRegrabErrorM} >= 0.01`
    );
    recordRealRig(
      '1pHideAndShadow',
      rrc.hoseHiddenIn1P && rrc.secondaryHiddenIn1P && rrc.headShadowProxyCastShadow,
      rrc.hoseHiddenIn1P && rrc.secondaryHiddenIn1P && rrc.headShadowProxyCastShadow ? 1 : 0,
      1,
      'bool',
      `realRig 1P hide/shadow failed (hoseHidden=${rrc.hoseHiddenIn1P}, secHidden=${rrc.secondaryHiddenIn1P}, headProxyCast=${rrc.headShadowProxyCastShadow})`
    );
    recordRealRig(
      'eyeClearance',
      rrc.minEyeClearanceM > 0.17,
      rrc.minEyeClearanceM,
      0.17,
      'm',
      `realRig minEyeClearanceM ${rrc.minEyeClearanceM} <= 0.17`
    );
    recordRealRig(
      'shaderMacros',
      rrc.shaderMacrosValid,
      rrc.shaderMacrosValid ? 1 : 0,
      1,
      'bool',
      'realRig shaderMacrosValid failed'
    );
    recordRealRig(
      'indexPivots',
      rrc.independentIndexPivots,
      rrc.independentIndexPivots ? 1 : 0,
      1,
      'bool',
      'realRig independentIndexPivots failed'
    );
    recordRealRig(
      'liveTreadmill',
      rrc.liveTreadmillPassed,
      Math.max(rrc.liveWalkMaxSlideM, rrc.liveJogMaxSlideM, rrc.liveSprintMaxSlideM),
      0.015,
      'm',
      `realRig live sim->rig treadmill failed (walk=${rrc.liveWalkMaxSlideM}/${rrc.liveWalkMaxSkateMs}/${rrc.liveWalkMaxSoleGapM}, jog=${rrc.liveJogMaxSlideM}/${rrc.liveJogMaxSkateMs}/${rrc.liveJogMaxSoleGapM}, sprint=${rrc.liveSprintMaxSlideM}/${rrc.liveSprintMaxSkateMs}/${rrc.liveSprintMaxSoleGapM})`
    );
    recordRealRig(
      'idleYawTurn',
      rrc.idleYawTurnPassed,
      rrc.idleYawBootLLocalX,
      -0.05,
      'm',
      `realRig idle yaw turn crossed legs (bootL.x=${rrc.idleYawBootLLocalX}, bootR.x=${rrc.idleYawBootRLocalX})`
    );
    recordRealRig(
      'bootSightline',
      rrc.bootSightlinePassed,
      rrc.bootSightlinePassed ? 1 : 0,
      1,
      'bool',
      `realRig standing -82° boot sightline failed (bootL=${rrc.bootSightlineHits.bootL}, bootR=${rrc.bootSightlineHits.bootR})`
    );
    recordRealRig(
      'slopeYawAlignment',
      rrc.slopeYawAlignedPassed,
      rrc.slopeYawMaxErrDeg,
      3.0,
      'deg',
      `realRig slope-yaw ankle alignment failed (maxErrDeg=${rrc.slopeYawMaxErrDeg})`
    );
    if (rrc.chestContinuousRecessPassed !== undefined) {
      recordRealRig(
        'chestContinuousRecess',
        rrc.chestContinuousRecessPassed,
        rrc.chestContinuousRecessPassed ? 1 : 0,
        1,
        'bool',
        'realRig continuous chest recess (-22° -> -50°) failed'
      );
    }
    if (rrc.liveMaxKneeAngVelRadS !== undefined) {
      recordRealRig(
        'liveKneeAngVel',
        rrc.liveMaxKneeAngVelRadS <= 24.0,
        rrc.liveMaxKneeAngVelRadS,
        24.0,
        'rad/s',
        `realRig liveMaxKneeAngVelRadS ${rrc.liveMaxKneeAngVelRadS} > 24`
      );
    }
    if (rrc.liveRomViolations !== undefined) {
      recordRealRig(
        'liveRomCompliance',
        rrc.liveRomViolations === 0,
        rrc.liveRomViolations,
        0,
        'violations',
        `realRig liveRomViolations ${rrc.liveRomViolations} > 0`
      );
    }
    if (rrc.multiGravityTreadmillPassed !== undefined) {
      recordRealRig(
        'multiGravityTreadmill',
        rrc.multiGravityTreadmillPassed,
        Math.max(
          rrc.pelagiaMaxSlideM ?? 0,
          rrc.saharaMaxSlideM ?? 0,
          rrc.slope20MaxSlideM ?? 0,
          rrc.slopeNeg20MaxSlideM ?? 0
        ),
        0.015,
        'm',
        `realRig Pelagia/Orion/Sahara/±20° slope treadmill failed (pel=${rrc.pelagiaMaxSlideM}, sah=${rrc.saharaMaxSlideM}, slope20=${rrc.slope20MaxSlideM}, slopeNeg20=${rrc.slopeNeg20MaxSlideM})`
      );
    }
    if (rrc.slideCrouchParityPassed !== undefined) {
      recordRealRig(
        'slideCrouchParity',
        rrc.slideCrouchParityPassed,
        rrc.slideEyeYM ?? 0,
        0.82,
        'm',
        `realRig slide/crouch parity failed (slideEyeY=${rrc.slideEyeYM}, slideBootLZ=${rrc.slideBootLZ})`
      );
    }
    if (rrc.spineSplitPassed !== undefined) {
      recordRealRig(
        'spineSplit',
        rrc.spineSplitPassed,
        rrc.thoracicYawRad ?? 0,
        rrc.lumbarYawRad ?? 0,
        'rad',
        `realRig differential lumbar/thoracic yaw failed (lumbar=${rrc.lumbarYawRad}, thoracic=${rrc.thoracicYawRad})`
      );
    }
    if (rrc.toeRollPassed !== undefined) {
      recordRealRig(
        'toeRoll',
        rrc.toeRollPassed,
        rrc.maxToeOffPitchRad ?? 0,
        0.25,
        'rad',
        `realRig toePivot toe-off pitch ${rrc.maxToeOffPitchRad} <= 0.25 rad`
      );
    }
    if (rrc.scannerPulseMonotonicPassed !== undefined) {
      recordRealRig(
        'scannerPulseMonotonic',
        rrc.scannerPulseMonotonicPassed,
        rrc.scannerPulseMonotonicPassed ? 1 : 0,
        1,
        'bool',
        'realRig scanner pulse ring failed monotonic outward expansion'
      );
    }
    if (rrc.nearPlaneStraddlingTris !== undefined) {
      recordRealRig(
        'nearPlaneStraddlingTris',
        rrc.nearPlaneStraddlingTris === 0,
        rrc.nearPlaneStraddlingTris,
        0,
        'tris',
        `realRig nearPlaneStraddlingTris ${rrc.nearPlaneStraddlingTris} > 0`
      );
    }
    if (rrc.frustumPoseCount !== undefined) {
      recordRealRig(
        'frustumPoseCount',
        rrc.frustumPoseCount >= 22,
        rrc.frustumPoseCount,
        22,
        'poses',
        `realRig frustumPoseCount ${rrc.frustumPoseCount} < 22`
      );
    }
    if (rrc.liveSpeederFrustumPassed !== undefined) {
      recordRealRig(
        'liveSpeederFrustum',
        rrc.liveSpeederFrustumPassed,
        rrc.liveSpeederFrustumMinZM ?? 0,
        0.175,
        'm',
        `realRig mounted speeder 1P frustum failed (minZ=${rrc.liveSpeederFrustumMinZM}, strad=${rrc.liveSpeederFrustumStraddlingTris})`
      );
    }
    if (rrc.liveMaxJointAngVelRadS !== undefined) {
      recordRealRig(
        'liveJointAngVel',
        rrc.liveMaxJointAngVelRadS <= 24.0,
        rrc.liveMaxJointAngVelRadS,
        24.0,
        'rad/s',
        `realRig liveMaxJointAngVelRadS ${rrc.liveMaxJointAngVelRadS} > 24`
      );
    }
    if (rrc.slideScarfMinYM !== undefined) {
      recordRealRig(
        'slideScarfFloor',
        rrc.slideScarfMinYM >= 0,
        rrc.slideScarfMinYM,
        0,
        'm',
        `realRig slideScarfMinYM ${rrc.slideScarfMinYM} < 0`
      );
    }
    if (rrc.backpackViolations !== undefined) {
      recordRealRig(
        'backpackCollider',
        rrc.backpackViolations === 0,
        rrc.backpackViolations,
        0,
        'penetrations',
        `realRig backpackViolations ${rrc.backpackViolations} > 0`
      );
    }
    if (rrc.scarfEdgeViolations !== undefined) {
      recordRealRig(
        'scarfEdgeCollider',
        rrc.scarfEdgeViolations === 0,
        rrc.scarfEdgeViolations,
        0,
        'penetrations',
        `realRig scarfEdgeViolations ${rrc.scarfEdgeViolations} > 0`
      );
    }
    if (rrc.handTargetIkPassed !== undefined) {
      recordRealRig(
        'handTargetIk',
        rrc.handTargetIkPassed,
        Math.max(rrc.maxHandTargetIkErrorM ?? 0, rrc.vineRopeChordMaxDistM ?? 0),
        0.025,
        'm',
        `realRig handTargetIk failed (maxHandErr=${rrc.maxHandTargetIkErrorM}, vineChordDist=${rrc.vineRopeChordMaxDistM}, vineEyeMin=${rrc.vineEyeMinClearanceM}, vineY=${rrc.vineHandsMinYNdc}..${rrc.vineHandsMaxYNdc})`
      );
    }
    if (rrc.vineMaxWidthPct !== undefined) {
      recordRealRig(
        'vineMaxWidthPct',
        rrc.vineMaxWidthPct <= 4.5,
        rrc.vineMaxWidthPct,
        4.5,
        '%',
        `realRig vineMaxWidthPct ${rrc.vineMaxWidthPct}% > 4.5% (apex=${rrc.vineMaxWidthApexPct}%, pitch+0.22=${rrc.vineMaxWidthPitch22Pct}%)`
      );
    }
    if (rrc.vineMaxWidthApexPct !== undefined) {
      recordRealRig(
        'vineMaxWidthApexPct',
        rrc.vineMaxWidthApexPct <= 5.5,
        rrc.vineMaxWidthApexPct,
        5.5,
        '%',
        `realRig vineMaxWidthApexPct ${rrc.vineMaxWidthApexPct}% > 5.5%`
      );
    }
    if (rrc.vineMinElbowDeg !== undefined) {
      recordRealRig(
        'vineMinElbowDeg',
        rrc.vineMinElbowDeg >= 28,
        rrc.vineMinElbowDeg,
        28,
        'deg',
        `realRig vineMinElbowDeg ${rrc.vineMinElbowDeg}° < 28°`
      );
    }
    if (rrc.vineMaxWidthPitch22Pct !== undefined) {
      recordRealRig(
        'vineMaxWidthPitch22',
        rrc.vineMaxWidthPitch22Pct <= 5.5,
        rrc.vineMaxWidthPitch22Pct,
        5.5,
        '%',
        `realRig vineMaxWidthPitch22Pct ${rrc.vineMaxWidthPitch22Pct}% > 5.5%`
      );
    }
    if (rrc.vinePalmTowardRopeDot !== undefined) {
      recordRealRig(
        'vinePalmTowardRopeDot',
        rrc.vinePalmTowardRopeDot >= 0.48,
        rrc.vinePalmTowardRopeDot,
        0.48,
        'dot',
        `realRig vinePalmTowardRopeDot ${rrc.vinePalmTowardRopeDot} < 0.48`
      );
    }
    if (rrc.vineOuterPalmDotMin !== undefined) {
      recordRealRig(
        'vineOuterPalmDotMin',
        rrc.vineOuterPalmDotMin >= 0.65,
        rrc.vineOuterPalmDotMin,
        0.65,
        'dot',
        `realRig vineOuterPalmDotMin ${rrc.vineOuterPalmDotMin} < 0.65`
      );
    }
    if (rrc.vineCircumThumbDotMin !== undefined) {
      recordRealRig(
        'vineCircumThumbDotMin',
        rrc.vineCircumThumbDotMin >= 0.78,
        rrc.vineCircumThumbDotMin,
        0.78,
        'dot',
        `realRig vineCircumThumbDotMin ${rrc.vineCircumThumbDotMin} < 0.78`
      );
    }
    if (rrc.vineCircumFingerUpMax !== undefined) {
      recordRealRig(
        'vineCircumFingerUpMax',
        rrc.vineCircumFingerUpMax <= 0.56,
        rrc.vineCircumFingerUpMax,
        0.56,
        'dot',
        `realRig vineCircumFingerUpMax ${rrc.vineCircumFingerUpMax} > 0.56`
      );
    }
    if (rrc.vineMinWristSepM !== undefined) {
      recordRealRig(
        'vineMinWristSepM',
        rrc.vineMinWristSepM >= 0.11,
        rrc.vineMinWristSepM,
        0.11,
        'm',
        `realRig vineMinWristSepM ${rrc.vineMinWristSepM} < 0.11m`
      );
    }
    if (rrc.vineHandOverlapCount !== undefined) {
      recordRealRig(
        'vineHandOverlapCount',
        rrc.vineHandOverlapCount === 0,
        rrc.vineHandOverlapCount,
        0,
        'count',
        `realRig vineHandOverlapCount ${rrc.vineHandOverlapCount} > 0`
      );
    }
    if (rrc.vineMinHandToOppForeM !== undefined) {
      recordRealRig(
        'vineMinHandToOppForeM',
        rrc.vineMinHandToOppForeM >= 0.044,
        rrc.vineMinHandToOppForeM,
        0.044,
        'm',
        `realRig vineMinHandToOppForeM ${rrc.vineMinHandToOppForeM} < 0.044m`
      );
    }
    if (rrc.stationaryCrouchSymmetryPassed !== undefined) {
      recordRealRig(
        'stationaryCrouchSymmetry',
        rrc.stationaryCrouchSymmetryPassed,
        rrc.stationaryCrouchSymmetryPassed ? 1 : 0,
        1,
        'bool',
        'realRig stationary crouch hands are asymmetric'
      );
    }
    if (rrc.vineFingerMinDistM !== undefined) {
      recordRealRig(
        'vineFingerMinDist',
        rrc.vineFingerMinDistM <= 0.028,
        rrc.vineFingerMinDistM,
        0.028,
        'm',
        `realRig vineFingerMinDistM ${rrc.vineFingerMinDistM} > 0.028m`
      );
    }
    if (rrc.vineFingerMaxDistM !== undefined) {
      recordRealRig(
        'vineFingerMaxDist',
        rrc.vineFingerMaxDistM <= 0.053,
        rrc.vineFingerMaxDistM,
        0.053,
        'm',
        `realRig vineFingerMaxDistM ${rrc.vineFingerMaxDistM} > 0.053m`
      );
    }
    if (rrc.vineFingerCoreClearMinM !== undefined) {
      recordRealRig(
        'vineFingerCoreClearMin',
        rrc.vineFingerCoreClearMinM >= 0.005,
        rrc.vineFingerCoreClearMinM,
        0.005,
        'm',
        `realRig vineFingerCoreClearMinM ${rrc.vineFingerCoreClearMinM} < 0.005m`
      );
    }
    if (rrc.vineLiveConvergeErr60msM !== undefined) {
      recordRealRig(
        'vineLiveConvergeErr60ms',
        rrc.vineLiveConvergeErr60msM <= 0.025,
        rrc.vineLiveConvergeErr60msM,
        0.025,
        'm',
        `realRig vineLiveConvergeErr60msM ${rrc.vineLiveConvergeErr60msM} > 0.025m`
      );
    }
    if (rrc.vineLivePreWarmAirTicks !== undefined) {
      recordRealRig(
        'vineLivePreWarmAirTicks',
        rrc.vineLivePreWarmAirTicks >= 10,
        rrc.vineLivePreWarmAirTicks,
        10,
        'ticks',
        `realRig vineLivePreWarmAirTicks ${rrc.vineLivePreWarmAirTicks} < 10`
      );
    }
    if (rrc.vineHandsInFrontOfRope !== undefined) {
      recordRealRig(
        'vineHandsInFrontOfRope',
        rrc.vineHandsInFrontOfRope === true,
        rrc.vineHandsInFrontOfRope ? 1 : 0,
        1,
        'bool',
        'realRig vineHandsInFrontOfRope failed (hand behind rope centerline)'
      );
    }
    if (rrc.vineEyeMinClearanceM !== undefined) {
      recordRealRig(
        'vineEyeMinClearance',
        rrc.vineEyeMinClearanceM >= 0.32,
        rrc.vineEyeMinClearanceM,
        0.32,
        'm',
        `realRig vineEyeMinClearanceM ${rrc.vineEyeMinClearanceM} < 0.32m`
      );
    }
    if (rrc.wallRunPalmDot !== undefined) {
      recordRealRig(
        'wallRunPalmDot',
        rrc.wallRunPalmDot >= 0.88,
        rrc.wallRunPalmDot,
        0.88,
        'dot',
        `realRig wallRunPalmDot ${rrc.wallRunPalmDot} < 0.88`
      );
    }
    if (rrc.wallRunMaxGap !== undefined) {
      recordRealRig(
        'wallRunMaxGap',
        rrc.wallRunMaxGap <= 0.02,
        rrc.wallRunMaxGap,
        0.02,
        'm',
        `realRig wallRunMaxGap ${rrc.wallRunMaxGap} > 0.02m`
      );
    }
    if (rrc.wallRunMaxPenetrationM !== undefined) {
      recordRealRig(
        'wallRunMaxPenetration',
        rrc.wallRunMaxPenetrationM >= -0.025 && rrc.wallRunMaxPenetrationM <= 0.005,
        rrc.wallRunMaxPenetrationM,
        0.005,
        'm',
        `realRig wallRunMaxPenetrationM ${rrc.wallRunMaxPenetrationM} outside [-0.025, 0.005]m`
      );
    }
    if (rrc.wallRunHandInFov !== undefined) {
      recordRealRig(
        'wallRunHandInFov',
        rrc.wallRunHandInFov === true,
        rrc.wallRunHandInFov ? 1 : 0,
        1,
        'bool',
        'realRig wall_run braced hand projected outside 1P FOV [0.02..0.98] x [0.05..0.98] by t <= 100ms'
      );
    }
    if (rrc.vaultPalmDownY !== undefined) {
      recordRealRig(
        'vaultPalmDownY',
        rrc.vaultPalmDownY <= -0.82,
        rrc.vaultPalmDownY,
        -0.82,
        'y',
        `realRig vaultPalmDownY ${rrc.vaultPalmDownY} > -0.82`
      );
    }
    if (rrc.speedVaultLiveMaxErrM !== undefined) {
      recordRealRig(
        'speedVaultLiveMaxErr',
        rrc.speedVaultLiveMaxErrM <= 0.025,
        rrc.speedVaultLiveMaxErrM,
        0.025,
        'm',
        `realRig speedVaultLiveMaxErrM ${rrc.speedVaultLiveMaxErrM} > 0.025m`
      );
    }
    if (rrc.speedVaultMinHandClearanceM !== undefined) {
      recordRealRig(
        'speedVaultMinHandClearance',
        rrc.speedVaultMinHandClearanceM >= -0.005,
        rrc.speedVaultMinHandClearanceM,
        -0.005,
        'm',
        `realRig speedVaultMinHandClearanceM ${rrc.speedVaultMinHandClearanceM} < -0.005m`
      );
    }
    if (rrc.speedVaultHandInFov !== undefined) {
      recordRealRig(
        'speedVaultHandInFov',
        rrc.speedVaultHandInFov === true,
        rrc.speedVaultHandInFov ? 1 : 0,
        1,
        'bool',
        'realRig speed_vault planted left hand projected outside 1P FOV [0.12..0.88] x [0.52..0.92]'
      );
    }
    if (rrc.slideEntry100msPassed !== undefined) {
      recordRealRig(
        'slideEntry100ms',
        rrc.slideEntry100msPassed,
        rrc.slideEntry100msEyeYM ?? 0,
        0.82,
        'm',
        `realRig 100ms sprint->slide failed (eyeY=${rrc.slideEntry100msEyeYM}, bootLYNdc=${rrc.slideEntry100msBootLYNdc})`
      );
    }
    if (rrc.renderedScarfBackpackViolations !== undefined) {
      recordRealRig(
        'renderedScarfBackpack',
        rrc.renderedScarfBackpackViolations === 0,
        rrc.renderedScarfBackpackViolations,
        0,
        'penetrations',
        `realRig renderedScarfBackpackViolations ${rrc.renderedScarfBackpackViolations} > 0`
      );
    }
    if (rrc.scarfRootGapM !== undefined) {
      recordRealRig(
        'scarfRootAttachment',
        rrc.scarfRootGapM <= 0.015,
        rrc.scarfRootGapM,
        0.015,
        'm',
        `realRig scarfRootGapM ${rrc.scarfRootGapM} > 0.015m`
      );
    }
    if (rrc.scarfChevronViolations !== undefined) {
      recordRealRig(
        'scarfChevronClearance',
        rrc.scarfChevronViolations === 0,
        rrc.scarfChevronViolations,
        0,
        'hits',
        `realRig scarfChevronViolations ${rrc.scarfChevronViolations} > 0`
      );
    }
    if (rrc.liveTransitionsPassed !== undefined) {
      recordRealRig(
        'liveTransitions',
        rrc.liveTransitionsPassed,
        rrc.liveTransitionsPassed ? 1 : 0,
        1,
        'bool',
        `realRig live transitions failed (maxW=${rrc.liveTransitionsMaxJointAngVelRadS}, maxPelStep=${rrc.liveTransitionsMaxPelvisStepM}, maxEyeStep=${rrc.liveTransitionsMaxEyeStepM}, worst=${rrc.liveTransitionsWorstJoint}, romViol=${rrc.liveTransitionsRomViolations})`
      );
    }
    if (rrc.liveTransitionsMaxEyeStepM !== undefined) {
      recordRealRig(
        'liveTransitionsEyeStep',
        rrc.liveTransitionsMaxEyeStepM <= 0.03,
        rrc.liveTransitionsMaxEyeStepM,
        0.03,
        'm',
        `realRig liveTransitionsMaxEyeStepM ${rrc.liveTransitionsMaxEyeStepM} > 0.03m`
      );
    }
    if (rrc.handChiralityValid !== undefined) {
      recordRealRig(
        'handChirality',
        rrc.handChiralityValid,
        rrc.handChiralityValid ? 1 : 0,
        1,
        'bool',
        `realRig handChiralityValid failed (dotL=${rrc.handChiralityDotL}, dotR=${rrc.handChiralityDotR})`
      );
    }
    if (rrc.embodiedChiralityValid !== undefined) {
      recordRealRig(
        'embodiedChirality',
        rrc.embodiedChiralityValid,
        rrc.embodiedChiralityValid ? 1 : 0,
        1,
        'bool',
        `realRig embodiedChiralityValid failed (dotL=${rrc.embodiedChiralityDotL}, dotR=${rrc.embodiedChiralityDotR})`
      );
    }
    if (rrc.upperArmsVisibleIn1P !== undefined) {
      recordRealRig(
        'upperArmsVisibleIn1P',
        rrc.upperArmsVisibleIn1P,
        rrc.upperArmsVisibleIn1P ? 1 : 0,
        1,
        'bool',
        'realRig upperArmsVisibleIn1P failed (upperGroup hidden in 1P)'
      );
    }
    if (rrc.vineThumbUpValid !== undefined) {
      recordRealRig(
        'vineThumbUp',
        rrc.vineThumbUpValid,
        Math.min(rrc.vineMinThumbUpDotL ?? 0, rrc.vineMinThumbUpDotR ?? 0),
        0.5,
        'dot',
        `realRig vineThumbUpValid failed (dotL=${rrc.vineMinThumbUpDotL}, dotR=${rrc.vineMinThumbUpDotR})`
      );
    }
    if (rrc.wallRunThumbValid !== undefined) {
      recordRealRig(
        'wallRunThumb',
        rrc.wallRunThumbValid,
        rrc.wallRunMinThumbDirDot ?? 0,
        0.4,
        'dot',
        `realRig wallRunThumbValid failed (dirDot=${rrc.wallRunMinThumbDirDot}, minY=${rrc.wallRunMinThumbY})`
      );
    }
    if (rrc.speedVaultRightHandLowValid !== undefined) {
      recordRealRig(
        'speedVaultRightHandLow',
        rrc.speedVaultRightHandLowValid,
        rrc.speedVaultRightHandMaxSpineY ?? 1,
        PILOT_RIG_METRICS.headPivotY - 0.12,
        'm',
        `realRig speedVaultRightHandLowValid failed (maxSpineY=${rrc.speedVaultRightHandMaxSpineY})`
      );
    }
    if (rrc.kongVaultDualPalmValid !== undefined) {
      recordRealRig(
        'kongVaultDualPalm',
        rrc.kongVaultDualPalmValid,
        rrc.kongVaultMinPalmDownDot ?? 0,
        0.85,
        'dot',
        `realRig kongVaultDualPalmValid failed (preR=${rrc.kongVaultPreReachRightTicks}, minPalmDown=${rrc.kongVaultMinPalmDownDot}, maxFingerCurl=${rrc.kongVaultMaxFingerCurlRad}, maxForePron=${rrc.kongVaultMaxForePronAbsRad})`
      );
    }
    if (rrc.vineLiveArmKinematicsValid !== undefined) {
      recordRealRig(
        'vineLiveArmKinematics',
        rrc.vineLiveArmKinematicsValid,
        rrc.vineLiveMaxArmAngVelRadS ?? 0,
        24.0,
        'rad/s',
        `realRig vineLiveArmKinematicsValid failed (maxArmW=${rrc.vineLiveMaxArmAngVelRadS}, romViol=${rrc.vineLiveArmRomViolations})`
      );
    }
    if (rrc.vineMinHandToOppForeSurfaceM !== undefined) {
      recordRealRig(
        'vineMinHandToOppForeSurfaceM',
        rrc.vineMinHandToOppForeSurfaceM >= 0.012,
        rrc.vineMinHandToOppForeSurfaceM,
        0.012,
        'm',
        `realRig vineMinHandToOppForeSurfaceM ${rrc.vineMinHandToOppForeSurfaceM} < 0.012m`
      );
    }
    if (rrc.scarfRootVisibilityPassed !== undefined) {
      recordRealRig(
        'scarfRootVisibility',
        rrc.scarfRootVisibilityPassed,
        rrc.scarfRootMinWidthXM ?? 0,
        0.012,
        'm',
        `realRig scarfRootVisibility failed (rootMinWidthX=${rrc.scarfRootMinWidthXM})`
      );
    }
    if (rrc.swimStrokePassed !== undefined) {
      recordRealRig(
        'swimStroke',
        rrc.swimStrokePassed,
        rrc.swimStrokeRangeYM ?? 0,
        0.62,
        'm',
        `realRig swimStroke failed (rangeY=${rrc.swimStrokeRangeYM}, maxAbsX=${rrc.swimStrokeMaxAbsXM}, oppCorr=${rrc.swimStrokeOppCorr}, romViol=${rrc.swimStrokeRomViolations})`
      );
    }
  }

  const passedRegimes = regimes.filter((r) => r.passed).length;
  const failedChecks = totalChecks - passedChecks;
  const score = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 10000) / 100 : 100;

  return {
    schemaVersion: LOCOMOTION_LAB_SCHEMA_VERSION,
    labName: 'laminar-79-locomotion-lab',
    passed: failedChecks === 0,
    score,
    config: {
      sampleRateHz,
      dtSec: roundMetric(dt),
      gravityMs2: roundMetric(gravityMs2),
      nearPlaneM: roundMetric(nearPlaneM),
      eyePitchMinDeg,
      eyePitchMaxDeg,
      gustWindMs,
      dropImpulseMs,
      regimes: selectedRegimes,
      thresholds,
    },
    summary: {
      totalRegimes: regimes.length,
      passedRegimes,
      totalChecks,
      passedChecks,
      failedChecks,
      totalSamples,
      totalRomViolations: romViolations.length,
    },
    aggregates: {
      maxFootSlideM: roundMetric(aggFootSlide),
      maxSkateSpeedMs: roundMetric(aggSkateSpeed),
      maxGroundedSoleGapM: roundMetric(aggSoleGap),
      maxBoneLengthErrorM: roundMetric(aggBoneErr),
      maxJointAngularVelRadS: roundMetric(aggAngVel),
      totalRomViolations: romViolations.length,
      maxC1PosError: roundMetric(aggC1Pos),
      maxC1DerivError: roundMetric(aggC1Deriv),
      maxSecondarySegmentErrorM: secondaryPhysics.maxSegmentErrorM,
      maxO2EndpointErrorM: secondaryPhysics.maxO2EndpointErrorM,
      minEyeClearanceM: eyeClearance.minClearanceM,
    },
    regimes,
    secondaryPhysics,
    eyeClearance,
    expressive,
    ...(options.realRigChecks ? { realRigChecks: options.realRigChecks } : {}),
    romViolations,
    failures,
  };
}

export interface GlslMacroAuditResult {
  valid: boolean;
  hasDefinedNumLights: boolean;
  unbalancedIfDepth: number;
}

/** Static guard checking GLSL source for forbidden defined(NUM_*_LIGHTS) and unbalanced #if/#endif. */
export function auditGlslMacroBalance(source: string): GlslMacroAuditResult {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const hasDefinedNumLights = /defined\s*\(\s*NUM_[A-Z0-9_]*LIGHTS\s*\)/.test(stripped);
  let depth = 0;
  let minDepth = 0;
  const lines = stripped.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^#\s*(?:if|ifdef|ifndef)\b/.test(trimmed)) {
      depth++;
    } else if (/^#\s*endif\b/.test(trimmed)) {
      depth--;
      if (depth < minDepth) minDepth = depth;
    }
  }
  const unbalancedIfDepth = minDepth < 0 ? minDepth : depth;
  return {
    valid: !hasDefinedNumLights && unbalancedIfDepth === 0,
    hasDefinedNumLights,
    unbalancedIfDepth,
  };
}

/** Deterministic pretty-printed JSON serializer for Playwright & Blind Grader artifacts. */
export function serializeLocomotionLabReport(report: LocomotionLabReport): string {
  return JSON.stringify(report, null, 2);
}

export { RAD_TO_DEG };

/** Runs live Three.js pilot rig validation checks against the real sim/render constants. */
export async function runRealRigChecks(): Promise<RealRigChecksSummary> {
  const [
    pilotMod,
    threeMod,
    ikHandsMod,
    parkourMeshesMod,
    speederSceneMod,
    encountersMod,
    regionTerrainMod,
    hbDynMod,
    wsDynMod,
    vehModeMod,
  ] = await Promise.all([
    import('./pilot3dModel'),
    import('three'),
    import('../cockpit/ikHands'),
    import('../render/surface/parkourMeshes'),
    import('../render/speederScene'),
    import('../campaign/encounters'),
    import('../sim/regionTerrain'),
    import('../speeders/hoverboardDynamics'),
    import('../speeders/windsurfDynamics'),
    import('../sim/vehicleMode'),
  ]);
  const VINE_ROPE_TAIL_EXT_M = parkourMeshesMod.VINE_ROPE_TAIL_EXT_M;
  const VINE_ROPE_RADIUS_M = parkourMeshesMod.VINE_ROPE_RADIUS_M;
  const model = pilotMod.createPilot3DModel();
  try {
        const baseParams = {
          leanX: 0,
          leanZ: 0,
          crouch: 0,
          armReach: 0.15,
          sailSide: 1,
          windPull: 0,
          walkPhase: 0.4,
          breathRateHz: 0.3,
          agsmActive: false,
          boostLevel: 0,
          airborne: false,
        };
        const dt = 1 / 60;
        let simTime = 0;
        const getPos = (name: string) => {
          const obj = model.group.getObjectByName(name)!;
          const v = new threeMod.Vector3();
          obj.getWorldPosition(v);
          return v;
        };
        let maxBoneErr = 0;
        for (const pose of ['walking', 'sprinting', 'crouching', 'sliding', 'skill_roll'] as const) {
          for (let i = 0; i < 40; i++) {
            simTime += dt;
            model.update(
              pose,
              {
                ...baseParams,
                walkPhase: i * 0.18,
                crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
              },
              dt,
              simTime
            );
          }
          model.group.updateMatrixWorld(true);
          maxBoneErr = Math.max(
            maxBoneErr,
            Math.abs(getPos('pilot3d_thigh_l').distanceTo(getPos('pilot3d_knee_l')) - PILOT_RIG_METRICS.thighLen),
            Math.abs(getPos('pilot3d_knee_l').distanceTo(getPos('pilot3d_boot_l')) - PILOT_RIG_METRICS.shinLen),
            Math.abs(getPos('pilot3d_thigh_r').distanceTo(getPos('pilot3d_knee_r')) - PILOT_RIG_METRICS.thighLen),
            Math.abs(getPos('pilot3d_knee_r').distanceTo(getPos('pilot3d_boot_r')) - PILOT_RIG_METRICS.shinLen),
            Math.abs(getPos('pilot3d_arm_upper_l').distanceTo(getPos('pilot3d_elbow_l')) - PILOT_RIG_METRICS.upperArmLen),
            Math.abs(getPos('pilot3d_elbow_l').distanceTo(getPos('pilot3d_hand_l')) - PILOT_RIG_METRICS.foreArmLen),
            Math.abs(getPos('pilot3d_arm_upper_r').distanceTo(getPos('pilot3d_elbow_r')) - PILOT_RIG_METRICS.upperArmLen),
            Math.abs(getPos('pilot3d_elbow_r').distanceTo(getPos('pilot3d_hand_r')) - PILOT_RIG_METRICS.foreArmLen)
          );
        }
        model.setLocomotionContext({ handTargetL: { x: -0.3, y: 1.4, z: -0.25 }, handLockL: 1 });
        for (let i = 0; i < 10; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
        model.setLocomotionContext({ handTargetL: null, handLockL: 0 });
        for (let i = 0; i < 5; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
        const regrab = { x: -0.28, y: 1.25, z: -0.38 };
        model.setLocomotionContext({ handTargetL: regrab, handLockL: 1 });
        for (let i = 0; i < 10; i++) model.update('standing_idle', baseParams, dt, (simTime += dt));
        model.group.updateMatrixWorld(true);
        const handL = getPos('pilot3d_hand_l');
        const handRegrabErrorM = Math.hypot(handL.x - regrab.x, handL.y - regrab.y, handL.z - regrab.z);

        model.setLocomotionContext(null);
        model.setFirstPersonMode(true);
        const hose = model.group.getObjectByName('pilot3d_o2_hose');
        const sec = model.group.getObjectByName('pilot3d_secondary_chains');
        const headShadowProxy = model.group.getObjectByName('pilot3d_head_shadow_proxy') as {
          visible?: boolean;
          castShadow?: boolean;
        } | undefined;
        const eyePos = new threeMod.Vector3();
        const vTmp = new threeMod.Vector3();
        const vTmp1 = new threeMod.Vector3();
        const vTmp2 = new threeMod.Vector3();
        const sweepPitchesDeg = [
          -82, -72, -62, -52, -50, -45, -42, -32, -26, -25, -22, -12, -2, 0, 10, 20, 30, 40, 50, 60, 70, 82,
        ];
        const nearPlane = DEFAULT_NEAR_PLANE_M;
        const flowMaxTanHalfV = Math.tan(ON_FOOT_MAX_FOV_DEG * 0.5 * DEG_TO_RAD);
        const tanHalfV = flowMaxTanHalfV;
        const tanHalfH = flowMaxTanHalfV * (16 / 9);
        const frustumPoses = [
          'standing_idle',
          'crouching',
          'sliding',
          'skill_roll',
          'vine_swing',
          'wall_run_left',
          'wall_run_right',
          'wall_climb',
          'mantling',
          'vaulting',
          'scanning',
          'hoverboard_stance',
          'windsurf_stance',
          'swimming',
          'wading',
          'walking',
          'jogging',
          'sprinting',
          'airborne_fall',
          'stumble',
          'bracing',
          'turn_pivot',
          'boarding_climb',
        ] as const;
        let minEyeClearanceM = Infinity;
        let nearPlaneStraddlingTris = 0;
        const toCamSpace = (p: typeof vTmp, sinP: number, cosP: number) => {
          const dx = p.x - eyePos.x;
          const dy = p.y - eyePos.y;
          const dz = p.z - eyePos.z;
          return { x: dx, y: dy * cosP + dz * sinP, z: dy * sinP - dz * cosP };
        };
        const vsCourseLab = buildVelvetShearCourse();
        const vineAnchorPiece = vsCourseLab.pieces.find((p) => p.id === 'vs_vine_anchor_1') ?? vsCourseLab.pieces[0];
        const vineStLab = createParkourState();
        const vineOutLab = createParkourOutput();
        const vineInpLab = {
          moveForward: 1,
          moveRight: 0,
          yawRad: 0,
          upHeld: true,
          upPressed: false,
          downHeld: false,
          downPressed: false,
          quickTurnPressed: false,
        };
        let upperArmsVisibleIn1P = true;
        const scanFrustumMeshPass = (sinP: number, cosP: number) => {
          const upArmL = model.group.getObjectByName('pilot3d_arm_upper_l');
          const upArmR = model.group.getObjectByName('pilot3d_arm_upper_r');
          if (!upArmL?.visible || !upArmR?.visible) {
            upperArmsVisibleIn1P = false;
          }
          model.group.traverse((obj) => {
            const mesh = obj as {
              isMesh?: boolean;
              isSkinnedMesh?: boolean;
              getVertexPosition?: (idx: number, target: typeof vTmp) => typeof vTmp;
              name: string;
              visible: boolean;
              parent: { visible: boolean; parent: unknown } | null;
              geometry?: {
                index?: { count: number; getX: (k: number) => number } | null;
                getAttribute: (n: string) => { count: number; getX: (k: number) => number; getY: (k: number) => number; getZ: (k: number) => number } | undefined;
              };
              matrixWorld: typeof obj.matrixWorld;
            };
            if (!mesh.isMesh || mesh.name === 'pilot3d_head_shadow_proxy' || mesh.name === 'tool_vfx' || !mesh.geometry) return;
            let p: { visible: boolean; parent: unknown } | null = mesh;
            while (p) {
              if (!p.visible) return;
              p = p.parent as { visible: boolean; parent: unknown } | null;
            }
            const pa = mesh.geometry.getAttribute('position');
            if (!pa) return;
            const readVert = (idx: number, dst: typeof vTmp) => {
              if (mesh.isSkinnedMesh && typeof mesh.getVertexPosition === 'function') {
                mesh.getVertexPosition(idx, dst).applyMatrix4(mesh.matrixWorld);
              } else {
                dst.set(pa.getX(idx), pa.getY(idx), pa.getZ(idx)).applyMatrix4(mesh.matrixWorld);
              }
            };
            for (let k = 0; k < pa.count; k++) {
              readVert(k, vTmp);
              const c = toCamSpace(vTmp, sinP, cosP);
              if (c.z > 0 && Math.abs(c.x) <= c.z * tanHalfH && Math.abs(c.y) <= c.z * tanHalfV) {
                if (c.z < minEyeClearanceM) minEyeClearanceM = c.z;
              }
            }
            const ix = mesh.geometry.index;
            const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
            for (let t = 0; t < triCount; t++) {
              readVert(ix ? ix.getX(t * 3) : t * 3, vTmp);
              readVert(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, vTmp1);
              readVert(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, vTmp2);
              const c0 = toCamSpace(vTmp, sinP, cosP);
              const c1 = toCamSpace(vTmp1, sinP, cosP);
              const c2 = toCamSpace(vTmp2, sinP, cosP);
              if (Math.min(c0.z, c1.z, c2.z) < nearPlane && Math.max(c0.z, c1.z, c2.z) > nearPlane) {
                const edges: readonly [typeof c0, typeof c0][] = [
                  [c0, c1],
                  [c1, c2],
                  [c2, c0],
                ];
                for (let e = 0; e < 3; e++) {
                  const a = edges[e][0];
                  const b = edges[e][1];
                  if ((a.z < nearPlane && b.z >= nearPlane) || (b.z < nearPlane && a.z >= nearPlane)) {
                    const f = (nearPlane - a.z) / (b.z - a.z);
                    const ixX = a.x + (b.x - a.x) * f;
                    const ixY = a.y + (b.y - a.y) * f;
                    if (Math.abs(ixX) <= nearPlane * tanHalfH && Math.abs(ixY) <= nearPlane * tanHalfV) {
                      nearPlaneStraddlingTris++;
                      break;
                    }
                  }
                }
              }
            }
          });
        };
        const sweepPhases = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5] as const;
        for (const pose of frustumPoses) {
          const vineThetas = pose === 'vine_swing' ? [-0.85, -0.45, 0, 0.45, 0.85] : [0];
          const posePhases = pose === 'vine_swing' ? ([0] as const) : sweepPhases;
          for (const theta of vineThetas) {
            let vineTL = { x: 0, y: 0, z: 0 };
            let vineTR = { x: 0, y: 0, z: 0 };
            if (pose === 'vine_swing') {
              vineStLab.mode = 'vine_swing';
              vineStLab.activePieceId = vineAnchorPiece.id;
              vineStLab.activePieceKind = 'vine_anchor';
              vineStLab.vineAnchorX = vineAnchorPiece.x;
              vineStLab.vineAnchorY = vineAnchorPiece.obb.cy - vineAnchorPiece.obb.hy + 0.04;
              vineStLab.vineAnchorZ = vineAnchorPiece.z;
              vineStLab.vineDirX = 0;
              vineStLab.vineDirZ = -1;
              vineStLab.vineLength = vineAnchorPiece.ropeLength || 7.2;
              vineStLab.vineTheta = theta;
              vineStLab.vineOmega = 0;
              vineStLab.yawRad = 0;
              vineStLab.stateTimer = 0.2;
              vineStLab.lastUpHeld = true;
              stepParkour(vineStLab, vineOutLab, vineInpLab, vsCourseLab.pieces, () => 0, () => -500, 9.81, dt);
              vineTL = { x: vineOutLab.handTargetLX, y: vineOutLab.handTargetLY, z: vineOutLab.handTargetLZ };
              vineTR = { x: vineOutLab.handTargetRX, y: vineOutLab.handTargetRY, z: vineOutLab.handTargetRZ };
            }
            for (const phase of posePhases) {
              if (pose === 'vine_swing') {
                model.resetContactPinState();
                model.group.position.set(vineStLab.x, vineStLab.y, vineStLab.z);
                model.group.rotation.y = vineStLab.yawRad;
              } else {
                model.resetContactPinState();
                model.group.position.set(0, 0, 0);
                model.group.rotation.y = 0;
              }
              const wp = pose === 'vine_swing' ? theta * 1.2 : phase;
              for (let i = 0; i < 45; i++) {
                simTime += dt;
                if (pose === 'vine_swing') {
                  model.setLocomotionContext({
                    eyePitchRad: 0,
                    handTargetL: vineTL,
                    handTargetR: vineTR,
                    handLockL: 1,
                    handLockR: 1,
                  });
                } else if (pose === 'scanning') {
                  model.setLocomotionContext({ eyePitchRad: 0, activeTool: 'scanner', scanPulse: 0.5 });
                } else {
                  model.setLocomotionContext({ eyePitchRad: 0 });
                }
                model.update(
                  pose,
                  {
                    ...baseParams,
                    crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
                    walkPhase: wp,
                    airborne: pose === 'vine_swing' || pose === 'vaulting',
                  },
                  dt,
                  simTime
                );
              }
              for (const pitchDeg of sweepPitchesDeg) {
                const pRad = pitchDeg * DEG_TO_RAD;
                const sinP = Math.sin(pRad);
                const cosP = Math.cos(pRad);
                if (pose === 'vine_swing') {
                  model.setLocomotionContext({
                    eyePitchRad: pRad,
                    handTargetL: vineTL,
                    handTargetR: vineTR,
                    handLockL: 1,
                    handLockR: 1,
                  });
                } else if (pose === 'scanning') {
                  model.setLocomotionContext({ eyePitchRad: pRad, activeTool: 'scanner', scanPulse: 0.5 });
                } else {
                  model.setLocomotionContext({ eyePitchRad: pRad });
                }
                model.update(
                  pose,
                  {
                    ...baseParams,
                    crouch: pose === 'crouching' ? 0.55 : pose === 'sliding' ? 0.8 : 0,
                    walkPhase: wp,
                    airborne: pose === 'vine_swing' || pose === 'vaulting',
                  },
                  dt,
                  (simTime += dt)
                );
                model.group.updateMatrixWorld(true);
                model.getFirstPersonEyeWorldPos(eyePos, pRad);
                scanFrustumMeshPass(sinP, cosP);
              }
              if (pose === 'hoverboard_stance' || pose === 'windsurf_stance') {
                const neutralRad = pose === 'hoverboard_stance' ? -0.26 : -0.12;
                model.setLocomotionContext({ eyePitchRad: neutralRad });
                model.update(pose, { ...baseParams, crouch: 0, walkPhase: wp, airborne: false }, dt, (simTime += dt));
                model.group.updateMatrixWorld(true);
                model.getFirstPersonEyeWorldPos(eyePos, neutralRad);
                scanFrustumMeshPass(Math.sin(neutralRad), Math.cos(neutralRad));
              }
            }
          }
        }
        // Loaded 1P speeder frustum sweep matching real speederScene.ts extremes (max carve/boost/charge hoverboard + foiling windsurf starboard/port)
        const loadedSpeederConfigs = [
          {
            pose: 'hoverboard_stance' as const,
            neutralRad: -0.26,
            params: { ...baseParams, leanX: 1, leanZ: 0.6, crouch: 0.85, armReach: 0.4, walkPhase: 0, airborne: false },
          },
          {
            pose: 'windsurf_stance' as const,
            neutralRad: -0.12,
            params: {
              ...baseParams,
              sailSide: 1,
              crouch: 0.53,
              windPull: 1.0,
              armReach: 1.0,
              leanX: 0.8,
              leanZ: 0.35,
              boomLeftLocal: { x: 0.24, y: 1.24, z: -0.32 },
              boomRightLocal: { x: 0.24, y: 1.24, z: 0.04 },
              walkPhase: 0,
              airborne: false,
            },
          },
          {
            pose: 'windsurf_stance' as const,
            neutralRad: -0.12,
            params: {
              ...baseParams,
              sailSide: -1,
              crouch: 0.53,
              windPull: 1.0,
              armReach: 1.0,
              leanX: -0.8,
              leanZ: 0.35,
              boomLeftLocal: { x: -0.24, y: 1.24, z: 0.04 },
              boomRightLocal: { x: -0.24, y: 1.24, z: -0.32 },
              walkPhase: 0,
              airborne: false,
            },
          },
        ] as const;
        for (const cfg of loadedSpeederConfigs) {
          model.resetContactPinState();
          model.group.position.set(0, 0, 0);
          model.group.rotation.y = 0;
          for (let i = 0; i < 45; i++) {
            simTime += dt;
            model.setLocomotionContext({ eyePitchRad: 0 });
            model.update(cfg.pose, cfg.params, dt, simTime);
          }
          for (const pitchDeg of sweepPitchesDeg) {
            const pRad = pitchDeg * DEG_TO_RAD;
            model.setLocomotionContext({ eyePitchRad: pRad });
            model.update(cfg.pose, cfg.params, dt, (simTime += dt));
            model.group.updateMatrixWorld(true);
            model.getFirstPersonEyeWorldPos(eyePos, pRad);
            scanFrustumMeshPass(Math.sin(pRad), Math.cos(pRad));
          }
          model.setLocomotionContext({ eyePitchRad: cfg.neutralRad });
          model.update(cfg.pose, cfg.params, dt, (simTime += dt));
          model.group.updateMatrixWorld(true);
          model.getFirstPersonEyeWorldPos(eyePos, cfg.neutralRad);
          scanFrustumMeshPass(Math.sin(cfg.neutralRad), Math.cos(cfg.neutralRad));
        }
        // 4-tool 1P frustum sweep (scanner, repair, grapple, rangefinder) with forward AND rear ikAimTarget
        const toolFrustumKinds = ['scanner', 'repair', 'grapple', 'rangefinder'] as const;
        const toolAimTargets = [
          { x: 0.2, y: 1.4, z: -4.0 },
          { x: 0.0, y: 1.3, z: 4.0 },
        ] as const;
        for (const tool of toolFrustumKinds) {
          const toolPose = 'scanning';
          for (const aimTarget of toolAimTargets) {
            model.resetContactPinState();
            model.group.position.set(0, 0, 0);
            model.group.rotation.y = 0;
            for (let i = 0; i < 40; i++) {
              model.setLocomotionContext({
                eyePitchRad: 0,
                activeTool: tool,
                scanPulse: tool === 'scanner' ? 0.5 : 0,
                ikAimTarget: aimTarget,
                ikAimWeight: 0.85,
              });
              model.update(toolPose, baseParams, dt, (simTime += dt));
            }
            for (const pitchDeg of sweepPitchesDeg) {
              const pRad = pitchDeg * DEG_TO_RAD;
              model.setLocomotionContext({
                eyePitchRad: pRad,
                activeTool: tool,
                scanPulse: tool === 'scanner' ? 0.5 : 0,
                ikAimTarget: aimTarget,
                ikAimWeight: 0.85,
              });
              model.update(toolPose, baseParams, dt, (simTime += dt));
              model.group.updateMatrixWorld(true);
              model.getFirstPersonEyeWorldPos(eyePos, pRad);
              scanFrustumMeshPass(Math.sin(pRad), Math.cos(pRad));
            }
          }
        }
        // Live mounted createSpeederScene() 1P frustum sweep across real board pitch/roll/carve/heel with main.ts +roll*0.45 / +heel*0.45 camera roll
        let liveSpeederFrustumMinZM = Infinity;
        let liveSpeederFrustumStraddlingTris = 0;
        let mountedSpeederPoseCount = 0;
        const speederEnc = encountersMod.ENCOUNTERS.find((e) => e.id === 'calibration') ?? encountersMod.ENCOUNTERS[0];
        const speederTerrain = new regionTerrainMod.RegionTerrain(speederEnc.terrainConfig);
        const speederScene = speederSceneMod.createSpeederScene();
        try {
          speederScene.syncWorld(speederEnc.terrainConfig.biome, speederTerrain, speederEnc.climateConfig, []);
          const speederGroundY = speederTerrain.heightAt(0, 0);
          const spTrans = vehModeMod.createEmptyBoardingState();
          const spCamOut = { active: false, pos: { x: 0, y: 0, z: 0 }, lookAt: { x: 0, y: 0, z: 0 }, fovDeg: 94 };
          const spEyePos = new threeMod.Vector3();
          const spCamEuler = new threeMod.Euler(0, 0, 0, 'YXZ');
          const spCamQuat = new threeMod.Quaternion();
          const spInvCamQ = new threeMod.Quaternion();
          const spV0 = new threeMod.Vector3();
          const spV1 = new threeMod.Vector3();
          const spV2 = new threeMod.Vector3();
          const spC0 = new threeMod.Vector3();
          const spC1 = new threeMod.Vector3();
          const spC2 = new threeMod.Vector3();
          let spPilotGroup: typeof model.group | null = null;
          speederScene.root.traverse((o) => {
            if (o.name === 'pilot3d_pelvis' && o.parent) {
              spPilotGroup = o.parent as typeof model.group;
            }
          });
          const spEyePitchesDeg = [-82, -65, -50, -35, -25, -16, -8, -4, 0, 8, 20];
          const spFovs = [94, 100];
          const spToCam = (src: typeof spV0, dst: typeof spC0) => {
            dst.copy(src).sub(spEyePos).applyQuaternion(spInvCamQ);
            dst.z = -dst.z;
            return dst;
          };
          const scanMountedSpeeder = (
            isHb: boolean,
            hbSt: ReturnType<typeof hbDynMod.createHoverboardState>,
            wsSt: ReturnType<typeof wsDynMod.createWindsurfState>,
            rollRad: number
          ) => {
            mountedSpeederPoseCount++;
            for (let i = 0; i < 24; i++) {
              speederScene.update(
                {
                  mode: isHb ? 'hoverboard' : 'windsurf',
                  transition: spTrans,
                  hoverboard: hbSt,
                  windsurf: wsSt,
                  hoverDeployAlpha: isHb ? 1 : 0,
                  windsurfRigRaiseAlpha: isHb ? 0 : 1,
                  tierAccentHex: 0x38bdf8,
                  biome: speederEnc.terrainConfig.biome,
                  terrain: speederTerrain,
                  climate: speederEnc.climateConfig,
                  docks: [],
                  cameraMode: 'chase',
                  firstPerson: true,
                  eyePitchRad: 0,
                  dt,
                  simTime: 1 + i * dt,
                },
                spCamOut
              );
            }
            for (const pd of spEyePitchesDeg) {
              const pRad = pd * DEG_TO_RAD;
              speederScene.update(
                {
                  mode: isHb ? 'hoverboard' : 'windsurf',
                  transition: spTrans,
                  hoverboard: hbSt,
                  windsurf: wsSt,
                  hoverDeployAlpha: isHb ? 1 : 0,
                  windsurfRigRaiseAlpha: isHb ? 0 : 1,
                  tierAccentHex: 0x38bdf8,
                  biome: speederEnc.terrainConfig.biome,
                  terrain: speederTerrain,
                  climate: speederEnc.climateConfig,
                  docks: [],
                  cameraMode: 'chase',
                  firstPerson: true,
                  eyePitchRad: pRad,
                  dt,
                  simTime: 2 + Math.abs(pRad),
                },
                spCamOut
              );
              speederScene.root.updateMatrixWorld(true);
              speederScene.getFirstPersonEyeWorldPos(spEyePos, pRad);
              spCamEuler.set(pRad, 0, rollRad * 0.45, 'YXZ');
              spCamQuat.setFromEuler(spCamEuler);
              spInvCamQ.copy(spCamQuat).invert();
              if (!spPilotGroup) {
                liveSpeederFrustumMinZM = 0;
                continue;
              }
              for (const fovDeg of spFovs) {
                const tanHalfV = Math.tan(fovDeg * 0.5 * DEG_TO_RAD);
                const tanHalfH = tanHalfV * (16 / 9);
                spPilotGroup.traverse((obj) => {
                  const mesh = obj as {
                    isMesh?: boolean;
                    isSkinnedMesh?: boolean;
                    getVertexPosition?: (idx: number, dst: typeof spV0) => typeof spV0;
                    visible: boolean;
                    parent: { visible: boolean; parent: unknown } | null;
                    name: string;
                    geometry?: {
                      getAttribute: (n: string) => { count: number; getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number } | undefined;
                      index: { count: number; getX: (i: number) => number } | null;
                    };
                    matrixWorld: typeof obj.matrixWorld;
                  };
                  if (!mesh.isMesh || mesh.name === 'pilot3d_head_shadow_proxy' || mesh.name === 'tool_vfx' || !mesh.geometry) {
                    return;
                  }
                  let p: { visible: boolean; parent: unknown } | null = mesh;
                  while (p) {
                    if (!p.visible) return;
                    p = p.parent as { visible: boolean; parent: unknown } | null;
                  }
                  const pa = mesh.geometry.getAttribute('position');
                  if (!pa) return;
                  const readV = (idx: number, dst: typeof spV0) => {
                    if (mesh.isSkinnedMesh && typeof mesh.getVertexPosition === 'function') {
                      mesh.getVertexPosition(idx, dst).applyMatrix4(mesh.matrixWorld);
                    } else {
                      dst.set(pa.getX(idx), pa.getY(idx), pa.getZ(idx)).applyMatrix4(mesh.matrixWorld);
                    }
                  };
                  for (let k = 0; k < pa.count; k++) {
                    readV(k, spV0);
                    spToCam(spV0, spC0);
                    if (spC0.z > 0 && Math.abs(spC0.x) <= spC0.z * tanHalfH && Math.abs(spC0.y) <= spC0.z * tanHalfV && spC0.z < liveSpeederFrustumMinZM) {
                      liveSpeederFrustumMinZM = spC0.z;
                    }
                  }
                  const ix = mesh.geometry.index;
                  const triCount = ix ? Math.floor(ix.count / 3) : Math.floor(pa.count / 3);
                  for (let t = 0; t < triCount; t++) {
                    readV(ix ? ix.getX(t * 3) : t * 3, spV0);
                    readV(ix ? ix.getX(t * 3 + 1) : t * 3 + 1, spV1);
                    readV(ix ? ix.getX(t * 3 + 2) : t * 3 + 2, spV2);
                    spToCam(spV0, spC0);
                    spToCam(spV1, spC1);
                    spToCam(spV2, spC2);
                    if (Math.min(spC0.z, spC1.z, spC2.z) < nearPlane && Math.max(spC0.z, spC1.z, spC2.z) > nearPlane) {
                      for (const [a, b] of [
                        [spC0, spC1],
                        [spC1, spC2],
                        [spC2, spC0],
                      ] as const) {
                        if ((a.z < nearPlane && b.z >= nearPlane) || (b.z < nearPlane && a.z >= nearPlane)) {
                          const f = (nearPlane - a.z) / (b.z - a.z);
                          if (
                            Math.abs(a.x + (b.x - a.x) * f) <= nearPlane * tanHalfH &&
                            Math.abs(a.y + (b.y - a.y) * f) <= nearPlane * tanHalfV
                          ) {
                            liveSpeederFrustumStraddlingTris++;
                            break;
                          }
                        }
                      }
                    }
                  }
                });
              }
            }
          };
          const idleWs = wsDynMod.createWindsurfState({ x: 0, y: speederGroundY + 1, z: 0 }, 0);
          const idleHb = hbDynMod.createHoverboardState({ x: 0, y: speederGroundY + 1, z: 0 }, 0);
          for (const pitch of [-0.25, 0.0, 0.35, 0.60]) {
            for (const roll of [-0.55, 0.55]) {
              const carve = roll < 0 ? 1 : -1;
              const hbSt = hbDynMod.createHoverboardState({ x: 0, y: speederGroundY + 1, z: 0 }, 0);
              hbSt.active = true;
              hbSt.pitch = pitch;
              hbSt.roll = roll;
              hbSt.carveAngle = carve;
              hbSt.boostLevel = 1.0;
              hbSt.charge = 1.0;
              hbSt.vel = { x: 0, y: 0, z: -30 };
              scanMountedSpeeder(true, hbSt, idleWs, roll);
            }
          }
          for (const sailAngle of [-0.6, 0.6]) {
            for (const pitch of [-0.20, 0.25]) {
              for (const heel of [-0.55, 0.55]) {
                const wsSt = wsDynMod.createWindsurfState({ x: 0, y: speederGroundY + 1, z: 0 }, 0);
                wsSt.active = true;
                wsSt.foiling = true;
                wsSt.isOverWater = true;
                wsSt.foilHeightM = 0.6;
                wsSt.sailAngleRad = sailAngle;
                wsSt.pitchRad = pitch;
                wsSt.heelRad = heel;
                wsSt.apparentWindSpeed = 24;
                wsSt.vel = { x: 0, y: 0, z: -26 };
                scanMountedSpeeder(false, idleHb, wsSt, heel);
              }
            }
          }
        } finally {
          speederScene.dispose();
        }
        const liveSpeederFrustumPassed =
          liveSpeederFrustumMinZM >= 0.175 && liveSpeederFrustumStraddlingTris === 0;
        const eyeClearancePitchCount = sweepPitchesDeg.length;
        const frustumPoseCount =
          frustumPoses.length +
          loadedSpeederConfigs.length +
          mountedSpeederPoseCount +
          toolFrustumKinds.length * toolAimTargets.length;

        // Smooth continuous chest recess (-8° -> -34°): stays visible with monotonic position.z / scale.z
        let chestContinuousRecessPassed = true;
        let prevChestZ = -Infinity;
        let prevChestSZ = Infinity;
        const chestObj = model.group.getObjectByName('pilot3d_chest_armor')!;
        const recessSimTime = simTime;
        for (const deg of [-8, -12, -16, -20, -22, -25, -26, -35, -45, -50, -65, -82]) {
          model.setLocomotionContext({ eyePitchRad: deg * DEG_TO_RAD });
          model.update('standing_idle', baseParams, dt, recessSimTime);
          if (!chestObj.visible) chestContinuousRecessPassed = false;
          if (chestObj.position.z + 1e-5 < prevChestZ) chestContinuousRecessPassed = false;
          if (chestObj.scale.z - 1e-5 > prevChestSZ) chestContinuousRecessPassed = false;
          prevChestZ = chestObj.position.z;
          prevChestSZ = chestObj.scale.z;
        }
        if (chestObj.position.z < 0.1 || chestObj.scale.z > 0.25) {
          chestContinuousRecessPassed = false;
        }

        // Standing -82° downward raycast boot-sightline check (eyePitchRad via setLocomotionContext + pure getter)
        model.setLocomotionContext({ eyePitchRad: -82 * DEG_TO_RAD });
        for (let i = 0; i < 60; i++) {
          model.update('standing_idle', baseParams, dt, (simTime += dt));
        }
        model.group.updateMatrixWorld(true);
        model.getFirstPersonEyeWorldPos(eyePos, -82 * DEG_TO_RAD);
        const visMeshes: typeof model.group.children = [];
        model.group.traverse((obj) => {
          const m = obj as { isMesh?: boolean; name: string; visible: boolean; parent: { visible: boolean; parent: unknown } | null };
          if (!m.isMesh || m.name === 'pilot3d_head_shadow_proxy') return;
          let p: { visible: boolean; parent: unknown } | null = m;
          while (p) {
            if (!p.visible) return;
            p = p.parent as { visible: boolean; parent: unknown } | null;
          }
          visMeshes.push(obj);
        });
        const raycaster = new threeMod.Raycaster();
        const namedAncestor = (obj: { name: string; parent: { name: string; parent: unknown } | null }): string => {
          let cur: { name: string; parent: unknown } | null = obj;
          while (cur && !cur.name.startsWith('pilot3d_')) {
            cur = cur.parent as { name: string; parent: unknown } | null;
          }
          return cur?.name || obj.name || 'unnamed';
        };
        const bootLPos = getPos('pilot3d_boot_l').add(new threeMod.Vector3(0, -0.05, -0.14));
        const bootRPos = getPos('pilot3d_boot_r').add(new threeMod.Vector3(0, -0.05, -0.14));
        const castTo = (target: typeof bootLPos): string => {
          const dir = target.clone().sub(eyePos).normalize();
          raycaster.set(eyePos, dir);
          const hits = raycaster.intersectObjects(visMeshes, false);
          return hits.length > 0 ? namedAncestor(hits[0].object as { name: string; parent: { name: string; parent: unknown } | null }) : 'NONE';
        };
        const hitBootL = castTo(bootLPos);
        const hitBootR = castTo(bootRPos);
        const isTorsoBlock = (n: string) =>
          n === 'pilot3d_spine' ||
          n === 'pilot3d_spine_mesh' ||
          n === 'pilot3d_chest_armor' ||
          n === 'pilot3d_chest_o2_leds';
        const bootLBlockedByTorso = isTorsoBlock(hitBootL);
        const bootRBlockedByTorso = isTorsoBlock(hitBootR);
        const normBootName = (n: string) =>
          n === 'pilot3d_boot_mesh_l' ? 'pilot3d_boot_l' : n === 'pilot3d_boot_mesh_r' ? 'pilot3d_boot_r' : n;
        const bootSightlinePassed =
          normBootName(hitBootL) === 'pilot3d_boot_l' &&
          normBootName(hitBootR) === 'pilot3d_boot_r' &&
          !bootLBlockedByTorso &&
          !bootRBlockedByTorso;

        // Check GLSL macro safety on all custom onBeforeCompile hooks
        const seenMats = new Set<unknown>();
        let shaderMacrosValid = true;
        let hookCount = 0;
        model.group.traverse((obj) => {
          const mesh = obj as { isMesh?: boolean; material?: unknown };
          if (!mesh.isMesh || !mesh.material) return;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat || seenMats.has(mat)) continue;
            seenMats.add(mat);
            const hook = (mat as { onBeforeCompile?: (s: { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string }, r: unknown) => void }).onBeforeCompile;
            if (typeof hook === 'function' && /evalSuitVisorFresnelRim|NUM_.*_LIGHTS|#include/.test(hook.toString())) {
              hookCount++;
              const mockShader = {
                uniforms: {} as Record<string, unknown>,
                vertexShader: '#include <common>',
                fragmentShader: '#include <common>\n#include <emissivemap_fragment>',
              };
              hook(mockShader, {});
              if (
                !auditGlslMacroBalance(mockShader.vertexShader).valid ||
                !auditGlslMacroBalance(mockShader.fragmentShader).valid
              ) {
                shaderMacrosValid = false;
              }
            }
          }
        });
        if (hookCount === 0) shaderMacrosValid = false;

        // Verify independent index finger pivots + monotonic scanner pulse ring forwarding
        model.setLocomotionContext({ activeTool: 'scanner', scanPulse: 0.25 });
        for (let i = 0; i < 30; i++) model.update('scanning', baseParams, dt, (simTime += dt));
        const idxR = model.group.getObjectByName('pilot3d_index_r');
        const finR = model.group.getObjectByName('pilot3d_fingers_r');
        const idxL = model.group.getObjectByName('pilot3d_index_l');
        const finL = model.group.getObjectByName('pilot3d_fingers_l');
        const independentIndexPivots = Boolean(
          idxR && finR && idxL && finL &&
          Math.abs(idxR.rotation.x - finR.rotation.x) > 0.1 &&
          Math.abs(idxL.rotation.x - finL.rotation.x) > 0.05
        );
        const toolVfx = model.group.getObjectByName('tool_vfx');
        let scannerPulseMonotonicPassed = Boolean(toolVfx);
        for (let w = 0; w < 25; w++) {
          model.setLocomotionContext({ activeTool: 'scanner', scanPulse: 0, scannerPulseRadiusM: 0 });
          model.update('scanning', baseParams, dt, (simTime += dt));
        }
        let prevScaleX = -Infinity;
        let prevPosZ = Infinity;
        for (let k = 0; k < 6; k++) {
          model.setLocomotionContext({
            activeTool: 'scanner',
            scanPulse: 1.0 - k * 0.15,
            scannerPulseRadiusM: 4 + k * 8,
          });
          model.update('scanning', baseParams, dt, (simTime += dt));
          if (!toolVfx || !toolVfx.visible || toolVfx.scale.x <= prevScaleX || toolVfx.position.z >= prevPosZ) {
            scannerPulseMonotonicPassed = false;
          }
          if (toolVfx) {
            prevScaleX = toolVfx.scale.x;
            prevPosZ = toolVfx.position.z;
          }
        }

        // Snapshot 1P visibility before returning to 3P for spine/toe checks
        const hoseHiddenIn1P = hose?.visible === false;
        const secondaryHiddenIn1P = sec?.visible === false;

        // Differential lumbar/thoracic yaw & forefoot toePivot toe-off check during sprint
        model.setFirstPersonMode(false);
        model.setLocomotionContext(null);
        const lumObj = model.group.getObjectByName('pilot3d_lumbar');
        const thoObj = model.group.getObjectByName('pilot3d_thoracic');
        const toeLObj = model.group.getObjectByName('pilot3d_toe_l');
        const toeRObj = model.group.getObjectByName('pilot3d_toe_r');
        const bootLObjRef = model.group.getObjectByName('pilot3d_boot_l')!;
        let lumbarYawRad = 0;
        let thoracicYawRad = 0;
        let maxToeOffPitchRad = 0;
        let minSprintSoleY = Infinity;
        for (let i = 0; i < 120; i++) {
          model.update('sprinting', { ...baseParams, walkPhase: i * 0.12 }, dt, (simTime += dt));
          if (i < 30) continue;
          if (lumObj && thoObj) {
            if (Math.abs(thoObj.rotation.y) > Math.abs(thoracicYawRad)) {
              thoracicYawRad = thoObj.rotation.y;
              lumbarYawRad = lumObj.rotation.y;
            }
          }
          if (toeLObj) maxToeOffPitchRad = Math.max(maxToeOffPitchRad, toeLObj.rotation.x);
          if (toeRObj) maxToeOffPitchRad = Math.max(maxToeOffPitchRad, toeRObj.rotation.x);
          bootLObjRef.updateMatrixWorld(true);
          if (toeLObj) {
            const heelW = new threeMod.Vector3(0, -PILOT_RIG_METRICS.ankleHeight, PILOT_RIG_METRICS.footHeelBack).applyMatrix4(bootLObjRef.matrixWorld);
            const ballW = new threeMod.Vector3(0, -PILOT_RIG_METRICS.ankleHeight, -PILOT_RIG_METRICS.footBallFwd).applyMatrix4(bootLObjRef.matrixWorld);
            const toeW = new threeMod.Vector3(0, 0, -(PILOT_RIG_METRICS.footToeFwd - PILOT_RIG_METRICS.footBallFwd)).applyMatrix4(toeLObj.matrixWorld);
            minSprintSoleY = Math.min(minSprintSoleY, heelW.y, ballW.y, toeW.y);
          }
        }
        const spineSplitPassed =
          Math.abs(lumbarYawRad) > 0.01 && Math.abs(thoracicYawRad) > Math.abs(lumbarYawRad) * 2.0;
        const toeRollPassed = maxToeOffPitchRad > 0.25 && minSprintSoleY >= -0.005;

        // Live idle yaw turn 0 -> PI + 0.42 (must NOT cross legs even with stale world footContactL/R)
        const yawRig = pilotMod.createPilot3DModel();
        let idleYawBootLLocalX = 0;
        let idleYawBootRLocalX = 0;
        try {
          yawRig.group.position.set(0, 0, 0);
          yawRig.group.rotation.y = 0;
          yawRig.setLocomotionContext({
            surfaceGravity: 9.81,
            grounded: true,
            footContactL: { x: -0.11, y: 0, z: 0 },
            footContactR: { x: 0.11, y: 0, z: 0 },
            footLockL: 1,
            footLockR: 1,
          });
          for (let i = 0; i < 10; i++) yawRig.update('standing_idle', baseParams, dt, i * dt);
          yawRig.group.rotation.y = Math.PI + 0.42;
          for (let i = 10; i < 25; i++) yawRig.update('standing_idle', baseParams, dt, i * dt);
          yawRig.group.updateMatrixWorld(true);
          const invQ = yawRig.group.quaternion.clone().invert();
          const bLl = yawRig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new threeMod.Vector3()).sub(yawRig.group.position).applyQuaternion(invQ);
          const bRl = yawRig.group.getObjectByName('pilot3d_boot_r')!.getWorldPosition(new threeMod.Vector3()).sub(yawRig.group.position).applyQuaternion(invQ);
          idleYawBootLLocalX = bLl.x;
          idleYawBootRLocalX = bRl.x;
        } finally {
          yawRig.dispose();
        }
        const idleYawTurnPassed = idleYawBootLLocalX < -0.05 && idleYawBootRLocalX > 0.05;

        // Live stepOnFootLocomotion -> Pilot3DModel treadmill check (all 8 configs, all 16 live joints, full ROM, strict 0.04m / 0.35 / 0.015)
        const measureLiveTreadmill = (mode: 'walk' | 'jog' | 'sprint', gravityMs2: number, slopeDeg = 0) => {
          const ofs = createEmptyOnFootState();
          ofs.grounded = true;
          const aux = createOnFootLocomotionAux();
          const rig = pilotMod.createPilot3DModel();
          const ctrl = createEmptyOnFootControl();
          ctrl.forward = true;
          ctrl.sprint = mode === 'sprint';
          if (mode === 'walk') ctrl.moveZ = 0.5;
          const sRad = slopeDeg * DEG_TO_RAD;
          const surfNormal = { x: 0, y: Math.cos(sRad), z: Math.sin(sRad) };
          const slopeNormalVec = new threeMod.Vector3(0, Math.cos(sRad), Math.sin(sRad));
          const slopeFwdTangent = new threeMod.Vector3(0, Math.sin(sRad), -Math.cos(sRad));
          let maxSlide = 0;
          let maxSkate = 0;
          let maxGap = 0;
          let maxKneeAngVel = 0;
          let maxJointAngVel = 0;
          let worstJoint = 'none';
          let romViol = 0;
          let prevKneeL: number | null = null;
          let prevKneeR: number | null = null;
          let prevElbowL: number | null = null;
          let prevElbowR: number | null = null;
          const prevJointQuats = new Map<string, ReturnType<typeof rig.group.quaternion.clone>>();
          const trackedQuatJoints = [
            'pilot3d_pelvis',
            'pilot3d_head',
            'pilot3d_thigh_l',
            'pilot3d_thigh_r',
            'pilot3d_shin_l',
            'pilot3d_shin_r',
            'pilot3d_boot_l',
            'pilot3d_boot_r',
            'pilot3d_toe_l',
            'pilot3d_toe_r',
            'pilot3d_arm_upper_l',
            'pilot3d_arm_upper_r',
            'pilot3d_arm_fore_l',
            'pilot3d_arm_fore_r',
            'pilot3d_hand_l',
            'pilot3d_hand_r',
            'pilot3d_lumbar',
            'pilot3d_thoracic',
          ] as const;
          let pinL: { x: number; z: number } | null = null;
          let pinR: { x: number; z: number } | null = null;
          let prevL: { x: number; z: number } | null = null;
          let prevR: { x: number; z: number } | null = null;
          let prevAuxPose: string | null = null;
          let regimeSettleTicks = 0;
          const tmpH = new threeMod.Vector3();
          const tmpK = new threeMod.Vector3();
          const tmpA = new threeMod.Vector3();
          const tmpU = new threeMod.Vector3();
          const tmpV = new threeMod.Vector3();
          const invQ = new threeMod.Quaternion();
          const qRel = new threeMod.Quaternion();
          const qInvFore = new threeMod.Quaternion();
          const qTwist = new threeMod.Quaternion();
          const qSwing = new threeMod.Quaternion();
          const ankleLocal = new threeMod.Vector3();
          const anchorWorld = new threeMod.Vector3();
          const hingeAngleOf = (aN: string, bN: string, cN: string) => {
            rig.group.getObjectByName(aN)!.getWorldPosition(tmpH);
            rig.group.getObjectByName(bN)!.getWorldPosition(tmpK);
            rig.group.getObjectByName(cN)!.getWorldPosition(tmpA);
            tmpU.subVectors(tmpK, tmpH).normalize();
            tmpV.subVectors(tmpA, tmpK).normalize();
            return Math.acos(clamp(tmpU.dot(tmpV), -1, 1));
          };
          const trackQuatAngVel = (objName: string) => {
            const q = rig.group.getObjectByName(objName)!.quaternion;
            const prev = prevJointQuats.get(objName);
            if (prev) {
              const dot = clamp(Math.abs(q.dot(prev)), 0, 1);
              const w = (2 * Math.acos(dot)) / ON_FOOT_FIXED_DT;
              if (w > maxJointAngVel) {
                maxJointAngVel = w;
                worstJoint = objName;
              }
              prev.copy(q);
            } else {
              prevJointQuats.set(objName, q.clone());
            }
          };
          const checkRomRange = (val: number, lo: number, hi: number) => {
            if (!Number.isFinite(val) || val < lo - ROM_EPS_RAD || val > hi + ROM_EPS_RAD) {
              romViol++;
            }
          };
          const groundAt = (z: number) => (slopeDeg === 0 ? 0 : -z * Math.tan(sRad));
          const evalContactPoint = (bootName: string) => {
            const boot = rig.group.getObjectByName(bootName)!;
            boot.getWorldPosition(tmpA);
            invQ.copy(rig.group.quaternion).invert();
            ankleLocal.copy(tmpA).sub(rig.group.position).applyQuaternion(invQ);
            // Remove exact slope-normal ankle height + slope-tangent 3-rocker offset
            const pRocker = boot.rotation.x - sRad;
            let shiftZ = 0;
            let liftY = 0;
            if (pRocker > 1e-4) {
              liftY = Math.max(0, PILOT_RIG_METRICS.ankleHeight * Math.cos(pRocker) + PILOT_RIG_METRICS.footHeelBack * Math.sin(pRocker) - PILOT_RIG_METRICS.ankleHeight);
              shiftZ = PILOT_RIG_METRICS.ankleHeight * Math.sin(pRocker) - PILOT_RIG_METRICS.footHeelBack * Math.cos(pRocker) + PILOT_RIG_METRICS.footHeelBack;
            } else if (pRocker < -1e-4) {
              const b = -pRocker;
              liftY = Math.max(0, PILOT_RIG_METRICS.ankleHeight * Math.cos(b) + PILOT_RIG_METRICS.footBallFwd * Math.sin(b) - PILOT_RIG_METRICS.ankleHeight);
              shiftZ = -PILOT_RIG_METRICS.ankleHeight * Math.sin(b) + PILOT_RIG_METRICS.footBallFwd * Math.cos(b) - PILOT_RIG_METRICS.footBallFwd;
            }
            ankleLocal.addScaledVector(slopeNormalVec, -(PILOT_RIG_METRICS.ankleHeight + liftY));
            ankleLocal.addScaledVector(slopeFwdTangent, shiftZ);
            anchorWorld.copy(ankleLocal).applyQuaternion(rig.group.quaternion).add(rig.group.position);
            // Compute actual lowest sole gap evaluated at each sole contact point's own Z coordinate
            const toeName = bootName === 'pilot3d_boot_l' ? 'pilot3d_toe_l' : 'pilot3d_toe_r';
            const toeObj = rig.group.getObjectByName(toeName)!;
            const heelW = tmpU.set(0, -PILOT_RIG_METRICS.ankleHeight, PILOT_RIG_METRICS.footHeelBack).applyMatrix4(boot.matrixWorld);
            const ballW = tmpV.set(0, -PILOT_RIG_METRICS.ankleHeight, -PILOT_RIG_METRICS.footBallFwd).applyMatrix4(boot.matrixWorld);
            const toeW = tmpH.set(0, 0, -(PILOT_RIG_METRICS.footToeFwd - PILOT_RIG_METRICS.footBallFwd)).applyMatrix4(toeObj.matrixWorld);
            const dHeel = heelW.y - groundAt(heelW.z);
            const dBall = ballW.y - groundAt(ballW.z);
            const dToe = toeW.y - groundAt(toeW.z);
            return { x: anchorWorld.x, z: anchorWorld.z, soleMinGap: Math.min(dHeel, dBall, dToe) };
          };
          try {
            for (let i = 0; i < 600; i++) {
              const gh = groundAt(ofs.pos.z);
              const surface = {
                kind: 'dock' as const,
                friction: 1.0,
                dragCoeff: 0,
                tempC: 18,
                groundHeight: gh,
                waterHeight: -500,
                normal: surfNormal,
              };
              stepOnFootLocomotion(ofs, aux, ctrl, surface, gravityMs2, ON_FOOT_FIXED_DT);
              rig.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
              rig.group.rotation.y = ofs.yaw;
              const spd = Math.hypot(ofs.vel.x, ofs.vel.z);
              rig.setLocomotionContext({
                surfaceGravity: gravityMs2,
                grounded: ofs.grounded,
                slopeDeg,
                forwardSpeedMps: spd,
                footContactL: ofs.grounded && ofs.footLockL > 0 ? ofs.footContactL : null,
                footContactR: ofs.grounded && ofs.footLockR > 0 ? ofs.footContactR : null,
                footLockL: ofs.grounded ? ofs.footLockL : 0,
                footLockR: ofs.grounded ? ofs.footLockR : 0,
                footNormalL: ofs.lastSurfaceNormal,
                footNormalR: ofs.lastSurfaceNormal,
              });
              rig.update(aux.poseKind, { ...baseParams, walkPhase: ofs.walkPhase }, ON_FOOT_FIXED_DT, i * ON_FOOT_FIXED_DT);
              if (i < 60) continue;
              rig.group.updateMatrixWorld(true);
              const kL = hingeAngleOf('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l');
              const kR = hingeAngleOf('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r');
              const eL = hingeAngleOf('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l');
              const eR = hingeAngleOf('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r');
              checkRomRange(kL, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
              checkRomRange(kR, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
              checkRomRange(eL, 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
              checkRomRange(eR, 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
              const toeL = rig.group.getObjectByName('pilot3d_toe_l')!;
              const toeR = rig.group.getObjectByName('pilot3d_toe_r')!;
              checkRomRange(toeL.rotation.x, -ANATOMICAL_ROM_RAD.toeFlexionMax, ANATOMICAL_ROM_RAD.toeExtensionMax);
              checkRomRange(toeR.rotation.x, -ANATOMICAL_ROM_RAD.toeFlexionMax, ANATOMICAL_ROM_RAD.toeExtensionMax);
              const lum = rig.group.getObjectByName('pilot3d_lumbar')!;
              const tho = rig.group.getObjectByName('pilot3d_thoracic')!;
              checkRomRange(lum.rotation.x, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax);
              checkRomRange(lum.rotation.y, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax);
              checkRomRange(lum.rotation.z, -ANATOMICAL_ROM_RAD.lumbarLateralMax, ANATOMICAL_ROM_RAD.lumbarLateralMax);
              checkRomRange(tho.rotation.x, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax);
              checkRomRange(tho.rotation.y, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax);
              checkRomRange(tho.rotation.z, -ANATOMICAL_ROM_RAD.thoracicLateralMax, ANATOMICAL_ROM_RAD.thoracicLateralMax);
              const bootLObj = rig.group.getObjectByName('pilot3d_boot_l')!;
              const bootRObj = rig.group.getObjectByName('pilot3d_boot_r')!;
              checkRomRange(
                bootLObj.rotation.x - sRad,
                -ANATOMICAL_ROM_RAD.anklePlantarflexMax,
                ANATOMICAL_ROM_RAD.ankleDorsiflexMax
              );
              checkRomRange(
                bootRObj.rotation.x - sRad,
                -ANATOMICAL_ROM_RAD.anklePlantarflexMax,
                ANATOMICAL_ROM_RAD.ankleDorsiflexMax
              );
              for (const [foreName, handName] of [
                ['pilot3d_arm_fore_l', 'pilot3d_hand_l'],
                ['pilot3d_arm_fore_r', 'pilot3d_hand_r'],
              ] as const) {
                const foreObj = rig.group.getObjectByName(foreName);
                const handObj = rig.group.getObjectByName(handName);
                if (foreObj && handObj) {
                  qInvFore.copy(foreObj.quaternion).invert();
                  qRel.multiplyQuaternions(qInvFore, handObj.quaternion);
                  if (qRel.w < 0) qRel.set(-qRel.x, -qRel.y, -qRel.z, -qRel.w);
                  const tLenSq = qRel.y * qRel.y + qRel.w * qRel.w;
                  if (tLenSq > 1e-12) {
                    const invT = 1 / Math.sqrt(tLenSq);
                    qTwist.set(0, qRel.y * invT, 0, qRel.w * invT);
                    if (qTwist.w < 0) qTwist.set(0, -qTwist.y, 0, -qTwist.w);
                  } else {
                    qTwist.set(0, 0, 0, 1);
                  }
                  const twistAng = 2 * Math.atan2(qTwist.y, qTwist.w);
                  qTwist.y = -qTwist.y;
                  qSwing.multiplyQuaternions(qTwist, qRel);
                  if (qSwing.w < 0) qSwing.set(-qSwing.x, -qSwing.y, -qSwing.z, -qSwing.w);
                  const sLen = Math.hypot(qSwing.x, qSwing.z);
                  const sAng = 2 * Math.atan2(sLen, qSwing.w);
                  const flexAng = sLen > 1e-8 ? sAng * (qSwing.x / sLen) : 0;
                  const devAng = sLen > 1e-8 ? sAng * (qSwing.z / sLen) : 0;
                  checkRomRange(flexAng, -ANATOMICAL_ROM_RAD.wristExtMax, ANATOMICAL_ROM_RAD.wristFlexMax);
                  checkRomRange(twistAng, -ANATOMICAL_ROM_RAD.wristTwistMax, ANATOMICAL_ROM_RAD.wristTwistMax);
                  checkRomRange(devAng, -ANATOMICAL_ROM_RAD.wristDeviationMax, ANATOMICAL_ROM_RAD.wristDeviationMax);
                }
              }
              if (prevKneeL !== null) {
                const w = Math.abs(kL - prevKneeL) / ON_FOOT_FIXED_DT;
                maxKneeAngVel = Math.max(maxKneeAngVel, w);
                if (w > maxJointAngVel) {
                  maxJointAngVel = w;
                  worstJoint = 'pilot3d_knee_l';
                }
              }
              if (prevKneeR !== null) {
                const w = Math.abs(kR - prevKneeR) / ON_FOOT_FIXED_DT;
                maxKneeAngVel = Math.max(maxKneeAngVel, w);
                if (w > maxJointAngVel) {
                  maxJointAngVel = w;
                  worstJoint = 'pilot3d_knee_r';
                }
              }
              if (prevElbowL !== null) {
                const w = Math.abs(eL - prevElbowL) / ON_FOOT_FIXED_DT;
                if (w > maxJointAngVel) {
                  maxJointAngVel = w;
                  worstJoint = 'pilot3d_elbow_l';
                }
              }
              if (prevElbowR !== null) {
                const w = Math.abs(eR - prevElbowR) / ON_FOOT_FIXED_DT;
                if (w > maxJointAngVel) {
                  maxJointAngVel = w;
                  worstJoint = 'pilot3d_elbow_r';
                }
              }
              prevKneeL = kL;
              prevKneeR = kR;
              prevElbowL = eL;
              prevElbowR = eR;
              for (const jName of trackedQuatJoints) {
                trackQuatAngVel(jName);
              }

              if (prevAuxPose !== null && prevAuxPose !== aux.poseKind) {
                regimeSettleTicks = 4;
                pinL = null;
                pinR = null;
                prevL = null;
                prevR = null;
              }
              prevAuxPose = aux.poseKind;
              if (regimeSettleTicks > 0) {
                regimeSettleTicks--;
                continue;
              }
              const cL = evalContactPoint('pilot3d_boot_l');
              if (ofs.footLockL > 0.5) {
                if (!pinL) pinL = { x: cL.x, z: cL.z };
                else {
                  maxSlide = Math.max(maxSlide, Math.hypot(cL.x - pinL.x, cL.z - pinL.z));
                  if (prevL) maxSkate = Math.max(maxSkate, Math.hypot(cL.x - prevL.x, cL.z - prevL.z) / ON_FOOT_FIXED_DT);
                }
                maxGap = Math.max(maxGap, Math.abs(cL.soleMinGap));
                prevL = { x: cL.x, z: cL.z };
              } else {
                pinL = null;
                prevL = null;
              }
              const cR = evalContactPoint('pilot3d_boot_r');
              if (ofs.footLockR > 0.5) {
                if (!pinR) pinR = { x: cR.x, z: cR.z };
                else {
                  maxSlide = Math.max(maxSlide, Math.hypot(cR.x - pinR.x, cR.z - pinR.z));
                  if (prevR) maxSkate = Math.max(maxSkate, Math.hypot(cR.x - prevR.x, cR.z - prevR.z) / ON_FOOT_FIXED_DT);
                }
                maxGap = Math.max(maxGap, Math.abs(cR.soleMinGap));
                prevR = { x: cR.x, z: cR.z };
              } else {
                pinR = null;
                prevR = null;
              }
            }
          } finally {
            rig.dispose();
          }
          return { maxSlide, maxSkate, maxGap, maxKneeAngVel, maxJointAngVel, worstJoint, romViol };
        };
        const liveWalk = measureLiveTreadmill('walk', 9.81);
        const liveJog = measureLiveTreadmill('jog', 9.81);
        const liveSprint = measureLiveTreadmill('sprint', 9.81);
        const livePelagia = measureLiveTreadmill('jog', 5.6);
        const livePelagiaSprint = measureLiveTreadmill('sprint', 5.6);
        const liveSahara = measureLiveTreadmill('sprint', 12.6);
        const liveSlope20 = measureLiveTreadmill('walk', 9.81, 20);
        const liveSlope20Sprint = measureLiveTreadmill('sprint', 9.81, 20);
        const liveSlopeNeg20 = measureLiveTreadmill('walk', 9.81, -20);
        const liveSlopeNeg20Sprint = measureLiveTreadmill('sprint', 9.81, -20);
        const livePelagiaSlope20Sprint = measureLiveTreadmill('sprint', 5.6, 20);
        const livePelagiaSlopeNeg20Sprint = measureLiveTreadmill('sprint', 5.6, -20);
        const liveOrionSlopeNeg20Sprint = measureLiveTreadmill('sprint', 6.67, -20);
        const allTreadmills = [
          liveWalk,
          liveJog,
          liveSprint,
          livePelagia,
          livePelagiaSprint,
          liveSahara,
          liveSlope20,
          liveSlope20Sprint,
          liveSlopeNeg20,
          liveSlopeNeg20Sprint,
          livePelagiaSlope20Sprint,
          livePelagiaSlopeNeg20Sprint,
          liveOrionSlopeNeg20Sprint,
        ];
        const trackedLiveJointCount = 22;
        const liveMaxKneeAngVelRadS = Math.max(...allTreadmills.map((t) => t.maxKneeAngVel));
        let liveMaxJointAngVelRadS = 0;
        let liveWorstJoint = 'none';
        for (const t of allTreadmills) {
          if (t.maxJointAngVel > liveMaxJointAngVelRadS) {
            liveMaxJointAngVelRadS = t.maxJointAngVel;
            liveWorstJoint = t.worstJoint;
          }
        }
        const liveRomViolations = allTreadmills.reduce((acc, t) => acc + t.romViol, 0);
        const liveTreadmillPassed =
          liveWalk.maxSlide < 0.015 && liveWalk.maxSkate < 0.35 && liveWalk.maxGap <= 0.04 &&
          liveJog.maxSlide < 0.015 && liveJog.maxSkate < 0.35 && liveJog.maxGap <= 0.04 &&
          liveSprint.maxSlide < 0.015 && liveSprint.maxSkate < 0.35 && liveSprint.maxGap <= 0.04;
        const multiGravityTreadmillPassed =
          livePelagia.maxSlide < 0.015 && livePelagia.maxSkate < 0.35 && livePelagia.maxGap <= 0.04 &&
          livePelagiaSprint.maxSlide < 0.015 && livePelagiaSprint.maxSkate < 0.35 && livePelagiaSprint.maxGap <= 0.04 &&
          liveSahara.maxSlide < 0.015 && liveSahara.maxSkate < 0.35 && liveSahara.maxGap <= 0.04 &&
          liveSlope20.maxSlide < 0.015 && liveSlope20.maxSkate < 0.35 && liveSlope20.maxGap <= 0.04 &&
          liveSlope20Sprint.maxSlide < 0.015 && liveSlope20Sprint.maxSkate < 0.35 && liveSlope20Sprint.maxGap <= 0.04 &&
          liveSlopeNeg20.maxSlide < 0.015 && liveSlopeNeg20.maxSkate < 0.35 && liveSlopeNeg20.maxGap <= 0.04 &&
          liveSlopeNeg20Sprint.maxSlide < 0.015 && liveSlopeNeg20Sprint.maxSkate < 0.35 && liveSlopeNeg20Sprint.maxGap <= 0.04 &&
          livePelagiaSlope20Sprint.maxSlide < 0.015 && livePelagiaSlope20Sprint.maxSkate < 0.35 && livePelagiaSlope20Sprint.maxGap <= 0.04 && livePelagiaSlope20Sprint.maxJointAngVel <= 24.0 && livePelagiaSlope20Sprint.romViol === 0 &&
          livePelagiaSlopeNeg20Sprint.maxSlide < 0.015 && livePelagiaSlopeNeg20Sprint.maxSkate < 0.35 && livePelagiaSlopeNeg20Sprint.maxGap <= 0.04 && livePelagiaSlopeNeg20Sprint.maxJointAngVel <= 24.0 && livePelagiaSlopeNeg20Sprint.romViol === 0 &&
          liveOrionSlopeNeg20Sprint.maxSlide < 0.015 && liveOrionSlopeNeg20Sprint.maxSkate < 0.35 && liveOrionSlopeNeg20Sprint.maxGap <= 0.04 && liveOrionSlopeNeg20Sprint.maxJointAngVel <= 24.0 && liveOrionSlopeNeg20Sprint.romViol === 0;

        // Hand-to-target IK accuracy gate (<= 0.025m) driven by REAL stepParkour vine, wall-run & speed_vault outputs
        const ikRig = pilotMod.createPilot3DModel();
        let maxHandTargetIkErrorM = 0;
        let vineRopeChordMaxDistM = 0;
        let vineEyeMinClearanceM = Infinity;
        let vineMaxWidthPct = 0;
        let vineMaxWidthApexPct = 0;
        let vineMaxWidthPitch22Pct = 0;
        let vineMinElbowDeg = Infinity;
        let vinePalmTowardRopeDot = Infinity;
        let vineOuterPalmDotMin = Infinity;
        let vineCircumThumbDotMin = Infinity;
        let vineCircumFingerUpMax = 0;
        let vineMinWristSepM = Infinity;
        let vineHandOverlapCount = 0;
        let vineMinHandToOppForeM = Infinity;
        let vineMinHandToOppForeSurfaceM = Infinity;
        let stationaryCrouchSymmetryPassed = false;
        let vineFingerMinDistM = -Infinity;
        let vineFingerMaxDistM = -Infinity;
        let vineFingerCoreClearMinM = Infinity;
        let vineHandsInFrontOfRope = true;
        let vineHandsMinYNdc = Infinity;
        let vineHandsMaxYNdc = -Infinity;
        let vineMinThumbUpDotL = Infinity;
        let vineMinThumbUpDotR = Infinity;
        let wallRunPalmDot = Infinity;
        let wallRunMinThumbDirDot = Infinity;
        let wallRunMinThumbY = Infinity;
        let wallRunMaxGap = -Infinity;
        let wallRunMaxPenetrationM = -Infinity;
        let wallRunHandInFov = true;
        let vaultPalmDownY = -Infinity;
        let speedVaultLiveMaxErrM = 0;
        let speedVaultMinHandClearanceM = Infinity;
        let speedVaultHandInFov = true;
        let speedVaultRightHandLowValid = true;
        let speedVaultRightHandMaxSpineY = -Infinity;
        let speedVaultPlantSamples = 0;
        let vineLiveConvergeErr60msM = 0;
        let vineLivePreWarmAirTicks = 0;
        let vineLivePreWarmSprintTicks = 0;
        let vineLiveMaxArmAngVelRadS = 0;
        let vineLiveArmRomViolations = 0;
        let vineLiveArmKinematicsValid = true;
        let handChiralityDotL = 0;
        let handChiralityDotR = 0;
        let handChiralityValid = false;
        let embodiedChiralityDotL = 0;
        let embodiedChiralityDotR = 0;
        let embodiedChiralityValid = false;
        let kongVaultPreReachRightTicks = 0;
        let kongVaultMinPalmDownDot = Infinity;
        let kongVaultMaxFingerCurlRad = -Infinity;
        let kongVaultMaxForePronAbsRad = 0;
        let kongVaultSamples = 0;
        let kongVaultDualPalmValid = false;
        const onFootTanHalfV = Math.tan(ON_FOOT_BASE_FOV_DEG * 0.5 * DEG_TO_RAD);
        const onFootTanHalfH = onFootTanHalfV * (16 / 9);
        const oppForeInvMat = new threeMod.Matrix4();
        const vOppLocal = new threeMod.Vector3();
        try {
          const distPointToSeg = (
            p: { x: number; y: number; z: number },
            a: { x: number; y: number; z: number },
            b: { x: number; y: number; z: number }
          ) => {
            const abx = b.x - a.x;
            const aby = b.y - a.y;
            const abz = b.z - a.z;
            const abLenSq = abx * abx + aby * aby + abz * abz;
            const t = abLenSq > 1e-12
              ? clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / abLenSq, 0, 1)
              : 0;
            return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
          };
          const vEye = new threeMod.Vector3();
          const vVert = new threeMod.Vector3();
          const vSh = new threeMod.Vector3();
          const vEl = new threeMod.Vector3();
          const vHa = new threeMod.Vector3();
          const vU1 = new threeMod.Vector3();
          const vU2 = new threeMod.Vector3();
          const vHandQ = new threeMod.Quaternion();
          const vPalmTmp = new threeMod.Vector3();
          const jointAngleDeg = (aN: string, bN: string, cN: string) => {
            ikRig.group.getObjectByName(aN)!.getWorldPosition(vSh);
            ikRig.group.getObjectByName(bN)!.getWorldPosition(vEl);
            ikRig.group.getObjectByName(cN)!.getWorldPosition(vHa);
            vU1.subVectors(vEl, vSh).normalize();
            vU2.subVectors(vHa, vEl).normalize();
            return Math.acos(clamp(vU1.dot(vU2), -1, 1)) * RAD_TO_DEG;
          };
          for (const fp of [true, false]) {
            ikRig.setFirstPersonMode(fp);
            for (const theta of [-0.90, -0.85, -0.45, 0, 0.45, 0.50, 0.85]) {
              vineStLab.mode = 'vine_swing';
              vineStLab.activePieceId = vineAnchorPiece.id;
              vineStLab.activePieceKind = 'vine_anchor';
              vineStLab.vineAnchorX = vineAnchorPiece.x;
              vineStLab.vineAnchorY = vineAnchorPiece.obb.cy - vineAnchorPiece.obb.hy + 0.04;
              vineStLab.vineAnchorZ = vineAnchorPiece.z;
              vineStLab.vineDirX = 0;
              vineStLab.vineDirZ = -1;
              vineStLab.vineLength = vineAnchorPiece.ropeLength || 7.2;
              vineStLab.vineTheta = theta;
              vineStLab.vineOmega = 0;
              vineStLab.yawRad = 0;
              vineStLab.stateTimer = 0.2;
              vineStLab.lastUpHeld = true;
              stepParkour(vineStLab, vineOutLab, vineInpLab, vsCourseLab.pieces, () => 0, () => -500, 9.81, dt);
              const L = vineStLab.vineLength;
              const effTheta = vineStLab.vineTheta;
              const anchor = { x: vineStLab.vineAnchorX, y: vineStLab.vineAnchorY, z: vineStLab.vineAnchorZ };
              const ropeEnd = {
                x: vineStLab.vineAnchorX + vineStLab.vineDirX * (L * Math.sin(effTheta)),
                y: vineStLab.vineAnchorY - L * Math.cos(effTheta),
                z: vineStLab.vineAnchorZ + vineStLab.vineDirZ * (L * Math.sin(effTheta)),
              };
              const ux = anchor.x - ropeEnd.x;
              const uy = anchor.y - ropeEnd.y;
              const uz = anchor.z - ropeEnd.z;
              const uLen = Math.hypot(ux, uy, uz) || 1;
              const unx = ux / uLen;
              const uny = uy / uLen;
              const unz = uz / uLen;
              const tL = { x: vineOutLab.handTargetLX, y: vineOutLab.handTargetLY, z: vineOutLab.handTargetLZ };
              const tR = { x: vineOutLab.handTargetRX, y: vineOutLab.handTargetRY, z: vineOutLab.handTargetRZ };
              ikRig.resetContactPinState();
              ikRig.group.position.set(vineStLab.x, vineStLab.y, vineStLab.z);
              ikRig.group.rotation.y = vineStLab.yawRad;
              for (let i = 0; i < 45; i++) {
                ikRig.setLocomotionContext({
                  eyePitchRad: 0,
                  handTargetL: tL,
                  handTargetR: tR,
                  handLockL: 1,
                  handLockR: 1,
                });
                ikRig.update('vine_swing', { ...baseParams, walkPhase: theta * 1.2, airborne: true }, dt, 10 + i * dt);
              }
              ikRig.group.updateMatrixWorld(true);
              const hLObj = ikRig.group.getObjectByName('pilot3d_hand_l')!;
              const hRObj = ikRig.group.getObjectByName('pilot3d_hand_r')!;
              const hL = hLObj.getWorldPosition(new threeMod.Vector3());
              const hR = hRObj.getWorldPosition(new threeMod.Vector3());
              maxHandTargetIkErrorM = Math.max(
                maxHandTargetIkErrorM,
                Math.hypot(hL.x - tL.x, hL.y - tL.y, hL.z - tL.z),
                Math.hypot(hR.x - tR.x, hR.y - tR.y, hR.z - tR.z)
              );
              // Vertex-level palm-normal-toward-rope and fingertip wrap checks strictly against the real braided rope segment
              const ropeLowWrap = {
                x: ropeEnd.x - unx * VINE_ROPE_TAIL_EXT_M,
                y: ropeEnd.y - uny * VINE_ROPE_TAIL_EXT_M,
                z: ropeEnd.z - unz * VINE_ROPE_TAIL_EXT_M,
              };
              const abxW = anchor.x - ropeLowWrap.x;
              const abyW = anchor.y - ropeLowWrap.y;
              const abzW = anchor.z - ropeLowWrap.z;
              const abLenSqW = abxW * abxW + abyW * abyW + abzW * abzW || 1;
              for (const [handObj, hp, sideTag] of [
                [hLObj, hL, 'l'],
                [hRObj, hR, 'r'],
              ] as const) {
                handObj.getWorldQuaternion(vHandQ);
                vPalmTmp.set(0, 0, -1).applyQuaternion(vHandQ);
                const vThumbObj = ikRig.group.getObjectByName(`pilot3d_thumb_${sideTag}`)!;
                const vThumbPos = vThumbObj.getWorldPosition(vVert);
                vU1.subVectors(vThumbPos, hp).normalize();
                const thumbDotU = vU1.x * unx + vU1.y * uny + vU1.z * unz;
                if (sideTag === 'l') {
                  if (thumbDotU < vineMinThumbUpDotL) vineMinThumbUpDotL = thumbDotU;
                } else {
                  if (thumbDotU < vineMinThumbUpDotR) vineMinThumbUpDotR = thumbDotU;
                }
                // Measure palm-to-rope alignment & surface error at actual palm grip pad center (0, -0.044, -0.015)
                vEl.set(0, -0.044, -0.015).applyQuaternion(vHandQ).add(hp);
                const sProj = clamp(((vEl.x - ropeLowWrap.x) * abxW + (vEl.y - ropeLowWrap.y) * abyW + (vEl.z - ropeLowWrap.z) * abzW) / abLenSqW, 0, 1);
                const toRopeX = ropeLowWrap.x + abxW * sProj - vEl.x;
                const toRopeY = ropeLowWrap.y + abyW * sProj - vEl.y;
                const toRopeZ = ropeLowWrap.z + abzW * sProj - vEl.z;
                const toRopeLen = Math.hypot(toRopeX, toRopeY, toRopeZ) || 1;
                const pDot = (vPalmTmp.x * toRopeX + vPalmTmp.y * toRopeY + vPalmTmp.z * toRopeZ) / toRopeLen;
                if (pDot < vinePalmTowardRopeDot) vinePalmTowardRopeDot = pDot;
                if (Math.abs(theta) >= 0.45 && pDot < vineOuterPalmDotMin) vineOuterPalmDotMin = pDot;
                if (theta >= 0) {
                  const sSign = sideTag === 'l' ? -1 : 1;
                  const xAxis = new threeMod.Vector3(1, 0, 0).applyQuaternion(vHandQ).multiplyScalar(sSign);
                  const yAxis = new threeMod.Vector3(0, -1, 0).applyQuaternion(vHandQ);
                  const tDot = xAxis.x * unx + xAxis.y * uny + xAxis.z * unz;
                  const fUp = Math.abs(yAxis.x * unx + yAxis.y * uny + yAxis.z * unz);
                  if (tDot < vineCircumThumbDotMin) vineCircumThumbDotMin = tDot;
                  if (fUp > vineCircumFingerUpMax) vineCircumFingerUpMax = fUp;
                }
                const palmSurfErr = Math.max(0, toRopeLen - VINE_ROPE_RADIUS_M);
                if (palmSurfErr > vineRopeChordMaxDistM) vineRopeChordMaxDistM = palmSurfErr;
                let handMinD = Infinity;
                let handMaxD = -Infinity;
                for (const fn of [`pilot3d_fingers_${sideTag}`, `pilot3d_index_${sideTag}`]) {
                  const fObj = ikRig.group.getObjectByName(fn);
                  if (!fObj) continue;
                  fObj.traverse((ch) => {
                    const m = ch as {
                      isMesh?: boolean;
                      isSkinnedMesh?: boolean;
                      getVertexPosition?: (idx: number, dst: typeof vVert) => typeof vVert;
                      visible: boolean;
                      geometry?: { getAttribute: (n: string) => { count: number; getX: (k: number) => number; getY: (k: number) => number; getZ: (k: number) => number } | undefined };
                      matrixWorld: typeof ch.matrixWorld;
                    };
                    if (!m.isMesh || !m.visible || !m.geometry) return;
                    const pa = m.geometry.getAttribute('position');
                    if (!pa) return;
                    const useSkin = m.isSkinnedMesh === true && typeof m.getVertexPosition === 'function';
                    for (let k = 0; k < pa.count; k++) {
                      if (useSkin) {
                        m.getVertexPosition!(k, vVert).applyMatrix4(m.matrixWorld);
                      } else {
                        vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                      }
                      const d = distPointToSeg(vVert, ropeLowWrap, anchor);
                      if (d < handMinD) handMinD = d;
                      if (d > handMaxD) handMaxD = d;
                    }
                  });
                }
                if (handMinD > vineFingerMinDistM) vineFingerMinDistM = handMinD;
                if (handMinD < vineFingerCoreClearMinM) vineFingerCoreClearMinM = handMinD;
                if (handMaxD > vineFingerMaxDistM) vineFingerMaxDistM = handMaxD;
              }
              const wristSep = Math.hypot(hL.x - hR.x, hL.y - hR.y, hL.z - hR.z);
              if (wristSep < vineMinWristSepM) vineMinWristSepM = wristSep;
              const elLPos = ikRig.group.getObjectByName('pilot3d_elbow_l')!.getWorldPosition(vSh);
              const elRPos = ikRig.group.getObjectByName('pilot3d_elbow_r')!.getWorldPosition(vEl);
              let maxSL = -Infinity;
              let minSR = Infinity;
              let foreOverlap = false;
              for (const [obj, tag] of [
                [hLObj, 'l'],
                [hRObj, 'r'],
              ] as const) {
                const oppEl = tag === 'l' ? elRPos : elLPos;
                const oppWr = tag === 'l' ? hR : hL;
                const oppForeObj = ikRig.group.getObjectByName(tag === 'l' ? 'pilot3d_arm_fore_r' : 'pilot3d_arm_fore_l')!;
                oppForeInvMat.copy(oppForeObj.matrixWorld).invert();
                obj.traverse((ch) => {
                  const m = ch as {
                    isMesh?: boolean;
                    isSkinnedMesh?: boolean;
                    getVertexPosition?: (idx: number, dst: typeof vVert) => typeof vVert;
                    visible: boolean;
                    geometry?: { getAttribute: (n: string) => { count: number; getX: (k: number) => number; getY: (k: number) => number; getZ: (k: number) => number } | undefined };
                    matrixWorld: typeof ch.matrixWorld;
                  };
                  if (!m.isMesh || !m.visible || !m.geometry) return;
                  const pa = m.geometry.getAttribute('position');
                  if (!pa) return;
                  const useSkin = m.isSkinnedMesh === true && typeof m.getVertexPosition === 'function';
                  const foreLen = PILOT_RIG_METRICS.foreArmLen;
                  for (let k = 0; k < pa.count; k++) {
                    if (useSkin) m.getVertexPosition!(k, vVert).applyMatrix4(m.matrixWorld);
                    else vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                    const sHand = (vVert.x - ropeEnd.x) * unx + (vVert.y - ropeEnd.y) * uny + (vVert.z - ropeEnd.z) * unz;
                    if (tag === 'l') {
                      if (sHand > maxSL) maxSL = sHand;
                    } else if (sHand < minSR) {
                      minSR = sHand;
                    }
                    const dOpp = distPointToSeg(vVert, oppEl, oppWr);
                    if (dOpp < vineMinHandToOppForeM) vineMinHandToOppForeM = dOpp;
                    if (dOpp < 0.044) foreOverlap = true;
                    // True elliptical forearm surface clearance in opposite forearm local space
                    vOppLocal.copy(vVert).applyMatrix4(oppForeInvMat);
                    const yc = clamp(vOppLocal.y, -foreLen, 0);
                    const dyAx = vOppLocal.y - yc;
                    const uTaper = -yc / foreLen;
                    const rX = FOREARM_TOP_RADIUS_M + (FOREARM_BOT_RADIUS_M - FOREARM_TOP_RADIUS_M) * uTaper;
                    const rZ = rX * (1.0 + (FOREARM_Z_SCALE - 1.0) * uTaper);
                    const k0 = Math.hypot(vOppLocal.x / rX, vOppLocal.z / rZ);
                    const radDist = k0 <= 1e-9
                      ? -Math.min(rX, rZ)
                      : (k0 * (k0 - 1)) / Math.max(Math.hypot(vOppLocal.x / (rX * rX), vOppLocal.z / (rZ * rZ)), 1e-9);
                    let surfDist: number;
                    if (radDist > 0 || dyAx !== 0) {
                      surfDist = radDist <= 0 ? Math.abs(dyAx) : Math.hypot(radDist, dyAx);
                    } else {
                      surfDist = Math.max(radDist, -Math.min(-vOppLocal.y, vOppLocal.y + foreLen));
                    }
                    if (surfDist < vineMinHandToOppForeSurfaceM) vineMinHandToOppForeSurfaceM = surfDist;
                  }
                });
              }
              if (minSR <= maxSL || foreOverlap) vineHandOverlapCount++;
              const elbL = jointAngleDeg('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l');
              const elbR = jointAngleDeg('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r');
              if (elbL < vineMinElbowDeg) vineMinElbowDeg = elbL;
              if (elbR < vineMinElbowDeg) vineMinElbowDeg = elbR;
              // Both hands must sit strictly closer to camera (+Z relative to vineDir=-Z) than rope centerline at same height
              const zRopeAtL = ropeEnd.z + unz * ((hL.y - ropeEnd.y) / Math.max(1e-4, uny));
              const zRopeAtR = ropeEnd.z + unz * ((hR.y - ropeEnd.y) / Math.max(1e-4, uny));
              if (hL.z <= zRopeAtL || hR.z <= zRopeAtR) {
                vineHandsInFrontOfRope = false;
              }
              if (fp) {
                ikRig.getFirstPersonEyeWorldPos(vEye, 0);
                const eyeSurf = Math.max(0, distPointToSeg(vEye, ropeLowWrap, anchor) - VINE_ROPE_RADIUS_M);
                if (eyeSurf < vineEyeMinClearanceM) vineEyeMinClearanceM = eyeSurf;
                const yNdcL = (hL.y - vEye.y) / (Math.max(1e-4, -(hL.z - vEye.z)) * onFootTanHalfV);
                const yNdcR = (hR.y - vEye.y) / (Math.max(1e-4, -(hR.z - vEye.z)) * onFootTanHalfV);
                vineHandsMinYNdc = Math.min(vineHandsMinYNdc, yNdcL, yNdcR);
                vineHandsMaxYNdc = Math.max(vineHandsMaxYNdc, yNdcL, yNdcR);
                // Projected rope width % across normal swing (<=0.50: <=4.5%) and apex (+0.85: <=5.5%) at 86° FOV
                for (const pRad of [0, 0.22]) {
                  const sinP = Math.sin(pRad);
                  const cosP = Math.cos(pRad);
                  for (let sLen = 0; sLen <= L; sLen += 0.05) {
                    const px = ropeEnd.x + unx * sLen;
                    const py = ropeEnd.y + uny * sLen;
                    const pz = ropeEnd.z + unz * sLen;
                    const dy = py - vEye.y;
                    const dz = pz - vEye.z;
                    const cy = dy * cosP + dz * sinP;
                    const cz = dy * sinP - dz * cosP;
                    if (cz > nearPlane && Math.abs(cy) <= cz * onFootTanHalfV && Math.abs(px - vEye.x) <= cz * onFootTanHalfH) {
                      const wPct = (VINE_ROPE_RADIUS_M / (cz * onFootTanHalfH)) * 100;
                      if (pRad === 0) {
                        if (theta <= 0.50 && wPct > vineMaxWidthPct) vineMaxWidthPct = wPct;
                        if (wPct > vineMaxWidthApexPct) vineMaxWidthApexPct = wPct;
                      } else if (wPct > vineMaxWidthPitch22Pct) {
                        vineMaxWidthPitch22Pct = wPct;
                      }
                    }
                  }
                }
              }
            }
          }
          // Live warmed sprinting -> airborne_fall -> vine_swing convergence <= 60ms with approach pre-reach
          // plus full arm angVel (<= 24.0 rad/s) & wrist twist/flex/deviation ROM audit
          {
            const vLiveSt = createParkourState();
            const vLiveOut = createParkourOutput();
            vLiveSt.mode = 'ground';
            vLiveSt.grounded = true;
            vLiveSt.x = -38;
            vLiveSt.y = 28.85;
            vLiveSt.z = -74.0;
            vLiveSt.yawRad = 0;
            vLiveSt.lastUpHeld = false;
            ikRig.setFirstPersonMode(true);
            ikRig.resetContactPinState();
            ikRig.group.position.set(vLiveSt.x, vLiveSt.y, vLiveSt.z);
            ikRig.group.rotation.y = 0;
            const armNames = [
              'pilot3d_arm_upper_l',
              'pilot3d_arm_upper_r',
              'pilot3d_arm_fore_l',
              'pilot3d_arm_fore_r',
              'pilot3d_hand_l',
              'pilot3d_hand_r',
            ] as const;
            const vPrevArmQ = new Map<string, ReturnType<typeof ikRig.group.quaternion.clone>>();
            const vQInvFore = new threeMod.Quaternion();
            const vQRel = new threeMod.Quaternion();
            const vQTwist = new threeMod.Quaternion();
            const vQSwing = new threeMod.Quaternion();
            let vPrevElbL: number | null = null;
            let vPrevElbR: number | null = null;
            let enteredVine = false;
            let jumpTriggered = false;
            let vineTicks = 0;
            let walkPhase = 0;
            for (let i = 0; i < 420; i++) {
              const shouldJump = !jumpTriggered && vLiveSt.z <= -80.0;
              if (shouldJump) jumpTriggered = true;
              const liveInp = {
                moveForward: 1,
                moveRight: 0,
                yawRad: 0,
                upHeld: jumpTriggered,
                upPressed: shouldJump,
                downHeld: false,
                downPressed: false,
                quickTurnPressed: false,
                sprintHeld: true,
              };
              stepParkour(vLiveSt, vLiveOut, liveInp, vsCourseLab.pieces, () => -500, () => -500, 9.81, ON_FOOT_FIXED_DT);
              const tL = vLiveOut.contactLockL > 0.05 ? { x: vLiveOut.handTargetLX, y: vLiveOut.handTargetLY, z: vLiveOut.handTargetLZ } : null;
              const tR = vLiveOut.contactLockR > 0.05 ? { x: vLiveOut.handTargetRX, y: vLiveOut.handTargetRY, z: vLiveOut.handTargetRZ } : null;
              const isVine = (vLiveSt.mode as string) === 'vine_swing';
              const hSpd = Math.hypot(vLiveSt.vx, vLiveSt.vz);
              const poseNow = isVine ? 'vine_swing' : !vLiveSt.grounded ? 'airborne_fall' : 'sprinting';
              if (!isVine && !enteredVine) {
                if (poseNow === 'sprinting') {
                  vineLivePreWarmSprintTicks++;
                  walkPhase += ON_FOOT_FIXED_DT * 2.3 * Math.PI * 2;
                } else if (poseNow === 'airborne_fall') {
                  vineLivePreWarmAirTicks++;
                }
              }
              ikRig.group.position.set(vLiveSt.x, vLiveSt.y, vLiveSt.z);
              ikRig.setLocomotionContext({
                eyePitchRad: 0.22,
                surfaceGravity: 9.81,
                grounded: vLiveSt.grounded,
                forwardSpeedMps: hSpd,
                handTargetL: tL,
                handTargetR: tR,
                handLockL: vLiveOut.contactLockL,
                handLockR: vLiveOut.contactLockR,
              });
              ikRig.update(
                poseNow,
                { ...baseParams, walkPhase: isVine ? vLiveSt.vineTheta * 1.2 : walkPhase, airborne: !vLiveSt.grounded },
                ON_FOOT_FIXED_DT,
                18 + i * ON_FOOT_FIXED_DT
              );
              ikRig.group.updateMatrixWorld(true);
              for (const jN of armNames) {
                const q = ikRig.group.getObjectByName(jN)!.quaternion;
                const prev = vPrevArmQ.get(jN);
                if (prev) {
                  const w = (2 * Math.acos(clamp(Math.abs(q.dot(prev)), 0, 1))) / ON_FOOT_FIXED_DT;
                  if (w > vineLiveMaxArmAngVelRadS) vineLiveMaxArmAngVelRadS = w;
                  prev.copy(q);
                } else {
                  vPrevArmQ.set(jN, q.clone());
                }
              }
              const elbLRad = jointAngleDeg('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l') * DEG_TO_RAD;
              const elbRRad = jointAngleDeg('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r') * DEG_TO_RAD;
              if (!Number.isFinite(elbLRad) || elbLRad < -ROM_EPS_RAD || elbLRad > ANATOMICAL_ROM_RAD.elbowFlexMax + ROM_EPS_RAD) {
                vineLiveArmRomViolations++;
              }
              if (!Number.isFinite(elbRRad) || elbRRad < -ROM_EPS_RAD || elbRRad > ANATOMICAL_ROM_RAD.elbowFlexMax + ROM_EPS_RAD) {
                vineLiveArmRomViolations++;
              }
              if (vPrevElbL !== null) {
                vineLiveMaxArmAngVelRadS = Math.max(vineLiveMaxArmAngVelRadS, Math.abs(elbLRad - vPrevElbL) / ON_FOOT_FIXED_DT);
              }
              if (vPrevElbR !== null) {
                vineLiveMaxArmAngVelRadS = Math.max(vineLiveMaxArmAngVelRadS, Math.abs(elbRRad - vPrevElbR) / ON_FOOT_FIXED_DT);
              }
              vPrevElbL = elbLRad;
              vPrevElbR = elbRRad;
              for (const [fN, hN] of [
                ['pilot3d_arm_fore_l', 'pilot3d_hand_l'],
                ['pilot3d_arm_fore_r', 'pilot3d_hand_r'],
              ] as const) {
                const foreObj = ikRig.group.getObjectByName(fN)!;
                const handObj = ikRig.group.getObjectByName(hN)!;
                vQInvFore.copy(foreObj.quaternion).invert();
                vQRel.multiplyQuaternions(vQInvFore, handObj.quaternion);
                if (vQRel.w < 0) vQRel.set(-vQRel.x, -vQRel.y, -vQRel.z, -vQRel.w);
                const tLenSq = vQRel.y * vQRel.y + vQRel.w * vQRel.w;
                if (tLenSq > 1e-12) {
                  const invT = 1 / Math.sqrt(tLenSq);
                  vQTwist.set(0, vQRel.y * invT, 0, vQRel.w * invT);
                  if (vQTwist.w < 0) vQTwist.set(0, -vQTwist.y, 0, -vQTwist.w);
                } else {
                  vQTwist.set(0, 0, 0, 1);
                }
                const twistAng = 2 * Math.atan2(vQTwist.y, vQTwist.w);
                vQTwist.y = -vQTwist.y;
                vQSwing.multiplyQuaternions(vQTwist, vQRel);
                if (vQSwing.w < 0) vQSwing.set(-vQSwing.x, -vQSwing.y, -vQSwing.z, -vQSwing.w);
                const sLen = Math.hypot(vQSwing.x, vQSwing.z);
                const sAng = 2 * Math.atan2(sLen, vQSwing.w);
                const flexAng = sLen > 1e-8 ? sAng * (vQSwing.x / sLen) : 0;
                const devAng = sLen > 1e-8 ? sAng * (vQSwing.z / sLen) : 0;
                if (
                  !Number.isFinite(flexAng) ||
                  flexAng < -ANATOMICAL_ROM_RAD.wristExtMax - ROM_EPS_RAD ||
                  flexAng > ANATOMICAL_ROM_RAD.wristFlexMax + ROM_EPS_RAD ||
                  !Number.isFinite(twistAng) ||
                  twistAng < -ANATOMICAL_ROM_RAD.wristTwistMax - ROM_EPS_RAD ||
                  twistAng > ANATOMICAL_ROM_RAD.wristTwistMax + ROM_EPS_RAD ||
                  !Number.isFinite(devAng) ||
                  devAng < -ANATOMICAL_ROM_RAD.wristDeviationMax - ROM_EPS_RAD ||
                  devAng > ANATOMICAL_ROM_RAD.wristDeviationMax + ROM_EPS_RAD
                ) {
                  vineLiveArmRomViolations++;
                }
              }
              if (isVine) {
                enteredVine = true;
                vineTicks++;
                // Check convergence at t = 60ms (7 ticks @ 120Hz = 58.3ms)
                if (vineTicks === 7 && tL && tR && vLiveOut.contactLockL > 0.5 && vLiveOut.contactLockR > 0.5) {
                  const hL = ikRig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(vHa);
                  const hR = ikRig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(vEl);
                  vineLiveConvergeErr60msM = Math.max(
                    Math.hypot(hL.x - tL.x, hL.y - tL.y, hL.z - tL.z),
                    Math.hypot(hR.x - tR.x, hR.y - tR.y, hR.z - tR.z)
                  );
                  maxHandTargetIkErrorM = Math.max(maxHandTargetIkErrorM, vineLiveConvergeErr60msM);
                }
                if (vineTicks >= 60) break;
              }
            }
            if (!enteredVine || vineTicks < 7 || vineLivePreWarmSprintTicks < 10 || vineLivePreWarmAirTicks < 10) {
              vineLiveConvergeErr60msM = 1;
              maxHandTargetIkErrorM = Math.max(maxHandTargetIkErrorM, 1);
            }
            vineLiveArmKinematicsValid =
              enteredVine &&
              vineTicks >= 30 &&
              vineLiveMaxArmAngVelRadS <= 24.0 &&
              vineLiveArmRomViolations === 0;
          }
          // Drive live airborne_fall -> wall_run_left & wall_run_right in 1P at grazing yaw = ±0.60 rad
          // verifying pen <= 0.005m on EVERY tick (f=1..45), palmDot >= 0.88 & gap <= 0.020m on i=6..44, and braced hand in FOV by t <= 100ms.
          ikRig.setFirstPersonMode(true);
          const wallBasePiece = vsCourseLab.pieces.find((p) => p.kind === 'wall');
          if (!wallBasePiece) throw new Error('missing wall piece in VelvetShear course');
          const wallStLab = createParkourState();
          const wallOutLab = createParkourOutput();
          const invWallGroupQ = new threeMod.Quaternion();
          const vCamRel = new threeMod.Vector3();
          for (const side of [-1, 1] as const) {
            const wallFaceX = side * 0.37;
            const wallCenterX = wallFaceX + side * wallBasePiece.obb.hx;
            const wallPiece = {
              ...wallBasePiece,
              x: wallCenterX,
              z: -4,
              deckY: 4,
              obb: { ...wallBasePiece.obb, cx: wallCenterX, cy: 2, cz: -4, hy: 2, hz: 12 },
            };
            for (const entryYaw of [-0.60, 0.60] as const) {
              ikRig.resetContactPinState();
              ikRig.group.position.set(0, 0, 0);
              ikRig.group.rotation.y = entryYaw;
              for (let w = 0; w < 12; w++) {
                ikRig.setLocomotionContext({ eyePitchRad: 0, grounded: false });
                ikRig.update('airborne_fall', { ...baseParams, airborne: true }, dt, 19 + w * dt);
              }
              wallStLab.mode = 'wall_run';
              wallStLab.activePieceId = wallPiece.id;
              wallStLab.activePieceKind = wallPiece.kind;
              wallStLab.grounded = false;
              wallStLab.x = 0;
              wallStLab.y = 0;
              wallStLab.z = 0;
              wallStLab.vx = 0;
              wallStLab.vy = 0;
              wallStLab.vz = -8.2;
              wallStLab.yawRad = entryYaw;
              wallStLab.wallSideSign = side;
              wallStLab.wallFaceX = wallFaceX;
              wallStLab.wallFaceZ = 0;
              wallStLab.wallNormalX = -side;
              wallStLab.wallNormalZ = 0;
              wallStLab.wallDirX = 0;
              wallStLab.wallDirZ = -1;
              wallStLab.wallRunMaxDuration = 3.0;
              wallStLab.stateTimer = 0;
              wallStLab.lastUpHeld = true;
              const handName = side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r';
              const foreName = side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r';
              const handObj = ikRig.group.getObjectByName(handName)!;
              const foreObj = ikRig.group.getObjectByName(foreName)!;
              let sawInFovBy100ms = false;
              let lastTL: { x: number; y: number; z: number } | null = null;
              let lastTR: { x: number; y: number; z: number } | null = null;
              for (let i = 0; i < 45; i++) {
                const wallInp = { ...vineInpLab, yawRad: wallStLab.yawRad };
                stepParkour(wallStLab, wallOutLab, wallInp, [wallPiece], () => 0, () => -500, 9.81, dt);
                if (wallStLab.mode !== 'wall_run' || (side < 0 ? wallOutLab.contactLockL : wallOutLab.contactLockR) < 0.9) {
                  throw new Error(`stepParkour exited wall_run side=${side} yaw=${entryYaw} f=${i} mode=${wallStLab.mode}`);
                }
                const tL = side < 0 ? { x: wallOutLab.handTargetLX, y: wallOutLab.handTargetLY, z: wallOutLab.handTargetLZ } : null;
                const tR = side > 0 ? { x: wallOutLab.handTargetRX, y: wallOutLab.handTargetRY, z: wallOutLab.handTargetRZ } : null;
                lastTL = tL;
                lastTR = tR;
                ikRig.group.position.set(wallStLab.x, wallStLab.y, wallStLab.z);
                ikRig.group.rotation.y = wallStLab.yawRad;
                ikRig.setLocomotionContext({
                  eyePitchRad: 0,
                  handTargetL: tL,
                  handTargetR: tR,
                  handLockL: tL ? 1 : 0,
                  handLockR: tR ? 1 : 0,
                  wallNormalX: wallStLab.wallNormalX,
                  wallNormalZ: wallStLab.wallNormalZ,
                  wallDirX: wallStLab.wallDirX,
                  wallDirZ: wallStLab.wallDirZ,
                  wallFaceX: wallStLab.wallFaceX,
                  wallFaceZ: wallStLab.wallFaceZ,
                });
                ikRig.update(side < 0 ? 'wall_run_left' : 'wall_run_right', { ...baseParams, walkPhase: i * 0.14, airborne: true }, dt, 20 + i * dt);
                ikRig.group.updateMatrixWorld(true);
                // Check EVERY tick (f=1..45) for wall penetration across hand & forearm vertices
                let tickHandMinGap = Infinity;
                for (const limbObj of [handObj, foreObj]) {
                  limbObj.traverse((ch) => {
                    const m = ch as {
                      isMesh?: boolean;
                      visible: boolean;
                      name: string;
                      geometry?: { getAttribute: (n: string) => { count: number; getX: (k: number) => number; getY: (k: number) => number; getZ: (k: number) => number } | undefined };
                      matrixWorld: typeof ch.matrixWorld;
                    };
                    if (!m.isMesh || !m.visible || m.name === 'pilot3d_head_shadow_proxy' || !m.geometry) return;
                    const pa = m.geometry.getAttribute('position');
                    if (!pa) return;
                    for (let k = 0; k < pa.count; k++) {
                      vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                      const pen = side > 0 ? vVert.x - wallFaceX : wallFaceX - vVert.x;
                      if (pen > wallRunMaxPenetrationM) wallRunMaxPenetrationM = pen;
                      if (limbObj === handObj && -pen < tickHandMinGap) tickHandMinGap = -pen;
                    }
                  });
                }
                if (i >= 6) {
                  if (tickHandMinGap > wallRunMaxGap) wallRunMaxGap = tickHandMinGap;
                  handObj.getWorldQuaternion(vHandQ);
                  vPalmTmp.set(0, 0, -1).applyQuaternion(vHandQ);
                  const palmDotTick = vPalmTmp.x * side;
                  if (palmDotTick < wallRunPalmDot) wallRunPalmDot = palmDotTick;
                  const thumbName = side < 0 ? 'pilot3d_thumb_l' : 'pilot3d_thumb_r';
                  const thumbObj = ikRig.group.getObjectByName(thumbName)!;
                  const hP = handObj.getWorldPosition(vHa);
                  const tP = thumbObj.getWorldPosition(vVert);
                  vU1.subVectors(tP, hP).normalize();
                  const thumbDirDot = vU1.x * wallStLab.wallDirX + vU1.z * wallStLab.wallDirZ;
                  if (thumbDirDot < wallRunMinThumbDirDot) wallRunMinThumbDirDot = thumbDirDot;
                  if (vU1.y < wallRunMinThumbY) wallRunMinThumbY = vU1.y;
                }
                // Check hand visible in yawed 1P FOV: <= 100ms (i=5) when grazing INTO wall, <= 250ms (i=15) when entering facing away
                const checkTick = entryYaw * side < 0 ? 5 : 15;
                if (i === checkTick) {
                  const hPos = handObj.getWorldPosition(vHa);
                  ikRig.getFirstPersonEyeWorldPos(vEye, 0);
                  invWallGroupQ.copy(ikRig.group.quaternion).invert();
                  vCamRel.subVectors(hPos, vEye).applyQuaternion(invWallGroupQ);
                  const dzH = -vCamRel.z;
                  const sx = 0.5 + 0.5 * (vCamRel.x / (Math.max(1e-4, dzH) * onFootTanHalfH));
                  const sy = 0.5 - 0.5 * (vCamRel.y / (Math.max(1e-4, dzH) * onFootTanHalfV));
                  if (dzH > nearPlane && sx >= 0.02 && sx <= 0.98 && sy >= 0.05 && sy <= 0.98) {
                    sawInFovBy100ms = true;
                  }
                }
              }
              if (!sawInFovBy100ms) wallRunHandInFov = false;
              const hPos = handObj.getWorldPosition(new threeMod.Vector3());
              const tgt = (lastTL ?? lastTR)!;
              maxHandTargetIkErrorM = Math.max(maxHandTargetIkErrorM, Math.hypot(hPos.x - tgt.x, hPos.y - tgt.y, hPos.z - tgt.z));
            }
          }
          // Drive LIVE sprinting -> speed_vault arc on BOTH vs_karst_rail_1 (Velvet Shear) AND cal_vault_rail_1 (Aurelia),
          // testing BOTH pre-held Space and late-Space entry (1-2 ticks before rail contact). TRUE MAX across tV ∈ [0.15, 0.50]!
          const calCourseLab = buildCalibrationCourse();
          const vsRailPiece = vsCourseLab.pieces.find((p) => p.id === 'vs_karst_rail_1');
          const calRailPiece = calCourseLab.pieces.find((p) => p.id === 'cal_vault_rail_1');
          if (!vsRailPiece || !calRailPiece) throw new Error('missing vault_rail piece in VelvetShear/Calibration course');
          const vCamInvQ = new threeMod.Quaternion();
          const vCamLocal = new threeMod.Vector3();
          let vaultTrueMaxErrM = 0;
          const scanVaultHandMinY = (
            rootObj: { traverse: (cb: (obj: Parameters<Parameters<typeof ikRig.group.traverse>[0]>[0]) => void) => void },
            railZ: number,
            railHalfZ: number,
            checkBandOnly: boolean
          ) => {
            let minY = Infinity;
            const zBand = railHalfZ + 0.14;
            rootObj.traverse((ch) => {
              const m = ch as {
                isMesh?: boolean;
                isSkinnedMesh?: boolean;
                getVertexPosition?: (idx: number, dst: typeof vVert) => typeof vVert;
                visible: boolean;
                name: string;
                geometry?: { getAttribute: (n: string) => { count: number; getX: (k: number) => number; getY: (k: number) => number; getZ: (k: number) => number } | undefined };
                matrixWorld: typeof ch.matrixWorld;
              };
              if (!m.isMesh || !m.visible || !m.geometry) return;
              const pa = m.geometry.getAttribute('position');
              if (!pa) return;
              const useSkin = m.isSkinnedMesh === true && typeof m.getVertexPosition === 'function';
              for (let k = 0; k < pa.count; k++) {
                if (useSkin) {
                  m.getVertexPosition!(k, vVert).applyMatrix4(m.matrixWorld);
                } else {
                  vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                }
                if (checkBandOnly && Math.abs(vVert.z - railZ) > zBand) continue;
                if (vVert.y < minY) minY = vVert.y;
              }
            });
            return minY;
          };
          for (const vaultRailPiece of [vsRailPiece, calRailPiece]) {
            for (const preHeld of [true, false] as const) {
              const vaultBaseY = vaultRailPiece.deckY - 1.08;
              const vStLab = createParkourState();
              const vOutLab = createParkourOutput();
              vStLab.mode = 'ground';
              vStLab.grounded = true;
              vStLab.x = vaultRailPiece.x;
              vStLab.y = vaultBaseY;
              vStLab.z = vaultRailPiece.z + vaultRailPiece.obb.hz + 2.4;
              vStLab.vx = 0;
              vStLab.vy = 0;
              vStLab.vz = -8.2;
              vStLab.yawRad = 0;
              vStLab.lastUpHeld = preHeld;
              ikRig.setFirstPersonMode(true);
              ikRig.resetContactPinState();
              ikRig.group.position.set(vStLab.x, vStLab.y, vStLab.z);
              ikRig.group.rotation.y = 0;
              // Warm live sprint gait cleanly away from the rail
              for (let i = 0; i < 16; i++) {
                ikRig.setLocomotionContext({ eyePitchRad: 0, grounded: true, forwardSpeedMps: 8.2 });
                ikRig.update('sprinting', { ...baseParams, walkPhase: i * 0.14, airborne: false }, ON_FOOT_FIXED_DT, 22.5 + i * ON_FOOT_FIXED_DT);
              }
              let enteredVault = false;
              let runSamples = 0;
              let pressedLate = preHeld;
              for (let i = 0; i < 100; i++) {
                const distToRail = vStLab.z - (vaultRailPiece.z + vaultRailPiece.obb.hz);
                const shouldPress = !preHeld && !pressedLate && distToRail <= 0.99;
                const upNow = preHeld || pressedLate || shouldPress;
                if (shouldPress) pressedLate = true;
                stepParkour(
                  vStLab,
                  vOutLab,
                  { ...vineInpLab, upHeld: upNow, upPressed: shouldPress },
                  [vaultRailPiece],
                  () => vaultBaseY,
                  () => -500,
                  9.81,
                  ON_FOOT_FIXED_DT
                );
                const inVault = (vStLab.mode as string) === 'vault';
                if (inVault) enteredVault = true;
                const tV = inVault ? vStLab.stateTimer / Math.max(0.08, vStLab.vaultDuration) : 0;
                ikRig.group.position.set(vStLab.x, vStLab.y, vStLab.z);
                const tL = vOutLab.contactLockL > 0.01 ? { x: vOutLab.handTargetLX, y: vOutLab.handTargetLY, z: vOutLab.handTargetLZ } : null;
                ikRig.setLocomotionContext({
                  eyePitchRad: 0,
                  grounded: vStLab.grounded,
                  forwardSpeedMps: Math.hypot(vStLab.vx, vStLab.vz),
                  handTargetL: tL,
                  handLockL: vOutLab.contactLockL,
                  handLockR: 0,
                });
                ikRig.update(
                  inVault ? 'vaulting' : 'sprinting',
                  { ...baseParams, walkPhase: inVault ? tV * TWO_PI : (16 + i) * 0.14, airborne: !vStLab.grounded },
                  ON_FOOT_FIXED_DT,
                  23 + i * ON_FOOT_FIXED_DT
                );
                ikRig.group.updateMatrixWorld(true);
                if (inVault && tV >= 0.05 && tV <= 0.65) {
                  const hLObj = ikRig.group.getObjectByName('pilot3d_hand_l')!;
                  const hRObj = ikRig.group.getObjectByName('pilot3d_hand_r')!;
                  const bandOnly = tV < 0.15;
                  // Check rail clearance on the planted vaulting left hand; unpinned right hand is hip counterbalance
                  const clearL = scanVaultHandMinY(hLObj, vaultRailPiece.z, vaultRailPiece.obb.hz, bandOnly) - vaultRailPiece.deckY;
                  if (Number.isFinite(clearL) && clearL < speedVaultMinHandClearanceM) speedVaultMinHandClearanceM = clearL;
                  const hRSpineY = hRObj.position.y;
                  if (hRSpineY > speedVaultRightHandMaxSpineY) speedVaultRightHandMaxSpineY = hRSpineY;
                  if (hRSpineY >= PILOT_RIG_METRICS.headPivotY - 0.12) {
                    speedVaultRightHandLowValid = false;
                  }
                }
                if (inVault && tV >= 0.15 && tV <= 0.50 && tL) {
                  speedVaultPlantSamples++;
                  runSamples++;
                  const hLObj = ikRig.group.getObjectByName('pilot3d_hand_l')!;
                  const hLP = hLObj.getWorldPosition(vHa);
                  const vErr = Math.hypot(hLP.x - tL.x, hLP.y - tL.y, hLP.z - tL.z);
                  if (vErr > vaultTrueMaxErrM) vaultTrueMaxErrM = vErr;
                  hLObj.getWorldQuaternion(vHandQ);
                  vPalmTmp.set(0, 0, -1).applyQuaternion(vHandQ);
                  if (vPalmTmp.y > vaultPalmDownY) vaultPalmDownY = vPalmTmp.y;
                  if (tV >= 0.15 && tV <= 0.34) {
                    ikRig.getFirstPersonEyeWorldPos(vEye, 0);
                    vCamInvQ.copy(ikRig.group.quaternion).invert();
                    vCamLocal.subVectors(hLP, vEye).applyQuaternion(vCamInvQ);
                    const dzH = -vCamLocal.z;
                    const sx = 0.5 + 0.5 * (vCamLocal.x / (Math.max(1e-4, dzH) * onFootTanHalfH));
                    const sy = 0.5 - 0.5 * (vCamLocal.y / (Math.max(1e-4, dzH) * onFootTanHalfV));
                    if (dzH <= nearPlane || sx < 0.12 || sx > 0.88 || sy < 0.52 || sy > 0.92) {
                      speedVaultHandInFov = false;
                    }
                  }
                }
              }
              if (!enteredVault || runSamples === 0) {
                speedVaultHandInFov = false;
                vaultTrueMaxErrM = 1;
              }
            }
          }
          if (speedVaultPlantSamples === 0) {
            speedVaultHandInFov = false;
            speedVaultRightHandLowValid = false;
            speedVaultLiveMaxErrM = 1;
          } else {
            speedVaultLiveMaxErrM = vaultTrueMaxErrM;
          }
          // Live sprinting -> kong_vault on cal_vault_block_1 (verifying vault_block dual-hand pre-reach
          // plus settled dual-hand plant palms palmDotDown >= 0.85, finger blocks <= 0.05 rad, zero vine pronation).
          {
            const kongBlockPiece = calCourseLab.pieces.find((p) => p.id === 'cal_vault_block_1');
            if (!kongBlockPiece) throw new Error('missing cal_vault_block_1 piece in Calibration course');
            const kongBaseY = kongBlockPiece.deckY - 1.08;
            const kStLab = createParkourState();
            const kOutLab = createParkourOutput();
            kStLab.mode = 'ground';
            kStLab.grounded = true;
            kStLab.x = kongBlockPiece.x;
            kStLab.y = kongBaseY;
            kStLab.z = kongBlockPiece.z + kongBlockPiece.obb.hz + 2.4;
            kStLab.vx = 0;
            kStLab.vy = 0;
            kStLab.vz = -8.2;
            kStLab.yawRad = 0;
            kStLab.lastUpHeld = true;
            ikRig.setFirstPersonMode(true);
            ikRig.resetContactPinState();
            ikRig.group.position.set(kStLab.x, kStLab.y, kStLab.z);
            ikRig.group.rotation.y = 0;
            // Warm live sprint gait cleanly away from the block
            for (let i = 0; i < 24; i++) {
              ikRig.setLocomotionContext({ eyePitchRad: 0, grounded: true, forwardSpeedMps: 8.2 });
              ikRig.update('sprinting', { ...baseParams, walkPhase: i * 0.14, airborne: false }, ON_FOOT_FIXED_DT, 24.5 + i * ON_FOOT_FIXED_DT);
            }
            const vUpperX = new threeMod.Vector3();
            const vForeZ = new threeMod.Vector3();
            const vUpperQ = new threeMod.Quaternion();
            const vForeQ = new threeMod.Quaternion();
            let enteredKong = false;
            for (let i = 0; i < 100; i++) {
              stepParkour(
                kStLab,
                kOutLab,
                { ...vineInpLab, upHeld: true, upPressed: false },
                [kongBlockPiece],
                () => kongBaseY,
                () => -500,
                9.81,
                ON_FOOT_FIXED_DT
              );
              if (kStLab.mode === 'ground' && kOutLab.contactLockR > 0.01) {
                kongVaultPreReachRightTicks++;
              }
              const inKong = (kStLab.mode as string) === 'vault';
              if (inKong) enteredKong = true;
              const tV = inKong ? kStLab.stateTimer / Math.max(0.08, kStLab.vaultDuration) : 0;
              ikRig.group.position.set(kStLab.x, kStLab.y, kStLab.z);
              const tL = kOutLab.contactLockL > 0.01 ? { x: kOutLab.handTargetLX, y: kOutLab.handTargetLY, z: kOutLab.handTargetLZ } : null;
              const tR = kOutLab.contactLockR > 0.01 ? { x: kOutLab.handTargetRX, y: kOutLab.handTargetRY, z: kOutLab.handTargetRZ } : null;
              ikRig.setLocomotionContext({
                eyePitchRad: 0,
                grounded: kStLab.grounded,
                forwardSpeedMps: Math.hypot(kStLab.vx, kStLab.vz),
                handTargetL: tL,
                handTargetR: tR,
                handLockL: kOutLab.contactLockL,
                handLockR: kOutLab.contactLockR,
              });
              ikRig.update(
                inKong ? 'vaulting' : 'sprinting',
                { ...baseParams, walkPhase: inKong ? tV * TWO_PI : (24 + i) * 0.14, airborne: !kStLab.grounded },
                ON_FOOT_FIXED_DT,
                25 + i * ON_FOOT_FIXED_DT
              );
              if (inKong && tV >= 0.16 && tV <= 0.29) {
                kongVaultSamples++;
                ikRig.group.updateMatrixWorld(true);
                for (const sTag of ['l', 'r'] as const) {
                  const hObj = ikRig.group.getObjectByName(`pilot3d_hand_${sTag}`)!;
                  const fObj = ikRig.group.getObjectByName(`pilot3d_fingers_${sTag}`)!;
                  const iObj = ikRig.group.getObjectByName(`pilot3d_index_${sTag}`)!;
                  const uObj = ikRig.group.getObjectByName(`pilot3d_arm_upper_${sTag}`)!;
                  const frObj = ikRig.group.getObjectByName(`pilot3d_arm_fore_${sTag}`)!;
                  hObj.getWorldQuaternion(vHandQ);
                  vPalmTmp.set(0, 0, -1).applyQuaternion(vHandQ);
                  const palmDotDown = -vPalmTmp.y;
                  if (palmDotDown < kongVaultMinPalmDownDot) kongVaultMinPalmDownDot = palmDotDown;
                  kongVaultMaxFingerCurlRad = Math.max(
                    kongVaultMaxFingerCurlRad,
                    Math.abs(fObj.rotation.x),
                    Math.abs(iObj.rotation.x)
                  );
                  uObj.getWorldQuaternion(vUpperQ);
                  frObj.getWorldQuaternion(vForeQ);
                  vUpperX.set(1, 0, 0).applyQuaternion(vUpperQ);
                  vForeZ.set(0, 0, 1).applyQuaternion(vForeQ);
                  const pronAbs = Math.abs(vForeZ.dot(vUpperX));
                  if (pronAbs > kongVaultMaxForePronAbsRad) kongVaultMaxForePronAbsRad = pronAbs;
                }
              }
            }
            if (!Number.isFinite(kongVaultMinPalmDownDot)) kongVaultMinPalmDownDot = 0;
            if (!Number.isFinite(kongVaultMaxFingerCurlRad)) kongVaultMaxFingerCurlRad = 1;
            kongVaultDualPalmValid =
              enteredKong &&
              kongVaultPreReachRightTicks > 0 &&
              kongVaultSamples > 0 &&
              kongVaultMinPalmDownDot >= 0.85 &&
              kongVaultMaxFingerCurlRad <= 0.05 &&
              kongVaultMaxForePronAbsRad <= 0.05;
          }
          // Hand chirality invariant in handGroup local space:
          // Pilot3DModel (fingerDir=(0,-1,0), palmN=(0,0,-1), cross=(+1,0,0)): thumbRel.x < -0.02 L / > +0.02 R.
          {
            const hLObj = ikRig.group.getObjectByName('pilot3d_hand_l')!;
            const tLObj = ikRig.group.getObjectByName('pilot3d_thumb_l')!;
            const iLObj = ikRig.group.getObjectByName('pilot3d_index_l')!;
            const hRObj = ikRig.group.getObjectByName('pilot3d_hand_r')!;
            const tRObj = ikRig.group.getObjectByName('pilot3d_thumb_r')!;
            const iRObj = ikRig.group.getObjectByName('pilot3d_index_r')!;
            ikRig.group.updateMatrixWorld(true);
            const tLLoc = hLObj.worldToLocal(tLObj.getWorldPosition(new threeMod.Vector3()));
            const iLLoc = hLObj.worldToLocal(iLObj.getWorldPosition(new threeMod.Vector3()));
            const tRLoc = hRObj.worldToLocal(tRObj.getWorldPosition(new threeMod.Vector3()));
            const iRLoc = hRObj.worldToLocal(iRObj.getWorldPosition(new threeMod.Vector3()));
            handChiralityDotL = tLLoc.x;
            handChiralityDotR = tRLoc.x;
            handChiralityValid =
              handChiralityDotL < -0.02 &&
              handChiralityDotR > 0.02 &&
              iLLoc.x < 0 &&
              iRLoc.x > 0;
          }
          // EmbodiedPilotRig chirality invariant (fingerDir=(0,0,-1), palmN=(0,-1,0), cross=(-1,0,0)):
          // thumbRel · cross < -0.02 on L (thumbRel.x > +0.02), > +0.02 on R (thumbRel.x < -0.02), and index sign matches thumb.
          {
            const embRig = new ikHandsMod.EmbodiedPilotRig();
            try {
              const embAny = embRig as unknown as {
                leftArm: { handGroup: typeof ikRig.group; thumbBasePivot: typeof ikRig.group; fingers: Array<{ proxPivot: typeof ikRig.group }> };
                rightArm: { handGroup: typeof ikRig.group; thumbBasePivot: typeof ikRig.group; fingers: Array<{ proxPivot: typeof ikRig.group }> };
              };
              embRig.group.updateMatrixWorld(true);
              const crossE = new threeMod.Vector3(0, 0, -1).cross(new threeMod.Vector3(0, -1, 0)); // (-1, 0, 0)
              const tLPos = embAny.leftArm.handGroup.worldToLocal(embAny.leftArm.thumbBasePivot.getWorldPosition(new threeMod.Vector3()));
              const iLPos = embAny.leftArm.handGroup.worldToLocal(embAny.leftArm.fingers[0].proxPivot.getWorldPosition(new threeMod.Vector3()));
              const tRPos = embAny.rightArm.handGroup.worldToLocal(embAny.rightArm.thumbBasePivot.getWorldPosition(new threeMod.Vector3()));
              const iRPos = embAny.rightArm.handGroup.worldToLocal(embAny.rightArm.fingers[0].proxPivot.getWorldPosition(new threeMod.Vector3()));
              embodiedChiralityDotL = tLPos.dot(crossE);
              embodiedChiralityDotR = tRPos.dot(crossE);
              embodiedChiralityValid =
                embodiedChiralityDotL < -0.02 &&
                embodiedChiralityDotR > 0.02 &&
                Math.sign(iLPos.x) === Math.sign(tLPos.x) &&
                Math.sign(iRPos.x) === Math.sign(tRPos.x);
            } finally {
              embRig.dispose();
            }
          }
          // Static mantling hand IK check
          ikRig.setFirstPersonMode(false);
          ikRig.group.position.set(0, 0, 0);
          ikRig.group.rotation.y = 0;
          ikRig.resetContactPinState();
          const mL = { x: -0.24, y: 0.85, z: -0.42 };
          const mR = { x: 0.24, y: 0.85, z: -0.42 };
          for (let i = 0; i < 45; i++) {
            ikRig.setLocomotionContext({
              handTargetL: mL,
              handTargetR: mR,
              handLockL: 1,
              handLockR: 1,
            });
            ikRig.update('mantling', { ...baseParams, walkPhase: 0, airborne: false }, dt, 26 + i * dt);
          }
          ikRig.group.updateMatrixWorld(true);
          const mhL = ikRig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(new threeMod.Vector3());
          const mhR = ikRig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new threeMod.Vector3());
          maxHandTargetIkErrorM = Math.max(
            maxHandTargetIkErrorM,
            Math.hypot(mhL.x - mL.x, mhL.y - mL.y, mhL.z - mL.z),
            Math.hypot(mhR.x - mR.x, mhR.y - mR.y, mhR.z - mR.z)
          );
        } finally {
          ikRig.dispose();
        }
        if (!Number.isFinite(vineEyeMinClearanceM)) vineEyeMinClearanceM = 0;
        if (!Number.isFinite(vineMinElbowDeg)) vineMinElbowDeg = 0;
        if (!Number.isFinite(vinePalmTowardRopeDot)) vinePalmTowardRopeDot = 0;
        if (!Number.isFinite(vineOuterPalmDotMin)) vineOuterPalmDotMin = 0;
        if (!Number.isFinite(vineCircumThumbDotMin)) vineCircumThumbDotMin = 0;
        if (!Number.isFinite(vineMinWristSepM)) vineMinWristSepM = 0;
        if (!Number.isFinite(vineMinHandToOppForeSurfaceM)) vineMinHandToOppForeSurfaceM = 0;
        if (!Number.isFinite(vineMinThumbUpDotL)) vineMinThumbUpDotL = 0;
        if (!Number.isFinite(vineMinThumbUpDotR)) vineMinThumbUpDotR = 0;
        if (!Number.isFinite(vineFingerMinDistM)) vineFingerMinDistM = 1;
        if (!Number.isFinite(vineFingerMaxDistM)) vineFingerMaxDistM = 1;
        if (!Number.isFinite(vineFingerCoreClearMinM)) vineFingerCoreClearMinM = 0;
        if (!Number.isFinite(vineHandsMinYNdc)) vineHandsMinYNdc = 0;
        if (!Number.isFinite(vineHandsMaxYNdc)) vineHandsMaxYNdc = 0;
        if (!Number.isFinite(wallRunPalmDot)) wallRunPalmDot = 0;
        if (!Number.isFinite(wallRunMinThumbDirDot)) wallRunMinThumbDirDot = 0;
        if (!Number.isFinite(wallRunMinThumbY)) wallRunMinThumbY = -1;
        if (!Number.isFinite(wallRunMaxGap)) wallRunMaxGap = 1;
        if (!Number.isFinite(wallRunMaxPenetrationM)) wallRunMaxPenetrationM = 0;
        if (!Number.isFinite(vaultPalmDownY)) vaultPalmDownY = 0;
        if (!Number.isFinite(speedVaultMinHandClearanceM)) speedVaultMinHandClearanceM = -1;
        if (!Number.isFinite(speedVaultRightHandMaxSpineY)) speedVaultRightHandMaxSpineY = 1;
        const vineThumbUpValid = vineMinThumbUpDotL > 0.5 && vineMinThumbUpDotR > 0.5;
        const wallRunThumbValid = wallRunMinThumbDirDot > 0.4 && wallRunMinThumbY >= -0.2;
        const handTargetIkPassed =
          maxHandTargetIkErrorM <= 0.025 &&
          vineRopeChordMaxDistM <= 0.025 &&
          vineEyeMinClearanceM >= 0.32 &&
          vineHandsInFrontOfRope &&
          vineMaxWidthPct <= 4.5 &&
          vineMaxWidthApexPct <= 5.5 &&
          vineMaxWidthPitch22Pct <= 5.5 &&
          vineMinElbowDeg >= 28 &&
          vinePalmTowardRopeDot >= 0.48 &&
          vineOuterPalmDotMin >= 0.65 &&
          vineCircumThumbDotMin >= 0.78 &&
          vineCircumFingerUpMax <= 0.56 &&
          vineMinWristSepM >= 0.11 &&
          vineHandOverlapCount === 0 &&
          vineMinHandToOppForeM >= 0.044 &&
          vineMinHandToOppForeSurfaceM >= 0.012 &&
          vineThumbUpValid &&
          vineFingerMinDistM <= 0.028 &&
          vineFingerMaxDistM <= 0.053 &&
          vineFingerCoreClearMinM >= 0.005 &&
          vineLiveConvergeErr60msM <= 0.025 &&
          vineLivePreWarmAirTicks >= 10 &&
          vineHandsMinYNdc >= -0.55 &&
          vineHandsMaxYNdc <= 0.25 &&
          wallRunPalmDot >= 0.88 &&
          wallRunThumbValid &&
          wallRunMaxGap <= 0.02 &&
          wallRunMaxPenetrationM >= -0.025 &&
          wallRunMaxPenetrationM <= 0.005 &&
          wallRunHandInFov &&
          vaultPalmDownY <= -0.82 &&
          speedVaultLiveMaxErrM <= 0.025 &&
          speedVaultMinHandClearanceM >= -0.005 &&
          speedVaultHandInFov &&
          speedVaultRightHandLowValid;

        // Live stepOnFootLocomotion slide & crouch pose parity + 100ms post-entry sprint->slide gate + 3P scarf floor y >= 0
        const scRig = pilotMod.createPilot3DModel();
        let slideEyeYM = 0;
        let slideBootLZ = 0;
        let slideEntry100msEyeYM = 0;
        let slideEntry100msBootLYNdc = 0;
        let slideEntry100msPassed = false;
        let slideScarfMinYM = Infinity;
        let slideCrouchParityPassed = false;
        let swimStrokePassed = false;
        let swimStrokeRangeYM = 0;
        let swimStrokeMaxAbsXM = 0;
        let swimStrokeOppCorr = 0;
        let swimStrokeRomViolations = 0;
        try {
          const flatSurf = {
            kind: 'dock' as const,
            friction: 1.0,
            dragCoeff: 0,
            tempC: 18,
            groundHeight: 0,
            waterHeight: -5,
            normal: { x: 0, y: 1, z: 0 },
          };
          const ofs = createEmptyOnFootState();
          ofs.grounded = true;
          const aux = createOnFootLocomotionAux();
          const ctrl = createEmptyOnFootControl();
          ctrl.forward = true;
          ctrl.sprint = true;
          scRig.setFirstPersonMode(true);
          for (let i = 0; i < 120; i++) {
            stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
            scRig.setLocomotionContext({
              eyePitchRad: 0,
              surfaceGravity: 9.81,
              grounded: ofs.grounded,
              forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z),
            });
            if (i % 2 === 0) {
              scRig.update(aux.poseKind, { ...baseParams, walkPhase: ofs.walkPhase }, dt, (i / 2) * dt);
            }
          }
          ctrl.crouchOrSlide = true;
          ctrl.sprint = false;
          for (let k = 1; k <= 6; k++) {
            stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
            stepOnFootLocomotion(ofs, aux, ctrl, flatSurf, 9.81, ON_FOOT_FIXED_DT);
            scRig.setLocomotionContext({
              eyePitchRad: 0,
              surfaceGravity: 9.81,
              grounded: ofs.grounded,
              forwardSpeedMps: Math.hypot(ofs.vel.x, ofs.vel.z),
            });
            scRig.update(aux.poseKind, { ...baseParams, crouch: 0.8, walkPhase: ofs.walkPhase }, dt, 1 + k * dt);
          }
          const gotSlidePose = aux.poseKind === 'sliding';
          scRig.group.updateMatrixWorld(true);
          const e100 = scRig.getFirstPersonEyeWorldPos(new threeMod.Vector3(), 0);
          const b100 = scRig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new threeMod.Vector3());
          slideEntry100msEyeYM = e100.y;
          slideEntry100msBootLYNdc = (b100.y - e100.y) / (Math.max(1e-4, -(b100.z - e100.z)) * onFootTanHalfV);
          slideEntry100msPassed =
            gotSlidePose &&
            slideEntry100msEyeYM >= 0.72 &&
            slideEntry100msEyeYM <= 0.82 &&
            slideEntry100msBootLYNdc >= -0.58 &&
            slideEntry100msBootLYNdc <= -0.20;

          // Check 3P reclined slide scarf floor clearance y >= 0
          scRig.setFirstPersonMode(false);
          scRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true });
          for (let i = 0; i < 120; i++) scRig.update('sliding', { ...baseParams, crouch: 0.8 }, dt, 2 + i * dt);
          scRig.group.updateMatrixWorld(true);
          const secMesh = scRig.group.getObjectByName('pilot3d_secondary_chains') as {
            geometry?: { getAttribute: (n: string) => { getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number } | undefined };
            matrixWorld: typeof scRig.group.matrixWorld;
          } | undefined;
          const secPa = secMesh?.geometry?.getAttribute('position');
          if (secMesh && secPa) {
            for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
              vTmp.set(secPa.getX(k), secPa.getY(k), secPa.getZ(k)).applyMatrix4(secMesh.matrixWorld);
              if (vTmp.y < slideScarfMinYM) slideScarfMinYM = vTmp.y;
            }
          }
          scRig.setFirstPersonMode(true);
          scRig.setLocomotionContext({ eyePitchRad: 0, surfaceGravity: 9.81, grounded: true });
          for (let i = 0; i < 30; i++) scRig.update('sliding', { ...baseParams, crouch: 0.8 }, dt, 4 + i * dt);
          scRig.group.updateMatrixWorld(true);
          const sEye = scRig.getFirstPersonEyeWorldPos(new threeMod.Vector3(), 0);
          const sBootL = scRig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new threeMod.Vector3());
          slideEyeYM = sEye.y;
          slideBootLZ = sBootL.z;
          // Also check crouch drop
          const ofsC = createEmptyOnFootState();
          ofsC.grounded = true;
          const auxC = createOnFootLocomotionAux();
          const ctrlC = createEmptyOnFootControl();
          ctrlC.crouchOrSlide = true;
          for (let i = 0; i < 20; i++) stepOnFootLocomotion(ofsC, auxC, ctrlC, flatSurf, 9.81, ON_FOOT_FIXED_DT);
          for (let i = 0; i < 40; i++) scRig.update('standing_idle', baseParams, dt, 5 + i * dt);
          const standPelvisY = scRig.group.getObjectByName('pilot3d_pelvis')!.position.y;
          for (let i = 0; i < 40; i++) scRig.update(auxC.poseKind, { ...baseParams, crouch: 0.8 }, dt, 6 + i * dt);
          const crouchPelvisY = scRig.group.getObjectByName('pilot3d_pelvis')!.position.y;
          scRig.setLocomotionContext({ eyePitchRad: 0, surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 0, lateralSpeedMps: 0 });
          for (let i = 0; i < 40; i++) scRig.update('crouching', { ...baseParams, crouch: 0.8, walkPhase: 1.3 }, dt, 7 + i * dt);
          scRig.group.updateMatrixWorld(true);
          const cHandL = scRig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(new threeMod.Vector3());
          const cHandR = scRig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(new threeMod.Vector3());
          stationaryCrouchSymmetryPassed =
            Math.abs(cHandL.y - cHandR.y) <= 0.025 &&
            Math.abs(cHandL.z - cHandR.z) <= 0.025 &&
            Math.abs(Math.abs(cHandL.x) - Math.abs(cHandR.x)) <= 0.025;
          slideCrouchParityPassed =
            gotSlidePose &&
            auxC.poseKind === 'crouching' &&
            slideEyeYM >= 0.72 &&
            slideEyeYM <= 0.82 &&
            slideBootLZ >= -0.88 &&
            slideBootLZ <= -0.78 &&
            crouchPelvisY < standPelvisY - 0.15;

          // Athletic freestyle crawl stroke validation in 3P spinePivot frame
          scRig.setFirstPersonMode(false);
          scRig.setLocomotionContext(null);
          scRig.resetContactPinState();
          scRig.group.position.set(0, 0, 0);
          scRig.group.rotation.y = 0;
          const swSp = scRig.group.getObjectByName('pilot3d_spine')!;
          const swSpPos = new threeMod.Vector3();
          const swSpQ = new threeMod.Quaternion();
          const swSpInvQ = new threeMod.Quaternion();
          const swHL = new threeMod.Vector3();
          const swHR = new threeMod.Vector3();
          const swSh = new threeMod.Vector3();
          const swEl = new threeMod.Vector3();
          const swU1 = new threeMod.Vector3();
          const swU2 = new threeMod.Vector3();
          const swLYs: number[] = [];
          const swRYs: number[] = [];
          for (let i = 0; i < 110; i++) {
            scRig.update('swimming', { ...baseParams, walkPhase: (i * TWO_PI) / 80 }, dt, 8 + i * dt);
            if (i < 30) continue;
            scRig.group.updateMatrixWorld(true);
            swSp.getWorldPosition(swSpPos);
            swSp.getWorldQuaternion(swSpQ);
            swSpInvQ.copy(swSpQ).invert();
            scRig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(swHL).sub(swSpPos).applyQuaternion(swSpInvQ);
            scRig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(swHR).sub(swSpPos).applyQuaternion(swSpInvQ);
            swLYs.push(swHL.y);
            swRYs.push(swHR.y);
            swimStrokeMaxAbsXM = Math.max(swimStrokeMaxAbsXM, Math.abs(swHL.x), Math.abs(swHR.x));
            for (const tag of ['l', 'r'] as const) {
              scRig.group.getObjectByName(`pilot3d_arm_upper_${tag}`)!.getWorldPosition(swSh);
              scRig.group.getObjectByName(`pilot3d_elbow_${tag}`)!.getWorldPosition(swEl);
              scRig.group.getObjectByName(`pilot3d_hand_${tag}`)!.getWorldPosition(vTmp);
              swU1.subVectors(swEl, swSh).normalize();
              swU2.subVectors(vTmp, swEl).normalize();
              const elbAng = Math.acos(clamp(swU1.dot(swU2), -1, 1));
              if (!Number.isFinite(elbAng) || elbAng < -ROM_EPS_RAD || elbAng > ANATOMICAL_ROM_RAD.elbowFlexMax + ROM_EPS_RAD) {
                swimStrokeRomViolations++;
              }
            }
          }
          const minLY = Math.min(...swLYs);
          const maxLY = Math.max(...swLYs);
          const minRY = Math.min(...swRYs);
          const maxRY = Math.max(...swRYs);
          const meanL = swLYs.reduce((a, b) => a + b, 0) / swLYs.length;
          const meanR = swRYs.reduce((a, b) => a + b, 0) / swRYs.length;
          let cov = 0, varL = 0, varR = 0;
          for (let i = 0; i < swLYs.length; i++) {
            const dl = swLYs[i] - meanL;
            const dr = swRYs[i] - meanR;
            cov += dl * dr;
            varL += dl * dl;
            varR += dr * dr;
          }
          swimStrokeRangeYM = Math.min(maxLY - minLY, maxRY - minRY);
          swimStrokeOppCorr = cov / Math.max(1e-9, Math.sqrt(varL * varR));
          swimStrokePassed =
            swimStrokeRangeYM >= 0.62 &&
            swimStrokeOppCorr <= -0.80 &&
            swimStrokeMaxAbsXM <= 0.36 &&
            swimStrokeRomViolations === 0;
        } finally {
          scRig.dispose();
        }
        if (!Number.isFinite(slideScarfMinYM)) slideScarfMinYM = 0;

        // Backpack AABB collider 0-violation stress check on physics nodes, segment midpoints, ribbon half-widths,
        // AND actual rendered Catmull-Rom scarf vertices from pilot3d_secondary_chains
        const secState = createPilotSecondaryState(DEFAULT_PILOT_ANCHORS);
        const secNode = { x: 0, y: 0, z: 0 };
        const secNodeB = { x: 0, y: 0, z: 0 };
        const secMid = { x: 0, y: 0, z: 0 };
        const secEdge = { x: 0, y: 0, z: 0 };
        let backpackViolations = 0;
        let scarfEdgeViolations = 0;
        for (let i = 0; i < 240; i++) {
          const wind = i < 80 ? { x: 0, y: 0, z: -35 } : i < 160 ? { x: 35, y: 0, z: -12 } : { x: -35, y: 0, z: -12 };
          const accel = i >= 180 ? { x: 0, y: 0, z: 32 } : { x: 0, y: 0, z: 0 };
          stepPilotSecondaryPhysics(
            secState,
            {
              anchors: DEFAULT_PILOT_ANCHORS,
              wind,
              velocity: i >= 180 ? { x: 0, y: 0, z: -12 } : { x: 0, y: 0, z: 0 },
              acceleration: accel,
              surfaceGravity: 9.81,
              bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
              backpackBox: DEFAULT_PILOT_BACKPACK_AABB,
            },
            dt
          );
          for (let k = 1; k < secState.scarfTether.nodeCount; k++) {
            readChainNode(secState.scarfTether, k, secNode);
            if (isPointInsideAABB(secNode, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
              backpackViolations++;
            }
          }
          for (let k = 0; k < secState.scarfTether.nodeCount - 1; k++) {
            readChainNode(secState.scarfTether, k, secNode);
            readChainNode(secState.scarfTether, k + 1, secNodeB);
            secMid.x = 0.5 * (secNode.x + secNodeB.x);
            secMid.y = 0.5 * (secNode.y + secNodeB.y);
            secMid.z = 0.5 * (secNode.z + secNodeB.z);
            if (isPointInsideAABB(secMid, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
              backpackViolations++;
            }
            const dx = secNodeB.x - secNode.x;
            const dy = secNodeB.y - secNode.y;
            const dz = secNodeB.z - secNode.z;
            const tLen = Math.hypot(dx, dy, dz) || 1;
            const tx = dx / tLen;
            const ty = dy / tLen;
            const tz = dz / tLen;
            let sx = 0;
            let sy = Math.abs(tx) < 0.92 ? tz : 1;
            let sz = Math.abs(tx) < 0.92 ? -ty : 0;
            const sLen = Math.hypot(sx, sy, sz) || 1;
            sx /= sLen; sy /= sLen; sz /= sLen;
            let nx0 = ty * sz - tz * sy;
            let ny0 = tz * sx - tx * sz;
            let nz0 = tx * sy - ty * sx;
            const n0Len = Math.hypot(nx0, ny0, nz0) || 1;
            nx0 /= n0Len; ny0 /= n0Len; nz0 /= n0Len;
            const tMid = (k + 0.5) / (secState.scarfTether.nodeCount - 1);
            const twistAng = evalScarfTwistRad(tMid);
            const cTw = Math.cos(twistAng);
            const sTw = Math.sin(twistAng);
            const wsx = sx * cTw + nx0 * sTw;
            const wsy = sy * cTw + ny0 * sTw;
            const wsz = sz * cTw + nz0 * sTw;
            const hw = 0.5 * (SCARF_BASE_WIDTH_M + (SCARF_TIP_WIDTH_M - SCARF_BASE_WIDTH_M) * tMid);
            secEdge.x = secMid.x - wsx * hw;
            secEdge.y = secMid.y - wsy * hw;
            secEdge.z = secMid.z - wsz * hw;
            if (isPointInsideAABB(secEdge, DEFAULT_PILOT_BACKPACK_AABB, 0)) scarfEdgeViolations++;
            secEdge.x = secMid.x + wsx * hw;
            secEdge.y = secMid.y + wsy * hw;
            secEdge.z = secMid.z + wsz * hw;
            if (isPointInsideAABB(secEdge, DEFAULT_PILOT_BACKPACK_AABB, 0)) scarfEdgeViolations++;
          }
        }
        let renderedScarfBackpackViolations = 0;
        let scarfRootGapM = 0;
        let scarfChevronViolations = 0;
        let scarfRootMinWidthXM = Infinity;
        const scarfRig = pilotMod.createPilot3DModel();
        try {
          scarfRig.setFirstPersonMode(false);
          const secMeshObj = scarfRig.group.getObjectByName('pilot3d_secondary_chains') as {
            geometry?: { getAttribute: (n: string) => { getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number } | undefined };
          } | undefined;
          const sPa = secMeshObj?.geometry?.getAttribute('position');
          for (let i = 0; i < 300; i++) {
            const isSlide = i >= 240;
            const wind = isSlide
              ? { x: 0, y: 0, z: -20 }
              : i < 80
                ? { x: 0, y: 0, z: -35 }
                : i < 160
                  ? { x: 35, y: 0, z: -12 }
                  : { x: -35, y: 0, z: -12 };
            const accel = i >= 180 && !isSlide ? { x: 0, y: 0, z: 32 } : { x: 0, y: 0, z: 0 };
            scarfRig.setLocomotionContext({
              surfaceGravity: 9.81,
              wind,
              velocity: i >= 180 && !isSlide ? { x: 0, y: 0, z: -12 } : { x: 0, y: 0, z: 0 },
              acceleration: accel,
            });
            scarfRig.update(isSlide ? 'sliding' : 'standing_idle', { ...baseParams, crouch: isSlide ? 0.8 : 0 }, dt, i * dt);
            if (sPa) {
              const mx = 0.5 * (sPa.getX(SCARF_VERT_START) + sPa.getX(SCARF_VERT_START + 2));
              const my = 0.5 * (sPa.getY(SCARF_VERT_START) + sPa.getY(SCARF_VERT_START + 2));
              const mz = 0.5 * (sPa.getZ(SCARF_VERT_START) + sPa.getZ(SCARF_VERT_START + 2));
              scarfRootGapM = Math.max(
                scarfRootGapM,
                Math.hypot(
                  mx - DEFAULT_PILOT_ANCHORS.scarfTether.x,
                  my - DEFAULT_PILOT_ANCHORS.scarfTether.y,
                  mz - DEFAULT_PILOT_ANCHORS.scarfTether.z
                )
              );
              for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
                secNode.x = sPa.getX(k);
                secNode.y = sPa.getY(k);
                secNode.z = sPa.getZ(k);
                if (isPointInsideAABB(secNode, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
                  renderedScarfBackpackViolations++;
                }
              }
            }
          }
        } finally {
          scarfRig.dispose();
        }
        const calmScarfRig = pilotMod.createPilot3DModel();
        try {
          calmScarfRig.setFirstPersonMode(false);
          const secMeshObj = calmScarfRig.group.getObjectByName('pilot3d_secondary_chains') as {
            geometry?: { getAttribute: (n: string) => { getX: (i: number) => number; getY: (i: number) => number; getZ: (i: number) => number } | undefined };
          } | undefined;
          const sPa = secMeshObj?.geometry?.getAttribute('position');
          for (const wx of [-6, -3, 0, 3, 6]) {
            for (const wz of [-6, 0, 6]) {
              for (let i = 0; i < 90; i++) {
                calmScarfRig.setLocomotionContext({
                  surfaceGravity: 9.81,
                  wind: { x: wx, y: 0, z: wz },
                });
                calmScarfRig.update('standing_idle', baseParams, dt, (wx * 10 + wz + i) * dt);
                if (i < 30 || !sPa) continue;
                if (wx === 0 && wz === 0 && i >= 60) {
                  const rootWidthX = Math.abs(sPa.getX(SCARF_VERT_START + 2) - sPa.getX(SCARF_VERT_START));
                  if (rootWidthX < scarfRootMinWidthXM) scarfRootMinWidthXM = rootWidthX;
                }
                for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
                  const px = sPa.getX(k);
                  const py = sPa.getY(k);
                  const pz = sPa.getZ(k);
                  if (isPointInsideAABB({ x: px, y: py, z: pz }, DEFAULT_PILOT_BACKPACK_AABB, 0)) {
                    renderedScarfBackpackViolations++;
                  }
                  if (Math.abs(px) < 0.10 && py >= 0.14 && py <= 0.36 && pz > 0.24) {
                    scarfChevronViolations++;
                  }
                }
              }
            }
          }
        } finally {
          calmScarfRig.dispose();
        }
        if (!Number.isFinite(scarfRootMinWidthXM)) scarfRootMinWidthXM = 0;
        const scarfRootVisibilityPassed =
          scarfRootMinWidthXM >= 0.012 &&
          renderedScarfBackpackViolations === 0 &&
          scarfChevronViolations === 0;

        // Live transition checks on real Pilot3DModel at 120 Hz (ON_FOOT_FIXED_DT):
        // sprint->180° pivot, sprint->slide, hard landing->skill_roll, wade->swim,
        // sprint->vault, sprint->wall_run, airborne_fall->vine_swing/wall_climb/mantling.
        // Enforces <= 24 rad/s angular velocity AND 0 ROM violations across all 22 live joint checks!
        const trDt = ON_FOOT_FIXED_DT;
        let liveTransitionsPassed = true;
        let liveTransitionsMaxJointAngVelRadS = 0;
        let liveTransitionsMaxPelvisStepM = 0;
        let liveTransitionsMaxEyeStepM = 0;
        let liveTransitionsWorstJoint = 'none';
        let liveTransitionsRomViolations = 0;
        const trRig = pilotMod.createPilot3DModel();
        try {
          const trPrevQ = new Map<string, ReturnType<typeof trRig.group.quaternion.clone>>();
          let trPrevK: number[] | null = null;
          const trJoints = [
            'pilot3d_pelvis',
            'pilot3d_head',
            'pilot3d_thigh_l',
            'pilot3d_thigh_r',
            'pilot3d_shin_l',
            'pilot3d_shin_r',
            'pilot3d_boot_l',
            'pilot3d_boot_r',
            'pilot3d_toe_l',
            'pilot3d_toe_r',
            'pilot3d_arm_upper_l',
            'pilot3d_arm_upper_r',
            'pilot3d_arm_fore_l',
            'pilot3d_arm_fore_r',
            'pilot3d_hand_l',
            'pilot3d_hand_r',
            'pilot3d_lumbar',
            'pilot3d_thoracic',
          ] as const;
          const trVA = new threeMod.Vector3();
          const trVB = new threeMod.Vector3();
          const trVC = new threeMod.Vector3();
          const trU = new threeMod.Vector3();
          const trV = new threeMod.Vector3();
          const trQInvFore = new threeMod.Quaternion();
          const trQRel = new threeMod.Quaternion();
          const trQTwist = new threeMod.Quaternion();
          const trQSwing = new threeMod.Quaternion();
          const trHinge = (aN: string, bN: string, cN: string) => {
            trRig.group.getObjectByName(aN)!.getWorldPosition(trVA);
            trRig.group.getObjectByName(bN)!.getWorldPosition(trVB);
            trRig.group.getObjectByName(cN)!.getWorldPosition(trVC);
            trU.subVectors(trVB, trVA).normalize();
            trV.subVectors(trVC, trVB).normalize();
            return Math.acos(clamp(trU.dot(trV), -1, 1));
          };
          const trCheckRom = (val: number, lo: number, hi: number) => {
            if (!Number.isFinite(val) || val < lo - ROM_EPS_RAD || val > hi + ROM_EPS_RAD) {
              liveTransitionsRomViolations++;
            }
          };
          const trRecW = (jN: string, w: number) => {
            if (w > liveTransitionsMaxJointAngVelRadS) {
              liveTransitionsMaxJointAngVelRadS = w;
              liveTransitionsWorstJoint = jN;
            }
          };
          const checkBoneAndFinite = (sampleMotion: boolean) => {
            trRig.group.updateMatrixWorld(true);
            const gP = (n: string) => trRig.group.getObjectByName(n)!.getWorldPosition(new threeMod.Vector3());
            const bErr = Math.max(
              Math.abs(gP('pilot3d_thigh_l').distanceTo(gP('pilot3d_knee_l')) - PILOT_RIG_METRICS.thighLen),
              Math.abs(gP('pilot3d_knee_l').distanceTo(gP('pilot3d_boot_l')) - PILOT_RIG_METRICS.shinLen),
              Math.abs(gP('pilot3d_thigh_r').distanceTo(gP('pilot3d_knee_r')) - PILOT_RIG_METRICS.thighLen),
              Math.abs(gP('pilot3d_knee_r').distanceTo(gP('pilot3d_boot_r')) - PILOT_RIG_METRICS.shinLen),
              Math.abs(gP('pilot3d_arm_upper_l').distanceTo(gP('pilot3d_elbow_l')) - PILOT_RIG_METRICS.upperArmLen),
              Math.abs(gP('pilot3d_elbow_l').distanceTo(gP('pilot3d_hand_l')) - PILOT_RIG_METRICS.foreArmLen),
              Math.abs(gP('pilot3d_arm_upper_r').distanceTo(gP('pilot3d_elbow_r')) - PILOT_RIG_METRICS.upperArmLen),
              Math.abs(gP('pilot3d_elbow_r').distanceTo(gP('pilot3d_hand_r')) - PILOT_RIG_METRICS.foreArmLen)
            );
            if (!Number.isFinite(bErr) || bErr > 0.001) liveTransitionsPassed = false;
            const pel = trRig.group.getObjectByName('pilot3d_pelvis')!;
            if (!Number.isFinite(pel.position.y) || !Number.isFinite(pel.rotation.x)) liveTransitionsPassed = false;
            if (!sampleMotion) return;
            const ks = [
              trHinge('pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l'),
              trHinge('pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r'),
              trHinge('pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l'),
              trHinge('pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r'),
            ];
            trCheckRom(ks[0], 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
            trCheckRom(ks[1], 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
            trCheckRom(ks[2], 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
            trCheckRom(ks[3], 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
            const kNames = ['pilot3d_knee_l', 'pilot3d_knee_r', 'pilot3d_elbow_l', 'pilot3d_elbow_r'] as const;
            if (trPrevK) {
              for (let m = 0; m < 4; m++) trRecW(kNames[m], Math.abs(ks[m] - trPrevK[m]) / trDt);
            }
            trPrevK = ks;
            for (const jN of trJoints) {
              const q = trRig.group.getObjectByName(jN)!.quaternion;
              const prev = trPrevQ.get(jN);
              if (prev) {
                trRecW(jN, (2 * Math.acos(clamp(Math.abs(q.dot(prev)), 0, 1))) / trDt);
                prev.copy(q);
              } else {
                trPrevQ.set(jN, q.clone());
              }
            }
            const toeL = trRig.group.getObjectByName('pilot3d_toe_l')!;
            const toeR = trRig.group.getObjectByName('pilot3d_toe_r')!;
            trCheckRom(toeL.rotation.x, -ANATOMICAL_ROM_RAD.toeFlexionMax, ANATOMICAL_ROM_RAD.toeExtensionMax);
            trCheckRom(toeR.rotation.x, -ANATOMICAL_ROM_RAD.toeFlexionMax, ANATOMICAL_ROM_RAD.toeExtensionMax);
            const lum = trRig.group.getObjectByName('pilot3d_lumbar')!;
            const tho = trRig.group.getObjectByName('pilot3d_thoracic')!;
            trCheckRom(lum.rotation.x, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax);
            trCheckRom(lum.rotation.y, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax);
            trCheckRom(lum.rotation.z, -ANATOMICAL_ROM_RAD.lumbarLateralMax, ANATOMICAL_ROM_RAD.lumbarLateralMax);
            trCheckRom(tho.rotation.x, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax);
            trCheckRom(tho.rotation.y, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax);
            trCheckRom(tho.rotation.z, -ANATOMICAL_ROM_RAD.thoracicLateralMax, ANATOMICAL_ROM_RAD.thoracicLateralMax);
            for (const [foreName, handName] of [
              ['pilot3d_arm_fore_l', 'pilot3d_hand_l'],
              ['pilot3d_arm_fore_r', 'pilot3d_hand_r'],
            ] as const) {
              const foreObj = trRig.group.getObjectByName(foreName)!;
              const handObj = trRig.group.getObjectByName(handName)!;
              trQInvFore.copy(foreObj.quaternion).invert();
              trQRel.multiplyQuaternions(trQInvFore, handObj.quaternion);
              if (trQRel.w < 0) trQRel.set(-trQRel.x, -trQRel.y, -trQRel.z, -trQRel.w);
              const tLenSq = trQRel.y * trQRel.y + trQRel.w * trQRel.w;
              if (tLenSq > 1e-12) {
                const invT = 1 / Math.sqrt(tLenSq);
                trQTwist.set(0, trQRel.y * invT, 0, trQRel.w * invT);
                if (trQTwist.w < 0) trQTwist.set(0, -trQTwist.y, 0, -trQTwist.w);
              } else {
                trQTwist.set(0, 0, 0, 1);
              }
              const twistAng = 2 * Math.atan2(trQTwist.y, trQTwist.w);
              trQTwist.y = -trQTwist.y;
              trQSwing.multiplyQuaternions(trQTwist, trQRel);
              if (trQSwing.w < 0) trQSwing.set(-trQSwing.x, -trQSwing.y, -trQSwing.z, -trQSwing.w);
              const sLen = Math.hypot(trQSwing.x, trQSwing.z);
              const sAng = 2 * Math.atan2(sLen, trQSwing.w);
              const flexAng = sLen > 1e-8 ? sAng * (trQSwing.x / sLen) : 0;
              const devAng = sLen > 1e-8 ? sAng * (trQSwing.z / sLen) : 0;
              trCheckRom(flexAng, -ANATOMICAL_ROM_RAD.wristExtMax, ANATOMICAL_ROM_RAD.wristFlexMax);
              trCheckRom(twistAng, -ANATOMICAL_ROM_RAD.wristTwistMax, ANATOMICAL_ROM_RAD.wristTwistMax);
              trCheckRom(devAng, -ANATOMICAL_ROM_RAD.wristDeviationMax, ANATOMICAL_ROM_RAD.wristDeviationMax);
            }
          };
          // 1) sprint -> 180° pivot
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 8.8 });
          for (let i = 0; i < 80; i++) {
            trRig.update('sprinting', { ...baseParams, walkPhase: i * 0.07 }, trDt, i * trDt);
            checkBoneAndFinite(i >= 10);
          }
          trRig.group.rotation.y = Math.PI;
          for (let i = 0; i < 60; i++) {
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: true,
              quickTurnTriggered: i === 0,
              pivotDirectionSign: 1,
            });
            trRig.update('turn_pivot', { ...baseParams, walkPhase: i * 0.05 }, trDt, 1 + i * trDt);
            checkBoneAndFinite(true);
          }
          const invPivotQ = trRig.group.quaternion.clone().invert();
          const pBootL = trRig.group.getObjectByName('pilot3d_boot_l')!.getWorldPosition(new threeMod.Vector3()).sub(trRig.group.position).applyQuaternion(invPivotQ);
          const pBootR = trRig.group.getObjectByName('pilot3d_boot_r')!.getWorldPosition(new threeMod.Vector3()).sub(trRig.group.position).applyQuaternion(invPivotQ);
          if (!(pBootL.x < -0.05 && pBootR.x > 0.05)) liveTransitionsPassed = false;
          // 2) sprint -> slide (decelerating 8.8 -> 2.5 m/s across 210 ticks covering full breath inhale + exhale)
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 8.8 });
          for (let i = 0; i < 60; i++) {
            trRig.update('sprinting', { ...baseParams, walkPhase: i * 0.07 }, trDt, 1.6 + i * trDt);
            checkBoneAndFinite(true);
          }
          for (let i = 0; i < 210; i++) {
            const slideSpeedMps = 8.8 + (2.5 - 8.8) * Math.min(1, i / 180);
            trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: slideSpeedMps });
            trRig.update('sliding', { ...baseParams, crouch: 0.8 }, trDt, 2.2 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 3) hard landing -> skill_roll
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: false });
          for (let i = 0; i < 40; i++) {
            trRig.update('airborne_fall', { ...baseParams, airborne: true }, trDt, 3 + i * trDt);
            checkBoneAndFinite(true);
          }
          let rollMinPelY = Infinity;
          for (let i = 0; i < 80; i++) {
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: true,
              landingImpulseVy: i < 4 ? -12.0 : 0,
            });
            trRig.update('skill_roll', { ...baseParams, crouch: 0.9, walkPhase: i * 0.08 }, trDt, 4 + i * trDt);
            checkBoneAndFinite(true);
            rollMinPelY = Math.min(rollMinPelY, trRig.group.getObjectByName('pilot3d_pelvis')!.position.y);
          }
          if (!(rollMinPelY < 0.6)) liveTransitionsPassed = false;
          // 4) wade -> swim
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 2.0 });
          for (let i = 0; i < 60; i++) {
            trRig.update('wading', { ...baseParams, walkPhase: i * 0.05 }, trDt, 5 + i * trDt);
            checkBoneAndFinite(true);
          }
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: false, forwardSpeedMps: 3.2 });
          for (let i = 0; i < 80; i++) {
            trRig.update('swimming', { ...baseParams, walkPhase: i * 0.07 }, trDt, 6 + i * trDt);
            checkBoneAndFinite(true);
          }
          if (!(trRig.group.getObjectByName('pilot3d_pelvis')!.rotation.x < -0.8)) {
            liveTransitionsPassed = false;
          }
          // 5) live stepParkour sprint -> vault
          trRig.group.position.set(0, 0, 0);
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 8.6 });
          for (let i = 0; i < 40; i++) {
            trRig.update('sprinting', { ...baseParams, walkPhase: i * 0.07 }, trDt, 7 + i * trDt);
            checkBoneAndFinite(true);
          }
          const trPkState = createParkourState();
          const trPkOut = createParkourOutput();
          trPkState.mode = 'vault';
          trPkState.lastVerb = 'speed_vault';
          trPkState.activePieceKind = 'vault_rail';
          trPkState.grounded = false;
          trPkState.x = 0;
          trPkState.y = 0.25;
          trPkState.z = 0;
          trPkState.vx = 0;
          trPkState.vy = 1.2;
          trPkState.vz = -8.4;
          trPkState.yawRad = 0;
          trPkState.vaultStartX = 0;
          trPkState.vaultStartY = 0;
          trPkState.vaultStartZ = 0.4;
          trPkState.vaultTargetX = 0;
          trPkState.vaultTargetY = 0;
          trPkState.vaultTargetZ = -1.6;
          trPkState.vaultExitVx = 0;
          trPkState.vaultExitVz = -8.4;
          trPkState.vaultDuration = 0.42;
          trPkState.vaultHandX = 0;
          trPkState.vaultHandY = 1.05;
          trPkState.vaultHandZ = -0.32;
          trPkState.vaultHandRightX = 1;
          trPkState.vaultHandRightZ = 0;
          trPkState.stateTimer = 0;
          for (let i = 0; i < 50; i++) {
            stepParkour(trPkState, trPkOut, vineInpLab, [], () => 0, () => -500, 9.81, trDt);
            trRig.group.position.set(trPkState.x, trPkState.y, trPkState.z);
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: trPkState.grounded,
              forwardSpeedMps: Math.hypot(trPkState.vx, trPkState.vz),
              handTargetL: trPkOut.contactLockL > 0.5 ? { x: trPkOut.handTargetLX, y: trPkOut.handTargetLY, z: trPkOut.handTargetLZ } : null,
              handTargetR: trPkOut.contactLockR > 0.5 ? { x: trPkOut.handTargetRX, y: trPkOut.handTargetRY, z: trPkOut.handTargetRZ } : null,
              handLockL: trPkOut.contactLockL,
              handLockR: trPkOut.contactLockR,
            });
            trRig.update(trPkState.mode === 'vault' ? 'vaulting' : 'sprinting', { ...baseParams, airborne: !trPkState.grounded, walkPhase: i * 0.125 }, trDt, 8 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 6) live stepParkour sprint -> wall_run
          trRig.group.position.set(0, 0, 0);
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, forwardSpeedMps: 8.6 });
          for (let i = 0; i < 40; i++) {
            trRig.update('sprinting', { ...baseParams, walkPhase: i * 0.07 }, trDt, 9 + i * trDt);
            checkBoneAndFinite(true);
          }
          const trWallBase = vsCourseLab.pieces.find((p) => p.kind === 'wall');
          const trWallPiece = trWallBase
            ? {
                ...trWallBase,
                x: 0.37 + trWallBase.obb.hx,
                z: -4,
                deckY: 4,
                obb: { ...trWallBase.obb, cx: 0.37 + trWallBase.obb.hx, cy: 2, cz: -4, hy: 2, hz: 12 },
              }
            : null;
          trPkState.mode = 'wall_run';
          trPkState.activePieceId = trWallPiece ? trWallPiece.id : '';
          trPkState.activePieceKind = trWallPiece ? trWallPiece.kind : 'wall';
          trPkState.grounded = false;
          trPkState.x = 0;
          trPkState.y = 0;
          trPkState.z = 0;
          trPkState.vx = 0;
          trPkState.vy = 0;
          trPkState.vz = -8.2;
          trPkState.yawRad = 0;
          trPkState.wallSideSign = 1;
          trPkState.wallFaceX = 0.37;
          trPkState.wallFaceZ = 0;
          trPkState.wallNormalX = -1;
          trPkState.wallNormalZ = 0;
          trPkState.wallDirX = 0;
          trPkState.wallDirZ = -1;
          trPkState.wallRunMaxDuration = 3.0;
          trPkState.stateTimer = 0.05;
          trPkState.lastUpHeld = true;
          for (let i = 0; i < 60; i++) {
            stepParkour(trPkState, trPkOut, vineInpLab, trWallPiece ? [trWallPiece] : [], () => 0, () => -500, 9.81, trDt);
            trRig.group.position.set(trPkState.x, trPkState.y, trPkState.z);
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: false,
              forwardSpeedMps: Math.hypot(trPkState.vx, trPkState.vz),
              handTargetL: null,
              handTargetR: trPkOut.contactLockR > 0.5 ? { x: trPkOut.handTargetRX, y: trPkOut.handTargetRY, z: trPkOut.handTargetRZ } : null,
              handLockL: 0,
              handLockR: trPkOut.contactLockR,
              wallNormalX: trPkState.wallNormalX,
              wallNormalZ: trPkState.wallNormalZ,
              wallDirX: trPkState.wallDirX,
              wallDirZ: trPkState.wallDirZ,
            });
            trRig.update('wall_run_right', { ...baseParams, airborne: true, walkPhase: i * 0.08 }, trDt, 10 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 7) pinned airborne_fall -> vine_swing
          trRig.group.position.set(0, 0, 0);
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: false });
          for (let i = 0; i < 40; i++) {
            trRig.update('airborne_fall', { ...baseParams, airborne: true }, trDt, 11 + i * trDt);
            checkBoneAndFinite(true);
          }
          trPkState.mode = 'vine_swing';
          trPkState.activePieceId = vineAnchorPiece.id;
          trPkState.activePieceKind = 'vine_anchor';
          trPkState.vineAnchorX = vineAnchorPiece.x;
          trPkState.vineAnchorY = vineAnchorPiece.obb.cy - vineAnchorPiece.obb.hy + 0.04;
          trPkState.vineAnchorZ = vineAnchorPiece.z;
          trPkState.vineDirX = 0;
          trPkState.vineDirZ = -1;
          trPkState.vineLength = vineAnchorPiece.ropeLength || 7.2;
          trPkState.vineTheta = 0.05;
          trPkState.vineOmega = 0.4;
          trPkState.yawRad = 0;
          trPkState.stateTimer = 0.1;
          trPkState.lastUpHeld = true;
          for (let i = 0; i < 50; i++) {
            stepParkour(trPkState, trPkOut, vineInpLab, vsCourseLab.pieces, () => 0, () => -500, 9.81, trDt);
            trRig.group.position.set(trPkState.x, trPkState.y, trPkState.z);
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: false,
              handTargetL: trPkOut.contactLockL > 0.5 ? { x: trPkOut.handTargetLX, y: trPkOut.handTargetLY, z: trPkOut.handTargetLZ } : null,
              handTargetR: trPkOut.contactLockR > 0.5 ? { x: trPkOut.handTargetRX, y: trPkOut.handTargetRY, z: trPkOut.handTargetRZ } : null,
              handLockL: trPkOut.contactLockL,
              handLockR: trPkOut.contactLockR,
            });
            trRig.update('vine_swing', { ...baseParams, airborne: true, walkPhase: trPkState.vineTheta * 1.2 }, trDt, 12 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 8) pinned airborne_fall -> wall_climb
          trRig.group.position.set(0, 0, 0);
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: false });
          for (let i = 0; i < 40; i++) {
            trRig.update('airborne_fall', { ...baseParams, airborne: true }, trDt, 13 + i * trDt);
            checkBoneAndFinite(true);
          }
          trPkState.mode = 'wall_climb';
          trPkState.grounded = false;
          trPkState.x = 0;
          trPkState.y = 0;
          trPkState.z = 0;
          trPkState.vx = 0;
          trPkState.vy = 1.6;
          trPkState.vz = 0;
          trPkState.wallNormalX = 0;
          trPkState.wallNormalZ = 1;
          trPkState.stateTimer = 0.05;
          for (let i = 0; i < 50; i++) {
            trPkState.stateTimer += trDt;
            const osc = Math.sin(trPkState.stateTimer * 14) * 0.14;
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: false,
              handTargetL: { x: -0.22, y: 1.48 + osc, z: -0.34 },
              handTargetR: { x: 0.22, y: 1.48 - osc, z: -0.34 },
              handLockL: 1,
              handLockR: 1,
            });
            trRig.update('wall_climb', { ...baseParams, airborne: true, walkPhase: i * 0.1 }, trDt, 14 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 9) pinned airborne_fall -> mantling
          trRig.group.position.set(0, 0, 0);
          trRig.group.rotation.y = 0;
          trRig.setLocomotionContext({ surfaceGravity: 9.81, grounded: false });
          for (let i = 0; i < 40; i++) {
            trRig.update('airborne_fall', { ...baseParams, airborne: true }, trDt, 15 + i * trDt);
            checkBoneAndFinite(true);
          }
          trPkState.mode = 'ledge_mantle';
          trPkState.ledgeTargetX = 0;
          trPkState.ledgeTargetY = 0.87;
          trPkState.ledgeTargetZ = -0.80;
          trPkState.wallNormalX = 0;
          trPkState.wallNormalZ = 1;
          trPkState.ledgeDuration = 0.5;
          trPkState.stateTimer = 0.05;
          for (let i = 0; i < 50; i++) {
            trRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: false,
              handTargetL: { x: -0.24, y: 0.85, z: -0.42 },
              handTargetR: { x: 0.24, y: 0.85, z: -0.42 },
              handLockL: 1,
              handLockR: 1,
            });
            trRig.update('mantling', { ...baseParams, airborne: false, walkPhase: i * 0.05 }, trDt, 16 + i * trDt);
            checkBoneAndFinite(true);
          }
          // 10) flat 0° and downhill -20° cyclic-gait exits (sprinting -> standing_idle / sliding / airborne_fall)
          const exitPrevPel = new threeMod.Vector3();
          const exitPrevQ = new Map<string, ReturnType<typeof trRig.group.quaternion.clone>>();
          let exitPrevK: number[] | null = null;
          const exitHinge = (rigObj: typeof trRig.group, aN: string, bN: string, cN: string) => {
            rigObj.getObjectByName(aN)!.getWorldPosition(trVA);
            rigObj.getObjectByName(bN)!.getWorldPosition(trVB);
            rigObj.getObjectByName(cN)!.getWorldPosition(trVC);
            trU.subVectors(trVB, trVA).normalize();
            trV.subVectors(trVC, trVB).normalize();
            return Math.acos(clamp(trU.dot(trV), -1, 1));
          };
          const exitEyeScratch = new threeMod.Vector3();
          const exitPrevEye = new threeMod.Vector3();
          for (const warmupTicks of [150, 165, 180, 195] as const) {
            for (const slopeDeg of [-20, 0, 20] as const) {
              for (const entryMode of ['walk', 'sprint'] as const) {
                for (const exitPose of ['standing_idle', 'sliding', 'airborne_fall', 'crouching', 'vaulting'] as const) {
                  const exitRig = pilotMod.createPilot3DModel();
                  try {
                    const eOfs = createEmptyOnFootState();
                    eOfs.grounded = true;
                    const eAux = createOnFootLocomotionAux();
                    const eCtrl = createEmptyOnFootControl();
                    eCtrl.forward = true;
                    eCtrl.sprint = entryMode === 'sprint';
                    if (entryMode === 'walk') eCtrl.moveZ = 0.5;
                    const sRadE = slopeDeg * DEG_TO_RAD;
                    const surfNE = { x: 0, y: Math.cos(sRadE), z: Math.sin(sRadE) };
                    const gAtE = (z: number) => (slopeDeg === 0 ? 0 : -z * Math.tan(sRadE));
                    for (let i = 0; i < warmupTicks; i++) {
                      stepOnFootLocomotion(
                        eOfs,
                        eAux,
                        eCtrl,
                        {
                          kind: 'dock',
                          friction: 1.0,
                          dragCoeff: 0,
                          tempC: 18,
                          groundHeight: gAtE(eOfs.pos.z),
                          waterHeight: -500,
                          normal: surfNE,
                        },
                        9.81,
                        trDt
                      );
                      exitRig.group.position.set(eOfs.pos.x, eOfs.pos.y, eOfs.pos.z);
                      exitRig.group.rotation.y = eOfs.yaw;
                      exitRig.setLocomotionContext({
                        surfaceGravity: 9.81,
                        grounded: true,
                        slopeDeg,
                        forwardSpeedMps: Math.hypot(eOfs.vel.x, eOfs.vel.z),
                        footContactL: eOfs.footLockL > 0 ? eOfs.footContactL : null,
                        footContactR: eOfs.footLockR > 0 ? eOfs.footContactR : null,
                        footLockL: eOfs.footLockL,
                        footLockR: eOfs.footLockR,
                        footNormalL: eOfs.lastSurfaceNormal,
                        footNormalR: eOfs.lastSurfaceNormal,
                      });
                      exitRig.update(eAux.poseKind, { ...baseParams, walkPhase: eOfs.walkPhase }, trDt, i * trDt);
                    }
                    exitRig.setFirstPersonMode(true);
                    exitRig.group.updateMatrixWorld(true);
                    const ePel = exitRig.group.getObjectByName('pilot3d_pelvis')!;
                    exitPrevPel.copy(ePel.position);
                    exitRig.getFirstPersonEyeWorldPos(exitPrevEye, 0).sub(exitRig.group.position);
                    exitPrevQ.clear();
                    for (const jN of trJoints) {
                      exitPrevQ.set(jN, exitRig.group.getObjectByName(jN)!.quaternion.clone());
                    }
                    exitPrevK = [
                      exitHinge(exitRig.group, 'pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l'),
                      exitHinge(exitRig.group, 'pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r'),
                      exitHinge(exitRig.group, 'pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l'),
                      exitHinge(exitRig.group, 'pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r'),
                    ];
                    for (let i = 0; i < 60; i++) {
                      exitRig.setLocomotionContext({
                        surfaceGravity: 9.81,
                        grounded: exitPose !== 'airborne_fall' && exitPose !== 'vaulting',
                        slopeDeg: exitPose === 'airborne_fall' ? 0 : slopeDeg,
                        forwardSpeedMps: exitPose === 'standing_idle' ? 0 : 6.0,
                        footLockL: 0,
                        footLockR: 0,
                        footContactL: null,
                        footContactR: null,
                      });
                      exitRig.update(
                        exitPose,
                        {
                          ...baseParams,
                          crouch: exitPose === 'sliding' ? 0.8 : exitPose === 'crouching' ? 0.55 : 0,
                          airborne: exitPose === 'airborne_fall' || exitPose === 'vaulting',
                        },
                        trDt,
                        2 + i * trDt
                      );
                      exitRig.group.updateMatrixWorld(true);
                      const pelStep =
                        exitPose === 'sliding'
                          ? Math.hypot(ePel.position.x - exitPrevPel.x, ePel.position.z - exitPrevPel.z)
                          : ePel.position.distanceTo(exitPrevPel);
                      if (!Number.isFinite(pelStep)) liveTransitionsPassed = false;
                      else if (pelStep > liveTransitionsMaxPelvisStepM) liveTransitionsMaxPelvisStepM = pelStep;
                      exitPrevPel.copy(ePel.position);
                      exitRig.getFirstPersonEyeWorldPos(exitEyeScratch, 0).sub(exitRig.group.position);
                      if (exitPose !== 'sliding') {
                        const eyeStep = exitEyeScratch.distanceTo(exitPrevEye);
                        if (!Number.isFinite(eyeStep)) liveTransitionsPassed = false;
                        else if (eyeStep > liveTransitionsMaxEyeStepM) liveTransitionsMaxEyeStepM = eyeStep;
                      }
                      exitPrevEye.copy(exitEyeScratch);
                      const ks = [
                        exitHinge(exitRig.group, 'pilot3d_thigh_l', 'pilot3d_knee_l', 'pilot3d_boot_l'),
                        exitHinge(exitRig.group, 'pilot3d_thigh_r', 'pilot3d_knee_r', 'pilot3d_boot_r'),
                        exitHinge(exitRig.group, 'pilot3d_arm_upper_l', 'pilot3d_elbow_l', 'pilot3d_hand_l'),
                        exitHinge(exitRig.group, 'pilot3d_arm_upper_r', 'pilot3d_elbow_r', 'pilot3d_hand_r'),
                      ];
                      trCheckRom(ks[0], 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
                      trCheckRom(ks[1], 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
                      trCheckRom(ks[2], 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
                      trCheckRom(ks[3], 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
                      const kNames = ['pilot3d_knee_l', 'pilot3d_knee_r', 'pilot3d_elbow_l', 'pilot3d_elbow_r'] as const;
                      if (exitPrevK) {
                        for (let m = 0; m < 4; m++) trRecW(kNames[m], Math.abs(ks[m] - exitPrevK[m]) / trDt);
                      }
                      exitPrevK = ks;
                      for (const jN of trJoints) {
                        const q = exitRig.group.getObjectByName(jN)!.quaternion;
                        const prev = exitPrevQ.get(jN)!;
                        trRecW(jN, (2 * Math.acos(clamp(Math.abs(q.dot(prev)), 0, 1))) / trDt);
                        prev.copy(q);
                      }
                      const lum = exitRig.group.getObjectByName('pilot3d_lumbar')!;
                      const tho = exitRig.group.getObjectByName('pilot3d_thoracic')!;
                      trCheckRom(lum.rotation.x, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax);
                      trCheckRom(lum.rotation.y, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax);
                      trCheckRom(lum.rotation.z, -ANATOMICAL_ROM_RAD.lumbarLateralMax, ANATOMICAL_ROM_RAD.lumbarLateralMax);
                      trCheckRom(tho.rotation.x, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax);
                      trCheckRom(tho.rotation.y, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax);
                      trCheckRom(tho.rotation.z, -ANATOMICAL_ROM_RAD.thoracicLateralMax, ANATOMICAL_ROM_RAD.thoracicLateralMax);
                    }
                  } finally {
                    exitRig.dispose();
                  }
                }
              }
            }
          }
          if (
            liveTransitionsMaxJointAngVelRadS > 24.0 ||
            liveTransitionsRomViolations > 0 ||
            liveTransitionsMaxPelvisStepM > 0.025 ||
            liveTransitionsMaxEyeStepM > 0.03
          ) {
            liveTransitionsPassed = false;
          }
        } finally {
          trRig.dispose();
        }

        // Slope ankle alignment across yaws {0, +90°, 180°, -90°}
        const slopeRad = 20 * DEG_TO_RAD;
        const slopeWorldN = { x: 0, y: Math.cos(slopeRad), z: Math.sin(slopeRad) };
        const slopeTargetVec = new threeMod.Vector3(slopeWorldN.x, slopeWorldN.y, slopeWorldN.z);
        let slopeYawMaxErrDeg = 0;
        for (const yaw of [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5]) {
          const sRig = pilotMod.createPilot3DModel();
          try {
            sRig.group.position.set(0, 0, 0);
            sRig.group.rotation.y = yaw;
            sRig.setLocomotionContext({
              surfaceGravity: 9.81,
              grounded: true,
              slopeDeg: 20,
              footContactL: { x: -0.11, y: 0, z: 0 },
              footContactR: { x: 0.11, y: 0, z: 0 },
              footLockL: 1,
              footLockR: 1,
              footNormalL: slopeWorldN,
              footNormalR: slopeWorldN,
            });
            for (let i = 0; i < 30; i++) sRig.update('standing_idle', baseParams, dt, i * dt);
            const bootLObj = sRig.group.getObjectByName('pilot3d_boot_l')!;
            const bootUp = new threeMod.Vector3(0, 1, 0).applyQuaternion(
              bootLObj.getWorldQuaternion(new threeMod.Quaternion())
            );
            const errDeg = Math.acos(clamp(bootUp.dot(slopeTargetVec), -1, 1)) * RAD_TO_DEG;
            if (errDeg > slopeYawMaxErrDeg) slopeYawMaxErrDeg = errDeg;
          } finally {
            sRig.dispose();
          }
        }
        const slopeYawAlignedPassed = slopeYawMaxErrDeg <= 3.0;

        const stats = model.getDrawableStats();
        return {
          passed:
            stats.totalDrawables <= 36 &&
            maxBoneErr <= 0.001 &&
            handRegrabErrorM < 0.01 &&
            handTargetIkPassed &&
            vineEyeMinClearanceM >= 0.32 &&
            vineMaxWidthPct <= 4.5 &&
            vineMaxWidthApexPct <= 5.5 &&
            vineMaxWidthPitch22Pct <= 5.5 &&
            vineMinElbowDeg >= 28 &&
            vinePalmTowardRopeDot >= 0.48 &&
            vineOuterPalmDotMin >= 0.65 &&
            vineCircumThumbDotMin >= 0.78 &&
            vineCircumFingerUpMax <= 0.56 &&
            vineMinWristSepM >= 0.11 &&
            vineHandOverlapCount === 0 &&
            vineMinHandToOppForeM >= 0.044 &&
            vineMinHandToOppForeSurfaceM >= 0.012 &&
            stationaryCrouchSymmetryPassed &&
            vineFingerMinDistM <= 0.028 &&
            vineFingerMaxDistM <= 0.053 &&
            vineFingerCoreClearMinM >= 0.005 &&
            vineLiveConvergeErr60msM <= 0.025 &&
            vineLivePreWarmAirTicks >= 10 &&
            vineHandsInFrontOfRope &&
            wallRunPalmDot >= 0.88 &&
            wallRunMaxGap <= 0.02 &&
            wallRunMaxPenetrationM >= -0.025 &&
            wallRunMaxPenetrationM <= 0.005 &&
            wallRunHandInFov &&
            vaultPalmDownY <= -0.82 &&
            speedVaultLiveMaxErrM <= 0.025 &&
            speedVaultMinHandClearanceM >= -0.005 &&
            speedVaultHandInFov &&
            speedVaultRightHandLowValid &&
            vineThumbUpValid &&
            wallRunThumbValid &&
            handChiralityValid &&
            embodiedChiralityValid &&
            kongVaultDualPalmValid &&
            upperArmsVisibleIn1P &&
            vineLiveArmKinematicsValid &&
            hoseHiddenIn1P &&
            secondaryHiddenIn1P &&
            headShadowProxy?.castShadow === true &&
            minEyeClearanceM >= 0.175 &&
            nearPlaneStraddlingTris === 0 &&
            frustumPoseCount >= 22 &&
            liveSpeederFrustumPassed &&
            chestContinuousRecessPassed &&
            shaderMacrosValid &&
            independentIndexPivots &&
            liveTreadmillPassed &&
            liveMaxKneeAngVelRadS <= 24.0 &&
            liveMaxJointAngVelRadS <= 24.0 &&
            liveRomViolations === 0 &&
            multiGravityTreadmillPassed &&
            slideCrouchParityPassed &&
            slideEntry100msPassed &&
            slideScarfMinYM >= 0 &&
            swimStrokePassed &&
            spineSplitPassed &&
            toeRollPassed &&
            scannerPulseMonotonicPassed &&
            backpackViolations === 0 &&
            scarfEdgeViolations === 0 &&
            renderedScarfBackpackViolations === 0 &&
            scarfRootGapM <= 0.015 &&
            scarfChevronViolations === 0 &&
            scarfRootVisibilityPassed &&
            liveTransitionsPassed &&
            idleYawTurnPassed &&
            bootSightlinePassed &&
            slopeYawAlignedPassed,
          totalDrawables: stats.totalDrawables,
          maxBoneLengthErrorM: roundMetric(maxBoneErr),
          handRegrabErrorM: roundMetric(handRegrabErrorM),
          handTargetIkPassed,
          maxHandTargetIkErrorM: roundMetric(maxHandTargetIkErrorM),
          vineRopeChordMaxDistM: roundMetric(vineRopeChordMaxDistM),
          vineEyeMinClearanceM: roundMetric(vineEyeMinClearanceM),
          vineMaxWidthPct: roundMetric(vineMaxWidthPct),
          vineMaxWidthApexPct: roundMetric(vineMaxWidthApexPct),
          vineMaxWidthPitch22Pct: roundMetric(vineMaxWidthPitch22Pct),
          vineMinElbowDeg: roundMetric(vineMinElbowDeg),
          vinePalmTowardRopeDot: roundMetric(vinePalmTowardRopeDot),
          vineOuterPalmDotMin: roundMetric(vineOuterPalmDotMin),
          vineCircumThumbDotMin: roundMetric(vineCircumThumbDotMin),
          vineCircumFingerUpMax: roundMetric(vineCircumFingerUpMax),
          vineMinWristSepM: roundMetric(vineMinWristSepM),
          vineHandOverlapCount,
          vineMinHandToOppForeM: roundMetric(vineMinHandToOppForeM),
          vineMinHandToOppForeSurfaceM: roundMetric(vineMinHandToOppForeSurfaceM),
          stationaryCrouchSymmetryPassed,
          vineThumbUpValid,
          vineMinThumbUpDotL: roundMetric(vineMinThumbUpDotL),
          vineMinThumbUpDotR: roundMetric(vineMinThumbUpDotR),
          vineFingerMinDistM: roundMetric(vineFingerMinDistM),
          vineFingerMaxDistM: roundMetric(vineFingerMaxDistM),
          vineFingerCoreClearMinM: roundMetric(vineFingerCoreClearMinM),
          vineLiveConvergeErr60msM: roundMetric(vineLiveConvergeErr60msM),
          vineLivePreWarmAirTicks,
          vineLivePreWarmSprintTicks,
          vineHandsInFrontOfRope,
          vineHandsMinYNdc: roundMetric(vineHandsMinYNdc),
          vineHandsMaxYNdc: roundMetric(vineHandsMaxYNdc),
          wallRunPalmDot: roundMetric(wallRunPalmDot),
          wallRunThumbValid,
          wallRunMinThumbDirDot: roundMetric(wallRunMinThumbDirDot),
          wallRunMinThumbY: roundMetric(wallRunMinThumbY),
          wallRunMaxGap: roundMetric(wallRunMaxGap),
          wallRunMaxPenetrationM: roundMetric(wallRunMaxPenetrationM),
          wallRunHandInFov,
          vaultPalmDownY: roundMetric(vaultPalmDownY),
          speedVaultLiveMaxErrM: roundMetric(speedVaultLiveMaxErrM),
          speedVaultMinHandClearanceM: roundMetric(speedVaultMinHandClearanceM),
          speedVaultHandInFov,
          speedVaultRightHandLowValid,
          speedVaultRightHandMaxSpineY: roundMetric(speedVaultRightHandMaxSpineY),
          upperArmsVisibleIn1P,
          handChiralityValid,
          handChiralityDotL: roundMetric(handChiralityDotL),
          handChiralityDotR: roundMetric(handChiralityDotR),
          embodiedChiralityValid,
          embodiedChiralityDotL: roundMetric(embodiedChiralityDotL),
          embodiedChiralityDotR: roundMetric(embodiedChiralityDotR),
          kongVaultDualPalmValid,
          kongVaultPreReachRightTicks,
          kongVaultMinPalmDownDot: roundMetric(kongVaultMinPalmDownDot),
          kongVaultMaxFingerCurlRad: roundMetric(kongVaultMaxFingerCurlRad),
          kongVaultMaxForePronAbsRad: roundMetric(kongVaultMaxForePronAbsRad),
          vineLiveArmKinematicsValid,
          vineLiveMaxArmAngVelRadS: roundMetric(vineLiveMaxArmAngVelRadS),
          vineLiveArmRomViolations,
          hoseHiddenIn1P,
          secondaryHiddenIn1P,
          headShadowProxyCastShadow: headShadowProxy?.castShadow === true,
          minEyeClearanceM: roundMetric(minEyeClearanceM),
          eyeClearancePitchCount,
          nearPlaneStraddlingTris,
          frustumPoseCount,
          liveSpeederFrustumPassed,
          liveSpeederFrustumMinZM: roundMetric(liveSpeederFrustumMinZM),
          liveSpeederFrustumStraddlingTris,
          chestContinuousRecessPassed,
          shaderMacrosValid,
          independentIndexPivots,
          liveTreadmillPassed,
          trackedLiveJointCount,
          liveWalkMaxSlideM: roundMetric(liveWalk.maxSlide),
          liveWalkMaxSkateMs: roundMetric(liveWalk.maxSkate),
          liveWalkMaxSoleGapM: roundMetric(liveWalk.maxGap),
          liveJogMaxSlideM: roundMetric(liveJog.maxSlide),
          liveJogMaxSkateMs: roundMetric(liveJog.maxSkate),
          liveJogMaxSoleGapM: roundMetric(liveJog.maxGap),
          liveSprintMaxSlideM: roundMetric(liveSprint.maxSlide),
          liveSprintMaxSkateMs: roundMetric(liveSprint.maxSkate),
          liveSprintMaxSoleGapM: roundMetric(liveSprint.maxGap),
          liveMaxKneeAngVelRadS: roundMetric(liveMaxKneeAngVelRadS),
          liveMaxJointAngVelRadS: roundMetric(liveMaxJointAngVelRadS),
          liveWorstJoint,
          liveRomViolations,
          multiGravityTreadmillPassed,
          pelagiaMaxSlideM: roundMetric(livePelagia.maxSlide),
          pelagiaSprintMaxKneeAngVelRadS: roundMetric(livePelagiaSprint.maxKneeAngVel),
          saharaMaxSlideM: roundMetric(liveSahara.maxSlide),
          slope20MaxSlideM: roundMetric(liveSlope20.maxSlide),
          slope20SprintMaxSkateMs: roundMetric(liveSlope20Sprint.maxSkate),
          slope20SprintMaxSoleGapM: roundMetric(liveSlope20Sprint.maxGap),
          slopeNeg20MaxSlideM: roundMetric(liveSlopeNeg20.maxSlide),
          slopeNeg20SprintMaxSoleGapM: roundMetric(liveSlopeNeg20Sprint.maxGap),
          slideCrouchParityPassed,
          slideEyeYM: roundMetric(slideEyeYM),
          slideBootLZ: roundMetric(slideBootLZ),
          slideEntry100msPassed,
          slideEntry100msEyeYM: roundMetric(slideEntry100msEyeYM),
          slideEntry100msBootLYNdc: roundMetric(slideEntry100msBootLYNdc),
          slideScarfMinYM: roundMetric(slideScarfMinYM),
          spineSplitPassed,
          lumbarYawRad: roundMetric(lumbarYawRad),
          thoracicYawRad: roundMetric(thoracicYawRad),
          toeRollPassed,
          maxToeOffPitchRad: roundMetric(maxToeOffPitchRad),
          scannerPulseMonotonicPassed,
          backpackViolations,
          scarfEdgeViolations,
          renderedScarfBackpackViolations,
          scarfRootGapM: roundMetric(scarfRootGapM),
          scarfChevronViolations,
          scarfRootVisibilityPassed,
          scarfRootMinWidthXM: roundMetric(scarfRootMinWidthXM),
          swimStrokePassed,
          swimStrokeRangeYM: roundMetric(swimStrokeRangeYM),
          swimStrokeMaxAbsXM: roundMetric(swimStrokeMaxAbsXM),
          swimStrokeOppCorr: roundMetric(swimStrokeOppCorr),
          swimStrokeRomViolations,
          liveTransitionsPassed,
          liveTransitionsMaxJointAngVelRadS: roundMetric(liveTransitionsMaxJointAngVelRadS),
          liveTransitionsMaxPelvisStepM: roundMetric(liveTransitionsMaxPelvisStepM),
          liveTransitionsMaxEyeStepM: roundMetric(liveTransitionsMaxEyeStepM),
          liveTransitionsWorstJoint,
          liveTransitionsRomViolations,
          idleYawTurnPassed,
          idleYawBootLLocalX: roundMetric(idleYawBootLLocalX),
          idleYawBootRLocalX: roundMetric(idleYawBootRLocalX),
          bootSightlinePassed,
          bootSightlineHits: {
            bootL: hitBootL,
            bootR: hitBootR,
            bootLBlockedByTorso,
            bootRBlockedByTorso,
          },
          slopeYawAlignedPassed,
          slopeYawMaxErrDeg: roundMetric(slopeYawMaxErrDeg),
        };
  } finally {
    model.dispose();
  }
}

// Node-safe CLI entry point (`npm run lab:locomotion` / `npx tsx src/pilot/locomotionLab.ts`)
const cliProc = (globalThis as { process?: { argv?: string[]; exitCode?: number; env?: Record<string, string | undefined> } }).process;
if (cliProc?.argv?.[1] && /[\\/]locomotionLab\.(?:ts|mts|js|mjs)$/.test(cliProc.argv[1])) {
  void (async () => {
    let realRigChecks: RealRigChecksSummary | undefined;
    let rigLoadError: unknown = null;
    try {
      realRigChecks = await runRealRigChecks();
    } catch (err) {
      rigLoadError = err;
    }

    const cliReport = runLocomotionLabReport(realRigChecks ? { realRigChecks } : {});
    let commitSha = cliProc.env?.LAMINAR_COMMIT?.trim() || '';
    if (!commitSha) {
      try {
        const { execFileSync } = await import('node:child_process');
        commitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
      } catch {
        commitSha = '';
      }
    }
    if (commitSha) {
      cliReport.commit = commitSha;
    }
    if (rigLoadError !== null) {
      cliReport.passed = false;
      cliReport.summary.totalChecks++;
      cliReport.summary.failedChecks++;
      cliReport.score =
        cliReport.summary.totalChecks > 0
          ? Math.round((cliReport.summary.passedChecks / cliReport.summary.totalChecks) * 10000) / 100
          : 0;
      cliReport.failures.push({
        scope: 'realRigChecks',
        check: 'runtimeExecution',
        measured: 0,
        limit: 1,
        unit: 'bool',
        message: `realRigChecks execution failed: ${rigLoadError instanceof Error ? rigLoadError.message : String(rigLoadError)}`,
      });
      console.error('LocomotionLab realRigChecks error:', rigLoadError);
    }
    console.log(serializeLocomotionLabReport(cliReport));
    if (!cliReport.passed) {
      cliProc.exitCode = 1;
    }
  })();
}
