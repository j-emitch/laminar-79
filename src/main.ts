import { glideStops } from './sim/soaring';
import { HALF_SWELL_SECONDS } from './sim/surf';
import { crewApproach, positionCrew, prepareCrew } from './campaign/crewLaunch';
import { recordLoad } from './cockpit/loadHistory';
import { crewSwitchAvailable, hasContact, pressCrewSwitch } from './cockpit/formationScope';
import { ChorusFlight, chorusInputs, chorusStep, interruptChorus } from './sim/chorus';
import { crewCard, showCrewCard } from './campaign/crewCard';
import { bindReplay, chorusBoard } from './campaign/chorusBoard';
import { launchRescue, reportJourney } from './campaign/rescue';
import { mayRetry } from './campaign/rescueLog';
import './style.css';
import { instruments, mediumReport } from './cockpit/flightInstruments';
import * as THREE from 'three';
import {
  classifyPlayerManeuver,
  createDefaultDossier,
  hydrateChart,
  loadDossier,
  recordPlayerManeuver,
  saveChartChanges,
  saveDossier,
  type PlayerDossier,
} from './ai/dossier';
import { trimReach } from './cockpit/trimReach';
import { jetControls, jetValve, leverTravel, sampleFlapLatch } from './cockpit/jetValve';
import { CORE_HALF_SIZE, gyroPosition, PILLAR } from './cockpit/stardust';
import { JevCortexClient } from './ai/jevClient';
import { computeAiVirtualKeys } from './ai/maneuvers';
import { DiscoSynthAudio, type FlightAcousticsContext } from './audio/discoSynth';
import { CRAFT_CATALOG, UPGRADE_CATALOG } from './campaign/crafts';
import { ENCOUNTERS, facingQuatTowardOrigin, type EncounterDefinition } from './campaign/encounters';
import { hangarProgress, retryApproach } from './campaign/flightLessons';
import {
  cycleGlobalCrtMode,
  getGlobalCrtMode,
  setGlobalCrtMode,
  showingPolar,
  setGlobalCrtTacticalContext,
  type CrtDisplayMode,
  type CrtTacticalContext,
} from './cockpit/crtDisplay';
import { flightStepDue, region, REGION_NAMES, transfer } from './campaign/expedition';
import { expeditionVector, routeBoard } from './campaign/routeBoard';
import { FLIGHT_WORLDS, flightOf } from './sim/flightMastery';
import { pitchKeys } from './hud/pitchGuidance';
import { FlightHud } from './render/hud';
import { WorldRenderer } from './render/worldRenderer';
import {
  formatLightingPresetLabel,
  nextLightingPreset,
} from './sim/shadowProbe';
import type { ClimateConfig, ClimateField, WorldClimateId } from './sim/climate';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from './sim/engine';
import { FlightKeys } from './sim/flightKeys';
import { FlightJudge } from './sim/flightJudge';
import { STANDARD_GRAVITY, type GravityField, type PlanetarySystemDef } from './sim/gravity';
import { bodyAxes, clamp, type Vec3 } from './sim/math';
import { resetCarve } from './sim/propulsion';
import type {
  ScenicLandmarkDef,
  ScenicLandmarkKind,
  TerrainBiomeId,
  TerrainConfig,
  TerrainField,
} from './sim/terrain';
import type { AircraftState, CraftTierId, RawKeyState, SimSignals } from './sim/types';

type ExtendedEncounterDef = EncounterDefinition & {
  terrainConfig?: Partial<TerrainConfig>;
  planetarySystem?: PlanetarySystemDef;
  climateConfig?: Partial<ClimateConfig>;
};

type ExtendedSimEngine = FluidSimEngine & {
  terrain?: TerrainField;
  gravity?: GravityField;
  climate?: ClimateField;
};

type ExtendedWorldRenderer = WorldRenderer & {
  setGlanceYaw?: (rad: number) => void;
  setHeadLook?: (yawRad: number, pitchRad: number) => void;
  setRadioRxActive?: (active: boolean) => void;
};

const BIOME_DISPLAY_NAMES: Record<TerrainBiomeId, string> = {
  aurelia_mesa: 'Mountains / Glacial River / Waterfalls',
  calypso_canyon: 'Tropical Jungle / Rain / Waterfalls',
  saturnia_spires: 'Open Ocean / Swells / Sea-Cliffs',
  hyperion_trench: 'Desert Sand Dunes / Slot Canyons',
  orrery_lab: 'All 6 Biomes Grand Traverse',
};

const CLIMATE_DISPLAY_SUMMARY: Record<WorldClimateId, string> = {
  alpine_mountains: 'Alpine (+8°C SL • Snowline Frost)',
  tropical_jungle: 'Rainforest (+29°C • Monsoon Mist)',
  open_ocean: 'Maritime (+21°C • Ocean Spray)',
  arid_desert: 'Arid Desert (+44°C • Thermal Dust)',
  grand_traverse: 'Multi-Biome (+18°C • All 6 Climates)',
};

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
  free_flight: {
    planetName: 'GAIA-79',
    surfaceG: '0.90g (8.8 m/s²)',
    biomeLabel: 'All 6 Biomes Grand Traverse',
    climateLabel: 'Multi-Biome (+18°C • All 6 Climates)',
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

type CockpitHotspotId =
  | 'crt'
  | 'vhf'
  | 'cwp_left'
  | 'cwp_right'
  | 'trim'
  | 'throttle'
  | 'flap'
  | 'ias'
  | 'alt'
  | 'grav'
  | 'compass'
  | 'mirror'
  | 'anti_ice'
  | 'flight_law';

interface CockpitHotspotBox {
  readonly id: CockpitHotspotId;
  readonly center: THREE.Vector3;
  readonly halfExtents: THREE.Vector3;
  readonly invQuat: THREE.Quaternion;
  readonly priorityBias: number;
}

function makeHotspotBox(
  id: CockpitHotspotId,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  priorityBias = 0
): CockpitHotspotBox {
  const euler = new THREE.Euler(rx, ry, rz, 'YXZ');
  const invQuat = new THREE.Quaternion().setFromEuler(euler).invert();
  return {
    id,
    center: new THREE.Vector3(cx, cy, cz),
    halfExtents: new THREE.Vector3(hx, hy, hz),
    invQuat,
    priorityBias,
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
  private static readonly MIN_HEAD_PITCH_RAD = (-22 * Math.PI) / 180;
  private static readonly MAX_HEAD_PITCH_RAD = (45 * Math.PI) / 180;
  private static readonly HEAD_LOOK_SENSITIVITY = 0.0042;

  private readonly sim = new FluidSimEngine(1979);
  private readonly flightJudge = new FlightJudge();
  private readonly jev = new JevCortexClient();
  private readonly audio = new DiscoSynthAudio();
  private readonly acousticsCtx: FlightAcousticsContext = {};
  private readonly viewportEl: HTMLElement;
  private readonly renderer: WorldRenderer;
  private readonly hud: FlightHud;
  private readonly hoverCalloutEl: HTMLDivElement;

  private readonly dialog: HTMLDialogElement;
  private readonly debriefBanner: HTMLElement;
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

  private get nextTier(): CraftTierId {
    return this.trialTier ?? this.dossier.selectedTier;
  }
  private invertPitch = false; // Default: W = pitch down (push yoke forward), S = pitch up (pull back)
  private paused = true;
  private kneeboardOpen = false;
  private prevRadioRxActive = false;
  private outcomeHandled = false;
  private lastManeuverSampleTime = 0;

  private readonly pressedCodes = new Set<string>();
  private readonly flightKeys = new FlightKeys();
  private pendingAntiIceToggle = false;
  private pendingCycleFlightLaw = false;
  private pendingTrimReset = false;
  private lastLatchFoleyMs = -1000;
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
  private activeLandmarks: ScenicLandmarkDef[] = [];
  private accumulator = 0;
  private lastFrameMs = performance.now();
  private lastSignals: SimSignals;

  // Pre-allocated zero-GC CRT tactical context & raycast scratch vectors
  private readonly crtRivalsScratch: AircraftState[] = [];
  private readonly crtWindVecScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly crtTacticalCtx: CrtTacticalContext;
  private readonly hotspotsByTier: Record<CraftTierId, CockpitHotspotBox[]>;
  private readonly t1FlapHotspot: CockpitHotspotBox;
  private readonly t3Gyro = makeHotspotBox('throttle', -0.316, -0.22, -0.42, ...CORE_HALF_SIZE);
  private readonly rayOriginScratch = new THREE.Vector3();
  private readonly rayDirScratch = new THREE.Vector3();
  private readonly rayLocalOrigScratch = new THREE.Vector3();
  private readonly rayLocalDirScratch = new THREE.Vector3();
  private cockpitFoleyCtx: AudioContext | null = null;

  constructor() {
    const viewport = document.getElementById('viewport')!;
    const hudRoot = document.getElementById('hud-root')!;
    this.viewportEl = viewport;
    this.dialog = document.getElementById('hangar-dialog') as HTMLDialogElement;
    this.debriefBanner = document.getElementById('debrief-banner')!;
    this.openHangarBtn = document.getElementById('open-hangar-btn') as HTMLButtonElement;
    this.toggleKneeboardBtn = document.getElementById('toggle-kneeboard-btn') as HTMLButtonElement;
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

    this.lastSignals = this.sim.step({}, FIXED_DT);
    this.loadEncounter(ENCOUNTERS[0], true);

    this.bindEvents();
    this.renderDialogUI();
    void this.jev.checkServerStatus().then(() => this.renderDialogUI());

    // Open native modal dialog cleanly on startup (lets player see live 3D cockpit & disco shear behind backdrop!)
    this.openHangar();
    requestAnimationFrame((t) => this.loop(t));
  }

  private buildCockpitHotspots(): {
    hotspotsByTier: Record<CraftTierId, CockpitHotspotBox[]>;
    t1FlapHotspot: CockpitHotspotBox;
  } {
    // Exact bowCurve from cockpitBuilder.ts for Mirror (0.61) & Whiskey Compass (0.39)
    const bowCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.568, 0.305, -0.495),
      new THREE.Vector3(-0.36, 0.422, -0.456),
      new THREE.Vector3(0, 0.454, -0.436),
      new THREE.Vector3(0.36, 0.422, -0.456),
      new THREE.Vector3(0.568, 0.305, -0.495),
    ]);
    const mirrorBowPt = bowCurve.getPoint(0.61);
    const compassBowPt = bowCurve.getPoint(0.39);
    const avBowPt = bowCurve.getPoint(0.5);

    const sharedCrt = makeHotspotBox('crt', 0, -0.264, -0.59, 0.18, 0.116, 0.03, -0.43, 0, 0, -0.015);
    const sharedGrav = makeHotspotBox(
      'grav',
      -0.145,
      -0.138,
      -0.662,
      0.044,
      0.028,
      0.026,
      -0.18,
      0.06,
      0,
      -0.01
    );
    const sharedMirror = makeHotspotBox(
      'mirror',
      mirrorBowPt.x,
      mirrorBowPt.y - 0.097,
      mirrorBowPt.z + 0.004,
      0.132,
      0.054,
      0.028,
      0.24,
      -0.22,
      -0.04
    );
    const sharedCompass = makeHotspotBox(
      'compass',
      compassBowPt.x,
      compassBowPt.y - 0.048,
      compassBowPt.z + 0.004,
      0.044,
      0.044,
      0.038,
      0.245,
      0.22,
      0
    );
    const sharedAntiIce = makeHotspotBox(
      'anti_ice',
      avBowPt.x - 0.032,
      avBowPt.y - 0.034,
      avBowPt.z + 0.012,
      0.034,
      0.024,
      0.032,
      0.26,
      0,
      0,
      -0.012
    );
    const sharedFlightLaw = makeHotspotBox(
      'flight_law',
      avBowPt.x + 0.032,
      avBowPt.y - 0.034,
      avBowPt.z + 0.012,
      0.034,
      0.024,
      0.032,
      0.26,
      0,
      0,
      -0.012
    );

    const t1Vhf = makeHotspotBox(
      'vhf',
      0.566,
      -0.151,
      -0.448,
      0.094,
      0.058,
      0.048,
      -0.24,
      -0.84,
      0.04
    );
    const t23Vhf = makeHotspotBox(
      'vhf',
      0.518,
      -0.216,
      -0.448,
      0.092,
      0.056,
      0.046,
      -0.22,
      -0.78,
      0.04
    );

    const cwpLeftT12 = makeHotspotBox(
      'cwp_left',
      -0.436,
      -0.158,
      -0.596,
      0.086,
      0.042,
      0.032,
      -0.22,
      0.44,
      -0.04
    );
    const cwpRightT12 = makeHotspotBox(
      'cwp_right',
      0.436,
      -0.158,
      -0.596,
      0.086,
      0.042,
      0.032,
      -0.22,
      -0.44,
      0.04
    );
    const cwpLeftT3 = makeHotspotBox(
      'cwp_left',
      -0.262,
      -0.156,
      -0.638,
      0.074,
      0.036,
      0.028,
      -0.22,
      0.24,
      0
    );
    const cwpRightT3 = makeHotspotBox(
      'cwp_right',
      0.262,
      -0.156,
      -0.638,
      0.074,
      0.036,
      0.028,
      -0.22,
      -0.24,
      0
    );

    // T1 Flap Paddle tracks live sliding throttle handle Z every frame
    const t1FlapHotspot = makeHotspotBox(
      'flap',
      -0.326,
      -0.244,
      -0.495,
      0.054,
      0.034,
      0.042,
      0,
      0,
      0,
      -0.025
    );

    const hotspotsByTier: Record<CraftTierId, CockpitHotspotBox[]> = {
      sol_drifter: [
        sharedCrt,
        t1Vhf,
        cwpLeftT12,
        cwpRightT12,
        sharedGrav,
        sharedMirror,
        sharedCompass,
        sharedAntiIce,
        sharedFlightLaw,
        makeHotspotBox('ias', -0.286, -0.184, -0.675, 0.064, 0.064, 0.03, -0.18, 0.22, 0),
        makeHotspotBox('alt', 0.286, -0.184, -0.675, 0.064, 0.064, 0.03, -0.18, -0.22, 0),
        makeHotspotBox('trim', -0.228, -0.292, -0.462, 0.052, 0.068, 0.084, 0, 0, 0, -0.008),
        t1FlapHotspot,
        makeHotspotBox('throttle', -0.326, -0.278, -0.455, 0.062, 0.068, 0.138),
      ],
      velvet_saucer: [
        sharedCrt,
        t23Vhf,
        cwpLeftT12,
        cwpRightT12,
        sharedGrav,
        sharedMirror,
        sharedCompass,
        sharedAntiIce,
        sharedFlightLaw,
        makeHotspotBox('trim', -0.195, -0.298, -0.49, 0.05, 0.058, 0.072),
        makeHotspotBox('throttle', -0.321, -0.272, -0.455, 0.072, 0.112, 0.076),
        makeHotspotBox('flap', -0.282, -0.238, -0.635, 0.088, 0.068, 0.038, 0, 0.28, 0),
      ],
      stardust: [
        sharedCrt,
        t23Vhf,
        cwpLeftT3,
        cwpRightT3,
        sharedGrav,
        sharedMirror,
        sharedCompass,
        sharedAntiIce,
        sharedFlightLaw,
        makeHotspotBox('trim', -PILLAR.x, PILLAR.y, PILLAR.z, 0.038, 0.086, 0.03, 0, 0.36, 0),
        this.t3Gyro,
        makeHotspotBox('flap', PILLAR.x, PILLAR.y, PILLAR.z, 0.038, 0.086, 0.03, 0, -0.36, 0),
      ],
    };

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

  private clearFlightInput(): void {
    this.flightKeys.clear();
    const player = this.sim.getPlayer();
    if (player?._propulsion) resetCarve(player._propulsion);
    if (player?.flight) player.flight.carve = 'ready';
    this.pressedCodes.clear();
    this.pendingAntiIceToggle = this.pendingCycleFlightLaw = this.pendingTrimReset = false;
    this.wheelTrimDir = 0;
    this.wheelTrimTimer = 0;
    this.accumulator = 0;
    this.endFreeLookDrag();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.renderer.resize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('blur', () => this.clearFlightInput());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearFlightInput();
      else this.lastFrameMs = performance.now();
    });

    // Capture-phase Escape / P handler so Hangar ALWAYS opens reliably regardless of focused element!
    window.addEventListener(
      'keydown',
      (e) => {
        if (this.dialog.open) return;

        if (e.code === 'Escape' || e.code === 'KeyP') {
          e.preventDefault();
          e.stopPropagation();
          this.openHangar();
          return;
        }

        if (e.code === 'Tab' && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          this.audio.unlock();
          this.cycleCrtModeWithFeedback();
          return;
        }

        if (
          !e.repeat &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          (e.code === 'Digit1' ||
            e.code === 'Digit2' ||
            e.code === 'Digit3' ||
            e.code === 'Numpad1' ||
            e.code === 'Numpad2' ||
            e.code === 'Numpad3')
        ) {
          e.preventDefault();
          e.stopPropagation();
          this.audio.unlock();
          const targetMode: CrtDisplayMode =
            e.code === 'Digit1' || e.code === 'Numpad1'
              ? 'aero'
              : e.code === 'Digit2' || e.code === 'Numpad2'
                ? 'nav'
                : 'orbit';
          this.setCrtModeWithFeedback(targetMode);
          return;
        }

        if (e.code === 'KeyY' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !this.paused) {
          if (this.relaunchChorus()) return;
          if (retryApproach(this.sim, this.flightJudge)) {
            // The cue can stay unchanged while the bearing moves hundreds of metres.
            this.hud.clearRadio();
            this.clearFlightInput();
            this.cruiseThrottleActive = this.flapLatchActive = false;
          }
          return;
        }

        if (e.code === 'KeyU' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !this.paused) {
          this.performRearMirrorTailCheck();
          return;
        }
        if (e.code === 'KeyR' && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          this.audio.unlock();
          this.requestTacticalVectorAdvisory();
          return;
        }

        if ((e.code === 'F1' || e.code === 'Slash' || e.key === '?') && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          this.toggleKneeboard();
          return;
        }

        if (e.code === 'KeyC' && !e.repeat) {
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
        }

        if (e.code === 'KeyL' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
          this.cycleLightingPresetWithFeedback();
        }

        if (e.code === 'KeyV' && !e.repeat) {
          this.sim.encounter.hudDisabledPureFlow = !this.sim.encounter.hudDisabledPureFlow;
          this.transmitRadioBark(
            this.sim.encounter.hudDisabledPureFlow
              ? 'PURE FLOW MODE // HMD OPTICS STRIPPED — FLY BY COCKPIT & STREAMLINES'
              : 'HELMET HMD OPTICS RESTORED',
            3.0,
            false
          );
        }

        if (
          e.code === 'Space' ||
          e.code === 'ArrowUp' ||
          e.code === 'ArrowDown' ||
          e.code === 'ArrowLeft' ||
          e.code === 'ArrowRight' ||
          (e.ctrlKey &&
            !e.metaKey &&
            (e.code === 'KeyW' ||
              e.code === 'KeyA' ||
              e.code === 'KeyS' ||
              e.code === 'KeyD' ||
              e.code === 'KeyQ' ||
              e.code === 'KeyE' ||
              e.code === 'KeyX' ||
              e.code === 'KeyF' ||
              e.code === 'KeyG' ||
              e.code === 'KeyT' ||
              e.code === 'KeyN' ||
              e.code === 'KeyJ' ||
              e.code === 'KeyK' ||
              e.code === 'Equal' ||
              e.code === 'Minus' ||
              e.code === 'Digit0' ||
              e.code === 'Backspace'))
        ) {
          e.preventDefault();
        }

        this.audio.unlock();
        if (!e.repeat && !this.paused) {
          this.pressedCodes.add(e.code);
          this.flightKeys.enqueue(e.code, true, e.timeStamp);
        }
      },
      true
    );

    // Right-click on viewport engages Cohesive Laminar Boost (Apex-ergonomic mouse boost!)
    this.viewportEl.addEventListener('contextmenu', (e: MouseEvent) => {
      if (!this.paused && !this.dialog.open) {
        e.preventDefault();
      }
    });

    // Interactive 3D Cockpit Raycast Click/Hover + Smooth Bubble-Canopy Free-Look Drag (±75° yaw, -22°..+45° pitch)
    this.viewportEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      this.audio.unlock();
      if (this.paused || this.dialog.open) return;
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
    });

    // With multiple buttons held, intermediate presses/releases arrive as pointermove.
    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (this.paused || this.dialog.open || e.pointerType !== 'mouse') return;
      if (e.button === 2) {
        const down = (e.buttons & 2) !== 0;
        if (!down || (e.target instanceof Node && this.viewportEl.contains(e.target))) {
          this.flightKeys.enqueue('MouseBoost', down, e.timeStamp);
        }
      }
      if (e.button === 0 && !(e.buttons & 1)) this.endFreeLookDrag(e.pointerId);
    }, true);

    this.viewportEl.addEventListener('pointermove', (e: PointerEvent) => {
      if (this.paused || this.dialog.open) {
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
    });

    this.viewportEl.addEventListener('pointerleave', () => {
      if (this.activeLookPointerId === null) {
        this.clearHoverState();
      }
    });

    window.addEventListener('pointerup', (e: PointerEvent) => {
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
        wasClick && !this.paused && !this.dialog.open && !this.kneeboardOpen
          ? this.raycastCockpitHotspot(e.clientX, e.clientY) ?? this.pointerDownHotspotId
          : null;

      this.endFreeLookDrag(e.pointerId);

      if (clickedHotspot) {
        this.handleCockpitHotspotClick(clickedHotspot);
      }
    });

    this.viewportEl.addEventListener('pointercancel', (e: PointerEvent) => {
      this.flightKeys.enqueue('MouseBoost', false, e.timeStamp);
      this.endFreeLookDrag(e.pointerId);
    });

    this.viewportEl.addEventListener('lostpointercapture', (e: PointerEvent) => {
      if (this.pointerDragged || !this.pointerDownHotspotId) {
        this.endFreeLookDrag(e.pointerId);
      }
    });

    // Mouse Wheel Scroll over Pitch Trim Wheel / Left Console adjusts Pitch Trim smoothly with tactile detent click!
    this.viewportEl.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        if (this.paused || this.dialog.open || this.kneeboardOpen) return;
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
      { passive: false }
    );

    window.addEventListener('keyup', (e) => {
      if (this.pressedCodes.delete(e.code)) this.flightKeys.enqueue(e.code, false, e.timeStamp);
    });

    this.openHangarBtn.addEventListener('click', () => {
      this.openHangarBtn.blur();
      this.openHangar();
    });

    this.toggleKneeboardBtn.addEventListener('click', () => {
      this.toggleKneeboardBtn.blur();
      this.toggleKneeboard();
    });

    this.closeKneeboardBtn.addEventListener('click', () => {
      this.closeKneeboardBtn.blur();
      this.setKneeboardOpen(false);
    });

    this.restartBtn.addEventListener('click', () => {
      if (this.relaunchChorus()) {
        this.closeHangarAndFly();
        return;
      }
      if (this.sim.survey) this.loadEncounter(region(FLIGHT_WORLDS[0]), false, true);
      else this.loadEncounter(this.currentEncounter, false);
      this.closeHangarAndFly();
    });

    // Native <dialog> close handling: read returnValue and reset it to '' per modern web guidance!
    this.dialog.addEventListener('close', () => {
      const val = this.dialog.returnValue;
      this.dialog.returnValue = '';
      if (val === 'resume' || val === '') {
        // The primary action launches again after a debrief. An ordinary
        // pause must keep its exact flight, including pending seat forces.
        if (this.outcomeHandled) this.loadEncounter(this.currentEncounter, false);
        this.paused = false;
        this.audio.unlock();
        this.audio.setPaused(false);
        this.tryLockKeyboardInFullscreen();
      }
    });

    // Tab switching
    const tabBtns = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('.tab-btn'));
    for (const btn of tabBtns) {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.tab as typeof this.activeTab;
        this.activeTab = nextTab;
        for (const b of tabBtns) b.classList.toggle('active', b === btn);
        for (const p of this.dialog.querySelectorAll('.tab-panel')) {
          p.classList.toggle('active', p.id === `panel-${nextTab}`);
        }
        this.renderDialogUI();
      });
    }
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
    this.kneeboardOpen = open;
    this.kneeboardEl.hidden = !open;
    this.toggleKneeboardBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const { down, up, downArrow, upArrow } = pitchKeys(this.invertPitch);
      this.syncCrewCard();
      this.kneeboardEl.querySelector('[data-pitch-keys]')!.textContent = `${down} / ${up} (${downArrow}/${upArrow})`;
      this.kneeboardEl.querySelector('[data-pitch-down]')!.textContent = `[${down}]`;
      this.clearHoverState();
    }
  }

  private toggleKneeboard(): void {
    if (this.dialog.open) return;
    this.setKneeboardOpen(!this.kneeboardOpen);
  }

  private transmitRadioBark(text: string, durationSec = 5.2, withSquelch = true): void {
    this.hud.showRadioBark(text, durationSec, withSquelch, this.sim.getPlayer()?.flight);
  }

  private openHangar(): void {
    this.paused = true;
    this.setKneeboardOpen(false);
    this.clearFlightInput();
    this.clearHoverState();
    this.audio.setPaused(true);
    this.renderDialogUI();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.launchResumeBtn.focus();
  }

  private closeHangarAndFly(): void {
    this.audio.unlock();
    this.audio.setPaused(false);
    this.paused = false;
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

    if (this.kneeboardOpen) this.syncCrewCard();
    this.renderer.setCockpitTier(player.tier);
    this.renderer.syncEncounterWorld(this.sim);
    this.hud.notifyEncounterLoaded({
      encounterId: this.sim.encounter.encounterId,
      title: enc.title,
      planetName: enc.planetarySystem?.planetName ?? 'AURELIA-79',
      hasOrbitingMoons: (enc.planetarySystem?.orbitingBodies?.length ?? 0) > 0,
      rivalCount: enc.rivals.length,
      calibrationGateCount: enc.calibrationRings?.length ?? 0,
    });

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
    requestAnimationFrame((t) => this.loop(t));

    const elapsed = Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    const frameDt = Math.min(0.05, elapsed);
    this.lastFrameMs = nowMs;

    // Smooth Pilot Peripheral Wing-Glance (Z = +42 deg left, M = -42 deg right, spring-return on release)
    const glanceDir =
      this.paused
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

    // Smooth Optional Mouse-Drag Bubble-Canopy Free-Look (±75° yaw, -22°..+45° pitch; spring-return or C lock)
    const lookTargetYaw = this.paused && !this.headLookLocked ? 0 : this.headLookTargetYaw;
    const lookTargetPitch = this.paused && !this.headLookLocked ? 0 : this.headLookTargetPitch;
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
    extRenderer.setHeadLook?.(this.headLookYaw, this.headLookPitch);

    if (!this.paused) {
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
      if (flightStepDue(this.accumulator) && this.sim.getPlayer()?.flight?.transit === 1) {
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

      // retainBacklog already bounds the work. Drain all due input before
      // presenting a timed cue, or the next press can arrive after its expiry.
      while (flightStepDue(this.accumulator)) {
        const inputs: Record<string, RawKeyState> = {};
        const player = this.sim.getPlayer();
        if (player) {
          // End of this substep in browser time, including a partial tick carried from the last frame.
          inputs[player.id] = this.samplePlayerRawKeys(nowMs - (this.accumulator - FIXED_DT) * 1000);

          // Every AI rival executes Jev's active contingency branch via VIRTUAL KEYS into the same control law!
          const enemies = this.sim.getEnemies();
          enemies.forEach((enemy, idx) => {
            inputs[enemy.id] = computeAiVirtualKeys({
              enemy,
              enemyIndex: idx,
              player,
              policy: this.jev.getPolicy(),
              shearAltitude: primaryShearAlt,
              beatPhase: beatNow.beatPhase,
              isDownbeatWindow: beatNow.isDownbeatWindow,
              simTime: this.sim.simTime,
              honorScore: this.sim.encounter.honorScore,
              terrain: extSim.terrain,
              gravity: extSim.gravity,
            });
          });
        }

        if (player?.flight?.chorus) chorusInputs(this.sim, inputs);
        const stepSig = this.sim.step(inputs, FIXED_DT);
        if (player) {
          recordLoad(player, stepSig.simTime);
          trimReach(player, stepSig.simTime);
        }
        if (player?.flight?.chorus) chorusStep(this.sim, stepSig);
        else if (player) this.flightJudge.step(player, stepSig);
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
        this.lastSignals = {
          ...stepSig,
          recentDiscFire: latchedDiscFire,
          recentDiscOverdrive: latchedDiscOverdrive,
          recentHitConfirm: latchedHitConfirm,
          recentSalute: latchedSalute,
          recentDiscHitRing: latchedDiscHitRing,
          hitBurstPos: latchedHitBurstPos,
          playerSoarPulse: latchedSoarPulse,
          playerStalled: latchedStalled,
          recentTerrainScrape: latchedTerrainScrape,
          recentWaterSplash: latchedWaterSplash,
          recentSlingshot: latchedSlingshot,
          recentWhipCarve: latchedWhipCarve,
          recentThrottleDetent: latchedThrottleDetent,
          recentGlocEnter: latchedGlocEnter,
          recentGlocWakeUp: latchedGlocWakeUp,
          playerSlingshotPulse: latchedSlingshotPulse,
          playerOberthWindow: latchedOberthWindow,
          playerOberthMultiplier: latchedOberthMult,
          playerTidalSaddle: latchedTidalSaddle,
          playerSlingshotChain: latchedSlingshotChain,
          waterfallProximity: Math.max(stepSig.waterfallProximity ?? 0, latchedWaterfallProx),
          rainOnGlass: Math.max(stepSig.rainOnGlass ?? 0, latchedRainOnGlass),
          mistOnGlass: Math.max(stepSig.mistOnGlass ?? 0, latchedMistOnGlass),
          seaSprayOnGlass: Math.max(stepSig.seaSprayOnGlass ?? 0, latchedSeaSprayOnGlass),
        };
        if (player && !stepSig.playerGlocActive) this.confirmControls(inputs[player.id], player);
        this.accumulator = Math.max(0, this.accumulator - FIXED_DT);
        steps++;
        if (player?.flight?.transit === 1) break;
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

      this.postPhysicsFrameUpdates(frameDt);
    }

    const alpha = this.paused ? 1 : Math.min(1, this.accumulator / FIXED_DT);
    // Zero-allocation live tactical world feed to the 3-mode cockpit CRT MFD + live cockpit hover telemetry
    this.syncCrtTacticalContext(frameDt);

    this.renderer.render(this.sim, this.lastSignals, alpha, frameDt);
    this.hud.update(
      this.sim,
      this.renderer,
      this.lastSignals,
      this.dossier,
      this.jev.telemetry,
      this.paused ? 0 : frameDt,
      this.invertPitch
    );
    this.updateHoverCallout();
    const radioRxActive = this.hud.isRadioRxActive();
    if (radioRxActive !== this.prevRadioRxActive && !this.paused) {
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
    this.crtTacticalCtx.thermals = this.sim.flowField.thermals;
    this.crtTacticalCtx.rings = this.sim.encounter.calibrationRings;
    this.crtTacticalCtx.orbitingBodies = extSim.gravity?.bodies ?? [];
    this.crtTacticalCtx.surfaceGravity = extSim.gravity?.system.surfaceGravity ?? STANDARD_GRAVITY;
    this.crtTacticalCtx.planetName =
      this.sim.encounter.planetName ?? extSim.gravity?.system.planetName ?? 'AURELIA-79';
    this.crtTacticalCtx.bearing = this.hud.formationBearing(this.sim);
    this.crtTacticalCtx.story = this.sim.encounter.hudDisabledPureFlow
      ? this.hud.transmissionLine(player?.flight) : '';
    this.crtTacticalCtx.report = this.sim.encounter.hudDisabledPureFlow
      ? this.hud.cockpitReport(player?.flight) : undefined;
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
      parts.push(
        `${formatLandmarkDisplayName(chosenLmk.kind)} bearing ${brg}° at ${Math.round(chosenLmkDist)}m.`
      );
    }

    const icing = player.aero.icingFactor ?? 0;
    const glideHint =
      icing > 0.12
        ? 'Wing ice building — descend to warm air & hold α < 11°.'
        : 'Optimal glide trim +4.5° α.';

    const advisory = `CHORUS TAC-NAV: "${parts.join(' ')}${targetClause} ${glideHint}"`;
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
      this.hud.clearRadio();
      if (getGlobalCrtMode() !== 'aero' || showingPolar()) setGlobalCrtMode('aero');
      if (!hasContact(c)) this.transmitRadioBark('CHORUS-01 · NO CONTACT', 1.5);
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
        const verbLabel =
          player?.tier === 'velvet_saucer'
            ? 'COANDĂ RIM OVERBLOW'
            : player?.tier === 'stardust'
              ? 'MHD VORTEX SCULPT'
              : 'HIGH-LIFT SPLIT FLAPS / AIRBRAKE';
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
    if (!this.hud.canShowHover() || this.paused || this.dialog.open || this.kneeboardOpen || this.pointerDragged) {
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
            ? 'VHF 243 · [R] OR CLICK FOR LIVE CHORUS BEARING AND ORBITAL PREDICTION'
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
          const lbl =
            player?.tier === 'velvet_saucer'
              ? 'COANDĂ OVERBLOW'
              : player?.tier === 'stardust'
                ? 'MHD VORTEX PILLAR'
                : 'FLAP / AIRBRAKE LEVER';
          if (jetControls(player)) {
            text = lbl + ' · STOWED ABOVE 1,100 M · HOLD SPACE FOR ORBITAL JETS';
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
          text = "COCKPIT // [REAR-VIEW MIRROR] CLICK OR [U] FOR A TAIL CHECK";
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
    if (kind === 'latch') {
      const nowMs = performance.now();
      if (nowMs - this.lastLatchFoleyMs < 75) return;
      this.lastLatchFoleyMs = nowMs;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.cockpitFoleyCtx) {
        this.cockpitFoleyCtx = new AudioCtx();
      }
      const ctx = this.cockpitFoleyCtx;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const now = ctx.currentTime;
      if (!Number.isFinite(now)) return;

      if (kind === 'cwp_chime') {
        // Authentic 880 Hz -> 660 Hz Master Caution dual-chime for CWP BITE test
        const notes = [
          { freq: 880, offset: 0, dur: 0.11 },
          { freq: 660, offset: 0.13, dur: 0.18 },
        ];
        for (const n of notes) {
          const t = now + n.offset;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.freq, t);
          g.gain.setValueAtTime(0.001, t);
          g.gain.linearRampToValueAtTime(0.09, t + 0.01);
          g.gain.exponentialRampToValueAtTime(0.0008, t + n.dur);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.onended = () => {
            osc.disconnect();
            g.disconnect();
          };
          osc.start(t);
          osc.stop(t + n.dur + 0.01);
        }
      } else if (kind === 'crt') {
        // Crisp 1979 rotary CRT MFD switch click + subtle phosphor ping
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1420, now);
        osc.frequency.exponentialRampToValueAtTime(480, now + 0.028);
        g.gain.setValueAtTime(0.08, now);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.036);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.onended = () => {
          osc.disconnect();
          g.disconnect();
        };
        osc.start(now);
        osc.stop(now + 0.04);
      } else if (kind === 'latch') {
        // Solid mechanical throttle detent latch clunk
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(88, now + 0.045);
        g.gain.setValueAtTime(0.11, now);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.onended = () => {
          osc.disconnect();
          g.disconnect();
        };
        osc.start(now);
        osc.stop(now + 0.06);
      } else {
        // Crisp pitch-trim wheel detent click
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(kind === 'trim_up' ? 960 : 720, now);
        osc.frequency.exponentialRampToValueAtTime(kind === 'trim_up' ? 560 : 420, now + 0.022);
        g.gain.setValueAtTime(0.065, now);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.onended = () => {
          osc.disconnect();
          g.disconnect();
        };
        osc.start(now);
        osc.stop(now + 0.032);
      }
    } catch {
      // Ignore audio errors in headless environments
    }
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

    if (this.lastSignals.recentThrottleDetent) {
      this.playCockpitFoley('latch');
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

    const flight = flightOf(player);
    if (flight.expedition) {
      const routeEvent = this.sim.passage.inbound ? 'arrival'
        : flight.transit >= 0.99 ? 'descend' : flight.destination ?? (player.pos.y >= 760 ? 'climb' : '');
      if (flight.chart.discoveries.length > this.lastSurveyCount) {
        this.lastSurveyCount = flight.chart.discoveries.length;
        this.transmitRadioBark(`${REGION_NAMES[flight.world]} charted · ${this.lastSurveyCount}/6 · Climb above 1,200 m for the next arc.`, 5);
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
          this.transmitRadioBark('CHORUS HONOR LEDGER // SPARED RECOVERING RIVAL (+8 HONOR)', 4.2);
        } else if (evt.kind === 'struck_stalled_rival') {
          this.dossier.stalledRivalsStruck += 1;
          honorDirty = true;
          this.transmitRadioBark('CHORUS HONOR WARNING // STRUCK STALLED RIVAL (-HONOR)', 4.2);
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

    // Handle Victory or Decoherence debrief cleanly
    if (!this.outcomeHandled && (this.sim.encounter.phase === 'victory' || this.sim.encounter.phase === 'decohered')) {
      this.outcomeHandled = true;
      this.handleEncounterOutcome();
    }
  }

  private handleEncounterOutcome(): void {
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
        <span style="color:var(--gold)">+${totalXp} XP • +${totalCr} CR (includes +${honorBonusCr} CR Honor Bonus) • Chorus Readability: ${this.dossier.readabilityPct}%</span>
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

  private renderDialogUI(): void {
    // Wallet header
    document.getElementById('ui-xp')!.textContent = `${this.dossier.xp} XP`;
    document.getElementById('ui-credits')!.textContent = `${this.dossier.credits} CR`;
    document.getElementById('ui-readability')!.textContent = `READ: ${this.dossier.readabilityPct}%`;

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
    this.restartBtn.textContent = player.flight?.chorus ? 'RETRY CHORUS' : this.sim.survey ? 'RESTART EXPEDITION' : 'RESTART SORTIE';
    this.launchResumeBtn.textContent = this.sim.survey
      ? 'RESUME EXPEDITION'
      : this.sim.tickCount > 0 && !this.outcomeHandled ? 'RESUME FLIGHT' : 'LAUNCH INTO THE CURRENT';

    // Update active tab styling
    for (const btn of this.dialog.querySelectorAll<HTMLButtonElement>('.tab-btn')) {
      btn.classList.toggle('active', btn.dataset.tab === this.activeTab);
    }
    for (const p of this.dialog.querySelectorAll('.tab-panel')) {
      p.classList.toggle('active', p.id === `panel-${this.activeTab}`);
    }

    this.renderMissionsTab();
    this.renderHangarTab();
    this.renderJevTab();
    this.renderControlsTab();
  }

  private renderMissionsTab(): void {
    const panel = document.getElementById('panel-missions')!;
    const f = flightOf(this.sim.getPlayer()!);
    panel.innerHTML = `
      ${routeBoard(f)}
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
      if (!f.expedition || f.chorus) this.loadEncounter(region(FLIGHT_WORLDS[0]), false, true);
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
      <div class="section-heading">AIRCRAFT PROGRESSION (RIDE → REDIRECT → AUTHOR THE FLOW)</div>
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
              ? 'TEST-PILOT LAB UNLOCK: ON (All 3 Cockpits Selectable)'
              : 'ENABLE TEST-PILOT LAB PREVIEW (Try Tier 2 Saucer & Tier 3 Stardust Now)'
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
          <div class="lbl">CHORUS READABILITY (BRIER)</div>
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
          <tr><td><kbd>Q</kbd> / <kbd>E</kbd></td><td>T1: Rudder Yaw • <strong>T2 Velvet Saucer: Holonomic Coandă Lateral Slide!</strong> • T3: MHD Slip</td></tr>
          <tr><td><kbd>Space</kbd> / <strong>Orbital jets</strong></td><td>With CHORUS above 1,100 m, hold Space to select the jets. Slide left or right with Q/E, rise with ${pitchKeys(this.invertPitch).up} or sink with ${pitchKeys(this.invertPitch).down}. Watch the left glove. Shift opens the forward valve in green. X fires the braking jets in amber. Release Space to restore the main drive.</td></tr>
          <tr><td><kbd>Z</kbd> / <kbd>M</kbd> (Hold)</td><td><strong>Peripheral Wing-Glance</strong> — <kbd>Z</kbd> glance +42° Left, <kbd>M</kbd> glance -42° Right out curved side canopy glass (100% keyboard-only, spring-return on release)</td></tr>
          <tr><td><kbd>Mouse Drag</kbd> / <kbd>C</kbd></td><td><strong>Bubble-Canopy Free-Look</strong> — drag canvas to orbit pilot head (±75° yaw, -22°..+45° pitch to inspect clouds, rings &amp; exterior wings); release springs back or tap <kbd>C</kbd> to lock / re-center</td></tr>
          <tr><td><kbd>Shift</kbd> / <kbd>X</kbd> (or <kbd>+</kbd>/<kbd>-</kbd>)</td><td><strong>Persistent Smooth Throttle Quadrant</strong> — <kbd>Shift</kbd> advances &amp; holds exact power output; <kbd>X</kbd> retards &amp; holds; double-tap <kbd>X</kbd> or <kbd>0</kbd>/<kbd>Backspace</kbd> = instant <code>0% IDLE GLIDE</code> • <strong>Click 3D Throttle</strong> cycles detents</td></tr>
          <tr><td><kbd>N</kbd> / <kbd>Ctrl</kbd> / <kbd>RMB</kbd> / <kbd>2×Shift</kbd></td><td><strong>Boost</strong> — Bank and pull, release both, then ignite as the load falls to earn a whip-carve. Early thrust still accelerates the craft.</td></tr>
          <tr><td><kbd>Y</kbd> / <strong>Flight Chart</strong></td><td>Set up the next approach or practice a completed line in its world. Earn <strong>9, 12 and 15 g</strong> of short-burst support. Unload to refill the cradle. Above 7.5 g at the seat, sustained load can cause blackout.</td></tr>
          <tr><td><strong>Recovery</strong></td><td>Ease the pull and level with <kbd>A</kbd> or <kbd>D</kbd>. Follow the stall cue for nose down <kbd>${pitchKeys(this.invertPitch).down}</kbd> or nose up <kbd>${pitchKeys(this.invertPitch).up}</kbd>.</td></tr>
          <tr><td><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> / <kbd>Tab</kbd> / <strong>Click 3D CRT</strong></td><td><strong>3-Mode Tactical CRT MFD</strong> — Direct select or cycle <code>1:AERO</code> (gold hull, cyan seat, pale best pass • press 1 again for CL-α &amp; terrain) → <code>2:NAV RADAR</code> (360° Lift &amp; Landmarks) → <code>3:ORBIT</code> (Oberth Slingshot)</td></tr>
          <tr><td><kbd>R</kbd> / <strong>Click VHF Radio</strong></td><td>In formation, request a live bearing to Velvet from any CRT page. In orbit, R projects up to 12 seconds at fixed attitude and current power or centered Space jets, ending at reentry or contact. PASS marks closest approach. RANGE gives separation now or at the end of the forecast. BEND gives the net left or right change in velocity from drive and gravity. Return to the live tail scope with <kbd>U</kbd>. Request a survey bearing or passage instructions in a solo expedition. Ask for local lift and landmarks in a sortie.</td></tr>
          <tr><td><strong>Click / Scroll 3D Cockpit</strong></td><td>Click <strong>CWP Pods</strong> (1.6s BITE test), <strong>Trim Wheel</strong> (Auto-Trim / Scroll Wheel to fine-trim), <strong>Flap Lever</strong> (Latch), <strong>Rear Mirror</strong> (<kbd>U</kbd> for tail check), <strong>Gravitometer</strong> &amp; dials!</td></tr>
          <tr><td><kbd>4</kbd>–<kbd>9</kbd> / <strong>Crosswind</strong></td><td>Hold the number in brackets and tap a direction for one measured stroke. Press the opposite direction to cancel. Use direct roll through the countdown. Read horizontal wind (H), vertical lift (V) and drag (D) in J/kg.</td></tr>
          <tr><td><kbd>Space</kbd> / <strong>Water entry</strong></td><td>Hold nose down over deep water to dive, then ease off. Use Space for Sol flaps or Velvet jets. On Stardust, use <kbd>N</kbd> to cut drag. Add <kbd>Space</kbd> in the rising vent to catch the water jet with the rim, then release both at the ring load call. The guided dive starts in sheltered water. Offshore starts beyond the reef.</td></tr>
          <tr><td><kbd>F</kbd> or <kbd>J</kbd> (Hold)</td><td><strong>Resonance Lock</strong> — hold rival in cone while laminar to decohere their Harmony</td></tr>
          <tr><td><kbd>K</kbd> or <kbd>Enter</kbd> (Tap)</td><td><strong>Harmonic Toroid Disc</strong> — fluid-advected Magnus spinning disc (tap on 120 BPM beat for Gold Overdrive!)</td></tr>
          <tr><td><kbd>H</kbd> / <strong>Overhead LAW Switch</strong></td><td>Cycle 3-Mode <strong>Flight Control Law</strong> (<code>SAS</code> PIO damping → <code>TRIM-HOLD</code> hands-off attitude/bank hold → <code>DIRECT</code> raw manual authority)</td></tr>
          <tr><td><kbd>I</kbd> / <strong>Overhead DE-ICE Switch</strong></td><td>Toggle <strong>Bleed-Air Anti-Ice &amp; Pitot Heat</strong> (diverts 8% engine thrust to actively melt alpine wing ice, demist canopy frost &amp; thaw frozen pitot-static airspeed)</td></tr>
          <tr><td><kbd>L</kbd> / <strong>Hangar Lighting</strong></td><td>Cycle <strong>Time-of-Day Lighting Preset</strong> (<code>GOLDEN HOUR</code> → <code>HIGH NOON</code> → <code>ALPENGLOW</code> — dynamically shifts sun angle, cliff/arch shadows &amp; cockpit sun-beams)</td></tr>
          <tr><td><kbd>V</kbd></td><td>Toggle <strong>Pure Flow Mode</strong> (Collimated helmet visor HMD optics off — fly by physical cockpit instruments, headset acoustics &amp; streamlines!)</td></tr>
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
      this.loadEncounter(ENCOUNTERS[0], true);
      this.renderDialogUI();
    });
  }
}

new LaminarApp();
