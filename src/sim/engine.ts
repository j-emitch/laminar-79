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
import { stepCombatAndHonor } from './combat';
import { createEmptyRawKeys, createInitialControlState, updateControlLaw } from './controlLaw';
import { forceWork, kinetic } from './flightEnergy';
import { createFlight, flightOf, isFlightWorld } from './flightMastery';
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
import {
  createSkillSequenceState,
  resetSkillSequenceState,
  stepSkillSequences,
  type SkillSequenceId,
  type SkillSequenceInput,
  type SkillSequenceState,
} from './skillSequences';
import {
  createEmptySurfaceSample,
  type HoverboardState,
  type SpeederControlInput,
  type SpeederKind,
  type SurfaceMaterialSample,
  type VehicleMode,
  type WindsurfState,
} from './vehicleMode';
import {
  createHoverboardState,
  stepHoverboardDynamics,
  type HoverboardStepContext,
} from '../speeders/hoverboardDynamics';
import {
  createWindsurfState,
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
import { sampleSurfaceMaterial } from './surface/surfacePhysicsData';
import { createEmptyWaterSample, type WaterSurfaceSample } from './surface/waterWavesData';
import { WorldSurvey } from './worldSurvey';
import { FlowField } from './flowField';
import { GravityField } from './gravity';
import { hullSupport } from './hullSupport';
import {
  bodyAxes,
  clamp,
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
  private readonly _speederPrevPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _parkedCraftPos: Vec3 = { x: 0, y: 0, z: 0 };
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

  constructor(seed = 1979) {
    this.rng = new SeededRNG(seed);
    this.hoverboard.active = false;
    this.windsurf.active = false;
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
    this._craftParked = false;
    this._parkedCraftYaw = 0;
    this._parkedOnWater = false;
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
    this._hoverboardCtx.biome = this.terrain.config.biome;
    this._hoverboardCtx.climate = this.climate.config;
    this._hoverboardCtx.docks = this.landingDocks;
    this._hoverboardCtx.gravityY = this.gravity.system.surfaceGravity;
    this._windsurfCtx.biome = this.terrain.config.biome;
    this._windsurfCtx.climate = this.climate.config;
    this._windsurfCtx.docks = this.landingDocks;
    this._windsurfCtx.gravityY = this.gravity.system.surfaceGravity;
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
    this.vehicleMode = mode;
    this._lastSpeederTrickLabel = '';
    if (mode === 'aircraft') {
      this._craftParked = false;
      this.hoverboard.active = false;
      this.windsurf.active = false;
    } else if (mode === 'hoverboard') {
      this.hoverboard.active = true;
      this.windsurf.active = false;
    } else if (mode === 'windsurf') {
      this.windsurf.active = true;
      this.hoverboard.active = false;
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

  /**
   * Snap and activate either amphibious speeder cleanly above land, dock, or open water
   * without sinking or beach-blocking.
   */
  public deploySpeeder(kind: SpeederKind, pos?: Vec3, yaw?: number): void {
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

    if (kind === 'hoverboard') {
      const hoverClearance = surf.isOverWater ? 0.92 : 0.85;
      const hb = this.hoverboard;
      hb.pos.x = x;
      hb.pos.y = surf.effectiveSurfaceY + hoverClearance;
      hb.pos.z = z;
      hb.vel.x = 0;
      hb.vel.y = 0;
      hb.vel.z = 0;
      hb.yaw = targetYaw;
      hb.pitch = 0;
      hb.roll = 0;
      hb.hoverHeightM = hoverClearance;
      hb.grounded = true;
      hb.airtimeSec = 0;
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
      this.vehicleMode = 'hoverboard';
      this._lastSpeederTrickLabel = '';
    } else {
      const waterClearance = surf.isOverWater ? 0.14 : 0.18;
      const onWater = surf.waterHeight > -900 && surf.isOverWater && surf.kind !== 'dock';
      const ws = createWindsurfState(
        { x, y: surf.effectiveSurfaceY + waterClearance, z },
        targetYaw
      );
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
      this.vehicleMode = 'windsurf';
      this._lastSpeederTrickLabel = '';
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
      } else if (this.vehicleMode === 'windsurf') {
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

    return this._speederStepResult;
  }

  public getBeatInfo(): { beatPhase: number; barIndex: number; isDownbeatWindow: boolean } {
    const beatsPerSec = this.bpm / 60;
    const totalBeats = this.simTime * beatsPerSec;
    const beatPhase = totalBeats - Math.floor(totalBeats);
    const barIndex = Math.floor(totalBeats / 4);
    // Beat window: within +/- 0.16 of a quarter-note downbeat (~80ms each side at 120 BPM)
    const distToBeat = Math.min(beatPhase, 1 - beatPhase);
    const isDownbeatWindow = distToBeat < 0.19;
    return { beatPhase, barIndex, isDownbeatWindow };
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
    const wing = formation && this.aircraft.find(a => a.id === CHORUS);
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

      craft.prevPos = vClone(craft.pos);
      craft.prevQuat = qClone(craft.quat);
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
          rawKeys,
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
        playerBlackedOut ? undefined : rawKeys.jets);

      // Decohered craft lose harmony authority and glide down smoothly out of the Current
      let totalForceWorld = vClone(wrench.forceWorld);

      // Alpine Wing Icing Parasitic Drag (+18% max drag penalty when wing ice accumulates)
      const preIcing = clamp(craft._icingFactor ?? 0, 0, 1);
      if (preIcing > 0.001) {
        const preVRel = vSub(craft.vel, centerFlow.velocity);
        const preAirspeed = vLen(preVRel);
        if (preAirspeed > 2.0) {
          const iceDragMag = wrench.dragTotal * (0.18 * preIcing);
          totalForceWorld = vAddScaled(totalForceWorld, preVRel, -iceDragMag / preAirspeed);
        }
      }

      const nonGravityForce = totalForceWorld;
      totalForceWorld = vAddScaled(totalForceWorld, gSample.accel, craft.mass);

      let torqueBody = vClone(wrench.torqueBody);
      if (craft.decohered) {
        // Gentle spiral-out damping so decoherence looks graceful & honorable
        torqueBody = vec3(
          -craft.omega.x * 1600 - 450,
          -craft.omega.y * 1600,
          -craft.omega.z * 1200 + 800
        );
      }

      // Semi-implicit Euler 6DOF integration
      const velocityBefore = craft.vel;
      // Split the shared impact from continuous forces so the pair's
      // constraint work sums to the normal energy lost, even under thrust.
      const kick = strike && (craft === pilot ? strike.player : craft === wing ? strike.wing : undefined);
      const afterContact = kick ? vAdd(velocityBefore, kick) : velocityBefore;
      const accWorld = vScale(totalForceWorld, 1 / craft.mass);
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
          const preAxes = bodyAxes(craft.quat);
          const vHat = vScale(craft.vel, 1 / speedWorld);
          const progradeAlign = clamp(vDot(preAxes.forward, vHat), 0, 1);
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
        if (!bedStrike) {
          const pen = hFloor - craft.pos.y;
          const nY = Math.max(0.35, tSample.normal.y);
          craft.pos = vAddScaled(craft.pos, tSample.normal, pen / nY);
          const recheckH = this.terrain.heightAt(craft.pos.x, craft.pos.z) + HULL_CLEARANCE;
          if (craft.pos.y < recheckH) craft.pos.y = recheckH;
        }
        const normal = bedStrike?.normal ?? tSample.normal;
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
      const postVRel = vSub(craft.vel, centerFlow.velocity);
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
      const Iw = vec3(
        craft.inertia.x * craft.omega.x,
        craft.inertia.y * craft.omega.y,
        craft.inertia.z * craft.omega.z
      );
      const gyroTerm = vCross(craft.omega, Iw);
      const alphaAng = vec3(
        (torqueBody.x - gyroTerm.x) / craft.inertia.x,
        (torqueBody.y - gyroTerm.y) / craft.inertia.y,
        (torqueBody.z - gyroTerm.z) / craft.inertia.z
      );
      craft.omega = vAddScaled(craft.omega, alphaAng, dt);
      // Safety angular-rate cap to prevent numerical explosion on extreme wake spikes
      craft.omega.x = clamp(craft.omega.x, -5.5, 5.5);
      craft.omega.y = clamp(craft.omega.y, -4.5, 4.5);
      craft.omega.z = clamp(craft.omega.z, -7.5, 7.5);

      craft.quat = qIntegrateBodyOmega(craft.quat, craft.omega, dt);

      // Compute telemetry & dynamic-soaring shear-layer crossing detection
      const vRelNow = vSub(craft.vel, centerFlow.velocity);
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
      const axes = bodyAxes(craft.quat);
      const normalAccel = dt > 0
        ? (vDot(vSub(craft.vel, velocityBefore), axes.up) / dt - vDot(gSample.accel, axes.up)) / GRAVITY
        : craft.aero.gLoad;
      const impactG = dt > 0 ? ((impactVelocity ? vDot(impactVelocity, axes.up) : 0)
        + (kick ? vDot(kick, axes.up) : 0)) / (GRAVITY * dt) : 0;
      stepInertialSupport(flight, normalAccel, dt, impactG);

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
        const leftTip = vAdd(craft.pos, qRotateVec(craft.quat, vec3(-halfSpan, 0, 0.5)));
        const rightTip = vAdd(craft.pos, qRotateVec(craft.quat, vec3(halfSpan, 0, 0.5)));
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
        craft._prevLeftTip = leftTip;
        craft._prevRightTip = rightTip;
      }

      // T3 Stardust sculpted neon vortex ring shedding!
      if (wrench.sculptRingTriggered) {
        const ringPos = vAdd(craft.pos, vScale(axes.forward, -9));
        this.flowField.spawnSculptedRing(
          craft.id,
          ringPos,
          axes.forward,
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
          ? wet ? seabedProfile(this.terrain, craft, axes.forward)
            : this.terrain.sampleForwardProfile(craft.pos, axes.forward, 24, 35, false, this.simTime)
          : craft.aero.forwardTerrainProfile;

      const recoveryAccel = wet && !beforeImpact && craft.controls.pitch > -0.08 && craft.omega.x > 0
        ? (craft.vel.y - velocityBefore.y) / dt : 0;
      const terrainProximityWarn = wet
        ? seabedWarning(agl, craft.vel.y, forwardTerrainProfile, recoveryAccel)
        : agl < 7.8 || (agl < 10 && craft.vel.y <= -6) || (agl < 38 && craft.vel.y < -12) ||
          (this.terrain.config.maxRelief > 0 && craft.vel.y < -6 &&
            forwardTerrainProfile.slice(0, 5).some((relH) => relH > 2));

      const icedCd = wrench.effectiveCd * (1 + 0.18 * icingFactor);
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
        this._maxQScratch
      );
      if (!expedition) {
        if (aeroBreakout.karmanFraction > 0.95) {
          aeroBreakout.karmanFraction = 0.95;
        }
        aeroBreakout.reentryHeatFactor = 0;
      }
      const rawAtmosphereLayer = classifyAtmosphereLayer(craft.pos.y, atmoProfile);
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
        const bankNow = Math.atan2(-axes.right.y, axes.up.y);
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
        sIn.gLoad = normalAccel;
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
              craft.vel = vAddScaled(craft.vel, axes.forward, seqState.speedPreserveImpulse);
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
          craft.vel = vAddScaled(craft.vel, axes.forward, carryAccel * dt);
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
      craft.aero = {
        airspeed,
        dynamicPressure: qDyn,
        alpha: wrench.alpha,
        beta: wrench.beta,
        alphaDot: wrench.alphaDot,
        cl: wrench.effectiveCl,
        cd: icedCd,
        separationX: wrench.separationX,
        stallMargin: icedStallMargin,
        buffet: icedBuffet,
        gLoad: normalAccel,
        energyBudget,
        specificEnergy,
        energyRate,
        laminarFlowScore,
        coandaSectors: wrench.coandaSectors,
        wakeIntensity: Math.abs(gamma),
        isStalled,
        soarBoostPulse,
        agl,
        groundEffectFactor: wet ? 0 : tSample.groundEffectFactor,
        ridgeLift: centerFlow.ridgeLift ?? 0,
        leeSink: centerFlow.leeSink ?? 0,
        rotorTurbulence: centerFlow.rotorTurbulence ?? 0,
        venturiBoost: centerFlow.venturiBoost ?? tSample.venturiFactor,
        localG: postGSample.localG,
        gravityWellPull: postGSample.gravityWellPull,
        dominantBodyDir: postGSample.dominantBodyDir,
        dominantBodyName: postGSample.dominantBodyName,
        slingshotPulse,
        terrainProximityWarn,
        forwardTerrainProfile,
        tempC: effTempC,
        humidity: cSample.humidity,
        rainOnGlass: cSample.rainOnGlass,
        mistOnGlass: cSample.mistOnGlass,
        seaSprayOnGlass: cSample.seaSprayOnGlass,
        frostOnGlass: effFrostOnGlass,
        dustOnGlass: cSample.dustOnGlass,
        inCloudFactor: cSample.inCloudFactor,
        overWater: cSample.overWater,
        waterDepth: tSample.waterDepth,
        diveHeld,
        waterfallProximity: cSample.waterfallProximity,
        climateId: this.climate.config.id,
        icingFactor,
        machNumber: wrench.machNumber,
        speedOfSound: wrench.speedOfSound,
        prandtlGlauertFactor: wrench.prandtlGlauertFactor,
        tailDownwashRad: wrench.tailDownwashRad,
        leftWingSepX: wrench.leftWingSepX,
        rightWingSepX: wrench.rightWingSepX,
        wingBendLeftRad: wrench.wingBendLeftRad,
        wingBendRightRad: wrench.wingBendRightRad,
        wingFlutterLeftRad: wrench.wingFlutterLeftRad,
        wingFlutterRightRad: wrench.wingFlutterRightRad,
        dewpointC: thermo.dewpointC,
        suctionTempC: thermo.suctionTempC,
        condensationIntensity: thermo.condensationIntensity,
        tipVortexCondensation: thermo.tipVortexCondensation,
        condensationSpanFraction: thermo.condensationSpanFraction,
        downwashSpeedMs: thermo.downwashSpeedMs,
        surfaceWakeIntensity: thermo.surfaceWakeIntensity,
        surfaceWakeKind: thermo.surfaceWakeKind,
        surfaceWakeRadiusM: thermo.surfaceWakeRadiusM,
        indicatedAirspeedMs: av.indicatedAirspeedMs,
        trueAirspeedMs: av.trueAirspeedMs,
        densityAltitudeM: av.densityAltitudeM,
        pitotIcingFactor: av.pitotIceBlockage,
        antiIceActive: antiIceOn,
        flightLawMode: craft.controls.flightLaw,
        bleedThrustLossFrac: av.bleedThrustLossFrac,
        needleJitterRad: av.needleJitterRad,
        directSunlight: solarSample.directSunlight,
        heatShimmer: solarSample.heatShimmer,
        throttleLever: craft.controls.throttleLever ?? craft.controls.throttle,
        throttleDetent: prop.detentLabel,
        boostCharge: craft._propulsion?.boostCharge ?? prop.boostCharge,
        boostLevel: prop.boostLevel,
        boostActive: prop.boostActive,
        boostOverheated: prop.boostOverheated,
        whipCarvePulse: prop.whipCarvePulse,
        whipPrimed: prop.carve === 'released',
        momentumChain: prop.momentumChain,
        boostHarvestRate: prop.harvestRate,
        cerebralPerfusion: phys.cerebralPerfusion,
        adrenalineIntensity: phys.adrenalineIntensity,
        greyoutFactor: phys.greyoutFactor,
        blackoutFactor: phys.blackoutFactor,
        redoutFactor: phys.redoutFactor,
        earMuffleFactor: phys.earMuffleFactor,
        glocActive: phys.glocActive,
        glocRecovering: phys.glocRecoveryTimerSec > 0,
        oberthWindowFactor: postGSample.oberthWindowFactor ?? 0,
        oberthMultiplier: postGSample.inPeriapsisSlingshotZone ? oberthMultiplierNow : 1.0,
        tidalSaddleFactor: postGSample.tidalSaddleFactor ?? 0,
        binaryTidalStrength: postGSample.binaryTidalStrength ?? 0,
        dominantBodyCircularSpeed: postGSample.dominantBodyCircularSpeed ?? 0,
        slingshotChain: craft.isPlayer ? this.slingshotChain : 0,
        reentryHeatFactor: aeroBreakout.reentryHeatFactor,
        maxQFactor: aeroBreakout.maxQFactor,
        karmanFraction: aeroBreakout.karmanFraction,
        atmosphereLayer,
        entryCorridor,
        breakoutDeltaVMs,
        agsmActive: phys.agsmActive,
        pilotStamina: phys.stamina,
        pilotHeartRateBpm: phys.heartRateBpm,
        pilotBreathRateHz: phys.breathRateHz,
        pilotThermalStress: phys.thermalStress,
        motorSteadiness: phys.motorSteadiness,
        flowChainRank: seqState.chainRank,
        flowChainTimer: seqState.chainTimer,
        lastSkillSequence: seqState.lastSequence,
        timingGrade: seqState.timingGrade,
        suctionPumpActive,
        shockCompression:
          craft.tier === 'chronos_dart' ? craft.controls.signature * aeroDensityGate : 0,
        hydrofoilTrim:
          craft.tier === 'chronos_dart' && cSample.overWater && (tSample.agl <= 8.0 || wet)
            ? craft.controls.signature
            : 0,
        boundaryLayerSuction: craft.upgrades.laminarBoundaryPump ? aeroDensityGate : 0,
        worldVolcanicFactor,
        worldAuroraFactor,
        nearArchThread: nearArchOrGap,
      };
    }

    // 3. Step fluid-integrated Harmonic Disc projectiles
    const contestants = this.getPlayer()?.flight?.chorus
      ? this.aircraft.filter(a => a.id !== CHORUS) : this.aircraft;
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
      const activeRing = this.encounter.calibrationRings.find((r) => !r.passed);
      if (activeRing) {
        const segmentPointDist = (a: Vec3, b: Vec3, p: Vec3): number => {
          const seg = vSub(b, a);
          const lenSq = seg.x * seg.x + seg.y * seg.y + seg.z * seg.z;
          if (lenSq < 1e-6) return vLen(vSub(p, b));
          const toP = vSub(p, a);
          const t = clamp((toP.x * seg.x + toP.y * seg.y + toP.z * seg.z) / lenSq, 0, 1);
          return vLen(vSub(p, vAddScaled(a, seg, t)));
        };

        if (activeRing.requiresDiscHit) {
          for (let i = this.projectiles.length - 1; i >= 0; i--) {
            const d = this.projectiles[i];
            if (
              d.ownerId === player.id &&
              segmentPointDist(d.prevPos, d.pos, activeRing.pos) < activeRing.radius + 9.5
            ) {
              activeRing.passed = true;
              this.recentHitConfirm = true;
              this.recentDiscHitRing = true;
              this.hitBurstPos = vClone(activeRing.pos);
              this.projectiles.splice(i, 1);
              break;
            }
          }
        } else if (segmentPointDist(player.prevPos, player.pos, activeRing.pos) < activeRing.radius + 8.0) {
          activeRing.passed = true;
          this.recentHitConfirm = true;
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
    const combatOutcome =
      this.vehicleMode === 'aircraft'
        ? stepCombatAndHonor(
            contestants,
            this.encounter,
            dt,
            this.simTime,
            discStep.hits.map((h) => ({
              ownerId: h.disc.ownerId,
              target: h.target,
              wasTargetStalled: h.wasTargetStalled,
            })),
            this.honorCooldowns,
            salute
          )
        : { playerResonanceLocking: false, playerHitConfirmed: false, newHonorEvents: [] };
    // Avoid a second +12 radio call while the Honor cooldown is active.
    if (crew && this.vehicleMode === 'aircraft') {
      this.recentSalute = combatOutcome.newHonorEvents.some(event => event.kind === 'wing_rock_salute');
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
        const allRings = this.encounter.calibrationRings.every((r) => r.passed);
        if (allRings && this.encounter.calibrationRings.length > 0) {
          this.encounter.phase = 'victory';
        }
      } else if (this.encounter.encounterId !== 'free_flight') {
        const enemies = this.getEnemies();
        if (enemies.length > 0 && enemies.every((e) => e.decohered)) {
          this.encounter.phase = 'victory';
        }
      }
    }

    // Compute active tutorial step & cockpit focus highlight for Act 00 submersion
    let tutorialStep = -1;
    let tutorialFocus: TutorialFocus = null;
    if (this.encounter.encounterId === 'calibration' && this.encounter.phase === 'active') {
      const idx = this.encounter.calibrationRings.findIndex((r) => !r.passed);
      if (idx >= 0) {
        tutorialStep = idx;
        const kind = this.encounter.calibrationRings[idx].kind;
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
