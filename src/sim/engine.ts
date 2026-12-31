import { onFootprint } from './surface/columnProfile';
import { withSideRoute } from './surface/sideRoutes';
import { LYRA, ORBIT_CLEARANCE } from './highOrbit';
import { orbitalContact } from './orbitalContact';
import { atmosphericContact } from './rimContact';
import { velvetImpact } from './velvetPilot';
import { CHORUS } from './chorus';
import {
  HULL_CLEARANCE, publishDepth, ROCK_RESTITUTION, sampleImmersion, seabedContact, seabedProfile, seabedWarning, waterContact, waveContact, skim,
} from './depths';
import { blendWaterWrench, createAeroModel, type AeroModel } from './aero';
import {
  cloneAeroelasticWingState,
  computePrandtlGlauertFactor,
  computeSpeedOfSound,
  createAeroelasticWingState,
} from './aeroelastic';
import {
  cloneAeroThermoState,
  createAeroThermoState,
  stepAeroThermodynamics,
  type AeroThermoInput,
} from './thermodynamics';
import {
  cloneAvionicsState,
  createAvionicsState,
  stepAvionics,
  type AvionicsStepInput,
} from './avionics';
import {
  createPilotPhysiologyState,
  resetPilotPhysiologyState,
  stepPilotPhysiology,
  type PilotPhysiologyInput,
} from './pilotPhysiology';
import {
  createPropulsionState,
  resetCarve,
  resolveThrottleDetentIndex,
  resolveThrottleDetentLabel,
  shapeControlAxis,
  stepPropulsionAndBoost,
  type PropulsionInput,
} from './propulsion';
import { CRAFT_SPECS } from './craftSpecs';
import { ClimateField, getClimatePreset } from './climate';
import { stepCombatAndHonor, type CombatStepOutcome } from './combat';
import { createEmptyRawKeys, createInitialControlState, updateControlLaw } from './controlLaw';
import { forceWork, kinetic } from './flightEnergy';
import { createFlight, flightOf, isFlightWorld, type FlightState, type FlightWorld } from './flightMastery';
import { stepInertialSupport } from './inertialSupport';
import {
  classifyAtmosphereLayer,
  computeBreakoutDeltaVRemaining,
  computeMaxQAndReentry,
  computeWorldAtmosphereProfile,
  containRegion,
  evaluateEntryCorridor,
  Passage,
  SPACE_ALTITUDE,
  spaceBlendForWorld,
  thinAtmosphere,
  thinClimate,
  vectorInSpace,
  type MaxQReentryResult,
  type WorldAtmosphereProfile,
} from './passage';
import { manualJets } from './rendezvous';
import {
  createSkillSequenceState,
  MIN_TRANSFER_CHAIN_WINDOW_SEC,
  preserveChainForTransfer,
  recordExternalSequence,
  resetSkillSequenceState,
  stepSkillSequences,
  tickSkillSequenceTimers,
  type SkillSequenceId,
  type SkillSequenceInput,
  type SkillSequenceState,
} from './skillSequences';
import {
  createEmptyLocomotionVisorTelemetry,
  createEmptyOnFootControl,
  createEmptyOnFootState,
  createEmptySurfaceSample,
  type HoverboardState,
  type JourneymanToolKind,
  type LocomotionVisorTelemetry,
  type OnFootControlInput,
  type OnFootState,
  type ParkourVerbKind,
  type Pilot3DPoseKind,
  type SpeederControlInput,
  type SpeederKind,
  type SurfaceMaterialKind,
  type SurfaceMaterialSample,
  type VehicleMode,
  type WindsurfState,
} from './vehicleMode';
import {
  createEmptyOnFootStepEvents,
  createOnFootLocomotionAux,
  pushOffSkim,
  resetOnFootLocomotionAux,
  stepOnFootLocomotion,
  stepOnFootStridePhase,
  updateOnFootContactTargets,
  type OnFootLocomotionAux,
  type OnFootStepEvents,
} from './onFootLocomotion';
import {
  CAPSULE_RADIUS,
  createParkourOutput,
  createParkourState,
  stepParkour,
  type ParkourInput,
  type ParkourState,
  type ParkourStepOutput,
  type ParkourVerb,
} from './parkourEngine';
import { getParkourCourseByWorld, type ParkourCourse } from './parkourRunnerbot';
import { getSecretApproachPieces } from './surface/parkourCoursesB';
import { basaltColumns } from './surface/basalt';
import { BoardContacts } from './surface/boardContacts';
import { snowSurfaceAt, type ParkourMaterialTag, type ResolvedParkourPiece, type WorldOBB } from './surface/parkourTypes';
import { swimCeilingAt, thinIceLipAt } from './surface/swimClearance';
import {
  buildWorldInteractables,
  createNearestInteractableResult,
  findNearestInteractable,
  getInteractablePromptText,
  stepInteractableAction,
  onThinIce,
  stepThinIcePatches,
  thinIceSurfaceY,
  type IceFractureState,
  type InteractableCategory,
  type InteractableKind,
  type NearestInteractableResult,
  type WorldInteractable,
  type WorldInteractableRegistry,
} from './worldInteractions';
import {
  createJourneymanToolOutput,
  createJourneymanToolState,
  resetJourneymanToolState,
  stepJourneymanTools,
  type JourneymanToolInput,
  type JourneymanToolOutput,
  type JourneymanToolState,
} from './journeymanTools';
import {
  checkSecretDiscoveryClaim,
  createEmptyClaimResult,
  createEmptyScannerOutput,
  evaluateHarmonicScanner,
  getSecretsForWorld,
  type HarmonicScannerOutput,
  type SecretClaimContext,
  type SecretClaimMode,
  type SecretClaimResult,
} from './discoveryAtlas';
import {
  computeHighAltMachAssist,
  computeMaxQEnvelope,
  computeReentryForces,
  createCloudPunchThroughState,
  createHighAltMachAssistResult,
  createMachBoomDetectorState,
  createMaxQEnvelopeResult,
  createReentryForcesResult,
  createVhfPlasmaBlackoutState,
  resetCloudPunchThroughState,
  resetMachBoomDetectorState,
  resetVhfPlasmaBlackoutState,
  stepCloudPunchThrough,
  stepMachBoomDetector,
  stepVhfPlasmaBlackout,
  type CloudPunchThroughState,
  type HighAltMachAssistResult,
  type MachBoomDetectorState,
  type MaxQEnvelopeResult,
  type ReentryForcesResult,
  type VhfPlasmaBlackoutState,
} from './spaceDynamics';
import {
  createHoverboardState,
  stepHoverboardDynamics,
  type HoverboardStepContext,
} from '../speeders/hoverboardDynamics';
import {
  createWindsurfState,
  redirectWindsurf,
  stepWindsurfDynamics,
  type WindsurfStepContext,
} from '../speeders/windsurfDynamics';
import { getWorldLandingDocks, type LandingDockDef } from './surface/shoreDocksData';
import {
  createSpeederPropRuntime,
  getSpeederPropsForBiome,
  type SpeederPropHit,
  type SpeederPropRuntime,
} from './surface/speederPropsData';
import { sampleFootingHeight, sampleSurfaceMaterial, speederFloorY } from './surface/surfacePhysicsData';
import { createEmptyWaterSample, type WaterSurfaceSample } from './surface/waterWavesData';
import { WorldSurvey } from './worldSurvey';
import { FlowField } from './flowField';
import { GravityField } from './gravity';
import { hullSupport } from './hullSupport';
import {
  bodyAxes,
  clamp,
  lerp,
  qClone,
  qFromAxisAngle,
  qIntegrateBodyOmega,
  qMul,
  qRotateVec,
  quatIdentity,
  SeededRNG,
  smoothstep,
  vAdd,
  vAddScaled,
  vClone,
  vCross,
  vDot,
  vLen,
  vNorm,
  vScale,
  vSub,
  vec3,
  type Quat,
  type Vec3,
} from './math';
import { spawnHarmonicDisc, stepHarmonicDiscs } from './projectiles';
import {
  applyLightingPresetToClimate,
  createSolarOcclusionSample,
  sampleSolarOcclusion,
  type LightingTimePreset,
  type SolarOcclusionSample,
} from './shadowProbe';
import { getClimateIdForBiome, groundProximity } from './terrain';
import { RegionTerrain } from './regionTerrain';
import type {
  AircraftState,
  CalibrationRing,
  ClimateConfig,
  CraftTierId,
  CraftUpgrades,
  EncounterRuntimeState,
  HarmonicDiscProjectile,
  PlanetarySystemDef,
  RawKeyState,
  ScenicLandmarkDef,
  ShearLayerDef,
  SimSignals,
  TerrainConfig,
  ThermalColumnDef,
  TutorialFocus,
} from './types';

export const FIXED_DT = 1 / 120;
export const GRAVITY = 9.80665;
const UNIT_Y: Vec3 = { x: 0, y: 1, z: 0 };

function segmentPointDistSq(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  px: number,
  py: number,
  pz: number
): number {
  const sx = bx - ax;
  const sy = by - ay;
  const sz = bz - az;
  const lenSq = sx * sx + sy * sy + sz * sz;
  if (lenSq < 1e-6) {
    const dx = px - bx;
    const dy = py - by;
    const dz = pz - bz;
    return dx * dx + dy * dy + dz * dz;
  }
  const t = clamp(((px - ax) * sx + (py - ay) * sy + (pz - az) * sz) / lenSq, 0, 1);
  const cx = px - (ax + sx * t);
  const cy = py - (ay + sy * t);
  const cz = pz - (az + sz * t);
  return cx * cx + cy * cy + cz * cz;
}

export interface CraftSpawnConfig {
  id: string;
  name: string;
  isPlayer: boolean;
  tier: CraftTierId;
  upgrades: CraftUpgrades;
  pos: Vec3;
  vel: Vec3;
  quat?: Quat;
  harmony?: number;
  /** When true, solves real aerodynamic level-flight equilibrium (alpha, trimPitch, throttle) on spawn. */
  autoTrim?: boolean;
}

export interface InputLogEntry {
  tick: number;
  craftId: string;
  keys: RawKeyState;
}

export interface DeployOnFootOptions {
  pos?: Vec3;
  yaw?: number;
  vel?: Vec3;
  initialInput?: Partial<OnFootControlInput>;
  /** Velocity retention ratio on kinetic hot-swap, clamped to [0.85, 1.0]. Defaults to 0.92. */
  momentumRetention?: number;
  /** When true, keep the already-parked aircraft position unchanged when deploying from aircraft to on_foot. */
  preserveParkedCraftPos?: boolean;
}

export interface SpaceDynamicsTelemetry {
  machNumber: number;
  machBoomActive: boolean;
  sonicBoomCrossedThisTick: boolean;
  boomStrength: number;
  boomCount: number;
  highAltAssist: Readonly<HighAltMachAssistResult>;
  maxQ: Readonly<MaxQEnvelopeResult>;
  reentryForces: Readonly<ReentryForcesResult>;
  vhfBlackout: Readonly<VhfPlasmaBlackoutState>;
  cloudPunch: Readonly<CloudPunchThroughState>;
  gatedByChorus: boolean;
}

export interface InteractableEvent {
  id: string;
  kind: InteractableKind;
  category: InteractableCategory;
  label: string;
  actionVerb: string;
  pos: Vec3;
  tick: number;
  simTime: number;
  visorWipe?: boolean;
  tidalBell?: boolean;
  thinIceRuptured?: boolean;
  thinIceFractureState?: IceFractureState;
}

export interface DiscoveryEvent {
  secretId: string;
  name: string;
  worldId: FlightWorld;
  claimMode: SecretClaimMode;
  pos: Vec3;
  tick: number;
  simTime: number;
}

export type OnFootControlInputExt = OnFootControlInput & {
  toolCycleDelta?: number;
  toolCancel?: boolean;
  toolSelect?: JourneymanToolKind | null;
};

export type LocomotionVisorTelemetryExt = LocomotionVisorTelemetry & {
  worldAuroraFactor?: number;
  requiredToolMissing?: boolean;
  requiredToolHint?: string;
  holdProgress?: number;
};

type SoloJetFlight = FlightState & {
  orbitJets?: boolean;
  jetFlow?: Vec3;
};

const HOT_SWAP_MOMENTUM_RETENTION = 0.92;
const PARKOUR_SECRET_VERB_WINDOW_SEC = 6.0;
/** Matches src/cockpit/jetValve.ts without inverting sim -> cockpit dependency direction. */
const SOLO_RCS_KARMAN_FRAC = 0.92;

interface ParkedCraftHullExtent {
  readonly halfSpan: number;
  readonly foreLength: number;
  readonly aftLength: number;
  readonly exclR: number;
}

const PARKED_CRAFT_HULL_EXTENTS: Readonly<Record<CraftTierId, ParkedCraftHullExtent>> = Object.freeze({
  chronos_dart: Object.freeze({ halfSpan: 5.20, foreLength: 6.33, aftLength: 5.38, exclR: 4.2 }),
  stardust: Object.freeze({ halfSpan: 4.90, foreLength: 5.40, aftLength: 5.40, exclR: 4.2 }),
  velvet_saucer: Object.freeze({ halfSpan: 4.70, foreLength: 4.85, aftLength: 4.85, exclR: 3.9 }),
  sol_drifter: Object.freeze({ halfSpan: 5.55, foreLength: 5.20, aftLength: 5.20, exclR: 3.9 }),
});

export interface ReentryTestStateOpts {
  karmanFraction?: number;
  heatFactor?: number;
  machNumber?: number;
  vhfBlackout?: boolean;
  speedDir?: { x: number; y: number; z: number };
}

export interface SpeederHotSwapOptions {
  vel: Vec3;
  fromMode: VehicleMode;
  preserveFlow: boolean;
}

function mapParkourMaterialToSurfaceKind(tag: ParkourMaterialTag | undefined): SurfaceMaterialKind {
  switch (tag) {
    case 'ice':
      return 'ice';
    case 'snow':
      return 'snow';
    case 'stone':
      return 'rock';
    case 'concrete':
    case 'metal':
    case 'wood':
    case 'organic':
    default:
      return 'dock';
  }
}

function isPointInsideParkourObbXZ(x: number, z: number, obb: WorldOBB, margin: number): boolean {
  const relX = x - obb.cx;
  const relZ = z - obb.cz;
  const lx = relX * obb.rx + relZ * obb.rz;
  const lz = relX * obb.fx + relZ * obb.fz;
  return onFootprint(obb, lx, lz, margin);
}
const EMPTY_PARKOUR_PIECES: readonly ResolvedParkourPiece[] = Object.freeze([]);
const EMPTY_INTERACTABLE_EVENTS: InteractableEvent[] = [];
const EMPTY_DISCOVERY_EVENTS: DiscoveryEvent[] = [];

const PARKOUR_VERB_LABELS: Readonly<Record<ParkourVerbKind, string>> = Object.freeze({
  none: '',
  sprint_ramp: 'FLOW SPRINT',
  slide: 'SLIDE',
  speed_vault: 'SPEED VAULT',
  kong_vault: 'KONG VAULT',
  horiz_wall_run_l: 'WALL RUN L',
  horiz_wall_run_r: 'WALL RUN R',
  vert_wall_climb: 'WALL CLIMB',
  wall_kick: 'WALL-KICK',
  ledge_mantle: 'MANTLE',
  cat_leap: 'CAT LEAP',
  coil_jump: 'COIL JUMP',
  springboard: 'SPRINGBOARD',
  skill_roll: 'SKILL ROLL',
  stumble: 'STUMBLE',
  vine_swing: 'VINE SWING',
  hydro_skip: 'HYDRO-SKIP',
  thermal_vault: 'THERMAL VAULT',
});

function mapParkourVerbToKind(verb: ParkourVerb, wallSideSign: number): ParkourVerbKind {
  switch (verb) {
    case 'horiz_wall_run':
      return wallSideSign < 0 ? 'horiz_wall_run_l' : 'horiz_wall_run_r';
    case 'wall_kick_180':
      return 'wall_kick';
    case 'timed_skill_roll':
    case 'snow_cushion':
      return 'skill_roll';
    default:
      return verb;
  }
}

const EMPTY_COMBAT_OUTCOME: CombatStepOutcome = {
  playerResonanceLocking: false,
  playerHitConfirmed: false,
  newHonorEvents: [],
};

export class FluidSimEngine {
  public readonly flowField = new FlowField();
  public readonly terrain = new RegionTerrain();
  public readonly gravity = new GravityField();
  public readonly climate = new ClimateField();
  public readonly landmarks: ScenicLandmarkDef[] = [];
  public aircraft: AircraftState[] = [];
  public projectiles: HarmonicDiscProjectile[] = [];
  public encounter: EncounterRuntimeState;
  public passage = new Passage();
  public survey?: WorldSurvey;
  public simTime = 0;
  public tickCount = 0;
  public bpm = 120;
  public lightingPreset: LightingTimePreset = 'golden_hour';
  public inputLog: InputLogEntry[] = [];
  public readonly rng: SeededRNG;

  private activeWorldId: FlightWorld = 'calibration';
  private baseClimateConfig: ClimateConfig | null = null;
  private readonly _solarScratch: SolarOcclusionSample = createSolarOcclusionSample();
  private readonly _maxQScratch: MaxQReentryResult = {
    maxQFactor: 0,
    reentryHeatFactor: 0,
    karmanFraction: 0,
  };
  public atmoProfile: WorldAtmosphereProfile = computeWorldAtmosphereProfile(this.gravity.system);

  private vehicleMode: VehicleMode = 'aircraft';
  private hoverboard: HoverboardState = createHoverboardState();
  private windsurf: WindsurfState = createWindsurfState();
  private landingDocks: LandingDockDef[] = [];
  private propRuntime: SpeederPropRuntime = createSpeederPropRuntime([]);
  private readonly _surfaceSample: SurfaceMaterialSample = createEmptySurfaceSample();
  private readonly _waterSample: WaterSurfaceSample = createEmptyWaterSample();
  private readonly boardContacts = new BoardContacts();
  private readonly _speederPrevPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _parkedCraftPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _parkedCraftFootprintScratch = {
    active: false,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    halfSpan: 0,
    foreLength: 0,
    aftLength: 0,
    exclR: 0,
  };
  private readonly _speederDeployPosScratch: Vec3 = vec3(0, 0, 0);
  private _parkedCraftYaw = 0;
  private _parkedOnWater = false;
  private _craftParked = false;
  private _speederClock = 0;
  private _lastSpeederSimTick = -1;
  private _propHitCount = 0;
  private _lastPropHitActive = false;
  private _lastSpeederTrickLabel = '';
  private readonly _lastPropHit: SpeederPropHit = {
    id: '',
    kind: 'slalom_buoy',
    boostGrant: 0,
    label: '',
    accentHex: '',
  };
  private readonly _speederStepResult: { propHits: number; lastPropKind: string | null } = {
    propHits: 0,
    lastPropKind: null,
  };
  private readonly _hoverboardCtx: HoverboardStepContext;
  private readonly _windsurfCtx: WindsurfStepContext;

  // On-foot locomotion, parkour, tools, world interactions, secret discovery & space dynamics
  private onFootState: OnFootState = createEmptyOnFootState();
  private onFootAux: OnFootLocomotionAux & {
    activeVine?: { pieceId: string; theta: number; dirX: number; dirZ: number } | null;
  } = createOnFootLocomotionAux();
  private parkourState: ParkourState = createParkourState();
  private parkourCourse: ParkourCourse | null = null;
  private secretApproachPieces: readonly ResolvedParkourPiece[] = EMPTY_PARKOUR_PIECES;
  private parkourPhysicsPieces: readonly ResolvedParkourPiece[] = EMPTY_PARKOUR_PIECES;
  private worldInteractables: WorldInteractableRegistry = {
    worldId: 'calibration',
    items: [],
    grappleAnchors: [],
    thinIcePatches: [],
  };
  private journeymanTools: JourneymanToolState = createJourneymanToolState();
  private scannerOut: HarmonicScannerOutput = createEmptyScannerOutput();
  private machBoomState: MachBoomDetectorState = createMachBoomDetectorState();
  private vhfBlackoutState: VhfPlasmaBlackoutState = createVhfPlasmaBlackoutState();
  private cloudPunchState: CloudPunchThroughState = createCloudPunchThroughState();
  private discoveredSecrets: Set<string> = new Set<string>();
  private readonly _scannerFilterSet: Set<string> = new Set<string>();
  private _supportDeckTopY = 0;
  private _reentryTestActive = false;
  private _reentryTestHasKarman = false;
  private _reentryTestKarman = 0;
  private _reentryTestHasHeat = false;
  private _reentryTestHeat = 0;
  private _reentryTestHasMach = false;
  private _reentryTestMach = 0;
  private _reentryTestHasVhf = false;
  private _reentryTestVhf = false;
  private comfortRoll = true;
  private firstPersonOnFoot = false;
  private prevExteriorMode: Exclude<VehicleMode, 'boarding'> = 'aircraft';
  private _prevUsedParkour = false;
  private _lastInteractableEvent: InteractableEvent | null = null;
  private _interactableEvents: InteractableEvent[] = [];
  private _lastDiscoveryEvent: DiscoveryEvent | null = null;
  private _discoveryEvents: DiscoveryEvent[] = [];
  private _wrongModeHint: string | null = null;
  private _recentParkourVerbTimer = 0;
  private readonly _soloJetFlowScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private _prevThinIcePatchId = '';
  private _prevThinIceFractureState: IceFractureState = 'intact';
  private readonly _iceLip = { x: 0, z: 0, nx: 0, nz: 0, gap: 0 };
  private _iceMantle: WorldInteractable | null = null;
  private _iceReachSec = 0;
  private _iceLipReady = false;
  private readonly _onFootInput: OnFootControlInputExt = {
    ...createEmptyOnFootControl(),
    toolCycleDelta: 0,
    toolCancel: false,
    toolSelect: null,
  };
  private readonly _onFootEvents: OnFootStepEvents = createEmptyOnFootStepEvents();
  private readonly _parkourInput: ParkourInput = {
    moveForward: 0,
    moveRight: 0,
    yawRad: 0,
    upHeld: false,
    upPressed: false,
    downHeld: false,
    downPressed: false,
    quickTurnPressed: false,
    sprintHeld: false,
  };
  private readonly _parkourOut: ParkourStepOutput = createParkourOutput();
  private readonly _activeVineScratch: {
    pieceId: string;
    theta: number;
    dirX: number;
    dirZ: number;
    gripLength: number;
  } = { pieceId: '', theta: 0, dirX: 0, dirZ: 0, gripLength: 0 };
  private readonly _wallRunPlaneScratch = {
    active: false,
    normalX: 0,
    normalZ: 0,
    dirX: 0,
    dirZ: 0,
    faceX: 0,
    faceZ: 0,
  };
  private readonly _toolInput: JourneymanToolInput = {
    requestedTool: null,
    cycleNext: false,
    cyclePrev: false,
    primaryHeld: false,
    primaryPressed: false,
    cancelPressed: false,
    playerPos: { x: 0, y: 0, z: 0 },
    playerVel: { x: 0, y: 0, z: 0 },
    eyePos: { x: 0, y: 0, z: 0 },
    aimDir: { x: 0, y: 0, z: -1 },
    surfaceGravity: GRAVITY,
    stamina: 1,
    craftPos: null,
    craftIntegrity: 1,
    rangefinderHitDistM: undefined,
    isOnFoot: false,
  };
  private readonly _toolOut: JourneymanToolOutput = createJourneymanToolOutput();
  private readonly _nearestInteractableOut: NearestInteractableResult = createNearestInteractableResult();
  private readonly _secretClaimCtx: SecretClaimContext = {
    worldId: 'calibration',
    pos: { x: 0, y: 0, z: 0 },
    activeMode: 'on_foot',
    aglM: 0,
    waterDepthM: 0,
    discoveredSet: this.discoveredSecrets,
    includeOuterFrontier: true,
  };
  private readonly _lastClaimResult: SecretClaimResult = createEmptyClaimResult();
  private readonly _eyePosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _aimDirScratch: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly _highAltMachOut: HighAltMachAssistResult = createHighAltMachAssistResult();
  private _activeWaveDragScale = 1.0;
  private readonly _maxQEnvOut: MaxQEnvelopeResult = createMaxQEnvelopeResult();
  private readonly _reentryForcesOut: ReentryForcesResult = createReentryForcesResult();
  private readonly _spaceTelemetry: SpaceDynamicsTelemetry = {
    machNumber: 0,
    machBoomActive: false,
    sonicBoomCrossedThisTick: false,
    boomStrength: 0,
    boomCount: 0,
    highAltAssist: this._highAltMachOut,
    maxQ: this._maxQEnvOut,
    reentryForces: this._reentryForcesOut,
    vhfBlackout: this.vhfBlackoutState,
    cloudPunch: this.cloudPunchState,
    gatedByChorus: false,
  };
  private readonly _visorTelemetry: LocomotionVisorTelemetry = createEmptyLocomotionVisorTelemetry();
  private _lastThinIcePatch: WorldInteractable | null = null;
  private _prevParkourUpHeld = false;
  private _prevParkourDownHeld = false;
  private _prevParkourQuickTurnHeld = false;
  private _prevToolPrimaryHeld = false;
  private _prevToolScannerHeld = false;
  private _prevToolGrappleHeld = false;
  private _prevToolCancelHeld = false;
  private readonly _terrainHeightQuery = (x: number, z: number): number =>
    this.terrain.heightAt(x, z);
  private readonly _waterHeightQuery = (x: number, z: number): number =>
    this.terrain.waterHeightAt(x, z);

  private aeroModels = new Map<string, AeroModel>();
  private skillSequences = new Map<string, SkillSequenceState>();
  private honorCooldowns = new Map<string, number>();
  private recentDiscFire = false;
  private recentDiscOverdrive = false;
  private recentHitConfirm = false;
  private recentSalute = false;
  private recentDiscHitRing = false;
  private recentTerrainScrape = false;
  private recentWaterSplash = false;
  private readonly touchingWater = new WeakSet<AircraftState>();
  private readonly scrapingBed = new WeakSet<AircraftState>();
  private readonly airTrim = new WeakMap<AircraftState, number>();
  private recentSlingshot = false;
  private recentWhipCarve = false;
  private recentThrottleDetent = false;
  private recentGlocEnter = false;
  private recentGlocWakeUp = false;
  private lastSlingshotBodyId: string | null = null;
  private slingshotChain = 0;
  private slingshotChainTimer = 0;
  private hitBurstPos: Vec3 | null = null;
  private wasPlayerStalled = false;
  private readonly _physiologyInput: PilotPhysiologyInput = {
    dt: 0,
    gLoad: 1,
    bankRad: 0,
    aglM: 200,
    decohered: false,
    agsmBrace: false,
    reentryHeatFactor: 0,
    ambientTempC: 15,
    altitudeM: 0,
    karmanAltitudeM: 1200,
  };
  private readonly _skillSeqInput: SkillSequenceInput = {
    dt: 0,
    simTime: 0,
    airspeed: 0,
    agl: 200,
    overWater: false,
    bankRad: 0,
    yawCmd: 0,
    rollCmd: 0,
    pitchCmd: 0,
    gLoad: 1,
    isStalled: false,
    decohered: false,
    glocActive: false,
    whipTriggeredThisTick: false,
    whipUnloadAgeSec: -1,
    whipPrimed: false,
    inShear: false,
    nearArchOrGap: false,
    threadId: '',
    inPeriapsisSlingshot: false,
    tidalSaddleFactor: 0,
    inWaterfallMist: false,
    inThermalPlume: false,
    karmanFraction: 0,
    reentryHeatFactor: 0,
    verticalSpeed: 0,
    signature: 0,
    separationX: 1,
    highDrag: false,
  };
  private readonly _propulsionInput: PropulsionInput = {
    dt: 0,
    tier: 'sol_drifter',
    boostRequested: false,
    throttleLever: 0,
    signature: 0,
    airspeed: 0,
    gLoad: 1,
    bankAbsRad: 0,
    isStalled: false,
    decohered: false,
    laminarFlowScore: 0,
    soarBoostPulse: 0,
    groundEffectFactor: 0,
    ridgeLift: 0,
    inPeriapsisZone: false,
    slingshotPulse: 0,
  };
  private readonly _thermoInput: AeroThermoInput = {
    tier: 'sol_drifter',
    tempC: 15,
    humidity: 0.5,
    rho: 1.225,
    airspeed: 0,
    dynamicPressure: 0,
    cl: 0,
    prandtlGlauertFactor: 1,
    separationX: 1,
    liftTotalN: 0,
    wingspanM: 10,
    throttle: 0,
    aglM: 200,
    overWater: false,
    climateId: 'alpine_mountains',
    biome: 'aurelia_mesa',
    biomeWeights: undefined,
    dt: 0,
  };
  private readonly _avionicsInput: AvionicsStepInput = {
    airspeedMs: 0,
    dynamicPressurePa: 0,
    machNumber: 0,
    rhoKgM3: 1.225,
    altitudeM: 0,
    tempC: 15,
    frostOnGlass: 0,
    icingFactor: 0,
    buffet: 0,
    rotorTurbulence: 0,
    antiIceEnabled: false,
    dt: 0,
    simTime: 0,
  };
  private readonly _contestantsScratch: AircraftState[] = [];
  private readonly _discHitBridgeScratch: Array<{ ownerId: string; target: AircraftState; wasTargetStalled: boolean }> = [];
  private readonly _scratchForceWorld: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchNonGravForce: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchVRel: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchTorqueBody: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchVelBefore: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchAccWorld: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchIw: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchGyroTerm: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchAlphaAng: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchDv: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchFwd: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly _scratchRingPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchLeftTip: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _scratchRightTip: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _combatResultScratch: CombatStepOutcome = {
    playerHitConfirmed: false,
    playerResonanceLocking: false,
    newHonorEvents: [],
  };
  private readonly _beatInfoScratch = { beatPhase: 0, barIndex: 0, isDownbeatWindow: false };

  constructor(seed = 1979) {
    this.rng = new SeededRNG(seed);
    this.hoverboard.active = false;
    this.windsurf.active = false;
    this.snapSpeederPrevPose();
    this._hoverboardCtx = {
      biome: this.terrain.config.biome,
      terrain: this.terrain,
      climate: this.climate.config,
      docks: this.landingDocks,
      gravityY: this.gravity.system.surfaceGravity,
      surfOut: this._surfaceSample,
    };
    this._windsurfCtx = {
      biome: this.terrain.config.biome,
      terrain: this.terrain,
      climate: this.climate.config,
      docks: this.landingDocks,
      gravityY: this.gravity.system.surfaceGravity,
      surfOut: this._surfaceSample,
      waterOut: this._waterSample,
    };
    this.encounter = {
      encounterId: 'calibration',
      title: 'TRIAL 00 // LAMINAR CALIBRATION',
      subtitle: 'Read the shear floor. Feel dynamic stall.',
      phase: 'active',
      elapsed: 0,
      honorScore: 50,
      honorEvents: [],
      calibrationRings: [],
      stallRecoveryCompleted: false,
      soarCrossingsCompleted: 0,
      saluteAcknowledged: false,
      hudDisabledPureFlow: false,
      skylabActive: false,
      skylabProgress: 0,
      xpEarned: 0,
      creditsEarned: 0,
      planetName: this.gravity.system.planetName,
      planetSubtitle: this.gravity.system.planetSubtitle,
      surfaceGravity: this.gravity.system.surfaceGravity,
      terrainBiome: this.terrain.config.biome,
      slingshotsCompleted: 0,
      canyonVenturiTime: 0,
      ridgeLiftTime: 0,
    };
  }

  /** End the current line without refunding charge or clearing per-body cooldowns. */
  public resetSlingshotChain(): void {
    this.lastSlingshotBodyId = null;
    this.slingshotChain = 0;
    this.slingshotChainTimer = 0;
  }

  /** Snapshot a craft's kinetic flow chain state for interplanetary transfer continuity. */
  public getSkillSequenceState(craftId: string): SkillSequenceState | undefined {
    const state = this.skillSequences.get(craftId);
    return state ? { ...state } : undefined;
  }

  /** Restore a carried kinetic flow chain state after initWorld(), clearing boundary-local edges. */
  public restoreSkillSequenceState(craftId: string, prev: SkillSequenceState): void {
    const next = createSkillSequenceState();
    Object.assign(next, prev);
    next.triggeredThisTick = false;
    next.boostGrant = 0;
    next.speedPreserveImpulse = 0;
    next.lastThreadId = '';
    next.lastThreadIsArch = false;
    next.lastWhipTime = -999;
    next.lastShearTime = -999;
    next._lastSnapTime = -999;
    next._lastGravityBoostTime = -999;
    next._prevInShear = false;
    next._snapUsed = true;
    next._whipUnloadStartTime = -1;
    next._prevWhipPrimed = false;
    this.skillSequences.set(craftId, next);
  }

  public initWorld(params: {
    encounterId: string;
    title: string;
    subtitle: string;
    bpm: number;
    shearLayers: ShearLayerDef[];
    thermals: ThermalColumnDef[];
    skylabActive?: boolean;
    hudDisabledPureFlow?: boolean;
    calibrationRings?: CalibrationRing[];
    terrainConfig?: Partial<TerrainConfig>;
    climateConfig?: Partial<ClimateConfig>;
    planetarySystem?: PlanetarySystemDef;
    spawns: CraftSpawnConfig[];
    expedition?: boolean;
    arrivalTick?: number;
    /** Start at a later phase of local weather without entering from orbit. */
    practiceTick?: number;
  }): void {
    this.passage = new Passage(params.arrivalTick !== undefined);
    this.tickCount = params.arrivalTick ?? params.practiceTick ?? 0;
    this.simTime = this.tickCount * FIXED_DT;
    this.bpm = params.bpm;
    this.projectiles = [];
    this.inputLog = [];
    this.honorCooldowns.clear();
    this.aeroModels.clear();
    this.skillSequences.clear();
    this.wasPlayerStalled = false;
    this.recentTerrainScrape = false;
    this.recentWaterSplash = false;
    this.recentSlingshot = false;
    this.recentWhipCarve = false;
    this.recentThrottleDetent = false;
    this.recentGlocEnter = false;
    this.recentGlocWakeUp = false;
    this.resetSlingshotChain();

    this.terrain.extended = Boolean(params.expedition);
    this.terrain.reset(params.terrainConfig);
    this.landmarks.length = 0;
    this.landmarks.push(...this.terrain.placeLandmarksForBiome());
    const resolvedClimateId =
      params.climateConfig?.id ??
      this.terrain.config.climateId ??
      getClimateIdForBiome(this.terrain.config.biome);
    const presetClimate = getClimatePreset(resolvedClimateId);
    const autoWaterfalls = this.terrain.placeWaterfallsForBiome();
    const hasCustomWaterfalls =
      Boolean(params.climateConfig?.waterfalls) &&
      params.climateConfig!.waterfalls!.length > 0 &&
      !params.climateConfig!.waterfalls!.every((wf) =>
        presetClimate.waterfalls.some((pw) => pw.id === wf.id)
      );
    const mergedClimate: ClimateConfig = {
      ...presetClimate,
      ...params.climateConfig,
      id: resolvedClimateId,
      waterfalls: hasCustomWaterfalls
        ? params.climateConfig!.waterfalls!
        : autoWaterfalls.length > 0
          ? autoWaterfalls
          : params.climateConfig?.waterfalls ?? presetClimate.waterfalls,
    };
    this.baseClimateConfig = mergedClimate;
    this.climate.reset(applyLightingPresetToClimate(mergedClimate, this.lightingPreset));
    const system = params.planetarySystem;
    const highOrbit = params.expedition && params.encounterId === 'roche_slingshot'
      && params.spawns.some(a => a.id === CHORUS) && system
      && !system.orbitingBodies.some(b => b.id === LYRA.id);
    this.gravity.reset(highOrbit && system ? { ...system, orbitingBodies: [...system.orbitingBodies, LYRA] } : system);
    this.gravity.step(this.simTime);
    this.atmoProfile = computeWorldAtmosphereProfile(this.gravity.system);

    this.vehicleMode = 'aircraft';
    this.prevExteriorMode = 'aircraft';
    this._prevUsedParkour = false;
    this._craftParked = false;
    this._parkedCraftYaw = 0;
    this._parkedOnWater = false;
    this.boardContacts.reset();
    this._speederClock = 0;
    this._lastSpeederSimTick = -1;
    this._propHitCount = 0;
    this._lastPropHitActive = false;
    this._lastSpeederTrickLabel = '';
    this._speederStepResult.propHits = 0;
    this._speederStepResult.lastPropKind = null;
    this.landingDocks = getWorldLandingDocks(
      this.terrain.config.biome,
      this.terrain,
      this.climate.config
    );
    const speederProps = getSpeederPropsForBiome(
      this.terrain.config.biome,
      this.terrain,
      this.climate.config
    );
    this.propRuntime = createSpeederPropRuntime(speederProps);
    this.hoverboard = createHoverboardState();
    this.hoverboard.active = false;
    this.windsurf = createWindsurfState();
    this.windsurf.active = false;
    this.snapSpeederPrevPose();
    this._hoverboardCtx.biome = this.terrain.config.biome;
    this._hoverboardCtx.climate = this.climate.config;
    this._hoverboardCtx.docks = this.landingDocks;
    this._hoverboardCtx.gravityY = this.gravity.system.surfaceGravity;
    this._windsurfCtx.biome = this.terrain.config.biome;
    this._windsurfCtx.climate = this.climate.config;
    this._windsurfCtx.docks = this.landingDocks;
    this._windsurfCtx.gravityY = this.gravity.system.surfaceGravity;
    this.activeWorldId = isFlightWorld(params.encounterId) ? params.encounterId : 'calibration';
    this.onFootState = createEmptyOnFootState();
    this.onFootState.firstPerson = this.firstPersonOnFoot;
    this.onFootState.comfortRoll = this.comfortRoll;
    resetOnFootLocomotionAux(this.onFootAux);
    this.onFootAux.activeVine = null;
    this._parkourOut.activeVinePieceId = '';
    this._parkourOut.activeVineTheta = 0;
    this._parkourOut.activeVineDirX = 0;
    this._parkourOut.activeVineDirZ = 0;
    this._activeVineScratch.pieceId = '';
    this._activeVineScratch.theta = 0;
    this._activeVineScratch.dirX = 0;
    this._activeVineScratch.dirZ = 0;
    this.parkourState = createParkourState();
    const course = getParkourCourseByWorld(this.activeWorldId);
    this.parkourCourse = course ? withSideRoute(course, this.terrain) : null;
    this.secretApproachPieces = getSecretApproachPieces(this.activeWorldId, this.terrain);
    this.parkourPhysicsPieces = this.parkourCourse
      ? [...this.parkourCourse.pieces, ...this.secretApproachPieces, ...basaltColumns(this.terrain)]
      : this.secretApproachPieces;
    this.worldInteractables = buildWorldInteractables(
      this.activeWorldId,
      this._terrainHeightQuery,
      this._waterHeightQuery
    );
    resetJourneymanToolState(this.journeymanTools);
    this.scannerOut.active = false;
    this.scannerOut.signalStrength = 0;
    this.scannerOut.bearingCone = 'NONE';
    this.scannerOut.pulseRateHz = 0;
    this.scannerOut.resonanceFreqHz = 0;
    this.scannerOut.tellKind = null;
    resetMachBoomDetectorState(this.machBoomState);
    resetVhfPlasmaBlackoutState(this.vhfBlackoutState);
    resetCloudPunchThroughState(this.cloudPunchState);
    this._highAltMachOut.assistFactor = 0;
    this._highAltMachOut.extraAccelMs2 = 0;
    this._highAltMachOut.waveDragScale = 1;
    this._highAltMachOut.targetSpeedMs = 0;
    this._highAltMachOut.active = false;
    this._highAltMachOut.regime = 'NONE';
    this._activeWaveDragScale = 1.0;
    this._maxQEnvOut.normalizedLoad = 0;
    this._maxQEnvOut.structuralRumble = 0;
    this._maxQEnvOut.condensationCollar = 0;
    this._maxQEnvOut.overstressed = false;
    this._reentryForcesOut.dragSurgeAccel = 0;
    this._reentryForcesOut.skipLiftAccel = 0;
    this._reentryForcesOut.heatDelta = 0;
    this._reentryForcesOut.gLoadHint = 0;
    this._spaceTelemetry.machNumber = 0;
    this._spaceTelemetry.machBoomActive = false;
    this._spaceTelemetry.sonicBoomCrossedThisTick = false;
    this._spaceTelemetry.boomStrength = 0;
    this._spaceTelemetry.boomCount = 0;
    this._spaceTelemetry.gatedByChorus = false;
    this._onFootInput.forward = false;
    this._onFootInput.back = false;
    this._onFootInput.left = false;
    this._onFootInput.right = false;
    this._onFootInput.jump = false;
    this._onFootInput.crouchOrSlide = false;
    this._onFootInput.sprint = false;
    this._onFootInput.quickTurn = false;
    this._onFootInput.interact = false;
    this._onFootInput.scanner = false;
    this._onFootInput.grapple = false;
    this._onFootInput.cameraToggle = false;
    this._onFootInput.lookYawDelta = 0;
    this._onFootInput.lookPitchDelta = 0;
    this._onFootInput.moveX = 0;
    this._onFootInput.moveZ = 0;
    this._onFootInput.toolCycleDelta = 0;
    this._onFootInput.toolCancel = false;
    this._onFootInput.toolSelect = null;
    this._nearestInteractableOut.found = false;
    this._nearestInteractableOut.item = null;
    this._nearestInteractableOut.index = -1;
    this._nearestInteractableOut.distM = Infinity;
    this._nearestInteractableOut.promptLabel = '';
    this._nearestInteractableOut.actionVerb = '';
    this._nearestInteractableOut.progress = 0;
    this._nearestInteractableOut.holdProgress = 0;
    this._nearestInteractableOut.completed = false;
    this._nearestInteractableOut.canInteract = false;
    this._nearestInteractableOut.requiredTool = 'none';
    this._nearestInteractableOut.requiredToolMissing = false;
    this._nearestInteractableOut.requiredToolHint = '';
    this._nearestInteractableOut.fractureState = 'intact';
    this._lastClaimResult.claimed = false;
    this._lastClaimResult.secretId = null;
    this._lastClaimResult.entry = null;
    this._lastClaimResult.wrongModeHint = null;
    this._lastThinIcePatch = null;
    this._iceMantle = null;
    this._iceLipReady = false;
    this._prevThinIcePatchId = '';
    this._prevThinIceFractureState = 'intact';
    this._lastInteractableEvent = null;
    this._interactableEvents.length = 0;
    this._lastDiscoveryEvent = null;
    this._discoveryEvents.length = 0;
    this._wrongModeHint = null;
    this._recentParkourVerbTimer = 0;
    this._soloJetFlowScratch.x = 0;
    this._soloJetFlowScratch.y = 0;
    this._soloJetFlowScratch.z = 0;
    this._prevParkourUpHeld = false;
    this._prevParkourDownHeld = false;
    this._prevParkourQuickTurnHeld = false;
    this._prevToolPrimaryHeld = false;
    this._prevToolScannerHeld = false;
    this._prevToolGrappleHeld = false;
    this._prevToolCancelHeld = false;
    this.clearReentryTestState();
    // Synthesize geothermal updraft plumes above volcano_vent landmarks only when no encounter
    // thermal already sits within 90 m horizontally (prevents double-stacking on Vulcan-79).
    const geothermalThermals: ThermalColumnDef[] = this.landmarks
      .filter(
        (lm) =>
          lm.kind === 'volcano_vent' &&
          !params.thermals.some((th) => Math.hypot(th.x - lm.pos.x, th.z - lm.pos.z) <= 90)
      )
      .map((lm) => ({
        id: `geothermal_${lm.id}`,
        x: lm.pos.x,
        z: lm.pos.z,
        baseY: Math.max(0, lm.pos.y - 12),
        topY: lm.pos.y + 420,
        radius: Math.max(72, lm.span * 1.45),
        peakUpdraft: 16.5,
      }));
    const combinedThermals =
      geothermalThermals.length > 0
        ? [...params.thermals, ...geothermalThermals]
        : params.thermals;
    this.flowField.reset(params.shearLayers, combinedThermals, Boolean(params.skylabActive));

    this.survey = params.expedition && isFlightWorld(params.encounterId)
      ? new WorldSurvey(this, params.encounterId) : undefined;
    this.aircraft = params.spawns.map((cfg) => {
      const craft = this.createAircraftState(cfg, params.expedition);
      craft.flight = createFlight(isFlightWorld(params.encounterId) ? params.encounterId : undefined);
      craft.flight.expedition = Boolean(params.expedition);
      craft.flight.karmanAltitudeM = this.atmoProfile.karmanAltitudeM;
      const aeroModel = createAeroModel(craft.tier);
      this.aeroModels.set(craft.id, aeroModel);
      this.skillSequences.set(craft.id, createSkillSequenceState());
      if (cfg.autoTrim) {
        craft.aero.gLoad = this.solveLevelTrim(craft, aeroModel);
      }
      stepInertialSupport(craft.flight, craft.aero.gLoad, 0);
      return craft;
    });

    this.encounter = {
      encounterId: params.expedition ? 'expedition' : params.encounterId,
      title: params.title,
      subtitle: params.subtitle,
      phase: 'active',
      elapsed: 0,
      honorScore: 55,
      honorEvents: [],
      calibrationRings: (params.calibrationRings ?? []).map((r) => ({
        ...r,
        pos: { ...r.pos },
        normal: { ...r.normal },
      })),
      stallRecoveryCompleted: false,
      soarCrossingsCompleted: 0,
      saluteAcknowledged: false,
      hudDisabledPureFlow: Boolean(params.hudDisabledPureFlow),
      skylabActive: Boolean(params.skylabActive),
      skylabProgress: 0,
      xpEarned: 0,
      creditsEarned: 0,
      planetName: this.gravity.system.planetName,
      planetSubtitle: this.gravity.system.planetSubtitle,
      surfaceGravity: this.gravity.system.surfaceGravity,
      terrainBiome: this.terrain.config.biome,
      slingshotsCompleted: 0,
      canyonVenturiTime: 0,
      ridgeLiftTime: 0,
    };
  }

  private createAircraftState(cfg: CraftSpawnConfig, expedition = false): AircraftState {
    const specs = CRAFT_SPECS[cfg.tier];
    const quat = cfg.quat ? qClone(cfg.quat) : quatIdentity();
    const speed = vLen(cfg.vel);
    const gSample = this.gravity.sample(cfg.pos);
    const tSample = this.terrain.sample(cfg.pos, specs.wingspan);
    waveContact(this.terrain, cfg.pos, tSample, this.simTime, specs.wingspan);
    const cSample = this.climate.sample(cfg.pos, tSample.agl, tSample.overWater, this.simTime, speed);
    const space = expedition ? spaceBlendForWorld(cfg.pos.y, this.atmoProfile) : 0;
    if (space > 0) thinClimate(cSample, space);
    const solarInit = sampleSolarOcclusion(
      this._solarScratch,
      cfg.pos,
      this.climate.config.sunDir,
      cSample.tempC,
      Math.max(0, tSample.agl),
      cSample.inCloudFactor,
      this.terrain,
      this.landmarks
    );
    const initTempC = cSample.tempC + solarInit.shadeOatDropC;
    const gSurface = Math.max(1.0, this.gravity.system.surfaceGravity);
    const specificEnergy = cfg.pos.y + (speed * speed) / (2 * gSurface);
    const rho = cSample.airDensityKgM3 * (this.gravity.system.seaLevelDensity / 1.225);
    const speedOfSound = computeSpeedOfSound(initTempC);
    const machNumber =
      (speed / Math.max(100, speedOfSound)) * smoothstep(0.005, 0.04, rho);
    const prandtlGlauertFactor = computePrandtlGlauertFactor(machNumber);
    const initThermo = createAeroThermoState();
    // TerrainField.sample() already measures agl above the water surface when overWater === true
    const initSurfaceAgl = Math.max(0, tSample.agl);
    this._thermoInput.tier = cfg.tier;
    this._thermoInput.tempC = initTempC;
    this._thermoInput.humidity = cSample.humidity;
    this._thermoInput.rho = rho;
    this._thermoInput.airspeed = speed;
    this._thermoInput.dynamicPressure = 0.5 * rho * speed * speed;
    this._thermoInput.cl = 0.2;
    this._thermoInput.prandtlGlauertFactor = prandtlGlauertFactor;
    this._thermoInput.separationX = 1;
    this._thermoInput.liftTotalN = specs.mass * Math.max(1, gSample.localG * GRAVITY);
    this._thermoInput.wingspanM = specs.wingspan;
    this._thermoInput.throttle = 0.25;
    this._thermoInput.aglM = initSurfaceAgl;
    this._thermoInput.overWater = tSample.overWater;
    this._thermoInput.climateId = this.climate.config.id;
    this._thermoInput.biome = this.terrain.config.biome;
    this._thermoInput.biomeWeights = tSample.biomeMix;
    this._thermoInput.dt = 0;
    stepAeroThermodynamics(initThermo, this._thermoInput);

    const initControls = createInitialControlState(
      cfg.tier === 'sol_drifter' && !cfg.upgrades.governorStripped
    );
    const initAvionics = createAvionicsState();
    this._avionicsInput.airspeedMs = speed;
    this._avionicsInput.dynamicPressurePa = 0.5 * rho * speed * speed;
    this._avionicsInput.machNumber = machNumber;
    this._avionicsInput.rhoKgM3 = rho;
    this._avionicsInput.altitudeM = cfg.pos.y;
    this._avionicsInput.tempC = initTempC;
    this._avionicsInput.frostOnGlass = cSample.frostOnGlass;
    this._avionicsInput.icingFactor = 0;
    this._avionicsInput.buffet = 0;
    this._avionicsInput.rotorTurbulence = 0;
    this._avionicsInput.antiIceEnabled = initControls.antiIceEnabled;
    this._avionicsInput.dt = 0;
    this._avionicsInput.simTime = this.simTime;
    stepAvionics(initAvionics, this._avionicsInput);

    return {
      id: cfg.id,
      name: cfg.name,
      isPlayer: cfg.isPlayer,
      tier: cfg.tier,
      upgrades: { ...cfg.upgrades },
      pos: vClone(cfg.pos),
      vel: vClone(cfg.vel),
      quat,
      omega: vec3(0, 0, 0),
      mass: specs.mass,
      inertia: { ...specs.inertia },
      wingspan: specs.wingspan,
      wingArea: specs.wingArea,
      harmony: cfg.harmony ?? 100,
      maxHarmony: cfg.harmony ?? 100,
      decohered: false,
      lockProgress: 0,
      lockedTargetId: null,
      discCooldown: 0,
      controls: initControls,
      aero: {
        airspeed: speed,
        dynamicPressure: 0.5 * rho * speed * speed,
        alpha: 0,
        beta: 0,
        alphaDot: 0,
        cl: 0.2,
        cd: 0.025,
        separationX: 1,
        stallMargin: 1,
        buffet: 0,
        gLoad: 0, // No force sample yet on untrimmed spawns
        specificEnergy,
        energyRate: 0,
        laminarFlowScore: 0.7 * (1 - space),
        coandaSectors: Array(8).fill(1),
        wakeIntensity: 0,
        isStalled: false,
        soarBoostPulse: 0,
        agl: tSample.agl,
        groundEffectFactor: tSample.groundEffectFactor,
        ridgeLift: 0,
        leeSink: 0,
        rotorTurbulence: 0,
        venturiBoost: tSample.venturiFactor,
        localG: gSample.localG,
        gravityWellPull: gSample.gravityWellPull,
        dominantBodyDir: gSample.dominantBodyDir,
        dominantBodyName: gSample.dominantBodyName,
        slingshotPulse: 0,
        terrainProximityWarn: false,
        forwardTerrainProfile: this.terrain.sampleForwardProfile(cfg.pos, bodyAxes(quat).forward, 24, 35, false, this.simTime),
        tempC: initTempC,
        humidity: cSample.humidity,
        rainOnGlass: cSample.rainOnGlass,
        mistOnGlass: cSample.mistOnGlass,
        seaSprayOnGlass: cSample.seaSprayOnGlass,
        frostOnGlass: cSample.frostOnGlass,
        dustOnGlass: cSample.dustOnGlass,
        inCloudFactor: cSample.inCloudFactor,
        overWater: cSample.overWater,
        waterDepth: tSample.waterDepth,
        diveHeld: false,
        waterfallProximity: cSample.waterfallProximity,
        climateId: this.climate.config.id,
        icingFactor: 0,
        machNumber,
        speedOfSound,
        prandtlGlauertFactor,
        tailDownwashRad: specs.tailDownwashInit,
        leftWingSepX: 1,
        rightWingSepX: 1,
        wingBendLeftRad: 0,
        wingBendRightRad: 0,
        wingFlutterLeftRad: 0,
        wingFlutterRightRad: 0,
        dewpointC: initThermo.dewpointC,
        suctionTempC: initThermo.suctionTempC,
        condensationIntensity: initThermo.condensationIntensity,
        tipVortexCondensation: initThermo.tipVortexCondensation,
        condensationSpanFraction: initThermo.condensationSpanFraction,
        downwashSpeedMs: initThermo.downwashSpeedMs,
        surfaceWakeIntensity: initThermo.surfaceWakeIntensity,
        surfaceWakeKind: initThermo.surfaceWakeKind,
        surfaceWakeRadiusM: initThermo.surfaceWakeRadiusM,
        indicatedAirspeedMs: initAvionics.indicatedAirspeedMs,
        trueAirspeedMs: initAvionics.trueAirspeedMs,
        densityAltitudeM: initAvionics.densityAltitudeM,
        pitotIcingFactor: initAvionics.pitotIceBlockage,
        antiIceActive: initControls.antiIceEnabled,
        flightLawMode: initControls.flightLaw,
        bleedThrustLossFrac: initAvionics.bleedThrustLossFrac,
        needleJitterRad: initAvionics.needleJitterRad,
        directSunlight: solarInit.directSunlight,
        heatShimmer: solarInit.heatShimmer,
        throttleLever: initControls.throttleLever ?? initControls.throttle,
        throttleDetent: resolveThrottleDetentLabel(initControls.throttleLever ?? initControls.throttle),
        boostCharge: 1,
        boostLevel: 0,
        boostActive: false,
        boostOverheated: false,
        whipCarvePulse: 0,
        whipPrimed: false,
        momentumChain: 0,
        boostHarvestRate: 0,
        cerebralPerfusion: 1,
        adrenalineIntensity: 0,
        greyoutFactor: 0,
        blackoutFactor: 0,
        redoutFactor: 0,
        earMuffleFactor: 0,
        glocActive: false,
        glocRecovering: false,
        oberthWindowFactor: gSample.oberthWindowFactor ?? 0,
        oberthMultiplier: 1,
        tidalSaddleFactor: gSample.tidalSaddleFactor ?? 0,
        binaryTidalStrength: gSample.binaryTidalStrength ?? 0,
        dominantBodyCircularSpeed: gSample.dominantBodyCircularSpeed ?? 0,
        slingshotChain: 0,
        reentryHeatFactor: 0,
        maxQFactor: 0,
        karmanFraction: expedition
          ? clamp(cfg.pos.y / Math.max(200, this.atmoProfile.karmanAltitudeM), 0, 2)
          : Math.min(0.95, clamp(cfg.pos.y / Math.max(200, this.atmoProfile.karmanAltitudeM), 0, 2)),
        atmosphereLayer:
          !expedition && classifyAtmosphereLayer(cfg.pos.y, this.atmoProfile) === 'EXOSPHERE'
            ? 'MESOSPHERE'
            : classifyAtmosphereLayer(cfg.pos.y, this.atmoProfile),
        entryCorridor: evaluateEntryCorridor(cfg.vel.y, speed, 0),
        breakoutDeltaVMs: computeBreakoutDeltaVRemaining(cfg.pos.y, speed, cfg.vel.y, this.atmoProfile),
        agsmActive: false,
        pilotStamina: 1,
        pilotHeartRateBpm: 72,
        pilotBreathRateHz: 0.25,
        pilotThermalStress: 0,
        motorSteadiness: 1,
        flowChainRank: 0,
        flowChainTimer: 0,
        lastSkillSequence: '',
        timingGrade: '',
        suctionPumpActive:
          Boolean(cfg.upgrades.laminarBoundaryPump) && smoothstep(0.005, 0.04, rho) > 0.05,
        shockCompression: 0,
        hydrofoilTrim: 0,
        boundaryLayerSuction: cfg.upgrades.laminarBoundaryPump ? smoothstep(0.005, 0.04, rho) : 0,
        worldVolcanicFactor:
          this.climate.config.volcanicIntensity ??
          (this.climate.config.id === 'volcanic_caldera' ? 1 : 0),
        worldAuroraFactor:
          this.climate.config.auroraIntensity ??
          (this.climate.config.id === 'polar_aurora' ? 0.94 : 0),
      },
      flowSample: {
        velocity: vec3(0, 0, 0),
        density: rho,
        turbulence: 0,
        shearProximity: 0,
        shearDeltaU: 0,
        thermalUpdraft: 0,
        wakeUpwash: 0,
        wakeCoreHazard: 0,
        wakeOwnerId: null,
        ridgeLift: 0,
        leeSink: 0,
        rotorTurbulence: 0,
        venturiBoost: tSample.venturiFactor,
        terrainAgl: tSample.agl,
      },
      _gkSeparationX: 1.0,
      _wagnerClLag: 0.2,
      _prevAlpha: 0,
      _prevSpecificEnergy: specificEnergy,
      _lastShearSide: 0,
      _coandaAttachment: Array(8).fill(1),
      _vortexEmitAccum: 0,
      _prevLeftTip: null,
      _prevRightTip: null,
      _flowStreakSec: 0,
      _stalledTimer: 0,
      _icingFactor: 0,
      _stripSeparationX: [1, 1, 1, 1, 1, 1],
      _stripPrevAlpha: [0, 0, 0, 0, 0, 0],
      _tailDownwashRad: specs.tailDownwashInit,
      _aeroelastic: createAeroelasticWingState(),
      _aeroThermo: initThermo,
      _avionics: initAvionics,
      _propulsion: createPropulsionState(initControls.throttle),
      _physiology: createPilotPhysiologyState(),
      prevPos: vClone(cfg.pos),
      prevQuat: qClone(quat),
    };
  }

  public getPlayer(): AircraftState | undefined {
    return this.aircraft.find((a) => a.isPlayer);
  }

  public setLightingPreset(preset: LightingTimePreset): void {
    this.lightingPreset = preset;
    if (this.baseClimateConfig) {
      this.climate.reset(applyLightingPresetToClimate(this.baseClimateConfig, preset));
    }
    // Immediately refresh solar occlusion, radiative shade OAT, and heat shimmer on live craft
    // so paused Hangar lighting changes reflect instantaneously in cockpit shading & reflections!
    for (let i = 0; i < this.aircraft.length; i++) {
      const craft = this.aircraft[i];
      const ts = this.terrain.sample(craft.pos, craft.wingspan);
      const cs = this.climate.sample(craft.pos, ts.agl, ts.overWater, this.simTime, craft.aero.airspeed);
      const sol = sampleSolarOcclusion(
        this._solarScratch,
        craft.pos,
        this.climate.config.sunDir,
        cs.tempC,
        Math.max(0, ts.agl),
        cs.inCloudFactor,
        this.terrain,
        this.landmarks
      );
      craft.aero.directSunlight = sol.directSunlight;
      craft.aero.heatShimmer = sol.heatShimmer;
      craft.aero.tempC = cs.tempC + sol.shadeOatDropC;
    }
  }

  /**
   * Solve genuine aerodynamic 1-G, zero-pitch-torque, zero-surge level flight equilibrium
   * using the craft's actual AeroModel in the live ambient flowField.
   * Sets craft.quat (pitch attitude = alphaTrim), craft.controls.trimPitch, and craft.controls.throttle.
   * Return the equilibrium load for spawn only. A live retry takes no simulation
   * time, so the previous seat sample and contact impulse still belong to the pilot.
   */
  public solveLevelTrim(craft: AircraftState, aeroModel: AeroModel): number {
    const centerFlow = this.flowField.sample(
      craft.pos,
      this.simTime,
      craft.id,
      this.terrain,
      this.gravity,
      this.climate
    );
    const gSample = this.gravity.sample(craft.pos);
    const tSample = this.terrain.sample(craft.pos, craft.wingspan);
    waveContact(this.terrain, craft.pos, tSample, this.simTime, craft.wingspan);
    const baseQuat = qClone(craft.quat);
    const baseAxes = bodyAxes(baseQuat);
    const fwdHoriz = vNorm(vec3(baseAxes.forward.x, 0, baseAxes.forward.z));

    const trial: AircraftState = {
      ...craft,
      omega: vec3(0, 0, 0),
      controls: {
        ...craft.controls,
        pitch: 0,
        roll: 0,
        yaw: 0,
        signature: 0,
        flightLaw: 'DIRECT',
        governorActive: false,
        _holdEngaged: false,
      },
      upgrades: { ...craft.upgrades },
      _coandaAttachment: [...craft._coandaAttachment],
      _stripSeparationX: [1, 1, 1, 1, 1, 1],
      _stripPrevAlpha: [0, 0, 0, 0, 0, 0],
      _tailDownwashRad: craft._tailDownwashRad ?? 0.032,
      _aeroelastic: cloneAeroelasticWingState(craft._aeroelastic),
      _aeroThermo: cloneAeroThermoState(craft._aeroThermo),
      _avionics: cloneAvionicsState(craft._avionics),
      _propulsion: undefined,
      _physiology: undefined,
    };

    let alpha = 0.01;
    let trim = 0;
    let throttle = 0.25;

    const weight = Math.max(100, -gSample.accel.y * craft.mass);
    const airspeedRef = vLen(vSub(craft.vel, centerFlow.velocity));
    const qWingRef = Math.max(10, 0.5 * centerFlow.density * airspeedRef * airspeedRef * craft.wingArea);
    const eqDownwash = clamp((2 * clamp(weight / qWingRef, -2.0, 2.2)) / (Math.PI * 6.5), -0.22, 0.26);

    const evalTrial = (a: number, tr: number, thr: number) => {
      trial.quat = qMul(baseQuat, qFromAxisAngle(vec3(1, 0, 0), a));
      trial.controls.trimPitch = tr;
      trial.controls.throttle = thr;
      trial._prevAlpha = a;
      trial._gkSeparationX = 1.0;
      trial._wagnerClLag = 0.2;
      trial._coandaAttachment.fill(1.0);
      trial._stripSeparationX!.fill(1.0);
      trial._stripPrevAlpha!.fill(a);
      trial._tailDownwashRad = eqDownwash;
      return aeroModel.computeWrench(
        trial,
        this.flowField,
        centerFlow,
        FIXED_DT,
        this.simTime,
        trial.controls.trimPitch,
        true
      );
    };

    const gravFwd = vDot(gSample.accel, fwdHoriz) * craft.mass;
    for (let outer = 0; outer < 3; outer++) {
      // 1. Solve alpha for vertical equilibrium (F_world.y = -m * g_y)
      let loA = -0.22;
      let hiA = 0.34;
      for (let i = 0; i < 12; i++) {
        const mid = 0.5 * (loA + hiA);
        const w = evalTrial(mid, trim, throttle);
        if (w.forceWorld.y - weight < 0) loA = mid;
        else hiA = mid;
      }
      alpha = 0.5 * (loA + hiA);

      // 2. Solve trimPitch for zero pitching moment (torqueBody.x = 0)
      let loT = -1.0;
      let hiT = 1.0;
      for (let i = 0; i < 12; i++) {
        const mid = 0.5 * (loT + hiT);
        const w = evalTrial(alpha, mid, throttle);
        if (w.torqueBody.x < 0) loT = mid;
        else hiT = mid;
      }
      trim = 0.5 * (loT + hiT);

      // 3. Solve throttle for zero longitudinal acceleration (thrust = drag)
      let loTh = 0.0;
      let hiTh = 1.0;
      for (let i = 0; i < 10; i++) {
        const mid = 0.5 * (loTh + hiTh);
        const w = evalTrial(alpha, trim, mid);
        const fFwd = vDot(w.forceWorld, fwdHoriz) + gravFwd;
        if (fFwd < 0) loTh = mid;
        else hiTh = mid;
      }
      throttle = 0.5 * (loTh + hiTh);
    }

    const finalWrench = evalTrial(alpha, trim, throttle);
    craft.quat = qMul(baseQuat, qFromAxisAngle(vec3(1, 0, 0), alpha));
    craft.prevQuat = qClone(craft.quat);
    craft.controls.trimPitch = clamp(trim, -1, 1);
    craft.controls.trimWheelAngle = craft.controls.trimPitch * 14.0;
    craft.controls.throttle = clamp(throttle, 0.0, 1.0);
    craft.controls.throttleLever = craft.controls.throttle;
    const trimDetentIdx = resolveThrottleDetentIndex(craft.controls.throttle);
    const trimDetentLabel = resolveThrottleDetentLabel(craft.controls.throttle);
    if (!craft._propulsion) {
      craft._propulsion = createPropulsionState(craft.controls.throttle);
    } else {
      craft._propulsion._prevDetentIdx = trimDetentIdx;
      craft._propulsion.detentLabel = trimDetentLabel;
      craft._propulsion.detentCrossedThisTick = false;
    }
    craft.aero.throttleLever = craft.controls.throttle;
    craft.aero.throttleDetent = trimDetentLabel;
    const airspeed = vLen(vSub(craft.vel, centerFlow.velocity));
    const qDyn = 0.5 * centerFlow.density * airspeed * airspeed;
    const qWing = Math.max(10, qDyn * craft.wingArea);
    const steadyCl =
      craft.tier === 'sol_drifter'
        ? clamp(finalWrench.liftTotal / qWing, -2.5, 2.8)
        : finalWrench.effectiveCl;

    craft._prevAlpha = finalWrench.alpha;
    craft._wagnerClLag = steadyCl;
    craft._gkSeparationX = finalWrench.separationX;
    craft._stripSeparationX = [1, 1, 1, 1, 1, 1];
    craft._stripPrevAlpha = Array(6).fill(finalWrench.alpha);
    craft._tailDownwashRad = finalWrench.tailDownwashRad;
    craft._aeroelastic = createAeroelasticWingState();

    const gSurface = Math.max(1.0, this.gravity.system.surfaceGravity);
    const specificEnergy = craft.pos.y + (airspeed * airspeed) / (2 * gSurface);
    craft._prevSpecificEnergy = specificEnergy;
    craft.flowSample = centerFlow;
    craft.aero.airspeed = airspeed;
    craft.aero.dynamicPressure = qDyn;
    craft.aero.alpha = finalWrench.alpha;
    craft.aero.beta = finalWrench.beta;
    craft.aero.cl = steadyCl;
    craft.aero.cd = finalWrench.effectiveCd;
    craft.aero.specificEnergy = specificEnergy;
    craft.aero.energyRate = 0;
    craft.aero.agl = tSample.agl;
    craft.aero.overWater = tSample.overWater;
    craft.aero.waterDepth = tSample.waterDepth;
    craft.aero.diveHeld = false;
    craft.aero.groundEffectFactor = tSample.groundEffectFactor;
    craft.aero.ridgeLift = centerFlow.ridgeLift ?? 0;
    craft.aero.leeSink = centerFlow.leeSink ?? 0;
    craft.aero.rotorTurbulence = centerFlow.rotorTurbulence ?? 0;
    craft.aero.venturiBoost = centerFlow.venturiBoost ?? tSample.venturiFactor;
    craft.aero.localG = gSample.localG;
    craft.aero.gravityWellPull = gSample.gravityWellPull;
    craft.aero.dominantBodyDir = gSample.dominantBodyDir;
    craft.aero.dominantBodyName = gSample.dominantBodyName;
    craft.aero.oberthWindowFactor = gSample.oberthWindowFactor ?? 0;
    craft.aero.oberthMultiplier = 1;
    craft.aero.tidalSaddleFactor = gSample.tidalSaddleFactor ?? 0;
    craft.aero.binaryTidalStrength = gSample.binaryTidalStrength ?? 0;
    craft.aero.dominantBodyCircularSpeed = gSample.dominantBodyCircularSpeed ?? 0;
    craft.aero.slingshotChain = 0;
    craft.aero.machNumber = finalWrench.machNumber;
    craft.aero.speedOfSound = finalWrench.speedOfSound;
    craft.aero.prandtlGlauertFactor = finalWrench.prandtlGlauertFactor;
    craft.aero.tailDownwashRad = finalWrench.tailDownwashRad;
    craft.aero.leftWingSepX = finalWrench.leftWingSepX;
    craft.aero.rightWingSepX = finalWrench.rightWingSepX;
    craft.aero.wingBendLeftRad = 0;
    craft.aero.wingBendRightRad = 0;
    craft.aero.wingFlutterLeftRad = 0;
    craft.aero.wingFlutterRightRad = 0;
    if (!craft._aeroThermo) craft._aeroThermo = createAeroThermoState();
    // TerrainField.sample() already measures agl above the water surface when overWater === true
    const trimSurfaceAgl = Math.max(0, tSample.agl);
    const trimClimate = this.climate.sample(
      craft.pos,
      tSample.agl,
      tSample.overWater,
      this.simTime,
      airspeed
    );
    this._thermoInput.tier = craft.tier;
    this._thermoInput.tempC = trimClimate.tempC;
    this._thermoInput.humidity = trimClimate.humidity;
    this._thermoInput.rho = centerFlow.density;
    this._thermoInput.airspeed = airspeed;
    this._thermoInput.dynamicPressure = qDyn;
    this._thermoInput.cl = steadyCl;
    this._thermoInput.prandtlGlauertFactor = finalWrench.prandtlGlauertFactor;
    this._thermoInput.separationX = finalWrench.separationX;
    this._thermoInput.liftTotalN = finalWrench.liftTotal;
    this._thermoInput.wingspanM = craft.wingspan;
    this._thermoInput.throttle = craft.controls.throttle;
    this._thermoInput.aglM = trimSurfaceAgl;
    this._thermoInput.overWater = tSample.overWater;
    this._thermoInput.climateId = this.climate.config.id;
    this._thermoInput.biome = this.terrain.config.biome;
    this._thermoInput.biomeWeights = tSample.biomeMix;
    this._thermoInput.dt = 0;
    const trimThermo = stepAeroThermodynamics(craft._aeroThermo, this._thermoInput);
    craft.aero.dewpointC = trimThermo.dewpointC;
    craft.aero.suctionTempC = trimThermo.suctionTempC;
    craft.aero.condensationIntensity = trimThermo.condensationIntensity;
    craft.aero.tipVortexCondensation = trimThermo.tipVortexCondensation;
    craft.aero.condensationSpanFraction = trimThermo.condensationSpanFraction;
    craft.aero.downwashSpeedMs = trimThermo.downwashSpeedMs;
    craft.aero.surfaceWakeIntensity = trimThermo.surfaceWakeIntensity;
    craft.aero.surfaceWakeKind = trimThermo.surfaceWakeKind;
    craft.aero.surfaceWakeRadiusM = trimThermo.surfaceWakeRadiusM;
    if (!craft._avionics) craft._avionics = createAvionicsState();
    this._avionicsInput.airspeedMs = airspeed;
    this._avionicsInput.dynamicPressurePa = qDyn;
    this._avionicsInput.machNumber = finalWrench.machNumber;
    this._avionicsInput.rhoKgM3 = centerFlow.density;
    this._avionicsInput.altitudeM = craft.pos.y;
    this._avionicsInput.tempC = trimClimate.tempC;
    this._avionicsInput.frostOnGlass = craft.controls.antiIceEnabled
      ? trimClimate.frostOnGlass * 0.22
      : trimClimate.frostOnGlass;
    this._avionicsInput.icingFactor = craft._icingFactor ?? 0;
    this._avionicsInput.buffet = 0;
    this._avionicsInput.rotorTurbulence = centerFlow.rotorTurbulence ?? 0;
    this._avionicsInput.antiIceEnabled = craft.controls.antiIceEnabled;
    this._avionicsInput.dt = 0;
    this._avionicsInput.simTime = this.simTime;
    const trimAv = stepAvionics(craft._avionics, this._avionicsInput);
    craft.aero.indicatedAirspeedMs = trimAv.indicatedAirspeedMs;
    craft.aero.trueAirspeedMs = trimAv.trueAirspeedMs;
    craft.aero.densityAltitudeM = trimAv.densityAltitudeM;
    craft.aero.pitotIcingFactor = trimAv.pitotIceBlockage;
    craft.aero.antiIceActive = craft.controls.antiIceEnabled;
    craft.aero.flightLawMode = craft.controls.flightLaw;
    craft.aero.bleedThrustLossFrac = trimAv.bleedThrustLossFrac;
    craft.aero.needleJitterRad = trimAv.needleJitterRad;
    if (this.flowField.shearLayers.length > 0) {
      craft._lastShearSide = craft.pos.y >= this.flowField.shearLayers[0].altitude ? 1 : -1;
    }
    return vDot(finalWrench.forceWorld, bodyAxes(craft.quat).up) / (craft.mass * GRAVITY);
  }

  private setTrim(craft: AircraftState, trim: number) {
    craft.controls.trimWheelAngle += (trim - craft.controls.trimPitch) * 14;
    craft.controls.trimPitch = trim;
  }

  /**
   * In-flight auto-trim (B key): solves the 1-G pitch-torque equilibrium trimPitch for the
   * craft's current airspeed without cheating orientation or velocity.
   */
  private solveInFlightTrim(craft: AircraftState, aeroModel: AeroModel): void {
    const prevTrim = craft.controls.trimPitch;
    const targetSpeed = clamp(craft.aero.airspeed, 30, 130);
    const centerFlow = this.flowField.sample(
      craft.pos,
      this.simTime,
      craft.id,
      this.terrain,
      this.gravity,
      this.climate
    );
    const space = flightOf(craft).expedition
      ? spaceBlendForWorld(craft.pos.y, this.atmoProfile)
      : 0;
    if (space > 0) thinAtmosphere(centerFlow, space);
    if (centerFlow.density <= 0.005) {
      craft.controls.trimPitch = 0;
      craft.controls.trimWheelAngle += (0 - prevTrim) * 14.0;
      craft.controls._holdEngaged = false;
      return;
    }
    const gSample = this.gravity.sample(craft.pos);

    const axes = bodyAxes(craft.quat);
    const fwdHorizLen = Math.hypot(axes.forward.x, axes.forward.z);
    if (fwdHorizLen < 0.25 || craft.aero.airspeed < 20) {
      // Near vertical or stalled — simply neutralize trim wheel & clear stale TRIM_HOLD latch cleanly
      craft.controls.trimPitch = 0;
      craft.controls.trimWheelAngle += (0 - prevTrim) * 14.0;
      craft.controls._holdEngaged = false;
      return;
    }
    const fwdHoriz = vec3(axes.forward.x / fwdHorizLen, 0, axes.forward.z / fwdHorizLen);
    const yaw = Math.atan2(-fwdHoriz.x, -fwdHoriz.z);
    const levelQuat = qFromAxisAngle(vec3(0, 1, 0), yaw);

    const trial: AircraftState = {
      ...craft,
      vel: vAddScaled(centerFlow.velocity, fwdHoriz, targetSpeed),
      omega: vec3(0, 0, 0),
      controls: {
        ...craft.controls,
        pitch: 0,
        roll: 0,
        yaw: 0,
        signature: 0,
        flightLaw: 'DIRECT',
        governorActive: false,
        _holdEngaged: false,
      },
      upgrades: { ...craft.upgrades },
      _coandaAttachment: Array(8).fill(1),
      _stripSeparationX: [1, 1, 1, 1, 1, 1],
      _stripPrevAlpha: [0, 0, 0, 0, 0, 0],
      _tailDownwashRad: craft._tailDownwashRad ?? 0.032,
      _aeroelastic: cloneAeroelasticWingState(craft._aeroelastic),
      _aeroThermo: cloneAeroThermoState(craft._aeroThermo),
      _avionics: cloneAvionicsState(craft._avionics),
      _propulsion: undefined,
      _physiology: undefined,
    };

    const weight = Math.max(100, -gSample.accel.y * craft.mass);
    const qWingTarget = Math.max(10, 0.5 * centerFlow.density * targetSpeed * targetSpeed * craft.wingArea);
    const eqDownwash = clamp((2 * clamp(weight / qWingTarget, -2.0, 2.2)) / (Math.PI * 6.5), -0.22, 0.26);
    let alpha = 0.01;
    let trim = 0;
    const evalTrial = (a: number, tr: number) => {
      trial.quat = qMul(levelQuat, qFromAxisAngle(vec3(1, 0, 0), a));
      trial.controls.trimPitch = tr;
      trial._prevAlpha = a;
      trial._gkSeparationX = 1.0;
      trial._wagnerClLag = 0.2;
      trial._coandaAttachment.fill(1.0);
      trial._stripSeparationX!.fill(1.0);
      trial._stripPrevAlpha!.fill(a);
      trial._tailDownwashRad = eqDownwash;
      return aeroModel.computeWrench(
        trial,
        this.flowField,
        centerFlow,
        FIXED_DT,
        this.simTime,
        trial.controls.trimPitch,
        true
      );
    };

    for (let outer = 0; outer < 2; outer++) {
      let loA = -0.22;
      let hiA = 0.34;
      for (let i = 0; i < 10; i++) {
        const mid = 0.5 * (loA + hiA);
        if (evalTrial(mid, trim).forceWorld.y - weight < 0) loA = mid;
        else hiA = mid;
      }
      alpha = 0.5 * (loA + hiA);

      let loT = -1.0;
      let hiT = 1.0;
      for (let i = 0; i < 10; i++) {
        const mid = 0.5 * (loT + hiT);
        if (evalTrial(alpha, mid).torqueBody.x < 0) loT = mid;
        else hiT = mid;
      }
      trim = 0.5 * (loT + hiT);
    }

    const targetTrim = clamp(trim, -1, 1);
    craft.controls.trimPitch = clamp(prevTrim + (targetTrim - prevTrim) * 0.82, -1, 1);
    craft.controls.trimWheelAngle += (craft.controls.trimPitch - prevTrim) * 14.0;
    // Smoothly arrest residual pitch/roll angular rate so in-flight re-trim converges without a pitch jerk
    craft.omega.x *= 0.65;
    craft.omega.z *= 0.72;
    // Release any prior TRIM_HOLD attitude latch so TRIM_HOLD cleanly re-captures the newly trimmed flight attitude
    craft.controls._holdEngaged = false;
  }

  public getEnemies(): AircraftState[] {
    return this.aircraft.filter((a) => !a.isPlayer && a.id !== CHORUS);
  }

  public getVehicleMode(): VehicleMode {
    return this.vehicleMode;
  }

  public setVehicleMode(mode: VehicleMode): void {
    if (this.vehicleMode !== 'boarding' && mode === 'boarding') {
      this.prevExteriorMode = this.vehicleMode;
    } else if (mode !== 'boarding') {
      this.prevExteriorMode = mode;
    }
    this.vehicleMode = mode;
    this._lastSpeederTrickLabel = '';
    if (mode === 'aircraft') {
      this._craftParked = false;
      this.hoverboard.active = false;
      this.windsurf.active = false;
      this.onFootState.active = false;
    } else if (mode === 'hoverboard') {
      this.hoverboard.active = true;
      this.windsurf.active = false;
      this.onFootState.active = false;
      this.snapSpeederPrevPose('hoverboard');
    } else if (mode === 'windsurf') {
      this.windsurf.active = true;
      this.hoverboard.active = false;
      this.onFootState.active = false;
      this.snapSpeederPrevPose('windsurf');
    } else if (mode === 'on_foot') {
      this.onFootState.active = true;
      this.hoverboard.active = false;
      this.windsurf.active = false;
    } else {
      this.onFootState.active = false;
    }
  }

  private snapSpeederPrevPose(kind?: SpeederKind): void {
    if (!kind || kind === 'hoverboard') {
      const hb = this.hoverboard;
      if (!hb.prevPos || hb.prevPos === hb.pos) {
        hb.prevPos = { x: hb.pos.x, y: hb.pos.y, z: hb.pos.z };
      } else {
        hb.prevPos.x = hb.pos.x;
        hb.prevPos.y = hb.pos.y;
        hb.prevPos.z = hb.pos.z;
      }
      hb.prevYaw = hb.yaw;
    }
    if (!kind || kind === 'windsurf') {
      const ws = this.windsurf;
      if (!ws.prevPos || ws.prevPos === ws.pos) {
        ws.prevPos = { x: ws.pos.x, y: ws.pos.y, z: ws.pos.z };
      } else {
        ws.prevPos.x = ws.pos.x;
        ws.prevPos.y = ws.pos.y;
        ws.prevPos.z = ws.pos.z;
      }
      ws.prevYaw = ws.headingRad;
    }
  }

  public getHoverboardState(): HoverboardState {
    return this.hoverboard;
  }

  public getWindsurfState(): WindsurfState {
    return this.windsurf;
  }

  public getLandingDocks(): readonly LandingDockDef[] {
    return this.landingDocks;
  }

  public getSpeederPropRuntime(): SpeederPropRuntime {
    return this.propRuntime;
  }

  public getSpeederPropHitCount(): number {
    return this._propHitCount;
  }

  public getLastSpeederPropHit(): SpeederPropHit | null {
    return this._lastPropHitActive ? this._lastPropHit : null;
  }

  public getActiveWorldId(): FlightWorld {
    return this.getPlayer()?.flight?.world ?? this.activeWorldId;
  }

  public getOnFootState(): Readonly<OnFootState> {
    return this.onFootState;
  }

  public getOnFootEvents(): Readonly<OnFootStepEvents> {
    return this._onFootEvents;
  }

  public getParkourCourse(): ParkourCourse | null {
    return this.parkourCourse;
  }

  public getParkourPhysicsPieces(): readonly ResolvedParkourPiece[] {
    return this.parkourPhysicsPieces;
  }

  /** Persists through the few physics ticks between a launch and the next frame. */
  public getActiveSpringId(): string | undefined {
    const ps = this.parkourState;
    if (this.vehicleMode === 'on_foot' && this._prevUsedParkour &&
        ps.activePieceKind === 'springboard' && ps.vy > 0) return ps.activePieceId;
    return undefined;
  }

  /** The vault has a separate clock from the stride, which stops at takeoff. */
  public getVaultPhase(): number | undefined {
    const ps = this.parkourState;
    if (this.vehicleMode !== 'on_foot' || !this._prevUsedParkour || ps.mode !== 'vault') return undefined;
    return clamp(ps.stateTimer / Math.max(.08, ps.vaultDuration), 0, 1);
  }

  public getMantlePhase(): number | undefined {
    const ps = this.parkourState;
    if (this.vehicleMode !== 'on_foot' || !this._prevUsedParkour) return undefined;
    if (ps.mode === 'ledge_hang') return 0;
    if (ps.mode !== 'ledge_mantle') return undefined;
    return clamp(ps.stateTimer / Math.max(.08, ps.ledgeDuration), 0, 1);
  }

  public getVaultDeckY(): number {
    return this.parkourState.vaultHandY - .026;
  }

  public getActiveVinePendulum(): { pieceId: string; theta: number; dirX: number; dirZ: number; gripLength: number } | null {
    if (this.vehicleMode !== 'on_foot') return null;
    const po = this._parkourOut;
    if (!this._prevUsedParkour || po.activeVinePieceId === '') return null;
    const v = this._activeVineScratch;
    v.pieceId = po.activeVinePieceId;
    v.theta = po.activeVineTheta;
    v.dirX = po.activeVineDirX;
    v.dirZ = po.activeVineDirZ;
    v.gripLength = this.parkourState.vineLength;
    return v;
  }

  public getWallRunPlane(): Readonly<{
    active: boolean;
    normalX: number;
    normalZ: number;
    dirX: number;
    dirZ: number;
    faceX: number;
    faceZ: number;
  }> {
    const out = this._wallRunPlaneScratch;
    if (this.vehicleMode !== 'on_foot' || this.onFootState.wallRunSide === 0 || !this._prevUsedParkour) {
      out.active = false;
      out.normalX = 0;
      out.normalZ = 0;
      out.dirX = 0;
      out.dirZ = 0;
      out.faceX = 0;
      out.faceZ = 0;
      return out;
    }
    const po = this._parkourOut;
    out.active = true;
    out.normalX = po.wallNormalX;
    out.normalZ = po.wallNormalZ;
    out.dirX = po.wallDirX;
    out.dirZ = po.wallDirZ;
    out.faceX = po.wallFaceX;
    out.faceZ = po.wallFaceZ;
    return out;
  }

  public getSecretApproachPieces(): readonly ResolvedParkourPiece[] {
    return this.secretApproachPieces;
  }

  public getWorldInteractables(): Readonly<WorldInteractableRegistry> {
    return this.worldInteractables;
  }

  public getActiveThinIcePatch(): Readonly<WorldInteractable> | null {
    return this._lastThinIcePatch;
  }

  public canMantleThinIce(): boolean {
    return this._iceLipReady;
  }

  public getLastInteractableEvent(): Readonly<InteractableEvent> | null {
    return this._lastInteractableEvent;
  }

  public consumeInteractableEvents(): InteractableEvent[] {
    if (this._interactableEvents.length === 0) return EMPTY_INTERACTABLE_EVENTS;
    const out = this._interactableEvents;
    this._interactableEvents = [];
    return out;
  }

  public getJourneymanToolState(): Readonly<JourneymanToolState> {
    return this.journeymanTools;
  }

  public getJourneymanToolOutput(): Readonly<JourneymanToolOutput> {
    return this._toolOut;
  }

  public getScannerOutput(): Readonly<HarmonicScannerOutput> {
    return this.scannerOut;
  }

  public getLastDiscoveryEvent(): Readonly<DiscoveryEvent> | null {
    return this._lastDiscoveryEvent;
  }

  public consumeDiscoveryEvents(): DiscoveryEvent[] {
    if (this._discoveryEvents.length === 0) return EMPTY_DISCOVERY_EVENTS;
    const out = this._discoveryEvents;
    this._discoveryEvents = [];
    return out;
  }

  public getWrongModeHint(): string | null {
    return this._wrongModeHint;
  }

  public getSpaceDynamicsTelemetry(): Readonly<SpaceDynamicsTelemetry> {
    return this._spaceTelemetry;
  }

  public getParkedCraftPos(): Readonly<Vec3> {
    return this._parkedCraftPos;
  }

  public getParkedCraftExclusionRadius(): number {
    if (!this._craftParked) return 0;
    const tier = this.getPlayer()?.tier;
    return (PARKED_CRAFT_HULL_EXTENTS[tier ?? 'sol_drifter'] ?? PARKED_CRAFT_HULL_EXTENTS.sol_drifter).exclR;
  }

  public getParkedCraftFootprint(): Readonly<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    yaw: number;
    halfSpan: number;
    foreLength: number;
    aftLength: number;
    exclR: number;
  }> {
    const out = this._parkedCraftFootprintScratch;
    if (!this._craftParked) {
      out.active = false;
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.yaw = 0;
      out.halfSpan = 0;
      out.foreLength = 0;
      out.aftLength = 0;
      out.exclR = 0;
      return out;
    }
    const tier = this.getPlayer()?.tier;
    const ext = PARKED_CRAFT_HULL_EXTENTS[tier ?? 'sol_drifter'] ?? PARKED_CRAFT_HULL_EXTENTS.sol_drifter;
    out.active = true;
    out.x = this._parkedCraftPos.x;
    out.y = this._parkedCraftPos.y;
    out.z = this._parkedCraftPos.z;
    out.yaw = this._parkedCraftYaw;
    out.halfSpan = ext.halfSpan;
    out.foreLength = ext.foreLength;
    out.aftLength = ext.aftLength;
    out.exclR = ext.exclR;
    return out;
  }

  public getOnFootPoseKind(): Pilot3DPoseKind | undefined {
    return this.onFootAux.poseKind;
  }

  /**
   * Swap the active player's physical tier specs, aero model, and level-trim solution in place
   * so tests/live captures (e.g. `chronos_dart` reentry) run with matching mass, inertia, wing
   * geometry, and aero coefficients without altering callers that omit it.
   */
  public setPlayerCraftTier(tier: CraftTierId): void {
    const player = this.getPlayer();
    if (!player) return;
    const specs = CRAFT_SPECS[tier];
    player.tier = tier;
    player.mass = specs.mass;
    player.wingArea = specs.wingArea;
    player.wingspan = specs.wingspan;
    player.inertia = { ...specs.inertia };
    const aeroModel = createAeroModel(tier);
    this.aeroModels.set(player.id, aeroModel);
    player.aero.gLoad = this.solveLevelTrim(player, aeroModel);
    if (player.flight) {
      stepInertialSupport(player.flight, player.aero.gLoad, 0);
    }
  }

  public clearReentryTestState(): void {
    this._reentryTestActive = false;
    this._reentryTestHasKarman = false;
    this._reentryTestKarman = 0;
    this._reentryTestHasHeat = false;
    this._reentryTestHeat = 0;
    this._reentryTestHasMach = false;
    this._reentryTestMach = 0;
    this._reentryTestHasVhf = false;
    this._reentryTestVhf = false;
  }

  /**
   * Deterministic reentry test/preview hook that persists requested Mach, heat, Kármán fraction,
   * and VHF blackout state across subsequent `step()` ticks until cleared or `initWorld()` runs.
   */
  public applyReentryTestState(opts: ReentryTestStateOpts | null): void {
    if (!opts) {
      this.clearReentryTestState();
      return;
    }
    const player = this.getPlayer();
    if (!player) return;

    this._reentryTestActive = true;
    // Reset stale trim, tail downwash, spin, and G-LOC state so reentry plasma previews render cleanly at 1–5G.
    player.controls.trimPitch = 0;
    player.controls._holdEngaged = false;
    player._tailDownwashRad = 0;
    player.omega.x = 0;
    player.omega.y = 0;
    player.omega.z = 0;
    if (player._physiology) {
      resetPilotPhysiologyState(player._physiology);
    }
    player.aero.gLoad = 1;
    player.aero.cerebralPerfusion = 1;
    player.aero.greyoutFactor = 0;
    player.aero.blackoutFactor = 0;
    player.aero.redoutFactor = 0;
    player.aero.glocActive = false;
    player.aero.glocRecovering = false;
    if (player.flight) {
      player.flight.pilotG = 1;
      player.flight.hullG = 1;
      player.flight.seatShockG = 0;
      player.flight.reserve = 1;
    }

    if (typeof opts.karmanFraction === 'number' && Number.isFinite(opts.karmanFraction)) {
      const frac = clamp(opts.karmanFraction, 0, 1.5);
      this._reentryTestHasKarman = true;
      this._reentryTestKarman = frac;
      player.aero.karmanFraction = frac;
      player.pos.y = this.atmoProfile.karmanAltitudeM * frac;
      player.prevPos.y = player.pos.y;
    }
    if (typeof opts.heatFactor === 'number' && Number.isFinite(opts.heatFactor)) {
      const heat = clamp(opts.heatFactor, 0, 1);
      this._reentryTestHasHeat = true;
      this._reentryTestHeat = heat;
      player.aero.reentryHeatFactor = heat;
      if (player.flight) player.flight.reentryHeat = heat;
    }
    if (typeof opts.machNumber === 'number' && Number.isFinite(opts.machNumber)) {
      const mach = Math.max(0, opts.machNumber);
      this._reentryTestHasMach = true;
      this._reentryTestMach = mach;
      player.aero.machNumber = mach;
      this._spaceTelemetry.machNumber = mach;
      const sos = Math.max(
        100,
        player.aero.speedOfSound || computeSpeedOfSound(player.aero.tempC ?? 15)
      );
      const rawTargetSpeed = mach * sos;
      let dx = 0;
      let dy = 0;
      let dz = -1;
      const sd = opts.speedDir;
      const hasExplicitDir =
        Boolean(sd) &&
        Number.isFinite(sd!.x) &&
        Number.isFinite(sd!.y) &&
        Number.isFinite(sd!.z);
      const hasHeat = typeof opts.heatFactor === 'number' && Number.isFinite(opts.heatFactor);
      const isSteepAuto = hasHeat && opts.heatFactor! > 0.58 && !hasExplicitDir;
      const isShallowHeat = hasHeat && opts.heatFactor! > 0 && opts.heatFactor! <= 0.45;
      const isShallowAuto = isShallowHeat && !hasExplicitDir;
      // Decouple visual Mach readout from injecting supersonic q into dense 900 m air:
      // STEEP uses 162 m/s (<= 165 m/s so chronos_dart/velvet_saucer/stardust stay strictly inside 4.0-5.8G with -58 m/s descent),
      // SHALLOW caps at 115 m/s (exact full speedRamp = 1.0 threshold) with vy = -4.5 m/s and exercises real density-compensated computeReentryForces(),
      // near-sonic low-heat collar tests (heat <= 0.01, M in [0.90, 1.25]) allow real supersonic speed up to 360 m/s,
      // and other regimes keep 155 m/s.
      const speedCap = isSteepAuto ? 162 : isShallowHeat ? 115 : 155;
      const targetSpeed =
        (opts.heatFactor ?? 0) <= 0.01 && mach >= 0.90 && mach <= 1.25
          ? Math.min(rawTargetSpeed, 360)
          : mach >= 1.0
            ? speedCap
            : Math.min(rawTargetSpeed, speedCap);
      if (hasExplicitDir) {
        const sLen = Math.hypot(sd!.x, sd!.y, sd!.z);
        if (sLen > 1e-4) {
          dx = sd!.x / sLen;
          dy = sd!.y / sLen;
          dz = sd!.z / sLen;
        }
      } else {
        const qx = player.quat.x;
        const qy = player.quat.y;
        const qz = player.quat.z;
        const qw = player.quat.w;
        const fx = -2 * (qx * qz + qw * qy);
        const fy = 2 * (qw * qx - qy * qz);
        const fz = -(1 - 2 * (qx * qx + qy * qy));
        const fLen = Math.hypot(fx, fy, fz);
        if (fLen > 1e-4) {
          dx = fx / fLen;
          dy = fy / fLen;
          dz = fz / fLen;
        }
        if (
          hasHeat &&
          opts.heatFactor! >= 0.15 &&
          (isShallowAuto || dy > -0.04 || (opts.heatFactor! <= 0.58 && dy * targetSpeed < -38))
        ) {
          // Apply a gentle negative vertical component so SHALLOW/OPTIMAL/STEEP reentry corridors engage,
          // and level out a previously steep dive when switching back down to OPTIMAL/SHALLOW heat.
          const targetVy = opts.heatFactor! > 0.58 ? -58 : isShallowAuto ? -4.5 : -14;
          const minDy = opts.heatFactor! > 0.58 ? -0.45 : -0.35;
          const maxDy = isShallowAuto ? -0.03 : -0.04;
          const desiredDy = clamp(targetVy / Math.max(60, targetSpeed), minDy, maxDy);
          const horizScale = Math.sqrt(Math.max(1e-4, 1 - desiredDy * desiredDy));
          const horizLen = Math.hypot(dx, dz);
          if (horizLen > 1e-4) {
            dx = (dx / horizLen) * horizScale;
            dz = (dz / horizLen) * horizScale;
          } else {
            dx = 0;
            dz = -horizScale;
          }
          dy = desiredDy;
        }
      }
      // Align nose pitch/yaw to the velocity vector to avoid stale alpha/beta spikes.
      const yawRad = Math.atan2(-dx, -dz);
      const pitchRad = Math.atan2(dy, Math.hypot(dx, dz));
      const alignedQuat = qMul(
        qFromAxisAngle({ x: 0, y: 1, z: 0 }, yawRad),
        qFromAxisAngle({ x: 1, y: 0, z: 0 }, pitchRad)
      );
      player.quat = alignedQuat;
      player.prevQuat = qClone(alignedQuat);
      player.omega.x = 0;
      player.omega.y = 0;
      player.omega.z = 0;
      player.vel.x = dx * targetSpeed;
      player.vel.y = dy * targetSpeed;
      player.vel.z = dz * targetSpeed;
      player.aero.airspeed = targetSpeed;
    }
    if (typeof opts.vhfBlackout === 'boolean') {
      this._reentryTestHasVhf = true;
      this._reentryTestVhf = opts.vhfBlackout;
      this.vhfBlackoutState.blackoutActive = opts.vhfBlackout;
      this.vhfBlackoutState.signalStrength = opts.vhfBlackout ? 0 : 1;
    }
  }

  public getNearestInteractable(): Readonly<NearestInteractableResult> {
    if (this.vehicleMode === 'on_foot') {
      findNearestInteractable(
        this._nearestInteractableOut,
        this.worldInteractables,
        this.onFootState.pos,
        undefined,
        undefined,
        this.onFootState.activeTool
      );
    }
    return this._nearestInteractableOut;
  }

  public getDiscoveredSecrets(): ReadonlySet<string> {
    return this.discoveredSecrets;
  }

  public setDiscoveredSecrets(ids: Iterable<string>): void {
    this.discoveredSecrets.clear();
    for (const id of ids) {
      if (typeof id === 'string' && id.length > 0) {
        this.discoveredSecrets.add(id);
      }
    }
  }

  public setFirstPersonOnFoot(enabled: boolean): void {
    this.firstPersonOnFoot = Boolean(enabled);
    this.onFootState.firstPerson = this.firstPersonOnFoot;
  }

  public setComfortRoll(enabled: boolean): void {
    this.comfortRoll = Boolean(enabled);
    this.onFootState.comfortRoll = this.comfortRoll;
  }

  public setOnFootInput(input: Partial<OnFootControlInputExt>): void {
    if (input.forward !== undefined) this._onFootInput.forward = Boolean(input.forward);
    if (input.back !== undefined) this._onFootInput.back = Boolean(input.back);
    if (input.left !== undefined) this._onFootInput.left = Boolean(input.left);
    if (input.right !== undefined) this._onFootInput.right = Boolean(input.right);
    if (input.jump !== undefined) this._onFootInput.jump = Boolean(input.jump);
    if (input.crouchOrSlide !== undefined) this._onFootInput.crouchOrSlide = Boolean(input.crouchOrSlide);
    if (input.sprint !== undefined) this._onFootInput.sprint = Boolean(input.sprint);
    if (input.quickTurn !== undefined) this._onFootInput.quickTurn = Boolean(input.quickTurn);
    if (input.interact !== undefined) this._onFootInput.interact = Boolean(input.interact);
    if (input.scanner !== undefined) this._onFootInput.scanner = Boolean(input.scanner);
    if (input.grapple !== undefined) this._onFootInput.grapple = Boolean(input.grapple);
    if (input.cameraToggle !== undefined) this._onFootInput.cameraToggle = Boolean(input.cameraToggle);
    if (typeof input.lookYawDelta === 'number' && Number.isFinite(input.lookYawDelta)) {
      this._onFootInput.lookYawDelta += input.lookYawDelta;
    }
    if (typeof input.lookPitchDelta === 'number' && Number.isFinite(input.lookPitchDelta)) {
      this._onFootInput.lookPitchDelta += input.lookPitchDelta;
    }
    if (input.moveX !== undefined && Number.isFinite(input.moveX)) {
      this._onFootInput.moveX = clamp(input.moveX, -1, 1);
    }
    if (input.moveZ !== undefined && Number.isFinite(input.moveZ)) {
      this._onFootInput.moveZ = clamp(input.moveZ, -1, 1);
    }
    if (typeof input.toolCycleDelta === 'number' && Number.isFinite(input.toolCycleDelta)) {
      this._onFootInput.toolCycleDelta = (this._onFootInput.toolCycleDelta ?? 0) + input.toolCycleDelta;
    }
    if (input.toolCancel !== undefined) {
      this._onFootInput.toolCancel = Boolean(input.toolCancel);
    }
    if (input.toolSelect !== undefined) {
      this._onFootInput.toolSelect = input.toolSelect;
    }
  }

  public getLocomotionVisorTelemetry(): Readonly<LocomotionVisorTelemetryExt> {
    const out = this._visorTelemetry as LocomotionVisorTelemetryExt;
    const player = this.getPlayer();
    const seq = player ? this.skillSequences.get(player.id) : undefined;
    const ofs = this.onFootState;
    out.mode = this.vehicleMode;
    out.cameraMode =
      this.vehicleMode === 'on_foot' && this.firstPersonOnFoot ? 'first_person' : 'chase';

    let speedMps = 0;
    let yawRad = ofs.yaw;
    let elevationM = ofs.pos.y;
    if (this.vehicleMode === 'on_foot') {
      speedMps = Math.hypot(ofs.vel.x, ofs.vel.y, ofs.vel.z);
    } else if (this.vehicleMode === 'hoverboard') {
      speedMps = Math.hypot(this.hoverboard.vel.x, this.hoverboard.vel.y, this.hoverboard.vel.z);
      yawRad = this.hoverboard.yaw;
      elevationM = this.hoverboard.pos.y;
    } else if (this.vehicleMode === 'windsurf') {
      speedMps = Math.hypot(this.windsurf.vel.x, this.windsurf.vel.y, this.windsurf.vel.z);
      yawRad = this.windsurf.headingRad;
      elevationM = this.windsurf.pos.y;
    } else if (player) {
      speedMps = player.aero.airspeed;
      elevationM = player.pos.y;
      const axes = bodyAxes(player.quat);
      yawRad = Math.atan2(-axes.forward.x, -axes.forward.z);
    }

    const rawDeg = ((-yawRad * 180) / Math.PI) % 360;
    out.speedMps = Number.isFinite(speedMps) ? speedMps : 0;
    out.flowMeter = ofs.flowMeter;
    out.flowSpeed = ofs.flowSpeed;
    out.chainRank = seq ? seq.chainRank : ofs.chainRank;
    out.chainTimer = seq ? seq.chainTimer : ofs.chainTimer;
    out.parkourVerb = ofs.parkourVerb;
    out.surfaceKind = ofs.surfaceKind;
    out.grounded = ofs.grounded;
    out.wading = ofs.wading;
    out.swimming = ofs.swimming;
    out.hydroSkipping = ofs.hydroSkipping;
    out.wallRunSide = ofs.wallRunSide;
    out.activeTool = ofs.activeTool;
    out.stamina = ofs.stamina;
    out.heatLoad = ofs.heatLoad;
    out.frostLoad = ofs.frostLoad;
    out.breathRateHz = ofs.breathRateHz;
    out.heartRateBpm = ofs.heartRateBpm;
    out.firstPerson = this.firstPersonOnFoot;
    out.comfortRoll = this.comfortRoll;
    out.headingDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
    out.elevationM = Number.isFinite(elevationM) ? elevationM : 0;
    out.waterDepthM = ofs.waterDepth;
    // Strictly anti-spoiler: expose active tool pulse radius, never exact secret distance.
    out.scannerRangeM = this.journeymanTools.scannerRadiusM;
    const near = this._nearestInteractableOut;
    const nearActionable = near.found && near.canInteract;
    out.requiredToolMissing = nearActionable ? near.requiredToolMissing : false;
    out.requiredToolHint = nearActionable ? near.requiredToolHint : '';
    out.holdProgress = near.found ? near.holdProgress : 0;
    out.interactPrompt = nearActionable
      ? getInteractablePromptText(near)
      : this._toolOut.activePrompt;
    out.verbLabel = PARKOUR_VERB_LABELS[ofs.parkourVerb] ?? '';
    out.sequenceLabel = seq && seq.sequenceFlashTimer > 0 ? seq.lastSequence : '';
    out.sequenceTiming = seq && seq.timingGradeTimer > 0 ? seq.timingGrade : '';
    out.worldAuroraFactor =
      this.climate.config.auroraIntensity ??
      (this.climate.config.id === 'polar_aurora' ? 0.94 : 0);
    return out;
  }

  /**
   * Snap and activate either amphibious speeder cleanly above land, dock, or open water
   * without sinking or beach-blocking. When `hotSwap` is supplied with `preserveFlow: true`,
   * retains 90% of horizontal velocity (capped at 38 m/s hoverboard / 34 m/s windsurf),
   * carries active speeder trick combos across swaps, and chains `KINETIC TRANSFER` flow.
   */
  public deploySpeeder(
    kind: SpeederKind,
    pos?: Vec3,
    yaw?: number,
    hotSwap?: SpeederHotSwapOptions
  ): void {
    const player = this.getPlayer();
    const x =
      pos && Number.isFinite(pos.x)
        ? pos.x
        : player && Number.isFinite(player.pos.x)
          ? player.pos.x
          : 0;
    const z =
      pos && Number.isFinite(pos.z)
        ? pos.z
        : player && Number.isFinite(player.pos.z)
          ? player.pos.z
          : 0;

    let targetYaw = 0;
    if (yaw !== undefined && Number.isFinite(yaw)) {
      targetYaw = yaw;
    } else if (player) {
      const axes = bodyAxes(player.quat);
      if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
        targetYaw = Math.atan2(-axes.forward.x, -axes.forward.z);
      }
    }

    const prevSpeeder =
      hotSwap && (hotSwap.fromMode === 'hoverboard' || hotSwap.fromMode === 'windsurf')
        ? hotSwap.fromMode === 'hoverboard'
          ? this.hoverboard
          : this.windsurf
        : null;
    const carryCombo = prevSpeeder ? prevSpeeder.trickCombo : 0;
    const carryTimer = prevSpeeder ? prevSpeeder.trickTimer : 0;
    const carryLabel = prevSpeeder ? prevSpeeder.trickLabel : '';

    const surf = sampleSurfaceMaterial(
      this.terrain.config.biome,
      this.terrain,
      this.climate.config,
      this.landingDocks,
      x,
      z,
      this.simTime,
      this._surfaceSample
    );
    const refY =
      pos && Number.isFinite(pos.y)
        ? pos.y
        : hotSwap?.fromMode === 'hoverboard'
          ? this.hoverboard.pos.y
          : hotSwap?.fromMode === 'windsurf'
            ? this.windsurf.pos.y
            : player && Number.isFinite(player.pos.y)
              ? player.pos.y
              : surf.effectiveSurfaceY;
    const supportDeck = this.findSupportingParkourPieceAt(x, refY, z, undefined, 2.0);
    if (supportDeck) {
      const deckTopY = this._supportDeckTopY;
      surf.kind = mapParkourMaterialToSurfaceKind(supportDeck.materialTag);
      surf.groundHeight = deckTopY;
      surf.effectiveSurfaceY = deckTopY;
      surf.waterHeight = Math.min(surf.waterHeight, deckTopY);
      surf.isOverWater = false;
      surf.normal.x = 0;
      surf.normal.y = 1;
      surf.normal.z = 0;
    }

    let outVx = 0;
    let outVz = 0;
    let retainedSpeed = 0;
    if (hotSwap && hotSwap.preserveFlow) {
      const inVx = Number.isFinite(hotSwap.vel.x) ? hotSwap.vel.x : 0;
      const inVz = Number.isFinite(hotSwap.vel.z) ? hotSwap.vel.z : 0;
      const inHoriz = Math.hypot(inVx, inVz);
      if (inHoriz > 1e-4) {
        const maxSpeed = kind === 'hoverboard' ? 38 : 34;
        retainedSpeed = Math.min(inHoriz * 0.90, maxSpeed);
        const fwdX = -Math.sin(targetYaw);
        const fwdZ = -Math.cos(targetYaw);
        const dot = inVx * fwdX + inVz * fwdZ;
        if (dot >= 0) {
          outVx = (inVx / inHoriz) * retainedSpeed;
          outVz = (inVz / inHoriz) * retainedSpeed;
        } else {
          outVx = fwdX * retainedSpeed;
          outVz = fwdZ * retainedSpeed;
        }
      }
    }

    const rideFloor = speederFloorY(this.terrain, x, z, surf.effectiveSurfaceY);
    if (kind === 'hoverboard') {
      const hoverClearance = surf.isOverWater ? 0.92 : 0.85;
      const hb = this.hoverboard;
      hb.pos.x = x;
      hb.pos.y = rideFloor + hoverClearance;
      hb.pos.z = z;
      hb.vel.x = outVx;
      hb.vel.y = 0;
      hb.vel.z = outVz;
      hb.yaw = targetYaw;
      hb.pitch = 0;
      hb.roll = 0;
      hb.hoverHeightM = hoverClearance;
      hb.grounded = true;
      hb.airtimeSec = 0;
      hb.airGrab = false;
      hb.carveAngle = 0;
      hb.charge = 0;
      hb.trickCombo = 0;
      hb.trickTimer = 0;
      hb.trickLabel = '';
      hb.trickTriggeredThisTick = false;
      hb.surfaceKind = surf.kind;
      hb.isOverWater = surf.isOverWater;
      hb.shoreBlend = surf.shoreTransitionBlend;
      hb.boostLevel = 0;
      hb.boostCharge = 1.0;
      hb.active = true;
      hb.jumpCooldown = 0;
      hb.lastRampId = '';
      hb.sprayIntensity = 0;
      this.windsurf.active = false;
      this.onFootState.active = false;
      this.vehicleMode = 'hoverboard';
      this.prevExteriorMode = 'hoverboard';
      this._lastSpeederTrickLabel = '';
      this.snapSpeederPrevPose('hoverboard');
    } else {
      const waterClearance = surf.isOverWater ? 0.14 : 0.18;
      const onWater = surf.waterHeight > -900 && surf.isOverWater && surf.kind !== 'dock';
      const ws = createWindsurfState(
        { x, y: rideFloor + waterClearance, z },
        targetYaw
      );
      ws.vel.x = outVx;
      ws.vel.y = 0;
      ws.vel.z = outVz;
      ws.surfaceKind = surf.kind;
      ws.isOverWater = onWater;
      ws.shoreBlend = surf.shoreTransitionBlend;
      ws.foilDeploy = onWater ? 1 : 0;
      ws.landSkateDeploy = onWater ? 0 : 1;
      ws.foilHeightM = 0;
      ws.foiling = false;
      ws.active = true;
      this.windsurf = ws;
      this.hoverboard.active = false;
      this.onFootState.active = false;
      this.vehicleMode = 'windsurf';
      this.prevExteriorMode = 'windsurf';
      this._lastSpeederTrickLabel = '';
      this.snapSpeederPrevPose('windsurf');
    }

    if (hotSwap && hotSwap.preserveFlow) {
      this.applyTransferFlowChain(hotSwap.fromMode, kind, retainedSpeed);
      const seq = player ? this.skillSequences.get(player.id) : undefined;
      const minRank = seq && seq.chainRank > 0 ? Math.min(5, seq.chainRank) : 0;
      const minTimer = seq && seq.chainRank > 0 ? seq.chainTimer : 0;
      const mergedCombo = Math.min(5, Math.max(carryCombo, minRank));
      const mergedTimer = Math.max(carryTimer, minTimer);
      if (kind === 'hoverboard') {
        this.hoverboard.trickCombo = mergedCombo;
        this.hoverboard.trickTimer = mergedTimer;
        if (carryCombo > 0 && carryLabel) this.hoverboard.trickLabel = carryLabel;
      } else {
        this.windsurf.trickCombo = mergedCombo;
        this.windsurf.trickTimer = mergedTimer;
        if (carryCombo > 0 && carryLabel) this.windsurf.trickLabel = carryLabel;
      }
    }
  }

  /**
   * Hold the player aircraft safely parked on land, dock, or floating over water while
   * riding speeders or playing boarding transitions.
   */
  public parkPlayerCraftAt(pos: Vec3, yaw: number, onWater: boolean): void {
    const px = Number.isFinite(pos.x) ? pos.x : 0;
    const py = Number.isFinite(pos.y) ? pos.y : 0;
    const pz = Number.isFinite(pos.z) ? pos.z : 0;
    const safeYaw = Number.isFinite(yaw) ? yaw : 0;

    this._parkedCraftPos.x = px;
    this._parkedCraftPos.y = py;
    this._parkedCraftPos.z = pz;
    this._parkedCraftYaw = safeYaw;
    this._parkedOnWater = Boolean(onWater);
    this._craftParked = true;

    const player = this.getPlayer();
    if (player) {
      player.pos.x = px;
      player.pos.y = py;
      player.pos.z = pz;
      player.prevPos.x = px;
      player.prevPos.y = py;
      player.prevPos.z = pz;
      player.vel.x = 0;
      player.vel.y = 0;
      player.vel.z = 0;
      player.omega.x = 0;
      player.omega.y = 0;
      player.omega.z = 0;
      const q = qFromAxisAngle({ x: 0, y: 1, z: 0 }, safeYaw);
      player.quat.x = q.x;
      player.quat.y = q.y;
      player.quat.z = q.z;
      player.quat.w = q.w;
      player.prevQuat.x = q.x;
      player.prevQuat.y = q.y;
      player.prevQuat.z = q.z;
      player.prevQuat.w = q.w;
      player.aero.terrainProximityWarn = false;
      player.aero.glocActive = false;
      player.aero.surfaceWakeIntensity = 0;
      player.aero.surfaceWakeKind = 'none';
      player.aero.downwashSpeedMs = 0;
      player.aero.condensationIntensity = 0;
      player.aero.airspeed = 0;
      if (player.flowSample) {
        player.flowSample.density = Math.max(0.5, this.gravity.system.seaLevelDensity ?? 1.225);
      }
    }
  }

  /**
   * Step the active amphibious speeder (`hoverboard` or `windsurf`) in place (zero-GC),
   * check speeder course prop triggers, and feed boost/combo/tricks into `skillSequences`.
   */
  public stepSpeeder(
    input: SpeederControlInput,
    dt: number
  ): { propHits: number; lastPropKind: string | null } {
    this._speederStepResult.propHits = 0;
    this._speederStepResult.lastPropKind = null;

    if (this.vehicleMode !== 'hoverboard' && this.vehicleMode !== 'windsurf') {
      return this._speederStepResult;
    }
    if (!Number.isFinite(dt) || dt <= 0) {
      return this._speederStepResult;
    }
    const safeDt = dt > 0.05 ? 0.05 : dt;

    // Decay active skill-sequence timers and clear one-tick flags even on idle speeder ticks
    const player = this.getPlayer();
    if (player) {
      const activeSeq = this.skillSequences.get(player.id);
      if (activeSeq) {
        activeSeq.triggeredThisTick = false;
        activeSeq.boostGrant = 0;
        activeSeq.speedPreserveImpulse = 0;
        activeSeq.sequenceFlashTimer = Math.max(0, activeSeq.sequenceFlashTimer - safeDt);
        activeSeq.crispnessBoost = Math.max(0, activeSeq.crispnessBoost - safeDt * 0.28);
        activeSeq.fovKickTarget = Math.max(0, activeSeq.fovKickTarget - safeDt * 1.4);
        if (activeSeq.timingGradeTimer > 0) {
          activeSeq.timingGradeTimer = Math.max(0, activeSeq.timingGradeTimer - safeDt);
          if (activeSeq.timingGradeTimer === 0) {
            activeSeq.timingGrade = '';
          }
        }
        if (activeSeq.chainTimer > 0) {
          activeSeq.chainTimer = Math.max(0, activeSeq.chainTimer - safeDt);
          if (activeSeq.chainTimer === 0) {
            activeSeq.chainRank = 0;
            this._lastSpeederTrickLabel = '';
          }
        }
        player.aero.flowChainRank = activeSeq.chainRank;
        player.aero.flowChainTimer = activeSeq.chainTimer;
        player.aero.timingGrade = activeSeq.timingGrade;
      }
    }

    // Stay in lockstep with step() when called together, or advance locally in standalone loops.
    if (this.tickCount !== this._lastSpeederSimTick) {
      this._speederClock = this.simTime;
      this._lastSpeederSimTick = this.tickCount;
    } else {
      this._speederClock += safeDt;
    }
    const speederTime = this._speederClock;

    let activePos: Vec3;
    let activeVel: Vec3;
    let activeCombo: number;
    let trickTriggered: boolean;
    let prevHoverCharge = 0;

    if (this.vehicleMode === 'hoverboard') {
      this.snapSpeederPrevPose('hoverboard');
      this._speederPrevPos.x = this.hoverboard.pos.x;
      this._speederPrevPos.y = this.hoverboard.pos.y;
      this._speederPrevPos.z = this.hoverboard.pos.z;
      prevHoverCharge = this.hoverboard.charge;

      this._hoverboardCtx.biome = this.terrain.config.biome;
      this._hoverboardCtx.climate = this.climate.config;
      this._hoverboardCtx.docks = this.landingDocks;
      this._hoverboardCtx.gravityY = this.gravity.system.surfaceGravity;
      stepHoverboardDynamics(this.hoverboard, input, this._hoverboardCtx, safeDt, speederTime);

      activePos = this.hoverboard.pos;
      activeVel = this.hoverboard.vel;
      activeCombo = this.hoverboard.trickCombo;
      trickTriggered = this.hoverboard.trickTriggeredThisTick;
    } else {
      this.snapSpeederPrevPose('windsurf');
      this._speederPrevPos.x = this.windsurf.pos.x;
      this._speederPrevPos.y = this.windsurf.pos.y;
      this._speederPrevPos.z = this.windsurf.pos.z;

      this._windsurfCtx.biome = this.terrain.config.biome;
      this._windsurfCtx.climate = this.climate.config;
      this._windsurfCtx.docks = this.landingDocks;
      this._windsurfCtx.gravityY = this.gravity.system.surfaceGravity;
      stepWindsurfDynamics(this.windsurf, input, this._windsurfCtx, safeDt, speederTime);

      activePos = this.windsurf.pos;
      activeVel = this.windsurf.vel;
      activeCombo = this.windsurf.trickCombo;
      trickTriggered = this.windsurf.trickTriggeredThisTick;
    }

    const board = this.vehicleMode === 'hoverboard' ? this.hoverboard : this.windsurf;
    const yaw = 'yaw' in board ? board.yaw : board.headingRad;
    if (this.boardContacts.resolve(
      this.parkourPhysicsPieces, this._speederPrevPos, activePos, activeVel, yaw, safeDt
    )) {
      const floor = sampleFootingHeight(this.terrain, this.landingDocks, activePos.x, activePos.z);
      activePos.y = Math.max(activePos.y, floor + (this.vehicleMode === 'hoverboard' ? 0.38 : 0.12));
      if (this.vehicleMode === 'hoverboard') this.hoverboard.yaw += this.boardContacts.turn;
      else redirectWindsurf(this.windsurf, this.boardContacts.turn);
    }

    const supportDeck = this.findSupportingParkourPieceAt(activePos.x, activePos.y, activePos.z, 1.8, 0.85);
    if (supportDeck) {
      const deckTopY = this._supportDeckTopY;
      const deckKind = mapParkourMaterialToSurfaceKind(supportDeck.materialTag);
      if (this.vehicleMode === 'hoverboard') {
        const minDeckY = deckTopY + 0.74;
        if (this.hoverboard.pos.y <= minDeckY + 0.12) {
          this.hoverboard.pos.y = minDeckY;
          if (this.hoverboard.vel.y < 0) this.hoverboard.vel.y = 0;
          this.hoverboard.hoverHeightM = 0.74;
          this.hoverboard.grounded = true;
          this.hoverboard.airtimeSec = 0;
        }
        this.hoverboard.surfaceKind = deckKind;
        this.hoverboard.isOverWater = false;
        this.hoverboard.shoreBlend = 0;
      } else {
        const minDeckY = deckTopY + 0.18;
        if (this.windsurf.pos.y <= minDeckY + 0.12) {
          this.windsurf.pos.y = minDeckY;
          if (this.windsurf.vel.y < 0) this.windsurf.vel.y = 0;
          this.windsurf.foilDeploy = 0;
          this.windsurf.landSkateDeploy = 1;
          this.windsurf.foiling = false;
          this.windsurf.foilHeightM = 0;
        }
        this.windsurf.surfaceKind = deckKind;
        this.windsurf.isOverWater = false;
        this.windsurf.shoreBlend = 0;
      }
    }

    const speed = Math.hypot(activeVel.x, activeVel.y, activeVel.z);
    const hit = this.propRuntime.checkTrigger(
      activePos,
      this._speederPrevPos,
      speed,
      speederTime
    );

    if (hit !== null) {
      this._propHitCount += 1;
      this._lastPropHitActive = true;
      this._lastPropHit.id = hit.id;
      this._lastPropHit.kind = hit.kind;
      this._lastPropHit.boostGrant = hit.boostGrant;
      this._lastPropHit.label = hit.label;
      this._lastPropHit.accentHex = hit.accentHex;
      this._speederStepResult.propHits = 1;
      this._speederStepResult.lastPropKind = hit.kind;

      if (this.vehicleMode === 'hoverboard') {
        this.hoverboard.boostCharge = clamp(this.hoverboard.boostCharge + hit.boostGrant, 0, 1);
        this.hoverboard.trickCombo =
          this.hoverboard.trickTimer > 0 ? Math.min(5, this.hoverboard.trickCombo + 1) : 1;
        this.hoverboard.trickTimer = Math.max(this.hoverboard.trickTimer, 2.8);
        this.hoverboard.trickLabel = hit.label;
        this.hoverboard.trickTriggeredThisTick = true;
        activeCombo = this.hoverboard.trickCombo;
      } else {
        this.windsurf.boostCharge = clamp(this.windsurf.boostCharge + hit.boostGrant, 0, 1);
        this.windsurf.trickCombo =
          this.windsurf.trickTimer > 0 ? Math.min(5, this.windsurf.trickCombo + 1) : 1;
        this.windsurf.trickTimer = Math.max(this.windsurf.trickTimer, 2.8);
        this.windsurf.trickLabel = hit.label;
        this.windsurf.trickTriggeredThisTick = true;
        activeCombo = this.windsurf.trickCombo;
      }
      trickTriggered = true;
    }

    if (!hit && !trickTriggered && this.boardContacts.carve) {
      board.trickLabel = 'WALL CARVE';
      board.trickCombo = board.trickTimer > 0 ? Math.min(5, board.trickCombo + 1) : 1;
      board.trickTimer = 2.8;
      board.boostCharge = clamp(board.boostCharge + 0.14, 0, 1);
      board.trickTriggeredThisTick = true;
      trickTriggered = true;
      activeCombo = board.trickCombo;
    }

    if (player && (hit !== null || trickTriggered)) {
      let seq = this.skillSequences.get(player.id);
      if (!seq) {
        seq = createSkillSequenceState();
        this.skillSequences.set(player.id, seq);
      }
      let seqId: SkillSequenceId = seq.lastSequence;
      if (hit !== null) {
        if (hit.kind === 'skim_rail') seqId = 'HYDRO-SKIM SLINGSHOT';
        else if (hit.kind === 'wind_pylon') seqId = 'WHIP-CARVE SNAP';
        else seqId = 'APEX THREAD';
      } else if (this.vehicleMode === 'windsurf' && board.trickLabel !== 'WALL CARVE') {
        seqId = 'HYDRO-SKIM SLINGSHOT';
      } else {
        seqId = 'WHIP-CARVE SNAP';
      }
      const manualPerfect =
        hit === null &&
        ((this.vehicleMode === 'hoverboard' &&
          this.hoverboard.trickLabel === 'CARVE SLINGSHOT' &&
          prevHoverCharge >= 0.92) ||
          (this.vehicleMode === 'windsurf' &&
            (this.windsurf.trickLabel === 'FOIL JIBE' ||
              this.windsurf.trickLabel === 'RAMP AIR') &&
            speed >= 26));
      const currentTrickLabel =
        this.vehicleMode === 'hoverboard' ? this.hoverboard.trickLabel : this.windsurf.trickLabel;
      const isDistinctManualTrick =
        hit === null &&
        currentTrickLabel !== '' &&
        currentTrickLabel !== this._lastSpeederTrickLabel;
      if (
        seq.chainTimer > 0 &&
        seq.chainRank >= activeCombo &&
        (hit !== null || isDistinctManualTrick)
      ) {
        seq.chainRank = Math.min(5, seq.chainRank + 1);
      } else {
        seq.chainRank = clamp(Math.max(seq.chainRank, activeCombo, 1), 1, 5);
      }
      this._lastSpeederTrickLabel = hit !== null ? '' : currentTrickLabel;
      seq.chainTimer = Math.max(seq.chainTimer, 4.5);
      seq.lastSequence = seqId;
      seq.timingGrade =
        (hit !== null && hit.kind === 'boost_gate') || manualPerfect ? 'PERFECT' : 'CLEAN';
      seq.timingGradeTimer = 4.2;
      seq.boostGrant = hit !== null ? hit.boostGrant : 0.14;
      seq.sequenceFlashTimer = Math.max(seq.sequenceFlashTimer, 0.85);
      seq.triggeredThisTick = true;
      player.aero.flowChainRank = seq.chainRank;
      player.aero.flowChainTimer = seq.chainTimer;
      player.aero.lastSkillSequence = seq.lastSequence;
      player.aero.timingGrade = seq.timingGrade;
    }

    this.evaluateSpeederDiscovery();

    return this._speederStepResult;
  }

  private recordDiscoveryFromClaim(fallbackPos: Vec3, fallbackMode: SecretClaimMode): boolean {
    const id = this._lastClaimResult.secretId;
    if (!this._lastClaimResult.claimed || !id) return false;
    const entry = this._lastClaimResult.entry;
    this.discoveredSecrets.add(id);
    const ev: DiscoveryEvent = {
      secretId: id,
      name: entry ? entry.name : id,
      worldId: this.getActiveWorldId(),
      claimMode: fallbackMode,
      pos: entry
        ? { x: entry.pos.x, y: entry.pos.y, z: entry.pos.z }
        : { x: fallbackPos.x, y: fallbackPos.y, z: fallbackPos.z },
      tick: this.tickCount,
      simTime: this.simTime,
    };
    this._lastDiscoveryEvent = ev;
    this._discoveryEvents.push(ev);
    this._wrongModeHint = null;
    return true;
  }

  private isExpeditionMode(): boolean {
    return Boolean(this.getPlayer()?.flight?.expedition);
  }

  private getSecretFilterSet(worldId: FlightWorld): ReadonlySet<string> {
    if (this.isExpeditionMode()) {
      return this.discoveredSecrets;
    }
    const filtered = this._scannerFilterSet;
    filtered.clear();
    for (const id of this.discoveredSecrets) {
      filtered.add(id);
    }
    const sites = getSecretsForWorld(worldId);
    for (let i = 0; i < sites.length; i++) {
      if (sites[i].requiresCrownPad) {
        filtered.add(sites[i].id);
      }
    }
    return filtered;
  }

  private findParkourPieceById(id: string): ResolvedParkourPiece | null {
    if (!id) return null;
    const pieces = this.parkourPhysicsPieces;
    for (let i = 0; i < pieces.length; i++) {
      if (pieces[i].id === id) return pieces[i];
    }
    return null;
  }

  /** Last supporting deck top Y computed by `findSupportingParkourPieceAt` (exact for multi-OBB pieces). */
  public getSupportDeckTopY(): number {
    return this._supportDeckTopY;
  }

  public findSupportingParkourPieceAt(
    x: number,
    y: number,
    z: number,
    maxAboveM?: number,
    belowTol = 0.85
  ): ResolvedParkourPiece | null {
    const pieces = this.parkourPhysicsPieces;
    const hasMaxAbove =
      typeof maxAboveM === 'number' && Number.isFinite(maxAboveM) && maxAboveM > 0.85;
    const safeBelowTol =
      typeof belowTol === 'number' && Number.isFinite(belowTol) && belowTol > 0 ? belowTol : 0.85;
    const aboveTol = hasMaxAbove ? maxAboveM! : 0.85;
    let bestBelow: ResolvedParkourPiece | null = null;
    let bestBelowDelta = Infinity;
    let bestBelowTopY = 0;
    let bestAny: ResolvedParkourPiece | null = null;
    let bestAnyDelta = Infinity;
    let bestAnyTopY = 0;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent' || p.kind === 'springboard') continue;
      if (p.extraObbs.length > 0) {
        for (let j = 0; j < p.extraObbs.length; j++) {
          const sub = p.extraObbs[j];
          const topY = sub.cy + sub.hy;
          const signed = y - topY;
          if (signed < -safeBelowTol || signed > aboveTol) continue;
          if (!isPointInsideParkourObbXZ(x, z, sub, 0.34)) continue;
          const dist = Math.abs(signed);
          if (hasMaxAbove && signed >= -0.15 && dist < bestBelowDelta) {
            bestBelow = p;
            bestBelowDelta = dist;
            bestBelowTopY = topY;
          }
          if (dist < bestAnyDelta) {
            bestAny = p;
            bestAnyDelta = dist;
            bestAnyTopY = topY;
          }
        }
      } else {
        const topY = p.kind === 'snow_cushion' ? snowSurfaceAt(p.obb, x, z) : p.obb.cy + p.obb.hy;
        const signed = y - topY;
        if (signed < -safeBelowTol || signed > aboveTol) continue;
        if (!isPointInsideParkourObbXZ(x, z, p.obb, 0.34)) continue;
        const dist = Math.abs(signed);
        if (hasMaxAbove && signed >= -0.15 && dist < bestBelowDelta) {
          bestBelow = p;
          bestBelowDelta = dist;
          bestBelowTopY = topY;
        }
        if (dist < bestAnyDelta) {
          bestAny = p;
          bestAnyDelta = dist;
          bestAnyTopY = topY;
        }
      }
    }
    if (bestBelow) {
      this._supportDeckTopY = bestBelowTopY;
      return bestBelow;
    }
    if (bestAny) {
      this._supportDeckTopY = bestAnyTopY;
      return bestAny;
    }
    return null;
  }

  private applyAirborneDeckSupport(
    x: number,
    y: number,
    z: number,
    ofs: OnFootState,
    activePiece: ResolvedParkourPiece | null,
    allowActivePieceFallback: boolean
  ): ResolvedParkourPiece | null {
    const deckBelow = this.findSupportingParkourPieceAt(x, y, z, 10.0);
    if (deckBelow) {
      const deckTopY = this._supportDeckTopY;
      const clampedTop = Math.min(y, deckTopY);
      if (deckTopY <= y + 0.85 && clampedTop >= ofs.groundHeight) {
        ofs.groundHeight = clampedTop;
        ofs.surfaceKind = mapParkourMaterialToSurfaceKind(deckBelow.materialTag);
        ofs.waterDepth = 0;
        ofs.wading = false;
        ofs.swimming = false;
        ofs.hydroSkipping = false;
        return deckBelow;
      }
    }
    if (allowActivePieceFallback && activePiece) {
      ofs.surfaceKind = mapParkourMaterialToSurfaceKind(activePiece.materialTag);
      ofs.waterDepth = 0;
      ofs.wading = false;
      ofs.swimming = false;
      ofs.hydroSkipping = false;
      if (activePiece.deckY > ofs.groundHeight) {
        ofs.groundHeight = Math.min(y, activePiece.deckY);
      }
      return activePiece;
    }
    return null;
  }

  /** Brace at the lip while floating. Keep lateral movement free to follow
   * the rim and allow a dive under it without catching from below. */
  private approachThinIce(ps: ParkourState, ofs: OnFootState, input: ParkourInput): void {
    const rim = this._iceLip;
    const ice = thinIceLipAt(ps.x, ps.y, ps.z, this.worldInteractables.thinIcePatches, rim);
    if (!ice) return;
    const facing = Math.sin(ps.yawRad) * rim.nx + Math.cos(ps.yawRad) * rim.nz;
    this._iceLipReady = rim.gap <= 1.32 && facing > .55 && thinIceSurfaceY(ice) - ps.y < 1.32
      && !input.downHeld && !input.quickTurnPressed && ps.ledgeCooldownTimer <= 0;
    if (this._iceLipReady && input.upHeld && input.moveForward > .25) {
      // Feed the normal ledge solver. Its hand placement, push-off and
      // contact release now follow the real fracture edge.
      this._iceMantle = ice;
      this._iceReachSec = 0;
      this._iceLipReady = false;
      ps.mode = 'ledge_hang';
      ps.grounded = false;
      ps.stateTimer = .06;
      ps.wallNormalX = rim.nx;
      ps.wallNormalZ = rim.nz;
      ps.wallSideSign = 0;
      ps.ledgeEntrySpeed = Math.hypot(ps.vx, ps.vz);
      ps.ledgeTargetX = rim.x - rim.nx * (CAPSULE_RADIUS + .35);
      ps.ledgeTargetZ = rim.z - rim.nz * (CAPSULE_RADIUS + .35);
      return;
    }
    const inward = (ps.x - ofs.pos.x) * rim.nx + (ps.z - ofs.pos.z) * rim.nz;
    if (inward > 0 && rim.gap - inward < 1.16) {
      // Never move a diver back out to the surface. Cancel only the
      // inward component of this step until the helmet clears the skirt.
      const stop = Math.min(inward, 1.16 - rim.gap + inward);
      ofs.pos.x += stop * rim.nx;
      ofs.pos.z += stop * rim.nz;
      const v = ofs.vel.x * rim.nx + ofs.vel.z * rim.nz;
      ofs.vel.x -= v * rim.nx;
      ofs.vel.z -= v * rim.nz;
    }
  }

  /** A prone swimmer braces a helmet's length from the rim. Let the
   * shoulders come forward and the hands take weight before the regular
   * ledge lift starts. This is the same committed pull as a dry mantle. */
  private reachIceLip(ps: ParkourState, po: ParkourStepOutput, dt: number): void {
    if (po.grounded) {
      ps.y = po.y = ps.ledgeTargetY - .02;
      return;
    }
    if (this._iceReachSec >= .25 || ps.mode !== 'ledge_mantle') return;
    const rim = this._iceLip;
    this._iceReachSec += dt;
    const t = this._iceReachSec;
    const forward = smoothstep(0, .25, t);
    const braceY = Math.max(ps.ledgeStartY, ps.ledgeTargetY - .86);
    ps.x = po.x = lerp(ps.ledgeStartX, rim.x + rim.nx * .51, forward);
    ps.z = po.z = lerp(ps.ledgeStartZ, rim.z + rim.nz * .51, forward);
    ps.y = po.y = lerp(ps.ledgeStartY, braceY, smoothstep(0, .21, t));
    po.contactLockL = po.contactLockR = .1 + .9 * smoothstep(.045, .195, t);
    ps.stateTimer = 0;
    ps.ledgeDuration = .55;
    if (t >= .25 - 1e-7) {
      this._iceReachSec = .25;
      ps.ledgeStartX = ps.x;
      ps.ledgeStartY = ps.y;
      ps.ledgeStartZ = ps.z;
    }
  }

  private applyThinIceSurfaceOverride(
    x: number,
    y: number,
    z: number,
    surf: SurfaceMaterialSample
  ): WorldInteractable | null {
    const patches = this.worldInteractables.thinIcePatches;
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i];
      if (!patch.active || patch.fractureState === 'ruptured') continue;
      const top = thinIceSurfaceY(patch);
      // A submerged swimmer can pass underneath without being pulled onto the floe.
      if (y >= top - .24 && y <= top + 2.2 && onThinIce(patch, x, z, .16)) {
        surf.kind = 'ice';
        surf.friction = 0.08;
        surf.dragCoeff = 0.011;
        surf.groundHeight = top;
        surf.effectiveSurfaceY = top;
        surf.waterHeight = Math.min(surf.waterHeight, top);
        surf.isOverWater = false;
        surf.normal.x = 0;
        surf.normal.y = 1;
        surf.normal.z = 0;
        return patch;
      }
    }
    return null;
  }

  private sampleFootSupportY(
    fx: number,
    fz: number,
    fallbackY: number,
    activePiece: ResolvedParkourPiece | null,
    activeThinIce: WorldInteractable | null
  ): number {
    if (activeThinIce && activeThinIce.fractureState !== 'ruptured') {
      // Keep the trailing foot level when the leading boot is over the edge.
      return thinIceSurfaceY(activeThinIce);
    }
    if (activePiece) {
      if (activePiece.extraObbs.length > 0) {
        for (let j = 0; j < activePiece.extraObbs.length; j++) {
          const sub = activePiece.extraObbs[j];
          if (isPointInsideParkourObbXZ(fx, fz, sub, 0.25)) {
            return sub.cy + sub.hy;
          }
        }
      } else if (activePiece.kind !== 'snow_cushion' && isPointInsideParkourObbXZ(fx, fz, activePiece.obb, 0.25)) {
        return activePiece.obb.cy + activePiece.obb.hy;
      }
    }
    const h = sampleFootingHeight(this.terrain, this.landingDocks, fx, fz);
    if (activePiece?.kind === 'snow_cushion') {
      return Math.max(h, snowSurfaceAt(activePiece.obb, fx, fz));
    }
    return Number.isFinite(h) ? h : fallbackY;
  }

  private evaluateSpeederDiscovery(): void {
    const worldId = this.getActiveWorldId();
    const secretFilter = this.getSecretFilterSet(worldId);
    const includeOuterFrontier = this.terrain.extended;
    if (this.vehicleMode === 'hoverboard') {
      const hb = this.hoverboard;
      evaluateHarmonicScanner(this.scannerOut, hb.pos, hb.yaw, worldId, secretFilter, includeOuterFrontier);
      const cCtx = this._secretClaimCtx;
      cCtx.worldId = worldId;
      cCtx.pos = hb.pos;
      cCtx.activeMode = 'hoverboard';
      const groundH = this.terrain.heightAt(hb.pos.x, hb.pos.z);
      const waterH = this.terrain.waterHeightAt(hb.pos.x, hb.pos.z);
      const effY = waterH > -900 && waterH > groundH ? waterH : groundH;
      cCtx.aglM = Math.max(0, hb.pos.y - effY);
      cCtx.waterDepthM = waterH > -900 ? Math.max(0, waterH - groundH) : 0;
      cCtx.discoveredSet = secretFilter;
      cCtx.includeOuterFrontier = includeOuterFrontier;
      checkSecretDiscoveryClaim(cCtx, this._lastClaimResult);
      if (!this.recordDiscoveryFromClaim(hb.pos, 'hoverboard')) {
        this._wrongModeHint = this._lastClaimResult.wrongModeHint;
      }
    } else if (this.vehicleMode === 'windsurf') {
      const ws = this.windsurf;
      evaluateHarmonicScanner(this.scannerOut, ws.pos, ws.headingRad, worldId, secretFilter, includeOuterFrontier);
      const cCtx = this._secretClaimCtx;
      cCtx.worldId = worldId;
      cCtx.pos = ws.pos;
      cCtx.activeMode = 'windsurf';
      const groundH = this.terrain.heightAt(ws.pos.x, ws.pos.z);
      const waterH = this.terrain.waterHeightAt(ws.pos.x, ws.pos.z);
      const effY = waterH > -900 && waterH > groundH ? waterH : groundH;
      cCtx.aglM = Math.max(0, ws.pos.y - effY);
      cCtx.waterDepthM = waterH > -900 ? Math.max(0, waterH - groundH) : 0;
      cCtx.discoveredSet = secretFilter;
      cCtx.includeOuterFrontier = includeOuterFrontier;
      checkSecretDiscoveryClaim(cCtx, this._lastClaimResult);
      if (!this.recordDiscoveryFromClaim(ws.pos, 'windsurf')) {
        this._wrongModeHint = this._lastClaimResult.wrongModeHint;
      }
    }
  }

  private getOrCreateSkillSequence(craftId: string): SkillSequenceState {
    let seq = this.skillSequences.get(craftId);
    if (!seq) {
      seq = createSkillSequenceState();
      this.skillSequences.set(craftId, seq);
    }
    return seq;
  }

  private syncUnifiedChainTelemetry(player: AircraftState | undefined, seq: SkillSequenceState): void {
    this.onFootState.chainRank = seq.chainRank;
    this.onFootState.chainTimer = seq.chainTimer;
    if (!player) return;
    player.aero.flowChainRank = seq.chainRank;
    player.aero.flowChainTimer = seq.chainTimer;
    player.aero.lastSkillSequence = seq.lastSequence;
    player.aero.timingGrade = seq.timingGrade;
    const flight = flightOf(player);
    flight.flowChain = seq.chainRank;
    flight.flowSequenceLabel = seq.lastSequence;
  }

  private applyTransferFlowChain(
    fromMode: VehicleMode,
    toMode: VehicleMode,
    srcSpeed: number
  ): void {
    const player = this.getPlayer();
    if (!player) return;
    if (fromMode === toMode && srcSpeed <= 1.0) return;
    const seq = this.getOrCreateSkillSequence(player.id);
    if (srcSpeed > 1.0) {
      recordExternalSequence(seq, 'KINETIC TRANSFER', 'PERFECT', 0.22, 0.22, 0.8, 2.4);
    } else if (seq.chainRank > 0) {
      preserveChainForTransfer(seq, MIN_TRANSFER_CHAIN_WINDOW_SEC);
    }
    this.syncUnifiedChainTelemetry(player, seq);
  }

  /**
   * Kinetic hot-dismount into on-foot mode retaining >= 85% velocity and preserving
   * the unified x1..x5 flow chain (chainTimer >= 6.0 s).
   */
  public deployOnFoot(input?: DeployOnFootOptions): void {
    const player = this.getPlayer();
    const prevMode = this.vehicleMode;
    let srcX = 0;
    let srcY = 0;
    let srcZ = 0;
    let srcVx = 0;
    let srcVy = 0;
    let srcVz = 0;
    let srcYaw = 0;

    if (prevMode === 'aircraft' && player) {
      srcX = player.pos.x;
      srcY = player.pos.y;
      srcZ = player.pos.z;
      srcVx = player.vel.x;
      srcVy = player.vel.y;
      srcVz = player.vel.z;
      const axes = bodyAxes(player.quat);
      if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
        srcYaw = Math.atan2(-axes.forward.x, -axes.forward.z);
      }
    } else if (prevMode === 'hoverboard') {
      srcX = this.hoverboard.pos.x;
      srcY = this.hoverboard.pos.y;
      srcZ = this.hoverboard.pos.z;
      srcVx = this.hoverboard.vel.x;
      srcVy = this.hoverboard.vel.y;
      srcVz = this.hoverboard.vel.z;
      srcYaw = this.hoverboard.yaw;
    } else if (prevMode === 'windsurf') {
      srcX = this.windsurf.pos.x;
      srcY = this.windsurf.pos.y;
      srcZ = this.windsurf.pos.z;
      srcVx = this.windsurf.vel.x;
      srcVy = this.windsurf.vel.y;
      srcVz = this.windsurf.vel.z;
      srcYaw = this.windsurf.headingRad;
    } else {
      srcX = this.onFootState.pos.x;
      srcY = this.onFootState.pos.y;
      srcZ = this.onFootState.pos.z;
      srcVx = this.onFootState.vel.x;
      srcVy = this.onFootState.vel.y;
      srcVz = this.onFootState.vel.z;
      srcYaw = this.onFootState.yaw;
    }

    if (input?.pos) {
      if (Number.isFinite(input.pos.x)) srcX = input.pos.x;
      if (Number.isFinite(input.pos.y)) srcY = input.pos.y;
      if (Number.isFinite(input.pos.z)) srcZ = input.pos.z;
    }
    if (input?.vel) {
      if (Number.isFinite(input.vel.x)) srcVx = input.vel.x;
      if (Number.isFinite(input.vel.y)) srcVy = input.vel.y;
      if (Number.isFinite(input.vel.z)) srcVz = input.vel.z;
    }
    if (input?.yaw !== undefined && Number.isFinite(input.yaw)) {
      srcYaw = input.yaw;
    }

    const retention = clamp(
      input?.momentumRetention !== undefined && Number.isFinite(input.momentumRetention)
        ? input.momentumRetention
        : HOT_SWAP_MOMENTUM_RETENTION,
      0.85,
      1.0
    );
    const srcSpeed = Math.hypot(srcVx, srcVy, srcVz);

    const surf = sampleSurfaceMaterial(
      this.terrain.config.biome,
      this.terrain,
      this.climate.config,
      this.landingDocks,
      srcX,
      srcZ,
      this.simTime,
      this._surfaceSample
    );
    const supportThinIce = this.applyThinIceSurfaceOverride(srcX, srcY, srcZ, surf);
    const supportDeck = supportThinIce
      ? null
      : this.findSupportingParkourPieceAt(srcX, srcY, srcZ, undefined, 2.0);
    if (supportDeck) {
      const deckTopY = this._supportDeckTopY;
      surf.kind = mapParkourMaterialToSurfaceKind(supportDeck.materialTag);
      surf.groundHeight = deckTopY;
      surf.effectiveSurfaceY = deckTopY;
      surf.waterHeight = Math.min(surf.waterHeight, deckTopY);
      surf.isOverWater = false;
      surf.normal.x = 0;
      surf.normal.y = 1;
      surf.normal.z = 0;
    }

    const waterDepth = Math.max(0, surf.waterHeight - surf.groundHeight);
    const aglBeforeDismount = Math.max(0, srcY - surf.effectiveSurfaceY);
    let spawnY = srcY;
    let grounded = false;
    if (supportDeck) {
      spawnY = this._supportDeckTopY;
      grounded = true;
    } else if (spawnY < surf.groundHeight) {
      spawnY = surf.groundHeight;
      grounded = waterDepth < 1.15;
    } else if (Math.abs(spawnY - surf.effectiveSurfaceY) <= 2.5 && Math.abs(srcVy) < 1.5) {
      spawnY = surf.effectiveSurfaceY;
      grounded = waterDepth < 1.15;
    }

    let outVx = srcVx * retention;
    let outVy = srcVy * retention;
    let outVz = srcVz * retention;
    if (prevMode === 'aircraft' && !input?.vel && aglBeforeDismount > 4.5) {
      const outHoriz = Math.hypot(outVx, outVz);
      if (outHoriz > 14) {
        const scale = 14 / outHoriz;
        outVx *= scale;
        outVz *= scale;
      }
    }

    if (prevMode === 'aircraft' && player && !input?.preserveParkedCraftPos) {
      this._parkedCraftPos.x = srcX;
      this._parkedCraftPos.y = Math.max(srcY, surf.groundHeight + 0.5);
      this._parkedCraftPos.z = srcZ;
      this.parkPlayerCraftAt(this._parkedCraftPos, srcYaw, surf.isOverWater);
    }

    const ofs = this.onFootState;
    ofs.pos.x = srcX;
    ofs.pos.y = spawnY;
    ofs.pos.z = srcZ;
    ofs.prevPos.x = srcX;
    ofs.prevPos.y = spawnY;
    ofs.prevPos.z = srcZ;
    ofs.vel.x = outVx;
    ofs.vel.y = outVy;
    ofs.vel.z = outVz;
    ofs.yaw = srcYaw;
    ofs.prevYaw = srcYaw;
    ofs.pitch = 0;
    ofs.prevPitch = 0;
    ofs.rollRad = 0;
    ofs.grounded = grounded;
    ofs.surfaceKind = surf.kind;
    ofs.groundHeight = surf.groundHeight;
    ofs.waterHeight = surf.waterHeight;
    ofs.waterDepth = waterDepth;
    ofs.wading = false;
    ofs.swimming = false;
    ofs.hydroSkipping = false;
    ofs.lastSurfaceNormal.x = surf.normal.x;
    ofs.lastSurfaceNormal.y = surf.normal.y;
    ofs.lastSurfaceNormal.z = surf.normal.z;
    ofs.parkourVerb = 'none';
    ofs.verbTimer = 0;
    ofs.wallRunSide = 0;
    ofs.wallRunTimer = 0;
    ofs.wallTurnRad = ofs.prevWallTurnRad = ofs.quickTurnTimer = 0;
    ofs.ledgeGrabActive = false;
    this._iceMantle = null;
    this._iceLipReady = false;
    ofs.vineAnchorId = '';
    ofs.contactLockL = 0;
    ofs.contactLockR = 0;
    ofs.footLockL = 0;
    ofs.footLockR = 0;
    ofs.headLookTarget.x = 0;
    ofs.headLookTarget.y = 0;
    ofs.headLookTarget.z = 0;
    ofs.firstPerson = this.firstPersonOnFoot;
    ofs.comfortRoll = this.comfortRoll;
    ofs.active = true;

    resetOnFootLocomotionAux(this.onFootAux);
    this.onFootAux.activeVine = null;
    this._parkourOut.activeVinePieceId = '';
    this._parkourOut.activeVineTheta = 0;
    this._parkourOut.activeVineDirX = 0;
    this._parkourOut.activeVineDirZ = 0;
    this._activeVineScratch.pieceId = '';
    this._activeVineScratch.theta = 0;
    this._activeVineScratch.dirX = 0;
    this._activeVineScratch.dirZ = 0;
    this.onFootAux.prevYawForRate = srcYaw;
    this.onFootAux.wasGrounded = grounded;
    this.onFootAux.wasInWater = waterDepth > 0.05;

    const ps = this.parkourState;
    ps.x = srcX;
    ps.y = spawnY;
    ps.z = srcZ;
    ps.prevX = srcX;
    ps.prevY = spawnY;
    ps.prevZ = srcZ;
    ps.vx = ofs.vel.x;
    ps.vy = ofs.vel.y;
    ps.vz = ofs.vel.z;
    ps.yawRad = srcYaw;
    ps.prevYawRad = srcYaw;
    ps.grounded = grounded;
    ps.mode = grounded ? 'ground' : 'air';
    ps.activePieceId = supportDeck ? supportDeck.id : '';
    ps.activePieceKind = supportDeck ? supportDeck.kind : '';
    ps.stateTimer = 0;
    ps.wallCooldownTimer = 0;
    ps.ledgeCooldownTimer = 0;
    ps.vineCooldownTimer = 0;
    ps.vaultPlantTimer = 0;
    ps.vaultPlantId = '';
    ps.vaultPlantSpeed = 0;
    ps.lastVerb = 'none';

    resetJourneymanToolState(this.journeymanTools);
    this._prevUsedParkour = false;
    this._prevParkourUpHeld = false;
    this._prevParkourDownHeld = false;
    this._prevParkourQuickTurnHeld = false;
    this._prevToolPrimaryHeld = false;
    this._prevToolScannerHeld = false;
    this._prevToolGrappleHeld = false;
    this._prevToolCancelHeld = false;
    this._onFootInput.toolCycleDelta = 0;
    this._onFootInput.toolCancel = false;
    this._onFootInput.toolSelect = null;
    this._wrongModeHint = null;
    this._recentParkourVerbTimer = 0;

    this.hoverboard.active = false;
    this.windsurf.active = false;
    this.vehicleMode = 'on_foot';
    this.prevExteriorMode = 'on_foot';
    this._lastSpeederTrickLabel = '';

    if (input?.initialInput) {
      this.setOnFootInput(input.initialInput);
    }

    this.applyTransferFlowChain(prevMode, 'on_foot', srcSpeed);
  }

  /**
   * Kinetic hot-swap from on-foot (or current vehicle) onto either amphibious speeder
   * retaining >= 85% velocity and preserving the unified x1..x5 chain (chainTimer >= 6.0 s).
   */
  public exitOnFootToSpeeder(kind: SpeederKind): void {
    const player = this.getPlayer();
    const prevMode = this.vehicleMode;
    let srcX = this.onFootState.pos.x;
    let srcY = this.onFootState.pos.y;
    let srcZ = this.onFootState.pos.z;
    let srcVx = this.onFootState.vel.x;
    let srcVy = this.onFootState.vel.y;
    let srcVz = this.onFootState.vel.z;
    let srcYaw = this.onFootState.yaw;

    if (prevMode === 'hoverboard') {
      srcX = this.hoverboard.pos.x;
      srcY = this.hoverboard.pos.y;
      srcZ = this.hoverboard.pos.z;
      srcVx = this.hoverboard.vel.x;
      srcVy = this.hoverboard.vel.y;
      srcVz = this.hoverboard.vel.z;
      srcYaw = this.hoverboard.yaw;
    } else if (prevMode === 'windsurf') {
      srcX = this.windsurf.pos.x;
      srcY = this.windsurf.pos.y;
      srcZ = this.windsurf.pos.z;
      srcVx = this.windsurf.vel.x;
      srcVy = this.windsurf.vel.y;
      srcVz = this.windsurf.vel.z;
      srcYaw = this.windsurf.headingRad;
    } else if (prevMode === 'aircraft' && player) {
      srcX = player.pos.x;
      srcY = player.pos.y;
      srcZ = player.pos.z;
      srcVx = player.vel.x;
      srcVy = player.vel.y;
      srcVz = player.vel.z;
      const axes = bodyAxes(player.quat);
      if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
        srcYaw = Math.atan2(-axes.forward.x, -axes.forward.z);
      }
    }

    const prevSpeeder =
      prevMode === 'hoverboard'
        ? this.hoverboard
        : prevMode === 'windsurf'
          ? this.windsurf
          : null;
    const carryCombo = prevSpeeder ? prevSpeeder.trickCombo : 0;
    const carryTimer = prevSpeeder ? prevSpeeder.trickTimer : 0;
    const carryLabel = prevSpeeder ? prevSpeeder.trickLabel : '';

    const srcSpeed = Math.hypot(srcVx, srcVy, srcVz);
    const retention = HOT_SWAP_MOMENTUM_RETENTION;
    this._speederDeployPosScratch.x = srcX;
    this._speederDeployPosScratch.y = srcY;
    this._speederDeployPosScratch.z = srcZ;
    this.deploySpeeder(kind, this._speederDeployPosScratch, srcYaw);
    this.onFootState.active = false;
    resetJourneymanToolState(this.journeymanTools);

    if (kind === 'hoverboard') {
      this.hoverboard.pos.y = Math.max(this.hoverboard.pos.y, srcY);
      this.hoverboard.vel.x = srcVx * retention;
      this.hoverboard.vel.y = srcVy * retention;
      this.hoverboard.vel.z = srcVz * retention;
    } else {
      this.windsurf.pos.y = Math.max(this.windsurf.pos.y, srcY);
      this.windsurf.vel.x = srcVx * retention;
      this.windsurf.vel.y = srcVy * retention;
      this.windsurf.vel.z = srcVz * retention;
    }
    this.snapSpeederPrevPose(kind);

    this.applyTransferFlowChain(prevMode, kind, srcSpeed);
    const seq = player ? this.skillSequences.get(player.id) : undefined;
    const minRank = seq && seq.chainRank > 0 ? Math.min(5, seq.chainRank) : 0;
    const minTimer = seq && seq.chainRank > 0 ? seq.chainTimer : 0;
    const mergedCombo = Math.min(5, Math.max(carryCombo, minRank));
    const mergedTimer = Math.max(carryTimer, minTimer);
    if (mergedCombo > 0 || mergedTimer > 0) {
      if (kind === 'hoverboard') {
        this.hoverboard.trickCombo = mergedCombo;
        this.hoverboard.trickTimer = mergedTimer;
        if (carryCombo > 0 && carryLabel) this.hoverboard.trickLabel = carryLabel;
      } else {
        this.windsurf.trickCombo = mergedCombo;
        this.windsurf.trickTimer = mergedTimer;
        if (carryCombo > 0 && carryLabel) this.windsurf.trickLabel = carryLabel;
      }
    }
  }

  /**
   * Kinetic hot-board directly into the aircraft retaining >= 85% velocity and
   * preserving the unified x1..x5 flow chain (chainTimer >= 6.0 s).
   * Leaves stationary <= 0.9 s boarding transitions untouched.
   */
  public hotBoardAircraft(override?: { pos?: Vec3; vel?: Vec3; yaw?: number }): void {
    const rawMode = this.vehicleMode;
    if (rawMode === 'aircraft') return;
    const prevMode = rawMode === 'boarding' ? this.prevExteriorMode : rawMode;
    if (prevMode === 'aircraft' && !override) return;

    let srcX = this.onFootState.pos.x;
    let srcY = this.onFootState.pos.y;
    let srcZ = this.onFootState.pos.z;
    let srcVx = this.onFootState.vel.x;
    let srcVy = this.onFootState.vel.y;
    let srcVz = this.onFootState.vel.z;
    let srcYaw = this.onFootState.yaw;

    if (prevMode === 'hoverboard') {
      srcX = this.hoverboard.pos.x;
      srcY = this.hoverboard.pos.y;
      srcZ = this.hoverboard.pos.z;
      srcVx = this.hoverboard.vel.x;
      srcVy = this.hoverboard.vel.y;
      srcVz = this.hoverboard.vel.z;
      srcYaw = this.hoverboard.yaw;
    } else if (prevMode === 'windsurf') {
      srcX = this.windsurf.pos.x;
      srcY = this.windsurf.pos.y;
      srcZ = this.windsurf.pos.z;
      srcVx = this.windsurf.vel.x;
      srcVy = this.windsurf.vel.y;
      srcVz = this.windsurf.vel.z;
      srcYaw = this.windsurf.headingRad;
    } else if (prevMode === 'aircraft') {
      const p = this.getPlayer();
      if (p) {
        srcX = p.pos.x;
        srcY = p.pos.y;
        srcZ = p.pos.z;
        srcVx = p.vel.x;
        srcVy = p.vel.y;
        srcVz = p.vel.z;
        const axes = bodyAxes(p.quat);
        if (Math.hypot(axes.forward.x, axes.forward.z) > 1e-4) {
          srcYaw = Math.atan2(-axes.forward.x, -axes.forward.z);
        }
      }
    }

    if (override?.pos) {
      if (Number.isFinite(override.pos.x)) srcX = override.pos.x;
      if (Number.isFinite(override.pos.y)) srcY = override.pos.y;
      if (Number.isFinite(override.pos.z)) srcZ = override.pos.z;
    }
    if (override?.vel) {
      if (Number.isFinite(override.vel.x)) srcVx = override.vel.x;
      if (Number.isFinite(override.vel.y)) srcVy = override.vel.y;
      if (Number.isFinite(override.vel.z)) srcVz = override.vel.z;
    }
    if (override?.yaw === undefined) {
      const hSpd = Math.hypot(srcVx, srcVz);
      if (hSpd > 0.5) {
        srcYaw = Math.atan2(-srcVx, -srcVz);
      }
    }
    if (override?.yaw !== undefined && Number.isFinite(override.yaw)) {
      srcYaw = override.yaw;
    }

    const srcSpeed = Math.hypot(srcVx, srcVy, srcVz);
    const retention = HOT_SWAP_MOMENTUM_RETENTION;
    this.onFootState.active = false;
    this.hoverboard.active = false;
    this.windsurf.active = false;
    this._craftParked = false;
    this.vehicleMode = 'aircraft';
    this.prevExteriorMode = 'aircraft';
    this._lastSpeederTrickLabel = '';
    resetJourneymanToolState(this.journeymanTools);

    const player = this.getPlayer();
    if (player) {
      const floorY = this.terrain.heightAt(srcX, srcZ) + HULL_CLEARANCE;
      const finalY = Math.max(srcY, floorY);
      player.pos.x = srcX;
      player.pos.y = finalY;
      player.pos.z = srcZ;
      player.prevPos.x = srcX;
      player.prevPos.y = finalY;
      player.prevPos.z = srcZ;
      player.vel.x = srcVx * retention;
      player.vel.y = srcVy * retention;
      player.vel.z = srcVz * retention;
      player.omega.x = 0;
      player.omega.y = 0;
      player.omega.z = 0;
      const q = qFromAxisAngle(UNIT_Y, srcYaw);
      player.quat.x = q.x;
      player.quat.y = q.y;
      player.quat.z = q.z;
      player.quat.w = q.w;
      player.prevQuat.x = q.x;
      player.prevQuat.y = q.y;
      player.prevQuat.z = q.z;
      player.prevQuat.w = q.w;
      player.aero.airspeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
      player.aero.terrainProximityWarn = false;
      player.aero.glocActive = false;
      this.applyTransferFlowChain(prevMode, 'aircraft', srcSpeed);
    }
  }

  /**
   * Fixed-step zero-GC on-foot loop combining locomotion, 9-verb parkour against the active
   * world course, journeyman tools, harmonic scanner, secret claim, thin ice, and interactables.
   */
  private stepOnFootMode(dt: number): void {
    const ofs = this.onFootState;
    const inp = this._onFootInput;
    const player = this.getPlayer();
    const worldId = this.getActiveWorldId();
    const gSurface = Math.max(0.5, this.gravity.system.surfaceGravity);

    const surf = sampleSurfaceMaterial(
      this.terrain.config.biome,
      this.terrain,
      this.climate.config,
      this.landingDocks,
      ofs.pos.x,
      ofs.pos.z,
      this.simTime,
      this._surfaceSample
    );
    const activeThinIceSupport = ofs.swimming ? null : this.applyThinIceSurfaceOverride(
      ofs.pos.x,
      ofs.pos.y,
      ofs.pos.z,
      surf
    );
    // A dry pier above shallow water must take precedence over the
    // underlying wade band during the stride and jump calculations too.
    if (!activeThinIceSupport && ofs.grounded && this.parkourState.activePieceId) {
      const support = this.findSupportingParkourPieceAt(ofs.pos.x, ofs.pos.y, ofs.pos.z, .15, .08);
      if (support && this._supportDeckTopY >= surf.groundHeight) {
        surf.kind = mapParkourMaterialToSurfaceKind(support.materialTag);
        surf.groundHeight = surf.effectiveSurfaceY = this._supportDeckTopY;
        surf.waterHeight = Math.min(surf.waterHeight, surf.groundHeight);
        surf.isOverWater = false;
        surf.normal.x = surf.normal.z = 0;
        surf.normal.y = 1;
      }
    }
    const wasGroundedAtTickStart = ofs.grounded;
    const skimContactSec = this.onFootAux.skimContactSec;
    const phaseAtTickStart = ofs.walkPhase;

    const preX = ofs.pos.x;
    const preY = ofs.pos.y;
    const preZ = ofs.pos.z;
    const preVx = ofs.vel.x;
    const preVy = ofs.vel.y;
    const preVz = ofs.vel.z;

    stepOnFootLocomotion(
      ofs,
      this.onFootAux,
      inp,
      surf,
      gSurface,
      dt,
      this._onFootEvents
    );

    // Sync rising edges & input axes into zero-GC ParkourInput scratch struct
    const upHeld = inp.jump;
    const downHeld = inp.crouchOrSlide;
    const quickTurnHeld = inp.quickTurn;
    const pIn = this._parkourInput;
    const moveFwd =
      inp.moveZ !== undefined && Math.abs(inp.moveZ) > 0.01
        ? inp.moveZ
        : (inp.forward ? 1 : 0) - (inp.back ? 1 : 0);
    const moveRight =
      inp.moveX !== undefined && Math.abs(inp.moveX) > 0.01
        ? inp.moveX
        : (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    pIn.moveForward = clamp(moveFwd, -1, 1);
    pIn.moveRight = clamp(moveRight, -1, 1);
    pIn.yawRad = ofs.yaw;
    pIn.upHeld = upHeld;
    pIn.upPressed = upHeld && !this._prevParkourUpHeld;
    pIn.downHeld = downHeld;
    pIn.downPressed = downHeld && !this._prevParkourDownHeld;
    pIn.quickTurnPressed = quickTurnHeld && !this._prevParkourQuickTurnHeld;
    pIn.sprintHeld = inp.sprint;
    this._prevParkourUpHeld = upHeld;
    this._prevParkourDownHeld = downHeld;
    this._prevParkourQuickTurnHeld = quickTurnHeld;

    const ps = this.parkourState;
    ps.x = preX;
    ps.y = preY;
    ps.z = preZ;
    ps.vx = preVx;
    ps.vy = preVy;
    ps.vz = preVz;
    ps.yawRad = ofs.yaw;

    const pieces = this.parkourPhysicsPieces;
    const swinging = ps.mode === 'vine_swing';
    this._iceLipReady = false;
    if (ofs.swimming && !this._iceMantle && this.worldInteractables.thinIcePatches.length) {
      this.approachThinIce(ps, ofs, pIn);
    }
    const iceMantle = this._iceMantle;
    if (iceMantle) ps.ledgeTargetY = thinIceSurfaceY(iceMantle) + .02;
    stepParkour(
      ps,
      this._parkourOut,
      pIn,
      pieces,
      this._terrainHeightQuery,
      this._waterHeightQuery,
      gSurface,
      dt
    );

    const po = this._parkourOut;
    if (iceMantle) this.reachIceLip(ps, po, dt);
    const inWater = ofs.wading || ofs.swimming || ofs.hydroSkipping;
    const hasParkourEvent =
      (po.jumpedThisTick && po.activeVerb === 'coil_jump') ||
      po.reboundThisTick ||
      po.vaultTriggeredThisTick ||
      po.wallRunStartedThisTick ||
      po.wallClimbStartedThisTick ||
      po.wallKickTriggeredThisTick ||
      po.ledgeGrabbedThisTick ||
      po.rollTriggeredThisTick ||
      po.stumbleTriggeredThisTick ||
      po.springboardTriggeredThisTick ||
      po.thermalVaultTriggeredThisTick ||
      po.vineAttachedThisTick;
    const hasActiveParkourMode =
      ps.mode === 'vault' ||
      ps.mode === 'wall_run' ||
      ps.mode === 'wall_climb' ||
      ps.mode === 'ledge_hang' ||
      ps.mode === 'ledge_mantle' ||
      ps.mode === 'vine_swing' ||
      ps.mode === 'skill_roll' ||
      ps.mode === 'stumble' ||
      ps.mode === 'slide';
    const useParkour = !!iceMantle ||
      (!inWater && (po.activePieceId !== '' || hasParkourEvent || hasActiveParkourMode));

    let activeParkourPiece: ResolvedParkourPiece | null = null;
    if (useParkour) {
      this._prevUsedParkour = true;
      if (po.jumpedThisTick) this._onFootEvents.jumpedThisTick = true;
      ofs.pos.x = po.x;
      ofs.pos.y = po.y;
      ofs.pos.z = po.z;
      ofs.vel.x = po.vx;
      ofs.vel.y = po.vy;
      ofs.vel.z = po.vz;
      // Locomotion already integrates Q over 220 ms. The standalone
      // course solver applies the full turn on the input edge as well.
      // Keep the kick impulse, but let only one system drive the view.
      if (!quickTurnHeld || po.quickTurnDeltaRad === 0) ofs.yaw = po.yawRad;
      ofs.grounded = po.grounded;
      ofs.flowMeter = po.flowLevel;
      ofs.flowSpeed = po.horizSpeed;
      ofs.wallRunSide = po.wallSideSign < 0 ? -1 : po.wallSideSign > 0 ? 1 : 0;
      ofs.ledgeGrabActive = ps.mode === 'ledge_hang' || ps.mode === 'ledge_mantle';
      ofs.vineAnchorId = ps.mode === 'vine_swing' ? ps.activePieceId : '';
      if (ofs.ledgeGrabActive) {
        ofs.ledgeTarget.x = ps.ledgeTargetX;
        ofs.ledgeTarget.y = ps.ledgeTargetY;
        ofs.ledgeTarget.z = ps.ledgeTargetZ;
      }
      ofs.handTargetL.x = po.handTargetLX;
      ofs.handTargetL.y = po.handTargetLY;
      ofs.handTargetL.z = po.handTargetLZ;
      ofs.handTargetR.x = po.handTargetRX;
      ofs.handTargetR.y = po.handTargetRY;
      ofs.handTargetR.z = po.handTargetRZ;
      ofs.contactLockL = po.contactLockL;
      ofs.contactLockR = po.contactLockR;

      if ((hasActiveParkourMode || hasParkourEvent) && po.activeVerb !== 'none') {
        ofs.parkourVerb = mapParkourVerbToKind(po.activeVerb, po.wallSideSign);
      } else if (ps.mode === 'slide') {
        ofs.parkourVerb = 'slide';
      } else if (ps.mode === 'ground') {
        ofs.parkourVerb =
          po.activeVerb === 'sprint_ramp' && po.horizSpeed >= 5.5 ? 'sprint_ramp' : 'none';
      } else if (ps.mode === 'air') {
        // The solver retains the last piece through the flight arc for
        // momentum and landing. Release the hands and the associated pose
        // immediately so the pilot can reach for the next surface.
        ofs.parkourVerb = 'none';
      }

      if (iceMantle) {
        // Allow time to pull a wet suit clear of the water. The sheet
        // starts carrying the pilot only once the boots land.
        ofs.swimming = ofs.wading = ofs.hydroSkipping = false;
        ofs.surfaceKind = 'ice';
        ofs.jumpBufferTimer = 0;
        this.onFootAux.airtimeSec = 0;
        this.onFootAux.wasGrounded = po.grounded;
        if (po.grounded) {
          this._iceMantle = null;
          ofs.groundHeight = po.y;
          ofs.waterDepth = 0;
          this.onFootAux.wasInWater = false;
        }
      } else if (po.activePieceId !== '' && (po.grounded || po.wallSideSign !== 0)) {
        activeParkourPiece = this.findParkourPieceById(po.activePieceId);
        ofs.surfaceKind = mapParkourMaterialToSurfaceKind(activeParkourPiece?.materialTag);
        ofs.wading = false;
        ofs.swimming = false;
        ofs.hydroSkipping = false;
        if (po.grounded) {
          ofs.groundHeight = po.y;
          ofs.waterDepth = 0;
          if (ps.surfaceNormalY > 0.5) {
            ofs.lastSurfaceNormal.x = ps.surfaceNormalX;
            ofs.lastSurfaceNormal.y = ps.surfaceNormalY;
            ofs.lastSurfaceNormal.z = ps.surfaceNormalZ;
          } else {
            ofs.lastSurfaceNormal.x = 0;
            ofs.lastSurfaceNormal.y = 1;
            ofs.lastSurfaceNormal.z = 0;
          }
          this.onFootAux.airtimeSec = 0;
          if (!wasGroundedAtTickStart) {
            ofs.lastLandingSeq = (ofs.lastLandingSeq ?? 0) + 1;
            this._onFootEvents.landedThisTick = true;
            this._onFootEvents.impactSpeedMps = Math.max(0, -preVy);
            this.onFootAux.lastImpactSpeedMps = Math.max(0, -preVy);
            this.onFootAux.landingCompression = clamp(Math.abs(preVy) / 10, 0.08, 0.9);
          }
        } else {
          ofs.groundHeight = Math.max(ofs.groundHeight, po.y);
          ofs.wallNormal.x = ps.wallNormalX;
          ofs.wallNormal.y = 0;
          ofs.wallNormal.z = ps.wallNormalZ;
          ofs.lastSurfaceNormal.x = ps.wallNormalX;
          ofs.lastSurfaceNormal.y = 0;
          ofs.lastSurfaceNormal.z = ps.wallNormalZ;
        }
        this.onFootAux.wasGrounded = po.grounded;
        this.onFootAux.wasInWater = false;
        this.onFootAux.sliding = ps.mode === 'slide';
        this.onFootAux.crouching = ps.mode === 'ground' && inp.crouchOrSlide;
        // Land locomotion advances the stride on supported ground. Advance
        // here only on a deck contact missed by that first surface sample.
        if (
          ofs.walkPhase === phaseAtTickStart &&
          po.horizSpeed > 0.35 &&
          ps.mode !== 'slide' &&
          ps.mode !== 'skill_roll' &&
          ps.mode !== 'stumble'
        ) {
          stepOnFootStridePhase(
            ofs,
            this.onFootAux,
            po.horizSpeed,
            gSurface,
            dt,
            false,
            0,
            this._onFootEvents
          );
        }
      } else if (hasActiveParkourMode || po.activePieceId !== '') {
        activeParkourPiece = this.findParkourPieceById(po.activePieceId);
        this.applyAirborneDeckSupport(
          po.x,
          po.y,
          po.z,
          ofs,
          activeParkourPiece,
          ps.mode !== 'vine_swing'
        );
        this.onFootAux.wasGrounded = po.grounded;
        this.onFootAux.sliding = ps.mode === 'slide';
      }

      if (ps.mode === 'wall_run') {
        this.onFootAux.poseKind = po.wallSideSign < 0 ? 'wall_run_left' : 'wall_run_right';
      } else if (ps.mode === 'wall_climb') {
        this.onFootAux.poseKind = 'wall_climb';
      } else if (ps.mode === 'vault') {
        this.onFootAux.poseKind = 'vaulting';
      } else if (ps.mode === 'ledge_hang' || ps.mode === 'ledge_mantle') {
        this.onFootAux.poseKind = 'mantling';
      } else if (ps.mode === 'vine_swing') {
        this.onFootAux.poseKind = 'vine_swing';
      } else if (ps.mode === 'skill_roll') {
        this.onFootAux.poseKind = 'skill_roll';
      } else if (ps.mode === 'stumble') {
        this.onFootAux.poseKind = 'stumble';
      } else if (ps.mode === 'slide') {
        this.onFootAux.poseKind = 'sliding';
      } else if (!po.grounded) {
        this.onFootAux.poseKind = 'airborne_fall';
      } else if (inp.crouchOrSlide) {
        this.onFootAux.poseKind = 'crouching';
      } else if (po.horizSpeed >= 5.5) {
        this.onFootAux.poseKind = 'sprinting';
      } else if (po.horizSpeed >= 3.2) {
        this.onFootAux.poseKind = 'jogging';
      } else if (po.horizSpeed >= 0.25) {
        this.onFootAux.poseKind = 'walking';
      } else {
        this.onFootAux.poseKind = 'standing_idle';
      }
      if (po.activeVinePieceId !== '') {
        const v = this._activeVineScratch;
        v.pieceId = po.activeVinePieceId;
        v.theta = po.activeVineTheta;
        v.dirX = po.activeVineDirX;
        v.dirZ = po.activeVineDirZ;
        v.gripLength = ps.vineLength;
        this.onFootAux.activeVine = v;
      } else {
        this.onFootAux.activeVine = null;
      }
    } else {
      this.onFootAux.activeVine = null;
      if (this._prevUsedParkour) {
        this._prevUsedParkour = false;
        ofs.parkourVerb = ofs.hydroSkipping ? 'hydro_skip' : 'none';
      }
      if (!inWater) {
        // A side impact need not start a verb or put the boots on a deck.
        // Honour the swept capsule's tangent on bare ground too, keeping
        // the locomotion solver's footing and vertical jump trajectory.
        if (po.sideHitThisTick) {
          ofs.pos.x = po.x;
          ofs.pos.z = po.z;
          ofs.vel.x = po.vx;
          ofs.vel.z = po.vz;
        }
        this.applyAirborneDeckSupport(ofs.pos.x, ofs.pos.y, ofs.pos.z, ofs, null, false);
      } else if (ofs.swimming) {
        // A prone stroke carries the head almost a metre in front of the root.
        // Duck under a floe without stopping horizontal motion or pinning a dive.
        const ceiling = swimCeilingAt(ofs.pos.x, ofs.pos.y, ofs.pos.z, pieces, 1.05,
          this.worldInteractables.thinIcePatches);
        const maxY = Math.max(ceiling - 1.55, ofs.groundHeight, preY - dt * 3.4);
        if (ofs.pos.y > maxY) {
          ofs.pos.y = maxY;
          ofs.vel.y = Math.min(0, ofs.vel.y);
        }
      }
      ofs.wallRunSide = 0;
      ofs.ledgeGrabActive = false;
      ofs.vineAnchorId = '';
      if (!inWater && po.contactLockL > 0) {
        ofs.handTargetL.x = po.handTargetLX;
        ofs.handTargetL.y = po.handTargetLY;
        ofs.handTargetL.z = po.handTargetLZ;
        ofs.contactLockL = po.contactLockL;
      } else {
        ofs.contactLockL = 0;
      }
      if (!inWater && po.contactLockR > 0) {
        ofs.handTargetR.x = po.handTargetRX;
        ofs.handTargetR.y = po.handTargetRY;
        ofs.handTargetR.z = po.handTargetRZ;
        ofs.contactLockR = po.contactLockR;
      } else {
        ofs.contactLockR = 0;
      }
      ps.x = ofs.pos.x;
      ps.y = ofs.pos.y;
      ps.z = ofs.pos.z;
      ps.vx = ofs.vel.x;
      ps.vy = ofs.vel.y;
      ps.vz = ofs.vel.z;
      ps.grounded = ofs.grounded;
      ps.mode = ofs.grounded ? 'ground' : 'air';
      ps.activePieceId = '';
      ps.activePieceKind = '';
      ps.wallSideSign = 0;
      ps.lastVerb = 'none';
    }

    const skimJump = skimContactSec > 0 && this._onFootEvents.jumpedThisTick &&
      (!useParkour || po.activeVerb === 'coil_jump') &&
      pushOffSkim(ofs, skimContactSec, pIn.moveForward, pIn.moveRight);
    if (skimJump) {
      ps.vx = ofs.vel.x;
      ps.vz = ofs.vel.z;
      ofs.flowSpeed = Math.hypot(ps.vx, ps.vz);
    }

    // Enforce yaw-aligned hull-capsule exclusion around parked craft (lateral 3.9m/4.2m matching
    // fuselage sides & [E] repair reach at 5.4–6.5m < 6.8m, longitudinal spine protecting full
    // fore/aft nose & tail Box3 lengths). Skip during boarding/mounted, active parkour
    // wall_run/vault/vine_swing locks, or outside the craft vertical band.
    if (
      this._craftParked &&
      ps.mode !== 'wall_run' &&
      ps.mode !== 'vault' &&
      ps.mode !== 'vine_swing'
    ) {
      const cp = this._parkedCraftPos;
      if (ofs.pos.y <= cp.y + 3.2 && ofs.pos.y >= cp.y - 2.0) {
        const tier = this.getPlayer()?.tier;
        const ext = PARKED_CRAFT_HULL_EXTENTS[tier ?? 'sol_drifter'] ?? PARKED_CRAFT_HULL_EXTENTS.sol_drifter;
        const exclR = ext.exclR;
        if (exclR > 0) {
          const yaw = this._parkedCraftYaw;
          const rx = Math.cos(yaw);
          const rz = -Math.sin(yaw);
          const fx = -Math.sin(yaw);
          const fz = -Math.cos(yaw);
          const dx = ofs.pos.x - cp.x;
          const dz = ofs.pos.z - cp.z;
          const localRight = dx * rx + dz * rz;
          const localFwd = dx * fx + dz * fz;
          const foreSeg = Math.max(0, ext.foreLength - exclR);
          const aftSeg = Math.max(0, ext.aftLength - exclR);
          const clampedFwd = clamp(localFwd, -aftSeg, foreSeg);
          const relRight = localRight;
          const relFwd = localFwd - clampedFwd;
          const distSq = relRight * relRight + relFwd * relFwd;
          if (distSq < exclR * exclR) {
            let nRight: number;
            let nFwd: number;
            if (distSq > 1e-8) {
              const invD = 1 / Math.sqrt(distSq);
              nRight = relRight * invD;
              nFwd = relFwd * invD;
            } else {
              // Deterministic outward push along craft starboard (+right) when centered on hull spine.
              nRight = 1;
              nFwd = 0;
            }
            const pushRight = nRight * exclR;
            const pushFwd = clampedFwd + nFwd * exclR;
            ofs.pos.x = cp.x + rx * pushRight + fx * pushFwd;
            ofs.pos.z = cp.z + rz * pushRight + fz * pushFwd;
            const nx = rx * nRight + fx * nFwd;
            const nz = rz * nRight + fz * nFwd;
            const vn = ofs.vel.x * nx + ofs.vel.z * nz;
            if (vn < 0) {
              ofs.vel.x -= vn * nx;
              ofs.vel.z -= vn * nz;
            }
            ps.x = ofs.pos.x;
            ps.z = ofs.pos.z;
            ps.vx = ofs.vel.x;
            ps.vz = ofs.vel.z;
          }
        }
      }
    }

    // Unified x1..x5 Flow Chain update across parkour verbs
    if (player) {
      const seq = this.getOrCreateSkillSequence(player.id);
      tickSkillSequenceTimers(seq, dt);
      // Reward a deliberate link once per action. Repeating a skip at
      // the water line or bouncing on a single pad cannot farm ranks.
      const link = po.timedPushThisTick && useParkour ? 'SLIDE JUMP'
        : po.reboundThisTick && useParkour ? 'REBOUND'
        : this._onFootEvents.hydroSkipStartedThisTick ? 'HYDRO SKIP'
        : po.springboardTriggeredThisTick && useParkour ? 'SPRING LAUNCH'
        : po.thermalVaultTriggeredThisTick && useParkour ? 'THERMAL VAULT'
        : swinging && ps.mode === 'air' && ofs.vel.y > 2 && po.horizSpeed > 5 ? 'VINE RELEASE'
        : null;
      if (skimJump && seq.lastSequence === 'HYDRO SKIP' && seq.timingGradeTimer > 0) {
        // A timed exit improves the original skip grade without farming a second rank.
        seq.timingGrade = 'PERFECT';
      } else if (link && (!seq.chainRank || seq.lastSequence !== link)) {
        const perfect = link === 'SLIDE JUMP' || link === 'VINE RELEASE' || link === 'REBOUND';
        recordExternalSequence(seq, link, perfect ? 'PERFECT' : 'CLEAN');
      } else if (po.wallKickTriggeredThisTick) {
        recordExternalSequence(seq, 'WALL-KICK CHAIN', 'PERFECT', 0.18, 0.2, 0.72, 2.0);
      } else if (po.vaultTriggeredThisTick) {
        recordExternalSequence(
          seq,
          po.activeVerb === 'kong_vault' ? 'KONG VAULT' : 'SPEED VAULT',
          po.activeVerb === 'kong_vault' ? 'PERFECT' : 'CLEAN',
          0.12,
          0.16,
          0.55,
          1.4
        );
      } else if (po.rollTriggeredThisTick || this._onFootEvents.skillRollThisTick) {
        recordExternalSequence(seq, 'MOMENTUM ROLL', 'CLEAN', 0.14, 0.15, 0.48, 1.6);
      }
      this.syncUnifiedChainTelemetry(player, seq);
    }

    // Journeyman tools (scanner, rangefinder, grapple, repair)
    const cosPitch = Math.cos(ofs.pitch);
    this._aimDirScratch.x = -Math.sin(ofs.yaw) * cosPitch;
    this._aimDirScratch.y = Math.sin(ofs.pitch);
    this._aimDirScratch.z = -Math.cos(ofs.yaw) * cosPitch;
    this._eyePosScratch.x = ofs.pos.x;
    this._eyePosScratch.y = ofs.pos.y + 1.62;
    this._eyePosScratch.z = ofs.pos.z;

    const scannerPressed = inp.scanner && !this._prevToolScannerHeld;
    const grapplePressed = inp.grapple && !this._prevToolGrappleHeld;
    const toolCancelHeld = Boolean(inp.toolCancel);
    const toolCancelPressed = toolCancelHeld && !this._prevToolCancelHeld;
    const toolCycleDelta = inp.toolCycleDelta ?? 0;
    const toolSelect = inp.toolSelect ?? null;

    let requestedTool: JourneymanToolKind | null = null;
    if (toolSelect !== null) {
      requestedTool = toolSelect;
    } else if (scannerPressed) {
      requestedTool = 'scanner';
    } else if (grapplePressed) {
      requestedTool = 'grapple';
    }

    const effectiveTool = requestedTool ?? this.journeymanTools.activeTool;
    findNearestInteractable(
      this._nearestInteractableOut,
      this.worldInteractables,
      ofs.pos,
      undefined,
      undefined,
      effectiveTool
    );
    const nearRepairBeacon =
      this._nearestInteractableOut.found &&
      this._nearestInteractableOut.canInteract &&
      this._nearestInteractableOut.item?.kind === 'field_repair_beacon';
    // KeyE (inp.interact) only fires primary action on 'repair' (and skips handheld repair at field_repair_beacon).
    const primaryHeld =
      (inp.scanner && effectiveTool === 'scanner') ||
      (inp.grapple && effectiveTool === 'grapple') ||
      (inp.interact && effectiveTool === 'repair' && !nearRepairBeacon);
    const primaryPressed = primaryHeld && !this._prevToolPrimaryHeld;
    this._prevToolScannerHeld = inp.scanner;
    this._prevToolGrappleHeld = inp.grapple;
    this._prevToolCancelHeld = toolCancelHeld;
    this._prevToolPrimaryHeld = primaryHeld;

    const tIn = this._toolInput;
    tIn.requestedTool = requestedTool;
    tIn.cycleNext = toolCycleDelta > 0;
    tIn.cyclePrev = toolCycleDelta < 0;
    tIn.primaryHeld = primaryHeld;
    tIn.primaryPressed = primaryPressed;
    tIn.cancelPressed = toolCancelPressed;
    tIn.playerPos = ofs.pos;
    tIn.playerVel = ofs.vel;
    tIn.eyePos = this._eyePosScratch;
    tIn.aimDir = this._aimDirScratch;
    tIn.surfaceGravity = gSurface;
    tIn.stamina = ofs.stamina;
    tIn.craftPos = this._craftParked ? this._parkedCraftPos : null;
    tIn.craftIntegrity = player ? clamp(player.harmony / 100, 0, 1) : 1;
    tIn.isOnFoot = true;

    stepJourneymanTools(
      this.journeymanTools,
      this._toolOut,
      tIn,
      dt,
      this.worldInteractables,
      this._terrainHeightQuery,
      this._waterHeightQuery
    );
    ofs.activeTool = this._toolOut.activeTool;
    if (this._toolOut.grapplePhase === 'pulling') {
      ofs.vel.x += this._toolOut.grappleAccel.x * dt;
      ofs.vel.y += this._toolOut.grappleAccel.y * dt;
      ofs.vel.z += this._toolOut.grappleAccel.z * dt;
      if (this._toolOut.grappleAccel.y > 2) {
        if (ofs.grounded && ofs.vel.y <= 0.25) {
          ofs.vel.y = Math.max(ofs.vel.y, 0.35);
          ofs.pos.y += 0.04;
        }
        ofs.grounded = false;
        ps.grounded = false;
      }
      ps.vx = ofs.vel.x;
      ps.vy = ofs.vel.y;
      ps.vz = ofs.vel.z;
    }
    if (this._toolOut.grappleStaminaDrain > 0) {
      ofs.stamina = clamp(ofs.stamina - this._toolOut.grappleStaminaDrain, 0, 1);
    }
    if (this._toolOut.repairDelta > 0 && player) {
      player.harmony = clamp(player.harmony + this._toolOut.repairDelta * 100, 0, 100);
    }

    // Passive Harmonic Resonance Scanner (strictly anti-spoiler; Sortie masks requiresCrownPad)
    const secretFilter = this.getSecretFilterSet(worldId);
    const includeOuterFrontier = this.terrain.extended;
    evaluateHarmonicScanner(
      this.scannerOut,
      ofs.pos,
      ofs.yaw,
      worldId,
      secretFilter,
      includeOuterFrontier
    );

    // Tier-3 hidden secret physical discovery claim (on_foot, submerged, and parkour)
    const cCtx = this._secretClaimCtx;
    const submersionM = ofs.waterHeight > -900 ? Math.max(0, ofs.waterHeight - ofs.pos.y) : 0;
    const primaryMode: SecretClaimMode =
      ofs.swimming && submersionM >= 2.0 ? 'submerged' : 'on_foot';
    cCtx.worldId = worldId;
    cCtx.pos = ofs.pos;
    cCtx.activeMode = primaryMode;
    cCtx.aglM = Math.max(0, ofs.pos.y - ofs.groundHeight);
    cCtx.waterDepthM = submersionM;
    cCtx.discoveredSet = secretFilter;
    cCtx.includeOuterFrontier = includeOuterFrontier;
    checkSecretDiscoveryClaim(cCtx, this._lastClaimResult);
    let claimedSecret = this.recordDiscoveryFromClaim(ofs.pos, primaryMode);
    let pendingWrongModeHint = claimedSecret ? null : this._lastClaimResult.wrongModeHint;

    // Track a 6 s eligibility window after real parkour verbs (vault, wall-run/climb/kick, mantle, vine, roll, slide, springboard, thermal vault)
    const hasRealParkourVerbNow =
      (ofs.parkourVerb !== 'none' &&
        ofs.parkourVerb !== 'sprint_ramp' &&
        ofs.parkourVerb !== 'stumble' &&
        ofs.parkourVerb !== 'hydro_skip') ||
      (ps.lastVerb !== 'none' && ps.lastVerb !== 'sprint_ramp' && ps.lastVerb !== 'stumble') ||
      (po.activeVerb !== 'none' && po.activeVerb !== 'sprint_ramp' && po.activeVerb !== 'stumble') ||
      (hasActiveParkourMode && ps.mode !== 'stumble');
    if (hasRealParkourVerbNow) {
      this._recentParkourVerbTimer = PARKOUR_SECRET_VERB_WINDOW_SEC;
    } else if (this._recentParkourVerbTimer > 0) {
      this._recentParkourVerbTimer = Math.max(0, this._recentParkourVerbTimer - dt);
    }

    if (!claimedSecret && primaryMode !== 'submerged') {
      const parkourEligible = this._recentParkourVerbTimer > 0;
      if (parkourEligible) {
        cCtx.activeMode = 'parkour';
        checkSecretDiscoveryClaim(cCtx, this._lastClaimResult);
        claimedSecret = this.recordDiscoveryFromClaim(ofs.pos, 'parkour');
        if (claimedSecret) {
          pendingWrongModeHint = null;
        } else if (!pendingWrongModeHint) {
          pendingWrongModeHint = this._lastClaimResult.wrongModeHint;
        }
      }
    }
    if (!claimedSecret) {
      this._wrongModeHint = pendingWrongModeHint;
    }

    // Load only a weight-bearing contact, never a jump or an underwater pass.
    const icePatch = stepThinIcePatches(
      this.worldInteractables,
      ofs.pos,
      .16,
      dt,
      inp.sprint,
      !!activeThinIceSupport && ofs.grounded,
      ofs.swimming ? ofs.vel : undefined
    );
    this._lastThinIcePatch = icePatch;
    if (icePatch) {
      const prevIceState: IceFractureState =
        icePatch.id === this._prevThinIcePatchId ? this._prevThinIceFractureState : 'intact';
      const curIceState = icePatch.fractureState;
      const loaded = icePatch === activeThinIceSupport && ofs.grounded;
      if (loaded) {
        // Sync the pilot, solver and both foot targets to this tick's flex.
        ofs.pos.y = ofs.groundHeight = ps.y = thinIceSurfaceY(icePatch);
        ofs.waterHeight = Math.min(ofs.waterHeight, ofs.pos.y);
      }
      if (curIceState !== prevIceState) {
        if (curIceState === 'ruptured' && loaded) {
          // Carry the yielding plate's velocity into the swim. Restore the
          // actual depth at the break rather than reporting a dry boot probe.
          const water = sampleSurfaceMaterial(this.terrain.config.biome, this.terrain,
            this.climate.config, this.landingDocks, ofs.pos.x, ofs.pos.z, this.simTime, this._surfaceSample);
          ofs.groundHeight = water.groundHeight;
          ofs.waterHeight = water.waterHeight;
          ofs.waterDepth = Math.max(0, water.waterHeight - water.groundHeight);
          ofs.vel.y = -clamp((preY - ofs.pos.y) / Math.max(.001, dt), 2.25, 3.65);
          ofs.grounded = false;
          ofs.swimming = ofs.waterDepth > 0.5;
          ofs.wading = !ofs.swimming && ofs.waterDepth > 0.05;
          if (ofs.swimming || ofs.wading) {
            ofs.surfaceKind = 'water';
          }
          ofs.frostLoad = clamp(ofs.frostLoad + 0.42, 0, 1);
          ofs.stamina = clamp(ofs.stamina - 0.25, 0, 1);
          ofs.footLockL = 0;
          ofs.footLockR = 0;
          this.onFootAux.wasGrounded = false;
          this.onFootAux.poseKind = ofs.swimming ? 'swimming' : 'airborne_fall';
          ps.y = ofs.pos.y;
          ps.vy = ofs.vel.y;
          ps.grounded = false;
          ps.mode = 'air';
          const ev: InteractableEvent = {
            id: icePatch.id,
            kind: icePatch.kind,
            category: icePatch.category,
            label: icePatch.label,
            actionVerb: 'ICE RUPTURED',
            pos: { x: icePatch.pos.x, y: icePatch.pos.y, z: icePatch.pos.z },
            tick: this.tickCount,
            simTime: this.simTime,
            thinIceRuptured: true,
            thinIceFractureState: curIceState,
          };
          this._lastInteractableEvent = ev;
          this._interactableEvents.push(ev);
        } else if (curIceState === 'warning' || curIceState === 'cracking') {
          const ev: InteractableEvent = {
            id: icePatch.id,
            kind: icePatch.kind,
            category: icePatch.category,
            label: icePatch.label,
            actionVerb: curIceState === 'cracking' ? 'ICE CRACKING' : 'ICE WARNING',
            pos: { x: icePatch.pos.x, y: icePatch.pos.y, z: icePatch.pos.z },
            tick: this.tickCount,
            simTime: this.simTime,
            thinIceRuptured: false,
            thinIceFractureState: curIceState,
          };
          this._lastInteractableEvent = ev;
          this._interactableEvents.push(ev);
        }
      }
      this._prevThinIcePatchId = icePatch.id;
      this._prevThinIceFractureState = curIceState;
    } else {
      this._prevThinIcePatchId = '';
      this._prevThinIceFractureState = 'intact';
    }

    // Step ALL world interactables so cooldowns and partial hold progress decay everywhere
    findNearestInteractable(
      this._nearestInteractableOut,
      this.worldInteractables,
      ofs.pos,
      undefined,
      undefined,
      ofs.activeTool
    );
    const nearestItem = this._nearestInteractableOut.item;
    const items = this.worldInteractables.items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const isHazard = item.category === 'hazard';
      const isInteracting =
        !isHazard &&
        item === nearestItem &&
        inp.interact &&
        this._nearestInteractableOut.canInteract;
      if (stepInteractableAction(item, dt, isInteracting, ofs.activeTool) && !isHazard) {
        if (item.kind === 'oasis_well') {
          ofs.heatLoad = Math.max(0, ofs.heatLoad - 0.55);
          ofs.stamina = Math.min(1, ofs.stamina + 0.35);
        } else if (item.kind === 'thermal_shelter') {
          ofs.heatLoad = Math.max(0, ofs.heatLoad - 0.65);
          ofs.frostLoad = Math.max(0, ofs.frostLoad - 0.65);
          ofs.stamina = Math.min(1, ofs.stamina + 0.25);
        } else if (item.kind === 'geothermal_vent') {
          ofs.frostLoad = Math.max(0, ofs.frostLoad - 0.5);
          ofs.heatLoad = Math.min(1, ofs.heatLoad + 0.15);
        } else if (item.kind === 'field_repair_beacon' && player) {
          player.harmony = 100;
        }
        const ev: InteractableEvent = {
          id: item.id,
          kind: item.kind,
          category: item.category,
          label: item.label,
          actionVerb: item.actionVerb,
          pos: { x: item.pos.x, y: item.pos.y, z: item.pos.z },
          tick: this.tickCount,
          simTime: this.simTime,
          visorWipe: item.kind === 'visor_wipe_station',
          tidalBell: item.kind === 'tidal_bell',
        };
        this._lastInteractableEvent = ev;
        this._interactableEvents.push(ev);
      }
    }
    if (nearestItem) {
      this._nearestInteractableOut.progress = nearestItem.progress;
      this._nearestInteractableOut.holdProgress = nearestItem.progress;
      this._nearestInteractableOut.completed = nearestItem.completed;
    }

    // Finalize live zero-GC foot contact IK targets (with exact terrain/deck/thin-ice heights)
    updateOnFootContactTargets(ofs, this.onFootAux);
    if (ofs.grounded && (ofs.footLockL > 0 || ofs.footLockR > 0)) {
      const iceForFeet =
        activeThinIceSupport && activeThinIceSupport.fractureState !== 'ruptured'
          ? activeThinIceSupport
          : null;
      ofs.footContactL.y = this.sampleFootSupportY(
        ofs.footContactL.x,
        ofs.footContactL.z,
        ofs.groundHeight,
        activeParkourPiece,
        iceForFeet
      );
      ofs.footContactR.y = this.sampleFootSupportY(
        ofs.footContactR.x,
        ofs.footContactR.z,
        ofs.groundHeight,
        activeParkourPiece,
        iceForFeet
      );
    }

    // Populate live zero-GC headLookTarget (nearest interactable -> parkour piece ahead -> look ray)
    const eyeX = ofs.pos.x;
    const eyeY = ofs.pos.y + 1.62;
    const eyeZ = ofs.pos.z;
    const cosLookP = Math.cos(ofs.pitch);
    const lookDirX = -Math.sin(ofs.yaw) * cosLookP;
    const lookDirY = Math.sin(ofs.pitch);
    const lookDirZ = -Math.cos(ofs.yaw) * cosLookP;
    let lookSet = false;
    if (nearestItem && this._nearestInteractableOut.distM <= 24) {
      ofs.headLookTarget.x = nearestItem.anchorPos.x;
      ofs.headLookTarget.y = nearestItem.anchorPos.y;
      ofs.headLookTarget.z = nearestItem.anchorPos.z;
      lookSet = true;
    } else if (activeParkourPiece && hasActiveParkourMode) {
      ofs.headLookTarget.x = activeParkourPiece.x;
      ofs.headLookTarget.y = activeParkourPiece.deckY + (activeParkourPiece.kind === 'vine_anchor' ? 0 : 0.3);
      ofs.headLookTarget.z = activeParkourPiece.z;
      lookSet = true;
    } else if (this.parkourPhysicsPieces.length > 0) {
      const pcs = this.parkourPhysicsPieces;
      let bestDistSq = 20 * 20;
      let bestPiece: ResolvedParkourPiece | null = null;
      for (let i = 0; i < pcs.length; i++) {
        const pc = pcs[i];
        const dx = pc.x - eyeX;
        const dy = pc.deckY - eyeY;
        const dz = pc.z - eyeZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < 1.0 || dSq > bestDistSq) continue;
        const hInv = 1 / Math.sqrt(dSq);
        if ((dx * lookDirX + dz * lookDirZ) * hInv > 0.25 && Math.abs(dy) < 12) {
          bestDistSq = dSq;
          bestPiece = pc;
        }
      }
      if (bestPiece) {
        ofs.headLookTarget.x = bestPiece.x;
        ofs.headLookTarget.y = bestPiece.deckY + (bestPiece.kind === 'vine_anchor' ? 0 : 0.3);
        ofs.headLookTarget.z = bestPiece.z;
        lookSet = true;
      }
    }
    if (!lookSet) {
      ofs.headLookTarget.x = eyeX + lookDirX * 12;
      ofs.headLookTarget.y = eyeY + lookDirY * 12;
      ofs.headLookTarget.z = eyeZ + lookDirZ * 12;
    }

    // Keep accessibility/camera toggles synchronized & clear per-tick look/tool pulse deltas
    ofs.firstPerson = this.firstPersonOnFoot;
    ofs.comfortRoll = this.comfortRoll;
    inp.lookYawDelta = 0;
    inp.lookPitchDelta = 0;
    inp.toolSelect = null;
    if (toolCycleDelta > 0) inp.toolCycleDelta = Math.max(0, toolCycleDelta - 1);
    else if (toolCycleDelta < 0) inp.toolCycleDelta = Math.min(0, toolCycleDelta + 1);
  }

  public getBeatInfo(): { beatPhase: number; barIndex: number; isDownbeatWindow: boolean } {
    const beatsPerSec = this.bpm / 60;
    const totalBeats = this.simTime * beatsPerSec;
    const beatPhase = totalBeats - Math.floor(totalBeats);
    const barIndex = Math.floor(totalBeats / 4);
    // Beat window: within +/- 0.16 of a quarter-note downbeat (~80ms each side at 120 BPM)
    const distToBeat = Math.min(beatPhase, 1 - beatPhase);
    const out = this._beatInfoScratch;
    out.beatPhase = beatPhase;
    out.barIndex = barIndex;
    out.isDownbeatWindow = distToBeat < 0.19;
    return out;
  }

  /**
   * Advance the entire scientific 6DOF fluid simulation by one deterministic fixed substep (dt = 1/120s).
   */
  public step(inputsByCraftId: Record<string, RawKeyState>, dt = FIXED_DT): SimSignals {
    this.simTime += dt;
    this._speederClock = this.simTime;
    this.tickCount += 1;
    this.encounter.elapsed = this.simTime;
    this.recentDiscFire = false;
    this.recentDiscOverdrive = false;
    this.recentHitConfirm = false;
    this.recentSalute = false;
    this.recentDiscHitRing = false;
    this.recentTerrainScrape = false;
    this.recentWaterSplash = false;
    this.recentSlingshot = false;
    this.recentWhipCarve = false;
    this.recentThrottleDetent = false;
    this.recentGlocEnter = false;
    this.recentGlocWakeUp = false;
    this.hitBurstPos = null;

    const beat = this.getBeatInfo();

    // 1. Step orbital planetary system, ambient atmosphere & Biot-Savart trailing wake vortices
    this.gravity.step(this.simTime);
    this.survey?.move(this);
    this.flowField.step(dt, this.simTime);
    this.encounter.skylabProgress = this.flowField.skylabProgress;
    if (this.slingshotChainTimer > 0) {
      this.slingshotChainTimer = Math.max(0, this.slingshotChainTimer - dt);
      if (this.slingshotChainTimer === 0) this.resetSlingshotChain();
    }

    const pilot = this.getPlayer();
    const formation = pilot?.flight?.chorus;
    let wing: AircraftState | undefined;
    if (formation) {
      for (let i = 0; i < this.aircraft.length; i++) {
        if (this.aircraft[i].id === CHORUS) {
          wing = this.aircraft[i];
          break;
        }
      }
    }
    const orbital = pilot && wing && orbitalContact(pilot, wing, dt);
    const strike = orbital ?? (pilot && wing && atmosphericContact(pilot, wing, dt));
    if (formation && orbital) {
      formation.orbitStruck = true;
      formation.breakaway = undefined;
      formation.matchedSeconds = 0;
      formation.orbitPlot = undefined;
      formation.pairReady = false;
    } else if (formation && strike) velvetImpact(formation);

    // 2. Step each aircraft's control law, aerodynamics, 6DOF rigid body, and wake shedding
    for (const craft of this.aircraft) {
      if (craft.isPlayer && this.vehicleMode !== 'aircraft') {
        if (this._craftParked) {
          craft.pos.x = this._parkedCraftPos.x;
          craft.pos.y = this._parkedCraftPos.y;
          craft.pos.z = this._parkedCraftPos.z;
          craft.prevPos.x = this._parkedCraftPos.x;
          craft.prevPos.y = this._parkedCraftPos.y;
          craft.prevPos.z = this._parkedCraftPos.z;
          craft.vel.x = 0;
          craft.vel.y = 0;
          craft.vel.z = 0;
          craft.omega.x = 0;
          craft.omega.y = 0;
          craft.omega.z = 0;
        }
        craft.aero.terrainProximityWarn = false;
        craft.aero.glocActive = false;
        continue;
      }

      if (craft.prevPos && craft.prevPos !== craft.pos) {
        craft.prevPos.x = craft.pos.x;
        craft.prevPos.y = craft.pos.y;
        craft.prevPos.z = craft.pos.z;
      } else {
        craft.prevPos = vClone(craft.pos);
      }
      if (craft.prevQuat && craft.prevQuat !== craft.quat) {
        craft.prevQuat.x = craft.quat.x;
        craft.prevQuat.y = craft.quat.y;
        craft.prevQuat.z = craft.quat.z;
        craft.prevQuat.w = craft.quat.w;
      } else {
        craft.prevQuat = qClone(craft.quat);
      }
      craft.discCooldown = Math.max(0, craft.discCooldown - dt);

      const rawKeys = inputsByCraftId[craft.id] ?? createEmptyRawKeys();

      // Log player input deterministically (capped to last 10k entries to bound RAM)
      if (craft.isPlayer && this.inputLog.length < 10_000) {
        this.inputLog.push({ tick: this.tickCount, craftId: craft.id, keys: { ...rawKeys } });
      }

      // Sample live flow field & composite gravity at craft center
      const centerFlow = this.flowField.sample(
        craft.pos,
        this.simTime,
        craft.id,
        this.terrain,
        this.gravity,
        this.climate
      );
      const immersion = sampleImmersion(craft, this.terrain, centerFlow, this.simTime);
      const atmoProfile = this.atmoProfile;
      const expedition = craft.flight?.expedition;
      const space = expedition ? spaceBlendForWorld(craft.pos.y, atmoProfile) : 0;
      if (space > 0) thinAtmosphere(centerFlow, space);
      craft.flowSample = centerFlow;
      const gSample = this.gravity.sample(craft.pos);

      if (craft.isPlayer) {
        if ((centerFlow.venturiBoost ?? 0) > 0.1) {
          this.encounter.canyonVenturiTime = (this.encounter.canyonVenturiTime ?? 0) + dt;
        }
        if ((centerFlow.ridgeLift ?? 0) > 0.5) {
          this.encounter.ridgeLiftTime = (this.encounter.ridgeLiftTime ?? 0) + dt;
        }
      }

      // Step two-stage High-G Adrenaline & Ultra-High-G Stoll-Mosely G-LOC Physiology BEFORE control law (zero-GC!)
      if (!craft._physiology) {
        craft._physiology = createPilotPhysiologyState();
      }
      const pqx = craft.quat.x;
      const pqy = craft.quat.y;
      const pqz = craft.quat.z;
      const pqw = craft.quat.w;
      const pRightY = 2 * (pqx * pqy + pqw * pqz);
      const pUpY = 1 - 2 * (pqx * pqx + pqz * pqz);
      const pBankRad = Math.atan2(-pRightY, pUpY);
      const pBankAbs = Math.abs(pBankRad);

      const physIn = this._physiologyInput;
      physIn.dt = dt;
      // Controls consume the previous completed step, including its seat exposure.
      physIn.gLoad = craft.flight?.pilotG ?? craft.aero.gLoad;
      physIn.bankRad = pBankRad;
      physIn.aglM = craft.aero.agl ?? centerFlow.terrainAgl ?? craft.pos.y;
      physIn.decohered = craft.decohered;
      physIn.agsmBrace = Boolean(rawKeys.pilotBrace);
      physIn.reentryHeatFactor = craft.aero.reentryHeatFactor ?? 0;
      physIn.ambientTempC = craft.aero.tempC;
      physIn.altitudeM = craft.pos.y;
      physIn.karmanAltitudeM = atmoProfile.karmanAltitudeM;
      const phys = stepPilotPhysiology(craft._physiology, physIn);
      const playerBlackedOut = phys.glocActive && (craft.isPlayer || craft.id === CHORUS) && !craft.decohered;
      if (craft.isPlayer) {
        if (phys.glocEnteredThisTick) this.recentGlocEnter = true;
        if (phys.glocWokeUpThisTick) this.recentGlocWakeUp = true;
      }

      const soloFlight = craft.isPlayer ? (craft.flight as SoloJetFlight | undefined) : undefined;
      const soloRcsActive =
        Boolean(soloFlight) &&
        Boolean(expedition) &&
        !soloFlight!.chorus &&
        craft.pos.y >= SOLO_RCS_KARMAN_FRAC * atmoProfile.karmanAltitudeM &&
        Boolean(rawKeys.signature) &&
        !playerBlackedOut;
      let effectiveRawKeys = rawKeys;
      if (soloRcsActive && soloFlight) {
        effectiveRawKeys = manualJets(rawKeys, this._soloJetFlowScratch, true);
        const j = effectiveRawKeys.jets;
        this._soloJetFlowScratch.x = j ? j.x : 0;
        this._soloJetFlowScratch.y = j ? j.y : 0;
        this._soloJetFlowScratch.z = j ? j.z : 0;
        soloFlight.orbitJets = true;
        soloFlight.jetFlow = this._soloJetFlowScratch;
      } else if (soloFlight && !soloFlight.chorus) {
        soloFlight.orbitJets = false;
        this._soloJetFlowScratch.x = 0;
        this._soloJetFlowScratch.y = 0;
        this._soloJetFlowScratch.z = 0;
        soloFlight.jetFlow = this._soloJetFlowScratch;
      }

      // Update shared Keyboard -> Continuous Control Law when conscious; while blacked out in G-LOC,
      // bypass spring-return control law completely and integrate limp-stick slump directly on _raw*
      // (timestep-invariant, full stall/departure authority, zero TRIM_HOLD recapture!).
      if (playerBlackedOut) {
        const qRef = CRAFT_SPECS[craft.tier].qRef;
        craft.controls.qStiffness = clamp((craft.aero.dynamicPressure - 1400) / qRef, 0, 1);
        craft.controls.stickShaker = clamp(
          (1 - craft.aero.stallMargin) * 0.75 + craft.aero.buffet * 0.65,
          0,
          1
        );
        const slumpAlpha = 1 - Math.exp(-dt * 6.5);
        const prevRawP =
          typeof craft.controls._rawPitch === 'number' && Number.isFinite(craft.controls._rawPitch)
            ? craft.controls._rawPitch
            : craft.controls.pitch;
        const prevRawR =
          typeof craft.controls._rawRoll === 'number' && Number.isFinite(craft.controls._rawRoll)
            ? craft.controls._rawRoll
            : craft.controls.roll;
        const prevRawY =
          typeof craft.controls._rawYaw === 'number' && Number.isFinite(craft.controls._rawYaw)
            ? craft.controls._rawYaw
            : craft.controls.yaw;
        craft.controls._rawPitch = clamp(prevRawP + (phys.limpPitchCmd - prevRawP) * slumpAlpha, -1, 1);
        craft.controls._rawRoll = clamp(prevRawR + (phys.limpRollCmd - prevRawR) * slumpAlpha, -1, 1);
        craft.controls._rawYaw = clamp(prevRawY + (phys.limpYawCmd - prevRawY) * slumpAlpha, -1, 1);
        craft.controls.pitch = shapeControlAxis(craft.controls._rawPitch);
        craft.controls.roll = shapeControlAxis(craft.controls._rawRoll);
        craft.controls.yaw = shapeControlAxis(craft.controls._rawYaw);
        craft.controls.pitchCommand = 0;
        craft.controls.boostRequested = false;
        craft.controls.firePressed = false;
        craft.controls.fireHeld = false;
        craft.controls.resonanceLock = false;
        craft.controls.trimResetPulse = false;
        craft.controls.trimRateDir = 0;
        craft.controls.wingRockSalutePulse = false;
        craft.controls.signature = Math.max(0, craft.controls.signature - dt * 3.0);
        craft.controls._holdEngaged = false;
        const idleSlip = 1 - Math.exp(-dt * 1.15);
        const curLever =
          typeof craft.controls.throttleLever === 'number' && Number.isFinite(craft.controls.throttleLever)
            ? craft.controls.throttleLever
            : craft.controls.throttle;
        craft.controls.throttleLever = clamp(curLever + (0.04 - curLever) * idleSlip, 0, 1);
        craft.controls.throttle = clamp(craft.controls.throttle + (0.04 - craft.controls.throttle) * idleSlip, 0, 1);
        // Unconscious arm weight gently drags trim slightly nose-up so craft genuinely crosses stall break
        if (phys.limpPitchCmd > 0.65) {
          const prevTrim = Number.isFinite(craft.controls.trimPitch) ? craft.controls.trimPitch : 0;
          const nextTrim = clamp(prevTrim + (0.52 - prevTrim) * (1 - Math.exp(-dt * 1.4)), -1, 1);
          craft.controls.trimPitch = nextTrim;
          craft.controls.trimWheelAngle += (nextTrim - prevTrim) * 14.0;
        }
      } else {
        const canToggleGov = craft.tier === 'sol_drifter';
        updateControlLaw(
          craft.controls,
          effectiveRawKeys,
          dt,
          craft.tier,
          craft.aero.dynamicPressure,
          craft.aero.buffet,
          craft.aero.stallMargin,
          canToggleGov
        );

        if (craft.isPlayer && craft.controls.wingRockSalutePulse) {
          this.recentSalute = true;
        }
      }

      // Step persistent throttle detent tracker, laminar afterburner Boost & Apex Whip-Carve energy chain (zero-GC!)
      if (!craft._propulsion) {
        craft._propulsion = createPropulsionState(craft.controls.throttleLever ?? craft.controls.throttle);
      }
      const pIn = this._propulsionInput;
      pIn.dt = dt;
      pIn.tier = craft.tier;
      pIn.boostRequested = Boolean(craft.controls.boostRequested);
      pIn.throttleLever = craft.controls.throttleLever ?? craft.controls.throttle;
      pIn.signature = craft.controls.signature;
      pIn.airspeed = craft.aero.airspeed;
      pIn.gLoad = craft.aero.gLoad;
      pIn.pitch = craft.controls.pitch;
      pIn.roll = craft.controls.roll;
      pIn.bankAbsRad = pBankAbs;
      pIn.isStalled = craft.aero.isStalled;
      pIn.decohered = craft.decohered;
      pIn.laminarFlowScore = space === 1 ? 0 : craft.aero.laminarFlowScore;
      pIn.soarBoostPulse = craft.aero.soarBoostPulse * (1 - space);
      pIn.groundEffectFactor = craft.aero.groundEffectFactor ?? 0;
      pIn.ridgeLift = centerFlow.ridgeLift ?? 0;
      pIn.inPeriapsisZone = gSample.inPeriapsisSlingshotZone;
      pIn.slingshotPulse = craft.aero.slingshotPulse ?? 0;
      pIn.tidalSaddleFactor = gSample.tidalSaddleFactor ?? 0;
      pIn.glocIncapacitated = phys.glocActive && (craft.isPlayer || craft.id === CHORUS);
      const flight = flightOf(craft);
      // Propulsion can travel with the craft. A pending turn belongs to its original world.
      if (craft._propulsion.carveWorld !== flight.world) {
        resetCarve(craft._propulsion);
        craft._propulsion.carveWorld = flight.world;
      }
      const prop = stepPropulsionAndBoost(craft._propulsion, pIn);
      let seqState = this.skillSequences.get(craft.id);
      if (!seqState) {
        seqState = createSkillSequenceState();
        this.skillSequences.set(craft.id, seqState);
      }
      if (
        seqState.crispnessBoost > 0 &&
        seqState.lastSequence !== 'WHIP-CARVE SNAP' &&
        !(seqState.lastSequence === 'APEX THREAD' && !seqState.lastThreadIsArch)
      ) {
        craft._propulsion.controlCrispness = clamp(
          craft._propulsion.controlCrispness + seqState.crispnessBoost,
          0,
          0.35
        );
      }
      flight.carve = prop.carve;
      if (craft.isPlayer) {
        if (prop.whipTriggeredThisTick) this.recentWhipCarve = true;
        if (prop.detentCrossedThisTick) this.recentThrottleDetent = true;
      }

      // Compute real scientific aerodynamic forces & moments
      // (craft._icingFactor physically degrades effective stallAngle by up to -3.5° and Cl_max by up to -16% inside computeWrench)
      const aeroModel = this.aeroModels.get(craft.id) ?? createAeroModel(craft.tier);
      if (craft.controls.trimResetPulse) {
        if (immersion) {
          // Neutral tab lets buoyancy level the hull without changing angular momentum.
          this.setTrim(craft, 0);
          craft.controls._holdPitchRad = 0;
          craft.controls._holdBankRad = 0;
        } else {
          this.solveInFlightTrim(craft, aeroModel);
        }
      }
      const wrench = aeroModel.computeWrench(
        craft, this.flowField, centerFlow, dt, this.simTime, immersion ? this.airTrim.get(craft) : undefined
      );

      if (immersion) {
        blendWaterWrench(craft, wrench, immersion.current, immersion.fraction, gSample.accel.y);
      }
      if (space > 0) vectorInSpace(craft, wrench, space, this.gravity.system.surfaceGravity, atmoProfile,
        playerBlackedOut ? undefined : effectiveRawKeys.jets);

      // Decohered craft lose harmony authority and glide down smoothly out of the Current
      const nonGravityForce = this._scratchNonGravForce;
      nonGravityForce.x = wrench.forceWorld.x;
      nonGravityForce.y = wrench.forceWorld.y;
      nonGravityForce.z = wrench.forceWorld.z;

      // Alpine Wing Icing Parasitic Drag (+18% max drag penalty when wing ice accumulates)
      const preIcing = clamp(craft._icingFactor ?? 0, 0, 1);
      if (preIcing > 0.001) {
        const preVRel = this._scratchVRel;
        preVRel.x = craft.vel.x - centerFlow.velocity.x;
        preVRel.y = craft.vel.y - centerFlow.velocity.y;
        preVRel.z = craft.vel.z - centerFlow.velocity.z;
        const preAirspeed = vLen(preVRel);
        if (preAirspeed > 2.0) {
          const iceDragMag = wrench.dragTotal * (0.18 * preIcing);
          const iceScale = -iceDragMag / preAirspeed;
          nonGravityForce.x += preVRel.x * iceScale;
          nonGravityForce.y += preVRel.y * iceScale;
          nonGravityForce.z += preVRel.z * iceScale;
        }
      }

      const totalForceWorld = this._scratchForceWorld;
      totalForceWorld.x = nonGravityForce.x + gSample.accel.x * craft.mass;
      totalForceWorld.y = nonGravityForce.y + gSample.accel.y * craft.mass;
      totalForceWorld.z = nonGravityForce.z + gSample.accel.z * craft.mass;

      const torqueBody = this._scratchTorqueBody;
      if (craft.decohered) {
        // Gentle spiral-out damping so decoherence looks graceful & honorable
        torqueBody.x = -craft.omega.x * 1600 - 450;
        torqueBody.y = -craft.omega.y * 1600;
        torqueBody.z = -craft.omega.z * 1200 + 800;
      } else {
        torqueBody.x = wrench.torqueBody.x;
        torqueBody.y = wrench.torqueBody.y;
        torqueBody.z = wrench.torqueBody.z;
      }

      // Semi-implicit Euler 6DOF integration
      const velocityBefore = this._scratchVelBefore;
      velocityBefore.x = craft.vel.x;
      velocityBefore.y = craft.vel.y;
      velocityBefore.z = craft.vel.z;
      // Split the shared impact from continuous forces so the pair's
      // constraint work sums to the normal energy lost, even under thrust.
      const kick = strike && (craft === pilot ? strike.player : craft === wing ? strike.wing : undefined);
      const afterContact = kick ? vAdd(velocityBefore, kick) : velocityBefore;
      const accWorld = this._scratchAccWorld;
      const invMass = 1 / craft.mass;
      accWorld.x = totalForceWorld.x * invMass;
      accWorld.y = totalForceWorld.y * invMass;
      accWorld.z = totalForceWorld.z * invMass;
      craft.vel = vAddScaled(afterContact, accWorld, dt);
      const energyBudget = forceWork(craft, wrench, afterContact, nonGravityForce, gSample.accel, dt);

      // Orbital Periapsis Mechanics: True Oberth Kinetic Power Bonus + Moving-Body Gravity Assist + Binary Chain
      let slingshotPulse = Math.max(0, (craft.aero.slingshotPulse ?? 0) - dt * 1.25);
      const oberthWindowPre = gSample.oberthWindowFactor ?? 0;
      let oberthMultiplierNow = 1.0;

      // Lyra bends the rescue trajectory through the sampled acceleration
      // alone. It is not one of the solo circuit's rewarded Oberth rings.
      if (gSample.inPeriapsisSlingshotZone && gSample.dominantBodyId &&
          gSample.dominantBodyId !== LYRA.id && !craft.decohered) {
        const bodyVel = gSample.dominantBodyVel ?? vec3(0, 0, 0);
        const bodyR = gSample.dominantBodyRadius ?? 70;
        const shellR = gSample.dominantBodyShellRadius ?? bodyR * 2.2;
        const pullAccel = gSample.dominantBodyPullAccel ?? 0;
        const deltaPhi = gSample.dominantBodyPotentialDepth ?? 0;
        const dHat = gSample.dominantBodyDir;

        const vRelOrb = vSub(craft.vel, bodyVel);
        const speedRelOrb = vLen(vRelOrb);
        const speedWorld = vLen(craft.vel);

        // True periapsis tangency: radial velocity near zero (|v_rel · r̂| / |v_rel| < 0.55)
        const radialFrac = Math.abs(vDot(vRelOrb, dHat)) / Math.max(1, speedRelOrb);
        const tangencyQuality = clamp(1 - radialFrac / 0.55, 0, 1);
        const tangentialSpeed = speedRelOrb * Math.sqrt(Math.max(0, 1 - radialFrac * radialFrac));

        // Proximity inside periapsis shell (1.0 near surface skim -> 0.0 at outer shell boundary)
        const shellSpan = Math.max(20, shellR - bodyR);
        const shellDepth = clamp(1 - Math.max(0, gSample.dominantBodyDist) / shellSpan, 0, 1);
        // Smooth high-speed saturation envelope keeps orbital slingshots strictly finite & bounded
        const speedHeadroom = clamp(1 - (speedWorld - 135) / 80, 0, 1);

        // 1. Moving-Body Gravity-Assist Momentum Transfer:
        //    Passing BEHIND a planetoid's orbital velocity (dHat · body.vel > 0) rotates v_rel toward
        //    +body.vel and adds world-frame kinetic energy (+2*V*V_p*sin(delta)); passing AHEAD
        //    (dHat · body.vel < 0) curves & decelerates (-2*V*V_p*sin(delta)) cleanly!
        const bodySpeed = vLen(bodyVel);
        let assistAlign = 0;
        if (bodySpeed > 0.5 && tangencyQuality > 0) {
          assistAlign = vDot(dHat, bodyVel) / bodySpeed;
          const assistAccel = clamp(
            assistAlign *
              (pullAccel / GRAVITY) *
              (bodySpeed / 45) *
              tangencyQuality *
              (0.45 + 0.55 * shellDepth) *
              6.2,
            -8.5,
            8.5
          );
          const boundedAssist = assistAccel > 0 ? assistAccel * speedHeadroom : assistAccel;
          const bodyVelHat = vScale(bodyVel, 1 / bodySpeed);
          const vWorldHat = speedWorld > 1 ? vScale(craft.vel, 1 / speedWorld) : bodyVelHat;
          // Combine orbital momentum transfer (along body.vel) and hyperbolic kinetic energy transfer (along v_craft)
          const beforeAssist = kinetic(craft.vel);
          craft.vel = vAddScaled(craft.vel, bodyVelHat, boundedAssist * 0.55 * dt);
          craft.vel = vAddScaled(craft.vel, vWorldHat, boundedAssist * 0.45 * dt);
          energyBudget.moonAssist = kinetic(craft.vel) - beforeAssist;
        }

        // 2. True Oberth Periapsis Kinetic Power Bonus:
        //    Thrusting (throttle > 0.55 or active Boost) prograde & tangent deep inside a gravity well
        //    compounds with local potential depth ΔΦ: Δv_pot = sqrt(v^2 + 2ΔΦ) - v!
        //    oberthMultiplierNow is BOTH the real physical acceleration multiplier AND the live cockpit readout!
        let oberthActive = false;
        const effOberthThrottle = clamp(
          craft.controls.throttle + (prop.boostLevel > 0.05 ? prop.boostLevel * 0.65 : 0),
          0,
          1.65
        );
        if (effOberthThrottle > 0.55 && tangencyQuality > 0 && speedWorld > 25 && deltaPhi > 10) {
          const qx = craft.quat.x;
          const qy = craft.quat.y;
          const qz = craft.quat.z;
          const qw = craft.quat.w;
          const fx = -2 * (qx * qz + qw * qy);
          const fy = 2 * (qw * qx - qy * qz);
          const fz = -(1 - 2 * (qx * qx + qy * qy));
          const progradeAlign = clamp(
            (fx * craft.vel.x + fy * craft.vel.y + fz * craft.vel.z) / speedWorld,
            0,
            1
          );
          if (progradeAlign > 0.35) {
            const thrustFrac = clamp((effOberthThrottle - 0.55) / 0.45, 0, 1.65);
            const nomThrust = CRAFT_SPECS[craft.tier].maxThrust;
            const aThrustNom = (effOberthThrottle * nomThrust) / craft.mass;
            const oberthPotentialRatio =
              (Math.sqrt(speedWorld * speedWorld + 2 * deltaPhi) - speedWorld) / Math.max(25, speedWorld);
            const candOberthMult = clamp(
              1 +
                oberthWindowPre *
                  tangencyQuality *
                  progradeAlign *
                  (0.45 * clamp(thrustFrac, 0, 1) + 0.75 * prop.boostLevel),
              1,
              2.2
            );
            const oberthAccel = clamp(
              aThrustNom *
                oberthPotentialRatio *
                (0.4 + 0.6 * thrustFrac) *
                tangencyQuality *
                (0.45 + 0.55 * shellDepth) *
                progradeAlign *
                candOberthMult *
                4.8,
              0,
              19.5
            );
            const effectiveOberthAccel = oberthAccel * speedHeadroom;
            if (effectiveOberthAccel > 0.05) {
              const vHat = vScale(craft.vel, 1 / speedWorld);
              const beforeBurn = kinetic(craft.vel);
              craft.vel = vAddScaled(craft.vel, vHat, effectiveOberthAccel * dt);
              energyBudget.oberthAssist = kinetic(craft.vel) - beforeBurn;
              oberthMultiplierNow = candOberthMult;
              oberthActive = true;
            }
          }
        }

        // Reward skillful high-speed tangential periapsis passes (Oberth burn or moving-body gravity assist)
        // Per-body cooldown allows immediate Binary Slingshot Chains (hopping Moon A -> Moon B)!
        const skillfulPass =
          tangencyQuality > 0 &&
          tangentialSpeed > 52 &&
          Math.max(craft.aero.airspeed, speedWorld) > 64 &&
          (oberthActive || assistAlign > 0.1 || tangencyQuality > 0.25);

        if (skillfulPass) {
          slingshotPulse = 1.0;
          if (craft.isPlayer && !this.honorCooldowns.has('orbital_slingshot_global')) {
            const bodyCooldownKey = `orbital_slingshot_${gSample.dominantBodyId}`;
            if (!this.honorCooldowns.has(bodyCooldownKey)) {
            this.recentSlingshot = true;
            this.encounter.slingshotsCompleted = (this.encounter.slingshotsCompleted ?? 0) + 1;
            const hoppedBody =
              this.slingshotChainTimer > 0 &&
              this.lastSlingshotBodyId !== null &&
              this.lastSlingshotBodyId !== gSample.dominantBodyId;
            this.slingshotChain = hoppedBody ? Math.min(4, this.slingshotChain + 1) : 1;
            this.lastSlingshotBodyId = gSample.dominantBodyId;
            this.slingshotChainTimer = 18.0;

            const chainBonus = (this.slingshotChain - 1) * 4;
            const honorDelta = 8 + chainBonus;
            this.encounter.honorScore = clamp(this.encounter.honorScore + honorDelta, 0, 100);
            if (hoppedBody && craft._propulsion) {
              // Binary slingshot hop surges Boost capacitor to 100% & clears overheat!
              craft._propulsion.boostCharge = 1.0;
              craft._propulsion.boostOverheated = false;
            }
            const chainPrefix =
              this.slingshotChain > 1 ? `${this.slingshotChain}× Binary ` : '';
            const maneuverLabel = oberthActive ? `${chainPrefix}Oberth Slingshot` : `${chainPrefix}Orbital Slingshot`;
            this.encounter.honorEvents.push({
              time: this.simTime,
              kind: 'orbital_slingshot',
              delta: honorDelta,
              description: `${maneuverLabel} around ${gSample.dominantBodyName ?? 'Planetoid'}`,
            });
            if (this.encounter.honorEvents.length > 32) this.encounter.honorEvents.shift();
            this.honorCooldowns.set(bodyCooldownKey, 6.0);
            this.honorCooldowns.set('orbital_slingshot_global', 1.2);
            }
          }
        }
      }

      // D8 Space Dynamics: strictly gated to solo expedition aircraft (!flight.chorus)
      // and high-altitude/reentry regimes so low-altitude flight & 26-leg crewJourney stay bit-identical.
      let reentryAxialG = 0;
      if (craft.isPlayer && this.vehicleMode === 'aircraft' && expedition && !flight.chorus) {
        const preSpeed = Math.hypot(craft.vel.x, craft.vel.y, craft.vel.z);
        const prevHeat = flight.reentryHeat ?? 0;
        let chronosDiveBlend = 0;
        if (craft.pos.y > 0.38 * atmoProfile.karmanAltitudeM) {
          computeHighAltMachAssist(
            craft.pos.y,
            atmoProfile.karmanAltitudeM,
            prop.boostActive,
            craft.tier === 'chronos_dart',
            craft.vel.y,
            this._highAltMachOut,
            preSpeed,
            wrench.speedOfSound
          );
          const powerFactor = prop.boostActive
            ? 1
            : smoothstep(0.05, 0.55, craft.controls.throttle);
          const isDiveOrReentryRegime =
            this._highAltMachOut.regime === 'STEEP_REENTRY' ||
            this._highAltMachOut.regime === 'CHRONOS_DIVE';
          const reentryHeatTaper = prop.boostActive
            ? 1
            : isDiveOrReentryRegime
              ? 1 - smoothstep(0.15, 0.35, prevHeat)
              : 1;
          const assistGate = powerFactor * reentryHeatTaper;
          const coolDiveBlend =
            smoothstep(0.55, 0.75, craft.controls.throttle) *
            (1 - smoothstep(0.15, 0.35, prevHeat));
          const pitchDiveActive =
            craft.controls.pitch < -0.25 || (craft.controls.pitchCommand ?? 0) < -0.25 ? 1 : 0;
          const diveIntent = prop.boostActive ? 1 : Math.max(pitchDiveActive, coolDiveBlend);
          const isChronosDiveRegime =
            craft.tier === 'chronos_dart' &&
            (this._highAltMachOut.regime === 'CHRONOS_DIVE' ||
              this._highAltMachOut.regime === 'STEEP_REENTRY');
          chronosDiveBlend =
            !playerBlackedOut && isChronosDiveRegime ? assistGate * diveIntent : 0;
          if (
            !playerBlackedOut &&
            this._highAltMachOut.active &&
            this._highAltMachOut.extraAccelMs2 > 0 &&
            preSpeed < this._highAltMachOut.targetSpeedMs
          ) {
            const rawExtraAccel =
              this._highAltMachOut.regime === 'CHRONOS_DIVE' ||
              this._highAltMachOut.regime === 'STEEP_REENTRY'
                ? (46 + 52 * (isChronosDiveRegime ? diveIntent : 0)) *
                  this._highAltMachOut.assistFactor
                : this._highAltMachOut.extraAccelMs2;
            const effectiveExtraAccel = rawExtraAccel * assistGate;
            if (effectiveExtraAccel > 0) {
              const qx = craft.quat.x;
              const qy = craft.quat.y;
              const qz = craft.quat.z;
              const qw = craft.quat.w;
              const fx = -2 * (qx * qz + qw * qy);
              const fy = 2 * (qw * qx - qy * qz);
              const fz = -(1 - 2 * (qx * qx + qy * qy));
              const maxStepDv = this._highAltMachOut.targetSpeedMs - preSpeed;
              const dv = Math.min(effectiveExtraAccel * dt, maxStepDv);
              const beforeMach = kinetic(craft.vel);
              craft.vel.x += fx * dv;
              craft.vel.y += fy * dv;
              craft.vel.z += fz * dv;
              energyBudget.thrust += kinetic(craft.vel) - beforeMach;
            }
          }
          const rawWaveDragScale = clamp(this._highAltMachOut.waveDragScale, 0.25, 1.0);
          const effWaveDragScale = playerBlackedOut
            ? 1.0
            : lerp(1.0, rawWaveDragScale, assistGate);
          this._activeWaveDragScale = effWaveDragScale;
          if (effWaveDragScale < 0.999 && wrench.dragTotal > 0 && preSpeed > 2) {
            const relVx = craft.vel.x - centerFlow.velocity.x;
            const relVy = craft.vel.y - centerFlow.velocity.y;
            const relVz = craft.vel.z - centerFlow.velocity.z;
            const relSpeed = Math.hypot(relVx, relVy, relVz);
            if (relSpeed > 2) {
              const reliefMag = wrench.dragTotal * (1 - effWaveDragScale);
              const reliefDv = Math.min((reliefMag / craft.mass) * dt, relSpeed * 0.25);
              const invRel = 1 / relSpeed;
              const beforeWave = kinetic(craft.vel);
              craft.vel.x += relVx * invRel * reliefDv;
              craft.vel.y += relVy * invRel * reliefDv;
              craft.vel.z += relVz * invRel * reliefDv;
              energyBudget.aerodynamics += kinetic(craft.vel) - beforeWave;
            }
          }
        } else {
          this._highAltMachOut.assistFactor = 0;
          this._highAltMachOut.extraAccelMs2 = 0;
          this._highAltMachOut.waveDragScale = 1;
          this._highAltMachOut.targetSpeedMs = 0;
          this._highAltMachOut.active = false;
          this._highAltMachOut.regime = 'NONE';
          this._activeWaveDragScale = 1.0;
        }

        const curSpeed = Math.hypot(craft.vel.x, craft.vel.y, craft.vel.z);
        if (
          craft.vel.y < 3.2 &&
          prevHeat >= 0.10 &&
          craft.pos.y >= 0.55 * atmoProfile.karmanAltitudeM &&
          curSpeed >= 95
        ) {
          // Compute non-gravity body-up load inline (zero-GC) so SHALLOW skip lift scales against actual aero normal G.
          const qx = craft.quat.x;
          const qy = craft.quat.y;
          const qz = craft.quat.z;
          const qw = craft.quat.w;
          const upX = 2 * (qx * qy - qw * qz);
          const upY = 1 - 2 * (qx * qx + qz * qz);
          const upZ = 2 * (qy * qz + qw * qx);
          const estAeroNormalG =
            dt > 0
              ? (((craft.vel.x - velocityBefore.x) * upX +
                  (craft.vel.y - velocityBefore.y) * upY +
                  (craft.vel.z - velocityBefore.z) * upZ) /
                  dt -
                  (gSample.accel.x * upX + gSample.accel.y * upY + gSample.accel.z * upZ)) /
                GRAVITY
              : undefined;
          computeReentryForces(
            craft.vel.y,
            curSpeed,
            centerFlow.density,
            pBankAbs,
            prevHeat,
            false,
            this._reentryForcesOut,
            estAeroNormalG
          );
          const diveAltCut =
            1 -
            smoothstep(
              0.84 * atmoProfile.karmanAltitudeM,
              0.92 * atmoProfile.karmanAltitudeM,
              craft.pos.y
            );
          const boostHeatDamp = prop.boostActive
            ? 1 - 0.35 * smoothstep(0.65, 0.95, prevHeat)
            : 1;
          const dragSurgeAccel =
            chronosDiveBlend > 0 && diveAltCut > 0
              ? this._reentryForcesOut.dragSurgeAccel *
                (1 - 0.78 * chronosDiveBlend * diveAltCut * boostHeatDamp)
              : this._reentryForcesOut.dragSurgeAccel;
          const dragDv =
            dragSurgeAccel > 0 && curSpeed > 1
              ? Math.min(dragSurgeAccel * dt, curSpeed * 0.25)
              : 0;
          const skipDv = this._reentryForcesOut.skipLiftAccel * dt;
          if (dragDv > 0 || skipDv > 0) {
            const beforeReentry = kinetic(craft.vel);
            if (dragDv > 0) {
              const invS = 1 / curSpeed;
              craft.vel.x -= craft.vel.x * invS * dragDv;
              craft.vel.y -= craft.vel.y * invS * dragDv;
              craft.vel.z -= craft.vel.z * invS * dragDv;
              if (dt > 0) {
                const rawDragG = (dragDv / dt) / GRAVITY;
                // Couple a controlled fraction (0.86) of chest-to-back (+Gx) braking during steep entry
                // so STEEP reports ~4.0-5.8G on SEAT G without false G-LOC while SHALLOW/OPTIMAL stay untouched.
                reentryAxialG = rawDragG * 0.86 * smoothstep(2.2, 3.6, rawDragG);
              }
            }
            if (skipDv > 0) {
              craft.vel.y += skipDv;
            }
            energyBudget.aerodynamics += kinetic(craft.vel) - beforeReentry;
          }
        } else {
          this._reentryForcesOut.dragSurgeAccel = 0;
          this._reentryForcesOut.skipLiftAccel = 0;
          this._reentryForcesOut.heatDelta = 0;
          this._reentryForcesOut.gLoadHint = 0;
        }
      } else if (craft.isPlayer) {
        this._highAltMachOut.assistFactor = 0;
        this._highAltMachOut.extraAccelMs2 = 0;
        this._highAltMachOut.waveDragScale = 1;
        this._highAltMachOut.targetSpeedMs = 0;
        this._highAltMachOut.active = false;
        this._highAltMachOut.regime = 'NONE';
        this._activeWaveDragScale = 1.0;
        this._reentryForcesOut.dragSurgeAccel = 0;
        this._reentryForcesOut.skipLiftAccel = 0;
        this._reentryForcesOut.heatDelta = 0;
        this._reentryForcesOut.gLoadHint = 0;
      }

      craft.pos = vAddScaled(craft.pos, craft.vel, dt);

      // Flight to the swept point precedes the change in momentum.
      if (strike && kick) craft.pos = vAddScaled(craft.pos, kick, -strike.time);

      const beforeConstraints = kinetic(craft.vel);
      const karman = craft.flight?.chorus ? SPACE_ALTITUDE : atmoProfile.karmanAltitudeM;
      const partner = expedition && craft.prevPos.y >= karman && craft.pos.y < karman
        ? this.aircraft.find(a => craft.id === CHORUS ? a.isPlayer : a.id === CHORUS) : undefined;
      let beforeImpact = expedition ? containRegion(craft, dt, karman, partner) : undefined;

      // Orbiting Planetoid Atmospheric Surface Clearance
      let postGSample = this.gravity.bodies.length > 0 ? this.gravity.sample(craft.pos) : gSample;
      if (postGSample.dominantBodyId && postGSample.dominantBodyDist < ORBIT_CLEARANCE) {
        const pushOut = ORBIT_CLEARANCE - postGSample.dominantBodyDist;
        const outwardDir =
          vLen(postGSample.dominantBodyDir) > 0.5
            ? vScale(postGSample.dominantBodyDir, -1)
            : vec3(0, 1, 0);
        craft.pos = vAddScaled(craft.pos, outwardDir, pushOut);
        const vInward = vDot(craft.vel, postGSample.dominantBodyDir);
        if (vInward > 0) {
          beforeImpact ??= vClone(craft.vel);
          craft.vel = vAddScaled(craft.vel, postGSample.dominantBodyDir, -1.35 * vInward);
        }
        this.hitBurstPos = vClone(craft.pos);
        postGSample = this.gravity.sample(craft.pos);
      }

      // Real Terrain Cushion, Water Surface Skimming & Scrape Bounce Recovery
      let tSample = this.terrain.sample(craft.pos, craft.wingspan);
      // Resolve the bed before classifying a steep bank as a dry landing.
      const bedStrike = immersion
        ? seabedContact(this.terrain, craft.prevPos, craft.pos, tSample.height) : null;
      if (bedStrike) {
        craft.pos = bedStrike.pos;
        tSample = this.terrain.sample(craft.pos, craft.wingspan);
      }
      // A glancing contact can last hundreds of physics steps. Keep solving
      // the slide, but rearm the impact cue only after half a metre of daylight.
      if (!immersion || (!bedStrike && craft.pos.y - tSample.height > HULL_CLEARANCE + 0.5)) {
        this.scrapingBed.delete(craft);
      }
      const sea = waveContact(this.terrain, craft.pos, tSample, this.simTime, craft.wingspan);
      const diveHeld = rawKeys.pitchDown && !rawKeys.pitchUp && !playerBlackedOut;
      if (!tSample.overWater || tSample.agl >= 4) this.touchingWater.delete(craft);
      const touchingWater = this.touchingWater.has(craft);
      const contact = waterContact(craft, tSample, diveHeld, touchingWater, sea);
      if (contact === 'dive') {
        // Keep the air setting on the exposed wing during both transitions.
        this.airTrim.set(craft, craft.controls.trimPitch);
        this.setTrim(craft, 0);
      }
      if (contact !== 'clear' && !touchingWater) {
        this.touchingWater.add(craft);
        if (contact === 'skip') craft.harmony = Math.max(1, craft.harmony - 3);
        if (craft.isPlayer) {
          this.recentWaterSplash = true;
          this.hitBurstPos = vClone(craft.pos);
        }
      }
      const hFloor = tSample.height + HULL_CLEARANCE;
      if (contact === 'skip' && sea) {
        beforeImpact ??= vClone(craft.vel);
        const support = hullSupport(this.terrain, craft.pos, this.simTime, craft.wingspan, sea);
        skim(craft, support, touchingWater, dt);
        tSample.agl = HULL_CLEARANCE;
        tSample.groundEffectFactor = groundProximity(tSample.agl, craft.wingspan);
      } else if (bedStrike || craft.pos.y < hFloor) {
        beforeImpact ??= vClone(craft.vel);
        // A one-metre step into a cliff can leave the nose tens of
        // metres below the endpoint height. Resolve the first crossing,
        // then slide the unused part of the step along the local face.
        // Clear airborne frames never pay for a second terrain query.
        const strike = bedStrike ?? (craft.prevPos.y >=
          this.terrain.heightAt(craft.prevPos.x, craft.prevPos.z) + HULL_CLEARANCE
          ? seabedContact(this.terrain, craft.prevPos, craft.pos, tSample.height)
          : null);
        if (strike) craft.pos = strike.pos;
        else craft.pos.y = hFloor; // Already embedded, e.g. an externally placed aircraft.
        const normal = strike?.normal ?? tSample.normal;
        const vInward = vDot(craft.vel, normal);
        if (vInward < 0) {
          craft.vel = vAddScaled(craft.vel, normal, -(1 + ROCK_RESTITUTION) * vInward);
        }
        if (craft.vel.y < 2.0) {
          craft.vel.y = 2.0;
        }
        // Gentle upward aerodynamic pull-up pitch recovery
        craft.omega.x = Math.max(craft.omega.x, 0.45);
        craft.omega.z *= 0.55;
        const scrapeKey = `terrain_scrape_${craft.id}`;
        if (!this.honorCooldowns.has(scrapeKey)) {
          craft.harmony = Math.max(1, craft.harmony - 12);
          this.honorCooldowns.set(scrapeKey, 1.4);
        }
        if (!this.scrapingBed.has(craft)) {
          if (craft.isPlayer) this.recentTerrainScrape = true;
          this.hitBurstPos = vClone(craft.pos);
        }
        if (bedStrike) this.scrapingBed.add(craft);
        tSample = this.terrain.sample(craft.pos, craft.wingspan);
        waveContact(this.terrain, craft.pos, tSample, this.simTime, craft.wingspan);
      } else if (!expedition && craft.pos.y > 1100) {
        craft.pos.y = 1100;
        if (craft.vel.y > 0) {
          beforeImpact ??= vClone(craft.vel);
          craft.vel.y *= 0.6;
        }
        tSample = this.terrain.sample(craft.pos, craft.wingspan);
      }

      // Isolate instantaneous contact corrections from sustained loads, including
      // the soft arena return. The work and hull readings keep the full impulse.
      const impactVelocity = beforeImpact && vSub(craft.vel, beforeImpact);
      publishDepth(craft, tSample);
      const clearance = craft.flight?.bottomClearanceM;
      const wet = clearance != null;
      if (immersion && !wet) {
        this.setTrim(craft, this.airTrim.get(craft) ?? 0);
        this.airTrim.delete(craft);
      }
      const agl = clearance ?? tSample.agl;
      const postVRel = this._scratchVRel;
      postVRel.x = craft.vel.x - centerFlow.velocity.x;
      postVRel.y = craft.vel.y - centerFlow.velocity.y;
      postVRel.z = craft.vel.z - centerFlow.velocity.z;
      const postAirspeed = vLen(postVRel);
      const cSample = this.climate.sample(
        craft.pos,
        tSample.agl,
        tSample.overWater,
        this.simTime,
        postAirspeed
      );
      if (space > 0) thinClimate(cSample, space);
      const solarSample = sampleSolarOcclusion(
        this._solarScratch,
        craft.pos,
        this.climate.config.sunDir,
        cSample.tempC,
        Math.max(0, tSample.agl),
        cSample.inCloudFactor,
        this.terrain,
        this.landmarks
      );
      const effTempC = cSample.tempC + solarSample.shadeOatDropC;

      // Alpine Wing Icing Accumulation & Melting ODE (bleed-air anti-ice actively melts ice even below 0°C!)
      const antiIceOn = Boolean(craft.controls.antiIceEnabled);
      const effFrostOnGlass = antiIceOn ? cSample.frostOnGlass * 0.22 : cSample.frostOnGlass;
      let icingFactor = clamp(craft._icingFactor ?? 0, 0, 1);
      if (antiIceOn) {
        // Active compressor bleed-air heating clears wing ice even in -6°C alpine clouds!
        icingFactor = Math.max(0, icingFactor - 0.55 * dt);
      } else if (effTempC > 2.0) {
        const meltRate = 0.45 + clamp((effTempC - 2.0) * 0.08, 0, 1.2);
        icingFactor = Math.max(0, icingFactor - meltRate * dt);
      } else if (cSample.frostOnGlass > 0.01) {
        const targetIce = clamp(cSample.frostOnGlass * 1.15, 0, 1);
        const accRate = 0.24 + 0.34 * cSample.frostOnGlass;
        if (targetIce > icingFactor) {
          icingFactor += (targetIce - icingFactor) * (1 - Math.exp(-dt * accRate));
        } else {
          icingFactor += (targetIce - icingFactor) * (1 - Math.exp(-dt * 0.08));
        }
      } else {
        icingFactor = Math.max(0, icingFactor - 0.04 * dt);
      }
      icingFactor = clamp(icingFactor, 0, 1);
      craft._icingFactor = icingFactor;

      // Soft horizontal arena dome (radius 1950m) gently curves straying craft back into the Current
      const horizDist = Math.hypot(craft.pos.x, craft.pos.z);
      if (!expedition && horizDist > 1950) {
        const pull = (horizDist - 1950) * 0.08;
        craft.vel.x -= (craft.pos.x / horizDist) * pull * dt * 6;
        craft.vel.z -= (craft.pos.z / horizDist) * pull * dt * 6;
      }

      energyBudget.constraints = kinetic(craft.vel) - beforeConstraints;
      if (kick) energyBudget.constraints += kinetic(afterContact) - kinetic(velocityBefore);
      energyBudget.kineticDelta = kinetic(craft.vel) - kinetic(velocityBefore);

      // Euler's rotational equations in principal body axes: I*wDot = tau - w x (I*w)
      const Iw = this._scratchIw;
      Iw.x = craft.inertia.x * craft.omega.x;
      Iw.y = craft.inertia.y * craft.omega.y;
      Iw.z = craft.inertia.z * craft.omega.z;
      const gyroTerm = this._scratchGyroTerm;
      gyroTerm.x = craft.omega.y * Iw.z - craft.omega.z * Iw.y;
      gyroTerm.y = craft.omega.z * Iw.x - craft.omega.x * Iw.z;
      gyroTerm.z = craft.omega.x * Iw.y - craft.omega.y * Iw.x;
      const alphaAng = this._scratchAlphaAng;
      alphaAng.x = (torqueBody.x - gyroTerm.x) / craft.inertia.x;
      alphaAng.y = (torqueBody.y - gyroTerm.y) / craft.inertia.y;
      alphaAng.z = (torqueBody.z - gyroTerm.z) / craft.inertia.z;
      craft.omega.x += alphaAng.x * dt;
      craft.omega.y += alphaAng.y * dt;
      craft.omega.z += alphaAng.z * dt;
      // Safety angular-rate cap to prevent numerical explosion on extreme wake spikes
      craft.omega.x = clamp(craft.omega.x, -5.5, 5.5);
      craft.omega.y = clamp(craft.omega.y, -4.5, 4.5);
      craft.omega.z = clamp(craft.omega.z, -7.5, 7.5);

      craft.quat = qIntegrateBodyOmega(craft.quat, craft.omega, dt);

      // Compute telemetry & dynamic-soaring shear-layer crossing detection
      const vRelNow = this._scratchVRel;
      vRelNow.x = craft.vel.x - centerFlow.velocity.x;
      vRelNow.y = craft.vel.y - centerFlow.velocity.y;
      vRelNow.z = craft.vel.z - centerFlow.velocity.z;
      const airspeed = vLen(vRelNow);
      const qDyn = 0.5 * centerFlow.density * airspeed * airspeed;
      // Air-relative specific energy E_s = h + V_air^2 / (2 * g_surface) uses the planet's surface gravity
      // for the legacy soaring cue. Use energyBudget for unclipped world-frame work.
      const gSurface = Math.max(1.0, this.gravity.system.surfaceGravity);
      const specificEnergy = craft.pos.y + (airspeed * airspeed) / (2 * gSurface);
      const energyRate = clamp((specificEnergy - craft._prevSpecificEnergy) / dt, -80, 120);
      craft._prevSpecificEnergy = specificEnergy;

      // Detect active shear-layer crossing for dynamic soaring HUD feedback & audio stabs
      let soarBoostPulse = Math.max(0, craft.aero.soarBoostPulse - dt * 1.4);
      if (this.flowField.shearLayers.length > 0) {
        const primaryLayer = this.flowField.shearLayers[0];
        const side = craft.pos.y >= primaryLayer.altitude ? 1 : -1;
        if (
          craft._lastShearSide !== 0 &&
          side !== craft._lastShearSide &&
          centerFlow.shearProximity > 0.2 &&
          energyRate > 2.5
        ) {
          soarBoostPulse = 1.0;
          if (craft.isPlayer) {
            this.encounter.soarCrossingsCompleted += 1;
            this.encounter.honorScore = clamp(this.encounter.honorScore + 2, 0, 100);
          }
        }
        craft._lastShearSide = side;
      }

      // Project the actual velocity impulse on the reported body axis. Remove
      // the gravity vector used by the integrator, including moving moon wells.
      const qx = craft.quat.x;
      const qy = craft.quat.y;
      const qz = craft.quat.z;
      const qw = craft.quat.w;
      const upX = 2 * (qx * qy - qw * qz);
      const upY = 1 - 2 * (qx * qx + qz * qz);
      const upZ = 2 * (qy * qz + qw * qx);
      const fwdX = -2 * (qx * qz + qw * qy);
      const fwdY = 2 * (qw * qx - qy * qz);
      const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
      const rightX = 1 - 2 * (qy * qy + qz * qz);
      const rightY = 2 * (qx * qy + qw * qz);
      const rightZ = 2 * (qx * qz - qw * qy);
      const fwd = this._scratchFwd;
      fwd.x = fwdX;
      fwd.y = fwdY;
      fwd.z = fwdZ;
      const dv = this._scratchDv;
      dv.x = craft.vel.x - velocityBefore.x;
      dv.y = craft.vel.y - velocityBefore.y;
      dv.z = craft.vel.z - velocityBefore.z;
      const normalAccel = dt > 0
        ? ((dv.x * upX + dv.y * upY + dv.z * upZ) / dt -
            (gSample.accel.x * upX + gSample.accel.y * upY + gSample.accel.z * upZ)) /
          GRAVITY
        : craft.aero.gLoad;
      const feltG =
        reentryAxialG > 0 && normalAccel > -2.6
          ? Math.hypot(normalAccel, reentryAxialG)
          : normalAccel;
      const impactG = dt > 0
        ? ((impactVelocity
            ? impactVelocity.x * upX + impactVelocity.y * upY + impactVelocity.z * upZ
            : 0) +
            (kick ? kick.x * upX + kick.y * upY + kick.z * upZ : 0)) /
          (GRAVITY * dt)
        : 0;
      stepInertialSupport(flight, feltG, dt, impactG);

      // Pure aerodynamic separation stall (automatically scales V_stall ~ sqrt(W / (rho * S * Cl_max)) across planets,
      // and triggers earlier when alpine wing icing lowers effective stallAngle & Cl_max!)
      const isStalled = space < 1 && (wrench.separationX < 0.48 ||
        (!wet && craft.tier !== 'velvet_saucer' && airspeed < 14 * (1 + 0.09 * icingFactor)));
      if (isStalled) {
        craft._stalledTimer += dt;
        craft._flowStreakSec = 0;
      } else {
        if (craft.isPlayer && this.wasPlayerStalled && craft._stalledTimer > 0.35) {
          this.encounter.stallRecoveryCompleted = true;
        }
        craft._stalledTimer = 0;
      }
      if (craft.isPlayer) {
        this.wasPlayerStalled = isStalled;
      }

      // Compute clean Laminar Flow Score (0..1)
      const attachedFactor = wrench.separationX;
      const speedFactor = clamp((airspeed - 36) / 68, 0, 1);
      const boostFactor = clamp(
        (Math.max(0, energyRate) / 28) * 0.25 +
          (centerFlow.wakeUpwash / 12) * 0.2 +
          (centerFlow.thermalUpdraft / 12) * 0.15 +
          ((centerFlow.ridgeLift ?? 0) / 14) * 0.15 +
          slingshotPulse * 0.15,
        0,
        0.38
      );
      const laminarFlowScore = (1 - space) * clamp(
        attachedFactor * 0.55 + speedFactor * 0.35 + boostFactor - centerFlow.wakeCoreHazard * 0.45,
        0,
        1
      );
      if (laminarFlowScore > 0.78 && !isStalled) {
        craft._flowStreakSec += dt;
      } else {
        craft._flowStreakSec = Math.max(0, craft._flowStreakSec - dt * 1.5);
      }

      // Shed real Biot-Savart trailing wingtip vortices: Gamma = L / (rho * V * b'), b' = pi*b/4
      const bPrime = (Math.PI * craft.wingspan) / 4;
      const gamma =
        airspeed > 18
          ? clamp(wrench.liftTotal / (Math.max(0.2, centerFlow.density) * airspeed * bPrime), -130, 130)
          : 0;
      const wakeScale = craft.upgrades.vortexSculptor ? 1.32 : 1.0;

      craft._vortexEmitAccum += dt;
      if (craft._vortexEmitAccum >= 0.14 && !craft.decohered) {
        craft._vortexEmitAccum = 0;
        const halfSpan = craft.wingspan * 0.48;
        const leftTip = this._scratchLeftTip;
        leftTip.x = craft.pos.x - rightX * halfSpan - fwdX * 0.5;
        leftTip.y = craft.pos.y - rightY * halfSpan - fwdY * 0.5;
        leftTip.z = craft.pos.z - rightZ * halfSpan - fwdZ * 0.5;
        const rightTip = this._scratchRightTip;
        rightTip.x = craft.pos.x + rightX * halfSpan - fwdX * 0.5;
        rightTip.y = craft.pos.y + rightY * halfSpan - fwdY * 0.5;
        rightTip.z = craft.pos.z + rightZ * halfSpan - fwdZ * 0.5;
        if (craft._prevLeftTip && craft._prevRightTip && Math.abs(gamma) > 6) {
          // Right wingtip (+X) carries +gamma (outboard right upwash); left tip carries -gamma (outboard left upwash)
          this.flowField.emitVortexSegment(
            craft.id,
            rightTip,
            craft._prevRightTip,
            gamma * wakeScale,
            1.75
          );
          this.flowField.emitVortexSegment(
            craft.id,
            leftTip,
            craft._prevLeftTip,
            -gamma * wakeScale,
            1.75
          );
        }
        if (craft._prevLeftTip) {
          craft._prevLeftTip.x = leftTip.x;
          craft._prevLeftTip.y = leftTip.y;
          craft._prevLeftTip.z = leftTip.z;
        } else {
          craft._prevLeftTip = { x: leftTip.x, y: leftTip.y, z: leftTip.z };
        }
        if (craft._prevRightTip) {
          craft._prevRightTip.x = rightTip.x;
          craft._prevRightTip.y = rightTip.y;
          craft._prevRightTip.z = rightTip.z;
        } else {
          craft._prevRightTip = { x: rightTip.x, y: rightTip.y, z: rightTip.z };
        }
      }

      // T3 Stardust sculpted neon vortex ring shedding!
      if (wrench.sculptRingTriggered) {
        const ringPos = this._scratchRingPos;
        ringPos.x = craft.pos.x - fwdX * 9;
        ringPos.y = craft.pos.y - fwdY * 9;
        ringPos.z = craft.pos.z - fwdZ * 9;
        this.flowField.spawnSculptedRing(
          craft.id,
          ringPos,
          fwd,
          11.5,
          (craft.upgrades.vortexSculptor ? 115 : 85) * (craft.controls.roll >= 0 ? 1 : -1)
        );
      }

      // Harmonic Disc firing (K / Enter) — fluid-advected retro-UFO spinning plasma toroid!
      const cooldownBase = craft.upgrades.harmonicCapacitor ? 0.34 : 0.48;
      if (!craft.decohered && craft.controls.firePressed && craft.discCooldown <= 0) {
        const disc = spawnHarmonicDisc(craft, beat.isDownbeatWindow);
        this.projectiles.push(disc);
        craft.discCooldown = cooldownBase;
        if (craft.isPlayer) {
          this.recentDiscFire = true;
          this.recentDiscOverdrive = disc.overdrive;
        }
      }

      const forwardTerrainProfile =
        this.tickCount % 4 === 0 || !craft.aero.forwardTerrainProfile || wet !== Boolean(immersion)
          ? wet ? seabedProfile(this.terrain, craft, fwd)
            : this.terrain.sampleForwardProfile(craft.pos, fwd, 24, 35, false, this.simTime)
          : craft.aero.forwardTerrainProfile;

      const recoveryAccel = wet && !beforeImpact && craft.controls.pitch > -0.08 && craft.omega.x > 0
        ? (craft.vel.y - velocityBefore.y) / dt : 0;
      let forwardTerrainHazard = false;
      if (!wet && this.terrain.config.maxRelief > 0 && craft.vel.y < -6) {
        const checkLen = Math.min(5, forwardTerrainProfile.length);
        for (let k = 0; k < checkLen; k++) {
          if (forwardTerrainProfile[k] > 2) {
            forwardTerrainHazard = true;
            break;
          }
        }
      }
      const terrainProximityWarn = wet
        ? seabedWarning(agl, craft.vel.y, forwardTerrainProfile, recoveryAccel)
        : agl < 7.8 || (agl < 10 && craft.vel.y <= -6) || (agl < 38 && craft.vel.y < -12) ||
          forwardTerrainHazard;

      const activeWaveDragScale =
        craft.isPlayer && this.vehicleMode === 'aircraft' && expedition && !flight.chorus
          ? this._activeWaveDragScale
          : 1.0;
      const icedCd = wrench.effectiveCd * (1 + 0.18 * icingFactor) * activeWaveDragScale;
      const icedStallMargin = clamp(wrench.stallMargin, 0, 1);
      const icedBuffet = (1 - space) * clamp(wrench.buffet + 0.08 * icingFactor, 0, 1);

      if (!craft._aeroThermo) craft._aeroThermo = createAeroThermoState();
      // TerrainField.sample() already measures agl above the water surface when overWater === true
      const surfaceAgl = Math.max(0, tSample.agl);
      this._thermoInput.tier = craft.tier;
      this._thermoInput.tempC = effTempC;
      this._thermoInput.humidity = cSample.humidity;
      this._thermoInput.rho = centerFlow.density;
      this._thermoInput.airspeed = airspeed;
      this._thermoInput.dynamicPressure = qDyn;
      this._thermoInput.cl = wrench.effectiveCl;
      this._thermoInput.prandtlGlauertFactor = wrench.prandtlGlauertFactor;
      this._thermoInput.separationX = wrench.separationX;
      this._thermoInput.liftTotalN = wrench.liftTotal;
      this._thermoInput.wingspanM = craft.wingspan;
      this._thermoInput.throttle = craft.controls.throttle;
      this._thermoInput.aglM = surfaceAgl;
      this._thermoInput.overWater = tSample.overWater;
      this._thermoInput.climateId = this.climate.config.id;
      this._thermoInput.biome = this.terrain.config.biome;
      this._thermoInput.biomeWeights = tSample.biomeMix;
      this._thermoInput.dt = dt;
      const thermo = stepAeroThermodynamics(craft._aeroThermo, this._thermoInput);

      if (!craft._avionics) craft._avionics = createAvionicsState();
      this._avionicsInput.airspeedMs = airspeed;
      this._avionicsInput.dynamicPressurePa = qDyn;
      this._avionicsInput.machNumber = wrench.machNumber;
      this._avionicsInput.rhoKgM3 = centerFlow.density;
      this._avionicsInput.altitudeM = craft.pos.y;
      this._avionicsInput.tempC = effTempC;
      this._avionicsInput.frostOnGlass = cSample.frostOnGlass;
      this._avionicsInput.icingFactor = icingFactor * (1 - space);
      this._avionicsInput.buffet = icedBuffet;
      this._avionicsInput.rotorTurbulence = centerFlow.rotorTurbulence ?? 0;
      this._avionicsInput.antiIceEnabled = antiIceOn;
      this._avionicsInput.dt = dt;
      this._avionicsInput.simTime = this.simTime;
      const av = stepAvionics(craft._avionics, this._avionicsInput);
      const aeroBreakout = computeMaxQAndReentry(
        craft.pos.y,
        airspeed,
        craft.vel.y,
        centerFlow.density,
        atmoProfile,
        this._maxQScratch,
        Boolean(flight.chorus)
      );
      if (!expedition) {
        if (aeroBreakout.karmanFraction > 0.95) {
          aeroBreakout.karmanFraction = 0.95;
        }
        aeroBreakout.reentryHeatFactor = 0;
      } else if (
        craft.isPlayer &&
        this.vehicleMode === 'aircraft' &&
        !flight.chorus &&
        this._reentryForcesOut.heatDelta > 0
      ) {
        aeroBreakout.reentryHeatFactor = clamp(
          aeroBreakout.reentryHeatFactor + this._reentryForcesOut.heatDelta,
          0,
          1
        );
      }
      const hasReentryOverride =
        this._reentryTestActive && craft.isPlayer && this.vehicleMode === 'aircraft' && !flight.chorus;
      if (hasReentryOverride) {
        if (this._reentryTestHasKarman) {
          aeroBreakout.karmanFraction = this._reentryTestKarman;
        }
        if (this._reentryTestHasHeat) {
          aeroBreakout.reentryHeatFactor = this._reentryTestHeat;
        }
      }
      const effMachNumber =
        hasReentryOverride && this._reentryTestHasMach
          ? this._reentryTestMach
          : wrench.machNumber;
      const layerAlt =
        hasReentryOverride && this._reentryTestHasKarman
          ? this._reentryTestKarman * atmoProfile.karmanAltitudeM
          : craft.pos.y;
      const rawAtmosphereLayer = classifyAtmosphereLayer(layerAlt, atmoProfile);
      const atmosphereLayer =
        !expedition && rawAtmosphereLayer === 'EXOSPHERE' ? 'MESOSPHERE' : rawAtmosphereLayer;
      const entryCorridor = evaluateEntryCorridor(
        craft.vel.y,
        airspeed,
        aeroBreakout.reentryHeatFactor
      );
      const breakoutDeltaVMs = computeBreakoutDeltaVRemaining(
        craft.pos.y,
        airspeed,
        craft.vel.y,
        atmoProfile
      );
      const worldVolcanicFactor =
        this.climate.config.volcanicIntensity ??
        (this.climate.config.id === 'volcanic_caldera' ? 1 : 0);
      const worldAuroraFactor =
        this.climate.config.auroraIntensity ??
        (this.climate.config.id === 'polar_aurora' ? 0.94 : 0);
      flight.karmanAltitudeM = atmoProfile.karmanAltitudeM;
      flight.reentryHeat = aeroBreakout.reentryHeatFactor;
      flight.maxQFactor = aeroBreakout.maxQFactor;

      if (craft.isPlayer && this.vehicleMode === 'aircraft') {
        if (expedition && !flight.chorus) {
          stepMachBoomDetector(this.machBoomState, effMachNumber, centerFlow.density);
          computeMaxQEnvelope(qDyn, atmoProfile.maxQDynamicPressurePa, this._maxQEnvOut);
          stepVhfPlasmaBlackout(this.vhfBlackoutState, aeroBreakout.reentryHeatFactor, false);
          if (hasReentryOverride && this._reentryTestHasVhf) {
            this.vhfBlackoutState.blackoutActive = this._reentryTestVhf;
            this.vhfBlackoutState.signalStrength = this._reentryTestVhf ? 0 : 1;
          }
          stepCloudPunchThrough(
            this.cloudPunchState,
            cSample.inCloudFactor,
            craft.pos.y,
            this.climate.config.cloudBaseY,
            this.climate.config.cloudTopY,
            dt
          );
          this._spaceTelemetry.machNumber = effMachNumber;
          this._spaceTelemetry.machBoomActive = this.machBoomState.supersonic;
          this._spaceTelemetry.sonicBoomCrossedThisTick = this.machBoomState.sonicBoomCrossedThisTick;
          this._spaceTelemetry.boomStrength = this.machBoomState.boomStrength;
          this._spaceTelemetry.boomCount = this.machBoomState.boomCount;
          this._spaceTelemetry.gatedByChorus = false;
        } else {
          this.machBoomState.sonicBoomCrossedThisTick = false;
          this.machBoomState.boomStrength = 0;
          this.machBoomState.supersonic = false;
          if (flight.chorus) {
            stepVhfPlasmaBlackout(this.vhfBlackoutState, 0, true);
          } else {
            resetVhfPlasmaBlackoutState(this.vhfBlackoutState);
            if (hasReentryOverride && this._reentryTestHasVhf) {
              this.vhfBlackoutState.blackoutActive = this._reentryTestVhf;
              this.vhfBlackoutState.signalStrength = this._reentryTestVhf ? 0 : 1;
            }
          }
          this.cloudPunchState.punchedInThisTick = false;
          this.cloudPunchState.punchedOutThisTick = false;
          this.cloudPunchState.whiteoutBloom = 0;
          this.cloudPunchState.canopyMoistureBurst = 0;
          this.cloudPunchState.breakoutImpulse = 0;
          this._maxQEnvOut.normalizedLoad = 0;
          this._maxQEnvOut.structuralRumble = 0;
          this._maxQEnvOut.condensationCollar = 0;
          this._maxQEnvOut.overstressed = false;
          this._spaceTelemetry.machNumber = effMachNumber;
          this._spaceTelemetry.machBoomActive = false;
          this._spaceTelemetry.sonicBoomCrossedThisTick = false;
          this._spaceTelemetry.boomStrength = 0;
          this._spaceTelemetry.boomCount = 0;
          this._spaceTelemetry.gatedByChorus = Boolean(flight.chorus);
        }
      }

      let nearArchOrGap = false;
      if (craft.decohered) {
        resetSkillSequenceState(seqState);
      } else {
        let threadId = '';
        for (let li = 0; li < this.landmarks.length; li++) {
          const lm = this.landmarks[li];
          if (
            lm.kind !== 'ice_arch' &&
            lm.kind !== 'karst_bridge' &&
            lm.kind !== 'sea_arch' &&
            lm.kind !== 'desert_arch'
          ) {
            continue;
          }
          const hDist = Math.hypot(craft.pos.x - lm.pos.x, craft.pos.z - lm.pos.z);
          if (
            hDist <= lm.span * 0.72 &&
            craft.pos.y >= lm.pos.y - 8 &&
            craft.pos.y <= lm.pos.y + lm.height + 16
          ) {
            nearArchOrGap = true;
            threadId = lm.id;
            break;
          }
        }
        const inWaterfallMist = (cSample.waterfallProximity ?? 0) > 0.45;
        const inThermalPlume = (centerFlow.thermalUpdraft ?? 0) > 8.0;
        const inPeriapsisSlingshot = Boolean(
          postGSample.inPeriapsisSlingshotZone && slingshotPulse > 0.5
        );
        if (!threadId) {
          if (inPeriapsisSlingshot) threadId = postGSample.dominantBodyId ?? 'periapsis';
          else if (inWaterfallMist) threadId = 'waterfall_mist';
          else if (inThermalPlume) threadId = 'thermal_plume';
        }
        const bankNow = Math.atan2(-rightY, upY);
        const sIn = this._skillSeqInput;
        sIn.dt = dt;
        sIn.simTime = this.simTime;
        sIn.airspeed = airspeed;
        sIn.agl = agl;
        sIn.overWater = Boolean(cSample.overWater);
        sIn.bankRad = bankNow;
        sIn.yawCmd = craft.controls.yaw;
        sIn.rollCmd = craft.controls.roll;
        sIn.pitchCmd = craft.controls.pitch;
        sIn.gLoad = feltG;
        sIn.isStalled = isStalled;
        sIn.decohered = craft.decohered;
        sIn.glocActive = phys.glocActive;
        sIn.whipTriggeredThisTick = prop.whipTriggeredThisTick;
        sIn.whipUnloadAgeSec = prop.releasedAgeSec ?? -1;
        sIn.whipPrimed = prop.carve === 'released';
        sIn.inShear = (centerFlow.shearProximity ?? 0) > 0.35;
        sIn.nearArchOrGap = nearArchOrGap;
        sIn.threadId = threadId;
        sIn.inPeriapsisSlingshot = inPeriapsisSlingshot;
        sIn.tidalSaddleFactor = postGSample.tidalSaddleFactor ?? 0;
        sIn.inWaterfallMist = inWaterfallMist;
        sIn.inThermalPlume = inThermalPlume;
        sIn.karmanFraction = aeroBreakout.karmanFraction;
        sIn.reentryHeatFactor = aeroBreakout.reentryHeatFactor;
        sIn.verticalSpeed = craft.vel.y;
        sIn.signature = craft.controls.signature;
        sIn.separationX = wrench.separationX;
        sIn.highDrag = icedCd > 0.16 || (craft.tier === 'sol_drifter' && craft.controls.signature > 0.7);
        stepSkillSequences(seqState, sIn);
        // Never double-reward standalone whip-carves, passive thermal/waterfall rides, or
        // unpowered moon gravity assists (which already carry exact propulsion/orbital physics).
      const allowSequenceVelocity =
        !craft.flight?.chorus && contact === 'clear' && !bedStrike;
      const isPassiveOrRedundant =
          seqState.lastSequence === 'WHIP-CARVE SNAP' ||
          (seqState.lastSequence === 'APEX THREAD' && !nearArchOrGap);
        if (seqState.triggeredThisTick && !isPassiveOrRedundant) {
          if (
            seqState.boostGrant > 0 &&
            craft._propulsion &&
            !craft._propulsion.boostOverheated
          ) {
            craft._propulsion.boostCharge = clamp(
              craft._propulsion.boostCharge + seqState.boostGrant,
              0,
              1
            );
          }
          if (seqState.speedPreserveImpulse > 0) {
            const hasActivePropulsion =
              craft.controls.throttle > 0.05 || (craft._propulsion?.boostLevel ?? 0) > 0.05;
            if (hasActivePropulsion && allowSequenceVelocity) {
              const beforeSeq = kinetic(craft.vel);
              craft.vel = vAddScaled(craft.vel, fwd, seqState.speedPreserveImpulse);
              const seqDelta = kinetic(craft.vel) - beforeSeq;
              energyBudget.thrust += seqDelta;
              energyBudget.kineticDelta += seqDelta;
            } else {
              // Unpowered glide: conserve physical energy (0 J/kg free thrust); bank reward into boost capacitor & control crispness
              if (craft._propulsion && !craft._propulsion.boostOverheated) {
                craft._propulsion.boostCharge = clamp(
                  craft._propulsion.boostCharge + seqState.speedPreserveImpulse * 0.02,
                  0,
                  1
                );
              }
              seqState.crispnessBoost = clamp(
                seqState.crispnessBoost + Math.min(0.06, seqState.speedPreserveImpulse * 0.015),
                0,
                0.25
              );
            }
          }
        }
        // Smooth attached-flow kinetic carry (strictly bounded drag offset while powered)
        if (
          allowSequenceVelocity &&
          seqState.momentumCarryBonus > 0 &&
          !isStalled &&
          !phys.glocActive &&
          craft.controls.throttle > 0.05 &&
          airspeed >= 45 &&
          wrench.dragTotal > 0
        ) {
          const carryAccel = Math.min(2.8, (wrench.dragTotal / craft.mass) * seqState.momentumCarryBonus);
          const beforeCarry = kinetic(craft.vel);
          craft.vel = vAddScaled(craft.vel, fwd, carryAccel * dt);
          const carryDelta = kinetic(craft.vel) - beforeCarry;
          energyBudget.thrust += carryDelta;
          energyBudget.kineticDelta += carryDelta;
        }
      }
      flight.flowChain = seqState.chainRank;
      flight.flowSequenceLabel = seqState.lastSequence;

      const aeroDensityGate = smoothstep(0.005, 0.04, centerFlow.density);
      const suctionPumpActive =
        Boolean(craft.upgrades.laminarBoundaryPump) && aeroDensityGate > 0.05;
      let aero = craft.aero;
      if (!aero) {
        aero = {} as AircraftState['aero'];
        craft.aero = aero;
      }
      aero.airspeed = airspeed;
      aero.dynamicPressure = qDyn;
      aero.alpha = wrench.alpha;
      aero.beta = wrench.beta;
      aero.alphaDot = wrench.alphaDot;
      aero.cl = wrench.effectiveCl;
      aero.cd = icedCd;
      aero.separationX = wrench.separationX;
      aero.stallMargin = icedStallMargin;
      aero.buffet = icedBuffet;
      aero.gLoad = feltG;
      aero.energyBudget = energyBudget;
      aero.specificEnergy = specificEnergy;
      aero.energyRate = energyRate;
      aero.laminarFlowScore = laminarFlowScore;
      aero.coandaSectors = wrench.coandaSectors;
      aero.wakeIntensity = Math.abs(gamma);
      aero.isStalled = isStalled;
      aero.soarBoostPulse = soarBoostPulse;
      aero.agl = agl;
      aero.groundEffectFactor = wet ? 0 : tSample.groundEffectFactor;
      aero.ridgeLift = centerFlow.ridgeLift ?? 0;
      aero.leeSink = centerFlow.leeSink ?? 0;
      aero.rotorTurbulence = centerFlow.rotorTurbulence ?? 0;
      aero.venturiBoost = centerFlow.venturiBoost ?? tSample.venturiFactor;
      aero.localG = postGSample.localG;
      aero.gravityWellPull = postGSample.gravityWellPull;
      aero.dominantBodyDir = postGSample.dominantBodyDir;
      aero.dominantBodyName = postGSample.dominantBodyName;
      aero.slingshotPulse = slingshotPulse;
      aero.terrainProximityWarn = terrainProximityWarn;
      aero.forwardTerrainProfile = forwardTerrainProfile;
      aero.tempC = effTempC;
      aero.humidity = cSample.humidity;
      aero.rainOnGlass = cSample.rainOnGlass;
      aero.mistOnGlass = cSample.mistOnGlass;
      aero.seaSprayOnGlass = cSample.seaSprayOnGlass;
      aero.frostOnGlass = effFrostOnGlass;
      aero.dustOnGlass = cSample.dustOnGlass;
      aero.inCloudFactor = cSample.inCloudFactor;
      aero.overWater = cSample.overWater;
      aero.waterDepth = tSample.waterDepth;
      aero.diveHeld = diveHeld;
      aero.waterfallProximity = cSample.waterfallProximity;
      aero.climateId = this.climate.config.id;
      aero.icingFactor = icingFactor;
      aero.machNumber = effMachNumber;
      aero.speedOfSound = wrench.speedOfSound;
      aero.prandtlGlauertFactor = wrench.prandtlGlauertFactor;
      aero.tailDownwashRad = wrench.tailDownwashRad;
      aero.leftWingSepX = wrench.leftWingSepX;
      aero.rightWingSepX = wrench.rightWingSepX;
      aero.wingBendLeftRad = wrench.wingBendLeftRad;
      aero.wingBendRightRad = wrench.wingBendRightRad;
      aero.wingFlutterLeftRad = wrench.wingFlutterLeftRad;
      aero.wingFlutterRightRad = wrench.wingFlutterRightRad;
      aero.dewpointC = thermo.dewpointC;
      aero.suctionTempC = thermo.suctionTempC;
      aero.condensationIntensity = thermo.condensationIntensity;
      aero.tipVortexCondensation = thermo.tipVortexCondensation;
      aero.condensationSpanFraction = thermo.condensationSpanFraction;
      aero.downwashSpeedMs = thermo.downwashSpeedMs;
      aero.surfaceWakeIntensity = thermo.surfaceWakeIntensity;
      aero.surfaceWakeKind = thermo.surfaceWakeKind;
      aero.surfaceWakeRadiusM = thermo.surfaceWakeRadiusM;
      aero.indicatedAirspeedMs = av.indicatedAirspeedMs;
      aero.trueAirspeedMs = av.trueAirspeedMs;
      aero.densityAltitudeM = av.densityAltitudeM;
      aero.pitotIcingFactor = av.pitotIceBlockage;
      aero.antiIceActive = antiIceOn;
      aero.flightLawMode = craft.controls.flightLaw;
      aero.bleedThrustLossFrac = av.bleedThrustLossFrac;
      aero.needleJitterRad = av.needleJitterRad;
      aero.directSunlight = solarSample.directSunlight;
      aero.heatShimmer = solarSample.heatShimmer;
      aero.throttleLever = craft.controls.throttleLever ?? craft.controls.throttle;
      aero.throttleDetent = prop.detentLabel;
      aero.boostCharge = craft._propulsion?.boostCharge ?? prop.boostCharge;
      aero.boostLevel = prop.boostLevel;
      aero.boostActive = prop.boostActive;
      aero.boostOverheated = prop.boostOverheated;
      aero.whipCarvePulse = prop.whipCarvePulse;
      aero.whipPrimed = prop.carve === 'released';
      aero.momentumChain = prop.momentumChain;
      aero.boostHarvestRate = prop.harvestRate;
      aero.cerebralPerfusion = phys.cerebralPerfusion;
      aero.adrenalineIntensity = phys.adrenalineIntensity;
      aero.greyoutFactor = phys.greyoutFactor;
      aero.blackoutFactor = phys.blackoutFactor;
      aero.redoutFactor = phys.redoutFactor;
      aero.earMuffleFactor = phys.earMuffleFactor;
      aero.glocActive = phys.glocActive;
      aero.glocRecovering = phys.glocRecoveryTimerSec > 0;
      aero.oberthWindowFactor = postGSample.oberthWindowFactor ?? 0;
      aero.oberthMultiplier = postGSample.inPeriapsisSlingshotZone ? oberthMultiplierNow : 1.0;
      aero.tidalSaddleFactor = postGSample.tidalSaddleFactor ?? 0;
      aero.binaryTidalStrength = postGSample.binaryTidalStrength ?? 0;
      aero.dominantBodyCircularSpeed = postGSample.dominantBodyCircularSpeed ?? 0;
      aero.slingshotChain = craft.isPlayer ? this.slingshotChain : 0;
      aero.reentryHeatFactor = aeroBreakout.reentryHeatFactor;
      aero.maxQFactor = aeroBreakout.maxQFactor;
      aero.karmanFraction = aeroBreakout.karmanFraction;
      aero.atmosphereLayer = atmosphereLayer;
      aero.entryCorridor = entryCorridor;
      aero.breakoutDeltaVMs = breakoutDeltaVMs;
      aero.agsmActive = phys.agsmActive;
      aero.pilotStamina = phys.stamina;
      aero.pilotHeartRateBpm = phys.heartRateBpm;
      aero.pilotBreathRateHz = phys.breathRateHz;
      aero.pilotThermalStress = phys.thermalStress;
      aero.motorSteadiness = phys.motorSteadiness;
      aero.flowChainRank = seqState.chainRank;
      aero.flowChainTimer = seqState.chainTimer;
      aero.lastSkillSequence = seqState.lastSequence;
      aero.timingGrade = seqState.timingGrade;
      aero.suctionPumpActive = suctionPumpActive;
      aero.shockCompression =
        craft.tier === 'chronos_dart' ? craft.controls.signature * aeroDensityGate : 0;
      aero.hydrofoilTrim =
        craft.tier === 'chronos_dart' && cSample.overWater && (tSample.agl <= 8.0 || wet)
          ? craft.controls.signature
          : 0;
      aero.boundaryLayerSuction = craft.upgrades.laminarBoundaryPump ? aeroDensityGate : 0;
      aero.worldVolcanicFactor = worldVolcanicFactor;
      aero.worldAuroraFactor = worldAuroraFactor;
      aero.nearArchThread = nearArchOrGap;
    }

    if (this.vehicleMode === 'on_foot') {
      this.stepOnFootMode(dt);
    } else if (this.vehicleMode === 'hoverboard' || this.vehicleMode === 'windsurf') {
      this.evaluateSpeederDiscovery();
    } else if (this.vehicleMode === 'aircraft') {
      const pDisc = this.getPlayer();
      if (pDisc) {
        const qx = pDisc.quat.x;
        const qy = pDisc.quat.y;
        const qz = pDisc.quat.z;
        const qw = pDisc.quat.w;
        const fwdX = -2 * (qx * qz + qw * qy);
        const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
        const yawRad = Math.atan2(-fwdX, -fwdZ);
        const worldId = this.getActiveWorldId();
        const secretFilter = this.getSecretFilterSet(worldId);
        const includeOuterFrontier = this.terrain.extended;
        evaluateHarmonicScanner(
          this.scannerOut,
          pDisc.pos,
          yawRad,
          worldId,
          secretFilter,
          includeOuterFrontier
        );
        const cCtx = this._secretClaimCtx;
        cCtx.worldId = worldId;
        cCtx.pos = pDisc.pos;
        cCtx.activeMode = 'low_pass';
        cCtx.aglM = Math.max(0, pDisc.aero.agl ?? 0);
        cCtx.waterDepthM = pDisc.aero.waterDepth ?? 0;
        cCtx.discoveredSet = secretFilter;
        cCtx.includeOuterFrontier = includeOuterFrontier;
        checkSecretDiscoveryClaim(cCtx, this._lastClaimResult);
        if (!this.recordDiscoveryFromClaim(pDisc.pos, 'low_pass')) {
          this._wrongModeHint = this._lastClaimResult.wrongModeHint;
        }
      }
    }

    // 3. Step fluid-integrated Harmonic Disc projectiles
    let contestants: AircraftState[];
    if (this.getPlayer()?.flight?.chorus) {
      this._contestantsScratch.length = 0;
      for (let i = 0; i < this.aircraft.length; i++) {
        const a = this.aircraft[i];
        if (a.id !== CHORUS) this._contestantsScratch.push(a);
      }
      contestants = this._contestantsScratch;
    } else {
      contestants = this.aircraft;
    }
    const discStep = stepHarmonicDiscs(
      this.projectiles,
      contestants,
      this.flowField,
      dt,
      this.simTime,
      this.gravity,
      this.terrain,
      this.atmoProfile,
      Boolean(this.getPlayer()?.flight?.expedition)
    );

    if (discStep.hits.length > 0) {
      this.hitBurstPos = vClone(discStep.hits[0].disc.pos);
    } else if (discStep.terrainImpactPos && !this.hitBurstPos) {
      this.hitBurstPos = vClone(discStep.terrainImpactPos);
    }

    // 4. Check Calibration Rings sequentially (Act 00: 5-step guided cockpit submersion)
    const player = this.getPlayer();
    if (player && this.vehicleMode === 'aircraft' && this.encounter.calibrationRings.length > 0) {
      const rings = this.encounter.calibrationRings;
      let activeRing: (typeof rings)[number] | null = null;
      for (let i = 0; i < rings.length; i++) {
        if (!rings[i].passed) {
          activeRing = rings[i];
          break;
        }
      }
      if (activeRing) {
        const rx = activeRing.pos.x;
        const ry = activeRing.pos.y;
        const rz = activeRing.pos.z;
        if (activeRing.requiresDiscHit) {
          const hitRad = activeRing.radius + 9.5;
          const hitRadSq = hitRad * hitRad;
          for (let i = this.projectiles.length - 1; i >= 0; i--) {
            const d = this.projectiles[i];
            if (
              d.ownerId === player.id &&
              segmentPointDistSq(
                d.prevPos.x,
                d.prevPos.y,
                d.prevPos.z,
                d.pos.x,
                d.pos.y,
                d.pos.z,
                rx,
                ry,
                rz
              ) < hitRadSq
            ) {
              activeRing.passed = true;
              this.recentHitConfirm = true;
              this.recentDiscHitRing = true;
              this.hitBurstPos = vClone(activeRing.pos);
              this.projectiles.splice(i, 1);
              break;
            }
          }
        } else {
          const passRad = activeRing.radius + 8.0;
          if (
            segmentPointDistSq(
              player.prevPos.x,
              player.prevPos.y,
              player.prevPos.z,
              player.pos.x,
              player.pos.y,
              player.pos.z,
              rx,
              ry,
              rz
            ) < passRad * passRad
          ) {
            activeRing.passed = true;
            this.recentHitConfirm = true;
          }
        }
      }
    }

    // 5. Step Resonance Lock, Wake-as-Weapon & Honorable Code
    // The companion is excluded from combat. The crew's salute counts
    // on the step after the visible reply, when its evidence is complete.
    const crew = contestants.length < this.aircraft.length ? player?.flight?.chorus : undefined;
    const salute = crew
      ? crew.answered && crew.wingmate.answerTick === this.tickCount - 1 &&
        crew.wingmate.world === player?.flight?.world
      : this.recentSalute;
    let combatOutcome = EMPTY_COMBAT_OUTCOME;
    if (this.vehicleMode === 'aircraft') {
      this._discHitBridgeScratch.length = 0;
      const hits = discStep.hits;
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        this._discHitBridgeScratch.push({
          ownerId: h.disc.ownerId,
          target: h.target,
          wasTargetStalled: h.wasTargetStalled,
        });
      }
      combatOutcome = stepCombatAndHonor(
        contestants,
        this.encounter,
        dt,
        this.simTime,
        this._discHitBridgeScratch,
        this.honorCooldowns,
        salute,
        this._combatResultScratch
      );
      // Avoid a second +12 radio call while the Honor cooldown is active.
      if (crew) {
        let saluted = false;
        const evts = combatOutcome.newHonorEvents;
        for (let i = 0; i < evts.length; i++) {
          if (evts[i].kind === 'wing_rock_salute') {
            saluted = true;
            break;
          }
        }
        this.recentSalute = saluted;
      }
    }
    if (combatOutcome.playerHitConfirmed) {
      this.recentHitConfirm = true;
    }

    // 6. Evaluate Encounter Win / Decoherence conditions
    if (this.encounter.phase === 'active' && player && this.vehicleMode === 'aircraft') {
      if (player.decohered) {
        this.encounter.phase = 'decohered';
      } else if (player.flight?.expedition) {
        this.survey?.step(this, player, this.recentTerrainScrape || this.recentWaterSplash || this.scrapingBed.has(player));
        this.passage.step(player, this.atmoProfile);
      } else if (this.encounter.encounterId === 'calibration') {
        const rings = this.encounter.calibrationRings;
        let allRings = true;
        for (let i = 0; i < rings.length; i++) {
          if (!rings[i].passed) {
            allRings = false;
            break;
          }
        }
        if (allRings && rings.length > 0) {
          this.encounter.phase = 'victory';
        }
      } else if (this.encounter.encounterId !== 'free_flight') {
        const enemies = this.getEnemies();
        let allDecohered = true;
        for (let i = 0; i < enemies.length; i++) {
          if (!enemies[i].decohered) {
            allDecohered = false;
            break;
          }
        }
        if (enemies.length > 0 && allDecohered) {
          this.encounter.phase = 'victory';
        }
      }
    }

    // Compute active tutorial step & cockpit focus highlight for Act 00 submersion
    let tutorialStep = -1;
    let tutorialFocus: TutorialFocus = null;
    if (this.encounter.encounterId === 'calibration' && this.encounter.phase === 'active') {
      const rings = this.encounter.calibrationRings;
      let idx = -1;
      for (let i = 0; i < rings.length; i++) {
        if (!rings[i].passed) {
          idx = i;
          break;
        }
      }
      if (idx >= 0) {
        tutorialStep = idx;
        const kind = rings[idx].kind;
        if (kind === 'entry') tutorialFocus = this.simTime < 2.0 ? 'fpm' : 'trim';
        else if (kind === 'bank') tutorialFocus = 'roll';
        else if (kind === 'soar') tutorialFocus = 'soar';
        else if (kind === 'ridge') tutorialFocus = 'crt';
        else if (kind === 'disc') tutorialFocus = 'disc';
      }
    }

    // 7. Build SimSignals Bus for Procedural Audio, Cockpit Hands, CRT & HUD
    const p = player;

    // Stereo waterfall pan (-1 full left ear .. +1 full right ear) & forward projection (-1 aft .. +1 ahead)
    // from closest active waterfall via zero-GC inline scalar quaternion math & smooth 3D elevation attenuation
    let waterfallPan = 0;
    let waterfallForward = 0;
    if (p && this.climate.config.waterfalls.length > 0) {
      let minDist = Infinity;
      let bestDx = 0;
      let bestDy = 0;
      let bestDz = 0;
      let bestMistR = 90;
      for (const wf of this.climate.config.waterfalls) {
        const drop = Math.max(8, wf.dropHeight);
        const fLen = Math.hypot(wf.facingDir.x, wf.facingDir.z) || 1;
        const fx = wf.facingDir.x / fLen;
        const fz = wf.facingDir.z / fLen;
        const midArc = Math.min(20, drop * 0.16) * 0.65;
        const wfX = wf.topPos.x + fx * midArc;
        const wfY = wf.topPos.y - drop * 0.5;
        const wfZ = wf.topPos.z + fz * midArc;
        const dx = wfX - p.pos.x;
        const dy = wfY - p.pos.y;
        const dz = wfZ - p.pos.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < minDist) {
          minDist = dist;
          bestDx = dx;
          bestDy = dy;
          bestDz = dz;
          bestMistR = Math.max(60, wf.mistRadius);
        }
      }
      const maxStereoRange = Math.max(420, bestMistR * 4.5);
      const rangeGain = 1 - smoothstep(maxStereoRange * 0.72, maxStereoRange, minDist);
      if (rangeGain > 0.001 && Number.isFinite(minDist)) {
        const invDist = 1 / Math.max(25, minDist);
        const qx = p.quat.x;
        const qy = p.quat.y;
        const qz = p.quat.z;
        const qw = p.quat.w;
        const rx = 1 - 2 * (qy * qy + qz * qz);
        const ry = 2 * (qx * qy + qw * qz);
        const rz = 2 * (qx * qz - qw * qy);
        const fwdX = -2 * (qx * qz + qw * qy);
        const fwdY = 2 * (qw * qx - qy * qz);
        const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
        waterfallPan = clamp((bestDx * rx + bestDy * ry + bestDz * rz) * invDist * rangeGain, -1, 1);
        waterfallForward = clamp(
          (bestDx * fwdX + bestDy * fwdY + bestDz * fwdZ) * invDist * rangeGain,
          -1,
          1
        );
      }
    }

    return {
      simTime: this.simTime,
      bpm: this.bpm,
      beatPhase: beat.beatPhase,
      barIndex: beat.barIndex,
      isDownbeatWindow: beat.isDownbeatWindow,
      playerAirspeed: p?.aero.airspeed ?? 0,
      playerAlpha: p?.aero.alpha ?? 0,
      playerCl: p?.aero.cl ?? 0,
      playerSeparationX: p?.aero.separationX ?? 1,
      playerStallMargin: p?.aero.stallMargin ?? 1,
      playerBuffet: p?.aero.buffet ?? 0,
      playerEnergyRate: p?.aero.energyRate ?? 0,
      playerFlowScore: p?.aero.laminarFlowScore ?? 0,
      playerInWake: p ? Math.max(p.flowSample.wakeCoreHazard, p.flowSample.wakeUpwash / 14) : 0,
      playerSoarPulse: p?.aero.soarBoostPulse ?? 0,
      playerResonanceLocking: combatOutcome.playerResonanceLocking,
      playerFullFlow: (p?._flowStreakSec ?? 0) > 2.4,
      playerStalled: p?.aero.isStalled ?? false,
      recentDiscFire: this.recentDiscFire,
      recentDiscOverdrive: this.recentDiscOverdrive,
      recentHitConfirm: this.recentHitConfirm,
      recentSalute: this.recentSalute,
      playerTrimPitch: p?.controls.trimPitch ?? 0,
      playerSasActive: Boolean(p?.controls.governorActive),
      playerBeta: p?.aero.beta ?? 0,
      playerGLoad: p?.aero.gLoad ?? 1,
      flight: p?.flight,
      tutorialStep,
      tutorialFocus,
      recentDiscHitRing: this.recentDiscHitRing,
      hitBurstPos: this.hitBurstPos,
      playerAgl: p?.aero.agl ?? 0,
      playerGroundEffect: p?.aero.groundEffectFactor ?? 0,
      playerRidgeLift: p?.aero.ridgeLift ?? 0,
      playerVenturiBoost: p?.aero.venturiBoost ?? 0,
      playerLocalG: p?.aero.localG ?? 1,
      playerGravityPull: p?.aero.gravityWellPull ?? 0,
      playerSlingshotPulse: p?.aero.slingshotPulse ?? 0,
      playerTerrainWarn: Boolean(p?.aero.terrainProximityWarn),
      recentTerrainScrape: this.recentTerrainScrape,
      recentWaterSplash: this.recentWaterSplash,
      recentSlingshot: this.recentSlingshot,
      tempC: p?.aero.tempC ?? this.climate.config.seaLevelTempC,
      humidity: p?.aero.humidity ?? this.climate.config.baseHumidity,
      rainOnGlass: p?.aero.rainOnGlass ?? 0,
      mistOnGlass: p?.aero.mistOnGlass ?? 0,
      seaSprayOnGlass: p?.aero.seaSprayOnGlass ?? 0,
      frostOnGlass: p?.aero.frostOnGlass ?? 0,
      dustOnGlass: p?.aero.dustOnGlass ?? 0,
      inCloudFactor: p?.aero.inCloudFactor ?? 0,
      overWater: p?.aero.overWater ?? false,
      waterfallProximity: p?.aero.waterfallProximity ?? 0,
      waterfallPan,
      waterfallForward,
      icingFactor: p?.aero.icingFactor ?? 0,
      climateId: p?.aero.climateId ?? this.climate.config.id,
      playerBoostLevel: p?.aero.boostLevel ?? 0,
      playerBoostCharge: p?.aero.boostCharge ?? 1,
      playerMomentumChain: p?.aero.momentumChain ?? 0,
      recentWhipCarve: this.recentWhipCarve,
      recentThrottleDetent: this.recentThrottleDetent,
      playerAdrenaline: p?.aero.adrenalineIntensity ?? 0,
      playerCerebralPerfusion: p?.aero.cerebralPerfusion ?? 1,
      playerGreyout: p?.aero.greyoutFactor ?? 0,
      playerBlackout: p?.aero.blackoutFactor ?? 0,
      playerRedout: p?.aero.redoutFactor ?? 0,
      playerEarMuffle: p?.aero.earMuffleFactor ?? 0,
      playerGlocActive: Boolean(p?.aero.glocActive),
      recentGlocEnter: this.recentGlocEnter,
      recentGlocWakeUp: this.recentGlocWakeUp,
      playerOberthWindow: p?.aero.oberthWindowFactor ?? 0,
      playerOberthMultiplier: p?.aero.oberthMultiplier ?? 1,
      playerTidalSaddle: p?.aero.tidalSaddleFactor ?? 0,
      playerSlingshotChain: this.slingshotChain,
      vehicleMode: this.vehicleMode,
    };
  }
}
