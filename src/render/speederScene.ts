import { sideRoute } from '../sim/surface/sideRoutes';
import * as THREE from 'three';
import type { CraftMountVisualLike } from '../boarding/mountChronosDart';
import {
  createPilot3DModel,
  type Pilot3DModel,
  type Pilot3DPoseParams,
} from '../pilot/pilot3dModel';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import type { FlightWorld } from '../sim/flightMastery';
import { clamp, type Vec3 } from '../sim/math';
import { getParkourCourseByWorld } from '../sim/parkourRunnerbot';
import { getSecretApproachPieces } from '../sim/surface/parkourCoursesB';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import type {
  BoardingTransitionState,
  HoverboardState,
  OnFootState,
  Pilot3DPoseKind,
  VehicleMode,
  WindsurfState,
} from '../sim/vehicleMode';
import { createHoverboardVisual, type HoverboardVisual } from '../speeders/hoverboardModel';
import { createWindsurfState } from '../speeders/windsurfDynamics';
import { createWindsurfVisual, type WindsurfVisual } from '../speeders/windsurfModel';
import {
  buildGroundRampsMesh,
  sampleGroundRamp,
  type GroundRampSample,
} from '../surface/groundRamps';
import {
  buildShoreDocksGroup,
  sampleDockSurface,
  updateShoreDocks,
  type DockSurfaceSample,
  type LandingDockDef,
} from '../surface/shoreDocks';
import {
  buildSpeederPropsGroup,
  getSpeederPropsForBiome,
  type SpeederPropDef,
  type SpeederPropRuntime,
} from '../surface/speederProps';
import {
  buildWaveCrestSpraySystem,
  createEmptyWaterSample,
  sampleWaterSurface,
  type WaveSpraySystem,
} from '../surface/waterWaves';
import { type ContactOccludersInput } from './ambientOcclusion';
import { buildFieldStation, type FieldStation, type TrackingBody } from './fieldStations';
import { buildBasalt } from './basalt';
import {
  createFootprintDecals,
  type FootprintDecalSystem,
  type FootprintStampInput,
} from './footprintDecals';
import {
  ECOSYSTEM_CULL_AGL_M,
  createLivingEcosystems,
  type LivingEcosystemsSystem,
} from './livingEcosystems';
import {
  buildParkourMeshes,
  type ActiveVinePendulum,
  type ParkourMeshesHandle,
} from './surface/parkourMeshes';

export type { ActiveVinePendulum };

export type SpeederCameraMode = 'chase' | 'low_action' | 'orbit';

export const MICRO_DETAIL_CULL_AGL_M = ECOSYSTEM_CULL_AGL_M;

const BIOME_TO_WORLD: Readonly<Record<TerrainBiomeId, FlightWorld>> = {
  aurelia_mesa: 'calibration',
  saturnia_spires: 'twin_mirrors',
  orion_ridge: 'roche_slingshot',
  hyperion_trench: 'grand_harmonic',
  calypso_canyon: 'velvet_shear',
  obsidian_caldera: 'vulcan_caldera',
  aurora_fjord: 'borealis_fjord',
  orrery_lab: 'free_flight',
};

export interface SpeederSceneUpdateParams {
  mode: VehicleMode;
  transition: BoardingTransitionState;
  parkedCraftVisual?: CraftMountVisualLike | null;
  parkedCraftPos?: Vec3;
  parkedCraftYaw?: number;
  parkedOnWater?: boolean;
  hoverboard: HoverboardState;
  windsurf: WindsurfState;
  hoverDeployAlpha: number;
  windsurfRigRaiseAlpha: number;
  magFlashPulse?: number;
  tierAccentHex: number;
  propRuntime?: SpeederPropRuntime | null;
  biome: TerrainBiomeId;
  terrain: TerrainField;
  climate: ClimateConfig;
  docks: readonly LandingDockDef[];
  cameraMode: SpeederCameraMode;
  cameraYawOffset?: number;
  dt: number;
  simTime: number;
  agsmActive?: boolean;
  /** Optional aircraft/camera altitude above ground (m) driving >220m micro-detail auto-culling. */
  aglM?: number;
  /** Optional world focus point (aircraft/player position) centering weather drift shafts. */
  focusPos?: Vec3;
  /** Live orbital positions for surface tracking equipment. */
  orbitingBodies?: readonly TrackingBody[];
  courseTimeSec?: number;
  activeSpringId?: string;
  vineApproach?: Readonly<OnFootState>;
  /** Optional dynamic weather intensity multiplier [0..1.25] for ecosystem drift shafts. */
  weatherIntensity?: number;
  /** Optional Pure Flow (V) mode toggle dimming diegetic parkour edge cues & weather drift. */
  pureFlow?: boolean;
  /** Optional first-person mode flag hiding rider head/neck/hose/chains during speeder & boarding 1P. */
  firstPerson?: boolean;
  /** Optional first-person eye pitch (rad) forwarded to pilot3d.setLocomotionContext for chest recess. */
  eyePitchRad?: number;
  /** Optional flag disabling transition camera smoothing (auto-enabled when transitioning with firstPerson=true). */
  instantFirstPersonCam?: boolean;
  /** Optional active vine pendulum state syncing the grabbed vineRopeMesh to physics theta. */
  activeVine?: ActiveVinePendulum | null;
  /** Optional explicit distance (m) from the on-foot pilot to the parked craft (falls back to focusPos when in on_foot mode). */
  onFootPilotDistM?: number;
}

export interface SpeederSceneCameraOut {
  active: boolean;
  pos: Vec3;
  lookAt: Vec3;
  fovDeg: number;
}

export interface SpeederScene {
  readonly root: THREE.Group;
  syncWorld(
    biome: TerrainBiomeId,
    terrain: TerrainField,
    climate: ClimateConfig,
    docks: readonly LandingDockDef[],
    propRuntime?: SpeederPropRuntime | null
  ): void;
  setParkedCraftVisual(visual: CraftMountVisualLike | null): void;
  setParkedCraftTerrainConform(
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void;
  setMicroDetailVisible(visible: boolean): void;
  isMicroDetailVisible(): boolean;
  setPureFlow(enabled: boolean): void;
  applyClimate(climate: ClimateConfig): void;
  setSunDir(dir: { x: number; y: number; z: number }): void;
  setFirstPersonMode(enabled: boolean): void;
  getFirstPersonEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3 | null;
  setParkourContactOccluders(input: ContactOccludersInput): void;
  setParkourNearSunShadow(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center?: { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void;
  stampFootprint(input: FootprintStampInput): number;
  getParkourMeshes(): ParkourMeshesHandle | null;
  getFootprintDecals(): FootprintDecalSystem;
  getLivingEcosystems(): LivingEcosystemsSystem | null;
  update(params: SpeederSceneUpdateParams, camOut: SpeederSceneCameraOut): void;
  resetCamera(pos: Vec3, yaw: number): void;
  dispose(): void;
}

type PilotMountTarget = 'none' | 'hoverboard' | 'windsurf' | 'root';

const BASE_FOV_DEG = 64;
const MAX_FOV_DEG = 78;
const CAM_MIN_SURFACE_CLEARANCE_M = 1.2;
const CAM_OBSTACLE_LATERAL_PROBE_M = 0.9;
const CAM_OBSTACLE_CLEAR_TRIGGER_M = 0.85;
const CAM_OBSTACLE_LIFT_MARGIN_M = 1.25;
const DOCK_ELEVATION_EPS_M = 0.02;
const CAM_MAX_LAG_HORIZ_M = 2.2;
const CAM_MAX_LAG_VERT_M = 1.2;
const CAM_LOOK_MAX_LAG_HORIZ_M = 1.6;
const CAM_LOOK_MAX_LAG_VERT_M = 0.9;
const WATER_SPRAY_HEX_BOARD = 0x8ecad8;
const WATER_SPRAY_HEX_FOIL = 0x3ecbe0;
const WATER_SPRAY_HEX_FOIL_FOAM = 0xc8f6ff;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function isFiniteVec3(v: Vec3 | undefined | null): v is Vec3 {
  return (
    v !== undefined &&
    v !== null &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  return a + wrapAngleRad(b - a) * t;
}

/**
 * Self-contained Three.js scene controller mounted under `worldRenderer.getExternalMountRoot()`.
 * Owns the retro-1979 hoverboard, amphibious hydro-foil/mag-skate windsurf speeder, articulated
 * 3D pilot rig, per-biome speeder props/ramps/docks/spray pool, and zero-GC chase camera solver.
 */
export function createSpeederScene(): SpeederScene {
  const root = new THREE.Group();
  root.name = 'speeder_scene_root';

  const biomeGroup = new THREE.Group();
  biomeGroup.name = 'speeder_biome_env';
  root.add(biomeGroup);

  const hoverboardVisual: HoverboardVisual = createHoverboardVisual();
  hoverboardVisual.group.visible = false;
  root.add(hoverboardVisual.group);

  const windsurfVisual: WindsurfVisual = createWindsurfVisual();
  windsurfVisual.group.visible = false;
  root.add(windsurfVisual.group);

  const pilot3d: Pilot3DModel = createPilot3DModel();
  pilot3d.group.visible = false;
  root.add(pilot3d.group);

  let currentPilotMount: PilotMountTarget = 'root';
  let attachedParkedVisual: CraftMountVisualLike | null = null;

  const footprintDecals: FootprintDecalSystem = createFootprintDecals();
  biomeGroup.add(footprintDecals.group);

  const biomeDisposables: Array<{ dispose(): void }> = [];
  const biomeInstancedMeshes: THREE.InstancedMesh[] = [];
  const EMPTY_PROPS: readonly SpeederPropDef[] = [];
  let currentRampsGroup: THREE.Group | null = null;
  let currentDocksGroup: THREE.Group | null = null;
  let currentPropsGroup: THREE.Group | null = null;
  let currentPropsUpdate: ((simTime: number, windDirXZ?: Vec3) => void) | null = null;
  let currentProps: readonly SpeederPropDef[] = EMPTY_PROPS;
  let parkourMeshes: ParkourMeshesHandle | null = null;
  let fieldStation: FieldStation | null = null;
  let lavaBeds: ReturnType<typeof buildBasalt>;
  let livingEcosystems: LivingEcosystemsSystem | null = null;
  let waveSpray: WaveSpraySystem | null = null;
  let microDetailVisible = true;
  let pureFlowEnabled = false;
  let firstPersonMode = false;
  let appliedPilotFirstPerson = false;
  let hasSyncedWorld = false;
  let sprayEmitAccum = 0;
  let disposed = false;

  const MAX_PARKED_PAD_TILT_RAD = 0.28;
  const MAX_PARKED_OLEO_OFFSET_M = 0.16;
  const parkedNormalScratch: Vec3 = { x: 0, y: 1, z: 0 };
  const parkedConformOffsets: [number, number, number] = [0, 0, 0];
  let parkedConformPitchRad = 0;
  let parkedConformRollRad = 0;
  let parkedConformHasOffsets = false;
  let manualParkedConformActive = false;
  let lastAutoConformX = NaN;
  let lastAutoConformZ = NaN;
  let lastAutoConformYaw = NaN;
  let lastAutoConformOnWater = false;

  type TerrainConformableParkedVisual = CraftMountVisualLike & {
    setTerrainConform?(
      pitchRad: number,
      rollRad: number,
      offsets?: readonly number[]
    ): void;
  };

  // Pre-allocated zero-GC scratch structures for update()
  const boomLeftLocal = { x: 0, y: 0, z: 0 };
  const boomRightLocal = { x: 0, y: 0, z: 0 };
  const boomForeWorld = new THREE.Vector3();
  const boomAftWorld = new THREE.Vector3();
  const boomForePilot = new THREE.Vector3();
  const boomAftPilot = new THREE.Vector3();
  const pilotLocCtxScratch = { eyePitchRad: 0 };
  const pilotPoseParams: Pilot3DPoseParams = {
    leanX: 0,
    leanZ: 0,
    crouch: 0,
    armReach: 0,
    sailSide: 1,
    windPull: 0,
    walkPhase: 0,
    breathRateHz: 0.28,
    agsmActive: false,
    boostLevel: 0,
    airborne: false,
    tierAccentHex: undefined,
    boomLeftLocal: undefined,
    boomRightLocal: undefined,
  };
  const waterSample = createEmptyWaterSample();
  const rampSample: GroundRampSample = {
    heightAdd: 0,
    normal: { x: 0, y: 1, z: 0 },
    isRamp: false,
    rampBoost: 0,
    id: '',
  };
  const dockSample: DockSurfaceSample = {
    onDock: false,
    deckY: 0,
    normal: { x: 0, y: 1, z: 0 },
    dockId: '',
  };
  const windScratch: Vec3 = { x: CLOUD_WIND_VX, y: 0, z: CLOUD_WIND_VZ };
  const transitionWindsurfScratch: WindsurfState = createWindsurfState();
  const sprayPos: Vec3 = { x: 0, y: 0, z: 0 };
  const sprayVel: Vec3 = { x: 0, y: 0, z: 0 };
  const camPos: Vec3 = { x: 0, y: 4, z: 8 };
  const camLookAt: Vec3 = { x: 0, y: 1.5, z: 0 };
  const targetCamPos: Vec3 = { x: 0, y: 4, z: 8 };
  const targetCamLookAt: Vec3 = { x: 0, y: 1.5, z: 0 };
  let camFovDeg = BASE_FOV_DEG;
  let camYawSmoothed = 0;
  let camInitialized = false;
  let lastTierAccentHex = -1;

  function applyMicroDetailVisibility(): void {
    const show = microDetailVisible;
    if (currentRampsGroup) currentRampsGroup.visible = show;
    if (currentDocksGroup) currentDocksGroup.visible = show;
    if (currentPropsGroup) currentPropsGroup.visible = show;
    if (parkourMeshes) parkourMeshes.group.visible = show;
    footprintDecals.group.visible = show;
    if (livingEcosystems) livingEcosystems.setMicroDetailVisible(show);
  }

  function setMicroDetailVisible(visible: boolean): void {
    if (disposed) return;
    const next = Boolean(visible);
    if (microDetailVisible === next) return;
    microDetailVisible = next;
    applyMicroDetailVisibility();
  }

  function isMicroDetailVisible(): boolean {
    return microDetailVisible;
  }

  function setPureFlow(enabled: boolean): void {
    if (disposed) return;
    const next = Boolean(enabled);
    if (pureFlowEnabled === next) return;
    pureFlowEnabled = next;
    if (parkourMeshes) parkourMeshes.setPureFlow(next);
    if (livingEcosystems) livingEcosystems.setPureFlow(next);
  }

  function applyClimate(climate: ClimateConfig): void {
    if (disposed) return;
    if (livingEcosystems) livingEcosystems.applyClimate(climate);
  }

  function setSunDir(dir: { x: number; y: number; z: number }): void {
    if (disposed) return;
    if (livingEcosystems) livingEcosystems.setSunDir(dir);
  }

  function applyPilotFirstPerson(enabled: boolean): void {
    const next = Boolean(enabled);
    if (appliedPilotFirstPerson === next) return;
    appliedPilotFirstPerson = next;
    pilot3d.setFirstPersonMode(next);
  }

  function setFirstPersonMode(enabled: boolean): void {
    if (disposed) return;
    firstPersonMode = Boolean(enabled);
    applyPilotFirstPerson(firstPersonMode);
  }

  function getFirstPersonEyeWorldPos(
    out: THREE.Vector3,
    pitchRad: number
  ): THREE.Vector3 | null {
    if (disposed || currentPilotMount === 'none' || !pilot3d.group.visible) {
      return null;
    }
    pilot3d.group.updateWorldMatrix(true, true);
    return pilot3d.getFirstPersonEyeWorldPos(out, pitchRad);
  }

  function setParkourContactOccluders(input: ContactOccludersInput): void {
    if (disposed || !parkourMeshes) return;
    parkourMeshes.setContactOccluders(input);
  }

  function setParkourNearSunShadow(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center?: { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void {
    if (disposed || !parkourMeshes) return;
    parkourMeshes.setNearSunShadow(shadowMap, shadowMatrix, enabled, center, radiusM);
  }

  function applyParkedTerrainConform(): void {
    if (!attachedParkedVisual) return;
    const fn = (attachedParkedVisual as TerrainConformableParkedVisual).setTerrainConform;
    if (typeof fn !== 'function') return;
    fn(
      parkedConformPitchRad,
      parkedConformRollRad,
      parkedConformHasOffsets ? parkedConformOffsets : undefined
    );
  }

  function setParkedCraftTerrainConform(
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void {
    if (disposed) return;
    parkedConformPitchRad = clamp(finiteOr(pitchRad, 0), -MAX_PARKED_PAD_TILT_RAD, MAX_PARKED_PAD_TILT_RAD);
    parkedConformRollRad = clamp(finiteOr(rollRad, 0), -MAX_PARKED_PAD_TILT_RAD, MAX_PARKED_PAD_TILT_RAD);
    if (offsets) {
      parkedConformOffsets[0] = clamp(finiteOr(offsets[0], 0), -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
      parkedConformOffsets[1] = clamp(finiteOr(offsets[1], 0), -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
      parkedConformOffsets[2] = clamp(finiteOr(offsets[2], 0), -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
      parkedConformHasOffsets = true;
    } else {
      parkedConformHasOffsets = false;
    }
    manualParkedConformActive = true;
    applyParkedTerrainConform();
  }

  function updateAutoParkedTerrainConform(
    biome: TerrainBiomeId,
    terrain: TerrainField,
    docks: readonly LandingDockDef[],
    px: number,
    pz: number,
    yawRad: number,
    onWater: boolean
  ): void {
    if (manualParkedConformActive || !attachedParkedVisual) return;
    const fn = (attachedParkedVisual as TerrainConformableParkedVisual).setTerrainConform;
    if (typeof fn !== 'function') return;
    const moved =
      Number.isNaN(lastAutoConformX) ||
      Math.abs(px - lastAutoConformX) > 0.02 ||
      Math.abs(pz - lastAutoConformZ) > 0.02 ||
      Math.abs(wrapAngleRad(yawRad - lastAutoConformYaw)) > 0.01 ||
      onWater !== lastAutoConformOnWater;
    if (!moved) return;

    lastAutoConformX = px;
    lastAutoConformZ = pz;
    lastAutoConformYaw = yawRad;
    lastAutoConformOnWater = onWater;

    if (onWater) {
      parkedConformPitchRad = 0;
      parkedConformRollRad = 0;
      parkedConformOffsets[0] = 0;
      parkedConformOffsets[1] = 0;
      parkedConformOffsets[2] = 0;
      parkedConformHasOffsets = true;
      fn(0, 0, parkedConformOffsets);
      return;
    }

    const dockHit = docks.length > 0 ? sampleDockSurface(docks, px, pz, dockSample) : null;
    if (dockHit && dockHit.onDock && dockHit.normal.y > 0.995) {
      parkedConformPitchRad = 0;
      parkedConformRollRad = 0;
      parkedConformOffsets[0] = 0;
      parkedConformOffsets[1] = 0;
      parkedConformOffsets[2] = 0;
      parkedConformHasOffsets = true;
      fn(0, 0, parkedConformOffsets);
      return;
    }

    const ramp = sampleGroundRamp(biome, px, pz, rampSample);
    const n = dockHit && dockHit.onDock
      ? dockHit.normal
      : ramp.isRamp
        ? ramp.normal
        : terrain.normalAt(px, pz, parkedNormalScratch);
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const nLocalX = finiteOr(n.x, 0) * cosY - finiteOr(n.z, 0) * sinY;
    const nLocalZ = finiteOr(n.x, 0) * sinY + finiteOr(n.z, 0) * cosY;
    const nLocalY = Math.max(0.1, finiteOr(n.y, 1));
    parkedConformPitchRad = clamp(
      Math.atan2(nLocalZ, nLocalY),
      -MAX_PARKED_PAD_TILT_RAD,
      MAX_PARKED_PAD_TILT_RAD
    );
    parkedConformRollRad = clamp(
      Math.atan2(-nLocalX, nLocalY),
      -MAX_PARKED_PAD_TILT_RAD,
      MAX_PARKED_PAD_TILT_RAD
    );

    // Gear triangle in craft-local XZ: port (-1.6, 0.6), starboard (+1.6, 0.6), nose (0, -2.0).
    const hCenter = finiteOr(terrain.heightAt(px, pz), 0);
    const hPort = finiteOr(terrain.heightAt(px - 1.6 * cosY + 0.6 * sinY, pz + 1.6 * sinY + 0.6 * cosY), hCenter);
    const hStbd = finiteOr(terrain.heightAt(px + 1.6 * cosY + 0.6 * sinY, pz - 1.6 * sinY + 0.6 * cosY), hCenter);
    const hNose = finiteOr(terrain.heightAt(px - 2.0 * sinY, pz - 2.0 * cosY), hCenter);
    parkedConformOffsets[0] = clamp(hPort - hCenter, -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
    parkedConformOffsets[1] = clamp(hStbd - hCenter, -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
    parkedConformOffsets[2] = clamp(hNose - hCenter, -MAX_PARKED_OLEO_OFFSET_M, MAX_PARKED_OLEO_OFFSET_M);
    parkedConformHasOffsets = true;
    fn(parkedConformPitchRad, parkedConformRollRad, parkedConformOffsets);
  }

  function stampFootprint(input: FootprintStampInput): number {
    if (disposed) return -1;
    return footprintDecals.stamp(input);
  }

  function getParkourMeshes(): ParkourMeshesHandle | null {
    return parkourMeshes;
  }

  function getFootprintDecals(): FootprintDecalSystem {
    return footprintDecals;
  }

  function getLivingEcosystems(): LivingEcosystemsSystem | null {
    return livingEcosystems;
  }

  function attachPilot(target: PilotMountTarget): void {
    if (currentPilotMount === target) return;
    currentPilotMount = target;
    if (target === 'hoverboard') {
      hoverboardVisual.pilotAnchor.add(pilot3d.group);
      pilot3d.group.position.set(0, 0, 0);
      pilot3d.group.rotation.set(0, 0, 0);
      pilot3d.group.visible = true;
    } else if (target === 'windsurf') {
      windsurfVisual.pilotAnchor.add(pilot3d.group);
      pilot3d.group.position.set(0, 0, 0);
      pilot3d.group.rotation.set(0, 0, 0);
      pilot3d.group.visible = true;
    } else if (target === 'root') {
      root.add(pilot3d.group);
      pilot3d.group.visible = true;
    } else {
      root.add(pilot3d.group);
      pilot3d.group.visible = false;
    }
  }

  function setParkedCraftVisual(visual: CraftMountVisualLike | null): void {
    if (disposed) return;
    if (attachedParkedVisual === visual) return;
    if (attachedParkedVisual && attachedParkedVisual.group.parent === root) {
      root.remove(attachedParkedVisual.group);
    }
    // Caller retains ownership; never dispose parkedCraftVisual here.
    attachedParkedVisual = visual;
    manualParkedConformActive = false;
    lastAutoConformX = NaN;
    if (attachedParkedVisual) {
      root.add(attachedParkedVisual.group);
    }
  }

  function disposeBiomeResources(): void {
    fieldStation?.dispose();
    fieldStation = null;
    lavaBeds = undefined;
    if (parkourMeshes) {
      parkourMeshes.dispose();
      parkourMeshes = null;
    }
    if (livingEcosystems) {
      livingEcosystems.dispose();
      livingEcosystems = null;
    }
    if (waveSpray) {
      waveSpray.dispose();
      waveSpray = null;
    }
    for (let i = 0; i < biomeInstancedMeshes.length; i++) {
      biomeInstancedMeshes[i].dispose();
    }
    biomeInstancedMeshes.length = 0;
    for (let i = 0; i < biomeDisposables.length; i++) {
      biomeDisposables[i].dispose();
    }
    biomeDisposables.length = 0;
    currentRampsGroup = null;
    currentDocksGroup = null;
    currentPropsGroup = null;
    currentPropsUpdate = null;
    currentProps = EMPTY_PROPS;
    biomeGroup.clear();
    footprintDecals.clear();
    hasSyncedWorld = false;
  }

  function syncWorld(
    biome: TerrainBiomeId,
    terrain: TerrainField,
    climate: ClimateConfig,
    docks: readonly LandingDockDef[],
    propRuntime?: SpeederPropRuntime | null
  ): void {
    if (disposed) return;
    disposeBiomeResources();

    const propsList = propRuntime ? propRuntime.props : getSpeederPropsForBiome(biome, terrain, climate);
    const spray = buildWaveCrestSpraySystem(320);

    const worldId = BIOME_TO_WORLD[biome];
    const course = worldId ? getParkourCourseByWorld(worldId) : undefined;
    const secretApproachPieces = worldId ? getSecretApproachPieces(worldId, terrain) : [];
    const lane = course ? sideRoute(course, terrain) : [];
    const parkourPieces = course
      ? [...course.pieces, ...lane, ...secretApproachPieces]
      : secretApproachPieces;
    windsurfVisual.setContactPieces(parkourPieces);
    const builtParkour =
      parkourPieces.length > 0
        ? buildParkourMeshes(parkourPieces, {
            biomeId: biome,
            pureFlow: pureFlowEnabled,
          })
        : null;

    fieldStation = builtParkour && course ? buildFieldStation(course, lane, docks) : null;
    const propsBuilt = buildSpeederPropsGroup(propsList, climate, biomeDisposables, terrain, fieldStation?.equipmentMaterial);
    const rampsGroup = buildGroundRampsMesh(biome, terrain, climate, biomeDisposables, builtParkour?.uniforms);
    const docksGroup = buildShoreDocksGroup(docks, climate, biomeDisposables, builtParkour?.uniforms);
    const builtEcosystems = createLivingEcosystems({
      biome,
      terrain,
      climate,
      docks,
      parkourPieces,
    });
    if (pureFlowEnabled) {
      builtEcosystems.setPureFlow(true);
    }

    // Track ONLY InstancedMeshes from ramps/docks/props not already in biomeDisposables;
    // waveSpray, parkourMeshes, livingEcosystems, and footprintDecals dispose their own meshes once.
    const trackedDisposables = new Set<unknown>(biomeDisposables);
    const collectInstanced = (grp: THREE.Object3D): void => {
      grp.traverse((child) => {
        if (child instanceof THREE.InstancedMesh && !trackedDisposables.has(child)) {
          trackedDisposables.add(child);
          biomeInstancedMeshes.push(child);
        }
      });
    };
    collectInstanced(rampsGroup);
    collectInstanced(docksGroup);
    collectInstanced(propsBuilt.group);

    // Keep micro props strictly off REFLECTION_LAYER (excluded from mirrorRT / planarReflRT).
    biomeGroup.add(rampsGroup);
    biomeGroup.add(docksGroup);
    biomeGroup.add(propsBuilt.group);
    if (builtParkour) {
      if (fieldStation) builtParkour.group.add(fieldStation.group);
      lavaBeds = buildBasalt(terrain);
      if (lavaBeds) {
        builtParkour.group.add(lavaBeds.columns);
        biomeDisposables.push(lavaBeds);
      }
      biomeGroup.add(builtParkour.group);
    }
    biomeGroup.add(footprintDecals.group);
    biomeGroup.add(builtEcosystems.group);
    biomeGroup.add(spray.mesh);

    currentRampsGroup = rampsGroup;
    currentDocksGroup = docksGroup;
    currentPropsGroup = propsBuilt.group;
    currentPropsUpdate = propsBuilt.update;
    currentProps = propsList;
    parkourMeshes = builtParkour;
    livingEcosystems = builtEcosystems;
    waveSpray = spray;
    sprayEmitAccum = 0;
    applyMicroDetailVisibility();
    hasSyncedWorld = true;
  }

  function sampleSurfaceFloorY(
    biome: TerrainBiomeId,
    terrain: TerrainField,
    climate: ClimateConfig,
    docks: readonly LandingDockDef[],
    x: number,
    z: number,
    simTime: number
  ): number {
    const rawGround = terrain.heightAt(x, z);
    const groundY = Number.isFinite(rawGround) ? rawGround : 0;
    const ramp = sampleGroundRamp(biome, x, z, rampSample);
    const groundWithRamp = groundY + (ramp.isRamp ? finiteOr(ramp.heightAdd, 0) : 0);
    const dockHit = docks.length > 0 ? sampleDockSurface(docks, x, z, dockSample) : null;
    const solidY =
      dockHit !== null &&
      dockHit.onDock &&
      Number.isFinite(dockHit.deckY) &&
      dockHit.deckY >= groundWithRamp - DOCK_ELEVATION_EPS_M
        ? Math.max(groundWithRamp, dockHit.deckY)
        : groundWithRamp;
    const rawWater = terrain.waterHeightAt(x, z);
    const fallbackWater =
      rawWater > -900 ? rawWater : climate.waterLevel > -900 ? climate.waterLevel : -999;
    if (fallbackWater > -900) {
      sampleWaterSurface(biome, fallbackWater, x, z, simTime, undefined, waterSample, terrain);
      const waveY = Number.isFinite(waterSample.waterY) ? waterSample.waterY : fallbackWater;
      return Math.max(solidY, waveY);
    }
    return solidY;
  }

  function checkCylinderAtPoints(
    cx: number,
    cz: number,
    rSq: number,
    topY: number,
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    x3: number,
    z3: number,
    curMax: number
  ): number {
    if (topY <= curMax) return curMax;
    const d0x = x0 - cx;
    const d0z = z0 - cz;
    if (d0x * d0x + d0z * d0z <= rSq) return topY;
    const d1x = x1 - cx;
    const d1z = z1 - cz;
    if (d1x * d1x + d1z * d1z <= rSq) return topY;
    const d2x = x2 - cx;
    const d2z = z2 - cz;
    if (d2x * d2x + d2z * d2z <= rSq) return topY;
    const d3x = x3 - cx;
    const d3z = z3 - cz;
    if (d3x * d3x + d3z * d3z <= rSq) return topY;
    return curMax;
  }

  function sampleCameraMaxObstacleY(
    biome: TerrainBiomeId,
    terrain: TerrainField,
    climate: ClimateConfig,
    docks: readonly LandingDockDef[],
    riderX: number,
    riderZ: number,
    camX: number,
    camZ: number,
    rightX: number,
    rightZ: number,
    simTime: number
  ): number {
    const p25X = riderX + (camX - riderX) * 0.25;
    const p25Z = riderZ + (camZ - riderZ) * 0.25;
    const p50X = (riderX + camX) * 0.5;
    const p50Z = (riderZ + camZ) * 0.5;
    const p75X = riderX + (camX - riderX) * 0.75;
    const p75Z = riderZ + (camZ - riderZ) * 0.75;

    const pCenter = sampleSurfaceFloorY(biome, terrain, climate, docks, camX, camZ, simTime);
    const pLeft = sampleSurfaceFloorY(
      biome,
      terrain,
      climate,
      docks,
      camX - rightX * CAM_OBSTACLE_LATERAL_PROBE_M,
      camZ - rightZ * CAM_OBSTACLE_LATERAL_PROBE_M,
      simTime
    );
    const pRight = sampleSurfaceFloorY(
      biome,
      terrain,
      climate,
      docks,
      camX + rightX * CAM_OBSTACLE_LATERAL_PROBE_M,
      camZ + rightZ * CAM_OBSTACLE_LATERAL_PROBE_M,
      simTime
    );
    const p25 = sampleSurfaceFloorY(biome, terrain, climate, docks, p25X, p25Z, simTime);
    const p50 = sampleSurfaceFloorY(biome, terrain, climate, docks, p50X, p50Z, simTime);
    const p75 = sampleSurfaceFloorY(biome, terrain, climate, docks, p75X, p75Z, simTime);
    let maxY = Math.max(pCenter, pLeft, pRight, p25, p50, p75);

    for (let i = 0; i < currentProps.length; i++) {
      const prop = currentProps[i];
      const by = Number.isFinite(prop.pos.y) ? prop.pos.y : 0;
      if (prop.kind === 'slalom_buoy') {
        maxY = checkCylinderAtPoints(
          prop.pos.x,
          prop.pos.z,
          2.55 * 2.55,
          by + 5.4,
          camX,
          camZ,
          p25X,
          p25Z,
          p50X,
          p50Z,
          p75X,
          p75Z,
          maxY
        );
      } else if (prop.kind === 'wind_pylon') {
        maxY = checkCylinderAtPoints(
          prop.pos.x,
          prop.pos.z,
          2.65 * 2.65,
          by + 14.5,
          camX,
          camZ,
          p25X,
          p25Z,
          p50X,
          p50Z,
          p75X,
          p75Z,
          maxY
        );
      } else if (prop.kind === 'skim_rail') {
        const r = Math.max(2.0, prop.lengthM * 0.5 + 0.8);
        maxY = checkCylinderAtPoints(
          prop.pos.x,
          prop.pos.z,
          r * r,
          by + 1.8,
          camX,
          camZ,
          p25X,
          p25Z,
          p50X,
          p50Z,
          p75X,
          p75Z,
          maxY
        );
      } else if (prop.kind === 'boost_gate') {
        const halfSpan = Math.max(5, prop.lengthM * 0.5);
        const topY = by + Math.max(7, prop.radiusM) + 0.5;
        if (topY > maxY) {
          const rx = Math.cos(prop.yawRad);
          const rz = -Math.sin(prop.yawRad);
          const pRSq = 2.2 * 2.2;
          maxY = checkCylinderAtPoints(
            prop.pos.x - rx * halfSpan,
            prop.pos.z - rz * halfSpan,
            pRSq,
            topY,
            camX,
            camZ,
            p25X,
            p25Z,
            p50X,
            p50Z,
            p75X,
            p75Z,
            maxY
          );
          maxY = checkCylinderAtPoints(
            prop.pos.x + rx * halfSpan,
            prop.pos.z + rz * halfSpan,
            pRSq,
            topY,
            camX,
            camZ,
            p25X,
            p25Z,
            p50X,
            p50Z,
            p75X,
            p75Z,
            maxY
          );
        }
      }
    }

    return maxY;
  }

  function resetCamera(pos: Vec3, yaw: number): void {
    if (disposed) return;
    const px = finiteOr(pos.x, 0);
    const py = finiteOr(pos.y, 0);
    const pz = finiteOr(pos.z, 0);
    const safeYaw = finiteOr(yaw, 0);
    const backX = Math.sin(safeYaw);
    const backZ = Math.cos(safeYaw);

    camYawSmoothed = safeYaw;
    camPos.x = px + backX * 6.0;
    camPos.y = py + 2.4;
    camPos.z = pz + backZ * 6.0;
    camLookAt.x = px;
    camLookAt.y = py + 1.2;
    camLookAt.z = pz;
    camFovDeg = BASE_FOV_DEG;
    camInitialized = true;
  }

  function emitRiderSpray(
    activePos: Vec3,
    activeVel: Vec3,
    yaw: number,
    intensity: number,
    isFoil: boolean,
    dt: number,
    foilHeightM = 0,
    waterY = -Infinity
  ): void {
    if (!waveSpray || dt <= 0 || intensity <= 0.12) return;
    const rate = clamp(intensity * (isFoil ? 86 : 52), 0, 96);
    sprayEmitAccum += rate * dt;
    let emitted = 0;
    const maxEmit = isFoil ? 10 : 6;
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const rightX = cosY;
    const rightZ = -sinY;
    const safeFoilH = clamp(finiteOr(foilHeightM, 0), 0, 1.4);

    while (sprayEmitAccum >= 1 && emitted < maxEmit) {
      sprayEmitAccum -= 1;
      emitted++;
      const side = emitted % 2 === 0 ? 1 : -1;
      const spread = 0.25 + ((emitted * 0.37) % 0.65);
      const spread01 = clamp((spread - 0.25) / 0.65, 0, 1);
      const latOut = isFoil ? 0.16 + spread01 * 0.36 : 0.6 + spread01 * 0.25;
      const aftOut = isFoil ? 0.22 + spread01 * 0.58 : 1.25;
      const colorHex = isFoil
        ? emitted % 2 === 0
          ? WATER_SPRAY_HEX_FOIL
          : WATER_SPRAY_HEX_FOIL_FOAM
        : WATER_SPRAY_HEX_BOARD;
      sprayPos.x = activePos.x + sinY * aftOut + rightX * side * latOut;
      const rawFoilSprayY = activePos.y - (safeFoilH + 0.12);
      sprayPos.y = isFoil
        ? Number.isFinite(waterY)
          ? waterY + 0.08
          : rawFoilSprayY
        : Number.isFinite(waterY)
          ? waterY + 0.06
          : activePos.y - 0.40;
      sprayPos.z = activePos.z + cosY * aftOut + rightZ * side * latOut;

      sprayVel.x = -activeVel.x * 0.15 + rightX * side * (isFoil ? 1.35 + spread * 1.55 : 1.2 + spread * 1.4);
      sprayVel.y = isFoil
        ? clamp(0.8 + intensity * 0.95 + spread01 * 0.4, 0.8, 1.9)
        : clamp(0.35 + intensity * 0.55 + spread01 * 0.25, 0.35, 1.15);
      sprayVel.z = -activeVel.z * 0.15 + rightZ * side * (isFoil ? 1.35 + spread * 1.55 : 1.2 + spread * 1.4);

      waveSpray.emit(
        sprayPos,
        sprayVel,
        isFoil ? clamp(intensity * 1.12, 0.56, 1.0) : clamp(intensity * 0.62, 0.16, 0.62),
        colorHex,
        isFoil ? 1.65 : 1.0
      );
    }
  }

  function update(params: SpeederSceneUpdateParams, camOut: SpeederSceneCameraOut): void {
    if (disposed) {
      camOut.active = false;
      return;
    }

    const safeDt = clamp(finiteOr(params.dt, 0.016), 0, 0.1);
    const safeTime = finiteOr(params.simTime, 0);

    if (params.parkedCraftVisual !== undefined) {
      setParkedCraftVisual(params.parkedCraftVisual ?? null);
    }

    if (params.pureFlow !== undefined) {
      setPureFlow(params.pureFlow);
    }

    if (params.tierAccentHex !== lastTierAccentHex) {
      lastTierAccentHex = params.tierAccentHex;
      pilot3d.setTierAccent(params.tierAccentHex);
    }

    // Lazily ensure biome environment exists if caller forgot initial syncWorld.
    if (!hasSyncedWorld) {
      syncWorld(params.biome, params.terrain, params.climate, params.docks, params.propRuntime);
    }

    const trans = params.transition;
    const isTransitioning = Boolean(trans.active || params.mode === 'boarding');
    // At the sill the flight instruments and seated hands take over from
    // the exterior model. Never draw the inside of the opaque hull.
    const insideHatch = isTransitioning && (trans.cabinBlend ?? 0) > 0;
    const isFirstPerson =
      params.firstPerson !== undefined ? Boolean(params.firstPerson) : firstPersonMode;
    applyPilotFirstPerson(isFirstPerson);

    // Auto-cull micro props (docks/ramps/props/parkour/footprints/flora/drift) in high-altitude flight (>220m AGL).
    if (typeof params.aglM === 'number' && Number.isFinite(params.aglM)) {
      if (params.mode === 'aircraft' && !isTransitioning) {
        setMicroDetailVisible(params.aglM <= MICRO_DETAIL_CULL_AGL_M);
      } else {
        setMicroDetailVisible(true);
      }
    }

    // Sample ambient wind at active craft/camera focus for waving windsocks, buoys, flora, and drift shafts.
    const focusFallback = isFiniteVec3(params.focusPos)
      ? params.focusPos
      : params.mode === 'windsurf'
        ? params.windsurf.pos
        : params.mode === 'hoverboard'
          ? params.hoverboard.pos
          : trans.pilotWorldPos;
    const windProbeX = finiteOr(focusFallback.x, 0);
    const windProbeY = finiteOr(focusFallback.y, 20);
    const windProbeZ = finiteOr(focusFallback.z, -140);
    const probeWater = params.terrain.waterHeightAt(windProbeX, windProbeZ);
    const probeWaterDatum =
      probeWater > -900
        ? probeWater
        : params.climate.waterLevel > -900
          ? params.climate.waterLevel
          : 0;
    sampleWaterSurface(
      params.biome,
      probeWaterDatum,
      windProbeX,
      windProbeZ,
      safeTime,
      undefined,
      waterSample,
      params.terrain
    );
    const activeWaterY =
      probeWater > -900 || params.climate.waterLevel > -900
        ? finiteOr(waterSample.waterY, probeWaterDatum)
        : -Infinity;
    windScratch.x = waterSample.windVec.x;
    windScratch.y = 0;
    windScratch.z = waterSample.windVec.z;

    if (microDetailVisible) {
      if (currentDocksGroup) {
        updateShoreDocks(currentDocksGroup, safeTime, windScratch.x, windScratch.z);
      }
      if (currentPropsUpdate) {
        currentPropsUpdate(safeTime, windScratch);
      }
      if (parkourMeshes) {
        parkourMeshes.update(safeDt, params.activeVine, params.activeSpringId, params.vineApproach);
        fieldStation?.update(windProbeX, windProbeY, windProbeZ, safeTime, pureFlowEnabled,
          windScratch, params.orbitingBodies, params.courseTimeSec);
        lavaBeds?.update(windProbeX, windProbeY, windProbeZ, safeTime, windScratch.x, windScratch.z);
      }
    }
    footprintDecals.update(safeDt);
    if (livingEcosystems) {
      livingEcosystems.update(
        safeDt,
        safeTime,
        windProbeX,
        windProbeY,
        windProbeZ,
        windScratch.x,
        windScratch.z,
        params.weatherIntensity
      );
    }

    const hoverAlpha = clamp(finiteOr(params.hoverDeployAlpha, params.mode === 'hoverboard' ? 1 : 0), 0, 1);
    const rigAlpha = clamp(finiteOr(params.windsurfRigRaiseAlpha, params.mode === 'windsurf' ? 1 : 0), 0, 1);
    const magFlash = clamp(finiteOr(params.magFlashPulse, 0), 0, 1);

    // Update parked aircraft mount visual cleanly (never double-disposed).
    if (attachedParkedVisual) {
      const showParked =
        isTransitioning ||
        params.mode === 'hoverboard' ||
        params.mode === 'windsurf' ||
        params.mode === 'on_foot';
      attachedParkedVisual.group.visible = showParked && !insideHatch;
      if (showParked && !insideHatch) {
        if (isTransitioning) {
          attachedParkedVisual.updateTransition(trans, safeDt, safeTime);
          updateAutoParkedTerrainConform(
            params.biome,
            params.terrain,
            params.docks,
            finiteOr(trans.parkedCraftPos.x, 0),
            finiteOr(trans.parkedCraftPos.z, 0),
            finiteOr(trans.parkedCraftYaw, 0),
            Boolean(trans.parkedOnWater)
          );
        } else {
          const pPos = isFiniteVec3(params.parkedCraftPos)
            ? params.parkedCraftPos
            : trans.parkedCraftPos;
          const pYaw = finiteOr(params.parkedCraftYaw, trans.parkedCraftYaw);
          const pOnWater = params.parkedOnWater ?? trans.parkedOnWater;
          const baseCanopy = clamp(trans.canopyOpen, 0, 1);
          const baseRamp = clamp(trans.rampDeploy, 0, 1);
          let proxCrack = 0;
          if (params.mode === 'on_foot') {
            const pilotDist =
              typeof params.onFootPilotDistM === 'number' &&
              Number.isFinite(params.onFootPilotDistM) &&
              params.onFootPilotDistM >= 0
                ? params.onFootPilotDistM
                : isFiniteVec3(params.focusPos) && isFiniteVec3(pPos)
                  ? Math.hypot(
                      params.focusPos.x - pPos.x,
                      params.focusPos.y - pPos.y,
                      params.focusPos.z - pPos.z
                    )
                  : Number.POSITIVE_INFINITY;
            if (pilotDist < 10.5) {
              const nearFrac = clamp(1 - pilotDist / 10.5, 0, 1);
              proxCrack = 0.28 + 0.32 * nearFrac;
            }
          }
          attachedParkedVisual.setParkedPose(
            pPos,
            pYaw,
            Math.max(baseCanopy, proxCrack),
            Math.max(baseRamp, proxCrack),
            pOnWater
          );
          updateAutoParkedTerrainConform(
            params.biome,
            params.terrain,
            params.docks,
            finiteOr(pPos.x, 0),
            finiteOr(pPos.z, 0),
            pYaw,
            Boolean(pOnWater)
          );
        }
      }
    }

    // Pure aircraft flight or standalone on-foot mode: hide speeders, pilot, and release external camera override.
    if ((params.mode === 'aircraft' || params.mode === 'on_foot') && !isTransitioning) {
      hoverboardVisual.group.visible = false;
      windsurfVisual.group.visible = false;
      attachPilot('none');
      if (waveSpray) {
        waveSpray.update(safeDt, safeTime);
      }
      camInitialized = false;
      camOut.active = false;
      return;
    }

    // ── Active Speeder / Transition Visuals & 3D Pilot Rig ──────────────────
    let showHover = false;
    let showWindsurf = false;
    let pilotPose: Pilot3DPoseKind = 'standing_idle';

    if (isTransitioning) {
      showHover =
        (hoverAlpha > 0.008 ||
          (trans.toMode === 'hoverboard' && trans.fromMode === 'windsurf' && trans.progress >= 0.46)) &&
        (trans.toMode === 'hoverboard' || trans.fromMode === 'hoverboard' || params.hoverboard.active);
      showWindsurf =
        (rigAlpha > 0.008 ||
          (trans.toMode === 'windsurf' &&
            (trans.fromMode === 'hoverboard' ? trans.progress >= 0.42 : trans.progress >= 0.55))) &&
        (trans.toMode === 'windsurf' || trans.fromMode === 'windsurf' || params.windsurf.active);

      attachPilot(insideHatch ? 'none' : 'root');
      pilot3d.group.position.set(
        finiteOr(trans.pilotWorldPos.x, 0),
        finiteOr(trans.pilotWorldPos.y, 0),
        finiteOr(trans.pilotWorldPos.z, 0)
      );
      pilot3d.group.rotation.set(0, finiteOr(trans.pilotYaw, 0), 0);
      pilotPose = trans.pilotPose;

      pilotPoseParams.leanX = 0;
      pilotPoseParams.leanZ = 0;
      pilotPoseParams.crouch = trans.pilotPose === 'boarding_climb' ? 0.35 : 0.05;
      pilotPoseParams.armReach =
        trans.pilotPose === 'boarding_climb'
          ? trans.craftTier === 'velvet_saucer'
            ? 0.25
            : 0.65
          : 0.1;
      pilotPoseParams.sailSide = 1;
      pilotPoseParams.windPull = 0;
      pilotPoseParams.walkPhase = safeTime * 5.2;
      pilotPoseParams.breathRateHz = 0.34;
      pilotPoseParams.agsmActive = Boolean(params.agsmActive || magFlash > 0.15);
      pilotPoseParams.boostLevel = magFlash * 0.6;
      pilotPoseParams.airborne = false;
      pilotPoseParams.tierAccentHex = params.tierAccentHex;
      pilotPoseParams.boomLeftLocal = undefined;
      pilotPoseParams.boomRightLocal = undefined;
    } else if (params.mode === 'hoverboard') {
      const hb = params.hoverboard;
      showHover = hoverAlpha > 0.008;
      attachPilot('hoverboard');
      pilotPose = 'hoverboard_stance';

      const speed = Math.hypot(hb.vel.x, hb.vel.y, hb.vel.z);
      const speedNorm = clamp(speed / 36, 0, 1);
      pilotPoseParams.leanX = clamp(hb.carveAngle, -1, 1);
      pilotPoseParams.leanZ = clamp(hb.pitch * 1.4 - hb.boostLevel * 0.35, -1, 1);
      pilotPoseParams.crouch = clamp(
        0.18 + Math.abs(hb.carveAngle) * 0.32 + hb.boostLevel * 0.3 + hb.charge * 0.22,
        0,
        1
      );
      pilotPoseParams.armReach = clamp(0.15 + speedNorm * 0.25, 0, 1);
      pilotPoseParams.sailSide = 1;
      pilotPoseParams.windPull = 0;
      pilotPoseParams.walkPhase = 0;
      pilotPoseParams.breathRateHz = 0.28 + speedNorm * 0.22;
      pilotPoseParams.agsmActive = Boolean(params.agsmActive || magFlash > 0.2);
      pilotPoseParams.boostLevel = clamp(Math.max(hb.boostLevel, magFlash * 0.75), 0, 1);
      pilotPoseParams.airborne = !hb.grounded && hb.airtimeSec > 0.12;
      pilotPoseParams.boardBound = !(hb.airGrab && hb.airtimeSec > .14);
      pilotPoseParams.tierAccentHex = params.tierAccentHex;
      pilotPoseParams.boomLeftLocal = undefined;
      pilotPoseParams.boomRightLocal = undefined;

      if (hb.isOverWater && hb.hoverHeightM < 2.2 && hb.airtimeSec < 0.25) {
        emitRiderSpray(hb.pos, hb.vel, hb.yaw, hb.sprayIntensity, false, safeDt, 0, activeWaterY);
      }
    } else if (params.mode === 'windsurf') {
      const ws = params.windsurf;
      showWindsurf = true;
      attachPilot('windsurf');
      pilotPose = 'windsurf_stance';

      const speed = Math.hypot(ws.vel.x, ws.vel.y, ws.vel.z);
      const speedNorm = clamp(speed / 30, 0, 1);
      pilotPoseParams.crouch = clamp(0.16 + speedNorm * 0.25 + (ws.foiling ? 0.12 : 0), 0, 1);
      pilotPoseParams.armReach = clamp(0.55 + clamp(ws.apparentWindSpeed / 24, 0, 0.45), 0, 1);
      pilotPoseParams.windPull = clamp(ws.apparentWindSpeed / 22, 0, 1);
      pilotPoseParams.walkPhase = 0;
      pilotPoseParams.breathRateHz = 0.28 + speedNorm * 0.24;
      pilotPoseParams.agsmActive = Boolean(params.agsmActive || ws.jibing || magFlash > 0.2);
      pilotPoseParams.boostLevel = clamp(Math.max(ws.boostLevel, magFlash * 0.75), 0, 1);
      pilotPoseParams.airborne = ws.airtimeSec > 0.12;
      pilotPoseParams.tierAccentHex = params.tierAccentHex;

      if (ws.isOverWater && ws.airtimeSec < 0.2) {
        emitRiderSpray(
          ws.pos,
          ws.vel,
          ws.headingRad,
          ws.sprayIntensity + (ws.foiling ? 0.22 : 0),
          true,
          safeDt,
          ws.foilHeightM,
          activeWaterY
        );
      }
    }

    const transSurfY =
      isTransitioning && (showHover || showWindsurf)
        ? sampleSurfaceFloorY(
            params.biome,
            params.terrain,
            params.climate,
            params.docks,
            finiteOr(trans.pilotWorldPos.x, 0),
            finiteOr(trans.pilotWorldPos.z, 0),
            safeTime
          )
        : 0;

    if (showHover) {
      hoverboardVisual.setDeployAlpha(Math.max(0.01, hoverAlpha));
      hoverboardVisual.update(params.hoverboard, safeDt, safeTime);
      if (isTransitioning && (trans.toMode === 'hoverboard' || !params.hoverboard.active)) {
        const hbBoardY = transSurfY + (trans.parkedOnWater ? 0.36 : 0.24);
        const hbYaw = finiteOr(trans.pilotYaw, 0);
        hoverboardVisual.group.position.set(
          finiteOr(trans.pilotWorldPos.x, 0),
          hbBoardY,
          finiteOr(trans.pilotWorldPos.z, 0)
        );
        hoverboardVisual.group.rotation.set(0, hbYaw, 0);
        if (trans.toMode === 'hoverboard' && trans.progress >= 0.65) {
          const footSnap = clamp((trans.progress - 0.65) / 0.25, 0, 1);
          const deckTopY = hbBoardY + 0.072;
          pilotPose = 'hoverboard_stance';
          pilotPoseParams.crouch = 0.2;
          pilotPoseParams.armReach = 0.18;
          pilotPoseParams.airborne = false;
          pilot3d.group.position.set(
            finiteOr(trans.pilotWorldPos.x, 0) + Math.sin(hbYaw) * 0.03 * footSnap,
            lerpNum(finiteOr(trans.pilotWorldPos.y, deckTopY), deckTopY, footSnap),
            finiteOr(trans.pilotWorldPos.z, 0) + Math.cos(hbYaw) * 0.03 * footSnap
          );
        }
      }
      hoverboardVisual.group.visible = true;
    } else {
      hoverboardVisual.group.visible = false;
    }

    if (showWindsurf) {
      windsurfVisual.setRigRaiseAlpha(rigAlpha);
      if (isTransitioning && (trans.toMode === 'windsurf' || !params.windsurf.active)) {
        const wsScratch = transitionWindsurfScratch;
        const pYaw = finiteOr(trans.pilotYaw, 0);
        const cosY = Math.cos(pYaw);
        const sinY = Math.sin(pYaw);
        const windOnRight = windScratch.x * cosY - windScratch.z * sinY;
        const sailSide = trans.sailSide ?? (windOnRight >= 0 ? 1 : -1);
        // Invert windsurfMount.ts BOARD_PILOT_OFFSET_SIDE (0.15 * sailSide) & BOARD_PILOT_OFFSET_AFT (0.38)
        // so windsurfVisual.pilotAnchor lands directly beneath the pilot's world feet.
        wsScratch.pos.x = finiteOr(trans.pilotWorldPos.x, 0) - (cosY * 0.15 * sailSide + sinY * 0.38);
        wsScratch.pos.y = transSurfY + (trans.parkedOnWater ? 0.16 : 0.10);
        wsScratch.pos.z = finiteOr(trans.pilotWorldPos.z, 0) + (sinY * 0.15 * sailSide - cosY * 0.38);
        wsScratch.headingRad = pYaw;
        wsScratch.heelRad = 0;
        wsScratch.pitchRad = 0;
        wsScratch.sailAngleRad = -0.35 * sailSide;
        wsScratch.apparentWindSpeed = Math.max(6, Math.hypot(windScratch.x, windScratch.z));
        wsScratch.foiling = false;
        wsScratch.foilHeightM = 0;
        wsScratch.isOverWater = Boolean(trans.parkedOnWater);
        wsScratch.foilDeploy = trans.parkedOnWater ? 1 : 0;
        wsScratch.landSkateDeploy = trans.parkedOnWater ? 0 : 1;
        wsScratch.surfaceKind = trans.parkedOnWater ? 'water' : 'dock';
        wsScratch.sprayIntensity = 0;
        wsScratch.boostLevel = 0;
        wsScratch.jibing = false;
        wsScratch.airtimeSec = 0;
        windsurfVisual.update(wsScratch, safeDt, safeTime);
        windsurfVisual.group.rotation.set(0, pYaw, 0);
        if (trans.toMode === 'windsurf' && trans.progress >= 0.65) {
          const footSnap = clamp((trans.progress - 0.65) / 0.25, 0, 1);
          const wsDeckTopY = wsScratch.pos.y + 0.095;
          pilot3d.group.position.set(
            finiteOr(trans.pilotWorldPos.x, 0),
            lerpNum(finiteOr(trans.pilotWorldPos.y, wsDeckTopY), wsDeckTopY, footSnap),
            finiteOr(trans.pilotWorldPos.z, 0)
          );
        }
      } else {
        windsurfVisual.update(params.windsurf, safeDt, safeTime);
        // Follow the deck under the rider, including the reduced heel
        // when the board braces against a wall.
        pilotPoseParams.leanX = clamp(-windsurfVisual.boardPivot.rotation.z * 1.6, -1, 1);
        pilotPoseParams.leanZ = clamp(windsurfVisual.boardPivot.rotation.x * 1.2, -1, 1);
        if (isTransitioning) {
          windsurfVisual.group.position.y = Math.max(
            windsurfVisual.group.position.y,
            transSurfY + 0.22
          );
        }
      }
      windsurfVisual.group.visible = true;
    } else {
      windsurfVisual.group.visible = false;
    }

    pilotPoseParams.tackTrim = undefined;
    if (currentPilotMount === 'windsurf' && showWindsurf) {
      pilotPoseParams.sailSide = windsurfVisual.getSailSide();
      pilotPoseParams.tackTrim = windsurfVisual.getRiderTrim();
    }

    const gripBoomInTrans =
      isTransitioning && trans.toMode === 'windsurf' && showWindsurf && rigAlpha > 0.25;
    if (gripBoomInTrans) {
      pilotPose = 'windsurf_stance';
      pilotPoseParams.sailSide = windsurfVisual.getSailSide();
      pilotPoseParams.windPull = clamp(rigAlpha * 0.65, 0.15, 0.65);
      pilotPoseParams.armReach = clamp(0.45 + rigAlpha * 0.35, 0.45, 0.85);
      pilotPoseParams.crouch = 0.18;
    }

    if (
      showWindsurf &&
      ((currentPilotMount === 'windsurf' && rigAlpha > 0.85) || gripBoomInTrans)
    ) {
      // Transform fore/aft grip points along the wishbone boom rail into pilot3d.group local space (zero-GC).
      windsurfVisual.group.updateMatrixWorld(true);
      pilot3d.group.updateMatrixWorld(true);
      // Slide the front hand in to the clamp and pass the other one
      // underneath it. Keep the wrists separated when the boom spins.
      const width = windsurfVisual.getGripSpread();
      const stagger = pilotPoseParams.sailSide * .083 * (1 - width);
      boomForeWorld.set(0, stagger, -.18*width);
      boomAftWorld.set(0, -stagger, .18*width);
      windsurfVisual.boomAnchor.localToWorld(boomForeWorld);
      windsurfVisual.boomAnchor.localToWorld(boomAftWorld);
      boomForePilot.copy(boomForeWorld);
      boomAftPilot.copy(boomAftWorld);
      pilot3d.group.worldToLocal(boomForePilot);
      pilot3d.group.worldToLocal(boomAftPilot);

      if (pilotPoseParams.sailSide >= 0) {
        boomLeftLocal.x = boomForePilot.x;
        boomLeftLocal.y = boomForePilot.y;
        boomLeftLocal.z = boomForePilot.z;
        boomRightLocal.x = boomAftPilot.x;
        boomRightLocal.y = boomAftPilot.y;
        boomRightLocal.z = boomAftPilot.z;
      } else {
        boomLeftLocal.x = boomAftPilot.x;
        boomLeftLocal.y = boomAftPilot.y;
        boomLeftLocal.z = boomAftPilot.z;
        boomRightLocal.x = boomForePilot.x;
        boomRightLocal.y = boomForePilot.y;
        boomRightLocal.z = boomForePilot.z;
      }
      pilotPoseParams.boomLeftLocal = boomLeftLocal;
      pilotPoseParams.boomRightLocal = boomRightLocal;
    } else {
      pilotPoseParams.boomLeftLocal = undefined;
      pilotPoseParams.boomRightLocal = undefined;
    }

    if (currentPilotMount !== 'none') {
      pilotLocCtxScratch.eyePitchRad = isFirstPerson ? finiteOr(params.eyePitchRad, 0) : 0;
      pilot3d.setLocomotionContext(pilotLocCtxScratch);
      pilot3d.update(pilotPose, pilotPoseParams, safeDt, safeTime);
    }

    if (waveSpray) {
      waveSpray.update(safeDt, safeTime);
    }

    // ── Zero-GC Camera Solver ───────────────────────────────────────────────
    camOut.active = true;

    if (isTransitioning) {
      const tPos = trans.cameraPos;
      const tLook = trans.cameraLookAt;
      const instantFirstPersonCam = Boolean(params.instantFirstPersonCam || isFirstPerson);
      const followAlpha = instantFirstPersonCam || !camInitialized ? 1 : 1 - Math.exp(-14 * safeDt);
      camPos.x = lerpNum(camPos.x, finiteOr(tPos.x, camPos.x), followAlpha);
      camPos.y = lerpNum(camPos.y, finiteOr(tPos.y, camPos.y), followAlpha);
      camPos.z = lerpNum(camPos.z, finiteOr(tPos.z, camPos.z), followAlpha);
      camLookAt.x = lerpNum(camLookAt.x, finiteOr(tLook.x, camLookAt.x), followAlpha);
      camLookAt.y = lerpNum(camLookAt.y, finiteOr(tLook.y, camLookAt.y), followAlpha);
      camLookAt.z = lerpNum(camLookAt.z, finiteOr(tLook.z, camLookAt.z), followAlpha);

      const transFloorY = sampleSurfaceFloorY(
        params.biome,
        params.terrain,
        params.climate,
        params.docks,
        camPos.x,
        camPos.z,
        safeTime
      );
      if (camPos.y < transFloorY + 0.5) {
        camPos.y = transFloorY + 0.5;
      }
      camFovDeg = lerpNum(camFovDeg, BASE_FOV_DEG, camInitialized ? 1 - Math.exp(-7 * safeDt) : 1);
      camInitialized = true;
    } else {
      const isWindsurf = params.mode === 'windsurf';
      const activePos = isWindsurf ? params.windsurf.pos : params.hoverboard.pos;
      const activeVel = isWindsurf ? params.windsurf.vel : params.hoverboard.vel;
      const activeYaw = isWindsurf ? params.windsurf.headingRad : params.hoverboard.yaw;
      const activeBoost = isWindsurf ? params.windsurf.boostLevel : params.hoverboard.boostLevel;
      const activeAirtime = isWindsurf ? params.windsurf.airtimeSec : params.hoverboard.airtimeSec;
      const activeSpeed = Math.hypot(activeVel.x, activeVel.y, activeVel.z);
      const yawOffset = finiteOr(params.cameraYawOffset, 0);

      const px = finiteOr(activePos.x, 0);
      const py = finiteOr(activePos.y, 0);
      const pz = finiteOr(activePos.z, 0);

      const yawBlend = camInitialized ? 1 - Math.exp(-10.0 * safeDt) : 1;
      camYawSmoothed = lerpAngleRad(camYawSmoothed, finiteOr(activeYaw, 0), yawBlend);

      const camAngle =
        params.cameraMode === 'orbit'
          ? camYawSmoothed + (yawOffset !== 0 ? yawOffset : safeTime * 0.28)
          : camYawSmoothed + yawOffset;

      // Forward is (-sin(yaw), 0, -cos(yaw)); trailing aft is (+sin(yaw), 0, +cos(yaw)).
      const backX = Math.sin(camAngle);
      const backZ = Math.cos(camAngle);
      const rightX = Math.cos(camAngle);
      const rightZ = -Math.sin(camAngle);

      let dist = isWindsurf ? 7.2 : 5.0;
      let height = isWindsurf ? 2.85 : 2.05;
      let side = 0;
      let lookAhead = isWindsurf ? 5.2 : 4.8;
      let lookY = isWindsurf ? 2.05 : 1.12;

      if (params.cameraMode === 'low_action') {
        dist = (isWindsurf ? 6.2 : 4.15) + activeBoost * 0.55;
        height = isWindsurf ? 1.85 : 1.3;
        side = isWindsurf
          ? -1.4 * windsurfVisual.getRiderTrim()
          : clamp(-params.hoverboard.carveAngle * 0.85, -1.1, 1.1) + 0.6;
        lookAhead = isWindsurf ? 6.6 : 6.0;
        lookY = isWindsurf ? 1.9 : 0.95;
      } else if (params.cameraMode === 'orbit') {
        dist = isWindsurf ? 8.2 : 5.4;
        height = isWindsurf ? 3.0 : 2.2;
        side = 0;
        lookAhead = 0.0;
        lookY = isWindsurf ? 2.05 : 1.05;
      } else {
        // Default chase mode pulls back subtly with boost while keeping rider & rig hero-sized.
        dist += activeBoost * (isWindsurf ? 0.75 : 0.65);
      }

      // Probe ramp/dock/terrain obstacles at camera, ±0.9 m lateral flanks, and rider-camera midpoint.
      // Pull lateral side smoothly toward 0 and/or lift targetCamPos.y above maxObstacleY + 1.25 m
      // so steep ramp flanks never block the side viewport (e.g., low_action beside tabletop ramps).
      const baseCamY = py + height;
      let adjSide = side;
      let candX = px + backX * dist + rightX * adjSide;
      let candZ = pz + backZ * dist + rightZ * adjSide;
      let candY = baseCamY;
      let maxObstacleY = sampleCameraMaxObstacleY(
        params.biome,
        params.terrain,
        params.climate,
        params.docks,
        px,
        pz,
        candX,
        candZ,
        rightX,
        rightZ,
        safeTime
      );
      const obsThresh = baseCamY - CAM_OBSTACLE_CLEAR_TRIGGER_M;
      if (maxObstacleY > obsThresh) {
        if (Math.abs(adjSide) > 1e-4) {
          const pullAlpha = clamp(
            (maxObstacleY - obsThresh) / CAM_OBSTACLE_CLEAR_TRIGGER_M,
            0,
            1
          );
          const pulledSide = lerpNum(adjSide, 0, pullAlpha);
          const pulledX = px + backX * dist + rightX * pulledSide;
          const pulledZ = pz + backZ * dist + rightZ * pulledSide;
          const pulledMaxY = sampleCameraMaxObstacleY(
            params.biome,
            params.terrain,
            params.climate,
            params.docks,
            px,
            pz,
            pulledX,
            pulledZ,
            rightX,
            rightZ,
            safeTime
          );
          if (pulledMaxY < maxObstacleY) {
            adjSide = pulledSide;
            candX = pulledX;
            candZ = pulledZ;
            maxObstacleY = pulledMaxY;
          }
          if (maxObstacleY > obsThresh && Math.abs(adjSide) > 1e-4) {
            const centerX = px + backX * dist;
            const centerZ = pz + backZ * dist;
            const centerMaxY = sampleCameraMaxObstacleY(
              params.biome,
              params.terrain,
              params.climate,
              params.docks,
              px,
              pz,
              centerX,
              centerZ,
              rightX,
              rightZ,
              safeTime
            );
            if (centerMaxY <= maxObstacleY + 0.01) {
              adjSide = 0;
              candX = centerX;
              candZ = centerZ;
              maxObstacleY = centerMaxY;
            }
          }
        }
        if (maxObstacleY > candY - CAM_OBSTACLE_CLEAR_TRIGGER_M) {
          candY = Math.max(candY, maxObstacleY + CAM_OBSTACLE_LIFT_MARGIN_M);
        }
      }

      targetCamPos.x = candX;
      targetCamPos.y = candY;
      targetCamPos.z = candZ;

      const fwdX = -Math.sin(camYawSmoothed);
      const fwdZ = -Math.cos(camYawSmoothed);
      targetCamLookAt.x = px + fwdX * lookAhead;
      targetCamLookAt.y = py + lookY;
      targetCamLookAt.z = pz + fwdZ * lookAhead;

      const posAlpha = camInitialized ? 1 - Math.exp(-18.0 * safeDt) : 1;
      const lookAlpha = camInitialized ? 1 - Math.exp(-22.0 * safeDt) : 1;
      camPos.x = lerpNum(camPos.x, targetCamPos.x, posAlpha);
      camPos.y = lerpNum(camPos.y, targetCamPos.y, posAlpha);
      camPos.z = lerpNum(camPos.z, targetCamPos.z, posAlpha);
      camLookAt.x = lerpNum(camLookAt.x, targetCamLookAt.x, lookAlpha);
      camLookAt.y = lerpNum(camLookAt.y, targetCamLookAt.y, lookAlpha);
      camLookAt.z = lerpNum(camLookAt.z, targetCamLookAt.z, lookAlpha);

      // Hard-clamp world-space spring lag so boosted 70-110 m/s runs keep the rider crisp & hero-sized.
      const lagX = camPos.x - targetCamPos.x;
      const lagZ = camPos.z - targetCamPos.z;
      const lagHoriz = Math.hypot(lagX, lagZ);
      if (lagHoriz > CAM_MAX_LAG_HORIZ_M) {
        const scale = CAM_MAX_LAG_HORIZ_M / lagHoriz;
        camPos.x = targetCamPos.x + lagX * scale;
        camPos.z = targetCamPos.z + lagZ * scale;
      }
      const lagY = camPos.y - targetCamPos.y;
      if (Math.abs(lagY) > CAM_MAX_LAG_VERT_M) {
        camPos.y = targetCamPos.y + Math.sign(lagY) * CAM_MAX_LAG_VERT_M;
      }

      const lookLagX = camLookAt.x - targetCamLookAt.x;
      const lookLagZ = camLookAt.z - targetCamLookAt.z;
      const lookLagHoriz = Math.hypot(lookLagX, lookLagZ);
      if (lookLagHoriz > CAM_LOOK_MAX_LAG_HORIZ_M) {
        const scale = CAM_LOOK_MAX_LAG_HORIZ_M / lookLagHoriz;
        camLookAt.x = targetCamLookAt.x + lookLagX * scale;
        camLookAt.z = targetCamLookAt.z + lookLagZ * scale;
      }
      const lookLagY = camLookAt.y - targetCamLookAt.y;
      if (Math.abs(lookLagY) > CAM_LOOK_MAX_LAG_VERT_M) {
        camLookAt.y = targetCamLookAt.y + Math.sign(lookLagY) * CAM_LOOK_MAX_LAG_VERT_M;
      }

      // Strict terrain / ramp / dock / water clearance floor & lateral obstacle clearance.
      const floorY = sampleSurfaceFloorY(
        params.biome,
        params.terrain,
        params.climate,
        params.docks,
        camPos.x,
        camPos.z,
        safeTime
      );
      const finalMaxObsY = sampleCameraMaxObstacleY(
        params.biome,
        params.terrain,
        params.climate,
        params.docks,
        px,
        pz,
        camPos.x,
        camPos.z,
        rightX,
        rightZ,
        safeTime
      );
      const minFloorY = floorY + CAM_MIN_SURFACE_CLEARANCE_M;
      const minObsY =
        finalMaxObsY > camPos.y - CAM_OBSTACLE_CLEAR_TRIGGER_M
          ? finalMaxObsY + CAM_OBSTACLE_LIFT_MARGIN_M
          : -Infinity;
      const minY = Math.max(minFloorY, minObsY);
      if (camPos.y < minY) {
        camPos.y = minY;
      }

      // Dynamic FOV boost: 64° -> 78° during speeder boost / airtime / top speed.
      const airborneBonus = activeAirtime > 0.14 ? 3.0 : 0;
      const speedBonus = clamp(activeSpeed / 52, 0, 1) * 3.5;
      const targetFov = clamp(
        BASE_FOV_DEG + activeBoost * 9.5 + airborneBonus + speedBonus,
        BASE_FOV_DEG,
        MAX_FOV_DEG
      );
      camFovDeg = lerpNum(
        camFovDeg,
        targetFov,
        camInitialized ? 1 - Math.exp(-6.5 * safeDt) : 1
      );
      camInitialized = true;
    }

    camOut.pos.x = camPos.x;
    camOut.pos.y = camPos.y;
    camOut.pos.z = camPos.z;
    camOut.lookAt.x = camLookAt.x;
    camOut.lookAt.y = camLookAt.y;
    camOut.lookAt.z = camLookAt.z;
    camOut.fovDeg = camFovDeg;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;

    if (attachedParkedVisual && attachedParkedVisual.group.parent === root) {
      root.remove(attachedParkedVisual.group);
    }
    attachedParkedVisual = null;

    disposeBiomeResources();
    footprintDecals.dispose();
    hoverboardVisual.dispose();
    windsurfVisual.dispose();
    pilot3d.dispose();

    root.clear();
    if (root.parent) {
      root.parent.remove(root);
    }
  }

  return {
    root,
    syncWorld,
    setParkedCraftVisual,
    setParkedCraftTerrainConform,
    setMicroDetailVisible,
    isMicroDetailVisible,
    setPureFlow,
    applyClimate,
    setSunDir,
    setFirstPersonMode,
    getFirstPersonEyeWorldPos,
    setParkourContactOccluders,
    setParkourNearSunShadow,
    stampFootprint,
    getParkourMeshes,
    getFootprintDecals,
    getLivingEcosystems,
    update,
    resetCamera,
    dispose,
  };
}
