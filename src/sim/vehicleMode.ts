import type { Vec3 } from './math';
import type { CraftTierId } from './types';

export type VehicleMode = 'aircraft' | 'hoverboard' | 'windsurf' | 'on_foot' | 'boarding';

export type SpeederKind = 'hoverboard' | 'windsurf';

export type CameraMode = 'first_person' | 'chase' | 'low_action' | 'orbit';

export type ParkourVerbKind =
  | 'none'
  | 'sprint_ramp'
  | 'slide'
  | 'speed_vault'
  | 'kong_vault'
  | 'horiz_wall_run_l'
  | 'horiz_wall_run_r'
  | 'vert_wall_climb'
  | 'wall_kick'
  | 'ledge_mantle'
  | 'cat_leap'
  | 'coil_jump'
  | 'springboard'
  | 'skill_roll'
  | 'stumble'
  | 'vine_swing'
  | 'hydro_skip'
  | 'thermal_vault';

export type JourneymanToolKind = 'none' | 'scanner' | 'rangefinder' | 'grapple' | 'repair';

export type SurfaceMaterialKind =
  | 'snow'
  | 'sand'
  | 'obsidian'
  | 'ice'
  | 'grass'
  | 'rock'
  | 'salt'
  | 'water'
  | 'dock';

export const ALL_SURFACE_MATERIALS: readonly SurfaceMaterialKind[] = [
  'snow',
  'sand',
  'obsidian',
  'ice',
  'grass',
  'rock',
  'salt',
  'water',
  'dock',
] as const;

export type Pilot3DPoseKind =
  | 'seated'
  | 'standing_idle'
  | 'boarding_climb'
  | 'hoverboard_stance'
  | 'windsurf_stance'
  | 'walking'
  | 'jogging'
  | 'sprinting'
  | 'crouching'
  | 'sliding'
  | 'wall_run_left'
  | 'wall_run_right'
  | 'wall_climb'
  | 'vaulting'
  | 'mantling'
  | 'skill_roll'
  | 'stumble'
  | 'wading'
  | 'swimming'
  | 'vine_swing'
  | 'airborne_fall'
  | 'scanning'
  | 'bracing'
  | 'turn_pivot';

export interface SpeederControlInput {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jumpOrSheet: boolean;
  boost: boolean;
  trick: boolean;
  cameraToggle: boolean;
}

/**
 * Unified terrain/water surface sample for amphibious speeders.
 * `effectiveSurfaceY = Math.max(groundHeight, waterHeight)` guarantees
 * continuous land <-> shoreline <-> water crossings without sinking or beach-blocking.
 */
export interface SurfaceMaterialSample {
  kind: SurfaceMaterialKind;
  friction: number;
  carveGrip: number;
  hoverStiffness: number;
  restitution: number;
  dragCoeff: number;
  wakeKind: 'none' | 'water' | 'snow' | 'sand' | 'foliage';
  tempC: number;
  groundHeight: number;
  waterHeight: number;
  effectiveSurfaceY: number;
  isOverWater: boolean;
  shoreTransitionBlend: number;
  normal: Vec3;
  isRamp: boolean;
  rampBoost: number;
  rampId: string;
}

export interface HoverboardState {
  pos: Vec3;
  prevPos?: Vec3;
  vel: Vec3;
  yaw: number;
  prevYaw?: number;
  pitch: number;
  roll: number;
  hoverHeightM: number;
  airGrab?: boolean;
  grounded: boolean;
  airtimeSec: number;
  carveAngle: number;
  charge: number;
  trickCombo: number;
  trickTimer: number;
  trickLabel: string;
  trickTriggeredThisTick: boolean;
  surfaceKind: SurfaceMaterialKind;
  isOverWater: boolean;
  shoreBlend: number;
  boostLevel: number;
  boostCharge: number;
  active: boolean;
  jumpCooldown: number;
  lastRampId: string;
  sprayIntensity: number;
}

/**
 * Amphibious windsurf speeder state.
 * `foilDeploy` is 1.0 over water and retracts to 0.0 over all land surfaces
 * while `landSkateDeploy` extends to 1.0 (convertible Hydro-Foil / Mag-Skate hull).
 */
export interface WindsurfState {
  pos: Vec3;
  prevPos?: Vec3;
  vel: Vec3;
  headingRad: number;
  prevYaw?: number;
  heelRad: number;
  pitchRad: number;
  sailAngleRad: number;
  apparentWindSpeed: number;
  apparentWindAngleRad: number;
  foiling: boolean;
  foilHeightM: number;
  foilDeploy: number;
  landSkateDeploy: number;
  clearanceM?: number;
  waveSlope: number;
  airtimeSec: number;
  jibing: boolean;
  jibeTimer: number;
  trickCombo: number;
  trickTimer: number;
  trickLabel: string;
  trickTriggeredThisTick: boolean;
  surfaceKind: SurfaceMaterialKind;
  isOverWater: boolean;
  shoreBlend: number;
  boostCharge: number;
  boostLevel: number;
  active: boolean;
  sprayIntensity: number;
}

export interface BoardingTransitionState {
  active: boolean;
  direction: 'mount' | 'dismount';
  fromMode: VehicleMode;
  toMode: VehicleMode;
  craftTier: CraftTierId;
  progress: number;
  durationSec: number;
  cameraPos: Vec3;
  cameraLookAt: Vec3;
  canopyOpen: number;
  rampDeploy: number;
  pilotWorldPos: Vec3;
  pilotYaw: number;
  pilotPose: Pilot3DPoseKind;
  parkedCraftPos: Vec3;
  parkedCraftYaw: number;
  parkedOnWater: boolean;
  /** 0 outside the aircraft, 1 settled at the flight controls. */
  cabinBlend?: number;
  sailSide?: 1 | -1;
}

export type QualityTier = 'ULTRA' | 'HIGH' | 'BALANCED' | 'PERF';

export interface PerfMetricsSnapshot {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  pixelRatio: number;
  qualityTier: QualityTier;
  geometries: number;
  textures: number;
}

export interface OnFootControlInput {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  /** Space / parkour-up: jump, vault, wall-run, wall-kick, or ledge mantle. */
  jump: boolean;
  /** C / Ctrl / parkour-down: crouch, slide, coil jump, or skill roll. */
  crouchOrSlide: boolean;
  sprint: boolean;
  quickTurn: boolean;
  interact: boolean;
  scanner: boolean;
  grapple: boolean;
  cameraToggle: boolean;
  lookYawDelta: number;
  lookPitchDelta: number;
  /** Optional analog movement axes (-1..1) overriding WASD booleans when provided. */
  moveX?: number;
  moveZ?: number;
  /** Optional tool cycle delta (-1 previous, +1 next). */
  toolCycleDelta?: number;
  /** Optional cancel/stow action for the active Journeyman tool. */
  toolCancel?: boolean;
  /** Optional direct tool selection overriding cycle delta. */
  toolSelect?: JourneymanToolKind | null;
}

export interface OnFootState {
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  yaw: number;
  prevYaw: number;
  pitch: number;
  prevPitch: number;
  rollRad: number;
  grounded: boolean;
  coyoteTimer: number;
  jumpBufferTimer: number;
  rollBufferTimer: number;
  parkourVerb: ParkourVerbKind;
  verbTimer: number;
  flowMeter: number;
  flowSpeed: number;
  chainRank: number;
  chainTimer: number;
  surfaceKind: SurfaceMaterialKind;
  groundHeight: number;
  waterHeight: number;
  waterDepth: number;
  wading: boolean;
  swimming: boolean;
  hydroSkipping: boolean;
  wetBootSteps: number;
  wallNormal: Vec3;
  wallRunSide: -1 | 0 | 1;
  wallRunTimer: number;
  ledgeGrabActive: boolean;
  ledgeTarget: Vec3;
  vineAnchorId: string;
  handTargetL: Vec3;
  handTargetR: Vec3;
  contactLockL: number;
  contactLockR: number;
  footContactL: Vec3;
  footContactR: Vec3;
  footLockL: number;
  footLockR: number;
  headLookTarget: Vec3;
  firstPerson: boolean;
  /** Accessibility/comfort option controlling camera roll intensity during parkour banking. */
  comfortRoll: boolean;
  activeTool: JourneymanToolKind;
  heatLoad: number;
  frostLoad: number;
  stamina: number;
  breathRateHz: number;
  heartRateBpm: number;
  lastSurfaceNormal: Vec3;
  active: boolean;
  walkPhase: number;
  quickTurnTimer: number;
  /** Signed angle still to turn away from a wall, or zero for an ordinary pivot. */
  wallTurnRad: number;
  prevWallTurnRad: number;
  /** Monotonic counter incremented each time a ground landing resolves. */
  lastLandingSeq?: number;
}

export interface LocomotionVisorTelemetry {
  mode: VehicleMode;
  cameraMode: CameraMode;
  speedMps: number;
  flowMeter: number;
  flowSpeed: number;
  chainRank: number;
  chainTimer: number;
  parkourVerb: ParkourVerbKind;
  surfaceKind: SurfaceMaterialKind;
  grounded: boolean;
  wading: boolean;
  swimming: boolean;
  hydroSkipping: boolean;
  wallRunSide: -1 | 0 | 1;
  activeTool: JourneymanToolKind;
  stamina: number;
  heatLoad: number;
  frostLoad: number;
  breathRateHz: number;
  heartRateBpm: number;
  firstPerson: boolean;
  comfortRoll: boolean;
  headingDeg: number;
  elevationM: number;
  waterDepthM: number;
  scannerRangeM: number;
  interactPrompt: string;
  verbLabel: string;
  /** Timed, scored action. May outlast a short movement like a wall kick. */
  sequenceLabel?: string;
  sequenceTiming?: string;
  /** Active world polar aurora intensity factor (0..1) for visor rim lighting. */
  worldAuroraFactor?: number;
}

/** Zero-GC out-param factory for surface material sampling. */
export function createEmptySurfaceSample(): SurfaceMaterialSample {
  return {
    kind: 'rock',
    friction: 0.6,
    carveGrip: 0.7,
    hoverStiffness: 1.0,
    restitution: 0.15,
    dragCoeff: 0.02,
    wakeKind: 'none',
    tempC: 15,
    groundHeight: 0,
    waterHeight: 0,
    effectiveSurfaceY: 0,
    isOverWater: false,
    shoreTransitionBlend: 0,
    normal: { x: 0, y: 1, z: 0 },
    isRamp: false,
    rampBoost: 0,
    rampId: '',
  };
}

/** Zero-GC out-param factory for craft mount/dismount transition state. */
export function createEmptyBoardingState(
  craftTier: CraftTierId = 'sol_drifter'
): BoardingTransitionState {
  return {
    active: false,
    direction: 'dismount',
    fromMode: 'aircraft',
    toMode: 'hoverboard',
    craftTier,
    progress: 0,
    durationSec: 1.6,
    cameraPos: { x: 0, y: 0, z: 0 },
    cameraLookAt: { x: 0, y: 0, z: 0 },
    canopyOpen: 0,
    rampDeploy: 0,
    pilotWorldPos: { x: 0, y: 0, z: 0 },
    pilotYaw: 0,
    pilotPose: 'seated',
    parkedCraftPos: { x: 0, y: 0, z: 0 },
    parkedCraftYaw: 0,
    parkedOnWater: false,
    sailSide: 1,
  };
}

/** Zero-GC out-param factory for speeder control input snapshots. */
export function createEmptySpeederControl(): SpeederControlInput {
  return {
    forward: false,
    back: false,
    left: false,
    right: false,
    jumpOrSheet: false,
    boost: false,
    trick: false,
    cameraToggle: false,
  };
}

/** Zero-GC out-param factory for on-foot control input snapshots. */
export function createEmptyOnFootControl(): OnFootControlInput {
  return {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    crouchOrSlide: false,
    sprint: false,
    quickTurn: false,
    interact: false,
    scanner: false,
    grapple: false,
    cameraToggle: false,
    lookYawDelta: 0,
    lookPitchDelta: 0,
    moveX: 0,
    moveZ: 0,
    toolCycleDelta: 0,
    toolCancel: false,
  };
}

/** Zero-GC out-param factory for on-foot locomotion & parkour state. */
export function createEmptyOnFootState(): OnFootState {
  return {
    pos: { x: 0, y: 0, z: 0 },
    prevPos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    prevYaw: 0,
    pitch: 0,
    prevPitch: 0,
    rollRad: 0,
    grounded: false,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    rollBufferTimer: 0,
    parkourVerb: 'none',
    verbTimer: 0,
    flowMeter: 0,
    flowSpeed: 0,
    chainRank: 0,
    chainTimer: 0,
    surfaceKind: 'rock',
    groundHeight: 0,
    waterHeight: 0,
    waterDepth: 0,
    wading: false,
    swimming: false,
    hydroSkipping: false,
    wetBootSteps: 0,
    wallNormal: { x: 0, y: 0, z: 0 },
    wallRunSide: 0,
    wallRunTimer: 0,
    ledgeGrabActive: false,
    ledgeTarget: { x: 0, y: 0, z: 0 },
    vineAnchorId: '',
    handTargetL: { x: 0, y: 0, z: 0 },
    handTargetR: { x: 0, y: 0, z: 0 },
    contactLockL: 0,
    contactLockR: 0,
    footContactL: { x: 0, y: 0, z: 0 },
    footContactR: { x: 0, y: 0, z: 0 },
    footLockL: 0,
    footLockR: 0,
    headLookTarget: { x: 0, y: 0, z: 0 },
    firstPerson: false,
    comfortRoll: true,
    activeTool: 'none',
    heatLoad: 0,
    frostLoad: 0,
    stamina: 1,
    breathRateHz: 0.25,
    heartRateBpm: 68,
    lastSurfaceNormal: { x: 0, y: 1, z: 0 },
    active: false,
    walkPhase: 0,
    quickTurnTimer: 0,
    wallTurnRad: 0,
    prevWallTurnRad: 0,
    lastLandingSeq: 0,
  };
}

/** Zero-GC out-param factory for locomotion visor HUD telemetry snapshots. */
export function createEmptyLocomotionVisorTelemetry(): LocomotionVisorTelemetry {
  return {
    mode: 'aircraft',
    cameraMode: 'chase',
    speedMps: 0,
    flowMeter: 0,
    flowSpeed: 0,
    chainRank: 0,
    chainTimer: 0,
    parkourVerb: 'none',
    surfaceKind: 'rock',
    grounded: false,
    wading: false,
    swimming: false,
    hydroSkipping: false,
    wallRunSide: 0,
    activeTool: 'none',
    stamina: 1,
    heatLoad: 0,
    frostLoad: 0,
    breathRateHz: 0.25,
    heartRateBpm: 68,
    firstPerson: false,
    comfortRoll: true,
    headingDeg: 0,
    elevationM: 0,
    waterDepthM: 0,
    scannerRangeM: 0,
    interactPrompt: '',
    verbLabel: '',
    worldAuroraFactor: 0,
  };
}
