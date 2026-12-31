import { LYRA } from '../sim/highOrbit';
import * as THREE from 'three';
import { CHORUS } from '../sim/chorus';
import { attachFormationLights } from './formationLights';
import { clipAirframe, drivePlume } from './canopyClip';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import {
  buildCockpitForTier,
  disposeCockpitStaticTextureCaches,
  type ActiveCockpit,
} from '../cockpit/cockpitBuilder';
import {
  createPilotHeadState,
  resetPilotHeadState,
  stepPilotHeadKinematics,
  type PilotHeadInput,
} from '../cockpit/headKinematics';
import { disposeIkHandStaticCaches } from '../cockpit/ikHands';
import { disposeCockpitPbrMaps } from '../cockpit/pbrTextures';
import { airWarnings, instruments } from '../cockpit/flightInstruments';
import {
  createHelmetVisor,
  type HelmetVisorEnvHints,
  type HelmetVisorSystem,
} from '../cockpit/helmetVisor';
import { FrameGovernor } from '../perf/frameGovernor';
import { batchStaticSubtree, disposeSharedPrimitiveCache } from '../perf/geometryOptimizer';
import {
  CachedEnvMapRegistry,
  computeClimateCacheKey,
  setUniformIfChanged,
} from '../perf/shaderOptimizer';
import {
  buildLenticularCloudAnchors,
  buildLivingThermalCues,
} from '../sim/atmosphereDynamics';
import { DEFAULT_CLIMATE_CONFIG, getClimatePreset, type ClimateField } from '../sim/climate';
import { assertNever, CRAFT_SPECS } from '../sim/craftSpecs';
import { surfaceAt } from '../sim/swell';
import type { FluidSimEngine } from '../sim/engine';
import type { FlightWorld } from '../sim/flightMastery';
import { createTidalSaddleProbe, type GravityField } from '../sim/gravity';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import type { LightingTimePreset } from '../sim/shadowProbe';
import { getClimateIdForBiome, type TerrainField } from '../sim/terrain';
import type {
  AircraftState,
  CalibrationRing,
  ClimateConfig,
  CraftTierId,
  HorizonPlanetDef,
  OrbitingBodyRuntime,
  PlanetAppearanceId,
  SimSignals,
  WaterfallDef,
} from '../sim/types';
import type { PerfMetricsSnapshot } from '../sim/vehicleMode';
import {
  basinSteps,
  buildClimateWeatherParticles,
  buildHyperRealTerrain,
  buildHyperRealWater,
  buildInstancedBiomeProps,
  buildVolumetricCloudDeck,
  buildWaterfallsAndMist,
  createAtmosphericSkyDome,
  createClimateEnvironmentMap,
  disposeEnvironmentStaticCaches,
  NOISE_GLSL,
  SKY_SCATTER_GLSL,
  type BiomePropsHandle,
  type CloudDeckHandle,
  type SkyDomeHandle,
  type TerrainVisualHandle,
  type WaterfallVisualHandle,
  type WaterVisualHandle,
  type WeatherParticlesHandle,
} from './environmentBuilders';
import {
  buildScenicLandmarksAndLife,
  type ScenicLandmarksHandle,
} from './scenicLandmarks';
import { buildDepthScenery } from './depthScenery';
import { cloudVisibility } from './cloudVisibility';
import { gridVisibility } from './gridVisibility';
import { propVisibility } from './propVisibility';
import { AeroVisualsSystem } from './aeroVisuals';
import { DUST_COLUMN } from '../sim/worldSurvey';
import { expeditionSky } from './expeditionSky';
import {
  outerTerrain,
  setOuterTerrainReflectionLayer,
  setOuterTerrainVisible,
} from './outerTerrain';
import { ArrivalViews } from './arrivalViews';
import { ridgeSites } from './ridgeSites';
import { finishSampling } from './sampling';
import { RegionPreparation } from './regionPreparation';
import { unpack } from './regionScenery';
import { surveyScenery } from './surveyScenery';
import { SkyPhenomenaSystem } from './skyPhenomena';
import {
  AUTO_EXPOSURE_MAX,
  AUTO_EXPOSURE_MIN,
  AutoExposureController,
  computeClimateAlbedoBrightness,
  createAutoExposureInput,
  type AutoExposureInput,
} from './autoExposure';
import {
  createFootprintDecals,
  createFootprintStampInput,
  type FootprintDecalSystem,
  type FootprintStampInput,
} from './footprintDecals';
import {
  createLivingEcosystems,
  type LivingEcosystemsSystem,
} from './livingEcosystems';
import {
  getPlanarReflectionTierConfig,
  PlanarReflectionController,
  REFLECTION_LAYER,
  type PlanarReflectionRenderInput,
} from './planarReflection';
import {
  ReentryPlasmaVisual,
  type ReentryPlasmaInput,
} from './reentryPlasma';
import {
  buildSecretSitesVisual,
  type SecretSitesVisualHandle,
} from './secretSitesVisual';
import {
  buildWorldInteractionsVisual,
  type WorldInteractionsVisualHandle,
} from './worldInteractionsVisual';
import {
  createCraftWeatheringState,
  createCraftWeatheringUniforms,
  stepCraftWeatheringState,
  syncCraftWeatheringUniforms,
  type CraftWeatheringInput,
  type CraftWeatheringState,
  type CraftWeatheringUniforms,
} from './crafts/craftWeathering';
import { createChronosExterior } from './crafts/chronosExterior';
import { createSolExterior } from './crafts/solExterior';
import { createStardustExterior } from './crafts/stardustExterior';
import { createVelvetExterior } from './crafts/velvetExterior';
import type { SpeederScene } from './speederScene';
import type { ContactOccludersInput } from './ambientOcclusion';
import { RunnerContacts, updateRunnerContacts, type FrameContactSlots } from './runnerContacts';
import {
  createPilot3DModel,
  type Pilot3DModel,
  type Pilot3DPoseParams,
  type PilotLocomotionContext,
} from '../pilot/pilot3dModel';
import type { EntryCorridorStatus } from '../sim/passage';
import { FLIGHT_WORLDS } from '../sim/flightMastery';
import type {
  LocomotionVisorTelemetry,
  Pilot3DPoseKind,
  QualityTier,
} from '../sim/vehicleMode';

interface ShadowAndOccluderTarget {
  setNearSunShadow?: (
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center?: { x: number; y: number; z: number } | null,
    radiusM?: number
  ) => void;
  setContactOccluders?: (occluders: ContactOccludersInput) => void;
  setShadowTapCount?: (count: number) => void;
}

const HORIZON_SUN_VIS_DISTANCES = [25, 65, 125, 210, 330, 480, 670, 900] as const;

/**
 * Zero-GC 8-step terrain horizon sun visibility probe along `sunDir`.
 * Returns 1.0 when unobstructed and smoothly approaches 0.0 inside deep caldera/canyon shadow.
 */
export function sampleTerrainHorizonSunVis(
  terrain: { heightAt(x: number, z: number): number },
  x: number,
  y: number,
  z: number,
  sunDir: { x: number; y: number; z: number }
): number {
  const len = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
  if (len < 1e-6 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return 1.0;
  }
  const sdx = sunDir.x / len;
  const sdy = sunDir.y / len;
  const sdz = sunDir.z / len;
  if (sdy <= 0.001) {
    return 0.0;
  }
  const horiz = Math.hypot(sdx, sdz);
  if (horiz < 1e-5) {
    return 1.0;
  }
  const shx = sdx / horiz;
  const shz = sdz / horiz;
  const sunSlope = sdy / horiz;

  let maxOcc = 0;
  for (let i = 0; i < HORIZON_SUN_VIS_DISTANCES.length; i++) {
    const d = HORIZON_SUN_VIS_DISTANCES[i];
    const occH = terrain.heightAt(x + shx * d, z + shz * d);
    const rayY = y + sunSlope * d;
    const excess = occH - rayY;
    if (excess > 0) {
      // Smoothstep-filtered across grazing ridge angle (~0..0.09 slope excess)
      const penumbra = smoothstep(0.0, 0.09, excess / d);
      if (penumbra > maxOcc) {
        maxOcc = penumbra;
        if (maxOcc >= 0.999) break;
      }
    }
  }
  return clamp(1.0 - maxOcc, 0, 1);
}

export interface CraftWeatheringTarget {
  readonly group?: THREE.Object3D;
  setWeathering?(
    scorch: number,
    frost: number,
    wetSalt: number,
    sand: number,
    scorchGlow: number
  ): void;
}

export interface ExpeditionHorizonParams {
  sinTheta?: number;
  horizonDipRad?: number;
  rayleighBlend?: number;
  starfieldBlend?: number;
  limbGlow?: number;
  karmanFactor?: number;
  planetRadiusM?: number;
  scaleHeightM?: number;
}

export interface ActiveSceneStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  qualityTier: QualityTier;
  msaaSamples: number;
  composerBypassed: boolean;
  shadowTapCount: number;
  planarReflectionActive: boolean;
  planarReflectionWidth: number;
  planarReflectionHeight: number;
  planarReflectionFade?: number;
  exposure: number;
  cockpitVisible: boolean;
  visorVisible: boolean;
  kineticStreaksVisible: boolean;
  nearCascadeActive: boolean;
  livingEcosystemDrawables: number;
  secretSitesDrawables: number;
  worldInteractionsDrawables?: number;
  microDetailVisible: boolean;
}

export interface NearSunShadowState {
  shadowMap: THREE.Texture | null;
  shadowMatrix: THREE.Matrix4;
  enabled: boolean;
  center: { x: number; y: number; z: number };
  radiusM: number;
}

export interface WorldPerfMetricsSnapshot extends PerfMetricsSnapshot {
  renderPaused: boolean;
  activeDrawCalls: number;
  nearCascadeActive: boolean;
  nearCascadeHasRendered: boolean;
  planarReflectionActive: boolean;
}

type SimWithPlanetaryFields = FluidSimEngine & {
  terrain?: TerrainField;
  gravity?: GravityField;
  climate?: ClimateField;
};

interface RivalExteriorRigLike {
  readonly group: THREE.Group;
  update(dt: number, simTime: number, throttle?: number): void;
  setThrottle?(throttle01: number): void;
  setControlSurfaces?(pitch: number, roll: number, yaw: number): void;
  setGearDeploy(deploy: number): void;
  dispose(): void;
}

interface RivalVisual {
  group: THREE.Group;
  strobeMat: THREE.MeshBasicMaterial;
  strobeHalo: THREE.Mesh;
  exteriorRig?: RivalExteriorRigLike;
  spinPart?: THREE.Object3D;
  counterSpinPart?: THREE.Object3D;
  rimLightMats: THREE.MeshBasicMaterial[];
  plumes: THREE.Mesh[];
  plumeUniforms: Record<string, THREE.IUniform>[];
  basePlumeLengths: number[];
  basePlumeRadii: number[];
  dispose: () => void;
}

interface DiscVisual {
  group: THREE.Group;
  torus: THREE.Mesh;
  inner: THREE.Mesh;
  trailLine: THREE.Line;
  trailGeo: THREE.BufferGeometry;
  trailPosArr: Float32Array;
  matKey: 'gold' | 'cyan' | 'uv';
}

interface ShearLayerVisual {
  mesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
}

interface ThermalVisual {
  mesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
  spinSpeed: number;
}

interface GateVisual {
  root: THREE.Group;
  innerSpinGroup: THREE.Group;
  outerChromeMat: THREE.MeshStandardMaterial;
  primaryMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  wingTabMat: THREE.MeshStandardMaterial;
  mirrorBallGroup: THREE.Group | null;
  mirrorBallMat: THREE.MeshStandardMaterial | null;
  mirrorOrbitMat: THREE.MeshBasicMaterial | null;
  kind: NonNullable<CalibrationRing['kind']>;
  isDiscTarget: boolean;
  baseQuat: THREE.Quaternion;
  normal: THREE.Vector3;
  pos: THREE.Vector3;
  radius: number;
  passFade: number;
}

interface LeadInRingVisual {
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
}

type HitBurstStyle = 'disc_hit' | 'ring_target' | 'terrain_scrape' | 'water_splash' | 'slingshot';

interface HitBurstSlot {
  active: boolean;
  age: number;
  duration: number;
  style: HitBurstStyle;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  originX: number;
  originY: number;
  originZ: number;
}

interface HorizonPlanetVisual {
  root: THREE.Group;
  planetMesh: THREE.Mesh;
  planetUniforms: Record<string, THREE.IUniform>;
  ringUniforms: Record<string, THREE.IUniform> | null;
  spinSpeed: number;
}

interface OrbitingPlanetVisual {
  bodyId: string;
  root: THREE.Group;
  planetMesh: THREE.Mesh;
  planetUniforms: Record<string, THREE.IUniform>;
  ringUniforms: Record<string, THREE.IUniform> | null;
  shellUniforms: Record<string, THREE.IUniform>;
  shellMesh?: THREE.Mesh;
  periapsisRingMat: THREE.MeshBasicMaterial;
  periapsisRingMesh: THREE.Mesh;
  orbitLoop?: THREE.LineLoop;
  orbitMat?: THREE.LineBasicMaterial;
  radius: number;
  periapsisShellRadius: number;
  spinSpeed: number;
}

interface PlanetAppearanceSpec {
  secondaryHex: number;
  accentHex: number;
  bandFreq: number;
  swirlAmp: number;
  mode: number;
}

interface RibbonSample {
  x: number;
  y: number;
  z: number;
  alpha: number;
  age: number;
}

interface CondensationRibbon {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  posArr: Float32Array;
  uvArr: Float32Array;
  alphaArr: Float32Array;
  samples: RibbonSample[];
  count: number;
  emitAccum: number;
}

const COLOR_CYAN = 0x00f5ff;
const COLOR_MAGENTA = 0xff3ea5;
const COLOR_GOLD = 0xffd166;
const COLOR_THREAT_UV = 0xf4f0ff;

const PLANET_APPEARANCE_SPECS: Record<PlanetAppearanceId, PlanetAppearanceSpec> = {
  aurelia_amber: {
    secondaryHex: 0x7a3a6a,
    accentHex: 0xffb45c,
    bandFreq: 9.5,
    swirlAmp: 0.45,
    mode: 0.0,
  },
  calypso_violet: {
    secondaryHex: 0x22307a,
    accentHex: 0x00d9f5,
    bandFreq: 12.0,
    swirlAmp: 0.62,
    mode: 1.0,
  },
  saturnia_crystal: {
    secondaryHex: 0x1e4c78,
    accentHex: 0x8cf4ff,
    bandFreq: 14.5,
    swirlAmp: 0.28,
    mode: 2.0,
  },
  hyperion_obsidian: {
    secondaryHex: 0x1b0e2e,
    accentHex: 0xff9a44,
    bandFreq: 7.0,
    swirlAmp: 0.75,
    mode: 3.0,
  },
  disco_moon: {
    secondaryHex: 0x4d3a7c,
    accentHex: 0xffe08a,
    bandFreq: 6.0,
    swirlAmp: 0.35,
    mode: 4.0,
  },
  singularity_gold: {
    secondaryHex: 0x22103c,
    accentHex: 0xffd166,
    bandFreq: 11.0,
    swirlAmp: 0.85,
    mode: 5.0,
  },
};

const FALLBACK_HORIZON_PLANET: HorizonPlanetDef = {
  name: 'AURELIA PRIME',
  appearance: 'aurelia_amber',
  pos: { x: 1450, y: 1180, z: -3200 },
  radius: 300,
  hasRings: true,
  primaryColor: 0x5c2f7a,
  atmosphereColor: 0xffb468,
  ringColor: 0xffd166,
  tilt: 0.36,
};

const MAX_DISC_TRAIL_PTS = 26;
const DISC_POOL_SIZE = 24;
const MAX_HIT_BURSTS = 8;
const SHARDS_PER_BURST = 32;
const TOTAL_BURST_SHARDS = MAX_HIT_BURSTS * SHARDS_PER_BURST;
const RIBBON_MAX_SAMPLES = 44;
const LEAD_IN_RING_COUNT = 2;

function releaseRetiredMaterials(materials?: THREE.Material[]): void {
  if (!materials) return;
  while (materials.length) materials.pop()!.dispose();
}

/**
 * Photo-Inspired Hyper-Real Living-World × 1979 Cosmic-Disco UFO 3D Renderer.
 * Combines physically-based Rayleigh + Mie atmospheres, multi-biome PBR mountains/rivers/
 * waterfalls/jungles/oceans/deserts, Gerstner ocean swells, volumetric cumulus cloud decks,
 * and thousands of GPU-instanced trees with our disciplined gameplay Color Grammar:
 *   - Cyan (#00f5ff): attached laminar flow, Venturi gorges & probe streamlines
 *   - Magenta/Hot-Pink (#ff3ea5): separated/turbulent flow & rival wake danger
 *   - Gold (#ffd166): dynamic soaring, ridge lift, orbital slingshot & beat-overdrive discs
 *   - UV-White Strobe (#f4f0ff): enemy lock/fire telegraphs ONLY
 */
export class WorldRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private composerRtType: THREE.TextureDataType = THREE.HalfFloatType;
  private readonly fog: THREE.FogExp2;
  private readonly playerAnchor = new THREE.Group();
  private readonly worldGroup = new THREE.Group();
  private readonly dynamicGroup = new THREE.Group();
  private readonly externalMountRoot = new THREE.Group();
  private readonly frameGovernor = new FrameGovernor();
  private readonly envMapCache = new CachedEnvMapRegistry<THREE.WebGLRenderTarget>(8);
  private readonly environmentFaceSize: 128 | 256;
  private readonly perfSnapshot: PerfMetricsSnapshot = {
    fps: 60,
    frameMs: 16.67,
    drawCalls: 0,
    triangles: 0,
    pixelRatio: 1,
    qualityTier: 'ULTRA',
    geometries: 0,
    textures: 0,
  };
  private renderPaused = false;
  private readonly perfMetricsOut: WorldPerfMetricsSnapshot = {
    fps: 60,
    frameMs: 16.67,
    drawCalls: 0,
    triangles: 0,
    pixelRatio: 1,
    qualityTier: 'ULTRA',
    geometries: 0,
    textures: 0,
    renderPaused: false,
    activeDrawCalls: 0,
    nearCascadeActive: false,
    nearCascadeHasRendered: false,
    planarReflectionActive: false,
  };
  private viewportWidth = 1;
  private viewportHeight = 1;
  private lastAutoViewportWidth = 0;
  private lastAutoViewportHeight = 0;
  private hasExplicitNonAutoResize = false;
  private pendingResize = false;
  private pendingResizeDpr = 0;
  private shadowFrameCounter = 0;
  private shadowForceRefresh = true;
  private cockpitShadowForceRefresh = true;
  private lastShadowKind: 'sun' | 'cockpit' = 'cockpit';
  private lastPerfNowMs = -1;
  private disposed = false;
  private cockpitVisible = true;
  private boardingCockpitBlend = 0;
  private launchTime = -Infinity;
  private launchEyeOffset = 0;
  private launchPitch = 0;
  private launchTurn = 0;
  private visorVisible = false;
  private kineticStreaksVisible = false;
  private extCamActive = false;
  private readonly extCamPos = new THREE.Vector3();
  private readonly extCamLookAt = new THREE.Vector3();
  private extCamHasFov = false;
  private extCamFovDeg = 72;
  private extCamRollRad = 0;
  private extCamHasQuat = false;
  private readonly extCamQuat = new THREE.Quaternion();
  private extCamNearPlane: number | null = null;
  private cameraNearOverridden = false;
  private readonly prevExtLookAt = new THREE.Vector3();
  private hasPrevExtLookAt = false;
  private readonly extFocusVel = new THREE.Vector3();
  private readonly extFocusVelScratch = { x: 0, y: 0, z: 0 };
  private extFocusExplicit = false;
  private readonly extFocusExplicitPos = new THREE.Vector3();
  private readonly extFocusExplicitVel = new THREE.Vector3();
  private extFocusExplicitAgl: number | null = null;
  private extFocusExplicitOverWater: boolean | null = null;

  private static readonly PERF_COMPOSER_RELEASE_FRAMES = 120;
  private isWebGL2 = false;
  private maxMsaaSamples = 0;
  private activeComposerSamples = 0;
  private perfDwellFrames = 0;
  private lastAppliedQualityTier: QualityTier | null = null;
  private renderFrameIndex = 0;
  private lastRtSlot: 'none' | 'sunShadow' | 'mirrorRT' | 'planarReflRT' = 'none';
  private sunLightBaseIntensity = 1.66;
  private exteriorSunVis = 1.0;
  private exteriorSunVisInitialized = false;

  private readonly planarReflection = new PlanarReflectionController();
  private planarPrevWeatherVis = false;
  private planarPrevWorldInteractVis = false;
  private planarPrevCloudStratum1Vis = false;
  private planarPrevCloudStratum2Vis = false;
  private planarPrevCockpitVis = false;
  private aeroSurfaceWakeSuppressed = false;
  private planarRenderOpts: PlanarReflectionRenderInput | null = null;
  private planarOnBeforeRenderFn: ((reflCam: THREE.PerspectiveCamera) => void) | null = null;
  private planarOnAfterRenderFn: (() => void) | null = null;
  private lastPlanarFade = 0;
  private planarArrivalTime = 0;
  private readonly autoExposure = new AutoExposureController(1.02);
  private readonly autoExposureInput: AutoExposureInput = createAutoExposureInput();
  private smoothedShadowProbe = 1.0;
  private climateAlbedoBrightness = 0.28;
  private readonly reentryPlasma = new ReentryPlasmaVisual();
  private externalReentryPlasmaUpdated = false;
  private readonly reentryPlasmaScratch: ReentryPlasmaInput = {
    heatFactor: 0,
    machNumber: 0,
    corridorStatus: 'OPTIMAL',
    isVhfBlackout: false,
    dt: 1 / 60,
    simTime: 0,
    cockpitVisible: true,
  };

  private craftWeatheringState: CraftWeatheringState | null = null;
  private craftWeatheringInputScratch: CraftWeatheringInput | null = null;
  private craftWeatheringUniforms: CraftWeatheringUniforms | null = null;
  private activeParkedCraftMount: CraftWeatheringTarget | null = null;
  private prewarmedMounts = new WeakSet<THREE.Object3D>();
  private readonly prewarmSavedNodesScratch: Array<{
    obj: THREE.Object3D;
    visible: boolean;
    frustumCulled: boolean;
    mask: number;
  }> = [];
  private underwaterHiddenActive = false;
  private prevDrySkyDomeVis = true;
  private prevDryHorizonPlanetVis = true;
  private prevDryCloudMeshVis = true;
  private readonly prevDryCloudStrataVis: boolean[] = [];
  private prevDryReflMeshVis = true;
  private mesoPropsHiddenActive = false;
  private readonly prevMesoPropVis: boolean[] = [];
  private livingEcosystems: LivingEcosystemsSystem | null = null;
  private secretSitesVisual: SecretSitesVisualHandle | null = null;
  private worldInteractionsVisual: WorldInteractionsVisualHandle | null = null;
  private worldInteractWindScratch: { x: number; z: number } | null = null;
  private lastDiscoveredSecretCount = -1;
  private speederScene: SpeederScene | null = null;
  private fallbackFootprintDecals: FootprintDecalSystem | null = null;
  private footprintStampScratch: FootprintStampInput | null = null;
  private pureFlowMode = false;
  private microDetailVisible = true;
  private readonly expeditionHorizonScratch: ExpeditionHorizonParams = {};
  private expeditionHorizonOverride: ExpeditionHorizonParams | null = null;

  private onFootPilot: Pilot3DModel | null = null;
  private runnerContacts: RunnerContacts | null = null;
  private firstPersonPilotEnabled = false;
  private pilotLocomotionCtx: PilotLocomotionContext | null = null;
  private externalOnFootPilotUpdated = false;
  private lastFallbackWallRunSide: -1 | 0 | 1 = 1;
  private readonly defaultPilotPoseParams: Pilot3DPoseParams = {
    leanX: 0,
    leanZ: 0,
    crouch: 0,
    armReach: 0,
    sailSide: 0,
    windPull: 0,
    walkPhase: 0,
    breathRateHz: 0.25,
    agsmActive: false,
    boostLevel: 0,
    airborne: false,
  };

  private readonly contactOccludersScratch: FrameContactSlots = {
    leftBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
    rightBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
    craftHull: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
    secondaryBody: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
  };
  private readonly activeStatsScratch: ActiveSceneStats = {
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    qualityTier: 'ULTRA',
    msaaSamples: 0,
    composerBypassed: false,
    shadowTapCount: 9,
    planarReflectionActive: false,
    planarReflectionWidth: 0,
    planarReflectionHeight: 0,
    planarReflectionFade: 0,
    exposure: 1.02,
    cockpitVisible: true,
    visorVisible: false,
    kineticStreaksVisible: false,
    nearCascadeActive: false,
    livingEcosystemDrawables: 0,
    secretSitesDrawables: 0,
    worldInteractionsDrawables: 0,
    microDetailVisible: true,
  };

  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private cockpitSunLight: THREE.DirectionalLight | null = null;
  private cockpitSunLightMode: 'cockpit' | 'near_cascade' = 'cockpit';
  private cockpitSunLightOrigParent: THREE.Object3D | null = null;
  private cockpitSunLightTargetOrigParent: THREE.Object3D | null = null;
  private readonly cockpitSunLightOrigPos = new THREE.Vector3(-1.1, 1.35, -1.45);
  private readonly cockpitSunLightOrigTargetPos = new THREE.Vector3(0, -0.24, -0.46);
  private cockpitSunLightOrigIntensity = 0.68;
  private cockpitSunLightOrigColor = new THREE.Color(0xfff4dc);
  private cockpitSunLightOrigLeft = -0.92;
  private cockpitSunLightOrigRight = 0.92;
  private cockpitSunLightOrigTop = 0.92;
  private cockpitSunLightOrigBottom = -0.92;
  private cockpitSunLightOrigNear = 0.22;
  private cockpitSunLightOrigFar = 4.2;
  private cockpitSunLightOrigBias = -0.0005;
  private cockpitSunLightOrigNormalBias = 0.005;
  private nearCascadeActive = false;
  private nearCascadeHasRendered = false;
  private readonly lastNearShadowMatrix = new THREE.Matrix4();
  private readonly lastNearShadowCenter = new THREE.Vector3();
  private readonly nearSunShadowStateOut: NearSunShadowState = {
    shadowMap: null,
    shadowMatrix: new THREE.Matrix4(),
    enabled: false,
    center: { x: 0, y: 0, z: 0 },
    radiusM: 18.0,
  };
  private readonly cockpitShadowLayerCam = new THREE.PerspectiveCamera();
  private shadowOnlyCamera?: THREE.ArrayCamera;
  private readonly mirrorPropVisScratch: boolean[] = [];
  private readonly mirrorOuterVisScratch: boolean[] = [];
  private readonly mirrorCloudStrataVisScratch: boolean[] = [];
  private readonly mirrorThermalVisScratch: boolean[] = [];
  private readonly planarPrevOuterVisScratch: boolean[] = [];
  private readonly nearOuterVisScratch: boolean[] = [];
  private readonly nearStrataVisScratch: boolean[] = [];
  private readonly nearPropVisScratch: boolean[] = [];
  private readonly nearThermalVisScratch: boolean[] = [];
  private readonly cockpitShadowHiddenScratch: THREE.Object3D[] = [];
  private readonly casterCheckStack: THREE.Object3D[] = [];
  private readonly cockpitShadowWalkStack: THREE.Object3D[] = [];
  private activeCanopyUniforms: Record<string, THREE.IUniform> | null = null;
  private outerTerrainMeshes: THREE.Mesh[] = [];
  private passageSky?: ReturnType<typeof expeditionSky>;
  private surveyVisual?: ReturnType<typeof surveyScenery>;
  private skyDome!: SkyDomeHandle;
  private starPoints: THREE.Points | null = null;
  private flatFloorGrid!: THREE.GridHelper;
  private perimeterPylons: Array<{ mesh: THREE.Mesh; x: number; z: number; baseY: number }> = [];
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private activeClimate: ClimateConfig = DEFAULT_CLIMATE_CONFIG;

  private activeCockpit: ActiveCockpit;
  private readonly aeroVisuals = new AeroVisualsSystem();
  private perfectTimingFovPunch = 0;
  private prevTimingGrade: '' | 'CLEAN' | 'PERFECT' = '';
  private readonly skyPhenomena = new SkyPhenomenaSystem();
  private readonly ambientWindProbePos = { x: 0, y: 140, z: 0 };
  private readonly ambientWindScratch = { x: 0, y: 0, z: 0 };
  private helmetVisor: HelmetVisorSystem | null = null;
  private readonly helmetEnvHints: HelmetVisorEnvHints = {};
  private radioRxActive = false;
  private terrainHandle: TerrainVisualHandle | null = null;
  private depths: ReturnType<typeof buildDepthScenery> | null = null;
  private waterHandle: WaterVisualHandle | null = null;
  private waterfallHandle: WaterfallVisualHandle | null = null;
  private scenicLandmarks: ScenicLandmarksHandle | null = null;
  private biomePropsHandle: BiomePropsHandle | null = null;
  private cloudDeckHandle: CloudDeckHandle | null = null;
  private selectClouds?: ReturnType<typeof cloudVisibility>;
  private selectGrids?: ReturnType<typeof gridVisibility>;
  private selectProps?: ReturnType<typeof propVisibility>;
  private weatherParticlesHandle: WeatherParticlesHandle | null = null;
  private ridgeWispsMesh: THREE.InstancedMesh | null = null;
  private ridgeWispUniforms: Record<string, THREE.IUniform> | null = null;
  private horizonPlanetVisual: HorizonPlanetVisual | null = null;
  private orbitingPlanetVisuals: OrbitingPlanetVisual[] = [];
  private tidalSaddleGroup: THREE.Group | null = null;
  private tidalSaddleRingMat: THREE.MeshBasicMaterial | null = null;
  private readonly tidalSaddleProbe = createTidalSaddleProbe();
  private tidalSaddleHasPos = false;
  private tidalSaddleVisOpacity = 0;

  // Smooth pilot peripheral wing-check head turn (Z/M) + mouse-drag free-look + inertial head-kinematics
  private targetGlanceYaw = 0;
  private targetHeadLookYaw = 0;
  private targetHeadLookPitch = 0;
  private readonly headState = createPilotHeadState();
  private readonly headInput: PilotHeadInput = {
    gLoad: 1,
    longAccelG: 0,
    bankRad: 0,
    rollCmd: 0,
    yawCmd: 0,
    alphaRad: 0,
    betaRad: 0,
    buffet: 0,
    rotorTurbulence: 0,
    targetGlanceYaw: 0,
    targetHeadLookYaw: 0,
    targetHeadLookPitch: 0,
    dt: 1 / 60,
    simTime: 0,
  };
  private prevHeadVelValid = false;
  private prevHeadVelX = 0;
  private prevHeadVelY = 0;
  private prevHeadVelZ = 0;
  private prevHeadSimTime = 0;
  private lastMeasuredDvLongG = 0;
  private smoothLongAccelG = 0;

  // Live Rear-View Mirror RenderTarget (256x96) & rear-facing camera rendered every 2nd frame
  private readonly mirrorRT: THREE.WebGLRenderTarget;
  private readonly mirrorCamera: THREE.PerspectiveCamera;
  private mirrorFrameCounter = 0;
  private mirrorHasRendered = false;
  private mirrorPlasmaUniforms: {
    uHasTex?: { value: number };
    uReentryVeil: { value: number };
    uReentryTime: { value: number };
  } | null = null;
  private readonly shadowScratchRT: THREE.WebGLRenderTarget;
  private readonly shadowDummyMat: THREE.MeshBasicMaterial;

  private shearMeshes: ShearLayerVisual[] = [];
  private thermalVisuals: ThermalVisual[] = [];
  private thermalDiamondsMesh: THREE.InstancedMesh | null = null;
  private thermalDiamondUniforms: Record<string, THREE.IUniform> | null = null;
  private gateVisuals = new Map<string, GateVisual>();
  private leadInRings: LeadInRingVisual[] = [];
  private rivalVisuals = new Map<string, RivalVisual>();
  private discVisuals = new Map<number, DiscVisual>();
  private readonly discVisualPool: DiscVisual[] = [];
  private lastPreparedTargetWorld: FlightWorld | null = null;
  private lastPreparedTargetPreset: LightingTimePreset | null = null;
  private readonly lastRenderedSunShadowMatrix = new THREE.Matrix4();
  private skylabGroup: THREE.Group | null = null;
  private readonly arrivals = new ArrivalViews(
    climate => createClimateEnvironmentMap(this.renderer, climate, this.environmentFaceSize),
    {
      allowPmremBake: false,
      getQualityTier: () => this.frameGovernor.qualityTier,
    }
  );
  private readonly regions = new RegionPreparation((request, data) => this.arrivals.stage(request, data));
  private encounterDisposables: Array<{ dispose(): void }> = [];
  private retiredWorldMaterials?: THREE.Material[];
  private retiredCockpitMaterials?: THREE.Material[];

  // Shared immutable geometries & materials (reused across encounters -> zero churn)
  private readonly planetSphereGeo: THREE.SphereGeometry;
  private readonly planetHaloGeo: THREE.SphereGeometry;
  private readonly periapsisShellGeo: THREE.SphereGeometry;
  private readonly ridgeWispBaseGeo: THREE.OctahedronGeometry;
  private readonly thermalCylGeo: THREE.CylinderGeometry;
  private readonly thermalDiamondBaseGeo: THREE.OctahedronGeometry;
  private readonly gateOuterChromeGeo: THREE.TorusGeometry;
  private readonly gatePrimaryPrismGeo: THREE.TorusGeometry;
  private readonly gateInnerRingGeo: THREE.TorusGeometry;
  private readonly gateWingTabGeo: THREE.BoxGeometry;
  private readonly gateMirrorBallGeo: THREE.SphereGeometry;
  private readonly gateMirrorOrbitGeo: THREE.TorusGeometry;
  private readonly gateLeadInGeo: THREE.TorusGeometry;
  private readonly gateLeadInPipGeo: THREE.ConeGeometry;

  private readonly rivalPlumeGeo: THREE.ConeGeometry;
  private readonly rivalRimLightGeo: THREE.OctahedronGeometry;
  private readonly rivalStrobeGeo: THREE.TorusGeometry;

  private readonly discTorusGeo: THREE.TorusGeometry;
  private readonly discInnerGeo: THREE.CircleGeometry;
  private readonly discMats: Record<'gold' | 'cyan' | 'uv', THREE.MeshBasicMaterial>;
  private readonly discInnerMats: Record<'gold' | 'cyan' | 'uv', THREE.MeshBasicMaterial>;
  private readonly discTrailMats: Record<'gold' | 'cyan' | 'uv', THREE.LineBasicMaterial>;

  // Dynamic geometry pools for Biot-Savart neon wake helices & local laminar probe streamlines
  private vortexLineSegments: THREE.LineSegments;
  private vortexGeo: THREE.BufferGeometry;
  private probeLines: THREE.LineSegments;
  private probeGeo: THREE.BufferGeometry;
  private lockBeamLine: THREE.Line;
  private lockBeamMat: THREE.LineBasicMaterial;
  private resonanceRingPool: THREE.Mesh[] = [];

  // Pooled Harmonic Disc Hit-Burst Particle Flashes (zero per-frame allocations)
  private readonly hitBurstSlots: HitBurstSlot[] = [];
  private readonly hitBurstMesh: THREE.InstancedMesh;
  private readonly shardPosX = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardPosY = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardPosZ = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardVelX = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardVelY = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardVelZ = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardBaseR = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardBaseG = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardBaseB = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardSize = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardSpin = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardLife = new Float32Array(TOTAL_BURST_SHARDS);
  private readonly shardMaxLife = new Float32Array(TOTAL_BURST_SHARDS);
  private hitBurstActiveCount = 0;
  private hitBurstDirtyHide = false;
  private lastBurstSimTime = -1;
  private lastScrapeBurstTime = -1;
  private lastWaterSplashTime = -1;
  private lastSlingshotBurstTime = -1;

  // Player Wingtip High-G Condensation Ribbons (world-space trails, visible from cockpit when banking)
  private readonly condensationMat: THREE.ShaderMaterial;
  private readonly condensationUniforms: Record<string, THREE.IUniform>;
  private readonly leftRibbon: CondensationRibbon;
  private readonly rightRibbon: CondensationRibbon;
  private prevPlayerPosValid = false;
  private prevPlayerX = 0;
  private prevPlayerY = 0;
  private prevPlayerZ = 0;

  private readonly maxVortexVerts = 2400;
  private readonly probeOffsets: Array<{ angle: number; radius: number; zPhase: number }> = [];

  // Pre-allocated per-frame scratch state (zero GC pressure at 60fps!)
  private readonly activeDiscIds = new Set<number>();
  private readonly scratchVecA = new THREE.Vector3();
  private readonly scratchVecB = new THREE.Vector3();
  private readonly scratchVecC = new THREE.Vector3();
  private readonly scratchVecD = new THREE.Vector3();
  private readonly scratchCamWorldPos = new THREE.Vector3();
  private readonly scratchQuatA = new THREE.Quaternion();
  private readonly scratchQuatB = new THREE.Quaternion();
  private readonly scratchMat4 = new THREE.Matrix4();
  private readonly scratchEuler = new THREE.Euler();
  private readonly scratchColorA = new THREE.Color();
  private readonly scratchColorB = new THREE.Color();
  private readonly scratchProjectVec = new THREE.Vector3();
  private readonly xAxis = new THREE.Vector3(1, 0, 0);
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly zAxis = new THREE.Vector3(0, 0, 1);
  private readonly sunDir = new THREE.Vector3(-0.56, 0.48, -0.67).normalize();
  private readonly scratchCamFwd = new THREE.Vector3();
  private readonly scratchShadowTarget = new THREE.Vector3();
  private readonly scratchLightRight = new THREE.Vector3();
  private readonly scratchLightUp = new THREE.Vector3();
  private readonly scratchFocusPos = new THREE.Vector3();
  private readonly scratchPlayerPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchPlayerQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly scratchEntityPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchEntityQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly aeroVisualHints: {
    timingGrade?: '' | 'CLEAN' | 'PERFECT';
    reentryHeatFactor?: number;
    worldVolcanicFactor?: number;
    worldAuroraFactor?: number;
  } = {};

  constructor(container: HTMLElement) {
    this.viewportWidth = Math.max(1, container.clientWidth);
    this.viewportHeight = Math.max(1, container.clientHeight);
    this.lastAutoViewportWidth = container.clientWidth > 0 ? container.clientWidth : 0;
    this.lastAutoViewportHeight = container.clientHeight > 0 ? container.clientHeight : 0;
    this.renderer = new THREE.WebGLRenderer({
      // Composer targets manage their own MSAA. Avoid a second multisampled
      // framebuffer for the final full-screen pass and the PERF direct path.
      antialias: false,
      powerPreference: 'high-performance',
    });
    const context = this.renderer.getContext();
    const info = context.getExtension('WEBGL_debug_renderer_info');
    const software = info && /swiftshader|llvmpipe|softpipe/i.test(context.getParameter(info.UNMASKED_RENDERER_WEBGL));
    // The baked sky is blurred by .04 radians. Even at 128 texels per
    // face this spans several samples. Keep the cache stable across tiers.
    this.environmentFaceSize = software ? 128 : 256;
    if (software) {
      this.frameGovernor.setQualityTier('PERF', false);
    }
    const initialDpr = this.frameGovernor.targetPixelRatio;
    this.renderer.setPixelRatio(initialDpr);
    this.renderer.setSize(this.viewportWidth, this.viewportHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xc8def2, 0.00008);
    this.scene.fog = this.fog;

    // Climate-matched daylight/golden-hour PMREM reflection cubemap so chrome UFOs & cockpit gleam naturally!
    this.rebuildClimateEnvironmentMap(this.activeClimate);

    // Wide 86° FOV keeps first-person speed thrilling while hands/cockpit stay cleanly in lower third!
    this.camera = new THREE.PerspectiveCamera(
      86,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.08,
      6500
    );
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(0, 0.06, 0.08);
    this.cockpitShadowLayerCam.layers.set(1);
    this.playerAnchor.add(this.camera);

    // Live Rear-View Mirror RenderTarget (256x96) + rear-facing camera looking strictly aft (+Z)
    this.mirrorRT = new THREE.WebGLRenderTarget(256, 96, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });
    // Share the primary far plane. The aft sky dome is 5,200 m away.
    this.mirrorCamera = new THREE.PerspectiveCamera(58, 256 / 96, 2.5, this.camera.far);
    this.mirrorCamera.position.set(0, 0.35, 0.45);
    this.mirrorCamera.rotation.set(0, Math.PI, 0);
    this.playerAnchor.add(this.mirrorCamera);
    this.shadowScratchRT = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
    });
    this.shadowDummyMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
    });

    this.activeCockpit = buildCockpitForTier('sol_drifter', this.ensureCraftWeatheringUniforms());
    this.configureCockpitShadowLayer(this.activeCockpit);
    this.activeCockpit.setMirrorTexture?.(this.mirrorRT.texture);
    this.attachMirrorPlasmaVeil(this.activeCockpit.root);
    this.activeCockpit.setRadioRxActive?.(this.radioRxActive);
    this.playerAnchor.add(this.activeCockpit.root);
    this.playerAnchor.add(this.aeroVisuals.craftVaporGroup);
    this.playerAnchor.add(this.aeroVisuals.machConeGroup);
    this.playerAnchor.add(this.aeroVisuals.kineticStreaksGroup);

    this.playerAnchor.add(this.reentryPlasma.root);

    this.mountHelmetVisor('sol_drifter');
    this.scene.add(this.playerAnchor);
    this.scene.add(this.worldGroup);
    this.scene.add(this.dynamicGroup);
    this.scene.add(this.aeroVisuals.surfaceWakeGroup);
    this.scene.add(this.skyPhenomena.root);
    this.externalMountRoot.name = 'ExternalMountRoot';
    this.scene.add(this.externalMountRoot);

    // Probe WebGL2 HalfFloat + MSAA support safely; skip EffectComposer / RT allocation when starting in PERF tier.
    const support = this.probeComposerTargetSupport();
    this.isWebGL2 = support.isWebGL2;
    this.composerRtType = support.useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.maxMsaaSamples = support.maxMsaaSamples;
    const initTier = this.frameGovernor.qualityTier;
    if (initTier !== 'PERF') {
      this.ensureComposer(initTier, initialDpr);
    } else {
      this.activeComposerSamples = 0;
    }

    // Initialize shared reusable geometries & materials
    this.planetSphereGeo = new THREE.SphereGeometry(1, 48, 32);
    this.planetHaloGeo = new THREE.SphereGeometry(1, 36, 24);
    this.periapsisShellGeo = new THREE.SphereGeometry(1, 36, 24);
    this.ridgeWispBaseGeo = new THREE.OctahedronGeometry(0.55, 0);

    this.thermalCylGeo = new THREE.CylinderGeometry(0.45, 0.72, 1.0, 28, 14, true);
    this.thermalDiamondBaseGeo = new THREE.OctahedronGeometry(0.42, 0);

    // Ultra-sleek minimalist vista-clear collimated gate perimeter arcs & corner brackets (zero heavy hoops!)
    this.gateOuterChromeGeo = new THREE.TorusGeometry(1.012, 0.0036, 6, 18, Math.PI * 0.24);
    this.gatePrimaryPrismGeo = new THREE.TorusGeometry(1.0, 0.0048, 6, 18, Math.PI * 0.24);
    this.gateInnerRingGeo = new THREE.TorusGeometry(1.045, 0.0042, 6, 12, Math.PI * 0.14);
    this.gateWingTabGeo = new THREE.BoxGeometry(1.0, 1.0, 1.0);
    this.gateMirrorBallGeo = new THREE.SphereGeometry(0.18, 18, 12);
    this.gateMirrorOrbitGeo = new THREE.TorusGeometry(0.30, 0.009, 8, 32);
    this.gateLeadInGeo = new THREE.TorusGeometry(1.03, 0.0032, 6, 10, Math.PI * 0.10);
    this.gateLeadInPipGeo = new THREE.ConeGeometry(0.016, 0.048, 6);

    // Plume geometry pre-oriented along +Z (nozzle at z=0, plasma tail tip at z=+1)
    this.rivalPlumeGeo = new THREE.ConeGeometry(1.0, 1.0, 12, 6, true);
    this.rivalPlumeGeo.translate(0, 0.5, 0);
    this.rivalPlumeGeo.rotateX(Math.PI * 0.5);

    this.rivalRimLightGeo = new THREE.OctahedronGeometry(0.42, 0);
    this.rivalStrobeGeo = new THREE.TorusGeometry(7.2, 0.34, 8, 32);

    this.discTorusGeo = new THREE.TorusGeometry(0.72, 0.11, 8, 22);
    this.discInnerGeo = new THREE.CircleGeometry(0.52, 16);
    this.discMats = {
      gold: new THREE.MeshBasicMaterial({ color: COLOR_GOLD }),
      cyan: new THREE.MeshBasicMaterial({ color: COLOR_CYAN }),
      uv: new THREE.MeshBasicMaterial({ color: COLOR_THREAT_UV }),
    };
    this.discInnerMats = {
      gold: new THREE.MeshBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
      cyan: new THREE.MeshBasicMaterial({
        color: COLOR_CYAN,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
      uv: new THREE.MeshBasicMaterial({
        color: COLOR_THREAT_UV,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
      }),
    };
    this.discTrailMats = {
      gold: new THREE.LineBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
      }),
      cyan: new THREE.LineBasicMaterial({
        color: COLOR_CYAN,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
      }),
      uv: new THREE.LineBasicMaterial({
        color: COLOR_THREAT_UV,
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
      }),
    };

    this.buildStratosphericEnvironment();
    this.buildLeadInRingPool();

    // Biot-Savart Wake Vortex Twisted-Helix Buffer
    this.vortexGeo = new THREE.BufferGeometry();
    this.vortexGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(this.maxVortexVerts * 3), 3)
    );
    this.vortexGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(new Float32Array(this.maxVortexVerts * 3), 3)
    );
    this.vortexLineSegments = new THREE.LineSegments(
      this.vortexGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.vortexLineSegments.frustumCulled = false;
    this.scene.add(this.vortexLineSegments);

    // Local Laminar Probe Ring Streamlines (14 ribbons flowing smoothly around canopy!)
    const probeCount = 14;
    for (let i = 0; i < probeCount; i++) {
      this.probeOffsets.push({
        angle: (i / probeCount) * Math.PI * 2 + Math.PI / 14,
        radius: 2.1 + (i % 3) * 0.85,
        zPhase: (i * 0.37) % 1,
      });
    }
    this.probeGeo = new THREE.BufferGeometry();
    this.probeGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(probeCount * 2 * 3), 3)
    );
    this.probeGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(new Float32Array(probeCount * 2 * 3), 3)
    );
    this.probeLines = new THREE.LineSegments(
      this.probeGeo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.probeLines.frustumCulled = false;
    this.probeLines.visible = false;
    this.playerAnchor.add(this.probeLines);

    // Subtle Resonance Lock Harmonic Tether Beam
    const beamGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    this.lockBeamMat = new THREE.LineBasicMaterial({
      color: COLOR_CYAN,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
    });
    this.lockBeamLine = new THREE.Line(beamGeo, this.lockBeamMat);
    this.lockBeamLine.frustumCulled = false;
    this.lockBeamLine.visible = false;
    this.scene.add(this.lockBeamLine);

    // Pool of glowing Crow-pinched / Stardust sculpted neon vortex rings
    const ringGeo = new THREE.TorusGeometry(1, 0.08, 8, 28);
    for (let i = 0; i < 20; i++) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: COLOR_CYAN,
          transparent: true,
          opacity: 0.75,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      m.visible = false;
      this.scene.add(m);
      this.resonanceRingPool.push(m);
    }

    // Pooled Harmonic Disc Hit-Burst Sparkle System (1 InstancedMesh + 8 shockwave rings)
    const burstShardMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.hitBurstMesh = new THREE.InstancedMesh(
      this.thermalDiamondBaseGeo,
      burstShardMat,
      TOTAL_BURST_SHARDS
    );
    this.hitBurstMesh.frustumCulled = false;
    this.hitBurstMesh.visible = false;
    this.scratchMat4.makeScale(0, 0, 0);
    this.scratchColorA.setRGB(0, 0, 0);
    for (let i = 0; i < TOTAL_BURST_SHARDS; i++) {
      this.hitBurstMesh.setMatrixAt(i, this.scratchMat4);
      this.hitBurstMesh.setColorAt(i, this.scratchColorA);
    }
    this.hitBurstMesh.instanceMatrix.needsUpdate = true;
    if (this.hitBurstMesh.instanceColor) this.hitBurstMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.hitBurstMesh);

    const burstRingGeo = new THREE.TorusGeometry(1, 0.075, 6, 24);
    for (let i = 0; i < MAX_HIT_BURSTS; i++) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(burstRingGeo, ringMat);
      ringMesh.visible = false;
      this.scene.add(ringMesh);
      this.hitBurstSlots.push({
        active: false,
        age: 0,
        duration: 0.62,
        style: 'disc_hit',
        ringMesh,
        ringMat,
        originX: 0,
        originY: 0,
        originZ: 0,
      });
    }

    // Fixed pre-allocated Harmonic Disc Projectile & Trail pool (zero lazy BufferGeometry allocs!)
    for (let i = 0; i < DISC_POOL_SIZE; i++) {
      const g = new THREE.Group();
      const torus = new THREE.Mesh(this.discTorusGeo, this.discMats.cyan);
      torus.rotation.x = Math.PI * 0.5;
      const inner = new THREE.Mesh(this.discInnerGeo, this.discInnerMats.cyan);
      inner.rotation.x = Math.PI * 0.5;
      g.add(torus, inner);
      g.visible = false;

      const trailPosArr = new Float32Array(MAX_DISC_TRAIL_PTS * 3);
      const trailGeo = new THREE.BufferGeometry();
      trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPosArr, 3));
      trailGeo.setDrawRange(0, 0);
      const trailLine = new THREE.Line(trailGeo, this.discTrailMats.cyan);
      trailLine.frustumCulled = false;
      trailLine.visible = false;

      this.discVisualPool.push({
        group: g,
        torus,
        inner,
        trailLine,
        trailGeo,
        trailPosArr,
        matKey: 'cyan',
      });
    }

    // Player Wingtip High-G Condensation Ribbons (left & right world-space strips)
    this.condensationUniforms = {
      uTime: { value: 0 },
    };
    this.condensationMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: this.condensationUniforms,
      vertexShader: `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.002) discard;
          float across = (vUv.x - 0.5) * 2.0;
          float crossProfile = exp(-across * across * 3.4);
          float wisp1 = 0.78 + 0.22 * sin(vUv.y * 28.0 - uTime * 14.0 + across * 2.4);
          float wisp2 = 0.86 + 0.14 * cos(vUv.y * 54.0 - uTime * 20.0);

          // Icy laminar cyan-white condensation vapor (distinct from enemy UV-white strobes)
          vec3 cOuter = vec3(0.0, 0.94, 1.0);
          vec3 cCore = vec3(0.76, 0.98, 1.0);
          vec3 col = mix(cOuter, cCore, pow(crossProfile, 1.75));

          float alpha = clamp(vAlpha * crossProfile * wisp1 * wisp2 * 0.64, 0.0, 0.78);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.leftRibbon = this.createCondensationRibbon();
    this.rightRibbon = this.createCondensationRibbon();
    this.prewarmPooledGpuObjects();
  }

  private rebuildClimateEnvironmentMap(climate: ClimateConfig, prepared?: THREE.WebGLRenderTarget): void {
    const cacheKey = computeClimateCacheKey(climate);
    let usedPrepared = false;
    const envRT = this.envMapCache.getOrCreate(cacheKey, () => {
      if (prepared) {
        usedPrepared = true;
        return prepared;
      }
      return createClimateEnvironmentMap(this.renderer, climate, this.environmentFaceSize);
    });
    if (prepared && !usedPrepared && envRT !== prepared) {
      prepared.dispose();
    }
    this.envRenderTarget = envRT;
    this.scene.environment = envRT.texture;
    this.scene.environmentIntensity = 0.64;
  }

  private buildLeadInRingPool(): void {
    // Minimalist open outer corner-bracket approach pulses (ZERO concentric rings blocking the landscape!)
    const cornerAngles = [
      Math.PI * 0.25,
      Math.PI * 0.75,
      Math.PI * 1.25,
      Math.PI * 1.75,
    ];
    for (let i = 0; i < LEAD_IN_RING_COUNT; i++) {
      const group = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({
        color: COLOR_CYAN,
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });

      // 4 ultra-slim outer corner arcs + tiny corner apex ticks (100% open vista interior!)
      for (const ang of cornerAngles) {
        const cornerArc = new THREE.Mesh(this.gateLeadInGeo, mat);
        cornerArc.rotation.z = ang - Math.PI * 0.05;
        group.add(cornerArc);

        const pip = new THREE.Mesh(this.gateLeadInPipGeo, mat);
        pip.position.set(Math.cos(ang) * 1.07, Math.sin(ang) * 1.07, 0);
        pip.rotation.z = ang + Math.PI * 0.5;
        group.add(pip);
      }

      batchStaticSubtree(group, {
        sharedCacheGeometries: new Set([this.gateLeadInGeo, this.gateLeadInPipGeo]),
      });

      group.visible = false;
      this.scene.add(group);
      this.leadInRings.push({ group, mat });
    }
  }

  private createCondensationRibbon(): CondensationRibbon {
    const vertCount = RIBBON_MAX_SAMPLES * 2;
    const posArr = new Float32Array(vertCount * 3);
    const uvArr = new Float32Array(vertCount * 2);
    const alphaArr = new Float32Array(vertCount);
    const indices = new Uint16Array((RIBBON_MAX_SAMPLES - 1) * 6);

    for (let i = 0; i < RIBBON_MAX_SAMPLES - 1; i++) {
      const v0 = i * 2;
      const v1 = v0 + 1;
      const v2 = v0 + 2;
      const v3 = v0 + 3;
      const idx = i * 6;
      indices[idx] = v0;
      indices[idx + 1] = v2;
      indices[idx + 2] = v1;
      indices[idx + 3] = v1;
      indices[idx + 4] = v2;
      indices[idx + 5] = v3;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphaArr, 1));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    const mesh = new THREE.Mesh(geo, this.condensationMat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);

    const samples: RibbonSample[] = [];
    for (let i = 0; i < RIBBON_MAX_SAMPLES; i++) {
      samples.push({ x: 0, y: 0, z: 0, alpha: 0, age: 0 });
    }

    return { mesh, geo, posArr, uvArr, alphaArr, samples, count: 0, emitAccum: 0 };
  }

  private resetCondensationRibbons(): void {
    this.leftRibbon.count = 0;
    this.leftRibbon.emitAccum = 0;
    this.leftRibbon.geo.setDrawRange(0, 0);
    this.leftRibbon.mesh.visible = false;

    this.rightRibbon.count = 0;
    this.rightRibbon.emitAccum = 0;
    this.rightRibbon.geo.setDrawRange(0, 0);
    this.rightRibbon.mesh.visible = false;

    this.prevPlayerPosValid = false;
  }

  private resetHitBursts(): void {
    this.lastBurstSimTime = -1;
    this.lastScrapeBurstTime = -1;
    this.lastWaterSplashTime = -1;
    this.lastSlingshotBurstTime = -1;
    this.hitBurstActiveCount = 0;
    this.hitBurstDirtyHide = false;
    this.hitBurstMesh.visible = false;
    for (const slot of this.hitBurstSlots) {
      slot.active = false;
      slot.age = 0;
      slot.ringMesh.visible = false;
      slot.ringMat.opacity = 0;
    }
    this.shardLife.fill(0);
    this.shardMaxLife.fill(1);
    this.scratchMat4.makeScale(0, 0, 0);
    this.scratchColorA.setRGB(0, 0, 0);
    for (let i = 0; i < TOTAL_BURST_SHARDS; i++) {
      this.hitBurstMesh.setMatrixAt(i, this.scratchMat4);
      this.hitBurstMesh.setColorAt(i, this.scratchColorA);
    }
    this.hitBurstMesh.instanceMatrix.needsUpdate = true;
    if (this.hitBurstMesh.instanceColor) this.hitBurstMesh.instanceColor.needsUpdate = true;
  }

  private buildStratosphericEnvironment(): void {
    // Dynamic physical sunlit key + climate-matched sky/ground hemisphere bounce light
    this.hemiLight = new THREE.HemisphereLight(0x88bbe8, 0x5c6f7a, 1.16);
    this.scene.add(this.hemiLight);
    this.sunLight = new THREE.DirectionalLight(0xfff4dc, 1.66);
    this.sunLight.position.set(-900, 820, -1100);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.autoUpdate = false;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.left = -340;
    this.sunLight.shadow.camera.right = 340;
    this.sunLight.shadow.camera.top = 340;
    this.sunLight.shadow.camera.bottom = -340;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 1450;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Physically Based Rayleigh + Mie Atmospheric Sky Dome with real blazing sun disc & corona!
    this.skyDome = createAtmosphericSkyDome(this.activeClimate);
    this.scene.add(this.skyDome.mesh);

    // Subtle high-altitude upper-zenith stratospheric stars (faint in daylight, evocative *Interstellar* alien sky)
    const starCount = 720;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    let starRng = 19790711 >>> 0;
    const nextStarRand = (): number => {
      starRng = (starRng * 1664525 + 1013904223) >>> 0;
      return starRng / 4294967296;
    };
    for (let i = 0; i < starCount; i++) {
      const theta = nextStarRand() * Math.PI * 2;
      // Concentrate stars high in the upper dome (above ~24° elevation) so lower daytime horizon stays clean
      const cosPhi = 0.42 + nextStarRand() * 0.58;
      const phi = Math.acos(cosPhi);
      const r = 4250 + (i % 5) * 35;
      const i3 = i * 3;
      starPos[i3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i3 + 1] = r * Math.cos(phi);
      starPos[i3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const elevFade = smoothstep(0.42, 0.88, cosPhi);
      const lum = (0.55 + nextStarRand() * 0.25) * elevFade;
      starCol[i3] = lum * 0.92;
      starCol[i3 + 1] = lum * 0.95;
      starCol[i3 + 2] = lum * 1.0;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
    this.starPoints = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({
        color: 0xffffff,
        vertexColors: true,
        size: 5.2,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      })
    );
    this.scene.add(this.starPoints);

    // Cloud-Deck Reference Floor (ONLY visible in flat maxRelief == 0 fallback arenas!)
    this.flatFloorGrid = new THREE.GridHelper(4200, 42, 0x3f2466, 0x22123d);
    this.flatFloorGrid.position.y = 6;
    this.scene.add(this.flatFloorGrid);

    // Distant Perimeter Pylons (ONLY visible in flat maxRelief == 0 fallback arenas!)
    const pylonGeo = new THREE.OctahedronGeometry(28, 0);
    const pylonMat = new THREE.MeshStandardMaterial({
      color: 0x2a1c4a,
      metalness: 0.88,
      roughness: 0.18,
      emissive: 0x1e1138,
      emissiveIntensity: 0.5,
    });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const px = Math.cos(a) * 1850;
      const pz = Math.sin(a) * 1850;
      const baseY = 220 + (i % 3) * 80;
      const pylon = new THREE.Mesh(pylonGeo, pylonMat);
      pylon.scale.set(1, 14, 1);
      pylon.position.set(px, baseY, pz);
      this.scene.add(pylon);
      this.perimeterPylons.push({ mesh: pylon, x: px, z: pz, baseY });
    }

    // Apply initial climate lighting & default ringed gas giant before first syncEncounterWorld()
    this.applyClimateAtmosphere(this.activeClimate, false);
    this.buildHorizonPlanet(undefined);
  }

  private prewarmSubtree(root: THREE.Object3D | null | undefined): boolean {
    if (
      !root ||
      !this.scene ||
      !this.camera ||
      !this.cockpitShadowLayerCam ||
      typeof this.renderer?.render !== 'function' ||
      typeof this.renderer?.setRenderTarget !== 'function' ||
      typeof this.renderer?.getRenderTarget !== 'function' ||
      !this.renderer.shadowMap ||
      !this.shadowScratchRT
    ) {
      return false;
    }

    let inScene = root === this.scene;
    let ancestor: THREE.Object3D | null = root.parent;
    while (ancestor) {
      if (ancestor === this.scene) {
        inScene = true;
        break;
      }
      ancestor = ancestor.parent;
    }
    if (!inScene && root.parent !== null) {
      return false;
    }

    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    const prevShadowNeedsUpdate = this.renderer.shadowMap.needsUpdate;
    const prevCamMask = this.cockpitShadowLayerCam.layers.mask;
    const savedNodes = this.prewarmSavedNodesScratch ?? [];
    savedNodes.length = 0;
    let tempAttached = false;

    const saveAndEnableNode = (obj: THREE.Object3D): void => {
      savedNodes.push({
        obj,
        visible: obj.visible,
        frustumCulled: obj.frustumCulled,
        mask: obj.layers.mask,
      });
      obj.visible = true;
      obj.frustumCulled = false;
      obj.layers.enable(31);
    };

    try {
      if (inScene) {
        let cur: THREE.Object3D | null = root.parent;
        while (cur && cur !== this.scene) {
          if (!cur.visible) {
            savedNodes.push({
              obj: cur,
              visible: cur.visible,
              frustumCulled: cur.frustumCulled,
              mask: cur.layers.mask,
            });
            cur.visible = true;
          }
          cur = cur.parent;
        }
      } else {
        this.scene.add(root);
        tempAttached = true;
      }

      if (typeof root.traverse === 'function') {
        root.traverse(saveAndEnableNode);
      } else {
        saveAndEnableNode(root);
      }

      this.cockpitShadowLayerCam.copy(this.camera, false);
      this.cockpitShadowLayerCam.layers.set(31);
      this.cockpitShadowLayerCam.updateMatrixWorld();
      this.renderer.autoClear = false;
      this.renderer.shadowMap.needsUpdate = false;
      this.renderer.setRenderTarget(this.shadowScratchRT);
      this.renderer.render(this.scene, this.cockpitShadowLayerCam);
      return true;
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.autoClear = prevAutoClear;
      this.renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
      this.cockpitShadowLayerCam.layers.mask = prevCamMask;
      for (let i = savedNodes.length - 1; i >= 0; i--) {
        const saved = savedNodes[i];
        saved.obj.visible = saved.visible;
        saved.obj.frustumCulled = saved.frustumCulled;
        saved.obj.layers.mask = saved.mask;
      }
      savedNodes.length = 0;
      if (tempAttached) {
        this.scene.remove(root);
      }
    }
  }

  private prewarmPooledGpuObjects(): void {
    if (
      typeof this.renderer?.render !== 'function' ||
      typeof this.renderer?.setRenderTarget !== 'function' ||
      typeof this.renderer?.getRenderTarget !== 'function' ||
      !this.renderer.shadowMap ||
      !this.shadowScratchRT
    ) {
      return;
    }
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    const prevShadowNeedsUpdate = this.renderer.shadowMap.needsUpdate;
    const prevCamMask = this.cockpitShadowLayerCam.layers.mask;
    const prevLockVis = this.lockBeamLine.visible;
    const prevProbeVis = this.probeLines.visible;
    const prevVortexVis = this.vortexLineSegments.visible;
    const prevBurstMeshVis = this.hitBurstMesh.visible;
    const sampleResRing = this.resonanceRingPool[0];
    const prevResRingVis = sampleResRing ? sampleResRing.visible : false;
    const prevResRingCulled = sampleResRing ? sampleResRing.frustumCulled : true;
    const sampleBurstRing = this.hitBurstSlots[0]?.ringMesh;
    const prevBurstRingVis = sampleBurstRing ? sampleBurstRing.visible : false;
    const prevBurstRingCulled = sampleBurstRing ? sampleBurstRing.frustumCulled : true;

    const savedSubtreeNodes = this.prewarmSavedNodesScratch ?? [];
    savedSubtreeNodes.length = 0;
    const saveAndEnableSubtree = (root: THREE.Object3D | null | undefined): void => {
      if (!root) return;
      root.traverse((obj) => {
        savedSubtreeNodes.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled,
          mask: obj.layers.mask,
        });
        obj.visible = true;
        obj.frustumCulled = false;
        obj.layers.enable(31);
      });
    };

    try {
      this.lockBeamLine.visible = true;
      this.lockBeamLine.layers.enable(31);
      this.probeLines.visible = true;
      this.probeLines.layers.enable(31);
      this.vortexLineSegments.visible = true;
      this.vortexLineSegments.layers.enable(31);
      this.hitBurstMesh.visible = true;
      this.hitBurstMesh.layers.enable(31);
      if (sampleResRing) {
        sampleResRing.visible = true;
        sampleResRing.frustumCulled = false;
        sampleResRing.layers.enable(31);
      }
      if (sampleBurstRing) {
        sampleBurstRing.visible = true;
        sampleBurstRing.frustumCulled = false;
        sampleBurstRing.layers.enable(31);
      }
      saveAndEnableSubtree(this.leftRibbon?.mesh);
      saveAndEnableSubtree(this.rightRibbon?.mesh);
      if (this.leadInRings) {
        const prewarmRings = Math.min(2, this.leadInRings.length);
        for (let i = 0; i < prewarmRings; i++) {
          saveAndEnableSubtree(this.leadInRings[i]?.group);
        }
      }
      if (this.aeroVisuals) {
        saveAndEnableSubtree(this.aeroVisuals.craftVaporGroup);
        saveAndEnableSubtree(this.aeroVisuals.surfaceWakeGroup);
        saveAndEnableSubtree(this.aeroVisuals.kineticStreaksGroup);
        saveAndEnableSubtree(this.aeroVisuals.machConeGroup);
      }
      if (this.reentryPlasma) {
        if (this.reentryPlasma.root) {
          savedSubtreeNodes.push({
            obj: this.reentryPlasma.root,
            visible: this.reentryPlasma.root.visible,
            frustumCulled: this.reentryPlasma.root.frustumCulled,
            mask: this.reentryPlasma.root.layers.mask,
          });
          this.reentryPlasma.root.visible = true;
        }
        saveAndEnableSubtree(this.reentryPlasma.innerShellMesh);
        saveAndEnableSubtree(this.reentryPlasma.outerShellMesh);
        saveAndEnableSubtree(this.reentryPlasma.emberMesh);
      }
      saveAndEnableSubtree(this.speederScene?.root);
      saveAndEnableSubtree(this.onFootPilot?.group);
      for (let i = 0; i < this.discVisualPool.length; i++) {
        const vis = this.discVisualPool[i];
        vis.group.visible = true;
        vis.torus.frustumCulled = false;
        vis.inner.frustumCulled = false;
        vis.torus.layers.enable(31);
        vis.inner.layers.enable(31);
        vis.trailLine.visible = true;
        vis.trailLine.layers.enable(31);
        this.dynamicGroup.add(vis.group, vis.trailLine);
      }
      this.cockpitShadowLayerCam.copy(this.camera, false);
      this.cockpitShadowLayerCam.layers.set(31);
      this.cockpitShadowLayerCam.updateMatrixWorld();
      this.renderer.autoClear = false;
      this.renderer.shadowMap.needsUpdate = false;
      this.renderer.setRenderTarget(this.shadowScratchRT);
      this.renderer.render(this.scene, this.cockpitShadowLayerCam);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.autoClear = prevAutoClear;
      this.renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
      this.cockpitShadowLayerCam.layers.mask = prevCamMask;
      this.lockBeamLine.visible = prevLockVis;
      this.lockBeamLine.layers.disable(31);
      this.probeLines.visible = prevProbeVis;
      this.probeLines.layers.disable(31);
      this.vortexLineSegments.visible = prevVortexVis;
      this.vortexLineSegments.layers.disable(31);
      this.hitBurstMesh.visible = prevBurstMeshVis;
      this.hitBurstMesh.layers.disable(31);
      if (sampleResRing) {
        sampleResRing.visible = prevResRingVis;
        sampleResRing.frustumCulled = prevResRingCulled;
        sampleResRing.layers.disable(31);
      }
      if (sampleBurstRing) {
        sampleBurstRing.visible = prevBurstRingVis;
        sampleBurstRing.frustumCulled = prevBurstRingCulled;
        sampleBurstRing.layers.disable(31);
      }
      for (let i = savedSubtreeNodes.length - 1; i >= 0; i--) {
        const saved = savedSubtreeNodes[i];
        saved.obj.visible = saved.visible;
        saved.obj.frustumCulled = saved.frustumCulled;
        saved.obj.layers.mask = saved.mask;
      }
      savedSubtreeNodes.length = 0;
      for (let i = 0; i < this.discVisualPool.length; i++) {
        const vis = this.discVisualPool[i];
        vis.group.visible = false;
        vis.torus.frustumCulled = true;
        vis.inner.frustumCulled = true;
        vis.torus.layers.disable(31);
        vis.inner.layers.disable(31);
        vis.trailLine.visible = false;
        vis.trailLine.layers.disable(31);
        this.dynamicGroup.remove(vis.group, vis.trailLine);
      }
    }
  }

  private resolveClimateConfig(simExt: SimWithPlanetaryFields): ClimateConfig {
    if (simExt.climate?.config) {
      return simExt.climate.config;
    }
    const biome = simExt.terrain?.config.biome ?? 'aurelia_mesa';
    const climateId = simExt.terrain?.config.climateId ?? getClimateIdForBiome(biome);
    return getClimatePreset(climateId);
  }

  private resolveWaterfalls(climate: ClimateConfig, terrain?: TerrainField): WaterfallDef[] {
    if (!terrain || terrain.config.maxRelief <= 0.001) {
      return [];
    }
    // Always sync climate.waterfalls strictly from terrain.placeWaterfallsForBiome() (zero stale preset fallback!)
    const terrainFalls = terrain.placeWaterfallsForBiome();
    if (terrainFalls.length > 0) {
      if (
        climate.waterfalls.length !== terrainFalls.length ||
        climate.waterfalls[0]?.id !== terrainFalls[0]?.id
      ) {
        climate.waterfalls = terrainFalls;
      }
      return climate.waterfalls;
    }
    return climate.waterfalls;
  }

  private probeComposerTargetSupport(): {
    isWebGL2: boolean;
    useHalfFloat: boolean;
    maxMsaaSamples: number;
  } {
    const caps = this.renderer.capabilities as { isWebGL2?: boolean; maxSamples?: number } | undefined;
    const isWebGL2 = Boolean(caps?.isWebGL2);
    const rawMaxSamples =
      typeof caps?.maxSamples === 'number' && Number.isFinite(caps.maxSamples) ? caps.maxSamples : 4;
    let maxMsaaSamples = isWebGL2 && rawMaxSamples >= 2 ? Math.min(4, Math.floor(rawMaxSamples)) : 0;

    let useHalfFloat = false;
    const gl = typeof this.renderer.getContext === 'function' ? this.renderer.getContext() : null;
    if (gl && typeof gl.getExtension === 'function') {
      if (isWebGL2) {
        const hasColorBufFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
        const hasColorBufHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_half_float'));
        useHalfFloat = hasColorBufFloat || hasColorBufHalfFloat;
      } else {
        useHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_half_float'));
        maxMsaaSamples = 0;
      }
    } else {
      useHalfFloat = isWebGL2;
    }
    return { isWebGL2, useHalfFloat, maxMsaaSamples };
  }

  private createSafeComposerRenderTarget(
    width: number,
    height: number,
    desiredSamples: number
  ): THREE.WebGLRenderTarget {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const rtType = this.composerRtType ?? THREE.UnsignedByteType;
    const safeSamples = this.isWebGL2
      ? Math.max(0, Math.min(this.maxMsaaSamples, desiredSamples))
      : 0;

    const tryCreate = (type: THREE.TextureDataType, samples: number): THREE.WebGLRenderTarget => {
      const rt = new THREE.WebGLRenderTarget(w, h, { type, samples });
      rt.texture.name = 'EffectComposer.rt1';
      return rt;
    };

    const isComplete = (rt: THREE.WebGLRenderTarget): boolean => {
      const gl = typeof this.renderer.getContext === 'function' ? this.renderer.getContext() : null;
      if (!gl || typeof gl.checkFramebufferStatus !== 'function') return true;
      const prevTarget =
        typeof this.renderer.getRenderTarget === 'function' ? this.renderer.getRenderTarget() : null;
      try {
        if (typeof this.renderer.setRenderTarget === 'function') {
          this.renderer.setRenderTarget(rt);
        }
        return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      } catch {
        return false;
      } finally {
        if (typeof this.renderer.setRenderTarget === 'function') {
          this.renderer.setRenderTarget(prevTarget);
        }
      }
    };

    let candidate = tryCreate(rtType, safeSamples);
    if (isComplete(candidate)) {
      this.activeComposerSamples = safeSamples;
      return candidate;
    }
    candidate.dispose();

    if (safeSamples > 0) {
      this.maxMsaaSamples = 0;
      candidate = tryCreate(rtType, 0);
      if (isComplete(candidate)) {
        this.activeComposerSamples = 0;
        return candidate;
      }
      candidate.dispose();
    }

    this.composerRtType = THREE.UnsignedByteType;
    this.maxMsaaSamples = 0;
    this.activeComposerSamples = 0;
    return tryCreate(THREE.UnsignedByteType, 0);
  }

  private ensureComposerRt2NonMsaa(
    composer: EffectComposer,
    width: number,
    height: number
  ): void {
    const rt1 = composer.renderTarget1;
    const rt2 = composer.renderTarget2;
    if (!rt1 || !rt2 || rt2.samples === 0) return;
    const nonMsaa = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      type: this.composerRtType ?? THREE.UnsignedByteType,
      samples: 0,
    });
    nonMsaa.texture.name = 'EffectComposer.rt2';
    rt2.dispose();
    composer.renderTarget2 = nonMsaa;
    // RenderPass writes to readBuffer; keep MSAA on renderTarget1 (readBuffer) and samples: 0 on renderTarget2 (writeBuffer).
    composer.readBuffer = rt1;
    composer.writeBuffer = nonMsaa;
  }

  private ensureComposer(tier: QualityTier, dpr: number): void {
    if (this.composer) return;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const initSamples =
      this.isWebGL2 && (tier === 'ULTRA' || tier === 'HIGH') ? this.maxMsaaSamples : 0;
    const composerW = Math.max(1, Math.round(this.viewportWidth * safeDpr));
    const composerH = Math.max(1, Math.round(this.viewportHeight * safeDpr));
    const composerRT = this.createSafeComposerRenderTarget(composerW, composerH, initSamples);

    const composer = new EffectComposer(this.renderer, composerRT);
    this.ensureComposerRt2NonMsaa(composer, composerW, composerH);
    composer.setPixelRatio(safeDpr);
    composer.setSize(this.viewportWidth, this.viewportHeight);
    composer.addPass(new RenderPass(this.scene, this.camera));
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(composerW, composerH),
      0.24, // softer strength prevents cockpit whiteout orbs
      0.26, // tighter radius keeps accents crisp
      1.02  // threshold > 1.0 stops metallic/daylight specular blowout!
    );
    bloomPass.enabled = this.frameGovernor.bloomEnabled;
    composer.addPass(bloomPass);
    const outputPass = new OutputPass();
    outputPass.renderToScreen = true;
    composer.addPass(outputPass);

    this.composer = composer;
    this.bloomPass = bloomPass;
  }

  private releaseComposer(): void {
    const bloom = this.bloomPass;
    const composer = this.composer;
    if (bloom) {
      const highPassMat = (bloom as { materialHighPassFilter?: { dispose?: () => void } }).materialHighPassFilter;
      if (highPassMat && typeof highPassMat.dispose === 'function') {
        highPassMat.dispose();
      }
      if (typeof bloom.dispose === 'function') {
        bloom.dispose();
      }
    }
    if (composer) {
      if (Array.isArray(composer.passes)) {
        for (let i = 0; i < composer.passes.length; i++) {
          const pass = composer.passes[i];
          if (pass !== bloom && typeof (pass as { dispose?: unknown }).dispose === 'function') {
            (pass as { dispose(): void }).dispose();
          }
        }
      }
      if (typeof composer.dispose === 'function') {
        composer.dispose();
      }
    }
    this.bloomPass = null;
    this.composer = null;
    this.activeComposerSamples = 0;
    this.perfDwellFrames = 0;
  }

  private hasVisibleCaster(node: THREE.Object3D, layer1: THREE.Layers): boolean {
    const stack = this.casterCheckStack ?? [];
    stack.length = 0;
    stack.push(node);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (!cur.visible) continue;
      if ((cur as THREE.Mesh).isMesh && cur.castShadow && cur.layers.test(layer1)) {
        stack.length = 0;
        return true;
      }
      const children = cur.children;
      if (children) {
        for (let i = 0; i < children.length; i++) {
          stack.push(children[i]);
        }
      }
    }
    return false;
  }

  private applyClimateAtmosphere(climate: ClimateConfig, rebuildEnv = true, prepared?: THREE.WebGLRenderTarget): void {
    this.activeClimate = climate;
    this.climateAlbedoBrightness = computeClimateAlbedoBrightness(climate);

    // 1. Update shared sun direction vector & Rayleigh+Mie atmospheric sky dome
    this.sunDir.set(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z);
    if (this.sunDir.lengthSq() < 1e-6) {
      this.sunDir.set(-0.56, 0.48, -0.67);
    }
    this.sunDir.normalize();
    this.skyDome.applyClimate(climate);
    this.worldInteractionsVisual?.setSunDir?.(this.sunDir);
    if (this.secretSitesVisual?.applyClimate) {
      this.secretSitesVisual.applyClimate(climate);
    } else {
      this.secretSitesVisual?.setSunDir?.(this.sunDir);
    }
    this.livingEcosystems?.applyClimate?.(climate);
    this.speederScene?.applyClimate?.(climate);

    // 2. Drive scene DirectionalLight sun & HemisphereLight sky/ground-bounce from live climate!
    const cid = climate.id as string;
    this.sunLight.position.copy(this.sunDir).multiplyScalar(1800);
    this.sunLight.color.set(climate.sunColorHex);
    const baseSunIntensity =
      cid === 'arid_desert'
        ? 1.78
        : cid === 'tropical_jungle'
          ? 1.56
          : cid === 'volcanic_caldera'
            ? 1.46
            : cid === 'polar_aurora'
              ? 1.12
              : cid === 'twilight_ridge'
                ? 1.24
                : 1.66;
    this.sunLightBaseIntensity = baseSunIntensity;
    this.exteriorSunVis = 1.0;
    this.exteriorSunVisInitialized = false;
    // Keep full solar intensity on sunLight so far-cascade cliffs never suffer flat unshadowed energy leak from ±18m near-cascade light.
    this.sunLight.intensity = baseSunIntensity;
    if (this.cockpitSunLightMode === 'near_cascade' && this.cockpitSunLight) {
      this.cockpitSunLight.color.copy(this.sunLight.color);
      this.cockpitSunLight.intensity = 0;
      this.cockpitSunLight.castShadow = true;
      this.cockpitSunLight.shadow.needsUpdate = false;
    }

    this.scratchColorA.set(climate.skyHorizonHex);
    this.scratchColorB.set(climate.skyZenithHex);
    this.hemiLight.color.copy(this.scratchColorA).lerp(this.scratchColorB, 0.38);
    this.hemiLight.groundColor.set(climate.groundBounceHex);
    this.hemiLight.intensity =
      cid === 'tropical_jungle'
        ? 1.24
        : cid === 'volcanic_caldera'
          ? 1.04
          : cid === 'polar_aurora'
            ? 1.08
            : cid === 'twilight_ridge'
              ? 1.06
              : 1.16;

    // 3. Match scene FogExp2 using climate.hazeDensity (~55%+ lower aerial fog density!)
    this.fog.color.set(climate.hazeColorHex);
    const baseHaze =
      typeof climate.hazeDensity === 'number' && Number.isFinite(climate.hazeDensity) && climate.hazeDensity > 0
        ? climate.hazeDensity
        : 0.00018 + climate.baseHumidity * 0.0001 + climate.dustIntensity * 0.00014;
    this.fog.density = baseHaze * 0.42;

    // 4. Modulate high-altitude zenith stars (brightest in Borealis twilight, warm dusk in Vulcan)
    if (this.starPoints) {
      const mat = this.starPoints.material as THREE.PointsMaterial;
      const auroraBoost = ((climate as { auroraIntensity?: number }).auroraIntensity ?? 0) * 0.42;
      mat.opacity = clamp(0.28 + auroraBoost - climate.dustIntensity * 0.16 - climate.rainIntensity * 0.12, 0.08, 0.68);
    }

    // 5. Rebuild climate-matched PMREM cubemap on encounter swap for realistic sunlit chrome reflections
    if (rebuildEnv) {
      this.rebuildClimateEnvironmentMap(climate, prepared);
    }
  }

  private buildRidgeLiftWisps(terrain: TerrainField, candidates = finishSampling(ridgeSites(terrain))): void {
    const cfg = terrain.config;
    if (cfg.maxRelief <= 0.001) return;

    if (candidates.length === 0) return;

    const maxWisps = Math.min(candidates.length, 180);
    const instGeo = this.ridgeWispBaseGeo.clone();
    const aOrigin = new Float32Array(maxWisps * 4);
    const aSeed = new Float32Array(maxWisps * 4);

    let rng = (cfg.seed * 7919 + 1979) >>> 0;
    const nextRand = (): number => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    for (let i = 0; i < maxWisps; i++) {
      const c =
        maxWisps < candidates.length
          ? candidates[Math.floor((i * candidates.length) / maxWisps)]
          : candidates[i];
      const i4 = i * 4;
      aOrigin[i4] = c.x + (nextRand() - 0.5) * 44;
      aOrigin[i4 + 1] = c.y + 4;
      aOrigin[i4 + 2] = c.z + (nextRand() - 0.5) * 44;
      aOrigin[i4 + 3] = c.strength;

      aSeed[i4] = nextRand(); // rise phase [0..1]
      aSeed[i4 + 1] = 48 + nextRand() * 68; // rise height (m)
      aSeed[i4 + 2] = 0.75 + nextRand() * 0.95; // streak scale
      aSeed[i4 + 3] = nextRand() * Math.PI * 2; // sway phase
    }

    instGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 4));
    instGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));

    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
      uRidgeLift: { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms,
      vertexShader: `
        attribute vec4 aOrigin;
        attribute vec4 aSeed;
        uniform float uTime;
        uniform vec3 uPlayerPos;
        uniform float uRidgeLift;

        varying vec3 vWorldPos;
        varying vec3 vLocalNorm;
        varying float vEnv;
        varying float vGoldMix;
        varying float vDistFade;

        void main() {
          float speed = 0.14 + aOrigin.w * 0.11 + clamp(uRidgeLift * 0.012, 0.0, 0.16);
          float h = fract(aSeed.x + uTime * speed);
          float env = smoothstep(0.0, 0.22, h) * (1.0 - smoothstep(0.72, 1.0, h));

          float riseY = h * aSeed.y;
          float sway = sin(uTime * 1.4 + aSeed.w + h * 4.5) * (6.0 + h * 10.0);
          float driftZ = h * 18.0;

          vec3 center = vec3(
            aOrigin.x + sway,
            aOrigin.y + riseY,
            aOrigin.z + driftZ
          );

          // Soft feathery atmospheric wind-wisp ribbon proportions
          float sx = 0.75 * aSeed.z * (0.45 + 0.55 * env);
          float sy = (7.0 + aOrigin.w * 6.5) * aSeed.z * (0.55 + 0.45 * env);
          vec3 localP = vec3(position.x * sx, position.y * sy, position.z * sx);
          vec3 worldPos = center + localP;

          float distToPlayer = length(center - uPlayerPos);
          vDistFade = (1.0 - smoothstep(280.0, 1450.0, distToPlayer)) * smoothstep(24.0, 72.0, distToPlayer);
          vWorldPos = worldPos;
          vLocalNorm = normalize(normal);
          vEnv = env * aOrigin.w;
          vGoldMix = clamp(h * 0.72 + clamp(uRidgeLift * 0.06, 0.0, 0.35), 0.0, 1.0);

          gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vWorldPos;
        varying vec3 vLocalNorm;
        varying float vEnv;
        varying float vGoldMix;
        varying float vDistFade;

        void main() {
          if (vEnv * vDistFade < 0.01) discard;
          vec3 V = normalize(cameraPosition - vWorldPos);
          float softCore = pow(clamp(abs(dot(normalize(vLocalNorm), V)), 0.0, 1.0), 2.1);
          // Delicate natural sunlit mountain mist-air wisps (soft feathering, zero hard polygons!)
          vec3 cAir = vec3(0.84, 0.93, 0.98);
          vec3 cGold = vec3(0.98, 0.90, 0.72);
          vec3 col = mix(cAir, cGold, vGoldMix);
          float alpha = clamp(vEnv * vDistFade * softCore * 0.16, 0.0, 0.18);
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.encounterDisposables.push(instGeo, mat);
    const mesh = new THREE.InstancedMesh(instGeo, mat, maxWisps);
    mesh.frustumCulled = false;
    this.scratchMat4.identity();
    for (let i = 0; i < maxWisps; i++) {
      mesh.setMatrixAt(i, this.scratchMat4);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(mesh);
    this.encounterDisposables.push(mesh);
    this.ridgeWispsMesh = mesh;
    this.ridgeWispUniforms = uniforms;
  }

  private createPlanetSurfaceMaterial(
    appearance: PlanetAppearanceId,
    primaryHex: number,
    atmoHex: number,
    planetCenter: THREE.Vector3,
    hasRings: boolean,
    ringInner: number,
    ringOuter: number,
    ringNormal: THREE.Vector3,
    isHorizon: boolean
  ): { mat: THREE.ShaderMaterial; uniforms: Record<string, THREE.IUniform> } {
    const spec = PLANET_APPEARANCE_SPECS[appearance] ?? PLANET_APPEARANCE_SPECS.aurelia_amber;
    const climate = this.activeClimate;
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uPrimaryCol: { value: new THREE.Color(primaryHex) },
      uSecondaryCol: { value: new THREE.Color(spec.secondaryHex) },
      uAccentCol: { value: new THREE.Color(spec.accentHex) },
      uAtmoCol: { value: new THREE.Color(atmoHex) },
      uBandFreq: { value: spec.bandFreq },
      uSwirlAmp: { value: spec.swirlAmp },
      uMode: { value: spec.mode },
      uSunDir: { value: this.sunDir.clone() },
      uSunColor: { value: new THREE.Color(climate.sunColorHex) },
      uSkyZenith: { value: new THREE.Color(climate.skyZenithHex) },
      uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
      uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
      uGroundBounce: { value: new THREE.Color(climate.groundBounceHex) },
      uDustFactor: { value: climate.dustIntensity },
      uHumidity: { value: climate.baseHumidity },
      uPlanetCenter: { value: planetCenter.clone() },
      uHasRings: { value: hasRings ? 1.0 : 0.0 },
      uRingInner: { value: ringInner },
      uRingOuter: { value: ringOuter },
      uRingNormal: { value: ringNormal.clone() },
      uIsHorizon: { value: isHorizon ? 1.0 : 0.0 },
    };

    const mat = new THREE.ShaderMaterial({
      fog: false,
      uniforms,
      vertexShader: `
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vLocalPos = normalize(position);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uPrimaryCol;
        uniform vec3 uSecondaryCol;
        uniform vec3 uAccentCol;
        uniform vec3 uAtmoCol;
        uniform float uBandFreq;
        uniform float uSwirlAmp;
        uniform float uMode;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        uniform vec3 uPlanetCenter;
        uniform float uHasRings;
        uniform float uRingInner;
        uniform float uRingOuter;
        uniform vec3 uRingNormal;
        uniform float uIsHorizon;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        ${SKY_SCATTER_GLSL}

        // Smooth 3D trigonometric fBM for seamless zonal turbulence with zero pole pinching
        float trigTurbulence(vec3 p, float t) {
          float v = 0.0;
          v += 0.50 * sin(p.x * 4.2 + p.z * 3.1 + t * 0.14) * cos(p.y * 5.3 - p.x * 2.4);
          v += 0.28 * sin(p.z * 8.7 - p.y * 6.4 - t * 0.22) * cos(p.x * 7.9 + p.z * 4.3);
          v += 0.15 * sin(p.x * 16.5 + p.y * 12.1 + t * 0.31) * cos(p.z * 14.2 - p.y * 9.8);
          v += 0.07 * sin(p.y * 27.0 - p.x * 21.0 + p.z * 19.0);
          return v;
        }

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);

          // Multi-band zonal atmospheric swirl
          float turb = trigTurbulence(vLocalPos * 1.45, uTime);
          float turbFine = trigTurbulence(vLocalPos * 3.2 + vec3(turb * 0.5), -uTime * 0.7);
          float lat = vLocalPos.y + turb * 0.16 * uSwirlAmp + turbFine * 0.055 * uSwirlAmp;

          float band1 = 0.5 + 0.5 * sin(lat * uBandFreq + turb * 1.8 * uSwirlAmp);
          float band2 = 0.5 + 0.5 * cos(lat * (uBandFreq * 2.15) - turbFine * 2.6 * uSwirlAmp);
          float ovY = (vLocalPos.y + 0.22) * 5.8;
          float ovX = (vLocalPos.x - 0.35) * 4.2;
          float stormOval = exp(-(ovY * ovY + ovX * ovX));

          // Natural planetary cloud-deck palette (warm cream/ochre/ice/cobalt bands illuminated by real sun!)
          vec3 baseWarm = mix(uPrimaryCol, vec3(0.76, 0.72, 0.68), 0.32);
          vec3 secWarm = mix(uSecondaryCol, vec3(0.56, 0.58, 0.64), 0.28);
          vec3 albedo = mix(baseWarm, secWarm, smoothstep(0.18, 0.85, band1));
          albedo = mix(albedo, uAccentCol, pow(max(band2, 0.0), 2.2) * 0.44 + stormOval * 0.38);

          // Volcanic obsidian fissure veins (mode 3) or golden accretion filaments (mode 5)
          if (uMode > 2.5 && uMode < 3.5) {
            float vein = smoothstep(0.84, 0.98, abs(sin((vLocalPos.x * 5.0 + turb * 2.4) * 2.0) * cos((vLocalPos.z * 5.0 - turbFine * 2.2) * 2.0)));
            albedo = mix(albedo * 0.65, uAccentCol, vein * 0.62);
          } else if (uMode > 3.5 && uMode < 4.5) {
            float facet = 0.5 + 0.5 * sin(vLocalPos.x * 14.0) * cos(vLocalPos.y * 14.0) * sin(vLocalPos.z * 14.0);
            albedo = mix(albedo, uAccentCol, smoothstep(0.72, 0.96, facet) * 0.28);
          } else if (uMode > 4.5) {
            float vortex = pow(max(0.5 + 0.5 * sin(atan(vLocalPos.z, vLocalPos.x) * 4.0 + vLocalPos.y * 12.0 - uTime * 0.6 + turb * 3.0), 0.0), 3.0);
            albedo = mix(albedo * 0.52, uAccentCol, vortex * 0.70);
          }

          // Follow the shear bands, fading the finer threads wherever the
          // projected spacing drops below a pixel at the limb.
          float shear = lat * uBandFreq * 6.5 + turbFine * 3.1 + turb * 2.4;
          float fine = 1.0 - smoothstep(0.9, 3.1, fwidth(shear));
          float filament = fine * (0.12 * sin(shear) + 0.06 * cos(shear * 1.7 + turbFine * 1.8));
          albedo = min(albedo * (1.0 + filament) + uAccentCol * max(filament, 0.0) * 0.22, vec3(0.94));

          // Crisp solar illumination & terminator crescent driven by live climate sunDir
          float ndl = dot(N, uSunDir);
          float dayMask = smoothstep(-0.18, 0.48, ndl);
          float termArg = (ndl + 0.015) * 6.8;
          float terminatorGlow = exp(-(termArg * termArg));

          // Analytical ring shadow cast onto the planet cloud deck
          float ringShadow = 1.0;
          if (uHasRings > 0.5) {
            float denom = dot(uSunDir, uRingNormal);
            if (abs(denom) > 0.001) {
              vec3 rel = vWorldPos - uPlanetCenter;
              float tHit = -dot(rel, uRingNormal) / denom;
              if (tHit > 0.0) {
                float rHit = length(rel + uSunDir * tHit);
                if (rHit > uRingInner && rHit < uRingOuter) {
                  float rt = (rHit - uRingInner) / max(0.001, uRingOuter - uRingInner);
                  float cassini = smoothstep(0.55, 0.58, rt) * (1.0 - smoothstep(0.62, 0.65, rt));
                  float edgeSoft = smoothstep(0.0, 0.06, rt) * (1.0 - smoothstep(0.94, 1.0, rt));
                  ringShadow = mix(1.0, 0.32 + cassini * 0.55, edgeSoft);
                }
              }
            }
          }

          float ndotv = max(dot(N, V), 0.0);
          float fresnelBroad = pow(1.0 - ndotv, 2.5);
          float fresnelEdge = pow(1.0 - ndotv, 5.0);

          vec3 nightCol = albedo * vec3(0.03, 0.04, 0.07);
          vec3 dayCol = albedo * uSunColor * (0.16 + dayMask * 1.12 * ringShadow);
          vec3 col = mix(nightCol, dayCol, smoothstep(-0.20, 0.34, ndl));
          col += mix(uAccentCol, uAtmoCol, 0.45) * terminatorGlow * (0.20 + fresnelBroad * 0.22) * ringShadow;

          // Rayleigh / Fresnel planetary atmospheric limb scatter on sunlit crescent
          float limbSunCrescent = smoothstep(-0.24, 0.48, ndl);
          col += mix(uAtmoCol, uSunColor, 0.32) * (
            fresnelBroad * (0.08 + 0.48 * limbSunCrescent) +
            fresnelEdge * 0.36 * smoothstep(-0.15, 0.55, ndl)
          );

          // Sample the same foreground atmosphere as the sky dome.
          vec3 rayDir = -V;
          vec3 skyBehind = evalRayleighMieSky(
            rayDir,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );

          float rayElev = rayDir.y;
          float lowAltHaze = (1.0 - smoothstep(0.02, 0.32, rayElev));
          float deepHorizonMelt = (1.0 - smoothstep(-0.01, 0.12, rayElev));
          float orbScatter = clamp(0.18 + (1.0 - exp(-distToCam * 0.00024)) * 0.34, 0.18, 0.54);
          float skyScatter = uIsHorizon > 0.5
            ? clamp(0.28 + lowAltHaze * 0.48 + deepHorizonMelt * 0.24, 0.26, 0.92)
            : clamp(orbScatter + lowAltHaze * 0.34 + deepHorizonMelt * 0.22, 0.20, 0.88);
          float transmittance = 1.0 - skyScatter * mix(0.50, 0.62, uIsHorizon);

          // Keep reflected light on the night side so the weather bands
          // remain visible through the progressively thicker horizon haze.
          float airlight = mix(0.18, 0.66, skyScatter);
          vec3 glow = albedo * mix(uAtmoCol, uSkyHorizon, 0.55) * 0.27;
          vec3 radiance = (col * 1.17 + glow) * transmittance;
          vec3 airlit = skyBehind * airlight + radiance * (1.0 - min(skyBehind * 0.28, vec3(0.55)));

          float horizonMelt = uIsHorizon > 0.5
            ? clamp(lowAltHaze * 0.52 + deepHorizonMelt * 0.38, 0.0, 0.92)
            : clamp(lowAltHaze * 0.30 + deepHorizonMelt * 0.30, 0.0, 0.78);
          col = mix(airlit, skyBehind, horizonMelt);

          // Keep sunlit highlights crisp without ever clamping below foreground sky luminance
          vec3 radCeil = max(skyBehind * 1.24, vec3(0.92));
          col = min(col, radCeil);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.encounterDisposables.push(mat);
    return { mat, uniforms };
  }

  private createAtmosphereHaloMaterial(
    atmoHex: number,
    isHorizon: boolean
  ): { mat: THREE.ShaderMaterial; uniforms: Record<string, THREE.IUniform> } {
    const uniforms: Record<string, THREE.IUniform> = {
      uAtmoCol: { value: new THREE.Color(atmoHex) },
      uSunDir: { value: this.sunDir.clone() },
      uIntensity: { value: isHorizon ? 0.42 : 0.64 },
      uIsHorizon: { value: isHorizon ? 1.0 : 0.0 },
    };
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms,
      vertexShader: `
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uAtmoCol;
        uniform vec3 uSunDir;
        uniform float uIntensity;
        uniform float uIsHorizon;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          // BackSide sphere: -dot(N, V) is 0 at outer halo edge and peaks smoothly near the planet limb
          float radial = pow(clamp(-dot(N, V), 0.0, 1.0), 2.8);
          float sunWrap = 0.14 + 0.86 * smoothstep(-0.25, 0.55, dot(N, uSunDir));
          float alpha = clamp(radial * sunWrap * uIntensity, 0.0, 0.54);
          if (uIsHorizon > 0.5) {
            float rayElev = normalize(vWorldPos - cameraPosition).y;
            alpha *= 1.0 - (1.0 - smoothstep(0.02, 0.26, rayElev)) * 0.72;
          }
          gl_FragColor = vec4(uAtmoCol * 0.78, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.encounterDisposables.push(mat);
    return { mat, uniforms };
  }

  private createPlanetaryRingMaterial(
    ringHex: number,
    innerR: number,
    outerR: number,
    planetCenter: THREE.Vector3,
    planetRadius: number,
    isHorizon: boolean
  ): { mat: THREE.ShaderMaterial; uniforms: Record<string, THREE.IUniform> } {
    const climate = this.activeClimate;
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uRingCol: { value: new THREE.Color(ringHex) },
      uInnerR: { value: innerR },
      uOuterR: { value: outerR },
      uPlanetCenter: { value: planetCenter.clone() },
      uPlanetRadius: { value: planetRadius },
      uSunDir: { value: this.sunDir.clone() },
      uSunColor: { value: new THREE.Color(climate.sunColorHex) },
      uBaseOpacity: { value: isHorizon ? 0.56 : 0.64 },
      uIsHorizon: { value: isHorizon ? 1.0 : 0.0 },
      uHorizonHazeCol: {
        value: new THREE.Color(climate.hazeColorHex),
      },
    };

    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms,
      vertexShader: `
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        void main() {
          vLocalPos = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uRingCol;
        uniform float uInnerR;
        uniform float uOuterR;
        uniform vec3 uPlanetCenter;
        uniform float uPlanetRadius;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uBaseOpacity;
        uniform float uIsHorizon;
        uniform vec3 uHorizonHazeCol;

        varying vec3 vLocalPos;
        varying vec3 vWorldPos;

        void main() {
          float r = length(vLocalPos.xy);
          float t = clamp((r - uInnerR) / max(0.001, uOuterR - uInnerR), 0.0, 1.0);

          float edgeFade = smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.93, 1.0, t));

          // Preserve the large divisions as the narrow ice rings become
          // sub-pixel at grazing angles.
          float pixel = max(fwidth(t), 0.00001);
          float medium = 1.0 - smoothstep(0.019, 0.05, pixel);
          float fine = 1.0 - smoothstep(0.0065, 0.019, pixel);
          float ringlets = 0.52 + 0.10 * cos(t * 29.0)
            + 0.25 * sin(t * 74.0) * medium
            + 0.19 * sin(t * 185.0 + 1.2) * fine;

          // Iconic Cassini Division (0.56..0.64) + delicate Encke Gap (0.84..0.865)
          float cassini = 1.0 - smoothstep(0.55, 0.575, t) * (1.0 - smoothstep(0.625, 0.65, t)) * 0.92;
          float encke = 1.0 - smoothstep(0.835, 0.845, t) * (1.0 - smoothstep(0.862, 0.872, t)) * 0.78;
          float density = clamp(ringlets * cassini * encke, 0.04, 1.0);

          // Sunlit icy ring dust catching golden sunlight + subtle iridescent ice sheen
          float azim = atan(vLocalPos.y, vLocalPos.x);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float shimmer = 0.5 + 0.5 * sin(t * 18.0 + azim * 2.0 + uTime * 0.35 + V.y * 3.0);
          vec3 iceWarm = mix(vec3(0.86, 0.84, 0.78), uSunColor, 0.55);
          vec3 col = mix(uRingCol, iceWarm, 0.45 + 0.20 * shimmer);

          // Crisp shadow cast by the planet sphere onto its rings
          vec3 rel = vWorldPos - uPlanetCenter;
          float proj = dot(rel, uSunDir);
          float planetShadow = 1.0;
          if (proj < 0.0) {
            float dPerp = length(rel - uSunDir * proj);
            planetShadow = mix(0.18, 1.0, smoothstep(uPlanetRadius * 0.96, uPlanetRadius * 1.04, dPerp));
          }

          // Daytime atmospheric physics: shadowed icy ring arcs dissolve transparently into the bright sky
          // rather than painting dark charcoal streaks across daylight!
          float litRing = mix(0.55, 1.0, planetShadow);
          col = min(col * (0.62 + 0.38 * density) * litRing, vec3(0.86));
          float alpha = edgeFade * density * uBaseOpacity * smoothstep(0.14, 0.88, planetShadow);
          float rayElev = normalize(vWorldPos - cameraPosition).y;
          float ringHaze = (1.0 - smoothstep(0.01, 0.28, rayElev));
          float hazeWeight = uIsHorizon > 0.5 ? 0.64 : 0.36;
          float alphaFade = uIsHorizon > 0.5 ? 0.56 : 0.32;
          col = mix(col, min(uHorizonHazeCol, vec3(0.84)), ringHaze * hazeWeight);
          alpha *= 1.0 - ringHaze * alphaFade;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.encounterDisposables.push(mat);
    return { mat, uniforms };
  }

  private createPeriapsisShellMaterial(accentHex: number): {
    mat: THREE.ShaderMaterial;
    uniforms: Record<string, THREE.IUniform>;
  } {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uBeat: { value: 0 },
      uSlingshotIntensity: { value: 0 },
      uGravityPull: { value: 0 },
      uVisibility: { value: 0 },
      uAccentCol: { value: new THREE.Color(accentHex) },
    };

    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms,
      vertexShader: `
        varying vec3 vLocalDir;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vLocalDir = normalize(position);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uBeat;
        uniform float uSlingshotIntensity;
        uniform float uGravityPull;
        uniform float uVisibility;
        uniform vec3 uAccentCol;

        varying vec3 vLocalDir;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float ndotv = abs(dot(N, V));

          // View-dependent Fresnel rim mask: whisper-transparent (~15% of edge alpha) across moon face
          // so alien clouds, crescent terminator & Cassini rings shine through clearly, while the
          // outer limb glows crisply in Cyan -> shimmering Gold as you dive into the gravity well!
          // Feather the exact silhouette edge so orbiting planetoids never stamp a hard ring over ridges
          float rimEdgeFade = smoothstep(0.0, 0.22, ndotv);
          float fresnelRim = pow(clamp(1.0 - ndotv, 0.0, 1.0), 2.15) * rimEdgeFade;
          float outerLimbHalo = pow(clamp(1.0 - ndotv, 0.0, 1.0), 3.6) * rimEdgeFade;
          float faceMask = mix(0.10, 0.85, fresnelRim);

          // Geodesic latitude rings + delicate rotating longitude meridians
          float lat = asin(clamp(vLocalDir.y, -1.0, 1.0)) / 1.5707963; // -1..1
          float lon = atan(vLocalDir.z, vLocalDir.x) / 6.2831853 + 0.5;

          float latLine = 1.0 - smoothstep(0.012, 0.050, abs(fract(lat * 5.0 + 0.5) - 0.5));
          float eqY = vLocalDir.y * 16.5;
          float eqRing = exp(-(eqY * eqY));
          float lonLine = 1.0 - smoothstep(0.010, 0.044, abs(fract(lon * 12.0 + uTime * 0.04) - 0.5));
          float polarFade = (1.0 - smoothstep(0.72, 0.98, abs(vLocalDir.y)));

          float rawGrid = max(latLine * 0.85, lonLine * 0.44) * polarFade + eqRing * 0.88;
          float weightedGrid = rawGrid * faceMask;
          float shimmer = 0.84 + 0.16 * sin(uTime * 3.4 + lat * 6.5 - lon * 6.2831853 * 2.0);
          float pulse = shimmer + pow(max(1.0 - uBeat, 0.0), 3.0) * 0.14;

          vec3 cCyan = vec3(0.0, 0.95, 1.0);
          vec3 cGold = vec3(1.0, 0.82, 0.40);
          float activeMix = clamp(max(uSlingshotIntensity, uGravityPull * 0.88), 0.0, 1.0);
          vec3 cyanCol = mix(cCyan, uAccentCol, 0.22);
          vec3 goldShimmerCol = mix(
            cGold,
            vec3(1.0, 0.92, 0.62),
            clamp(outerLimbHalo * 0.50 + (shimmer - 0.84) * 1.4, 0.0, 0.42)
          );
          vec3 baseCol = mix(cyanCol, goldShimmerCol, activeMix);

          // Soft Fresnel-weighted geodesic lines + feathered outer slingshot limb halo (disciplined < 0.74 bloom)
          float limbHalo = fresnelRim * 0.26 + outerLimbHalo * 0.38;
          float shellMask = clamp(weightedGrid * 0.72 + limbHalo, 0.0, 1.0);
          float peakOpacity = mix(0.12, 0.34, activeMix);
          float alpha = clamp(shellMask * peakOpacity * pulse * uVisibility, 0.0, 0.34);
          if (alpha < 0.005) discard;

          gl_FragColor = vec4(min(baseCol * (0.64 + activeMix * 0.34), vec3(0.72)), alpha);
        }
      `,
    });

    this.encounterDisposables.push(mat);
    return { mat, uniforms };
  }

  private buildHorizonPlanet(def?: HorizonPlanetDef): void {
    const cfg = def ?? FALLBACK_HORIZON_PLANET;
    const root = new THREE.Group();

    // Keep distant planet safely inside sky dome (5200m) & camera far plane (6500m),
    // preserving exact angular size in the sky if a definition places it farther out!
    const rawPos = this.scratchVecA.set(cfg.pos.x, cfg.pos.y, cfg.pos.z);
    const rawDist = rawPos.length();
    const maxSafeDist = 4050;
    const distScale = rawDist > maxSafeDist ? maxSafeDist / rawDist : 1.0;
    const safePos = new THREE.Vector3(
      cfg.pos.x * distScale,
      cfg.pos.y * distScale,
      cfg.pos.z * distScale
    );
    const radius = Math.max(40, cfg.radius * distScale);
    root.position.copy(safePos);

    const tiltGroup = new THREE.Group();
    tiltGroup.rotation.z = cfg.tilt;
    tiltGroup.rotation.x = 0.22;
    tiltGroup.updateMatrix();
    const ringNormal = new THREE.Vector3(0, 1, 0).applyQuaternion(tiltGroup.quaternion).normalize();

    const ringInner = radius * 1.32;
    const ringOuter = radius * 2.28;

    const { mat: planetMat, uniforms: planetUniforms } = this.createPlanetSurfaceMaterial(
      cfg.appearance,
      cfg.primaryColor,
      cfg.atmosphereColor,
      safePos,
      cfg.hasRings,
      ringInner,
      ringOuter,
      ringNormal,
      true
    );
    const planetMesh = new THREE.Mesh(this.planetSphereGeo, planetMat);
    planetMesh.scale.setScalar(radius);
    tiltGroup.add(planetMesh);

    const { mat: haloMat } = this.createAtmosphereHaloMaterial(cfg.atmosphereColor, true);
    const haloMesh = new THREE.Mesh(this.planetHaloGeo, haloMat);
    haloMesh.scale.setScalar(radius * 1.15);
    tiltGroup.add(haloMesh);

    let ringUniforms: Record<string, THREE.IUniform> | null = null;
    if (cfg.hasRings) {
      const ringGeo = new THREE.RingGeometry(ringInner, ringOuter, 96, 1);
      const created = this.createPlanetaryRingMaterial(
        cfg.ringColor,
        ringInner,
        ringOuter,
        safePos,
        radius,
        true
      );
      ringUniforms = created.uniforms;
      this.encounterDisposables.push(ringGeo);
      const ringMesh = new THREE.Mesh(ringGeo, created.mat);
      ringMesh.rotation.x = Math.PI * 0.5;
      tiltGroup.add(ringMesh);
    }

    root.add(tiltGroup);
    this.worldGroup.add(root);

    this.horizonPlanetVisual = {
      root,
      planetMesh,
      planetUniforms,
      ringUniforms,
      spinSpeed: 0.018,
    };
  }

  private buildOrbitingPlanetoid(body: OrbitingBodyRuntime): OrbitingPlanetVisual {
    const root = new THREE.Group();
    const initPos = new THREE.Vector3(body.pos.x, body.pos.y, body.pos.z);
    root.position.copy(initPos);

    const tiltGroup = new THREE.Group();
    tiltGroup.rotation.z = 0.28 + (body.orbitPhase % 0.45);
    tiltGroup.rotation.x = 0.18;
    tiltGroup.updateMatrix();
    const ringNormal = new THREE.Vector3(0, 1, 0).applyQuaternion(tiltGroup.quaternion).normalize();

    const ringInner = body.radius * Math.max(1.18, body.ringInnerRatio || 1.32);
    const ringOuter = body.radius * Math.max(ringInner / body.radius + 0.25, body.ringOuterRatio || 2.05);

    const { mat: planetMat, uniforms: planetUniforms } = this.createPlanetSurfaceMaterial(
      body.appearance,
      body.primaryColor,
      body.atmosphereColor,
      initPos,
      body.hasRings,
      ringInner,
      ringOuter,
      ringNormal,
      false
    );
    const planetMesh = new THREE.Mesh(this.planetSphereGeo, planetMat);
    planetMesh.scale.setScalar(body.radius);
    tiltGroup.add(planetMesh);

    const { mat: haloMat } = this.createAtmosphereHaloMaterial(body.atmosphereColor, false);
    const haloMesh = new THREE.Mesh(this.planetHaloGeo, haloMat);
    haloMesh.scale.setScalar(body.radius * 1.15);
    tiltGroup.add(haloMesh);

    let ringUniforms: Record<string, THREE.IUniform> | null = null;
    if (body.hasRings) {
      const ringGeo = new THREE.RingGeometry(ringInner, ringOuter, 80, 1);
      const created = this.createPlanetaryRingMaterial(
        body.ringColor,
        ringInner,
        ringOuter,
        initPos,
        body.radius,
        false
      );
      ringUniforms = created.uniforms;
      this.encounterDisposables.push(ringGeo);
      const ringMesh = new THREE.Mesh(ringGeo, created.mat);
      ringMesh.rotation.x = Math.PI * 0.5;
      tiltGroup.add(ringMesh);
    }

    root.add(tiltGroup);

    // Subtle Translucent Gravitational Periapsis Slingshot Shell at exact body.periapsisShellRadius
    const shellRadius = Math.max(body.radius * 1.35, body.periapsisShellRadius);
    const { mat: shellMat, uniforms: shellUniforms } = this.createPeriapsisShellMaterial(
      body.atmosphereColor
    );
    const shellMesh = new THREE.Mesh(this.periapsisShellGeo, shellMat);
    shellMesh.scale.setScalar(shellRadius);
    shellMesh.visible = false;
    root.add(shellMesh);

    // Readable Equatorial Periapsis Slingshot Target Ring (guides pilot into exact tangent Oberth burn altitude!)
    const periapsisRingGeo = new THREE.TorusGeometry(shellRadius, Math.max(1.1, shellRadius * 0.0085), 8, 72);
    const periapsisRingMat = new THREE.MeshBasicMaterial({
      color: COLOR_CYAN,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const periapsisRingMesh = new THREE.Mesh(periapsisRingGeo, periapsisRingMat);
    periapsisRingMesh.rotation.x = Math.PI * 0.5;
    periapsisRingMesh.frustumCulled = false;
    periapsisRingMesh.visible = false;
    root.add(periapsisRingMesh);
    this.encounterDisposables.push(periapsisRingGeo, periapsisRingMat);

    // High orbital traffic remains visible above the expedition atmosphere.
    const orbitLayer = body.id === LYRA.id ? this.dynamicGroup : this.worldGroup;
    orbitLayer.add(root);

    // Exact Analytical Orbital Path Ring matching GravityField.step() trajectory!
    let orbitLoop: THREE.LineLoop | undefined;
    let orbitMat: THREE.LineBasicMaterial | undefined;
    if (body.orbitRadius > 5) {
      const segs = 96;
      const orbitPts = new Float32Array(segs * 3);
      const cosTilt = Math.cos(body.orbitTilt);
      const sinTilt = Math.sin(body.orbitTilt);
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        orbitPts[i * 3] = body.orbitCenter.x + body.orbitRadius * cosA;
        orbitPts[i * 3 + 1] = body.orbitCenter.y + body.orbitRadius * sinA * sinTilt;
        orbitPts[i * 3 + 2] = body.orbitCenter.z + body.orbitRadius * sinA * cosTilt;
      }
      const orbitGeo = new THREE.BufferGeometry();
      orbitGeo.setAttribute('position', new THREE.BufferAttribute(orbitPts, 3));
      orbitMat = new THREE.LineBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.encounterDisposables.push(orbitGeo, orbitMat);
      orbitLoop = new THREE.LineLoop(orbitGeo, orbitMat);
      orbitLoop.frustumCulled = false;
      orbitLoop.visible = false;
      orbitLayer.add(orbitLoop);
    }

    return {
      bodyId: body.id,
      root,
      planetMesh,
      planetUniforms,
      ringUniforms,
      shellUniforms,
      shellMesh,
      periapsisRingMat,
      periapsisRingMesh,
      orbitLoop,
      orbitMat,
      radius: body.radius,
      periapsisShellRadius: shellRadius,
      spinSpeed: 0.08 + (body.orbitSpeed >= 0 ? 0.04 : -0.04),
    };
  }

  private mountHelmetVisor(tier: CraftTierId): void {
    if (this.helmetVisor) {
      this.camera.remove(this.helmetVisor.root);
      this.helmetVisor.dispose();
      this.helmetVisor = null;
    }
    this.helmetVisor = createHelmetVisor(tier);
    this.helmetVisor.root.visible = this.cockpitVisible || this.visorVisible;
    this.camera.add(this.helmetVisor.root);
  }

  private disposeEncounterResources(reusePrograms = false): void {
    // A second world change or shutdown can precede the next draw.
    releaseRetiredMaterials(this.retiredWorldMaterials);
    const land = this.terrainHandle?.mesh?.material;
    const water = this.waterHandle?.mesh?.material;
    const seen = new Set<{ dispose(): void }>();
    for (const d of this.encounterDisposables) {
      if (seen.has(d)) continue;
      seen.add(d);
      // Three drops a program with its last material. Keep the two surface
      // materials and any other submitted materials through the next draw,
      // while releasing geometry, instance buffers and textures immediately.
      if (reusePrograms && d instanceof THREE.Material &&
          (d === land || d === water || this.renderer?.properties?.has(d))) {
        (this.retiredWorldMaterials ??= []).push(d);
      } else {
        d.dispose();
      }
    }
    this.encounterDisposables = [];
  }

  private collectWorldInstancedDisposables(): void {
    // Geometry disposal alone does not free instanceMatrix or instanceColor.
    // Skip descendants of depths.root because DepthScenery owns and disposes its own forest mesh.
    const depthsRoot = this.depths?.root ?? null;
    this.worldGroup.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      if (depthsRoot) {
        let p: THREE.Object3D | null = obj;
        let inDepths = false;
        while (p) {
          if (p === depthsRoot) {
            inDepths = true;
            break;
          }
          p = p.parent;
        }
        if (inDepths) return;
      }
      if (!this.encounterDisposables.includes(obj)) {
        this.encounterDisposables.push(obj);
      }
    });
  }

  private configureCockpitShadowLayer(cockpit: ActiveCockpit): void {
    let sunBounce: THREE.DirectionalLight | null = null;
    let canopyUniforms: Record<string, THREE.IUniform> | null = null;
    cockpit.root.traverse((obj) => {
      if (obj instanceof THREE.Light || obj.castShadow === true) {
        obj.layers.enable(1);
      }
      if (obj instanceof THREE.DirectionalLight && obj.castShadow) {
        obj.shadow.autoUpdate = false;
        if (sunBounce === null) {
          sunBounce = obj;
        }
      }
      const mat = (obj as { material?: unknown }).material;
      if (
        canopyUniforms === null &&
        mat instanceof THREE.ShaderMaterial &&
        mat.uniforms &&
        mat.uniforms.uRain &&
        mat.uniforms.uMist &&
        mat.uniforms.uTierStyle
      ) {
        canopyUniforms = mat.uniforms;
      }
    });
    this.activeCanopyUniforms = canopyUniforms;
    this.cockpitSunLight = sunBounce;
    this.cockpitSunLightMode = 'cockpit';
    this.nearCascadeHasRendered = false;
    if (sunBounce !== null) {
      const light = sunBounce as THREE.DirectionalLight;
      this.cockpitSunLightOrigParent = light.parent;
      this.cockpitSunLightTargetOrigParent = light.target?.parent ?? null;
      this.cockpitSunLightOrigPos?.copy?.(light.position);
      if (light.target) {
        this.cockpitSunLightOrigTargetPos?.copy?.(light.target.position);
      }
      this.cockpitSunLightOrigIntensity = light.intensity;
      this.cockpitSunLightOrigColor?.copy?.(light.color);
      this.cockpitSunLightOrigLeft = light.shadow.camera.left;
      this.cockpitSunLightOrigRight = light.shadow.camera.right;
      this.cockpitSunLightOrigTop = light.shadow.camera.top;
      this.cockpitSunLightOrigBottom = light.shadow.camera.bottom;
      this.cockpitSunLightOrigNear = light.shadow.camera.near;
      this.cockpitSunLightOrigFar = light.shadow.camera.far;
      this.cockpitSunLightOrigBias = light.shadow.bias;
      this.cockpitSunLightOrigNormalBias = light.shadow.normalBias;
    } else {
      this.cockpitSunLightOrigParent = null;
      this.cockpitSunLightTargetOrigParent = null;
    }
    this.cockpitShadowForceRefresh = true;
  }

  private setCockpitSunLightMode(mode: 'cockpit' | 'near_cascade'): void {
    const light = this.cockpitSunLight;
    if (!light || this.cockpitSunLightMode === mode) return;
    if (!this.cockpitSunLightOrigParent) {
      this.cockpitSunLightMode = mode;
      this.nearCascadeHasRendered = false;
      return;
    }

    if (mode === 'near_cascade') {
      // Real single-sun dual-cascade ±18m near-CSM:
      // Reparent to scene with intensity=0 (zero double-lighting!) so its 1024² shadow map
      // is sampled exclusively via uNearSunShadowMap on terrain, water, and parkour shaders.
      if (this.scene) {
        this.scene.add(light);
        if (light.target) {
          this.scene.add(light.target);
        }
      }
      light.color.copy(this.sunLight.color);
      light.intensity = 0;
      light.castShadow = true;
      light.layers.set(0);
      light.shadow.autoUpdate = false;
      light.shadow.camera.left = -18;
      light.shadow.camera.right = 18;
      light.shadow.camera.top = 18;
      light.shadow.camera.bottom = -18;
      light.shadow.camera.near = 2;
      light.shadow.camera.far = 110;
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.025;
      light.shadow.camera.updateProjectionMatrix();
      light.shadow.needsUpdate = false;
      if (this.sunLight) {
        this.sunLight.intensity = this.sunLightBaseIntensity;
      }
      this.nearCascadeActive = false;
      this.nearCascadeHasRendered = false;
      this.pushNearSunShadowTargets(null, this.lastNearShadowMatrix, false, this.lastNearShadowCenter, 18.0);
    } else {
      // Restore exact Layer-1 ±0.92m cockpit shadow frustum and parent
      this.cockpitSunLightOrigParent.add(light);
      if (light.target && this.cockpitSunLightTargetOrigParent) {
        this.cockpitSunLightTargetOrigParent.add(light.target);
      }
      light.position.copy(this.cockpitSunLightOrigPos);
      if (light.target) {
        light.target.position.copy(this.cockpitSunLightOrigTargetPos);
      }
      light.color.copy(this.cockpitSunLightOrigColor);
      light.intensity = this.cockpitSunLightOrigIntensity;
      light.castShadow = true;
      light.layers.set(1);
      light.shadow.camera.left = this.cockpitSunLightOrigLeft;
      light.shadow.camera.right = this.cockpitSunLightOrigRight;
      light.shadow.camera.top = this.cockpitSunLightOrigTop;
      light.shadow.camera.bottom = this.cockpitSunLightOrigBottom;
      light.shadow.camera.near = this.cockpitSunLightOrigNear;
      light.shadow.camera.far = this.cockpitSunLightOrigFar;
      light.shadow.bias = this.cockpitSunLightOrigBias;
      light.shadow.normalBias = this.cockpitSunLightOrigNormalBias;
      light.shadow.camera.updateProjectionMatrix();
      if (this.sunLight) {
        this.sunLight.intensity = this.sunLightBaseIntensity;
      }
      this.nearCascadeActive = false;
      this.nearCascadeHasRendered = false;
      this.pushNearSunShadowTargets(null, this.lastNearShadowMatrix, false, this.lastNearShadowCenter, 18.0);
    }

    this.cockpitSunLightMode = mode;
    this.cockpitShadowForceRefresh = true;
  }

  private pushNearSunShadowTargets(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center: { x: number; y: number; z: number },
    radiusM = 18.0
  ): void {
    this.terrainHandle?.setNearSunShadow?.(shadowMap, shadowMatrix, enabled, center, radiusM);
    this.waterHandle?.setNearSunShadow?.(shadowMap, shadowMatrix, enabled, center, radiusM);
    this.speederScene?.getParkourMeshes?.()?.setNearSunShadow?.(
      shadowMap,
      shadowMatrix,
      enabled,
      center,
      radiusM
    );
    (this.worldInteractionsVisual as unknown as ShadowAndOccluderTarget | null)?.setNearSunShadow?.(
      shadowMap,
      shadowMatrix,
      enabled,
      center,
      radiusM
    );
    (this.secretSitesVisual as ShadowAndOccluderTarget | null)?.setNearSunShadow?.(
      shadowMap,
      shadowMatrix,
      enabled,
      center,
      radiusM
    );
    const out = this.nearSunShadowStateOut;
    if (out) {
      out.shadowMap = enabled ? shadowMap : null;
      out.shadowMatrix.copy(shadowMatrix);
      out.enabled = enabled;
      out.center.x = center.x;
      out.center.y = center.y;
      out.center.z = center.z;
      out.radiusM = radiusM;
    }
  }

  /**
   * Zero-GC snapshot of the active ±18m exterior near-cascade sun shadow state
   * for external consumers such as `SpeederScene` / newly rebuilt `parkourMeshes`.
   */
  public getNearSunShadowState(): NearSunShadowState {
    return this.nearSunShadowStateOut;
  }

  private disposeCockpit(cockpit: ActiveCockpit, reusePrograms = false): void {
    // Multiple craft selections in a paused hangar retain at most one set.
    releaseRetiredMaterials(this.retiredCockpitMaterials);
    // Restore reparented cockpitSunLight back to its cockpit before traversing for disposal
    if (this.cockpitSunLightMode === 'near_cascade') {
      this.setCockpitSunLightMode('cockpit');
    }
    const cockpitExt = cockpit as ActiveCockpit & {
      disposableTextures?: ReadonlyArray<{ dispose(): void }>;
      pilotRig?: { group?: THREE.Object3D; dispose?(): void };
    };
    if (cockpitExt.pilotRig) {
      cockpitExt.pilotRig.dispose?.();
      cockpitExt.pilotRig.group?.removeFromParent?.();
    }
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const insts = new Set<THREE.InstancedMesh>();
    const lights = new Set<THREE.Light>();
    cockpit.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        insts.add(obj);
      }
      if (obj instanceof THREE.Light) {
        lights.add(obj);
      }
      const geo = (obj as { geometry?: unknown }).geometry;
      if (geo instanceof THREE.BufferGeometry) {
        geos.add(geo);
      }
      const rawMat = (obj as { material?: unknown }).material;
      if (Array.isArray(rawMat)) {
        for (let i = 0; i < rawMat.length; i++) {
          if (rawMat[i] instanceof THREE.Material) mats.add(rawMat[i]);
        }
      } else if (rawMat instanceof THREE.Material) {
        mats.add(rawMat);
      }
    });
    for (const light of lights) {
      // Three.js 0.174.0 DirectionalLight.dispose() already disposes this.shadow once.
      light.dispose();
    }
    this.activeCanopyUniforms = null;
    this.cockpitSunLight = null;
    this.cockpitSunLightOrigParent = null;
    this.cockpitSunLightTargetOrigParent = null;
    this.cockpitSunLightMode = 'cockpit';
    for (const inst of insts) inst.dispose();
    for (const geo of geos) geo.dispose();
    for (const mat of mats) {
      if (reusePrograms && this.renderer?.properties?.has(mat)) {
        (this.retiredCockpitMaterials ??= []).push(mat);
      } else {
        mat.dispose();
      }
    }
    // Dispose strictly per-cockpit CRT texture plus any uncached procedural textures
    // owned by the cockpit build (shared PBR maps and mirrorRT.texture live elsewhere).
    const textures = new Set<{ dispose(): void }>();
    if (cockpit.crt?.texture) textures.add(cockpit.crt.texture);
    if (Array.isArray(cockpitExt.disposableTextures)) {
      for (let i = 0; i < cockpitExt.disposableTextures.length; i++) {
        const tex = cockpitExt.disposableTextures[i];
        if (tex && typeof tex.dispose === 'function') textures.add(tex);
      }
    }
    for (const tex of textures) tex.dispose();
  }

  private attachMirrorPlasmaVeil(root: THREE.Group): void {
    this.mirrorPlasmaUniforms = null;
    root.traverse((obj) => {
      if (this.mirrorPlasmaUniforms || !(obj as THREE.Mesh).isMesh) return;
      const mat = (obj as THREE.Mesh).material;
      if (!(mat instanceof THREE.ShaderMaterial) || !mat.uniforms?.uMirrorTex) return;
      if (!mat.uniforms.uReentryVeil) {
        mat.uniforms.uReentryVeil = { value: 0 };
      }
      if (!mat.uniforms.uReentryTime) {
        mat.uniforms.uReentryTime = { value: 0 };
      }
      const frag = mat.fragmentShader;
      const outputLine = 'gl_FragColor = vec4(clamp(col, 0.0, 0.70), 1.0);';
      if (
        typeof frag === 'string' &&
        !frag.includes('uReentryVeil') &&
        frag.includes(outputLine) &&
        frag.includes('void main()')
      ) {
        mat.fragmentShader = frag
          .replace(
            'void main()',
            'uniform float uReentryVeil;\nuniform float uReentryTime;\n\nvoid main()'
          )
          .replace(
            outputLine,
            `if (uReentryVeil > 0.001) {
      float wave = 0.5 + 0.5 * sin(vMirrorUv.x * 11.0 + uReentryTime * 9.0 + sin(vMirrorUv.y * 7.0 - uReentryTime * 5.0) * 1.4);
      vec3 veilCol = mix(vec3(0.62, 0.24, 0.09), vec3(0.69, 0.43, 0.18), wave * 0.65);
      float veilMix = uReentryVeil * 0.28 * (1.0 - edgeMask) * (0.75 + 0.25 * wave);
      col = mix(col, veilCol, clamp(veilMix, 0.0, 0.28));
    }
    ${outputLine}`
          );
        mat.needsUpdate = true;
      }
      this.mirrorPlasmaUniforms = {
        uHasTex: mat.uniforms.uHasTex,
        uReentryVeil: mat.uniforms.uReentryVeil as { value: number },
        uReentryTime: mat.uniforms.uReentryTime as { value: number },
      };
    });
  }

  public setCockpitTier(tier: CraftTierId): void {
    if (this.activeCockpit.tier === tier) return;
    const prevCockpit = this.activeCockpit;
    const nextCockpit = buildCockpitForTier(tier, this.ensureCraftWeatheringUniforms());
    this.playerAnchor.remove(prevCockpit.root);
    this.disposeCockpit(prevCockpit, true);
    this.activeCockpit = nextCockpit;
    this.pushWeatheringToParkedMount();
    this.configureCockpitShadowLayer(this.activeCockpit);
    this.activeCockpit.root.visible = this.cockpitVisible;
    this.activeCockpit.setMirrorTexture?.(this.mirrorRT.texture);
    this.attachMirrorPlasmaVeil(this.activeCockpit.root);
    this.activeCockpit.setRadioRxActive?.(this.radioRxActive);
    this.playerAnchor.add(this.activeCockpit.root);
    if (!this.cockpitVisible) {
      this.setCockpitSunLightMode('near_cascade');
    }
    this.aeroVisuals.setTier(tier);
    this.mountHelmetVisor(tier);
  }

  /**
   * World-space scene mount root for external speeders, docks, ramps, props, and 3D pilot rig.
   * Persists across `syncEncounterWorld()` clears so external scene controllers own lifecycle.
   */
  public getExternalMountRoot(): THREE.Group {
    return this.externalMountRoot;
  }

  /**
   * Override camera pose in world space for 3rd-person speeder riding, 1P on-foot parkour,
   * and boarding transitions while keeping sky, terrain, water, clouds, lighting, and post-processing live.
   * `nearPlane` is clamped >= 0.12 when provided in exterior/1P views and restored to 0.08 when cleared.
   */
  public setExternalCameraOverride(
    active: boolean,
    pos?: Vec3,
    lookAt?: Vec3,
    fovDeg?: number,
    rollRad?: number,
    quaternion?: THREE.Quaternion,
    nearPlane?: number
  ): void {
    const nextActive = Boolean(active);
    if (!nextActive) {
      this.extCamActive = false;
      this.extCamHasFov = false;
      this.extCamRollRad = 0;
      this.extCamHasQuat = false;
      this.extCamNearPlane = null;
      this.hasPrevExtLookAt = false;
      this.extFocusVel.set(0, 0, 0);
      this.extFocusExplicit = false;
      this.extFocusExplicitAgl = null;
      this.extFocusExplicitOverWater = null;
      if (this.cameraNearOverridden || Math.abs(this.camera.near - 0.08) > 1e-4) {
        this.camera.near = 0.08;
        this.camera.updateProjectionMatrix();
        this.cameraNearOverridden = false;
      }
      return;
    }
    if (!this.extCamActive) {
      this.hasPrevExtLookAt = false;
      this.extFocusVel.set(0, 0, 0);
    }
    this.extCamActive = true;
    if (
      pos &&
      Number.isFinite(pos.x) &&
      Number.isFinite(pos.y) &&
      Number.isFinite(pos.z)
    ) {
      this.extCamPos.set(pos.x, pos.y, pos.z);
    }
    if (
      lookAt &&
      Number.isFinite(lookAt.x) &&
      Number.isFinite(lookAt.y) &&
      Number.isFinite(lookAt.z)
    ) {
      this.extCamLookAt.set(lookAt.x, lookAt.y, lookAt.z);
    }
    if (typeof fovDeg === 'number' && Number.isFinite(fovDeg)) {
      this.extCamFovDeg = clamp(fovDeg, 35, 115);
      this.extCamHasFov = true;
    } else {
      this.extCamHasFov = false;
    }
    this.extCamRollRad = typeof rollRad === 'number' && Number.isFinite(rollRad) ? rollRad : 0;
    if (
      quaternion &&
      Number.isFinite(quaternion.x) &&
      Number.isFinite(quaternion.y) &&
      Number.isFinite(quaternion.z) &&
      Number.isFinite(quaternion.w)
    ) {
      this.extCamQuat.copy(quaternion);
      if (this.extCamQuat.lengthSq() > 1e-8) {
        this.extCamQuat.normalize();
        this.extCamHasQuat = true;
      } else {
        this.extCamHasQuat = false;
      }
    } else {
      this.extCamHasQuat = false;
    }
    if (typeof nearPlane === 'number' && Number.isFinite(nearPlane)) {
      this.extCamNearPlane = Math.max(0.12, nearPlane);
      this.cameraNearOverridden = true;
      if (Math.abs(this.camera.near - this.extCamNearPlane) > 1e-4) {
        this.camera.near = this.extCamNearPlane;
        this.camera.updateProjectionMatrix();
      }
    } else {
      this.extCamNearPlane = null;
      if (this.cameraNearOverridden) {
        this.camera.near = 0.08;
        this.camera.updateProjectionMatrix();
        this.cameraNearOverridden = false;
      }
    }
  }

  /**
   * Optional explicit focus position/velocity/AGL/water state for external camera mode
   * (used by speeder wakes and custom exterior cameras when not reading sim speeder state directly).
   */
  public setExternalFocusState(
    pos?: Vec3,
    vel?: Vec3,
    agl?: number,
    overWater?: boolean
  ): void {
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
      this.extFocusExplicitPos.set(pos.x, pos.y, pos.z);
      this.extFocusExplicit = true;
    } else {
      this.extFocusExplicit = false;
    }
    if (vel && Number.isFinite(vel.x) && Number.isFinite(vel.y) && Number.isFinite(vel.z)) {
      this.extFocusExplicitVel.set(vel.x, vel.y, vel.z);
    } else {
      this.extFocusExplicitVel.set(0, 0, 0);
    }
    this.extFocusExplicitAgl = typeof agl === 'number' && Number.isFinite(agl) ? agl : null;
    this.extFocusExplicitOverWater = typeof overWater === 'boolean' ? overWater : null;
  }

  private syncVisorAndStreaksVisibility(): void {
    if (this.helmetVisor) {
      this.helmetVisor.root.visible = this.cockpitVisible || this.visorVisible;
    }
    if (this.aeroVisuals?.kineticStreaksGroup) {
      this.aeroVisuals.kineticStreaksGroup.visible =
        this.cockpitVisible || this.kineticStreaksVisible;
    }
  }

  /**
   * Hide/restore interior cockpit and canopy probe streamlines during exterior views.
   * Visor optics and kinetic speed streaks remain independently controllable via
   * `setVisorVisible()` and `setKineticStreaksVisible()`.
   */
  public setCockpitVisible(visible: boolean): void {
    if (!visible) this.launchTime = -Infinity;
    if (this.boardingCockpitBlend > 0) {
      this.activeCockpit.root.position.set(0, 0, 0);
      this.activeCockpit.root.quaternion.identity();
      this.boardingCockpitBlend = 0;
    }
    const next = Boolean(visible);
    this.cockpitVisible = next;
    this.activeCockpit.root.visible = next;
    const probeMat = this.probeLines.material as THREE.LineBasicMaterial | undefined;
    this.probeLines.visible = next && ((probeMat?.opacity ?? 0) > 0.01);
    this.syncVisorAndStreaksVisibility();
    this.setCockpitSunLightMode(next ? 'cockpit' : 'near_cascade');
  }

  /** Match the instrument frame to the approaching eye while crossing the hatch. */
  public setBoardingCockpit(blend: number): void {
    if (blend <= 0) {
      if (this.boardingCockpitBlend > 0) this.setCockpitVisible(false);
      return;
    }
    if (!this.cockpitVisible) this.setCockpitVisible(true);
    this.boardingCockpitBlend = clamp(blend, 0, 1);
  }

  /** Continue the last view through the lift from parked gear to flying clearance. */
  public beginDeckLaunch(altitude: number, pitch: number, time: number, turn = 0): void {
    this.launchTime = time;
    const eyeY = this.camera.matrixWorld.elements[13];
    this.launchEyeOffset = clamp(altitude + .06 - eyeY, 0, 3);
    this.launchPitch = pitch;
    this.launchTurn = turn;
  }

  public setVisorVisible(visible: boolean): void {
    this.visorVisible = Boolean(visible);
    this.syncVisorAndStreaksVisibility();
  }

  public setKineticStreaksVisible(visible: boolean): void {
    this.kineticStreaksVisible = Boolean(visible);
    this.syncVisorAndStreaksVisibility();
  }

  public getHelmetVisor(): HelmetVisorSystem | null {
    return this.helmetVisor;
  }

  /**
   * Immediately zero visor environment/condensation smoothers (e.g. `visor_wipe_station`).
   */
  public resetVisorEnvSmoothers(): void {
    this.helmetVisor?.resetEnvSmoothers?.();
  }

  /**
   * Show or hide procedural landing scenery props/motes (`surveyScenery`).
   */
  public setLandingSceneryVisible(visible: boolean): void {
    this.surveyVisual?.setVisible?.(Boolean(visible));
  }

  public updateVisorFromLocomotion(
    telemetry: LocomotionVisorTelemetry,
    cameraWorldQuat: THREE.Quaternion,
    dt: number,
    simTime: number,
    ambientTempC?: number
  ): void {
    if (!this.helmetVisor) return;
    const tempC =
      typeof ambientTempC === 'number' && Number.isFinite(ambientTempC)
        ? ambientTempC
        : this.activeClimate.seaLevelTempC;
    this.helmetVisor.updateFromLocomotion(
      telemetry,
      cameraWorldQuat,
      this.sunDir,
      tempC,
      dt,
      simTime,
      this.camera.fov,
      this.camera.aspect
    );
  }

  /**
   * Attach the main app's `SpeederScene` so `WorldRenderer` avoids duplicating `LivingEcosystems`,
   * auto-culls micro detail above 220m AGL in aircraft flight, and delegates `stampFootprint`/`setPureFlow`.
   */
  public attachSpeederScene(scene: SpeederScene | null): void {
    this.speederScene = scene;
    if (scene) {
      if (this.livingEcosystems) {
        this.livingEcosystems.dispose();
        this.livingEcosystems = null;
      }
      scene.setPureFlow(this.pureFlowMode);
      scene.setMicroDetailVisible(this.microDetailVisible);
      this.prewarmSubtree(scene.root);
    }
  }

  private ensureOnFootPilot(): Pilot3DModel {
    if (!this.onFootPilot) {
      const pilot = createPilot3DModel();
      pilot.group.visible = false;
      pilot.setFirstPersonMode(this.firstPersonPilotEnabled);
      if (this.pilotLocomotionCtx) {
        pilot.setLocomotionContext(this.pilotLocomotionCtx);
      }
      this.externalMountRoot.add(pilot.group);
      this.onFootPilot = pilot;
      this.runnerContacts = new RunnerContacts(pilot.group);
      this.prewarmSubtree(pilot.group);
    }
    return this.onFootPilot;
  }

  public setFirstPersonPilot(enabled: boolean): void {
    this.firstPersonPilotEnabled = Boolean(enabled);
    if (this.onFootPilot) {
      this.onFootPilot.setFirstPersonMode(this.firstPersonPilotEnabled);
    } else if (this.firstPersonPilotEnabled) {
      this.ensureOnFootPilot().setFirstPersonMode(true);
    }
  }

  public setPilotLocomotionContext(ctx: PilotLocomotionContext | null): void {
    this.pilotLocomotionCtx = ctx;
    if (this.onFootPilot) {
      this.onFootPilot.setLocomotionContext(ctx);
    } else if (ctx) {
      this.ensureOnFootPilot().setLocomotionContext(ctx);
    }
  }

  public updateOnFootPilot(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    pos: Vec3,
    yawRad: number,
    dt: number,
    simTime: number,
    visible = true
  ): void {
    if (!visible) {
      if (this.onFootPilot) {
        this.onFootPilot.group.visible = false;
      }
      this.externalOnFootPilotUpdated = true;
      return;
    }
    const pilot = this.ensureOnFootPilot();
    pilot.group.position.set(pos.x, pos.y, pos.z);
    pilot.group.rotation.set(0, Number.isFinite(yawRad) ? yawRad : 0, 0);
    pilot.group.visible = true;
    pilot.setFirstPersonMode(this.firstPersonPilotEnabled);
    if (this.pilotLocomotionCtx) {
      pilot.setLocomotionContext(this.pilotLocomotionCtx);
    }
    pilot.update(pose, params, dt, simTime);
    this.externalOnFootPilotUpdated = true;
  }

  /**
   * Zero-GC world-space first-person eye position derived directly from the
   * on-foot `Pilot3DModel` rig (`null` if no pilot rig has been created yet).
   */
  public getOnFoot1PEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3 | null {
    if (!this.onFootPilot) return null;
    return this.onFootPilot.getFirstPersonEyeWorldPos(out, pitchRad);
  }

  /**
   * Clear on-foot IK contact pins on teleport, deploy, or respawn so both stance feet
   * re-anchor cleanly at the new world position.
   */
  public resetOnFootContactPins(): void {
    this.onFootPilot?.resetContactPinState?.();
  }

  private sampleRenderedTerrainMeshY(x: number, z: number): number | null {
    const posAttr = this.terrainHandle?.mesh?.geometry?.getAttribute('position');
    if (!posAttr || posAttr.count < 4 || !Number.isFinite(x) || !Number.isFinite(z)) {
      return null;
    }
    const cols = Math.round(Math.sqrt(posAttr.count));
    if (cols < 2 || cols * cols !== posAttr.count) {
      return null;
    }
    const lastIdx = cols - 1;
    const xMin = posAttr.getX(0);
    const xMax = posAttr.getX(lastIdx);
    const zMin = posAttr.getZ(0);
    const zMax = posAttr.getZ(lastIdx * cols);
    if (
      !Number.isFinite(xMin) ||
      !Number.isFinite(xMax) ||
      !Number.isFinite(zMin) ||
      !Number.isFinite(zMax) ||
      xMax <= xMin ||
      zMax <= zMin ||
      x < xMin ||
      x > xMax ||
      z < zMin ||
      z > zMax
    ) {
      return null;
    }
    let loX = 0;
    let hiX = lastIdx - 1;
    while (loX < hiX) {
      const mid = (loX + hiX + 1) >> 1;
      if (posAttr.getX(mid) <= x) {
        loX = mid;
      } else {
        hiX = mid - 1;
      }
    }
    const gx = loX;
    let loZ = 0;
    let hiZ = lastIdx - 1;
    while (loZ < hiZ) {
      const mid = (loZ + hiZ + 1) >> 1;
      if (posAttr.getZ(mid * cols) <= z) {
        loZ = mid;
      } else {
        hiZ = mid - 1;
      }
    }
    const gz = loZ;
    const x0 = posAttr.getX(gx);
    const x1 = posAttr.getX(gx + 1);
    const z0 = posAttr.getZ(gz * cols);
    const z1 = posAttr.getZ((gz + 1) * cols);
    const dx = x1 - x0;
    const dz = z1 - z0;
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || dx <= 1e-8 || dz <= 1e-8) {
      return null;
    }
    const u = clamp((x - x0) / dx, 0, 1);
    const v = clamp((z - z0) / dz, 0, 1);
    // Matches buildLandGrid quad index layout: tris (a, c, b) and (b, c, d).
    const a = gz * cols + gx;
    const b = a + 1;
    const c = a + cols;
    const d = c + 1;
    const hA = posAttr.getY(a);
    const hB = posAttr.getY(b);
    const hC = posAttr.getY(c);
    const hD = posAttr.getY(d);
    const h =
      u + v <= 1
        ? hA + u * (hB - hA) + v * (hC - hA)
        : hD + (1 - u) * (hC - hD) + (1 - v) * (hB - hD);
    return Number.isFinite(h) ? h : null;
  }

  public stampFootprint(input: FootprintStampInput): number {
    let stampInput = input;
    if (
      input.surface !== 'water' &&
      input.surface !== 'dock' &&
      Number.isFinite(input.y)
    ) {
      const meshY = this.sampleRenderedTerrainMeshY(input.x, input.z);
      if (meshY !== null && Number.isFinite(meshY) && meshY > input.y) {
        let out = this.footprintStampScratch;
        if (!out) {
          out = createFootprintStampInput();
          this.footprintStampScratch = out;
        }
        out.x = input.x;
        out.y = meshY;
        out.z = input.z;
        out.nx = input.nx;
        out.ny = input.ny;
        out.nz = input.nz;
        out.headingRad = input.headingRad;
        out.surface = input.surface;
        out.side = input.side;
        out.wetStep = input.wetStep;
        out.intensity = input.intensity;
        out.lateralOffsetM = input.lateralOffsetM;
        stampInput = out;
      }
    }
    if (this.speederScene) {
      return this.speederScene.stampFootprint(stampInput);
    }
    if (!this.fallbackFootprintDecals) {
      this.fallbackFootprintDecals = createFootprintDecals();
      this.worldGroup.add(this.fallbackFootprintDecals.group);
    }
    return this.fallbackFootprintDecals.stamp(stampInput);
  }

  public updateReentryPlasma(input: ReentryPlasmaInput): void {
    this.reentryPlasma.update(input);
    this.externalReentryPlasmaUpdated = true;
  }

  private ensureCraftWeatheringState(): CraftWeatheringState {
    if (!this.craftWeatheringState) {
      this.craftWeatheringState = createCraftWeatheringState();
    }
    return this.craftWeatheringState;
  }

  private ensureCraftWeatheringUniforms(): CraftWeatheringUniforms {
    if (!this.craftWeatheringUniforms) {
      this.craftWeatheringUniforms = createCraftWeatheringUniforms();
    }
    return this.craftWeatheringUniforms;
  }

  private ensureCraftWeatheringInput(): CraftWeatheringInput {
    if (!this.craftWeatheringInputScratch) {
      this.craftWeatheringInputScratch = {
        climateId: undefined,
        tempC: 15,
        humidity: 0.4,
        reentryHeatFactor: 0,
        rain: 0,
        seaSpray: 0,
        dust: 0,
        frostCue: 0,
        overWater: false,
        aglMeters: 0,
        speedMs: 0,
        inVacuum: false,
      };
    }
    return this.craftWeatheringInputScratch;
  }

  private pushWeatheringToParkedMount(): void {
    const w = this.ensureCraftWeatheringState();
    const shared = this.ensureCraftWeatheringUniforms();
    syncCraftWeatheringUniforms(shared, w);
    const cockpitUniforms = this.activeCockpit?.weatheringUniforms;
    if (cockpitUniforms && cockpitUniforms !== shared) {
      syncCraftWeatheringUniforms(cockpitUniforms, w);
    }
    const mount = this.activeParkedCraftMount;
    if (!mount?.setWeathering) return;
    mount.setWeathering(w.scorch, w.frost, w.wetSalt, w.sand, w.scorchGlow);
  }

  /**
   * Register the active parked craft mount so dynamic airframe weathering updates
   * push to it each frame with zero heap allocations.
   */
  public setParkedCraftMount(mount: CraftWeatheringTarget | null): void {
    this.activeParkedCraftMount = mount;
    if (mount) {
      this.pushWeatheringToParkedMount();
      const group = mount.group;
      if (group) {
        if (!this.prewarmedMounts) {
          this.prewarmedMounts = new WeakSet<THREE.Object3D>();
        }
        if (!this.prewarmedMounts.has(group) && this.prewarmSubtree(group)) {
          this.prewarmedMounts.add(group);
        }
      }
    }
  }

  /** Return the persistent player airframe weathering state (read-only view). */
  public getCraftWeatheringState(): Readonly<CraftWeatheringState> {
    return this.ensureCraftWeatheringState();
  }

  /** Override one or more player airframe weathering channels (clamped [0..1]) and sync active parked mount. */
  public setCraftWeatheringState(patch: Partial<CraftWeatheringState>): void {
    const w = this.ensureCraftWeatheringState();
    if (typeof patch.scorch === 'number' && Number.isFinite(patch.scorch)) {
      w.scorch = clamp(patch.scorch, 0, 1);
    }
    if (typeof patch.scorchGlow === 'number' && Number.isFinite(patch.scorchGlow)) {
      w.scorchGlow = clamp(patch.scorchGlow, 0, 1);
    }
    if (typeof patch.frost === 'number' && Number.isFinite(patch.frost)) {
      w.frost = clamp(patch.frost, 0, 1);
    }
    if (typeof patch.wetSalt === 'number' && Number.isFinite(patch.wetSalt)) {
      w.wetSalt = clamp(patch.wetSalt, 0, 1);
    }
    if (typeof patch.sand === 'number' && Number.isFinite(patch.sand)) {
      w.sand = clamp(patch.sand, 0, 1);
    }
    this.pushWeatheringToParkedMount();
  }

  private applyPlanarClipTargets(enabled: boolean, clipY: number): void {
    this.terrainHandle?.setPlanarClipPass?.(enabled, clipY);
    this.scenicLandmarks?.setPlanarClipPass?.(enabled, clipY);
    const outerMeshes = this.outerTerrainMeshes;
    if (outerMeshes) {
      for (let i = 0; i < outerMeshes.length; i++) {
        const fn = outerMeshes[i]?.userData?.setPlanarClipPass;
        if (typeof fn === 'function') {
          (fn as (on: boolean, y: number) => void)(enabled, clipY);
        }
      }
    }
  }

  private ensurePlanarRenderOpts(): PlanarReflectionRenderInput {
    if (this.planarRenderOpts) return this.planarRenderOpts;
    this.planarOnBeforeRenderFn = () => {
      this.planarPrevWeatherVis = this.weatherParticlesHandle
        ? this.weatherParticlesHandle.mesh.visible
        : false;
      if (this.weatherParticlesHandle) {
        this.weatherParticlesHandle.mesh.visible = false;
      }
      this.planarPrevWorldInteractVis = this.worldInteractionsVisual?.group
        ? this.worldInteractionsVisual.group.visible
        : false;
      if (this.worldInteractionsVisual?.group) {
        this.worldInteractionsVisual.group.visible = false;
      }
      const cloudStrata = this.cloudDeckHandle?.strataMeshes;
      const stratum1 = cloudStrata?.[1];
      const stratum2 = cloudStrata?.[2];
      this.planarPrevCloudStratum1Vis = stratum1 ? stratum1.visible : false;
      this.planarPrevCloudStratum2Vis = stratum2 ? stratum2.visible : false;
      if (stratum1) {
        stratum1.visible = false;
      }
      if (stratum2) {
        stratum2.visible = false;
      }
      this.planarPrevCockpitVis = this.activeCockpit?.root
        ? this.activeCockpit.root.visible
        : false;
      if (this.activeCockpit?.root) {
        this.activeCockpit.root.visible = false;
      }
      const outerMeshes = this.outerTerrainMeshes;
      if (outerMeshes.length > 0) {
        this.planarPrevOuterVisScratch.length = outerMeshes.length;
        for (let i = 0; i < outerMeshes.length; i++) {
          this.planarPrevOuterVisScratch[i] = outerMeshes[i].visible;
        }
        setOuterTerrainVisible(outerMeshes, false);
      }
      this.applyPlanarClipTargets(true, this.planarReflection.uniforms.uWaterClipY.value);
    };
    this.planarOnAfterRenderFn = () => {
      this.applyPlanarClipTargets(false, this.planarReflection.uniforms.uWaterClipY.value);
      const outerMeshes = this.outerTerrainMeshes;
      if (outerMeshes.length > 0) {
        for (let i = 0; i < outerMeshes.length; i++) {
          outerMeshes[i].visible = this.planarPrevOuterVisScratch[i] ?? true;
        }
      }
      if (this.activeCockpit?.root) {
        this.activeCockpit.root.visible = this.planarPrevCockpitVis;
      }
      const cloudStrata = this.cloudDeckHandle?.strataMeshes;
      if (cloudStrata?.[1]) {
        cloudStrata[1].visible = this.planarPrevCloudStratum1Vis;
      }
      if (cloudStrata?.[2]) {
        cloudStrata[2].visible = this.planarPrevCloudStratum2Vis;
      }
      if (this.worldInteractionsVisual?.group) {
        this.worldInteractionsVisual.group.visible = this.planarPrevWorldInteractVis;
      }
      if (this.weatherParticlesHandle) {
        this.weatherParticlesHandle.mesh.visible = this.planarPrevWeatherVis;
      }
    };
    this.planarRenderOpts = {
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      tier: 'ULTRA',
      frameIndex: 0,
      waterLevel: 0,
      aglM: 0,
      hasWater: false,
      submerged: false,
      aboveKarmanVacuum: false,
      otherRtRanThisFrame: false,
      sunShadowRanThisFrame: false,
      mirrorRtRanThisFrame: false,
      onBeforeRender: this.planarOnBeforeRenderFn,
      onAfterRender: this.planarOnAfterRenderFn,
    };
    return this.planarRenderOpts;
  }

  public setPureFlowMode(enabled: boolean): void {
    const next = Boolean(enabled);
    this.pureFlowMode = next;
    this.livingEcosystems?.setPureFlow(next);
    this.speederScene?.setPureFlow(next);
  }

  public setExpeditionHorizonParams(params: ExpeditionHorizonParams | null): void {
    if (!params) {
      this.expeditionHorizonOverride = null;
      this.applyExpeditionHorizonOverride();
      return;
    }
    const dst = this.expeditionHorizonScratch;
    dst.sinTheta = params.sinTheta;
    dst.horizonDipRad = params.horizonDipRad;
    dst.rayleighBlend = params.rayleighBlend;
    dst.starfieldBlend = params.starfieldBlend;
    dst.limbGlow = params.limbGlow;
    dst.karmanFactor = params.karmanFactor;
    dst.planetRadiusM = params.planetRadiusM;
    dst.scaleHeightM = params.scaleHeightM;
    this.expeditionHorizonOverride = dst;
    this.applyExpeditionHorizonOverride();
  }

  private applyExpeditionHorizonOverride(): void {
    const override = this.expeditionHorizonOverride;
    const mat = this.passageSky?.mesh?.material;
    if (!override || !(mat instanceof THREE.ShaderMaterial)) return;
    const u = mat.uniforms;
    if (typeof override.sinTheta === 'number' && Number.isFinite(override.sinTheta) && u.uSinTheta) {
      u.uSinTheta.value = override.sinTheta;
    }
    if (typeof override.horizonDipRad === 'number' && Number.isFinite(override.horizonDipRad) && u.uHorizonDip) {
      u.uHorizonDip.value = override.horizonDipRad;
    }
    if (typeof override.rayleighBlend === 'number' && Number.isFinite(override.rayleighBlend) && u.uRayleighBlend) {
      u.uRayleighBlend.value = override.rayleighBlend;
    }
    if (typeof override.starfieldBlend === 'number' && Number.isFinite(override.starfieldBlend) && u.uStarfieldBlend) {
      u.uStarfieldBlend.value = override.starfieldBlend;
    }
    if (typeof override.limbGlow === 'number' && Number.isFinite(override.limbGlow) && u.uLimbGlow) {
      u.uLimbGlow.value = override.limbGlow;
    }
    if (typeof override.karmanFactor === 'number' && Number.isFinite(override.karmanFactor) && u.uKarmanFactor) {
      u.uKarmanFactor.value = override.karmanFactor;
    }
  }

  private syncQualityTierResources(nextTier: QualityTier): void {
    const nextDpr = this.frameGovernor.targetPixelRatio;
    const dprChanged = Math.abs(this.renderer.getPixelRatio() - nextDpr) > 1e-3;
    if (dprChanged) {
      this.renderer.setPixelRatio(nextDpr);
      this.renderer.setSize(this.viewportWidth, this.viewportHeight);
      this.shadowForceRefresh = true;
    }
    if (nextTier !== 'PERF') {
      this.perfDwellFrames = 0;
      const effDpr = this.renderer.getPixelRatio();
      const compW = Math.max(1, Math.round(this.viewportWidth * effDpr));
      const compH = Math.max(1, Math.round(this.viewportHeight * effDpr));
      const desiredSamples =
        this.isWebGL2 && (nextTier === 'ULTRA' || nextTier === 'HIGH')
          ? this.maxMsaaSamples
          : 0;
      if (!this.composer) {
        this.ensureComposer(nextTier, effDpr);
      } else if (
        desiredSamples !== this.activeComposerSamples &&
        typeof this.composer.reset === 'function'
      ) {
        const nextRt = this.createSafeComposerRenderTarget(compW, compH, desiredSamples);
        this.composer.reset(nextRt);
        this.ensureComposerRt2NonMsaa(this.composer, compW, compH);
        this.composer.setPixelRatio(effDpr);
        this.composer.setSize(this.viewportWidth, this.viewportHeight);
      } else if (dprChanged) {
        this.composer.setPixelRatio(effDpr);
        this.composer.setSize(this.viewportWidth, this.viewportHeight);
        this.bloomPass?.setSize(compW, compH);
      }
    } else if (
      (Boolean(this.frameGovernor?.isPinned) ||
        (this.perfDwellFrames ?? 0) >= WorldRenderer.PERF_COMPOSER_RELEASE_FRAMES) &&
      (this.composer || this.bloomPass)
    ) {
      this.releaseComposer();
    }
    if (this.bloomPass) {
      this.bloomPass.enabled = this.frameGovernor.bloomEnabled;
    }
    this.arrivals?.setQualityTier?.(nextTier);
    this.applyQualityTierSettings(nextTier);
  }

  /**
   * Explicitly override the adaptive quality tier (e.g. Graphics settings or benchmark harness)
   * and immediately propagate DPR, composer/MSAA, bloom, shadow taps, caustics, god-rays, and PMREM gating.
   */
  public setQualityTier(tier: QualityTier, pinned?: boolean): void {
    if (pinned === undefined) {
      this.frameGovernor.setQualityTier(tier);
    } else {
      this.frameGovernor.setQualityTier(tier, pinned);
    }
    this.syncQualityTierResources(this.frameGovernor.qualityTier);
  }

  private applyQualityTierSettings(tier: QualityTier): void {
    const taps = tier === 'ULTRA' ? 9 : tier === 'HIGH' ? 5 : 4;
    this.terrainHandle?.setShadowTapCount?.(taps);
    this.waterHandle?.setShadowTapCount?.(taps);
    this.biomePropsHandle?.setShadowTapCount?.(taps);
    this.scenicLandmarks?.setShadowTapCount?.(taps);
    (this.worldInteractionsVisual as unknown as ShadowAndOccluderTarget | null)?.setShadowTapCount?.(taps);
    (this.secretSitesVisual as ShadowAndOccluderTarget | null)?.setShadowTapCount?.(taps);
    (this.speederScene?.getParkourMeshes?.() as ShadowAndOccluderTarget | null)?.setShadowTapCount?.(taps);
    this.terrainHandle?.setCausticsChromatic?.(tier === 'ULTRA');
    this.waterHandle?.setCausticsChromatic?.(tier === 'ULTRA');
    const godRayCount = tier === 'PERF' ? 0 : tier === 'BALANCED' ? 12 : 20;
    this.cloudDeckHandle?.setGodRayCount?.(godRayCount);
    this.lastAppliedQualityTier = tier;
  }

  private resolveWorldIdForSecrets(sim: FluidSimEngine): FlightWorld | null {
    const candidate = sim.getPlayer()?.flight?.world;
    if (candidate && (FLIGHT_WORLDS as readonly string[]).includes(candidate)) {
      return candidate;
    }
    const encId = (sim.encounter as { encounterId?: string; id?: string }).encounterId
      ?? (sim.encounter as { id?: string }).id;
    if (encId && (FLIGHT_WORLDS as readonly string[]).includes(encId)) {
      return encId as FlightWorld;
    }
    return null;
  }

  private updateContactOccludersForFrame(
    sim: FluidSimEngine,
    pPos: Vec3,
    playerAgl: number
  ): void {
    const oc = this.contactOccludersScratch;
    if (!oc) return;
    const hull = oc.craftHull;
    const secondary = oc.secondaryBody;

    const vMode = typeof sim.getVehicleMode === 'function' ? sim.getVehicleMode() : 'aircraft';
    // A -0.0005 depth bias spans 72 cm in the far sun frustum. Preserve
    // the flight bias overhead but keep a runner's shadow under their heels.
    if (this.sunLight?.shadow) {
      this.sunLight.shadow.bias = vMode === 'on_foot' ? -0.00010 : -0.0005;
      this.sunLight.shadow.normalBias = vMode === 'on_foot' ? 0.028 : 0.04;
    }
    const runner = vMode === 'on_foot' && typeof sim.getOnFootState === 'function'
      ? sim.getOnFootState() : null;
    updateRunnerContacts(this.runnerContacts, runner, oc);

    const parkedPos = vMode !== 'aircraft' ? pPos : null;
    if (vMode === 'hoverboard' && typeof sim.getHoverboardState === 'function') {
      const hb = sim.getHoverboardState();
      hull.x = hb.pos.x;
      hull.y = hb.pos.y;
      hull.z = hb.pos.z;
      hull.radius = 1.25;
      hull.fade = clamp(1 - hb.hoverHeightM / 3.0, 0, 1);
      if (parkedPos) {
        secondary.x = parkedPos.x;
        secondary.y = parkedPos.y;
        secondary.z = parkedPos.z;
        secondary.radius = 3.8;
        secondary.fade = 1;
      }
    } else if (vMode === 'windsurf' && typeof sim.getWindsurfState === 'function') {
      const ws = sim.getWindsurfState();
      hull.x = ws.pos.x;
      hull.y = ws.pos.y;
      hull.z = ws.pos.z;
      hull.radius = 1.5;
      hull.fade = 1;
      if (parkedPos) {
        secondary.x = parkedPos.x;
        secondary.y = parkedPos.y;
        secondary.z = parkedPos.z;
        secondary.radius = 3.8;
        secondary.fade = 1;
      }
    } else if (vMode === 'on_foot' || vMode === 'boarding') {
      if (parkedPos) {
        hull.x = parkedPos.x;
        hull.y = parkedPos.y;
        hull.z = parkedPos.z;
        hull.radius = 3.8;
        hull.fade = 1;
      } else {
        hull.radius = 0;
        hull.fade = 0;
      }
    } else if (playerAgl < 16) {
      hull.x = pPos.x;
      hull.y = pPos.y;
      hull.z = pPos.z;
      hull.radius = 4.2;
      hull.fade = clamp(1 - playerAgl / 16, 0, 1);
    } else {
      hull.radius = 0;
      hull.fade = 0;
    }

    this.terrainHandle?.setContactOccluders?.(oc);
    this.waterHandle?.setContactOccluders?.(oc);
    this.speederScene?.getParkourMeshes?.()?.setContactOccluders?.(oc);
    (this.worldInteractionsVisual as unknown as ShadowAndOccluderTarget | null)?.setContactOccluders?.(oc);
    (this.secretSitesVisual as ShadowAndOccluderTarget | null)?.setContactOccluders?.(oc);
  }

  public getActiveSceneStats(): ActiveSceneStats {
    const out = this.activeStatsScratch;
    const tier = this.frameGovernor?.qualityTier ?? 'ULTRA';
    out.drawCalls = this.perfSnapshot.drawCalls;
    out.triangles = this.perfSnapshot.triangles;
    out.geometries = this.perfSnapshot.geometries;
    out.textures = this.perfSnapshot.textures;
    out.qualityTier = tier;
    out.msaaSamples = tier === 'PERF' ? 0 : this.activeComposerSamples;
    out.composerBypassed = tier === 'PERF';
    out.shadowTapCount = tier === 'ULTRA' ? 9 : tier === 'HIGH' ? 5 : 4;
    out.planarReflectionActive = this.planarReflection.hasValidReflection();
    out.planarReflectionWidth = this.planarReflection.getWidth();
    out.planarReflectionHeight = this.planarReflection.getHeight();
    out.planarReflectionFade = this.lastPlanarFade ?? 0;
    out.exposure = this.autoExposure.getExposure();
    out.cockpitVisible = this.cockpitVisible;
    out.visorVisible = this.visorVisible;
    out.kineticStreaksVisible = this.kineticStreaksVisible;
    out.nearCascadeActive = this.nearCascadeActive;
    out.livingEcosystemDrawables =
      this.livingEcosystems?.getDrawableCount() ??
      this.speederScene?.getLivingEcosystems()?.getDrawableCount() ??
      0;
    out.secretSitesDrawables = this.secretSitesVisual?.getDrawableCount() ?? 0;
    out.worldInteractionsDrawables = this.worldInteractionsVisual?.getDrawableCount() ?? 0;
    out.microDetailVisible = this.microDetailVisible;
    return out;
  }

  /**
   * Mark rendering as paused/resumed (e.g. while an opaque modal skips `render()`),
   * so `getPerfMetrics()` reports `renderPaused` and `activeDrawCalls: 0` honestly.
   */
  public setRenderPausedFlag(paused: boolean): void {
    this.renderPaused = Boolean(paused);
  }

  /**
   * Return the latest zero-GC performance snapshot populated by `FrameGovernor`.
   */
  public getPerfMetrics(): WorldPerfMetricsSnapshot {
    const src = this.perfSnapshot;
    const out = this.perfMetricsOut;
    out.fps = src.fps;
    out.frameMs = src.frameMs;
    out.drawCalls = src.drawCalls;
    out.triangles = src.triangles;
    out.pixelRatio = src.pixelRatio;
    out.qualityTier = src.qualityTier;
    out.geometries = src.geometries;
    out.textures = src.textures;
    out.renderPaused = this.renderPaused;
    out.activeDrawCalls = this.renderPaused ? 0 : src.drawCalls;
    out.nearCascadeActive = this.nearCascadeActive;
    out.nearCascadeHasRendered = this.nearCascadeHasRendered;
    out.planarReflectionActive = this.planarReflection.hasValidReflection();
    return out;
  }

  /** Return the current number of active cold-gas RCS puffs in `AeroVisualsSystem`. */
  public getActiveRcsPuffCount(): number {
    return this.aeroVisuals.getActiveRcsPuffCount();
  }

  public setRadioRxActive(active: boolean): void {
    this.radioRxActive = Boolean(active);
    this.activeCockpit.setRadioRxActive?.(this.radioRxActive);
  }

  /**
   * Smoothly pan the pilot's head yaw to glance out the left (+rad, Z) or right (-rad, M)
   * curved canopy glass at wings, mountains, waterfalls, ocean swells & desert canyons.
   */
  public setGlanceYaw(rad: number): void {
    this.targetGlanceYaw = Number.isFinite(rad) ? clamp(rad, -1.05, 1.05) : 0;
  }

  /**
   * Smooth free-look head yaw & pitch (combines effortlessly with Z/M wing-glance).
   */
  public setHeadLook(yawRad: number, pitchRad: number): void {
    this.targetHeadLookYaw = Number.isFinite(yawRad) ? clamp(yawRad, -1.25, 1.25) : 0;
    this.targetHeadLookPitch = Number.isFinite(pitchRad) ? clamp(pitchRad, -0.58, 0.72) : 0;
  }

  /**
   * Build encounter-specific living hyper-real world & retro-disco flight landmarks:
   * - Physically based Rayleigh + Mie atmospheric sky dome, dynamic sun/hemisphere lighting & PMREM!
   * - Photo-realistic 192×192 multi-biome PBR mountains, glacial rivers, jungles, beaches & sand dunes!
   * - Animated 160×160 Gerstner-wave ocean & winding rivers with Fresnel reflections & aircraft wake!
   * - Plunging parabolic cliff waterfalls, turbulent plunge pools & billowing rising mist clouds!
   * - 1,200–1,950 GPU-instanced pines, rainforest canopy trees, coastal palms & sandstone hoodoos!
   * - Volumetric 3D drifting cumulus cloud deck & climate weather particles (rain, sand, snow, sea spray)!
   * - Whisper-translucent 70s disco shear layers, sunlit dust-devil / convective thermals, gates & UFOs!
   */
  public syncEncounterWorld(sim: FluidSimEngine): void {
    // The next fixed step replaces this opaque departure sky. A lighting
    // change here belongs to the arrival, never rebuild the outgoing scene.
    const departure = sim.getPlayer();
    if (sim.survey && departure?.flight?.transit === 1 && departure.flight.destination &&
        !departure.decohered && sim.encounter.phase === 'active') return;
    const simExt = sim as SimWithPlanetaryFields;
    const terrain = simExt.terrain;
    const hasReliefTerrain = Boolean(terrain && terrain.config.maxRelief > 0);

    // Cleanly remove & dispose previous per-encounter GPU resources
    const skyMotion = this.passageSky?.motion;
    this.passageSky = undefined;
    this.surveyVisual = undefined;
    this.worldGroup.visible = this.skyPhenomena.root.visible = true;
    this.skyDome.mesh.visible = true;
    if (this.starPoints) this.starPoints.visible = true;
    while (this.worldGroup.children.length > 0) {
      this.worldGroup.remove(this.worldGroup.children[0]);
    }
    while (this.dynamicGroup.children.length > 0) {
      this.dynamicGroup.remove(this.dynamicGroup.children[0]);
    }
    for (const vis of this.discVisuals.values()) {
      vis.group.visible = false;
      vis.trailLine.visible = false;
      vis.trailGeo.setDrawRange(0, 0);
      this.discVisualPool.push(vis);
    }
    this.disposeEncounterResources(hasReliefTerrain);
    if (this.livingEcosystems) {
      this.livingEcosystems.dispose();
      this.livingEcosystems = null;
    }
    if (this.secretSitesVisual) {
      this.secretSitesVisual.dispose();
      this.secretSitesVisual = null;
    }
    if (this.worldInteractionsVisual) {
      this.worldInteractionsVisual.dispose();
      this.worldInteractionsVisual = null;
    }
    if (this.fallbackFootprintDecals) {
      this.fallbackFootprintDecals.dispose();
      this.fallbackFootprintDecals = null;
    }
    this.helmetVisor?.resetEnvSmoothers?.();
    this.smoothedShadowProbe = 1.0;
    this.exteriorSunVis = 1.0;
    this.exteriorSunVisInitialized = false;
    this.lastPlanarFade = 0;
    this.planarArrivalTime = 0;
    this.lastDiscoveredSecretCount = -1;
    this.reentryPlasma?.reset();
    this.externalReentryPlasmaUpdated = false;
    this.lastRtSlot = 'none';
    this.nearCascadeActive = false;
    this.nearCascadeHasRendered = false;
    this.pushNearSunShadowTargets(null, this.lastNearShadowMatrix, false, this.lastNearShadowCenter, 18.0);
    if (this.planarReflection) {
      if (typeof this.planarReflection.reset === 'function') {
        this.planarReflection.reset();
      } else {
        this.planarReflection.uniforms.uHasPlanarReflection.value = 0;
      }
    }
    this.terrainHandle = null;
    this.waterHandle = null;
    this.selectGrids = undefined;
    this.outerTerrainMeshes = [];
    this.depths = null;
    this.underwaterHiddenActive = false;
    this.prevDryCloudStrataVis.length = 0;
    this.mesoPropsHiddenActive = false;
    this.prevMesoPropVis.length = 0;
    this.waterfallHandle = null;
    this.scenicLandmarks = null;
    this.biomePropsHandle = null;
    this.selectProps = undefined;
    this.cloudDeckHandle = null;
    this.selectClouds = undefined;
    this.weatherParticlesHandle = null;
    this.ridgeWispsMesh = null;
    this.ridgeWispUniforms = null;
    this.horizonPlanetVisual = null;
    this.orbitingPlanetVisuals = [];
    this.tidalSaddleGroup = null;
    this.tidalSaddleRingMat = null;
    this.tidalSaddleHasPos = false;
    this.tidalSaddleVisOpacity = 0;
    this.tidalSaddleProbe.found = false;
    this.shearMeshes = [];
    this.thermalVisuals = [];
    this.thermalDiamondsMesh = null;
    this.thermalDiamondUniforms = null;
    this.gateVisuals.clear();
    this.rivalVisuals.clear();
    this.discVisuals.clear();
    this.lastPreparedTargetWorld = null;
    this.lastPreparedTargetPreset = null;
    this.skylabGroup = null;
    this.shadowForceRefresh = true;
    this.cockpitShadowForceRefresh = true;
    this.shadowFrameCounter = 0;
    this.mirrorFrameCounter = 0;
    this.mirrorHasRendered = false;

    for (const lr of this.leadInRings) {
      lr.group.visible = false;
    }
    this.resetHitBursts();
    this.resetCondensationRibbons();
    this.aeroVisuals.reset();
    this.perfectTimingFovPunch = 0;
    this.prevTimingGrade = '';
    if (!sim.passage.inbound) {
      resetPilotHeadState(this.headState);
      this.prevHeadVelValid = false;
      this.lastMeasuredDvLongG = 0;
      this.smoothLongAccelG = 0;
    }

    // 0A. Resolve Living World Climate & Update Rayleigh + Mie Sky, Sun/Hemisphere Lights & PMREM
    const climate = this.resolveClimateConfig(simExt);
    const planetarySystem = simExt.gravity?.system;

    const world = sim.survey && !sim.encounter.calibrationRings.length && sim.getPlayer()?.flight?.world;
    const ready = this.regions.enter(world && terrain ? { world, terrain: terrain.config, climate } : undefined, sim.lightingPreset);

    const views = this.arrivals.enter(ready, climate, this.encounterDisposables);
    this.applyClimateAtmosphere(climate, true, views?.reflections);

    // 0B. Photo-Realistic Multi-Biome PBR Terrain, Gerstner Water, Waterfalls, Instanced Forests & Clouds!
    this.flatFloorGrid.visible = !hasReliefTerrain;
    for (const p of this.perimeterPylons) {
      p.mesh.visible = !hasReliefTerrain;
      if (!hasReliefTerrain) {
        p.mesh.position.y = p.baseY;
      }
    }

    if (hasReliefTerrain && terrain) {
      // Encounters outside the expedition also share the land and river samples.
      const basin = ready ? undefined : finishSampling(basinSteps(terrain, climate));
      this.terrainHandle = views?.land ?? buildHyperRealTerrain(
        terrain, climate, this.encounterDisposables, ready ? unpack(ready.land) : basin?.land
      );
      this.worldGroup.add(this.terrainHandle.mesh);
      if (this.terrainHandle.reflectionMesh) {
        const reflMesh = this.terrainHandle.reflectionMesh;
        reflMesh.removeFromParent();
        reflMesh.position.copy(this.terrainHandle.mesh.position);
        reflMesh.quaternion.copy(this.terrainHandle.mesh.quaternion);
        reflMesh.scale.copy(this.terrainHandle.mesh.scale);
        this.worldGroup.add(reflMesh);
      }

      this.waterHandle = views ? views.water : buildHyperRealWater(
        terrain, climate, this.encounterDisposables,
        ready ? ready.water && unpack(ready.water) : basin?.water,
        this.terrainHandle.mesh
      );
      if (this.waterHandle) {
        this.worldGroup.add(this.waterHandle.mesh);
        this.depths = views?.depths ?? buildDepthScenery(terrain, this.terrainHandle.mesh, this.waterHandle.mesh, this.sunDir);
        this.worldGroup.add(this.depths.root);
        if (!views) this.encounterDisposables.push(this.depths);
      }

      const waterfalls = this.resolveWaterfalls(climate, terrain);
      this.waterfallHandle = views ? views.waterfalls : buildWaterfallsAndMist(
        waterfalls,
        terrain,
        climate,
        this.encounterDisposables
      );
      if (this.waterfallHandle) {
        this.worldGroup.add(this.waterfallHandle.group);
      }

      this.biomePropsHandle = views ? views.props : buildInstancedBiomeProps(
        terrain,
        climate,
        sim.encounter.calibrationRings,
        this.encounterDisposables,
        ready?.props,
        this.terrainHandle
      );
      if (this.biomePropsHandle) {
        this.selectProps = propVisibility(this.biomePropsHandle.meshes);
        for (const propMesh of this.biomePropsHandle.meshes) {
          this.worldGroup.add(propMesh);
        }
      }

      this.buildRidgeLiftWisps(terrain, ready?.ridges);
    }

    // 0C. Living-Sky Lenticular Cap Clouds, Soaring Thermal Birds, Desert Dust Whorls & Cumulus Caps
    // The moving dust source has its own live emitter, never bake a second
    // static column or a cloud cap at its original coordinates.
    const thermals = sim.flowField.thermals.filter(t => t.id !== DUST_COLUMN);
    if (sim.survey && terrain) {
      this.passageSky = expeditionSky(sim, skyMotion);
      const sky = this.passageSky.mesh;
      this.scene.add(sky);
      this.encounterDisposables.push(sky.geometry, sky.material, { dispose: () => sky.removeFromParent() });
      this.surveyVisual = surveyScenery(sim);
      this.encounterDisposables.push(this.surveyVisual);
      this.worldGroup.add(this.surveyVisual.root);
      for (const handle of [this.terrainHandle, this.waterHandle]) {
        if (!handle) continue;
        const water = handle === this.waterHandle;
        const grid = water ? ready?.waterRim : ready?.landRim;
        const rim = outerTerrain(handle.mesh, terrain, water, grid ? unpack(grid) : undefined);
        this.outerTerrainMeshes.push(rim);
        this.worldGroup.add(rim);
        this.depths?.includeRim(rim, water);
        this.encounterDisposables.push(rim.geometry);
      }
      setOuterTerrainReflectionLayer(this.outerTerrainMeshes, false);
    }
    if (this.terrainHandle) {
      this.selectGrids = gridVisibility(this.terrainHandle, this.waterHandle, this.outerTerrainMeshes);
    }
    const prevailingWind = sim.flowField.sampleAmbientWind({ x: 0, y: 240, z: 0 }, sim.simTime);
    const lenticularAnchors = buildLenticularCloudAnchors(
      hasReliefTerrain ? terrain : undefined,
      climate,
      prevailingWind
    );
    const livingThermalCues = buildLivingThermalCues(
      thermals,
      climate,
      hasReliefTerrain ? terrain : undefined
    );
    this.skyPhenomena.rebuild(lenticularAnchors, livingThermalCues, climate);

    if (terrain) {
      const landmarksHandle = views ? views.landmarks : buildScenicLandmarksAndLife(
        sim.landmarks,
        terrain,
        this.activeClimate,
        this.encounterDisposables
      );
      if (landmarksHandle) {
        this.worldGroup.add(landmarksHandle.group);
        this.scenicLandmarks = landmarksHandle;
      }
    }

    this.cloudDeckHandle = buildVolumetricCloudDeck(
      climate,
      terrain?.config.seed ?? 1979,
      this.encounterDisposables
    );
    if (this.cloudDeckHandle) {
      this.selectClouds = cloudVisibility(this.cloudDeckHandle);
      this.worldGroup.add(this.cloudDeckHandle.mesh);
    }

    this.weatherParticlesHandle = buildClimateWeatherParticles(climate, this.encounterDisposables);
    this.worldGroup.add(this.weatherParticlesHandle.mesh);

    // 0C. Procedural GLSL Ringed Horizon Gas Giant & Interactive Orbiting Gravitational Planetoids
    this.buildHorizonPlanet(planetarySystem?.horizonPlanet);
    const orbitingBodies = simExt.gravity?.bodies ?? [];
    for (const body of orbitingBodies) {
      this.orbitingPlanetVisuals.push(this.buildOrbitingPlanetoid(body));
    }
    if (orbitingBodies.length >= 1 && !(sim.survey && sim.getPlayer()?.flight?.world === 'roche_slingshot')) {
      // Dynamic L1 / Binary Tidal Zero-G Saddle Shimmer Ring placed at physically verified micro-G saddles!
      const saddleGroup = new THREE.Group();
      const saddleGeo = new THREE.TorusGeometry(62, 1.4, 8, 56);
      const saddleInnerGeo = new THREE.TorusGeometry(42, 0.9, 8, 48);
      const saddleMat = new THREE.MeshBasicMaterial({
        color: 0x9b5de5,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const outerMesh = new THREE.Mesh(saddleGeo, saddleMat);
      outerMesh.rotation.x = Math.PI * 0.5;
      const innerMesh = new THREE.Mesh(saddleInnerGeo, saddleMat);
      innerMesh.rotation.y = Math.PI * 0.5;
      saddleGroup.add(outerMesh, innerMesh);
      saddleGroup.visible = false;
      this.worldGroup.add(saddleGroup);
      this.encounterDisposables.push(saddleGeo, saddleInnerGeo, saddleMat);
      this.tidalSaddleGroup = saddleGroup;
      this.tidalSaddleRingMat = saddleMat;
    }

    // 1. Delicate Wispy Atmospheric Wind-Shear / Lenticular Airflow Ribbons
    //    Nearly invisible (alpha <= 0.03) at normal altitude; softly shimmers with organic
    //    horizontal streamline wind-wisps ONLY when within 55m of shear altitude (ZERO checkerboard tiles!)
    for (const layer of sim.flowField.shearLayers) {
      const upperMag = Math.hypot(layer.upperWind.x, layer.upperWind.z);
      const lowerMag = Math.hypot(layer.lowerWind.x, layer.lowerWind.z);
      const upperDir =
        upperMag > 0.01
          ? new THREE.Vector2(layer.upperWind.x / upperMag, layer.upperWind.z / upperMag)
          : new THREE.Vector2(1, 0);
      const lowerDir =
        lowerMag > 0.01
          ? new THREE.Vector2(layer.lowerWind.x / lowerMag, layer.lowerWind.z / lowerMag)
          : new THREE.Vector2(-1, 0);

      const uniforms: Record<string, THREE.IUniform> = {
        uTime: { value: 0 },
        uBeat: { value: 0 },
        uUpperDir: { value: upperDir },
        uLowerDir: { value: lowerDir },
        uUpperSpeed: { value: upperMag },
        uLowerSpeed: { value: lowerMag },
        uCenterXZ: { value: new THREE.Vector2(layer.centerX, layer.centerZ) },
        uLayerAlt: { value: layer.altitude },
        uLayerThickness: { value: Math.max(1, layer.thickness) },
        uPlayerPos: { value: new THREE.Vector3(layer.centerX, layer.altitude + 100, layer.centerZ) },
        uPhase: { value: layer.phaseOffset },
        uSunColor: { value: new THREE.Color(climate.sunColorHex) },
      };

      const floorMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        fog: false,
        uniforms,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uBeat;
          uniform vec2 uUpperDir;
          uniform vec2 uLowerDir;
          uniform float uUpperSpeed;
          uniform float uLowerSpeed;
          uniform vec2 uCenterXZ;
          uniform float uLayerAlt;
          uniform float uLayerThickness;
          uniform vec3 uPlayerPos;
          uniform float uPhase;
          uniform vec3 uSunColor;
          varying vec2 vUv;
          varying vec3 vWorldPos;

          ${NOISE_GLSL}

          // Organic horizontal lenticular wind-streamline wisps flowing along wind vector dir
          float windWispField(vec2 xz, vec2 dir, float speed, float t, float seedShift) {
            if (speed < 0.15) return 0.0;
            vec2 perp = vec2(-dir.y, dir.x);
            float along = dot(xz, dir);
            float across = dot(xz, perp);

            float flowScroll = t * (speed * 0.42 + 6.0);
            vec2 uvBroad = vec2((along - flowScroll) * 0.0042, across * 0.019) + vec2(seedShift);
            float warp = (fbm2Fast(uvBroad * 1.35) - 0.5) * 1.45;
            vec2 uvRibbon = vec2((along - flowScroll * 1.18) * 0.0068 + warp * 0.35, across * 0.036 + warp * 0.72) + vec2(seedShift * 1.7);
            float filamentA = smoothstep(0.50, 0.86, fbm2Fast(uvRibbon));
            float filamentB = smoothstep(0.62, 0.94, ridgedNoise2(uvRibbon * vec2(0.85, 2.2) + vec2(-t * 0.32, 0.0)));
            return clamp(filamentA * 0.65 + filamentB * 0.55, 0.0, 1.0);
          }

          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float radial = length(p);
            if (radial > 1.0) discard;
            float edgeFade = (1.0 - smoothstep(0.48, 1.0, radial));

            vec3 toFrag = vWorldPos - cameraPosition;
            float distToCam = length(toFrag);
            vec3 viewDir = toFrag / max(distToCam, 0.001);
            float ndotv = abs(viewDir.y);
            float detailFade = 1.0 - smoothstep(640.0, 1650.0, distToCam);

            // Strictly altitude-gated: nearly invisible (alpha <= 0.03) at normal altitude,
            // softly shimmering ONLY when pilot climbs/dives within 55m of shear height!
            float altDiff = uPlayerPos.y - uLayerAlt;
            float altDist = abs(altDiff);
            float nearShear55 = (1.0 - smoothstep(8.0, 55.0, altDist));
            float playerSide = clamp(altDiff / max(uLayerThickness, 14.0), -1.0, 1.0);

            float horizDist = length(vWorldPos.xz - uPlayerPos.xz);
            float localEnvelope = exp(-pow(horizDist / 420.0, 2.0));

            vec2 worldXZ = vWorldPos.xz - uCenterXZ;
            float upperWisp = windWispField(worldXZ, uUpperDir, uUpperSpeed, uTime, uPhase * 3.1);
            float lowerWisp = windWispField(worldXZ + vec2(43.0, -29.0), uLowerDir, uLowerSpeed, uTime, uPhase * 5.7 + 11.3);

            float upperWeight = 0.55 + 0.45 * smoothstep(-0.6, 0.7, playerSide);
            float lowerWeight = 0.55 + 0.45 * (1.0 - smoothstep(-0.7, 0.6, playerSide));
            float wispSignal = max(upperWisp * upperWeight, lowerWisp * lowerWeight);

            // Delicate atmospheric streamline palette: sunlit gold-cream upper flow + pale sky-cyan lower flow
            vec3 cUpper = mix(vec3(0.96, 0.88, 0.66), uSunColor, 0.45);
            vec3 cLower = vec3(0.70, 0.94, 0.98);
            float blendDir = clamp(upperWisp * upperWeight / max(upperWisp * upperWeight + lowerWisp * lowerWeight, 0.001), 0.0, 1.0);
            vec3 col = mix(cLower, cUpper, blendDir);

            // Soft grazing attenuation so horizon never bands harshly
            float grazeClean = smoothstep(0.015, 0.14, ndotv);
            float beatShimmer = 1.0 + pow(max(1.0 - uBeat, 0.0), 3.0) * 0.08 * nearShear55;

            float farTraceAlpha = wispSignal * edgeFade * detailFade * grazeClean * 0.028;
            float nearRibbonAlpha = wispSignal * (0.35 + 0.65 * localEnvelope) * edgeFade * detailFade * grazeClean * beatShimmer * 0.25;
            float alpha = mix(farTraceAlpha, nearRibbonAlpha, nearShear55);
            float maxCap = mix(0.03, 0.26, nearShear55);
            alpha = clamp(alpha, 0.0, maxCap);
            if (alpha < 0.004) discard;
            gl_FragColor = vec4(min(col, vec3(0.90)), alpha);
          }
        `,
      });

      const floorGeo = new THREE.CircleGeometry(layer.radius, 64);
      this.encounterDisposables.push(floorGeo, floorMat);

      const disc = new THREE.Mesh(floorGeo, floorMat);
      disc.rotation.x = -Math.PI * 0.5;
      disc.position.set(layer.centerX, layer.altitude, layer.centerZ);
      disc.renderOrder = 6;
      this.worldGroup.add(disc);
      this.shearMeshes.push({ mesh: disc, uniforms });
    }

    // 2. Climate-Adapted Convective Thermals: Sunlit Desert Dust-Devil Vortex Plumes on Sahara-Prime,
    //    or Refined Atmospheric Convective Updraft Columns + Rising Sparkling Motes elsewhere!
    const isDesertClimate = climate.id === 'arid_desert';
    if (thermals.length > 0) {
      const diamondsPerThermal = 28;
      const totalDiamonds = thermals.length * diamondsPerThermal;

      const instGeo = this.thermalDiamondBaseGeo.clone();
      const aThermalOrigin = new Float32Array(totalDiamonds * 4);
      const aThermalSpec = new Float32Array(totalDiamonds * 4);
      const aSeed = new Float32Array(totalDiamonds * 4);

      let seedState = 791979;
      const nextRand = (): number => {
        seedState = (seedState * 1664525 + 1013904223) >>> 0;
        return seedState / 4294967296;
      };

      let dIdx = 0;
      for (let tIdx = 0; tIdx < thermals.length; tIdx++) {
        const th = thermals[tIdx];
        const h = Math.max(40, th.topY - th.baseY);
        const updraftScale = th.peakUpdraft / 15.0;
        const uniforms: Record<string, THREE.IUniform> = {
          uTime: { value: 0 },
          uUpdraftScale: { value: updraftScale },
          uPhase: { value: tIdx * 1.9 },
          uIsDesert: { value: isDesertClimate ? 1.0 : 0.0 },
          uSunColor: { value: new THREE.Color(climate.sunColorHex) },
          uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
        };

        const colMat = new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: isDesertClimate ? THREE.NormalBlending : THREE.AdditiveBlending,
          uniforms,
          vertexShader: `
            uniform float uTime;
            uniform float uIsDesert;
            uniform float uPhase;
            varying vec2 vUv;
            varying vec3 vViewNormal;
            varying vec3 vViewPos;
            varying vec3 vWorldPos;
            void main() {
              vUv = uv;
              vec3 pos = position;
              if (uIsDesert > 0.5) {
                // Sculpted flaring desert dust-devil funnel with organic swaying wind core!
                float funnelFlare = mix(0.65, 1.55, pow(uv.y, 1.35));
                pos.x *= funnelFlare;
                pos.z *= funnelFlare;
                pos.x += sin(uv.y * 5.2 - uTime * 1.8 + uPhase) * 0.14 * uv.y;
                pos.z += cos(uv.y * 4.6 - uTime * 1.5 + uPhase) * 0.14 * uv.y;
              } else {
                // Gentle organic atmospheric convection plume sway (NEVER a rigid vertical tractor-beam!)
                float plumeFlare = mix(0.78, 1.38, pow(uv.y, 1.15));
                pos.x *= plumeFlare;
                pos.z *= plumeFlare;
                pos.x += sin(uv.y * 3.8 - uTime * 0.9 + uPhase) * 0.18 * uv.y;
                pos.z += cos(uv.y * 3.2 - uTime * 0.8 + uPhase) * 0.18 * uv.y;
              }
              vec4 wp = modelMatrix * vec4(pos, 1.0);
              vWorldPos = wp.xyz;
              vec4 mv = viewMatrix * wp;
              vViewPos = mv.xyz;
              vViewNormal = normalMatrix * normal;
              gl_Position = projectionMatrix * mv;
            }
          `,
          fragmentShader: `
            uniform float uTime;
            uniform float uUpdraftScale;
            uniform float uPhase;
            uniform float uIsDesert;
            uniform vec3 uSunColor;
            uniform vec3 uHazeColor;
            varying vec2 vUv;
            varying vec3 vViewNormal;
            varying vec3 vViewPos;
            varying vec3 vWorldPos;

            void main() {
              vec3 N = vViewNormal / max(length(vViewNormal), 0.0001);
              vec3 V = -vViewPos / max(length(vViewPos), 0.0001);
              float ndotv = abs(dot(N, V));

              float edgeSoft = pow(smoothstep(0.0, 0.56, ndotv), 1.65);
              float vertFade = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
              float speed = 0.75 + uUpdraftScale * 1.15;
              float angle = vUv.x * 6.2831853;

              if (uIsDesert > 0.5) {
                // Swirling sunlit golden-ochre Desert Dust-Devil Vortex Plume!
                float swirl1 = 0.5 + 0.5 * sin(angle * 3.0 - vUv.y * 18.0 + uTime * speed * 4.2 + uPhase);
                float swirl2 = 0.5 + 0.5 * sin(angle * 6.0 - vUv.y * 28.0 + uTime * speed * 5.8 - uPhase * 1.3);
                float dustCore = (0.35 + 0.40 * pow(swirl1, 1.6) + 0.25 * pow(swirl2, 2.2)) * mix(1.0, 0.52, vUv.y);
                vec3 sandDark = vec3(0.64, 0.42, 0.24);
                vec3 sandSun = vec3(0.92, 0.74, 0.48) * uSunColor;
                vec3 dustCol = mix(sandDark, sandSun, clamp(0.35 + swirl1 * 0.45 + (1.0 - ndotv) * 0.25, 0.0, 1.0));
                float distToCam = length(cameraPosition - vWorldPos);
                float fogF = clamp(1.0 - exp(-distToCam * 0.00048), 0.0, 0.88);
                dustCol = mix(dustCol, uHazeColor, fogF);
                float alpha = clamp(dustCore * edgeSoft * vertFade * 0.42, 0.0, 0.45);
                if (alpha < 0.008) discard;
                gl_FragColor = vec4(min(dustCol, vec3(0.84)), alpha);
              } else {
                // Whisper-soft sunlit crepuscular convection shimmer (organic, zero hard straight edges!)
                float helix1 = 0.5 + 0.5 * sin(angle * 2.0 - vUv.y * 10.0 + uTime * speed * 1.8 + uPhase);
                float helix2 = 0.5 + 0.5 * sin(angle * 4.0 - vUv.y * 16.0 + uTime * speed * 2.6 - uPhase * 1.4);
                float wisps = pow(helix1, 2.6) * 0.55 + pow(helix2, 3.2) * 0.45;
                vec3 col = mix(vec3(0.96, 0.92, 0.82), uSunColor, 0.55);
                float alpha = clamp(wisps * edgeSoft * vertFade * 0.045, 0.0, 0.055);
                if (alpha < 0.004) discard;
                gl_FragColor = vec4(min(col, vec3(0.85)), alpha);
              }
            }
          `,
        });
        this.encounterDisposables.push(colMat);

        const col = new THREE.Mesh(this.thermalCylGeo, colMat);
        col.scale.set(th.radius, h, th.radius);
        col.position.set(th.x, th.baseY + h * 0.5, th.z);
        this.worldGroup.add(col);
        this.thermalVisuals.push({
          mesh: col,
          uniforms,
          spinSpeed: (isDesertClimate ? 0.48 : 0.18) + updraftScale * 0.26,
        });

        // Populate GPU-animated rising thermal particles (sunlit sand motes on desert, subtle mist glints elsewhere)
        for (let k = 0; k < diamondsPerThermal; k++) {
          const i4 = dIdx * 4;
          aThermalOrigin[i4] = th.x;
          aThermalOrigin[i4 + 1] = th.baseY;
          aThermalOrigin[i4 + 2] = th.z;
          aThermalOrigin[i4 + 3] = h;

          aThermalSpec[i4] = th.radius;
          aThermalSpec[i4 + 1] = th.peakUpdraft;
          aThermalSpec[i4 + 2] = nextRand() * Math.PI * 2;
          aThermalSpec[i4 + 3] = 0.14 + Math.sqrt(nextRand()) * 0.82;

          aSeed[i4] = nextRand(); // vertical rise phase
          aSeed[i4 + 1] = (nextRand() > 0.5 ? 1 : -1) * (1.6 + nextRand() * 2.8); // tumble spin
          aSeed[i4 + 2] = isDesertClimate ? 0.65 + nextRand() * 1.1 : 0.55 + nextRand() * 0.85;
          aSeed[i4 + 3] = nextRand(); // twinkle phase
          dIdx++;
        }
      }

      instGeo.setAttribute('aThermalOrigin', new THREE.InstancedBufferAttribute(aThermalOrigin, 4));
      instGeo.setAttribute('aThermalSpec', new THREE.InstancedBufferAttribute(aThermalSpec, 4));
      instGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));

      const diamondUniforms: Record<string, THREE.IUniform> = {
        uTime: { value: 0 },
        uBloomMult: { value: 1.0 },
        uIsDesert: { value: isDesertClimate ? 1.0 : 0.0 },
      };

      const diamondMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: isDesertClimate ? THREE.NormalBlending : THREE.AdditiveBlending,
        uniforms: diamondUniforms,
        vertexShader: `
          attribute vec4 aThermalOrigin;
          attribute vec4 aThermalSpec;
          attribute vec4 aSeed;
          uniform float uTime;
          uniform float uBloomMult;
          uniform float uIsDesert;

          varying vec3 vWorldPos;
          varying vec3 vLocalNorm;
          varying float vEnv;
          varying float vTwinkle;

          void main() {
            float height = max(aThermalOrigin.w, 60.0);
            float updraft = aThermalSpec.y * uBloomMult;
            float riseRate = (updraft * 2.15) / height;
            float h = fract(aSeed.x + uTime * riseRate);

            float env = smoothstep(0.0, 0.15, h) * (1.0 - smoothstep(0.80, 1.0, h));
            float colRadius = aThermalSpec.x * mix(uIsDesert > 0.5 ? 0.45 : 0.68, uIsDesert > 0.5 ? 1.05 : 0.42, h) * aThermalSpec.w;
            float swirlAngle = aThermalSpec.z + h * (uIsDesert > 0.5 ? 7.5 : 4.8) + uTime * (0.32 + updraft * 0.025);

            vec3 center = vec3(
              aThermalOrigin.x + cos(swirlAngle) * colRadius,
              aThermalOrigin.y + h * height,
              aThermalOrigin.z + sin(swirlAngle) * colRadius
            );

            float moteScale = aSeed.z * (0.45 + 0.55 * env) * (uIsDesert > 0.5 ? 0.70 : 0.34);
            vec3 worldPos = center + position * moteScale;
            vWorldPos = worldPos;
            vLocalNorm = normalize(normal);
            vEnv = env;
            vTwinkle = aSeed.w;

            gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uIsDesert;
          varying vec3 vWorldPos;
          varying vec3 vLocalNorm;
          varying float vEnv;
          varying float vTwinkle;

          void main() {
            vec3 toCam = cameraPosition - vWorldPos;
            float dist = length(toCam);
            float nearFade = smoothstep(48.0, 120.0, dist);
            if (vEnv * nearFade < 0.01) discard;
            vec3 v = toCam / max(dist, 0.001);
            // Smooth feathered spherical dust/pollen/mist mote (zero polka-dot bursts or hard polygon quads)
            float radialSoft = pow(clamp(abs(dot(normalize(vLocalNorm), v)), 0.0, 1.0), 3.6);

            if (uIsDesert > 0.5) {
              vec3 sandCol = mix(vec3(0.76, 0.54, 0.30), vec3(0.92, 0.78, 0.54), vTwinkle);
              float a = clamp(vEnv * nearFade * radialSoft * 0.30, 0.0, 0.34);
              if (a < 0.006) discard;
              gl_FragColor = vec4(sandCol, a);
              return;
            }

            float twinkle = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(uTime * 5.0 + vTwinkle * 43.0), 3.0);
            vec3 cWarm = vec3(0.98, 0.92, 0.76);
            vec3 cMist = vec3(0.84, 0.93, 0.98);
            vec3 col = mix(cMist, cWarm, vTwinkle);
            float alpha = clamp(vEnv * nearFade * radialSoft * twinkle * 0.11, 0.0, 0.13);
            if (alpha < 0.005) discard;
            gl_FragColor = vec4(min(col, vec3(0.80)), alpha);
          }
        `,
      });
      this.encounterDisposables.push(instGeo, diamondMat);

      const diamondsMesh = new THREE.InstancedMesh(instGeo, diamondMat, totalDiamonds);
      diamondsMesh.frustumCulled = false;
      this.scratchMat4.identity();
      for (let i = 0; i < totalDiamonds; i++) {
        diamondsMesh.setMatrixAt(i, this.scratchMat4);
      }
      diamondsMesh.instanceMatrix.needsUpdate = true;
      this.worldGroup.add(diamondsMesh);
      this.encounterDisposables.push(diamondsMesh);
      this.thermalDiamondsMesh = diamondsMesh;
      this.thermalDiamondUniforms = diamondUniforms;
    }

    // 3. Sculpted Retro-Disco Neon Prism Calibration Gates (Act 00 & Tutorial Sequences)
    for (const ring of sim.encounter.calibrationRings) {
      const gv = this.createCalibrationGateVisual(ring);
      this.worldGroup.add(gv.root);
      this.gateVisuals.set(ring.id, gv);
    }

    // 4. Skylab July '79 Reentry Hypersonic Corridor
    if (sim.encounter.skylabActive) {
      const g = new THREE.Group();
      const bodyGeo = new THREE.CylinderGeometry(10, 12, 46, 12);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0xffe08a,
        emissive: 0xff9f1c,
        emissiveIntensity: 2.2,
        metalness: 0.85,
        roughness: 0.2,
      });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.rotation.z = Math.PI * 0.5;
      const wingGeo = new THREE.BoxGeometry(22, 2, 72);
      const wingMat = new THREE.MeshStandardMaterial({
        color: COLOR_CYAN,
        emissive: COLOR_CYAN,
        emissiveIntensity: 1.4,
      });
      const wing = new THREE.Mesh(wingGeo, wingMat);
      g.add(body, wing);

      // Luminous hypersonic entry plasma trail spanning the sky!
      const streakPts = [
        new THREE.Vector3(
          sim.flowField.skylabOrigin.x,
          sim.flowField.skylabOrigin.y,
          sim.flowField.skylabOrigin.z
        ),
        new THREE.Vector3(
          sim.flowField.skylabOrigin.x + sim.flowField.skylabDir.x * 3200,
          sim.flowField.skylabOrigin.y + sim.flowField.skylabDir.y * 3200,
          sim.flowField.skylabOrigin.z + sim.flowField.skylabDir.z * 3200
        ),
      ];
      const streakGeo = new THREE.BufferGeometry().setFromPoints(streakPts);
      const streakMat = new THREE.LineBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0.68,
        blending: THREE.AdditiveBlending,
      });
      const streakLine = new THREE.Line(streakGeo, streakMat);
      this.encounterDisposables.push(bodyGeo, bodyMat, wingGeo, wingMat, streakGeo, streakMat);

      this.worldGroup.add(streakLine);
      this.worldGroup.add(g);
      this.skylabGroup = g;
    }

    // Sample the bank of the companion's thin rim at higher resolution
    // without narrowing the field of view or taxing solo expeditions.
    const paired = sim.aircraft.some(a => a.id === CHORUS);
    this.mirrorRT.setSize(paired ? 320 : 256, paired ? 120 : 96);

    // 5. Rival 3D Sculpted Retro-UFO Craft Meshes
    for (const enemy of sim.aircraft) {
      if (enemy.isPlayer) continue;
      this.rivalVisuals.set(enemy.id, this.createRivalMesh(enemy));
    }

    this.collectWorldInstancedDisposables();

    // Mount self-disposing HC2 visual systems AFTER encounterDisposables traversal to prevent double-disposal.
    if (hasReliefTerrain && terrain && !this.speederScene) {
      this.livingEcosystems = createLivingEcosystems({
        biome: terrain.config.biome,
        terrain,
        climate,
      });
      this.livingEcosystems.setPureFlow(this.pureFlowMode);
      this.livingEcosystems.setMicroDetailVisible(this.microDetailVisible);
      this.worldGroup.add(this.livingEcosystems.group);
    }
    if (this.terrainHandle) {
      const life = this.livingEcosystems ?? this.speederScene?.getLivingEcosystems?.();
      life?.setGroundGeometry?.(this.terrainHandle.mesh.geometry, this.terrainHandle.addGroundCover);
    }
    const secretWorldId = this.resolveWorldIdForSecrets(sim);
    if (hasReliefTerrain && terrain && secretWorldId) {
      const climateWater =
        typeof climate.waterLevel === 'number' &&
        Number.isFinite(climate.waterLevel) &&
        climate.waterLevel > -900
          ? climate.waterLevel
          : undefined;
      this.secretSitesVisual = buildSecretSitesVisual(secretWorldId, {
        terrain,
        extended: terrain.extended,
        waterLevel: climateWater,
        atmosphere: {
          sunDir: [this.sunDir.x, this.sunDir.y, this.sunDir.z],
          sunColor: this.scratchColorA.set(climate.sunColorHex).getHex(),
          hazeColor: this.scratchColorA.set(climate.hazeColorHex).getHex(),
          skyHorizon: this.scratchColorA.set(climate.skyHorizonHex).getHex(),
          hazeDensity: climate.hazeDensity,
          ...(climateWater !== undefined ? { valleyBaseY: climateWater } : {}),
          dustFactor: climate.dustIntensity,
        },
        enableReflections: true,
      });
      if (typeof sim.getDiscoveredSecrets === 'function') {
        const discovered = sim.getDiscoveredSecrets();
        this.secretSitesVisual.setDiscoveredMask(discovered);
        this.lastDiscoveredSecretCount = discovered.size;
      }
      this.secretSitesVisual.setSunDir?.(this.sunDir);
      this.worldGroup.add(this.secretSitesVisual.group);
    }
    if (hasReliefTerrain && terrain && typeof sim.getWorldInteractables === 'function') {
      const interactables = sim.getWorldInteractables();
      if (interactables && Array.isArray(interactables.items) && interactables.items.length > 0) {
        this.worldInteractionsVisual = buildWorldInteractionsVisual(interactables, {
          climate,
          enableReflections: true,
        });
        this.worldInteractionsVisual.setSunDir?.(this.sunDir);
        this.worldGroup.add(this.worldInteractionsVisual.group);
      }
    }

    if (this.nearSunShadowStateOut?.enabled) {
      const cached = this.nearSunShadowStateOut;
      (this.secretSitesVisual as ShadowAndOccluderTarget | null)?.setNearSunShadow?.(
        cached.shadowMap,
        cached.shadowMatrix,
        true,
        cached.center,
        cached.radiusM
      );
      (this.worldInteractionsVisual as unknown as ShadowAndOccluderTarget | null)?.setNearSunShadow?.(
        cached.shadowMap,
        cached.shadowMatrix,
        true,
        cached.center,
        cached.radiusM
      );
    }

    this.applyQualityTierSettings(this.frameGovernor?.qualityTier ?? 'ULTRA');
  }

  private createCalibrationGateVisual(ring: CalibrationRing): GateVisual {
    const kind: NonNullable<CalibrationRing['kind']> =
      ring.kind ?? (ring.requiresDiscHit ? 'disc' : 'entry');
    const isDiscTarget = kind === 'disc' || Boolean(ring.requiresDiscHit);
    const isGoldThemed = isDiscTarget || kind === 'soar';
    const primaryHex = isGoldThemed ? COLOR_GOLD : COLOR_CYAN;
    const accentHex = isGoldThemed ? COLOR_CYAN : kind === 'ridge' || kind === 'bank' ? COLOR_GOLD : COLOR_CYAN;

    const root = new THREE.Group();
    const pos = new THREE.Vector3(ring.pos.x, ring.pos.y, ring.pos.z);
    root.position.copy(pos);

    // Build orthonormal basis: local +Z = ring.normal (back toward approaching player)
    const normal = new THREE.Vector3(ring.normal.x, ring.normal.y, ring.normal.z);
    if (normal.lengthSq() < 1e-6) {
      normal.set(0, 0, 1);
    } else {
      normal.normalize();
    }
    const xAxis = this.scratchVecA;
    if (Math.abs(normal.y) > 0.98) {
      xAxis.set(1, 0, 0);
    } else {
      xAxis.crossVectors(this.worldUp, normal).normalize();
    }
    const yAxis = this.scratchVecB.crossVectors(normal, xAxis).normalize();
    this.scratchMat4.makeBasis(xAxis, yAxis, normal);
    const baseQuat = new THREE.Quaternion().setFromRotationMatrix(this.scratchMat4);

    // Apply visual bank roll: +bankAngle = right wing down (+X tilted toward -Y) -> -Z rotation!
    const bankAngle = ring.bankAngle ?? 0;
    if (Math.abs(bankAngle) > 1e-5) {
      this.scratchQuatA.setFromAxisAngle(this.zAxis, -bankAngle);
      baseQuat.multiply(this.scratchQuatA);
    }
    root.quaternion.copy(baseQuat);

    const r = ring.radius;
    // Sleek minimalist vista-clear collimated aerospace gate frame:
    // whisper-thin outer perimeter guide arcs + 4 crisp segmented corner chevron brackets (opacity <= 0.28,
    // 100% optically transparent empty interior — ZERO filled cyan disc or milky wash blocking the landscape!)
    const outerChromeMat = new THREE.MeshStandardMaterial({
      color: 0x9aa6b8,
      metalness: 0.85,
      roughness: 0.28,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    const primaryMat = new THREE.MeshStandardMaterial({
      color: primaryHex,
      emissive: primaryHex,
      emissiveIntensity: 0.45,
      roughness: 0.28,
      metalness: 0.32,
      transparent: true,
      opacity: 0.19,
      depthWrite: false,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.48,
      roughness: 0.26,
      metalness: 0.35,
      transparent: true,
      opacity: 0.21,
      depthWrite: false,
    });
    const wingTabMat = new THREE.MeshStandardMaterial({
      color: kind === 'bank' ? COLOR_GOLD : primaryHex,
      emissive: kind === 'bank' ? COLOR_GOLD : primaryHex,
      emissiveIntensity: 0.58,
      roughness: 0.24,
      metalness: 0.38,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    this.encounterDisposables.push(outerChromeMat, primaryMat, accentMat, wingTabMat);

    // 4 whisper-thin segmented outer perimeter guide arcs at cardinal quadrants (N/S/E/W)
    // leaving open breathing gaps at the 4 diagonal corners and 100% crystal-clear interior!
    for (let i = 0; i < 4; i++) {
      const centerAng = i * Math.PI * 0.5;
      const startAng = centerAng - Math.PI * 0.12;

      const chromeArc = new THREE.Mesh(this.gateOuterChromeGeo, outerChromeMat);
      chromeArc.scale.setScalar(r);
      chromeArc.rotation.z = startAng;

      const primaryArc = new THREE.Mesh(this.gatePrimaryPrismGeo, primaryMat);
      primaryArc.scale.setScalar(r);
      primaryArc.rotation.z = startAng;

      root.add(chromeArc, primaryArc);
    }

    // 4 crisp segmented outer corner chevron brackets at 45°/135°/225°/315° (active directional pulse lives strictly here!)
    const cornerAngles = [
      Math.PI * 0.25,
      Math.PI * 0.75,
      Math.PI * 1.25,
      Math.PI * 1.75,
    ];
    for (const ang of cornerAngles) {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      // Outer corner collimated arc highlight (strictly outside exact radius r)
      const cornerArc = new THREE.Mesh(this.gateInnerRingGeo, wingTabMat);
      cornerArc.scale.setScalar(r);
      cornerArc.rotation.z = ang - Math.PI * 0.07;
      root.add(cornerArc);

      // Sleek 2-arm segmented chevron bracket hugging the outer diagonal corner
      const armLen = r * 0.13;
      const armThick = r * 0.011;
      const armDepth = r * 0.014;
      const cornerGroup = new THREE.Group();
      cornerGroup.position.set(ca * r * 1.035, sa * r * 1.035, 0);
      cornerGroup.rotation.z = ang;

      const armA = new THREE.Mesh(this.gateWingTabGeo, wingTabMat);
      armA.scale.set(armThick, armLen, armDepth);
      armA.position.set(-r * 0.028, r * 0.062, 0);
      armA.rotation.z = 0.42;

      const armB = new THREE.Mesh(this.gateWingTabGeo, wingTabMat);
      armB.scale.set(armThick, armLen, armDepth);
      armB.position.set(-r * 0.028, -r * 0.062, 0);
      armB.rotation.z = -0.42;

      // Subtle outer radial sightline pip (strictly outboard of r -> zero interior intrusion!)
      const outerPip = new THREE.Mesh(this.gateWingTabGeo, accentMat);
      outerPip.scale.set(r * 0.042, r * 0.011, r * 0.014);
      outerPip.position.set(r * 0.032, 0, 0);

      cornerGroup.add(armA, armB, outerPip);
      root.add(cornerGroup);
    }

    // Minimalist rotating outer perimeter index micro-pips (strictly outside 1.055 * r -> 100% open interior!)
    const innerSpinGroup = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2;
      const node = new THREE.Mesh(this.gateWingTabGeo, accentMat);
      node.scale.set(r * 0.014, r * 0.014, r * 0.024);
      node.position.set(Math.cos(ang) * r * 1.055, Math.sin(ang) * r * 1.055, 0);
      node.rotation.z = ang;
      innerSpinGroup.add(node);
    }
    root.add(innerSpinGroup);

    // Slim outboard horizon & crown reference ticks (keeps bankAngle effortless without visual bulk!)
    const tabLen = kind === 'bank' ? 0.16 : 0.095;
    for (const side of [-1, 1]) {
      const wingTab = new THREE.Mesh(this.gateWingTabGeo, accentMat);
      wingTab.scale.set(r * tabLen, r * 0.012, r * 0.014);
      wingTab.position.set(side * r * (1.045 + tabLen * 0.52), 0, 0);
      root.add(wingTab);

      if (kind === 'bank') {
        const chevUp = new THREE.Mesh(this.gateWingTabGeo, wingTabMat);
        chevUp.scale.set(r * 0.095, r * 0.011, r * 0.014);
        chevUp.position.set(side * r * 1.13, r * 0.085, 0);
        chevUp.rotation.z = side * -0.45;
        const chevDn = new THREE.Mesh(this.gateWingTabGeo, wingTabMat);
        chevDn.scale.set(r * 0.095, r * 0.011, r * 0.014);
        chevDn.position.set(side * r * 1.13, -r * 0.085, 0);
        chevDn.rotation.z = side * 0.45;
        root.add(chevUp, chevDn);
      }
    }

    // Crisp micro top crown pip (+Y) for instant right-side-up / roll reference
    const crown = new THREE.Mesh(this.gateWingTabGeo, accentMat);
    crown.scale.set(r * 0.014, r * 0.062, r * 0.014);
    crown.position.set(0, r * 1.075, 0);
    root.add(crown);

    // Special Floating Spinning Mirror-Ball Target inside a Gold Ring (`kind === 'disc'`)
    let mirrorBallGroup: THREE.Group | null = null;
    let mirrorBallMat: THREE.MeshStandardMaterial | null = null;
    let mirrorOrbitMat: THREE.MeshBasicMaterial | null = null;

    if (isDiscTarget) {
      mirrorBallGroup = new THREE.Group();
      mirrorBallMat = new THREE.MeshStandardMaterial({
        color: 0xfff0c2,
        emissive: COLOR_GOLD,
        emissiveIntensity: 1.5,
        metalness: 0.96,
        roughness: 0.08,
        flatShading: true,
        transparent: true,
        opacity: 0.98,
      });
      mirrorOrbitMat = new THREE.MeshBasicMaterial({
        color: COLOR_GOLD,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.encounterDisposables.push(mirrorBallMat, mirrorOrbitMat);

      const ball = new THREE.Mesh(this.gateMirrorBallGeo, mirrorBallMat);
      ball.scale.setScalar(r);
      const orbitA = new THREE.Mesh(this.gateMirrorOrbitGeo, mirrorOrbitMat);
      orbitA.scale.setScalar(r);
      orbitA.rotation.x = Math.PI * 0.42;
      const orbitB = new THREE.Mesh(this.gateMirrorOrbitGeo, mirrorOrbitMat);
      orbitB.scale.setScalar(r * 0.88);
      orbitB.rotation.y = Math.PI * 0.5;
      orbitB.rotation.x = -Math.PI * 0.28;

      mirrorBallGroup.add(ball, orbitA, orbitB);

      // 4 sparkling diamond reticle pips around the mirror ball
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        const pip = new THREE.Mesh(this.gateWingTabGeo, mirrorBallMat);
        pip.scale.setScalar(r * 0.045);
        pip.position.set(Math.cos(ang) * r * 0.44, Math.sin(ang) * r * 0.44, 0);
        mirrorBallGroup.add(pip);
      }
      root.add(mirrorBallGroup);
    }

    const sharedGateGeos = new Set<THREE.BufferGeometry>([
      this.gateOuterChromeGeo,
      this.gatePrimaryPrismGeo,
      this.gateInnerRingGeo,
      this.gateWingTabGeo,
      this.gateMirrorBallGeo,
      this.gateMirrorOrbitGeo,
    ]);
    const gateMergedGeos: THREE.BufferGeometry[] = [];
    const protectedGateGroups = new Set<THREE.Object3D>([innerSpinGroup]);
    if (mirrorBallGroup) protectedGateGroups.add(mirrorBallGroup);
    batchStaticSubtree(root, {
      protectedObjects: protectedGateGroups,
      sharedCacheGeometries: sharedGateGeos,
      disposableGeometries: gateMergedGeos,
    });
    batchStaticSubtree(innerSpinGroup, {
      sharedCacheGeometries: sharedGateGeos,
      disposableGeometries: gateMergedGeos,
    });
    if (mirrorBallGroup) {
      batchStaticSubtree(mirrorBallGroup, {
        sharedCacheGeometries: sharedGateGeos,
        disposableGeometries: gateMergedGeos,
      });
    }
    for (const geo of gateMergedGeos) {
      this.encounterDisposables.push(geo);
    }

    return {
      root,
      innerSpinGroup,
      outerChromeMat,
      primaryMat,
      accentMat,
      wingTabMat,
      mirrorBallGroup,
      mirrorBallMat,
      mirrorOrbitMat,
      kind,
      isDiscTarget,
      baseQuat,
      normal,
      pos,
      radius: r,
      passFade: ring.passed ? 1 : 0,
    };
  }

  private createPlasmaPlumeMaterial(
    coreHex: number,
    tipHex: number,
    trackInEncounter = true
  ): { mat: THREE.ShaderMaterial; uniforms: Record<string, THREE.IUniform> } {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uThrust: { value: 1.0 },
      uCoreCol: { value: new THREE.Color(coreHex) },
      uTipCol: { value: new THREE.Color(tipHex) },
    };
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = mv.xyz;
          vViewNormal = normalMatrix * normal;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uThrust;
        uniform vec3 uCoreCol;
        uniform vec3 uTipCol;
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewPos;
        void main() {
          vec3 N = vViewNormal / max(length(vViewNormal), 0.0001);
          vec3 V = -vViewPos / max(length(vViewPos), 0.0001);
          float ndotv = abs(dot(N, V));
          float softEdge = smoothstep(0.0, 0.42, ndotv);

          // vUv.y = 0 at engine nozzle, 1 at aft plasma tail tip
          float tailFade = (1.0 - smoothstep(0.14, 1.0, vUv.y)) * smoothstep(0.0, 0.09, vUv.y);
          // Hot gas inside the near plane formerly cut a pair of solid
          // polygons across the windscreen. Fade through the near field.
          tailFade *= smoothstep(1.75, 8.0, -vViewPos.z);
          float machWave = 0.68 + 0.32 * sin(vUv.y * 22.0 - uTime * 34.0);
          vec3 col = mix(uCoreCol, uTipCol, smoothstep(0.08, 0.85, vUv.y));
          float alpha = softEdge * tailFade * machWave * clamp(uThrust, 0.0, 1.35) * 0.62;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    if (trackInEncounter) {
      this.encounterDisposables.push(mat);
    }
    return { mat, uniforms };
  }

  private createRivalMesh(enemy: AircraftState): RivalVisual {
    const group = new THREE.Group();
    const spec = CRAFT_SPECS[enemy.tier];
    const accentHex = spec.accentColorHex;
    const secondaryHex = spec.secondaryColorHex;
    const weatheringUniforms = createCraftWeatheringUniforms();

    // UV-White Strobe Halo — strictly reserved for enemy lock/fire threats ONLY!
    const strobeMat = new THREE.MeshBasicMaterial({
      color: COLOR_THREAT_UV,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const strobeHalo = new THREE.Mesh(this.rivalStrobeGeo, strobeMat);
    strobeHalo.rotation.x = Math.PI * 0.5;
    group.add(strobeHalo);

    const ownedMats: THREE.Material[] = [strobeMat];
    const nonShadowMeshes = new Set<THREE.Mesh>([strobeHalo]);
    const plumes: THREE.Mesh[] = [];
    const plumeUniforms: Record<string, THREE.IUniform>[] = [];
    const basePlumeLengths: number[] = [];
    const basePlumeRadii: number[] = [];
    let exteriorRig: RivalExteriorRigLike;

    switch (enemy.tier) {
      case 'velvet_saucer': {
        const rig = createVelvetExterior({
          lod: 'rival',
          initialGearDeploy: 0,
          initialHatchOpen: 0,
          weatheringUniforms,
        });
        rig.setGearDeploy(0);
        rig.group.position.y = -1.24;
        group.add(rig.group);
        exteriorRig = rig;

        // Twin aft Coanda plasma vector plumes (Magenta core -> Gold plasma tip)
        const { mat: plumeMat, uniforms: pUni } = this.createPlasmaPlumeMaterial(
          accentHex,
          secondaryHex,
          false
        );
        ownedMats.push(plumeMat);
        for (const side of [-1, 1]) {
          const plume = new THREE.Mesh(this.rivalPlumeGeo, plumeMat);
          plume.position.set(side * 2.25, -0.15, 4.65);
          plume.scale.set(1.05, 1.05, 11.5);
          group.add(plume);
          plumes.push(plume);
          nonShadowMeshes.add(plume);
          basePlumeLengths.push(11.5);
          basePlumeRadii.push(1.05);
        }
        plumeUniforms.push(pUni);

        if (enemy.id === CHORUS) {
          ownedMats.push(...attachFormationLights(group, this.rivalRimLightGeo));
        }
        break;
      }
      case 'stardust': {
        const rig = createStardustExterior({
          lod: 'rival',
          weatheringUniforms,
        });
        rig.setGearDeploy(0);
        rig.group.position.y = -1.96;
        group.add(rig.group);
        exteriorRig = rig;

        // Triple harmonic plasma plumes (large golden center + twin outboard cyan jets)
        const { mat: mainPlumeMat, uniforms: mainUni } = this.createPlasmaPlumeMaterial(
          accentHex,
          secondaryHex,
          false
        );
        ownedMats.push(mainPlumeMat);
        const mainPlume = new THREE.Mesh(this.rivalPlumeGeo, mainPlumeMat);
        mainPlume.position.set(0, 0, 3.45);
        mainPlume.scale.set(1.35, 1.35, 14.5);
        group.add(mainPlume);
        plumes.push(mainPlume);
        nonShadowMeshes.add(mainPlume);
        basePlumeLengths.push(14.5);
        basePlumeRadii.push(1.35);
        plumeUniforms.push(mainUni);

        const { mat: sidePlumeMat, uniforms: sideUni } = this.createPlasmaPlumeMaterial(
          secondaryHex,
          accentHex,
          false
        );
        ownedMats.push(sidePlumeMat);
        for (const side of [-1, 1]) {
          const sp = new THREE.Mesh(this.rivalPlumeGeo, sidePlumeMat);
          sp.position.set(side * 3.6, -0.25, 2.8);
          sp.scale.set(0.72, 0.72, 9.2);
          group.add(sp);
          plumes.push(sp);
          nonShadowMeshes.add(sp);
          basePlumeLengths.push(9.2);
          basePlumeRadii.push(0.72);
        }
        plumeUniforms.push(sideUni);
        break;
      }
      case 'chronos_dart': {
        const rig = createChronosExterior({
          lod: 'rival',
          weatheringUniforms,
        });
        rig.setGearDeploy(0);
        rig.group.position.y = -1.16;
        group.add(rig.group);
        exteriorRig = rig;

        // Twin vectored emerald->cyan afterburner plumes + crisp emerald inner shock-diamond cores
        const { mat: plumeMat, uniforms: pUni } = this.createPlasmaPlumeMaterial(
          accentHex,
          secondaryHex,
          false
        );
        const corePlumeMat = new THREE.MeshStandardMaterial({
          color: accentHex,
          emissive: accentHex,
          emissiveIntensity: 0.84,
          roughness: 0.22,
        });
        ownedMats.push(plumeMat, corePlumeMat);
        for (const side of [-1, 1]) {
          const plume = new THREE.Mesh(this.rivalPlumeGeo, plumeMat);
          plume.position.set(side * 0.62, 0.04, 5.08);
          plume.scale.set(0.70, 0.70, 13.8);
          const corePlume = new THREE.Mesh(this.rivalPlumeGeo, corePlumeMat);
          corePlume.position.set(side * 0.62, 0.04, 5.04);
          corePlume.scale.set(0.24, 0.24, 4.8);
          group.add(plume, corePlume);
          plumes.push(plume, corePlume);
          nonShadowMeshes.add(plume);
          nonShadowMeshes.add(corePlume);
          basePlumeLengths.push(13.8, 4.8);
          basePlumeRadii.push(0.70, 0.24);
        }
        plumeUniforms.push(pUni);
        break;
      }
      case 'sol_drifter': {
        const rig = createSolExterior({
          lod: 'rival',
          weatheringUniforms,
        });
        rig.setGearDeploy(0);
        rig.group.position.y = -1.0;
        group.add(rig.group);
        exteriorRig = rig;

        // Twin aft laminar plasma plumes (Cyan core -> Gold overdrive tip)
        const { mat: plumeMat, uniforms: pUni } = this.createPlasmaPlumeMaterial(
          accentHex,
          secondaryHex,
          false
        );
        ownedMats.push(plumeMat);
        for (const side of [-1, 1]) {
          const plume = new THREE.Mesh(this.rivalPlumeGeo, plumeMat);
          plume.position.set(side * 0.52, -0.02, 4.26);
          plume.scale.set(0.72, 0.72, 12.2);
          group.add(plume);
          plumes.push(plume);
          nonShadowMeshes.add(plume);
          basePlumeLengths.push(12.2);
          basePlumeRadii.push(0.72);
        }
        plumeUniforms.push(pUni);
        break;
      }
      default:
        assertNever(enemy.tier, 'WorldRenderer.createRivalMesh');
    }

    // Rival LOD hulls remain 0 shadow casters. Chain clipAirframe after any existing
    // applyCraftWeathering onBeforeCompile hook so weathering and near-canopy clipping both hold.
    const seenClipMats = new Set<THREE.Material>();
    group.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = false;
      if (nonShadowMeshes.has(mesh)) {
        mesh.receiveShadow = false;
      }
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        if (!mat || seenClipMats.has(mat)) continue;
        seenClipMats.add(mat);
        const origCompile = mat.onBeforeCompile;
        const hasPrevHook =
          typeof origCompile === 'function' &&
          origCompile !== THREE.Material.prototype.onBeforeCompile;
        if (hasPrevHook) {
          mat.onBeforeCompile = (shader, renderer) => {
            origCompile.call(mat, shader, renderer);
            clipAirframe(shader);
          };
          const origKeyFn = mat.customProgramCacheKey;
          mat.customProgramCacheKey = () =>
            `${typeof origKeyFn === 'function' ? origKeyFn.call(mat) : ''}-clip`;
        } else {
          mat.onBeforeCompile = clipAirframe;
        }
      }
    });

    let disposed = false;
    const vis: RivalVisual = {
      group,
      strobeMat,
      strobeHalo,
      exteriorRig,
      rimLightMats: [],
      plumes,
      plumeUniforms,
      basePlumeLengths,
      basePlumeRadii,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        group.removeFromParent();
        exteriorRig.dispose();
        for (let i = 0; i < ownedMats.length; i++) {
          ownedMats[i].dispose();
        }
      },
    };
    this.encounterDisposables.push(vis);
    this.dynamicGroup.add(group);
    return vis;
  }

  private spawnHitBurst(
    pos: { x: number; y: number; z: number },
    style: HitBurstStyle
  ): void {
    // Pick first inactive slot, or recycle oldest active slot
    let slotIdx = -1;
    let oldestAge = -1;
    let oldestIdx = 0;
    for (let i = 0; i < MAX_HIT_BURSTS; i++) {
      if (!this.hitBurstSlots[i].active) {
        slotIdx = i;
        break;
      }
      if (this.hitBurstSlots[i].age > oldestAge) {
        oldestAge = this.hitBurstSlots[i].age;
        oldestIdx = i;
      }
    }
    if (slotIdx < 0) slotIdx = oldestIdx;

    const slot = this.hitBurstSlots[slotIdx];
    slot.active = true;
    slot.age = 0;
    slot.style = style;
    slot.duration =
      style === 'slingshot'
        ? 0.86
        : style === 'ring_target'
          ? 0.72
          : style === 'water_splash'
            ? 0.76
            : style === 'terrain_scrape'
              ? 0.52
              : 0.58;
    slot.originX = pos.x;
    slot.originY = pos.y;
    slot.originZ = pos.z;

    slot.ringMesh.visible = true;
    slot.ringMesh.position.set(pos.x, pos.y, pos.z);
    slot.ringMesh.scale.setScalar(
      style === 'slingshot' ? 3.4 : style === 'water_splash' ? 2.8 : 2.2
    );
    slot.ringMat.color.setHex(
      style === 'water_splash'
        ? 0xdaf7ff
        : style === 'disc_hit'
          ? COLOR_CYAN
          : style === 'terrain_scrape'
            ? 0xffae42
            : COLOR_GOLD
    );
    slot.ringMat.opacity =
      style === 'water_splash' ? 0.68 : style === 'terrain_scrape' ? 0.82 : 0.95;

    // Seed 32 sparkling shards exploding outward according to burst style (zero allocations!)
    const base = slotIdx * SHARDS_PER_BURST;
    for (let k = 0; k < SHARDS_PER_BURST; k++) {
      const idx = base + k;
      const frac = k / SHARDS_PER_BURST;
      const theta = frac * Math.PI * 2 * 3.618 + slotIdx * 1.1;

      let elev: number;
      if (style === 'water_splash') {
        // High arcing hydrodynamic sea-foam spray plumes launching upward off water surface!
        elev = 0.24 + ((k * 0.4713) % 0.98);
      } else if (style === 'terrain_scrape') {
        // Directional upward amber-gold spark shower bouncing off terrain basalt!
        elev = 0.16 + ((k * 0.4317) % 0.95);
      } else if (style === 'slingshot') {
        // Wide shimmering golden equatorial harvest halo + crown sparkles
        elev =
          k % 3 !== 0
            ? Math.sin(k * 5.7) * 0.16
            : Math.asin(clamp(2 * ((k * 0.381966) % 1) - 1, -0.85, 0.85));
      } else {
        // Half shards form a crisp disco equatorial ring burst, half explode spherically
        elev =
          k % 2 === 0
            ? Math.sin(k * 7.3) * 0.28
            : Math.asin(clamp(2 * ((k * 0.381966) % 1) - 1, -0.95, 0.95));
      }

      const cosE = Math.cos(elev);
      const baseSpeed =
        style === 'slingshot'
          ? 68
          : style === 'ring_target'
            ? 58
            : style === 'water_splash'
              ? 32
              : style === 'terrain_scrape'
                ? 36
                : 44;
      const speed = baseSpeed + ((k * 19.7) % (style === 'water_splash' ? 42 : 64));

      this.shardPosX[idx] = pos.x;
      this.shardPosY[idx] = pos.y;
      this.shardPosZ[idx] = pos.z;
      this.shardVelX[idx] = Math.cos(theta) * cosE * speed;
      this.shardVelY[idx] = Math.sin(elev) * speed;
      this.shardVelZ[idx] = Math.sin(theta) * cosE * speed;

      if (style === 'water_splash') {
        // Bright crisp white & frothy sea-foam aqua water-skip spray (NEVER fiery orange!)
        if (k % 3 === 0) {
          this.shardBaseR[idx] = 0.72;
          this.shardBaseG[idx] = 0.95;
          this.shardBaseB[idx] = 1.0;
        } else {
          this.shardBaseR[idx] = 0.95;
          this.shardBaseG[idx] = 0.99;
          this.shardBaseB[idx] = 1.0;
        }
      } else if (style === 'terrain_scrape') {
        // Crisp Gold / Warm Amber terrain scrape sparks
        if (k % 3 === 0) {
          this.shardBaseR[idx] = 1.0;
          this.shardBaseG[idx] = 0.62;
          this.shardBaseB[idx] = 0.22;
        } else {
          this.shardBaseR[idx] = 1.0;
          this.shardBaseG[idx] = 0.84;
          this.shardBaseB[idx] = 0.38;
        }
      } else if (style === 'slingshot') {
        // Shimmering Gold dominant + faint cyan harmonic sparkle accents
        if (k % 5 !== 0) {
          this.shardBaseR[idx] = 1.0;
          this.shardBaseG[idx] = 0.84;
          this.shardBaseB[idx] = 0.42;
        } else {
          this.shardBaseR[idx] = 0.22;
          this.shardBaseG[idx] = 0.96;
          this.shardBaseB[idx] = 1.0;
        }
      } else {
        const useGold = style === 'ring_target' ? k % 3 !== 0 : k % 2 === 0;
        if (useGold) {
          this.shardBaseR[idx] = 1.0;
          this.shardBaseG[idx] = 0.84;
          this.shardBaseB[idx] = 0.42;
        } else {
          this.shardBaseR[idx] = 0.0;
          this.shardBaseG[idx] = 0.96;
          this.shardBaseB[idx] = 1.0;
        }
      }

      const baseSize =
        style === 'slingshot'
          ? 1.75
          : style === 'ring_target'
            ? 1.55
            : style === 'water_splash'
              ? 1.35
              : style === 'terrain_scrape'
                ? 0.95
                : 1.15;
      this.shardSize[idx] = baseSize + ((k * 0.43) % 1.2);
      this.shardSpin[idx] = (k % 2 === 0 ? 1 : -1) * (5.0 + ((k * 1.9) % 7.0));
      this.shardLife[idx] = 0;
      this.shardMaxLife[idx] = slot.duration * (0.65 + ((k * 0.29) % 0.45));
    }
    this.hitBurstMesh.visible = true;
  }

  private updateHitBursts(dt: number, simTime: number): void {
    let anyActive = false;
    for (let s = 0; s < MAX_HIT_BURSTS; s++) {
      const slot = this.hitBurstSlots[s];
      if (!slot.active) continue;

      slot.age += dt;
      const t = slot.age / slot.duration;
      if (t >= 1) {
        slot.active = false;
        slot.ringMesh.visible = false;
        slot.ringMat.opacity = 0;
        // Zero out this slot's shard transforms once
        const base = s * SHARDS_PER_BURST;
        this.scratchMat4.makeScale(0, 0, 0);
        this.scratchColorA.setRGB(0, 0, 0);
        for (let k = 0; k < SHARDS_PER_BURST; k++) {
          this.hitBurstMesh.setMatrixAt(base + k, this.scratchMat4);
          this.hitBurstMesh.setColorAt(base + k, this.scratchColorA);
        }
        this.hitBurstDirtyHide = true;
        continue;
      }

      anyActive = true;
      // Billboard shockwave ring smoothly toward camera (flat horizontal splash ring for water skips!)
      const easeOut = 1 - (1 - t) * (1 - t);
      const maxRadius =
        slot.style === 'slingshot'
          ? 44
          : slot.style === 'ring_target'
            ? 32
            : slot.style === 'water_splash'
              ? 24
              : slot.style === 'terrain_scrape'
                ? 16
                : 22;
      const radius = (slot.style === 'slingshot' ? 3.5 : 2.4) + easeOut * maxRadius;
      slot.ringMesh.scale.setScalar(radius);
      if (slot.style === 'water_splash') {
        slot.ringMesh.rotation.set(Math.PI * 0.5, 0, 0);
      } else {
        slot.ringMesh.quaternion.copy(this.camera.getWorldQuaternion(this.scratchQuatA));
      }
      // Crossing the rim at speed can fill the visor with a single face.
      // Measure distance to the circular tube, not its centre, so a pilot
      // looking down into a water ring still sees the far side.
      const eye = this.scratchVecA.subVectors(this.scratchCamWorldPos, slot.ringMesh.position);
      const normal = this.scratchVecB.set(0, 0, 1).applyQuaternion(slot.ringMesh.quaternion);
      const axial = eye.dot(normal);
      const radial = Math.sqrt(Math.max(0, eye.lengthSq() - axial * axial)) - radius;
      const rimFade = smoothstep(.16 * radius * radius, radius * radius, axial * axial + radial * radial);
      slot.ringMesh.visible = rimFade > 0;
      slot.ringMat.opacity =
        rimFade *
        (1 - t) *
        (1 - t) *
        (slot.style === 'water_splash' ? 0.62 : slot.style === 'terrain_scrape' ? 0.75 : 0.9);

      const drag = Math.exp(
        -dt * (slot.style === 'water_splash' ? 2.2 : slot.style === 'terrain_scrape' ? 2.6 : 3.4)
      );
      const gravY =
        slot.style === 'water_splash'
          ? -30.0 * dt
          : slot.style === 'terrain_scrape'
            ? -24.0 * dt
            : 0;
      const base = s * SHARDS_PER_BURST;
      for (let k = 0; k < SHARDS_PER_BURST; k++) {
        const idx = base + k;
        this.shardLife[idx] += dt;
        const lt = this.shardLife[idx] / this.shardMaxLife[idx];
        if (lt >= 1) {
          this.scratchMat4.makeScale(0, 0, 0);
          this.hitBurstMesh.setMatrixAt(idx, this.scratchMat4);
          this.scratchColorA.setRGB(0, 0, 0);
          this.hitBurstMesh.setColorAt(idx, this.scratchColorA);
          continue;
        }

        this.shardVelX[idx] *= drag;
        this.shardVelY[idx] = this.shardVelY[idx] * drag + gravY;
        this.shardVelZ[idx] *= drag;
        this.shardPosX[idx] += this.shardVelX[idx] * dt;
        this.shardPosY[idx] += this.shardVelY[idx] * dt;
        this.shardPosZ[idx] += this.shardVelZ[idx] * dt;

        const fade = (1 - lt) * (1 - lt);
        const twinkle = 0.65 + 0.35 * Math.sin(simTime * 38 + idx * 2.7);
        const ang = simTime * this.shardSpin[idx] + idx;

        this.scratchVecA.set(this.shardPosX[idx], this.shardPosY[idx], this.shardPosZ[idx]);
        // A fresh spray shard can span the entire cockpit. Contract it
        // smoothly near the eye, allowing larger fragments more clearance.
        // The shared octahedron extends 0.42 * 1.45 * size along its long axis.
        const size = this.shardSize[idx] * (0.25 + 0.75 * (1 - lt));
        const proximity = smoothstep(4, 4 + 64 * size * size, this.scratchVecA.distanceToSquared(this.scratchCamWorldPos));
        const sc = size * proximity;
        this.scratchEuler.set(ang * 0.7, ang, ang * 0.45);
        this.scratchQuatB.setFromEuler(this.scratchEuler);
        this.scratchVecB.set(sc, sc * 1.45, sc);
        this.scratchMat4.compose(this.scratchVecA, this.scratchQuatB, this.scratchVecB);
        this.hitBurstMesh.setMatrixAt(idx, this.scratchMat4);

        const lum = fade * twinkle * 1.35 * proximity;
        this.scratchColorA.setRGB(
          this.shardBaseR[idx] * lum,
          this.shardBaseG[idx] * lum,
          this.shardBaseB[idx] * lum
        );
        this.hitBurstMesh.setColorAt(idx, this.scratchColorA);
      }
    }

    if (anyActive || this.hitBurstDirtyHide) {
      this.hitBurstMesh.instanceMatrix.needsUpdate = true;
      if (this.hitBurstMesh.instanceColor) this.hitBurstMesh.instanceColor.needsUpdate = true;
      this.hitBurstDirtyHide = false;
    }
    this.hitBurstActiveCount = anyActive ? 1 : 0;
    this.hitBurstMesh.visible = this.hitBurstActiveCount > 0;
  }

  private updateWingtipCondensation(
    player: AircraftState,
    pPos: { x: number; y: number; z: number },
    pQuat: { x: number; y: number; z: number; w: number },
    dt: number,
    simTime: number
  ): void {
    setUniformIfChanged(this.condensationUniforms.uTime, simTime);

    // Reset ribbons cleanly if craft teleported (e.g. respawn / encounter reset)
    if (this.prevPlayerPosValid) {
      const dx = pPos.x - this.prevPlayerX;
      const dy = pPos.y - this.prevPlayerY;
      const dz = pPos.z - this.prevPlayerZ;
      if (dx * dx + dy * dy + dz * dz > 2500) {
        this.resetCondensationRibbons();
      }
    }
    this.prevPlayerPosValid = true;
    this.prevPlayerX = pPos.x;
    this.prevPlayerY = pPos.y;
    this.prevPlayerZ = pPos.z;

    // Dewpoint-driven wingtip vortex condensation intensity (Magnus-Tetens + isentropic vortex-core cooling)
    const tipAlpha = clamp(player.aero.tipVortexCondensation ?? 0, 0, 1);

    // Wingtip / forward-strake condensation emitter positions in craft-local frame,
    // flexing dynamically with port/starboard aeroelastic wing bending & stall flutter!
    const halfSpan = clamp(player.wingspan * 0.31, 2.75, 3.25);
    const tierSpec = CRAFT_SPECS[player.tier];
    const tipY = tierSpec.wingTipY;
    const tipZ = tierSpec.wingTipZ;
    const flexGain = tierSpec.wingFlexGain;
    const bendLeft = (player.aero.wingBendLeftRad ?? 0) + (player.aero.wingFlutterLeftRad ?? 0);
    const bendRight = (player.aero.wingBendRightRad ?? 0) + (player.aero.wingFlutterRightRad ?? 0);

    this.scratchQuatA.set(pQuat.x, pQuat.y, pQuat.z, pQuat.w);
    this.camera.getWorldPosition(this.scratchCamWorldPos);

    // Left wingtip world position
    this.scratchVecA
      .set(-halfSpan, tipY + halfSpan * Math.sin(bendLeft) * flexGain, tipZ)
      .applyQuaternion(this.scratchQuatA);
    this.scratchVecA.x += pPos.x;
    this.scratchVecA.y += pPos.y;
    this.scratchVecA.z += pPos.z;
    this.stepCondensationRibbon(this.leftRibbon, this.scratchVecA, tipAlpha, dt);

    // Right wingtip world position
    this.scratchVecA
      .set(halfSpan, tipY + halfSpan * Math.sin(bendRight) * flexGain, tipZ)
      .applyQuaternion(this.scratchQuatA);
    this.scratchVecA.x += pPos.x;
    this.scratchVecA.y += pPos.y;
    this.scratchVecA.z += pPos.z;
    this.stepCondensationRibbon(this.rightRibbon, this.scratchVecA, tipAlpha, dt);
  }

  private stepCondensationRibbon(
    ribbon: CondensationRibbon,
    headWorldPos: THREE.Vector3,
    tipAlpha: number,
    dt: number
  ): void {
    const maxAge = 0.95;

    // Age existing samples and prune expired tail samples
    let liveCount = 0;
    for (let i = 0; i < ribbon.count; i++) {
      const s = ribbon.samples[i];
      s.age += dt;
      if (s.age < maxAge) {
        liveCount = i + 1;
      } else {
        break;
      }
    }
    ribbon.count = liveCount;

    // Emit new sample every ~16ms while condensing OR while existing trail is fading out
    // (pushing alpha=0 head samples cleanly detaches fading vapor in world space with zero stretch!)
    ribbon.emitAccum += dt;
    const shouldPush =
      ribbon.count === 0 ? tipAlpha > 0.015 : ribbon.emitAccum >= 0.016;

    if (shouldPush) {
      ribbon.emitAccum = 0;
      const newCount = Math.min(ribbon.count + 1, RIBBON_MAX_SAMPLES);
      for (let i = newCount - 1; i >= 1; i--) {
        const dst = ribbon.samples[i];
        const src = ribbon.samples[i - 1];
        dst.x = src.x;
        dst.y = src.y;
        dst.z = src.z;
        dst.alpha = src.alpha;
        dst.age = src.age;
      }
      ribbon.samples[0].x = headWorldPos.x;
      ribbon.samples[0].y = headWorldPos.y;
      ribbon.samples[0].z = headWorldPos.z;
      ribbon.samples[0].alpha = tipAlpha;
      ribbon.samples[0].age = 0;
      ribbon.count = newCount;
    } else if (ribbon.count > 0) {
      // Continuously anchor head sample to interpolated wingtip pose for butter-smooth 60fps+ trails
      ribbon.samples[0].x = headWorldPos.x;
      ribbon.samples[0].y = headWorldPos.y;
      ribbon.samples[0].z = headWorldPos.z;
      ribbon.samples[0].alpha = tipAlpha;
      ribbon.samples[0].age = 0;
    }

    // Check if any sample is actually visible
    let maxVisibleAlpha = 0;
    for (let i = 0; i < ribbon.count; i++) {
      const a = ribbon.samples[i].alpha * (1 - ribbon.samples[i].age / maxAge);
      if (a > maxVisibleAlpha) maxVisibleAlpha = a;
    }
    if (ribbon.count < 2 || maxVisibleAlpha <= 0.004) {
      ribbon.mesh.visible = false;
      ribbon.geo.setDrawRange(0, 0);
      return;
    }

    ribbon.mesh.visible = true;
    const n = ribbon.count;
    const posArr = ribbon.posArr;
    const uvArr = ribbon.uvArr;
    const alphaArr = ribbon.alphaArr;
    const tangent = this.scratchVecB;
    const toCam = this.scratchVecC;
    const side = this.scratchVecD;

    for (let i = 0; i < n; i++) {
      const s = ribbon.samples[i];
      if (i === 0) {
        const sNext = ribbon.samples[1];
        tangent.set(s.x - sNext.x, s.y - sNext.y, s.z - sNext.z);
      } else if (i === n - 1) {
        const sPrev = ribbon.samples[i - 1];
        tangent.set(sPrev.x - s.x, sPrev.y - s.y, sPrev.z - s.z);
      } else {
        const sPrev = ribbon.samples[i - 1];
        const sNext = ribbon.samples[i + 1];
        tangent.set(sPrev.x - sNext.x, sPrev.y - sNext.y, sPrev.z - sNext.z);
      }
      if (tangent.lengthSq() < 1e-6) {
        tangent.set(0, 0, -1);
      } else {
        tangent.normalize();
      }

      toCam.set(
        this.scratchCamWorldPos.x - s.x,
        this.scratchCamWorldPos.y - s.y,
        this.scratchCamWorldPos.z - s.z
      );
      if (toCam.lengthSq() < 1e-6) {
        toCam.set(0, 1, 0);
      } else {
        toCam.normalize();
      }

      side.crossVectors(tangent, toCam);
      if (side.lengthSq() < 1e-5) {
        side.set(0, 1, 0);
      } else {
        side.normalize();
      }

      const uFrac = i / Math.max(1, n - 1);
      const ageFrac = clamp(s.age / maxAge, 0, 1);
      // Taper gently in at the tip, swell softly as vortex core diffuses, fade cleanly at tail
      const headTaper = smoothstep(0, 0.06, uFrac);
      const tailTaper = (1 - ageFrac) * (1 - uFrac * 0.45);
      const vAlpha = s.alpha * (0.28 + 0.72 * headTaper) * tailTaper;
      const halfWidth = (0.045 + ageFrac * 0.24) * (0.55 + 0.45 * s.alpha);

      const v0 = i * 2;
      const v1 = v0 + 1;
      const p0 = v0 * 3;
      const p1 = v1 * 3;
      posArr[p0] = s.x + side.x * halfWidth;
      posArr[p0 + 1] = s.y + side.y * halfWidth;
      posArr[p0 + 2] = s.z + side.z * halfWidth;

      posArr[p1] = s.x - side.x * halfWidth;
      posArr[p1 + 1] = s.y - side.y * halfWidth;
      posArr[p1 + 2] = s.z - side.z * halfWidth;

      const u0 = v0 * 2;
      const u1 = v1 * 2;
      uvArr[u0] = 0;
      uvArr[u0 + 1] = uFrac;
      uvArr[u1] = 1;
      uvArr[u1 + 1] = uFrac;

      alphaArr[v0] = vAlpha;
      alphaArr[v1] = vAlpha;
    }

    ribbon.geo.setDrawRange(0, (n - 1) * 6);
    (ribbon.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (ribbon.geo.getAttribute('uv') as THREE.BufferAttribute).needsUpdate = true;
    (ribbon.geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }

  private lerpVec3Into(out: Vec3, a: Vec3, b: Vec3, t: number): void {
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.z = a.z + (b.z - a.z) * t;
  }

  private slerpQuatInto(
    out: { x: number; y: number; z: number; w: number },
    a: { x: number; y: number; z: number; w: number },
    b: { x: number; y: number; z: number; w: number },
    t: number
  ): void {
    let dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    let bx = b.x;
    let by = b.y;
    let bz = b.z;
    let bw = b.w;
    if (dot < 0) {
      dot = -dot;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    let rx: number;
    let ry: number;
    let rz: number;
    let rw: number;
    if (dot > 0.9995) {
      rx = a.x + (bx - a.x) * t;
      ry = a.y + (by - a.y) * t;
      rz = a.z + (bz - a.z) * t;
      rw = a.w + (bw - a.w) * t;
    } else {
      const theta0 = Math.acos(clamp(dot, -1, 1));
      const sinTheta0 = Math.sin(theta0);
      if (sinTheta0 < 1e-6) {
        rx = a.x;
        ry = a.y;
        rz = a.z;
        rw = a.w;
      } else {
        const theta = theta0 * t;
        const s0 = Math.sin(theta0 - theta) / sinTheta0;
        const s1 = Math.sin(theta) / sinTheta0;
        rx = a.x * s0 + bx * s1;
        ry = a.y * s0 + by * s1;
        rz = a.z * s0 + bz * s1;
        rw = a.w * s0 + bw * s1;
      }
    }
    const len = Math.hypot(rx, ry, rz, rw);
    if (len > 1e-8) {
      const inv = 1 / len;
      out.x = rx * inv;
      out.y = ry * inv;
      out.z = rz * inv;
      out.w = rw * inv;
    } else {
      out.x = 0;
      out.y = 0;
      out.z = 0;
      out.w = 1;
    }
  }

  public resetFrameClock(): void {
    this.lastPerfNowMs = -1;
  }

  public render(sim: FluidSimEngine, signals: SimSignals, alphaInterp: number, dt: number): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : -1;
    if (nowMs >= 0) {
      if (this.lastPerfNowMs >= 0) {
        const frameMs = nowMs - this.lastPerfNowMs;
        if (frameMs > 0.1) {
          if (this.frameGovernor.recordFrame(frameMs)) {
            this.syncQualityTierResources(this.frameGovernor.qualityTier);
          }
        }
      }
      this.lastPerfNowMs = nowMs;
    }

    const activeTier: QualityTier = this.frameGovernor?.qualityTier ?? 'ULTRA';
    if (activeTier === 'PERF') {
      if (this.composer || this.bloomPass) {
        if (this.frameGovernor?.isPinned) {
          this.releaseComposer();
        } else {
          const nextPerfDwell = (this.perfDwellFrames ?? 0) + 1;
          this.perfDwellFrames = nextPerfDwell;
          if (nextPerfDwell >= WorldRenderer.PERF_COMPOSER_RELEASE_FRAMES) {
            this.releaseComposer();
          }
        }
      }
    } else if ((this.perfDwellFrames ?? 0) !== 0) {
      this.perfDwellFrames = 0;
    }
    if (this.lastAppliedQualityTier !== activeTier) {
      this.applyQualityTierSettings(activeTier);
    }
    this.applyPendingResize();

    const simExt = sim as SimWithPlanetaryFields;
    const player = sim.getPlayer();
    if (!player) return;

    this.renderer.info.reset();

    // 1. Interpolate player 6DOF pose smoothly between 120Hz physics steps (zero-GC)
    this.lerpVec3Into(this.scratchPlayerPos, player.prevPos, player.pos, alphaInterp);
    this.slerpQuatInto(this.scratchPlayerQuat, player.prevQuat, player.quat, alphaInterp);
    const pPos = this.scratchPlayerPos;
    const pQuat = this.scratchPlayerQuat;
    this.playerAnchor.position.set(pPos.x, pPos.y, pPos.z);
    this.playerAnchor.quaternion.set(pQuat.x, pQuat.y, pQuat.z, pQuat.w);
    // Move the whole instrument panel and the pilot together. Inputs still
    // turn the craft at full rate during this brief pitch and heave take-up.
    const sinceLaunch = signals.simTime - this.launchTime;
    const turnTime = Math.max(.46, Math.abs(this.launchTurn) * .48);
    if (sinceLaunch >= 0 && sinceLaunch < turnTime && !this.extCamActive) {
      const remaining = 1 - smoothstep(0, .46, sinceLaunch);
      this.playerAnchor.position.y -= this.launchEyeOffset * remaining;
      this.playerAnchor.rotateX(-this.launchPitch * remaining);
      if (this.launchTurn) {
        // Ease the incoming view through the terrain-avoidance turn.
        const yawRemaining = 1 - smoothstep(0, turnTime, sinceLaunch);
        this.playerAnchor.rotateOnWorldAxis(this.worldUp, -this.launchTurn * yawRemaining);
        const bank = clamp(.32 * this.launchTurn, -.26, .26);
        this.playerAnchor.rotateZ(bank * Math.sin(Math.PI * yawRemaining));
      }
    } else if (this.launchTime !== -Infinity) {
      this.launchTime = -Infinity;
    }

    // Physics-coupled 2nd-order inertial pilot head-kinematics (headrest press, G-sag/float,
    // coordinated-turn apex lean, buffet/rotor tremor & neck-pivot Z/M/free-look parallax; zero-GC!)
    const qx = pQuat.x;
    const qy = pQuat.y;
    const qz = pQuat.z;
    const qw = pQuat.w;
    // Craft body forward (-Z rotated by quat) & bank angle via pure scalar quaternion math
    const fwdX = -2 * (qx * qz + qw * qy);
    const fwdY = 2 * (qw * qx - qy * qz);
    const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
    const rightY = 2 * (qx * qy + qw * qz);
    const upY = 1 - 2 * (qx * qx + qz * qz);
    const bankRad = Math.atan2(-rightY, upY);

    // Exact coordinate-free Einsteinian proper longitudinal acceleration along craft forward axis:
    //   a_felt_long = g_local * fwdY + dot(dv_world / simDt, fwd) / 9.80665
    // Differentiating world velocity over simDt (rather than render dt) avoids false cos(alpha)
    // pitch-rate braking artifacts AND 144Hz/240Hz render-vs-120Hz physics quantization jitter!
    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 1 / 60;
    const simTimeNow = Number.isFinite(signals.simTime) ? signals.simTime : 0;
    const simDt = simTimeNow - this.prevHeadSimTime;
    const velFinite =
      Number.isFinite(player.vel.x) &&
      Number.isFinite(player.vel.y) &&
      Number.isFinite(player.vel.z);
    if (!velFinite || !this.prevHeadVelValid || simDt < 0 || simDt > 0.5) {
      this.prevHeadVelValid = velFinite;
      this.prevHeadVelX = velFinite ? player.vel.x : 0;
      this.prevHeadVelY = velFinite ? player.vel.y : 0;
      this.prevHeadVelZ = velFinite ? player.vel.z : 0;
      this.prevHeadSimTime = simTimeNow;
      this.lastMeasuredDvLongG = 0;
    } else if (simDt > 1e-4) {
      const dvx = player.vel.x - this.prevHeadVelX;
      const dvy = player.vel.y - this.prevHeadVelY;
      const dvz = player.vel.z - this.prevHeadVelZ;
      const dvMag = Math.hypot(dvx, dvy, dvz);
      if (Number.isFinite(dvMag) && dvMag < 45) {
        const dvLong = dvx * fwdX + dvy * fwdY + dvz * fwdZ;
        const measured = dvLong / (simDt * 9.80665);
        this.lastMeasuredDvLongG = Number.isFinite(measured) ? clamp(measured, -3.2, 3.8) : 0;
      } else {
        this.lastMeasuredDvLongG = 0;
      }
      this.prevHeadVelX = player.vel.x;
      this.prevHeadVelY = player.vel.y;
      this.prevHeadVelZ = player.vel.z;
      this.prevHeadSimTime = simTimeNow;
    }
    const rawLocalG = player.aero.localG;
    const safeLocalG = typeof rawLocalG === 'number' && Number.isFinite(rawLocalG) ? rawLocalG : 1;
    const rawLongAccelG = safeLocalG * fwdY + this.lastMeasuredDvLongG;
    if (!Number.isFinite(this.smoothLongAccelG)) this.smoothLongAccelG = 0;
    const safeRawLongG = Number.isFinite(rawLongAccelG) ? clamp(rawLongAccelG, -4.5, 5.0) : 0;
    this.smoothLongAccelG += (safeRawLongG - this.smoothLongAccelG) * Math.min(1, safeDt * 10);

    const flight = player.flight ?? signals.flight;
    const karmanAltitudeM =
      typeof flight?.karmanAltitudeM === 'number' &&
      Number.isFinite(flight.karmanAltitudeM) &&
      flight.karmanAltitudeM > 0
        ? flight.karmanAltitudeM
        : 1200;
    const vModeForFrame = typeof sim.getVehicleMode === 'function' ? sim.getVehicleMode() : 'aircraft';
    const inFlightTransit =
      vModeForFrame === 'aircraft' &&
      !this.extCamActive &&
      pPos.y >= karmanAltitudeM * 0.65 &&
      Boolean(flight?.transit === 1 || (flight?.targetWorld && flight.targetWorld !== flight.world));
    this.arrivals?.setAllowPmremBake?.(inFlightTransit);
    if (sim.survey && !sim.encounter.calibrationRings.length && flight) {
      const targetWorld = flight.targetWorld ?? flight.destination ?? null;
      if (
        targetWorld !== this.lastPreparedTargetWorld ||
        sim.lightingPreset !== this.lastPreparedTargetPreset
      ) {
        this.lastPreparedTargetWorld = targetWorld;
        this.lastPreparedTargetPreset = sim.lightingPreset;
        if (targetWorld && targetWorld !== flight.world) {
          this.regions.prepareTarget(targetWorld, sim.lightingPreset);
        }
      }
    }
    const panel = instruments(signals, player);
    const seatLoadG = panel.seat;
    const inAir = airWarnings(flight, player.pos.y) && panel.air;
    const blackout = Boolean(signals.playerGlocActive || player.aero.glocActive);

    const reentryHeat = clamp(player.aero.reentryHeatFactor ?? 0, 0, 1);
    const maxQVal = clamp(player.aero.maxQFactor ?? 0, 0, 1);
    const whipPulse = clamp(player.aero.whipCarvePulse ?? 0, 0, 1);
    const slingshotPulse = clamp(signals.playerSlingshotPulse ?? player.aero.slingshotPulse ?? 0, 0, 1);
    const boostLevel = clamp(signals.playerBoostLevel ?? player.aero.boostLevel ?? 0, 0, 1);
    const rawTimingGrade = player.aero.timingGrade ?? '';
    const timingGrade: '' | 'CLEAN' | 'PERFECT' =
      rawTimingGrade === 'PERFECT' || rawTimingGrade === 'CLEAN' ? rawTimingGrade : '';
    if (timingGrade === 'PERFECT' && this.prevTimingGrade !== 'PERFECT') {
      this.perfectTimingFovPunch = 1.0;
    } else {
      this.perfectTimingFovPunch *= Math.exp(-safeDt * 4.2);
      if (this.perfectTimingFovPunch < 0.005) this.perfectTimingFovPunch = 0;
    }
    this.prevTimingGrade = timingGrade;

    const spaceTel =
      typeof sim.getSpaceDynamicsTelemetry === 'function'
        ? sim.getSpaceDynamicsTelemetry()
        : null;

    if (this.extCamActive) {
      // Transform world-space external camera override into playerAnchor's local frame (zero reparenting).
      this.playerAnchor.updateMatrixWorld(true);
      this.scratchMat4.copy(this.playerAnchor.matrixWorld).invert();
      this.scratchVecA.copy(this.extCamPos).applyMatrix4(this.scratchMat4);
      this.camera.position.copy(this.scratchVecA);

      if (this.extCamHasQuat && this.extCamQuat) {
        this.playerAnchor.getWorldQuaternion(this.scratchQuatB).invert();
        this.camera.quaternion.multiplyQuaternions(this.scratchQuatB, this.extCamQuat);
      } else {
        this.scratchVecB.subVectors(this.extCamLookAt, this.extCamPos);
        if (this.scratchVecB.lengthSq() > 1e-6) {
          this.scratchVecB.normalize();
          const baseUp = Math.abs(this.scratchVecB.y) > 0.98 ? this.zAxis : this.worldUp;
          const rollRad = this.extCamRollRad ?? 0;
          let lookUp = baseUp;
          if (Math.abs(rollRad) > 1e-6 && this.scratchVecC && this.scratchVecD) {
            // Rotate up around camera back axis (-forward) so +rollRad matches Euler('YXZ') Z-roll.
            this.scratchVecD.copy(this.scratchVecB).negate();
            this.scratchQuatA.setFromAxisAngle(this.scratchVecD, rollRad);
            this.scratchVecC.copy(baseUp).applyQuaternion(this.scratchQuatA);
            lookUp = this.scratchVecC;
          }
          this.scratchMat4.lookAt(this.extCamPos, this.extCamLookAt, lookUp);
          this.scratchQuatA.setFromRotationMatrix(this.scratchMat4);
          this.playerAnchor.getWorldQuaternion(this.scratchQuatB).invert();
          this.camera.quaternion.multiplyQuaternions(this.scratchQuatB, this.scratchQuatA);
        }
      }

      let projDirty = false;
      if (this.extCamHasFov && Math.abs(this.camera.fov - this.extCamFovDeg) > 1e-3) {
        this.camera.fov = this.extCamFovDeg;
        projDirty = true;
      }
      if (typeof this.extCamNearPlane === 'number' && Number.isFinite(this.extCamNearPlane)) {
        const clampedNear = Math.max(0.12, this.extCamNearPlane);
        if (Math.abs(this.camera.near - clampedNear) > 1e-4) {
          this.camera.near = clampedNear;
          projDirty = true;
        }
      } else if (this.cameraNearOverridden && Math.abs(this.camera.near - 0.08) > 1e-4) {
        this.camera.near = 0.08;
        this.cameraNearOverridden = false;
        projDirty = true;
      }
      if (projDirty) {
        this.camera.updateProjectionMatrix();
      }
      this.scratchFocusPos.copy(this.extCamPos);
    } else {
      this.headInput.breathLift = panel.breathLift;
      this.headInput.exertion = panel.exertion;
      this.headInput.gLoad = seatLoadG;
      this.headInput.longAccelG = this.smoothLongAccelG;
      this.headInput.bankRad = bankRad;
      this.headInput.rollCmd = player.controls.roll ?? 0;
      this.headInput.yawCmd = player.controls.yaw ?? 0;
      this.headInput.alphaRad = player.aero.alpha ?? 0;
      this.headInput.betaRad = player.aero.beta ?? 0;
      this.headInput.buffet = inAir ? player.aero.buffet ?? 0 : 0;
      this.headInput.rotorTurbulence = player.aero.rotorTurbulence ?? 0;
      this.headInput.reentryHeatFactor = reentryHeat;
      this.headInput.reentrySurgeG = spaceTel?.reentryForces?.gLoadHint ?? 0;
      this.headInput.maxQFactor = maxQVal;
      this.headInput.agsmActive = Boolean(player.aero.agsmActive);
      this.headInput.breathRateHz = player.aero.pilotBreathRateHz;
      this.headInput.whipCarvePulse = whipPulse;
      this.headInput.machNumber = player.aero.machNumber;
      this.headInput.glocActive = blackout;
      this.headInput.glocRecoveryFactor = player.aero.glocRecovering ? 1 : 0;
      this.headInput.targetGlanceYaw = this.targetGlanceYaw;
      this.headInput.targetHeadLookYaw = this.targetHeadLookYaw;
      this.headInput.targetHeadLookPitch = this.targetHeadLookPitch;
      this.headInput.dt = dt;
      this.headInput.simTime = signals.simTime;

      const head = stepPilotHeadKinematics(this.headState, this.headInput);
      // Short-travel cushion vibration follows transmitted load independently of airframe buffet.
      const seatTravel = clamp((Math.abs(seatLoadG) - 2) / 6, 0, 1) * 0.0018;
      this.camera.position.set(head.camX, head.camY + seatTravel * Math.sin(simTimeNow * 49), head.camZ);
      this.camera.rotation.set(head.rotX, head.rotY, head.rotZ, 'YXZ');

      const chainRankNorm = clamp((player.aero.flowChainRank ?? 0) / 5, 0, 1);
      const karmanFrac = player.aero.karmanFraction ?? 0;
      const karmanSurge = smoothstep(0.65, 1.08, karmanFrac);
      const apexKineticBoost = clamp(
        chainRankNorm * 2.6 + whipPulse * 2.2 + karmanSurge * 1.8 + this.perfectTimingFovPunch * 2.1,
        0,
        7.0
      );
      const soarFovSurge = Math.min(
        14.5,
        clamp(player.aero.soarBoostPulse, 0, 1) * 3.6 +
          slingshotPulse * 4.4 +
          boostLevel * 7.2 +
          whipPulse * 3.2 +
          apexKineticBoost
      );
      const targetFov = clamp(
        84 + clamp((player.aero.airspeed - 50) / 110, 0, 1) * 10.0 + soarFovSurge,
        84,
        106
      );
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, safeDt * 6.5);
      if (this.cameraNearOverridden && Math.abs(this.camera.near - 0.08) > 1e-4) {
        this.camera.near = 0.08;
        this.cameraNearOverridden = false;
      }
      this.camera.updateProjectionMatrix();
      this.scratchFocusPos.set(pPos.x, pPos.y, pPos.z);
    }

    // D8 multi-layer ionized re-entry plasma bow shock, ember streaks & pulsing cockpit glow light.
    if (this.reentryPlasma) {
      if (!this.externalReentryPlasmaUpdated) {
        const rp = this.reentryPlasmaScratch;
        rp.heatFactor = reentryHeat;
        rp.machNumber = player.aero.machNumber ?? 0;
        rp.corridorStatus = (player.aero.entryCorridor ?? 'OPTIMAL') as EntryCorridorStatus;
        rp.isVhfBlackout = Boolean(spaceTel?.vhfBlackout?.blackoutActive);
        rp.dt = safeDt;
        rp.simTime = simTimeNow;
        rp.cockpitVisible = this.cockpitVisible;
        this.reentryPlasma.update(rp);
      }
      this.externalReentryPlasmaUpdated = false;
    }

    // Disciplined bloom pulse tuned above threshold 1.02 so metallic cockpit hardware never blows out
    const whiteoutBloom = clamp(spaceTel?.cloudPunch?.whiteoutBloom ?? 0, 0, 1);
    const targetBloom =
      0.24 +
      Math.max(
        clamp(player.aero.soarBoostPulse, 0, 1),
        slingshotPulse,
        boostLevel * 0.85,
        whipPulse,
        reentryHeat * 0.9,
        whiteoutBloom,
        this.perfectTimingFovPunch * 0.65
      ) *
        0.08 +
      whiteoutBloom * 0.14;
    if (this.bloomPass) {
      this.bloomPass.strength += (targetBloom - this.bloomPass.strength) * Math.min(1, safeDt * 8);
    }
    this.playerAnchor.updateMatrixWorld(true);
    this.camera.updateMatrixWorld();

    // Update embodied cockpit controls, canopy glass weather, CRT scope, 2-bone IK hands & 3D helmet visor only when visible
    if (this.cockpitVisible) {
      if (this.boardingCockpitBlend > 0) {
        // Both models are children of playerAnchor. Ease down into the seat
        // independently of the craft's parked terrain pitch.
        const cabin = this.activeCockpit.root;
        const up = 1 - this.boardingCockpitBlend;
        cabin.quaternion.copy(this.camera.quaternion);
        cabin.position.set(0, -0.06 - up * up * 0.32, -0.08)
          .applyQuaternion(cabin.quaternion).add(this.camera.position);
        cabin.updateMatrixWorld(true);
      }
      this.activeCockpit.setVhfBlackoutActive?.(
        spaceTel?.vhfBlackout ? Boolean(spaceTel.vhfBlackout.blackoutActive) : null
      );
      this.activeCockpit.update(player, signals, dt, this.activeClimate);
      const moistureBurst = clamp(spaceTel?.cloudPunch?.canopyMoistureBurst ?? 0, 0, 1);
      if (this.activeCanopyUniforms && moistureBurst > 0.001) {
        const uRain = this.activeCanopyUniforms.uRain;
        const uMist = this.activeCanopyUniforms.uMist;
        if (uRain) uRain.value = Math.max(uRain.value as number, moistureBurst * 0.72);
        if (uMist) uMist.value = Math.max(uMist.value as number, moistureBurst);
      }
      this.helmetEnvHints.worldAuroraFactor = player.aero.worldAuroraFactor;
      this.helmetEnvHints.worldVolcanicFactor = player.aero.worldVolcanicFactor;
      this.helmetEnvHints.reentryHeatFactor = reentryHeat;
      this.helmetEnvHints.breathRateHz = player.aero.pilotBreathRateHz;
      this.helmetEnvHints.heartRateBpm = player.aero.pilotHeartRateBpm;
      this.helmetEnvHints.cerebralPerfusion = player.aero.cerebralPerfusion;
      this.helmetVisor?.update(
        player,
        signals,
        dt,
        this.activeClimate,
        this.radioRxActive,
        this.camera.fov,
        this.camera.aspect,
        this.helmetEnvHints
      );
    }

    // 1A. Throttled 2048² Texel-Snapped Exterior Sun Shadows (paused above Karman vacuum;
    // sunLight transform/matrix update is deferred until step 12B once mirror stagger resolves needsSunShadow)
    const aboveKarmanVacuum = !this.extCamActive && pPos.y > karmanAltitudeM;

    let shadowNeedsUpdate = false;
    if (aboveKarmanVacuum) {
      this.renderer.shadowMap.needsUpdate = false;
      this.shadowForceRefresh = true;
    } else {
      this.shadowFrameCounter++;
      const shadowInterval = this.frameGovernor.shadowRefreshEveryNFrames;
      if (this.shadowForceRefresh || this.shadowFrameCounter >= shadowInterval) {
        this.shadowFrameCounter = 0;
        this.shadowForceRefresh = false;
        shadowNeedsUpdate = true;
      }
      this.renderer.shadowMap.needsUpdate = false;
    }

    const shadowTex = this.sunLight.shadow.map?.texture ?? null;
    const shadowReady = shadowTex !== null && !aboveKarmanVacuum;
    this.terrainHandle?.setSunShadow?.(shadowTex, this.lastRenderedSunShadowMatrix, shadowReady);
    this.waterHandle?.setSunShadow?.(shadowTex, this.lastRenderedSunShadowMatrix, shadowReady);
    this.biomePropsHandle?.setSunShadow?.(shadowTex, this.lastRenderedSunShadowMatrix, shadowReady);
    this.scenicLandmarks?.setSunShadow?.(shadowTex, this.lastRenderedSunShadowMatrix, shadowReady);

    // 1B. Animate Hyper-Real Sky, Multi-Biome Terrain, Gerstner Water, Waterfalls, Forests, Clouds & Weather!
    const focusPos = this.scratchFocusPos;
    this.skyDome.update(signals.simTime);
    if (this.passageSky) {
      const atmosphere = this.passageSky.update(focusPos, sim.atmoProfile.breakoutStartM) < 1;
      this.applyExpeditionHorizonOverride?.();
      this.worldGroup.visible = this.skyPhenomena.root.visible = atmosphere;
      this.skyDome.mesh.visible = atmosphere;
      if (this.starPoints) this.starPoints.visible = atmosphere;
      this.surveyVisual?.update();
      // Haze now follows the active viewer across the outer land and sea grids.
      this.terrainHandle?.uniforms.uMeshCenterXZ.value.set(focusPos.x, focusPos.z);
      this.waterHandle?.uniforms.uMeshCenterXZ.value.set(focusPos.x, focusPos.z);
    }

    const playerAgl =
      signals.playerAgl ??
      player.aero.agl ??
      (simExt.terrain ? pPos.y - simExt.terrain.heightAt(pPos.x, pPos.z) : pPos.y);
    const focusAgl = this.extCamActive && simExt.terrain
      ? focusPos.y - simExt.terrain.heightAt(focusPos.x, focusPos.z)
      : playerAgl;
    const nextMicroVisible = vModeForFrame !== 'aircraft' || focusAgl <= 220;
    this.microDetailVisible = nextMicroVisible;
    this.speederScene?.setMicroDetailVisible?.(nextMicroVisible);
    this.livingEcosystems?.setMicroDetailVisible?.(nextMicroVisible);

    const groundEffect = signals.playerGroundEffect ?? player.aero.groundEffectFactor ?? 0;
    const rawMeanWater = this.activeClimate.waterLevel;
    const meanWaterLevel =
      rawMeanWater > -900
        ? rawMeanWater
        : simExt.terrain && typeof simExt.terrain.waterHeightAt === 'function'
          ? simExt.terrain.waterHeightAt(0, 0)
          : rawMeanWater;
    const waterY =
      this.waterHandle && simExt.terrain && pPos.y < meanWaterLevel + 45
        ? surfaceAt(simExt.terrain, pPos.x, pPos.z, signals.simTime).height
        : meanWaterLevel;
    const overWater =
      signals.overWater ??
      player.aero.overWater ??
      (waterY > -900 && simExt.terrain ? simExt.terrain.heightAt(pPos.x, pPos.z) < waterY - 0.05 : false);
    const focusOverWater = this.extCamActive && waterY > -900 && simExt.terrain
      ? simExt.terrain.heightAt(focusPos.x, focusPos.z) < waterY - 0.05
      : overWater;

    // Step persistent dynamic airframe weathering (zero-GC) and push to any active parked craft mount.
    const wState = this.ensureCraftWeatheringState();
    const wIn = this.ensureCraftWeatheringInput();
    wIn.climateId = this.activeClimate.id;
    wIn.tempC = signals.tempC ?? player.aero.tempC ?? this.activeClimate.seaLevelTempC ?? 15;
    wIn.humidity = signals.humidity ?? player.aero.humidity ?? this.activeClimate.baseHumidity ?? 0.4;
    wIn.reentryHeatFactor = reentryHeat;
    wIn.rain = signals.rainOnGlass ?? player.aero.rainOnGlass ?? this.activeClimate.rainIntensity ?? 0;
    wIn.seaSpray = signals.seaSprayOnGlass ?? player.aero.seaSprayOnGlass ?? 0;
    wIn.dust = signals.dustOnGlass ?? player.aero.dustOnGlass ?? this.activeClimate.dustIntensity ?? 0;
    wIn.frostCue = signals.frostOnGlass ?? player.aero.frostOnGlass ?? 0;
    wIn.overWater = overWater;
    wIn.aglMeters = playerAgl;
    wIn.speedMs = player.aero.airspeed ?? 0;
    wIn.inVacuum = aboveKarmanVacuum;
    stepCraftWeatheringState(wState, wIn, safeDt);
    this.pushWeatheringToParkedMount();

    // CPU EV100 dynamic ACES auto-exposure (< 0.02 ms, zero gl.readPixels, clamped [0.78, 1.32]).
    this.camera.getWorldPosition(this.scratchCamWorldPos);
    const hasWaterInWorld =
      Boolean(this.waterHandle) &&
      (this.activeClimate.hasOcean || this.activeClimate.hasRiver) &&
      meanWaterLevel > -900;
    const cameraSubmerged =
      hasWaterInWorld &&
      (this.scratchCamWorldPos.y <= waterY + 0.08 ||
        (player.flight?.medium !== 'air' && overWater && pPos.y <= waterY + 0.25));
    if (this.autoExposure && this.autoExposureInput) {
      this.camera.getWorldDirection(this.scratchCamFwd);
      const aeIn = this.autoExposureInput;
      aeIn.sunDirY = this.sunDir.y;
      aeIn.sunViewDot = this.scratchCamFwd.dot(this.sunDir);
      aeIn.climateAlbedoBrightness = this.climateAlbedoBrightness;
      const rawSolarProbe =
        typeof player.aero.directSunlight === 'number' && Number.isFinite(player.aero.directSunlight)
          ? clamp(player.aero.directSunlight, 0, 1)
          : 1.0 - clamp((this.activeClimate.cloudDensity ?? 0) * 0.22, 0, 0.35);
      const prevProbe =
        typeof this.smoothedShadowProbe === 'number' && Number.isFinite(this.smoothedShadowProbe)
          ? this.smoothedShadowProbe
          : rawSolarProbe;
      this.smoothedShadowProbe = prevProbe + (rawSolarProbe - prevProbe) * (1 - Math.exp(-safeDt * 4.5));
      aeIn.shadowProbe = this.smoothedShadowProbe;
      aeIn.underwaterDepth = hasWaterInWorld ? Math.max(0, waterY - this.scratchCamWorldPos.y) : 0;
      aeIn.reentryHeatFactor = reentryHeat;
      this.renderer.toneMappingExposure = clamp(
        this.autoExposure.update(aeIn, safeDt),
        AUTO_EXPOSURE_MIN,
        AUTO_EXPOSURE_MAX
      );
    }

    if (this.sunLight) {
      const isExteriorSunVisMode =
        vModeForFrame === 'on_foot' ||
        vModeForFrame === 'hoverboard' ||
        vModeForFrame === 'windsurf' ||
        vModeForFrame === 'boarding' ||
        this.extCamActive;
      if (isExteriorSunVisMode && !aboveKarmanVacuum && simExt.terrain) {
        let probeX = pPos.x;
        let probeY = pPos.y;
        let probeZ = pPos.z;
        if (this.extFocusExplicit) {
          probeX = this.extFocusExplicitPos.x;
          probeY = this.extFocusExplicitPos.y;
          probeZ = this.extFocusExplicitPos.z;
        } else if (vModeForFrame === 'on_foot' && typeof sim.getOnFootState === 'function') {
          const ofs = sim.getOnFootState();
          probeX = ofs.pos.x;
          probeY = ofs.pos.y;
          probeZ = ofs.pos.z;
        } else if (vModeForFrame === 'hoverboard' && typeof sim.getHoverboardState === 'function') {
          const hb = sim.getHoverboardState();
          probeX = hb.pos.x;
          probeY = hb.pos.y;
          probeZ = hb.pos.z;
        } else if (vModeForFrame === 'windsurf' && typeof sim.getWindsurfState === 'function') {
          const ws = sim.getWindsurfState();
          probeX = ws.pos.x;
          probeY = ws.pos.y;
          probeZ = ws.pos.z;
        }
        const rawSunVis = sampleTerrainHorizonSunVis(
          simExt.terrain,
          probeX,
          probeY + 0.5,
          probeZ,
          this.sunDir
        );
        if (!this.exteriorSunVisInitialized) {
          this.exteriorSunVis = rawSunVis;
          this.exteriorSunVisInitialized = true;
        } else {
          const smoothAlpha = 1 - Math.exp(-safeDt / 0.25);
          this.exteriorSunVis += (rawSunVis - this.exteriorSunVis) * smoothAlpha;
        }
        const sunVisScale = 0.30 + 0.70 * clamp(this.exteriorSunVis, 0, 1);
        this.sunLight.intensity = this.sunLightBaseIntensity * sunVisScale;
      } else {
        this.exteriorSunVis = 1.0;
        this.exteriorSunVisInitialized = false;
        this.sunLight.intensity = this.sunLightBaseIntensity;
      }
    }

    if (this.terrainHandle) {
      this.terrainHandle.update(signals.simTime, focusPos, focusAgl, this.extCamActive ? 0 : groundEffect);
    }
    if (this.waterHandle) {
      const allowDownwashWake = vModeForFrame !== 'on_foot';
      if (this.extCamActive) {
        if (this.extFocusExplicit) {
          const exPos = this.extFocusExplicitPos;
          const exAgl =
            this.extFocusExplicitAgl ??
            (simExt.terrain ? exPos.y - simExt.terrain.heightAt(exPos.x, exPos.z) : focusAgl);
          const exOverWater =
            this.extFocusExplicitOverWater ??
            (waterY > -900 && simExt.terrain
              ? simExt.terrain.heightAt(exPos.x, exPos.z) < waterY - 0.05
              : focusOverWater);
          this.waterHandle.update(
            signals.simTime,
            exPos,
            this.extFocusExplicitVel,
            exAgl,
            allowDownwashWake && exOverWater,
            vModeForFrame === 'hoverboard' || vModeForFrame === 'windsurf'
          );
        } else {
          if (vModeForFrame === 'hoverboard' && typeof sim.getHoverboardState === 'function') {
            const hb = sim.getHoverboardState();
            this.waterHandle.update(
              signals.simTime,
              hb.pos,
              hb.vel,
              hb.hoverHeightM,
              allowDownwashWake && hb.isOverWater,
              true
            );
          } else if (vModeForFrame === 'windsurf' && typeof sim.getWindsurfState === 'function') {
            const ws = sim.getWindsurfState();
            const wsAgl = ws.foiling ? ws.foilHeightM : (ws.clearanceM ?? ws.foilHeightM);
            this.waterHandle.update(
              signals.simTime,
              ws.pos,
              ws.vel,
              wsAgl,
              allowDownwashWake && ws.isOverWater,
              true
            );
          } else {
            if (this.hasPrevExtLookAt && safeDt > 1e-4) {
              const invDt = 1 / safeDt;
              const rawVx = (this.extCamLookAt.x - this.prevExtLookAt.x) * invDt;
              const rawVy = (this.extCamLookAt.y - this.prevExtLookAt.y) * invDt;
              const rawVz = (this.extCamLookAt.z - this.prevExtLookAt.z) * invDt;
              const blend = Math.min(1, safeDt * 10);
              this.extFocusVel.x += (rawVx - this.extFocusVel.x) * blend;
              this.extFocusVel.y += (rawVy - this.extFocusVel.y) * blend;
              this.extFocusVel.z += (rawVz - this.extFocusVel.z) * blend;
            } else {
              this.extFocusVel.set(0, 0, 0);
            }
            this.prevExtLookAt.copy(this.extCamLookAt);
            this.hasPrevExtLookAt = true;
            this.extFocusVelScratch.x = this.extFocusVel.x;
            this.extFocusVelScratch.y = this.extFocusVel.y;
            this.extFocusVelScratch.z = this.extFocusVel.z;
            const lookAgl = simExt.terrain
              ? this.extCamLookAt.y - simExt.terrain.heightAt(this.extCamLookAt.x, this.extCamLookAt.z)
              : focusAgl;
            const lookOverWater =
              waterY > -900 && simExt.terrain
                ? simExt.terrain.heightAt(this.extCamLookAt.x, this.extCamLookAt.z) < waterY - 0.05
                : focusOverWater;
            this.waterHandle.update(
              signals.simTime,
              this.extCamLookAt,
              this.extFocusVelScratch,
              lookAgl,
              allowDownwashWake && lookOverWater
            );
          }
        }
      } else {
        this.waterHandle.update(
          signals.simTime,
          pPos,
          player.vel,
          playerAgl,
          allowDownwashWake && overWater
        );
      }
      const immersed = player.flight?.medium !== 'air' && overWater;
      const chorus = player.flight?.chorus;
      const camDepth =
        hasWaterInWorld && this.scratchCamWorldPos.y < waterY
          ? waterY - this.scratchCamWorldPos.y
          : 0;
      this.depths?.update(
        this.extCamActive ? this.scratchCamWorldPos : focusPos,
        signals.simTime,
        this.extCamActive ? camDepth : immersed ? Math.max(0, waterY - pPos.y) : 0,
        !!chorus && chorus.mode !== 'reverse' && !chorus.surf && !chorus.recorder && !chorus.coupled
      );
    }
    const submergedActive = Boolean(this.depths?.root.visible);
    if (submergedActive) {
      if (!this.underwaterHiddenActive) {
        this.underwaterHiddenActive = true;
        this.prevDrySkyDomeVis = this.skyDome?.mesh ? this.skyDome.mesh.visible : true;
        this.prevDryHorizonPlanetVis = this.horizonPlanetVisual?.root
          ? this.horizonPlanetVisual.root.visible
          : true;
        this.prevDryCloudMeshVis = this.cloudDeckHandle?.mesh
          ? this.cloudDeckHandle.mesh.visible
          : true;
        const strata = this.cloudDeckHandle?.strataMeshes;
        if (strata && this.prevDryCloudStrataVis) {
          this.prevDryCloudStrataVis.length = strata.length;
          for (let i = 0; i < strata.length; i++) {
            this.prevDryCloudStrataVis[i] = strata[i].visible;
          }
        } else if (this.prevDryCloudStrataVis) {
          this.prevDryCloudStrataVis.length = 0;
        }
        this.prevDryReflMeshVis = this.terrainHandle?.reflectionMesh
          ? this.terrainHandle.reflectionMesh.visible
          : true;
      }
      if (this.skyDome?.mesh) this.skyDome.mesh.visible = false;
      if (this.horizonPlanetVisual?.root) this.horizonPlanetVisual.root.visible = false;
      if (this.cloudDeckHandle?.mesh) this.cloudDeckHandle.mesh.visible = false;
      const strata = this.cloudDeckHandle?.strataMeshes;
      if (strata) {
        for (let i = 0; i < strata.length; i++) {
          strata[i].visible = false;
        }
      }
      if (this.terrainHandle?.reflectionMesh) {
        this.terrainHandle.reflectionMesh.visible = false;
      }
    } else if (this.underwaterHiddenActive) {
      this.underwaterHiddenActive = false;
      if (this.skyDome?.mesh) this.skyDome.mesh.visible = this.prevDrySkyDomeVis;
      if (this.horizonPlanetVisual?.root) {
        this.horizonPlanetVisual.root.visible = this.prevDryHorizonPlanetVis;
      }
      if (this.cloudDeckHandle?.mesh) this.cloudDeckHandle.mesh.visible = this.prevDryCloudMeshVis;
      const strata = this.cloudDeckHandle?.strataMeshes;
      if (strata && this.prevDryCloudStrataVis) {
        for (let i = 0; i < strata.length; i++) {
          strata[i].visible = this.prevDryCloudStrataVis[i] ?? true;
        }
      }
      if (this.terrainHandle?.reflectionMesh) {
        this.terrainHandle.reflectionMesh.visible = this.prevDryReflMeshVis;
      }
    }
    if (this.waterfallHandle) {
      const wfWind = sim.flowField.sampleAmbientWindInto(
        this.ambientWindProbePos,
        signals.simTime,
        this.ambientWindScratch
      );
      const wfGrav = simExt.gravity?.system.surfaceGravity ?? 9.80665;
      this.waterfallHandle.update(signals.simTime, wfWind.x, wfWind.z, wfGrav);
    }
    this.skyPhenomena.update(signals.simTime);
    if (this.scenicLandmarks) {
      this.scenicLandmarks.update(signals.simTime, focusPos);
      const cullRegistry = this.scenicLandmarks.group.userData?.cullRegistry as
        | { update?: (camX: number, camY: number, camZ: number) => void }
        | undefined;
      if (cullRegistry && typeof cullRegistry.update === 'function') {
        cullRegistry.update(
          this.scratchCamWorldPos.x,
          this.scratchCamWorldPos.y,
          this.scratchCamWorldPos.z
        );
      }
    }
    if (this.biomePropsHandle) {
      const hidePropsForMeso = !this.extCamActive && playerAgl > 650;
      const propMeshes = this.biomePropsHandle.meshes;
      if (hidePropsForMeso) {
        if (!this.mesoPropsHiddenActive) {
          this.mesoPropsHiddenActive = true;
          if (this.prevMesoPropVis) {
            this.prevMesoPropVis.length = propMeshes.length;
            for (let i = 0; i < propMeshes.length; i++) {
              this.prevMesoPropVis[i] = propMeshes[i].visible;
            }
          }
        }
        for (let i = 0; i < propMeshes.length; i++) {
          propMeshes[i].visible = false;
        }
      } else {
        if (this.mesoPropsHiddenActive) {
          this.mesoPropsHiddenActive = false;
          if (this.prevMesoPropVis) {
            for (let i = 0; i < propMeshes.length; i++) {
              propMeshes[i].visible = this.prevMesoPropVis[i] ?? true;
            }
          }
        }
        this.biomePropsHandle.update(signals.simTime);
      }
    }
    if (this.cloudDeckHandle) {
      this.cloudDeckHandle.update(signals.simTime, focusPos);
    }
    if (this.weatherParticlesHandle) {
      const rainAmt = signals.rainOnGlass ?? player.aero.rainOnGlass ?? this.activeClimate.rainIntensity;
      const dustAmt = signals.dustOnGlass ?? player.aero.dustOnGlass ?? this.activeClimate.dustIntensity;
      this.weatherParticlesHandle.update(signals.simTime, focusPos, focusAgl, focusOverWater, rainAmt, dustAmt);
    }
    if (this.livingEcosystems) {
      const ecoWind = sim.flowField.sampleAmbientWindInto(
        this.ambientWindProbePos,
        signals.simTime,
        this.ambientWindScratch
      );
      const weatherAmt = Math.max(
        signals.rainOnGlass ?? player.aero.rainOnGlass ?? this.activeClimate.rainIntensity,
        signals.dustOnGlass ?? player.aero.dustOnGlass ?? this.activeClimate.dustIntensity
      );
      this.livingEcosystems.update(
        safeDt,
        signals.simTime,
        focusPos.x,
        focusPos.y,
        focusPos.z,
        ecoWind.x,
        ecoWind.z,
        weatherAmt
      );
    }
    if (this.secretSitesVisual) {
      this.secretSitesVisual.update(signals.simTime, focusPos);
      if (typeof sim.getDiscoveredSecrets === 'function') {
        const discovered = sim.getDiscoveredSecrets();
        if (discovered.size !== this.lastDiscoveredSecretCount) {
          this.secretSitesVisual.setDiscoveredMask(discovered);
          this.lastDiscoveredSecretCount = discovered.size;
        }
      }
    }
    if (this.worldInteractionsVisual) {
      let activeInteractableId: string | null = null;
      let activeGrappleAnchorId: string | null = null;
      if (vModeForFrame === 'on_foot') {
        if (typeof sim.getNearestInteractable === 'function') {
          const ni = sim.getNearestInteractable();
          if (ni && ni.found && ni.canInteract && ni.item) {
            activeInteractableId = ni.item.id;
          }
        }
        if (typeof sim.getJourneymanToolState === 'function') {
          const jt = sim.getJourneymanToolState();
          if (jt && jt.grappleAnchorId) {
            activeGrappleAnchorId = jt.grappleAnchorId;
          }
        }
      }
      if (!this.worldInteractWindScratch) {
        this.worldInteractWindScratch = { x: 0, z: 0 };
      }
      const wiWind = sim.flowField.sampleAmbientWindInto(
        this.ambientWindProbePos,
        signals.simTime,
        this.ambientWindScratch
      );
      this.worldInteractWindScratch.x = wiWind.x;
      this.worldInteractWindScratch.z = wiWind.z;
      this.worldInteractionsVisual.update(
        signals.simTime,
        focusPos,
        activeInteractableId,
        activeGrappleAnchorId,
        this.worldInteractWindScratch
      );
    }
    if (this.fallbackFootprintDecals) {
      this.fallbackFootprintDecals.update(safeDt);
    }
    if (this.onFootPilot) {
      if (!this.externalOnFootPilotUpdated) {
        if (vModeForFrame === 'on_foot' && typeof sim.getOnFootState === 'function') {
          const ofs = sim.getOnFootState();
          this.onFootPilot.group.position.set(ofs.pos.x, ofs.pos.y, ofs.pos.z);
          this.onFootPilot.group.rotation.set(0, ofs.yaw, 0);
          this.onFootPilot.group.visible = true;
          this.onFootPilot.setFirstPersonMode(this.firstPersonPilotEnabled);

          const horizSpeed = Math.hypot(ofs.vel.x, ofs.vel.z);
          const isCrouching = Boolean(
            (ofs as { isCrouching?: boolean }).isCrouching ||
              ofs.parkourVerb === 'slide' ||
              ofs.parkourVerb === 'coil_jump'
          );
          if (ofs.wallRunSide !== 0) {
            this.lastFallbackWallRunSide = ofs.wallRunSide;
          }
          const kickSide = ofs.wallRunSide !== 0 ? ofs.wallRunSide : (this.lastFallbackWallRunSide ?? 1);
          let pose: Pilot3DPoseKind = 'standing_idle';
          if (ofs.swimming) pose = 'swimming';
          else if (ofs.parkourVerb === 'skill_roll') pose = 'skill_roll';
          else if (ofs.parkourVerb === 'stumble') pose = 'stumble';
          else if (ofs.parkourVerb === 'wall_kick') {
            pose = kickSide < 0 ? 'wall_run_left' : 'wall_run_right';
          } else if (ofs.parkourVerb === 'horiz_wall_run_l' || ofs.wallRunSide < 0) pose = 'wall_run_left';
          else if (ofs.parkourVerb === 'horiz_wall_run_r' || ofs.wallRunSide > 0) pose = 'wall_run_right';
          else if (ofs.parkourVerb === 'vert_wall_climb') pose = 'wall_climb';
          else if (
            ofs.parkourVerb === 'speed_vault' ||
            ofs.parkourVerb === 'kong_vault' ||
            ofs.parkourVerb === 'thermal_vault'
          ) {
            pose = 'vaulting';
          } else if (ofs.parkourVerb === 'ledge_mantle' || ofs.ledgeGrabActive) pose = 'mantling';
          else if (ofs.parkourVerb === 'vine_swing') pose = 'vine_swing';
          else if (ofs.parkourVerb === 'slide') pose = 'sliding';
          else if (isCrouching) pose = 'crouching';
          else if (
            (ofs.activeTool === 'scanner' ||
              ofs.activeTool === 'repair' ||
              ofs.activeTool === 'grapple' ||
              ofs.activeTool === 'rangefinder') &&
            horizSpeed < 3.5
          ) {
            pose = 'scanning';
          } else if (ofs.wading) pose = 'wading';
          else if (!ofs.grounded) pose = 'airborne_fall';
          else if (ofs.quickTurnTimer > 0.01) pose = 'turn_pivot';
          else if (horizSpeed >= 5.5) pose = 'sprinting';
          else if (horizSpeed >= 3.2) pose = 'jogging';
          else if (horizSpeed >= 0.45) pose = 'walking';

          this.defaultPilotPoseParams.walkPhase = ofs.walkPhase;
          this.defaultPilotPoseParams.breathRateHz = ofs.breathRateHz;
          this.defaultPilotPoseParams.airborne = !ofs.grounded;
          this.defaultPilotPoseParams.crouch = isCrouching ? 0.85 : 0;
          this.defaultPilotPoseParams.tierAccentHex = CRAFT_SPECS[player.tier]?.accentColorHex;
          this.onFootPilot.update(pose, this.defaultPilotPoseParams, safeDt, signals.simTime);
        } else {
          this.onFootPilot.group.visible = false;
        }
      }
      this.externalOnFootPilotUpdated = false;
    }

    // Both the external and fallback pilots have their final pose now.
    if (this.terrainHandle || this.waterHandle || this.speederScene) {
      this.updateContactOccludersForFrame?.(sim, pPos, playerAgl);
    }

    if (this.ridgeWispUniforms) {
      setUniformIfChanged(this.ridgeWispUniforms.uTime, signals.simTime);
      (this.ridgeWispUniforms.uPlayerPos.value as THREE.Vector3).set(focusPos.x, focusPos.y, focusPos.z);
      setUniformIfChanged(
        this.ridgeWispUniforms.uRidgeLift,
        Math.max(0, signals.playerRidgeLift ?? player.aero.ridgeLift ?? 0)
      );
    }

    // 1C. Animate Procedural GLSL Horizon Gas Giant & Interactive Orbiting Gravitational Planetoids
    if (this.horizonPlanetVisual) {
      this.horizonPlanetVisual.planetMesh.rotation.y += dt * this.horizonPlanetVisual.spinSpeed;
      setUniformIfChanged(this.horizonPlanetVisual.planetUniforms.uTime, signals.simTime);
      if (this.horizonPlanetVisual.ringUniforms) {
        setUniformIfChanged(this.horizonPlanetVisual.ringUniforms.uTime, signals.simTime);
      }
    }

    const gravityBodies = simExt.gravity?.bodies;
    if (gravityBodies && this.orbitingPlanetVisuals.length > 0) {
      const globalPull = clamp(signals.playerGravityPull ?? player.aero.gravityWellPull ?? 0, 0, 1);
      const orbitAltFactor = smoothstep(
        karmanAltitudeM * 0.65,
        karmanAltitudeM * 0.85,
        Math.max(this.scratchCamWorldPos.y, pPos.y)
      );
      for (let i = 0; i < this.orbitingPlanetVisuals.length; i++) {
        const vis = this.orbitingPlanetVisuals[i];
        if (vis.orbitLoop && vis.orbitMat) {
          vis.orbitLoop.visible = orbitAltFactor > 0.01;
          vis.orbitMat.opacity = 0.16 * orbitAltFactor;
        }
        let body: OrbitingBodyRuntime | undefined =
          i < gravityBodies.length && gravityBodies[i].id === vis.bodyId
            ? gravityBodies[i]
            : undefined;
        if (!body) {
          for (let j = 0; j < gravityBodies.length; j++) {
            if (gravityBodies[j].id === vis.bodyId) {
              body = gravityBodies[j];
              break;
            }
          }
        }
        if (!body) continue;

        vis.root.position.set(body.pos.x, body.pos.y, body.pos.z);
        vis.planetMesh.rotation.y += dt * vis.spinSpeed;

        vis.planetUniforms.uTime.value = signals.simTime;
        (vis.planetUniforms.uPlanetCenter.value as THREE.Vector3).set(
          body.pos.x,
          body.pos.y,
          body.pos.z
        );
        if (vis.ringUniforms) {
          vis.ringUniforms.uTime.value = signals.simTime;
          (vis.ringUniforms.uPlanetCenter.value as THREE.Vector3).set(
            body.pos.x,
            body.pos.y,
            body.pos.z
          );
        }

        // Whisper-delicate (~0.16) at distance, swelling gracefully to crisp luminous Gold (~0.48) near periapsis!
        const dx = pPos.x - body.pos.x;
        const dy = pPos.y - body.pos.y;
        const dz = pPos.z - body.pos.z;
        const distToBody = Math.hypot(dx, dy, dz);
        const zoneProximity =
          1 - smoothstep(vis.periapsisShellRadius * 0.9, vis.periapsisShellRadius * 2.1, distToBody);
        const isSlingshotTarget =
          player.aero.dominantBodyName === body.name || zoneProximity > 0.25;
        const bodySlingshotPulse = isSlingshotTarget ? slingshotPulse : 0;
        const shellGold = clamp(
          Math.max(bodySlingshotPulse, zoneProximity * 0.85 + globalPull * zoneProximity * 0.35),
          0,
          1
        );
        const shellPull = clamp(
          Math.max(globalPull * (0.35 + 0.65 * zoneProximity), zoneProximity * 0.75),
          0,
          1
        );

        const markerFade = Math.max(orbitAltFactor, zoneProximity);
        if (vis.shellMesh) {
          vis.shellMesh.visible = markerFade > 0.01;
        }
        if (vis.shellUniforms.uVisibility) {
          vis.shellUniforms.uVisibility.value = markerFade;
        }
        vis.shellUniforms.uTime.value = signals.simTime;
        vis.shellUniforms.uBeat.value = signals.beatPhase;
        vis.shellUniforms.uSlingshotIntensity.value = shellGold;
        vis.shellUniforms.uGravityPull.value = shellPull;

        // Equatorial Periapsis Slingshot Target Ring glows Cyan -> luminous Gold ONLY for the approached/slung moon!
        vis.periapsisRingMesh.visible = markerFade > 0.01;
        vis.periapsisRingMesh.rotation.z = signals.simTime * 0.14;
        const ringHot = clamp(Math.max(bodySlingshotPulse, zoneProximity), 0, 1);
        vis.periapsisRingMat.color
          .setHex(COLOR_CYAN)
          .lerp(this.scratchColorA.setHex(COLOR_GOLD), ringHot);
        vis.periapsisRingMat.opacity =
          clamp(
            0.16 + zoneProximity * 0.34 + bodySlingshotPulse * 0.32,
            0.14,
            0.78
          ) * markerFade;
      }

      // Position & animate Tidal Zero-G Saddle Shimmer Ring ONLY at a physically verified terrain-clear micro-G saddle!
      if (this.tidalSaddleGroup && this.tidalSaddleRingMat && simExt.gravity) {
        const probe = simExt.gravity.findTidalSaddle(
          this.tidalSaddleProbe,
          105,
          simExt.terrain,
          pPos.x,
          pPos.y,
          pPos.z
        );
        const playerSaddle = clamp(
          signals.playerTidalSaddle ?? player.aero.tidalSaddleFactor ?? 0,
          0,
          1
        );
        const targetOpacity =
          probe.found && probe.factor > 0.25
            ? clamp(probe.factor * 0.38 + playerSaddle * 0.36, 0.08, 0.76)
            : 0;

        if (probe.found && probe.factor > 0.25) {
          if (!this.tidalSaddleHasPos) {
            this.tidalSaddleGroup.position.set(probe.x, probe.y, probe.z);
            this.tidalSaddleHasPos = true;
          } else {
            const cur = this.tidalSaddleGroup.position;
            const jumpDist = Math.hypot(probe.x - cur.x, probe.y - cur.y, probe.z - cur.z);
            if (jumpDist > 75) {
              // Smoothly fade completely invisible BEFORE relocating to another moon's L1 pocket (zero visible teleports!)
              this.tidalSaddleVisOpacity = Math.max(0, this.tidalSaddleVisOpacity - dt * 2.6);
              if (this.tidalSaddleVisOpacity <= 0.01) {
                this.tidalSaddleVisOpacity = 0;
                cur.set(probe.x, probe.y, probe.z);
              }
            } else {
              const followAlpha = 1 - Math.exp(-dt * 8.0);
              cur.set(
                cur.x + (probe.x - cur.x) * followAlpha,
                cur.y + (probe.y - cur.y) * followAlpha,
                cur.z + (probe.z - cur.z) * followAlpha
              );
              const opAlpha = 1 - Math.exp(-dt * 6.0);
              this.tidalSaddleVisOpacity += (targetOpacity - this.tidalSaddleVisOpacity) * opAlpha;
            }
          }
          const tint = clamp(playerSaddle * 0.75 + probe.binaryStrength * 0.35, 0, 1);
          this.tidalSaddleRingMat.color
            .setHex(0x9b5de5)
            .lerp(this.scratchColorA.setHex(COLOR_CYAN), tint);
        } else {
          this.tidalSaddleVisOpacity = Math.max(0, this.tidalSaddleVisOpacity - dt * 2.6);
          if (this.tidalSaddleVisOpacity <= 0.01) {
            this.tidalSaddleVisOpacity = 0;
            this.tidalSaddleHasPos = false;
          }
        }

        if (this.tidalSaddleVisOpacity > 0.015) {
          this.tidalSaddleGroup.visible = true;
          this.tidalSaddleGroup.rotation.y = signals.simTime * 0.55;
          this.tidalSaddleGroup.rotation.z = Math.sin(signals.simTime * 0.9) * 0.28;
          this.tidalSaddleRingMat.opacity = this.tidalSaddleVisOpacity;
        } else {
          this.tidalSaddleGroup.visible = false;
        }
      }
    }

    // 2. Animate Iridescent Disco Dance-Floor Shear Layers & Volumetric Mirror-Ball Thermals
    for (const s of this.shearMeshes) {
      setUniformIfChanged(s.uniforms.uTime, signals.simTime);
      setUniformIfChanged(s.uniforms.uBeat, signals.beatPhase);
      (s.uniforms.uPlayerPos.value as THREE.Vector3).set(pPos.x, pPos.y, pPos.z);
    }

    const thermalBloomActive =
      sim.flowField.weatherDirective.kind === 'thermal_bloom' &&
      signals.simTime < sim.flowField.weatherDirective.expiresAt;
    const thermalBloomMult = thermalBloomActive
      ? 1 + 0.65 * sim.flowField.weatherDirective.intensity
      : 1.0;

    for (const tv of this.thermalVisuals) {
      setUniformIfChanged(tv.uniforms.uTime, signals.simTime);
      tv.mesh.rotation.y += dt * tv.spinSpeed;
    }
    if (this.thermalDiamondUniforms) {
      setUniformIfChanged(this.thermalDiamondUniforms.uTime, signals.simTime);
      setUniformIfChanged(this.thermalDiamondUniforms.uBloomMult, thermalBloomMult);
    }

    // 3. Animate Sequential Calibration Gates + Pulsing Lead-In Tunnel Rings
    const rings = sim.encounter.calibrationRings;
    let activeGateIdx = -1;
    for (let i = 0; i < rings.length; i++) {
      if (!rings[i].passed) {
        activeGateIdx = i;
        break;
      }
    }

    const beatKick = Math.pow(1 - signals.beatPhase, 2.8);
    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      const gv = this.gateVisuals.get(ring.id);
      if (!gv) continue;

      const isActive = i === activeGateIdx;
      const isFuture = !ring.passed && activeGateIdx >= 0 && i > activeGateIdx;

      if (ring.passed) {
        gv.passFade = Math.min(1, gv.passFade + dt * 2.5);
        gv.innerSpinGroup.rotation.z += dt * 0.18;

        // Smoothly fade passed gates to serene whisper-faint warm Gold
        this.scratchColorA.setHex(COLOR_GOLD);
        gv.primaryMat.color.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.primaryMat.emissive.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.primaryMat.emissiveIntensity = 0.25;
        gv.primaryMat.opacity = 0.08;

        gv.accentMat.color.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.accentMat.emissive.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.accentMat.emissiveIntensity = 0.22;
        gv.accentMat.opacity = 0.08;

        gv.wingTabMat.color.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.wingTabMat.emissive.lerp(this.scratchColorA, Math.min(1, dt * 6));
        gv.wingTabMat.emissiveIntensity = 0.26;
        gv.wingTabMat.opacity = 0.10;

        gv.outerChromeMat.opacity = 0.07;
        gv.root.scale.setScalar(1.0 - gv.passFade * 0.10);

        if (gv.mirrorBallGroup) {
          const shrink = Math.max(0, 1 - gv.passFade * 1.35);
          gv.mirrorBallGroup.scale.setScalar(shrink);
          gv.mirrorBallGroup.visible = shrink > 0.01;
        }
      } else if (isActive) {
        gv.passFade = 0;
        gv.innerSpinGroup.rotation.z += dt * 0.55;

        const basePrimaryHex = gv.isDiscTarget || gv.kind === 'soar' ? COLOR_GOLD : COLOR_CYAN;
        const baseAccentHex =
          gv.isDiscTarget || gv.kind === 'soar'
            ? COLOR_CYAN
            : gv.kind === 'bank' || gv.kind === 'ridge'
              ? COLOR_GOLD
              : COLOR_CYAN;
        const baseTabHex = gv.kind === 'bank' ? COLOR_GOLD : basePrimaryHex;
        const pulseMix = clamp(0.18 + 0.34 * (0.5 + 0.5 * Math.sin(signals.simTime * 3.2)) + beatKick * 0.28, 0, 0.72);

        // Whisper-thin outer perimeter arcs stay sleek & understated (opacity <= 0.20)
        gv.primaryMat.color.setHex(basePrimaryHex);
        gv.primaryMat.emissive.setHex(basePrimaryHex);
        gv.primaryMat.emissiveIntensity = 0.44 + beatKick * 0.12;
        gv.primaryMat.opacity = 0.18;

        gv.accentMat.color.setHex(baseAccentHex);
        gv.accentMat.emissive.setHex(baseAccentHex);
        gv.accentMat.emissiveIntensity = 0.46 + beatKick * 0.14;
        gv.accentMat.opacity = 0.20 + beatKick * 0.04;

        // Subtle gold/cyan directional pulse strictly on the 4 slim outer corner chevron brackets (opacity <= 0.28!)
        this.scratchColorA.setHex(baseTabHex);
        this.scratchColorB.setHex(baseTabHex === COLOR_GOLD ? COLOR_CYAN : COLOR_GOLD);
        this.scratchColorA.lerp(this.scratchColorB, pulseMix * 0.42);
        gv.wingTabMat.color.copy(this.scratchColorA);
        gv.wingTabMat.emissive.copy(this.scratchColorA);
        gv.wingTabMat.emissiveIntensity = 0.56 + beatKick * 0.18;
        gv.wingTabMat.opacity = clamp(0.22 + beatKick * 0.06, 0.20, 0.28);

        gv.outerChromeMat.opacity = 0.18;
        gv.root.scale.setScalar(1.0 + Math.sin(signals.simTime * 2.6) * 0.010);

        if (gv.mirrorBallGroup && gv.mirrorBallMat && gv.mirrorOrbitMat) {
          gv.mirrorBallGroup.visible = true;
          gv.mirrorBallGroup.scale.setScalar(1.0 + beatKick * 0.05);
          gv.mirrorBallGroup.rotation.y += dt * 1.85;
          gv.mirrorBallGroup.rotation.x = Math.sin(signals.simTime * 1.65) * 0.24;
          gv.mirrorBallMat.emissiveIntensity = 1.25 + beatKick * 0.75;
          gv.mirrorBallMat.opacity = 0.94;
          gv.mirrorOrbitMat.opacity = 0.42 + beatKick * 0.16;
        }
      } else if (isFuture) {
        // Ultra-subtle future frames so only the active gate draws focus and vistas stay crystal clear
        gv.innerSpinGroup.rotation.z += dt * 0.18;
        gv.primaryMat.emissiveIntensity = 0.24;
        gv.primaryMat.opacity = 0.08;
        gv.accentMat.emissiveIntensity = 0.22;
        gv.accentMat.opacity = 0.09;
        gv.wingTabMat.emissiveIntensity = 0.26;
        gv.wingTabMat.opacity = 0.12;
        gv.outerChromeMat.opacity = 0.08;
        gv.root.scale.setScalar(0.95);

        if (gv.mirrorBallGroup && gv.mirrorBallMat && gv.mirrorOrbitMat) {
          gv.mirrorBallGroup.visible = true;
          gv.mirrorBallGroup.scale.setScalar(0.82);
          gv.mirrorBallGroup.rotation.y += dt * 0.45;
          gv.mirrorBallMat.emissiveIntensity = 0.28;
          gv.mirrorBallMat.opacity = 0.26;
          gv.mirrorOrbitMat.opacity = 0.16;
        }
      }
    }

    // Whisper-subtle outer corner-bracket approach pulses ahead of the active gate (strictly hidden when close to windshield!)
    const activeGate = activeGateIdx >= 0 ? this.gateVisuals.get(rings[activeGateIdx].id) : undefined;
    if (activeGate) {
      const leadHex = activeGate.isDiscTarget || activeGate.kind === 'soar' ? COLOR_GOLD : COLOR_CYAN;
      const distScale = activeGate.radius / 34;
      for (let i = 0; i < LEAD_IN_RING_COUNT; i++) {
        const lr = this.leadInRings[i];
        const dist = (38 + i * 44) * distScale;
        const lx = activeGate.pos.x + activeGate.normal.x * dist;
        const ly = activeGate.pos.y + activeGate.normal.y * dist;
        const lz = activeGate.pos.z + activeGate.normal.z * dist;
        const distFromPlayer = Math.hypot(lx - pPos.x, ly - pPos.y, lz - pPos.z);

        // Fade out completely within 75m of cockpit so foreground vistas are NEVER obstructed!
        const nearClear = smoothstep(55, 110, distFromPlayer);
        if (nearClear <= 0.02) {
          lr.group.visible = false;
          continue;
        }

        lr.group.visible = true;
        lr.group.position.set(lx, ly, lz);
        lr.group.quaternion.copy(activeGate.baseQuat);
        lr.group.scale.setScalar(activeGate.radius * (1.03 + i * 0.055));

        const wave = Math.pow(0.5 + 0.5 * Math.cos(signals.simTime * 4.8 + i * 1.45), 3.0);
        lr.mat.color.setHex(leadHex);
        lr.mat.opacity = clamp((0.03 + wave * 0.10 + beatKick * 0.03) * nearClear * (1 - i * 0.18), 0.0, 0.16);
      }
    } else {
      for (let i = 0; i < LEAD_IN_RING_COUNT; i++) {
        this.leadInRings[i].group.visible = false;
      }
    }

    // 4. Animate Skylab 1979 Reentry Silhouette
    if (this.skylabGroup && sim.encounter.skylabActive) {
      const along = 300 + sim.flowField.skylabProgress * 2600;
      this.skylabGroup.position.set(
        sim.flowField.skylabOrigin.x + sim.flowField.skylabDir.x * along,
        sim.flowField.skylabOrigin.y + sim.flowField.skylabDir.y * along,
        sim.flowField.skylabOrigin.z + sim.flowField.skylabDir.z * along
      );
      this.skylabGroup.rotation.x += dt * 0.9;
    }

    // 5. Update Rival Retro-UFO Meshes, Spinning Disco Rim Lights, Plasma Plumes & UV-White Threat Strobes
    for (const enemy of sim.aircraft) {
      if (enemy.isPlayer) continue;
      const vis = this.rivalVisuals.get(enemy.id);
      if (!vis) continue;
      this.lerpVec3Into(this.scratchEntityPos, enemy.prevPos, enemy.pos, alphaInterp);
      this.slerpQuatInto(this.scratchEntityQuat, enemy.prevQuat, enemy.quat, alphaInterp);
      const ePos = this.scratchEntityPos;
      const eQuat = this.scratchEntityQuat;
      vis.group.position.set(ePos.x, ePos.y, ePos.z);
      vis.group.quaternion.set(eQuat.x, eQuat.y, eQuat.z, eQuat.w);
      // Subtle distance presence scale so multi-part retro-UFO silhouettes read crisply at 180-520m dueling range
      const distToPlayer = Math.hypot(ePos.x - pPos.x, ePos.y - pPos.y, ePos.z - pPos.z);
      vis.group.scale.setScalar(1 + clamp((distToPlayer - 140) / 520, 0, 0.45));

      let spinRate = 3.8;
      if (enemy.decohered) {
        spinRate = 0.6;
      } else {
        switch (enemy.tier) {
          case 'sol_drifter':
            spinRate = 5.2;
            break;
          case 'velvet_saucer':
            spinRate = 3.8;
            break;
          case 'stardust':
            spinRate = 3.8;
            break;
          case 'chronos_dart':
            spinRate = 6.4;
            break;
          default:
            assertNever(enemy.tier, 'WorldRenderer.render.rivalSpinRate');
        }
      }
      if (vis.spinPart) {
        switch (enemy.tier) {
          case 'sol_drifter':
          case 'chronos_dart':
            vis.spinPart.rotation.z += dt * spinRate;
            break;
          case 'velvet_saucer':
          case 'stardust':
            vis.spinPart.rotation.y += dt * spinRate;
            break;
          default:
            assertNever(enemy.tier, 'WorldRenderer.render.rivalSpinAxis');
        }
      }
      if (vis.counterSpinPart) {
        vis.counterSpinPart.rotation.y -= dt * (spinRate * 0.72);
      }

      // Chasing disco rim lights synchronized to musical beat (never UV-white)
      for (let i = 0; i < vis.rimLightMats.length; i++) {
        const chase = 0.5 + 0.5 * Math.sin(signals.simTime * 11.0 + i * 2.094);
        vis.rimLightMats[i].opacity = enemy.decohered
          ? 0.18
          : clamp(0.42 + chase * 0.34 + beatKick * 0.16, 0.2, 0.82);
      }

      // A fast glide and an active burn should read differently in the mirror.
      const thrustNorm = drivePlume(enemy);
      if (vis.exteriorRig) {
        const rigThrottle = enemy.decohered ? 0 : clamp(thrustNorm, 0, 1);
        vis.exteriorRig.setThrottle?.(rigThrottle);
        vis.exteriorRig.setControlSurfaces?.(
          enemy.decohered ? 0 : clamp(enemy.controls?.pitch ?? 0, -1, 1),
          enemy.decohered ? 0 : clamp(enemy.controls?.roll ?? 0, -1, 1),
          enemy.decohered ? 0 : clamp(enemy.controls?.yaw ?? 0, -1, 1)
        );
        vis.exteriorRig.update(enemy.decohered ? dt * 0.16 : dt, signals.simTime, rigThrottle);
      }
      for (const pUni of vis.plumeUniforms) {
        pUni.uTime.value = signals.simTime;
        pUni.uThrust.value = thrustNorm;
      }
      const flicker = 0.92 + 0.08 * Math.sin(signals.simTime * 42.0);
      for (let i = 0; i < vis.plumes.length; i++) {
        const rBase = vis.basePlumeRadii[i];
        const lBase = vis.basePlumeLengths[i];
        const plume = vis.plumes[i];
        plume.visible = thrustNorm > 0.01;
        if (!plume.visible) continue;
        const width = rBase * (0.4 + thrustNorm * 0.36);
        plume.scale.set(
          width,
          width,
          lBase * thrustNorm * flicker
        );
      }

      // UV-White strobe lights up ONLY when rival is actively locking onto you or firing!
      const isThreatening =
        !enemy.decohered && (enemy.lockedTargetId === player.id || enemy.discCooldown > 0.28);
      if (isThreatening) {
        const strobeWave = 0.5 + 0.5 * Math.sin(signals.simTime * 34);
        vis.strobeMat.opacity = 0.25 + 0.60 * strobeWave;
        vis.strobeHalo.scale.setScalar(1.0 + strobeWave * 0.14);
      } else {
        vis.strobeMat.opacity = 0.0;
      }
    }

    // 6. Update Fluid-Advected Harmonic Disc Projectiles & Curved Ribbon Trails (zero per-frame allocs!)
    this.activeDiscIds.clear();
    for (const disc of sim.projectiles) {
      this.activeDiscIds.add(disc.id);
      let vis = this.discVisuals.get(disc.id);
      if (!vis) {
        const matKey: 'gold' | 'cyan' | 'uv' = disc.overdrive
          ? 'gold'
          : disc.ownerId === player.id
            ? 'cyan'
            : 'uv';

        const pooled = this.discVisualPool.pop();
        if (!pooled) {
          continue;
        }
        vis = pooled;
        if (vis.matKey !== matKey) {
          vis.torus.material = this.discMats[matKey];
          vis.inner.material = this.discInnerMats[matKey];
          vis.trailLine.material = this.discTrailMats[matKey];
          vis.matKey = matKey;
        }
        vis.torus.scale.setScalar(disc.radius);
        vis.inner.scale.setScalar(disc.radius);
        vis.group.rotation.y = 0;
        vis.group.visible = true;
        vis.trailLine.visible = true;
        vis.trailGeo.setDrawRange(0, 0);
        if (vis.group.parent !== this.dynamicGroup) this.dynamicGroup.add(vis.group);
        if (vis.trailLine.parent !== this.dynamicGroup) this.dynamicGroup.add(vis.trailLine);
        this.discVisuals.set(disc.id, vis);
      }

      this.lerpVec3Into(this.scratchEntityPos, disc.prevPos, disc.pos, alphaInterp);
      const dPos = this.scratchEntityPos;
      vis.group.position.set(dPos.x, dPos.y, dPos.z);
      vis.group.rotation.y += dt * disc.spinRate * 0.4;
      vis.group.rotation.z = clamp(disc.spinAxis.x * 0.45, -0.45, 0.45) + Math.sin(signals.simTime * 12) * 0.12;
      const discPulse = 1 + (disc.overdrive ? 0.14 : 0.06) * Math.sin(signals.simTime * 28);
      vis.group.scale.setScalar(discPulse);

      const arr = vis.trailPosArr;
      const trailLen = Math.min(disc.trail.length, MAX_DISC_TRAIL_PTS - 1);
      const startIdx = disc.trail.length - trailLen;
      let count = 0;
      for (let i = startIdx; i < disc.trail.length; i++) {
        const pt = disc.trail[i];
        const o = count * 3;
        arr[o] = pt.x;
        arr[o + 1] = pt.y;
        arr[o + 2] = pt.z;
        count++;
      }
      const o = count * 3;
      arr[o] = dPos.x;
      arr[o + 1] = dPos.y;
      arr[o + 2] = dPos.z;
      count++;

      vis.trailGeo.setDrawRange(0, count);
      (vis.trailGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }

    if (this.discVisuals.size > this.activeDiscIds.size) {
      for (const [id, vis] of this.discVisuals.entries()) {
        if (!this.activeDiscIds.has(id)) {
          vis.group.visible = false;
          vis.trailLine.visible = false;
          vis.trailGeo.setDrawRange(0, 0);
          this.discVisualPool.push(vis);
          this.discVisuals.delete(id);
        }
      }
    }

    // 7. Spawn & Animate Pooled Harmonic Disc Hit-Burst, Water-Skip Foam Spray, Terrain Scrape & Slingshot Flashes
    const hitBurstPos = signals.hitBurstPos ?? null;
    // The same signal carries terrain contact and projectile hits. Use the
    // physical contact for a local scrape, even on a cliff above water.
    // Retain a separate effect for remote, confirmed or target hits.
    const scrape = signals.recentTerrainScrape && !signals.recentDiscHitRing && !signals.recentHitConfirm &&
      hitBurstPos && Math.hypot(hitBurstPos.x - pPos.x, hitBurstPos.y - pPos.y, hitBurstPos.z - pPos.z) < player.wingspan
      ? hitBurstPos : null;
    if (hitBurstPos && Math.abs(signals.simTime - this.lastBurstSimTime) > 1e-6) {
      // Consume the shared position even when a surface effect owns it.
      // A render between physics ticks can retain it without the edge flags.
      this.lastBurstSimTime = signals.simTime;
      if (!scrape && !signals.recentWaterSplash) {
        this.spawnHitBurst(hitBurstPos, signals.recentDiscHitRing ? 'ring_target' : 'disc_hit');
      }
    }
    if (signals.recentWaterSplash && Math.abs(signals.simTime - this.lastWaterSplashTime) > 1e-6) {
      this.lastWaterSplashTime = signals.simTime;
      const splashY = waterY > -900 ? waterY : pPos.y - 1.5;
      this.scratchVecA.set(pPos.x, splashY + 1.2, pPos.z);
      this.spawnHitBurst(this.scratchVecA, 'water_splash');
    } else if (
      signals.recentTerrainScrape &&
      (!overWater || scrape) &&
      Math.abs(signals.simTime - this.lastScrapeBurstTime) > 1e-6
    ) {
      this.lastScrapeBurstTime = signals.simTime;
      if (scrape) {
        this.spawnHitBurst(scrape, 'terrain_scrape');
      } else {
        const groundY = simExt.terrain ? simExt.terrain.heightAt(pPos.x, pPos.z) : pPos.y - 2.0;
        this.scratchVecA.set(pPos.x, groundY + 1.8, pPos.z);
        this.spawnHitBurst(this.scratchVecA, 'terrain_scrape');
      }
    }
    if (signals.recentSlingshot && Math.abs(signals.simTime - this.lastSlingshotBurstTime) > 1e-6) {
      this.lastSlingshotBurstTime = signals.simTime;
      this.scratchVecA
        .set(0, 0, -18)
        .applyQuaternion(this.playerAnchor.quaternion)
        .add(this.playerAnchor.position);
      this.spawnHitBurst(this.scratchVecA, 'slingshot');
    }
    this.updateHitBursts(dt, signals.simTime);

    // 8. Update Dewpoint Wing/LEX Vapor Cones, Tip Ribbons & Ground-Effect Downwash Surface Wakes
    this.updateWingtipCondensation(player, pPos, pQuat, dt, signals.simTime);
    const inAircraftAeroMode = vModeForFrame === 'aircraft';
    if (!inAircraftAeroMode) {
      if (!this.aeroSurfaceWakeSuppressed) {
        this.aeroSurfaceWakeSuppressed = true;
        if (typeof this.aeroVisuals.reset === 'function') {
          this.aeroVisuals.reset();
        }
      }
      if (this.aeroVisuals.surfaceWakeGroup) {
        this.aeroVisuals.surfaceWakeGroup.visible = false;
      }
    } else if (this.aeroSurfaceWakeSuppressed) {
      this.aeroSurfaceWakeSuppressed = false;
      if (this.aeroVisuals.surfaceWakeGroup) {
        this.aeroVisuals.surfaceWakeGroup.visible = true;
      }
    }
    const wakeGroundY = simExt.terrain
      ? simExt.terrain.heightAt(pPos.x, pPos.z)
      : pPos.y - (player.aero.agl ?? 200);
    const wakeSurfaceY = inAircraftAeroMode
      ? Math.max(wakeGroundY, waterY > -900 ? waterY : -9999)
      : Number.NaN;
    this.aeroVisualHints.timingGrade = timingGrade;
    this.aeroVisualHints.reentryHeatFactor = player.aero.reentryHeatFactor;
    this.aeroVisualHints.worldVolcanicFactor = player.aero.worldVolcanicFactor;
    this.aeroVisualHints.worldAuroraFactor = player.aero.worldAuroraFactor;
    this.aeroVisuals.update(
      player,
      pPos,
      pQuat,
      wakeSurfaceY,
      this.sunDir,
      this.sunLight.color,
      dt,
      this.aeroVisualHints,
      inAircraftAeroMode ? (spaceTel?.maxQ?.condensationCollar ?? 0) : 0
    );
    if (!inAircraftAeroMode) {
      this.syncVisorAndStreaksVisibility();
    }

    // 9. Update Biot-Savart Twisted Neon Wake Vortices & Crow Rings
    this.updateVortexVisuals(sim, player, signals.simTime);

    // 10. Update Local Laminar Probe Streamline Ring around Player Canopy
    this.updateLocalProbeStreamlines(player, signals);

    // 11. Update Resonance Lock Harmonic Tether Beam
    if (player.lockedTargetId && player.lockProgress > 0.05) {
      let target: AircraftState | undefined;
      for (let i = 0; i < sim.aircraft.length; i++) {
        if (sim.aircraft[i].id === player.lockedTargetId) {
          target = sim.aircraft[i];
          break;
        }
      }
      if (target) {
        const posAttr = this.lockBeamLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, pPos.x, pPos.y - 0.6, pPos.z);
        posAttr.setXYZ(1, target.pos.x, target.pos.y, target.pos.z);
        posAttr.needsUpdate = true;
        this.lockBeamLine.visible = true;
        this.lockBeamMat.opacity = 0.25 + player.lockProgress * 0.65;
        this.lockBeamMat.color.setHex(
          player.aero.laminarFlowScore > 0.78 ? COLOR_GOLD : COLOR_CYAN
        );
      } else {
        this.lockBeamLine.visible = false;
        this.lockBeamMat.opacity = 0;
      }
    } else {
      this.lockBeamLine.visible = false;
      this.lockBeamMat.opacity = 0;
    }

    // 12. 3-Slot Staggered Offscreen RT Scheduler (`sunShadow` / `mirrorRT` / `planarReflRT`):
    // NEVER stacks planarReflRT with sunShadow or mirrorRT on the same frame!
    // Exterior mode activates the real single-sun dual-cascade ±18m near-CSM (3.5 cm texels, intensity=0).
    const isNearCascade = !this.cockpitVisible && !aboveKarmanVacuum;
    if (isNearCascade && this.cockpitSunLightMode !== 'near_cascade') {
      this.setCockpitSunLightMode('near_cascade');
    }
    const needsInitialShadow =
      (!aboveKarmanVacuum && this.sunLight.shadow.map === null) ||
      (this.cockpitVisible &&
        this.cockpitSunLight !== null &&
        this.cockpitSunLight.shadow.map === null);

    const planarTierCfg = getPlanarReflectionTierConfig(activeTier);
    const planarMaxAgl = planarTierCfg.maxAglM;
    const planarKarmanBlocked =
      aboveKarmanVacuum ||
      Math.max(this.scratchCamWorldPos.y, pPos.y) > karmanAltitudeM * 0.85;
    const planarFade = Number.isFinite(planarMaxAgl)
      ? 1 - smoothstep(Math.max(0, planarMaxAgl - 40), planarMaxAgl, focusAgl)
      : 1;
    this.lastPlanarFade =
      planarTierCfg.enabled && hasWaterInWorld && !cameraSubmerged && !planarKarmanBlocked
        ? planarFade
        : 0;
    const planarEligible =
      Boolean(this.planarReflection) &&
      planarTierCfg.enabled &&
      hasWaterInWorld &&
      !cameraSubmerged &&
      !planarKarmanBlocked &&
      focusAgl <= planarMaxAgl;

    const frameIdx = this.renderFrameIndex ?? 0;
    this.renderFrameIndex = frameIdx + 1;
    let ranPlanarThisFrame = false;
    const reservePlanarSlot =
      planarEligible &&
      !needsInitialShadow &&
      (this.lastRtSlot === 'mirrorRT' ||
        (!this.cockpitVisible && this.lastRtSlot === 'sunShadow'));
    if (this.planarReflection && reservePlanarSlot) {
      const opts = this.ensurePlanarRenderOpts();
      opts.renderer = this.renderer;
      opts.scene = this.scene;
      opts.camera = this.camera;
      opts.tier = activeTier;
      opts.frameIndex = frameIdx;
      opts.waterLevel = meanWaterLevel;
      opts.aglM = focusAgl;
      opts.hasWater = hasWaterInWorld && !planarKarmanBlocked && focusAgl <= planarMaxAgl;
      opts.submerged = cameraSubmerged;
      opts.aboveKarmanVacuum = aboveKarmanVacuum;
      opts.otherRtRanThisFrame = false;
      opts.sunShadowRanThisFrame = false;
      opts.mirrorRtRanThisFrame = false;
      opts.onBeforeRender = this.planarOnBeforeRenderFn ?? undefined;
      opts.onAfterRender = this.planarOnAfterRenderFn ?? undefined;
      ranPlanarThisFrame = this.planarReflection.renderIfDue(opts);
    } else if (this.planarReflection && !planarEligible) {
      // Ensure PERF releases RT and disabled states clear uHasPlanarReflection cleanly (zero heap allocs).
      const opts = this.ensurePlanarRenderOpts();
      opts.renderer = this.renderer;
      opts.scene = this.scene;
      opts.camera = this.camera;
      opts.tier = activeTier;
      opts.frameIndex = frameIdx;
      opts.waterLevel = meanWaterLevel;
      opts.aglM = focusAgl;
      opts.hasWater = hasWaterInWorld && !planarKarmanBlocked && focusAgl <= planarMaxAgl;
      opts.submerged = cameraSubmerged;
      opts.aboveKarmanVacuum = aboveKarmanVacuum;
      opts.otherRtRanThisFrame = true;
      opts.sunShadowRanThisFrame = false;
      opts.mirrorRtRanThisFrame = false;
      opts.onBeforeRender = undefined;
      opts.onAfterRender = undefined;
      this.planarReflection.renderIfDue(opts);
    }

    const mirrorCadenceUnblocked =
      !ranPlanarThisFrame &&
      !needsInitialShadow &&
      (!shadowNeedsUpdate ||
        this.frameGovernor.shadowRefreshEveryNFrames <= 1 ||
        !this.mirrorHasRendered);
    const mirrorDue = !this.mirrorHasRendered || this.mirrorFrameCounter === 0;
    if (mirrorCadenceUnblocked) {
      this.mirrorFrameCounter = (this.mirrorFrameCounter + 1) & 1;
    }
    if (this.mirrorPlasmaUniforms) {
      this.mirrorPlasmaUniforms.uReentryVeil.value = smoothstep(0.32, 0.78, reentryHeat);
      this.mirrorPlasmaUniforms.uReentryTime.value = signals.simTime;
    }
    let ranMirrorThisFrame = false;
    if (this.cockpitVisible && mirrorCadenceUnblocked && mirrorDue) {
      const fov = player.flight?.chorus ? 46 : 58;
      if (this.mirrorCamera.fov !== fov) {
        this.mirrorCamera.fov = fov;
        this.mirrorCamera.updateProjectionMatrix();
      }
      const prevTarget = this.renderer.getRenderTarget();
      const prevCockpitVisible = this.activeCockpit.root.visible;
      const prevVisorVisible = this.helmetVisor?.root.visible ?? false;
      const prevPlasmaVisible = this.reentryPlasma?.root
        ? this.reentryPlasma.root.visible
        : false;
      const prevProbeVisible = this.probeLines.visible;
      const prevShadowNeedsUpdate = this.renderer.shadowMap.needsUpdate;
      const prevWeatherVisible = this.weatherParticlesHandle
        ? this.weatherParticlesHandle.mesh.visible
        : false;
      const prevWaterVisible = this.waterHandle?.mesh ? this.waterHandle.mesh.visible : false;
      const prevCloudVisible = this.cloudDeckHandle?.mesh ? this.cloudDeckHandle.mesh.visible : false;
      const cloudStrata = this.cloudDeckHandle?.strataMeshes;
      const prevScenicVisible = this.scenicLandmarks?.group ? this.scenicLandmarks.group.visible : false;
      const prevSecretVisible = this.secretSitesVisual?.group ? this.secretSitesVisual.group.visible : false;
      const prevWorldInteractVisible = this.worldInteractionsVisual?.group
        ? this.worldInteractionsVisual.group.visible
        : false;
      const prevLivingEcoVisible = this.livingEcosystems?.group
        ? this.livingEcosystems.group.visible
        : false;
      const prevRidgeWispsVisible = this.ridgeWispsMesh ? this.ridgeWispsMesh.visible : false;
      const prevThermalDiamondsVisible = this.thermalDiamondsMesh
        ? this.thermalDiamondsMesh.visible
        : false;
      const prevSkyPhenomenaVisible = this.skyPhenomena?.root
        ? this.skyPhenomena.root.visible
        : false;
      const prevWaterfallVisible = this.waterfallHandle?.group
        ? this.waterfallHandle.group.visible
        : false;
      const thermalVisuals = this.thermalVisuals;
      const speederRoot = this.speederScene?.root ?? null;
      const prevSpeederRootVisible = speederRoot ? speederRoot.visible : false;
      const speederParkourGroup = this.speederScene?.getParkourMeshes?.()?.group ?? null;
      const prevSpeederParkourVisible = speederParkourGroup ? speederParkourGroup.visible : false;
      const speederEcoGroup = this.speederScene?.getLivingEcosystems?.()?.group ?? null;
      const prevSpeederEcoVisible = speederEcoGroup ? speederEcoGroup.visible : false;
      const terrainMesh = this.terrainHandle?.mesh ?? null;
      const prevTerrainVisible = terrainMesh ? terrainMesh.visible : false;
      const reflMesh = this.terrainHandle?.reflectionMesh ?? null;
      const prevReflVisible = reflMesh ? reflMesh.visible : false;
      const swapTerrainForRefl = Boolean(
        terrainMesh && reflMesh && prevTerrainVisible && !this.underwaterHiddenActive
      );
      const propMeshes = this.biomePropsHandle?.meshes;
      const outerMeshes = this.outerTerrainMeshes;
      try {
        this.activeCockpit.root.visible = false;
        if (this.helmetVisor) {
          this.helmetVisor.root.visible = false;
        }
        if (this.reentryPlasma?.root) {
          this.reentryPlasma.root.visible = false;
        }
        this.probeLines.visible = false;
        if (this.weatherParticlesHandle) {
          this.weatherParticlesHandle.mesh.visible = false;
        }
        if (this.waterHandle?.mesh) {
          this.waterHandle.mesh.visible = false;
        }
        if (this.cloudDeckHandle?.mesh) {
          this.cloudDeckHandle.mesh.visible = false;
        }
        if (cloudStrata && this.mirrorCloudStrataVisScratch) {
          this.mirrorCloudStrataVisScratch.length = cloudStrata.length;
          for (let i = 0; i < cloudStrata.length; i++) {
            this.mirrorCloudStrataVisScratch[i] = cloudStrata[i].visible;
            cloudStrata[i].visible = false;
          }
        }
        if (this.scenicLandmarks?.group) {
          this.scenicLandmarks.group.visible = false;
        }
        if (this.secretSitesVisual?.group) {
          this.secretSitesVisual.group.visible = false;
        }
        if (this.worldInteractionsVisual?.group) {
          this.worldInteractionsVisual.group.visible = false;
        }
        if (this.livingEcosystems?.group) {
          this.livingEcosystems.group.visible = false;
        }
        if (this.ridgeWispsMesh) {
          this.ridgeWispsMesh.visible = false;
        }
        if (this.thermalDiamondsMesh) {
          this.thermalDiamondsMesh.visible = false;
        }
        if (this.skyPhenomena?.root) {
          this.skyPhenomena.root.visible = false;
        }
        if (this.waterfallHandle?.group) {
          this.waterfallHandle.group.visible = false;
        }
        if (thermalVisuals && thermalVisuals.length > 0 && this.mirrorThermalVisScratch) {
          this.mirrorThermalVisScratch.length = thermalVisuals.length;
          for (let i = 0; i < thermalVisuals.length; i++) {
            this.mirrorThermalVisScratch[i] = thermalVisuals[i].mesh.visible;
            thermalVisuals[i].mesh.visible = false;
          }
        }
        if (speederRoot) {
          speederRoot.visible = false;
        }
        if (speederParkourGroup) {
          speederParkourGroup.visible = false;
        }
        if (speederEcoGroup) {
          speederEcoGroup.visible = false;
        }
        if (swapTerrainForRefl && terrainMesh && reflMesh) {
          terrainMesh.visible = false;
          reflMesh.layers.enable(0);
          reflMesh.visible = true;
        }
        if (propMeshes) {
          this.mirrorPropVisScratch.length = propMeshes.length;
          for (let i = 0; i < propMeshes.length; i++) {
            this.mirrorPropVisScratch[i] = propMeshes[i].visible;
            propMeshes[i].visible = false;
          }
        }
        if (outerMeshes.length > 0) {
          this.mirrorOuterVisScratch.length = outerMeshes.length;
          for (let i = 0; i < outerMeshes.length; i++) {
            this.mirrorOuterVisScratch[i] = outerMeshes[i].visible;
            outerMeshes[i].visible = false;
          }
        }
        this.renderer.shadowMap.needsUpdate = false;
        this.renderer.setRenderTarget(this.mirrorRT);
        // A diving aircraft still has a rear view. The submerged meshes
        // borrow the main grids, so select the reverse frustum here and
        // restore the forward selection before the main render.
        if (submergedActive || (prevTerrainVisible && !swapTerrainForRefl)) {
          const shell = submergedActive ? this.depths?.selectView?.(this.mirrorCamera) : undefined;
          this.selectGrids?.(this.mirrorCamera, shell);
        }
        this.renderer.render(this.scene, this.mirrorCamera);
        this.mirrorHasRendered = true;
        ranMirrorThisFrame = true;
      } finally {
        this.renderer.setRenderTarget(prevTarget);
        this.renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
        this.activeCockpit.root.visible = prevCockpitVisible;
        if (this.helmetVisor) {
          this.helmetVisor.root.visible = prevVisorVisible;
        }
        if (this.reentryPlasma?.root) {
          this.reentryPlasma.root.visible = prevPlasmaVisible;
        }
        this.probeLines.visible = prevProbeVisible;
        if (this.weatherParticlesHandle) {
          this.weatherParticlesHandle.mesh.visible = prevWeatherVisible;
        }
        if (this.waterHandle?.mesh) {
          this.waterHandle.mesh.visible = prevWaterVisible;
        }
        if (this.cloudDeckHandle?.mesh) {
          this.cloudDeckHandle.mesh.visible = prevCloudVisible;
        }
        if (cloudStrata && this.mirrorCloudStrataVisScratch) {
          for (let i = 0; i < cloudStrata.length; i++) {
            cloudStrata[i].visible = this.mirrorCloudStrataVisScratch[i] ?? true;
          }
        }
        if (this.scenicLandmarks?.group) {
          this.scenicLandmarks.group.visible = prevScenicVisible;
        }
        if (this.secretSitesVisual?.group) {
          this.secretSitesVisual.group.visible = prevSecretVisible;
        }
        if (this.worldInteractionsVisual?.group) {
          this.worldInteractionsVisual.group.visible = prevWorldInteractVisible;
        }
        if (this.livingEcosystems?.group) {
          this.livingEcosystems.group.visible = prevLivingEcoVisible;
        }
        if (this.ridgeWispsMesh) {
          this.ridgeWispsMesh.visible = prevRidgeWispsVisible;
        }
        if (this.thermalDiamondsMesh) {
          this.thermalDiamondsMesh.visible = prevThermalDiamondsVisible;
        }
        if (this.skyPhenomena?.root) {
          this.skyPhenomena.root.visible = prevSkyPhenomenaVisible;
        }
        if (this.waterfallHandle?.group) {
          this.waterfallHandle.group.visible = prevWaterfallVisible;
        }
        if (thermalVisuals && thermalVisuals.length > 0 && this.mirrorThermalVisScratch) {
          for (let i = 0; i < thermalVisuals.length; i++) {
            thermalVisuals[i].mesh.visible = this.mirrorThermalVisScratch[i] ?? true;
          }
        }
        if (speederRoot) {
          speederRoot.visible = prevSpeederRootVisible;
        }
        if (speederParkourGroup) {
          speederParkourGroup.visible = prevSpeederParkourVisible;
        }
        if (speederEcoGroup) {
          speederEcoGroup.visible = prevSpeederEcoVisible;
        }
        if (terrainMesh) {
          terrainMesh.visible = prevTerrainVisible;
        }
        if (reflMesh) {
          reflMesh.visible = prevReflVisible;
          reflMesh.layers.set(REFLECTION_LAYER);
        }
        if (propMeshes) {
          for (let i = 0; i < propMeshes.length; i++) {
            propMeshes[i].visible = this.mirrorPropVisScratch[i];
          }
        }
        if (outerMeshes.length > 0) {
          for (let i = 0; i < outerMeshes.length; i++) {
            outerMeshes[i].visible = this.mirrorOuterVisScratch[i];
          }
        }
      }
    }

    // While the first shadow refresh owns the render slot, use the
    // cockpit's local horizon instead of the previous world's rear view.
    if (this.mirrorPlasmaUniforms?.uHasTex) {
      this.mirrorPlasmaUniforms.uHasTex.value = this.mirrorHasRendered ? 1 : 0;
    }

    // 12B. Layer-isolated shadow map pass via real renderer.render() into a 1×1 scratch target:
    // - Cockpit mode: cockpitSunLight (1024²) renders strictly Layer-1 ±0.92m cockpit meshes.
    // - Exterior mode: cockpitSunLight (1024²) retargets to Layer-0 ±18m texel-snapped Near Cascade (3.5 cm texels)
    //   and is strictly mutually excluded from sunLight shadow refreshes on the same frame.
    // - sunLight (2048²) updates natively inside composer.render() (or renderer.render() on PERF).
    const isNearCascadeActive = isNearCascade && this.cockpitSunLight !== null;
    const allowCockpitOrNear = this.cockpitVisible || isNearCascade;
    const needsInitialNearCascade =
      isNearCascadeActive &&
      this.sunLight.shadow.map !== null &&
      (this.cockpitSunLight!.shadow.map === null || !this.nearCascadeHasRendered);
    const deferSunForCockpitShadow =
      allowCockpitOrNear &&
      !isNearCascadeActive &&
      !ranMirrorThisFrame &&
      !ranPlanarThisFrame &&
      this.sunLight.shadow.map !== null &&
      this.cockpitSunLight !== null &&
      this.cockpitShadowForceRefresh &&
      this.frameGovernor.shadowRefreshEveryNFrames <= 1 &&
      this.lastShadowKind === 'sun';
    const needsSunShadow =
      !aboveKarmanVacuum &&
      !ranPlanarThisFrame &&
      !needsInitialNearCascade &&
      !deferSunForCockpitShadow &&
      (this.sunLight.shadow.map === null || (shadowNeedsUpdate && !ranMirrorThisFrame));
    if (!aboveKarmanVacuum && shadowNeedsUpdate && !needsSunShadow) {
      this.shadowForceRefresh = true;
    }
    let preBoundShadowTex: THREE.Texture | null = null;
    if (needsSunShadow) {
      this.shadowFrameCounter = 0;
      this.shadowForceRefresh = false;

      this.camera.getWorldDirection(this.scratchCamFwd);
      this.scratchShadowTarget
        .copy(this.scratchFocusPos)
        .addScaledVector(this.scratchCamFwd, this.extCamActive ? 28 : 110);

      const lightUpRef = Math.abs(this.sunDir.y) > 0.98 ? this.xAxis : this.worldUp;
      this.scratchLightRight.crossVectors(lightUpRef, this.sunDir).normalize();
      this.scratchLightUp.crossVectors(this.sunDir, this.scratchLightRight).normalize();

      const shadowTexelSize = 680 / 2048;
      const snapU =
        Math.round(this.scratchShadowTarget.dot(this.scratchLightRight) / shadowTexelSize) *
        shadowTexelSize;
      const snapV =
        Math.round(this.scratchShadowTarget.dot(this.scratchLightUp) / shadowTexelSize) *
        shadowTexelSize;
      const alongSun = this.scratchShadowTarget.dot(this.sunDir);

      this.sunLight.target.position
        .set(0, 0, 0)
        .addScaledVector(this.scratchLightRight, snapU)
        .addScaledVector(this.scratchLightUp, snapV)
        .addScaledVector(this.sunDir, alongSun);
      this.sunLight.position
        .copy(this.sunLight.target.position)
        .addScaledVector(this.sunDir, 620);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
      this.sunLight.shadow.updateMatrices(this.sunLight);
      const existingShadowTex = this.sunLight.shadow.map?.texture ?? null;
      if (existingShadowTex !== null) {
        this.lastRenderedSunShadowMatrix.copy(this.sunLight.shadow.matrix);
        this.terrainHandle?.setSunShadow?.(existingShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.waterHandle?.setSunShadow?.(existingShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.biomePropsHandle?.setSunShadow?.(existingShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.scenicLandmarks?.setSunShadow?.(existingShadowTex, this.lastRenderedSunShadowMatrix, true);
        preBoundShadowTex = existingShadowTex;
      }
    }
    const wantCockpitShadow = shadowNeedsUpdate || this.cockpitShadowForceRefresh;
    const needsCockpitShadow =
      allowCockpitOrNear &&
      !ranPlanarThisFrame &&
      !(isNearCascadeActive && needsSunShadow) &&
      this.cockpitSunLight !== null &&
      (this.cockpitSunLight.shadow.map === null ||
        (isNearCascadeActive && !this.nearCascadeHasRendered) ||
        (wantCockpitShadow && !ranMirrorThisFrame && !needsSunShadow));
    if (allowCockpitOrNear && this.cockpitSunLight !== null && wantCockpitShadow && !needsCockpitShadow) {
      this.cockpitShadowForceRefresh = true;
    } else if (needsCockpitShadow) {
      this.cockpitShadowForceRefresh = false;
    }
    if (needsSunShadow) {
      this.lastShadowKind = 'sun';
    } else if (needsCockpitShadow) {
      this.lastShadowKind = 'cockpit';
    }
    const prevCockpitLight = this.cockpitSunLight;
    if (needsCockpitShadow && prevCockpitLight !== null) {
      if (isNearCascade) {
        const cascadeTarget = this.extFocusExplicit
          ? this.extFocusExplicitPos
          : this.scratchFocusPos;
        const lightUpRef = Math.abs(this.sunDir.y) > 0.98 ? this.xAxis : this.worldUp;
        this.scratchLightRight.crossVectors(lightUpRef, this.sunDir).normalize();
        this.scratchLightUp.crossVectors(this.sunDir, this.scratchLightRight).normalize();
        const nearTexelSize = 36 / 1024;
        const nearSnapU =
          Math.round(cascadeTarget.dot(this.scratchLightRight) / nearTexelSize) * nearTexelSize;
        const nearSnapV =
          Math.round(cascadeTarget.dot(this.scratchLightUp) / nearTexelSize) * nearTexelSize;
        const nearAlongSun = cascadeTarget.dot(this.sunDir);
        if (prevCockpitLight.target) {
          prevCockpitLight.target.position
            .set(0, 0, 0)
            .addScaledVector(this.scratchLightRight, nearSnapU)
            .addScaledVector(this.scratchLightUp, nearSnapV)
            .addScaledVector(this.sunDir, nearAlongSun);
          prevCockpitLight.position
            .copy(prevCockpitLight.target.position)
            .addScaledVector(this.sunDir, 52);
          prevCockpitLight.target.updateMatrixWorld();
        }
        prevCockpitLight.updateMatrixWorld();
        prevCockpitLight.shadow.updateMatrices(prevCockpitLight);
      }
      const prevTarget = this.renderer.getRenderTarget();
      const prevOverride = this.scene.overrideMaterial;
      const prevSunCast = this.sunLight.castShadow;
      const prevCockpitCast = prevCockpitLight.castShadow;
      const prevAutoClear = this.renderer.autoClear;
      const prevSort = this.renderer.sortObjects;
      const prevSkyVis = this.skyPhenomena?.root ? this.skyPhenomena.root.visible : false;
      const prevDynVis = this.dynamicGroup.visible;
      const prevWeatherVis = this.weatherParticlesHandle ? this.weatherParticlesHandle.mesh.visible : false;
      const prevInnerTerrainVis = this.terrainHandle?.mesh ? this.terrainHandle.mesh.visible : false;
      const prevInnerWaterVis = this.waterHandle?.mesh ? this.waterHandle.mesh.visible : false;
      const prevScenicVis = this.scenicLandmarks?.group ? this.scenicLandmarks.group.visible : false;
      const prevCloudMeshVis = this.cloudDeckHandle?.mesh ? this.cloudDeckHandle.mesh.visible : false;
      const prevNearRidgeWispsVis = this.ridgeWispsMesh ? this.ridgeWispsMesh.visible : false;
      const prevNearThermalDiamondsVis = this.thermalDiamondsMesh ? this.thermalDiamondsMesh.visible : false;
      const prevNearWaterfallVis = this.waterfallHandle?.group ? this.waterfallHandle.group.visible : false;
      const prevNearSkyDomeVis = this.skyDome?.mesh ? this.skyDome.mesh.visible : false;
      const prevNearHorizonPlanetVis = this.horizonPlanetVisual?.root
        ? this.horizonPlanetVisual.root.visible
        : false;
      const prevNearLivingEcoVis = this.livingEcosystems?.group ? this.livingEcosystems.group.visible : false;
      const prevNearSurveyVis = this.surveyVisual?.root ? this.surveyVisual.root.visible : false;
      const nearThermals = this.thermalVisuals;
      const outerMeshes = this.outerTerrainMeshes;
      const cloudStrata = this.cloudDeckHandle?.strataMeshes;
      const propMeshes = this.biomePropsHandle?.meshes;
      const cockpitHidden = this.cockpitShadowHiddenScratch;
      if (cockpitHidden) {
        cockpitHidden.length = 0;
      }
      try {
        this.scene.overrideMaterial = this.shadowDummyMat;
        this.renderer.autoClear = false;
        this.renderer.sortObjects = false;
        this.renderer.setRenderTarget(this.shadowScratchRT);
        this.sunLight.castShadow = false;
        this.sunLight.shadow.needsUpdate = false;
        prevCockpitLight.castShadow = true;
        prevCockpitLight.shadow.needsUpdate = true;
        // Three renders shadows once using the parent camera's layers and
        // each light's own frustum, then renders colour once per subcamera.
        // An empty view list skips the redundant 1×1 colour submissions.
        // Prewarming still uses a regular camera to compile colour shaders.
        this.shadowOnlyCamera ??= new THREE.ArrayCamera();
        const shadowCamera = this.shadowOnlyCamera;
        shadowCamera.copy(this.camera, false);
        shadowCamera.layers.set(isNearCascade ? 0 : 1);
        if (isNearCascade) {
          // Keep Pilot3D, parked craft, parkourMeshes, worldInteractionsVisual, and nearby shadow-casting
          // biomeProps visible for crisp ±18m shadows, while culling non-occluding large/distant meshes
          // (innerTerrain, innerWater, outerTerrainMeshes, scenicLandmarks, distant/non-casting biomeProps,
          // clouds, weather, sky, wisps, thermals, waterfalls, ecosystems, survey, and distant dynamic rivals)
          // from the 1x1 shadowScratchRT render pass.
          shadowCamera.far = 55;
          shadowCamera.updateProjectionMatrix();
          this.dynamicGroup.visible = false;
          if (this.skyPhenomena?.root) this.skyPhenomena.root.visible = false;
          if (this.weatherParticlesHandle) this.weatherParticlesHandle.mesh.visible = false;
          if (this.terrainHandle?.mesh) this.terrainHandle.mesh.visible = false;
          if (this.waterHandle?.mesh) this.waterHandle.mesh.visible = false;
          // Submerged scenery borrows the same terrain and water grids.
          // Its seafloor and drifting foliage have no shadow casters.
          if (this.depths) this.depths.root.visible = false;
          if (this.scenicLandmarks?.group) this.scenicLandmarks.group.visible = false;
          if (this.ridgeWispsMesh) this.ridgeWispsMesh.visible = false;
          if (this.thermalDiamondsMesh) this.thermalDiamondsMesh.visible = false;
          if (this.waterfallHandle?.group) this.waterfallHandle.group.visible = false;
          if (this.skyDome?.mesh) this.skyDome.mesh.visible = false;
          if (this.horizonPlanetVisual?.root) this.horizonPlanetVisual.root.visible = false;
          if (this.livingEcosystems?.group) this.livingEcosystems.group.visible = false;
          if (this.surveyVisual?.root) this.surveyVisual.root.visible = false;
          if (nearThermals && nearThermals.length > 0 && this.nearThermalVisScratch) {
            this.nearThermalVisScratch.length = nearThermals.length;
            for (let i = 0; i < nearThermals.length; i++) {
              this.nearThermalVisScratch[i] = nearThermals[i].mesh.visible;
              nearThermals[i].mesh.visible = false;
            }
          }
          if (outerMeshes.length > 0 && this.nearOuterVisScratch) {
            this.nearOuterVisScratch.length = outerMeshes.length;
            for (let i = 0; i < outerMeshes.length; i++) {
              this.nearOuterVisScratch[i] = outerMeshes[i].visible;
              outerMeshes[i].visible = false;
            }
          }
          if (propMeshes && this.nearPropVisScratch) {
            this.nearPropVisScratch.length = propMeshes.length;
            for (let i = 0; i < propMeshes.length; i++) {
              this.nearPropVisScratch[i] = propMeshes[i].visible;
              if (!propMeshes[i].castShadow) {
                propMeshes[i].visible = false;
              }
            }
          }
          if (cloudStrata && this.nearStrataVisScratch) {
            this.nearStrataVisScratch.length = cloudStrata.length;
            for (let i = 0; i < cloudStrata.length; i++) {
              this.nearStrataVisScratch[i] = cloudStrata[i].visible;
              cloudStrata[i].visible = false;
            }
          }
          if (this.cloudDeckHandle?.mesh) this.cloudDeckHandle.mesh.visible = false;
        } else if (this.activeCockpit?.root && cockpitHidden) {
          const layer1 = shadowCamera.layers;
          const walkStack = this.cockpitShadowWalkStack ?? [];
          walkStack.length = 0;
          walkStack.push(this.activeCockpit.root);
          while (walkStack.length > 0) {
            const obj = walkStack.pop()!;
            if (!obj.visible) continue;
            const children = obj.children;
            if ((obj as THREE.Mesh).isMesh && !obj.castShadow && obj.layers.test(layer1)) {
              let keepsChildCaster = false;
              if (children) {
                for (let i = 0; i < children.length; i++) {
                  if (this.hasVisibleCaster(children[i], layer1)) {
                    keepsChildCaster = true;
                    break;
                  }
                }
              }
              if (!keepsChildCaster) {
                cockpitHidden.push(obj);
                obj.visible = false;
                continue;
              }
            }
            if (children) {
              for (let i = 0; i < children.length; i++) {
                walkStack.push(children[i]);
              }
            }
          }
          walkStack.length = 0;
        }
        this.renderer.shadowMap.needsUpdate = true;
        this.renderer.render(this.scene, shadowCamera);
        if (isNearCascade) {
          this.nearCascadeHasRendered = true;
        }
      } finally {
        this.renderer.shadowMap.needsUpdate = false;
        this.renderer.setRenderTarget(prevTarget);
        this.renderer.autoClear = prevAutoClear;
        this.renderer.sortObjects = prevSort;
        this.scene.overrideMaterial = prevOverride;
        this.sunLight.castShadow = prevSunCast;
        prevCockpitLight.castShadow = isNearCascade ? true : prevCockpitCast;
        prevCockpitLight.shadow.needsUpdate = false;
        if (cockpitHidden && cockpitHidden.length > 0) {
          for (let i = 0; i < cockpitHidden.length; i++) {
            cockpitHidden[i].visible = true;
          }
          cockpitHidden.length = 0;
        }
        if (isNearCascade) {
          this.dynamicGroup.visible = prevDynVis;
          if (this.skyPhenomena?.root) this.skyPhenomena.root.visible = prevSkyVis;
          if (this.weatherParticlesHandle) this.weatherParticlesHandle.mesh.visible = prevWeatherVis;
          if (this.terrainHandle?.mesh) this.terrainHandle.mesh.visible = prevInnerTerrainVis;
          if (this.waterHandle?.mesh) this.waterHandle.mesh.visible = prevInnerWaterVis;
          if (this.depths) this.depths.root.visible = submergedActive;
          if (this.scenicLandmarks?.group) this.scenicLandmarks.group.visible = prevScenicVis;
          if (this.ridgeWispsMesh) this.ridgeWispsMesh.visible = prevNearRidgeWispsVis;
          if (this.thermalDiamondsMesh) this.thermalDiamondsMesh.visible = prevNearThermalDiamondsVis;
          if (this.waterfallHandle?.group) this.waterfallHandle.group.visible = prevNearWaterfallVis;
          if (this.skyDome?.mesh) this.skyDome.mesh.visible = prevNearSkyDomeVis;
          if (this.horizonPlanetVisual?.root) this.horizonPlanetVisual.root.visible = prevNearHorizonPlanetVis;
          if (this.livingEcosystems?.group) this.livingEcosystems.group.visible = prevNearLivingEcoVis;
          if (this.surveyVisual?.root) this.surveyVisual.root.visible = prevNearSurveyVis;
          if (nearThermals && nearThermals.length > 0 && this.nearThermalVisScratch) {
            for (let i = 0; i < nearThermals.length; i++) {
              nearThermals[i].mesh.visible = this.nearThermalVisScratch[i] ?? true;
            }
          }
          if (outerMeshes.length > 0 && this.nearOuterVisScratch) {
            for (let i = 0; i < outerMeshes.length; i++) {
              outerMeshes[i].visible = this.nearOuterVisScratch[i] ?? true;
            }
          }
          if (propMeshes && this.nearPropVisScratch) {
            for (let i = 0; i < propMeshes.length; i++) {
              propMeshes[i].visible = this.nearPropVisScratch[i] ?? true;
            }
          }
          if (cloudStrata && this.nearStrataVisScratch) {
            for (let i = 0; i < cloudStrata.length; i++) {
              cloudStrata[i].visible = this.nearStrataVisScratch[i] ?? true;
            }
          }
          if (this.cloudDeckHandle?.mesh) this.cloudDeckHandle.mesh.visible = prevCloudMeshVis;
        }
      }
    }

    const nearShadowTex = isNearCascadeActive
      ? (this.cockpitSunLight!.shadow.map?.texture ?? null)
      : null;
    const nearReady =
      isNearCascadeActive && this.nearCascadeHasRendered && nearShadowTex !== null;
    if (nearReady) {
      if (needsCockpitShadow && this.cockpitSunLight) {
        this.lastNearShadowMatrix.copy(this.cockpitSunLight.shadow.matrix);
        if (this.cockpitSunLight.target) {
          this.lastNearShadowCenter.copy(this.cockpitSunLight.target.position);
        }
      }
      this.nearCascadeActive = true;
      this.pushNearSunShadowTargets(
        nearShadowTex,
        this.lastNearShadowMatrix,
        true,
        this.lastNearShadowCenter,
        18.0
      );
    } else {
      this.nearCascadeActive = false;
      this.pushNearSunShadowTargets(
        null,
        this.lastNearShadowMatrix,
        false,
        this.lastNearShadowCenter,
        18.0
      );
    }

    if (ranPlanarThisFrame) {
      this.lastRtSlot = 'planarReflRT';
    } else if (ranMirrorThisFrame) {
      this.lastRtSlot = 'mirrorRT';
    } else if (needsSunShadow || needsCockpitShadow) {
      this.lastRtSlot = 'sunShadow';
    }

    if (this.waterHandle?.setPlanarReflection && this.planarReflection) {
      const prTex = this.planarReflection.getTexture();
      const prEnabled =
        planarEligible &&
        planarFade > 0.001 &&
        this.planarReflection.hasValidReflection() &&
        prTex !== null;
      this.waterHandle.setPlanarReflection(
        prTex,
        this.planarReflection.reflectionTextureMatrix,
        prEnabled,
        this.planarReflection.uniforms.uWaterClipY.value
      );
      const uFade = this.waterHandle.uniforms?.uPlanarReflectionFade;
      if (uFade) {
        // The sun gets the first offscreen slot. Blend the bank silhouette
        // into the first valid reflection once per arrival. Keep that blend
        // across skipped passes, quality changes and the atlas.
        if (prEnabled && this.planarArrivalTime < .25) this.planarArrivalTime += safeDt;
        uFade.value = prEnabled ? planarFade * smoothstep(0, .25, this.planarArrivalTime) : 0;
      }
    }

    this.sunLight.shadow.needsUpdate = needsSunShadow;
    if (this.cockpitSunLight) {
      this.cockpitSunLight.shadow.needsUpdate = false;
    }
    this.renderer.shadowMap.needsUpdate = needsSunShadow;

    if (this.worldGroup.visible) {
      const shell = submergedActive ? this.depths?.selectView?.(this.camera) : undefined;
      this.selectClouds?.(this.camera);
      this.selectGrids?.(this.camera, shell);
      if (!this.mesoPropsHiddenActive) this.selectProps?.(this.camera, shell);
    }
    // A secondary render already updated every world transform, including
    // hidden children. The pass restores visibility and uniforms only, and
    // shadow lights update their matrices explicitly when they move.
    const autoUpdate = this.scene.matrixWorldAutoUpdate;
    if (ranPlanarThisFrame || ranMirrorThisFrame || needsCockpitShadow) this.scene.matrixWorldAutoUpdate = false;
    try {
      if (activeTier === 'PERF') {
        // Complete EffectComposer bypass on PERF tier (zero bloom / post-FX overhead)
        this.renderer.render(this.scene, this.camera);
      } else {
        if (!this.composer) {
          this.ensureComposer(activeTier, this.renderer.getPixelRatio());
        }
        this.composer!.render();
      }
    } finally {
      this.scene.matrixWorldAutoUpdate = autoUpdate;
      releaseRetiredMaterials(this.retiredWorldMaterials);
      releaseRetiredMaterials(this.retiredCockpitMaterials);
    }

    if (needsSunShadow) {
      const updatedShadowTex = this.sunLight.shadow.map?.texture ?? null;
      if (updatedShadowTex !== null && updatedShadowTex !== preBoundShadowTex) {
        this.lastRenderedSunShadowMatrix.copy(this.sunLight.shadow.matrix);
        this.terrainHandle?.setSunShadow?.(updatedShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.waterHandle?.setSunShadow?.(updatedShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.biomePropsHandle?.setSunShadow?.(updatedShadowTex, this.lastRenderedSunShadowMatrix, true);
        this.scenicLandmarks?.setSunShadow?.(updatedShadowTex, this.lastRenderedSunShadowMatrix, true);
      }
      this.renderer.shadowMap.needsUpdate = false;
    }

    // 13. Dedicated Real-Depth 3D Pilot Helmet & Optical Visor Pass (depthTest/depthWrite: true, zero bloom washout, never in mirrorRT!)
    if (this.cockpitVisible || this.visorVisible) {
      this.helmetVisor?.renderPass(this.renderer, this.camera);
    }

    this.frameGovernor.getPerfSnapshot(this.renderer, this.perfSnapshot);
  }

  private updateVortexVisuals(sim: FluidSimEngine, player: AircraftState, simTime: number): void {
    const posArr = (this.vortexGeo.getAttribute('position') as THREE.BufferAttribute)
      .array as Float32Array;
    const colArr = (this.vortexGeo.getAttribute('color') as THREE.BufferAttribute)
      .array as Float32Array;

    let vIdx = 0;
    let ringIdx = 0;
    for (const ringMesh of this.resonanceRingPool) ringMesh.visible = false;

    for (const seg of sim.flowField.segments) {
      const life = clamp(1 - seg.age / seg.maxAge, 0, 1);
      const strength = clamp(Math.abs(seg.gamma) / 70, 0.15, 1) * life;

      // Color Grammar: Player laminar wake = Cyan/Gold; Rival core danger = Hot-Pink/Magenta!
      const isPlayerWake = seg.ownerId === player.id;
      const r = isPlayerWake ? 0.05 * strength : 1.0 * strength;
      const g = isPlayerWake ? 0.92 * strength : 0.22 * strength;
      const b = isPlayerWake ? 1.0 * strength : 0.68 * strength;

      // Draw twisted 3D-orthogonal double-strand helix for the Lamb-Oseen vortex core + outboard Gold/Cyan upwash guide!
      if (vIdx + 6 < this.maxVortexVerts) {
        const dx = seg.p1.x - seg.p0.x;
        const dy = seg.p1.y - seg.p0.y;
        const dz = seg.p1.z - seg.p0.z;
        const segLen = Math.hypot(dx, dy, dz) || 1;
        const tx = dx / segLen;
        const ty = dy / segLen;
        const tz = dz / segLen;
        // Horizontal perpendicular side vector (worldUp x T) pointing outboard
        let sx = tz;
        let sz = -tx;
        const sLen = Math.hypot(sx, sz);
        if (sLen > 1e-4) {
          sx /= sLen;
          sz /= sLen;
        } else {
          sx = 1;
          sz = 0;
        }
        // Binormal up vector (T x side)
        const ux = ty * sz;
        const uy = tz * sx - tx * sz;
        const uz = -ty * sx;

        const swirl = seg.coreRadius * 0.42;
        const ph0 = seg.id * 0.9 + simTime * 4.2;
        const ph1 = ph0 + 1.1;

        for (let strand = 0; strand < 2; strand++) {
          const offsetA = ph0 + strand * Math.PI;
          const offsetB = ph1 + strand * Math.PI;
          const ca0 = Math.cos(offsetA) * swirl;
          const sa0 = Math.sin(offsetA) * swirl;
          const cb1 = Math.cos(offsetB) * swirl;
          const sb1 = Math.sin(offsetB) * swirl;

          const idx0 = vIdx * 3;
          posArr[idx0] = seg.p0.x + sx * ca0 + ux * sa0;
          posArr[idx0 + 1] = seg.p0.y + uy * sa0;
          posArr[idx0 + 2] = seg.p0.z + sz * ca0 + uz * sa0;
          colArr[idx0] = r;
          colArr[idx0 + 1] = g;
          colArr[idx0 + 2] = b;

          const idx1 = (vIdx + 1) * 3;
          posArr[idx1] = seg.p1.x + sx * cb1 + ux * sb1;
          posArr[idx1 + 1] = seg.p1.y + uy * sb1;
          posArr[idx1 + 2] = seg.p1.z + sz * cb1 + uz * sb1;
          colArr[idx1] = r * 0.85;
          colArr[idx1 + 1] = g * 0.85;
          colArr[idx1 + 2] = b * 0.85;
          vIdx += 2;
        }

        // Outboard goose-formation upwash guide filament (at ~1.65 * coreRadius outboard, tinted Gold-Cyan!)
        const outboardSign = seg.gamma >= 0 ? 1 : -1;
        const upwashOffset = seg.coreRadius * 1.65 * outboardSign;
        const upLiftWave = Math.sin(ph0 * 0.7) * 0.35;
        const uIdx0 = vIdx * 3;
        posArr[uIdx0] = seg.p0.x + sx * upwashOffset;
        posArr[uIdx0 + 1] = seg.p0.y + upLiftWave;
        posArr[uIdx0 + 2] = seg.p0.z + sz * upwashOffset;
        colArr[uIdx0] = (isPlayerWake ? 0.45 : 0.88) * strength;
        colArr[uIdx0 + 1] = 0.82 * strength;
        colArr[uIdx0 + 2] = (isPlayerWake ? 0.95 : 0.42) * strength;

        const uIdx1 = (vIdx + 1) * 3;
        posArr[uIdx1] = seg.p1.x + sx * upwashOffset;
        posArr[uIdx1 + 1] = seg.p1.y + upLiftWave;
        posArr[uIdx1 + 2] = seg.p1.z + sz * upwashOffset;
        colArr[uIdx1] = (isPlayerWake ? 0.38 : 0.75) * strength;
        colArr[uIdx1 + 1] = 0.72 * strength;
        colArr[uIdx1 + 2] = (isPlayerWake ? 0.82 : 0.36) * strength;
        vIdx += 2;
      }

      // Render glowing Crow-pinched / Stardust sculpted rings oriented along ringNormal!
      if (seg.isRing && seg.ringCenter && ringIdx < this.resonanceRingPool.length && seg.id % 4 === 0) {
        const rm = this.resonanceRingPool[ringIdx++];
        rm.visible = true;
        rm.position.set(seg.ringCenter.x, seg.ringCenter.y, seg.ringCenter.z);
        if (seg.ringNormal) {
          this.scratchVecA.set(seg.ringNormal.x, seg.ringNormal.y, seg.ringNormal.z);
          if (this.scratchVecA.lengthSq() > 1e-6) {
            this.scratchVecA.normalize();
            rm.quaternion.setFromUnitVectors(this.zAxis, this.scratchVecA);
          }
        }
        rm.scale.setScalar(seg.ringRadius ?? 10);
        const mat = rm.material as THREE.MeshBasicMaterial;
        mat.color.setHex(isPlayerWake ? COLOR_GOLD : COLOR_MAGENTA);
        mat.opacity = 0.65 * life;
      }
    }

    this.vortexGeo.setDrawRange(0, vIdx);
    (this.vortexGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.vortexGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateLocalProbeStreamlines(player: AircraftState, signals: SimSignals): void {
    const simTime = signals.simTime;
    const venturiBoost = clamp(signals.playerVenturiBoost ?? player.aero.venturiBoost ?? 0, 0, 1);
    const slingshotPulse = clamp(signals.playerSlingshotPulse ?? player.aero.slingshotPulse ?? 0, 0, 1);
    const ridgeLift = Math.max(0, signals.playerRidgeLift ?? player.aero.ridgeLift ?? 0);
    const boostLevel = clamp(signals.playerBoostLevel ?? player.aero.boostLevel ?? 0, 0, 1);
    const sep = player.aero.separationX;

    // Suppress/fade probeLines during calm clear cruise; reveal smoothly when turbulent or actively flowing.
    const turbFactor = smoothstep(0.38, 0.72, player.flowSample.turbulence ?? 0);
    const sepFactor = 1 - smoothstep(0.45, 0.82, sep);
    const boostFactor = clamp(
      Math.max(
        venturiBoost * 1.15,
        slingshotPulse * 1.25,
        clamp(player.aero.soarBoostPulse ?? 0, 0, 1) * 1.15,
        boostLevel * 0.9
      ),
      0,
      1
    );
    const aoaFactor = smoothstep(0.14, 0.32, Math.abs(player.aero.alpha ?? 0));
    const probeRelevance = clamp(
      Math.max(turbFactor, sepFactor, boostFactor, aoaFactor),
      0,
      1
    );
    const probeOpacity = 0.72 * probeRelevance;
    const probeMat = this.probeLines.material as THREE.LineBasicMaterial | undefined;
    if (probeMat && typeof probeMat.opacity === 'number') {
      probeMat.opacity = probeOpacity;
    }
    const shouldShowProbes = this.cockpitVisible && probeOpacity > 0.01;
    this.probeLines.visible = shouldShowProbes;
    if (!shouldShowProbes) {
      return;
    }

    const posArr = (this.probeGeo.getAttribute('position') as THREE.BufferAttribute)
      .array as Float32Array;
    const colArr = (this.probeGeo.getAttribute('color') as THREE.BufferAttribute)
      .array as Float32Array;

    const speedNorm = clamp(player.aero.airspeed / 110 + venturiBoost * 0.45, 0.2, 1.85);
    const jitterAmp = (1 - sep) * 0.32 + player.flowSample.turbulence * 0.22;

    // Color Grammar: Cyan (laminar/Venturi), Gold (energy soar/ridge lift/slingshot), Magenta (stall separation!)
    let cr = 0.0;
    let cg = 0.94;
    let cb = 1.0;
    if (sep < 0.55) {
      cr = 1.0;
      cg = 0.24;
      cb = 0.65;
    } else if (
      player.aero.soarBoostPulse > 0.2 ||
      player.aero.energyRate > 5.5 ||
      slingshotPulse > 0.15 ||
      ridgeLift > 4.2
    ) {
      cr = 1.0;
      cg = 0.82;
      cb = 0.4;
    }

    const alphaPitchOffset = clamp(player.aero.alpha, -0.5, 0.5) * 2.2;
    const betaYawOffset = clamp(player.aero.beta, -0.4, 0.4) * 2.0;

    for (let i = 0; i < this.probeOffsets.length; i++) {
      const p = this.probeOffsets[i];
      const travel = (simTime * (1.5 + speedNorm * 2.4) + p.zPhase) % 1;
      const zHead = -14 + travel * 16; // Flows past cockpit from -14m to +2m
      const len = 1.8 + speedNorm * 2.6;

      const jx = Math.sin(simTime * 28 + i * 2.1) * jitterAmp;
      const jy = Math.cos(simTime * 31 + i * 1.7) * jitterAmp;

      const x0 = Math.cos(p.angle) * p.radius + jx;
      const y0 = Math.sin(p.angle) * p.radius * 0.7 + jy;

      const base = i * 6;
      posArr[base] = x0;
      posArr[base + 1] = y0;
      posArr[base + 2] = zHead;

      posArr[base + 3] = x0 - betaYawOffset * 0.6;
      posArr[base + 4] = y0 + alphaPitchOffset * 0.55;
      posArr[base + 5] = zHead + len;

      const alphaVis = Math.sin(travel * Math.PI);
      colArr[base] = cr * alphaVis;
      colArr[base + 1] = cg * alphaVis;
      colArr[base + 2] = cb * alphaVis;
      colArr[base + 3] = cr * alphaVis * 0.15;
      colArr[base + 4] = cg * alphaVis * 0.15;
      colArr[base + 5] = cb * alphaVis * 0.15;
    }

    (this.probeGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.probeGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  public getHeadLookYaw(): number {
    return this.headState.totalHeadYaw;
  }

  public projectWorldToScreen(pos: { x: number; y: number; z: number }): {
    x: number;
    y: number;
    inFront: boolean;
  } {
    this.scratchProjectVec.set(pos.x, pos.y, pos.z).project(this.camera);
    const w = this.renderer.domElement.clientWidth;
    const h = this.renderer.domElement.clientHeight;
    return {
      x: (this.scratchProjectVec.x * 0.5 + 0.5) * w,
      y: (-this.scratchProjectVec.y * 0.5 + 0.5) * h,
      inFront: this.scratchProjectVec.z < 1.0,
    };
  }

  private applyViewportResize(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.camera.aspect = this.viewportWidth / this.viewportHeight;
    this.camera.updateProjectionMatrix();
    if (
      typeof window !== 'undefined' &&
      typeof this.frameGovernor?.setNativePixelRatio === 'function' &&
      this.frameGovernor.setNativePixelRatio(window.devicePixelRatio)
    ) {
      this.pendingResizeDpr = this.frameGovernor.targetPixelRatio;
    }
    this.pendingResize = true;
  }

  public resize(width: number, height: number): void {
    const nextW = Math.max(1, width);
    const nextH = Math.max(1, height);
    const hostEl = this.renderer?.domElement?.parentElement;
    const hostW = hostEl?.clientWidth ?? 0;
    const hostH = hostEl?.clientHeight ?? 0;
    let refW = 0;
    let refH = 0;
    if (hostW > 0 && hostH > 0) {
      refW = hostW;
      refH = hostH;
    } else if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
      refW = window.innerWidth;
      refH = window.innerHeight;
    }
    if (refW > 0 && refH > 0) {
      this.lastAutoViewportWidth = refW;
      this.lastAutoViewportHeight = refH;
      this.hasExplicitNonAutoResize =
        Math.round(nextW) !== Math.round(refW) || Math.round(nextH) !== Math.round(refH);
    } else {
      this.hasExplicitNonAutoResize = true;
    }
    this.applyViewportResize(nextW, nextH);
  }

  private applyPendingResize(): void {
    const hostEl = this.renderer?.domElement?.parentElement;
    const hostW = hostEl?.clientWidth ?? 0;
    const hostH = hostEl?.clientHeight ?? 0;
    let autoW = 0;
    let autoH = 0;
    if (hostW > 0 && hostH > 0) {
      autoW = hostW;
      autoH = hostH;
    } else if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
      autoW = window.innerWidth;
      autoH = window.innerHeight;
    }
    if (autoW > 0 && autoH > 0) {
      const autoChanged =
        Math.round(autoW) !== Math.round(this.lastAutoViewportWidth || 0) ||
        Math.round(autoH) !== Math.round(this.lastAutoViewportHeight || 0);
      if (autoChanged) {
        this.lastAutoViewportWidth = autoW;
        this.lastAutoViewportHeight = autoH;
        if (this.hasExplicitNonAutoResize) {
          this.hasExplicitNonAutoResize = false;
        }
      }
      if (
        !this.hasExplicitNonAutoResize &&
        (autoW !== this.viewportWidth || autoH !== this.viewportHeight)
      ) {
        this.applyViewportResize(autoW, autoH);
      }
    }
    const activeDprNow = this.renderer.getPixelRatio();
    const expectedW = Math.max(1, Math.round(this.viewportWidth * activeDprNow));
    const expectedH = Math.max(1, Math.round(this.viewportHeight * activeDprNow));
    const rt1 = this.composer?.renderTarget1;
    const composerMismatch = Boolean(rt1 && (rt1.width !== expectedW || rt1.height !== expectedH));
    if (!this.pendingResize && !composerMismatch) return;
    this.pendingResize = false;
    const pendingDpr = this.pendingResizeDpr;
    this.pendingResizeDpr = 0;
    const targetDpr = this.frameGovernor?.targetPixelRatio;
    const nextDpr =
      pendingDpr > 0
        ? typeof targetDpr === 'number' && Number.isFinite(targetDpr) && targetDpr > 0
          ? targetDpr
          : pendingDpr
        : 0;
    if (nextDpr > 0) {
      this.renderer.setPixelRatio(nextDpr);
      this.composer?.setPixelRatio(nextDpr);
    }
    const activeDpr = this.renderer.getPixelRatio();
    this.renderer.setSize(this.viewportWidth, this.viewportHeight);
    this.composer?.setSize(this.viewportWidth, this.viewportHeight);
    this.bloomPass?.setSize(
      Math.max(1, Math.round(this.viewportWidth * activeDpr)),
      Math.max(1, Math.round(this.viewportHeight * activeDpr))
    );
    this.shadowForceRefresh = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.regions.dispose();
    this.arrivals.dispose();
    this.lastPreparedTargetWorld = null;
    this.lastPreparedTargetPreset = null;
    this.disposeEncounterResources();
    if (this.livingEcosystems) {
      this.livingEcosystems.dispose();
      this.livingEcosystems = null;
    }
    if (this.secretSitesVisual) {
      this.secretSitesVisual.dispose();
      this.secretSitesVisual = null;
    }
    if (this.worldInteractionsVisual) {
      this.worldInteractionsVisual.dispose();
      this.worldInteractionsVisual = null;
    }
    if (this.fallbackFootprintDecals) {
      this.fallbackFootprintDecals.dispose();
      this.fallbackFootprintDecals = null;
    }
    this.activeParkedCraftMount = null;
    if (this.onFootPilot) {
      this.onFootPilot.group.removeFromParent();
      this.onFootPilot.dispose();
      this.onFootPilot = null;
      this.runnerContacts = null;
    }
    if (this.reentryPlasma) {
      this.reentryPlasma.root.removeFromParent();
      this.reentryPlasma.dispose();
    }
    this.speederScene = null;
    this.selectClouds = undefined;
    this.selectGrids = undefined;
    this.selectProps = undefined;
    this.outerTerrainMeshes = [];
    for (const vis of this.discVisuals.values()) {
      vis.trailGeo.dispose();
    }
    this.discVisuals.clear();
    if (this.discVisualPool) {
      for (const vis of this.discVisualPool) {
        vis.trailGeo.dispose();
      }
      this.discVisualPool.length = 0;
    }
    this.envMapCache.disposeAll();
    this.envRenderTarget = null;
    this.scene.environment = null;
    this.playerAnchor.remove(this.activeCockpit.root);
    this.disposeCockpit(this.activeCockpit);
    disposeCockpitStaticTextureCaches();
    disposeCockpitPbrMaps();
    disposeIkHandStaticCaches();
    disposeEnvironmentStaticCaches();
    this.activeCanopyUniforms = null;
    this.cockpitSunLight = null;
    this.nearCascadeActive = false;
    this.nearCascadeHasRendered = false;
    if (this.nearSunShadowStateOut) {
      this.nearSunShadowStateOut.shadowMap = null;
      this.nearSunShadowStateOut.enabled = false;
    }
    if (this.helmetVisor) {
      this.camera.remove(this.helmetVisor.root);
      this.helmetVisor.dispose();
      this.helmetVisor = null;
    }
    this.aeroVisuals.dispose();
    const geosToDispose = new Set<THREE.BufferGeometry>();
    const matsToDispose = new Set<THREE.Material>();
    const addGeo = (geo: THREE.BufferGeometry | null | undefined): void => {
      if (geo) geosToDispose.add(geo);
    };
    const addMat = (mat: THREE.Material | THREE.Material[] | null | undefined): void => {
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (const m of mat) {
          if (m) matsToDispose.add(m);
        }
      } else {
        matsToDispose.add(mat);
      }
    };

    this.skyDome?.dispose?.();
    if (this.starPoints) {
      addGeo(this.starPoints.geometry);
      addMat(this.starPoints.material);
      this.starPoints = null;
    }
    if (this.flatFloorGrid) {
      addGeo(this.flatFloorGrid.geometry);
      addMat(this.flatFloorGrid.material);
    }
    addGeo(this.vortexGeo);
    addMat(this.vortexLineSegments?.material);
    addGeo(this.probeGeo);
    addMat(this.probeLines?.material);
    addGeo(this.lockBeamLine?.geometry);
    addMat(this.lockBeamMat);

    for (const ringMesh of this.resonanceRingPool) {
      addGeo(ringMesh.geometry);
      addMat(ringMesh.material);
    }

    if (this.hitBurstMesh) {
      this.hitBurstMesh.dispose();
      addGeo(this.hitBurstMesh.geometry);
      addMat(this.hitBurstMesh.material);
    }
    for (const slot of this.hitBurstSlots) {
      addGeo(slot.ringMesh.geometry);
      addMat(slot.ringMat);
    }

    addMat(this.condensationMat);
    addGeo(this.leftRibbon?.geo);
    addGeo(this.rightRibbon?.geo);

    for (const lr of this.leadInRings) {
      lr.group.traverse((child) => {
        if (child instanceof THREE.Mesh) addGeo(child.geometry);
      });
      addMat(lr.mat);
    }
    for (const pylon of this.perimeterPylons) {
      addGeo(pylon.mesh.geometry);
      addMat(pylon.mesh.material);
    }

    // All constructor-owned shared geometries & materials (deduplicated via Set)
    addGeo(this.planetSphereGeo);
    addGeo(this.planetHaloGeo);
    addGeo(this.periapsisShellGeo);
    addGeo(this.ridgeWispBaseGeo);
    addGeo(this.thermalCylGeo);
    addGeo(this.thermalDiamondBaseGeo);
    addGeo(this.gateOuterChromeGeo);
    addGeo(this.gatePrimaryPrismGeo);
    addGeo(this.gateInnerRingGeo);
    addGeo(this.gateWingTabGeo);
    addGeo(this.gateMirrorBallGeo);
    addGeo(this.gateMirrorOrbitGeo);
    addGeo(this.gateLeadInGeo);
    addGeo(this.gateLeadInPipGeo);
    addGeo(this.rivalPlumeGeo);
    addGeo(this.rivalRimLightGeo);
    addGeo(this.rivalStrobeGeo);
    addGeo(this.discTorusGeo);
    addGeo(this.discInnerGeo);

    if (this.discMats) {
      for (const mat of Object.values(this.discMats)) addMat(mat);
    }
    if (this.discInnerMats) {
      for (const mat of Object.values(this.discInnerMats)) addMat(mat);
    }
    if (this.discTrailMats) {
      for (const mat of Object.values(this.discTrailMats)) addMat(mat);
    }

    for (const geo of geosToDispose) geo.dispose();
    for (const mat of matsToDispose) mat.dispose();

    // Three.js 0.174.0 DirectionalLight.dispose() already disposes this.shadow once.
    this.sunLight?.dispose?.();
    this.skyPhenomena.dispose();
    this.planarReflection?.dispose();
    this.mirrorRT.dispose();
    this.shadowScratchRT.dispose();
    this.shadowDummyMat.dispose();
    disposeSharedPrimitiveCache();
    WorldRenderer.prototype.releaseComposer.call(this);
    // Unbind the current program so WebGL can reclaim it immediately.
    this.renderer.resetState?.();
    this.renderer.dispose();
    // Three r174 holds internal shadow materials for the renderer lifetime.
    // Its cache disposal leaves their linked programs alive. Release only
    // the survivors on final shutdown, after all material owners are done.
    for (const program of this.renderer.info?.programs ?? []) {
      if (program.program) program.destroy();
    }
  }
}
