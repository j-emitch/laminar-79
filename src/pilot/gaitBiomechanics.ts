import { SHARED_GAIT_DUTY, SHARED_GAIT_STRIDE_M, travellingDutyFactor } from '../sim/onFootLocomotion';
import type { Pilot3DPoseKind } from '../sim/vehicleMode';

/**
 * Pure-TS biomechanical gait parameterization coupled to real `surfaceGravity` (5.60..12.60 m/s²).
 *
 * Coordinate convention matches `src/pilot/pilot3dModel.ts`:
 * - Pilot faces `-Z`, `+Y` is up, `+X` is right.
 * - Right-hand rule rotations:
 *   - `rotX < 0` leans forward toward `-Z`; `rotX > 0` lifts toes up (dorsiflexion).
 *   - `rotY < 0` rotates left hip/shoulder forward toward `-Z`; `rotY > 0` rotates right side forward.
 *   - `rotZ < 0` drops right hip / tilts head toward `+X`.
 *
 * Strictly zero-GC in `evaluateGaitFrame` and when passing `out` to `getGaitRegimeParams`.
 * All continuous evaluator outputs are C1+ periodic over `walkPhase ∈ [0, 2π)`.
 */

export const GAIT_GRAVITY_MIN_MPS2 = 5.6;
export const GAIT_GRAVITY_REF_MPS2 = 9.81;
export const GAIT_GRAVITY_MAX_MPS2 = 12.6;

const TWO_PI = Math.PI * 2;
const MAX_ELBOW_FLEX_RAD = (142 * Math.PI) / 180;
const MAX_WRIST_PITCH_RAD = (30 * Math.PI) / 180;

export type GaitRegime =
  | 'idle'
  | 'walk'
  | 'jog'
  | 'sprint'
  | 'crouch'
  | 'slide'
  | 'wade'
  | 'swim'
  | 'low_g_bound'
  | 'wall_run_left'
  | 'wall_run_right'
  | 'wall_climb'
  | 'vault'
  | 'mantle'
  | 'skill_roll'
  | 'stumble'
  | 'vine_swing';

export const ALL_GAIT_REGIMES: readonly GaitRegime[] = [
  'idle',
  'walk',
  'jog',
  'sprint',
  'crouch',
  'slide',
  'wade',
  'swim',
  'low_g_bound',
  'wall_run_left',
  'wall_run_right',
  'wall_climb',
  'vault',
  'mantle',
  'skill_roll',
  'stumble',
  'vine_swing',
] as const;

/** Static biomechanics profile for a regime at `surfaceGravity` (m/s²). */
export interface GaitParams {
  regime: GaitRegime;
  surfaceGravity: number;
  gRatio: number;
  /** Full stride cycles per second (Hz). For `idle`, represents resting breath rate. */
  cadenceHz: number;
  /** Full two-step stride length (m). */
  strideLengthM: number;
  /** Nominal forward speed reference (`cadenceHz * strideLengthM`, 0 for stationary regimes). */
  speedRefMps: number;
  /** Single-leg stance fraction in `[0, 1]`. */
  dutyFactor: number;
  /** Total cycle fraction with both feet in stance (`max(0, 2 * (dutyFactor - 0.5))`). */
  doubleSupportRatio: number;
  /** Total cycle fraction with both feet airborne (`max(0, 2 * (0.5 - dutyFactor))`). */
  flightPhaseRatio: number;
  /** Vertical center-of-mass bob amplitude (m). */
  comBobM: number;
  /** Lateral center-of-mass sway amplitude (m). */
  comSwayM: number;
  /** Positive forward surge oscillation amplitude (m). */
  comSurgeM: number;
  /** Nominal torso forward lean angle (rad, positive = leaning forward toward `-Z`). */
  torsoForwardLeanRad: number;
  /** Static torso roll bank offset (rad, nonzero on wall runs). */
  torsoRollOffsetRad: number;
  /** Pelvis yaw half-amplitude (rad). */
  pelvisYawAmpRad: number;
  /** Pelvis roll (obliquity) half-amplitude (rad). */
  pelvisRollAmpRad: number;
  /** Phase offset of thoracic counter-yaw relative to pelvis yaw (rad; ~π - lag). */
  thoracicCounterPhaseRad: number;
  /** Thoracic counter-rotation amplitude multiplier relative to `pelvisYawAmpRad`. */
  thoracicCounterGain: number;
  /** Shoulder fore-aft swing half-amplitude (rad). */
  armSwingAmpRad: number;
  /** Shoulder abduction baseline (rad, positive = outward from torso). */
  armAbductionBaseRad: number;
  /** Mean elbow flexion (rad, clamped to anatomical `[0°, 142°]`). */
  elbowBaseFlexRad: number;
  /** Dynamic elbow flexion swing half-amplitude (rad). */
  elbowSwingAmpRad: number;
  /** Dynamic wrist pitch half-amplitude (rad, clamped to `±30°`). */
  wristSwingAmpRad: number;
  /** Proximal shoulder timing phase offset (rad, driver = 0). */
  shoulderPhaseOffsetRad: number;
  /** Elbow distal lag phase offset behind shoulder (rad, `> shoulderPhaseOffsetRad`). */
  elbowPhaseOffsetRad: number;
  /** Wrist distal lag phase offset behind elbow (rad, `> elbowPhaseOffsetRad`). */
  wristPhaseOffsetRad: number;
  /** Peak swing foot clearance height above the ground plane (m). */
  strideHeightM: number;
  /** Contact style: `0` = heel-strike (walking), `1` = forefoot strike (sprinting/bounding). */
  forefootStrikeBias: number;
  /** Dorsiflexion peak at heel-strike (rad, positive = toes up). */
  heelStrikePitchRad: number;
  /** Plantarflexion peak at toe-off (rad, negative = toes down). */
  toeOffPitchRad: number;
  /** Peak heel peel height above sole plane during toe-off (m). */
  toeOffMaxLiftM: number;
  /** Peak MTP forefoot/toe-roll bend angle during toe-off (rad, positive). */
  toeOffMaxBendRad: number;
  /** Right leg phase offset relative to left leg (rad; `π` = alternating biped). */
  rightLegPhaseOffsetRad: number;
  /** Subtle harmonic asymmetry gain (nonzero on `stumble` and wall runs). */
  asymmetryGain: number;
  /** True for continuous looping regimes; evaluator remains C1-periodic for all regimes. */
  isCyclic: boolean;
}

/** Per-foot evaluated kinematics & heel-strike→flat→toe-off roll weights. */
export interface FootGaitFrame {
  /** Normalized leg cycle phase in `[0, 1)`. */
  cycleU: number;
  /** C2-smooth continuous stance weight in `[0, 1]`. */
  stanceWeight: number;
  /** Discrete stance indicator based on `cycleU < dutyFactor`. */
  inStance: boolean;
  /** C2-smooth heel-strike contact weight in `[0, 1]`. */
  heelStrikeWeight: number;
  /** C2-smooth foot-flat / mid-stance weight in `[0, 1]`. */
  footFlatWeight: number;
  /** C2-smooth toe-off / push-off weight in `[0, 1]`. */
  toeOffWeight: number;
  /** Local fore-aft boot offset along travel axis (m, negative = forward toward `-Z`). */
  strideOffsetZ: number;
  /** Vertical boot clearance above ground plane (m, `>= 0`). */
  liftY: number;
  /** Vertical heel lift above sole plane during toe-off roll (m, `>= 0`). */
  heelLiftY: number;
  /** Ankle pitch in rad (`+` = toe up / dorsiflexion, `-` = toe down / plantarflexion). */
  footPitchRad: number;
  /** MTP forefoot toe-roll bend angle in rad (`>= 0`). */
  toeRollRad: number;
}

/** Per-arm evaluated distal-lag swing state. */
export interface ArmGaitFrame {
  /** Fore-aft shoulder swing angle in rad (`+` = arm swung forward toward `-Z`). */
  shoulderSwingRad: number;
  /** Lateral shoulder abduction in rad (`+` = out from torso). */
  shoulderAbductionRad: number;
  /** Anatomical elbow flexion in rad (`[0, 142°]`). */
  elbowFlexRad: number;
  /** Wrist pitch lag in rad (bounded within `±30°`). */
  wristPitchRad: number;
}

/** Zero-GC evaluated pose snapshot for one instant in `walkPhase ∈ [0, 2π)`. */
export interface GaitFrame {
  walkPhase: number;
  comBobY: number;
  comSwayX: number;
  comSurgeZ: number;
  pelvisPitchRad: number;
  pelvisYawRad: number;
  pelvisRollRad: number;
  /** Spine pitch in pilot Euler space (`rotX < 0` leans forward toward `-Z`). */
  thoraxPitchRad: number;
  thoraxYawRad: number;
  thoraxRollRad: number;
  leftFoot: FootGaitFrame;
  rightFoot: FootGaitFrame;
  leftArm: ArmGaitFrame;
  rightArm: ArmGaitFrame;
}

interface BaseRegimeSpec {
  cadenceHz: number;
  strideLengthM: number;
  dutyFactor: number;
  comBobM: number;
  comSwayM: number;
  comSurgeM: number;
  torsoForwardLeanRad: number;
  torsoRollOffsetRad: number;
  pelvisYawAmpRad: number;
  pelvisRollAmpRad: number;
  thoracicCounterPhaseRad: number;
  thoracicCounterGain: number;
  armSwingAmpRad: number;
  armAbductionBaseRad: number;
  elbowBaseFlexRad: number;
  elbowSwingAmpRad: number;
  wristSwingAmpRad: number;
  shoulderPhaseOffsetRad: number;
  elbowPhaseOffsetRad: number;
  wristPhaseOffsetRad: number;
  strideHeightM: number;
  forefootStrikeBias: number;
  heelStrikePitchRad: number;
  toeOffPitchRad: number;
  toeOffMaxLiftM: number;
  toeOffMaxBendRad: number;
  rightLegPhaseOffsetRad: number;
  asymmetryGain: number;
  scaleWithGravity: boolean;
  isCyclic: boolean;
}

const REGIME_SPECS: Record<GaitRegime, BaseRegimeSpec> = {
  idle: {
    cadenceHz: 0.28,
    strideLengthM: 0,
    dutyFactor: SHARED_GAIT_DUTY.idle,
    comBobM: 0.004,
    comSwayM: 0.006,
    comSurgeM: 0.002,
    torsoForwardLeanRad: 0.02,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.008,
    pelvisRollAmpRad: 0.006,
    thoracicCounterPhaseRad: Math.PI - 0.12,
    thoracicCounterGain: 0.75,
    armSwingAmpRad: 0.02,
    armAbductionBaseRad: 0.09,
    elbowBaseFlexRad: 0.18,
    elbowSwingAmpRad: 0.025,
    wristSwingAmpRad: 0.02,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.2,
    wristPhaseOffsetRad: 0.4,
    strideHeightM: 0,
    forefootStrikeBias: 0,
    heelStrikePitchRad: 0,
    toeOffPitchRad: 0,
    toeOffMaxLiftM: 0,
    toeOffMaxBendRad: 0,
    rightLegPhaseOffsetRad: 0,
    asymmetryGain: 0,
    scaleWithGravity: false,
    isCyclic: true,
  },
  walk: {
    cadenceHz: 0.96,
    strideLengthM: SHARED_GAIT_STRIDE_M.walk,
    dutyFactor: SHARED_GAIT_DUTY.walk,
    comBobM: 0.026,
    comSwayM: 0.022,
    comSurgeM: 0.012,
    torsoForwardLeanRad: 0.075,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.11,
    pelvisRollAmpRad: 0.075,
    thoracicCounterPhaseRad: Math.PI - 0.16,
    thoracicCounterGain: 1.15,
    armSwingAmpRad: 0.42,
    armAbductionBaseRad: 0.1,
    elbowBaseFlexRad: 0.48,
    elbowSwingAmpRad: 0.2,
    wristSwingAmpRad: 0.16,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.36,
    wristPhaseOffsetRad: 0.68,
    strideHeightM: 0.095,
    forefootStrikeBias: 0.08,
    heelStrikePitchRad: 0.28,
    toeOffPitchRad: -0.46,
    toeOffMaxLiftM: 0.095,
    toeOffMaxBendRad: 0.62,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  jog: {
    cadenceHz: 1.38,
    strideLengthM: SHARED_GAIT_STRIDE_M.jog,
    dutyFactor: SHARED_GAIT_DUTY.jog,
    comBobM: 0.048,
    comSwayM: 0.018,
    comSurgeM: 0.022,
    torsoForwardLeanRad: 0.165,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.145,
    pelvisRollAmpRad: 0.095,
    thoracicCounterPhaseRad: Math.PI - 0.14,
    thoracicCounterGain: 1.25,
    armSwingAmpRad: 0.68,
    armAbductionBaseRad: 0.12,
    elbowBaseFlexRad: 1.28,
    elbowSwingAmpRad: 0.28,
    wristSwingAmpRad: 0.2,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.32,
    wristPhaseOffsetRad: 0.62,
    strideHeightM: 0.22,
    forefootStrikeBias: 0.45,
    heelStrikePitchRad: 0.14,
    toeOffPitchRad: -0.58,
    toeOffMaxLiftM: 0.115,
    toeOffMaxBendRad: 0.72,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  sprint: {
    cadenceHz: 2.3,
    strideLengthM: SHARED_GAIT_STRIDE_M.sprint,
    dutyFactor: SHARED_GAIT_DUTY.sprint,
    comBobM: 0.062,
    comSwayM: 0.014,
    comSurgeM: 0.036,
    torsoForwardLeanRad: 0.31,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.19,
    pelvisRollAmpRad: 0.11,
    thoracicCounterPhaseRad: Math.PI - 0.1,
    thoracicCounterGain: 1.32,
    armSwingAmpRad: 1.02,
    armAbductionBaseRad: 0.14,
    elbowBaseFlexRad: 1.56,
    elbowSwingAmpRad: 0.34,
    wristSwingAmpRad: 0.22,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.26,
    wristPhaseOffsetRad: 0.54,
    strideHeightM: 0.36,
    forefootStrikeBias: 0.9,
    heelStrikePitchRad: 0.05,
    toeOffPitchRad: -0.68,
    toeOffMaxLiftM: 0.125,
    toeOffMaxBendRad: 0.84,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  crouch: {
    cadenceHz: 0.74,
    strideLengthM: SHARED_GAIT_STRIDE_M.crouch,
    dutyFactor: SHARED_GAIT_DUTY.crouch,
    comBobM: 0.014,
    comSwayM: 0.026,
    comSurgeM: 0.008,
    torsoForwardLeanRad: 0.38,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.085,
    pelvisRollAmpRad: 0.055,
    thoracicCounterPhaseRad: Math.PI - 0.18,
    thoracicCounterGain: 1.05,
    armSwingAmpRad: 0.26,
    armAbductionBaseRad: 0.16,
    elbowBaseFlexRad: 0.95,
    elbowSwingAmpRad: 0.16,
    wristSwingAmpRad: 0.14,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.34,
    wristPhaseOffsetRad: 0.64,
    strideHeightM: 0.075,
    forefootStrikeBias: 0.65,
    heelStrikePitchRad: 0.08,
    toeOffPitchRad: -0.34,
    toeOffMaxLiftM: 0.075,
    toeOffMaxBendRad: 0.5,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  slide: {
    cadenceHz: 0.52,
    strideLengthM: SHARED_GAIT_STRIDE_M.slide,
    dutyFactor: SHARED_GAIT_DUTY.slide,
    comBobM: 0.008,
    comSwayM: 0.012,
    comSurgeM: 0.01,
    torsoForwardLeanRad: -0.44,
    torsoRollOffsetRad: 0.08,
    pelvisYawAmpRad: 0.05,
    pelvisRollAmpRad: 0.04,
    thoracicCounterPhaseRad: Math.PI - 0.14,
    thoracicCounterGain: 0.9,
    armSwingAmpRad: 0.22,
    armAbductionBaseRad: 0.42,
    elbowBaseFlexRad: 0.72,
    elbowSwingAmpRad: 0.14,
    wristSwingAmpRad: 0.16,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.3,
    wristPhaseOffsetRad: 0.58,
    strideHeightM: 0.03,
    forefootStrikeBias: 0.15,
    heelStrikePitchRad: 0.34,
    toeOffPitchRad: -0.14,
    toeOffMaxLiftM: 0.02,
    toeOffMaxBendRad: 0.16,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0.25,
    scaleWithGravity: true,
    isCyclic: true,
  },
  wade: {
    cadenceHz: 0.64,
    strideLengthM: SHARED_GAIT_STRIDE_M.wade,
    dutyFactor: SHARED_GAIT_DUTY.wade,
    comBobM: 0.022,
    comSwayM: 0.036,
    comSurgeM: 0.016,
    torsoForwardLeanRad: 0.18,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.135,
    pelvisRollAmpRad: 0.09,
    thoracicCounterPhaseRad: Math.PI - 0.22,
    thoracicCounterGain: 1.1,
    armSwingAmpRad: 0.46,
    armAbductionBaseRad: 0.34,
    elbowBaseFlexRad: 0.88,
    elbowSwingAmpRad: 0.24,
    wristSwingAmpRad: 0.22,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.42,
    wristPhaseOffsetRad: 0.78,
    strideHeightM: 0.24,
    forefootStrikeBias: 0.3,
    heelStrikePitchRad: 0.18,
    toeOffPitchRad: -0.4,
    toeOffMaxLiftM: 0.085,
    toeOffMaxBendRad: 0.48,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  swim: {
    cadenceHz: 1.08,
    strideLengthM: 1.68,
    dutyFactor: 0.0,
    comBobM: 0.034,
    comSwayM: 0.028,
    comSurgeM: 0.042,
    torsoForwardLeanRad: 1.24,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.22,
    pelvisRollAmpRad: 0.24,
    thoracicCounterPhaseRad: Math.PI - 0.26,
    thoracicCounterGain: 1.25,
    armSwingAmpRad: 1.18,
    armAbductionBaseRad: 0.28,
    elbowBaseFlexRad: 0.92,
    elbowSwingAmpRad: 0.42,
    wristSwingAmpRad: 0.32,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.48,
    wristPhaseOffsetRad: 0.88,
    strideHeightM: 0.28,
    forefootStrikeBias: 1.0,
    heelStrikePitchRad: -0.35,
    toeOffPitchRad: -0.78,
    toeOffMaxLiftM: 0,
    toeOffMaxBendRad: 0.22,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  low_g_bound: {
    cadenceHz: 0.82,
    strideLengthM: 3.45,
    dutyFactor: 0.22,
    comBobM: 0.14,
    comSwayM: 0.022,
    comSurgeM: 0.05,
    torsoForwardLeanRad: 0.22,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.16,
    pelvisRollAmpRad: 0.085,
    thoracicCounterPhaseRad: Math.PI - 0.2,
    thoracicCounterGain: 1.2,
    armSwingAmpRad: 0.86,
    armAbductionBaseRad: 0.24,
    elbowBaseFlexRad: 0.98,
    elbowSwingAmpRad: 0.32,
    wristSwingAmpRad: 0.26,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.44,
    wristPhaseOffsetRad: 0.82,
    strideHeightM: 0.38,
    forefootStrikeBias: 0.85,
    heelStrikePitchRad: 0.08,
    toeOffPitchRad: -0.72,
    toeOffMaxLiftM: 0.125,
    toeOffMaxBendRad: 0.78,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  wall_run_left: {
    cadenceHz: 2.2,
    strideLengthM: 1.952,
    dutyFactor: 0.26,
    comBobM: 0.042,
    comSwayM: 0.018,
    comSurgeM: 0.028,
    torsoForwardLeanRad: 0.28,
    torsoRollOffsetRad: -0.34,
    pelvisYawAmpRad: 0.16,
    pelvisRollAmpRad: 0.095,
    thoracicCounterPhaseRad: Math.PI - 0.12,
    thoracicCounterGain: 1.26,
    armSwingAmpRad: 0.82,
    armAbductionBaseRad: 0.28,
    elbowBaseFlexRad: 1.38,
    elbowSwingAmpRad: 0.28,
    wristSwingAmpRad: 0.2,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.28,
    wristPhaseOffsetRad: 0.56,
    strideHeightM: 0.26,
    forefootStrikeBias: 0.88,
    heelStrikePitchRad: 0.06,
    toeOffPitchRad: -0.62,
    toeOffMaxLiftM: 0.115,
    toeOffMaxBendRad: 0.74,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: -0.18,
    scaleWithGravity: true,
    isCyclic: true,
  },
  wall_run_right: {
    cadenceHz: 2.2,
    strideLengthM: 1.952,
    dutyFactor: 0.26,
    comBobM: 0.042,
    comSwayM: 0.018,
    comSurgeM: 0.028,
    torsoForwardLeanRad: 0.28,
    torsoRollOffsetRad: 0.34,
    pelvisYawAmpRad: 0.16,
    pelvisRollAmpRad: 0.095,
    thoracicCounterPhaseRad: Math.PI - 0.12,
    thoracicCounterGain: 1.26,
    armSwingAmpRad: 0.82,
    armAbductionBaseRad: 0.28,
    elbowBaseFlexRad: 1.38,
    elbowSwingAmpRad: 0.28,
    wristSwingAmpRad: 0.2,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.28,
    wristPhaseOffsetRad: 0.56,
    strideHeightM: 0.26,
    forefootStrikeBias: 0.88,
    heelStrikePitchRad: 0.06,
    toeOffPitchRad: -0.62,
    toeOffMaxLiftM: 0.115,
    toeOffMaxBendRad: 0.74,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0.18,
    scaleWithGravity: true,
    isCyclic: true,
  },
  wall_climb: {
    cadenceHz: 1.05,
    strideLengthM: 0.96,
    dutyFactor: 0.58,
    comBobM: 0.048,
    comSwayM: 0.032,
    comSurgeM: 0.02,
    torsoForwardLeanRad: 0.34,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.12,
    pelvisRollAmpRad: 0.1,
    thoracicCounterPhaseRad: Math.PI - 0.14,
    thoracicCounterGain: 1.18,
    armSwingAmpRad: 0.76,
    armAbductionBaseRad: 0.18,
    elbowBaseFlexRad: 1.18,
    elbowSwingAmpRad: 0.36,
    wristSwingAmpRad: 0.18,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.3,
    wristPhaseOffsetRad: 0.58,
    strideHeightM: 0.28,
    forefootStrikeBias: 0.95,
    heelStrikePitchRad: 0.04,
    toeOffPitchRad: -0.58,
    toeOffMaxLiftM: 0.1,
    toeOffMaxBendRad: 0.68,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: true,
  },
  vault: {
    cadenceHz: 1.48,
    strideLengthM: 2.35,
    dutyFactor: 0.4,
    comBobM: 0.11,
    comSwayM: 0.014,
    comSurgeM: 0.038,
    torsoForwardLeanRad: 0.58,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.11,
    pelvisRollAmpRad: 0.06,
    thoracicCounterPhaseRad: Math.PI - 0.08,
    thoracicCounterGain: 1.15,
    armSwingAmpRad: 0.64,
    armAbductionBaseRad: 0.22,
    elbowBaseFlexRad: 0.94,
    elbowSwingAmpRad: 0.26,
    wristSwingAmpRad: 0.22,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.24,
    wristPhaseOffsetRad: 0.48,
    strideHeightM: 0.44,
    forefootStrikeBias: 0.92,
    heelStrikePitchRad: 0.04,
    toeOffPitchRad: -0.64,
    toeOffMaxLiftM: 0.11,
    toeOffMaxBendRad: 0.72,
    rightLegPhaseOffsetRad: 0.28,
    asymmetryGain: 0.12,
    scaleWithGravity: true,
    isCyclic: false,
  },
  mantle: {
    cadenceHz: 0.92,
    strideLengthM: 0.88,
    dutyFactor: 0.64,
    comBobM: 0.068,
    comSwayM: 0.024,
    comSurgeM: 0.024,
    torsoForwardLeanRad: 0.46,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.085,
    pelvisRollAmpRad: 0.065,
    thoracicCounterPhaseRad: Math.PI - 0.16,
    thoracicCounterGain: 1.05,
    armSwingAmpRad: 0.54,
    armAbductionBaseRad: 0.22,
    elbowBaseFlexRad: 1.32,
    elbowSwingAmpRad: 0.34,
    wristSwingAmpRad: 0.16,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.32,
    wristPhaseOffsetRad: 0.6,
    strideHeightM: 0.34,
    forefootStrikeBias: 0.88,
    heelStrikePitchRad: 0.06,
    toeOffPitchRad: -0.44,
    toeOffMaxLiftM: 0.09,
    toeOffMaxBendRad: 0.58,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    scaleWithGravity: true,
    isCyclic: false,
  },
  skill_roll: {
    cadenceHz: 1.76,
    strideLengthM: 1.72,
    dutyFactor: 0.37,
    comBobM: 0.072,
    comSwayM: 0.018,
    comSurgeM: 0.04,
    torsoForwardLeanRad: 0.78,
    torsoRollOffsetRad: 0.26,
    pelvisYawAmpRad: 0.15,
    pelvisRollAmpRad: 0.12,
    thoracicCounterPhaseRad: Math.PI - 0.08,
    thoracicCounterGain: 1.12,
    armSwingAmpRad: 0.48,
    armAbductionBaseRad: 0.18,
    elbowBaseFlexRad: 1.72,
    elbowSwingAmpRad: 0.24,
    wristSwingAmpRad: 0.18,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.22,
    wristPhaseOffsetRad: 0.44,
    strideHeightM: 0.28,
    forefootStrikeBias: 0.8,
    heelStrikePitchRad: 0.08,
    toeOffPitchRad: -0.52,
    toeOffMaxLiftM: 0.095,
    toeOffMaxBendRad: 0.66,
    rightLegPhaseOffsetRad: 0.36,
    asymmetryGain: 0.22,
    scaleWithGravity: true,
    isCyclic: false,
  },
  stumble: {
    cadenceHz: 1.34,
    strideLengthM: 1.24,
    dutyFactor: 0.54,
    comBobM: 0.056,
    comSwayM: 0.058,
    comSurgeM: 0.036,
    torsoForwardLeanRad: 0.36,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.18,
    pelvisRollAmpRad: 0.135,
    thoracicCounterPhaseRad: Math.PI - 0.28,
    thoracicCounterGain: 1.38,
    armSwingAmpRad: 0.84,
    armAbductionBaseRad: 0.38,
    elbowBaseFlexRad: 1.12,
    elbowSwingAmpRad: 0.38,
    wristSwingAmpRad: 0.34,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.46,
    wristPhaseOffsetRad: 0.86,
    strideHeightM: 0.18,
    forefootStrikeBias: 0.52,
    heelStrikePitchRad: 0.22,
    toeOffPitchRad: -0.42,
    toeOffMaxLiftM: 0.085,
    toeOffMaxBendRad: 0.55,
    rightLegPhaseOffsetRad: Math.PI - 0.32,
    asymmetryGain: 0.34,
    scaleWithGravity: true,
    isCyclic: false,
  },
  vine_swing: {
    cadenceHz: 0.56,
    strideLengthM: 0,
    dutyFactor: 0.0,
    comBobM: 0.09,
    comSwayM: 0.018,
    comSurgeM: 0.085,
    torsoForwardLeanRad: -0.18,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0.065,
    pelvisRollAmpRad: 0.045,
    thoracicCounterPhaseRad: Math.PI - 0.2,
    thoracicCounterGain: 0.9,
    armSwingAmpRad: 0.34,
    armAbductionBaseRad: 0.16,
    elbowBaseFlexRad: 0.44,
    elbowSwingAmpRad: 0.18,
    wristSwingAmpRad: 0.14,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.38,
    wristPhaseOffsetRad: 0.72,
    strideHeightM: 0.18,
    forefootStrikeBias: 0.9,
    heelStrikePitchRad: -0.22,
    toeOffPitchRad: -0.54,
    toeOffMaxLiftM: 0,
    toeOffMaxBendRad: 0.25,
    rightLegPhaseOffsetRad: 0.14,
    asymmetryGain: 0.08,
    scaleWithGravity: true,
    isCyclic: true,
  },
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapPhase(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  let r = phase % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r;
}

function wrap01(u: number): number {
  let r = u % 1;
  if (r < 0) r += 1;
  return r;
}

function wrapSignedHalf(d: number): number {
  let r = (d + 0.5) % 1;
  if (r < 0) r += 1;
  return r - 0.5;
}

/** C2 quintic smootherstep on `[0, 1]`. */
function smootherstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** C2-smooth circular bell centered at `center` with support radius `halfWidth <= 0.5`. */
function periodicBell(u: number, center: number, halfWidth: number): number {
  if (halfWidth <= 1e-6) return 0;
  const d = Math.abs(wrapSignedHalf(u - center));
  if (d >= halfWidth) return 0;
  const c = 0.5 * (1 + Math.cos((Math.PI * d) / halfWidth));
  return c * c;
}

/** C2-smooth periodic stance indicator over `[0, dutyFactor]` on the circle `S¹`. */
function periodicStanceWeight(u: number, dutyFactor: number): number {
  if (dutyFactor >= 1) return 1;
  if (dutyFactor <= 0) return 0;
  const half = 0.5 * dutyFactor;
  const feather = Math.min(0.06, 0.22 * dutyFactor, 0.22 * (1 - dutyFactor));
  const d = Math.abs(wrapSignedHalf(u - half));
  const edgeDist = d - half;
  if (edgeDist <= -feather) return 1;
  if (edgeDist >= feather) return 0;
  return 1 - smootherstep01((edgeDist + feather) / (2 * feather));
}

function sanitizeGravity(surfaceGravity: number | undefined): number {
  if (surfaceGravity === undefined || !Number.isFinite(surfaceGravity) || surfaceGravity <= 0) {
    return GAIT_GRAVITY_REF_MPS2;
  }
  return clamp(surfaceGravity, GAIT_GRAVITY_MIN_MPS2, GAIT_GRAVITY_MAX_MPS2);
}

/** Allocate an empty `GaitParams` object for zero-GC reuse. */
export function createEmptyGaitParams(): GaitParams {
  return {
    regime: 'idle',
    surfaceGravity: GAIT_GRAVITY_REF_MPS2,
    gRatio: 1,
    cadenceHz: 0.28,
    strideLengthM: 0,
    speedRefMps: 0,
    dutyFactor: 1,
    doubleSupportRatio: 1,
    flightPhaseRatio: 0,
    comBobM: 0,
    comSwayM: 0,
    comSurgeM: 0,
    torsoForwardLeanRad: 0,
    torsoRollOffsetRad: 0,
    pelvisYawAmpRad: 0,
    pelvisRollAmpRad: 0,
    thoracicCounterPhaseRad: Math.PI,
    thoracicCounterGain: 1,
    armSwingAmpRad: 0,
    armAbductionBaseRad: 0.1,
    elbowBaseFlexRad: 0.2,
    elbowSwingAmpRad: 0,
    wristSwingAmpRad: 0,
    shoulderPhaseOffsetRad: 0,
    elbowPhaseOffsetRad: 0.2,
    wristPhaseOffsetRad: 0.4,
    strideHeightM: 0,
    forefootStrikeBias: 0,
    heelStrikePitchRad: 0,
    toeOffPitchRad: 0,
    toeOffMaxLiftM: 0,
    toeOffMaxBendRad: 0,
    rightLegPhaseOffsetRad: Math.PI,
    asymmetryGain: 0,
    isCyclic: true,
  };
}

function createEmptyFootFrame(): FootGaitFrame {
  return {
    cycleU: 0,
    stanceWeight: 1,
    inStance: true,
    heelStrikeWeight: 0,
    footFlatWeight: 1,
    toeOffWeight: 0,
    strideOffsetZ: 0,
    liftY: 0,
    heelLiftY: 0,
    footPitchRad: 0,
    toeRollRad: 0,
  };
}

function createEmptyArmFrame(): ArmGaitFrame {
  return {
    shoulderSwingRad: 0,
    shoulderAbductionRad: 0.1,
    elbowFlexRad: 0.2,
    wristPitchRad: 0,
  };
}

/** Allocate an empty `GaitFrame` object for zero-GC evaluation. */
export function createEmptyGaitFrame(): GaitFrame {
  return {
    walkPhase: 0,
    comBobY: 0,
    comSwayX: 0,
    comSurgeZ: 0,
    pelvisPitchRad: 0,
    pelvisYawRad: 0,
    pelvisRollRad: 0,
    thoraxPitchRad: 0,
    thoraxYawRad: 0,
    thoraxRollRad: 0,
    leftFoot: createEmptyFootFrame(),
    rightFoot: createEmptyFootFrame(),
    leftArm: createEmptyArmFrame(),
    rightArm: createEmptyArmFrame(),
  };
}

/**
 * Compute gravity-coupled biomechanical gait parameters for a movement regime.
 * Pass `out` to avoid any heap allocation.
 */
export function getGaitRegimeParams(
  regime: GaitRegime,
  surfaceGravity: number = GAIT_GRAVITY_REF_MPS2,
  out?: GaitParams,
  groundSpeedMps = 0
): GaitParams {
  const dst = out ?? createEmptyGaitParams();
  const spec = REGIME_SPECS[regime];
  const g = sanitizeGravity(surfaceGravity);
  const gRatio = g / GAIT_GRAVITY_REF_MPS2;
  const invRatio = GAIT_GRAVITY_REF_MPS2 / g;

  const cadenceScale = spec.scaleWithGravity ? clamp(Math.sqrt(gRatio), 0.72, 1.2) : 1;
  const strideScale = spec.scaleWithGravity ? clamp(Math.pow(invRatio, 0.35), 0.85, 1.32) : 1;
  const bobScale = spec.scaleWithGravity ? clamp(Math.pow(invRatio, 0.22), 0.85, 1.2) : 1;

  // Higher gravity demands slightly longer stance fraction for terrestrial contact gaits.
  let dutyFactor = spec.dutyFactor;
  if (groundSpeedMps > .35 && (regime === 'walk' || regime === 'jog' || regime === 'sprint')) {
    // Match the live simulation's stance interval, including the toe-off.
    dutyFactor = travellingDutyFactor(groundSpeedMps);
  } else if (spec.scaleWithGravity && spec.dutyFactor > 0 && spec.dutyFactor < 1) {
    dutyFactor = clamp(spec.dutyFactor + clamp((gRatio - 1) * 0.06, -0.05, 0.05), 0.08, 0.92);
  }

  const doubleSupportRatio = dutyFactor > 0.5 ? Math.min(1, 2 * (dutyFactor - 0.5)) : 0;
  const flightPhaseRatio = dutyFactor < 0.5 ? Math.min(1, 2 * (0.5 - dutyFactor)) : 0;
  const leanGravityAdjust =
    spec.scaleWithGravity && spec.torsoForwardLeanRad > 0
      ? clamp((gRatio - 1) * 0.06, -0.04, 0.04)
      : 0;

  const cadenceHz = spec.cadenceHz * cadenceScale;
  const strideLengthM = spec.strideLengthM * strideScale;

  dst.regime = regime;
  dst.surfaceGravity = g;
  dst.gRatio = gRatio;
  dst.cadenceHz = cadenceHz;
  dst.strideLengthM = strideLengthM;
  dst.speedRefMps = strideLengthM > 0 ? cadenceHz * strideLengthM : 0;
  dst.dutyFactor = dutyFactor;
  dst.doubleSupportRatio = doubleSupportRatio;
  dst.flightPhaseRatio = flightPhaseRatio;
  dst.comBobM = spec.comBobM * bobScale;
  dst.comSwayM = spec.comSwayM;
  dst.comSurgeM = spec.comSurgeM;
  dst.torsoForwardLeanRad = spec.torsoForwardLeanRad + leanGravityAdjust;
  dst.torsoRollOffsetRad = spec.torsoRollOffsetRad;
  dst.pelvisYawAmpRad = spec.pelvisYawAmpRad;
  dst.pelvisRollAmpRad = spec.pelvisRollAmpRad;
  dst.thoracicCounterPhaseRad = spec.thoracicCounterPhaseRad;
  dst.thoracicCounterGain = spec.thoracicCounterGain;
  dst.armSwingAmpRad = spec.armSwingAmpRad;
  dst.armAbductionBaseRad = spec.armAbductionBaseRad;
  dst.elbowBaseFlexRad = clamp(spec.elbowBaseFlexRad, 0, MAX_ELBOW_FLEX_RAD);
  dst.elbowSwingAmpRad = spec.elbowSwingAmpRad;
  dst.wristSwingAmpRad = clamp(spec.wristSwingAmpRad, 0, MAX_WRIST_PITCH_RAD);
  dst.shoulderPhaseOffsetRad = spec.shoulderPhaseOffsetRad;
  dst.elbowPhaseOffsetRad = spec.elbowPhaseOffsetRad;
  dst.wristPhaseOffsetRad = spec.wristPhaseOffsetRad;
  dst.strideHeightM = spec.strideHeightM * (spec.scaleWithGravity ? clamp(Math.pow(invRatio, 0.12), 0.92, 1.12) : 1);
  dst.forefootStrikeBias = spec.forefootStrikeBias;
  dst.heelStrikePitchRad = spec.heelStrikePitchRad;
  dst.toeOffPitchRad = spec.toeOffPitchRad;
  dst.toeOffMaxLiftM = spec.toeOffMaxLiftM;
  dst.toeOffMaxBendRad = spec.toeOffMaxBendRad;
  dst.rightLegPhaseOffsetRad = spec.rightLegPhaseOffsetRad;
  dst.asymmetryGain = spec.asymmetryGain;
  dst.isCyclic = spec.isCyclic;
  return dst;
}

/** Map a `Pilot3DPoseKind` from the simulation layer to its closest biomechanical `GaitRegime`. */
export function mapPoseToGaitRegime(
  pose: Pilot3DPoseKind,
  surfaceGravity: number = GAIT_GRAVITY_REF_MPS2,
  airborne = false
): GaitRegime {
  const g = sanitizeGravity(surfaceGravity);
  switch (pose) {
    case 'walking':
      return 'walk';
    case 'jogging':
      return airborne && g <= 6.8 ? 'low_g_bound' : 'jog';
    case 'sprinting':
      return airborne && g <= 6.8 ? 'low_g_bound' : 'sprint';
    case 'crouching':
      return 'crouch';
    case 'sliding':
      return 'slide';
    case 'wading':
      return 'wade';
    case 'swimming':
      return 'swim';
    case 'wall_run_left':
      return 'wall_run_left';
    case 'wall_run_right':
      return 'wall_run_right';
    case 'wall_climb':
      return 'wall_climb';
    case 'vaulting':
      return 'vault';
    case 'mantling':
      return 'mantle';
    case 'skill_roll':
      return 'skill_roll';
    case 'stumble':
      return 'stumble';
    case 'vine_swing':
      return 'vine_swing';
    case 'airborne_fall':
      return g <= 6.8 ? 'low_g_bound' : 'jog';
    default:
      return 'idle';
  }
}

function evaluateFootFrame(
  out: FootGaitFrame,
  params: GaitParams,
  legPhase: number
): void {
  const u = wrap01(legPhase / TWO_PI);
  const duty = clamp(params.dutyFactor, 0, 1);
  const halfStride = 0.5 * Math.max(0, params.strideLengthM);

  out.cycleU = u;

  if (duty >= 1) {
    out.stanceWeight = 1;
    out.inStance = true;
    out.heelStrikeWeight = 0;
    out.footFlatWeight = 1;
    out.toeOffWeight = 0;
    out.strideOffsetZ = 0;
    out.liftY = 0;
    out.heelLiftY = 0;
    out.footPitchRad = 0;
    out.toeRollRad = 0;
    return;
  }

  if (duty <= 0) {
    const kick = Math.sin(legPhase);
    const kickLift = 0.5 * (1 - Math.cos(legPhase));
    out.stanceWeight = 0;
    out.inStance = false;
    out.heelStrikeWeight = 0;
    out.footFlatWeight = 0;
    out.toeOffWeight = 0;
    out.strideOffsetZ = -halfStride * kick * 0.45;
    out.liftY = params.strideHeightM * kickLift;
    out.heelLiftY = 0;
    out.footPitchRad =
      params.toeOffPitchRad * 0.65 + (params.heelStrikePitchRad - params.toeOffPitchRad) * 0.25 * (kick + 1);
    out.toeRollRad = params.toeOffMaxBendRad * (0.35 + 0.35 * kickLift);
    return;
  }

  const stanceWeight = periodicStanceWeight(u, duty);
  const stanceCenter = 0.5 * duty;
  const stanceHalf = 0.5 * duty;
  const dStance = wrapSignedHalf(u - stanceCenter);
  const sRaw = (dStance + stanceHalf) / duty;

  const swingSpan = 1 - duty;
  const swingCenter = duty + 0.5 * swingSpan;
  const swingHalf = 0.5 * swingSpan;
  const dSwing = wrapSignedHalf(u - swingCenter);
  const swNorm = clamp(dSwing / swingHalf, -1, 1);

  // Continuous stance sweep blended C2-smoothly with cosine swing return.
  const zStance = -halfStride + 2 * halfStride * sRaw;
  const zSwing = halfStride * Math.cos(Math.PI * 0.5 * (swNorm + 1));
  const strideOffsetZ = stanceWeight * zStance + (1 - stanceWeight) * zSwing;

  const swingArch = 0.5 * (1 + Math.cos(Math.PI * swNorm));
  const liftY = (1 - stanceWeight) * params.strideHeightM * swingArch;

  // Forefoot/toe-roll heel-strike → flat → toe-off weights (C2-smooth on S¹).
  // Floors prevent ultra-narrow push-off bells from snapping ankles on short-duty running gaits.
  const heelHalfW = Math.min(0.22, Math.max(0.14, duty * 0.28));
  const toeHalfW = Math.min(0.24, Math.max(0.18, duty * 0.3));
  const heelCenter = Math.min(0.14, duty * 0.14);
  const toeCenter = Math.max(duty - toeHalfW * 0.55, duty * 0.84);

  const heelBell = periodicBell(u, heelCenter, heelHalfW) * (1 - 0.55 * params.forefootStrikeBias);
  const toeBell = periodicBell(u, toeCenter, toeHalfW);
  const footFlatWeight = stanceWeight * (1 - heelBell) * (1 - toeBell);

  const swingClearPitch = 0.12 * (1 - params.forefootStrikeBias) * swingArch * (1 - stanceWeight);
  const footPitchRad =
    params.heelStrikePitchRad * (1 - params.forefootStrikeBias) * heelBell +
    params.toeOffPitchRad * toeBell +
    swingClearPitch;

  out.stanceWeight = stanceWeight;
  out.inStance = u < duty;
  out.heelStrikeWeight = heelBell;
  out.footFlatWeight = footFlatWeight;
  out.toeOffWeight = toeBell;
  out.strideOffsetZ = strideOffsetZ;
  out.liftY = liftY;
  out.heelLiftY = params.toeOffMaxLiftM * toeBell;
  out.footPitchRad = footPitchRad;
  out.toeRollRad = params.toeOffMaxBendRad * toeBell;
}

function evaluateArmFrame(
  out: ArmGaitFrame,
  params: GaitParams,
  armPhase: number,
  sideSign: -1 | 1
): void {
  const shPhase = armPhase - params.shoulderPhaseOffsetRad;
  const elPhase = armPhase - params.elbowPhaseOffsetRad;
  const wrPhase = armPhase - params.wristPhaseOffsetRad;

  const shSig = Math.cos(shPhase);
  const elSig = Math.cos(elPhase);
  const wrSig = Math.cos(wrPhase);

  const asym = 1 + sideSign * params.asymmetryGain * 0.35;
  const shoulderSwingRad = params.armSwingAmpRad * asym * shSig;
  const elbowFlexRad = clamp(
    params.elbowBaseFlexRad + params.elbowSwingAmpRad * elSig,
    0,
    MAX_ELBOW_FLEX_RAD
  );
  const wristPitchRad = clamp(
    params.wristSwingAmpRad * wrSig,
    -MAX_WRIST_PITCH_RAD,
    MAX_WRIST_PITCH_RAD
  );

  out.shoulderSwingRad = shoulderSwingRad;
  out.shoulderAbductionRad =
    params.armAbductionBaseRad + 0.025 * (1 - Math.cos(2 * shPhase)) * 0.5;
  out.elbowFlexRad = elbowFlexRad;
  out.wristPitchRad = wristPitchRad;
}

/**
 * Strictly zero-GC, C1-periodic gait evaluator over `walkPhase ∈ [0, 2π)`.
 * Writes directly into `out` and returns it.
 */
export function evaluateGaitFrame(
  out: GaitFrame,
  params: GaitParams,
  walkPhase: number
): GaitFrame {
  const phi = wrapPhase(walkPhase);
  const duty = clamp(params.dutyFactor, 0, 1);

  out.walkPhase = phi;

  // Inverted-pendulum vertical bob (high at mid-stance) when duty > 0.5;
  // spring-mass bounce (low at mid-stance, high mid-flight) when duty <= 0.5.
  if (duty >= 1) {
    out.comBobY = params.comBobM * Math.sin(phi);
    out.comSwayX = params.comSwayM * Math.sin(phi);
    out.comSurgeZ = params.comSurgeM * Math.sin(phi);
  } else if (duty <= 0) {
    out.comBobY = params.comBobM * Math.sin(2 * phi);
    out.comSwayX = -params.comSwayM * Math.cos(phi);
    out.comSurgeZ = params.comSurgeM * Math.cos(phi);
  } else if (duty > 0.5) {
    out.comBobY = -params.comBobM * Math.cos(2 * phi);
    out.comSwayX = -params.comSwayM * Math.cos(phi - Math.PI * duty);
    out.comSurgeZ = -params.comSurgeM * Math.cos(2 * phi);
  } else {
    const midStancePhase = Math.PI * duty;
    out.comBobY = -params.comBobM * Math.cos(2 * (phi - midStancePhase));
    out.comSwayX = -params.comSwayM * Math.cos(phi - midStancePhase);
    out.comSurgeZ = -params.comSurgeM * Math.cos(2 * (phi - midStancePhase));
  }

  // Subtle C∞ harmonic stumble irregularity without breaking 2π periodicity.
  const asymWave = params.asymmetryGain !== 0 ? params.asymmetryGain * Math.sin(3 * phi) : 0;
  const swayPhase = duty >= 1 ? phi : phi - Math.PI * duty;

  // Pelvis yaw: left hip forward (rotY < 0) at φ = 0 (left heel-strike).
  const pelvisYawRad = -params.pelvisYawAmpRad * (Math.cos(phi) + asymWave * 0.25);
  const pelvisRollRad =
    duty >= 1
      ? params.pelvisRollAmpRad * Math.sin(phi)
      : -params.pelvisRollAmpRad * (Math.cos(swayPhase) + asymWave * 0.18);
  const pelvisPitchRad =
    -params.torsoForwardLeanRad * 0.25 + 0.025 * Math.cos(2 * phi) * (duty < 1 ? 1 : 0);

  // Thoracic counter-rotation opposes pelvis yaw with realistic phase lead/lag.
  const thoraxYawRad =
    -params.pelvisYawAmpRad *
    params.thoracicCounterGain *
    (Math.cos(phi + params.thoracicCounterPhaseRad) - asymWave * 0.2);
  const thoraxRollRad = params.torsoRollOffsetRad - pelvisRollRad * 0.58 + asymWave * 0.04;
  const thoraxPitchRad =
    -params.torsoForwardLeanRad * 0.75 +
    (duty < 1 ? -0.022 * Math.cos(2 * phi) : 0.018 * Math.sin(phi));

  out.pelvisPitchRad = pelvisPitchRad;
  out.pelvisYawRad = pelvisYawRad;
  out.pelvisRollRad = pelvisRollRad;
  out.thoraxPitchRad = thoraxPitchRad;
  out.thoraxYawRad = thoraxYawRad;
  out.thoraxRollRad = thoraxRollRad;

  evaluateFootFrame(out.leftFoot, params, phi);
  evaluateFootFrame(out.rightFoot, params, phi + params.rightLegPhaseOffsetRad);

  // Contralateral arm drive: right arm swings forward with left leg (φ = 0),
  // left arm swings forward with right leg (φ = π).
  evaluateArmFrame(out.rightArm, params, phi, 1);
  evaluateArmFrame(out.leftArm, params, phi + Math.PI, -1);

  return out;
}
