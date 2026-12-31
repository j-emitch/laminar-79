import { columnDistance, onFootprint } from './sim/surface/columnProfile';
import { glideStops } from './sim/soaring';
import { HALF_SWELL_SECONDS } from './sim/surf';
import { crewApproach, positionCrew, prepareCrew } from './campaign/crewLaunch';
import { loadHistory, recordLoad } from './cockpit/loadHistory';
import { crewSwitchAvailable, hasContact, pressCrewSwitch } from './cockpit/formationScope';
import { ChorusFlight, chorusInputs, chorusStep, interruptChorus } from './sim/chorus';
import { crewCard, showCrewCard } from './campaign/crewCard';
import { bindReplay, chorusBoard } from './campaign/chorusBoard';
import { launchRescue, reportJourney } from './campaign/rescue';
import { mayRetry } from './campaign/rescueLog';
import './style.css';
import { instruments, mediumReport } from './cockpit/flightInstruments';
import * as THREE from 'three';
import { ChaseCamera, chaseYaw } from './render/chaseCamera';
import {
  classifyPlayerManeuver,
  createDefaultDossier,
  hydrateChart,
  loadDossier,
  recordParkourBestMs,
  recordPlayerManeuver,
  recordPoiSpotted,
  recordSecretDiscovered,
  saveChartChanges,
  saveDossier,
  updateDossierPeaks,
  type PlayerDossier,
} from './ai/dossier';
import { trimReach } from './cockpit/trimReach';
import { CHORUS_RCS_ALTITUDE_M, SOLO_RCS_KARMAN_FRAC, jetControls, jetValve, leverTravel, sampleFlapLatch } from './cockpit/jetValve';
import { CORE_HALF_SIZE, gyroPosition, PILLAR } from './cockpit/stardust';
import { JevCortexClient } from './ai/jevClient';
import { computeAiVirtualKeys } from './ai/maneuvers';
import {
  DiscoSynthAudio,
  type FlightAcousticsContext,
  type JourneymanAudioState,
} from './audio/discoSynth';
import { computeCavernFactor } from './audio/journeymanAudio';
import { CRAFT_CATALOG, UPGRADE_CATALOG } from './campaign/crafts';
import { ENCOUNTERS, facingQuatTowardOrigin, type EncounterDefinition } from './campaign/encounters';
import { hangarProgress, retryApproach } from './campaign/flightLessons';
import {
  getHotspotSpecsForTier,
  type CockpitHotspotBoxSpec,
  type CockpitHotspotId,
} from './cockpit/cockpitBuilder';
import {
  cycleGlobalCrtMode,
  getGlobalCrtMode,
  setGlobalCrtMode,
  showingPolar,
  setGlobalCrtTacticalContext,
  type CrtDisplayMode,
  type CrtTacticalContext,
} from './cockpit/crtDisplay';
import {
  createOnFootHeadOutput,
  createOnFootHeadState,
  resetOnFootHeadState,
  rotateScalarPanByHeadYaw,
  stepOnFootHeadKinematics,
  type OnFootHeadInput,
  type OnFootHeadOutput,
  type OnFootHeadState,
} from './cockpit/headKinematics';
import { flightStepDue, region, REGION_NAMES, transfer } from './campaign/expedition';
import { expeditionVector, routeBoard } from './campaign/routeBoard';
import { FLIGHT_WORLDS, flightOf, supportRating, type FlightWorld } from './sim/flightMastery';
import { pitchKeys } from './hud/pitchGuidance';
import {
  createEmptyGaitParams,
  getGaitRegimeParams,
  mapPoseToGaitRegime,
} from './pilot/gaitBiomechanics';
import type { Pilot3DPoseParams, PilotLocomotionContext } from './pilot/pilot3dModel';
import { ON_FOOT_NEAR_PLANE_M } from './pilot/pilotConstants';
import type { CraftWeatheringState } from './render/crafts/craftWeathering';
import type { FootprintStampInput } from './render/footprintDecals';
import {
  FlightHud,
  type OnFootHudData,
  type SpaceDynamicsHudData,
  type SpeederHudData,
} from './render/hud';
import type { ReentryPlasmaInput } from './render/reentryPlasma';
import {
  createSpeederScene,
  type ActiveVinePendulum,
  type SpeederCameraMode,
  type SpeederScene,
  type SpeederSceneCameraOut,
  type SpeederSceneUpdateParams,
} from './render/speederScene';
import { WorldRenderer, type ExpeditionHorizonParams } from './render/worldRenderer';
import { createMountOrchestrator, type MountOrchestrator } from './boarding/mountOrchestrator';
import {
  formatLightingPresetLabel,
  nextLightingPreset,
} from './sim/shadowProbe';
import type { ClimateConfig, ClimateField, WorldClimateId } from './sim/climate';
import { createEmptyRawKeys } from './sim/controlLaw';
import { CRAFT_SPECS, CRAFT_TIER_IDS } from './sim/craftSpecs';
import {
  formatSecretDisplayName,
  SECRET_SITE_BY_ID,
  SECRET_SITE_IDS,
  TIER2_POIS,
} from './sim/discoveryAtlas';
import { triggerHapticPulse } from './perf/haptics';
import {
  FIXED_DT,
  FluidSimEngine,
  type CraftSpawnConfig,
  type OnFootControlInputExt,
  type SpeederHotSwapOptions,
} from './sim/engine';
import { FlightKeys } from './sim/flightKeys';
import { FlightJudge } from './sim/flightJudge';
import { STANDARD_GRAVITY, type GravityField, type PlanetarySystemDef } from './sim/gravity';
import {
  createDefaultInputRouterContext,
  createEmptyInputRouteResult,
  isSurfaceMovementKey,
  routeKeyDownInto,
  type InputRouteResult,
  type InputRouterContext,
  type RouteKeyOptions,
} from './sim/inputRouter';
import type { GrapplePhase } from './sim/journeymanTools';
import { bodyAxes, clamp, smoothstep, type Vec3 } from './sim/math';
import { deckBearing, planDeckLaunch } from './sim/deckLaunch';
import { firstPersonFloorY, swimCeilingAt, swimChaseY, swimCraftLift } from './sim/surface/swimClearance';
import { computeWorldAtmosphereProfile, getOrbitalDestinations } from './sim/passage';
import { resetCarve } from './sim/propulsion';
import {
  computeCurvedHorizonParams,
  createCurvedHorizonParams,
  DEFAULT_PLANET_RADIUS_M,
  DEFAULT_SCALE_HEIGHT_M,
  type CurvedHorizonParams,
} from './sim/spaceDynamics';
import type {
  ScenicLandmarkDef,
  ScenicLandmarkKind,
  TerrainBiomeId,
  TerrainConfig,
  TerrainField,
} from './sim/terrain';
import type { AircraftState, CraftTierId, RawKeyState, SimSignals } from './sim/types';
import {
  createEmptySpeederControl,
  createEmptySurfaceSample,
  type CameraMode,
  type HoverboardState,
  type JourneymanToolKind,
  type LocomotionVisorTelemetry,
  type OnFootState,
  type ParkourVerbKind,
  type Pilot3DPoseKind,
  type QualityTier,
  type SpeederControlInput,
  type SpeederKind,
  type SurfaceMaterialSample,
  type VehicleMode,
  type WindsurfState,
} from './sim/vehicleMode';
import { getRequiredToolHint } from './sim/worldInteractions';
import { createHoverboardState } from './speeders/hoverboardDynamics';
import { createWindsurfState } from './speeders/windsurfDynamics';
import { sampleSurfaceMaterial } from './surface/surfacePhysics';
import {
  createEmptyWaterSample,
  getWaterWaveProfile,
  sampleWaterSurface,
} from './surface/waterWaves';
import { createFieldAtlas, type FieldAtlasController } from './ui/fieldAtlas';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenController,
  type LandingWorldCard,
} from './ui/landingScreen';

type ExtendedEncounterDef = EncounterDefinition & {
  terrainConfig?: Partial<TerrainConfig>;
  planetarySystem?: PlanetarySystemDef;
  climateConfig?: Partial<ClimateConfig>;
};

type ExtendedSimEngine = FluidSimEngine & {
  terrain?: TerrainField;
  gravity?: GravityField;
  climate?: ClimateField;
  getActiveVinePendulum?: () => ActiveVinePendulum | null;
};

type SpeederSceneExt = SpeederScene & {
  getFirstPersonEyeWorldPos?: (out: THREE.Vector3, pitchRad: number) => THREE.Vector3 | null;
};

type ExtendedWorldRenderer = WorldRenderer & {
  setGlanceYaw?: (rad: number) => void;
  setHeadLook?: (yawRad: number, pitchRad: number) => void;
  setRadioRxActive?: (active: boolean) => void;
  getOnFoot1PEyeWorldPos?: (out: THREE.Vector3, pitchRad: number) => THREE.Vector3 | null;
  resetVisorEnvSmoothers?: () => void;
  resetOnFootContactPins?: () => void;
  setQualityTier?: (tier: QualityTier, pinned?: boolean) => void;
  setLandingSceneryVisible?: (visible: boolean) => void;
  setRenderPausedFlag?: (paused: boolean) => void;
  getActiveRcsPuffCount?: () => number;
};

const BIOME_DISPLAY_NAMES: Record<TerrainBiomeId, string> = {
  aurelia_mesa: 'Mountains / Glacial River / Waterfalls',
  calypso_canyon: 'Tropical Jungle / Rain / Waterfalls',
  saturnia_spires: 'Open Ocean / Swells / Sea-Cliffs',
  hyperion_trench: 'Desert Sand Dunes / Slot Canyons',
  obsidian_caldera: 'Obsidian Caldera / Basalt Cliffs / Magma',
  aurora_fjord: 'Polar Aurora Fjord / Tabular Icebergs',
  orion_ridge: 'Twilight Slate Ridges / Glacial Crater Tarn',
  orrery_lab: 'Multi-Biome Grand Traverse',
};

const CLIMATE_DISPLAY_SUMMARY: Record<WorldClimateId, string> = {
  alpine_mountains: 'Alpine (+8°C SL • Snowline Frost)',
  tropical_jungle: 'Rainforest (+29°C • Monsoon Mist)',
  open_ocean: 'Maritime (+21°C • Ocean Spray)',
  arid_desert: 'Arid Desert (+44°C • Thermal Dust)',
  volcanic_caldera: 'Volcanic (+52°C • Geothermal Embers)',
  polar_aurora: 'Polar Aurora (-14°C • Glacial Ice)',
  twilight_ridge: 'Twilight Ridge (-2°C • Sapphire Frost)',
  grand_traverse: 'Multi-Biome (+18°C • Grand Traverse)',
};

const BIOME_SHORT_TAGS: Record<TerrainBiomeId, string> = {
  aurelia_mesa: 'ALPINE / TARN',
  calypso_canyon: 'JUNGLE / RAIN',
  saturnia_spires: 'OPEN OCEAN',
  hyperion_trench: 'DESERT DUNES',
  obsidian_caldera: 'VOLCANIC MAGMA',
  aurora_fjord: 'POLAR AURORA',
  orion_ridge: 'TWILIGHT SLATE',
  orrery_lab: 'MULTI-BIOME',
};

const WORLD_ACCENT_COLORS: Record<FlightWorld, string> = {
  calibration: '#38f8b0',
  velvet_shear: '#45e69f',
  twin_mirrors: '#38e8f2',
  grand_harmonic: '#f2bd68',
  roche_slingshot: '#a8d8ff',
  vulcan_caldera: '#ff7d40',
  borealis_fjord: '#7ee6ff',
  free_flight: '#ffd166',
};

const WORLD_SURFACE_STATUS: Record<FlightWorld, string> = {
  calibration: 'SNOW · TARN · DOCK',
  velvet_shear: 'GRASS · RIVER · DOCK',
  twin_mirrors: 'OCEAN FOIL · SAND',
  grand_harmonic: 'DUNES · SALT FLAT',
  roche_slingshot: 'SLATE · 0G SADDLE',
  vulcan_caldera: 'OBSIDIAN · SKATE',
  borealis_fjord: 'ICE · FJORD FOIL',
  free_flight: 'ALL-SURFACE READY',
};

const TIER_ACCENT_HEX: Record<CraftTierId, number> = {
  sol_drifter: 0x00f5ff,
  velvet_saucer: 0xff3ea5,
  stardust: 0xffd166,
  chronos_dart: 0x38f8b0,
};

const SECRET_SITE_ID_SET: ReadonlySet<string> = new Set<string>(SECRET_SITE_IDS);

function wrapAngleRad(angle: number): number {
  let a = (angle + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  return a + wrapAngleRad(b - a) * t;
}

function mapOnFootToPilotPose(
  ofs: Readonly<OnFootState>,
  horizSpeedMs: number,
  isCrouching = false,
  lastWallRunSide: -1 | 0 | 1 = 0,
  onFootPoseKind?: Pilot3DPoseKind | string
): Pilot3DPoseKind {
  if (ofs.swimming) return 'swimming';
  if (ofs.parkourVerb === 'skill_roll') return 'skill_roll';
  if (ofs.parkourVerb === 'stumble') return 'stumble';
  if (ofs.parkourVerb === 'wall_kick') {
    const kickSide = ofs.wallRunSide !== 0 ? ofs.wallRunSide : lastWallRunSide;
    return kickSide < 0 ? 'wall_run_left' : 'wall_run_right';
  }
  if (ofs.parkourVerb === 'horiz_wall_run_l' || ofs.wallRunSide < 0) return 'wall_run_left';
  if (ofs.parkourVerb === 'horiz_wall_run_r' || ofs.wallRunSide > 0) return 'wall_run_right';
  if (ofs.parkourVerb === 'vert_wall_climb') return 'wall_climb';
  if (
    ofs.parkourVerb === 'speed_vault' ||
    ofs.parkourVerb === 'kong_vault' ||
    ofs.parkourVerb === 'thermal_vault'
  ) {
    return 'vaulting';
  }
  if (ofs.parkourVerb === 'ledge_mantle' || ofs.ledgeGrabActive) return 'mantling';
  if (ofs.parkourVerb === 'vine_swing') return 'vine_swing';
  if (ofs.parkourVerb === 'slide' || onFootPoseKind === 'sliding') return 'sliding';
  if (
    (ofs.activeTool === 'scanner' ||
      ofs.activeTool === 'repair' ||
      ofs.activeTool === 'grapple' ||
      ofs.activeTool === 'rangefinder') &&
    horizSpeedMs < 3.5
  ) {
    return 'scanning';
  }
  if (ofs.wading) return 'wading';
  if (!ofs.grounded) return 'airborne_fall';
  if (isCrouching) return 'crouching';
  if (ofs.quickTurnTimer > 0.01) return 'turn_pivot';
  if (horizSpeedMs >= 5.5) return 'sprinting';
  if (horizSpeedMs >= 3.2) return 'jogging';
  if (horizSpeedMs >= 0.45) return 'walking';
  return 'standing_idle';
}

interface LaminarTelemetrySnapshot {
  readonly vehicleMode: VehicleMode;
  readonly worldId: string;
  readonly craftTier: CraftTierId;
  readonly pos: Vec3;
  readonly speedMs: number;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly surfaceKind: string;
  readonly foiling: boolean;
  readonly trickLabel: string;
  readonly comboCount: number;
  readonly boardingActive: boolean;
  readonly cameraMode?: CameraMode;
  readonly firstPersonOnFoot?: boolean;
  readonly chainRank?: number;
  readonly discoveredSecretsCount?: number;
  readonly vhfBlackoutActive?: boolean;
  readonly walkPhase?: number | null;
  readonly wetBootSteps?: number;
  readonly rcsPuffCount?: number;
  readonly slideActive?: boolean;
  readonly slideTriggerCount?: number;
  readonly simTime: number;
  readonly velocity: Vec3;
  readonly vehicleRoll?: number;
  readonly swimming?: boolean;
  readonly wading?: boolean;
  readonly grounded?: boolean;
  readonly activeTool?: string;
  readonly entryCorridor?: string;
  readonly onFootYaw?: number;
  readonly courseTime?: number;
  readonly oxygenSeconds?: number;
  readonly heatLoad?: number;
  readonly frostLoad?: number;
  readonly icePhase?: string;
  readonly iceLoad?: number;
  readonly grapplePhase?: string;
  readonly grappleTension?: number;
  readonly toolAimWeight?: number;
  readonly vineAngle?: number;
  readonly hydroSkipping?: boolean;
  readonly sequence?: string;
  readonly timing?: string;
  readonly pilotG?: number;
  readonly glocActive?: boolean;
  readonly mach?: number;
  readonly karmanFraction?: number;
  readonly reentryHeat?: number;
  readonly skipLift?: number;
  readonly machBoomCount?: number;
  readonly perf: ReturnType<WorldRenderer['getPerfMetrics']>;
}

interface LaminarTestHooks {
  teleportAircraft(opts: {
    pos?: Vec3;
    vel?: Vec3;
    yaw?: number;
    pitch?: number;
    roll?: number;
    quat?: { x: number; y: number; z: number; w: number };
  }): void;
  deployOnFootGrounded(opts?: { pos?: Vec3; yaw?: number; firstPerson?: boolean }): void;
  setOnFootPose(opts: {
    pos?: Vec3;
    vel?: Vec3;
    yaw?: number;
    pitch?: number;
    crouch?: boolean;
    slide?: boolean;
    parkourVerb?: ParkourVerbKind;
    grounded?: boolean;
    swimming?: boolean;
    firstPerson?: boolean;
  }): void;
  setCameraAngles(opts: {
    yawRad?: number;
    pitchRad?: number;
    rollRad?: number;
    firstPerson?: boolean;
    orbitYawOffsetRad?: number | null;
  }): void;
  setWeathering(patch: Partial<CraftWeatheringState>): void;
  setReentryState(opts: {
    heatFactor?: number;
    machNumber?: number;
    karmanFraction?: number;
    setAltitude?: boolean;
    vhfBlackout?: boolean;
  }): void;
  enterWorld(worldId: FlightWorld, mode?: LandingMode, craftId?: CraftTierId): void;
  getTelemetry(): LaminarTelemetrySnapshot & {
    weathering?: Readonly<CraftWeatheringState>;
    atlasOpen: boolean;
    hangarOpen: boolean;
    parkedCraftPos: Vec3 | null;
    parkedCraftYaw: number;
    cameraPos: Vec3;
    cameraForward: Vec3;
    cameraRoll: number;
    cameraFov: number;
    cabinBlend: number;
  };
  setQualityTier(tier: QualityTier, pinned?: boolean): void;
  setCraftTier(tier: CraftTierId): void;
}

declare global {
  interface Window {
    readonly __laminarPerf?: ReturnType<WorldRenderer['getPerfMetrics']>;
    readonly __laminarTelemetry?: LaminarTelemetrySnapshot;
    readonly __laminarTestHooks?: LaminarTestHooks;
  }
}

const FALLBACK_PLANET_META: Record<
  string,
  {
    planetName: string;
    surfaceG: string;
    biomeLabel: string;
    climateLabel: string;
    orbitLabel: string;
  }
> = {
  calibration: {
    planetName: 'AURELIA-79',
    surfaceG: '1.00g (9.8 m/s²)',
    biomeLabel: 'Mountains / Glacial River / Waterfalls',
    climateLabel: 'Alpine (+8°C SL • Snowline Frost)',
    orbitLabel: 'Ringed Gas Giant Horizon',
  },
  velvet_shear: {
    planetName: 'CALYPSO-4',
    surfaceG: '0.86g (8.4 m/s²)',
    biomeLabel: 'Tropical Jungle / Rain / Waterfalls',
    climateLabel: 'Rainforest (+29°C • Monsoon Mist)',
    orbitLabel: 'Phobos-54 (Disco Moon)',
  },
  twin_mirrors: {
    planetName: 'PELAGIA-54',
    surfaceG: '0.57g (5.6 m/s²)',
    biomeLabel: 'Open Ocean / Swells / Sea-Cliffs',
    climateLabel: 'Maritime (+21°C • Ocean Spray)',
    orbitLabel: 'Mirror-I & Mirror-II',
  },
  grand_harmonic: {
    planetName: 'SAHARA-PRIME',
    surfaceG: '1.28g (12.6 m/s²)',
    biomeLabel: 'Desert Sand Dunes / Slot Canyons',
    climateLabel: 'Arid Desert (+44°C • Thermal Dust)',
    orbitLabel: 'Chronos-79 (Singularity)',
  },
  roche_slingshot: {
    planetName: 'ORION-79 // ROCHE',
    surfaceG: '0.68g (6.7 m/s²)',
    biomeLabel: 'Alpine Peaks / Binary Gravity Wells',
    climateLabel: 'Alpine (+8°C • Tidal Zero-G Saddle)',
    orbitLabel: 'Castor-79 & Pollux-79',
  },
  vulcan_caldera: {
    planetName: 'VULCAN-79',
    surfaceG: '1.12g (11.0 m/s²)',
    biomeLabel: 'Obsidian Caldera / Basalt Cliffs / Magma',
    climateLabel: 'Volcanic (+52°C • Geothermal Embers)',
    orbitLabel: 'Geothermal Ringless Horizon',
  },
  borealis_fjord: {
    planetName: 'BOREALIS-9',
    surfaceG: '0.94g (9.2 m/s²)',
    biomeLabel: 'Polar Aurora Fjord / Tabular Icebergs',
    climateLabel: 'Polar Aurora (-14°C • Glacial Ice)',
    orbitLabel: 'Aurora Borealis Curtain',
  },
  free_flight: {
    planetName: 'GAIA-79',
    surfaceG: '0.90g (8.8 m/s²)',
    biomeLabel: 'Multi-Biome Grand Traverse',
    climateLabel: 'Multi-Biome (+18°C • Grand Traverse)',
    orbitLabel: 'Binary Gravity Planetoids',
  },
};

function getEncounterWorldSummary(enc: EncounterDefinition): {
  planetName: string;
  surfaceG: string;
  biomeLabel: string;
  climateLabel: string;
  orbitLabel: string;
} {
  const ext = enc as ExtendedEncounterDef;
  const fallback = FALLBACK_PLANET_META[enc.id] ?? {
    planetName: 'AURELIA-79',
    surfaceG: '1.00g',
    biomeLabel: 'Mountains / Glacial River / Waterfalls',
    climateLabel: 'Alpine (+8°C SL • Snowline Frost)',
    orbitLabel: 'High Orbit Clear',
  };

  const sys = ext.planetarySystem;
  const tCfg = ext.terrainConfig;
  const cCfg = ext.climateConfig;

  const planetName = sys?.planetName ?? fallback.planetName;
  const surfaceG = sys
    ? `${(sys.surfaceGravity / STANDARD_GRAVITY).toFixed(2)}g (${sys.surfaceGravity.toFixed(1)} m/s²)`
    : fallback.surfaceG;
  const biomeLabel =
    tCfg?.biome && BIOME_DISPLAY_NAMES[tCfg.biome]
      ? BIOME_DISPLAY_NAMES[tCfg.biome]
      : fallback.biomeLabel;
  const climateId = cCfg?.id ?? tCfg?.climateId;
  const climateLabel =
    climateId && CLIMATE_DISPLAY_SUMMARY[climateId]
      ? CLIMATE_DISPLAY_SUMMARY[climateId]
      : fallback.climateLabel;
  const orbitLabel =
    sys && sys.orbitingBodies.length > 0
      ? sys.orbitingBodies.map((b) => b.name).join(' & ')
      : sys?.horizonPlanet?.name ?? fallback.orbitLabel;

  return { planetName, surfaceG, biomeLabel, climateLabel, orbitLabel };
}

interface CockpitHotspotBox {
  readonly id: CockpitHotspotId;
  readonly center: THREE.Vector3;
  readonly halfExtents: THREE.Vector3;
  readonly invQuat: THREE.Quaternion;
  readonly priorityBias: number;
}

function hotspotFromSpec(spec: CockpitHotspotBoxSpec): CockpitHotspotBox {
  const euler = new THREE.Euler(spec.rotX ?? 0, spec.rotY ?? 0, spec.rotZ ?? 0, 'YXZ');
  const invQuat = new THREE.Quaternion().setFromEuler(euler).invert();
  return {
    id: spec.id,
    center: new THREE.Vector3(spec.center[0], spec.center[1], spec.center[2]),
    halfExtents: new THREE.Vector3(spec.halfSize[0], spec.halfSize[1], spec.halfSize[2]),
    invQuat,
    priorityBias: spec.priorityBias ?? 0,
  };
}

function formatBearing03(deg: number): string {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  if (norm < 10) return `00${norm}`;
  if (norm < 100) return `0${norm}`;
  return String(norm);
}

function formatLandmarkDisplayName(kind: ScenicLandmarkKind): string {
  switch (kind) {
    case 'ice_arch':
      return 'Ice Arch';
    case 'karst_bridge':
      return 'Karst Bridge';
    case 'sea_arch':
      return 'Sea Arch';
    case 'desert_arch':
      return 'Desert Arch';
    case 'observatory_dome':
      return 'Observatory Dome';
    case 'ocean_rig':
      return 'Ocean Rig';
    case 'solar_array':
      return 'Solar Array';
    case 'volcano_vent':
      return 'Volcano Vent';
    default:
      return 'Scenic Landmark';
  }
}

function isArchLandmark(kind: ScenicLandmarkKind): boolean {
  return (
    kind === 'ice_arch' ||
    kind === 'karst_bridge' ||
    kind === 'sea_arch' ||
    kind === 'desert_arch'
  );
}

class LaminarApp {
  private static readonly MAX_HEAD_YAW_RAD = (75 * Math.PI) / 180;
  private static readonly MIN_HEAD_PITCH_RAD = (-34 * Math.PI) / 180;
  private static readonly MAX_HEAD_PITCH_RAD = (45 * Math.PI) / 180;
  private static readonly HEAD_LOOK_SENSITIVITY = 0.0042;
  private static readonly ON_FOOT_MOUSE_SENSITIVITY = 0.0024;
  private static readonly ON_FOOT_KEY_TURN_RATE = 2.1;
  private static readonly ON_FOOT_NEAR_PLANE = ON_FOOT_NEAR_PLANE_M;
  private static readonly ON_FOOT_EYE_LOCAL_OFFSET_Z = -0.125;
  private static readonly ON_FOOT_EYE_PITCH_FORWARD_SHIFT_M = 0.032;

  private readonly sim = new FluidSimEngine(1979);
  private readonly flightJudge = new FlightJudge();
  private readonly jev = new JevCortexClient();
  private readonly audio = new DiscoSynthAudio();
  private readonly acousticsCtx: FlightAcousticsContext = {};
  private readonly viewportEl: HTMLElement;
  private readonly renderer: WorldRenderer;
  private readonly hud: FlightHud;
  private readonly hoverCalloutEl: HTMLDivElement;
  private readonly orchestrator: MountOrchestrator;
  private readonly speederScene: SpeederScene;
  private readonly landingScreen: LandingScreenController | null;
  private readonly fieldAtlas: FieldAtlasController | null;
  private readonly toggleAtlasBtn: HTMLButtonElement | null;

  private readonly dialog: HTMLDialogElement;
  private readonly debriefBanner: HTMLElement;
  private readonly cornerMicroStripEl: HTMLElement | null;
  private lastCornerStripHidden: boolean | null = null;
  private lastCornerStripContrast: boolean | null = null;
  private readonly openHangarBtn: HTMLButtonElement;
  private readonly toggleKneeboardBtn: HTMLButtonElement;
  private readonly closeKneeboardBtn: HTMLButtonElement;
  private readonly kneeboardEl: HTMLElement;
  private readonly kneeboardCraftTagEl: HTMLElement | null;
  private readonly launchResumeBtn: HTMLButtonElement;
  private readonly restartBtn: HTMLButtonElement;
  private readonly footerStatus: HTMLElement;

  private dossier: PlayerDossier = loadDossier();
  private currentEncounter: EncounterDefinition = ENCOUNTERS[0];
  private activeTab: 'missions' | 'hangar' | 'jev' | 'controls' = 'missions';
  private labPreviewAllCraft = false;
  private trialTier?: CraftTierId;
  private inActiveSession = false;
  private openedHangarFromLanding = false;
  private selectedLandingMode: LandingMode = 'expedition';
  private selectedLandingWorldId: FlightWorld = 'calibration';
  private lastSpeederKind: SpeederKind = 'hoverboard';
  private lastExteriorMode: Exclude<VehicleMode, 'aircraft' | 'boarding'> = 'hoverboard';
  private speederCameraMode: SpeederCameraMode = 'chase';
  private nonAircraftCameraMode: CameraMode = 'first_person';
  private onFootFirstPerson = true;
  private comfortRoll = true;
  private speederLookYaw = 0;
  private speederLookPitch = 0;
  private activeSpeederLookPointerId: number | null = null;
  private lastSpeederLookClientX = 0;
  private lastSpeederLookClientY = 0;
  private camBlendActive = false;
  private pendingSpeederFpEnter = false;
  private orbitYawOffsetRad: number | null = null;
  private rangefinderZoomBlend = 0;
  private camBlendElapsed = 0;
  private readonly columnNormal = { nx: 0, nz: 0 };
  private readonly chaseCamera = new ChaseCamera();
  private readonly boardChaseCamera = new ChaseCamera();
  private camBlendFootViewChange = false;
  private readonly camBlendOrigin: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly camBlendDuration = 0.25;
  private camBlendStartFov = 75;
  private camBlendStartRoll = 0;
  private camBlendHasQuat = false;
  private readonly camBlendStartPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly camBlendStartLookAt: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly camBlendStartQuat = new THREE.Quaternion();
  private readonly camBlendPosOut: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly camBlendLookAtOut: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly camBlendQuatOut = new THREE.Quaternion();
  private readonly camBlendTargetQuatScratch = new THREE.Quaternion();
  private readonly camBlendMatScratch = new THREE.Matrix4();
  private readonly speederEyeScratch = new THREE.Vector3();
  private speederTargetYaw = 0;
  private landingShowcaseTime = 0;
  private rafId: number | null = null;
  private disposed = false;

  private get nextTier(): CraftTierId {
    return this.trialTier ?? this.dossier.selectedTier;
  }
  private invertPitch = false; // Default: W = pitch down (push yoke forward), S = pitch up (pull back)
  private paused = true;
  private modalFrameRendered = false;
  private lastLandingSceneryVisible: boolean | null = null;
  private lastRenderPausedFlag: boolean | null = null;
  private exteriorAcousticsSignalsScratch: SimSignals | null = null;
  private readonly onFootEyeScratch = new THREE.Vector3();
  private kneeboardOpen = false;
  private atlasOpen = false;
  private atlasReturnFocus: HTMLElement | null = null;
  private kneeboardReturnFocus: HTMLElement | null = null;
  private landingReturnFocusSelectors: string[] | null = null;
  private pointerLockActive = false;
  private lastPointerLockExitMs = -Infinity;
  private activeOnFootLookPointerId: number | null = null;
  private lastOnFootLookClientX = 0;
  private lastOnFootLookClientY = 0;
  private pendingOnFootLookYaw = 0;
  private pendingOnFootLookPitch = 0;
  private pendingToolSelect: JourneymanToolKind | null = null;
  private pendingToolCycleDelta = 0;
  private pendingToolCancel = false;
  private prevOnFootInteractPressed = false;
  private prevHandheldScanPulseActive = false;
  private prevToolGrapplePhase: GrapplePhase = 'idle';
  private prevToolRepairCompleted = false;
  private prevToolRangefinderLock = false;
  private cloudBreakoutShock = 0;
  private prevRadioRxActive = false;
  private prevMachBoomCount = 0;
  private prevVhfBlackoutActive = false;
  private prevSecretCount = 0;
  private prevOnFootStepIdx = 0;
  private prevOnFootWallStepIdx = 0;
  private prevOnFootGrounded = true;
  private prevOnFootVelY = 0;
  private prevOnFootVerb: ParkourVerbKind = 'none';
  private prevOnFootSlideActive = false;
  private onFootSlideTriggerCount = 0;
  private prevRcsPosX = false;
  private prevRcsNegX = false;
  private prevRcsPosY = false;
  private prevRcsNegY = false;
  private prevRcsPosZ = false;
  private prevRcsNegZ = false;
  private prevRcsYawPos = false;
  private prevRcsYawNeg = false;
  private prevRcsRollPos = false;
  private prevRcsRollNeg = false;
  private prevRcsPitchPos = false;
  private prevRcsPitchNeg = false;
  private lastWallRunSide: -1 | 0 | 1 = 0;
  private onFootWallRunYawRad = 0;
  private onFootWallRunYawActive = false;
  private prevPilotVelValid = false;
  private prevPilotYaw = 0;
  private pilotYawRateScratch = 0;
  private prevQuickTurnActive = false;
  private onFootVaultKickPulse = 0;
  private onFootLandingImpactVy = 0;
  private wasOnFootRendered = false;
  private parkourRunActive = false;
  private parkourRunElapsedSec = 0;
  private parkourRunWaypointHit = false;
  private parkourRunWorldId: FlightWorld = 'calibration';
  private speederInterpInitialized = false;
  private hbPrevYaw = 0;
  private wsPrevYaw = 0;
  private pendingHotSwapSpeed = 0;
  private pendingHotSwapChainRank = 0;
  private pendingHotSwapYaw = 0;
  private pendingHotSwapFromMode: VehicleMode = 'aircraft';
  private readonly pendingHotSwapPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pendingHotSwapVelScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly speederHotSwapScratch: SpeederHotSwapOptions = {
    vel: { x: 0, y: 0, z: 0 },
    fromMode: 'aircraft',
    preserveFlow: true,
  };
  private readonly inputsScratch: Record<string, RawKeyState> = {};
  private readonly inputsScratchKeys: string[] = [];
  private readonly emptyRawKeysScratch: RawKeyState = createEmptyRawKeys();
  private inputsScratchDirty = false;
  private readonly aiParamsScratch: Parameters<typeof computeAiVirtualKeys>[0] = {
    enemy: undefined as unknown as AircraftState,
    enemyIndex: 0,
    player: undefined as unknown as AircraftState,
    policy: null,
    shearAltitude: 250,
    beatPhase: 0,
    isDownbeatWindow: false,
    simTime: 0,
    honorScore: 0,
    terrain: undefined,
    gravity: undefined,
  };
  private readonly boundLoop = (t: number): void => this.loop(t);
  private readonly eventsAbort = new AbortController();
  private onFootBreathHoldSec = 0;
  private lastLowO2WarnTime = -10;
  private lastTouchdownHapticTime = -10;
  private outcomeHandled = false;
  private lastManeuverSampleTime = 0;

  private readonly pressedCodes = new Set<string>();
  private readonly flightKeys = new FlightKeys();
  private pendingAntiIceToggle = false;
  private pendingCycleFlightLaw = false;
  private pendingTrimReset = false;
  private cruiseThrottleActive = false;
  private flapLatchActive = false;
  private biteTestRemaining = 0;
  private wheelTrimTimer = 0;
  private wheelTrimDir: -1 | 0 | 1 = 0;
  private wheelCalloutTimer = 0;
  private glanceYawRad = 0;
  private headLookYaw = 0;
  private headLookPitch = 0;
  private headLookTargetYaw = 0;
  private headLookTargetPitch = 0;
  private headLookLocked = false;
  private activeLookPointerId: number | null = null;
  private lastLookClientX = 0;
  private lastLookClientY = 0;
  private pointerDownClientX = 0;
  private pointerDownClientY = 0;
  private pointerDownTimeMs = 0;
  private pointerDragged = false;
  private pointerDownHotspotId: CockpitHotspotId | null = null;
  private hoveredHotspotId: CockpitHotspotId | null = null;
  private lastHoverCalloutText = '';
  private lastTutorialStep = -1;
  private lastRouteEvent = '';
  private lastSurveyCount = 0;
  private lastProcessedHonorEventTime = 0;
  private lastSlingshotRadioTime = -10;
  private lastTerrainRadioTime = -10;
  private dossierPeaksDirty = false;
  private lastPeakSaveMs = 0;
  private prevLastSkillSequence = '';
  private prevFlowChainRank = 0;
  private prevFlowChainTimer = 0;
  private karmanBreakoutArmed = true;
  private activeLandmarks: ScenicLandmarkDef[] = [];
  private accumulator = 0;
  private lastFrameMs = performance.now();
  private lastSignals: SimSignals;

  // Pre-allocated zero-GC CRT tactical context, input router, speeder/on-foot/boarding & raycast scratch structs
  private readonly inputRouterCtx: InputRouterContext = createDefaultInputRouterContext();
  private readonly inputRouteScratch: InputRouteResult = createEmptyInputRouteResult();
  private readonly inputRouteOpts: RouteKeyOptions = {};
  private readonly onFootHeadState: OnFootHeadState = createOnFootHeadState();
  private readonly onFootHeadOut: OnFootHeadOutput = createOnFootHeadOutput();
  private readonly onFootHeadInput: OnFootHeadInput = {
    speedMs: 0,
    walkPhase: 0,
    grounded: true,
    bodyYawRad: 0,
    lookYawRad: 0,
    lookPitchRad: 0,
  };
  private readonly gaitParamsScratch = createEmptyGaitParams();
  private readonly onFootInterpPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly onFootCamPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly onFootCamLookAtScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly onFootCamEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly onFootCamQuat = new THREE.Quaternion();
  private readonly transStartCamPosVec = new THREE.Vector3();
  private readonly transStartCamFwdVec = new THREE.Vector3();
  private readonly transStartCamQuatScratch = new THREE.Quaternion();
  private readonly speederCamPosVec = new THREE.Vector3();
  private readonly speederCamLookVec = new THREE.Vector3();
  private readonly speederCamMatScratch = new THREE.Matrix4();
  private readonly speederCamQuatScratch = new THREE.Quaternion();
  private readonly speederCamRollQuat = new THREE.Quaternion();
  private readonly worldUpVec = new THREE.Vector3(0, 1, 0);
  private readonly localFwdVec = new THREE.Vector3(0, 0, -1);
  private readonly prevPilotVelScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pilotAccelScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pilotWindScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pilotToolAnchorScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pilotIkAimTargetScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly visorTelemetryScratch: LocomotionVisorTelemetry = {
    mode: 'aircraft',
    cameraMode: 'first_person',
    speedMps: 0,
    flowMeter: 0,
    flowSpeed: 0,
    chainRank: 0,
    chainTimer: 0,
    parkourVerb: 'none',
    surfaceKind: 'rock',
    grounded: true,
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
  private readonly onFootPilotParamsScratch: Pilot3DPoseParams = {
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
  };
  private readonly pilotLocomotionCtxScratch: PilotLocomotionContext = {
    surfaceGravity: STANDARD_GRAVITY,
    wind: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    forwardSpeedMps: 0,
    lateralSpeedMps: 0,
    yawRad: 0,
    yawRateRadSec: 0,
    grounded: true,
    slopeDeg: 0,
    slopeSideSign: 1,
    slopeUpDirLocalX: 0,
    slopeUpDirLocalZ: 0,
    dustIntensity: 0,
    ashIntensity: 0,
    tempC: 15,
    airDensity: 1.225,
    flowRatio: 0,
    landingImpulseVy: 0,
    quickTurnTriggered: false,
    pivotDirectionSign: 1,
    activeTool: 'none',
    scanPulse: 0,
    scannerPulseRadiusM: 0,
    eyePitchRad: 0,
    grappleLatched: false,
    repairActive: false,
    repairProgress: 0,
    toolAnchorWorldPos: null,
    pilotWorldPos: { x: 0, y: 0, z: 0 },
    ikAimTarget: null,
    ikAimWeight: 0,
    wallNormalX: 0,
    wallNormalZ: 0,
    wallDirX: 0,
    wallDirZ: 0,
    wallFaceX: 0,
    wallFaceZ: 0,
  };
  private readonly footprintStampScratch: FootprintStampInput = {
    x: 0,
    y: 0,
    z: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    headingRad: 0,
    surface: 'rock',
    side: -1,
    wetStep: false,
    intensity: 1,
    lateralOffsetM: 0.11,
  };
  private readonly journeymanAudioScratch: JourneymanAudioState = {};
  private readonly onFootHudScratch: OnFootHudData = { mode: 'aircraft' };
  private readonly spaceHudScratch: SpaceDynamicsHudData = { mode: 'aircraft' };
  private readonly reentryPlasmaScratch: ReentryPlasmaInput = { heatFactor: 0 };
  private readonly horizonParamsScratch: CurvedHorizonParams = createCurvedHorizonParams();
  private readonly expeditionHorizonScratch: ExpeditionHorizonParams = {};
  private readonly hbPrevPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly wsPrevPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly hbInterpPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly wsInterpPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly onFootInputScratch: OnFootControlInputExt = {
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
    toolSelect: null,
    toolCycleDelta: 0,
    toolCancel: false,
  };
  private readonly hbRenderScratch: HoverboardState = createHoverboardState();
  private readonly wsRenderScratch: WindsurfState = createWindsurfState();
  private readonly crtRivalsScratch: AircraftState[] = [];
  private readonly crtWindVecScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly crtTacticalCtx: CrtTacticalContext;
  private readonly speederInputScratch: SpeederControlInput = createEmptySpeederControl();
  private readonly speederCamOut: SpeederSceneCameraOut = {
    active: false,
    pos: { x: 0, y: 0, z: 0 },
    lookAt: { x: 0, y: 0, z: 0 },
    fovDeg: 64,
  };
  private readonly speederUpdateParams: SpeederSceneUpdateParams;
  private readonly speederHudScratch: SpeederHudData = {
    mode: 'aircraft',
    speedMs: 0,
    surfaceKind: 'rock',
    clearanceM: 0,
    boostCharge: 1,
    boostLevel: 0,
  };
  private readonly surfaceSampleScratch: SurfaceMaterialSample = createEmptySurfaceSample();
  private readonly waterWindScratch = createEmptyWaterSample();
  private readonly parkedCraftPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly speederTargetPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly landingCamPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly landingCamLookAtScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly windDirScratch: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly hotspotsByTier: Record<CraftTierId, CockpitHotspotBox[]>;
  private readonly t1FlapHotspot: CockpitHotspotBox;
  private readonly t3Gyro = hotspotFromSpec({
    id: 'throttle',
    center: [-0.316, -0.22, -0.42],
    halfSize: [CORE_HALF_SIZE[0], CORE_HALF_SIZE[1], CORE_HALF_SIZE[2]],
  });
  private readonly rayOriginScratch = new THREE.Vector3();
  private readonly rayDirScratch = new THREE.Vector3();
  private readonly rayLocalOrigScratch = new THREE.Vector3();
  private readonly rayLocalDirScratch = new THREE.Vector3();

  constructor() {
    const viewport = document.getElementById('viewport')!;
    const hudRoot = document.getElementById('hud-root')!;
    const landingRoot = document.getElementById('landing-root');
    this.viewportEl = viewport;
    this.dialog = document.getElementById('hangar-dialog') as HTMLDialogElement;
    this.debriefBanner = document.getElementById('debrief-banner')!;
    this.cornerMicroStripEl = document.getElementById('corner-micro-strip');
    this.openHangarBtn = document.getElementById('open-hangar-btn') as HTMLButtonElement;
    this.toggleKneeboardBtn = document.getElementById('toggle-kneeboard-btn') as HTMLButtonElement;
    this.toggleAtlasBtn = document.getElementById('toggle-atlas-btn') as HTMLButtonElement | null;
    this.closeKneeboardBtn = document.getElementById('close-kneeboard-btn') as HTMLButtonElement;
    this.kneeboardEl = document.getElementById('pilot-kneeboard')!;
    this.kneeboardCraftTagEl = document.getElementById('kneeboard-craft-tag');
    this.launchResumeBtn = document.getElementById('btn-launch-resume') as HTMLButtonElement;
    this.restartBtn = document.getElementById('btn-restart-flight') as HTMLButtonElement;
    this.footerStatus = document.getElementById('footer-status')!;

    this.crtTacticalCtx = {
      landmarks: [],
      thermals: [],
      rings: [],
      rivals: this.crtRivalsScratch,
      orbitingBodies: [],
      windVec: this.crtWindVecScratch,
      surfaceGravity: STANDARD_GRAVITY,
      planetName: 'AURELIA-79',
      biteTestRemaining: 0,
      cruiseThrottleActive: false,
      flapLatchActive: false,
    };

    const { hotspotsByTier, t1FlapHotspot } = this.buildCockpitHotspots();
    this.hotspotsByTier = hotspotsByTier;
    this.t1FlapHotspot = t1FlapHotspot;

    this.renderer = new WorldRenderer(viewport);
    this.hud = new FlightHud(hudRoot);
    this.hoverCalloutEl = this.createCockpitHoverCallout(hudRoot);

    this.orchestrator = createMountOrchestrator('aircraft');
    this.speederScene = createSpeederScene();
    this.renderer.getExternalMountRoot().add(this.speederScene.root);
    this.renderer.attachSpeederScene?.(this.speederScene);

    const appRoot = document.getElementById('app') ?? document.body;
    let atlasMount = document.getElementById('field-atlas');
    if (!atlasMount) {
      atlasMount = document.createElement('div');
      atlasMount.id = 'field-atlas';
      appRoot.appendChild(atlasMount);
    }
    this.fieldAtlas = createFieldAtlas(atlasMount, {
      scannerVisible: false,
      keyTarget: new EventTarget(),
      onClose: () => {
        if (this.atlasOpen) {
          this.setAtlasOpen(false);
        }
      },
    });
    this.sim.setDiscoveredSecrets(this.dossier.atlas?.secrets ?? []);
    this.prevSecretCount = this.sim.getDiscoveredSecrets().size;
    this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
    this.renderer.setFirstPersonPilot?.(false);

    this.speederUpdateParams = {
      mode: 'aircraft',
      transition: this.orchestrator.state,
      parkedCraftVisual: null,
      parkedCraftPos: this.orchestrator.state.parkedCraftPos,
      parkedCraftYaw: 0,
      parkedOnWater: false,
      hoverboard: this.sim.getHoverboardState(),
      windsurf: this.sim.getWindsurfState(),
      hoverDeployAlpha: 0,
      windsurfRigRaiseAlpha: 0,
      magFlashPulse: 0,
      tierAccentHex: TIER_ACCENT_HEX[this.dossier.selectedTier],
      propRuntime: this.sim.getSpeederPropRuntime(),
      biome: this.sim.terrain.config.biome,
      terrain: this.sim.terrain,
      climate: this.sim.climate.config,
      docks: this.sim.getLandingDocks(),
      cameraMode: this.speederCameraMode,
      dt: FIXED_DT,
      simTime: 0,
      agsmActive: false,
    };

    this.landingScreen = landingRoot
      ? createLandingScreen(landingRoot, {
          onLaunch: (mode, worldId, craftId) => this.handleLandingLaunch(mode, worldId, craftId),
          onSelectMode: (mode) => this.handleLandingSelectMode(mode),
          onSelectWorld: (worldId) => this.handleLandingSelectWorld(worldId),
          onSelectCraft: (craftId) => this.handleLandingSelectCraft(craftId),
          onToggleLabUnlock: (enabled) => this.handleLandingToggleLabUnlock(enabled),
          onOpenHangar: (tab) => this.handleLandingOpenHangar(tab),
        })
      : null;

    this.installReadOnlyTelemetryGetters();

    this.lastSignals = { ...this.sim.step({}, FIXED_DT) };
    this.loadEncounter(
      this.landingScreen ? region(this.selectedLandingWorldId) : ENCOUNTERS[0],
      true,
      Boolean(this.landingScreen)
    );

    this.bindEvents();
    this.renderDialogUI();
    void this.jev.checkServerStatus().then(() => this.renderDialogUI());

    if (this.landingScreen) {
      this.syncLandingScreenState();
      this.renderer.setCockpitVisible(false);
      this.renderer.setVisorVisible?.(false);
      this.hud.updateSpeederHud(null);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(true);
      this.landingScreen.show(true);
      this.syncLandingSceneryVisibility(true);
      this.syncCornerMicroStrip(true, false);
      this.applyLandingShowcaseCamera(0);
    } else {
      this.openHangar();
    }

    this.rafId = requestAnimationFrame(this.boundLoop);
  }

  private syncLandingSceneryVisibility(onLanding: boolean): void {
    const vModeForFrame = this.sim.getVehicleMode();
    const visible = !onLanding && vModeForFrame === 'aircraft';
    if (this.lastLandingSceneryVisible === visible) return;
    this.lastLandingSceneryVisible = visible;
    (this.renderer as ExtendedWorldRenderer).setLandingSceneryVisible?.(visible);
  }

  private sampleParkourDeckSupport(
    x: number,
    yHint: number,
    z: number,
    maxAboveM = 2.5
  ): number | null {
    const hit = this.sim.findSupportingParkourPieceAt(x, yHint, z, maxAboveM);
    if (hit) {
      if (hit.extraObbs.length > 0) {
        let bestTop = hit.deckY;
        let bestDy = Infinity;
        for (let i = 0; i < hit.extraObbs.length; i++) {
          const obb = hit.extraObbs[i];
          const relX = x - obb.cx;
          const relZ = z - obb.cz;
          const lx = relX * obb.rx + relZ * obb.rz;
          const lz = relX * obb.fx + relZ * obb.fz;
          if (onFootprint(obb, lx, lz, .34)) {
            const topY = obb.cy + obb.hy;
            const dy = Math.abs(yHint - topY);
            if (dy < bestDy) {
              bestDy = dy;
              bestTop = topY;
            }
          }
        }
        return bestTop;
      }
      return hit.obb.cy + hit.obb.hy;
    }

    return null;
  }

  private sampleCraftParkingSurface(
    x: number,
    yHint: number,
    z: number,
    outSample: SurfaceMaterialSample,
    maxAboveM = 2.5
  ): { y: number; onWater: boolean; onDeck: boolean } {
    sampleSurfaceMaterial(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      this.sim.climate.config,
      this.sim.getLandingDocks(),
      x,
      z,
      this.sim.simTime,
      outSample
    );
    const deckTopY = this.sampleParkourDeckSupport(x, yHint, z, maxAboveM);
    if (deckTopY !== null && deckTopY >= outSample.effectiveSurfaceY - 0.25) {
      return { y: deckTopY, onWater: false, onDeck: true };
    }
    return {
      y: outSample.effectiveSurfaceY,
      onWater: outSample.isOverWater && outSample.kind !== 'dock',
      onDeck: false,
    };
  }

  private sampleSupportDeckInfo(
    x: number,
    yHint: number,
    z: number,
    maxAboveM = 2.5
  ): { topY: number; widthM: number; lengthM: number } | null {
    let bestTop: number | null = null;
    let bestWidth = 0;
    let bestLength = 0;
    let bestDelta = maxAboveM;
    const docks = this.sim.getLandingDocks();
    for (let i = 0; i < docks.length; i++) {
      const d = docks[i];
      const sinD = Math.sin(d.yawRad);
      const cosD = Math.cos(d.yawRad);
      const dx = x - d.pos.x;
      const dz = z - d.pos.z;
      const along = dx * sinD + dz * cosD;
      const across = dx * cosD - dz * sinD;
      if (
        Math.abs(along) <= d.lengthM * 0.5 + 0.34 &&
        Math.abs(across) <= d.widthM * 0.5 + 0.34
      ) {
        const dy = Math.abs(yHint - d.deckY);
        if (dy <= bestDelta) {
          bestDelta = dy;
          bestTop = d.deckY;
          bestWidth = d.widthM;
          bestLength = d.lengthM;
        }
      }
    }
    const pieces = this.sim.getParkourPhysicsPieces();
    if (pieces && pieces.length > 0) {
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent' || p.kind === 'springboard') {
          continue;
        }
        const obbCount = p.extraObbs.length > 0 ? p.extraObbs.length : 1;
        for (let j = 0; j < obbCount; j++) {
          const obb = p.extraObbs.length > 0 ? p.extraObbs[j] : p.obb;
          const relX = x - obb.cx;
          const relZ = z - obb.cz;
          const lx = relX * obb.rx + relZ * obb.rz;
          const lz = relX * obb.fx + relZ * obb.fz;
          if (onFootprint(obb, lx, lz, .34)) {
            const topY = obb.cy + obb.hy;
            const dy = Math.abs(yHint - topY);
            if (dy <= bestDelta) {
              bestDelta = dy;
              bestTop = topY;
              bestWidth = Math.min(obb.hx, obb.hz) * 2;
              bestLength = Math.max(obb.hx, obb.hz) * 2;
            }
          }
        }
      }
    }
    return bestTop !== null ? { topY: bestTop, widthM: bestWidth, lengthM: bestLength } : null;
  }

  private static readonly CRAFT_HALF_EXTENTS: Record<
    CraftTierId,
    {
      readonly halfSpan: number;
      readonly halfLength: number;
      readonly foreLength: number;
      readonly aftLength: number;
    }
  > = {
    chronos_dart: { halfSpan: 5.20, halfLength: 6.33, foreLength: 6.33, aftLength: 5.38 },
    stardust: { halfSpan: 4.90, halfLength: 5.40, foreLength: 5.40, aftLength: 5.40 },
    velvet_saucer: { halfSpan: 4.70, halfLength: 4.85, foreLength: 4.85, aftLength: 4.85 },
    sol_drifter: { halfSpan: 5.55, halfLength: 5.20, foreLength: 5.20, aftLength: 5.20 },
  };

  private getCraftHalfExtents(
    tierOverride?: CraftTierId
  ): {
    readonly halfSpan: number;
    readonly halfLength: number;
    readonly foreLength: number;
    readonly aftLength: number;
  } {
    const tier =
      tierOverride ?? this.sim.getPlayer()?.tier ?? this.orchestrator.state.craftTier ?? this.nextTier;
    return LaminarApp.CRAFT_HALF_EXTENTS[tier];
  }

  private getCraftHalfSpan(): number {
    return this.getCraftHalfExtents().halfSpan;
  }

  private isNearVineAnchor(x: number, z: number, radiusM = 14): boolean {
    const pieces = this.sim.getParkourPhysicsPieces();
    if (!pieces || pieces.length === 0) return false;
    const rSq = radiusM * radiusM;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind !== 'vine_anchor') continue;
      const dx = p.obb.cx - x;
      const dz = p.obb.cz - z;
      if (dx * dx + dz * dz <= rSq) return true;
    }
    return false;
  }

  private pickSafeLateralWaterFloat(
    fxPos: number,
    fzPos: number,
    fwdX: number,
    fwdZ: number,
    rightX: number,
    rightZ: number,
    out: Vec3
  ): void {
    const safeRightX = fxPos + rightX * 14.5;
    const safeRightZ = fzPos + rightZ * 14.5;
    const safeLeftX = fxPos - rightX * 14.5;
    const safeLeftZ = fzPos - rightZ * 14.5;
    if (!this.isNearVineAnchor(safeRightX, safeRightZ, 14)) {
      out.x = safeRightX;
      out.z = safeRightZ;
    } else if (!this.isNearVineAnchor(safeLeftX, safeLeftZ, 14)) {
      out.x = safeLeftX;
      out.z = safeLeftZ;
    } else {
      out.x = fxPos - fwdX * 15.0;
      out.z = fzPos - fwdZ * 15.0;
    }
  }

  private reclampParkedCraftLateral(
    pPos: Vec3,
    yHint: number,
    maxAboveM = 2.5,
    yawOverride?: number
  ): void {
    const { halfSpan, foreLength, aftLength } = this.getCraftHalfExtents();
    const craftYaw = yawOverride ?? this.orchestrator.state.parkedCraftYaw;
    const cfx = -Math.sin(craftYaw);
    const cfz = -Math.cos(craftYaw);
    const docks = this.sim.getLandingDocks();
    for (let i = 0; i < docks.length; i++) {
      const d = docks[i];
      const sinD = Math.sin(d.yawRad);
      const cosD = Math.cos(d.yawRad);
      const dx = pPos.x - d.pos.x;
      const dz = pPos.z - d.pos.z;
      const along = dx * sinD + dz * cosD;
      const across = dx * cosD - dz * sinD;
      if (
        Math.abs(along) <= d.lengthM * 0.5 + 0.34 &&
        Math.abs(across) <= d.widthM * 0.5 + 0.34 &&
        Math.abs(yHint - d.deckY) <= maxAboveM
      ) {
        const maxLat =
          d.widthM <= 8 ? 0 : Math.min(3.6, Math.max(0, d.widthM * 0.5 - halfSpan - 0.40));
        const clampedAcross = clamp(across, -maxLat, maxLat);
        if (clampedAcross !== across) {
          const delta = clampedAcross - across;
          pPos.x += cosD * delta;
          pPos.z -= sinD * delta;
        }
        if (d.lengthM >= foreLength + aftLength + 0.80) {
          const fwdDot = cfx * sinD + cfz * cosD;
          const posExt = fwdDot >= 0 ? foreLength : aftLength;
          const negExt = fwdDot >= 0 ? aftLength : foreLength;
          const halfLong = d.lengthM * 0.5;
          const minBound = -(halfLong - negExt - 0.40);
          const maxBound = halfLong - posExt - 0.40;
          const clampedAlong = clamp(
            along,
            Math.min(minBound, maxBound),
            Math.max(minBound, maxBound)
          );
          if (clampedAlong !== along) {
            const delta = clampedAlong - along;
            pPos.x += sinD * delta;
            pPos.z += cosD * delta;
          }
        }
        return;
      }
    }
    const pieces =
      typeof this.sim.getParkourPhysicsPieces === 'function'
        ? this.sim.getParkourPhysicsPieces()
        : this.sim.getParkourCourse()?.pieces;
    if (!pieces || pieces.length === 0) return;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent' || p.kind === 'springboard') {
        continue;
      }
      const obbCount = p.extraObbs.length > 0 ? p.extraObbs.length : 1;
      for (let j = 0; j < obbCount; j++) {
        const obb = p.extraObbs.length > 0 ? p.extraObbs[j] : p.obb;
        const relX = pPos.x - obb.cx;
        const relZ = pPos.z - obb.cz;
        const lx = relX * obb.rx + relZ * obb.rz;
        const lz = relX * obb.fx + relZ * obb.fz;
        const topY = obb.cy + obb.hy;
        if (
          onFootprint(obb, lx, lz, .34) &&
          Math.abs(yHint - topY) <= maxAboveM
        ) {
          const widthM = Math.min(obb.hx, obb.hz) * 2;
          if (obb.hx <= obb.hz) {
            const maxLat =
              widthM <= 8 ? 0 : Math.min(3.6, Math.max(0, obb.hx - halfSpan - 0.40));
            const clampedLx = clamp(lx, -maxLat, maxLat);
            if (clampedLx !== lx) {
              const delta = clampedLx - lx;
              pPos.x += obb.rx * delta;
              pPos.z += obb.rz * delta;
            }
            if (obb.hz * 2 >= foreLength + aftLength + 0.80) {
              const fwdDot = cfx * obb.fx + cfz * obb.fz;
              const posExt = fwdDot >= 0 ? foreLength : aftLength;
              const negExt = fwdDot >= 0 ? aftLength : foreLength;
              const minBound = -(obb.hz - negExt - 0.40);
              const maxBound = obb.hz - posExt - 0.40;
              const clampedLz = clamp(
                lz,
                Math.min(minBound, maxBound),
                Math.max(minBound, maxBound)
              );
              if (clampedLz !== lz) {
                const delta = clampedLz - lz;
                pPos.x += obb.fx * delta;
                pPos.z += obb.fz * delta;
              }
            }
          } else {
            const maxLat =
              widthM <= 8 ? 0 : Math.min(3.6, Math.max(0, obb.hz - halfSpan - 0.40));
            const clampedLz = clamp(lz, -maxLat, maxLat);
            if (clampedLz !== lz) {
              const delta = clampedLz - lz;
              pPos.x += obb.fx * delta;
              pPos.z += obb.fz * delta;
            }
            if (obb.hx * 2 >= foreLength + aftLength + 0.80) {
              const fwdDot = cfx * obb.rx + cfz * obb.rz;
              const posExt = fwdDot >= 0 ? foreLength : aftLength;
              const negExt = fwdDot >= 0 ? aftLength : foreLength;
              const minBound = -(obb.hx - negExt - 0.40);
              const maxBound = obb.hx - posExt - 0.40;
              const clampedLx = clamp(
                lx,
                Math.min(minBound, maxBound),
                Math.max(minBound, maxBound)
              );
              if (clampedLx !== lx) {
                const delta = clampedLx - lx;
                pPos.x += obb.rx * delta;
                pPos.z += obb.rz * delta;
              }
            }
          }
          return;
        }
      }
    }
  }

  private resetLoadHistoryForPlayer(player: AircraftState): void {
    const history = loadHistory(player.controls, player.flight);
    if (history) {
      history.count = 0;
      history.head = 0;
    }
  }

  private setInputScratch(id: string, state: RawKeyState): void {
    if (this.inputsScratch[id] === undefined) {
      this.inputsScratchKeys.push(id);
    }
    this.inputsScratch[id] = state;
  }

  private clearInputsScratch(): void {
    if (!this.inputsScratchDirty) return;
    const keys = this.inputsScratchKeys;
    for (let i = 0; i < keys.length; i++) {
      this.inputsScratch[keys[i]] = this.emptyRawKeysScratch;
    }
    this.inputsScratchDirty = false;
  }

  private isCraftFootprintSupported(
    cx: number,
    yHint: number,
    cz: number,
    yaw: number,
    centerY: number,
    outSample: SurfaceMaterialSample,
    halfExtent?: number,
    halfLength?: number
  ): boolean {
    const ext = this.getCraftHalfExtents();
    const hSpan = halfExtent ?? ext.halfSpan;
    const hLen = halfLength ?? (halfExtent !== undefined ? halfExtent : ext.halfLength);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    for (let sx = -1; sx <= 1; sx += 2) {
      for (let sz = -1; sz <= 1; sz += 2) {
        const px = cx + rx * (sx * hSpan) + fx * (sz * hLen);
        const pz = cz + rz * (sx * hSpan) + fz * (sz * hLen);
        const corner = this.sampleCraftParkingSurface(px, yHint, pz, outSample);
        if (corner.onWater || Math.abs(corner.y - centerY) > 1.25) {
          return false;
        }
      }
    }
    return true;
  }

  private resolveSpeederHudSurfaceKind(
    pos: Vec3,
    clearanceM: number,
    rawKind: SurfaceMaterialSample['kind']
  ): SurfaceMaterialSample['kind'] {
    if (rawKind !== 'water') return rawKind;
    const footY = pos.y - Math.max(0, clearanceM);
    const activeWaterY = this.sim.terrain.waterHeightAt(pos.x, pos.z);
    const deckTopY = this.sampleParkourDeckSupport(pos.x, footY, pos.z, 2.5);
    if (deckTopY !== null && (activeWaterY <= -900 || deckTopY >= activeWaterY - 0.1)) {
      return 'dock';
    }
    const docks = this.sim.getLandingDocks();
    for (let i = 0; i < docks.length; i++) {
      const d = docks[i];
      const sinD = Math.sin(d.yawRad);
      const cosD = Math.cos(d.yawRad);
      const dx = pos.x - d.pos.x;
      const dz = pos.z - d.pos.z;
      const along = dx * sinD + dz * cosD;
      const across = dx * cosD - dz * sinD;
      if (
        Math.abs(along) <= d.lengthM * 0.5 &&
        Math.abs(across) <= d.widthM * 0.5 &&
        footY >= d.deckY - 0.35 &&
        (activeWaterY <= -900 || d.deckY >= activeWaterY - 0.15)
      ) {
        return 'dock';
      }
    }
    return rawKind;
  }

  private pushOut1PCameraFromParkourWalls(pos: Vec3): void {
    const pieces = this.sim.getParkourPhysicsPieces();
    if (!pieces || pieces.length === 0) return;
    const pilot = this.sim.getOnFootState();
    const minClear = 0.24; // >= 0.22m clearance against steep -82° lookdown and walls
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent' || p.kind === 'springboard') {
        continue;
      }
      const obbCount = p.extraObbs.length > 0 ? p.extraObbs.length : 1;
      for (let j = 0; j < obbCount; j++) {
        const obb = p.extraObbs.length > 0 ? p.extraObbs[j] : p.obb;
        const bottomY = obb.cy - obb.hy;
        const minY = bottomY - minClear;
        const maxY = obb.cy + obb.hy + minClear;
        if (pos.y < minY || pos.y > maxY) continue;
        const relX = pos.x - obb.cx;
        const relZ = pos.z - obb.cz;
        const lx = relX * obb.rx + relZ * obb.rz;
        const lz = relX * obb.fx + relZ * obb.fz;
        const penX = obb.hx + minClear - Math.abs(lx);
        const penZ = obb.hz + minClear - Math.abs(lz);
        if (penX <= 0 || penZ <= 0) continue;
        const topY = obb.cy + obb.hy;
        const pen = obb.profile
          ? minClear - columnDistance(obb.profile, lx, lz, this.columnNormal)
          : Math.min(penX, penZ);
        if (pen <= 0) continue;
        // Choose the underside from the swimmer's position. The shortest lateral
        // escape can otherwise leave the lens metres behind a pilot under a floe.
        if (pilot.swimming && this.sim.getVehicleMode() === 'on_foot' && pilot.pos.y < bottomY) {
          pos.y = minY;
        } else if (pos.y >= topY - 0.25 && topY + minClear - pos.y < pen) {
          pos.y = topY + minClear;
        } else if (obb.profile) {
          const { nx, nz } = this.columnNormal;
          pos.x += (obb.rx * nx + obb.fx * nz) * pen;
          pos.z += (obb.rz * nx + obb.fz * nz) * pen;
        } else if (penX <= penZ) {
          const signX = lx >= 0 ? 1 : -1;
          pos.x += obb.rx * signX * penX;
          pos.z += obb.rz * signX * penX;
        } else {
          const signZ = lz >= 0 ? 1 : -1;
          pos.x += obb.fx * signZ * penZ;
          pos.z += obb.fz * signZ * penZ;
        }
      }
    }
  }

  private pushOut1PCameraFromParkedCraft(pos: Vec3): void {
    const fp = this.sim.getParkedCraftFootprint();
    if (!fp.active || fp.exclR <= 0) return;
    if (pos.y > fp.y + 3.2 || pos.y < fp.y - 2.0) return;
    const rx = Math.cos(fp.yaw);
    const rz = -Math.sin(fp.yaw);
    const fx = -Math.sin(fp.yaw);
    const fz = -Math.cos(fp.yaw);
    const dx = pos.x - fp.x;
    const dz = pos.z - fp.z;
    const localRight = dx * rx + dz * rz;
    const localFwd = dx * fx + dz * fz;
    const foreSeg = Math.max(0, fp.foreLength - fp.exclR);
    const aftSeg = Math.max(0, fp.aftLength - fp.exclR);
    const clampedFwd = clamp(localFwd, -aftSeg, foreSeg);
    const relRight = localRight;
    const relFwd = localFwd - clampedFwd;
    const distSq = relRight * relRight + relFwd * relFwd;
    if (distSq >= fp.exclR * fp.exclR) return;
    let nRight: number;
    let nFwd: number;
    if (distSq > 1e-8) {
      const invD = 1 / Math.sqrt(distSq);
      nRight = relRight * invD;
      nFwd = relFwd * invD;
    } else {
      nRight = 1;
      nFwd = 0;
    }
    const pushRight = nRight * fp.exclR;
    const pushFwd = clampedFwd + nFwd * fp.exclR;
    pos.x = fp.x + rx * pushRight + fx * pushFwd;
    pos.z = fp.z + rz * pushRight + fz * pushFwd;
  }

  private clear3PCameraFromParkedCraft(pos: Vec3): void {
    const fp = this.sim.getParkedCraftFootprint();
    if (!fp.active || fp.exclR <= 0) return;
    const body = this.sim.getOnFootState();
    const lift = body.swimming ? swimCraftLift(pos, this.onFootInterpPos, body.waterHeight, fp) : 1;
    if (pos.y >= fp.y + 4.2 || pos.y < fp.y - 2.0) return;
    const rx = Math.cos(fp.yaw);
    const rz = -Math.sin(fp.yaw);
    const fx = -Math.sin(fp.yaw);
    const fz = -Math.cos(fp.yaw);
    const dx = pos.x - fp.x;
    const dz = pos.z - fp.z;
    const localRight = dx * rx + dz * rz;
    const localFwd = dx * fx + dz * fz;
    const foreSeg = Math.max(0, fp.foreLength - fp.exclR);
    const aftSeg = Math.max(0, fp.aftLength - fp.exclR);
    const clampedFwd = clamp(localFwd, -aftSeg, foreSeg);
    const relRight = localRight;
    const relFwd = localFwd - clampedFwd;
    const distSq = relRight * relRight + relFwd * relFwd;
    const innerClear = fp.exclR + 0.6;
    const outerClear = fp.exclR + 2.8;
    if (distSq >= outerClear * outerClear) return;
    const dist = Math.sqrt(distSq);
    const u = clamp((dist - innerClear) / (outerClear - innerClear), 0, 1);
    const liftBlend = 1 - u * u * (3 - 2 * u);
    const targetY = pos.y + (fp.y + 4.2 - pos.y) * liftBlend * lift;
    if (targetY > pos.y) {
      pos.y = targetY;
    }
    if (dist < fp.exclR && pos.y < fp.y + 3.6) {
      let nRight: number;
      let nFwd: number;
      if (distSq > 1e-8) {
        const invD = 1 / dist;
        nRight = relRight * invD;
        nFwd = relFwd * invD;
      } else {
        nRight = 1;
        nFwd = 0;
      }
      const vFade = clamp((fp.y + 3.6 - pos.y) / 1.4, 0, 1);
      const smoothFade = vFade * vFade * (3 - 2 * vFade);
      const pushDist = dist + (fp.exclR - dist) * smoothFade;
      const pushRight = nRight * pushDist;
      const pushFwd = clampedFwd + nFwd * pushDist;
      pos.x = fp.x + rx * pushRight + fx * pushFwd;
      pos.z = fp.z + rz * pushRight + fz * pushFwd;
    }
  }

  private cameraSubject(): Vec3 {
    const mode = this.sim.getVehicleMode();
    if (mode === 'on_foot') return this.sim.getOnFootState().pos;
    if (mode === 'windsurf') return this.sim.getWindsurfState().pos;
    return this.sim.getHoverboardState().pos;
  }

  private beginCameraModeBlend(startRoll = 0, changingFootView = false): void {
    this.camBlendFootViewChange = changingFootView;
    const anchor = this.cameraSubject();
    this.camBlendOrigin.x = anchor.x;
    this.camBlendOrigin.y = anchor.y;
    this.camBlendOrigin.z = anchor.z;
    const cam = this.renderer.camera;
    cam.updateMatrixWorld(true);
    cam.getWorldPosition(this.transStartCamPosVec);
    cam.getWorldQuaternion(this.camBlendStartQuat);
    this.transStartCamFwdVec.set(0, 0, -1).applyQuaternion(this.camBlendStartQuat);
    this.camBlendStartPos.x = this.transStartCamPosVec.x;
    this.camBlendStartPos.y = this.transStartCamPosVec.y;
    this.camBlendStartPos.z = this.transStartCamPosVec.z;
    this.camBlendStartLookAt.x = this.camBlendStartPos.x + this.transStartCamFwdVec.x * 10;
    this.camBlendStartLookAt.y = this.camBlendStartPos.y + this.transStartCamFwdVec.y * 10;
    this.camBlendStartLookAt.z = this.camBlendStartPos.z + this.transStartCamFwdVec.z * 10;
    this.camBlendStartFov = Number.isFinite(cam.fov) ? cam.fov : 75;
    this.camBlendStartRoll = Number.isFinite(startRoll) ? startRoll : 0;
    this.camBlendHasQuat = true;
    this.camBlendElapsed = 0;
    this.camBlendActive = true;
    this.pendingSpeederFpEnter = false;
  }

  private applyCameraBlendAndOverride(
    targetPos: Vec3,
    targetLookAt: Vec3,
    targetFov: number,
    targetRoll: number,
    targetQuat: THREE.Quaternion | undefined,
    nearPlane: number,
    dt: number
  ): void {
    if (!this.camBlendActive) {
      if (this.pendingSpeederFpEnter) {
        this.pendingSpeederFpEnter = false;
        this.speederScene.setFirstPersonMode?.(true);
        this.renderer.setFirstPersonPilot?.(true);
        this.renderer.setVisorVisible?.(true);
      }
      this.renderer.setExternalCameraOverride(
        true,
        targetPos,
        targetLookAt,
        targetFov,
        targetRoll,
        targetQuat,
        nearPlane
      );
      return;
    }
    this.camBlendElapsed += Math.max(0, dt);
    const t = clamp(this.camBlendElapsed / this.camBlendDuration, 0, 1);
    if (this.pendingSpeederFpEnter && t >= 0.78) {
      this.pendingSpeederFpEnter = false;
      this.speederScene.setFirstPersonMode?.(true);
      this.renderer.setFirstPersonPilot?.(true);
      this.renderer.setVisorVisible?.(true);
    }
    const s = t * t * (3 - 2 * t);
    // Move both ends of the blend with the rider. At 40 m/s, interpolating
    // from a fixed world point would pull a first-person camera metres back.
    const anchor = this.cameraSubject();
    const dx = anchor.x - this.camBlendOrigin.x;
    const dy = anchor.y - this.camBlendOrigin.y;
    const dz = anchor.z - this.camBlendOrigin.z;
    const r = 1 - s;
    const arc = this.camBlendFootViewChange ? 2.6 * s * r : 0;
    this.camBlendPosOut.x = (this.camBlendStartPos.x + dx) * r + targetPos.x * s;
    this.camBlendPosOut.y = (this.camBlendStartPos.y + dy) * r + targetPos.y * s + arc;
    this.camBlendPosOut.z = (this.camBlendStartPos.z + dz) * r + targetPos.z * s;
    if (this.camBlendFootViewChange && this.sim.getVehicleMode() === 'on_foot') {
      this.pushOut1PCameraFromParkourWalls(this.camBlendPosOut);
    }
    this.camBlendLookAtOut.x = (this.camBlendStartLookAt.x + dx) * r + targetLookAt.x * s;
    this.camBlendLookAtOut.y = (this.camBlendStartLookAt.y + dy) * r + targetLookAt.y * s;
    this.camBlendLookAtOut.z = (this.camBlendStartLookAt.z + dz) * r + targetLookAt.z * s;
    const blendedFov = this.camBlendStartFov + (targetFov - this.camBlendStartFov) * s;
    const blendedRoll = this.camBlendStartRoll + (targetRoll - this.camBlendStartRoll) * s;
    let outQuat: THREE.Quaternion | undefined;
    if (this.camBlendHasQuat) {
      if (targetQuat) {
        this.camBlendTargetQuatScratch.copy(targetQuat);
      } else {
        this.speederCamPosVec.set(targetPos.x, targetPos.y, targetPos.z);
        this.speederCamLookVec.set(targetLookAt.x, targetLookAt.y, targetLookAt.z);
        this.camBlendMatScratch.lookAt(
          this.speederCamPosVec,
          this.speederCamLookVec,
          this.worldUpVec
        );
        this.camBlendTargetQuatScratch.setFromRotationMatrix(this.camBlendMatScratch);
      }
      this.camBlendQuatOut.copy(this.camBlendStartQuat).slerp(this.camBlendTargetQuatScratch, s);
      outQuat = this.camBlendQuatOut;
    }
    this.renderer.setExternalCameraOverride(
      true,
      this.camBlendPosOut,
      this.camBlendLookAtOut,
      blendedFov,
      blendedRoll,
      outQuat,
      nearPlane
    );
    if (t >= 1) {
      this.camBlendActive = false;
      this.camBlendHasQuat = false;
      this.pendingSpeederFpEnter = false;
    }
  }

  private toggleComfortRollWithFeedback(): void {
    this.comfortRoll = !this.comfortRoll;
    this.sim.setComfortRoll(this.comfortRoll);
    this.playCockpitFoley('crt');
    this.transmitRadioBark(
      this.comfortRoll
        ? 'PARKOUR ROLL // COMFORT HORIZON LOCK'
        : 'PARKOUR ROLL // VETERAN 360° FULL ROLL',
      2.6,
      false
    );
  }

  private syncCornerMicroStrip(hidden: boolean, speederContrast: boolean): void {
    const el = this.cornerMicroStripEl;
    if (!el) return;
    if (hidden !== this.lastCornerStripHidden) {
      this.lastCornerStripHidden = hidden;
      el.hidden = hidden;
      el.inert = hidden;
    }
    if (speederContrast !== this.lastCornerStripContrast) {
      this.lastCornerStripContrast = speederContrast;
      el.classList.toggle('corner-micro-strip--contrast', speederContrast);
    }
  }

  private buildCockpitHotspots(): {
    hotspotsByTier: Record<CraftTierId, CockpitHotspotBox[]>;
    t1FlapHotspot: CockpitHotspotBox;
  } {
    const hotspotsByTier = {} as Record<CraftTierId, CockpitHotspotBox[]>;
    for (const tier of CRAFT_TIER_IDS) {
      hotspotsByTier[tier] = getHotspotSpecsForTier(tier).map(hotspotFromSpec);
    }
    hotspotsByTier.stardust = hotspotsByTier.stardust.map((box) => {
      if (box.id === 'throttle') return this.t3Gyro;
      if (box.id === 'trim') {
        return hotspotFromSpec({
          id: 'trim',
          center: [-PILLAR.x, PILLAR.y, PILLAR.z],
          halfSize: [0.038, 0.086, 0.03],
          rotY: 0.36,
        });
      }
      if (box.id === 'flap') {
        return hotspotFromSpec({
          id: 'flap',
          center: [PILLAR.x, PILLAR.y, PILLAR.z],
          halfSize: [0.038, 0.086, 0.03],
          rotY: -0.36,
        });
      }
      return box;
    });
    const t1FlapHotspot =
      hotspotsByTier.sol_drifter.find((box) => box.id === 'flap') ??
      hotspotFromSpec({
        id: 'flap',
        center: [-0.326, -0.244, -0.495],
        halfSize: [0.054, 0.034, 0.042],
        priorityBias: -0.025,
      });

    return { hotspotsByTier, t1FlapHotspot };
  }

  private createCockpitHoverCallout(hudRoot: HTMLElement): HTMLDivElement {
    const el = document.createElement('div');
    el.id = 'cockpit-hover-callout';
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = [
      'position:fixed',
      'left:50%',
      'top:22%',
      'transform:translateX(-50%)',
      'pointer-events:none',
      'z-index:25',
      'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
      'font-size:11px',
      'font-weight:700',
      'letter-spacing:0.08em',
      'color:#7ef9ff',
      'text-transform:uppercase',
      'white-space:nowrap',
      'text-shadow:0 0 8px rgba(0,245,255,0.65),0 1px 2px rgba(2,6,14,0.98),0 0 2px rgba(0,0,0,0.95)',
      'opacity:0',
    ].join(';');
    hudRoot.appendChild(el);
    return el;
  }

  private clearFlightInput(keepSurfaceMovement = false): void {
    this.flightKeys.clear();
    const player = this.sim.getPlayer();
    if (player?._propulsion) resetCarve(player._propulsion);
    if (player?.flight) player.flight.carve = 'ready';
    if (keepSurfaceMovement) {
      for (const code of this.pressedCodes) {
        if (!isSurfaceMovementKey(code)) this.pressedCodes.delete(code);
      }
    } else {
      this.pressedCodes.clear();
    }
    this.pendingAntiIceToggle = this.pendingCycleFlightLaw = this.pendingTrimReset = false;
    this.wheelTrimDir = 0;
    this.wheelTrimTimer = 0;
    this.pendingOnFootLookYaw = 0;
    this.pendingOnFootLookPitch = 0;
    this.pendingToolSelect = null;
    this.pendingToolCycleDelta = 0;
    this.pendingToolCancel = false;
    this.activeOnFootLookPointerId = null;
    this.activeSpeederLookPointerId = null;
    this.prevOnFootInteractPressed = false;
    this.accumulator = 0;
    this.endFreeLookDrag();
  }

  private isPointerLockActive(): boolean {
    if (typeof document === 'undefined') return this.pointerLockActive;
    const locked = document.pointerLockElement === this.renderer.renderer.domElement;
    this.pointerLockActive = locked;
    return locked;
  }

  private releasePointerLockIfActive(): void {
    if (typeof document === 'undefined') return;
    if (document.pointerLockElement === this.renderer.renderer.domElement) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore pointer lock exit errors in headless environments
      }
      this.lastPointerLockExitMs = performance.now();
    }
    this.pointerLockActive = false;
  }

  private bindEvents(): void {
    const signal = this.eventsAbort.signal;
    window.addEventListener(
      'resize',
      () => {
        this.modalFrameRendered = false;
        this.renderer.resize(window.innerWidth, window.innerHeight);
      },
      { signal }
    );

    window.addEventListener('blur', () => this.clearFlightInput(), { signal });
    document.addEventListener(
      'pointerlockchange',
      () => {
        const wasLocked = this.pointerLockActive;
        const locked = document.pointerLockElement === this.renderer.renderer.domElement;
        this.pointerLockActive = locked;
        if (!locked) {
          if (wasLocked) {
            this.lastPointerLockExitMs = performance.now();
          }
          this.activeOnFootLookPointerId = null;
        }
      },
      { signal }
    );
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.clearFlightInput();
        else {
          this.lastFrameMs = performance.now();
          this.renderer.resetFrameClock?.();
        }
      },
      { signal }
    );

    window.addEventListener('beforeunload', () => this.dispose(), { once: true, signal });

    // Capture-phase unified mode-scoped InputRouter handler across all 5 VehicleModes.
    window.addEventListener(
      'keydown',
      (e) => {
        // Route P through the same pause binding in both directions. Keep
        // preflight, outcomes and native Escape/cancel handling independent.
        const resumeKey = this.dialog.open && this.inActiveSession && !this.outcomeHandled &&
          !this.openedHangarFromLanding && e.code === 'KeyP' && !e.metaKey && !e.ctrlKey && !e.altKey;
        if ((this.dialog.open && !resumeKey) || this.landingScreen?.isVisible()) {
          if (e.code === 'Escape' && this.isPointerLockActive()) {
            e.preventDefault();
            e.stopPropagation();
            this.releasePointerLockIfActive();
          }
          return;
        }

        const target = e.target;
        const isEditableTarget =
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement && target.isContentEditable);

        if (isEditableTarget && e.code !== 'Escape' && e.code !== 'KeyP') return;

        const pilotForKeys = this.sim.getPlayer();
        const mode = this.sim.getVehicleMode();
        const liftSchoolDetentsActive =
          mode === 'aircraft' &&
          !this.orchestrator.state.active &&
          !this.jetsAvailable() &&
          Boolean(
            glideStops(pilotForKeys?.flight?.world, pilotForKeys?.flight?.chorus, pilotForKeys?.tier)
          );

        const nowMs = performance.now();
        const ctx = this.inputRouterCtx;
        ctx.mode = mode;
        ctx.boardingTarget = mode === 'boarding' ? this.orchestrator.state.toMode : undefined;
        ctx.liftSchoolDetentsActive = liftSchoolDetentsActive;
        ctx.pointerLockActive = this.isPointerLockActive();
        ctx.lastPointerLockExitMs = this.lastPointerLockExitMs;
        ctx.nowMs = nowMs;
        ctx.atlasOpen = this.atlasOpen;
        ctx.hangarOpen = this.dialog.open;
        ctx.isAltHeld = e.altKey;
        ctx.isShiftHeld = e.shiftKey;
        ctx.isCtrlHeld = e.ctrlKey;
        ctx.isSpaceHeld = this.pressedCodes.has('Space');
        ctx.isAboveKarman = this.jetsAvailable();
        ctx.isChorus = Boolean(pilotForKeys?.flight?.chorus);
        ctx.isMetaHeld = e.metaKey;
        ctx.kneeboardOpen = this.kneeboardOpen;

        const opts = this.inputRouteOpts;
        opts.repeat = e.repeat;
        opts.metaKey = e.metaKey;
        opts.cameraMode = this.nonAircraftCameraMode;
        opts.nowMs = nowMs;

        const route = routeKeyDownInto(this.inputRouteScratch, e.code, ctx, opts);
        if (route.preventDefault) e.preventDefault();
        if (route.stopPropagation) e.stopPropagation();

        switch (route.action) {
          case 'release_pointer_lock':
            this.releasePointerLockIfActive();
            return;
          case 'close_atlas':
            this.setAtlasOpen(false);
            return;
          case 'close_kneeboard':
            this.setKneeboardOpen(false);
            return;
          case 'open_hangar':
            this.openHangar(undefined, true);
            return;
          case 'close_hangar':
            this.closeHangarAndFly();
            return;
          case 'toggle_atlas':
            this.audio.unlock();
            this.toggleAtlas();
            return;
          case 'toggle_kneeboard':
            this.toggleKneeboard();
            return;
          case 'toggle_first_person':
            this.audio.unlock();
            this.toggleFirstPersonCamera();
            return;
          case 'toggle_pure_flow': {
            this.audio.unlock();
            const nextPure = !this.sim.encounter.hudDisabledPureFlow;
            this.sim.encounter.hudDisabledPureFlow = nextPure;
            this.hud.setPureFlow(nextPure);
            this.renderer.setPureFlowMode?.(nextPure);
            this.speederScene.setPureFlow?.(nextPure);
            this.transmitRadioBark(
              nextPure
                ? 'PURE FLOW MODE // HMD OPTICS STRIPPED — FLY BY COCKPIT & STREAMLINES'
                : 'HELMET HMD OPTICS RESTORED',
              3.0,
              false
            );
            return;
          }
          case 'cycle_lighting_preset':
            this.cycleLightingPresetWithFeedback();
            return;
          case 'deploy_hoverboard':
            this.audio.unlock();
            if (!this.paused) this.handleDeploySpeederKey('hoverboard');
            return;
          case 'deploy_windsurf':
            this.audio.unlock();
            if (!this.paused) this.handleDeploySpeederKey('windsurf');
            return;
          case 'toggle_on_foot':
            this.audio.unlock();
            if (!this.paused) this.handleToggleOnFootKey();
            return;
          case 'toggle_mount':
            this.audio.unlock();
            if (!this.paused) this.handleMountToggleKey();
            return;
          case 'cycle_camera':
          case 'toggle_speeder_cam':
            this.audio.unlock();
            if (!this.paused) this.handleCycleCameraKey(route.nextCameraMode);
            return;
          case 'cycle_crt_mode':
            this.audio.unlock();
            this.cycleCrtModeWithFeedback();
            return;
          case 'set_crt_mode':
            if (route.crtMode) {
              this.audio.unlock();
              this.setCrtModeWithFeedback(route.crtMode);
            }
            return;
          case 'relaunch_chorus':
            if (!this.paused) this.relaunchChorus();
            return;
          case 'retry_approach':
            if (!this.paused && retryApproach(this.sim, this.flightJudge)) {
              // The cue can stay unchanged while the bearing moves hundreds of metres.
              this.hud.clearRadio?.();
              this.clearFlightInput();
              this.cruiseThrottleActive = this.flapLatchActive = false;
            }
            return;
          case 'rear_mirror_check':
            if (!this.paused) this.performRearMirrorTailCheck();
            return;
          case 'radio':
            this.audio.unlock();
            this.requestTacticalVectorAdvisory();
            return;
          case 'canopy_freelook_toggle':
            if (this.headLookLocked) {
              this.headLookLocked = false;
              this.headLookTargetYaw = 0;
              this.headLookTargetPitch = 0;
              this.transmitRadioBark('CANOPY FREE-LOOK // RE-CENTERED', 2.0, false);
            } else if (
              this.activeLookPointerId !== null ||
              Math.abs(this.headLookYaw) > 0.03 ||
              Math.abs(this.headLookPitch) > 0.03
            ) {
              this.headLookLocked = true;
              this.transmitRadioBark('CANOPY FREE-LOOK // LOCKED (PRESS C TO RE-CENTER)', 2.4, false);
            } else {
              this.headLookLocked = true;
              this.transmitRadioBark(
                'CANOPY FREE-LOOK // LOCK MODE ON (DRAG TO AIM, PRESS C TO RE-CENTER)',
                2.6,
                false
              );
            }
            return;
          case 'cycle_world':
            this.audio.unlock();
            this.cycleTargetWorld(route.worldDelta ?? 1);
            return;
          case 'craft_recall':
            this.audio.unlock();
            if (!this.paused) this.handleCraftRecall();
            return;
          case 'select_tool':
            this.audio.unlock();
            if (!this.paused && route.tool !== undefined) {
              this.pendingToolSelect = route.tool;
              this.hud.clearTransientCameraToast?.();
              this.playCockpitFoley('crt');
            }
            return;
          case 'cycle_tool':
            this.audio.unlock();
            if (!this.paused && route.toolDelta) {
              this.pendingToolCycleDelta += route.toolDelta;
              this.hud.clearTransientCameraToast?.();
              this.playCockpitFoley('crt');
            }
            return;
          case 'cancel_tool':
            this.audio.unlock();
            if (!this.paused) {
              this.pendingToolCancel = true;
              this.pendingToolSelect = 'none';
            }
            return;
          case 'wing_glance_left':
          case 'wing_glance_right':
            if (!e.repeat && !this.paused) {
              this.pressedCodes.add(e.code);
            }
            return;
          case 'speeder_steer':
          case 'speeder_jump_or_sheet':
          case 'speeder_boost':
          case 'speeder_trick':
          case 'on_foot_move':
          case 'on_foot_sprint':
          case 'parkour_up':
          case 'parkour_down':
          case 'quick_turn_180':
          case 'interact_context':
            this.audio.unlock();
            if (!e.repeat && !this.paused) {
              this.pressedCodes.add(e.code);
            }
            return;
          case 'toggle_scanner':
          case 'toggle_grapple_tool':
            this.audio.unlock();
            if (!e.repeat && !this.paused) {
              this.pressedCodes.add(e.code);
              this.hud.clearTransientCameraToast?.();
            }
            return;
          case 'none':
            if (this.atlasOpen || this.dialog.open) return;
            break;
          default:
            break;
        }

        if (route.passToFlightKeys) {
          this.audio.unlock();
          if (!e.repeat && !this.paused) {
            this.pressedCodes.add(e.code);
            this.flightKeys.enqueue(e.code, true, e.timeStamp);
          }
        }
      },
      { capture: true, signal }
    );

    // Pointer Lock relative mouse-look when active in on-foot 1P/3P or speeder 1P mode.
    document.addEventListener('mousemove', (e: MouseEvent) => {
      if (
        !this.isPointerLockActive() ||
        this.paused ||
        this.dialog.open ||
        this.atlasOpen ||
        this.kneeboardOpen ||
        this.landingScreen?.isVisible()
      ) {
        return;
      }
      const vMode = this.sim.getVehicleMode();
      const dx = Number.isFinite(e.movementX) ? clamp(e.movementX, -180, 180) : 0;
      const dy = Number.isFinite(e.movementY) ? clamp(e.movementY, -180, 180) : 0;
      if (vMode === 'on_foot') {
        this.pendingOnFootLookYaw -= dx * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY;
        this.pendingOnFootLookPitch -= dy * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY;
      } else if (
        (vMode === 'hoverboard' || vMode === 'windsurf') &&
        this.nonAircraftCameraMode === 'first_person'
      ) {
        this.speederLookYaw = clamp(
          this.speederLookYaw - dx * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY,
          -LaminarApp.MAX_HEAD_YAW_RAD,
          LaminarApp.MAX_HEAD_YAW_RAD
        );
        this.speederLookPitch = clamp(
          this.speederLookPitch - dy * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY,
          -0.66,
          0.78
        );
      }
    }, { signal });

    // Right-click on viewport engages Cohesive Laminar Boost (Apex-ergonomic mouse boost!)
    this.viewportEl.addEventListener('contextmenu', (e: MouseEvent) => {
      if (!this.paused && !this.dialog.open && !this.atlasOpen && !this.landingScreen?.isVisible()) {
        e.preventDefault();
      }
    }, { signal });

    // Interactive 3D Cockpit Raycast Click/Hover + Smooth Bubble-Canopy Free-Look Drag + On-Foot Pointer Lock / Drag Fallback
    this.viewportEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      this.audio.unlock();
      if (
        this.paused ||
        this.dialog.open ||
        this.atlasOpen ||
        this.landingScreen?.isVisible()
      ) {
        return;
      }

      const vMode = this.sim.getVehicleMode();
      if (
        (vMode === 'hoverboard' || vMode === 'windsurf') &&
        this.nonAircraftCameraMode === 'first_person'
      ) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        this.activeSpeederLookPointerId = e.pointerId;
        this.lastSpeederLookClientX = e.clientX;
        this.lastSpeederLookClientY = e.clientY;
        if (!this.isPointerLockActive() && !this.kneeboardOpen && e.pointerType === 'mouse') {
          try {
            const p = this.renderer.renderer.domElement.requestPointerLock?.() as
              | Promise<void>
              | undefined;
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // Pointer Lock unsupported or rejected; drag fallback active.
          }
        }
        try {
          this.viewportEl.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointer events
        }
        return;
      }
      if (vMode === 'on_foot') {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        this.activeOnFootLookPointerId = e.pointerId;
        this.lastOnFootLookClientX = e.clientX;
        this.lastOnFootLookClientY = e.clientY;
        if (!this.isPointerLockActive() && !this.kneeboardOpen && e.pointerType === 'mouse') {
          try {
            const p = this.renderer.renderer.domElement.requestPointerLock?.() as
              | Promise<void>
              | undefined;
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // Pointer Lock unsupported or rejected (headless Playwright / iframe); drag fallback active.
          }
        }
        try {
          this.viewportEl.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointer events
        }
        return;
      }

      if (vMode !== 'aircraft') return;

      if (e.pointerType === 'mouse' && e.button === 2) {
        e.preventDefault();
        this.flightKeys.enqueue('MouseBoost', true, e.timeStamp);
        return;
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      this.activeLookPointerId = e.pointerId;
      this.lastLookClientX = e.clientX;
      this.lastLookClientY = e.clientY;
      this.pointerDownClientX = e.clientX;
      this.pointerDownClientY = e.clientY;
      this.pointerDownTimeMs = performance.now();
      this.pointerDragged = false;
      this.pointerDownHotspotId = this.kneeboardOpen
        ? null
        : this.raycastCockpitHotspot(e.clientX, e.clientY);

      if (this.pointerDownHotspotId) {
        // Prevent browser double/triple-click selection interference during rapid 3D cockpit clicks
        e.preventDefault();
      } else {
        this.viewportEl.classList.add('free-look-dragging');
        try {
          this.viewportEl.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointer events
        }
      }
    }, { signal });

    // With multiple buttons held, intermediate presses/releases arrive as pointermove.
    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (
        this.paused ||
        this.dialog.open ||
        this.atlasOpen ||
        this.landingScreen?.isVisible() ||
        this.sim.getVehicleMode() !== 'aircraft' ||
        e.pointerType !== 'mouse'
      ) {
        return;
      }
      if (e.button === 2) {
        const down = (e.buttons & 2) !== 0;
        if (!down || (e.target instanceof Node && this.viewportEl.contains(e.target))) {
          this.flightKeys.enqueue('MouseBoost', down, e.timeStamp);
        }
      }
      if (e.button === 0 && !(e.buttons & 1)) this.endFreeLookDrag(e.pointerId);
    }, { capture: true, signal });

    this.viewportEl.addEventListener('pointermove', (e: PointerEvent) => {
      if (
        this.paused ||
        this.dialog.open ||
        this.atlasOpen ||
        this.landingScreen?.isVisible()
      ) {
        this.clearHoverState();
        return;
      }

      const vMode = this.sim.getVehicleMode();
      if (
        (vMode === 'hoverboard' || vMode === 'windsurf') &&
        this.nonAircraftCameraMode === 'first_person'
      ) {
        this.clearHoverState();
        if (this.activeSpeederLookPointerId === e.pointerId && !this.isPointerLockActive()) {
          const dx = e.clientX - this.lastSpeederLookClientX;
          const dy = e.clientY - this.lastSpeederLookClientY;
          this.lastSpeederLookClientX = e.clientX;
          this.lastSpeederLookClientY = e.clientY;
          if (Number.isFinite(dx) && Number.isFinite(dy)) {
            this.speederLookYaw = clamp(
              this.speederLookYaw - clamp(dx, -180, 180) * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY,
              -LaminarApp.MAX_HEAD_YAW_RAD,
              LaminarApp.MAX_HEAD_YAW_RAD
            );
            this.speederLookPitch = clamp(
              this.speederLookPitch - clamp(dy, -180, 180) * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY,
              -0.66,
              0.78
            );
          }
        }
        return;
      }
      if (vMode === 'on_foot') {
        this.clearHoverState();
        if (this.activeOnFootLookPointerId === e.pointerId && !this.isPointerLockActive()) {
          const dx = e.clientX - this.lastOnFootLookClientX;
          const dy = e.clientY - this.lastOnFootLookClientY;
          this.lastOnFootLookClientX = e.clientX;
          this.lastOnFootLookClientY = e.clientY;
          if (Number.isFinite(dx) && Number.isFinite(dy)) {
            this.pendingOnFootLookYaw -= clamp(dx, -180, 180) * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY;
            this.pendingOnFootLookPitch -= clamp(dy, -180, 180) * LaminarApp.ON_FOOT_MOUSE_SENSITIVITY;
          }
        }
        return;
      }

      if (vMode !== 'aircraft') {
        this.clearHoverState();
        return;
      }

      if (this.activeLookPointerId === e.pointerId) {
        const dx = e.clientX - this.lastLookClientX;
        const dy = e.clientY - this.lastLookClientY;
        this.lastLookClientX = e.clientX;
        this.lastLookClientY = e.clientY;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;

        const totalMoved = Math.hypot(
          e.clientX - this.pointerDownClientX,
          e.clientY - this.pointerDownClientY
        );
        const dragThresholdPx = this.pointerDownHotspotId ? 10 : 5;
        if (!this.pointerDragged && totalMoved >= dragThresholdPx) {
          this.pointerDragged = true;
          this.clearHoverState();
          this.viewportEl.classList.add('free-look-dragging');
          try {
            this.viewportEl.setPointerCapture?.(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic pointer events
          }
        }

        if (this.pointerDragged || !this.pointerDownHotspotId) {
          this.headLookTargetYaw = clamp(
            this.headLookTargetYaw - dx * LaminarApp.HEAD_LOOK_SENSITIVITY,
            -LaminarApp.MAX_HEAD_YAW_RAD,
            LaminarApp.MAX_HEAD_YAW_RAD
          );
          this.headLookTargetPitch = clamp(
            this.headLookTargetPitch - dy * LaminarApp.HEAD_LOOK_SENSITIVITY,
            LaminarApp.MIN_HEAD_PITCH_RAD,
            LaminarApp.MAX_HEAD_PITCH_RAD
          );
        }
        return;
      }

      if (this.kneeboardOpen) {
        this.clearHoverState();
        return;
      }

      // Passive 3D cockpit raycast hover detection
      const hit = this.raycastCockpitHotspot(e.clientX, e.clientY);
      this.hoveredHotspotId = hit;
      this.renderer.renderer.domElement.style.cursor = hit ? 'pointer' : '';
      this.updateHoverCallout();
    }, { signal });

    this.viewportEl.addEventListener('pointerleave', () => {
      if (this.activeLookPointerId === null) {
        this.clearHoverState();
      }
    }, { signal });

    window.addEventListener('pointerup', (e: PointerEvent) => {
      if (this.activeOnFootLookPointerId === e.pointerId) {
        try {
          this.viewportEl.releasePointerCapture?.(e.pointerId);
        } catch {
          // Ignore if already released
        }
        this.activeOnFootLookPointerId = null;
      }
      if (this.activeSpeederLookPointerId === e.pointerId) {
        try {
          this.viewportEl.releasePointerCapture?.(e.pointerId);
        } catch {
          // Ignore release errors
        }
        this.activeSpeederLookPointerId = null;
      }
      if (e.pointerType === 'mouse' && !this.paused) {
        this.flightKeys.enqueue('MouseBoost', false, e.timeStamp);
        if (e.button === 2) return;
      }
      if (this.activeLookPointerId !== e.pointerId) return;

      const maxClickDist = this.pointerDownHotspotId ? 12 : 6;
      const maxClickMs = this.pointerDownHotspotId ? 650 : 420;
      const wasClick =
        !this.pointerDragged &&
        performance.now() - this.pointerDownTimeMs < maxClickMs &&
        Math.hypot(e.clientX - this.pointerDownClientX, e.clientY - this.pointerDownClientY) <
          maxClickDist;
      const clickedHotspot =
        wasClick && !this.paused && !this.dialog.open && !this.atlasOpen && !this.kneeboardOpen
          ? this.raycastCockpitHotspot(e.clientX, e.clientY) ?? this.pointerDownHotspotId
          : null;

      this.endFreeLookDrag(e.pointerId);

      if (clickedHotspot) {
        this.handleCockpitHotspotClick(clickedHotspot);
      }
    }, { signal });

    this.viewportEl.addEventListener('pointercancel', (e: PointerEvent) => {
      if (this.activeOnFootLookPointerId === e.pointerId) {
        this.activeOnFootLookPointerId = null;
      }
      if (this.activeSpeederLookPointerId === e.pointerId) {
        this.activeSpeederLookPointerId = null;
      }
      this.flightKeys.enqueue('MouseBoost', false, e.timeStamp);
      this.endFreeLookDrag(e.pointerId);
    }, { signal });

    this.viewportEl.addEventListener('lostpointercapture', (e: PointerEvent) => {
      if (this.activeOnFootLookPointerId === e.pointerId) {
        this.activeOnFootLookPointerId = null;
      }
      if (this.activeSpeederLookPointerId === e.pointerId) {
        this.activeSpeederLookPointerId = null;
      }
      if (this.pointerDragged || !this.pointerDownHotspotId) {
        this.endFreeLookDrag(e.pointerId);
      }
    }, { signal });

    // Mouse Wheel Scroll over Pitch Trim Wheel / Left Console adjusts Pitch Trim smoothly with tactile detent click!
    this.viewportEl.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        if (
          this.paused ||
          this.dialog.open ||
          this.atlasOpen ||
          this.kneeboardOpen ||
          this.landingScreen?.isVisible() ||
          this.sim.getVehicleMode() !== 'aircraft'
        ) {
          return;
        }
        const rect = this.renderer.renderer.domElement.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return;
        const hit = this.raycastCockpitHotspot(e.clientX, e.clientY);
        const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        const overLeftTrimZone =
          hit === 'trim' ||
          hit === 'throttle' ||
          hit === 'flap' ||
          (ndcX < -0.06 && ndcY < -0.14);
        if (!overLeftTrimZone) return;

        e.preventDefault();
        this.audio.unlock();
        const dir: -1 | 1 = e.deltaY < 0 ? 1 : -1;
        this.wheelTrimDir = dir;
        this.wheelTrimTimer = 0.14;
        this.wheelCalloutTimer = 1.25;
        this.playCockpitFoley(dir > 0 ? 'trim_up' : 'trim_down');
        this.updateHoverCallout();
      },
      { passive: false, signal }
    );

    window.addEventListener('keyup', (e) => {
      if (this.pressedCodes.delete(e.code)) this.flightKeys.enqueue(e.code, false, e.timeStamp);
    }, { signal });

    const crest = document.querySelector('.ls-topbar .ls-crest-svg')?.cloneNode?.(true);
    if (crest) document.querySelector('#pause-panel .ls-brand')?.prepend(crest);
    document.getElementById('pause-resume')?.addEventListener('click', () => this.closeHangarAndFly(), { signal });
    document.getElementById('pause-route')?.addEventListener('click', () => {
      if (!this.sim.survey || this.sim.getPlayer()?.flight?.chorus || this.orchestrator.state.active) return;
      this.launchDirectlyIntoOnFoot(true);
      this.closeHangarAndFly();
    }, { signal });
    document.getElementById('pause-hangar')?.addEventListener('click', () => this.openHangar('missions'), { signal });
    document.getElementById('pause-controls')?.addEventListener('click', () => this.openHangar('controls'), { signal });

    this.openHangarBtn.addEventListener('click', () => {
      this.openHangarBtn.blur();
      this.openHangar();
    }, { signal });

    this.toggleKneeboardBtn.addEventListener('click', () => {
      this.toggleKneeboardBtn.blur();
      this.toggleKneeboard();
    }, { signal });

    this.toggleAtlasBtn?.addEventListener('click', () => {
      this.toggleAtlasBtn?.blur();
      this.audio.unlock();
      this.toggleAtlas();
    }, { signal });

    this.closeKneeboardBtn.addEventListener('click', () => {
      this.closeKneeboardBtn.blur();
      this.setKneeboardOpen(false);
    }, { signal });

    this.restartBtn.addEventListener('click', () => {
      if (!this.inActiveSession && this.openedHangarFromLanding && this.landingScreen) {
        this.dialog.close('');
        return;
      }
      this.inActiveSession = true;
      this.openedHangarFromLanding = false;
      this.landingScreen?.hide();
      this.syncLandingSceneryVisibility(false);
      if (this.relaunchChorus()) {
        this.closeHangarAndFly();
        return;
      }
      if (this.sim.survey) this.loadEncounter(region(FLIGHT_WORLDS[0]), false, true);
      else this.loadEncounter(this.currentEncounter, false);
      this.closeHangarAndFly();
    }, { signal });

    // Native <dialog> close handling: read returnValue and reset it to '' per modern web guidance!
    this.dialog.addEventListener('close', () => {
      const val = this.dialog.returnValue;
      this.dialog.returnValue = '';
      if (val === '' && !this.inActiveSession && this.openedHangarFromLanding && this.landingScreen) {
        this.openedHangarFromLanding = false;
        this.paused = true;
        this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);
        this.syncLandingScreenState();
        this.renderer.setCockpitVisible(false);
        this.hud.updateSpeederHud(null);
        this.hud.setSpeederModeActive(true);
        const returnSelectors = this.landingReturnFocusSelectors;
        this.landingReturnFocusSelectors = null;
        this.landingScreen.show(!returnSelectors);
        this.syncLandingSceneryVisibility(true);
        if (returnSelectors && !this.restoreDialogFocus(returnSelectors, document)) {
          (document.getElementById('ls-launch-btn') as HTMLElement | null)?.focus({
            preventScroll: true,
          });
        }
        this.syncCornerMicroStrip(true, false);
        return;
      }
      if (val === 'resume' || val === '') {
        // The primary action launches again after a debrief. An ordinary
        // pause must keep its exact flight, including pending seat forces.
        const launchingFromLanding = !this.inActiveSession;
        const playerNow = this.sim.getPlayer();
        const pendingLoadoutChange =
          launchingFromLanding &&
          Boolean(
            !playerNow ||
              playerNow.tier !== this.nextTier ||
              UPGRADE_CATALOG.some((u) => playerNow.upgrades[u.id] !== this.dossier.upgrades[u.id])
          );
        this.inActiveSession = true;
        this.openedHangarFromLanding = false;
        this.landingScreen?.hide();
        this.syncLandingSceneryVisibility(false);
        if (this.outcomeHandled || pendingLoadoutChange) {
          this.loadEncounter(this.currentEncounter, false, Boolean(this.sim.survey));
        }
        const vMode = this.sim.getVehicleMode();
        const isAircraft = vMode === 'aircraft';
        const isOnFoot = vMode === 'on_foot';
        const showVisor =
          isAircraft ||
          (isOnFoot && this.onFootFirstPerson) ||
          ((vMode === 'hoverboard' || vMode === 'windsurf') &&
            this.nonAircraftCameraMode === 'first_person');
        this.syncCornerMicroStrip(false, true);
        this.renderer.setCockpitVisible(isAircraft);
        this.renderer.setVisorVisible?.(showVisor);
        if (isAircraft) {
          this.renderer.setExternalCameraOverride(false);
          this.hud.updateSpeederHud(null);
          this.hud.updateOnFootHud?.(null);
          this.hud.setSpeederModeActive(false);
        } else if (isOnFoot) {
          this.hud.updateSpeederHud(null);
          this.hud.setSpeederModeActive(false);
        } else {
          this.hud.updateOnFootHud?.(null);
          this.hud.setSpeederModeActive(true);
        }
        this.paused = false;
        this.audio.unlock();
        this.audio.setPaused(false);
        this.tryLockKeyboardInFullscreen();
      }
    }, { signal });

    // Tab switching & ARIA roving tabindex keyboard navigation
    const tabBtns = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('.tab-btn'));
    const activateTab = (targetBtn: HTMLButtonElement, focusTab = false): void => {
      const nextTab = targetBtn.dataset.tab as typeof this.activeTab;
      this.activeTab = nextTab;
      for (const b of tabBtns) {
        const active = b === targetBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
        b.tabIndex = active ? 0 : -1;
      }
      for (const p of this.dialog.querySelectorAll('.tab-panel')) {
        p.classList.toggle('active', p.id === `panel-${nextTab}`);
      }
      this.renderDialogUI();
      if (focusTab) targetBtn.focus();
    };
    tabBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => activateTab(btn), { signal });
      btn.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          activateTab(tabBtns[(idx + 1) % tabBtns.length], true);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          activateTab(tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length], true);
        } else if (e.key === 'Home') {
          e.preventDefault();
          activateTab(tabBtns[0], true);
        } else if (e.key === 'End') {
          e.preventDefault();
          activateTab(tabBtns[tabBtns.length - 1], true);
        }
      }, { signal });
    });
  }

  private tryLockKeyboardInFullscreen(): void {
    const nav = navigator as Navigator & {
      keyboard?: { lock?: (keys?: string[]) => Promise<void> };
    };
    if (document.fullscreenElement && nav.keyboard?.lock) {
      void nav.keyboard
        .lock(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyZ', 'KeyM', 'Space'])
        .catch(() => {});
    }
  }

  private endFreeLookDrag(pointerId?: number): void {
    if (pointerId !== undefined && this.activeLookPointerId !== pointerId) return;
    if (this.activeLookPointerId !== null) {
      try {
        this.viewportEl.releasePointerCapture?.(this.activeLookPointerId);
      } catch {
        // Ignore if pointer capture already released
      }
    }
    this.activeLookPointerId = null;
    this.pointerDragged = false;
    this.pointerDownHotspotId = null;
    this.viewportEl.classList.remove('free-look-dragging');
    if (!this.headLookLocked) {
      this.headLookTargetYaw = 0;
      this.headLookTargetPitch = 0;
    }
  }

  private clearHoverState(): void {
    this.hoveredHotspotId = null;
    this.renderer.renderer.domElement.style.cursor = '';
    if (this.wheelCalloutTimer <= 0 && this.lastHoverCalloutText !== '') {
      this.lastHoverCalloutText = '';
      this.hoverCalloutEl.style.opacity = '0';
    }
  }

  private syncCrewCard(): void {
    const player = this.sim.getPlayer();
    const f = player?.flight;
    showCrewCard(this.kneeboardEl, player && f?.chorus
      ? crewCard(f.world, f.chorus, player.tier, this.invertPitch) : undefined);
  }

  private setKneeboardOpen(open: boolean): void {
    const wasOpen = this.kneeboardOpen;
    this.kneeboardOpen = open;
    this.kneeboardEl.hidden = !open;
    this.toggleKneeboardBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (!wasOpen) {
        const active = document.activeElement;
        this.kneeboardReturnFocus =
          active instanceof HTMLElement &&
          active !== document.body &&
          active !== document.documentElement &&
          !this.kneeboardEl.contains(active)
            ? active
            : null;
      }
      const { down, up, downArrow, upArrow } = pitchKeys(this.invertPitch);
      this.syncCrewCard();
      this.kneeboardEl.querySelector('[data-pitch-keys]')!.textContent = `${down} / ${up} (${downArrow}/${upArrow})`;
      this.kneeboardEl.querySelector('[data-pitch-down]')!.textContent = `[${down}]`;
      this.clearHoverState();
      const closeTarget =
        this.closeKneeboardBtn?.isConnected && !this.closeKneeboardBtn.disabled
          ? this.closeKneeboardBtn
          : this.kneeboardEl.querySelector<HTMLElement>(
              'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
            );
      closeTarget?.focus({ preventScroll: true });
    } else if (wasOpen) {
      const returnTarget = this.kneeboardReturnFocus;
      this.kneeboardReturnFocus = null;
      const target =
        returnTarget && returnTarget.isConnected && !returnTarget.closest('[hidden]')
          ? returnTarget
          : this.toggleKneeboardBtn;
      if (target?.isConnected && !target.closest('[hidden]')) {
        target.focus({ preventScroll: true });
      }
    }
  }

  private toggleKneeboard(): void {
    if (this.dialog.open) return;
    this.setKneeboardOpen(!this.kneeboardOpen);
  }

  private setAtlasOpen(open: boolean): void {
    if (!this.fieldAtlas) return;
    const wasOpen = this.atlasOpen;
    this.atlasOpen = open;
    this.modalFrameRendered = false;
    this.toggleAtlasBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (!wasOpen) {
        const active = document.activeElement;
        this.atlasReturnFocus =
          active instanceof HTMLElement &&
          active !== document.body &&
          active !== document.documentElement
            ? active
            : null;
      }
      this.releasePointerLockIfActive();
      this.setKneeboardOpen(false);
      this.clearHoverState();
      this.pressedCodes.clear();
      this.syncAtlasState();
      this.fieldAtlas.show();
    } else if (wasOpen) {
      this.fieldAtlas.hide();
      const returnTarget = this.atlasReturnFocus;
      this.atlasReturnFocus = null;
      if (returnTarget && returnTarget.isConnected && !returnTarget.closest('[hidden]')) {
        returnTarget.focus({ preventScroll: true });
      } else {
        const active = document.activeElement;
        const atlasRoot = document.getElementById('field-atlas');
        if (
          active instanceof HTMLElement &&
          (active === this.toggleAtlasBtn ||
            Boolean(atlasRoot?.contains(active)) ||
            Boolean(active.closest('.fa-overlay')))
        ) {
          active.blur();
        }
      }
    }
  }

  private toggleAtlas(): void {
    if (this.dialog.open || this.landingScreen?.isVisible()) return;
    if (!this.atlasOpen && this.sim.getVehicleMode() === 'boarding') return;
    this.setAtlasOpen(!this.atlasOpen);
  }

  private syncAtlasState(): void {
    if (!this.fieldAtlas) return;
    this.fieldAtlas.update({
      activeWorldId: this.sim.getActiveWorldId(),
      extended: this.sim.terrain.extended,
      discoveredSecrets: this.dossier.atlas?.secrets ?? [],
      spottedPois: this.dossier.atlas?.spottedPois ?? [],
      parkourBestMs: this.dossier.parkourBestMs,
      scanner: this.sim.getScannerOutput(),
      simTimeSec: this.sim.simTime,
    });
  }

  private transmitRadioBark(text: string, durationSec = 5.2, withSquelch = true): void {
    this.hud.showRadioBark(text, durationSec, withSquelch, this.sim.getPlayer()?.flight);
  }

  private flushDirtyDossierPeaks(): void {
    if (!this.dossierPeaksDirty) return;
    this.dossierPeaksDirty = false;
    this.lastPeakSaveMs = performance.now();
    saveDossier(this.dossier);
  }

  private cycleTargetWorld(delta: -1 | 1): void {
    const player = this.sim.getPlayer();
    if (!player) return;
    const f = flightOf(player);
    if (!f.expedition) {
      this.transmitRadioBark('ORBITAL TRANSIT REQUIRES EXPEDITION MODE', 3.4, false);
      return;
    }
    const destinations = getOrbitalDestinations(f.world);
    if (destinations.length === 0) return;
    const curIdx = f.targetWorld ? destinations.findIndex((d) => d.world === f.targetWorld) : -1;
    const nextIdx =
      curIdx < 0
        ? delta > 0
          ? 0
          : destinations.length - 1
        : (curIdx + delta + destinations.length) % destinations.length;
    const next = destinations[nextIdx];
    f.targetWorld = next.world;
    const bearingDeg = formatBearing03(((next.bearingRad * 180) / Math.PI + 360) % 360);
    const karmanM = Math.round(this.sim.atmoProfile.karmanAltitudeM);
    this.playCockpitFoley('crt');
    this.transmitRadioBark(
      `ORBITAL LOCK // ${REGION_NAMES[next.world].toUpperCase()} • BRG ${bearingDeg}° • KARMAN ${karmanM.toLocaleString('en-US')}M ([ / ] CYCLE)`,
      4.4,
      false
    );
  }

  private openHangar(tab?: 'missions' | 'hangar' | 'jev' | 'controls', compact = false): void {
    if (tab) {
      this.activeTab = tab;
    }
    this.paused = true;
    this.modalFrameRendered = false;
    this.releasePointerLockIfActive();
    this.setAtlasOpen(false);
    this.setKneeboardOpen(false);
    this.clearFlightInput();
    this.clearHoverState();
    this.flushDirtyDossierPeaks();
    this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);
    this.audio.setPaused(true);
    const panel = document.getElementById('pause-panel');
    const showPause = Boolean(panel && compact && this.inActiveSession && !this.outcomeHandled);
    if (panel) {
      panel.hidden = !showPause;
      this.dialog.classList.toggle('quick-pause', showPause);
      this.dialog.setAttribute('aria-labelledby', showPause ? 'pause-mode' : 'hangar-title');
    }
    if (showPause) {
      // The glass overlays the frame the player actually paused on.
      this.modalFrameRendered = true;
      const snapshot = window.__laminarTelemetry!;
      const course = this.sim.getParkourCourse();
      const route = document.getElementById('pause-route')!;
      route.hidden = !course || !this.sim.survey || Boolean(this.sim.getPlayer()?.flight?.chorus) || snapshot.boardingActive;
      if (!route.hidden && course) route.textContent = 'START PARKOUR  /  ' + course.name.toUpperCase();
      const region = REGION_NAMES[snapshot.worldId as FlightWorld] ?? snapshot.worldId;
      document.getElementById('pause-world')!.textContent = region.toUpperCase();
      document.getElementById('pause-mode')!.textContent = snapshot.vehicleMode.replaceAll('_', ' ').toUpperCase();
      document.getElementById('pause-speed')!.textContent = snapshot.speedMs.toFixed(1) + ' m/s';
      document.getElementById('pause-alt')!.textContent = Math.round(snapshot.altitudeM) + ' m';
      document.getElementById('pause-flow')!.textContent = '×' + Math.max(1, snapshot.chainRank ?? 1);
    } else {
      this.renderDialogUI();
    }
    if (!this.dialog.open) this.dialog.showModal();
    (showPause ? document.getElementById('pause-resume')! : this.launchResumeBtn).focus();
  }

  private closeHangarAndFly(): void {
    this.inActiveSession = true;
    this.openedHangarFromLanding = false;
    this.modalFrameRendered = false;
    this.landingScreen?.hide();
    this.syncLandingSceneryVisibility(false);
    const vMode = this.sim.getVehicleMode();
    const isAircraft = vMode === 'aircraft';
    const isOnFoot = vMode === 'on_foot';
    const showVisor =
      isAircraft || (isOnFoot && this.onFootFirstPerson) || ((vMode === 'hoverboard' || vMode === 'windsurf') && this.nonAircraftCameraMode === 'first_person');
    this.syncCornerMicroStrip(false, true);
    this.renderer.setCockpitVisible(isAircraft);
    this.renderer.setVisorVisible?.(showVisor);
    if (isAircraft) {
      this.renderer.setExternalCameraOverride(false);
      this.hud.updateSpeederHud(null);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(false);
    } else if (isOnFoot) {
      this.hud.updateSpeederHud(null);
      this.hud.setSpeederModeActive(false);
    } else {
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(true);
    }
    this.audio.unlock();
    this.audio.setPaused(false);
    this.paused = false;
    this.renderer.resetFrameClock?.();
    if (this.dialog.open) {
      this.dialog.close('resume');
    }
  }

  private refreshHangarLoadout(): void {
    // Before takeoff a preview can replace the showroom craft. Once airborne
    // even a single tick can have a pending seat load, charge drain or shock.
    if (this.sim.survey || (this.sim.tickCount > 0 && !this.outcomeHandled)) {
      this.renderDialogUI();
      return;
    }
    this.loadEncounter(this.currentEncounter, true);
  }

  private relaunchChorus(): boolean {
    const current = this.sim.getPlayer()?.flight?.chorus;
    if (!current) return false;
    if (!mayRetry(this.sim.aircraft)) {
      this.transmitRadioBark('Crew recovering · relaunch checkpoint in Missions', 4);
      return true;
    }
    const log = this.dossier.chorus;
    const next = current.mode === 'practice' ? new ChorusFlight('practice', current.start) :
      launchRescue(this.dossier.chart, { ...log, [current.mode]: current.journey?.stamps ?? [] }, current.mode);
    if (next) {
      next.glide.exercise = current.glide.exercise;
      next.glide.jet = current.glide.jet;
      next.glide.preferFine = current.glide.preferFine;
      next.surf = current.surf;
      next.openWater = current.openWater;
      next.lyraChallenge = current.lyraChallenge;
      if (current.crewMemory) next.crewMemory = { ...current.crewMemory };
      if (next.journey && current.journey) next.journey.coastalApproach = current.journey.coastalApproach;
      const pureFlow = this.sim.encounter.hudDisabledPureFlow;
      this.loadEncounter(region(next.start), false, true, next, this.sim.aircraft);
      this.sim.encounter.hudDisabledPureFlow = pureFlow;
    }
    return true;
  }

  private loadEncounter(enc: EncounterDefinition, keepPaused: boolean, expedition = false, chorus?: ChorusFlight, retry?: AircraftState[]): void {
    const active = retry?.find(a => a.isPlayer);
    const approach = crewApproach(enc, chorus, this.nextTier, active);
    const playerTier = approach.playerTier;
    enc = approach.enc;
    this.lastManeuverSampleTime = 0;
    this.currentEncounter = enc;
    this.outcomeHandled = false;
    this.lastProcessedHonorEventTime = 0;
    this.lastSlingshotRadioTime = -10;
    this.lastTerrainRadioTime = -10;
    this.cruiseThrottleActive = false;
    this.clearFlightInput();
    this.renderer.resetFrameClock?.();
    this.flapLatchActive = false;
    this.biteTestRemaining = 0;
    this.wheelTrimTimer = 0;
    this.wheelTrimDir = 0;
    this.wheelCalloutTimer = 0;
    this.glanceYawRad = 0;
    this.headLookLocked = false;
    this.headLookYaw = 0;
    this.headLookPitch = 0;
    this.headLookTargetYaw = 0;
    this.headLookTargetPitch = 0;
    this.endFreeLookDrag();
    this.clearHoverState();
    (this.renderer as ExtendedWorldRenderer).setGlanceYaw?.(0);
    (this.renderer as ExtendedWorldRenderer).setHeadLook?.(0, 0);
    this.debriefBanner.hidden = true;
    this.jev.resetForEncounter();

    const spawns: CraftSpawnConfig[] = [
      {
        id: 'player',
        name: 'Operator',
        isPlayer: true,
        tier: playerTier,
        upgrades: active?.upgrades ?? this.dossier.upgrades,
        pos: enc.playerSpawnPos,
        vel: enc.playerSpawnVel,
        harmony: 100,
        autoTrim: true,
      },
      ...enc.rivals.map((r) => ({
        id: r.id,
        name: r.name,
        isPlayer: false,
        tier: r.tier,
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: r.id === 'grand_harmonic',
          vortexSculptor: r.id === 'grand_harmonic',
        },
        pos: r.spawnPos,
        vel: r.spawnVel,
        quat: facingQuatTowardOrigin(r.spawnPos),
        harmony: r.harmony,
        autoTrim: true,
      })),
    ];

    if (chorus) positionCrew(enc, chorus, spawns);
    const extEnc = enc as ExtendedEncounterDef;
    const initParams: Parameters<FluidSimEngine['initWorld']>[0] & {
      terrainConfig?: Partial<TerrainConfig>;
      planetarySystem?: PlanetarySystemDef;
      climateConfig?: Partial<ClimateConfig>;
    } = {
      expedition,
      encounterId: enc.id,
      title: enc.title,
      subtitle: enc.subtitle,
      bpm: enc.bpm,
      shearLayers: enc.shearLayers,
      thermals: enc.thermals,
      skylabActive: enc.skylabActive,
      hudDisabledPureFlow: enc.hudDisabledPureFlow,
      calibrationRings: enc.calibrationRings,
      spawns,
      ...(extEnc.terrainConfig ? { terrainConfig: extEnc.terrainConfig } : {}),
      ...(extEnc.planetarySystem ? { planetarySystem: extEnc.planetarySystem } : {}),
      ...(extEnc.climateConfig ? { climateConfig: extEnc.climateConfig } : {}),
    };
    if (chorus?.surf === 'trough' && chorus.mode === 'practice') {
      initParams.practiceTick = Math.round(HALF_SWELL_SECONDS / FIXED_DT);
    }
    this.sim.initWorld(initParams);
    const launched = this.sim.getPlayer();
    if (launched) hydrateChart(launched, enc.id, this.dossier).chorus = chorus;
    if (chorus) prepareCrew(this.sim, chorus, retry);
    this.presentWorld(enc, keepPaused);
    this.paused = keepPaused;
    this.renderDialogUI();
  }

  private presentWorld(enc: EncounterDefinition, keepPaused: boolean): void {
    const player = this.sim.getPlayer()!;
    const f = flightOf(player);
    this.activeLandmarks = this.sim.landmarks;
    this.lastRouteEvent = '';
    this.lastSurveyCount = f.chart.discoveries.length;
    this.prevLastSkillSequence = player.aero.lastSkillSequence ?? '';
    this.prevFlowChainRank = player.aero.flowChainRank ?? 0;
    this.prevFlowChainTimer = player.aero.flowChainTimer ?? 0;
    this.karmanBreakoutArmed = (player.aero.karmanFraction ?? 0) < 0.85;

    this.sim.setDiscoveredSecrets(this.dossier.atlas?.secrets ?? []);
    this.prevSecretCount = this.sim.getDiscoveredSecrets().size;
    this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
    this.sim.setComfortRoll(this.comfortRoll);
    resetOnFootHeadState(this.onFootHeadState);
    (this.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
    this.camBlendActive = false;
    this.camBlendHasQuat = false;
    this.pendingSpeederFpEnter = false;
    this.orbitYawOffsetRad = null;
    this.rangefinderZoomBlend = 0;
    this.speederLookYaw = 0;
    this.speederLookPitch = 0;
    this.activeSpeederLookPointerId = null;
    this.prevOnFootInteractPressed = false;
    this.prevHandheldScanPulseActive = false;
    this.cloudBreakoutShock = 0;
    this.audio.setSlideScrape?.(false, 'rock', 0);
    this.audio.setRcsJetLevel?.(0, 0);
    this.prevOnFootStepIdx = 0;
    this.prevOnFootWallStepIdx = 0;
    this.prevOnFootGrounded = true;
    this.prevOnFootVelY = 0;
    this.prevOnFootVerb = 'none';
    this.prevOnFootSlideActive = false;
    this.prevToolGrapplePhase = 'idle';
    this.prevToolRepairCompleted = false;
    this.prevToolRangefinderLock = false;
    this.onFootBreathHoldSec = 0;
    this.lastLowO2WarnTime = -10;
    this.lastTouchdownHapticTime = -10;
    this.clearInputsScratch();
    this.prevRcsPosX = false;
    this.prevRcsNegX = false;
    this.prevRcsPosY = false;
    this.prevRcsNegY = false;
    this.prevRcsPosZ = false;
    this.prevRcsNegZ = false;
    this.prevRcsYawPos = false;
    this.prevRcsYawNeg = false;
    this.prevRcsRollPos = false;
    this.prevRcsRollNeg = false;
    this.prevRcsPitchPos = false;
    this.prevRcsPitchNeg = false;
    this.onFootVaultKickPulse = 0;
    this.onFootLandingImpactVy = 0;
    this.wasOnFootRendered = false;
    this.lastWallRunSide = 0;
    this.onFootWallRunYawActive = false;
    this.prevPilotVelValid = false;
    this.prevQuickTurnActive = false;
    this.modalFrameRendered = false;
    this.parkourRunActive = false;
    this.parkourRunElapsedSec = 0;
    this.parkourRunWaypointHit = false;
    this.parkourRunWorldId = this.sim.getActiveWorldId();
    this.speederInterpInitialized = false;
    this.prevMachBoomCount = this.sim.getSpaceDynamicsTelemetry().boomCount;
    this.prevVhfBlackoutActive = false;
    this.releasePointerLockIfActive();

    this.orchestrator.setActiveMode('aircraft');
    this.speederScene.syncWorld(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      this.sim.climate.config,
      this.sim.getLandingDocks(),
      this.sim.getSpeederPropRuntime()
    );
    this.speederScene.setParkedCraftVisual(null);
    this.speederScene.setFirstPersonMode?.(false);
    this.speederScene.setPureFlow?.(Boolean(this.sim.encounter.hudDisabledPureFlow));
    this.renderer.setParkedCraftMount?.(null);
    this.hud.setWrongModeHint?.(null);
    const hudScratch = this.onFootHudScratch;
    hudScratch.interactPrompt = '';
    hudScratch.interactCategory = undefined;
    hudScratch.interactActionVerb = '';
    hudScratch.interactLabel = '';
    hudScratch.interactRequiredTool = 'none';
    hudScratch.interactRequiredToolMissing = false;
    hudScratch.interactRequiredToolHint = '';
    hudScratch.interactHoldProgress = 0;
    this.audio.setWorldAmbienceActive?.(false);
    this.audio.setAircraftAudioActive(true);
    this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);

    const showingLandingShowcase =
      !this.inActiveSession &&
      (Boolean(this.landingScreen?.isVisible()) || this.dialog.open);
    if (this.kneeboardOpen) this.syncCrewCard();
    this.renderer.setCockpitTier(player.tier);
    this.renderer.setPureFlowMode?.(Boolean(this.sim.encounter.hudDisabledPureFlow));
    this.renderer.setFirstPersonPilot?.(false);
    this.renderer.syncEncounterWorld(this.sim);
    this.lastLandingSceneryVisible = null;
    this.syncLandingSceneryVisibility(showingLandingShowcase);
    if (showingLandingShowcase) {
      this.renderer.setCockpitVisible(false);
      this.renderer.setVisorVisible?.(false);
      this.hud.updateSpeederHud(null);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(true);
      this.syncCornerMicroStrip(true, false);
    } else {
      this.renderer.setCockpitVisible(true);
      this.renderer.setVisorVisible?.(true);
      this.renderer.setExternalCameraOverride(false);
      this.hud.updateSpeederHud(null);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(false);
      this.syncCornerMicroStrip(false, true);
    }
    this.syncAtlasState();

    this.hud.notifyEncounterLoaded({
      encounterId: enc.id,
      title: enc.title,
      planetName: enc.planetarySystem?.planetName ?? 'AURELIA-79',
      hasOrbitingMoons: (enc.planetarySystem?.orbitingBodies?.length ?? 0) > 0,
      rivalCount: enc.rivals.length,
      calibrationGateCount: enc.calibrationRings?.length ?? 0,
      isExpedition: enc.title === 'Expedition' || Boolean(this.sim.getPlayer()?.flight?.expedition),
    });

    if (showingLandingShowcase) {
      this.lastTutorialStep = enc.id === 'calibration' ? 0 : -1;
      return;
    }

    if (f.expedition) {
      this.lastTutorialStep = -1;
      // The live drift cue tracks spool-down, separation and the coast.
      // Do not cover it with a fixed-duration descent report on arrival.
      if (f.world === 'roche_slingshot' && f.chorus?.journey?.awaitingDrift) return;
      if (this.sim.passage.inbound) this.hud.showRequestedReport(expeditionVector(this.sim), 6, !keepPaused);
      else this.transmitRadioBark(expeditionVector(this.sim), 6, !keepPaused);
      return;
    }
    this.lastTutorialStep = enc.id === 'calibration' ? 0 : -1;
    if (enc.rivals.length > 0) {
      this.transmitRadioBark(enc.rivals[0].introBark, 6.2, !keepPaused);
    } else if (enc.calibrationRings?.[0]?.instructorPrompt) {
      this.transmitRadioBark(enc.calibrationRings[0].instructorPrompt, 7.2, !keepPaused);
    } else {
      this.transmitRadioBark(`${enc.actLabel} // ${enc.subtitle}`, 5.0, !keepPaused);
    }
  }

  private buildLandingWorldCards(): LandingWorldCard[] {
    return FLIGHT_WORLDS.map((worldId) => {
      const enc = ENCOUNTERS.find((e) => e.id === worldId) ?? ENCOUNTERS[0];
      const ext = enc as ExtendedEncounterDef;
      const sys = ext.planetarySystem;
      const tCfg = ext.terrainConfig;
      const cCfg = ext.climateConfig;
      const gravityG = sys ? sys.surfaceGravity / STANDARD_GRAVITY : 1.0;
      const tempC = cCfg?.seaLevelTempC ?? 15;
      const karmanAltitudeM = sys ? computeWorldAtmosphereProfile(sys).karmanAltitudeM : 1200;
      const biomeTag =
        tCfg?.biome && BIOME_SHORT_TAGS[tCfg.biome]
          ? BIOME_SHORT_TAGS[tCfg.biome]
          : getEncounterWorldSummary(enc).biomeLabel;
      return {
        id: worldId,
        name: REGION_NAMES[worldId] ?? sys?.planetName ?? worldId.toUpperCase(),
        biomeTag,
        gravityG,
        tempC,
        karmanAltitudeM,
        charted: this.dossier.chart.discoveries.includes(worldId),
        surfaceStatus: WORLD_SURFACE_STATUS[worldId],
        accentColor: WORLD_ACCENT_COLORS[worldId],
      };
    });
  }

  private buildLandingCraftCards(): LandingCraftCard[] {
    const activeCraftId = this.nextTier;
    return CRAFT_CATALOG.map((craft) => ({
      id: craft.id,
      tierNumber: craft.tierNumber,
      codeName: craft.codeName,
      title: craft.title,
      tagline: craft.tagline,
      accentColor: craft.accentColor,
      owned: this.dossier.unlockedTiers.includes(craft.id),
      selected: craft.id === activeCraftId,
      costCredits: craft.costCredits,
      requiredXp: craft.requiredXp,
    }));
  }

  private syncLandingScreenState(): void {
    if (!this.landingScreen) return;
    this.landingScreen.update({
      worlds: this.buildLandingWorldCards(),
      crafts: this.buildLandingCraftCards(),
      dossier: {
        xp: this.dossier.xp,
        credits: this.dossier.credits,
        discoveredCount: this.dossier.chart.discoveries.length,
        totalWorlds: FLIGHT_WORLDS.length,
        cradleRatingG: supportRating(this.dossier.chart),
        peakMach: this.dossier.maxMachReached ?? 0,
        peakG: this.dossier.maxGLoaded ?? 1,
        bestFlowChain: this.dossier.bestFlowChain ?? 0,
        labUnlockActive: this.labPreviewAllCraft,
        activeWorldId: this.selectedLandingWorldId,
        activeCraftId: this.nextTier,
        activeMode: this.selectedLandingMode,
        surfaceStatus: WORLD_SURFACE_STATUS[this.selectedLandingWorldId],
      },
    });
  }

  private handleLandingSelectMode(mode: LandingMode): void {
    this.selectedLandingMode = mode;
  }

  private handleLandingSelectWorld(worldId: FlightWorld): void {
    this.selectedLandingWorldId = worldId;
    const enc = ENCOUNTERS.find((e) => e.id === worldId);
    if (enc) {
      this.loadEncounter(region(worldId), true, true);
      const ext = enc as ExtendedEncounterDef;
      const sys = ext.planetarySystem;
      this.landingScreen?.setTelemetry({
        worldName: REGION_NAMES[worldId] ?? sys?.planetName ?? worldId.toUpperCase(),
        gravityG: sys ? sys.surfaceGravity / STANDARD_GRAVITY : 1.0,
        tempC: ext.climateConfig?.seaLevelTempC ?? 15,
        karmanAltitudeM: sys ? computeWorldAtmosphereProfile(sys).karmanAltitudeM : 1200,
        surfaceStatus: WORLD_SURFACE_STATUS[worldId],
      });
    }
    this.syncLandingScreenState();
  }

  private handleLandingSelectCraft(craftId: CraftTierId): void {
    if (this.dossier.unlockedTiers.includes(craftId)) {
      this.trialTier = undefined;
      this.dossier.selectedTier = craftId;
      saveDossier(this.dossier);
    } else if (this.labPreviewAllCraft) {
      this.trialTier = craftId;
    } else {
      return;
    }
    this.refreshHangarLoadout();
    this.syncLandingScreenState();
  }

  private handleLandingToggleLabUnlock(enabled: boolean): void {
    this.labPreviewAllCraft = Boolean(enabled);
    if (!this.labPreviewAllCraft && this.trialTier) {
      this.trialTier = undefined;
      this.refreshHangarLoadout();
    } else {
      this.renderDialogUI();
    }
    this.syncLandingScreenState();
  }

  private handleLandingOpenHangar(tab?: 'missions' | 'hangar' | 'jev' | 'controls'): void {
    this.openedHangarFromLanding = !this.inActiveSession;
    this.landingReturnFocusSelectors = this.openedHangarFromLanding
      ? this.captureLandingFocusSelectors()
      : null;
    this.landingScreen?.hide();
    this.syncLandingSceneryVisibility(this.openedHangarFromLanding);
    this.openHangar(tab ?? 'hangar');
  }

  private handleLandingLaunch(
    mode: LandingMode,
    worldId: FlightWorld,
    craftId: CraftTierId
  ): void {
    // A direct world change can arrive while a sheet is still open. Retire
    // the old sheet before loading, otherwise it hides the new live scene.
    // The dialog's normal "resume" handler belongs to the previous sortie.
    if (this.dialog.open) this.dialog.close('launch');
    if (this.atlasOpen) this.setAtlasOpen(false);
    if (this.kneeboardOpen) this.setKneeboardOpen(false);
    this.selectedLandingMode = mode;
    this.selectedLandingWorldId = worldId;
    if (this.dossier.unlockedTiers.includes(craftId)) {
      this.trialTier = undefined;
      this.dossier.selectedTier = craftId;
      saveDossier(this.dossier);
    } else if (this.labPreviewAllCraft) {
      this.trialTier = craftId;
    }

    this.inActiveSession = true;
    this.openedHangarFromLanding = false;
    this.landingReturnFocusSelectors = null;
    this.landingScreen?.hide();
    this.syncLandingSceneryVisibility(false);
    this.audio.unlock();
    this.audio.setPaused(false);

    if (mode === 'expedition') {
      this.loadEncounter(region(worldId), false, true);
      return;
    }

    if (mode === 'hoverboard' || mode === 'windsurf') {
      this.loadEncounter(region(worldId), false, true);
      this.launchDirectlyIntoSpeeder(mode);
      return;
    }

    if (mode === 'on_foot') {
      this.loadEncounter(region(worldId), false, true);
      this.launchDirectlyIntoOnFoot();
      return;
    }

    const enc = ENCOUNTERS.find((e) => e.id === worldId) ?? ENCOUNTERS[0];
    this.loadEncounter(enc, false, false);
  }

  private applyLandingShowcaseCamera(dt: number): void {
    this.landingShowcaseTime += dt;
    const enc = this.currentEncounter;
    const sp = enc.playerSpawnPos;
    const sv = enc.playerSpawnVel;
    const vLen = Math.hypot(sv.x, sv.z);
    const fx = vLen > 1e-3 ? sv.x / vLen : 0;
    const fz = vLen > 1e-3 ? sv.z / vLen : -1;
    const rx = -fz;
    const rz = fx;

    const focusX = sp.x + fx * 190;
    const focusZ = sp.z + fz * 190;
    const focusSurf = sampleSurfaceMaterial(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      this.sim.climate.config,
      this.sim.getLandingDocks(),
      focusX,
      focusZ,
      this.landingShowcaseTime,
      this.surfaceSampleScratch
    );
    const focusY = Math.max(sp.y - 12, focusSurf.effectiveSurfaceY + 26);

    const sway = Math.sin(this.landingShowcaseTime * 0.14) * 0.62;
    const dist = 175;
    const camX = focusX - (fx * Math.cos(sway) + rx * Math.sin(sway)) * dist;
    const camZ = focusZ - (fz * Math.cos(sway) + rz * Math.sin(sway)) * dist;
    const camSurf = sampleSurfaceMaterial(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      this.sim.climate.config,
      this.sim.getLandingDocks(),
      camX,
      camZ,
      this.landingShowcaseTime,
      this.surfaceSampleScratch
    );
    const camY = Math.max(
      sp.y + 28 + Math.sin(this.landingShowcaseTime * 0.22) * 10,
      camSurf.effectiveSurfaceY + 34
    );

    this.landingCamPosScratch.x = camX;
    this.landingCamPosScratch.y = camY;
    this.landingCamPosScratch.z = camZ;
    this.landingCamLookAtScratch.x = focusX;
    this.landingCamLookAtScratch.y = focusY;
    this.landingCamLookAtScratch.z = focusZ;

    this.renderer.setCockpitVisible(false);
    this.renderer.setExternalCameraOverride(
      true,
      this.landingCamPosScratch,
      this.landingCamLookAtScratch,
      62
    );
  }

  private findValidSpeederSpawn(
    kind: SpeederKind,
    preferWorldDock: boolean
  ): {
    parkX: number;
    parkY: number;
    parkZ: number;
    boardX: number;
    boardY: number;
    boardZ: number;
    yaw: number;
    parkOnWater: boolean;
  } {
    const biome = this.sim.terrain.config.biome;
    const terrain = this.sim.terrain;
    const climate = this.sim.climate.config;
    const docks = this.sim.getLandingDocks();
    const player = this.sim.getPlayer();
    const baseX = player?.pos.x ?? 0;
    const baseZ = player?.pos.z ?? 0;
    let yaw = 0;
    if (player) {
      const axes = bodyAxes(player.quat);
      if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
        yaw = Math.atan2(-axes.forward.x, -axes.forward.z);
      }
    }

    const s = this.surfaceSampleScratch;

    // 1. Landing-screen windsurf launches prefer open water right off a water-ramp dock.
    if (kind === 'windsurf' && preferWorldDock) {
      for (let i = 0; i < docks.length; i++) {
        const dock = docks[i];
        if (!dock.hasRampToWater) continue;
        const sinD = Math.sin(dock.yawRad);
        const cosD = Math.cos(dock.yawRad);
        const wx = dock.pos.x + sinD * (dock.lengthM * 0.5 + 14);
        const wz = dock.pos.z + cosD * (dock.lengthM * 0.5 + 14);
        sampleSurfaceMaterial(biome, terrain, climate, docks, wx, wz, this.sim.simTime, s);
        if (s.isOverWater && s.waterHeight > -900 && s.kind !== 'dock') {
          const waterY = s.effectiveSurfaceY;
          return {
            parkX: dock.pos.x,
            parkY: dock.deckY,
            parkZ: dock.pos.z,
            boardX: wx,
            boardY: waterY + 0.14,
            boardZ: wz,
            yaw: dock.yawRad + Math.PI,
            parkOnWater: false,
          };
        }
      }
    }

    // 2. Landing-screen hoverboard launches prefer a scenic retro-1979 dock deck if available.
    if (kind === 'hoverboard' && preferWorldDock && docks.length > 0) {
      const dock = docks[0];
      const sinD = Math.sin(dock.yawRad);
      const cosD = Math.cos(dock.yawRad);
      const parkDist = -Math.min(4, dock.lengthM * 0.18);
      const boardDist = Math.min(4.8, dock.lengthM * 0.22);
      const px = dock.pos.x + sinD * parkDist;
      const pz = dock.pos.z + cosD * parkDist;
      const bx = dock.pos.x + sinD * boardDist;
      const bz = dock.pos.z + cosD * boardDist;
      sampleSurfaceMaterial(biome, terrain, climate, docks, bx, bz, this.sim.simTime, s);
      return {
        parkX: px,
        parkY: dock.deckY,
        parkZ: pz,
        boardX: bx,
        boardY: s.effectiveSurfaceY + 0.85,
        boardZ: bz,
        yaw: dock.yawRad + Math.PI,
        parkOnWater: false,
      };
    }

    // 3. Direct surface sample beneath player (with shoreline open-water search for windsurf).
    let sx = baseX;
    let sz = baseZ;
    sampleSurfaceMaterial(biome, terrain, climate, docks, sx, sz, this.sim.simTime, s);
    if (kind === 'windsurf' && (!s.isOverWater || s.kind === 'dock')) {
      const radii = preferWorldDock
        ? [45, 95, 160, 260, 420, 620, 880]
        : [25, 60, 110, 180];
      const steps = preferWorldDock ? 12 : 8;
      outer: for (let rIdx = 0; rIdx < radii.length; rIdx++) {
        const r = radii[rIdx];
        for (let aIdx = 0; aIdx < steps; aIdx++) {
          const ang = (aIdx / steps) * Math.PI * 2;
          const cx = baseX + Math.cos(ang) * r;
          const cz = baseZ + Math.sin(ang) * r;
          sampleSurfaceMaterial(biome, terrain, climate, docks, cx, cz, this.sim.simTime, s);
          if (s.isOverWater && s.waterHeight > -900 && s.kind !== 'dock') {
            sx = cx;
            sz = cz;
            break outer;
          }
        }
      }
      sampleSurfaceMaterial(biome, terrain, climate, docks, sx, sz, this.sim.simTime, s);
    }

    const parkY = s.effectiveSurfaceY;
    const parkOnWater = s.isOverWater && s.kind !== 'dock';
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const bx = sx + fx * 3.6 - rx * 2.2;
    const bz = sz + fz * 3.6 - rz * 2.2;
    sampleSurfaceMaterial(biome, terrain, climate, docks, bx, bz, this.sim.simTime, s);
    const clearance = kind === 'windsurf' ? (s.isOverWater ? 0.14 : 0.18) : s.isOverWater ? 0.92 : 0.85;

    return {
      parkX: sx,
      parkY,
      parkZ: sz,
      boardX: bx,
      boardY: s.effectiveSurfaceY + clearance,
      boardZ: bz,
      yaw,
      parkOnWater,
    };
  }

  private findValidOnFootSpawn(preferWorldDock = false, atCourse = false): {
    parkX: number;
    parkY: number;
    parkZ: number;
    footX: number;
    footY: number;
    footZ: number;
    yaw: number;
    parkOnWater: boolean;
  } {
    const biome = this.sim.terrain.config.biome;
    const terrain = this.sim.terrain;
    const climate = this.sim.climate.config;
    const docks = this.sim.getLandingDocks();
    const player = this.sim.getPlayer();
    const baseX = player?.pos.x ?? 0;
    const baseY = player?.pos.y ?? 2;
    const baseZ = player?.pos.z ?? 0;
    let yaw = 0;
    if (player) {
      const axes = bodyAxes(player.quat);
      if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
        yaw = Math.atan2(-axes.forward.x, -axes.forward.z);
      }
    }
    const s = this.surfaceSampleScratch;
    const directSurf = this.sampleCraftParkingSurface(baseX, baseY, baseZ, s);
    const directIsDry = !directSurf.onWater;
    const directAgl = Math.abs(baseY - directSurf.y);

    const buildSpawnFromPilotPoint = (
      fxPos: number,
      fzPos: number,
      facingYaw: number,
      preferredParkDist = 8.5,
      minFootY?: number
    ) => {
      sampleSurfaceMaterial(biome, terrain, climate, docks, fxPos, fzPos, this.sim.simTime, s);
      const footY =
        typeof minFootY === 'number' && Number.isFinite(minFootY)
          ? Math.max(s.effectiveSurfaceY, minFootY)
          : s.effectiveSurfaceY;
      const fwdX = -Math.sin(facingYaw);
      const fwdZ = -Math.cos(facingYaw);
      const rightX = Math.cos(facingYaw);
      const rightZ = -Math.sin(facingYaw);
      const support = this.sampleSupportDeckInfo(fxPos, footY, fzPos);
      const { halfSpan, halfLength, foreLength, aftLength } = this.getCraftHalfExtents();
      const narrowPier =
        support !== null &&
        (support.widthM < (halfSpan + 0.40) * 2 ||
          support.lengthM < foreLength + aftLength + 4.0);
      const nearVineAnchor = this.isNearVineAnchor(fxPos, fzPos, 14);
      const allowForwardCandidate = !narrowPier && !nearVineAnchor;
      const allowFrontParking = allowForwardCandidate && !atCourse;
      const offCorridorDist = 12.5;
      const rearDist = narrowPier
        ? Math.max(9.8, preferredParkDist)
        : Math.max(8.5, preferredParkDist);
      const lateralOffset =
        support !== null
          ? narrowPier
            ? 0
            : Math.min(3.6, Math.max(0, support.widthM * 0.5 - halfSpan - 0.40))
          : 3.6;
      const offsets: readonly [number, number][] =
        lateralOffset > 0
          ? allowFrontParking
            ? [
                [-fwdX * rearDist + rightX * lateralOffset, -fwdZ * rearDist + rightZ * lateralOffset],
                [-fwdX * rearDist - rightX * lateralOffset, -fwdZ * rearDist - rightZ * lateralOffset],
                [-fwdX * rearDist, -fwdZ * rearDist],
                [fwdX * rearDist, fwdZ * rearDist],
                [rightX * rearDist, rightZ * rearDist],
                [-rightX * rearDist, -rightZ * rearDist],
                [fwdX * rearDist + rightX * lateralOffset, fwdZ * rearDist + rightZ * lateralOffset],
              ]
            : [
                [-fwdX * rearDist + rightX * lateralOffset, -fwdZ * rearDist + rightZ * lateralOffset],
                [-fwdX * rearDist - rightX * lateralOffset, -fwdZ * rearDist - rightZ * lateralOffset],
                [-fwdX * rearDist, -fwdZ * rearDist],
                [rightX * offCorridorDist, rightZ * offCorridorDist],
                [-rightX * offCorridorDist, -rightZ * offCorridorDist],
              ]
          : allowFrontParking
            ? [
                [-fwdX * rearDist, -fwdZ * rearDist],
                [fwdX * rearDist, fwdZ * rearDist],
                [rightX * rearDist, rightZ * rearDist],
                [-rightX * rearDist, -rightZ * rearDist],
              ]
            : nearVineAnchor && narrowPier
              ? [
                  [rightX * 14.5, rightZ * 14.5],
                  [-rightX * 14.5, -rightZ * 14.5],
                  [-fwdX * rearDist, -fwdZ * rearDist],
                ]
              : [
                  [-fwdX * rearDist, -fwdZ * rearDist],
                  [rightX * offCorridorDist, rightZ * offCorridorDist],
                  [-rightX * offCorridorDist, -rightZ * offCorridorDist],
                ];
      let parkX = fxPos - fwdX * rearDist + rightX * lateralOffset;
      let parkZ = fzPos - fwdZ * rearDist + rightZ * lateralOffset;
      let parkY = footY;
      let parkOnWater = false;
      let foundSupportedDryPark = false;
      let foundDryFallback = false;
      for (let i = 0; i < offsets.length; i++) {
        const cx = fxPos + offsets[i][0];
        const cz = fzPos + offsets[i][1];
        if (this.isNearVineAnchor(cx, cz, 14)) {
          continue;
        }
        const resolved = this.sampleCraftParkingSurface(cx, footY, cz, s);
        if (!resolved.onWater) {
          const supported = this.isCraftFootprintSupported(
            cx,
            footY,
            cz,
            facingYaw,
            resolved.y,
            s,
            halfSpan,
            halfLength
          );
          if (!foundDryFallback && !(narrowPier && resolved.onDeck && !supported)) {
            parkX = cx;
            parkZ = cz;
            parkY = resolved.y;
            parkOnWater = false;
            foundDryFallback = true;
          }
          if (supported) {
            parkX = cx;
            parkZ = cz;
            parkY = resolved.y;
            parkOnWater = false;
            foundSupportedDryPark = true;
            break;
          }
        }
      }
      if (!foundSupportedDryPark && !foundDryFallback) {
        if (nearVineAnchor || this.isNearVineAnchor(parkX, parkZ, 14)) {
          this.pickSafeLateralWaterFloat(
            fxPos,
            fzPos,
            fwdX,
            fwdZ,
            rightX,
            rightZ,
            this.parkedCraftPosScratch
          );
          parkX = this.parkedCraftPosScratch.x;
          parkZ = this.parkedCraftPosScratch.z;
        }
        const resolved = this.sampleCraftParkingSurface(parkX, footY, parkZ, s);
        parkY = resolved.y;
        parkOnWater = resolved.onWater;
      }
      if (!parkOnWater) {
        this.parkedCraftPosScratch.x = parkX;
        this.parkedCraftPosScratch.y = parkY;
        this.parkedCraftPosScratch.z = parkZ;
        this.reclampParkedCraftLateral(this.parkedCraftPosScratch, footY, 2.5, facingYaw);
        const postReclampDist = Math.hypot(
          this.parkedCraftPosScratch.x - fxPos,
          this.parkedCraftPosScratch.z - fzPos
        );
        if (
          postReclampDist >= Math.max(foreLength, halfLength) + 2.0 &&
          !this.isNearVineAnchor(this.parkedCraftPosScratch.x, this.parkedCraftPosScratch.z, 14)
        ) {
          parkX = this.parkedCraftPosScratch.x;
          parkZ = this.parkedCraftPosScratch.z;
        } else {
          this.pickSafeLateralWaterFloat(
            fxPos,
            fzPos,
            fwdX,
            fwdZ,
            rightX,
            rightZ,
            this.parkedCraftPosScratch
          );
          parkX = this.parkedCraftPosScratch.x;
          parkZ = this.parkedCraftPosScratch.z;
          const resolved = this.sampleCraftParkingSurface(parkX, footY, parkZ, s);
          parkY = resolved.y;
          parkOnWater = resolved.onWater;
        }
      }
      return {
        parkX,
        parkY,
        parkZ,
        footX: fxPos,
        footY,
        footZ: fzPos,
        yaw: facingYaw,
        parkOnWater,
      };
    };

    const course = atCourse && this.sim.getParkourCourse();
    if (course) {
      const { x, y, z } = course.startPos;
      return buildSpawnFromPilotPoint(x, z, course.startYaw, 12, y);
    }

    // 1. Prefer verified dry retro-1979 dock deck when launching directly or auto-landing from airborne/over-water.
    if (preferWorldDock || !directIsDry || directAgl > 4.5) {
      if (docks.length > 0) {
        let bestDock = docks[0];
        let bestDistSq = Infinity;
        for (let i = 0; i < docks.length; i++) {
          const d = docks[i];
          const dx = d.pos.x - baseX;
          const dz = d.pos.z - baseZ;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestDock = d;
          }
        }
        const sinD = Math.sin(bestDock.yawRad);
        const cosD = Math.cos(bestDock.yawRad);
        const narrowDock = bestDock.widthM <= 8;
        const { halfSpan, halfLength } = this.getCraftHalfExtents();
        const footDist = Math.min(4.8, bestDock.lengthM * 0.24);
        const maxRear =
          bestDock.lengthM >= (halfLength + 0.40) * 2
            ? Math.max(0, bestDock.lengthM * 0.5 - halfLength - 0.40)
            : Math.max(4.8, bestDock.lengthM * 0.5 - 2.6);
        const parkDist = narrowDock
          ? -Math.min(maxRear, Math.max(4.8, 9.8 - footDist))
          : -Math.min(maxRear, Math.min(4.8, bestDock.lengthM * 0.22));
        // Pilot yaw = bestDock.yawRad + PI -> pilot right = (-cosD, sinD). Offset laterally so 3P cam clears craft nose.
        const parkLat = narrowDock
          ? 0
          : Math.min(3.6, Math.max(0, bestDock.widthM * 0.5 - halfSpan - 0.40));
        const craftYaw = bestDock.yawRad + Math.PI;
        let px = bestDock.pos.x + sinD * parkDist - cosD * parkLat;
        let pz = bestDock.pos.z + cosD * parkDist + sinD * parkLat;
        if (
          parkLat > 0 &&
          !this.isCraftFootprintSupported(
            px,
            bestDock.deckY,
            pz,
            craftYaw,
            bestDock.deckY,
            s,
            halfSpan,
            halfLength
          )
        ) {
          px = bestDock.pos.x + sinD * parkDist;
          pz = bestDock.pos.z + cosD * parkDist;
        }
        const fxPos = bestDock.pos.x + sinD * footDist;
        const fzPos = bestDock.pos.z + cosD * footDist;
        sampleSurfaceMaterial(biome, terrain, climate, docks, fxPos, fzPos, this.sim.simTime, s);
        if (!s.isOverWater || s.kind === 'dock') {
          return {
            parkX: px,
            parkY: bestDock.deckY,
            parkZ: pz,
            footX: fxPos,
            footY: s.kind === 'dock' ? bestDock.deckY : s.effectiveSurfaceY,
            footZ: fzPos,
            yaw: craftYaw,
            parkOnWater: false,
          };
        }
      }

      // 2. Try radial dry shoreline/plateau search near player position before falling back to parkour start.
      const radii = [18, 42, 75, 120, 180, 260, 420, 650, 950];
      let fallbackSlopeHit: { x: number; z: number } | null = null;
      for (let rIdx = 0; rIdx < radii.length; rIdx++) {
        const r = radii[rIdx];
        for (let aIdx = 0; aIdx < 16; aIdx++) {
          const ang = (aIdx / 16) * Math.PI * 2;
          const cx = baseX + Math.cos(ang) * r;
          const cz = baseZ + Math.sin(ang) * r;
          sampleSurfaceMaterial(biome, terrain, climate, docks, cx, cz, this.sim.simTime, s);
          if (!s.isOverWater || s.kind === 'dock') {
            if (s.normal.y >= 0.72) {
              return buildSpawnFromPilotPoint(cx, cz, yaw);
            }
            if (!fallbackSlopeHit && s.normal.y >= 0.5) {
              fallbackSlopeHit = { x: cx, z: cz };
            }
          }
        }
      }
      if (fallbackSlopeHit) {
        return buildSpawnFromPilotPoint(fallbackSlopeHit.x, fallbackSlopeHit.z, yaw);
      }

      // 3. Verified dry parkour course start pad fallback.
      const course = this.sim.getParkourCourse();
      if (course) {
        const dx = course.finishPos.x - course.startPos.x;
        const dz = course.finishPos.z - course.startPos.z;
        const cYaw = Math.hypot(dx, dz) > 1e-3 ? Math.atan2(-dx, -dz) : yaw;
        return buildSpawnFromPilotPoint(course.startPos.x, course.startPos.z, cYaw, 8.5, course.startPos.y);
      }
    }

    // 4. Already near dry ground: keep craft >=8.5m behind and 3.6m right of pilot so 3P chase cam stays clear.
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const candX = baseX + fx * 8.5 - rx * 3.6;
    const candZ = baseZ + fz * 8.5 - rz * 3.6;
    const candSurf = this.sampleCraftParkingSurface(candX, baseY, candZ, s);
    if (!candSurf.onWater && !this.isNearVineAnchor(baseX, baseZ, 14)) {
      const footY = candSurf.y;
      const parkSurf = this.sampleCraftParkingSurface(baseX, baseY, baseZ, s);
      return {
        parkX: baseX,
        parkY: parkSurf.y,
        parkZ: baseZ,
        footX: candX,
        footY,
        footZ: candZ,
        yaw,
        parkOnWater: parkSurf.onWater,
      };
    }
    return buildSpawnFromPilotPoint(baseX, baseZ, yaw);
  }

  private launchDirectlyIntoOnFoot(atCourse = false): void {
    const player = this.sim.getPlayer();
    if (!player) return;
    const spawn = this.findValidOnFootSpawn(true, atCourse);
    this.lastExteriorMode = 'on_foot';
    this.nonAircraftCameraMode = this.onFootFirstPerson ? 'first_person' : this.speederCameraMode;
    this.parkedCraftPosScratch.x = spawn.parkX;
    this.parkedCraftPosScratch.y = spawn.parkY;
    this.parkedCraftPosScratch.z = spawn.parkZ;
    this.pendingHotSwapPosScratch.x = spawn.footX;
    this.pendingHotSwapPosScratch.y = spawn.footY;
    this.pendingHotSwapPosScratch.z = spawn.footZ;
    this.pendingHotSwapVelScratch.x = 0;
    this.pendingHotSwapVelScratch.y = 0;
    this.pendingHotSwapVelScratch.z = 0;
    this.pendingHotSwapYaw = spawn.yaw;

    this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, spawn.yaw, spawn.parkOnWater);
    this.sim.deployOnFoot({
      pos: this.pendingHotSwapPosScratch,
      yaw: spawn.yaw,
      vel: this.pendingHotSwapVelScratch,
      preserveParkedCraftPos: true,
    });
    this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, spawn.yaw, spawn.parkOnWater);
    const ofs = this.sim.getOnFootState() as OnFootState;
    ofs.grounded = true;
    ofs.swimming = false;
    ofs.wading = false;
    this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
    this.sim.setComfortRoll(this.comfortRoll);
    resetOnFootHeadState(this.onFootHeadState);
    (this.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
    this.camBlendActive = false;
    this.camBlendHasQuat = false;
    this.pendingSpeederFpEnter = false;
    this.rangefinderZoomBlend = 0;
    this.prevOnFootStepIdx = 0;
    this.prevOnFootWallStepIdx = 0;
    this.prevOnFootGrounded = true;
    this.prevOnFootVelY = 0;
    this.prevOnFootVerb = 'none';
    this.prevOnFootSlideActive = false;
    this.prevToolGrapplePhase = 'idle';
    this.prevToolRepairCompleted = false;
    this.prevToolRangefinderLock = false;
    this.lastWallRunSide = 0;
    this.onFootWallRunYawActive = false;
    this.prevPilotVelValid = false;
    this.prevQuickTurnActive = false;
    this.parkourRunActive = false;
    this.parkourRunElapsedSec = 0;
    this.parkourRunWaypointHit = false;

    this.orchestrator.setActiveMode('on_foot');
    this.orchestrator.state.craftTier = player.tier;
    this.orchestrator.state.parkedCraftPos.x = spawn.parkX;
    this.orchestrator.state.parkedCraftPos.y = spawn.parkY;
    this.orchestrator.state.parkedCraftPos.z = spawn.parkZ;
    this.orchestrator.state.parkedCraftYaw = spawn.yaw;
    this.orchestrator.state.parkedOnWater = spawn.parkOnWater;
    this.orchestrator.state.canopyOpen = 0.35;
    this.orchestrator.state.rampDeploy = 1;

    const mount = this.orchestrator.getCraftMountVisual(player.tier);
    this.speederScene.setParkedCraftVisual(mount);
    this.renderer.setParkedCraftMount?.(mount);
    this.speederScene.setFirstPersonMode?.(this.onFootFirstPerson);
    this.speederScene.resetCamera(this.pendingHotSwapPosScratch, spawn.yaw);
    this.renderer.setCockpitVisible(false);
    this.renderer.setFirstPersonPilot?.(this.onFootFirstPerson);
    this.renderer.setVisorVisible?.(this.onFootFirstPerson);
    this.syncLandingSceneryVisibility(false);
    this.hud.updateSpeederHud(null);
    this.hud.setSpeederModeActive(false);
    this.audio.setWorldAmbienceActive?.(true);
    this.audio.setAircraftAudioActive(false, true);
    this.audio.triggerHydraulicGear?.(true);
    this.clearFlightInput();
    this.syncSpeederFrame(FIXED_DT, 1);
    this.transmitRadioBark(
      'ON FOOT  /  SHIFT SPRINT  ·  SPACE VAULT  ·  C SLIDE',
      2.4,
      false
    );
  }

  private launchDirectlyIntoSpeeder(kind: SpeederKind): void {
    const player = this.sim.getPlayer();
    if (!player) return;
    const spawn = this.findValidSpeederSpawn(kind, true);
    this.lastSpeederKind = kind;
    this.lastExteriorMode = kind;
    this.nonAircraftCameraMode = this.speederCameraMode;
    this.parkedCraftPosScratch.x = spawn.parkX;
    this.parkedCraftPosScratch.y = spawn.parkY;
    this.parkedCraftPosScratch.z = spawn.parkZ;
    this.speederTargetPosScratch.x = spawn.boardX;
    this.speederTargetPosScratch.y = spawn.boardY;
    this.speederTargetPosScratch.z = spawn.boardZ;
    this.speederTargetYaw = spawn.yaw;

    this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, spawn.yaw, spawn.parkOnWater);
    this.sim.deploySpeeder(kind, this.speederTargetPosScratch, spawn.yaw);
    this.parkourRunActive = false;
    this.parkourRunElapsedSec = 0;
    this.parkourRunWaypointHit = false;
    this.speederInterpInitialized = false;
    this.orchestrator.setActiveMode(kind);
    this.orchestrator.state.craftTier = player.tier;
    this.orchestrator.state.parkedCraftPos.x = spawn.parkX;
    this.orchestrator.state.parkedCraftPos.y = spawn.parkY;
    this.orchestrator.state.parkedCraftPos.z = spawn.parkZ;
    this.orchestrator.state.parkedCraftYaw = spawn.yaw;
    this.orchestrator.state.parkedOnWater = spawn.parkOnWater;
    this.orchestrator.state.canopyOpen = 0.35;
    this.orchestrator.state.rampDeploy = 1;

    const mount = this.orchestrator.getCraftMountVisual(player.tier);
    this.speederScene.setParkedCraftVisual(mount);
    this.renderer.setParkedCraftMount?.(mount);
    this.speederScene.setFirstPersonMode?.(false);
    this.speederScene.resetCamera(this.speederTargetPosScratch, spawn.yaw);
    this.renderer.setCockpitVisible(false);
    this.renderer.setVisorVisible?.(false);
    this.renderer.setFirstPersonPilot?.(false);
    this.hud.updateOnFootHud?.(null);
    this.hud.setSpeederModeActive(true);
    this.audio.setWorldAmbienceActive?.(true);
    this.audio.setAircraftAudioActive(false, true);
    this.audio.triggerHydraulicGear?.(true);
    this.clearFlightInput();
    this.syncSpeederFrame(FIXED_DT, 1);
    this.transmitRadioBark(
      kind === 'windsurf'
        ? 'HYDRO-SAIL  /  WASD STEER  ·  SPACE SHEET IN'
        : 'COANDA-II  /  WASD CARVE  ·  SPACE JUMP',
      2.2,
      false
    );
  }

  private fillSpeederInputFromKeys(out: SpeederControlInput): void {
    out.forward = this.pressedCodes.has('KeyW') || this.pressedCodes.has('ArrowUp');
    out.back = this.pressedCodes.has('KeyS') || this.pressedCodes.has('ArrowDown');
    out.left = this.pressedCodes.has('KeyA') || this.pressedCodes.has('ArrowLeft');
    out.right = this.pressedCodes.has('KeyD') || this.pressedCodes.has('ArrowRight');
    out.jumpOrSheet = this.pressedCodes.has('Space');
    out.boost =
      this.pressedCodes.has('ShiftLeft') ||
      this.pressedCodes.has('ShiftRight') ||
      this.pressedCodes.has('KeyN') ||
      this.pressedCodes.has('ControlLeft') ||
      this.pressedCodes.has('ControlRight');
    out.trick =
      this.pressedCodes.has('KeyQ') ||
      this.pressedCodes.has('KeyE') ||
      this.pressedCodes.has('KeyK');
    out.cameraToggle = false;
  }

  private fillOnFootInputFromKeys(dt: number): void {
    const keyTurn =
      (this.pressedCodes.has('ArrowLeft') ? 1 : 0) -
      (this.pressedCodes.has('ArrowRight') ? 1 : 0);
    const lookYawDelta =
      this.pendingOnFootLookYaw + keyTurn * LaminarApp.ON_FOOT_KEY_TURN_RATE * dt;
    const lookPitchDelta = this.pendingOnFootLookPitch;
    this.pendingOnFootLookYaw = 0;
    this.pendingOnFootLookPitch = 0;
    const toolSelect = this.pendingToolSelect;
    const toolCycleDelta = this.pendingToolCycleDelta;
    const toolCancel = this.pendingToolCancel;
    this.pendingToolSelect = null;
    this.pendingToolCycleDelta = 0;
    this.pendingToolCancel = false;

    const interactPressed = this.pressedCodes.has('KeyE');
    let effectiveToolSelect = toolSelect;
    if (interactPressed && !this.prevOnFootInteractPressed) {
      const nearest = this.sim.getNearestInteractable();
      if (nearest.found && nearest.canInteract) {
        const reqTool = nearest.requiredTool ?? nearest.item?.requiresTool ?? 'none';
        if (reqTool !== 'none' && this.sim.getOnFootState().activeTool !== reqTool) {
          effectiveToolSelect = reqTool;
          this.hud.clearTransientCameraToast?.();
          this.playCockpitFoley('crt');
        }
      }
    }
    this.prevOnFootInteractPressed = interactPressed;

    const extInput = this.onFootInputScratch;
    extInput.forward = this.pressedCodes.has('KeyW') || this.pressedCodes.has('ArrowUp');
    extInput.back = this.pressedCodes.has('KeyS') || this.pressedCodes.has('ArrowDown');
    extInput.left = this.pressedCodes.has('KeyA');
    extInput.right = this.pressedCodes.has('KeyD');
    extInput.jump = this.pressedCodes.has('Space');
    extInput.crouchOrSlide =
      this.pressedCodes.has('KeyC') ||
      this.pressedCodes.has('ControlLeft') ||
      this.pressedCodes.has('ControlRight');
    extInput.sprint = this.pressedCodes.has('ShiftLeft') || this.pressedCodes.has('ShiftRight');
    extInput.quickTurn = this.pressedCodes.has('KeyQ');
    extInput.interact = interactPressed;
    extInput.scanner = this.pressedCodes.has('KeyR');
    extInput.grapple = this.pressedCodes.has('KeyF');
    extInput.cameraToggle = false;
    extInput.lookYawDelta = lookYawDelta;
    extInput.lookPitchDelta = lookPitchDelta;
    extInput.toolSelect = effectiveToolSelect;
    extInput.toolCycleDelta = toolCycleDelta;
    extInput.toolCancel = toolCancel;
    this.sim.setOnFootInput(extInput);
  }

  private captureSpeederPrevState(): void {
    const hb = this.sim.getHoverboardState();
    this.hbPrevPosScratch.x = hb.pos.x;
    this.hbPrevPosScratch.y = hb.pos.y;
    this.hbPrevPosScratch.z = hb.pos.z;
    this.hbPrevYaw = hb.yaw;
    const ws = this.sim.getWindsurfState();
    this.wsPrevPosScratch.x = ws.pos.x;
    this.wsPrevPosScratch.y = ws.pos.y;
    this.wsPrevPosScratch.z = ws.pos.z;
    this.wsPrevYaw = ws.headingRad;
    this.speederInterpInitialized = true;
  }

  private interpolateSpeederHoverboard(raw: HoverboardState, alpha: number): HoverboardState {
    const dst = this.hbRenderScratch;
    Object.assign(dst, raw);
    const hasPrev = Boolean(raw.prevPos) || this.speederInterpInitialized;
    const px = raw.prevPos ? raw.prevPos.x : this.hbPrevPosScratch.x;
    const py = raw.prevPos ? raw.prevPos.y : this.hbPrevPosScratch.y;
    const pz = raw.prevPos ? raw.prevPos.z : this.hbPrevPosScratch.z;
    const pyaw = raw.prevYaw !== undefined ? raw.prevYaw : this.hbPrevYaw;
    if (hasPrev) {
      this.hbInterpPosScratch.x = px + (raw.pos.x - px) * alpha;
      this.hbInterpPosScratch.y = py + (raw.pos.y - py) * alpha;
      this.hbInterpPosScratch.z = pz + (raw.pos.z - pz) * alpha;
      dst.pos = this.hbInterpPosScratch;
      dst.yaw = lerpAngleRad(pyaw, raw.yaw, alpha);
    }
    return dst;
  }

  private interpolateSpeederWindsurf(raw: WindsurfState, alpha: number): WindsurfState {
    const dst = this.wsRenderScratch;
    Object.assign(dst, raw);
    const hasPrev = Boolean(raw.prevPos) || this.speederInterpInitialized;
    const px = raw.prevPos ? raw.prevPos.x : this.wsPrevPosScratch.x;
    const py = raw.prevPos ? raw.prevPos.y : this.wsPrevPosScratch.y;
    const pz = raw.prevPos ? raw.prevPos.z : this.wsPrevPosScratch.z;
    const pyaw = raw.prevYaw !== undefined ? raw.prevYaw : this.wsPrevYaw;
    if (hasPrev) {
      this.wsInterpPosScratch.x = px + (raw.pos.x - px) * alpha;
      this.wsInterpPosScratch.y = py + (raw.pos.y - py) * alpha;
      this.wsInterpPosScratch.z = pz + (raw.pos.z - pz) * alpha;
      dst.pos = this.wsInterpPosScratch;
      dst.headingRad = lerpAngleRad(pyaw, raw.headingRad, alpha);
    }
    return dst;
  }

  private handleMountToggleKey(): void {
    const mode = this.sim.getVehicleMode();
    if (mode === 'boarding' || this.orchestrator.state.active) return;
    if (mode === 'aircraft') {
      this.beginVehicleTransition(this.lastExteriorMode);
    } else {
      this.beginVehicleTransition('aircraft');
    }
  }

  private handleToggleOnFootKey(): void {
    const mode = this.sim.getVehicleMode();
    if (mode === 'boarding' || this.orchestrator.state.active) return;
    if (mode === 'on_foot') {
      this.beginVehicleTransition('aircraft');
    } else {
      this.beginVehicleTransition('on_foot');
    }
  }

  private handleCraftRecall(): void {
    const mode = this.sim.getVehicleMode();
    if (mode !== 'on_foot' || this.orchestrator.state.active) return;
    const ofs = this.sim.getOnFootState();
    const parked = this.orchestrator.state.parkedCraftPos;
    const dist = Math.hypot(
      parked.x - ofs.pos.x,
      parked.y - ofs.pos.y,
      parked.z - ofs.pos.z
    );
    if (dist > 25) {
      // Stage parked craft safely near the player instead of a terrain-clipping straight-line camera flight.
      const fwdX = -Math.sin(ofs.yaw);
      const fwdZ = -Math.cos(ofs.yaw);
      const rightX = Math.cos(ofs.yaw);
      const rightZ = -Math.sin(ofs.yaw);
      const offsets: readonly [number, number][] = [
        [fwdX * 6.5 + rightX * 1.6, fwdZ * 6.5 + rightZ * 1.6],
        [fwdX * 6.5 - rightX * 1.6, fwdZ * 6.5 - rightZ * 1.6],
        [rightX * 6.5, rightZ * 6.5],
        [-rightX * 6.5, -rightZ * 6.5],
        [-fwdX * 6.5, -fwdZ * 6.5],
      ];
      let stageX = ofs.pos.x + fwdX * 6.5;
      let stageZ = ofs.pos.z + fwdZ * 6.5;
      let stageY = ofs.groundHeight;
      let stageOnWater = ofs.swimming;
      const s = this.surfaceSampleScratch;
      let foundDry = false;
      for (let i = 0; i < offsets.length; i++) {
        const cx = ofs.pos.x + offsets[i][0];
        const cz = ofs.pos.z + offsets[i][1];
        const resolved = this.sampleCraftParkingSurface(cx, ofs.pos.y, cz, s);
        if (!resolved.onWater) {
          stageX = cx;
          stageZ = cz;
          stageY = resolved.y;
          stageOnWater = false;
          foundDry = true;
          break;
        }
      }
      if (!foundDry) {
        const fallback = this.sampleCraftParkingSurface(stageX, ofs.pos.y, stageZ, s);
        stageY = fallback.y;
        stageOnWater = fallback.onWater;
      }
      const craftYaw = ofs.yaw + Math.PI;
      this.parkedCraftPosScratch.x = stageX;
      this.parkedCraftPosScratch.y = stageY;
      this.parkedCraftPosScratch.z = stageZ;
      this.reclampParkedCraftLateral(this.parkedCraftPosScratch, ofs.pos.y, 2.5, craftYaw);
      const reclampedSurf = this.sampleCraftParkingSurface(
        this.parkedCraftPosScratch.x,
        ofs.pos.y,
        this.parkedCraftPosScratch.z,
        s
      );
      stageY = reclampedSurf.y;
      stageOnWater = reclampedSurf.onWater;
      this.parkedCraftPosScratch.y = stageY;
      this.orchestrator.state.parkedCraftPos.x = this.parkedCraftPosScratch.x;
      this.orchestrator.state.parkedCraftPos.y = this.parkedCraftPosScratch.y;
      this.orchestrator.state.parkedCraftPos.z = this.parkedCraftPosScratch.z;
      this.orchestrator.state.parkedCraftYaw = craftYaw;
      this.orchestrator.state.parkedOnWater = stageOnWater;
      this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, craftYaw, stageOnWater);
      this.audio.triggerHydraulicGear?.(true);
      this.playCockpitFoley('crt');
      this.transmitRadioBark('CRAFT RECALL // STAGED NEARBY — PRESS [B] OR [O] TO BOARD', 3.4, false);
      return;
    }
    this.beginVehicleTransition('aircraft');
  }

  private handleDeploySpeederKey(kind: SpeederKind): void {
    const mode = this.sim.getVehicleMode();
    if (mode === 'boarding' || this.orchestrator.state.active || mode === kind) return;
    this.beginVehicleTransition(kind);
  }

  private toggleFirstPersonCamera(): void {
    if (this.atlasOpen) return;
    const mode = this.sim.getVehicleMode();
    if (mode === 'boarding') {
      return;
    }
    if (mode === 'aircraft') {
      this.renderer.setCockpitVisible(true);
      this.renderer.setVisorVisible?.(true);
      return;
    }
    if (mode === 'on_foot') {
      this.beginCameraModeBlend(this.onFootFirstPerson ? this.onFootHeadOut.rollRad : 0, true);
      this.onFootFirstPerson = !this.onFootFirstPerson;
      this.nonAircraftCameraMode = this.onFootFirstPerson ? 'first_person' : this.speederCameraMode;
      this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
      this.speederScene.setFirstPersonMode?.(this.onFootFirstPerson);
      this.playCockpitFoley('crt');
      return;
    }
    this.beginCameraModeBlend(0);
    if (this.nonAircraftCameraMode === 'first_person') {
      this.nonAircraftCameraMode = this.speederCameraMode;
      this.speederLookYaw = 0;
      this.speederLookPitch = 0;
      this.pendingSpeederFpEnter = false;
      this.renderer.setFirstPersonPilot?.(false);
      this.renderer.setVisorVisible?.(false);
      this.speederScene.setFirstPersonMode?.(false);
    } else {
      this.nonAircraftCameraMode = 'first_person';
      this.speederLookYaw = 0;
      this.speederLookPitch = 0;
      // Keep helmet visible until camera blend reaches t >= 0.78 inside applyCameraBlendAndOverride.
      this.pendingSpeederFpEnter = true;
    }
    this.playCockpitFoley('crt');
  }

  private handleCycleCameraKey(explicitNext?: CameraMode): void {
    const mode = this.sim.getVehicleMode();
    const prevMode = this.nonAircraftCameraMode;
    const next: CameraMode =
      explicitNext ??
      (this.nonAircraftCameraMode === 'first_person'
        ? 'chase'
        : this.nonAircraftCameraMode === 'chase'
          ? 'low_action'
          : this.nonAircraftCameraMode === 'low_action'
            ? 'orbit'
            : 'first_person');
    if (mode !== 'aircraft' && mode !== 'boarding' && next !== this.nonAircraftCameraMode) {
      this.beginCameraModeBlend(
        mode === 'on_foot' && this.onFootFirstPerson ? this.onFootHeadOut.rollRad : 0,
        mode === 'on_foot' && (prevMode === 'first_person' || next === 'first_person')
      );
    }
    this.nonAircraftCameraMode = next;
    if (next !== 'first_person') {
      this.speederCameraMode = next;
      this.speederLookYaw = 0;
      this.speederLookPitch = 0;
    }
    if (mode === 'on_foot') {
      this.onFootFirstPerson = next === 'first_person';
      this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
      this.speederScene.setFirstPersonMode?.(this.onFootFirstPerson);
    } else if (mode === 'hoverboard' || mode === 'windsurf') {
      const fp = next === 'first_person';
      if (fp) {
        this.speederLookYaw = 0;
        this.speederLookPitch = 0;
        if (prevMode !== 'first_person' && this.camBlendActive) {
          this.pendingSpeederFpEnter = true;
        } else {
          this.pendingSpeederFpEnter = false;
          this.renderer.setFirstPersonPilot?.(true);
          this.renderer.setVisorVisible?.(true);
          this.speederScene.setFirstPersonMode?.(true);
        }
      } else {
        this.pendingSpeederFpEnter = false;
        this.renderer.setFirstPersonPilot?.(false);
        this.renderer.setVisorVisible?.(false);
        this.speederScene.setFirstPersonMode?.(false);
      }
    }
    this.playCockpitFoley('crt');
    const label =
      next === 'first_person'
        ? '1ST-PERSON'
        : next === 'chase'
          ? 'CHASE'
          : next === 'low_action'
            ? 'LOW ACTION'
            : 'ORBIT';
    const suppressCamToast =
      mode === 'boarding' ||
      (mode === 'on_foot' && this.sim.getOnFootState().parkourVerb !== 'none');
    if (!suppressCamToast) {
      this.transmitRadioBark(`CAMERA // ${label} ([6] CYCLE · [F3] 1P/3P)`, 2.2, false);
    }
  }

  private beginVehicleTransition(toMode: Exclude<VehicleMode, 'boarding'>): void {
    const player = this.sim.getPlayer();
    if (!player) return;
    const fromMode = this.sim.getVehicleMode();
    if (fromMode === 'boarding' || fromMode === toMode) return;

    this.hud.clearTransientCameraToast?.();
    this.hud.clearRadio?.();
    this.setKneeboardOpen(false);
    this.clearHoverState();
    if (fromMode === 'on_foot' || toMode === 'on_foot') {
      this.parkourRunActive = false;
      this.parkourRunElapsedSec = 0;
      this.parkourRunWaypointHit = false;
      this.lastWallRunSide = 0;
      this.onFootWallRunYawActive = false;
      this.prevPilotVelValid = false;
      this.prevQuickTurnActive = false;
      this.onFootBreathHoldSec = 0;
      this.lastLowO2WarnTime = -10;
    }

    // Capture live momentum & flow chain BEFORE parkPlayerCraftAt clears aircraft velocity.
    this.pendingHotSwapFromMode = fromMode;
    this.pendingHotSwapChainRank = player.aero.flowChainRank ?? 0;
    const origAirX = player.pos.x;
    const origAirY = player.pos.y;
    const origAirZ = player.pos.z;
    if (fromMode === 'aircraft') {
      this.pendingHotSwapVelScratch.x = player.vel.x;
      this.pendingHotSwapVelScratch.y = player.vel.y;
      this.pendingHotSwapVelScratch.z = player.vel.z;
    } else if (fromMode === 'on_foot') {
      const ofs = this.sim.getOnFootState();
      this.pendingHotSwapVelScratch.x = ofs.vel.x;
      this.pendingHotSwapVelScratch.y = ofs.vel.y;
      this.pendingHotSwapVelScratch.z = ofs.vel.z;
    } else if (fromMode === 'hoverboard') {
      const hb = this.sim.getHoverboardState();
      this.pendingHotSwapVelScratch.x = hb.vel.x;
      this.pendingHotSwapVelScratch.y = hb.vel.y;
      this.pendingHotSwapVelScratch.z = hb.vel.z;
    } else {
      const ws = this.sim.getWindsurfState();
      this.pendingHotSwapVelScratch.x = ws.vel.x;
      this.pendingHotSwapVelScratch.y = ws.vel.y;
      this.pendingHotSwapVelScratch.z = ws.vel.z;
    }
    this.pendingHotSwapSpeed = Math.hypot(
      this.pendingHotSwapVelScratch.x,
      this.pendingHotSwapVelScratch.y,
      this.pendingHotSwapVelScratch.z
    );

    // A moving board, sail or runner can change equipment in stride. Keep
    // movement keys and pointer lock live while the camera follows the swap.
    const inStride = fromMode !== 'aircraft' &&
      Math.hypot(this.pendingHotSwapVelScratch.x, this.pendingHotSwapVelScratch.z) >= 4;
    if (!inStride) {
      this.clearFlightInput(fromMode !== 'aircraft' && toMode !== 'aircraft');
      this.releasePointerLockIfActive();
    }

    const cam = this.renderer.camera;
    cam.updateMatrixWorld(true);
    cam.getWorldPosition(this.transStartCamPosVec);
    cam.getWorldQuaternion(this.transStartCamQuatScratch);
    this.transStartCamFwdVec.set(0, 0, -1).applyQuaternion(this.transStartCamQuatScratch);
    const startCamPos: Vec3 = {
      x: this.transStartCamPosVec.x,
      y: this.transStartCamPosVec.y,
      z: this.transStartCamPosVec.z,
    };
    const startCamLookAt: Vec3 = {
      x: startCamPos.x + this.transStartCamFwdVec.x * 10,
      y: startCamPos.y + this.transStartCamFwdVec.y * 10,
      z: startCamPos.z + this.transStartCamFwdVec.z * 10,
    };
    const startCamRollRad =
      fromMode === 'on_foot' && this.onFootFirstPerson ? this.onFootHeadOut.rollRad : 0;
    const useFirstPersonTrans =
      (fromMode === 'on_foot' && this.onFootFirstPerson) ||
      (toMode === 'on_foot' && this.onFootFirstPerson) ||
      fromMode === 'aircraft' ||
      (toMode === 'aircraft' && this.nonAircraftCameraMode === 'first_person') ||
      ((fromMode === 'hoverboard' || fromMode === 'windsurf') &&
        this.nonAircraftCameraMode === 'first_person');

    const sampleSurfaceWind = (probeX: number, probeZ: number): void => {
      const terrainWaterDatum = this.sim.terrain.waterHeightAt(probeX, probeZ);
      const waterDatum =
        Number.isFinite(terrainWaterDatum) && terrainWaterDatum > -900
          ? terrainWaterDatum
          : Number.isFinite(this.sim.climate.config.waterLevel) &&
              this.sim.climate.config.waterLevel > -900
            ? this.sim.climate.config.waterLevel
            : 0;
      const windVec = sampleWaterSurface(
        this.sim.terrain.config.biome,
        waterDatum,
        probeX,
        probeZ,
        this.sim.simTime,
        undefined,
        this.waterWindScratch,
        this.sim.terrain
      ).windVec;
      this.windDirScratch.x = windVec.x;
      this.windDirScratch.y = 0;
      this.windDirScratch.z = windVec.z;
    };

    if (fromMode === 'aircraft' && toMode === 'on_foot') {
      const spawn = this.findValidOnFootSpawn(false);
      sampleSurfaceWind(spawn.footX, spawn.footZ);
      const stagedDist = Math.hypot(
        spawn.parkX - origAirX,
        spawn.parkY - origAirY,
        spawn.parkZ - origAirZ
      );
      if (stagedDist > 12 || Math.abs(origAirY - spawn.footY) > 4.5) {
        // Clamp dismount velocity cleanly when auto-landing from airborne flight.
        const hv = Math.hypot(this.pendingHotSwapVelScratch.x, this.pendingHotSwapVelScratch.z);
        if (hv > 14) {
          const s = 14 / hv;
          this.pendingHotSwapVelScratch.x *= s;
          this.pendingHotSwapVelScratch.z *= s;
        }
        this.pendingHotSwapVelScratch.y = 0;
        this.pendingHotSwapSpeed = Math.hypot(
          this.pendingHotSwapVelScratch.x,
          this.pendingHotSwapVelScratch.z
        );
        // Shift camera start into the staged dock/shoreline frame so 1P dismount stays crisp (0.93s).
        if (stagedDist > 12) {
          const dx = spawn.parkX - origAirX;
          const dy = spawn.parkY - origAirY;
          const dz = spawn.parkZ - origAirZ;
          startCamPos.x += dx;
          startCamPos.y = Math.max(spawn.parkY + 1.4, startCamPos.y + dy);
          startCamPos.z += dz;
          startCamLookAt.x = spawn.footX - Math.sin(spawn.yaw) * 10;
          startCamLookAt.y = spawn.footY + 1.5;
          startCamLookAt.z = spawn.footZ - Math.cos(spawn.yaw) * 10;
        }
      }
      this.parkedCraftPosScratch.x = spawn.parkX;
      this.parkedCraftPosScratch.y = spawn.parkY;
      this.parkedCraftPosScratch.z = spawn.parkZ;
      this.speederTargetPosScratch.x = spawn.footX;
      this.speederTargetPosScratch.y = spawn.footY;
      this.speederTargetPosScratch.z = spawn.footZ;
      this.pendingHotSwapPosScratch.x = spawn.footX;
      this.pendingHotSwapPosScratch.y = spawn.footY;
      this.pendingHotSwapPosScratch.z = spawn.footZ;
      this.speederTargetYaw = spawn.yaw;
      this.pendingHotSwapYaw = spawn.yaw;
      this.lastExteriorMode = 'on_foot';

      const mount = this.orchestrator.getCraftMountVisual(player.tier);
      this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, spawn.yaw, spawn.parkOnWater);
      this.sim.setVehicleMode('boarding');
      this.audio.setWorldAmbienceActive?.(true);
      this.audio.setAircraftAudioActive(false, true);
      this.speederScene.setParkedCraftVisual(mount);
      this.renderer.setParkedCraftMount?.(mount);
      this.speederScene.setFirstPersonMode?.(useFirstPersonTrans);
      this.renderer.setCockpitVisible(false);
      this.renderer.setFirstPersonPilot?.(useFirstPersonTrans);
      this.renderer.setVisorVisible?.(useFirstPersonTrans);
      this.hud.setSpeederModeActive(true);
      this.hud.updateOnFootHud?.(null);
      this.orchestrator.startTransition('on_foot', {
        craftTier: player.tier,
        craftPos: this.parkedCraftPosScratch,
        craftYaw: spawn.yaw,
        targetPos: this.speederTargetPosScratch,
        targetYaw: spawn.yaw,
        onWater: spawn.parkOnWater,
        windDirXZ: this.windDirScratch,
        firstPerson: useFirstPersonTrans,
        startCameraPos: startCamPos,
        startCameraLookAt: startCamLookAt,
        startCameraRollRad: startCamRollRad,
        targetCameraRollRad: 0,
      });
      this.audio.triggerHydraulicGear?.(true);
      this.transmitRadioBark('DISMOUNTING // ON-FOOT JOURNEYMAN MODE', 2.4, false);
      return;
    }

    if (fromMode === 'aircraft' && (toMode === 'hoverboard' || toMode === 'windsurf')) {
      const spawn = this.findValidSpeederSpawn(toMode, false);
      sampleSurfaceWind(spawn.boardX, spawn.boardZ);
      const stagedDist = Math.hypot(
        spawn.parkX - origAirX,
        spawn.parkY - origAirY,
        spawn.parkZ - origAirZ
      );
      if (stagedDist > 12 || Math.abs(origAirY - spawn.boardY) > 4.5) {
        // Clamp deployment velocity cleanly when auto-landing from airborne flight.
        const hv = Math.hypot(this.pendingHotSwapVelScratch.x, this.pendingHotSwapVelScratch.z);
        if (hv > 14) {
          const s = 14 / hv;
          this.pendingHotSwapVelScratch.x *= s;
          this.pendingHotSwapVelScratch.z *= s;
        }
        this.pendingHotSwapVelScratch.y = 0;
        this.pendingHotSwapSpeed = Math.hypot(
          this.pendingHotSwapVelScratch.x,
          this.pendingHotSwapVelScratch.z
        );
        // Shift camera start into the staged dock/shoreline/water frame so 1P deploy stays crisp (0.93s).
        if (stagedDist > 12) {
          const dx = spawn.parkX - origAirX;
          const dy = spawn.parkY - origAirY;
          const dz = spawn.parkZ - origAirZ;
          startCamPos.x += dx;
          startCamPos.y = Math.max(spawn.parkY + 1.4, startCamPos.y + dy);
          startCamPos.z += dz;
          startCamLookAt.x = spawn.boardX - Math.sin(spawn.yaw) * 10;
          startCamLookAt.y = spawn.boardY + 1.5;
          startCamLookAt.z = spawn.boardZ - Math.cos(spawn.yaw) * 10;
        }
      }
      this.parkedCraftPosScratch.x = spawn.parkX;
      this.parkedCraftPosScratch.y = spawn.parkY;
      this.parkedCraftPosScratch.z = spawn.parkZ;
      this.speederTargetPosScratch.x = spawn.boardX;
      this.speederTargetPosScratch.y = spawn.boardY;
      this.speederTargetPosScratch.z = spawn.boardZ;
      this.speederTargetYaw = spawn.yaw;
      this.pendingHotSwapYaw = spawn.yaw;
      this.lastSpeederKind = toMode;
      this.lastExteriorMode = toMode;

      const mount = this.orchestrator.getCraftMountVisual(player.tier);
      this.sim.parkPlayerCraftAt(this.parkedCraftPosScratch, spawn.yaw, spawn.parkOnWater);
      this.sim.setVehicleMode('boarding');
      this.audio.setWorldAmbienceActive?.(true);
      this.audio.setAircraftAudioActive(false, true);
      this.speederScene.setParkedCraftVisual(mount);
      this.renderer.setParkedCraftMount?.(mount);
      this.speederScene.setFirstPersonMode?.(useFirstPersonTrans);
      this.renderer.setCockpitVisible(false);
      this.renderer.setFirstPersonPilot?.(useFirstPersonTrans);
      this.renderer.setVisorVisible?.(useFirstPersonTrans);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(true);
      this.orchestrator.startTransition(toMode, {
        craftTier: player.tier,
        craftPos: this.parkedCraftPosScratch,
        craftYaw: spawn.yaw,
        targetPos: this.speederTargetPosScratch,
        targetYaw: spawn.yaw,
        onWater: spawn.parkOnWater,
        windDirXZ: this.windDirScratch,
        firstPerson: useFirstPersonTrans,
        startCameraPos: startCamPos,
        startCameraLookAt: startCamLookAt,
        startCameraRollRad: startCamRollRad,
        targetCameraRollRad: 0,
      });
      this.audio.triggerHydraulicGear?.(true);
      this.transmitRadioBark(
        toMode === 'windsurf'
          ? 'DISMOUNTING // RIGGING WINDSURF HYDRO-SAIL'
          : 'DISMOUNTING // DEPLOYING HOVERBOARD COANDA-II',
        2.6,
        false
      );
      return;
    }

    const activePos =
      fromMode === 'on_foot'
        ? this.sim.getOnFootState().pos
        : fromMode === 'windsurf'
          ? this.sim.getWindsurfState().pos
          : this.sim.getHoverboardState().pos;
    const activeYaw =
      fromMode === 'on_foot'
        ? this.sim.getOnFootState().yaw
        : fromMode === 'windsurf'
          ? this.sim.getWindsurfState().headingRad
          : this.sim.getHoverboardState().yaw;
    const surf = sampleSurfaceMaterial(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      this.sim.climate.config,
      this.sim.getLandingDocks(),
      activePos.x,
      activePos.z,
      this.sim.simTime,
      this.surfaceSampleScratch
    );
    sampleSurfaceWind(activePos.x, activePos.z);
    this.speederTargetPosScratch.x = activePos.x;
    this.speederTargetPosScratch.y = surf.effectiveSurfaceY;
    this.speederTargetPosScratch.z = activePos.z;
    this.pendingHotSwapPosScratch.x = activePos.x;
    this.pendingHotSwapPosScratch.y = activePos.y;
    this.pendingHotSwapPosScratch.z = activePos.z;
    this.speederTargetYaw = activeYaw;
    this.pendingHotSwapYaw = activeYaw;

    if (toMode === 'hoverboard' || toMode === 'windsurf') {
      this.lastSpeederKind = toMode;
      this.lastExteriorMode = toMode;
    } else if (toMode === 'on_foot') {
      this.lastExteriorMode = 'on_foot';
    }
    if (inStride) {
      if (fromMode === 'on_foot') {
        this.nonAircraftCameraMode = this.onFootFirstPerson ? 'first_person' : this.speederCameraMode;
      } else if (toMode === 'on_foot') {
        this.onFootFirstPerson = this.nonAircraftCameraMode === 'first_person';
      }
      this.orchestrator.setActiveMode(toMode);
      this.completeVehicleTransition(toMode, true);
      if (toMode === 'aircraft') {
        // A kinetic launch leaves from the rider, even when the parked
        // craft is on the far side of the world. Flight owns the camera.
        this.camBlendActive = false;
        this.pendingSpeederFpEnter = false;
        this.audio.triggerHydraulicGear?.(false);
        return;
      }
      this.beginCameraModeBlend(startCamRollRad);
      this.audio.playMountFoley(toMode === 'on_foot' ? 'dismount' : 'mount', toMode);
      return;
    }
    if (toMode === 'aircraft') {
      const parked = this.orchestrator.state.parkedCraftPos;
      if (Math.hypot(parked.x - activePos.x, parked.y - activePos.y, parked.z - activePos.z) > 25) {
        // A remote call-out should never drag the camera through the landscape.
        // Bring the craft to a supported surface off the rider's shoulder.
        const yaw = activeYaw;
        const pos = this.parkedCraftPosScratch;
        pos.x = activePos.x + Math.cos(yaw) * 9;
        pos.z = activePos.z - Math.sin(yaw) * 9;
        pos.y = activePos.y;
        this.reclampParkedCraftLateral(pos, activePos.y, 2.5, yaw);
        const surface = this.sampleCraftParkingSurface(pos.x, activePos.y, pos.z, this.surfaceSampleScratch);
        pos.y = surface.y;
        this.sim.parkPlayerCraftAt(pos, yaw, surface.onWater);
        parked.x = pos.x;
        parked.y = pos.y;
        parked.z = pos.z;
        this.orchestrator.state.parkedCraftYaw = yaw;
        this.orchestrator.state.parkedOnWater = surface.onWater;
      }
    }
    this.sim.setVehicleMode('boarding');
    this.audio.setWorldAmbienceActive?.(true);
    this.audio.setAircraftAudioActive(false, true);
    this.speederScene.setFirstPersonMode?.(useFirstPersonTrans);
    this.renderer.setFirstPersonPilot?.(useFirstPersonTrans);
    this.renderer.setVisorVisible?.(useFirstPersonTrans);
    this.hud.updateOnFootHud?.(null);
    this.orchestrator.startTransition(toMode, {
      craftTier: player.tier,
      craftPos: this.orchestrator.state.parkedCraftPos,
      craftYaw: this.orchestrator.state.parkedCraftYaw,
      targetPos: this.speederTargetPosScratch,
      targetYaw: activeYaw,
      onWater: toMode === 'aircraft' ? this.orchestrator.state.parkedOnWater : surf.isOverWater,
      windDirXZ: this.windDirScratch,
      firstPerson: useFirstPersonTrans,
      startCameraPos: startCamPos,
      startCameraLookAt: startCamLookAt,
      startCameraRollRad: startCamRollRad,
      targetCameraRollRad: 0,
    });
    if (toMode === 'aircraft') {
      this.audio.triggerHydraulicGear?.(false);
    } else {
      this.audio.playMountFoley(toMode === 'on_foot' ? 'dismount' : 'mount', toMode);
    }
  }

  private completeVehicleTransition(completedMode: VehicleMode, inStride = false): void {
    if (!inStride) this.clearFlightInput(completedMode !== 'aircraft');
    const preserveFirstPerson = this.orchestrator.isFirstPerson;
    if (completedMode === 'on_foot') {
      this.lastExteriorMode = 'on_foot';
      if (preserveFirstPerson) {
        this.onFootFirstPerson = true;
      }
      this.nonAircraftCameraMode = this.onFootFirstPerson ? 'first_person' : this.speederCameraMode;
      this.sim.deployOnFoot({
        pos: this.pendingHotSwapPosScratch,
        yaw: this.pendingHotSwapYaw,
        vel: this.pendingHotSwapVelScratch,
        preserveParkedCraftPos: true,
      });
      this.sim.parkPlayerCraftAt(
        this.orchestrator.state.parkedCraftPos,
        this.orchestrator.state.parkedCraftYaw,
        this.orchestrator.state.parkedOnWater
      );
      this.sim.setFirstPersonOnFoot(this.onFootFirstPerson);
      this.sim.setComfortRoll(this.comfortRoll);
      resetOnFootHeadState(this.onFootHeadState);
      (this.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
      this.camBlendActive = false;
      this.camBlendHasQuat = false;
      this.speederLookYaw = 0;
      this.speederLookPitch = 0;
      this.prevOnFootInteractPressed = false;
      this.prevOnFootStepIdx = 0;
      this.prevOnFootWallStepIdx = 0;
      this.prevOnFootGrounded = this.sim.getOnFootState().grounded;
      this.prevOnFootVelY = this.sim.getOnFootState().vel.y;
      this.prevOnFootVerb = 'none';
      this.prevOnFootSlideActive = false;
      this.prevToolGrapplePhase = 'idle';
      this.prevToolRepairCompleted = false;
      this.prevToolRangefinderLock = false;
      this.lastWallRunSide = 0;
      this.onFootWallRunYawActive = false;
      this.prevPilotVelValid = false;
      this.prevQuickTurnActive = false;
      this.parkourRunActive = false;
      this.parkourRunElapsedSec = 0;
      this.parkourRunWaypointHit = false;
      this.speederScene.setFirstPersonMode?.(this.onFootFirstPerson);
      this.renderer.setCockpitVisible(false);
      this.renderer.setFirstPersonPilot?.(this.onFootFirstPerson);
      this.renderer.setVisorVisible?.(this.onFootFirstPerson);
      this.syncLandingSceneryVisibility(false);
      this.hud.updateSpeederHud(null);
      this.hud.setSpeederModeActive(false);
      this.audio.setWorldAmbienceActive?.(true);
      this.audio.setAircraftAudioActive(false, true);
      this.transmitRadioBark(
        inStride ? 'ON FOOT  /  MOMENTUM CARRIED' : 'ON FOOT  /  SHIFT SPRINT  ·  SPACE VAULT  ·  C SLIDE',
        inStride ? 1.6 : 2.4,
        false
      );
      const kineticLaunch = this.pendingHotSwapSpeed >= 4.0;
      if (kineticLaunch) {
        triggerHapticPulse('kinetic_transfer');
      }
      return;
    }

    if (completedMode === 'hoverboard' || completedMode === 'windsurf') {
      this.lastSpeederKind = completedMode;
      this.lastExteriorMode = completedMode;
      const keepSpeederFp = preserveFirstPerson || this.nonAircraftCameraMode === 'first_person';
      this.nonAircraftCameraMode = keepSpeederFp ? 'first_person' : this.speederCameraMode;
      // A mid-carve or airborne swap keeps its launch height, vertical
      // velocity and trick chain. Aircraft dismounts use safe spawn caps.
      if (inStride || this.pendingHotSwapFromMode === 'on_foot') {
        this.sim.exitOnFootToSpeeder(completedMode);
      } else {
        const hs = this.speederHotSwapScratch;
        hs.vel.x = this.pendingHotSwapVelScratch.x;
        hs.vel.y = this.pendingHotSwapVelScratch.y;
        hs.vel.z = this.pendingHotSwapVelScratch.z;
        hs.fromMode = this.pendingHotSwapFromMode;
        hs.preserveFlow = true;
        this.sim.deploySpeeder(completedMode, this.speederTargetPosScratch, this.speederTargetYaw, hs);
      }
      this.parkourRunActive = false;
      this.parkourRunElapsedSec = 0;
      this.parkourRunWaypointHit = false;
      this.speederInterpInitialized = false;
      this.speederScene.setFirstPersonMode?.(keepSpeederFp);
      this.speederScene.resetCamera(this.speederTargetPosScratch, this.speederTargetYaw);
      this.renderer.setCockpitVisible(false);
      this.renderer.setFirstPersonPilot?.(keepSpeederFp);
      this.renderer.setVisorVisible?.(keepSpeederFp);
      this.hud.updateOnFootHud?.(null);
      this.hud.setSpeederModeActive(true);
      this.audio.setWorldAmbienceActive?.(true);
      this.audio.setAircraftAudioActive(false, true);
      this.transmitRadioBark(completedMode === 'windsurf' ? 'HYDRO-SAIL  /  SPACE SHEET IN' : 'COANDA-II  /  SPACE JUMP', 1.6, false);
      const kineticLaunch = this.pendingHotSwapSpeed >= 4.0;
      if (kineticLaunch) {
        triggerHapticPulse('kinetic_transfer');
      }
      return;
    }

    if (completedMode === 'aircraft') {
      const preserveChain = this.pendingHotSwapChainRank > 0;
      const kineticLaunch = this.pendingHotSwapSpeed >= 4.0;
      const parkedYaw = this.orchestrator.state.parkedCraftYaw;
      const launchYaw = deckBearing(this.pendingHotSwapVelScratch, parkedYaw, kineticLaunch);
      const parkedFp = this.sim.getParkedCraftFootprint();
      let launchPos = this.pendingHotSwapPosScratch;
      if (!kineticLaunch && parkedFp.active) {
        const cp = this.sim.getParkedCraftPos();
        this.parkedCraftPosScratch.x = cp.x;
        this.parkedCraftPosScratch.y = cp.y;
        this.parkedCraftPosScratch.z = cp.z;
        launchPos = this.parkedCraftPosScratch;
      }
      if (kineticLaunch || preserveChain) {
        this.sim.hotBoardAircraft({
          pos: launchPos,
          vel: this.pendingHotSwapVelScratch,
          yaw: launchYaw,
        });
      } else {
        this.sim.setVehicleMode('aircraft');
      }
      if (kineticLaunch) {
        triggerHapticPulse('kinetic_transfer');
      }
      const player = this.sim.getPlayer();
      let departureTurn = 0;
      if (player) {
        const lift = planDeckLaunch(
          player.pos, this.pendingHotSwapVelScratch, parkedYaw, kineticLaunch,
          (x, z) => sampleSurfaceMaterial(
            this.sim.terrain.config.biome, this.sim.terrain, this.sim.climate.config,
            this.sim.getLandingDocks(), x, z, this.sim.simTime, this.surfaceSampleScratch
          ).effectiveSurfaceY
        );
        departureTurn = lift.turn;
        player.pos.y = lift.y;
        Object.assign(player.prevPos, player.pos);
        Object.assign(player.vel, lift.vel);
        Object.assign(player.quat, lift.quat);
        Object.assign(player.prevQuat, lift.quat);
        player.aero.airspeed = Math.hypot(lift.vel.x, lift.vel.y, lift.vel.z);
        this.renderer.beginDeckLaunch?.(lift.y, lift.pitch, this.sim.simTime, lift.turn);
        player.omega.x = 0;
        player.omega.y = 0;
        player.omega.z = 0;
        player.controls.throttle = 0.65;
        player.controls.throttleLever = 0.65;
        player.controls.trimPitch = 0;
        player.controls.pitch = 0;
        player.controls.roll = 0;
        player.controls.yaw = 0;
        player.controls._rawPitch = 0;
        player.controls._rawRoll = 0;
        player.controls._rawYaw = 0;
        player.controls.trimWheelAngle = 0;
        player.controls._holdEngaged = false;
        player.controls._holdPitchRad = 0;
        player.controls._holdBankRad = 0;
        player.aero.terrainProximityWarn = false;
        player.aero.glocActive = false;
        this.cruiseThrottleActive = true;
      }
      this.hud.suppressWorldEntryDirective?.();
      this.hud.showLaunchTurn?.(departureTurn, this.sim.simTime);
      this.parkourRunActive = false;
      this.parkourRunElapsedSec = 0;
      this.parkourRunWaypointHit = false;
      this.lastWallRunSide = 0;
      this.onFootWallRunYawActive = false;
      this.headLookLocked = false;
      this.headLookTargetYaw = 0;
      this.headLookTargetPitch = 0;
      this.speederScene.setFirstPersonMode?.(false);
      this.renderer.setParkedCraftMount?.(null);
      this.renderer.setFirstPersonPilot?.(false);
      this.renderer.setCockpitVisible(true);
      this.renderer.setVisorVisible?.(true);
      this.renderer.setExternalCameraOverride(false);
      this.hud.updateSpeederHud(null);
      this.hud.updateOnFootHud?.(null);
      this.hud.setWrongModeHint?.(null);
      this.hud.setSpeederModeActive(false);
      this.audio.setWorldAmbienceActive?.(false);
      this.audio.setAircraftAudioActive(true);
      this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);
      if (!departureTurn) this.transmitRadioBark(
        kineticLaunch
          ? 'KINETIC HOT-BOARD // MOMENTUM & FLOW CHAIN PRESERVED'
          : preserveChain
            ? 'CHAIN PRESERVED // SAFE CLIMB TRIM — FLIGHT SYSTEMS ONLINE'
            : 'COCKPIT SEALED // FLIGHT SYSTEMS ONLINE — SAFE CLIMB TRIM',
        3.0,
        false
      );
    }
  }

  private computeCavernProximityFactor(pos: Readonly<Vec3>): number {
    let archProx = 0;
    let overhangProx = 0;
    let cenoteFactor = 0;
    const lms = this.activeLandmarks;
    for (let i = 0; i < lms.length; i++) {
      const lm = lms[i];
      const kindStr = String(lm.kind);
      const isArch = isArchLandmark(lm.kind);
      const isCenote = kindStr.includes('cenote') || kindStr.includes('cavern') || kindStr.includes('grotto');
      if (!isArch && !isCenote && !kindStr.includes('overhang')) continue;
      const dx = lm.pos.x - pos.x;
      const dy = lm.pos.y + Math.min(lm.height * 0.35, 30) - pos.y;
      const dz = lm.pos.z - pos.z;
      const radius = Math.max(45, lm.span * 0.9);
      const dist = Math.hypot(dx, dy * 0.7, dz);
      const prox = clamp(1 - dist / radius, 0, 1);
      if (isArch && prox > archProx) archProx = prox;
      if (isCenote && prox > cenoteFactor) cenoteFactor = prox;
      if (kindStr.includes('overhang') && prox > overhangProx) overhangProx = prox;
    }
    return computeCavernFactor(overhangProx, cenoteFactor, archProx);
  }

  private updateExteriorAcoustics(
    pos: Readonly<Vec3>,
    yawRad: number,
    overWater: boolean,
    speedMs = 0
  ): void {
    let volcanoProximity = 0;
    let volcanoPan = 0;
    let volcanoForward = 0;
    const lms = this.activeLandmarks;
    for (let i = 0; i < lms.length; i++) {
      const lm = lms[i];
      if (lm.kind !== 'volcano_vent') continue;
      const dx = lm.pos.x - pos.x;
      const dy = lm.pos.y + 85 - pos.y;
      const dz = lm.pos.z - pos.z;
      const dist = Math.hypot(dx, dy * 0.55, dz);
      const prox = clamp(1 - dist / 640, 0, 1);
      if (prox > volcanoProximity) {
        volcanoProximity = prox;
        const invDist = 1 / Math.max(25, Math.hypot(dx, dy, dz));
        // World-basis (dx/dist, -dz/dist) paired with ctx.totalHeadYawRad = yawRad (no 2x rotation).
        volcanoPan = clamp(dx * invDist, -1, 1);
        volcanoForward = clamp(-dz * invDist, -1, 1);
      }
    }

    const climate = this.sim.climate.config;
    const surf = sampleSurfaceMaterial(
      this.sim.terrain.config.biome,
      this.sim.terrain,
      climate,
      this.sim.getLandingDocks(),
      pos.x,
      pos.z,
      this.sim.simTime,
      this.surfaceSampleScratch
    );
    const effectiveOverWater = overWater || (surf.isOverWater && surf.kind !== 'dock');
    const playerAgl = Math.max(0, pos.y - surf.effectiveSurfaceY);

    let waterfallProximity = 0;
    let waterfallPan = 0;
    let waterfallForward = 0;
    const wfs = climate.waterfalls;
    if (wfs.length > 0) {
      let minDist = Infinity;
      let bestDx = 0;
      let bestDz = 0;
      let bestMistR = 90;
      for (let i = 0; i < wfs.length; i++) {
        const wf = wfs[i];
        const drop = Math.max(8, wf.dropHeight);
        const fLen = Math.hypot(wf.facingDir.x, wf.facingDir.z) || 1;
        const wfx = wf.facingDir.x / fLen;
        const wfz = wf.facingDir.z / fLen;
        const midArc = Math.min(20, drop * 0.16) * 0.65;
        const dx = wf.topPos.x + wfx * midArc - pos.x;
        const dy = wf.topPos.y - drop * 0.5 - pos.y;
        const dz = wf.topPos.z + wfz * midArc - pos.z;
        const dist = Math.hypot(dx, dy, dz);
        const mistR = Math.max(60, wf.mistRadius);
        const prox = clamp(1 - dist / Math.max(95, mistR * 1.85), 0, 1);
        if (prox > waterfallProximity) waterfallProximity = prox;
        if (dist < minDist) {
          minDist = dist;
          bestDx = dx;
          bestDz = dz;
          bestMistR = mistR;
        }
      }
      const maxStereoRange = Math.max(420, bestMistR * 4.5);
      const st = clamp((minDist - maxStereoRange * 0.72) / (maxStereoRange * 0.28), 0, 1);
      const rangeGain = 1 - st * st * (3 - 2 * st);
      if (rangeGain > 0.001 && Number.isFinite(minDist)) {
        const invDist = 1 / Math.max(25, minDist);
        waterfallPan = clamp(bestDx * invDist * rangeGain, -1, 1);
        waterfallForward = clamp(-bestDz * invDist * rangeGain, -1, 1);
      }
    }

    const regionalDust = climate.dustIntensity ?? 0;
    const dustAltT = clamp((playerAgl - 35) / 345, 0, 1);
    const dustAltFactor = 1 - dustAltT * dustAltT * (3 - 2 * dustAltT);
    const dustOnGlass =
      regionalDust > 0.001 && !effectiveOverWater
        ? clamp(regionalDust * dustAltFactor * (1 - (this.lastSignals.rainOnGlass ?? 0) * 0.85), 0, 1)
        : 0;

    if (!this.exteriorAcousticsSignalsScratch) {
      this.exteriorAcousticsSignalsScratch = { ...this.lastSignals };
    } else {
      Object.assign(this.exteriorAcousticsSignalsScratch, this.lastSignals);
    }
    const extSig = this.exteriorAcousticsSignalsScratch;
    extSig.playerAirspeed = Number.isFinite(speedMs) ? Math.max(0, speedMs) : 0;
    extSig.overWater = effectiveOverWater;
    extSig.playerAgl = playerAgl;
    extSig.waterfallProximity = waterfallProximity;
    extSig.waterfallPan = waterfallPan;
    extSig.waterfallForward = waterfallForward;
    extSig.dustOnGlass = dustOnGlass;

    const ctx = this.acousticsCtx;
    ctx.craft = this.sim.getPlayer() ?? undefined;
    ctx.volcanoProximity = volcanoProximity;
    ctx.volcanoPan = volcanoPan;
    ctx.volcanoForward = volcanoForward;
    ctx.waterfallForward = waterfallForward;
    ctx.worldVolcanicFactor = climate.volcanicIntensity ?? 0;
    ctx.worldAuroraFactor =
      climate.auroraIntensity ?? (climate.id === 'polar_aurora' ? 0.94 : 0);
    ctx.headLookYaw = 0;
    ctx.totalHeadYawRad = yawRad;
    this.audio.setCavernFactor?.(this.computeCavernProximityFactor(pos));
    this.audio.updateWorldAmbience?.(extSig, ctx);
  }

  private pollDiscoveryAndPoiEvents(): void {
    const events = this.sim.consumeDiscoveryEvents();
    let changed = false;
    let secretDiscovered = false;
    let secretDiscoveredFreqHz: number | undefined;
    if (events.length > 0) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const updated = recordSecretDiscovered(this.dossier, ev.secretId, SECRET_SITE_ID_SET);
        if (updated !== this.dossier) {
          this.dossier = updated;
          changed = true;
          secretDiscovered = true;
          const siteDef = SECRET_SITE_BY_ID[ev.secretId];
          if (secretDiscoveredFreqHz === undefined && siteDef?.scannerFreqHz !== undefined) {
            secretDiscoveredFreqHz = siteDef.scannerFreqHz;
          }
          const displayName = ev.name || formatSecretDisplayName(ev.secretId);
          this.transmitRadioBark(`FIELD ATLAS // SECRET DISCOVERED (${displayName.toUpperCase()})`, 4.8, false);
        }
      }
    }

    // Fallback check in case any discovery entered getDiscoveredSecrets() without an event.
    const discovered = this.sim.getDiscoveredSecrets();
    if (discovered.size > this.prevSecretCount) {
      for (const secretId of discovered) {
        const updated = recordSecretDiscovered(this.dossier, secretId, SECRET_SITE_ID_SET);
        if (updated !== this.dossier) {
          this.dossier = updated;
          changed = true;
          secretDiscovered = true;
          const siteDef = SECRET_SITE_BY_ID[secretId];
          if (secretDiscoveredFreqHz === undefined && siteDef?.scannerFreqHz !== undefined) {
            secretDiscoveredFreqHz = siteDef.scannerFreqHz;
          }
          this.transmitRadioBark(
            `FIELD ATLAS // SECRET DISCOVERED (${formatSecretDisplayName(secretId).toUpperCase()})`,
            4.8,
            false
          );
        }
      }
    }
    this.prevSecretCount = discovered.size;

    // Record Tier-2 POI sightings on proximity or active scanner sweep across all modes.
    const vMode = this.sim.getVehicleMode();
    const player = this.sim.getPlayer();
    const toolOut = this.sim.getJourneymanToolOutput();
    const handheldScanPulse = vMode === 'on_foot' && toolOut.scannerPulseAlpha > 0;
    const pulseJustStarted =
      vMode === 'on_foot' &&
      (toolOut.scannerTriggeredThisTick ||
        (handheldScanPulse && !this.prevHandheldScanPulseActive));
    this.prevHandheldScanPulseActive = handheldScanPulse;
    let poiOrSecretChanged = changed;
    if (pulseJustStarted) {
      const prevAtlas = this.dossier.atlas ?? { secrets: [], spottedPois: [] };
      this.dossier = {
        ...this.dossier,
        atlas: {
          secrets: prevAtlas.secrets,
          spottedPois: prevAtlas.spottedPois,
          scannedCount: (prevAtlas.scannedCount ?? 0) + 1,
        },
      };
      changed = true;
    }

    const pos =
      vMode === 'on_foot'
        ? this.sim.getOnFootState().pos
        : vMode === 'hoverboard'
          ? this.sim.getHoverboardState().pos
          : vMode === 'windsurf'
            ? this.sim.getWindsurfState().pos
            : player?.pos;
    if (pos) {
      const worldId = this.sim.getActiveWorldId();
      const scanner = this.sim.getScannerOutput();
      const scanActive = Boolean(scanner?.active && scanner.signalStrength > 0.25) || handheldScanPulse;
      const handheldPulseRadius = handheldScanPulse
        ? clamp(Math.max(160, toolOut.scannerPulseRadiusM || 0), 160, 320)
        : 160;
      const spotRadius =
        vMode === 'on_foot'
          ? scanActive
            ? handheldPulseRadius
            : 90
          : vMode === 'aircraft'
            ? 240
            : 150;
      const spotRadiusSq = spotRadius * spotRadius;
      let poiChanged = false;
      for (let i = 0; i < TIER2_POIS.length; i++) {
        const poi = TIER2_POIS[i];
        if (poi.worldId !== worldId) continue;
        const dx = pos.x - poi.pos.x;
        const dz = pos.z - poi.pos.z;
        if (dx * dx + dz * dz <= spotRadiusSq) {
          const updated = recordPoiSpotted(this.dossier, poi.id);
          if (updated !== this.dossier) {
            this.dossier = updated;
            poiChanged = true;
            this.transmitRadioBark(`FIELD ATLAS // POI SPOTTED (${poi.name.toUpperCase()})`, 3.4, false);
          }
        }
      }
      if (vMode === 'on_foot' && toolOut.rangefinderHasLock && toolOut.rangefinderTargetLabel) {
        const rfLabel = toolOut.rangefinderTargetLabel.toUpperCase();
        for (let i = 0; i < TIER2_POIS.length; i++) {
          const poi = TIER2_POIS[i];
          if (poi.worldId !== worldId) continue;
          if (poi.name.toUpperCase() === rfLabel) {
            const updated = recordPoiSpotted(this.dossier, poi.id);
            if (updated !== this.dossier) {
              this.dossier = updated;
              poiChanged = true;
              this.transmitRadioBark(`FIELD ATLAS // POI SPOTTED (${poi.name.toUpperCase()})`, 3.4, false);
            }
            break;
          }
        }
      }
      if (poiChanged) {
        changed = true;
        poiOrSecretChanged = true;
      }
    }

    if (changed) {
      saveDossier(this.dossier);
      if (secretDiscovered) {
        this.audio.playSecretDiscoveryChord?.(secretDiscoveredFreqHz);
        triggerHapticPulse('secret_discover');
      } else if (poiOrSecretChanged) {
        this.audio.playGateAdvance();
      }
      this.syncAtlasState();
    }
  }

  private pollUnifiedSkillSequenceAudio(): void {
    if (this.paused || this.atlasOpen) return;
    const player = this.sim.getPlayer();
    if (!player) return;
    const seq = this.sim.getSkillSequenceState(player.id);
    const seqRank = seq?.chainRank ?? player.aero.flowChainRank ?? 0;
    const seqLabel = seq?.lastSequence ?? player.aero.lastSkillSequence ?? '';
    const seqTimer = seq?.chainTimer ?? player.aero.flowChainTimer ?? 0;
    const seqGrade = seq?.timingGrade ?? player.aero.timingGrade;
    const isEdge =
      Boolean(seq?.triggeredThisTick) ||
      seqLabel !== this.prevLastSkillSequence ||
      seqRank !== this.prevFlowChainRank ||
      seqTimer > this.prevFlowChainTimer + 0.25;
    if (seqRank > 0 && seqLabel && isEdge) {
      this.audio.triggerSkillSequence(seqRank, seqLabel, seqGrade);
      if (seqLabel === 'APEX THREAD' && Boolean(player.aero.nearArchThread)) {
        this.audio.triggerArchThread();
      }
    }
    this.prevLastSkillSequence = seqLabel;
    this.prevFlowChainRank = seqRank;
    this.prevFlowChainTimer = seqTimer;
  }

  private stepOnFootEdgeEffects(dt: number): void {
    const ofs = this.sim.getOnFootState();
    const horizSpeed = Math.hypot(ofs.vel.x, ofs.vel.z);
    if (ofs.wallRunSide !== 0) {
      this.lastWallRunSide = ofs.wallRunSide;
    }
    if (this.onFootVaultKickPulse > 0) {
      this.onFootVaultKickPulse = Math.max(0, this.onFootVaultKickPulse - dt * 6);
    }
    if (this.onFootLandingImpactVy > 0) {
      this.onFootLandingImpactVy = Math.max(0, this.onFootLandingImpactVy - dt * 8);
    }

    // Footstep & wall-run cadence synced to walkPhase half-cycles (π rad per step)
    const stepIdx = Math.floor(ofs.walkPhase / Math.PI);
    if (ofs.wallRunSide !== 0) {
      if (stepIdx !== this.prevOnFootWallStepIdx) {
        this.prevOnFootWallStepIdx = stepIdx;
        this.audio.triggerWallRunTap?.(ofs.wallRunSide, clamp(horizSpeed / 10, 0.45, 1.0));
      }
    } else if (ofs.grounded && horizSpeed > 0.65) {
      if (stepIdx !== this.prevOnFootStepIdx) {
        this.prevOnFootStepIdx = stepIdx;
        const isLeft = (stepIdx & 1) === 0;
        const onFootEvents = this.sim.getOnFootEvents();
        const wetBoot =
          ofs.wading ||
          ofs.swimming ||
          ofs.hydroSkipping ||
          ofs.wetBootSteps > 0 ||
          Boolean(onFootEvents?.wetBootPrintThisTick);
        const intensity = clamp(horizSpeed / 9.5, 0.35, 1.0);
        this.audio.triggerFootstep?.(ofs.surfaceKind, intensity, wetBoot, isLeft);
        if (!ofs.swimming) {
          const fp = this.footprintStampScratch;
          const isWaterStamp = ofs.wading || ofs.hydroSkipping;
          let stampY = ofs.pos.y;
          if (isWaterStamp) {
            const terrainWaterY = this.sim.terrain.waterHeightAt(ofs.pos.x, ofs.pos.z);
            const climateWaterY = this.sim.climate.config.waterLevel;
            const baseWaterY =
              Number.isFinite(terrainWaterY) && terrainWaterY > -900
                ? terrainWaterY
                : Number.isFinite(climateWaterY) && climateWaterY > -900
                  ? climateWaterY
                  : ofs.waterHeight;
            if (baseWaterY > -900) {
              const liveWaterY = sampleWaterSurface(
                this.sim.terrain.config.biome,
                baseWaterY,
                ofs.pos.x,
                ofs.pos.z,
                this.sim.simTime,
                undefined,
                this.waterWindScratch,
                this.sim.terrain
              ).waterY;
              stampY = Number.isFinite(liveWaterY)
                ? Math.max(ofs.waterHeight, liveWaterY)
                : ofs.waterHeight;
            }
          }
          fp.x = ofs.pos.x;
          fp.y = stampY;
          fp.z = ofs.pos.z;
          fp.nx = isWaterStamp ? 0 : ofs.lastSurfaceNormal.x;
          fp.ny = isWaterStamp ? 1 : ofs.lastSurfaceNormal.y;
          fp.nz = isWaterStamp ? 0 : ofs.lastSurfaceNormal.z;
          fp.headingRad = ofs.yaw;
          fp.surface = isWaterStamp ? 'water' : ofs.surfaceKind;
          fp.side = isLeft ? -1 : 1;
          fp.wetStep = wetBoot;
          fp.intensity = intensity;
          fp.lateralOffsetM = 0.11;
          this.renderer.stampFootprint?.(fp);
        }
      }
    }

    const activeIce = this.sim.getActiveThinIcePatch();
    if (activeIce) this.speederScene.getFootprintDecals().washThinIceTracks(activeIce);

    // Slide-entry rising edge unified with sim.getOnFootPoseKind()
    const auxPoseKind = this.sim.getOnFootPoseKind();
    const isSlidingNow = ofs.parkourVerb === 'slide' || auxPoseKind === 'sliding';
    if (isSlidingNow && !this.prevOnFootSlideActive) {
      this.onFootSlideTriggerCount += 1;
      const totalSpeed = Math.hypot(ofs.vel.x, ofs.vel.y, ofs.vel.z);
      this.audio.triggerSlideScrape?.(ofs.surfaceKind, totalSpeed);
    }
    this.prevOnFootSlideActive = isSlidingNow;

    // Vault / mantle / roll edges
    if (ofs.parkourVerb !== this.prevOnFootVerb) {
      if (
        ofs.parkourVerb === 'speed_vault' ||
        ofs.parkourVerb === 'kong_vault' ||
        ofs.parkourVerb === 'ledge_mantle' ||
        ofs.parkourVerb === 'thermal_vault'
      ) {
        this.audio.triggerVaultSlap?.(0.9);
        triggerHapticPulse('vault_slap');
        this.onFootVaultKickPulse = 1.0;
      } else if (ofs.parkourVerb === 'wall_kick') {
        const kickSide = ofs.wallRunSide !== 0 ? ofs.wallRunSide : this.lastWallRunSide || 1;
        this.audio.triggerWallRunTap?.(kickSide === -1 ? -1 : 1, 1.0);
        triggerHapticPulse('wall_kick');
        this.onFootVaultKickPulse = 0.85;
      }
      if (ofs.parkourVerb === 'vine_swing') {
        this.audio.triggerTraversalContact?.('grip', Math.hypot(horizSpeed, this.prevOnFootVelY));
        triggerHapticPulse('vault_slap');
      } else if (ofs.parkourVerb === 'springboard') {
        this.audio.triggerTraversalContact?.('spring', Math.hypot(horizSpeed, ofs.vel.y));
        triggerHapticPulse('wall_kick');
      } else if (this.prevOnFootVerb === 'vine_swing' && !ofs.grounded && !ofs.swimming) {
        this.audio.triggerTraversalContact?.('release', Math.hypot(horizSpeed, ofs.vel.y));
      }
      this.prevOnFootVerb = ofs.parkourVerb;
    }

    // Landing impact edge
    if (ofs.grounded && !this.prevOnFootGrounded && this.prevOnFootVelY < -2.2) {
      const impactVy = Math.abs(this.prevOnFootVelY);
      const rolledClean = ofs.parkourVerb === 'skill_roll';
      this.audio.triggerLandingImpact?.(impactVy, ofs.surfaceKind, rolledClean);
      if (rolledClean) {
        triggerHapticPulse('landing_roll');
      } else if (impactVy >= 5.0) {
        triggerHapticPulse('landing_slam');
      }
      this.onFootLandingImpactVy = impactVy;
    }
    this.prevOnFootGrounded = ofs.grounded;
    this.prevOnFootVelY = ofs.vel.y;

    // Procedural on-foot tool action foley (zero-GC edge/phase detection)
    const toolOut = this.sim.getJourneymanToolOutput();
    if (toolOut.scannerTriggeredThisTick) {
      this.audio.playToolActionFoley('scanner');
    }
    if (toolOut.grapplePhase !== this.prevToolGrapplePhase) {
      if (toolOut.grapplePhase === 'casting') {
        this.audio.playToolActionFoley('grapple_cast');
      } else if (toolOut.grapplePhase === 'pulling') {
        this.audio.playToolActionFoley('grapple_latch');
      }
      this.prevToolGrapplePhase = toolOut.grapplePhase;
    }
    if (
      toolOut.repairActive ||
      (toolOut.repairCompletedThisTick && !this.prevToolRepairCompleted)
    ) {
      this.audio.playToolActionFoley('repair_weld');
    }
    this.prevToolRepairCompleted = toolOut.repairCompletedThisTick;
    if (toolOut.rangefinderHasLock && !this.prevToolRangefinderLock) {
      this.audio.playToolActionFoley('rangefinder_lock');
    }
    this.prevToolRangefinderLock = toolOut.rangefinderHasLock;

    // Consume world interactable & Borealis thin-ice events
    const iEvents = this.sim.consumeInteractableEvents();
    for (let i = 0; i < iEvents.length; i++) {
      const ev = iEvents[i];
      if (ev.thinIceRuptured) {
        this.audio.triggerLandingImpact?.(8.5, 'water', false);
        triggerHapticPulse('thin_ice_rupture');
        this.transmitRadioBark('THIN ICE // RUPTURE — COLD WATER IMMERSION', 3.4, false);
      } else if (ev.thinIceFractureState === 'cracking' || ev.thinIceFractureState === 'warning') {
        this.audio.triggerFootstep?.('ice', 0.9, false, true);
      } else if (ev.tidalBell || ev.kind === 'tidal_bell') {
        this.audio.triggerInteractableCue?.('tidal_bell');
        this.transmitRadioBark(`TIDAL BELL // ${ev.label.toUpperCase()}`, 3.2, false);
      } else if (ev.kind === 'alpine_windsock') {
        this.audio.triggerInteractableCue?.('alpine_windsock');
        const wsSample = sampleWaterSurface(
          this.sim.terrain.config.biome,
          ofs.waterHeight > -900 ? ofs.waterHeight : 0,
          ev.pos.x,
          ev.pos.z,
          this.sim.simTime,
          undefined,
          this.waterWindScratch,
          this.sim.terrain
        ).windVec;
        const windMs = Math.hypot(wsSample.x, wsSample.z);
        // Wind blows toward (wx, wz), so it comes FROM (-wx, -wz); compass 0° = North (-Z), 90° = East (+X).
        const windFromDeg =
          windMs > 0.1
            ? ((Math.atan2(-wsSample.x, wsSample.z) * 180) / Math.PI + 360) % 360
            : 0;
        const windHdgStr = String(Math.round(windFromDeg) % 360).padStart(3, '0');
        const windKt = Math.round(windMs * 1.94384);
        this.transmitRadioBark(
          `WINDSOCK // ${windHdgStr}° AT ${windMs.toFixed(1)} M/S (${windKt} KT)`,
          3.8,
          false
        );
      } else if (ev.kind === 'solar_relay') {
        this.audio.triggerInteractableCue?.('solar_relay');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.kind === 'biome_cairn') {
        this.audio.triggerInteractableCue?.('biome_cairn');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.kind === 'gravity_monolith') {
        this.audio.triggerInteractableCue?.('gravity_monolith');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.kind === 'aurora_beacon_tuner') {
        this.audio.triggerInteractableCue?.('aurora_beacon_tuner');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.kind === 'biolum_flora') {
        this.audio.triggerInteractableCue?.('biolum_flora');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.kind === 'ice_core_beacon') {
        this.audio.triggerInteractableCue?.('ice_core_beacon');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      } else if (ev.visorWipe) {
        (this.renderer as ExtendedWorldRenderer).resetVisorEnvSmoothers?.();
        this.audio.triggerInteractableCue?.('generic');
        this.transmitRadioBark(`VISOR CLEARED // ${ev.label.toUpperCase()}`, 2.6, false);
      } else {
        this.audio.triggerInteractableCue?.('generic');
        this.transmitRadioBark(`${ev.actionVerb.toUpperCase()} // ${ev.label.toUpperCase()}`, 2.8, false);
      }
    }

    // Track authored parkour course personal bests (PB) via recordParkourBestMs
    const course = this.sim.getParkourCourse();
    const worldId = this.sim.getActiveWorldId();
    if (course && worldId !== this.parkourRunWorldId) {
      this.parkourRunWorldId = worldId;
      this.parkourRunActive = false;
      this.parkourRunElapsedSec = 0;
      this.parkourRunWaypointHit = false;
    }
    if (course) {
      const dStart = Math.hypot(
        ofs.pos.x - course.startPos.x,
        ofs.pos.z - course.startPos.z
      );
      const dFinish = Math.hypot(
        ofs.pos.x - course.finishPos.x,
        ofs.pos.z - course.finishPos.z
      );
      if (!this.parkourRunActive && dStart <= Math.max(8, course.finishRadius * 1.4) && horizSpeed > 0.8) {
        this.parkourRunActive = true;
        this.parkourRunElapsedSec = 0;
        this.parkourRunWaypointHit = false;
      } else if (this.parkourRunActive) {
        this.parkourRunElapsedSec += dt;
        let hasInteriorWaypoint = false;
        const wps = course.waypoints;
        for (let i = 0; i < wps.length; i++) {
          const wp = wps[i];
          const fromStart = Math.hypot(wp.x - course.startPos.x, wp.z - course.startPos.z);
          const fromFinish = Math.hypot(wp.x - course.finishPos.x, wp.z - course.finishPos.z);
          if (fromStart < 10 || fromFinish < 10) continue;
          hasInteriorWaypoint = true;
          if (!this.parkourRunWaypointHit) {
            const wpR = Math.max(10, wp.radius ?? 8);
            if (Math.hypot(ofs.pos.x - wp.x, ofs.pos.z - wp.z) <= wpR) {
              this.parkourRunWaypointHit = true;
            }
          }
        }
        const elapsedMs = Math.round(this.parkourRunElapsedSec * 1000);
        if (
          dFinish <= Math.max(4.5, course.finishRadius) &&
          elapsedMs >= 3000 &&
          (!hasInteriorWaypoint || this.parkourRunWaypointHit)
        ) {
          const updated = recordParkourBestMs(this.dossier, course.id, elapsedMs);
          if (updated !== this.dossier) {
            this.dossier = updated;
            saveDossier(this.dossier);
            this.syncAtlasState();
            this.transmitRadioBark(
              `PARKOUR PB // ${course.name.toUpperCase()} — ${(elapsedMs / 1000).toFixed(2)}s`,
              3.6,
              false
            );
          } else {
            this.transmitRadioBark(`FINISH  /  ${(elapsedMs / 1000).toFixed(2)}s`, 2.8, false);
          }
          this.audio.playGateAdvance();
          this.parkourRunActive = false;
          this.parkourRunElapsedSec = 0;
          this.parkourRunWaypointHit = false;
        }
      }
    }
  }

  private updateOnFootFrame(alpha: number, dt: number): void {
    const ofs = this.sim.getOnFootState();
    const player = this.sim.getPlayer();
    const interpX = ofs.prevPos.x + (ofs.pos.x - ofs.prevPos.x) * alpha;
    const interpY = ofs.prevPos.y + (ofs.pos.y - ofs.prevPos.y) * alpha;
    const interpZ = ofs.prevPos.z + (ofs.pos.z - ofs.prevPos.z) * alpha;
    const interpYaw = lerpAngleRad(ofs.prevYaw, ofs.yaw, alpha);
    const interpPitch = ofs.prevPitch + (ofs.pitch - ofs.prevPitch) * alpha;
    this.onFootInterpPos.x = interpX;
    this.onFootInterpPos.y = interpY;
    this.onFootInterpPos.z = interpZ;

    if (ofs.wallRunSide !== 0) {
      this.lastWallRunSide = ofs.wallRunSide;
    }
    const horizSpeed = Math.hypot(ofs.vel.x, ofs.vel.z);
    if (ofs.parkourVerb !== 'none' || horizSpeed > 1.8) {
      this.hud.clearTransientCameraToast?.();
    }
    const totalSpeed = Math.hypot(ofs.vel.x, ofs.vel.y, ofs.vel.z);
    const isSprinting =
      (this.pressedCodes.has('ShiftLeft') || this.pressedCodes.has('ShiftRight')) &&
      horizSpeed > 4.2;
    const auxPoseKind = this.sim.getOnFootPoseKind();
    const isSliding = ofs.parkourVerb === 'slide' || auxPoseKind === 'sliding';
    const isCrouching =
      !isSliding &&
      (this.pressedCodes.has('KeyC') ||
        this.pressedCodes.has('ControlLeft') ||
        this.pressedCodes.has('ControlRight'));

    const gSurface = (this.sim as ExtendedSimEngine).gravity?.system.surfaceGravity ?? STANDARD_GRAVITY;
    const pose = mapOnFootToPilotPose(
      ofs,
      horizSpeed,
      isCrouching,
      this.lastWallRunSide,
      auxPoseKind
    );
    const gaitRegime = mapPoseToGaitRegime(pose, gSurface, !ofs.grounded);
    const dutyFactor = getGaitRegimeParams(gaitRegime, gSurface, this.gaitParamsScratch).dutyFactor;

    const hi = this.onFootHeadInput;
    hi.speedMs = totalSpeed;
    hi.walkPhase = ofs.walkPhase;
    hi.grounded = ofs.grounded;
    hi.isSprinting = isSprinting;
    hi.isCrouching = isCrouching;
    hi.isSliding = isSliding;
    hi.wallRunSide = ofs.wallRunSide;
    hi.isSwimming = ofs.swimming;
    hi.rollActive = ofs.parkourVerb === 'skill_roll';
    hi.veteranRoll = !ofs.comfortRoll;
    hi.landingImpactVy = this.onFootLandingImpactVy;
    hi.landingEventSeq = ofs.lastLandingSeq ?? 0;
    hi.dutyFactor = dutyFactor;
    hi.surfaceGravity = gSurface;
    hi.flowFactor = clamp(ofs.flowMeter, 0, 1);
    hi.vaultKickPulse = this.onFootVaultKickPulse;
    hi.breathRateHz = ofs.breathRateHz;
    const safeDt = dt > 1e-4 ? dt : FIXED_DT;
    const wallPlane = this.sim.getWallRunPlane();
    let camBodyYaw = interpYaw;
    if (ofs.wallRunSide !== 0 && this.onFootFirstPerson) {
      const hasWallDir =
        wallPlane.active && Math.hypot(wallPlane.dirX, wallPlane.dirZ) > 1e-4;
      const wallYaw = hasWallDir ? Math.atan2(-wallPlane.dirX, -wallPlane.dirZ) : ofs.yaw;
      const inwardSign = ofs.wallRunSide >= 0 ? -1 : 1;
      if (!this.onFootWallRunYawActive) {
        this.onFootWallRunYawActive = true;
        let entryYaw = interpYaw;
        if (hasWallDir) {
          const diff = wrapAngleRad(entryYaw - wallYaw);
          if (diff * inwardSign > 0.12) {
            entryYaw = wrapAngleRad(wallYaw + 0.12 * inwardSign);
          }
        } else {
          entryYaw = ofs.yaw;
        }
        this.onFootWallRunYawRad = entryYaw;
      } else {
        const steerAlpha = 1 - Math.exp(-16 * safeDt);
        const targetDelta = wrapAngleRad(ofs.yaw - this.onFootWallRunYawRad);
        this.onFootWallRunYawRad = wrapAngleRad(
          this.onFootWallRunYawRad + targetDelta * steerAlpha
        );
        if (hasWallDir) {
          const diff = wrapAngleRad(this.onFootWallRunYawRad - wallYaw);
          if (diff * inwardSign > 0.12) {
            this.onFootWallRunYawRad = wrapAngleRad(wallYaw + 0.12 * inwardSign);
          }
        }
      }
      camBodyYaw = this.onFootWallRunYawRad;
    } else {
      this.onFootWallRunYawActive = false;
    }
    hi.bodyYawRad = camBodyYaw;
    hi.lookYawRad = 0;
    hi.lookPitchRad = interpPitch;
    hi.soundRight = 0;
    hi.soundForward = 1;

    const headOut = stepOnFootHeadKinematics(this.onFootHeadState, this.onFootHeadOut, hi, dt);
    const rightX = Math.cos(interpYaw);
    const rightZ = -Math.sin(interpYaw);
    const bodyFwdX = -Math.sin(interpYaw);
    const bodyFwdZ = -Math.cos(interpYaw);
    const floorY = firstPersonFloorY(ofs);

    const tier = player?.tier ?? this.nextTier;
    const pParams = this.onFootPilotParamsScratch;
    pParams.leanX = clamp(ofs.wallRunSide * 0.45, -1, 1);
    pParams.leanZ = clamp(horizSpeed / 12, 0, 1);
    pParams.crouch = isSliding ? 0.8 : isCrouching ? 0.55 : 0;
    pParams.armReach = ofs.activeTool === 'scanner' ? 0.7 : 0.15;
    pParams.sailSide = 1;
    pParams.windPull = 0;
    pParams.walkPhase = ofs.walkPhase;
    const mantle = this.sim.getMantlePhase();
    pParams.mantlePhase = mantle;
    pParams.mantleTop = mantle !== undefined ? ofs.ledgeTarget.y - .02 - interpY : undefined;
    const vault = this.sim.getVaultPhase();
    pParams.vaultPhase = vault;
    pParams.vaultTop = vault !== undefined ? this.sim.getVaultDeckY() - interpY : undefined;
    pParams.vaultStyle = ofs.parkourVerb === 'kong_vault' || ofs.parkourVerb === 'speed_vault'
      ? ofs.parkourVerb : undefined;
    pParams.breathRateHz = ofs.breathRateHz;
    pParams.agsmActive = false;
    pParams.boostLevel = clamp(ofs.flowMeter * 0.5, 0, 1);
    pParams.airborne = !ofs.grounded;
    pParams.tierAccentHex = TIER_ACCENT_HEX[tier];

    if (this.prevPilotVelValid) {
      this.pilotAccelScratch.x = clamp((ofs.vel.x - this.prevPilotVelScratch.x) / safeDt, -40, 40);
      this.pilotAccelScratch.y = clamp((ofs.vel.y - this.prevPilotVelScratch.y) / safeDt, -40, 40);
      this.pilotAccelScratch.z = clamp((ofs.vel.z - this.prevPilotVelScratch.z) / safeDt, -40, 40);
      this.pilotYawRateScratch = clamp(wrapAngleRad(interpYaw - this.prevPilotYaw) / safeDt, -12, 12);
    } else {
      this.pilotAccelScratch.x = 0;
      this.pilotAccelScratch.y = 0;
      this.pilotAccelScratch.z = 0;
      this.pilotYawRateScratch = 0;
      this.prevPilotVelValid = true;
    }
    this.prevPilotVelScratch.x = ofs.vel.x;
    this.prevPilotVelScratch.y = ofs.vel.y;
    this.prevPilotVelScratch.z = ofs.vel.z;
    this.prevPilotYaw = interpYaw;

    const windSample = sampleWaterSurface(
      this.sim.terrain.config.biome,
      ofs.waterHeight > -900 ? ofs.waterHeight : 0,
      interpX,
      interpZ,
      this.sim.simTime,
      undefined,
      this.waterWindScratch,
      this.sim.terrain
    ).windVec;
    this.pilotWindScratch.x = windSample.x;
    this.pilotWindScratch.y = 0;
    this.pilotWindScratch.z = windSample.z;

    const sn = ofs.lastSurfaceNormal;
    const ny = clamp(sn.y, -1, 1);
    const slopeDeg = (Math.acos(clamp(ny, 0, 1)) * 180) / Math.PI;
    const upHorizX = -sn.x;
    const upHorizZ = -sn.z;
    const upHorizLen = Math.hypot(upHorizX, upHorizZ);
    const slopeUpLocalX =
      upHorizLen > 1e-4 ? (upHorizX * rightX + upHorizZ * rightZ) / upHorizLen : 0;
    const slopeUpLocalZ =
      upHorizLen > 1e-4 ? -(upHorizX * bodyFwdX + upHorizZ * bodyFwdZ) / upHorizLen : 0;
    const slopeSideSign = slopeUpLocalX < -0.05 ? -1 : 1;

    const extSys = (this.sim as ExtendedSimEngine).gravity?.system;
    const rho0 = extSys?.seaLevelDensity ?? 1.225;
    const scaleH = Math.max(500, extSys?.atmosphereScaleHeight ?? DEFAULT_SCALE_HEIGHT_M);
    const airDensity = rho0 * Math.exp(-Math.max(0, interpY) / scaleH);

    const quickTurnNow = ofs.quickTurnTimer > 0.01;
    const quickTurnTriggered = quickTurnNow && !this.prevQuickTurnActive;
    this.prevQuickTurnActive = quickTurnNow;

    const toolOut = this.sim.getJourneymanToolOutput();
    const grappleLatched =
      toolOut.grapplePhase === 'casting' ||
      toolOut.grapplePhase === 'pulling';
    const hasToolAnchor = grappleLatched || toolOut.repairActive;
    if (hasToolAnchor) {
      if (grappleLatched) {
        this.pilotToolAnchorScratch.x = toolOut.grappleCableEnd.x;
        this.pilotToolAnchorScratch.y = toolOut.grappleCableEnd.y;
        this.pilotToolAnchorScratch.z = toolOut.grappleCableEnd.z;
      } else {
        this.pilotToolAnchorScratch.x = this.orchestrator.state.parkedCraftPos.x;
        this.pilotToolAnchorScratch.y = this.orchestrator.state.parkedCraftPos.y;
        this.pilotToolAnchorScratch.z = this.orchestrator.state.parkedCraftPos.z;
      }
    }

    const lookTargetValid =
      Math.hypot(ofs.headLookTarget.x, ofs.headLookTarget.y, ofs.headLookTarget.z) > 1e-3;
    const pCtx = this.pilotLocomotionCtxScratch;
    pCtx.surfaceGravity = gSurface;
    pCtx.wind = this.pilotWindScratch;
    if (pCtx.velocity) {
      pCtx.velocity.x = ofs.vel.x;
      pCtx.velocity.y = ofs.vel.y;
      pCtx.velocity.z = ofs.vel.z;
    }
    pCtx.acceleration = this.pilotAccelScratch;
    pCtx.forwardSpeedMps = ofs.vel.x * bodyFwdX + ofs.vel.z * bodyFwdZ;
    pCtx.lateralSpeedMps = ofs.vel.x * rightX + ofs.vel.z * rightZ;
    pCtx.yawRad = interpYaw;
    pCtx.yawRateRadSec = this.pilotYawRateScratch;
    pCtx.grounded = ofs.grounded;
    pCtx.slopeDeg = slopeDeg;
    pCtx.slopeSideSign = slopeSideSign;
    pCtx.slopeUpDirLocalX = slopeUpLocalX;
    pCtx.slopeUpDirLocalZ = slopeUpLocalZ;
    pCtx.dustIntensity = this.sim.climate.config.dustIntensity ?? 0;
    pCtx.ashIntensity = this.sim.climate.config.emberIntensity ?? 0;
    pCtx.tempC = this.sim.climate.config.seaLevelTempC;
    pCtx.airDensity = airDensity;
    pCtx.flowRatio = clamp(ofs.flowMeter, 0, 1);
    pCtx.landingImpulseVy = this.onFootLandingImpactVy > 0 ? -Math.abs(this.onFootLandingImpactVy) : 0;
    pCtx.quickTurnTriggered = quickTurnTriggered;
    pCtx.pivotDirectionSign = this.lastWallRunSide < 0 ? -1 : 1;
    pCtx.pilotWorldPos = this.onFootInterpPos;
    pCtx.headLookTarget = lookTargetValid ? ofs.headLookTarget : null;
    pCtx.footContactL = ofs.grounded && ofs.footLockL > 0 ? ofs.footContactL : null;
    pCtx.footContactR = ofs.grounded && ofs.footLockR > 0 ? ofs.footContactR : null;
    pCtx.footLockL = ofs.grounded ? ofs.footLockL : 0;
    pCtx.footLockR = ofs.grounded ? ofs.footLockR : 0;
    pCtx.footNormalL = ofs.grounded ? sn : null;
    pCtx.footNormalR = ofs.grounded ? sn : null;
    pCtx.handTargetL = ofs.contactLockL > 0 ? ofs.handTargetL : null;
    pCtx.handTargetR = ofs.contactLockR > 0 ? ofs.handTargetR : null;
    pCtx.handLockL = ofs.contactLockL;
    pCtx.handLockR = ofs.contactLockR;
    pCtx.activeTool = ofs.activeTool;
    pCtx.scanPulse = toolOut.scannerPulseAlpha;
    pCtx.scannerPulseRadiusM = toolOut.scannerPulseRadiusM;
    pCtx.eyePitchRad = headOut.pitchRad;
    pCtx.grappleLatched = grappleLatched;
    pCtx.repairActive = toolOut.repairActive;
    pCtx.repairProgress = toolOut.repairProgress;
    pCtx.toolAnchorWorldPos = hasToolAnchor ? this.pilotToolAnchorScratch : null;
    const hasIkAim =
      toolOut.ikAimWeight > 0.001 &&
      Number.isFinite(toolOut.ikAimTarget.x) &&
      Number.isFinite(toolOut.ikAimTarget.y) &&
      Number.isFinite(toolOut.ikAimTarget.z);
    if (hasIkAim) {
      this.pilotIkAimTargetScratch.x = toolOut.ikAimTarget.x;
      this.pilotIkAimTargetScratch.y = toolOut.ikAimTarget.y;
      this.pilotIkAimTargetScratch.z = toolOut.ikAimTarget.z;
      pCtx.ikAimTarget = this.pilotIkAimTargetScratch;
      pCtx.ikAimWeight = clamp(toolOut.ikAimWeight, 0, 1);
    } else {
      pCtx.ikAimTarget = null;
      pCtx.ikAimWeight = 0;
    }
    if (wallPlane.active) {
      pCtx.wallNormalX = wallPlane.normalX;
      pCtx.wallNormalZ = wallPlane.normalZ;
      pCtx.wallDirX = wallPlane.dirX;
      pCtx.wallDirZ = wallPlane.dirZ;
      pCtx.wallFaceX = wallPlane.faceX;
      pCtx.wallFaceZ = wallPlane.faceZ;
    } else {
      pCtx.wallNormalX = 0;
      pCtx.wallNormalZ = 0;
      pCtx.wallDirX = 0;
      pCtx.wallDirZ = 0;
      pCtx.wallFaceX = 0;
      pCtx.wallFaceZ = 0;
    }

    // Hide the helmet only as the lens crosses the eye socket. During
    // the reverse pass the same threshold keeps the camera out of the head.
    const blendT = this.camBlendActive && this.camBlendFootViewChange
      ? clamp((this.camBlendElapsed + Math.max(0, dt)) / this.camBlendDuration, 0, 1) : 1;
    const atEye = this.onFootFirstPerson ? blendT >= 0.83 : blendT < 0.17;
    this.renderer.setFirstPersonPilot?.(atEye);
    this.renderer.setPilotLocomotionContext?.(pCtx);
    this.renderer.updateOnFootPilot?.(
      pose,
      pParams,
      this.onFootInterpPos,
      interpYaw,
      dt,
      this.sim.simTime,
      true
    );
    this.wasOnFootRendered = true;

    if (this.onFootFirstPerson) {
      // Single source of truth anchored to Pilot3D headPivot/spinePivot (comBobY is already suppressed inside Pilot3DModel).
      const eyeWorld = (this.renderer as ExtendedWorldRenderer).getOnFoot1PEyeWorldPos?.(
        this.onFootEyeScratch,
        headOut.pitchRad
      );
      let camX: number;
      let camY: number;
      let camZ: number;
      if (
        eyeWorld &&
        Number.isFinite(eyeWorld.x) &&
        Number.isFinite(eyeWorld.y) &&
        Number.isFinite(eyeWorld.z)
      ) {
        camX = eyeWorld.x + rightX * headOut.offsetX;
        camY = Math.max(floorY + 0.28, eyeWorld.y + headOut.bobOffsetY + headOut.impactOffsetY);
        camZ = eyeWorld.z + rightZ * headOut.offsetX;
      } else {
        // Fallback matching locomotionLab.ts ({0, 0.165, -0.125} + pitch shift 0.032) if rig unavailable.
        const downFactor = headOut.pitchRad < 0 ? Math.sin(-headOut.pitchRad) : 0;
        const eyeFwd =
          -LaminarApp.ON_FOOT_EYE_LOCAL_OFFSET_Z +
          downFactor * LaminarApp.ON_FOOT_EYE_PITCH_FORWARD_SHIFT_M;
        const eyeDownY = downFactor * 0.014;
        camX = interpX + rightX * headOut.offsetX + bodyFwdX * eyeFwd;
        camY = Math.max(
          floorY + 0.28,
          interpY + headOut.eyeHeightM + headOut.bobOffsetY + headOut.impactOffsetY - eyeDownY
        );
        camZ = interpZ + rightZ * headOut.offsetX + bodyFwdZ * eyeFwd;
      }
      this.onFootCamPosScratch.x = camX;
      this.onFootCamPosScratch.y = camY;
      this.onFootCamPosScratch.z = camZ;
      this.chaseCamera.reset();
      this.pushOut1PCameraFromParkourWalls(this.onFootCamPosScratch);
      this.pushOut1PCameraFromParkedCraft(this.onFootCamPosScratch);
      this.onFootCamEuler.set(headOut.pitchRad, headOut.yawRad, headOut.rollRad, 'YXZ');
      this.onFootCamQuat.setFromEuler(this.onFootCamEuler);
      const fwdX = -Math.sin(headOut.yawRad) * Math.cos(headOut.pitchRad);
      const fwdY = Math.sin(headOut.pitchRad);
      const fwdZ = -Math.cos(headOut.yawRad) * Math.cos(headOut.pitchRad);
      this.onFootCamLookAtScratch.x = this.onFootCamPosScratch.x + fwdX * 10;
      this.onFootCamLookAtScratch.y = this.onFootCamPosScratch.y + fwdY * 10;
      this.onFootCamLookAtScratch.z = this.onFootCamPosScratch.z + fwdZ * 10;
      const aimRangefinder = this.onFootFirstPerson && ofs.activeTool === 'rangefinder';
      const rfZoomTarget = aimRangefinder ? 1 : 0;
      this.rangefinderZoomBlend +=
        (rfZoomTarget - this.rangefinderZoomBlend) * Math.min(1, safeDt * 12);
      if (Math.abs(rfZoomTarget - this.rangefinderZoomBlend) < 0.002) {
        this.rangefinderZoomBlend = rfZoomTarget;
      }
      const onFoot1PFovDeg = clamp(headOut.fovDeg - 12 * this.rangefinderZoomBlend, 48, 110);
      this.applyCameraBlendAndOverride(
        this.onFootCamPosScratch,
        this.onFootCamLookAtScratch,
        onFoot1PFovDeg,
        headOut.rollRad,
        this.onFootCamQuat,
        LaminarApp.ON_FOOT_NEAR_PLANE,
        dt
      );
    } else {
      this.rangefinderZoomBlend = 0;
      const mode = this.speederCameraMode;
      const camYaw =
        mode === 'orbit'
          ? this.orbitYawOffsetRad !== null
            ? interpYaw + this.orbitYawOffsetRad
            : interpYaw + this.sim.simTime * 0.28
          : chaseYaw(interpYaw, ofs.prevWallTurnRad, ofs.wallTurnRad, alpha);
      const dist = mode === 'low_action' ? 3.2 : mode === 'orbit' ? 4.6 : 3.9;
      const height = mode === 'low_action' ? 1.45 : mode === 'orbit' ? 2.15 : 1.9;
      const camX = interpX + Math.sin(camYaw) * dist;
      const camZ = interpZ + Math.cos(camYaw) * dist;
      const camSurf = sampleSurfaceMaterial(
        this.sim.terrain.config.biome,
        this.sim.terrain,
        this.sim.climate.config,
        this.sim.getLandingDocks(),
        camX,
        camZ,
        this.sim.simTime,
        this.surfaceSampleScratch
      );
      let camY = Math.max(interpY + height, camSurf.effectiveSurfaceY + 0.85);
      const pieces = this.sim.getParkourPhysicsPieces();
      let ceiling = Infinity;
      if (ofs.swimming && ofs.waterHeight > -900) {
        const waveProfile = getWaterWaveProfile(this.sim.terrain.config.biome);
        const above = Math.max(camY, ofs.waterHeight + waveProfile.maxAmplitude + 0.65);
        const thinIce = this.sim.getWorldInteractables().thinIcePatches;
        ceiling = Math.min(
          swimCeilingAt(interpX, interpY, interpZ, pieces, 1.05, thinIce),
          swimCeilingAt(camX, interpY, camZ, pieces, 0.35, thinIce)
        ) - 0.24;
        camY = Math.min(ceiling, swimChaseY(above, interpY, ofs.waterHeight, camSurf.groundHeight, waveProfile.maxAmplitude));
      }
      this.onFootCamPosScratch.x = camX;
      this.onFootCamPosScratch.y = camY;
      this.onFootCamPosScratch.z = camZ;
      this.clear3PCameraFromParkedCraft(this.onFootCamPosScratch);
      this.onFootCamLookAtScratch.x = interpX;
      this.onFootCamLookAtScratch.y = interpY + (ofs.swimming ? 0.88 : 1.32);
      this.onFootCamLookAtScratch.z = interpZ;
      this.chaseCamera.constrain(
        this.onFootCamLookAtScratch, this.onFootCamPosScratch, pieces, dt
      );
      this.onFootCamPosScratch.y = Math.min(this.onFootCamPosScratch.y, ceiling);
      this.applyCameraBlendAndOverride(
        this.onFootCamPosScratch,
        this.onFootCamLookAtScratch,
        clamp(headOut.fovDeg - 16, 62, 78),
        0,
        undefined,
        LaminarApp.ON_FOOT_NEAR_PLANE,
        dt
      );
    }

    this.renderer.setVisorVisible?.(atEye);
    const visorTel = this.sim.getLocomotionVisorTelemetry();
    if (this.onFootFirstPerson && atEye) {
      const vt = this.visorTelemetryScratch;
      Object.assign(vt, visorTel);
      vt.mode = 'on_foot';
      vt.firstPerson = true;
      vt.cameraMode = 'first_person';
      this.renderer.updateVisorFromLocomotion?.(
        vt,
        this.onFootCamQuat,
        dt,
        this.sim.simTime,
        this.sim.climate.config.seaLevelTempC
      );
    }

    const nearest = this.sim.getNearestInteractable();
    const isHazard =
      nearest.found &&
      nearest.item?.category === 'hazard' &&
      !(nearest.item.kind === 'thin_ice_patch' && (ofs.swimming || ofs.ledgeGrabActive)) &&
      (nearest.distM <= (nearest.item.interactRadius ?? 8.5) + 0.34 ||
        (nearest.holdProgress ?? nearest.progress ?? 0) > 0);
    const hasInteract = nearest.found && nearest.canInteract;
    const showInteractOrHazard = hasInteract || isHazard;
    const reqTool = hasInteract ? (nearest.requiredTool ?? nearest.item?.requiresTool ?? 'none') : 'none';
    const reqToolMissing =
      hasInteract &&
      (nearest.requiredToolMissing ?? (reqTool !== 'none' && ofs.activeTool !== reqTool));
    const reqToolHint = reqToolMissing
      ? nearest.requiredToolHint || getRequiredToolHint(reqTool)
      : '';
    const holdProg = showInteractOrHazard ? (nearest.holdProgress ?? nearest.progress ?? 0) : 0;

    const onFootDepthM =
      ofs.waterHeight > -900 &&
      (ofs.swimming || ofs.wading || ofs.groundHeight < ofs.waterHeight) &&
      this.onFootCamPosScratch.y < ofs.waterHeight
        ? ofs.waterHeight - this.onFootCamPosScratch.y
        : 0;
    const pilotHeadY = ofs.pos.y + 1.55;
    const pilotHeadDepthM =
      ofs.waterHeight > -900 &&
      (ofs.swimming || ofs.wading || ofs.groundHeight < ofs.waterHeight) &&
      pilotHeadY < ofs.waterHeight
        ? ofs.waterHeight - pilotHeadY
        : 0;
    if (pilotHeadDepthM > 1.5) {
      if (!this.paused && !this.atlasOpen) {
        this.onFootBreathHoldSec = Math.min(60, this.onFootBreathHoldSec + dt);
        if (this.onFootBreathHoldSec >= 60) {
          (ofs as { stamina: number }).stamina = Math.max(0, ofs.stamina - dt * 0.25);
          ofs.vel.y = Math.max(ofs.vel.y, 1.8);
          if (this.sim.simTime - this.lastLowO2WarnTime >= 2.5) {
            this.lastLowO2WarnTime = this.sim.simTime;
            this.transmitRadioBark('O2 DEPLETED // EMERGENCY ASCENT', 2.4, false);
            this.audio.playCockpitFoley?.('cwp_chime');
          }
        }
      }
    } else if (this.onFootBreathHoldSec > 0 || this.lastLowO2WarnTime > -10) {
      this.onFootBreathHoldSec = 0;
      this.lastLowO2WarnTime = -10;
    }

    const hudOut = this.onFootHudScratch;
    hudOut.mode = 'on_foot';
    hudOut.speedMps = visorTel.speedMps;
    hudOut.flowMeter = visorTel.flowMeter;
    hudOut.flowSpeed = visorTel.flowSpeed;
    hudOut.chainRank = visorTel.chainRank;
    hudOut.chainTimer = visorTel.chainTimer;
    hudOut.parkourVerb = visorTel.parkourVerb;
    hudOut.verbLabel = visorTel.verbLabel;
    hudOut.sequenceLabel = visorTel.sequenceLabel;
    hudOut.sequenceTiming = visorTel.sequenceTiming;
    const course = this.sim.getParkourCourse?.();
    const atStart = course && Math.hypot(course.startPos.x - ofs.pos.x, course.startPos.z - ofs.pos.z) <= 9;
    hudOut.course = course && (atStart || this.parkourRunActive) ? course : undefined;
    hudOut.courseTimeSec = this.parkourRunElapsedSec;
    hudOut.courseBestMs = course ? this.dossier?.parkourBestMs?.[course.id] : undefined;
    // Use the same fixed-step sample for the course arrow and its split timer.
    hudOut.runnerX = ofs.pos.x;
    hudOut.runnerY = ofs.pos.y;
    hudOut.runnerVy = ofs.vel.y;
    hudOut.runnerZ = ofs.pos.z;
    hudOut.runnerYaw = ofs.yaw;
    hudOut.stamina = Math.min(visorTel.stamina, ofs.stamina);
    hudOut.heatLoad = visorTel.heatLoad;
    hudOut.frostLoad = visorTel.frostLoad;
    hudOut.surfaceKind = visorTel.surfaceKind;
    hudOut.wading = visorTel.wading;
    hudOut.swimming = visorTel.swimming;
    hudOut.hydroSkipping = visorTel.hydroSkipping;
    hudOut.wallRunSide = visorTel.wallRunSide;
    hudOut.activeTool = visorTel.activeTool;
    hudOut.cameraMode = this.nonAircraftCameraMode;
    hudOut.firstPerson = this.onFootFirstPerson;
    hudOut.grounded = ofs.grounded;
    hudOut.aglM = Math.max(0, ofs.pos.y - ofs.groundHeight);
    hudOut.submersionM = pilotHeadDepthM;
    hudOut.breathPct = Math.max(0, 100 * (1 - this.onFootBreathHoldSec / 60));
    hudOut.interactPrompt = showInteractOrHazard ? nearest.promptLabel : '';
    hudOut.interactCategory = isHazard
      ? 'hazard'
      : hasInteract
      ? nearest.item?.category
      : undefined;
    hudOut.interactActionVerb = hasInteract ? nearest.actionVerb : '';
    hudOut.interactLabel = showInteractOrHazard ? (nearest.item?.label ?? '') : '';
    hudOut.interactRequiredTool = reqTool;
    hudOut.interactRequiredToolMissing = reqToolMissing;
    hudOut.interactRequiredToolHint = reqToolHint;
    hudOut.interactHoldProgress = holdProg;
    hudOut.toolPrompt = this.sim.canMantleThinIce() ? 'W + SPACE  MANTLE ICE   ·   C  DIVE' : toolOut.activePrompt;
    hudOut.scanner = this.sim.getScannerOutput();
    hudOut.scannerPulseAlpha = toolOut.scannerPulseAlpha;
    hudOut.rangefinderActive = this.onFootFirstPerson && ofs.activeTool === 'rangefinder';
    hudOut.rangefinderLocked = toolOut.rangefinderHasLock;
    hudOut.rangefinderDistM = toolOut.rangefinderDistM;
    hudOut.rangefinderLabel = toolOut.rangefinderTargetLabel;
    hudOut.pureFlowDisabled = Boolean(this.sim.encounter.hudDisabledPureFlow);
    hudOut.wrongModeHint = this.sim.getWrongModeHint();
    const parkedPos = this.sim.getParkedCraftPos();
    const parkedDistM = Math.hypot(
      ofs.pos.x - parkedPos.x,
      ofs.pos.y - parkedPos.y,
      ofs.pos.z - parkedPos.z
    );
    hudOut.parkedCraftDistM =
      Number.isFinite(parkedDistM) && parkedDistM < 25 ? parkedDistM : undefined;
    this.hud.updateOnFootHud?.(hudOut);

    if (this.atlasOpen) {
      this.fieldAtlas?.updateScanner(this.sim.getScannerOutput(), this.sim.simTime);
    }

    this.audio.setWorldAmbienceActive?.(true);
    this.audio.setAircraftAudioActive(false, true);
    this.audio.setSlideScrape?.(isSliding && !this.paused && !this.atlasOpen, ofs.surfaceKind, totalSpeed);
    this.updateExteriorAcoustics(
      this.onFootInterpPos,
      headOut.totalHeadYawRad,
      ofs.wading || ofs.swimming || ofs.hydroSkipping,
      totalSpeed
    );

    const jAudio = this.journeymanAudioScratch;
    jAudio.speedMs = totalSpeed;
    jAudio.flowFactor = clamp(ofs.flowMeter, 0, 1);
    jAudio.inVacuum = false;
    jAudio.vacuumFactor = 0;
    jAudio.maxQFactor = 0;
    jAudio.reentryHeatFactor = 0;
    jAudio.suppressReentryRoar = false;
    jAudio.isVhfBlackout = false;
    jAudio.carrierReacquired = false;
    jAudio.headYawRad = headOut.totalHeadYawRad;
    jAudio.scannerLookYawRad = 0;
    jAudio.scannerYawAlreadyApplied = true;
    jAudio.scanner = this.sim.getScannerOutput();
    jAudio.underwaterDepthM = onFootDepthM;
    jAudio.muted = this.audio.isMuted() || this.paused || this.atlasOpen;
    this.audio.updateJourneymanAudio?.(jAudio, dt);
  }

  private syncSpaceDynamicsEffects(frameDt: number, isAircraftActive: boolean): void {
    const player = this.sim.getPlayer();
    const spaceTel = this.sim.getSpaceDynamicsTelemetry();
    const isChorus = Boolean(player?.flight?.chorus);
    const vhfBlackoutActive =
      isAircraftActive && !isChorus && Boolean(spaceTel.vhfBlackout.blackoutActive);
    const carrierReacquired =
      this.prevVhfBlackoutActive && !vhfBlackoutActive && !isChorus;
    this.prevVhfBlackoutActive = vhfBlackoutActive;

    if (spaceTel.boomCount > this.prevMachBoomCount && isAircraftActive && !this.paused && !this.atlasOpen) {
      this.audio.triggerMachBoom?.(clamp(spaceTel.boomStrength || 1, 0.4, 1.0));
      triggerHapticPulse('mach_boom');
    }
    this.prevMachBoomCount = spaceTel.boomCount;

    const rawBreakout = isAircraftActive ? (spaceTel.cloudPunch?.breakoutImpulse ?? 0) : 0;
    if (rawBreakout > 0.01 && !this.paused && !this.atlasOpen) {
      this.cloudBreakoutShock = Math.min(1, Math.max(this.cloudBreakoutShock, rawBreakout));
    } else if (this.cloudBreakoutShock > 0.001) {
      this.cloudBreakoutShock *= Math.exp(-5.5 * Math.max(0, frameDt));
      if (this.cloudBreakoutShock < 0.002) this.cloudBreakoutShock = 0;
    }

    const corridor = player?.aero.entryCorridor;
    const corridorStatus: 'OPTIMAL' | 'STEEP' | 'SHALLOW' =
      corridor === 'STEEP' || corridor === 'SHALLOW' ? corridor : 'OPTIMAL';
    const heatFactor = isAircraftActive
      ? Math.max(player?.aero.reentryHeatFactor ?? 0, spaceTel.reentryForces.heatDelta ?? 0)
      : 0;
    const rp = this.reentryPlasmaScratch;
    rp.heatFactor = heatFactor;
    rp.machNumber = spaceTel.machNumber;
    rp.corridorStatus = corridorStatus;
    rp.isVhfBlackout = vhfBlackoutActive;
    rp.dt = frameDt;
    rp.simTime = this.sim.simTime;
    rp.cockpitVisible = isAircraftActive;
    this.renderer.updateReentryPlasma?.(rp);

    if (player?.flight?.expedition) {
      const sys = (this.sim as ExtendedSimEngine).gravity?.system;
      const radiusM = sys?.planetRadiusMeters ?? DEFAULT_PLANET_RADIUS_M;
      const scaleHeightM = sys?.atmosphereScaleHeight ?? DEFAULT_SCALE_HEIGHT_M;
      const hParams = computeCurvedHorizonParams(
        player.pos.y,
        radiusM,
        scaleHeightM,
        this.horizonParamsScratch
      );
      const eh = this.expeditionHorizonScratch;
      eh.sinTheta = hParams.sinTheta;
      eh.horizonDipRad = hParams.horizonDipRad;
      eh.rayleighBlend = hParams.rayleighBlend;
      eh.starfieldBlend = hParams.starfieldBlend;
      eh.limbGlow = hParams.limbGlow;
      eh.karmanFactor = player.aero.karmanFraction ?? 0;
      eh.planetRadiusM = radiusM;
      eh.scaleHeightM = scaleHeightM;
      this.renderer.setExpeditionHorizonParams?.(eh);
    } else {
      this.renderer.setExpeditionHorizonParams?.(null);
    }

    const pureFlowDisabled = Boolean(this.sim.encounter.hudDisabledPureFlow);
    const sh = this.spaceHudScratch;
    sh.mode = this.sim.getVehicleMode();
    sh.telemetry = spaceTel;
    sh.entryCorridor = corridorStatus;
    sh.reentryHeatFactor = heatFactor;
    sh.velY = player?.vel.y ?? 0;
    sh.speedMs = player ? Math.hypot(player.vel.x, player.vel.y, player.vel.z) : 0;
    sh.karmanFraction = player?.aero.karmanFraction ?? 0;
    sh.reentryActive = heatFactor > 0.03;
    sh.vhfBlackoutActive = vhfBlackoutActive;
    sh.isChorus = isChorus;
    sh.dt = frameDt;
    sh.pureFlowDisabled = pureFlowDisabled;
    this.hud.updateSpaceDynamicsHud?.(sh);

    const maxQRumble = isAircraftActive ? clamp(spaceTel.maxQ.structuralRumble ?? 0, 0, 1) : 0;
    if (isAircraftActive && player && maxQRumble > 0) {
      player.aero.maxQFactor = Math.max(player.aero.maxQFactor ?? 0, maxQRumble);
    }

    const aircraftScanner = isAircraftActive ? this.sim.getScannerOutput() : null;
    this.hud.updateAircraftScanner?.(aircraftScanner, isAircraftActive, pureFlowDisabled);

    if (isAircraftActive) {
      const aircraftWaterY = player
        ? this.sim.terrain.waterHeightAt(player.pos.x, player.pos.z)
        : -999;
      const aircraftGroundY = player
        ? this.sim.terrain.heightAt(player.pos.x, player.pos.z)
        : 0;
      const aircraftDepthM =
        player &&
        aircraftWaterY > -900 &&
        aircraftGroundY < aircraftWaterY &&
        player.pos.y < aircraftWaterY
          ? aircraftWaterY - player.pos.y
          : 0;
      const jAudio = this.journeymanAudioScratch;
      jAudio.speedMs = 0;
      jAudio.flowFactor = 0;
      const karmanFrac = player?.aero.karmanFraction ?? 0;
      jAudio.inVacuum = karmanFrac >= 0.96;
      jAudio.vacuumFactor = clamp((karmanFrac - 0.72) / 0.28, 0, 1);
      jAudio.maxQFactor = clamp(Math.max(spaceTel.maxQ.normalizedLoad ?? 0, maxQRumble), 0, 1);
      jAudio.reentryHeatFactor = heatFactor;
      jAudio.suppressReentryRoar = true;
      jAudio.isVhfBlackout = vhfBlackoutActive;
      jAudio.carrierReacquired = carrierReacquired;
      jAudio.headYawRad = this.renderer.getHeadLookYaw();
      jAudio.scannerLookYawRad = jAudio.headYawRad;
      jAudio.scannerYawAlreadyApplied = false;
      jAudio.scanner = aircraftScanner;
      jAudio.underwaterDepthM = aircraftDepthM;
      jAudio.muted = this.audio.isMuted() || this.paused || this.atlasOpen;
      this.audio.updateJourneymanAudio?.(jAudio, frameDt);
    }
  }

  private syncSpeederFrame(dt: number, alpha = 1): void {
    const player = this.sim.getPlayer();
    const vMode = this.sim.getVehicleMode();
    const isTransitioning = this.orchestrator.state.active || vMode === 'boarding';
    const rawHb = this.sim.getHoverboardState();
    const rawWs = this.sim.getWindsurfState();
    const hb = vMode === 'hoverboard' ? this.interpolateSpeederHoverboard(rawHb, alpha) : rawHb;
    const ws = vMode === 'windsurf' ? this.interpolateSpeederWindsurf(rawWs, alpha) : rawWs;
    const tier = player?.tier ?? this.nextTier;
    const isSpeederFirstPerson =
      (vMode === 'hoverboard' || vMode === 'windsurf') &&
      this.nonAircraftCameraMode === 'first_person';
    const activeFirstPerson = isTransitioning
      ? this.orchestrator.isFirstPerson
      : isSpeederFirstPerson;

    const neutralPitchWeight = 1 - clamp(Math.abs(this.speederLookPitch) / 0.35, 0, 1);
    const neutralPitchBias = vMode === 'hoverboard' ? -0.26 : -0.12;
    const speederTotalPitch = isSpeederFirstPerson
      ? clamp(this.speederLookPitch + neutralPitchBias * neutralPitchWeight, -0.66, 0.78)
      : 0;

    const sp = this.speederUpdateParams;
    sp.mode = vMode;
    sp.transition = this.orchestrator.state;
    const needParkedVisual = vMode !== 'aircraft' || this.orchestrator.state.active;
    const parkedVisual = needParkedVisual ? this.orchestrator.getCraftMountVisual(tier) : null;
    sp.parkedCraftVisual = parkedVisual;
    sp.parkedCraftPos = this.orchestrator.state.parkedCraftPos;
    sp.parkedCraftYaw = this.orchestrator.state.parkedCraftYaw;
    sp.parkedOnWater = this.orchestrator.state.parkedOnWater;
    sp.hoverboard = hb;
    sp.windsurf = ws;
    sp.hoverDeployAlpha = this.orchestrator.hoverDeployAlpha;
    sp.windsurfRigRaiseAlpha = this.orchestrator.windsurfRigRaiseAlpha;
    sp.magFlashPulse = this.orchestrator.magFlashPulse;
    sp.tierAccentHex = TIER_ACCENT_HEX[tier];
    sp.propRuntime = this.sim.getSpeederPropRuntime();
    sp.biome = this.sim.terrain.config.biome;
    sp.terrain = this.sim.terrain;
    sp.climate = this.sim.climate.config;
    sp.docks = this.sim.getLandingDocks();
    sp.cameraMode = this.speederCameraMode;
    sp.firstPerson = activeFirstPerson;
    sp.eyePitchRad = speederTotalPitch;
    sp.instantFirstPersonCam = isTransitioning && this.orchestrator.isFirstPerson;
    sp.dt = dt;
    sp.simTime = this.sim.simTime;
    sp.agsmActive = Boolean(player?.aero.agsmActive);
    sp.aglM = vMode === 'aircraft' ? (player?.aero.agl ?? 0) : 0;
    sp.focusPos =
      vMode === 'on_foot'
        ? this.sim.getOnFootState().pos
        : vMode === 'hoverboard'
          ? hb.pos
          : vMode === 'windsurf'
            ? ws.pos
            : player?.pos;
    sp.orbitingBodies = this.sim.gravity?.bodies;
    sp.courseTimeSec = this.parkourRunActive ? this.parkourRunElapsedSec : undefined;
    sp.activeSpringId = vMode === 'on_foot' ? this.sim.getActiveSpringId?.() : undefined;
    sp.vineApproach = vMode === 'on_foot' ? this.sim.getOnFootState() : undefined;
    sp.pureFlow = Boolean(this.sim.encounter.hudDisabledPureFlow);
    sp.activeVine =
      vMode === 'on_foot'
        ? ((this.sim as ExtendedSimEngine).getActiveVinePendulum?.() ?? null)
        : null;

    this.renderer.setParkedCraftMount?.(parkedVisual);
    this.speederScene.update(sp, this.speederCamOut);

    if (vMode !== 'on_foot' && this.wasOnFootRendered) {
      this.renderer.updateOnFootPilot?.(
        'standing_idle',
        this.onFootPilotParamsScratch,
        this.onFootInterpPos,
        0,
        0,
        this.sim.simTime,
        false
      );
      this.wasOnFootRendered = false;
    }

    const isAircraftActive = vMode === 'aircraft' && !isTransitioning;
    if (vMode === 'on_foot' && !isTransitioning) {
      this.hud.updateSpeederHud(null);
      this.audio.setSpeederAudio('on_foot', 0, 0, 0, false, false, 0);
      this.syncCornerMicroStrip(false, true);
      this.updateOnFootFrame(alpha, dt);
      this.syncSpaceDynamicsEffects(dt, false);
      return;
    }

    this.rangefinderZoomBlend = 0;
    this.hud.updateOnFootHud?.(null);
    this.audio.setSlideScrape?.(false, 'rock', 0);

    if (isTransitioning) {
      const showTransVisor = this.orchestrator.isFirstPerson;
      this.renderer.setBoardingCockpit?.(this.orchestrator.state.cabinBlend ?? 0);
      this.renderer.setFirstPersonPilot?.(showTransVisor);
      this.renderer.setVisorVisible?.(showTransVisor);
      if (showTransVisor) {
        this.speederCamPosVec.set(
          this.speederCamOut.pos.x,
          this.speederCamOut.pos.y,
          this.speederCamOut.pos.z
        );
        this.speederCamLookVec.set(
          this.speederCamOut.lookAt.x,
          this.speederCamOut.lookAt.y,
          this.speederCamOut.lookAt.z
        );
        this.speederCamMatScratch.lookAt(
          this.speederCamPosVec,
          this.speederCamLookVec,
          this.worldUpVec
        );
        this.speederCamQuatScratch.setFromRotationMatrix(this.speederCamMatScratch);
        if (Math.abs(this.orchestrator.rollRad) > 1e-5) {
          this.speederCamRollQuat.setFromAxisAngle(
            this.localFwdVec,
            this.orchestrator.rollRad
          );
          this.speederCamQuatScratch.multiply(this.speederCamRollQuat);
        }
        const vt = this.visorTelemetryScratch;
        Object.assign(vt, this.sim.getLocomotionVisorTelemetry());
        // Keep uFixationDot strictly gated to on_foot 1P (never stuck on during boarding/speeder 1P).
        vt.mode = 'boarding';
        vt.firstPerson = true;
        vt.cameraMode = 'first_person';
        this.renderer.updateVisorFromLocomotion?.(
          vt,
          this.speederCamQuatScratch,
          dt,
          this.sim.simTime,
          this.sim.climate.config.seaLevelTempC
        );
      }
      this.renderer.setExternalCameraOverride(
        this.speederCamOut.active,
        this.speederCamOut.pos,
        this.speederCamOut.lookAt,
        this.speederCamOut.fovDeg,
        this.orchestrator.rollRad,
        undefined,
        LaminarApp.ON_FOOT_NEAR_PLANE
      );
    } else if (isSpeederFirstPerson) {
      const riderPos = vMode === 'windsurf' ? ws.pos : hb.pos;
      const riderYaw = vMode === 'windsurf' ? ws.headingRad : hb.yaw;
      const riderVel = vMode === 'windsurf' ? ws.vel : hb.vel;
      const speederSpeed = Math.hypot(riderVel.x, riderVel.z);
      // At neutral look pitch, nudge pitch gently down so the board nose reads above the bottom
      // HUD bar while keeping the camera cleanly at getFirstPersonEyeWorldPos (zero aft offset
      // into the neck/spine/shoulders).
      const baseFovDeg = vMode === 'hoverboard' ? 92 : 90;
      const speederFovDeg = clamp(baseFovDeg + (speederSpeed / 36) * 4, baseFovDeg, baseFovDeg + 4);
      const totalYaw = riderYaw + this.speederLookYaw;
      const totalPitch = speederTotalPitch;
      const eyeWorld = (this.speederScene as SpeederSceneExt).getFirstPersonEyeWorldPos?.(
        this.speederEyeScratch,
        totalPitch
      );
      if (
        eyeWorld &&
        Number.isFinite(eyeWorld.x) &&
        Number.isFinite(eyeWorld.y) &&
        Number.isFinite(eyeWorld.z)
      ) {
        this.onFootCamPosScratch.x = eyeWorld.x;
        this.onFootCamPosScratch.y = eyeWorld.y;
        this.onFootCamPosScratch.z = eyeWorld.z;
      } else {
        this.onFootCamPosScratch.x = riderPos.x;
        this.onFootCamPosScratch.y = riderPos.y + 1.56;
        this.onFootCamPosScratch.z = riderPos.z;
      }
      if (this.sim.getParkourPhysicsPieces?.().length) {
        this.pushOut1PCameraFromParkourWalls(this.onFootCamPosScratch);
        this.boardChaseCamera.reset();
      }
      const fwdX = -Math.sin(totalYaw) * Math.cos(totalPitch);
      const fwdY = Math.sin(totalPitch);
      const fwdZ = -Math.cos(totalYaw) * Math.cos(totalPitch);
      this.onFootCamLookAtScratch.x = this.onFootCamPosScratch.x + fwdX * 14;
      this.onFootCamLookAtScratch.y = this.onFootCamPosScratch.y + fwdY * 14;
      this.onFootCamLookAtScratch.z = this.onFootCamPosScratch.z + fwdZ * 14;
      const rollRad = vMode === 'windsurf' ? ws.heelRad * 0.45 : hb.roll * 0.45;
      this.onFootCamEuler.set(totalPitch, totalYaw, rollRad, 'YXZ');
      this.speederCamQuatScratch.setFromEuler(this.onFootCamEuler);
      const vt = this.visorTelemetryScratch;
      Object.assign(vt, this.sim.getLocomotionVisorTelemetry());
      vt.mode = vMode;
      vt.firstPerson = true;
      vt.cameraMode = 'first_person';
      const fpReady = !this.camBlendActive || !this.pendingSpeederFpEnter;
      this.speederScene.setFirstPersonMode?.(fpReady);
      this.renderer.setFirstPersonPilot?.(fpReady);
      this.renderer.setVisorVisible?.(fpReady);
      if (fpReady) {
        this.renderer.updateVisorFromLocomotion?.(
          vt,
          this.speederCamQuatScratch,
          dt,
          this.sim.simTime,
          this.sim.climate.config.seaLevelTempC
        );
      }
      this.applyCameraBlendAndOverride(
        this.onFootCamPosScratch,
        this.onFootCamLookAtScratch,
        speederFovDeg,
        rollRad,
        this.speederCamQuatScratch,
        LaminarApp.ON_FOOT_NEAR_PLANE,
        dt
      );
    } else {
      if (!isAircraftActive) {
        this.renderer.setFirstPersonPilot?.(false);
        this.renderer.setVisorVisible?.(false);
      }
      if (!isAircraftActive && this.speederCamOut.active) {
        const pieces = this.sim.getParkourPhysicsPieces?.();
        if (pieces?.length) {
          const anchor = this.onFootCamPosScratch;
          const rider = vMode === 'windsurf' ? ws.pos : hb.pos;
          anchor.x = rider.x;
          anchor.y = rider.y + 1.18;
          anchor.z = rider.z;
          this.boardChaseCamera.constrain(anchor, this.speederCamOut.pos, pieces, dt);
        }
        this.applyCameraBlendAndOverride(
          this.speederCamOut.pos,
          this.speederCamOut.lookAt,
          this.speederCamOut.fovDeg,
          0,
          undefined,
          LaminarApp.ON_FOOT_NEAR_PLANE,
          dt
        );
      } else {
        this.renderer.setExternalCameraOverride(
          this.speederCamOut.active,
          this.speederCamOut.pos,
          this.speederCamOut.lookAt,
          this.speederCamOut.fovDeg
        );
      }
    }

    this.audio.setWorldAmbienceActive?.(!isAircraftActive);
    this.audio.setAircraftAudioActive(isAircraftActive, !isAircraftActive);
    this.syncCornerMicroStrip(false, true);
    this.syncSpaceDynamicsEffects(dt, isAircraftActive);

    if (isAircraftActive) {
      this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);
      this.hud.updateSpeederHud(null);
      return;
    }

    const activeExtPos =
      isTransitioning
        ? this.orchestrator.state.pilotWorldPos
        : vMode === 'windsurf'
          ? ws.pos
          : hb.pos;
    const activeExtYaw =
      isTransitioning
        ? this.orchestrator.state.pilotYaw
        : vMode === 'windsurf'
          ? ws.headingRad + this.speederLookYaw
          : hb.yaw + this.speederLookYaw;
    const activeOverWater =
      isTransitioning
        ? this.orchestrator.state.parkedOnWater
        : vMode === 'windsurf'
          ? ws.isOverWater
          : hb.isOverWater;
    const activeExtSpeed = isTransitioning
      ? 0
      : vMode === 'windsurf'
        ? Math.hypot(ws.vel.x, ws.vel.y, ws.vel.z)
        : Math.hypot(hb.vel.x, hb.vel.y, hb.vel.z);
    this.updateExteriorAcoustics(activeExtPos, activeExtYaw, activeOverWater, activeExtSpeed);

    const pureFlowDisabled = Boolean(this.sim.encounter.hudDisabledPureFlow);
    const wrongModeHint = this.sim.getWrongModeHint();

    const speederScanner = this.sim.getScannerOutput();
    const speederCamTag = isSpeederFirstPerson ? 'first_person' : this.speederCameraMode;
    const speederCamY = isSpeederFirstPerson
      ? this.onFootCamPosScratch.y
      : this.speederCamOut.pos.y;

    if (isTransitioning) {
      this.audio.setSpeederAudio('boarding', 0, 0, 0, false, false, 0);
      const jAudio = this.journeymanAudioScratch;
      jAudio.speedMs = 0;
      jAudio.flowFactor = 0;
      jAudio.inVacuum = false;
      jAudio.vacuumFactor = 0;
      jAudio.maxQFactor = 0;
      jAudio.reentryHeatFactor = 0;
      jAudio.suppressReentryRoar = false;
      jAudio.isVhfBlackout = false;
      jAudio.carrierReacquired = false;
      jAudio.headYawRad = activeExtYaw;
      jAudio.scannerLookYawRad = 0;
      jAudio.scannerYawAlreadyApplied = false;
      jAudio.scanner = speederScanner;
      jAudio.underwaterDepthM = 0;
      jAudio.muted = this.audio.isMuted() || this.paused || this.atlasOpen;
      this.audio.updateJourneymanAudio?.(jAudio, dt);
      const hudOut = this.speederHudScratch;
      hudOut.mode = 'boarding';
      hudOut.speedMs = 0;
      hudOut.surfaceKind = this.orchestrator.state.parkedOnWater ? 'water' : 'dock';
      hudOut.clearanceM = 0;
      hudOut.boostCharge = 1;
      hudOut.boostLevel = 0;
      hudOut.timingGrade = '';
      hudOut.pureFlowDisabled = pureFlowDisabled;
      hudOut.cameraMode = speederCamTag;
      hudOut.transitionActive = true;
      hudOut.transitionProgress = this.orchestrator.state.progress;
      hudOut.transitionTargetMode = this.orchestrator.state.toMode;
      hudOut.transitionLabel =
        this.orchestrator.state.toMode === 'aircraft'
          ? 'BOARDING // AIRCRAFT'
          : this.orchestrator.state.toMode === 'on_foot'
            ? 'DISMOUNTING // ON FOOT'
            : this.orchestrator.state.toMode === 'windsurf'
              ? 'RIGGING // HYDRO-SAIL'
              : 'DEPLOYING // HOVERBOARD';
      hudOut.wrongModeHint = wrongModeHint;
      this.hud.updateSpeederHud(hudOut);
      return;
    }

    if (this.atlasOpen) {
      this.fieldAtlas?.updateScanner(speederScanner, this.sim.simTime);
    }

    if (vMode === 'hoverboard') {
      const speedMs = Math.hypot(hb.vel.x, hb.vel.y, hb.vel.z);
      this.audio.setSpeederAudio(
        'hoverboard',
        speedMs,
        hb.boostLevel,
        hb.carveAngle,
        hb.isOverWater,
        false,
        0
      );
      const hbWaterY = hb.isOverWater
        ? this.sim.terrain.waterHeightAt(hb.pos.x, hb.pos.z)
        : -999;
      const hbDepthM = hbWaterY > -900 && speederCamY < hbWaterY ? hbWaterY - speederCamY : 0;
      const jAudio = this.journeymanAudioScratch;
      jAudio.speedMs = speedMs;
      jAudio.flowFactor = clamp(
        player?.aero.flowChainRank ? player.aero.flowChainRank / 5 : hb.boostLevel,
        0,
        1
      );
      jAudio.inVacuum = false;
      jAudio.vacuumFactor = 0;
      jAudio.maxQFactor = 0;
      jAudio.reentryHeatFactor = 0;
      jAudio.suppressReentryRoar = false;
      jAudio.isVhfBlackout = false;
      jAudio.carrierReacquired = false;
      jAudio.headYawRad = activeExtYaw;
      jAudio.scannerLookYawRad = this.speederLookYaw;
      jAudio.scannerYawAlreadyApplied = false;
      jAudio.scanner = speederScanner;
      jAudio.underwaterDepthM = hbDepthM;
      jAudio.muted = this.audio.isMuted() || this.paused || this.atlasOpen;
      this.audio.updateJourneymanAudio?.(jAudio, dt);
      const hudOut = this.speederHudScratch;
      hudOut.mode = 'hoverboard';
      hudOut.speedMs = speedMs;
      hudOut.surfaceKind = this.resolveSpeederHudSurfaceKind(
        hb.pos,
        hb.hoverHeightM,
        hb.surfaceKind
      );
      hudOut.clearanceM = hb.hoverHeightM;
      hudOut.boostCharge = hb.boostCharge;
      hudOut.boostLevel = hb.boostLevel;
      hudOut.carveAngleRad = hb.roll;
      hudOut.foiling = false;
      hudOut.trickLabel = hb.trickLabel;
      hudOut.trickCombo = hb.trickCombo;
      hudOut.trickTimer = hb.trickTimer;
      hudOut.timingGrade = hb.trickTimer > 0 ? (player?.aero.timingGrade ?? '') : '';
      hudOut.pureFlowDisabled = pureFlowDisabled;
      hudOut.cameraMode = speederCamTag;
      hudOut.transitionActive = false;
      hudOut.transitionLabel = '';
      hudOut.transitionProgress = 0;
      hudOut.transitionTargetMode = undefined;
      hudOut.scanner = speederScanner;
      hudOut.wrongModeHint = wrongModeHint;
      this.hud.updateSpeederHud(hudOut);
      return;
    }

    const speedMs = Math.hypot(ws.vel.x, ws.vel.y, ws.vel.z);
    const sailBillow = clamp(ws.apparentWindSpeed / 24, 0, 1);
    this.audio.setSpeederAudio(
      'windsurf',
      speedMs,
      ws.boostLevel,
      ws.heelRad,
      ws.isOverWater,
      ws.foiling,
      sailBillow
    );
    const wsWaterY = ws.isOverWater
      ? this.sim.terrain.waterHeightAt(ws.pos.x, ws.pos.z)
      : -999;
    const wsDepthM = wsWaterY > -900 && speederCamY < wsWaterY ? wsWaterY - speederCamY : 0;
    const jAudio = this.journeymanAudioScratch;
    jAudio.speedMs = speedMs;
    jAudio.flowFactor = clamp(
      player?.aero.flowChainRank ? player.aero.flowChainRank / 5 : ws.boostLevel,
      0,
      1
    );
    jAudio.inVacuum = false;
    jAudio.vacuumFactor = 0;
    jAudio.maxQFactor = 0;
    jAudio.reentryHeatFactor = 0;
    jAudio.suppressReentryRoar = false;
    jAudio.isVhfBlackout = false;
    jAudio.carrierReacquired = false;
    jAudio.headYawRad = activeExtYaw;
    jAudio.scannerLookYawRad = this.speederLookYaw;
    jAudio.scannerYawAlreadyApplied = false;
    jAudio.scanner = speederScanner;
    jAudio.underwaterDepthM = wsDepthM;
    jAudio.muted = this.audio.isMuted() || this.paused || this.atlasOpen;
    this.audio.updateJourneymanAudio?.(jAudio, dt);
    const hudOut = this.speederHudScratch;
    hudOut.mode = 'windsurf';
    hudOut.speedMs = speedMs;
    hudOut.surfaceKind = this.resolveSpeederHudSurfaceKind(
      ws.pos,
      ws.foiling ? ws.foilHeightM : (ws.clearanceM ?? 0),
      ws.surfaceKind
    );
    hudOut.clearanceM = ws.foiling ? ws.foilHeightM : (ws.clearanceM ?? 0);
    hudOut.boostCharge = ws.boostCharge;
    hudOut.boostLevel = ws.boostLevel;
    hudOut.carveAngleRad = ws.heelRad;
    hudOut.sailAngleRad = ws.sailAngleRad;
    hudOut.apparentWindSpeed = ws.apparentWindSpeed;
    hudOut.apparentWindAngleRad = ws.apparentWindAngleRad;
    hudOut.foiling = ws.foiling;
    hudOut.foilDeploy = ws.foilDeploy;
    hudOut.landSkateDeploy = ws.landSkateDeploy;
    hudOut.trickLabel = ws.trickLabel;
    hudOut.trickCombo = ws.trickCombo;
    hudOut.trickTimer = ws.trickTimer;
    hudOut.timingGrade = ws.trickTimer > 0 ? (player?.aero.timingGrade ?? '') : '';
    hudOut.pureFlowDisabled = pureFlowDisabled;
    hudOut.cameraMode = speederCamTag;
    hudOut.transitionActive = false;
    hudOut.transitionLabel = '';
    hudOut.transitionProgress = 0;
    hudOut.transitionTargetMode = undefined;
    hudOut.scanner = speederScanner;
    hudOut.wrongModeHint = wrongModeHint;
    this.hud.updateSpeederHud(hudOut);
  }

  private installReadOnlyTelemetryGetters(): void {
    const app = this;
    Object.defineProperty(window, '__laminarPerf', {
      configurable: true,
      enumerable: false,
      get() {
        return app.renderer.getPerfMetrics();
      },
    });
    Object.defineProperty(window, '__laminarTelemetry', {
      configurable: true,
      enumerable: false,
      get(): LaminarTelemetrySnapshot {
        const mode = app.sim.getVehicleMode();
        const player = app.sim.getPlayer();
        const hb = app.sim.getHoverboardState();
        const ws = app.sim.getWindsurfState();
        const ofs = app.sim.getOnFootState();
        const ice = app.sim.getActiveThinIcePatch();
        const tool = app.sim.getJourneymanToolOutput();
        const isHb = mode === 'hoverboard';
        const isWs = mode === 'windsurf';
        const isOnFoot = mode === 'on_foot';
        const isBoarding = mode === 'boarding' || app.orchestrator.state.active;
        const srcPos = isBoarding
          ? app.orchestrator.state.pilotWorldPos
          : isOnFoot
            ? ofs.pos
            : isHb
              ? hb.pos
              : isWs
                ? ws.pos
                : player?.pos ?? { x: 0, y: 0, z: 0 };
        const srcVel = isBoarding
          ? { x: 0, y: 0, z: 0 }
          : isOnFoot
            ? ofs.vel
            : isHb
              ? hb.vel
              : isWs
                ? ws.vel
                : player?.vel ?? { x: 0, y: 0, z: 0 };
        const speedMs = Math.hypot(srcVel.x, srcVel.y, srcVel.z);
        const aglM = isBoarding
          ? 0
          : isOnFoot
            ? Math.max(0, ofs.pos.y - ofs.groundHeight)
            : isHb
              ? hb.hoverHeightM
              : isWs
                ? (ws.foiling ? ws.foilHeightM : (ws.clearanceM ?? 0))
                : player?.aero.agl ?? srcPos.y;
        const surfaceKind = isBoarding
          ? app.orchestrator.state.parkedOnWater
            ? 'water'
            : 'dock'
          : isOnFoot
            ? ofs.surfaceKind
            : isHb
              ? hb.surfaceKind
              : isWs
                ? ws.surfaceKind
                : 'air';
        const spaceTel = app.sim.getSpaceDynamicsTelemetry();
        const isChorus = Boolean(player?.flight?.chorus);
        const skills = player && app.sim.getSkillSequenceState(player.id);
        const jAudioTel = app.audio.getJourneymanAudioTelemetry?.();
        const rendererRcsCount = (app.renderer as ExtendedWorldRenderer).getActiveRcsPuffCount?.();
        const rcsPuffCount =
          typeof rendererRcsCount === 'number' && Number.isFinite(rendererRcsCount)
            ? rendererRcsCount
            : 0;
        const slideActive = isOnFoot
          ? Boolean(jAudioTel?.slideActive || ofs.parkourVerb === 'slide' || app.prevOnFootSlideActive)
          : false;
        const slideTriggerCount = Math.max(
          app.onFootSlideTriggerCount,
          jAudioTel?.slideTriggerCount ?? 0
        );
        return {
          vehicleMode: mode,
          worldId: app.currentEncounter.id,
          craftTier: player?.tier ?? app.dossier.selectedTier,
          pos: { x: srcPos.x, y: srcPos.y, z: srcPos.z },
          speedMs,
          altitudeM: srcPos.y,
          aglM,
          surfaceKind,
          foiling: isWs ? ws.foiling : false,
          trickLabel: isOnFoot ? ofs.parkourVerb : isHb ? hb.trickLabel : isWs ? ws.trickLabel : '',
          comboCount: isOnFoot
            ? ofs.chainRank
            : isHb
              ? hb.trickCombo
              : isWs
                ? ws.trickCombo
                : (player?.aero.flowChainRank ?? 0),
          boardingActive: app.orchestrator.state.active,
          cameraMode: app.nonAircraftCameraMode,
          firstPersonOnFoot: app.onFootFirstPerson,
          chainRank: player?.aero.flowChainRank ?? ofs.chainRank,
          discoveredSecretsCount: app.sim.getDiscoveredSecrets().size,
          vhfBlackoutActive: !isChorus && Boolean(spaceTel.vhfBlackout.blackoutActive),
          walkPhase: isOnFoot ? ofs.walkPhase : null,
          wetBootSteps: isOnFoot ? ofs.wetBootSteps : 0,
          rcsPuffCount,
          slideActive,
          slideTriggerCount,
          simTime: app.sim.simTime,
          velocity: { ...srcVel },
          vehicleRoll: isHb ? hb.roll : isWs ? ws.heelRad : undefined,
          swimming: isOnFoot && ofs.swimming,
          wading: isOnFoot && ofs.wading,
          grounded: isOnFoot && ofs.grounded,
          activeTool: isOnFoot ? ofs.activeTool : undefined,
          entryCorridor: mode === 'aircraft' ? player?.aero.entryCorridor : undefined,
          onFootYaw: isOnFoot ? ofs.yaw : undefined,
          courseTime: isOnFoot && app.parkourRunActive ? app.parkourRunElapsedSec : undefined,
          oxygenSeconds: isOnFoot ? Math.max(0, 60 - app.onFootBreathHoldSec) : undefined,
          heatLoad: isOnFoot ? ofs.heatLoad : undefined,
          frostLoad: isOnFoot ? ofs.frostLoad : undefined,
          icePhase: isOnFoot ? ice?.fractureState : undefined,
          iceLoad: isOnFoot ? ice?.fractureLoad : undefined,
          grapplePhase: isOnFoot ? tool.grapplePhase : undefined,
          grappleTension: isOnFoot ? tool.grappleCableTension : undefined,
          toolAimWeight: isOnFoot ? tool.ikAimWeight : undefined,
          vineAngle: isOnFoot ? app.sim.getActiveVinePendulum()?.theta : undefined,
          hydroSkipping: isOnFoot && ofs.hydroSkipping,
          sequence: skills?.lastSequence,
          timing: skills?.timingGrade,
          pilotG: mode === 'aircraft' ? player?.flight?.pilotG ?? player?.aero.gLoad : undefined,
          glocActive: mode === 'aircraft' && !!player?._physiology?.glocActive,
          mach: mode === 'aircraft' ? spaceTel.machNumber : undefined,
          karmanFraction: mode === 'aircraft' ? player?.aero.karmanFraction : undefined,
          reentryHeat: mode === 'aircraft' ? player?.aero.reentryHeatFactor : undefined,
          skipLift: mode === 'aircraft' ? spaceTel.reentryForces.skipLiftAccel : undefined,
          machBoomCount: spaceTel.boomCount,
          perf: app.renderer.getPerfMetrics(),
        };
      },
    });

    const hooks: LaminarTestHooks = {
      teleportAircraft(opts) {
        const player = app.sim.getPlayer();
        if (!player) return;
        app.camBlendActive = false;
        app.camBlendHasQuat = false;
        app.pendingSpeederFpEnter = false;
        app.orbitYawOffsetRad = null;
        app.rangefinderZoomBlend = 0;
        app.sim.setVehicleMode('aircraft');
        app.orchestrator.setActiveMode('aircraft');
        app.renderer.setParkedCraftMount?.(null);
        app.renderer.setFirstPersonPilot?.(false);
        (app.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
        app.renderer.setCockpitVisible(true);
        app.renderer.setVisorVisible?.(true);
        app.renderer.setExternalCameraOverride(false);
        app.hud.updateSpeederHud(null);
        app.hud.updateOnFootHud?.(null);
        app.hud.setSpeederModeActive(false);
        app.syncLandingSceneryVisibility(false);
        if (opts.pos) {
          if (Number.isFinite(opts.pos.x)) player.pos.x = opts.pos.x;
          if (Number.isFinite(opts.pos.y)) player.pos.y = opts.pos.y;
          if (Number.isFinite(opts.pos.z)) player.pos.z = opts.pos.z;
          player.prevPos.x = player.pos.x;
          player.prevPos.y = player.pos.y;
          player.prevPos.z = player.pos.z;
        }
        if (opts.vel) {
          if (Number.isFinite(opts.vel.x)) player.vel.x = opts.vel.x;
          if (Number.isFinite(opts.vel.y)) player.vel.y = opts.vel.y;
          if (Number.isFinite(opts.vel.z)) player.vel.z = opts.vel.z;
          player.aero.airspeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
        }
        if (opts.quat) {
          player.quat.x = opts.quat.x;
          player.quat.y = opts.quat.y;
          player.quat.z = opts.quat.z;
          player.quat.w = opts.quat.w;
        } else if (
          opts.yaw !== undefined ||
          opts.pitch !== undefined ||
          opts.roll !== undefined
        ) {
          app.onFootCamEuler.set(opts.pitch ?? 0, opts.yaw ?? 0, opts.roll ?? 0, 'YXZ');
          app.onFootCamQuat.setFromEuler(app.onFootCamEuler);
          player.quat.x = app.onFootCamQuat.x;
          player.quat.y = app.onFootCamQuat.y;
          player.quat.z = app.onFootCamQuat.z;
          player.quat.w = app.onFootCamQuat.w;
        }
        player.omega.x = 0;
        player.omega.y = 0;
        player.omega.z = 0;
        app.resetLoadHistoryForPlayer(player);
        app.modalFrameRendered = false;
        app.renderer.resetFrameClock?.();
      },
      deployOnFootGrounded(opts) {
        const player = app.sim.getPlayer();
        if (!player) return;
        const spawn = app.findValidOnFootSpawn(true);
        const yaw = typeof opts?.yaw === 'number' && Number.isFinite(opts.yaw) ? opts.yaw : spawn.yaw;
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        let footX = opts?.pos?.x ?? spawn.footX;
        let footZ = opts?.pos?.z ?? spawn.footZ;
        const footSurf = sampleSurfaceMaterial(
          app.sim.terrain.config.biome,
          app.sim.terrain,
          app.sim.climate.config,
          app.sim.getLandingDocks(),
          footX,
          footZ,
          app.sim.simTime,
          app.surfaceSampleScratch
        );
        const footHintY =
          opts?.pos && Number.isFinite(opts.pos.y) ? opts.pos.y : footSurf.effectiveSurfaceY;
        const deck = app.sim.findSupportingParkourPieceAt(footX, footHintY, footZ, 2.0, 2.0);
        const footY =
          opts?.pos && Number.isFinite(opts.pos.y)
            ? opts.pos.y
            : deck
              ? app.sim.getSupportDeckTopY()
              : footSurf.effectiveSurfaceY;
        const support = app.sampleSupportDeckInfo(footX, footY, footZ);
        const { halfSpan, halfLength, foreLength, aftLength } = app.getCraftHalfExtents();
        const narrowPier =
          support !== null &&
          (support.widthM < (halfSpan + 0.40) * 2 ||
            support.lengthM < foreLength + aftLength + 4.0);
        const nearVineAnchor = app.isNearVineAnchor(footX, footZ, 14);
        // Leave the approach to the first obstacle clear on a staged course.
        const course = app.sim.getParkourCourse();
        const atStart = course && Math.hypot(footX - course.startPos.x, footZ - course.startPos.z) < 3;
        const allowForwardCandidate = !atStart && !support && !nearVineAnchor;
        const offCorridorDist = 12.5;
        const parkRear = atStart ? 12.5 : narrowPier ? 9.8 : 8.5;
        const parkLat =
          support !== null
            ? narrowPier
              ? 0
              : Math.min(3.6, Math.max(0, support.widthM * 0.5 - halfSpan - 0.40))
            : 3.6;
        let parkX = opts?.pos ? footX - fx * parkRear + rx * parkLat : spawn.parkX;
        let parkZ = opts?.pos ? footZ - fz * parkRear + rz * parkLat : spawn.parkZ;
        let parkResolved = opts?.pos
          ? app.sampleCraftParkingSurface(parkX, footY, parkZ, app.surfaceSampleScratch)
          : { y: spawn.parkY, onWater: spawn.parkOnWater, onDeck: false };
        if (opts?.pos) {
          const candidates: readonly [number, number][] =
            parkLat > 0
              ? allowForwardCandidate
                ? [
                    [footX - fx * parkRear + rx * parkLat, footZ - fz * parkRear + rz * parkLat],
                    [footX - fx * parkRear - rx * parkLat, footZ - fz * parkRear - rz * parkLat],
                    [footX - fx * parkRear, footZ - fz * parkRear],
                    [footX + fx * parkRear, footZ + fz * parkRear],
                  ]
                : [
                    [footX - fx * parkRear + rx * parkLat, footZ - fz * parkRear + rz * parkLat],
                    [footX - fx * parkRear - rx * parkLat, footZ - fz * parkRear - rz * parkLat],
                    [footX - fx * parkRear, footZ - fz * parkRear],
                    [footX + rx * offCorridorDist, footZ + rz * offCorridorDist],
                    [footX - rx * offCorridorDist, footZ - rz * offCorridorDist],
                  ]
              : allowForwardCandidate
                ? [
                    [footX - fx * parkRear, footZ - fz * parkRear],
                    [footX + fx * parkRear, footZ + fz * parkRear],
                    [footX + rx * offCorridorDist, footZ + rz * offCorridorDist],
                    [footX - rx * offCorridorDist, footZ - rz * offCorridorDist],
                  ]
                : nearVineAnchor && narrowPier
                  ? [
                      [footX + rx * 14.5, footZ + rz * 14.5],
                      [footX - rx * 14.5, footZ - rz * 14.5],
                      [footX - fx * parkRear, footZ - fz * parkRear],
                    ]
                  : [
                      [footX - fx * parkRear, footZ - fz * parkRear],
                      [footX + rx * offCorridorDist, footZ + rz * offCorridorDist],
                      [footX - rx * offCorridorDist, footZ - rz * offCorridorDist],
                    ];
          let foundSupported = false;
          let foundDry = false;
          for (let i = 0; i < candidates.length; i++) {
            const cx = candidates[i][0];
            const cz = candidates[i][1];
            if (app.isNearVineAnchor(cx, cz, 14)) {
              continue;
            }
            const altResolved = app.sampleCraftParkingSurface(
              cx,
              footY,
              cz,
              app.surfaceSampleScratch
            );
            if (!altResolved.onWater) {
              const supported = app.isCraftFootprintSupported(
                cx,
                footY,
                cz,
                yaw,
                altResolved.y,
                app.surfaceSampleScratch,
                halfSpan,
                halfLength
              );
              if (!foundDry && !(narrowPier && altResolved.onDeck && !supported)) {
                parkX = cx;
                parkZ = cz;
                parkResolved = altResolved;
                foundDry = true;
              }
              if (supported) {
                parkX = cx;
                parkZ = cz;
                parkResolved = altResolved;
                foundSupported = true;
                break;
              }
            }
          }
          if (!foundSupported && !foundDry) {
            if (nearVineAnchor || app.isNearVineAnchor(parkX, parkZ, 14)) {
              app.pickSafeLateralWaterFloat(
                footX,
                footZ,
                fx,
                fz,
                rx,
                rz,
                app.parkedCraftPosScratch
              );
              parkX = app.parkedCraftPosScratch.x;
              parkZ = app.parkedCraftPosScratch.z;
            }
            parkResolved = app.sampleCraftParkingSurface(
              parkX,
              footY,
              parkZ,
              app.surfaceSampleScratch
            );
          }
        }
        let parkY = parkResolved.y;
        let parkOnWater = parkResolved.onWater;
        app.parkedCraftPosScratch.x = parkX;
        app.parkedCraftPosScratch.y = parkY;
        app.parkedCraftPosScratch.z = parkZ;
        if (!parkOnWater) {
          app.reclampParkedCraftLateral(app.parkedCraftPosScratch, footY, 2.5, yaw);
          const postReclampDist = Math.hypot(
            app.parkedCraftPosScratch.x - footX,
            app.parkedCraftPosScratch.z - footZ
          );
          if (
            postReclampDist >= Math.max(foreLength, halfLength) + 2.0 &&
            !app.isNearVineAnchor(app.parkedCraftPosScratch.x, app.parkedCraftPosScratch.z, 14)
          ) {
            parkX = app.parkedCraftPosScratch.x;
            parkZ = app.parkedCraftPosScratch.z;
          } else {
            app.pickSafeLateralWaterFloat(
              footX,
              footZ,
              fx,
              fz,
              rx,
              rz,
              app.parkedCraftPosScratch
            );
            parkX = app.parkedCraftPosScratch.x;
            parkZ = app.parkedCraftPosScratch.z;
            const fallbackResolved = app.sampleCraftParkingSurface(
              parkX,
              footY,
              parkZ,
              app.surfaceSampleScratch
            );
            parkY = fallbackResolved.y;
            parkOnWater = fallbackResolved.onWater;
            app.parkedCraftPosScratch.y = parkY;
          }
        }
        app.pendingHotSwapPosScratch.x = footX;
        app.pendingHotSwapPosScratch.y = footY;
        app.pendingHotSwapPosScratch.z = footZ;
        app.pendingHotSwapVelScratch.x = 0;
        app.pendingHotSwapVelScratch.y = 0;
        app.pendingHotSwapVelScratch.z = 0;
        app.pendingHotSwapYaw = yaw;
        if (typeof opts?.firstPerson === 'boolean') {
          app.onFootFirstPerson = opts.firstPerson;
        }
        app.lastExteriorMode = 'on_foot';
        app.nonAircraftCameraMode = app.onFootFirstPerson ? 'first_person' : app.speederCameraMode;
        app.sim.parkPlayerCraftAt(app.parkedCraftPosScratch, yaw, parkOnWater);
        app.sim.deployOnFoot({
          pos: app.pendingHotSwapPosScratch,
          yaw,
          vel: app.pendingHotSwapVelScratch,
          preserveParkedCraftPos: true,
        });
        app.sim.parkPlayerCraftAt(app.parkedCraftPosScratch, yaw, parkOnWater);
        const ofs = app.sim.getOnFootState() as OnFootState;
        ofs.grounded = true;
        ofs.swimming = false;
        ofs.wading = false;
        app.sim.setFirstPersonOnFoot(app.onFootFirstPerson);
        app.sim.setComfortRoll(app.comfortRoll);
        app.orchestrator.setActiveMode('on_foot');
        app.orchestrator.state.craftTier = player.tier;
        app.orchestrator.state.parkedCraftPos.x = parkX;
        app.orchestrator.state.parkedCraftPos.y = parkY;
        app.orchestrator.state.parkedCraftPos.z = parkZ;
        app.orchestrator.state.parkedCraftYaw = yaw;
        app.orchestrator.state.parkedOnWater = parkOnWater;
        const mount = app.orchestrator.getCraftMountVisual(player.tier);
        app.speederScene.setParkedCraftVisual(mount);
        app.renderer.setParkedCraftMount?.(mount);
        resetOnFootHeadState(app.onFootHeadState);
        (app.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
        app.camBlendActive = false;
        app.camBlendHasQuat = false;
        app.pendingSpeederFpEnter = false;
        app.rangefinderZoomBlend = 0;
        app.prevPilotVelValid = false;
        app.prevQuickTurnActive = false;
        app.parkourRunActive = false;
        app.parkourRunElapsedSec = 0;
        app.parkourRunWaypointHit = false;
        app.lastWallRunSide = 0;
        app.onFootWallRunYawActive = false;
        app.renderer.setCockpitVisible(false);
        app.renderer.setFirstPersonPilot?.(app.onFootFirstPerson);
        app.renderer.setVisorVisible?.(app.onFootFirstPerson);
        app.syncLandingSceneryVisibility(false);
        app.hud.updateSpeederHud(null);
        app.hud.clearRadio?.();
        app.hud.setSpeederModeActive(false);
        app.modalFrameRendered = false;
        app.syncSpeederFrame(FIXED_DT, 1);
      },
      setOnFootPose(opts) {
        const ofs = app.sim.getOnFootState() as OnFootState;
        app.camBlendActive = false;
        app.camBlendHasQuat = false;
        app.pendingSpeederFpEnter = false;
        if (opts.pos) {
          if (Number.isFinite(opts.pos.x)) ofs.pos.x = ofs.prevPos.x = opts.pos.x;
          if (Number.isFinite(opts.pos.y)) ofs.pos.y = ofs.prevPos.y = opts.pos.y;
          if (Number.isFinite(opts.pos.z)) ofs.pos.z = ofs.prevPos.z = opts.pos.z;
          (app.renderer as ExtendedWorldRenderer).resetOnFootContactPins?.();
        }
        if (opts.vel) {
          if (Number.isFinite(opts.vel.x)) ofs.vel.x = opts.vel.x;
          if (Number.isFinite(opts.vel.y)) ofs.vel.y = opts.vel.y;
          if (Number.isFinite(opts.vel.z)) ofs.vel.z = opts.vel.z;
        }
        if (typeof opts.yaw === 'number' && Number.isFinite(opts.yaw)) {
          ofs.yaw = ofs.prevYaw = opts.yaw;
        }
        if (typeof opts.pitch === 'number' && Number.isFinite(opts.pitch)) {
          ofs.pitch = ofs.prevPitch = opts.pitch;
        }
        if (typeof opts.grounded === 'boolean') ofs.grounded = opts.grounded;
        if (typeof opts.swimming === 'boolean') ofs.swimming = opts.swimming;
        if (opts.parkourVerb) ofs.parkourVerb = opts.parkourVerb;
        if (typeof opts.crouch === 'boolean') {
          if (opts.crouch) app.pressedCodes.add('KeyC');
          else app.pressedCodes.delete('KeyC');
        }
        if (opts.slide) ofs.parkourVerb = 'slide';
        if (typeof opts.firstPerson === 'boolean') {
          app.onFootFirstPerson = opts.firstPerson;
          app.nonAircraftCameraMode = opts.firstPerson ? 'first_person' : app.speederCameraMode;
          app.sim.setFirstPersonOnFoot(opts.firstPerson);
          app.renderer.setFirstPersonPilot?.(opts.firstPerson);
          app.renderer.setVisorVisible?.(opts.firstPerson);
        }
        app.modalFrameRendered = false;
        app.syncSpeederFrame(FIXED_DT, 1);
      },
      setCameraAngles(opts) {
        const mode = app.sim.getVehicleMode();
        app.camBlendActive = false;
        app.camBlendHasQuat = false;
        app.pendingSpeederFpEnter = false;
        if (opts.orbitYawOffsetRad !== undefined) {
          app.orbitYawOffsetRad =
            opts.orbitYawOffsetRad === null || !Number.isFinite(opts.orbitYawOffsetRad)
              ? null
              : opts.orbitYawOffsetRad;
        }
        if (typeof opts.firstPerson === 'boolean') {
          if (mode === 'on_foot') {
            app.onFootFirstPerson = opts.firstPerson;
            app.sim.setFirstPersonOnFoot(opts.firstPerson);
          }
          app.renderer.setFirstPersonPilot?.(opts.firstPerson);
          app.renderer.setVisorVisible?.(opts.firstPerson);
          app.nonAircraftCameraMode = opts.firstPerson ? 'first_person' : app.speederCameraMode;
          app.speederScene.setFirstPersonMode?.(opts.firstPerson);
        }
        if (mode === 'on_foot') {
          const ofs = app.sim.getOnFootState() as OnFootState;
          if (typeof opts.yawRad === 'number' && Number.isFinite(opts.yawRad)) {
            ofs.yaw = ofs.prevYaw = opts.yawRad;
          }
          if (typeof opts.pitchRad === 'number' && Number.isFinite(opts.pitchRad)) {
            ofs.pitch = ofs.prevPitch = opts.pitchRad;
          }
          if (typeof opts.rollRad === 'number' && Number.isFinite(opts.rollRad)) {
            ofs.rollRad = opts.rollRad;
          }
          app.syncSpeederFrame(FIXED_DT, 1);
        } else {
          if (typeof opts.yawRad === 'number' && Number.isFinite(opts.yawRad)) {
            app.headLookTargetYaw = app.headLookYaw = opts.yawRad;
          }
          if (typeof opts.pitchRad === 'number' && Number.isFinite(opts.pitchRad)) {
            app.headLookTargetPitch = app.headLookPitch = opts.pitchRad;
          }
          (app.renderer as ExtendedWorldRenderer).setHeadLook?.(app.headLookYaw, app.headLookPitch);
        }
        app.modalFrameRendered = false;
      },
      setWeathering(patch) {
        app.renderer.setCraftWeatheringState?.(patch);
        app.modalFrameRendered = false;
      },
      setReentryState(opts) {
        const player = app.sim.getPlayer();
        if (!player) return;
        const prevY = player.pos.y;
        const prevPrevY = player.prevPos.y;
        app.sim.applyReentryTestState({
          karmanFraction: opts.karmanFraction,
          heatFactor: opts.heatFactor,
          machNumber: opts.machNumber,
          vhfBlackout: opts.vhfBlackout,
        });
        app.resetLoadHistoryForPlayer(player);
        if (opts.setAltitude === false) {
          player.pos.y = prevY;
          player.prevPos.y = prevPrevY;
        }
        if (typeof opts.vhfBlackout === 'boolean') {
          app.prevVhfBlackoutActive = opts.vhfBlackout;
        }
        app.hud.suppressWorldEntryDirective?.();
        app.syncSpaceDynamicsEffects(FIXED_DT, app.sim.getVehicleMode() === 'aircraft');
        app.modalFrameRendered = false;
      },
      enterWorld(worldId, mode = 'expedition', craftId) {
        const targetCraft = craftId ?? app.nextTier;
        app.handleLandingLaunch(mode, worldId, targetCraft);
        app.modalFrameRendered = false;
      },
      getTelemetry() {
        // Read the last rendered world pose. Local coordinates are relative
        // to the aircraft rig even when the operator is on foot or diving.
        const cam = app.renderer.camera;
        const m = cam.matrixWorld.elements;
        return {
          ...window.__laminarTelemetry!,
          weathering: app.renderer.getCraftWeatheringState?.(),
          atlasOpen: app.atlasOpen,
          hangarOpen: app.dialog.open,
          parkedCraftPos: app.sim.getParkedCraftFootprint().active ? { ...app.sim.getParkedCraftPos() } : null,
          parkedCraftYaw: app.orchestrator.state.parkedCraftYaw,
          cameraPos: { x: m[12], y: m[13], z: m[14] },
          cameraForward: { x: -m[8], y: -m[9], z: -m[10] },
          cameraRoll: Math.atan2(m[1], m[5]),
          cameraFov: cam.fov,
          cabinBlend: app.orchestrator.state.cabinBlend ?? 0,
        };
      },
      setQualityTier(tier, pinned) {
        if (
          tier !== 'ULTRA' &&
          tier !== 'HIGH' &&
          tier !== 'BALANCED' &&
          tier !== 'PERF'
        ) {
          return;
        }
        (app.renderer as ExtendedWorldRenderer).setQualityTier?.(tier, pinned);
        app.modalFrameRendered = false;
      },
      setCraftTier(tier) {
        if (!CRAFT_TIER_IDS.includes(tier)) return;
        app.trialTier = tier;
        app.sim.setPlayerCraftTier(tier);
        app.renderer.setCockpitTier(tier);
        app.orchestrator.state.craftTier = tier;
        const mode = app.sim.getVehicleMode();
        if (mode !== 'aircraft') {
          const mount = app.orchestrator.getCraftMountVisual(tier);
          app.speederScene.setParkedCraftVisual(mount);
          app.renderer.setParkedCraftMount?.(mount);
          if (mode === 'on_foot' || mode === 'hoverboard' || mode === 'windsurf') {
            const pPos = app.orchestrator.state.parkedCraftPos;
            const activeY =
              mode === 'on_foot'
                ? app.sim.getOnFootState().pos.y
                : mode === 'hoverboard'
                  ? app.sim.getHoverboardState().pos.y
                  : app.sim.getWindsurfState().pos.y;
            const yHint = Math.max(pPos.y, activeY);
            app.reclampParkedCraftLateral(pPos, yHint);
            const resolved = app.sampleCraftParkingSurface(
              pPos.x,
              yHint,
              pPos.z,
              app.surfaceSampleScratch
            );
            pPos.y = resolved.y;
            app.parkedCraftPosScratch.x = pPos.x;
            app.parkedCraftPosScratch.y = pPos.y;
            app.parkedCraftPosScratch.z = pPos.z;
            app.orchestrator.state.parkedOnWater = resolved.onWater;
            app.sim.parkPlayerCraftAt(pPos, app.orchestrator.state.parkedCraftYaw, resolved.onWater);
          }
          app.syncSpeederFrame(FIXED_DT, 1);
        }
        if (app.kneeboardOpen) app.syncCrewCard();
        app.modalFrameRendered = false;
      },
    };
    Object.defineProperty(window, '__laminarTestHooks', {
      configurable: true,
      enumerable: false,
      value: hooks,
    });
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.eventsAbort.abort();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.releasePointerLockIfActive();
    this.flushDirtyDossierPeaks();
    this.fieldAtlas?.destroy();
    this.speederScene.dispose();
    this.orchestrator.dispose();
    this.landingScreen?.destroy();
    this.audio.dispose();
    this.renderer.dispose();
  }

  private jetsAvailable(): boolean {
    return jetControls(this.sim.getPlayer());
  }

  private samplePlayerRawKeys(untilMs: number): RawKeyState {
    const jets = this.jetsAvailable();
    const pilot = this.sim.getPlayer();
    const c = pilot?.flight?.chorus;
    const detents = jets ? undefined : glideStops(pilot?.flight?.world, c, pilot?.tier);
    const raw = this.flightKeys.sample(untilMs, this.invertPitch, jets, detents);
    if (raw.throttleUp || raw.throttleDown || raw.throttleCut) this.cruiseThrottleActive = false;
    this.flapLatchActive = sampleFlapLatch(pilot, raw, this.flapLatchActive);
    raw.toggleAntiIce ||= this.pendingAntiIceToggle;
    raw.cycleFlightLaw ||= this.pendingCycleFlightLaw;
    raw.trimUp ||= this.wheelTrimTimer > 0 && this.wheelTrimDir > 0;
    raw.trimDown ||= this.wheelTrimTimer > 0 && this.wheelTrimDir < 0;
    raw.trimReset ||= this.pendingTrimReset;
    this.pendingAntiIceToggle = this.pendingCycleFlightLaw = this.pendingTrimReset = false;
    return raw;
  }

  private loop(nowMs: number): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.boundLoop);

    const elapsed = Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    const frameDt = Math.min(0.05, elapsed);
    this.lastFrameMs = nowMs;

    const showingLandingShowcase =
      !this.inActiveSession &&
      (Boolean(this.landingScreen?.isVisible()) || this.dialog.open);
    const isAircraftLoop =
      this.sim.getVehicleMode() === 'aircraft' && !this.orchestrator.state.active;

    // Smooth Pilot Peripheral Wing-Glance (Z = +42 deg left, M = -42 deg right, spring-return on release)
    const glanceDir =
      this.paused || this.atlasOpen || !isAircraftLoop
        ? 0
        : (this.pressedCodes.has('KeyZ') ? 1 : 0) - (this.pressedCodes.has('KeyM') ? 1 : 0);
    const targetGlanceRad = glanceDir * ((42 * Math.PI) / 180);
    const glanceAlpha = 1 - Math.exp(-frameDt / 0.075);
    this.glanceYawRad += (targetGlanceRad - this.glanceYawRad) * glanceAlpha;
    if (Math.abs(this.glanceYawRad) < 1e-4 && glanceDir === 0) {
      this.glanceYawRad = 0;
    }
    const extRenderer = this.renderer as ExtendedWorldRenderer;
    extRenderer.setGlanceYaw?.(this.glanceYawRad);

    // Smooth Optional Mouse-Drag Bubble-Canopy Free-Look (±75° yaw, -34°..+45° pitch; spring-return or C lock)
    const simPaused = this.paused || this.atlasOpen;
    const lookTargetYaw =
      (simPaused || !isAircraftLoop) && !this.headLookLocked ? 0 : this.headLookTargetYaw;
    const lookTargetPitch =
      (simPaused || !isAircraftLoop) && !this.headLookLocked ? 0 : this.headLookTargetPitch;
    const lookTau = this.activeLookPointerId !== null ? 0.045 : 0.11;
    const lookAlpha = 1 - Math.exp(-frameDt / lookTau);
    this.headLookYaw += (lookTargetYaw - this.headLookYaw) * lookAlpha;
    this.headLookPitch += (lookTargetPitch - this.headLookPitch) * lookAlpha;
    if (Math.abs(this.headLookYaw) < 1e-4 && lookTargetYaw === 0) {
      this.headLookYaw = 0;
    }
    if (Math.abs(this.headLookPitch) < 1e-4 && lookTargetPitch === 0) {
      this.headLookPitch = 0;
    }
    const shock = isAircraftLoop && this.cloudBreakoutShock > 0.005 ? this.cloudBreakoutShock : 0;
    const shockYaw = shock > 0 ? Math.cos(this.sim.simTime * 31) * 0.014 * shock : 0;
    const shockPitch = shock > 0 ? Math.sin(this.sim.simTime * 42) * 0.018 * shock : 0;
    extRenderer.setHeadLook?.(this.headLookYaw + shockYaw, this.headLookPitch + shockPitch);

    if (!simPaused) {
      const backlog = this.accumulator + elapsed;
      this.accumulator = this.flightKeys.retainBacklog(backlog, nowMs, this.jetsAvailable());
      if (this.accumulator < backlog) {
        // An omitted interval cannot prove a continuous load or a timely release.
        const player = this.sim.getPlayer();
        if (player?._propulsion) resetCarve(player._propulsion);
        if (player?.flight) player.flight.carve = 'ready';
        if (player) interruptChorus(player);
      }
      // Finish the departure frame with its own signals. Build exactly once,
      // before the first destination tick, even on displays faster than physics.
      if (
        this.sim.getVehicleMode() === 'aircraft' &&
        flightStepDue(this.accumulator) &&
        this.sim.getPlayer()?.flight?.transit === 1
      ) {
        const arrival = transfer(this.sim);
        if (arrival) {
          this.currentEncounter = arrival;
          this.presentWorld(arrival, false);
        }
      }
      let steps = 0;
      const beatNow = this.sim.getBeatInfo();
      const primaryShearAlt = this.sim.flowField.shearLayers[0]?.altitude ?? 250;

      let latchedDiscFire = false;
      let latchedDiscOverdrive = false;
      let latchedHitConfirm = false;
      let latchedSalute = false;
      let latchedDiscHitRing = false;
      let latchedHitBurstPos: SimSignals['hitBurstPos'] = null;
      let latchedSoarPulse = 0;
      let latchedStalled = false;
      let latchedTerrainScrape = false;
      let latchedWaterSplash = false;
      let latchedSlingshot = false;
      let latchedWhipCarve = false;
      let latchedThrottleDetent = false;
      let latchedGlocEnter = false;
      let latchedGlocWakeUp = false;
      let latchedSlingshotPulse = 0;
      let latchedOberthWindow = 0;
      let latchedOberthMult = 1;
      let latchedTidalSaddle = 0;
      let latchedSlingshotChain = 0;
      let latchedWaterfallProx = 0;
      let latchedRainOnGlass = 0;
      let latchedMistOnGlass = 0;
      let latchedSeaSprayOnGlass = 0;
      const extSim = this.sim as ExtendedSimEngine;
      const inputs = this.inputsScratch;
      const aiParams = this.aiParamsScratch;

      // retainBacklog already bounds the work. Drain all due input before
      // presenting a timed cue, or the next press can arrive after its expiry.
      while (flightStepDue(this.accumulator)) {
        const player = this.sim.getPlayer();
        const tickMode = this.sim.getVehicleMode();
        const inAircraftTick = tickMode === 'aircraft' && !this.orchestrator.state.active;

        if (player && inAircraftTick) {
          // End of this substep in browser time, including a partial tick carried from the last frame.
          this.setInputScratch(
            player.id,
            this.samplePlayerRawKeys(nowMs - (this.accumulator - FIXED_DT) * 1000)
          );
          this.inputsScratchDirty = true;

          // Every AI rival executes Jev's active contingency branch via VIRTUAL KEYS into the same control law!
          const enemies = this.sim.getEnemies();
          const policy = this.jev.getPolicy();
          aiParams.player = player;
          aiParams.policy = policy;
          aiParams.shearAltitude = primaryShearAlt;
          aiParams.beatPhase = beatNow.beatPhase;
          aiParams.isDownbeatWindow = beatNow.isDownbeatWindow;
          aiParams.simTime = this.sim.simTime;
          aiParams.honorScore = this.sim.encounter.honorScore;
          aiParams.terrain = extSim.terrain;
          aiParams.gravity = extSim.gravity;
          for (let idx = 0; idx < enemies.length; idx++) {
            const enemy = enemies[idx];
            aiParams.enemy = enemy;
            aiParams.enemyIndex = idx;
            this.setInputScratch(enemy.id, computeAiVirtualKeys(aiParams));
          }
        } else {
          this.clearInputsScratch();
        }

        if (tickMode === 'on_foot' && !this.orchestrator.state.active) {
          this.fillOnFootInputFromKeys(FIXED_DT);
        }
        if (player?.flight?.chorus) chorusInputs(this.sim, inputs);
        const stepSig = this.sim.step(inputs, FIXED_DT);
        if (this.orchestrator.state.active) {
          const completed = this.orchestrator.step(FIXED_DT, this.sim.simTime);
          if (completed !== null) {
            this.completeVehicleTransition(completed);
          }
        } else if (tickMode === 'on_foot') {
          this.stepOnFootEdgeEffects(FIXED_DT);
        } else if (tickMode === 'hoverboard' || tickMode === 'windsurf') {
          this.captureSpeederPrevState();
          this.fillSpeederInputFromKeys(this.speederInputScratch);
          const spRes = this.sim.stepSpeeder(this.speederInputScratch, FIXED_DT);
          if (spRes.propHits > 0 && spRes.lastPropKind) {
            this.audio.playPropHit(spRes.lastPropKind);
          }
          if (tickMode === 'hoverboard') {
            const hb = this.sim.getHoverboardState();
            if (hb.trickTriggeredThisTick) {
              this.audio.playSpeederTrick(
                Math.max(1, hb.trickCombo),
                player?.aero.timingGrade === 'PERFECT'
              );
              triggerHapticPulse('speeder_trick');
            }
          } else {
            const ws = this.sim.getWindsurfState();
            if (ws.trickTriggeredThisTick) {
              this.audio.playSpeederTrick(
                Math.max(1, ws.trickCombo),
                player?.aero.timingGrade === 'PERFECT'
              );
              triggerHapticPulse('speeder_trick');
            }
          }
        }
        if (!this.orchestrator.state.active) {
          this.pollDiscoveryAndPoiEvents();
          this.pollUnifiedSkillSequenceAudio();
        }

        if (player && inAircraftTick) {
          recordLoad(player, stepSig.simTime);
          trimReach(player, stepSig.simTime);
          if (player.flight?.chorus) chorusStep(this.sim, stepSig);
          else this.flightJudge.step(player, stepSig);
          if (updateDossierPeaks(this.dossier, player)) {
            this.dossierPeaksDirty = true;
          }
        }
        latchedDiscFire = latchedDiscFire || stepSig.recentDiscFire;
        latchedDiscOverdrive = latchedDiscOverdrive || stepSig.recentDiscOverdrive;
        latchedHitConfirm = latchedHitConfirm || stepSig.recentHitConfirm;
        latchedSalute = latchedSalute || stepSig.recentSalute;
        latchedDiscHitRing = latchedDiscHitRing || stepSig.recentDiscHitRing;
        if (stepSig.hitBurstPos) latchedHitBurstPos = stepSig.hitBurstPos;
        latchedSoarPulse = Math.max(latchedSoarPulse, stepSig.playerSoarPulse);
        latchedStalled = latchedStalled || stepSig.playerStalled;
        latchedTerrainScrape = latchedTerrainScrape || Boolean(stepSig.recentTerrainScrape);
        latchedWaterSplash = latchedWaterSplash || Boolean(stepSig.recentWaterSplash);
        latchedSlingshot = latchedSlingshot || Boolean(stepSig.recentSlingshot);
        latchedWhipCarve = latchedWhipCarve || Boolean(stepSig.recentWhipCarve);
        latchedThrottleDetent = latchedThrottleDetent || Boolean(stepSig.recentThrottleDetent);
        latchedGlocEnter = latchedGlocEnter || Boolean(stepSig.recentGlocEnter);
        latchedGlocWakeUp = latchedGlocWakeUp || Boolean(stepSig.recentGlocWakeUp);
        latchedSlingshotPulse = Math.max(
          latchedSlingshotPulse,
          stepSig.playerSlingshotPulse ?? 0
        );
        latchedOberthWindow = Math.max(latchedOberthWindow, stepSig.playerOberthWindow ?? 0);
        latchedOberthMult = Math.max(latchedOberthMult, stepSig.playerOberthMultiplier ?? 1);
        latchedTidalSaddle = Math.max(latchedTidalSaddle, stepSig.playerTidalSaddle ?? 0);
        latchedSlingshotChain = Math.max(latchedSlingshotChain, stepSig.playerSlingshotChain ?? 0);
        latchedWaterfallProx = Math.max(latchedWaterfallProx, stepSig.waterfallProximity ?? 0);
        latchedRainOnGlass = Math.max(latchedRainOnGlass, stepSig.rainOnGlass ?? 0);
        latchedMistOnGlass = Math.max(latchedMistOnGlass, stepSig.mistOnGlass ?? 0);
        latchedSeaSprayOnGlass = Math.max(latchedSeaSprayOnGlass, stepSig.seaSprayOnGlass ?? 0);
        if (this.lastSignals !== stepSig) {
          Object.assign(this.lastSignals, stepSig);
        }
        const sigOut = this.lastSignals;
        sigOut.recentDiscFire = latchedDiscFire;
        sigOut.recentDiscOverdrive = latchedDiscOverdrive;
        sigOut.recentHitConfirm = latchedHitConfirm;
        sigOut.recentSalute = latchedSalute;
        sigOut.recentDiscHitRing = latchedDiscHitRing;
        sigOut.hitBurstPos = latchedHitBurstPos;
        sigOut.playerSoarPulse = latchedSoarPulse;
        sigOut.playerStalled = latchedStalled;
        sigOut.recentTerrainScrape = latchedTerrainScrape;
        sigOut.recentWaterSplash = latchedWaterSplash;
        sigOut.recentSlingshot = latchedSlingshot;
        sigOut.recentWhipCarve = latchedWhipCarve;
        sigOut.recentThrottleDetent = latchedThrottleDetent;
        sigOut.recentGlocEnter = latchedGlocEnter;
        sigOut.recentGlocWakeUp = latchedGlocWakeUp;
        sigOut.playerSlingshotPulse = latchedSlingshotPulse;
        sigOut.playerOberthWindow = latchedOberthWindow;
        sigOut.playerOberthMultiplier = latchedOberthMult;
        sigOut.playerTidalSaddle = latchedTidalSaddle;
        sigOut.playerSlingshotChain = latchedSlingshotChain;
        sigOut.waterfallProximity = Math.max(stepSig.waterfallProximity ?? 0, latchedWaterfallProx);
        sigOut.rainOnGlass = Math.max(stepSig.rainOnGlass ?? 0, latchedRainOnGlass);
        sigOut.mistOnGlass = Math.max(stepSig.mistOnGlass ?? 0, latchedMistOnGlass);
        sigOut.seaSprayOnGlass = Math.max(stepSig.seaSprayOnGlass ?? 0, latchedSeaSprayOnGlass);
        if (player && inAircraftTick && !stepSig.playerGlocActive) {
          this.confirmControls(inputs[player.id], player);
        }
        this.accumulator = Math.max(0, this.accumulator - FIXED_DT);
        steps++;
        if (inAircraftTick && player?.flight?.transit === 1) break;
      }

      if (steps === 0) {
        // On >120Hz displays where a render frame executes 0 physics substeps, clear one-tick edge flags
        // so edge-triggered audio/comms never double-fire on stale prior-frame latches!
        this.lastSignals.recentDiscFire = false;
        this.lastSignals.recentDiscOverdrive = false;
        this.lastSignals.recentHitConfirm = false;
        this.lastSignals.recentSalute = false;
        this.lastSignals.recentDiscHitRing = false;
        this.lastSignals.recentTerrainScrape = false;
        this.lastSignals.recentWaterSplash = false;
        this.lastSignals.recentSlingshot = false;
        this.lastSignals.recentWhipCarve = false;
        this.lastSignals.recentThrottleDetent = false;
        this.lastSignals.recentGlocEnter = false;
        this.lastSignals.recentGlocWakeUp = false;
      }

      if (this.sim.getVehicleMode() === 'aircraft' && !this.orchestrator.state.active) {
        this.postPhysicsFrameUpdates(frameDt);
      }
    }

    const activeAircraftSession =
      !simPaused &&
      !showingLandingShowcase &&
      this.sim.getVehicleMode() === 'aircraft' &&
      !this.orchestrator.state.active;
    const rcsPlayer = activeAircraftSession ? this.sim.getPlayer() : null;
    const rcsJet = rcsPlayer ? jetValve(rcsPlayer) : undefined;
    if (rcsPlayer && rcsJet) {
      const jetMag = clamp(Math.hypot(rcsJet.x, rcsJet.y, rcsJet.z), 0, 1);
      const yawCmd = clamp(rcsPlayer.controls.yaw ?? 0, -1, 1);
      const rollCmd = clamp(rcsPlayer.controls.roll ?? 0, -1, 1);
      const pitchCmd = clamp(rcsPlayer.controls.pitch ?? 0, -1, 1);
      const rotMag = clamp(Math.hypot(yawCmd, rollCmd, pitchCmd), 0, 1);
      const rcsLevel = clamp(Math.max(jetMag, rotMag * 0.72), 0, 1);
      const rcsActive = rcsLevel > 0.015;
      const rawRcsPanX = clamp((rcsJet.x * 0.85 + yawCmd * 0.55 + rollCmd * 0.45) * 0.8, -0.8, 0.8);
      const rcsPanX = rotateScalarPanByHeadYaw(rawRcsPanX, this.renderer.getHeadLookYaw(), 1, 0.85);
      const posX = rcsJet.x > 0.025;
      const negX = rcsJet.x < -0.025;
      const posY = rcsJet.y > 0.025;
      const negY = rcsJet.y < -0.025;
      const posZ = rcsJet.z > 0.025;
      const negZ = rcsJet.z < -0.025;
      const yawPos = yawCmd > 0.025;
      const yawNeg = yawCmd < -0.025;
      const rollPos = rollCmd > 0.025;
      const rollNeg = rollCmd < -0.025;
      const pitchPos = pitchCmd > 0.025;
      const pitchNeg = pitchCmd < -0.025;
      const anyAxisRising =
        (posX && !this.prevRcsPosX) ||
        (negX && !this.prevRcsNegX) ||
        (posY && !this.prevRcsPosY) ||
        (negY && !this.prevRcsNegY) ||
        (posZ && !this.prevRcsPosZ) ||
        (negZ && !this.prevRcsNegZ) ||
        (yawPos && !this.prevRcsYawPos) ||
        (yawNeg && !this.prevRcsYawNeg) ||
        (rollPos && !this.prevRcsRollPos) ||
        (rollNeg && !this.prevRcsRollNeg) ||
        (pitchPos && !this.prevRcsPitchPos) ||
        (pitchNeg && !this.prevRcsPitchNeg);
      if (anyAxisRising && rcsActive) {
        this.audio.triggerRcsPuff?.(rcsPanX, clamp(0.45 + rcsLevel * 0.65, 0.35, 1.1));
      }
      this.prevRcsPosX = posX;
      this.prevRcsNegX = negX;
      this.prevRcsPosY = posY;
      this.prevRcsNegY = negY;
      this.prevRcsPosZ = posZ;
      this.prevRcsNegZ = negZ;
      this.prevRcsYawPos = yawPos;
      this.prevRcsYawNeg = yawNeg;
      this.prevRcsRollPos = rollPos;
      this.prevRcsRollNeg = rollNeg;
      this.prevRcsPitchPos = pitchPos;
      this.prevRcsPitchNeg = pitchNeg;
      this.audio.setRcsJetLevel?.(rcsActive ? rcsLevel : 0, rcsPanX);
    } else {
      this.prevRcsPosX = false;
      this.prevRcsNegX = false;
      this.prevRcsPosY = false;
      this.prevRcsNegY = false;
      this.prevRcsPosZ = false;
      this.prevRcsNegZ = false;
      this.prevRcsYawPos = false;
      this.prevRcsYawNeg = false;
      this.prevRcsRollPos = false;
      this.prevRcsRollNeg = false;
      this.prevRcsPitchPos = false;
      this.prevRcsPitchNeg = false;
      this.audio.setRcsJetLevel?.(0, 0);
    }

    const alpha = simPaused ? 1 : Math.min(1, this.accumulator / FIXED_DT);
    // Zero-allocation live tactical world feed to the 3-mode cockpit CRT MFD + live cockpit hover telemetry
    this.syncCrtTacticalContext(frameDt);

    this.syncLandingSceneryVisibility(showingLandingShowcase);
    if (showingLandingShowcase) {
      this.applyLandingShowcaseCamera(frameDt);
      this.audio.setAircraftAudioActive(false);
      this.audio.setSpeederAudio('aircraft', 0, 0, 0, false, false, 0);
      this.hud.setSpeederModeActive(true);
      this.syncCornerMicroStrip(true, false);
    } else {
      this.syncSpeederFrame(simPaused ? 0 : frameDt, alpha);
    }

    const opaqueModalOpen = this.atlasOpen || this.dialog.open;
    const renderPaused = this.atlasOpen || (opaqueModalOpen && this.modalFrameRendered);
    if (this.lastRenderPausedFlag !== renderPaused) {
      this.lastRenderPausedFlag = renderPaused;
      (this.renderer as ExtendedWorldRenderer).setRenderPausedFlag?.(renderPaused);
    }
    if (!opaqueModalOpen) {
      this.modalFrameRendered = false;
      this.renderer.render(this.sim, this.lastSignals, alpha, frameDt);
    } else if (!renderPaused) {
      this.renderer.render(this.sim, this.lastSignals, alpha, frameDt);
      this.modalFrameRendered = true;
    }

    const activeAircraftHud =
      !showingLandingShowcase &&
      this.sim.getVehicleMode() === 'aircraft' &&
      !this.orchestrator.state.active;
    if (activeAircraftHud) {
      this.hud.setWrongModeHint?.(this.sim.getWrongModeHint(), 'aircraft');
      this.hud.update(
        this.sim,
        this.renderer,
        this.lastSignals,
        this.dossier,
        this.jev.telemetry,
        simPaused ? 0 : frameDt,
        this.invertPitch
      );
      this.updateHoverCallout();
    } else {
      if (!showingLandingShowcase) {
        this.hud.advanceRadioOverlay?.(
          simPaused ? 0 : frameDt,
          this.prevVhfBlackoutActive,
          Boolean(this.sim.encounter.hudDisabledPureFlow)
        );
      }
      if (this.lastHoverCalloutText !== '') {
        this.lastHoverCalloutText = '';
        this.hoverCalloutEl.style.opacity = '0';
      }
    }

    const radioRxActive = activeAircraftHud && this.hud.isRadioRxActive();
    if (radioRxActive !== this.prevRadioRxActive && !simPaused) {
      this.audio.triggerHeadsetRadioSquelch(!radioRxActive);
    }
    this.prevRadioRxActive = radioRxActive;
    extRenderer.setRadioRxActive?.(radioRxActive);
  }

  private syncCrtTacticalContext(dt: number): void {
    if (this.biteTestRemaining > 0) {
      this.biteTestRemaining = Math.max(0, this.biteTestRemaining - dt);
    }
    if (this.wheelTrimTimer > 0) {
      this.wheelTrimTimer = Math.max(0, this.wheelTrimTimer - dt);
      if (this.wheelTrimTimer === 0) {
        this.wheelTrimDir = 0;
      }
    }
    if (this.wheelCalloutTimer > 0) {
      this.wheelCalloutTimer = Math.max(0, this.wheelCalloutTimer - dt);
    }

    const player = this.sim.getPlayer();
    if (player) {
      // Keep T1 front flap/airbrake paddle hotspot synced to live persistent throttle + boost handle position
      const thr = clamp(
        (player.controls.throttleLever ?? player.controls.throttle) +
          (player.aero.boostLevel ?? 0) * 0.14,
        0,
        1.14
      );
      const jet = jetValve(player);
      const lever = leverTravel(jet, thr);
      const handleZ = -0.365 - lever * 0.175;
      this.t1FlapHotspot.center.set(-0.326, -0.244, handleZ - 0.032);

      if (player.tier === 'stardust') {
        gyroPosition(this.t3Gyro.center, this.lastSignals.simTime, jet?.x ?? player.controls.yaw, lever,
          clamp(player.controls.signature ?? 0, 0, 1));
      }

      const fv = player.flowSample?.velocity;
      if (fv) {
        this.crtWindVecScratch.x = fv.x;
        this.crtWindVecScratch.y = fv.y;
        this.crtWindVecScratch.z = fv.z;
      }
    }

    this.crtRivalsScratch.length = 0;
    for (let i = 0; i < this.sim.aircraft.length; i++) {
      const ac = this.sim.aircraft[i];
      if (!ac.isPlayer && !ac.decohered) {
        this.crtRivalsScratch.push(ac);
      }
    }

    const extSim = this.sim as ExtendedSimEngine;
    this.crtTacticalCtx.landmarks = this.sim.landmarks;
    this.crtTacticalCtx.outerLandmarks = this.activeLandmarks;
    this.crtTacticalCtx.waterfalls = this.sim.climate.config.waterfalls;
    this.crtTacticalCtx.thermals = this.sim.flowField.thermals;
    this.crtTacticalCtx.rings = this.sim.encounter.calibrationRings;
    this.crtTacticalCtx.orbitingBodies = extSim.gravity?.bodies ?? [];
    this.crtTacticalCtx.surfaceGravity = extSim.gravity?.system.surfaceGravity ?? STANDARD_GRAVITY;
    this.crtTacticalCtx.planetName =
      this.sim.encounter.planetName ?? extSim.gravity?.system.planetName ?? 'AURELIA-79';
    this.crtTacticalCtx.bearing = this.hud.formationBearing?.(this.sim) ?? '';
    this.crtTacticalCtx.story = this.sim.encounter.hudDisabledPureFlow
      ? (this.hud.transmissionLine?.(player?.flight) ?? '') : '';
    this.crtTacticalCtx.report = this.sim.encounter.hudDisabledPureFlow
      ? this.hud.cockpitReport?.(player?.flight) : undefined;
    this.crtTacticalCtx.biteTestRemaining = this.biteTestRemaining;
    this.crtTacticalCtx.cruiseThrottleActive = this.cruiseThrottleActive;
    this.crtTacticalCtx.flapLatchActive = this.flapLatchActive && !jetControls(player);
    setGlobalCrtTacticalContext(this.crtTacticalCtx);
  }

  private announceCrtMode(mode: CrtDisplayMode): void {
    this.playCockpitFoley('crt');
    const summary =
      mode === 'aero'
        ? showingPolar()
          ? '1 • CL-α POLAR / TERRAIN   •   PRESS 1 FOR LOADS'
          : '1 • HULL / SEAT   •   PRESS 1 FOR POLAR'
        : mode === 'nav'
          ? 'CRT MFD [2:NAV RADAR] // 360° DOPPLER LIFT, LANDMARK & RIVAL SCOPE'
          : 'CRT MFD [3:ORBIT] // GRAV-WELL & OBERTH PERIAPSIS SLINGSHOT PLANNER';
    this.transmitRadioBark(summary, 3.0, false);
    this.updateHoverCallout();
  }

  private cycleCrtModeWithFeedback(): void {
    const mode = cycleGlobalCrtMode();
    this.announceCrtMode(mode);
  }

  private setCrtModeWithFeedback(targetMode: CrtDisplayMode): void {
    const mode = setGlobalCrtMode(targetMode);
    this.announceCrtMode(mode);
  }

  /**
   * Live VHF Tactical Vector Request ([R] or clicking the 3D VHF Radio Stack):
   * Computes exact compass bearing, distance, and vertical lift to the strongest nearby thermal /
   * volcano updraft AND the nearest scenic arch / landmark & active target.
   */
  private requestTacticalVectorAdvisory(): void {
    const player = this.sim.getPlayer();
    if (!player) return;

    const isChorus = Boolean(player.flight?.chorus);
    const spaceTel = this.sim.getSpaceDynamicsTelemetry();
    if (!isChorus && spaceTel.vhfBlackout.blackoutActive) {
      this.audio.triggerVhfCarrierPop?.(0.45);
      return;
    }

    if (hasContact(player.flight?.chorus)) {
      const panel = instruments(this.lastSignals, player);
      if (crewSwitchAvailable(panel)) {
        pressCrewSwitch(player.flight, this.sim.simTime, 'R');
        this.playCockpitFoley('latch');
        this.hud.requestFormationBearing(player.flight);
      }
      return;
    }
    if (flightOf(player).expedition) {
      this.hud.showRequestedReport(expeditionVector(this.sim), 6, true, player.flight);
      return;
    }

    const panel = instruments(this.lastSignals, player);
    if (!panel.air) {
      this.hud.showRequestedReport([mediumReport(panel), panel.flight?.cue].filter(Boolean).join(' • '), 4, true, player.flight);
      return;
    }

    // 1. Strongest nearby thermal / volcano updraft column
    let bestThermalDist = Infinity;
    let bestThermalBrg = 0;
    let bestThermalLift = 0;
    let bestThermalScore = -1;
    const thermals = this.sim.flowField.thermals;
    for (let i = 0; i < thermals.length; i++) {
      const th = thermals[i];
      const dx = th.x - player.pos.x;
      const dz = th.z - player.pos.z;
      const dist = Math.hypot(dx, dz);
      const score = th.peakUpdraft / Math.max(140, dist);
      if (score > bestThermalScore) {
        bestThermalScore = score;
        bestThermalDist = dist;
        bestThermalLift = th.peakUpdraft;
        bestThermalBrg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
      }
    }

    // 2. Nearest scenic arch / landmark (preferring dramatic arches within 1400m)
    let bestArch: ScenicLandmarkDef | null = null;
    let bestArchDist = Infinity;
    let bestAny: ScenicLandmarkDef | null = null;
    let bestAnyDist = Infinity;
    for (let i = 0; i < this.sim.landmarks.length; i++) {
      const lm = this.sim.landmarks[i];
      const dist = Math.hypot(lm.pos.x - player.pos.x, lm.pos.z - player.pos.z);
      if (dist < bestAnyDist) {
        bestAnyDist = dist;
        bestAny = lm;
      }
      if (isArchLandmark(lm.kind) && dist < bestArchDist) {
        bestArchDist = dist;
        bestArch = lm;
      }
    }
    const chosenLmk = bestArch && bestArchDist <= 1500 ? bestArch : bestAny;
    const chosenLmkDist = chosenLmk === bestArch ? bestArchDist : bestAnyDist;

    // 3. Active target (unpassed calibration gate OR nearest rival OR nearest orbiting planetoid)
    let targetClause = '';
    const nextRing = this.sim.encounter.calibrationRings.find((r) => !r.passed);
    if (nextRing) {
      const dx = nextRing.pos.x - player.pos.x;
      const dz = nextRing.pos.z - player.pos.z;
      const d = Math.round(Math.hypot(dx, dz));
      const b = formatBearing03(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      targetClause = ` Next gate bearing ${b}° at ${d}m.`;
    } else if (this.crtRivalsScratch.length > 0) {
      let nearRv = this.crtRivalsScratch[0];
      let nearRvDist = Infinity;
      for (let i = 0; i < this.crtRivalsScratch.length; i++) {
        const rv = this.crtRivalsScratch[i];
        const d = Math.hypot(rv.pos.x - player.pos.x, rv.pos.z - player.pos.z);
        if (d < nearRvDist) {
          nearRvDist = d;
          nearRv = rv;
        }
      }
      const dx = nearRv.pos.x - player.pos.x;
      const dz = nearRv.pos.z - player.pos.z;
      const b = formatBearing03(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      targetClause = ` Rival ${nearRv.name} bearing ${b}° at ${Math.round(nearRvDist)}m.`;
    } else {
      const bodies = (this.sim as ExtendedSimEngine).gravity?.bodies ?? [];
      if (bodies.length > 0) {
        let nearB = bodies[0];
        let nearBDist = Infinity;
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          const d = Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z);
          if (d < nearBDist) {
            nearBDist = d;
            nearB = b;
          }
        }
        const dx = nearB.pos.x - player.pos.x;
        const dz = nearB.pos.z - player.pos.z;
        const brg = formatBearing03(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
        targetClause = ` ${nearB.name} well bearing ${brg}° at ${Math.round(nearBDist)}m.`;
      }
    }

    const parts: string[] = [];
    if (bestThermalDist < Infinity) {
      parts.push(
        `Thermal +${Math.round(bestThermalLift)} m/s bearing ${formatBearing03(bestThermalBrg)}° at ${Math.round(bestThermalDist)}m.`
      );
    } else if ((player.aero.ridgeLift ?? 0) > 1.0) {
      parts.push(`Active ridge lift +${(player.aero.ridgeLift ?? 0).toFixed(1)} m/s beneath wings.`);
    } else {
      const tempC = Math.round(player.aero.tempC ?? 12);
      const windSpd = Math.round(
        Math.hypot(player.flowSample.velocity.x, player.flowSample.velocity.z)
      );
      parts.push(`OAT ${tempC >= 0 ? '+' : ''}${tempC}°C, wind ${windSpd} m/s.`);
    }

    if (chosenLmk) {
      const dx = chosenLmk.pos.x - player.pos.x;
      const dz = chosenLmk.pos.z - player.pos.z;
      const brg = formatBearing03(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      const lmkLabel = chosenLmk.name
        ? `${chosenLmk.name}${chosenLmk.poiTag ? ` [${chosenLmk.poiTag}]` : ''}`
        : formatLandmarkDisplayName(chosenLmk.kind);
      parts.push(
        `${lmkLabel} bearing ${brg}° at ${Math.round(chosenLmkDist)}m.`
      );
    }

    const icing = player.aero.icingFactor ?? 0;
    const glideHint =
      icing > 0.12
        ? 'Wing ice building — descend to warm air & hold α < 11°.'
        : 'Optimal glide trim +4.5° α.';

    const advisory = `WING TAC-NAV: "${parts.join(' ')}${targetClause} ${glideHint}"`;
    this.hud.showRequestedReport(advisory, 6.4, true, player.flight);
  }

  private triggerCwpBiteTest(): void {
    this.biteTestRemaining = 1.6;
    this.playCockpitFoley('cwp_chime');
    const player = this.sim.getPlayer();
    const activeWarnings: string[] = [];
    const panel = instruments(this.lastSignals, player);
    if (panel.hazard) activeWarnings.push(panel.hazard);

    const msg =
      activeWarnings.length > 0
        ? `CWP MASTER CAUTION ACK [${activeWarnings.join('/')}] // BITE: ALL 10 CHANNELS NOMINAL`
        : 'CWP & HEADSET AUDIO BITE TEST (1.6s) // ALL 10 CHANNELS NOMINAL';
    this.transmitRadioBark(msg, 3.6, false);
  }

  private performRearMirrorTailCheck(): void {
    const player = this.sim.getPlayer();
    if (!player || !crewSwitchAvailable(instruments(this.lastSignals, player))) return;
    this.playCockpitFoley('crt');
    const c = player.flight?.chorus;
    if (c && player.flight) {
      pressCrewSwitch(player.flight, this.sim.simTime, 'U');
      this.hud.clearRadio?.();
      if (getGlobalCrtMode() !== 'aero' || showingPolar()) setGlobalCrtMode('aero');
      if (!hasContact(c)) this.transmitRadioBark('VELVET-01 · NO CONTACT', 1.5);
      return;
    }

    const axes = bodyAxes(player.quat);
    const fLen = Math.hypot(axes.forward.x, axes.forward.z);
    const hx = fLen > 1e-4 ? axes.forward.x / fLen : 0;
    const hz = fLen > 1e-4 ? axes.forward.z / fLen : -1;
    const rxAxis = -hz;
    const rzAxis = hx;

    let nearestAft: AircraftState | null = null;
    let nearestAftDist = Infinity;
    let nearestAftRelDeg = 180;
    let nearestAny: AircraftState | null = null;
    let nearestAnyDist = Infinity;
    let nearestAnyRelDeg = 0;

    for (let i = 0; i < this.crtRivalsScratch.length; i++) {
      const rv = this.crtRivalsScratch[i];
      const dx = rv.pos.x - player.pos.x;
      const dz = rv.pos.z - player.pos.z;
      const dist = Math.hypot(dx, rv.pos.y - player.pos.y, dz);
      const fwdD = dx * hx + dz * hz;
      const rightD = dx * rxAxis + dz * rzAxis;
      const relDeg = ((Math.atan2(rightD, fwdD) * 180) / Math.PI + 360) % 360;

      if (dist < nearestAnyDist) {
        nearestAnyDist = dist;
        nearestAny = rv;
        nearestAnyRelDeg = relDeg;
      }
      // Aft hemisphere: 4 o'clock .. 8 o'clock (105°..255° relative to nose)
      if (relDeg >= 105 && relDeg <= 255 && dist < nearestAftDist) {
        nearestAftDist = dist;
        nearestAft = rv;
        nearestAftRelDeg = relDeg;
      }
    }

    const toClock = (relDeg: number): number => {
      const h = Math.round(relDeg / 30) % 12;
      return h === 0 ? 12 : h;
    };

    if (nearestAft) {
      const dx = nearestAft.pos.x - player.pos.x;
      const dz = nearestAft.pos.z - player.pos.z;
      const brg = formatBearing03(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      this.transmitRadioBark(
        `6-O'CLOCK TAIL CHECK // ${nearestAft.name.toUpperCase()} AT ${toClock(nearestAftRelDeg)} O'CLOCK (${Math.round(nearestAftDist)}M, BRG ${brg}°)`,
        4.2,
        false
      );
    } else if (nearestAny) {
      this.transmitRadioBark(
        `6-O'CLOCK TAIL CHECK // TAIL CLEAR — NEAREST RIVAL ${nearestAny.name.toUpperCase()} AT ${toClock(nearestAnyRelDeg)} O'CLOCK (${Math.round(nearestAnyDist)}M)`,
        3.6,
        false
      );
    } else {
      this.transmitRadioBark("6-O'CLOCK TAIL CHECK // REAR HEMISPHERE CLEAR — NO BANDITS AFT", 3.2, false);
    }
  }

  /**
   * Projects mouse pointer (clientX, clientY) into camera-local ray direction (rayCamX, rayCamY, -1)
   * using live camera FOV & aspect, transforms into cockpit space, and hit-tests every 3D cockpit OBB.
   */
  private raycastCockpitHotspot(clientX: number, clientY: number): CockpitHotspotId | null {
    const rect = this.renderer.renderer.domElement.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    const cam = this.renderer.camera;
    const tanHalfFov = Math.tan((cam.fov * Math.PI) / 360);

    // Camera-local ray direction (rayCamX, rayCamY, -1) -> cockpit (playerAnchor) local space
    this.rayDirScratch
      .set(ndcX * tanHalfFov * cam.aspect, ndcY * tanHalfFov, -1)
      .normalize()
      .applyQuaternion(cam.quaternion);
    this.rayOriginScratch.copy(cam.position);

    const tier = this.sim.getPlayer()?.tier ?? this.dossier.selectedTier;
    const boxes = this.hotspotsByTier[tier];
    let bestId: CockpitHotspotId | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const hitT = this.intersectRayObb(this.rayOriginScratch, this.rayDirScratch, box);
      if (hitT !== null) {
        const score = hitT + box.priorityBias;
        if (score < bestScore) {
          bestScore = score;
          bestId = box.id;
        }
      }
    }
    return bestId;
  }

  private intersectRayObb(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    box: CockpitHotspotBox
  ): number | null {
    this.rayLocalOrigScratch.copy(origin).sub(box.center).applyQuaternion(box.invQuat);
    this.rayLocalDirScratch.copy(dir).applyQuaternion(box.invQuat);

    let tMin = 0.06;
    let tMax = 1.45;

    const ox = this.rayLocalOrigScratch.x;
    const oy = this.rayLocalOrigScratch.y;
    const oz = this.rayLocalOrigScratch.z;
    const dx = this.rayLocalDirScratch.x;
    const dy = this.rayLocalDirScratch.y;
    const dz = this.rayLocalDirScratch.z;
    const hx = box.halfExtents.x;
    const hy = box.halfExtents.y;
    const hz = box.halfExtents.z;

    // Slab X
    if (Math.abs(dx) < 1e-6) {
      if (ox < -hx || ox > hx) return null;
    } else {
      const invD = 1 / dx;
      let t1 = (-hx - ox) * invD;
      let t2 = (hx - ox) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    // Slab Y
    if (Math.abs(dy) < 1e-6) {
      if (oy < -hy || oy > hy) return null;
    } else {
      const invD = 1 / dy;
      let t1 = (-hy - oy) * invD;
      let t2 = (hy - oy) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    // Slab Z
    if (Math.abs(dz) < 1e-6) {
      if (oz < -hz || oz > hz) return null;
    } else {
      const invD = 1 / dz;
      let t1 = (-hz - oz) * invD;
      let t2 = (hz - oz) * invD;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    return tMin;
  }

  private handleCockpitHotspotClick(id: CockpitHotspotId): void {
    const player = this.sim.getPlayer();
    switch (id) {
      case 'crt':
        this.cycleCrtModeWithFeedback();
        break;
      case 'vhf':
        this.requestTacticalVectorAdvisory();
        break;
      case 'cwp_left':
      case 'cwp_right':
        this.triggerCwpBiteTest();
        break;
      case 'trim':
        this.pendingTrimReset = true;
        break;
      case 'throttle': {
        // A click on the spring-loaded valve must not move the
        // disengaged main-drive lever behind the pilot's back.
        if (jetValve(player)) break;
        const curLever = player?.controls.throttleLever ?? player?.controls.throttle ?? 0;
        const nextLever = curLever < 0.45 ? 0.65 : curLever < 0.8 ? 0.85 : 0.0;
        if (player) {
          player.controls.throttleLever = nextLever;
        }
        this.cruiseThrottleActive = nextLever > 0.05;
        this.playCockpitFoley('latch');
        const detentName =
          nextLever === 0 ? 'IDLE GLIDE (0%)' : nextLever < 0.8 ? 'CRUISE DETENT (65%)' : 'MIL POWER (85%)';
        this.transmitRadioBark(
          `THROTTLE QUADRANT // LOCKED AT ${detentName} — [SHIFT/X] ADJUSTS & HOLDS • [CTRL/RMB] BOOST`,
          3.2,
          false
        );
        break;
      }
      case 'flap': {
        if (jetControls(player)) break;
        this.flapLatchActive = !this.flapLatchActive;
        // Immediate tactile toggle detent; DiscoSynthAudio.update() fires the synchronized cabinBus
        // hydraulic/pneumatic flap actuation whoosh + lock thump on the exact WebAudio clock next tick!
        this.playCockpitFoley('latch');
        const verbLabel = CRAFT_SPECS[player?.tier ?? this.dossier.selectedTier].verbLabel;
        this.transmitRadioBark(
          this.flapLatchActive
            ? `${verbLabel} // DEPLOYED (CLICK OR [SPACE] TO RETRACT)`
            : `${verbLabel} // RETRACTED CLEAN`,
          3.0,
          false
        );
        break;
      }
      case 'mirror':
        this.performRearMirrorTailCheck();
        break;
      case 'grav': {
        const nextMode: CrtDisplayMode = 'orbit';
        if (getGlobalCrtMode() !== nextMode) {
          setGlobalCrtMode(nextMode);
        }
        this.playCockpitFoley('crt');
        const gVal = (player?.aero.localG ?? 1).toFixed(2);
        const dom = player?.aero.dominantBodyName;
        this.transmitRadioBark(
          dom
            ? `GRAVITOMETER // ${gVal}G — PULLING TOWARD ${dom.toUpperCase()} (CRT SET TO 3:ORBIT)`
            : `GRAVITOMETER // ${gVal}G PLANETARY WELL (CRT SET TO 3:ORBIT)`,
          3.4,
          false
        );
        break;
      }
      case 'compass': {
        this.playCockpitFoley('crt');
        if (player) {
          const fwd = bodyAxes(player.quat).forward;
          const hdg = formatBearing03(((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360);
          const windSpd = Math.round(
            Math.hypot(player.flowSample.velocity.x, player.flowSample.velocity.z)
          );
          this.transmitRadioBark(
            `WHISKEY COMPASS // MAG HDG ${hdg}° • AMBIENT WIND ${windSpd} M/S`,
            3.0,
            false
          );
        }
        break;
      }
      case 'ias': {
        this.playCockpitFoley('crt');
        if (player) {
          const iasKt = Math.round(
            (player.aero.indicatedAirspeedMs ?? player.aero.airspeed) * 1.94384
          );
          const tasKt = Math.round((player.aero.trueAirspeedMs ?? player.aero.airspeed) * 1.94384);
          const mach = (player.aero.machNumber ?? player.aero.airspeed / 340.3).toFixed(2);
          const pitotWarn = (player.aero.pitotIcingFactor ?? 0) > 0.25 ? ' • PITOT ICED [I]' : '';
          this.transmitRadioBark(
            `PITOT-STATIC // IAS ${iasKt} KT • TAS ${tasKt} KT • M${mach}${pitotWarn}`,
            3.2,
            false
          );
        }
        break;
      }
      case 'alt': {
        this.playCockpitFoley('crt');
        if (player) {
          const panel = instruments(this.lastSignals, player);
          if (!panel.air) {
            this.hud.showRequestedReport(mediumReport(panel), 3.2, false, player.flight);
            break;
          }
          const altM = Math.round(player.pos.y);
          const aglM = Math.round(player.aero.agl ?? player.pos.y);
          const daM = Math.round(player.aero.densityAltitudeM ?? player.pos.y);
          const esM = Math.round(player.aero.specificEnergy);
          this.transmitRadioBark(
            `ALT & ENERGY // MSL ${altM}M • AGL ${aglM}M • DA ${daM >= 0 ? '+' : ''}${daM}M • Es ${esM}M`,
            3.2,
            false
          );
        }
        break;
      }
      case 'anti_ice':
        this.pendingAntiIceToggle = true;
        break;
      case 'flight_law':
        this.pendingCycleFlightLaw = true;
        break;
    }
    this.updateHoverCallout();
  }

  // Confirm only commands the pilot could execute on this step, using the resulting switch positions.
  private confirmControls(raw: RawKeyState, player: AircraftState): void {
    if (raw.throttleCut) this.playCockpitFoley('latch');
    if (raw.trimReset) {
      this.audio.triggerAutoTrimLock();
      this.transmitRadioBark('PITCH TRIM WHEEL // AUTO-TRIMMED FOR CURRENT AIRSPEED', 2.4, false);
    }
    if (raw.toggleAntiIce) {
      this.playCockpitFoley('latch');
      this.transmitRadioBark(
        player.controls.antiIceEnabled
          ? 'BLEED-AIR ANTI-ICE & PITOT HEAT // ENGAGED (-8% THRUST BLEED • MELTING ICE & FROST)'
          : 'BLEED-AIR ANTI-ICE // OFF (100% FULL THRUST RESTORED)',
        3.4,
        false
      );
    }
    if (!raw.cycleFlightLaw) return;
    this.playCockpitFoley('crt');
    const nextMode = player.controls.flightLaw;
    const desc =
      nextMode === 'TRIM_HOLD'
        ? 'FLIGHT LAW // TRIM-HOLD (HANDS-OFF ATTITUDE & BANK HOLD + RATE DAMPING)'
        : nextMode === 'SAS'
          ? 'FLIGHT LAW // SAS (1979 HYDROMECHANICAL PIO DAMPING & WING-LEVELLER)'
          : 'FLIGHT LAW // DIRECT (RAW MANUAL AUTHORITY — ZERO AUGMENTATION)';
    this.transmitRadioBark(desc, 3.4, false);
  }

  private cycleLightingPresetWithFeedback(): void {
    const nextPreset = nextLightingPreset(this.sim.lightingPreset);
    this.sim.setLightingPreset(nextPreset);
    this.renderer.syncEncounterWorld(this.sim);
    this.playCockpitFoley('crt');
    this.transmitRadioBark(
      `TIME OF DAY // ${formatLightingPresetLabel(nextPreset)} (SOLAR ANGLE, CLIFF SHADOWS & SKY UPDATED)`,
      3.0,
      false
    );
  }

  private updateHoverCallout(): void {
    if (
      !this.hud.canShowHover() ||
      this.paused ||
      this.dialog.open ||
      this.kneeboardOpen ||
      this.pointerDragged ||
      this.landingScreen?.isVisible() ||
      this.sim.getVehicleMode() !== 'aircraft'
    ) {
      if (this.lastHoverCalloutText !== '') {
        this.lastHoverCalloutText = '';
        this.hoverCalloutEl.style.opacity = '0';
      }
      return;
    }

    const player = this.sim.getPlayer();
    let text = '';

    if (this.hoveredHotspotId) {
      switch (this.hoveredHotspotId) {
        case 'crt': {
          const cur = getGlobalCrtMode().toUpperCase();
          text = `COCKPIT // [CRT MFD: ${cur}] TAB TO CYCLE • 1 LOADS / POLAR • 2 NAV • 3 ORBIT`;
          break;
        }
        case 'vhf':
          text = hasContact(player?.flight?.chorus)
            ? 'VHF 243 · [R] OR CLICK FOR LIVE WINGMAN BEARING AND ORBITAL PREDICTION'
            : 'COCKPIT // [VHF 243.0 RADIO] CLICK OR [R]: REQUEST LIFT, LANDMARK & WEATHER VECTOR';
          break;
        case 'cwp_left':
        case 'cwp_right':
          text = 'COCKPIT // [CWP ANNUNCIATOR] CLICK: RUN 1.6s BITE TEST & ACKNOWLEDGE CAUTION';
          break;
        case 'trim': {
          const trmPct = Math.round((player?.controls.trimPitch ?? 0) * 100);
          const sign = trmPct >= 0 ? '+' : '';
          text = `COCKPIT // [PITCH TRIM ${sign}${trmPct}%] CLICK: AUTO-TRIM [B] • SCROLL WHEEL: FINE TRIM`;
          break;
        }
        case 'throttle': {
          const valve = jetValve(player);
          if (valve) {
            const thrust = Math.round(valve.z * 100);
            text = 'JET VALVE · ' + (thrust === 0 ? 'NEUTRAL' : (thrust > 0 ? 'FWD ' : 'AFT ') + Math.abs(thrust) + '%')
              + ' · SHIFT / X · RELEASE SPACE FOR DRIVE';
            break;
          }
          const leverPct = Math.round((player?.controls.throttleLever ?? player?.controls.throttle ?? 0) * 100);
          const detent = player?.aero.throttleDetent ?? 'CRUISE';
          text = `COCKPIT // [THROTTLE ${leverPct}% ${detent}] CLICK: CYCLE DETENT • [SHIFT/X] HOLD POWER • [CTRL/RMB] BOOST`;
          break;
        }
        case 'flap': {
          const lbl = CRAFT_SPECS[player?.tier ?? this.dossier.selectedTier].verbShortLabel;
          if (jetControls(player)) {
            const altThreshM = player?.flight?.chorus
              ? CHORUS_RCS_ALTITUDE_M
              : Math.round(
                  SOLO_RCS_KARMAN_FRAC * (this.sim.atmoProfile.karmanAltitudeM ?? 1200)
                );
            text = `${lbl} · STOWED ABOVE ${altThreshM.toLocaleString('en-US')} M · HOLD SPACE FOR ORBITAL JETS`;
            break;
          }
          text = this.flapLatchActive
            ? `COCKPIT // [${lbl}: DEPLOYED] CLICK OR [SPACE]: RETRACT CLEAN`
            : `COCKPIT // [${lbl}: STOWED] CLICK OR [SPACE]: DEPLOY HIGH-LIFT FLAPS`;
          break;
        }
        case 'ias': {
          const iasKt = Math.round(
            (player?.aero.indicatedAirspeedMs ?? player?.aero.airspeed ?? 0) * 1.94384
          );
          const tasKt = Math.round(
            (player?.aero.trueAirspeedMs ?? player?.aero.airspeed ?? 0) * 1.94384
          );
          const qKpa = ((player?.aero.dynamicPressure ?? 0) / 1000).toFixed(1);
          const iced = (player?.aero.pitotIcingFactor ?? 0) > 0.25 ? ' • PITOT ICED!' : '';
          text = `COCKPIT // [IAS DIAL] ${iasKt} KT (TAS ${tasKt}) • Q ${qKpa} kPa${iced}`;
          break;
        }
        case 'alt': {
          const panel = instruments(this.lastSignals, player);
          if (!panel.air) {
            text = mediumReport(panel);
            break;
          }
          const altM = Math.round(player?.pos.y ?? 0);
          const aglM = Math.round(player?.aero.agl ?? 0);
          const daM = Math.round(player?.aero.densityAltitudeM ?? altM);
          text = `COCKPIT // [ALT / ENERGY] ${altM}M MSL • ${aglM}M AGL • DA ${daM >= 0 ? '+' : ''}${daM}M`;
          break;
        }
        case 'anti_ice': {
          const on = Boolean(player?.controls.antiIceEnabled);
          const iced = (player?.aero.pitotIcingFactor ?? 0) > 0.18 || (player?.aero.icingFactor ?? 0) > 0.1;
          text = on
            ? 'COCKPIT // [BLEED ANTI-ICE: ON (-8% THR)] CLICK OR [I]: TURN OFF FOR FULL THRUST'
            : iced
              ? 'COCKPIT // [BLEED ANTI-ICE: OFF — ICING!] CLICK OR [I]: ENGAGE DE-ICE & PITOT HEAT'
              : 'COCKPIT // [BLEED ANTI-ICE & PITOT HEAT: OFF] CLICK OR [I]: ENGAGE (-8% THRUST)';
          break;
        }
        case 'flight_law': {
          const mode =
            player?.controls.flightLaw ?? (player?.controls.governorActive ? 'SAS' : 'DIRECT');
          text = `COCKPIT // [FLIGHT LAW: ${mode}] CLICK OR [H]: CYCLE SAS → TRIM-HOLD → DIRECT`;
          break;
        }
        case 'grav': {
          const gVal = (player?.aero.localG ?? 1).toFixed(2);
          const pullPct = Math.round((player?.aero.gravityWellPull ?? 0) * 100);
          text = `COCKPIT // [3D GRAVITOMETER] ${gVal}G • WELL PULL ${pullPct}% • CLICK: OPEN ORBIT PLANNER`;
          break;
        }
        case 'compass': {
          const fwd = player ? bodyAxes(player.quat).forward : { x: 0, y: 0, z: -1 };
          const hdg = formatBearing03(((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360);
          text = `COCKPIT // [WHISKEY COMPASS] MAG HDG ${hdg}° • CLICK: WIND & HEADING CHECK`;
          break;
        }
        case 'mirror':
          text = 'COCKPIT // [REAR-VIEW MIRROR] CLICK OR [`] FOR A TAIL CHECK';
          break;
      }
    } else if (this.wheelCalloutTimer > 0 && player) {
      const trmPct = Math.round((player.controls.trimPitch ?? 0) * 100);
      const aDeg = ((player.aero.alpha * 180) / Math.PI).toFixed(1);
      text = `COCKPIT // [TRIM WHEEL] ${trmPct >= 0 ? '+' : ''}${trmPct}% • LIVE α ${aDeg}° (L/D MAX +4.5°)`;
    }

    if (text !== this.lastHoverCalloutText) {
      this.lastHoverCalloutText = text;
      if (text) {
        this.hoverCalloutEl.textContent = text;
        this.hoverCalloutEl.style.opacity = '0.96';
      } else {
        this.hoverCalloutEl.style.opacity = '0';
      }
    }
  }

  /**
   * Lightweight tactile 1979 cockpit hardware foley (CRT switch click, Master Caution 880/660Hz
   * BITE dual-chime, throttle cruise latch click, trim detent click). Zero persistent node buildup.
   */
  private playCockpitFoley(kind: 'crt' | 'cwp_chime' | 'latch' | 'trim_up' | 'trim_down'): void {
    if (this.audio.isMuted() || this.paused) return;
    this.audio.playCockpitFoley(kind);
  }

  private postPhysicsFrameUpdates(_dt: number): void {
    const player = this.sim.getPlayer();
    if (!player) return;

    saveChartChanges(player, this.dossier);
    const c = player.flight?.chorus;
    if (c && reportJourney(c, this.dossier.chorus)) {
      saveDossier(this.dossier);
      this.audio.playGateAdvance();
      this.transmitRadioBark(c.journey!.message, 6);
      this.lastSurveyCount = flightOf(player).chart.discoveries.length;
    }

    // Compute live volcano caldera 360° body-frame azimuth (right + forward) using pure scalar quaternion math (zero-GC!)
    const qx = player.quat.x;
    const qy = player.quat.y;
    const qz = player.quat.z;
    const qw = player.quat.w;
    const rx = 1 - 2 * (qy * qy + qz * qz);
    const ry = 2 * (qx * qy + qw * qz);
    const rz = 2 * (qx * qz - qw * qy);
    const fx = -2 * (qx * qz + qw * qy);
    const fy = 2 * (qw * qx - qy * qz);
    const fz = -(1 - 2 * (qx * qx + qy * qy));

    let volcanoProximity = 0;
    let volcanoPan = 0;
    let volcanoForward = 0;
    if (this.activeLandmarks.length > 0) {
      for (let i = 0; i < this.activeLandmarks.length; i++) {
        const lm = this.activeLandmarks[i];
        if (lm.kind !== 'volcano_vent') continue;
        const dx = lm.pos.x - player.pos.x;
        const dy = lm.pos.y + 85 - player.pos.y; // centered on steaming caldera vent & lower plume
        const dz = lm.pos.z - player.pos.z;
        const dist = Math.hypot(dx, dy * 0.55, dz);
        const prox = clamp(1 - dist / 640, 0, 1);
        if (prox > volcanoProximity) {
          volcanoProximity = prox;
          const invDist = 1 / Math.max(25, Math.hypot(dx, dy, dz));
          volcanoPan = clamp((dx * rx + dy * ry + dz * rz) * invDist, -1, 1);
          volcanoForward = clamp((dx * fx + dy * fy + dz * fz) * invDist, -1, 1);
        }
      }
    }

    const ctx = this.acousticsCtx;
    ctx.craft = player;
    ctx.flapDeployment = player.controls.signature ?? 0;
    ctx.flapKeyHeld = !jetControls(player) && (this.pressedCodes.has('Space') || this.flapLatchActive);
    ctx.volcanoProximity = volcanoProximity;
    ctx.volcanoPan = volcanoPan;
    ctx.volcanoForward = volcanoForward;
    ctx.waterfallForward = this.lastSignals.waterfallForward;
    ctx.headLookYaw = this.renderer.getHeadLookYaw();
    ctx.totalHeadYawRad = ctx.headLookYaw;
    ctx.worldVolcanicFactor = this.sim.climate.config.volcanicIntensity ?? 0;
    ctx.worldAuroraFactor =
      this.sim.climate.config.auroraIntensity ??
      (this.sim.climate.config.id === 'polar_aurora' ? 0.94 : 0);
    ctx.thermalUpdraft = player.flowSample.thermalUpdraft ?? 0;
    ctx.ridgeLift =
      this.lastSignals.playerRidgeLift ??
      player.aero.ridgeLift ??
      player.flowSample.ridgeLift ??
      0;
    ctx.venturiBoost =
      this.lastSignals.playerVenturiBoost ??
      player.aero.venturiBoost ??
      player.flowSample.venturiBoost ??
      0;
    this.audio.setCavernFactor?.(this.computeCavernProximityFactor(player.pos));

    if (this.lastSignals.recentThrottleDetent) {
      this.playCockpitFoley('latch');
    }
    if (this.lastSignals.recentWhipCarve) {
      triggerHapticPulse('whip_carve');
    }
    if (this.lastSignals.recentGlocWakeUp) {
      this.transmitRadioBark(
        'G-LOC RECOVERY // {recover} • LEVEL [A/D] • POWER [SHIFT]',
        4.6,
        true
      );
    }

    this.audio.setPlayerThrottle(player.controls.throttle ?? 0);
    this.audio.update(this.lastSignals, ctx);

    // Debounce persistent peak saves (120 Hz peaks captured continuously in loop())
    const nowMs = performance.now();
    if (this.dossierPeaksDirty && nowMs - this.lastPeakSaveMs >= 2000) {
      this.flushDirtyDossierPeaks();
    }

    const flight = flightOf(player);
    const karmanFrac = player.aero.karmanFraction ?? 0;
    if (karmanFrac < 0.85) {
      this.karmanBreakoutArmed = true;
    } else if (flight.expedition && karmanFrac >= 1.0 && this.karmanBreakoutArmed) {
      this.karmanBreakoutArmed = false;
      this.audio.triggerKarmanBreakout();
    }

    if (flight.expedition) {
      const karmanM = Math.round(this.sim.atmoProfile.karmanAltitudeM);
      const breakoutStartM = this.sim.atmoProfile.breakoutStartM;
      const routeEvent = this.sim.passage.inbound ? 'arrival'
        : flight.transit >= 0.99 ? 'descend' : flight.destination ?? (player.pos.y >= breakoutStartM ? 'climb' : '');
      if (flight.chart.discoveries.length > this.lastSurveyCount) {
        this.lastSurveyCount = flight.chart.discoveries.length;
        this.transmitRadioBark(
          `${REGION_NAMES[flight.world]} charted · ${this.lastSurveyCount}/${FLIGHT_WORLDS.length} · Climb above ${karmanM.toLocaleString('en-US')} m for the next arc.`,
          5
        );
      } else if (this.lastRouteEvent !== routeEvent && routeEvent !== 'arrival') {
        this.transmitRadioBark(expeditionVector(this.sim), 5);
      }
      this.lastRouteEvent = routeEvent;
      return;
    }

    // Record player behavior into persistent Dossier every 0.7s
    if (this.sim.simTime - this.lastManeuverSampleTime >= 0.7) {
      this.lastManeuverSampleTime = this.sim.simTime;
      const move = classifyPlayerManeuver(player);
      recordPlayerManeuver(this.dossier, move, player);
    }

    // Act 00 5-step guided submersion radio instructor prompts + ascending gate celebration chime
    if (
      this.currentEncounter.id === 'calibration' &&
      this.lastSignals.tutorialStep >= 0 &&
      this.lastSignals.tutorialStep !== this.lastTutorialStep
    ) {
      const prevStep = this.lastTutorialStep;
      this.lastTutorialStep = this.lastSignals.tutorialStep;
      if (prevStep >= 0 && this.lastSignals.tutorialStep > prevStep) {
        this.audio.playGateAdvance();
      }
      const ring = this.sim.encounter.calibrationRings[this.lastSignals.tutorialStep];
      if (ring?.instructorPrompt) {
        this.transmitRadioBark(ring.instructorPrompt, 7.0);
      }
    }

    // Track honor events into persistent Dossier & rival radio responses
    if (this.lastSignals.recentSalute) {
      this.dossier.salutesGiven += 1;
      saveDossier(this.dossier);
      const leadRival = this.currentEncounter.rivals[0];
      this.transmitRadioBark(
        leadRival
          ? leadRival.saluteBark
          : 'WING-ROCK SALUTE RECORDED // +12 HONOR',
        4.8
      );
    }

    let honorDirty = false;
    for (const evt of this.sim.encounter.honorEvents) {
      if (evt.time > this.lastProcessedHonorEventTime) {
        this.lastProcessedHonorEventTime = evt.time;
        if (evt.kind === 'spared_stalled_rival') {
          this.dossier.stalledRivalsSpared += 1;
          honorDirty = true;
          this.transmitRadioBark('LAMINAR WING HONOR LEDGER // SPARED RECOVERING RIVAL (+8 HONOR)', 4.2);
        } else if (evt.kind === 'struck_stalled_rival') {
          this.dossier.stalledRivalsStruck += 1;
          honorDirty = true;
          this.transmitRadioBark('LAMINAR WING HONOR WARNING // STRUCK STALLED RIVAL (-HONOR)', 4.2);
        } else if (evt.kind === 'orbital_slingshot') {
          this.lastSlingshotRadioTime = this.sim.simTime;
          const boostTag = evt.delta > 8 ? ' • 100% BOOST REFILL!' : '';
          this.transmitRadioBark(
            `${evt.description.toUpperCase()} (+${Math.round(evt.delta)} HONOR${boostTag})`,
            4.8
          );
        }
      }
    }
    if (honorDirty) {
      saveDossier(this.dossier);
    }

    // Atmospheric radio callouts on Orbital Slingshot or terrain/water scrape
    if (
      (this.lastSignals.recentTerrainScrape ||
        (flight.medium === 'air' && this.lastSignals.recentWaterSplash)) &&
      this.sim.simTime - this.lastTouchdownHapticTime >= 0.45
    ) {
      this.lastTouchdownHapticTime = this.sim.simTime;
      triggerHapticPulse('touchdown');
    }
    if (
      this.lastSignals.recentSlingshot &&
      this.sim.simTime - this.lastSlingshotRadioTime >= 3.2
    ) {
      this.lastSlingshotRadioTime = this.sim.simTime;
      const bodyName = (player.aero.dominantBodyName ?? 'GRAVITY WELL').toUpperCase();
      this.transmitRadioBark(
        `ORBITAL PERIAPSIS SLINGSHOT // ${bodyName} OBERTH BOOST HARVESTED (+FLOW)`,
        4.2
      );
    } else if (
      flight.medium === 'air' && this.lastSignals.recentWaterSplash &&
      this.sim.simTime - this.lastTerrainRadioTime >= 3.0
    ) {
      this.lastTerrainRadioTime = this.sim.simTime;
      this.transmitRadioBark(
        'HYDROPLANE WATER-SKIP // SEA-SPRAY CUSHION DEFLECTED — HOLD LEVEL TRIM!',
        3.8
      );
    } else if (
      this.lastSignals.recentTerrainScrape &&
      this.sim.simTime - this.lastTerrainRadioTime >= 3.0
    ) {
      this.lastTerrainRadioTime = this.sim.simTime;
      this.transmitRadioBark(
        'TERRAIN BOUNDARY DEFLECTION // PULL UP & RIDE THE GROUND-EFFECT CUSHION!',
        3.8
      );
    }

    // Detect sharp inflection events to wake Jev immediately
    const isInflection =
      this.lastSignals.recentSalute ||
      this.lastSignals.recentHitConfirm ||
      this.lastSignals.playerSoarPulse > 0.85 ||
      this.lastSignals.playerStalled ||
      Boolean(this.lastSignals.recentSlingshot) ||
      Boolean(this.lastSignals.recentWaterSplash) ||
      Boolean(this.lastSignals.recentTerrainScrape);

    const isChorusForJev = Boolean(player.flight?.chorus);
    const vhfBlackoutForJev =
      !isChorusForJev && this.sim.getSpaceDynamicsTelemetry().vhfBlackout.blackoutActive;
    if (!vhfBlackoutForJev) {
      this.jev.tick({
        simTime: this.sim.simTime,
        player,
        enemies: this.sim.getEnemies(),
        encounter: this.sim.encounter,
        dossier: this.dossier,
        beatBarIndex: this.lastSignals.barIndex,
        isInflectionTrigger: isInflection,
        onWeatherDirective: (dir) => {
          this.sim.flowField.applyWeatherDirective(dir);
          this.transmitRadioBark(
            `JEV WEATHER DIRECTOR // ATMOSPHERE SHIFTS TO ${dir.kind.toUpperCase().replace('_', ' ')}`,
            4.2
          );
        },
        onRivalMoodShift: (rivalId, mood) => {
          if (this.dossier.rivalMoods[rivalId] !== mood) {
            this.dossier.rivalMoods[rivalId] = mood;
            saveDossier(this.dossier);
            const def = this.currentEncounter.rivals.find((r) => r.id === rivalId);
            if (def?.moodBarks[mood]) {
              this.transmitRadioBark(def.moodBarks[mood], 5.0);
            }
          }
        },
      });
    }

    // Handle Victory or Decoherence debrief cleanly
    if (!this.outcomeHandled && (this.sim.encounter.phase === 'victory' || this.sim.encounter.phase === 'decohered')) {
      this.outcomeHandled = true;
      this.handleEncounterOutcome();
    }
  }

  private handleEncounterOutcome(): void {
    this.flushDirtyDossierPeaks();
    const enc = this.currentEncounter;
    const won = this.sim.encounter.phase === 'victory';

    if (won) {
      const honorBonusCr = Math.round(Math.max(0, this.sim.encounter.honorScore - 50) * 5);
      const totalXp = enc.rewardXp;
      const totalCr = enc.rewardCredits + honorBonusCr;

      this.dossier.xp += totalXp;
      this.dossier.credits += totalCr;
      if (!this.dossier.completedEncounters.includes(enc.id)) {
        this.dossier.completedEncounters.push(enc.id);
      }
      saveDossier(this.dossier);

      const bark = enc.rivals[0]?.victoryBark ?? 'LAMINAR CALIBRATION COMPLETE // ENTER THE CIRCUIT.';
      this.debriefBanner.hidden = false;
      this.debriefBanner.innerHTML = `
        <strong>SORTIE VICTORY — ${enc.title}</strong><br/>
        ${bark}<br/>
        <span style="color:var(--gold)">+${totalXp} XP • +${totalCr} CR (includes +${honorBonusCr} CR Honor Bonus) • Wing Readability: ${this.dossier.readabilityPct}%</span>
      `;
    } else {
      // Even a decoherence teaches skill and awards partial learning XP/credits!
      const partialXp = Math.round(enc.rewardXp * 0.25);
      const partialCr = Math.round(enc.rewardCredits * 0.2);
      this.dossier.xp += partialXp;
      this.dossier.credits += partialCr;
      saveDossier(this.dossier);

      this.debriefBanner.hidden = false;
      this.debriefBanner.innerHTML = `
        <strong>DECOHERED FROM THE CURRENT — ${enc.title}</strong><br/>
        Your flow broke under turbulence, yet the Current rewards persistence.<br/>
        <span style="color:var(--cyan)">+${partialXp} XP • +${partialCr} CR earned from flight telemetry. Review the CRT Lissajous scope &amp; try again!</span>
      `;
    }

    this.activeTab = 'missions';
    this.openHangar();
  }

  private captureDialogFocusSelectors(): string[] | null {
    const active = document.activeElement;
    if (!active || !(active instanceof HTMLElement) || !this.dialog.contains(active)) {
      return null;
    }
    const escAttr = (v: string): string => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const selectors: string[] = [];
    if (active.id) {
      selectors.push(`#${escAttr(active.id)}`);
    }
    const ds = active.dataset;
    if (ds.selectCraft) {
      const id = escAttr(ds.selectCraft);
      selectors.push(`[data-select-craft="${id}"]`, `[data-buy-craft="${id}"]`, '#btn-toggle-lab-preview');
    } else if (ds.buyCraft) {
      const id = escAttr(ds.buyCraft);
      selectors.push(`[data-buy-craft="${id}"]`, `[data-select-craft="${id}"]`, '#btn-toggle-lab-preview');
    } else if (ds.buyUpgrade) {
      const id = escAttr(ds.buyUpgrade);
      selectors.push(`[data-buy-upgrade="${id}"]`, '[data-buy-upgrade]:not([disabled])', '#btn-toggle-lab-preview');
    } else if (ds.craft) {
      selectors.push(`[data-craft="${escAttr(ds.craft)}"]`);
    } else if (ds.upgrade) {
      selectors.push(`[data-upgrade="${escAttr(ds.upgrade)}"]`);
    } else if (ds.tab) {
      selectors.push(`.tab-btn[data-tab="${escAttr(ds.tab)}"]`);
    } else if (ds.action) {
      selectors.push(`[data-action="${escAttr(ds.action)}"]`);
    } else if (ds.launchEnc) {
      selectors.push(`[data-launch-enc="${escAttr(ds.launchEnc)}"]`);
    } else if (active.hasAttribute('data-expedition')) {
      selectors.push('[data-expedition]');
    }
    selectors.push(
      `#panel-${this.activeTab} button:not([disabled])`,
      '.tab-btn[aria-selected="true"]'
    );
    return selectors;
  }

  private captureLandingFocusSelectors(): string[] | null {
    const active = document.activeElement;
    if (!active || !(active instanceof HTMLElement) || this.dialog.contains(active)) {
      return null;
    }
    if (!active.closest('#landing-screen, .ls-shell')) {
      return null;
    }
    const escAttr = (v: string): string => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const selectors: string[] = [];
    if (active.id) {
      selectors.push(`#${escAttr(active.id)}`);
    }
    const ds = active.dataset;
    if (ds.worldId) {
      selectors.push(`.ls-world-card[data-world-id="${escAttr(ds.worldId)}"]`);
    } else if (ds.craftId) {
      selectors.push(`.ls-craft-btn[data-craft-id="${escAttr(ds.craftId)}"]`);
    } else if (ds.mode) {
      selectors.push(`.ls-mode-btn[data-mode="${escAttr(ds.mode)}"]`);
    } else if (active.getAttribute('aria-label')) {
      selectors.push(
        `button[aria-label="${escAttr(active.getAttribute('aria-label')!)}"]`
      );
    }
    return selectors.length > 0 ? selectors : null;
  }

  private restoreDialogFocus(
    selectors: string[] | null,
    root: ParentNode = this.dialog
  ): boolean {
    if (!selectors || (root === this.dialog && !this.dialog.open)) return false;
    for (let i = 0; i < selectors.length; i++) {
      let target: HTMLElement | null = null;
      try {
        target = root.querySelector<HTMLElement>(selectors[i]);
      } catch {
        continue;
      }
      if (!target || !target.isConnected || target.closest('[hidden]')) continue;
      if ((target as HTMLButtonElement).disabled || target.hasAttribute('disabled')) {
        continue;
      }
      target.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  private renderDialogUI(): void {
    const savedFocus = this.captureDialogFocusSelectors();

    // Wallet header
    document.getElementById('ui-xp')!.textContent = `${this.dossier.xp} XP`;
    document.getElementById('ui-credits')!.textContent = `${this.dossier.credits} CR`;
    const readabilityEl = document.getElementById('ui-readability')!;
    readabilityEl.textContent = `READ: ${this.dossier.readabilityPct}%`;
    readabilityEl.setAttribute(
      'aria-label',
      `READ: ${this.dossier.readabilityPct}% — JEV Cortex Readability (lower = harder for rivals to predict)`
    );

    const player = this.sim.getPlayer()!;
    const active = CRAFT_CATALOG.find(c => c.id === player.tier)!;
    const next = CRAFT_CATALOG.find(c => c.id === this.nextTier)!;
    const worldSummary = getEncounterWorldSummary(this.currentEncounter);
    const queued = UPGRADE_CATALOG.filter(u => player.upgrades[u.id] !== this.dossier.upgrades[u.id]);
    const changes = [
      active.id !== next.id ? next.title + (this.trialTier ? ' (Lab)' : '') : '',
      queued.length ? `${queued.length} upgrade${queued.length === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    const detail = changes.length ? 'Next launch · ' + changes.join(' + ')
      : this.sim.survey ? 'Expedition' : this.currentEncounter.title;
    this.footerStatus.textContent = `${active.title} · ${worldSummary.planetName} · ${detail}`;
    if (this.kneeboardCraftTagEl) {
      this.kneeboardCraftTagEl.textContent = `CRAFT: ${active.codeName.toUpperCase()} ${active.title.toUpperCase()}`;
    }
    const preLaunch = !this.inActiveSession;
    this.restartBtn.textContent = preLaunch
      ? 'BACK TO LANDING'
      : player.flight?.chorus
        ? player.flight.chorus.mode === 'practice' ? 'RETRY DRILL' : 'RETRY RESCUE'
        : this.sim.survey
          ? 'RESTART EXPEDITION'
          : 'RESTART SORTIE';
    this.launchResumeBtn.textContent = preLaunch
      ? this.sim.survey
        ? 'LAUNCH EXPEDITION'
        : 'LAUNCH INTO THE CURRENT'
      : this.sim.survey
        ? 'RESUME EXPEDITION'
        : this.sim.tickCount > 0 && !this.outcomeHandled
          ? 'RESUME FLIGHT'
          : 'LAUNCH INTO THE CURRENT';

    // Update active tab styling & ARIA state
    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('.tab-btn')) {
      const active = btn.dataset.tab === this.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    for (const p of this.dialog.querySelectorAll('.tab-panel')) {
      p.classList.toggle('active', p.id === `panel-${this.activeTab}`);
    }

    this.renderMissionsTab();
    this.renderHangarTab();
    this.renderJevTab();
    this.renderControlsTab();
    this.restoreDialogFocus(savedFocus);
  }

  private renderMissionsTab(): void {
    const panel = document.getElementById('panel-missions')!;
    const player = this.sim.getPlayer()!;
    const f = flightOf(player);
    panel.innerHTML = `
      ${routeBoard(f, {
        atmosphereLayer: player.aero.atmosphereLayer,
        deltaVMs: player.aero.breakoutDeltaVMs,
        entryCorridor: player.aero.entryCorridor,
        inActiveSession: this.inActiveSession,
      })}
      ${chorusBoard(this.dossier.chart, this.dossier.chorus, f.chorus)}
      <div class="card-grid">
        ${ENCOUNTERS.map((enc) => {
          const isSelected = !f.expedition && enc.id === this.currentEncounter.id;
          const isDone = this.dossier.completedEncounters.includes(enc.id);
          const world = getEncounterWorldSummary(enc);
          return `
            <article class="card ${isSelected ? 'selected' : ''}">
              <div class="card-kicker">${enc.actLabel}${isDone ? ' • CLEARED ✓' : ''}</div>
              <h3>${enc.title}</h3>
              <div class="planet-showcase-strip">
                <span class="planet-chip world">WORLD: ${world.planetName}</span>
                <span class="planet-chip grav">GRAVITY: ${world.surfaceG}</span>
                <span class="planet-chip">BIOME: ${world.biomeLabel}</span>
                <span class="planet-chip climate">CLIMATE: ${world.climateLabel}</span>
                <span class="planet-chip orbit">ORBIT: ${world.orbitLabel}</span>
              </div>
              <p>${enc.briefing}</p>
              <div class="card-meta">${enc.bpm} BPM • Reward: ${enc.rewardXp} XP / ${enc.rewardCredits} CR</div>
              <div class="card-actions">
                <button type="button" class="btn-small gold" data-launch-enc="${enc.id}">
                  ${isSelected ? 'LAUNCH / RESTART' : 'SELECT & FLY'}
                </button>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;

    bindReplay(panel, this.dossier.chorus, f.chorus, () => saveDossier(this.dossier));
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-rescue]')) {
      button.addEventListener('click', () => {
        const direction = button.dataset.rescue;
        if (direction !== 'rescue' && direction !== 'reverse') return;
        const next = launchRescue(this.dossier.chart, this.dossier.chorus, direction);
        if (!next) return;
        if (next.journey) next.journey.coastalApproach = button.dataset.approach === 'coast';
        this.loadEncounter(region(next.start), false, true, next);
        this.closeHangarAndFly();
      });
    }
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-surf]')) {
      button.addEventListener('click', () => {
        const flight = new ChorusFlight('practice', 'twin_mirrors');
        if (button.dataset.surf === 'channel') flight.openWater = true;
        else flight.surf = button.dataset.surf === 'trough' ? 'trough' : 'crest';
        this.loadEncounter(region('twin_mirrors'), false, true, flight);
        this.closeHangarAndFly();
      });
    }
    panel.querySelector('[data-lyra]')?.addEventListener('click', () => {
      const sortie = new ChorusFlight('practice', 'roche_slingshot');
      sortie.lyraChallenge = true;
      this.loadEncounter(region(sortie.start), false, true, sortie);
      this.closeHangarAndFly();
    });
    for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-practice]')) {
      button.addEventListener('click', () => {
        const world = FLIGHT_WORLDS.find(w => w === button.dataset.practice);
        if (!world) return;
        this.loadEncounter(region(world), false, true, new ChorusFlight('practice', world));
        this.closeHangarAndFly();
      });
    }
    for (const exercise of ['crosswind', 'ridge', 'column'] as const) {
      const launch = panel.querySelector<HTMLButtonElement>('[data-' + exercise + ']');
      if (!launch) continue;
      if (exercise === 'crosswind' && this.nextTier === 'velvet_saucer') {
        launch.disabled = true;
        launch.title = 'Select Sol-Drifter or Stardust for this rolling line.';
        continue;
      }
      launch.addEventListener('click', () => {
        const world = exercise === 'column' ? 'grand_harmonic' : 'calibration';
        const c = new ChorusFlight('practice', world);
        c.glide.exercise = exercise;
        if (exercise === 'crosswind') {
          c.glide.preferFine = this.nextTier === 'stardust' &&
            !!panel.querySelector<HTMLInputElement>('[data-short-throw]')?.checked;
          const jet = panel.querySelector<HTMLSelectElement>('[data-jet]')?.value;
          if (jet === 'west' || jet === 'light') c.glide.jet = jet;
        }
        this.loadEncounter(region(world), false, true, c);
        this.closeHangarAndFly();
      });
    }
    panel.querySelector('[data-expedition]')?.addEventListener('click', () => {
      const playerNow = this.sim.getPlayer();
      const pendingLoadoutChange =
        !this.inActiveSession &&
        Boolean(
          !playerNow ||
            playerNow.tier !== this.nextTier ||
            UPGRADE_CATALOG.some((u) => playerNow.upgrades[u.id] !== this.dossier.upgrades[u.id])
        );
      if (!f.expedition || f.chorus) this.loadEncounter(region(FLIGHT_WORLDS[0]), false, true);
      else if (pendingLoadoutChange) this.loadEncounter(this.currentEncounter, false, true);
      this.closeHangarAndFly();
    });

    for (const btn of panel.querySelectorAll<HTMLButtonElement>('[data-launch-enc]')) {
      btn.addEventListener('click', () => {
        const enc = ENCOUNTERS.find((e) => e.id === btn.dataset.launchEnc);
        if (!enc) return;
        this.loadEncounter(enc, false);
        this.closeHangarAndFly();
      });
    }
  }

  private renderHangarTab(): void {
    const panel = document.getElementById('panel-hangar')!;
    panel.innerHTML = `
      ${hangarProgress(this.dossier.chart, this.invertPitch)}
      <div class="section-heading">AIRCRAFT PROGRESSION — T1 SOL-DRIFTER · T2 VELVET SAUCER · T3 STARDUST · T4 CHRONOS-X (RIDE → REDIRECT → AUTHOR → RIDE THE SHOCK)</div>
      <div class="card-grid">
        ${CRAFT_CATALOG.map((craft) => {
          const owned = this.dossier.unlockedTiers.includes(craft.id) || this.labPreviewAllCraft;
          const active = this.nextTier === craft.id;
          const canBuy =
            !owned &&
            this.dossier.credits >= craft.costCredits &&
            this.dossier.xp >= craft.requiredXp;
          return `
            <article class="card ${active ? 'selected' : ''}">
              <div class="card-kicker" style="color:${craft.accentColor}">TIER ${craft.tierNumber} // ${craft.codeName}</div>
              <h3>${craft.title}</h3>
              <p><strong>Aero:</strong> ${craft.aeroSummary}</p>
              <p><strong>Cockpit:</strong> ${craft.cockpitSummary}</p>
              <div class="card-meta">${craft.signatureVerbName}</div>
              <div class="card-actions">
                ${
                  owned
                    ? `<button type="button" class="btn-small" data-select-craft="${craft.id}" ${
                        active ? 'disabled' : ''
                      }>${active ? (this.sim.getPlayer()?.tier === craft.id ? 'EQUIPPED' : 'NEXT LAUNCH') : 'EQUIP CRAFT'}</button>`
                    : `<button type="button" class="btn-small gold" data-buy-craft="${craft.id}" ${
                        canBuy ? '' : 'disabled'
                      }>UNLOCK (${craft.costCredits} CR • ${craft.requiredXp} XP)</button>`
                }
              </div>
            </article>
          `;
        }).join('')}
      </div>

      <div class="section-heading">AVIONICS &amp; GOVERNOR UPGRADES</div>
      <div class="card-grid">
        ${UPGRADE_CATALOG.map((upg) => {
          const owned = this.dossier.upgrades[upg.id];
          const installed = this.sim.getPlayer()?.upgrades[upg.id];
          const canBuy = !owned && this.dossier.credits >= upg.costCredits;
          return `
            <article class="card ${owned ? 'selected' : ''}">
              <div class="card-kicker">${upg.tierHint}</div>
              <h3>${upg.name}</h3>
              <p>${upg.description}</p>
              <div class="card-actions">
                <button type="button" class="btn-small gold" data-buy-upgrade="${upg.id}" ${
                  canBuy ? '' : 'disabled'
                }>${installed ? 'INSTALLED ✓' : owned ? 'NEXT LAUNCH' : `INSTALL (${upg.costCredits} CR)`}</button>
              </div>
            </article>
          `;
        }).join('')}
      </div>

      <div class="toggle-row">
        <button type="button" class="btn-secondary" id="btn-toggle-lab-preview">
          ${
            this.labPreviewAllCraft
              ? 'TEST-PILOT LAB UNLOCK: ON (All 4 Cockpits Selectable)'
              : 'ENABLE TEST-PILOT LAB PREVIEW (Try Tier 2 Saucer, Tier 3 Stardust & Tier 4 Chronos-X)'
          }
        </button>
      </div>
    `;

    for (const btn of panel.querySelectorAll<HTMLButtonElement>('[data-select-craft]')) {
      btn.addEventListener('click', () => {
        const tier = CRAFT_CATALOG.find(c => c.id === btn.dataset.selectCraft)?.id;
        if (!tier) return;
        if (this.dossier.unlockedTiers.includes(tier)) {
          this.trialTier = undefined;
          this.dossier.selectedTier = tier;
          saveDossier(this.dossier);
        } else if (this.labPreviewAllCraft) {
          this.trialTier = tier;
        } else return;
        this.refreshHangarLoadout();
      });
    }

    for (const btn of panel.querySelectorAll<HTMLButtonElement>('[data-buy-craft]')) {
      btn.addEventListener('click', () => {
        const craft = CRAFT_CATALOG.find((c) => c.id === btn.dataset.buyCraft);
        if (!craft) return;
        if (this.dossier.credits < craft.costCredits || this.dossier.xp < craft.requiredXp) return;
        this.dossier.credits -= craft.costCredits;
        if (!this.dossier.unlockedTiers.includes(craft.id)) {
          this.dossier.unlockedTiers.push(craft.id);
        }
        this.trialTier = undefined;
        this.dossier.selectedTier = craft.id;
        saveDossier(this.dossier);
        this.refreshHangarLoadout();
      });
    }

    for (const btn of panel.querySelectorAll<HTMLButtonElement>('[data-buy-upgrade]')) {
      btn.addEventListener('click', () => {
        const upg = UPGRADE_CATALOG.find((u) => u.id === btn.dataset.buyUpgrade);
        if (!upg || this.dossier.upgrades[upg.id] || this.dossier.credits < upg.costCredits) return;
        this.dossier.credits -= upg.costCredits;
        this.dossier.upgrades[upg.id] = true;
        saveDossier(this.dossier);
        this.refreshHangarLoadout();
      });
    }

    panel.querySelector('#btn-toggle-lab-preview')?.addEventListener('click', () => {
      this.labPreviewAllCraft = !this.labPreviewAllCraft;
      if (!this.labPreviewAllCraft && this.trialTier) {
        this.trialTier = undefined;
        this.refreshHangarLoadout();
      } else this.renderDialogUI();
    });
  }

  private escapeHtml(raw: unknown): string {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private renderJevTab(): void {
    const panel = document.getElementById('panel-jev')!;
    const t = this.jev.telemetry;
    const pol = t.latestPolicy;
    const totalBreaks = Math.max(1, this.dossier.breakLeftCount + this.dossier.breakRightCount);
    const leftBias = Math.round((this.dossier.breakLeftCount / totalBreaks) * 100);
    const esc = (v: unknown) => this.escapeHtml(v);
    const safeManeuvers = this.dossier.lastManeuvers.map((m) => esc(m)).join(', ') || 'none';

    panel.innerHTML = `
      <div class="stat-grid">
        <div class="stat-box">
          <div class="lbl">JEV CORTEX MODE</div>
          <div class="val">${t.configured ? 'LIVE SYSTEM ONE' : 'STUDENT FALLBACK'}</div>
        </div>
        <div class="stat-box">
          <div class="lbl">WING READABILITY (BRIER)</div>
          <div class="val">${this.dossier.readabilityPct}%</div>
        </div>
        <div class="stat-box">
          <div class="lbl">LIVE CALLS / GATE SAVED</div>
          <div class="val">${t.liveCalls} / ${t.studentGateSaved}</div>
        </div>
        <div class="stat-box">
          <div class="lbl">EST. SESSION API COST (\$0.042/M IN • \$0 OUT)</div>
          <div class="val">\$${t.estimatedCostUsd.toFixed(6)}</div>
        </div>
        <div class="stat-box">
          <div class="lbl">P95 LATENCY</div>
          <div class="val">${t.p95LatencyMs} ms</div>
        </div>
        <div class="stat-box">
          <div class="lbl">INPUT TOKENS USED</div>
          <div class="val">${t.totalInputTokens.toLocaleString()}</div>
        </div>
      </div>

      <div class="section-heading">LATEST JEV CONTINGENCY FAN-OUT POLICY</div>
      <div class="code-callout">
        ${
          pol
            ? `Source: <strong>${esc(pol.source)}</strong> • Predicted Next Player Move: <strong>${esc(pol.playerNextMove)}</strong> (P_reverse: ${(
                pol.pPlayerReverses * 100
              ).toFixed(0)}%)<br/>
               Contingencies: Break-L → <strong>${esc(pol.counterIfBreakL)}</strong> | Break-R → <strong>${esc(pol.counterIfBreakR)}</strong> | Vertical → <strong>${esc(pol.counterIfVertical)}</strong><br/>
               Rhythm Timing: <strong>${esc(pol.fireTiming)}</strong> • Threat: <strong>${esc(pol.threat)}/5</strong> • Honor Judge: <strong>${esc(pol.honorRating)}</strong> • Weather Director: <strong>${esc(t.lastWeatherDirective)}</strong>`
            : 'Launch a duel against Velvet Shear, Studio 54-B/C, or Grand Harmonic to inspect live contingency policies.'
        }
      </div>

      <div class="section-heading">PERSISTENT PLAYER DOSSIER (READ ACROSS SESSIONS)</div>
      <div class="code-callout">
        Recent Maneuvers: [${safeManeuvers}] • Break-Left Bias: ${leftBias}% • Dynamic Soars: ${
          this.dossier.soarCount
        } • Stalls: ${this.dossier.stallCount}<br/>
        Peak Telemetry: Max Mach <strong>M${(Number.isFinite(this.dossier.maxMachReached) ? this.dossier.maxMachReached! : 0).toFixed(2)}</strong> • Peak Load <strong>${(Number.isFinite(this.dossier.maxGLoaded) ? this.dossier.maxGLoaded! : 1).toFixed(1)} G</strong> • Best Flow Chain <strong>×${Math.max(0, Math.round(Number.isFinite(this.dossier.bestFlowChain) ? this.dossier.bestFlowChain! : 0))}</strong><br/>
        Honor Ledger: Wing-Rock Salutes: ${this.dossier.salutesGiven} • Spared Stalled Rivals: ${
          this.dossier.stalledRivalsSpared
        } • Cheap Shots: ${this.dossier.stalledRivalsStruck}
      </div>

      <div class="section-heading">HOW TO CONNECT YOUR TYPESAFE JEV API KEY SAFELY</div>
      <div class="code-callout">
        1. Copy <strong>.env.example</strong> to <strong>.env</strong> in the workspace root.<br/>
        2. Set <strong>TYPESAFE_API_KEY=your_key_here</strong> (kept strictly server-side in Vite proxy <code>/api/jev-brain</code>; never exposed to browser JS).<br/>
        3. Restart <code>npm run dev</code>. Every live call logs to <code>.jev-logs/distillation.jsonl</code> for student-model distillation &amp; respects a hard 250K-token session cap.
      </div>
    `;
  }

  private renderControlsTab(): void {
    const panel = document.getElementById('panel-controls')!;
    panel.innerHTML = `
      <table class="controls-table">
        <thead>
          <tr><th>Keys (Unified Across All Tiers)</th><th>Action / Fluid Mechanics Meaning</th></tr>
        </thead>
        <tbody>
          <tr><td><kbd>W</kbd> / <kbd>S</kbd> (or Up/Down)</td><td>Pitch ${
            this.invertPitch ? '(W = Nose Up, S = Nose Down)' : '(W = Nose Down, S = Nose Up)'
          }</td></tr>
          <tr><td><kbd>A</kbd> / <kbd>D</kbd> (or Left/Right)</td><td>Roll Left / Right • Rapid <strong>A-D-A</strong> = Physical Wing-Rock Honor Salute!</td></tr>
          <tr><td><kbd>T</kbd> / <kbd>G</kbd> / <kbd>B</kbd></td><td><strong>Physical Pitch-Trim Wheel</strong> — <kbd>T</kbd> trim nose-up, <kbd>G</kbd> trim nose-down, <kbd>B</kbd> auto-trim for current airspeed!</td></tr>
          <tr><td><kbd>Q</kbd> / <kbd>E</kbd></td><td>T1: Rudder Yaw • <strong>T2 Velvet Saucer: Holonomic Coandă Slide</strong> • T3: MHD Slip • <strong>T4 CHRONOS-X: Waverider Trim</strong></td></tr>
          <tr><td><kbd>O</kbd> / <kbd>4</kbd> / <kbd>5</kbd> / <kbd>6</kbd></td><td><strong>Vehicle Mount &amp; Amphibious Free-Ride</strong> — <kbd>O</kbd> Mount/Dismount Aircraft • <kbd>4</kbd> Hoverboard • <kbd>5</kbd> Windsurf Hydro-Sail • <kbd>6</kbd> Cycle Speeder Camera (during Formation Flight School, <kbd>4</kbd>–<kbd>9</kbd>/<kbd>O</kbd> drive metered yoke detents; hold <kbd>Alt</kbd>+<kbd>4</kbd>/<kbd>5</kbd>/<kbd>6</kbd>/<kbd>O</kbd> anytime)</td></tr>
          <tr><td><kbd>U</kbd> (Hold)</td><td><strong>AGSM Anti-G Straining Maneuver Brace</strong> — raises +G blackout threshold (+1.4 g) &amp; slows perfusion drain; consumes &amp; recovers pilot stamina</td></tr>
          <tr><td><kbd>&#96;</kbd> / <strong>Click Rear Mirror</strong></td><td><strong>6-O'Clock Tail Check</strong> — live aft scope during Wingman Rescue flights (IN closing, OUT opening, ΔV relative speed) or nearest bandit bearing</td></tr>
          <tr><td><kbd>[</kbd> / <kbd>]</kbd></td><td><strong>Orbital Target World Lock</strong> (Expedition mode) — cycle destination lock across all 8 worlds (including <strong>Vulcan-79</strong> &amp; <strong>Borealis-9</strong>) above each planet's Karman interface</td></tr>
          <tr><td><strong>Apex Flow Chain (×1..×5)</strong></td><td>Chain <strong>Whip-Carve Snap</strong>, <strong>Snap-Strafe</strong>, <strong>Hydro-Skim Slingshot</strong>, <strong>Apex Thread</strong> &amp; <strong>Orbital Apex</strong> for boost charge &amp; control crispness</td></tr>
          <tr><td><kbd>Space</kbd> / <strong>Orbital jets</strong></td><td>With Velvet above 1,100 m, hold Space to select the jets. Slide left or right with Q/E, rise with ${pitchKeys(this.invertPitch).up} or sink with ${pitchKeys(this.invertPitch).down}. Watch the left glove. Shift opens the forward valve in green. X fires the braking jets in amber. Release Space to restore the main drive.</td></tr>
          <tr><td><kbd>Z</kbd> / <kbd>M</kbd> (Hold)</td><td><strong>Peripheral Wing-Glance</strong> — <kbd>Z</kbd> glance +42° Left, <kbd>M</kbd> glance -42° Right out curved side canopy glass (100% keyboard-only, spring-return on release)</td></tr>
          <tr><td><kbd>Mouse Drag</kbd> / <kbd>C</kbd></td><td><strong>Bubble-Canopy Free-Look</strong> — drag canvas to orbit pilot head (±75° yaw, -34°..+45° pitch to inspect chest O2/G-suit gauge, kneeboard, clouds, rings &amp; exterior wings); release springs back or tap <kbd>C</kbd> to lock / re-center</td></tr>
          <tr><td><kbd>Shift</kbd> / <kbd>X</kbd> (or <kbd>+</kbd>/<kbd>-</kbd>)</td><td><strong>Persistent Smooth Throttle Quadrant</strong> — <kbd>Shift</kbd> advances &amp; holds exact power output; <kbd>X</kbd> retards &amp; holds; double-tap <kbd>X</kbd> or <kbd>0</kbd>/<kbd>Backspace</kbd> = instant <code>0% IDLE GLIDE</code> • <strong>Click 3D Throttle</strong> cycles detents</td></tr>
          <tr><td><kbd>N</kbd> / <kbd>Ctrl</kbd> / <kbd>RMB</kbd> / <kbd>2×Shift</kbd></td><td><strong>Boost</strong> — Bank and pull, release both, then ignite as the load falls to earn a whip-carve. Early thrust still accelerates the craft.</td></tr>
          <tr><td><kbd>Y</kbd> / <strong>Flight Chart</strong></td><td>Set up the next approach or practice a completed line in its world. Earn <strong>9, 12 and 15 g</strong> of short-burst support. Unload to refill the cradle. Above 7.5 g at the seat, sustained load can cause blackout.</td></tr>
          <tr><td><strong>Recovery</strong></td><td>Ease the pull and level with <kbd>A</kbd> or <kbd>D</kbd>. Follow the stall cue for nose down <kbd>${pitchKeys(this.invertPitch).down}</kbd> or nose up <kbd>${pitchKeys(this.invertPitch).up}</kbd>.</td></tr>
          <tr><td><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> / <kbd>Tab</kbd> / <strong>Click 3D CRT</strong></td><td><strong>3-Mode Tactical CRT MFD</strong> — Direct select or cycle <code>1:AERO</code> (gold hull, cyan seat, pale best pass • press 1 again for CL-α &amp; terrain) → <code>2:NAV RADAR</code> (360° Lift &amp; Landmarks) → <code>3:ORBIT</code> (Oberth Slingshot)</td></tr>
          <tr><td><kbd>R</kbd> / <strong>Click VHF Radio</strong></td><td>In formation, request a live bearing to Velvet from any CRT page. In orbit, R projects up to 12 seconds at fixed attitude and current power or centered Space jets, ending at reentry or contact. PASS marks closest approach. RANGE gives separation now or at the end of the forecast. BEND gives the net left or right change in velocity from drive and gravity. Return to the live tail scope with <kbd>&#96;</kbd>. Request a survey bearing or passage instructions in a solo expedition. Ask for local lift and landmarks in a sortie.</td></tr>
          <tr><td><strong>Click / Scroll 3D Cockpit</strong></td><td>Click <strong>CWP Pods</strong> (1.6s BITE test), <strong>Trim Wheel</strong> (Auto-Trim / Scroll Wheel to fine-trim), <strong>Flap Lever</strong> (Latch), <strong>Rear Mirror</strong> (<kbd>&#96;</kbd> for tail check), <strong>Gravitometer</strong> &amp; dials!</td></tr>
          <tr><td><kbd>4</kbd>–<kbd>9</kbd> / <kbd>O</kbd> / <strong>Formation Flight School</strong></td><td>During Formation Flight School, hold the number in brackets (and <kbd>O</kbd> for fine detent) and tap a direction for one measured stroke. Press the opposite direction to cancel. Use direct roll through the countdown. Read horizontal wind (H), vertical lift (V) and drag (D) in J/kg. Elsewhere (or with <kbd>Alt</kbd> held), <kbd>4</kbd>/<kbd>5</kbd>/<kbd>6</kbd>/<kbd>O</kbd> control Speeders &amp; Boarding.</td></tr>
          <tr><td><kbd>Space</kbd> / <strong>Water entry</strong></td><td>Hold nose down over deep water to dive, then ease off. Use Space for Sol flaps, Velvet jets, Stardust vortex ring, or <strong>CHRONOS-X shock compression / hydrofoil trim</strong>. On Stardust, use <kbd>N</kbd> to cut drag. Add <kbd>Space</kbd> in the rising vent to catch the water jet with the rim, then release both at the ring load call. The guided dive starts in sheltered water. Offshore starts beyond the reef.</td></tr>
          <tr><td><kbd>F</kbd> or <kbd>J</kbd> (Hold)</td><td><strong>Resonance Lock</strong> — hold rival in cone while laminar to decohere their Harmony</td></tr>
          <tr><td><kbd>K</kbd> or <kbd>Enter</kbd> (Tap)</td><td><strong>Harmonic Toroid Disc</strong> — fluid-advected Magnus spinning disc (tap on 120 BPM beat for Gold Overdrive!)</td></tr>
          <tr><td><kbd>H</kbd> / <strong>Overhead LAW Switch</strong></td><td>Cycle 3-Mode <strong>Flight Control Law</strong> (<code>SAS</code> PIO damping → <code>TRIM-HOLD</code> hands-off attitude/bank hold → <code>DIRECT</code> raw manual authority)</td></tr>
          <tr><td><kbd>I</kbd> / <strong>Overhead DE-ICE Switch</strong></td><td>Toggle <strong>Bleed-Air Anti-Ice &amp; Pitot Heat</strong> (diverts 8% engine thrust to actively melt alpine wing ice, demist canopy frost &amp; thaw frozen pitot-static airspeed)</td></tr>
          <tr><td><kbd>L</kbd> / <strong>Hangar Lighting</strong></td><td>Cycle <strong>Time-of-Day Lighting Preset</strong> (<code>GOLDEN HOUR</code> → <code>HIGH NOON</code> → <code>ALPENGLOW</code> — dynamically shifts sun angle, cliff/arch shadows &amp; cockpit sun-beams)</td></tr>
          <tr><td><kbd>V</kbd></td><td>Toggle <strong>Pure Flow Mode</strong> (Collimated helmet visor HMD optics off — fly by physical cockpit instruments, headset acoustics &amp; streamlines!)</td></tr>
          <tr><td><kbd>7</kbd> / <kbd>F3</kbd> / <kbd>F2</kbd></td><td><strong>Journeyman &amp; Field Atlas</strong> — <kbd>7</kbd> On-Foot Mode (or <kbd>Alt+7</kbd> in Flight School) • <kbd>F3</kbd>/<kbd>\</kbd> Direct 1P/3P Flip • <kbd>F2</kbd> Field Atlas (<kbd>M</kbd> outside aircraft) • <kbd>Esc</kbd> exits Pointer Lock first without opening Hangar</td></tr>
          <tr><td><kbd>Space</kbd> / <kbd>C</kbd> / <kbd>Q</kbd> / <kbd>1</kbd>–<kbd>3</kbd> / <kbd>G</kbd> / <kbd>X</kbd></td><td><strong>On-Foot Parkour &amp; Tools</strong> — <kbd>Space</kbd> Vault/Climb/Jump • <kbd>C</kbd>/<kbd>Ctrl</kbd> Crouch/Slide/Roll • <kbd>Q</kbd> 180° Quick-Turn • <kbd>E</kbd> Interact • <kbd>F</kbd> Grapple • <kbd>R</kbd> Scanner • <kbd>B</kbd> Recall Craft • <kbd>1</kbd> Scanner / <kbd>2</kbd> Rangefinder / <kbd>3</kbd> Grapple / <kbd>G</kbd> Repair / <kbd>[</kbd><kbd>]</kbd> Cycle / <kbd>X</kbd> Stow</td></tr>
          <tr><td><kbd>F1</kbd> / <kbd>?</kbd></td><td>Fold / Unfold <strong>1979 Laminated Pilot Kneeboard</strong> checklist card (stowed cleanly away during flight)</td></tr>
        </tbody>
      </table>

      <div class="toggle-row">
        <button type="button" class="btn-secondary" id="btn-lighting-preset">
          LIGHTING: ${formatLightingPresetLabel(this.sim.lightingPreset)}
        </button>
        <button type="button" class="btn-secondary" id="btn-invert-pitch">
          PITCH MODE: ${this.invertPitch ? 'ARCADE (W = UP)' : 'FLIGHT YOKE (S = PULL UP)'}
        </button>
        <button type="button" class="btn-secondary" id="btn-comfort-roll">
          PARKOUR ROLL: ${this.comfortRoll ? 'COMFORT (HORIZON LOCK)' : 'VETERAN (360° ROLL)'}
        </button>
        <button type="button" class="btn-secondary" id="btn-toggle-music">
          DISCO SCORE: ${this.audio.isMusicEnabled() ? 'ON (120 BPM + ACOUSTICS)' : 'PURE ACOUSTICS'}
        </button>
        <button type="button" class="btn-secondary" id="btn-mute-audio">
          MASTER AUDIO: ${this.audio.isMuted() ? 'MUTED' : 'ACTIVE'}
        </button>
        <button type="button" class="btn-secondary" id="btn-fullscreen">
          ENTER FULLSCREEN (KEYBOARD LOCK)
        </button>
        <button type="button" class="btn-secondary" id="btn-reset-dossier">
          RESET CAMPAIGN DOSSIER
        </button>
      </div>
    `;

    panel.querySelector('#btn-lighting-preset')?.addEventListener('click', () => {
      this.cycleLightingPresetWithFeedback();
      this.renderDialogUI();
    });

    panel.querySelector('#btn-invert-pitch')?.addEventListener('click', () => {
      this.invertPitch = !this.invertPitch;
      this.renderDialogUI();
    });

    panel.querySelector('#btn-comfort-roll')?.addEventListener('click', () => {
      this.toggleComfortRollWithFeedback();
      this.renderDialogUI();
    });

    panel.querySelector('#btn-toggle-music')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.setMusicEnabled(!this.audio.isMusicEnabled());
      this.renderDialogUI();
    });

    panel.querySelector('#btn-mute-audio')?.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.setMuted(!this.audio.isMuted());
      this.renderDialogUI();
    });

    panel.querySelector('#btn-fullscreen')?.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.().then(() => this.tryLockKeyboardInFullscreen());
      } else {
        void document.exitFullscreen?.();
      }
    });

    panel.querySelector('#btn-reset-dossier')?.addEventListener('click', () => {
      this.trialTier = undefined;
      this.labPreviewAllCraft = false;
      this.dossier = createDefaultDossier();
      saveDossier(this.dossier);
      if (!this.inActiveSession) {
        this.selectedLandingWorldId = FLIGHT_WORLDS[0];
      }
      this.loadEncounter(
        this.inActiveSession ? ENCOUNTERS[0] : region(FLIGHT_WORLDS[0]),
        true,
        !this.inActiveSession
      );
      if (!this.inActiveSession) {
        this.syncLandingScreenState();
      }
      this.renderDialogUI();
    });
  }
}

new LaminarApp();
