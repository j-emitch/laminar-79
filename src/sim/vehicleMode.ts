import type { Vec3 } from './math';
import type { CraftTierId } from './types';

export type VehicleMode = 'aircraft' | 'hoverboard' | 'windsurf' | 'boarding';

export type SpeederKind = 'hoverboard' | 'windsurf';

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
  | 'windsurf_stance';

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
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  hoverHeightM: number;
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
  vel: Vec3;
  headingRad: number;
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
