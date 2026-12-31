import { crewTitle } from '../hud/crewTitle';
import { RouteGuide } from '../hud/routeGuide';
import type { ParkourCourse } from '../sim/surface/parkourCoursesA';
import { projectVelocity } from '../hud/flightPath';
import { SPACE_ALTITUDE } from '../sim/passage';
import { bodyPullAtDistance, STANDARD_GRAVITY } from '../sim/gravity';
import { CHORUS } from '../sim/chorus';
import { bearingLive, chorusGuidance, crewWarning, escapePlot, maneuverReply, formationBearing, hasContact, isTransmission } from '../cockpit/formationScope';
import { instructorTemplate, pitchText, stallAction } from '../hud/pitchGuidance';
import { instruments, recoveryAction, mediumReport, routeLabel, timedAction, stallStroke } from '../cockpit/flightInstruments';
import { helmetChannel, RadioCaption } from '../hud/helmetChannel';
import type { PlayerDossier } from '../ai/dossier';
import type { JevTelemetrySnapshot } from '../ai/jevClient';
import {
  DirectiveDirector,
  type DirectiveFrameInput,
  type EncounterDirectiveSeed,
} from '../hud/directiveDirector';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { FLIGHT_WORLDS, type FlightState, type FlightWorld } from '../sim/flightMastery';
import type { HarmonicScannerOutput, ScannerBearingCone } from '../sim/discoveryAtlas';
import type { FluidSimEngine, SpaceDynamicsTelemetry } from '../sim/engine';
import { bodyAxes, clamp, smoothstep, vLen, vNorm, vSub } from '../sim/math';
import type { OrbitingBodyRuntime, SimSignals } from '../sim/types';
import type {
  CameraMode,
  JourneymanToolKind,
  LocomotionVisorTelemetry,
  ParkourVerbKind,
  SurfaceMaterialKind,
  VehicleMode,
} from '../sim/vehicleMode';
import type { WorldRenderer } from './worldRenderer';

export interface OnFootHudData {
  mode: VehicleMode;
  course?: ParkourCourse;
  courseTimeSec?: number;
  courseBestMs?: number;
  runnerX?: number;
  runnerY?: number;
  runnerVy?: number;
  runnerZ?: number;
  runnerYaw?: number;
  sequenceLabel?: string;
  sequenceTiming?: string;
  speedMps?: number;
  speedMs?: number;
  flowMeter?: number;
  flowSpeed?: number;
  chainRank?: number;
  chainTimer?: number;
  parkourVerb?: ParkourVerbKind | string;
  verbLabel?: string;
  stamina?: number;
  heatLoad?: number;
  frostLoad?: number;
  surfaceKind?: SurfaceMaterialKind;
  wading?: boolean;
  swimming?: boolean;
  hydroSkipping?: boolean;
  wallRunSide?: -1 | 0 | 1;
  activeTool?: JourneymanToolKind;
  cameraMode?: CameraMode;
  firstPerson?: boolean;
  interactPrompt?: string;
  interactCategory?: string;
  interactActionVerb?: string;
  interactLabel?: string;
  interactRequiredTool?: JourneymanToolKind;
  interactRequiredToolMissing?: boolean;
  interactRequiredToolHint?: string;
  interactHoldProgress?: number;
  /** Separate active handheld tool readout (e.g. `LOCK 123m` / `PULSE SCAN`), decoupled from `[E]` interact pill. */
  toolPrompt?: string;
  grounded?: boolean;
  aglM?: number;
  /** Eye submersion depth below water surface (m); shows compact .hud-breath-bar when > 1.5m. */
  submersionM?: number;
  /** Underwater O2 percentage (0..100). */
  breathPct?: number;
  /** Passive Harmonic Resonance Scanner readout (bearing cone & strength only — zero distance/coords). */
  scanner?: Readonly<HarmonicScannerOutput> | null;
  scannerActive?: boolean;
  scannerBearingCone?: ScannerBearingCone;
  scannerSignalStrength?: number;
  scannerPulseRateHz?: number;
  /** Active handheld scanner sweep pulse alpha (0..1) driving cyan bar sweep without leaking distance/coords. */
  scannerPulseAlpha?: number;
  /** Subtle 1P rangefinder reticle state (shown strictly in on_foot 1P with rangefinder equipped). */
  rangefinderActive?: boolean;
  rangefinderLocked?: boolean;
  rangefinderDistM?: number;
  rangefinderLabel?: string;
  pureFlowDisabled?: boolean;
  headingDeg?: number;
  elevationM?: number;
  /** Optional direct pass-through of `sim.getLocomotionVisorTelemetry()`. */
  telemetry?: Readonly<LocomotionVisorTelemetry>;
  /** Optional required claim mode when inside a secret radius in the wrong mode (zero spoiler leak). */
  wrongModeHint?: string | null;
  /** Optional distance (m) to the parked aircraft while on foot; shows `CRAFT X.XM` chip when finite & < 25m. */
  parkedCraftDistM?: number;
}

export interface SpaceDynamicsHudData {
  mode?: VehicleMode;
  telemetry?: Readonly<SpaceDynamicsTelemetry> | null;
  machNumber?: number;
  machBoomActive?: boolean;
  sonicBoomCrossedThisTick?: boolean;
  maxQLoad?: number;
  maxQOverstressed?: boolean;
  entryCorridor?: 'OPTIMAL' | 'STEEP' | 'SHALLOW' | '';
  reentryHeatFactor?: number;
  velY?: number;
  speedMs?: number;
  karmanFraction?: number;
  reentryActive?: boolean;
  vhfBlackoutActive?: boolean;
  isChorus?: boolean;
  cloudPunchEvent?: 'NONE' | 'ENTER_BASE' | 'EXIT_TOP' | 'EXIT_BASE' | 'ENTER_TOP';
  cloudPunchedOutThisTick?: boolean;
  cloudPunchedInThisTick?: boolean;
  cloudWhiteoutBloom?: number;
  cloudBreakoutImpulse?: number;
  dt?: number;
  pureFlowDisabled?: boolean;
}

const VALID_SCANNER_CONES: ReadonlySet<string> = new Set([
  'AHEAD',
  'LEFT',
  'RIGHT',
  'BEHIND',
  'NONE',
]);

const ONFOOT_VERB_FALLBACK_LABELS: Readonly<Record<string, string>> = Object.freeze({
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

function resolveOnFootVerbTone(verb: string): '' | 'tone-gold' | 'tone-cyan' | 'tone-crimson' {
  switch (verb) {
    case 'speed_vault':
    case 'kong_vault':
    case 'wall_kick':
    case 'springboard':
    case 'thermal_vault':
      return 'tone-gold';
    case 'horiz_wall_run_l':
    case 'horiz_wall_run_r':
    case 'vert_wall_climb':
    case 'hydro_skip':
    case 'vine_swing':
    case 'ledge_mantle':
    case 'cat_leap':
      return 'tone-cyan';
    case 'stumble':
      return 'tone-crimson';
    default:
      return '';
  }
}

function sanitizeInteractPrompt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/^(?:\[E\]|E:|\(E\))\s*/i, '').trim();
}

function resolveCloudPunchLabel(
  event: 'NONE' | 'ENTER_BASE' | 'EXIT_TOP' | 'EXIT_BASE' | 'ENTER_TOP'
): string {
  switch (event) {
    case 'EXIT_TOP':
      return 'CLOUD BREAKOUT // CAVOK';
    case 'EXIT_BASE':
      return 'CLEAR BELOW DECK';
    case 'ENTER_TOP':
    case 'ENTER_BASE':
      return 'CLOUD DECK ENTRY';
    default:
      return '';
  }
}

/**
 * Shared reentry corridor gate for `#hud-corridor-badge` and `#hud-orbital-pill`.
 * Strictly returns false in cold vacuum (`karmanFraction >= 1.02 && reentryHeat <= 0.05`)
 * so `OPTIMAL` / `STEEP` / `SHALLOW` never leak above the Kármán line.
 */
export function isInReentryCorridorRegime(
  karmanFraction: number,
  reentryHeat: number,
  reentryActive: boolean,
  velY: number,
  speed: number
): boolean {
  const safeKarman = Number.isFinite(karmanFraction) ? karmanFraction : 0;
  const safeHeat = Number.isFinite(reentryHeat) ? clamp(reentryHeat, 0, 1) : 0;
  const safeVelY = Number.isFinite(velY) ? velY : 0;
  const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  if (safeKarman >= 1.02 && safeHeat <= 0.05) {
    return false;
  }
  return (
    safeHeat > 0.05 ||
    Boolean(reentryActive) ||
    (safeVelY < -4 && safeKarman >= 0.48 && safeKarman < 1.02 && safeSpeed >= 80)
  );
}

function isTransientCameraToastText(text: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith('CAMERA //') ||
    trimmed.startsWith('JOURNEYMAN CAM //') ||
    trimmed.startsWith('SPEEDER CAM //')
  );
}

function formatWrongModeToken(token: string, onFoot: boolean, mode: VehicleMode): string {
  switch (token) {
    case 'on_foot':
      return onFoot ? 'STEP ONTO DRY LAND' : 'ON FOOT [7]';
    case 'parkour':
      return onFoot ? 'CHAIN PARKOUR VERB [SPACE/C]' : 'PARKOUR CHAIN [7 · SPACE/C]';
    case 'hoverboard':
      return 'HOVERBOARD [4]';
    case 'windsurf':
      return 'WINDSURF [5]';
    case 'aircraft':
      return 'AIRCRAFT [O]';
    case 'low_pass':
      return mode === 'aircraft' ? 'DESCEND FOR LOW PASS (<95M)' : 'LOW PASS IN AIRCRAFT [O]';
    case 'submerged':
      return onFoot ? 'DIVE [C]' : 'DIVE ON FOOT [7]';
    default:
      return token.replace(/_/g, ' ').toUpperCase();
  }
}

export function formatWrongModeHint(
  raw: string | null | undefined,
  mode: VehicleMode = 'aircraft'
): string {
  if (!raw) return '';
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return '';
  const onFoot = mode === 'on_foot';
  if (cleaned.includes('/')) {
    const parts = cleaned
      .split('/')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 1) {
      return formatWrongModeHint(parts[0], mode);
    }
    if (parts.length > 1) {
      const uniqueLabels: string[] = [];
      for (let i = 0; i < parts.length; i++) {
        const label = formatWrongModeToken(parts[i], onFoot, mode);
        if (label && !uniqueLabels.includes(label)) {
          uniqueLabels.push(label);
        }
      }
      if (uniqueLabels.length === 1) {
        const single = parts[0];
        if (
          single === 'low_pass' ||
          single === 'submerged' ||
          single === 'parkour' ||
          single === 'on_foot'
        ) {
          return formatWrongModeHint(single, mode);
        }
        return `RESONANCE DETECTED · SWITCH TO ${uniqueLabels[0]}`;
      }
      if (uniqueLabels.length > 1) {
        const allSwitchModes = parts.every(
          (p) =>
            p === 'hoverboard' ||
            p === 'windsurf' ||
            p === 'aircraft' ||
            (p === 'on_foot' && !onFoot)
        );
        return allSwitchModes
          ? `RESONANCE DETECTED · SWITCH TO ${uniqueLabels.join(' / ')}`
          : `RESONANCE DETECTED · ${uniqueLabels.join(' / ')}`;
      }
    }
    return '';
  }
  switch (cleaned) {
    case 'on_foot':
      return onFoot
        ? 'RESONANCE DETECTED · STEP ONTO DRY LAND'
        : 'RESONANCE DETECTED · SWITCH TO ON FOOT [7]';
    case 'parkour':
      return onFoot
        ? 'RESONANCE DETECTED · CHAIN PARKOUR VERB [SPACE/C]'
        : 'RESONANCE DETECTED · USE PARKOUR CHAIN [7 · SPACE/C]';
    case 'hoverboard':
      return 'RESONANCE DETECTED · SWITCH TO HOVERBOARD [4]';
    case 'windsurf':
      return 'RESONANCE DETECTED · SWITCH TO WINDSURF [5]';
    case 'aircraft':
      return 'RESONANCE DETECTED · SWITCH TO AIRCRAFT [O]';
    case 'low_pass':
      return mode === 'aircraft'
        ? 'RESONANCE DETECTED · DESCEND FOR LOW PASS (<95M)'
        : 'RESONANCE DETECTED · LOW PASS IN AIRCRAFT [O]';
    case 'submerged':
      return onFoot
        ? 'RESONANCE DETECTED · DIVE [C]'
        : 'RESONANCE DETECTED · DIVE ON FOOT [7]';
    default:
      return `RESONANCE DETECTED · ${raw.trim().replace(/_/g, ' ').toUpperCase()}`;
  }
}

const ONFOOT_TOOL_LABELS: Readonly<Record<JourneymanToolKind, string>> = Object.freeze({
  none: '',
  scanner: 'SCANNER',
  rangefinder: 'RANGE',
  grapple: 'GRAPPLE',
  repair: 'REPAIR',
});

export interface SpeederHudData {
  mode: VehicleMode;
  speedMs: number;
  surfaceKind: SurfaceMaterialKind;
  clearanceM: number;
  boostCharge: number;
  boostLevel: number;
  carveAngleRad?: number;
  sailAngleRad?: number;
  apparentWindSpeed?: number;
  apparentWindAngleRad?: number;
  foiling?: boolean;
  foilDeploy?: number;
  landSkateDeploy?: number;
  trickLabel?: string;
  trickCombo?: number;
  trickTimer?: number;
  timingGrade?: string;
  pureFlowDisabled?: boolean;
  cameraMode?: CameraMode;
  transitionActive?: boolean;
  transitionLabel?: string;
  transitionProgress?: number;
  transitionTargetMode?: VehicleMode;
  /** Passive Harmonic Resonance Scanner readout (bearing cone & strength only — zero distance/coords). */
  scanner?: Readonly<HarmonicScannerOutput> | null;
  scannerActive?: boolean;
  scannerBearingCone?: ScannerBearingCone;
  scannerSignalStrength?: number;
  scannerPulseRateHz?: number;
  /** Optional required claim mode when inside a secret radius in the wrong mode (zero spoiler leak). */
  wrongModeHint?: string | null;
}

const SURFACE_BADGE_LABELS: Record<SurfaceMaterialKind, string> = {
  water: 'WATER',
  snow: 'SNOW',
  ice: 'ICE',
  sand: 'SAND',
  obsidian: 'OBSIDIAN',
  salt: 'SALT',
  grass: 'GRASS',
  rock: 'ROCK',
  dock: 'DOCK',
};

const SURFACE_BADGE_COLORS: Record<SurfaceMaterialKind, string> = {
  water: '#38e8f2',
  snow: '#d6ecff',
  ice: '#7ee6ff',
  sand: '#f2bd68',
  obsidian: '#ff8a4c',
  salt: '#e8e6da',
  grass: '#5fe094',
  rock: '#adb8c4',
  dock: '#38f8b0',
};

const SPEEDER_CAM_TAG: Record<CameraMode, string> = {
  first_person: '1P',
  chase: 'CHASE',
  low_action: 'LOW',
  orbit: 'ORBIT',
};

// In crew flight the VHF and guidance share the band directly below the
// mirror. Reserve two lines before projecting even a steeply banked scale.
// Mirror the CSS clamp without forcing layout during the draw.
export function pitchLadderTop(width: number, height: number, crew: boolean): number {
  if (!crew) return Math.max(188, Math.round(height * 0.245));
  const size = clamp(width * 0.01, 12, 16);
  const band = height >= 680 ? 0.31 : 0.295;
  return Math.max(188, Math.ceil(height * band + 2.5 * size + 3));
}

/** On small displays the CRT is only a few pixels tall per character.
 * Keep the live turn beside the command, then the signed work below it.
 * A power interruption freezes the previous work. Label it accordingly. */
export function crosswindVisor(cue: string, width: number, flight?: Readonly<FlightState>) {
  const c = flight?.chorus;
  if (!cue || width > 1152 || flight?.world !== 'calibration' || c?.mode !== 'practice' ||
      c.joined || !c.glide.crosswind || !c.glide.receipt || !c.energyCue) return cue;
  const { target, receipt } = c.glide;
  const aim = target.replace(/^\[\d\] /, '');
  const bank = aim.startsWith('BANK ') || aim.startsWith('FLARE ') || aim.startsWith('CLIMB ');
  const last = target.startsWith('LAST · ');
  return cue + (bank ? ' · ' + aim : '') + '\n' + (last ? 'LAST · ' : '') + receipt;
}

const BIOME_HUD_SHORT: Record<string, string> = {
  aurelia_mesa: 'ALPINE',
  calypso_canyon: 'RAINFOREST',
  saturnia_spires: 'OCEAN',
  hyperion_trench: 'DESERT',
  obsidian_caldera: 'CALDERA',
  aurora_fjord: 'AURORA',
  orion_ridge: 'TWILIGHT',
  orrery_lab: 'TRAVERSE',
};

const CLIMATE_HUD_TAG: Record<string, string> = {
  alpine_mountains: 'ALPINE',
  tropical_jungle: 'RAINFOREST',
  open_ocean: 'OCEAN',
  arid_desert: 'DESERT',
  volcanic_caldera: 'VOLCANIC',
  polar_aurora: 'AURORA',
  twilight_ridge: 'TWILIGHT',
  grand_traverse: 'TRAVERSE',
};

// Biome-aware Venturi HMD cue phrasing (keyed by climate id; terrain biomes resolve via their climate tag)
const VENTURI_CUE_BY_CLIMATE: Record<string, string> = {
  tropical_jungle: 'HMD // KARST VENTURI SURGE',
  alpine_mountains: 'HMD // ALPINE VENTURI SURGE',
  open_ocean: 'HMD // ARCH VENTURI SURGE',
  arid_desert: 'HMD // ERG VENTURI SURGE',
  volcanic_caldera: 'HMD // CALDERA THERMAL SURGE',
  polar_aurora: 'HMD // FJORD VENTURI SURGE',
  twilight_ridge: 'HMD // SLATE RIDGE VENTURI',
};
const VENTURI_CUE_BY_TAG: Record<string, string> = {
  RAINFOREST: VENTURI_CUE_BY_CLIMATE.tropical_jungle,
  ALPINE: VENTURI_CUE_BY_CLIMATE.alpine_mountains,
  OCEAN: VENTURI_CUE_BY_CLIMATE.open_ocean,
  DESERT: VENTURI_CUE_BY_CLIMATE.arid_desert,
  VOLCANIC: VENTURI_CUE_BY_CLIMATE.volcanic_caldera,
  CALDERA: VENTURI_CUE_BY_CLIMATE.volcanic_caldera,
  AURORA: VENTURI_CUE_BY_CLIMATE.polar_aurora,
  TWILIGHT: VENTURI_CUE_BY_CLIMATE.twilight_ridge,
};
const VENTURI_CUE_FALLBACK = 'HMD // RIDGE VENTURI SURGE';

const WORLD_SHORT_TAG: Record<FlightWorld, string> = {
  calibration: 'AURELIA',
  twin_mirrors: 'PELAGIA',
  roche_slingshot: 'ORION',
  grand_harmonic: 'SAHARA',
  velvet_shear: 'CALYPSO',
  vulcan_caldera: 'VULCAN',
  borealis_fjord: 'BOREALIS',
  free_flight: 'GAIA',
};

function resolveVenturiCue(climateId: string, biomeId: string): string {
  return (
    VENTURI_CUE_BY_CLIMATE[climateId] ??
    VENTURI_CUE_BY_CLIMATE[biomeId] ??
    VENTURI_CUE_BY_TAG[CLIMATE_HUD_TAG[climateId] ?? BIOME_HUD_SHORT[biomeId] ?? ''] ??
    VENTURI_CUE_FALLBACK
  );
}

// Arc geometry for the integrated circular Harmony (left) & Lock (right) optical arcs around boresight
const RETICLE_ARC_R = 32;
const RETICLE_ARC_SPAN_DEG = 110;
const RETICLE_ARC_LEN = (RETICLE_ARC_R * RETICLE_ARC_SPAN_DEG * Math.PI) / 180;
const MARKER_POOL_SIZE = 16;

interface PitchRungSlot {
  readonly el: SVGGElement;
  readonly deg: number;
  readonly rad: number;
  readonly cosP: number;
  readonly sinP: number;
  visible: boolean;
}

interface MarkerPoolSlot {
  readonly rootEl: HTMLDivElement;
  readonly shapeEl: HTMLDivElement;
  readonly metaEl: HTMLDivElement;
  readonly primarySpan: HTMLSpanElement;
  readonly secondarySpan: HTMLSpanElement;
  visible: boolean;
  rootClass: string;
  shapeClass: string;
  shapeVisible: boolean;
  metaClass: string;
  primaryClass: string;
  secondaryClass: string;
  secondaryVisible: boolean;
  primaryText: string;
  secondaryText: string;
  transformStr: string;
  opacityStr: string;
}

interface ProjectedMarkerDescriptor {
  priority: number;
  origY: number;
  origX: number;
  x: number;
  y: number;
  halfW: number;
  topExtent: number;
  botExtent: number;
  rootClass: string;
  shapeClass: string;
  shapeVisible: boolean;
  metaClass: string;
  primaryClass: string;
  secondaryClass: string;
  secondaryVisible: boolean;
  primaryText: string;
  secondaryText: string;
  scale: number;
  opacity: number;
}

function polarArcPath(radius: number, startDeg: number, endDeg: number): string {
  const s = (startDeg * Math.PI) / 180;
  const e = (endDeg * Math.PI) / 180;
  const x1 = Math.cos(s) * radius;
  const y1 = Math.sin(s) * radius;
  const x2 = Math.cos(e) * radius;
  const y2 = Math.sin(e) * radius;
  const sweep = endDeg > startDeg ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 0 ${sweep} ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/**
 * Pure Collimated Optical Pilot Helmet HMD Visor Projection:
 * - ZERO opaque browser-game boxes anywhere in live flight!
 * - Crisp collimated phosphor-cyan / emerald-green / aviation-amber optical vector symbology
 *   with razor-sharp dark halo + optical phosphor glow for instant readability over both
 *   blinding alpine snow / desert sand AND dark basalt / midnight ocean.
 * - Integrated circular Harmony (port arc) & Lock/Beat (starboard arc) directly around the
 *   collimated center boresight reticle (replaces bottom Harmony bar completely).
 * - True 3D-projected Prograde Flight-Path Vector (FPM), roll-stabilized Pitch Ladder & Horizon.
 * - Collimated Helmet Visor Hazard Warning Optics (animated ▲ PULL UP ▲, ⚠ STALL, ❄ AIRFRAME ICE, ⚡ OVER-G)
 *   + whisper-crisp single-line atmospheric helmet cues (`HMD // ...`) synced with cockpit CWP lamps.
 * - Whisper-clean Headset VHF Radio Comms Optical Line (`[VHF 243.0 RX] ...`) + `isRadioRxActive()`
 *   so main.ts pulses the physical cockpit VHF RX lamp & 3D helmet visor 1:1.
 * - Supports V key -> PURE FLOW MODE (visor symbology cleanly stripped).
 */
export class FlightHud {
  private readonly root: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly targetMarkersEl: HTMLElement;
  private readonly canopySvgEl: SVGSVGElement;
  private readonly ladderGroupEl: SVGGElement;
  private readonly reticleGroupEl: SVGGElement;
  private readonly beatTicksEl: SVGGElement;
  private readonly harmonyArcEl: SVGPathElement;
  private readonly lockArcEl: SVGPathElement;
  private readonly boresightEl: SVGGElement;
  private readonly fpmEl: SVGGElement;
  private readonly aftEl: SVGTextElement;
  private readonly aoaTetherEl: SVGLineElement;
  private readonly speedLabelEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly machEl: HTMLElement;
  private readonly thrustChipEl: HTMLElement;
  private readonly thrSpoolEl: HTMLElement;
  private readonly thrLeverEl: HTMLElement;
  private readonly boostFillEl: HTMLElement;
  private readonly boostChipEl: HTMLElement;
  private readonly altEl: HTMLElement;
  private readonly aglEl: HTMLElement;
  private readonly aoaEl: HTMLElement;
  private readonly gLoadEl: HTMLElement;
  private readonly gZoneEl: HTMLElement;
  private readonly perfFillEl: HTMLElement;
  private readonly trimValEl: HTMLElement;
  private readonly trimTrackEl: HTMLElement;
  private readonly trimPipEl: HTMLElement;
  private readonly sasChipEl: HTMLElement;
  private readonly gravChipEl: HTMLElement;
  private readonly flowEl: HTMLElement;
  private readonly chainChipEl: HTMLElement;
  private readonly apexChainEl: HTMLElement;
  private readonly apexRankEl: HTMLElement;
  private readonly apexGradeEl: HTMLElement;
  private readonly apexLabelEl: HTMLElement;
  private readonly apexBarEl: HTMLElement;
  private readonly agsmRowEl: HTMLElement;
  private readonly agsmLabelEl: HTMLElement;
  private readonly agsmValEl: HTMLElement;
  private readonly agsmTrackEl: HTMLElement;
  private readonly agsmFillEl: HTMLElement;
  private readonly orbitalPillEl: HTMLElement;
  private readonly orbitalBaseEl: HTMLElement;
  private readonly orbitalCorridorEl: HTMLElement;
  private readonly orbitalTailEl: HTMLElement;
  private readonly missionMetaEl: HTMLElement;
  private readonly objectiveEl: HTMLElement;
  private readonly planetChipEl: HTMLElement;
  private readonly submersionStripEl: HTMLElement;
  private readonly submersionPipsEl: HTMLElement;
  private readonly submersionCueEl: HTMLElement;
  private readonly directiveBannerEl: HTMLElement;
  private readonly directiveCatEl: HTMLElement;
  private readonly directiveHeadlineEl: HTMLElement;
  private readonly directiveBodyEl: HTMLElement;
  private readonly directiveKeysEl: HTMLElement;
  private readonly directiveDockTextEl: HTMLElement;
  private readonly directiveProgressEl: HTMLElement;
  private readonly insightEl: HTMLElement;
  private readonly insightCatEl: HTMLElement;
  private readonly insightHeadlineEl: HTMLElement;
  private readonly insightBodyEl: HTMLElement;
  private readonly insightKeysEl: HTMLElement;
  private readonly insightProgressEl: HTMLElement;
  private readonly radioEl: HTMLElement;
  private readonly radioTextEl: HTMLElement;
  private readonly jevBadgeEl: HTMLElement;
  private readonly hazardVectorEl: HTMLElement;
  private readonly hazardPrimaryEl: HTMLElement;
  private readonly hazardSubEl: HTMLElement;
  private readonly phenomenonCueEl: HTMLElement;
  private readonly ladderClipRectEl: SVGRectElement;
  private readonly visorHdgEl: SVGTextElement;
  private readonly pitchRungs: PitchRungSlot[];
  private readonly markerPool: MarkerPoolSlot[];
  private readonly markerDescriptors: ProjectedMarkerDescriptor[];
  private readonly director = new DirectiveDirector();
  private readonly directiveInput: DirectiveFrameInput = {
    simTime: 0,
    encounterId: '',
    activeHazard: false,
    terrainHazard: false,
    overGHazard: false,
    calibrationGateIndex: -1,
    calibrationGateTotal: 0,
    calibrationGateKind: '',
    calibrationGateLabel: '',
    calibrationComplete: false,
    aliveRivals: 0,
    initialRivals: 0,
    throttleLever: 0.55,
    recentThrottleDetent: false,
    boostOverheated: false,
    whipWindowSec: 0,
    recentWhipCarve: false,
    gLoad: 1,
    greyoutLevel: 0,
    cerebralPerfusion: 1,
    glocActive: false,
    alocRecovery: 0,
    recentGlocWakeUp: false,
    isStalled: false,
    localG: 1,
    oberthWindow: 0,
    oberthMultiplier: 1,
    tidalSaddle: 0,
    slingshotChain: 0,
    recentSlingshot: false,
    dominantBodyName: '',
    groundEffect: 0,
    soarBoostPulse: 0,
    leewardRotor: 0,
    icingFactor: 0,
    antiIceEnabled: false,
    agl: 200,
  };
  private lastEncounterId = '';
  private lastEncounterIsExpedition = false;
  private initialRivalCount = 0;
  private lastDirStage = '';
  private lastDirTone = '';
  private lastDirVis = false;
  private lastDirSuppressed = false;
  private worldEntrySuppressed = false;
  private lastDirCat = '';
  private lastDirHeadline = '';
  private lastDirBody = '';
  private lastDirKeys = '';
  private lastDirDock = '';
  private lastDirProgQ = -1;
  private lastInsVis = false;
  private lastInsTone = '';
  private lastInsId = '';
  private lastInsProgQ = -1;
  // Zero-churn dirty-check cache for optical rail & alert DOM widgets
  private lastPureFlow = false;
  private lastVignetteShadow = '';
  private lastSpeedLabel = 'IAS';
  private lastSpeed = '';
  private lastSpeedInfo = '';
  private lastPitotIced = false;
  private lastSpeedTooFast = false;
  private lastThrSpoolQ = -1;
  private lastThrLeverQ = -1;
  private lastThrChip = '';
  private lastThrGlide = false;
  private lastThrOverdrive = false;
  private lastThrMaxPow = false;
  private lastBoostPct = -1;
  private lastBoostChip = '';
  private lastBoostOverheat = false;
  private lastBoostBurning = false;
  private lastBoostWhipReady = false;
  private lastBoostHarvest = false;
  private lastBoostWarnCrimson = false;
  private lastBoostWarnAmber = false;
  private lastAoa10 = -9999;
  private lastAoaStalled = false;
  private lastTrimPct = -9999;
  private lastTrimActive = false;
  private lastTrimFocus = false;
  private lastSasChip = '';
  private lastSasRaw = false;
  private lastGravChip = '';
  private lastGravPull = false;
  private lastGravSaddle = false;
  private lastAltM = -99999;
  private lastAglM = -99999;
  private lastAglGroundEff = false;
  private lastAglTerrainWarn = false;
  private lastG10 = -9999;
  private lastGAmber = false;
  private lastGCrimson = false;
  private lastGZone = '';
  private lastGZoneGold = false;
  private lastGZoneCrimson = false;
  private lastPerfPct = -1;
  private lastPerfRush = false;
  private lastPerfAmber = false;
  private lastPerfCrimson = false;
  private lastFlowPct = -1;
  private lastFullFlow = false;
  private lastChainText = '';
  private lastApexVis = false;
  private lastApexRankText = '';
  private lastApexGradeText = '';
  private lastApexGradeVis = false;
  private lastApexGradeColor = '';
  private lastApexLabelText = '';
  private ridgeCue = '';
  private ridgeCueUntil = 0;
  private lastApexBarPct = -1;
  private lastApexColor = '';
  private lastApexFlashOn = false;
  private apexPerfectFlash = 0;
  private prevTimingGrade: '' | 'CLEAN' | 'PERFECT' = '';
  private lastAgsmVis = false;
  private lastAgsmLabel = '';
  private lastAgsmVal = '';
  private lastAgsmPct = -1;
  private lastAgsmColor = '';
  private lastAgsmTremor = '';
  private lastOrbitalVis = false;
  private lastOrbitalBase = '';
  private lastOrbitalCorridor = '';
  private lastOrbitalCorridorColor = '';
  private lastOrbitalTail = '';
  private lastOrbitalColor = '';
  private lastRawPlanetName = '';
  private cachedCleanPlanetName = '';
  private lastPlanetChip = '';
  private lastObjectiveText = '';
  private lastMissionMetaText = '';
  private lastJevVis = false;
  private lastJevText = '';
  private lastHazardKind = '';
  private lastHazardPrimary = '';
  private lastHazardSub = '';
  private lastCueText = '';
  private lastCueTone = '';
  private lastPitchDownVisQ = -1;

  private readonly radio = new RadioCaption();
  private receiving = false;
  private hoverAvailable = false;
  private radioCaptionFromCockpit = false;
  private lastRadioText = '';
  private lastRadioIsCameraToast = false;
  private readonly altitudeLabelEl: HTMLElement;
  private readonly supportEl: HTMLElement;
  private lastWet = false;
  private smoothFpmOffsetX = 0;
  private smoothFpmOffsetY = 0;
  private fpmInitialized = false;
  private ladderVisible = true;
  private boresightVisible = true;
  private liveLookHdgStr = '000';
  private liveNoseHdgStr = '000';
  private liveHeadLookOffsetDeg = 0;
  private lastVisorHdgText = '';
  private alertStackActive = false;

  // Cockpit containers hidden cleanly during 3rd-person speeder / boarding views
  private readonly cockpitTopLeftEl: HTMLElement;
  private readonly cockpitLeftTapeEl: HTMLElement;
  private readonly cockpitRightTapeEl: HTMLElement;
  private readonly cockpitAlertStackEl: HTMLElement;
  private speederModeActive = false;

  // Retro-1979 Pure-Flow-compliant Speeder HUD strip elements & dirty-check cache
  private readonly speederStripEl: HTMLElement;
  private readonly speederMetaRowEl: HTMLElement;
  private readonly speederLiveMetricsEl: HTMLElement;
  private readonly speederTransferEl: HTMLElement;
  private readonly speederTransferTargetEl: HTMLElement;
  private readonly speederTransferPctEl: HTMLElement;
  private readonly speederTransferFillEl: HTMLElement;
  private readonly speederTitleEl: HTMLElement;
  private readonly speederCamEl: HTMLElement;
  private readonly speederSpeedMsEl: HTMLElement;
  private readonly speederSpeedKmhEl: HTMLElement;
  private readonly speederSurfaceEl: HTMLElement;
  private readonly speederClearanceLabelEl: HTMLElement;
  private readonly speederClearanceValEl: HTMLElement;
  private readonly speederBoostFillEl: HTMLElement;
  private readonly speederBoostPctEl: HTMLElement;
  private readonly speederTrimLabelEl: HTMLElement;
  private readonly speederTrimPipEl: HTMLElement;
  private readonly speederTrimMetaEl: HTMLElement;
  private readonly speederStanceBadgeEl: HTMLElement;
  private readonly speederTrickBannerEl: HTMLElement;
  private readonly speederTrickGradeEl: HTMLElement;
  private readonly speederTrickLabelEl: HTMLElement;
  private readonly speederTrickComboEl: HTMLElement;
  private readonly speederHintEl: HTMLElement;
  private lastSpeederVis = false;
  private lastSpeederTransitionVis: boolean | null = null;
  private lastSpeederTransferTarget = '';
  private lastSpeederTransferPct = -1;
  private lastSpeederTitle = '';
  private lastSpeederCam = '';
  private lastSpeederMs = -1;
  private lastSpeederKmh = -1;
  private lastSpeederSurface = '';
  private lastSpeederClearLabel = '';
  private lastSpeederClearQ = -999;
  private lastSpeederBoostPct = -1;
  private lastSpeederBoostHot = false;
  private lastSpeederTrimLabel = '';
  private lastSpeederTrimPct = -999;
  private lastSpeederTrimMeta = '';
  private lastSpeederStance = '';
  private lastSpeederStanceVis = false;
  private lastSpeederTrickVis = false;
  private lastSpeederTrickGrade: '' | 'CLEAN' | 'PERFECT' = '';
  private lastSpeederTrickLabel = '';
  private lastSpeederTrickCombo = -1;

  // Space / Reentry aerospace-glass cue pills & hysteresis/flash caches (strictly aircraft mode)
  private readonly spaceCuesEl: HTMLElement;
  private readonly machFlashEl: HTMLElement;
  private readonly maxQTickEl: HTMLElement;
  private readonly maxQLabelEl: HTMLElement;
  private readonly maxQFillEl: HTMLElement;
  private readonly corridorBadgeEl: HTMLElement;
  private readonly vhfBlackoutEl: HTMLElement;
  private readonly cloudPunchEl: HTMLElement;
  private spaceHudExternalOverride = false;
  private machBoomFlashTimer = 0;
  private cloudPunchTimer = 0;
  private cloudPunchActiveLabel = '';
  private vhfBlackoutActive = false;
  private lastSpaceCuesVis = false;
  private lastMachVis = false;
  private lastMachFlashOn = false;
  private lastMaxQVis = false;
  private lastMaxQPct = -1;
  private lastMaxQLabel = '';
  private lastMaxQWarnClass = '';
  private lastMaxQColor = '';
  private lastCorridorVis = false;
  private lastCorridorText = '';
  private lastCorridorClass = '';
  private lastVhfBlackoutVis = false;
  private lastCloudPunchVis = false;
  private lastCloudPunchText = '';
  private lastCloudPunchOpacity = '';

  // On-foot / Parkour aerospace-glass HUD strip (strictly mode === 'on_foot')
  private readonly onFootStripEl: HTMLElement;
  private routeGuide?: RouteGuide;
  private readonly raceEl: HTMLElement;
  private readonly raceTitleEl: HTMLElement;
  private readonly raceTimeEl: HTMLElement;
  private readonly raceMetaEl: HTMLElement;
  private readonly raceArrowEl: HTMLElement;
  private readonly raceHintEl: HTMLElement;
  private readonly raceKeyEl: HTMLElement;
  private readonly raceProgressEl: HTMLElement;
  private readonly onFootVerbFlashEl: HTMLElement;
  private readonly onFootInteractEl: HTMLElement;
  private readonly onFootInteractKeyEl: HTMLElement;
  private readonly onFootInteractTextEl: HTMLElement;
  private readonly onFootToolPromptEl: HTMLElement;
  private readonly onFootBreathBarEl: HTMLElement;
  private readonly onFootBreathFillEl: HTMLElement;
  private readonly onFootBreathPctEl: HTMLElement;
  private readonly onFootModeTagEl: HTMLElement;
  private readonly onFootSurfaceEl: HTMLElement;
  private readonly onFootToolBadgeEl: HTMLElement;
  private readonly onFootCraftDistEl: HTMLElement;
  private readonly wrongModeHintEl: HTMLElement;
  private readonly onFootSpeedEl: HTMLElement;
  private readonly onFootChainEl: HTMLElement;
  private readonly onFootFlowFillEl: HTMLElement;
  private readonly onFootStaminaPctEl: HTMLElement;
  private readonly onFootStaminaFillEl: HTMLElement;
  private readonly onFootThermalLabelEl: HTMLElement;
  private readonly onFootThermalPctEl: HTMLElement;
  private readonly onFootThermalFillEl: HTMLElement;
  private readonly onFootScannerLabelEl: HTMLElement;
  private readonly onFootScannerPulseFillEl: HTMLElement;
  private readonly scanArcAheadEl: SVGPathElement;
  private readonly scanArcRightEl: SVGPathElement;
  private readonly scanArcBehindEl: SVGPathElement;
  private readonly scanArcLeftEl: SVGPathElement;
  private readonly speederScannerLabelEl: HTMLElement;
  private readonly speederScannerPulseFillEl: HTMLElement;
  private readonly speederScanArcAheadEl: SVGPathElement;
  private readonly speederScanArcRightEl: SVGPathElement;
  private readonly speederScanArcBehindEl: SVGPathElement;
  private readonly speederScanArcLeftEl: SVGPathElement;
  private readonly aircraftScannerEl: HTMLElement;
  private readonly aircraftScannerLabelEl: HTMLElement;
  private readonly aircraftScannerPulseFillEl: HTMLElement;
  private readonly rangefinderReticleEl: HTMLElement;
  private readonly rangefinderLabelEl: HTMLElement;
  private onFootHudVisible = false;
  private lastOnFootVis = false;
  private lastOnFootVerbVis = false;
  private lastOnFootVerbText = '';
  private lastOnFootVerbTone = '';
  private lastOnFootInteractVis = false;
  private lastOnFootInteractKeyVis = true;
  private lastOnFootInteractTone: '' | 'warn' | 'hazard' = '';
  private lastOnFootInteractText = '';
  private lastOnFootToolPromptVis = false;
  private lastOnFootBreathVis = false;
  private lastOnFootBreathPct = -1;
  private lastOnFootBreathLow = false;
  private lastOnFootToolPromptText = '';
  private lastOnFootModeTag = '';
  private lastOnFootSurface = '';
  private lastOnFootToolLabel = '';
  private lastOnFootCraftDistVis = false;
  private lastOnFootCraftDistText = '';
  private lastWrongModeHintVis = false;
  private lastWrongModeHintText = '';
  private lastOnFootSpeedStr = '';
  private lastOnFootChainRank = -1;
  private lastOnFootFlowPct = -1;
  private lastOnFootStaminaPct = -1;
  private lastOnFootStaminaColor = '';
  private lastOnFootThermalLabel = '';
  private lastOnFootThermalPct = -1;
  private lastOnFootThermalColor = '';
  private lastOnFootScanCone: ScannerBearingCone = 'NONE';
  private lastOnFootScanStrong = false;
  private lastOnFootScanPct = -1;
  private lastOnFootScanColor = '';
  private lastOnFootScanShadow = '';
  private lastOnFootScanPulsing = false;
  private lastOnFootScanDur = '';
  private lastSpeederScanCone: ScannerBearingCone = 'NONE';
  private lastSpeederScanStrong = false;
  private lastSpeederScanPct = -1;
  private lastSpeederScanPulsing = false;
  private lastSpeederScanDur = '';
  private lastAircraftScanVis = false;
  private lastAircraftScanCone: ScannerBearingCone = 'NONE';
  private lastAircraftScanStrong = false;
  private lastAircraftScanPct = -1;
  private lastAircraftScanPulsing = false;
  private lastAircraftScanDur = '';
  private lastRangefinderVis = false;
  private lastRangefinderLocked = false;
  private lastRangefinderText = '';
  private lastAlertTopPct = 31.0;

  constructor(root: HTMLElement) {
    this.root = root;
    // Port arc (Harmony): bottom-left (235°) to top-left (125°) — wait: in SVG +Y is down!
    // Left side spans from 125° (lower-left) clockwise to 235° (upper-left)
    const harmonyPath = polarArcPath(RETICLE_ARC_R, 125, 235);
    // Starboard arc (Lock / Beat): bottom-right (55°) counter-clockwise to top-right (-55°)
    const lockPath = polarArcPath(RETICLE_ARC_R, 55, -55);
    // Passive Harmonic Resonance Scanner 4-sector cone arcs (zero distance/coords)
    const scanAheadPath = polarArcPath(12, -125, -55);
    const scanRightPath = polarArcPath(12, -35, 35);
    const scanBehindPath = polarArcPath(12, 55, 125);
    const scanLeftPath = polarArcPath(12, 145, 215);

    this.root.innerHTML = `
      <div class="hud-vignette" id="hud-vignette"></div>
      <div class="hud-targets" id="hud-targets"></div>

      <svg class="hud-canopy-svg hud-hideable" id="hud-canopy-svg" aria-hidden="true">
        <defs>
          <clipPath id="hud-ladder-clip">
            <rect id="hud-ladder-clip-rect" x="0" y="0" width="600" height="420" rx="18"></rect>
          </clipPath>
        </defs>

        <!-- Roll-Stabilized Collimated Horizon & Pitch Ladder -->
        <g clip-path="url(#hud-ladder-clip)">
          <g id="hud-ladder-group">
            <line class="hud-horizon-line" x1="-165" y1="0" x2="-48" y2="0" />
            <line class="hud-horizon-line" x1="48" y1="0" x2="165" y2="0" />
            <line class="hud-horizon-line" x1="-48" y1="0" x2="-48" y2="6" />
            <line class="hud-horizon-line" x1="48" y1="0" x2="48" y2="6" />
            <g data-pitch-deg="10">
              <path class="hud-ladder-line" d="M -80 0 L -42 0 L -42 6 M 42 6 L 42 0 L 80 0" />
              <text class="hud-ladder-text" x="-102" y="3">+10</text>
              <text class="hud-ladder-text" x="85" y="3">+10</text>
            </g>
            <g data-pitch-deg="20">
              <path class="hud-ladder-line" d="M -68 0 L -38 0 L -38 6 M 38 6 L 38 0 L 68 0" />
              <text class="hud-ladder-text" x="-90" y="3">+20</text>
              <text class="hud-ladder-text" x="73" y="3">+20</text>
            </g>
            <g data-pitch-deg="-10">
              <path class="hud-ladder-line" stroke-dasharray="6 4" d="M -80 0 L -42 0 L -42 -6 M 42 -6 L 42 0 L 80 0" />
              <text class="hud-ladder-text" x="-102" y="3">-10</text>
              <text class="hud-ladder-text" x="85" y="3">-10</text>
            </g>
            <g data-pitch-deg="-20">
              <path class="hud-ladder-line" stroke-dasharray="6 4" d="M -68 0 L -38 0 L -38 -6 M 38 -6 L 38 0 L 68 0" />
              <text class="hud-ladder-text" x="-90" y="3">-20</text>
              <text class="hud-ladder-text" x="73" y="3">-20</text>
            </g>
          </g>
        </g>

        <!-- Collimated Center Reticle with Integrated Circular Harmony (Port) & Lock/Beat (Starboard) Arcs -->
        <g id="hud-reticle-group" class="hud-reticle-group">
          <g id="hud-beat-ticks" class="hud-beat-ticks">
            <line x1="0" y1="-39" x2="0" y2="-34" />
            <line x1="0" y1="34" x2="0" y2="39" />
            <line x1="-39" y1="0" x2="-34" y2="0" />
            <line x1="34" y1="0" x2="39" y2="0" />
          </g>
          <!-- Harmony Optical Arc (Port Side) -->
          <path class="hud-arc-track" d="${harmonyPath}" />
          <path id="hud-harmony-arc" class="hud-harmony-arc" d="${harmonyPath}"
                stroke-dasharray="${RETICLE_ARC_LEN.toFixed(2)}" stroke-dashoffset="0" />
          <text class="hud-arc-label" x="-44" y="3">H</text>

          <!-- Resonance Lock / Beat Optical Arc (Starboard Side) -->
          <path class="hud-arc-track" d="${lockPath}" />
          <path id="hud-lock-arc" class="hud-lock-arc" d="${lockPath}"
                stroke-dasharray="${RETICLE_ARC_LEN.toFixed(2)}" stroke-dashoffset="${RETICLE_ARC_LEN.toFixed(2)}" />
          <text class="hud-arc-label" x="39" y="3">L</text>

          <!-- Collimated Visor Live Compass Heading Micro-Readout (tracks look-azimuth even when nose is behind camera) -->
          <text id="hud-visor-hdg" class="hud-arc-label" x="0" y="-44">HDG 000°</text>

          <!-- Center collimated gun-cross pip -->
          <circle class="hud-reticle-pip" cx="0" cy="0" r="2.2" />
        </g>

        <!-- Subtle AoA/Sideslip tether between nose boresight and Prograde Flight-Path Vector -->
        <line id="hud-aoa-tether" x1="0" y1="0" x2="0" y2="0"
              stroke="rgba(64, 255, 212, 0.42)" stroke-width="1" stroke-dasharray="3 3" opacity="0" />

        <!-- Nose Boresight Watermark (-v-) -->
        <g id="hud-boresight" class="hud-boresight">
          <path d="M -13 0 L -5 0 L 0 5 L 5 0 L 13 0" fill="none"
                stroke="rgba(220, 255, 245, 0.85)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </g>

        <!-- Prograde Flight-Path Marker (FPM: true air-relative velocity vector) -->
        <g id="hud-fpm" class="hud-fpm" stroke="#42ffd2" fill="none" stroke-width="1.7" stroke-linecap="round">
          <text id="hud-fpm-aft" x="0" y="23" font-family="monospace" font-size="13" font-weight="bold"
                fill="#ffdc80" text-anchor="middle" paint-order="stroke" stroke="#14202e" stroke-dasharray="none" stroke-width="3">AFT</text>
          <circle cx="0" cy="0" r="6.5" />
          <line x1="-17" y1="0" x2="-6.5" y2="0" />
          <line x1="6.5" y1="0" x2="17" y2="0" />
          <line x1="0" y1="-6.5" x2="0" y2="-14" />
        </g>
      </svg>

      <!-- Top-Left Visor Optical Heading & World/Mission Micro-Line (ZERO opaque box!) -->
      <div class="hud-top-left hud-hideable">
        <div class="hud-planet-chip" id="hud-planet-chip">HDG 000° • AURELIA-79 • +8°C • 1.00G</div>
        <div class="hud-chip-title" id="hud-objective">ACT 00 • LAMINAR CALIBRATION</div>
        <div class="hud-sub-row" id="hud-mission-meta">HON 55 • READ 74%</div>
        <div class="hud-submersion-strip" id="hud-submersion-strip" hidden>
          <div class="submersion-pips" id="hud-submersion-pips"></div>
          <div class="submersion-cue" id="hud-submersion-cue"></div>
        </div>
        <div class="hud-sub-row" id="hud-orbital-pill" hidden style="font-size:9px;font-weight:700;letter-spacing:0.11em;color:#ffd166;text-shadow:var(--hmd-shadow-amber);margin-top:2px;font-variant-numeric:tabular-nums;"><span id="hud-orbital-base"></span><span id="hud-orbital-corridor"></span><span id="hud-orbital-tail"></span></div>
        <div class="hud-space-cues" id="hud-space-cues" hidden aria-live="polite">
          <span class="space-pill space-pill--mach" id="hud-mach-flash" hidden>MACH 1.0+</span>
          <span class="space-pill space-pill--maxq" id="hud-maxq-tick" hidden>
            <span id="hud-maxq-label">MAX-Q</span>
            <span class="space-maxq-track" aria-hidden="true">
              <span class="space-maxq-fill" id="hud-maxq-fill"></span>
              <span class="space-maxq-ref"></span>
            </span>
          </span>
          <span class="space-pill space-pill--corridor" id="hud-corridor-badge" hidden></span>
          <span class="space-pill space-pill--vhf-blackout" id="hud-vhf-blackout" role="alert" hidden>VHF // PLASMA BLACKOUT</span>
          <span class="space-pill space-pill--cloud-punch" id="hud-cloud-punch" hidden></span>
        </div>
      </div>

      <!-- Top-Right Pure Optical JEV LIVE Micro-Tag (only when configured) -->
      <div class="hud-top-right hud-hideable">
        <div class="jev-badge" id="hud-jev-badge" hidden></div>
      </div>

      <!-- Left Optical Visor Rail (Pure Fighter-Jet Vector Bracket + Persistent Throttle & Boost Bar) -->
      <div class="hud-left-tape hud-hideable">
        <div class="optical-row">
          <span class="tape-label" id="hud-speed-label">IAS</span>
          <span class="tape-val" id="hud-speed">150</span>
        </div>
        <div class="tape-mach-chip" id="hud-mach">M 0.23</div>
        <div class="tape-thrust-chip" id="hud-thrust-chip">CRUISE 55%</div>
        <div class="hud-bar-track thr-track" title="Persistent Throttle Quadrant (Bar = Turbine Spool, Tick = Lever Target)">
          <div class="hud-bar-fill thr-spool" id="hud-thr-spool"></div>
          <div class="hud-thr-lever-tick" id="hud-thr-lever"></div>
        </div>
        <div class="optical-row optical-compact boost-row">
          <span class="tape-label">BST</span>
          <span class="tape-boost-chip" id="hud-boost-chip">100%</span>
        </div>
        <div class="hud-bar-track boost-track" title="Laminar Afterburner Boost Capacitor">
          <div class="hud-bar-fill boost-fill" id="hud-boost-fill"></div>
        </div>
        <div class="optical-row optical-compact">
          <span class="tape-label">α</span>
          <span class="tape-mini-val" id="hud-aoa">+0.0°</span>
        </div>
        <div class="optical-row optical-compact">
          <span class="tape-label">TRM</span>
          <span class="tape-mini-val" id="hud-trim-val">0%</span>
        </div>
        <div class="tape-trim-track" id="hud-trim-track">
          <div class="tape-trim-center"></div>
          <div class="tape-trim-pip" id="hud-trim-pip"></div>
        </div>
        <div class="optical-row optical-tags">
          <span class="tape-sas-chip" id="hud-sas-chip">SAS</span>
          <span class="tape-grav-chip" id="hud-grav-chip">1.00G</span>
        </div>
      </div>

      <!-- Right Optical Visor Rail (Altitude, Two-Stage High-G & Perfusion Bar, AGSM Stamina, FLOW & Apex Chain) -->
      <div class="hud-right-tape hud-hideable">
        <div class="optical-row">
          <span class="tape-val" id="hud-alt">240</span>
          <span class="tape-label" id="hud-alt-label">ALT</span>
        </div>
        <div class="tape-agl-chip" id="hud-agl">AGL 240</div>
        <div class="optical-row optical-compact">
          <span class="tape-mini-val" id="hud-gload">1.0</span>
          <span class="tape-label">SEAT G</span>
          <span class="tape-gzone-chip" id="hud-gzone"></span>
        </div>
        <div class="tape-agl-chip" id="hud-support" hidden></div>
        <div class="hud-bar-track perf-track" title="Cerebral Perfusion & Ultra-G Tolerance (>7.5G Drains)">
          <div class="hud-bar-fill perf-fill" id="hud-perf-fill"></div>
        </div>
        <div class="optical-row optical-compact" id="hud-agsm-row" hidden style="margin-top:1px;">
          <span class="tape-label" id="hud-agsm-label">AGSM</span>
          <span class="tape-mini-val" id="hud-agsm-val" style="font-size:9px;">100%</span>
        </div>
        <div class="hud-bar-track" id="hud-agsm-track" hidden style="height:2.5px;margin:0 0 2px;" title="Pilot AGSM Stamina Reserve ([U] Brace)">
          <div class="hud-bar-fill" id="hud-agsm-fill" style="width:100%;background:#38f8b0;"></div>
        </div>
        <div class="optical-row optical-compact">
          <span class="tape-mini-val" id="hud-flow">72%</span>
          <span class="tape-label">FLOW</span>
        </div>
        <div class="tape-chain-chip" id="hud-chain-chip" hidden></div>
        <div id="hud-apex-chain" style="display:none;flex-direction:column;align-items:flex-start;gap:1px;margin-top:2px;max-width:146px;">
          <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
            <span id="hud-apex-rank" style="font-size:11px;font-weight:800;letter-spacing:0.1em;color:#ffd166;text-shadow:0 0 8px rgba(255,209,102,0.75),0 1px 2px rgba(0,0,0,0.95);font-variant-numeric:tabular-nums;">×1</span>
            <span id="hud-apex-grade" style="display:none;font-size:7px;font-weight:800;letter-spacing:0.13em;color:#fff6cc;text-shadow:0 0 9px rgba(255,209,102,0.95),0 1px 2px rgba(0,0,0,0.96);padding:0 3px;border:1px solid rgba(255,209,102,0.72);border-radius:2px;background:rgba(255,209,102,0.18);line-height:1.25;"></span>
            <span id="hud-apex-label" style="font-size:7.5px;font-weight:700;letter-spacing:0.08em;color:#38f8b0;text-shadow:0 0 6px rgba(56,248,176,0.55),0 1px 2px rgba(0,0,0,0.92);white-space:normal;line-height:1.15;"></span>
          </div>
          <div style="width:78px;height:2px;background:rgba(255,255,255,0.16);border-radius:1px;overflow:hidden;">
            <div id="hud-apex-bar" style="height:100%;width:0%;background:#ffd166;box-shadow:0 0 6px rgba(255,209,102,0.85);"></div>
          </div>
        </div>
      </div>

      <!-- Tier 1: Attention-Tiered Dominant Directive Banner (HERO sweep on entry/zone -> sleek DOCKED pin!) -->
      <div class="hud-directive-banner hud-hideable stage-idle" id="hud-directive-banner" aria-live="polite">
        <div class="directive-hero-shell">
          <div class="directive-category" id="hud-directive-cat">WORLD ENTRY</div>
          <div class="directive-headline" id="hud-directive-headline"></div>
          <div class="directive-body" id="hud-directive-body"></div>
          <div class="directive-keys" id="hud-directive-keys"></div>
          <div class="directive-progress-track">
            <div class="directive-progress-bar" id="hud-directive-progress"></div>
          </div>
        </div>
        <div class="directive-dock-shell">
          <span class="directive-dock-dot" aria-hidden="true"></span>
          <span class="directive-dock-text" id="hud-directive-dock-text"></span>
        </div>
      </div>

      <!-- Tier 2: Contextual Pilot-Skill & World-Physics Coaching Insight Rail (Never overlaps Hazards or HERO!) -->
      <aside class="hud-pilot-insight hud-hideable" id="hud-pilot-insight" aria-live="polite">
        <div class="insight-cat" id="hud-insight-cat">PILOT TECH</div>
        <div class="insight-headline" id="hud-insight-headline"></div>
        <div class="insight-body" id="hud-insight-body"></div>
        <div class="insight-keys" id="hud-insight-keys"></div>
        <div class="insight-progress-track">
          <div class="insight-progress-bar" id="hud-insight-progress"></div>
        </div>
      </aside>

      <!-- Tier 0: Collimated Helmet Visor Hazard Warnings & Whisper-Crisp Atmospheric Cues -->
      <div class="hud-alert-stack hud-hideable">
        <div class="hud-hazard-vector" id="hud-hazard-vector" aria-live="assertive">
          <div class="hazard-primary" id="hud-hazard-primary"></div>
          <div class="hazard-sub" id="hud-hazard-sub"></div>
        </div>
        <div class="hud-phenomenon-cue" id="hud-phenomenon-cue"></div>
      </div>

      <!-- Headset VHF Radio Comms Optical Line (Single Whisper-Clean Translucent Line at Lower Visor Curve!) -->
      <div class="hud-radio hud-hideable" id="hud-radio" aria-live="polite">
        <span class="radio-rx-dot" aria-hidden="true"></span>
        <span class="radio-rx-text" id="hud-radio-text"></span>
      </div>

      <!-- Optional secret wrong-mode resonance cue (never leaks secret name, ID, or coords) -->
      <div class="hud-wrong-mode-hint hud-hideable" id="hud-wrong-mode-hint" hidden aria-live="polite"></div>

      <!-- Compact active-only passive Harmonic Resonance Scanner indicator in aircraft mode (bearing cone + pulse bar ONLY) -->
      <div class="hud-aircraft-scanner hud-hideable" id="hud-aircraft-scanner" hidden aria-label="Harmonic Resonance Scanner">
        <span class="onfoot-scan-title">SCAN</span>
        <span id="hud-aircraft-scanner-label">NONE</span>
        <div class="onfoot-scan-pulse-track" aria-hidden="true">
          <div class="onfoot-scan-pulse-fill" id="hud-aircraft-scanner-pulse-fill" style="width:0%;"></div>
        </div>
      </div>

      <!-- Subtle 1P rangefinder optical reticle (shown strictly in on_foot 1P with rangefinder equipped) -->
      <div class="hud-rangefinder-reticle hud-hideable" id="hud-rangefinder-reticle" hidden aria-hidden="true">
        <span id="hud-rangefinder-label"></span>
      </div>

      <!-- Retro-1979 Amphibious Speeder Telemetry Strip (Pure-Flow-compliant, auto-hidden in aircraft mode) -->
      <div class="hud-speeder-strip hud-hideable" id="hud-speeder-strip" hidden>
        <div id="hud-speeder-trick-banner" style="display:none;align-items:center;gap:8px;padding:3px 11px;border:1px solid rgba(255,209,102,0.72);border-radius:3px;background:rgba(16,14,8,0.52);letter-spacing:0.14em;font-size:11px;font-weight:800;color:#ffd166;text-shadow:0 0 10px rgba(255,209,102,0.68),0 1px 2px rgba(0,0,0,0.95);">
          <span id="hud-speeder-trick-grade" style="display:none;font-size:9px;font-weight:900;letter-spacing:0.14em;padding:1px 5px;border-radius:2px;border:1px solid rgba(255,209,102,0.92);background:rgba(255,209,102,0.26);color:#fff6cc;box-shadow:0 0 10px rgba(255,209,102,0.85),inset 0 0 5px rgba(255,244,194,0.45);"></span>
          <span id="hud-speeder-trick-label"></span>
          <span id="hud-speeder-trick-combo" style="color:#fff4c2;"></span>
        </div>
        <div class="speeder-instruments">
          <div id="hud-speeder-title-col">
            <span id="hud-speeder-title">HOVERBOARD // COANDA-II</span>
            <div id="hud-speeder-meta-row" style="display:flex;align-items:center;gap:6px;">
              <span id="hud-speeder-surface" style="font-size:8.5px;font-weight:800;letter-spacing:0.12em;padding:1px 5px;border-radius:2px;border:1px solid rgba(56,232,242,0.6);background:rgba(56,232,242,0.12);color:#38e8f2;">WATER</span>
              <span id="hud-speeder-stance" style="display:none;font-size:8.5px;font-weight:800;letter-spacing:0.12em;padding:1px 5px;border-radius:2px;border:1px solid rgba(56,248,176,0.65);background:rgba(56,248,176,0.14);color:#38f8b0;">FOIL</span>
              <span id="hud-speeder-cam" style="font-size:8px;font-weight:700;letter-spacing:0.1em;color:rgba(214,248,244,0.72);">CAM: CHASE</span>
            </div>
          </div>
          <div id="hud-speeder-transfer">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:8.5px;font-weight:800;letter-spacing:0.13em;">
              <span id="hud-speeder-transfer-target" style="color:#ffd166;">→ AIRCRAFT</span>
              <span id="hud-speeder-transfer-pct" style="color:#42ffd2;">0%</span>
            </div>
            <div style="width:100%;height:4px;background:rgba(255,255,255,0.14);border-radius:2px;overflow:hidden;">
              <div id="hud-speeder-transfer-fill" style="width:0%;height:100%;background:linear-gradient(90deg,#42ffd2,#ffd166);"></div>
            </div>
          </div>
          <div id="hud-speeder-live-metrics">
            <div class="speeder-speed">
              <span id="hud-speeder-ms" style="font-size:20px;font-weight:800;line-height:1;letter-spacing:0.03em;color:#f0fffa;">0</span>
              <div style="display:flex;flex-direction:column;line-height:1.1;">
                <span style="font-size:7.5px;font-weight:700;letter-spacing:0.1em;color:#42ffd2;">M/S</span>
                <span id="hud-speeder-kmh" style="font-size:8.5px;font-weight:700;letter-spacing:0.06em;color:rgba(214,248,244,0.72);">0 KM/H</span>
              </div>
            </div>
            <div class="speeder-clearance">
              <span id="hud-speeder-clr-label" style="font-size:7.5px;font-weight:700;letter-spacing:0.12em;color:rgba(214,248,244,0.68);">HOVER</span>
              <span id="hud-speeder-clr-val" style="font-size:12.5px;font-weight:800;color:#7ee6ff;">0.0M</span>
            </div>
            <div class="speeder-drive">
              <div class="speeder-gauge">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:7.5px;font-weight:700;letter-spacing:0.12em;">
                  <span style="color:rgba(214,248,244,0.72);">BOOST</span>
                  <span id="hud-speeder-boost-pct" style="color:#ffd166;">100%</span>
                </div>
                <div style="width:100%;height:4px;background:rgba(255,255,255,0.14);border-radius:2px;overflow:hidden;">
                  <div id="hud-speeder-boost-fill" style="width:100%;height:100%;background:#42ffd2;"></div>
                </div>
              </div>
              <div class="speeder-gauge">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:7.5px;font-weight:700;letter-spacing:0.12em;">
                  <span id="hud-speeder-trim-label" style="color:rgba(214,248,244,0.72);">CARVE</span>
                  <span id="hud-speeder-trim-meta" style="color:#7ee6ff;">0°</span>
                </div>
                <div style="position:relative;width:100%;height:4px;background:rgba(255,255,255,0.14);border-radius:2px;">
                  <div style="position:absolute;left:50%;top:-1px;width:1px;height:6px;background:rgba(214,248,244,0.55);transform:translateX(-50%);"></div>
                  <div id="hud-speeder-trim-pip" style="position:absolute;left:50%;top:-1.5px;width:5px;height:7px;border-radius:1px;background:#42ffd2;box-shadow:0 0 6px rgba(66,255,210,0.85);transform:translateX(-50%);"></div>
                </div>
              </div>
              <div class="onfoot-scanner-group" aria-label="Harmonic Resonance Scanner">
                <svg class="onfoot-scanner-svg" viewBox="-17 -17 34 34" aria-hidden="true">
                  <path id="hud-speeder-scan-ahead" class="onfoot-scan-arc" d="${scanAheadPath}" />
                  <path id="hud-speeder-scan-right" class="onfoot-scan-arc" d="${scanRightPath}" />
                  <path id="hud-speeder-scan-behind" class="onfoot-scan-arc" d="${scanBehindPath}" />
                  <path id="hud-speeder-scan-left" class="onfoot-scan-arc" d="${scanLeftPath}" />
                  <circle class="onfoot-scan-dot" cx="0" cy="0" r="1.8" />
                </svg>
                <div class="onfoot-scan-meta">
                  <span class="onfoot-scan-title">SCAN</span>
                  <span class="onfoot-scan-cone" id="hud-speeder-scanner-label">NONE</span>
                  <div class="onfoot-scan-pulse-track" aria-hidden="true">
                    <div class="onfoot-scan-pulse-fill" id="hud-speeder-scanner-pulse-fill" style="width:0%;"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div id="hud-speeder-hint">[O] CRAFT • [4] BOARD • [5] SAIL • [7] FOOT • [6] CAM • [F3] 1P</div>
      </div>

      <!-- On-Foot / Parkour Aerospace-Glass HUD Strip (Pure-Flow-compliant, shown strictly when mode === 'on_foot') -->
      <div class="route-guide hud-hideable" id="hud-route" hidden>
        <div class="route-guide-title" id="hud-route-name"></div>
        <div class="route-guide-row"><b id="hud-route-time"></b><span id="hud-route-meta"></span></div>
        <div class="route-guide-track"><i id="hud-route-progress"></i></div>
        <div class="route-guide-row">
          <i id="hud-route-arrow"></i><span id="hud-route-hint"></span><kbd id="hud-route-key"></kbd>
        </div>
      </div>
      <div class="hud-onfoot-strip hud-hideable" id="hud-onfoot-strip" hidden style="display:none;">
        <div class="onfoot-verb-flash" id="hud-onfoot-verb-flash" hidden></div>
        <div class="onfoot-interact-prompt" id="hud-onfoot-tool-prompt" hidden style="border-color:rgba(82,247,255,0.52);color:#b7f8ff;padding:2px 9px;font-size:8.5px;"></div>
        <div class="onfoot-interact-prompt" id="hud-onfoot-interact" hidden>
          <span class="onfoot-keycap" id="hud-onfoot-interact-key" aria-hidden="true">E</span>
          <span id="hud-onfoot-interact-text"></span>
        </div>
        <div class="hud-breath-bar" id="hud-breath-bar" hidden aria-label="Underwater Oxygen">
          <span class="hud-breath-label">O2</span>
          <div class="hud-breath-track" aria-hidden="true">
            <div class="hud-breath-fill" id="hud-breath-fill" style="width:100%;"></div>
          </div>
          <span class="hud-breath-pct" id="hud-breath-pct">100%</span>
        </div>
        <div class="onfoot-panel" id="hud-onfoot-panel">
          <div class="onfoot-col onfoot-col-sep">
            <div class="onfoot-meta-row">
              <span class="onfoot-mode-tag" id="hud-onfoot-mode-tag">ON&nbsp;FOOT</span>
              <span class="onfoot-surface-badge" id="hud-onfoot-surface">ROCK</span>
              <span class="onfoot-tool-badge" id="hud-onfoot-tool" hidden></span>
              <span class="onfoot-craft-badge" id="hud-onfoot-craft-dist" hidden></span>
            </div>
            <div class="onfoot-speed-row">
              <span class="onfoot-speed-val" id="hud-onfoot-speed">0.0</span>
              <span class="onfoot-unit">M/S</span>
              <span class="onfoot-chain-badge" id="hud-onfoot-chain" hidden>×1</span>
            </div>
            <div class="onfoot-bar-track" aria-hidden="true">
              <div class="onfoot-bar-fill" id="hud-onfoot-flow-fill" style="width:0%;"></div>
            </div>
          </div>
          <div class="onfoot-col onfoot-col-sep onfoot-bars-col">
            <div class="onfoot-bar-row">
              <div class="onfoot-bar-head"><span>STM</span><span id="hud-onfoot-stamina-pct">100%</span></div>
              <div class="onfoot-bar-track"><div class="onfoot-bar-fill" id="hud-onfoot-stamina-fill" style="width:100%;"></div></div>
            </div>
            <div class="onfoot-bar-row">
              <div class="onfoot-bar-head"><span id="hud-onfoot-thermal-label">TEMP</span><span id="hud-onfoot-thermal-pct">0%</span></div>
              <div class="onfoot-bar-track"><div class="onfoot-bar-fill" id="hud-onfoot-thermal-fill" style="width:0%;"></div></div>
            </div>
          </div>
          <div class="onfoot-scanner-group" id="hud-onfoot-scanner" aria-label="Harmonic Resonance Scanner">
            <svg class="onfoot-scanner-svg" viewBox="-17 -17 34 34" aria-hidden="true">
              <path id="hud-scan-ahead" class="onfoot-scan-arc" d="${scanAheadPath}" />
              <path id="hud-scan-right" class="onfoot-scan-arc" d="${scanRightPath}" />
              <path id="hud-scan-behind" class="onfoot-scan-arc" d="${scanBehindPath}" />
              <path id="hud-scan-left" class="onfoot-scan-arc" d="${scanLeftPath}" />
              <circle class="onfoot-scan-dot" cx="0" cy="0" r="1.8" />
            </svg>
            <div class="onfoot-scan-meta">
              <span class="onfoot-scan-title">SCAN</span>
              <span class="onfoot-scan-cone" id="hud-onfoot-scanner-label">NONE</span>
              <div class="onfoot-scan-pulse-track" aria-hidden="true">
                <div class="onfoot-scan-pulse-fill" id="hud-onfoot-scanner-pulse-fill" style="width:0%;"></div>
              </div>
            </div>
          </div>
        </div>
        <div class="onfoot-hints" id="hud-onfoot-hints">[7/O] CRAFT · [E] USE · [F] GRAPPLE · [C] SLIDE · [Q] 180° · [R] SCAN · [1-3/G/X] TOOL · [6/F3] CAM</div>
      </div>
    `;

    this.spaceCuesEl = root.querySelector('#hud-space-cues')!;
    this.machFlashEl = root.querySelector('#hud-mach-flash')!;
    this.maxQTickEl = root.querySelector('#hud-maxq-tick')!;
    this.maxQLabelEl = root.querySelector('#hud-maxq-label')!;
    this.maxQFillEl = root.querySelector('#hud-maxq-fill')!;
    this.corridorBadgeEl = root.querySelector('#hud-corridor-badge')!;
    this.vhfBlackoutEl = root.querySelector('#hud-vhf-blackout')!;
    this.cloudPunchEl = root.querySelector('#hud-cloud-punch')!;

    this.onFootStripEl = root.querySelector('#hud-onfoot-strip')!;
    this.raceEl = root.querySelector('#hud-route')!;
    this.raceTitleEl = root.querySelector('#hud-route-name')!;
    this.raceTimeEl = root.querySelector('#hud-route-time')!;
    this.raceMetaEl = root.querySelector('#hud-route-meta')!;
    this.raceHintEl = root.querySelector('#hud-route-hint')!;
    this.raceKeyEl = root.querySelector('#hud-route-key')!;
    this.raceArrowEl = root.querySelector('#hud-route-arrow')!;
    this.raceProgressEl = root.querySelector('#hud-route-progress')!;
    this.onFootVerbFlashEl = root.querySelector('#hud-onfoot-verb-flash')!;
    this.onFootInteractEl = root.querySelector('#hud-onfoot-interact')!;
    this.onFootInteractKeyEl = root.querySelector('#hud-onfoot-interact-key')!;
    this.onFootInteractTextEl = root.querySelector('#hud-onfoot-interact-text')!;
    this.onFootToolPromptEl = root.querySelector('#hud-onfoot-tool-prompt')!;
    this.onFootBreathBarEl = root.querySelector('#hud-breath-bar')!;
    this.onFootBreathFillEl = root.querySelector('#hud-breath-fill')!;
    this.onFootBreathPctEl = root.querySelector('#hud-breath-pct')!;
    this.onFootModeTagEl = root.querySelector('#hud-onfoot-mode-tag')!;
    this.onFootSurfaceEl = root.querySelector('#hud-onfoot-surface')!;
    this.onFootToolBadgeEl = root.querySelector('#hud-onfoot-tool')!;
    this.onFootCraftDistEl = root.querySelector('#hud-onfoot-craft-dist')!;
    this.wrongModeHintEl = root.querySelector('#hud-wrong-mode-hint')!;
    this.onFootSpeedEl = root.querySelector('#hud-onfoot-speed')!;
    this.onFootChainEl = root.querySelector('#hud-onfoot-chain')!;
    this.onFootFlowFillEl = root.querySelector('#hud-onfoot-flow-fill')!;
    this.onFootStaminaPctEl = root.querySelector('#hud-onfoot-stamina-pct')!;
    this.onFootStaminaFillEl = root.querySelector('#hud-onfoot-stamina-fill')!;
    this.onFootThermalLabelEl = root.querySelector('#hud-onfoot-thermal-label')!;
    this.onFootThermalPctEl = root.querySelector('#hud-onfoot-thermal-pct')!;
    this.onFootThermalFillEl = root.querySelector('#hud-onfoot-thermal-fill')!;
    this.onFootScannerLabelEl = root.querySelector('#hud-onfoot-scanner-label')!;
    this.onFootScannerPulseFillEl = root.querySelector('#hud-onfoot-scanner-pulse-fill')!;
    this.scanArcAheadEl = root.querySelector('#hud-scan-ahead') as SVGPathElement;
    this.scanArcRightEl = root.querySelector('#hud-scan-right') as SVGPathElement;
    this.scanArcBehindEl = root.querySelector('#hud-scan-behind') as SVGPathElement;
    this.scanArcLeftEl = root.querySelector('#hud-scan-left') as SVGPathElement;
    this.speederScannerLabelEl = root.querySelector('#hud-speeder-scanner-label')!;
    this.speederScannerPulseFillEl = root.querySelector('#hud-speeder-scanner-pulse-fill')!;
    this.speederScanArcAheadEl = root.querySelector('#hud-speeder-scan-ahead') as SVGPathElement;
    this.speederScanArcRightEl = root.querySelector('#hud-speeder-scan-right') as SVGPathElement;
    this.speederScanArcBehindEl = root.querySelector('#hud-speeder-scan-behind') as SVGPathElement;
    this.speederScanArcLeftEl = root.querySelector('#hud-speeder-scan-left') as SVGPathElement;
    this.aircraftScannerEl = root.querySelector('#hud-aircraft-scanner')!;
    this.aircraftScannerLabelEl = root.querySelector('#hud-aircraft-scanner-label')!;
    this.aircraftScannerPulseFillEl = root.querySelector('#hud-aircraft-scanner-pulse-fill')!;
    this.rangefinderReticleEl = root.querySelector('#hud-rangefinder-reticle')!;
    this.rangefinderLabelEl = root.querySelector('#hud-rangefinder-label')!;

    this.vignetteEl = root.querySelector('#hud-vignette')!;
    this.targetMarkersEl = root.querySelector('#hud-targets')!;
    this.canopySvgEl = root.querySelector('#hud-canopy-svg')!;
    this.cockpitTopLeftEl = root.querySelector('.hud-top-left')!;
    this.cockpitLeftTapeEl = root.querySelector('.hud-left-tape')!;
    this.cockpitRightTapeEl = root.querySelector('.hud-right-tape')!;
    this.cockpitAlertStackEl = root.querySelector('.hud-alert-stack')!;
    this.speederStripEl = root.querySelector('#hud-speeder-strip')!;
    this.speederMetaRowEl = root.querySelector('#hud-speeder-meta-row')!;
    this.speederLiveMetricsEl = root.querySelector('#hud-speeder-live-metrics')!;
    this.speederTransferEl = root.querySelector('#hud-speeder-transfer')!;
    this.speederTransferTargetEl = root.querySelector('#hud-speeder-transfer-target')!;
    this.speederTransferPctEl = root.querySelector('#hud-speeder-transfer-pct')!;
    this.speederTransferFillEl = root.querySelector('#hud-speeder-transfer-fill')!;
    this.speederTitleEl = root.querySelector('#hud-speeder-title')!;
    this.speederCamEl = root.querySelector('#hud-speeder-cam')!;
    this.speederSpeedMsEl = root.querySelector('#hud-speeder-ms')!;
    this.speederSpeedKmhEl = root.querySelector('#hud-speeder-kmh')!;
    this.speederSurfaceEl = root.querySelector('#hud-speeder-surface')!;
    this.speederClearanceLabelEl = root.querySelector('#hud-speeder-clr-label')!;
    this.speederClearanceValEl = root.querySelector('#hud-speeder-clr-val')!;
    this.speederBoostFillEl = root.querySelector('#hud-speeder-boost-fill')!;
    this.speederBoostPctEl = root.querySelector('#hud-speeder-boost-pct')!;
    this.speederTrimLabelEl = root.querySelector('#hud-speeder-trim-label')!;
    this.speederTrimPipEl = root.querySelector('#hud-speeder-trim-pip')!;
    this.speederTrimMetaEl = root.querySelector('#hud-speeder-trim-meta')!;
    this.speederStanceBadgeEl = root.querySelector('#hud-speeder-stance')!;
    this.speederTrickBannerEl = root.querySelector('#hud-speeder-trick-banner')!;
    this.speederTrickGradeEl = root.querySelector('#hud-speeder-trick-grade')!;
    this.speederTrickLabelEl = root.querySelector('#hud-speeder-trick-label')!;
    this.speederTrickComboEl = root.querySelector('#hud-speeder-trick-combo')!;
    this.speederHintEl = root.querySelector('#hud-speeder-hint')!;
    this.ladderGroupEl = root.querySelector('#hud-ladder-group')!;
    this.reticleGroupEl = root.querySelector('#hud-reticle-group')!;
    this.beatTicksEl = root.querySelector('#hud-beat-ticks')!;
    this.harmonyArcEl = root.querySelector('#hud-harmony-arc')!;
    this.lockArcEl = root.querySelector('#hud-lock-arc')!;
    this.boresightEl = root.querySelector('#hud-boresight')!;
    this.fpmEl = root.querySelector('#hud-fpm')!;
    this.aftEl = root.querySelector('#hud-fpm-aft')!;
    this.aoaTetherEl = root.querySelector('#hud-aoa-tether')!;
    this.speedLabelEl = root.querySelector('#hud-speed-label')!;
    this.speedEl = root.querySelector('#hud-speed')!;
    this.machEl = root.querySelector('#hud-mach')!;
    this.thrustChipEl = root.querySelector('#hud-thrust-chip')!;
    this.thrSpoolEl = root.querySelector('#hud-thr-spool')!;
    this.thrLeverEl = root.querySelector('#hud-thr-lever')!;
    this.boostFillEl = root.querySelector('#hud-boost-fill')!;
    this.boostChipEl = root.querySelector('#hud-boost-chip')!;
    this.altitudeLabelEl = root.querySelector('#hud-alt-label')!;
    this.supportEl = root.querySelector('#hud-support')!;
    this.altEl = root.querySelector('#hud-alt')!;
    this.aglEl = root.querySelector('#hud-agl')!;
    this.aoaEl = root.querySelector('#hud-aoa')!;
    this.gLoadEl = root.querySelector('#hud-gload')!;
    this.gZoneEl = root.querySelector('#hud-gzone')!;
    this.perfFillEl = root.querySelector('#hud-perf-fill')!;
    this.trimValEl = root.querySelector('#hud-trim-val')!;
    this.trimTrackEl = root.querySelector('#hud-trim-track')!;
    this.trimPipEl = root.querySelector('#hud-trim-pip')!;
    this.sasChipEl = root.querySelector('#hud-sas-chip')!;
    this.gravChipEl = root.querySelector('#hud-grav-chip')!;
    this.flowEl = root.querySelector('#hud-flow')!;
    this.chainChipEl = root.querySelector('#hud-chain-chip')!;
    this.apexChainEl = root.querySelector('#hud-apex-chain')!;
    this.apexRankEl = root.querySelector('#hud-apex-rank')!;
    this.apexGradeEl = root.querySelector('#hud-apex-grade')!;
    this.apexLabelEl = root.querySelector('#hud-apex-label')!;
    this.apexBarEl = root.querySelector('#hud-apex-bar')!;
    this.agsmRowEl = root.querySelector('#hud-agsm-row')!;
    this.agsmLabelEl = root.querySelector('#hud-agsm-label')!;
    this.agsmValEl = root.querySelector('#hud-agsm-val')!;
    this.agsmTrackEl = root.querySelector('#hud-agsm-track')!;
    this.agsmFillEl = root.querySelector('#hud-agsm-fill')!;
    this.orbitalPillEl = root.querySelector('#hud-orbital-pill')!;
    this.orbitalBaseEl = root.querySelector('#hud-orbital-base')!;
    this.orbitalCorridorEl = root.querySelector('#hud-orbital-corridor')!;
    this.orbitalTailEl = root.querySelector('#hud-orbital-tail')!;
    this.missionMetaEl = root.querySelector('#hud-mission-meta')!;
    this.objectiveEl = root.querySelector('#hud-objective')!;
    this.planetChipEl = root.querySelector('#hud-planet-chip')!;
    this.submersionStripEl = root.querySelector('#hud-submersion-strip')!;
    this.directiveBannerEl = root.querySelector('#hud-directive-banner')!;
    this.directiveCatEl = root.querySelector('#hud-directive-cat')!;
    this.directiveHeadlineEl = root.querySelector('#hud-directive-headline')!;
    this.directiveBodyEl = root.querySelector('#hud-directive-body')!;
    this.directiveKeysEl = root.querySelector('#hud-directive-keys')!;
    this.directiveDockTextEl = root.querySelector('#hud-directive-dock-text')!;
    this.directiveProgressEl = root.querySelector('#hud-directive-progress')!;
    this.insightEl = root.querySelector('#hud-pilot-insight')!;
    this.insightCatEl = root.querySelector('#hud-insight-cat')!;
    this.insightHeadlineEl = root.querySelector('#hud-insight-headline')!;
    this.insightBodyEl = root.querySelector('#hud-insight-body')!;
    this.insightKeysEl = root.querySelector('#hud-insight-keys')!;
    this.insightProgressEl = root.querySelector('#hud-insight-progress')!;
    this.submersionPipsEl = root.querySelector('#hud-submersion-pips')!;
    this.submersionCueEl = root.querySelector('#hud-submersion-cue')!;
    this.radioEl = root.querySelector('#hud-radio')!;
    this.radioTextEl = root.querySelector('#hud-radio-text')!;
    this.jevBadgeEl = root.querySelector('#hud-jev-badge')!;
    this.hazardVectorEl = root.querySelector('#hud-hazard-vector')!;
    this.hazardPrimaryEl = root.querySelector('#hud-hazard-primary')!;
    this.hazardSubEl = root.querySelector('#hud-hazard-sub')!;
    this.phenomenonCueEl = root.querySelector('#hud-phenomenon-cue')!;
    this.ladderClipRectEl = root.querySelector('#hud-ladder-clip-rect') as SVGRectElement;
    this.visorHdgEl = root.querySelector('#hud-visor-hdg') as SVGTextElement;

    // Pre-cache pitch ladder rungs with trigonometric pitch elevation constants (zero per-frame querySelectorAll!)
    this.pitchRungs = Array.from(
      this.ladderGroupEl.querySelectorAll<SVGGElement>('[data-pitch-deg]')
    ).map((el) => {
      const deg = Number(el.dataset.pitchDeg);
      const rad = (deg * Math.PI) / 180;
      return {
        el,
        deg,
        rad,
        cosP: Math.cos(rad),
        sinP: Math.sin(rad),
        visible: true,
      };
    });

    // Pre-allocate 16-slot zero-GC reusable optical target & gravity-well bracket pool
    this.markerPool = [];
    this.markerDescriptors = [];
    for (let i = 0; i < MARKER_POOL_SIZE; i++) {
      const rootEl = document.createElement('div');
      rootEl.className = 'target-diamond';
      rootEl.style.display = 'none';

      const shapeEl = document.createElement('div');
      shapeEl.className = 'diamond-box';
      rootEl.appendChild(shapeEl);

      const metaEl = document.createElement('div');
      metaEl.className = 'diamond-meta';
      const primarySpan = document.createElement('span');
      const secondarySpan = document.createElement('span');
      metaEl.appendChild(primarySpan);
      metaEl.appendChild(secondarySpan);
      rootEl.appendChild(metaEl);

      this.targetMarkersEl.appendChild(rootEl);

      this.markerPool.push({
        rootEl,
        shapeEl,
        metaEl,
        primarySpan,
        secondarySpan,
        visible: false,
        rootClass: 'target-diamond',
        shapeClass: 'diamond-box',
        shapeVisible: true,
        metaClass: 'diamond-meta',
        primaryClass: '',
        secondaryClass: '',
        secondaryVisible: true,
        primaryText: '',
        secondaryText: '',
        transformStr: '',
        opacityStr: '',
      });

      this.markerDescriptors.push({
        priority: 0,
        origY: 0,
        origX: 0,
        x: 0,
        y: 0,
        halfW: 54,
        topExtent: 14,
        botExtent: 38,
        rootClass: '',
        shapeClass: '',
        shapeVisible: true,
        metaClass: '',
        primaryClass: '',
        secondaryClass: '',
        secondaryVisible: true,
        primaryText: '',
        secondaryText: '',
        scale: 1,
        opacity: 1,
      });
    }
  }

  public notifyEncounterLoaded(seed: EncounterDirectiveSeed): void {
    this.lastEncounterId = seed.encounterId;
    this.lastEncounterIsExpedition = Boolean(seed.isExpedition);
    this.initialRivalCount = seed.rivalCount;
    this.lastDirStage = '';
    this.lastDirTone = '';
    this.lastDirVis = false;
    this.lastDirSuppressed = false;
    this.worldEntrySuppressed = false;
    this.ridgeCueUntil = 0;
    this.lastDirCat = '';
    this.lastDirHeadline = '';
    this.lastDirBody = '';
    this.lastDirKeys = '';
    this.lastDirDock = '';
    this.lastDirProgQ = -1;
    this.lastInsVis = false;
    this.lastInsTone = '';
    this.lastInsId = '';
    this.lastInsProgQ = -1;
    this.clearRadio();
    this.director.resetForEncounter(seed);
  }

  /** The terrain warning owns the radio channel on low departures.
   * Keep the actual exit angle on the chain indicator until settled. */
  public showLaunchTurn(turn: number, simTime: number): void {
    const angle = Math.round(Math.abs(turn) * 180 / Math.PI);
    this.ridgeCue = turn ? `RIDGE ${turn > 0 ? 'LEFT' : 'RIGHT'} ${angle}°` : '';
    this.ridgeCueUntil = turn ? simTime + 2.2 : 0;
  }

  public suppressWorldEntryDirective(): void {
    this.worldEntrySuppressed = true;
    if (this.lastDirCat === 'WORLD ENTRY' || this.directiveCatEl.textContent === 'WORLD ENTRY') {
      this.lastDirVis = false;
      this.directiveBannerEl.className = 'hud-directive-banner hud-hideable stage-idle tone-cyan';
    }
  }

  private bearingSource?: Readonly<FlightState>;

  public requestFormationBearing(source: Readonly<FlightState>) {
    this.clearRadio();
    this.bearingSource = source;
  }

  public formationBearing(sim: FluidSimEngine): string {
    if (!this.bearingSource) return '';
    if (!bearingLive(this.bearingSource, sim.simTime)) {
      this.bearingSource = undefined;
      return '';
    }
    const p = sim.getPlayer();
    const wing = sim.aircraft.find(a => a.id === CHORUS && !a.decohered);
    if (!p || !wing || p.flight !== this.bearingSource || !hasContact(p.flight.chorus)) {
      this.bearingSource = undefined;
      return '';
    }
    return formationBearing(wing.pos.x - p.pos.x, wing.pos.y - p.pos.y, wing.pos.z - p.pos.z);
  }

  public clearRadio(): void {
    this.bearingSource = undefined;
    this.radio.clear();
    this.receiving = false;
    this.radioCaptionFromCockpit = false;
    this.lastRadioText = '';
    this.lastRadioIsCameraToast = false;
    if (this.radioTextEl.textContent !== '') {
      this.radioTextEl.textContent = '';
    }
    this.radioEl.classList.remove('visible');
  }

  /**
   * Immediately dismiss transient camera-mode toasts (`CAMERA //`, `JOURNEYMAN CAM //`,
   * `SPEEDER CAM //`). Gameplay toasts (secrets, thin ice, VHF blackout, rival barks,
   * requested reports) are strictly preserved.
   */
  public clearTransientCameraToast(): void {
    if (!this.lastRadioIsCameraToast) return;
    this.lastRadioIsCameraToast = false;
    this.radio.clear();
    this.receiving = false;
    this.radioCaptionFromCockpit = false;
    this.lastRadioText = '';
    if (this.radioTextEl.textContent !== '') {
      this.radioTextEl.textContent = '';
    }
    this.radioEl.classList.remove('visible');
  }

  public transmissionLine(flight?: Readonly<FlightState>) {
    return this.radio.transmissionLine(flight);
  }

  public showRadioBark(text: string, durationSec = 5.2, squelch = true, source?: Readonly<FlightState>): void {
    if (source && !this.bearingSource && isTransmission(source.chorus, text)) {
      this.radioCaptionFromCockpit = true;
      this.lastRadioIsCameraToast = false;
      this.radio.transmit(source, text, durationSec);
      return;
    }
    const protectedActive = this.radio.requested || this.radio.transmitting;
    this.radioCaptionFromCockpit = false;
    this.radio.tune(instructorTemplate(text), durationSec, squelch);
    if (!protectedActive) {
      this.lastRadioIsCameraToast = isTransientCameraToastText(text);
    }
  }

  public showRequestedReport(text: string, durationSec: number, squelch = true, source?: Readonly<FlightState>): void {
    this.radioCaptionFromCockpit = Boolean(source);
    this.lastRadioIsCameraToast = false;
    this.radio.tune(text, durationSec, squelch, true, source);
  }

  /**
   * Advance and render radio / toast barks outside aircraft mode (`on_foot`, `hoverboard`,
   * `windsurf`, `boarding`). Respects VHF plasma blackout and Pure Flow (`V`) suppression.
   */
  public advanceRadioOverlay(dt: number, vhfBlackout = false, pureFlow?: boolean): void {
    if (pureFlow !== undefined) {
      this.setPureFlow(pureFlow);
    }
    this.vhfBlackoutActive = Boolean(vhfBlackout);
    const safeDt = Number.isFinite(dt) && dt > 0 ? clamp(dt, 0, 0.25) : 0;
    const caption = this.radio.advance(safeDt);
    const show = Boolean(caption) && !this.vhfBlackoutActive && !this.lastPureFlow;
    this.receiving = show;
    if (show) {
      const text = this.radio.squelch ? `VHF 243 • ${caption}` : caption;
      if (text !== this.lastRadioText || this.radioTextEl.textContent !== text) {
        this.lastRadioText = text;
        this.radioTextEl.textContent = text;
      }
    } else if (!caption && (this.lastRadioText !== '' || this.radioTextEl.textContent !== '' || this.lastRadioIsCameraToast)) {
      this.lastRadioText = '';
      this.lastRadioIsCameraToast = false;
      this.radioTextEl.textContent = '';
      this.radioCaptionFromCockpit = false;
    }
    this.radioEl.classList.toggle('visible', show);
  }

  /**
   * Show or hide a spoiler-free cue when the player enters a secret radius in the wrong mode.
   */
  public setWrongModeHint(hint: string | null | undefined, mode?: VehicleMode): void {
    const formatted = formatWrongModeHint(hint, mode ?? 'aircraft');
    const show = formatted.length > 0;
    if (show !== this.lastWrongModeHintVis) {
      this.lastWrongModeHintVis = show;
      this.wrongModeHintEl.hidden = !show;
    }
    if (show && formatted !== this.lastWrongModeHintText) {
      this.lastWrongModeHintText = formatted;
      this.wrongModeHintEl.textContent = formatted;
    } else if (!show && this.lastWrongModeHintText !== '') {
      this.lastWrongModeHintText = '';
      this.wrongModeHintEl.textContent = '';
    }
  }

  public canShowHover(): boolean {
    return this.hoverAvailable;
  }

  public cockpitReport(flight?: Readonly<FlightState>) {
    return this.radio.cockpitReport(flight);
  }

  public isRadioRxActive(): boolean {
    if (this.vhfBlackoutActive) return false;
    return this.receiving && (this.radio.squelch || !!this.bearingSource);
  }

  public isVhfBlackoutActive(): boolean {
    return this.vhfBlackoutActive;
  }

  private setAlertTopPct(pct: number): void {
    const raw = clamp(Number.isFinite(pct) ? pct : 31.0, 31.0, 38.2);
    const rounded = Math.round(raw * 2) / 2;
    const quantized = rounded >= 38.0 ? 38.2 : rounded;
    if (quantized === this.lastAlertTopPct) return;
    this.lastAlertTopPct = quantized;
    this.root.style?.setProperty?.('--hud-alert-top', `${quantized.toFixed(1)}%`);
  }

  private clearAircraftScannerLabelDom(): void {
    this.lastAircraftScanCone = 'NONE';
    this.lastAircraftScanStrong = false;
    if (this.aircraftScannerLabelEl.textContent !== '') {
      this.aircraftScannerLabelEl.textContent = '';
    }
  }

  private clearHiddenSpeederStripDom(): void {
    if (this.speederHintEl.textContent !== '') {
      this.speederHintEl.textContent = '';
    }
    this.lastSpeederCam = '';
    if (this.speederCamEl.textContent !== '') {
      this.speederCamEl.textContent = '';
    }
    this.lastSpeederSurface = '';
    if (this.speederSurfaceEl.textContent !== '') {
      this.speederSurfaceEl.textContent = '';
    }
  }

  /**
   * Hide or restore cockpit visor symbology while riding amphibious speeders, on foot, or boarding transitions.
   */
  public setSpeederModeActive(active: boolean): void {
    const next = Boolean(active);
    if (next === this.speederModeActive) {
      if (next) {
        this.clearAircraftScannerLabelDom();
      }
      return;
    }
    this.speederModeActive = next;
    const disp = next ? 'none' : '';
    this.canopySvgEl.style.display = disp;
    this.targetMarkersEl.style.display = disp;
    this.cockpitTopLeftEl.style.display = disp;
    this.cockpitLeftTapeEl.style.display = disp;
    this.cockpitRightTapeEl.style.display = disp;
    this.cockpitAlertStackEl.style.display = disp;
    this.directiveBannerEl.style.display = disp;
    this.insightEl.style.display = disp;
    if (next) {
      this.setAlertTopPct(31.0);
      this.hideMarkerPoolFrom(0);
      this.hideSpaceCuesDom();
      if (this.lastAircraftScanVis) {
        this.lastAircraftScanVis = false;
        this.aircraftScannerEl.hidden = true;
      }
      this.clearAircraftScannerLabelDom();
      // Clear stale cockpit VHF captions/bearings on dismount without wiping a fresh exterior bark.
      if (this.radioCaptionFromCockpit || this.bearingSource) {
        this.clearRadio();
      }
    }
  }

  /**
   * Toggle Pure Flow HUD-off mode immediately across aircraft optics, speeder, on-foot telemetry, and top utility strip.
   */
  public setPureFlow(disabled: boolean): void {
    const next = Boolean(disabled);
    if (next !== this.lastPureFlow) {
      this.lastPureFlow = next;
      this.root.classList.toggle('pure-flow-hud-off', next);
      if (next && this.lastAircraftScanVis) {
        this.lastAircraftScanVis = false;
        this.aircraftScannerEl.hidden = true;
      }
      if (next) {
        this.clearAircraftScannerLabelDom();
      }
    }
  }

  /**
   * Update the compact, Pure-Flow-respecting aircraft passive Harmonic Resonance Scanner pill.
   * Hidden when `bearingCone === 'NONE'`, scanner inactive, outside aircraft mode, or Pure Flow (`V`) is on.
   * Strictly exposes bearing cone + pulse bar ONLY — zero distance, coordinates, secret ID, or name.
   */
  public updateAircraftScanner(
    scanner: Readonly<HarmonicScannerOutput> | null | undefined,
    activeInAircraft = true,
    pureFlow?: boolean
  ): void {
    if (pureFlow !== undefined) {
      this.setPureFlow(pureFlow);
    }
    const scanActive = Boolean(scanner?.active);
    const rawCone = scanner?.bearingCone ?? 'NONE';
    const cone: ScannerBearingCone =
      scanActive && VALID_SCANNER_CONES.has(rawCone) ? (rawCone as ScannerBearingCone) : 'NONE';
    const show =
      Boolean(activeInAircraft) &&
      !this.speederModeActive &&
      !this.lastPureFlow &&
      scanActive &&
      cone !== 'NONE';
    if (show !== this.lastAircraftScanVis) {
      this.lastAircraftScanVis = show;
      this.aircraftScannerEl.hidden = !show;
    }
    if (!show || !scanner) {
      this.clearAircraftScannerLabelDom();
      return;
    }

    const rawStrength = scanner.signalStrength;
    const strength = Number.isFinite(rawStrength) ? clamp(rawStrength, 0, 1) : 0;
    const strong = strength >= 0.72;
    const scanPct = Math.round(strength * 100);
    const pulsing = scanPct > 4;
    const rawPulseHz = scanner.pulseRateHz;
    const safePulseHz =
      Number.isFinite(rawPulseHz) && rawPulseHz > 0 ? clamp(rawPulseHz, 0.4, 3.6) : 1.1;
    const durStr = `${clamp(1 / safePulseHz, 0.28, 1.5).toFixed(2)}s`;

    if (cone !== this.lastAircraftScanCone || strong !== this.lastAircraftScanStrong) {
      this.lastAircraftScanCone = cone;
      this.lastAircraftScanStrong = strong;
      this.aircraftScannerLabelEl.textContent = cone;
      this.aircraftScannerEl.className = strong
        ? 'hud-aircraft-scanner hud-hideable strong'
        : 'hud-aircraft-scanner hud-hideable';
    }
    if (scanPct !== this.lastAircraftScanPct) {
      this.lastAircraftScanPct = scanPct;
      this.aircraftScannerPulseFillEl.style.width = `${scanPct}%`;
      this.aircraftScannerPulseFillEl.style.background = strong ? '#ffd166' : '#42ffd2';
    }
    if (pulsing !== this.lastAircraftScanPulsing) {
      this.lastAircraftScanPulsing = pulsing;
      this.aircraftScannerPulseFillEl.className = pulsing
        ? 'onfoot-scan-pulse-fill pulsing'
        : 'onfoot-scan-pulse-fill';
    }
    if (pulsing && durStr !== this.lastAircraftScanDur) {
      this.lastAircraftScanDur = durStr;
      this.aircraftScannerPulseFillEl.style.animationDuration = durStr;
    }
  }

  /**
   * Update the Pure-Flow-compliant retro-1979 Speeder HUD strip.
   * Passing `null` or `mode === 'aircraft'` hides the strip and restores cockpit visor symbology
   * (unless the on-foot strip is currently active).
   */
  public updateSpeederHud(data: SpeederHudData | null): void {
    if (data !== null && data.pureFlowDisabled !== undefined) {
      this.setPureFlow(data.pureFlowDisabled);
    }
    if (data !== null && data.wrongModeHint !== undefined) {
      this.setWrongModeHint(data.wrongModeHint, data.mode);
    }
    const isOnFoot = data !== null && data.mode === 'on_foot';
    const isAircraft = data !== null && data.mode === 'aircraft';
    if (isAircraft && this.lastOnFootVis) {
      this.setOnFootStripVisible(false);
    }

    const show = data !== null && !isAircraft && !isOnFoot;
    if (show && this.lastOnFootVis) {
      this.setOnFootStripVisible(false);
    }
    if (show || isOnFoot) {
      this.setSpeederModeActive(true);
    } else if (!this.onFootHudVisible) {
      this.setSpeederModeActive(false);
    }

    if (show !== this.lastSpeederVis) {
      this.lastSpeederVis = show;
      this.speederStripEl.hidden = !show;
      this.speederStripEl.style.display = show ? 'flex' : 'none';
    }
    if (!show || !data) {
      this.resetSpeederTrickBannerDom();
      this.lastSpeederTransitionVis = null;
      this.clearHiddenSpeederStripDom();
      return;
    }

    const isWindsurf = data.mode === 'windsurf';
    const isTransition = Boolean(data.transitionActive || data.mode === 'boarding');
    const titleStr = isTransition
      ? data.transitionLabel || 'BOARDING // TRANSFERRING'
      : isWindsurf
        ? 'WINDSURF // HYDRO-SAIL'
        : 'HOVERBOARD // COANDA-II';
    if (titleStr !== this.lastSpeederTitle) {
      this.lastSpeederTitle = titleStr;
      this.speederTitleEl.textContent = titleStr;
    }

    if (isTransition !== this.lastSpeederTransitionVis) {
      this.lastSpeederTransitionVis = isTransition;
      this.speederMetaRowEl.style.display = isTransition ? 'none' : 'flex';
      this.speederLiveMetricsEl.style.display = isTransition ? 'none' : 'flex';
      this.speederTransferEl.style.display = isTransition ? 'flex' : 'none';
      this.speederHintEl.textContent = isTransition
        ? 'TRANSFER IN PROGRESS • [6] CAM • [F3] 1P'
        : '[O] CRAFT • [4] BOARD • [5] SAIL • [7] FOOT • [6] CAM • [F3] 1P';
      if (isTransition) {
        this.lastSpeederCam = '';
        this.speederStripEl.classList.remove('visor-split');
        this.resetSpeederTrickBannerDom();
      }
    }

    if (isTransition) {
      const targetStr =
        data.transitionTargetMode === 'aircraft'
          ? '→ AIRCRAFT'
          : data.transitionTargetMode === 'hoverboard'
            ? '→ HOVERBOARD'
            : data.transitionTargetMode === 'windsurf'
              ? '→ WINDSURF'
              : data.transitionTargetMode === 'on_foot'
                ? '→ ON FOOT'
                : 'TRANSFERRING';
      if (targetStr !== this.lastSpeederTransferTarget) {
        this.lastSpeederTransferTarget = targetStr;
        this.speederTransferTargetEl.textContent = targetStr;
      }
      const progFrac = clamp(
        Number.isFinite(data.transitionProgress) ? data.transitionProgress! : 0,
        0,
        1
      );
      const progPct = Math.round(progFrac * 100);
      if (progPct !== this.lastSpeederTransferPct) {
        this.lastSpeederTransferPct = progPct;
        this.speederTransferPctEl.textContent = `${progPct}%`;
        this.speederTransferFillEl.style.width = `${progPct}%`;
      }
      return;
    }

    const camMode = data.cameraMode ?? 'chase';
    const camStr = `CAM: ${SPEEDER_CAM_TAG[camMode] ?? 'CHASE'}`;
    if (camStr !== this.lastSpeederCam) {
      this.speederStripEl.classList.toggle('visor-split', camMode === 'first_person');
      this.lastSpeederCam = camStr;
      this.speederCamEl.textContent = camStr;
    }

    const safeSpeedMs = Number.isFinite(data.speedMs) ? Math.max(0, data.speedMs) : 0;
    const speedMsInt = Math.round(safeSpeedMs);
    if (speedMsInt !== this.lastSpeederMs) {
      this.lastSpeederMs = speedMsInt;
      this.speederSpeedMsEl.textContent = String(speedMsInt);
    }
    const speedKmhInt = Math.round(safeSpeedMs * 3.6);
    if (speedKmhInt !== this.lastSpeederKmh) {
      this.lastSpeederKmh = speedKmhInt;
      this.speederSpeedKmhEl.textContent = `${speedKmhInt} KM/H`;
    }

    const surfKey: SurfaceMaterialKind =
      data.surfaceKind in SURFACE_BADGE_LABELS ? data.surfaceKind : 'rock';
    const surfLabel = SURFACE_BADGE_LABELS[surfKey];
    if (surfLabel !== this.lastSpeederSurface) {
      this.lastSpeederSurface = surfLabel;
      const surfCol = SURFACE_BADGE_COLORS[surfKey];
      this.speederSurfaceEl.textContent = surfLabel;
      this.speederSurfaceEl.style.color = surfCol;
      this.speederSurfaceEl.style.borderColor = surfCol;
    }

    const showStance = isWindsurf;
    if (showStance !== this.lastSpeederStanceVis) {
      this.lastSpeederStanceVis = showStance;
      this.speederStanceBadgeEl.style.display = showStance ? 'inline-block' : 'none';
    }
    if (showStance) {
      const foilActive =
        Boolean(data.foiling) ||
        (data.foilDeploy ?? 0) >= (data.landSkateDeploy ?? 0);
      const stanceText = foilActive ? 'FOIL' : 'SKATE';
      if (stanceText !== this.lastSpeederStance) {
        this.lastSpeederStance = stanceText;
        this.speederStanceBadgeEl.textContent = stanceText;
        this.speederStanceBadgeEl.style.color = foilActive ? '#38f8b0' : '#ffd166';
        this.speederStanceBadgeEl.style.borderColor = foilActive
          ? 'rgba(56,248,176,0.72)'
          : 'rgba(255,209,102,0.72)';
        this.speederStanceBadgeEl.style.background = foilActive
          ? 'rgba(56,248,176,0.14)'
          : 'rgba(255,209,102,0.14)';
      }
    }

    const clrLabel = isWindsurf ? (data.foiling ? 'FOIL' : 'SKIM') : 'HOVER';
    if (clrLabel !== this.lastSpeederClearLabel) {
      this.lastSpeederClearLabel = clrLabel;
      this.speederClearanceLabelEl.textContent = clrLabel;
    }
    const safeClr = Number.isFinite(data.clearanceM) ? Math.max(0, data.clearanceM) : 0;
    const clrQ = Math.round(safeClr * 10);
    if (clrQ !== this.lastSpeederClearQ) {
      this.lastSpeederClearQ = clrQ;
      this.speederClearanceValEl.textContent = `${(clrQ / 10).toFixed(1)}M`;
    }

    const boostPct = Math.round(clamp(Number.isFinite(data.boostCharge) ? data.boostCharge : 0, 0, 1) * 100);
    if (boostPct !== this.lastSpeederBoostPct) {
      this.lastSpeederBoostPct = boostPct;
      this.speederBoostPctEl.textContent = `${boostPct}%`;
      this.speederBoostFillEl.style.width = `${boostPct}%`;
    }
    const boostHot = (data.boostLevel ?? 0) > 0.12;
    if (boostHot !== this.lastSpeederBoostHot) {
      this.lastSpeederBoostHot = boostHot;
      this.speederBoostFillEl.style.background = boostHot ? '#ffd166' : '#42ffd2';
    }

    const trimLabel = isWindsurf ? 'SAIL' : 'CARVE';
    if (trimLabel !== this.lastSpeederTrimLabel) {
      this.lastSpeederTrimLabel = trimLabel;
      this.speederTrimLabelEl.textContent = trimLabel;
    }
    const trimAngleRad = isWindsurf
      ? (Number.isFinite(data.sailAngleRad) ? data.sailAngleRad! : 0)
      : (Number.isFinite(data.carveAngleRad) ? data.carveAngleRad! : 0);
    const maxTrimRad = isWindsurf ? 1.35 : 0.9;
    const trimNorm = clamp(trimAngleRad / maxTrimRad, -1, 1);
    const trimPct = Math.round(clamp(50 + trimNorm * 45, 5, 95));
    if (trimPct !== this.lastSpeederTrimPct) {
      this.lastSpeederTrimPct = trimPct;
      this.speederTrimPipEl.style.left = `${trimPct}%`;
    }
    let trimMeta = '';
    if (isWindsurf) {
      const windMs = Number.isFinite(data.apparentWindSpeed) ? Math.round(data.apparentWindSpeed!) : 0;
      trimMeta = `${windMs}M/S`;
    } else {
      const deg = Math.round((trimAngleRad * 180) / Math.PI);
      trimMeta = `${deg > 0 ? '+' : ''}${deg}°`;
    }
    if (trimMeta !== this.lastSpeederTrimMeta) {
      this.lastSpeederTrimMeta = trimMeta;
      this.speederTrimMetaEl.textContent = trimMeta;
    }

    const rawCombo = Number.isFinite(data.trickCombo) ? clamp(Math.floor(data.trickCombo!), 0, 5) : 0;
    const rawLabel = data.trickLabel ?? '';
    const showTrick = rawLabel !== '' && (data.trickTimer === undefined || data.trickTimer > 0);
    if (showTrick !== this.lastSpeederTrickVis) {
      this.lastSpeederTrickVis = showTrick;
      this.speederTrickBannerEl.style.display = showTrick ? 'flex' : 'none';
    }
    if (showTrick) {
      const grade: '' | 'CLEAN' | 'PERFECT' =
        data.timingGrade === 'PERFECT' || data.timingGrade === 'CLEAN' ? data.timingGrade : '';
      if (grade !== this.lastSpeederTrickGrade) {
        this.lastSpeederTrickGrade = grade;
        if (grade === 'PERFECT') {
          this.speederTrickGradeEl.textContent = 'PERFECT';
          this.speederTrickGradeEl.style.display = 'inline-block';
          this.speederTrickGradeEl.style.color = '#fff6cc';
          this.speederTrickGradeEl.style.borderColor = 'rgba(255,209,102,0.92)';
          this.speederTrickGradeEl.style.background = 'rgba(255,209,102,0.26)';
          this.speederTrickGradeEl.style.boxShadow =
            '0 0 10px rgba(255,209,102,0.85),inset 0 0 5px rgba(255,244,194,0.45)';
          this.speederTrickBannerEl.style.borderColor = 'rgba(255,220,120,0.96)';
          this.speederTrickBannerEl.style.boxShadow =
            '0 0 14px rgba(255,209,102,0.52), inset 0 0 8px rgba(255,244,194,0.16)';
        } else if (grade === 'CLEAN') {
          this.speederTrickGradeEl.textContent = 'CLEAN';
          this.speederTrickGradeEl.style.display = 'inline-block';
          this.speederTrickGradeEl.style.color = '#d8fffb';
          this.speederTrickGradeEl.style.borderColor = 'rgba(56,232,242,0.85)';
          this.speederTrickGradeEl.style.background = 'rgba(56,232,242,0.2)';
          this.speederTrickGradeEl.style.boxShadow =
            '0 0 8px rgba(56,232,242,0.45),inset 0 0 4px rgba(216,255,251,0.25)';
          this.speederTrickBannerEl.style.borderColor = 'rgba(56,232,242,0.72)';
          this.speederTrickBannerEl.style.boxShadow =
            '0 0 10px rgba(56,232,242,0.28), inset 0 0 6px rgba(216,255,251,0.08)';
        } else {
          this.speederTrickGradeEl.textContent = '';
          this.speederTrickGradeEl.style.display = 'none';
          this.speederTrickBannerEl.style.borderColor = 'rgba(255,209,102,0.72)';
          this.speederTrickBannerEl.style.boxShadow = 'none';
        }
      }
      if (rawLabel !== this.lastSpeederTrickLabel) {
        this.lastSpeederTrickLabel = rawLabel;
        this.speederTrickLabelEl.textContent = rawLabel;
      }
      if (rawCombo !== this.lastSpeederTrickCombo) {
        this.lastSpeederTrickCombo = rawCombo;
        this.speederTrickComboEl.textContent = rawCombo > 0 ? `×${rawCombo}` : '';
      }
    } else if (this.lastSpeederTrickGrade !== '' || this.speederTrickGradeEl.textContent !== '') {
      this.resetSpeederTrickBannerDom();
    }

    // Passive Harmonic Resonance Scanner cone on speeder HUD (strictly bearing cone + pulse bar — ZERO distance/coords!)
    const scanObj = data.scanner;
    const scanActive = scanObj ? Boolean(scanObj.active) : Boolean(data.scannerActive);
    const rawCone = scanObj ? scanObj.bearingCone : (data.scannerBearingCone ?? 'NONE');
    const cone: ScannerBearingCone =
      scanActive && VALID_SCANNER_CONES.has(rawCone) ? (rawCone as ScannerBearingCone) : 'NONE';
    const rawStrength = scanObj ? scanObj.signalStrength : (data.scannerSignalStrength ?? 0);
    const strength =
      scanActive && cone !== 'NONE' && Number.isFinite(rawStrength)
        ? clamp(rawStrength, 0, 1)
        : 0;
    const strong = cone !== 'NONE' && strength >= 0.72;
    const scanPct = Math.round(strength * 100);
    const pulsing = scanActive && cone !== 'NONE' && scanPct > 4;
    const rawPulseHz = scanObj ? scanObj.pulseRateHz : (data.scannerPulseRateHz ?? 0);
    const safePulseHz =
      Number.isFinite(rawPulseHz) && rawPulseHz > 0 ? clamp(rawPulseHz, 0.4, 3.6) : 1.1;
    const durStr = `${clamp(1 / safePulseHz, 0.28, 1.5).toFixed(2)}s`;

    if (cone !== this.lastSpeederScanCone || strong !== this.lastSpeederScanStrong) {
      this.lastSpeederScanCone = cone;
      this.lastSpeederScanStrong = strong;
      this.speederScannerLabelEl.textContent = cone;
      this.speederScannerLabelEl.className =
        cone === 'NONE'
          ? 'onfoot-scan-cone'
          : strong
            ? 'onfoot-scan-cone strong'
            : 'onfoot-scan-cone active';
      this.setScanArcState(this.speederScanArcAheadEl, cone === 'AHEAD', strong);
      this.setScanArcState(this.speederScanArcRightEl, cone === 'RIGHT', strong);
      this.setScanArcState(this.speederScanArcBehindEl, cone === 'BEHIND', strong);
      this.setScanArcState(this.speederScanArcLeftEl, cone === 'LEFT', strong);
    }
    if (scanPct !== this.lastSpeederScanPct) {
      this.lastSpeederScanPct = scanPct;
      this.speederScannerPulseFillEl.style.width = `${scanPct}%`;
      this.speederScannerPulseFillEl.style.background = strong ? '#ffd166' : '#42ffd2';
    }
    if (pulsing !== this.lastSpeederScanPulsing) {
      this.lastSpeederScanPulsing = pulsing;
      this.speederScannerPulseFillEl.className = pulsing
        ? 'onfoot-scan-pulse-fill pulsing'
        : 'onfoot-scan-pulse-fill';
    }
    if (pulsing && durStr !== this.lastSpeederScanDur) {
      this.lastSpeederScanDur = durStr;
      this.speederScannerPulseFillEl.style.animationDuration = durStr;
    }
  }

  private resetSpeederTrickBannerDom(): void {
    this.lastSpeederTrickVis = false;
    this.lastSpeederTrickGrade = '';
    this.speederTrickBannerEl.style.display = 'none';
    this.speederTrickGradeEl.style.display = 'none';
    this.speederTrickGradeEl.textContent = '';
    this.speederTrickBannerEl.style.borderColor = 'rgba(255,209,102,0.72)';
    this.speederTrickBannerEl.style.boxShadow = 'none';
  }

  private updateRouteGuide(data: OnFootHudData): void {
    const { course, runnerX, runnerZ, runnerYaw } = data;
    if (!course || runnerX == null || runnerZ == null || runnerYaw == null) {
      if (!this.raceEl.hidden) this.raceEl.hidden = true;
      return;
    }
    if (this.routeGuide?.course !== course) {
      this.routeGuide = new RouteGuide(course);
      this.raceTitleEl.textContent = this.routeGuide.title;
    }
    const guide = this.routeGuide;
    if (!guide.update(runnerX, runnerZ, runnerYaw, data.parkourVerb === 'vine_swing', data)) {
      if (!this.raceEl.hidden) this.raceEl.hidden = true;
      return;
    }
    if (this.raceEl.hidden) this.raceEl.hidden = false;
    const tenths = Math.floor((data.courseTimeSec ?? 0) * 10);
    const time = Math.floor(tenths / 600) + ':' + String(Math.floor(tenths / 10) % 60).padStart(2, '0') + '.' + tenths % 10;
    const best = data.courseBestMs ? 'PB ' + (data.courseBestMs / 1000).toFixed(2) + 's' : guide.progress + '%';
    const meta = guide.alternate ? 'Wall line' : guide.progress < 4 && guide.branch ? guide.branch : best;
    const hint = guide.action + (guide.timing === 'now' ? ' now' : '  ' + guide.range + 'm');
    if (this.raceEl.dataset.timing !== guide.timing) this.raceEl.dataset.timing = guide.timing;
    const direction = 'rotate(' + guide.bearing + 'deg)';
    const progress = 'scaleX(' + guide.progress / 100 + ')';
    if (this.raceTimeEl.textContent !== time) this.raceTimeEl.textContent = time;
    if (this.raceMetaEl.textContent !== meta) this.raceMetaEl.textContent = meta;
    if (this.raceHintEl.textContent !== hint) this.raceHintEl.textContent = hint;
    if (this.raceKeyEl.textContent !== guide.binding) this.raceKeyEl.textContent = guide.binding;
    if (this.raceArrowEl.style.transform !== direction) this.raceArrowEl.style.transform = direction;
    if (this.raceProgressEl.style.transform !== progress) this.raceProgressEl.style.transform = progress;
  }

  private setOnFootStripVisible(show: boolean): void {
    this.onFootHudVisible = show;
    if (!show && !this.raceEl.hidden) this.raceEl.hidden = true;
    if (show !== this.lastOnFootVis) {
      this.lastOnFootVis = show;
      this.onFootStripEl.hidden = !show;
      this.onFootStripEl.style.display = show ? 'flex' : 'none';
    }
    if (!show) {
      if (this.lastOnFootVerbVis) {
        this.lastOnFootVerbVis = false;
        this.onFootVerbFlashEl.hidden = true;
      }
      if (this.lastOnFootInteractVis) {
        this.lastOnFootInteractVis = false;
        this.onFootInteractEl.hidden = true;
      }
      if (this.lastOnFootInteractText !== '') {
        this.lastOnFootInteractText = '';
        this.onFootInteractTextEl.textContent = '';
      }
      if (this.lastOnFootToolPromptVis) {
        this.lastOnFootToolPromptVis = false;
        this.onFootToolPromptEl.hidden = true;
      }
      if (this.lastOnFootToolPromptText !== '' || this.onFootToolPromptEl.textContent !== '') {
        this.lastOnFootToolPromptText = '';
        this.onFootToolPromptEl.textContent = '';
      }
      if (this.lastOnFootSurface !== '' || this.onFootSurfaceEl.textContent !== '') {
        this.lastOnFootSurface = '';
        this.onFootSurfaceEl.textContent = '';
      }
      if (this.lastOnFootBreathVis) {
        this.lastOnFootBreathVis = false;
        this.onFootBreathBarEl.hidden = true;
      }
      if (this.lastOnFootCraftDistVis) {
        this.lastOnFootCraftDistVis = false;
        this.onFootCraftDistEl.hidden = true;
      }
      if (this.lastRangefinderVis) {
        this.lastRangefinderVis = false;
        this.rangefinderReticleEl.hidden = true;
      }
    }
  }

  private setScanArcState(el: SVGPathElement, active: boolean, strong: boolean): void {
    const cls = active
      ? strong
        ? 'onfoot-scan-arc strong'
        : 'onfoot-scan-arc active'
      : 'onfoot-scan-arc';
    el.setAttribute('class', cls);
  }

  /**
   * Update the Pure-Flow-compliant On-Foot / Parkour aerospace-glass HUD strip.
   * Shown strictly when `mode === 'on_foot'`. Passive Harmonic Resonance Scanner
   * exposes ONLY bearing cone (`AHEAD | LEFT | RIGHT | BEHIND | NONE`) and pulse bar
   * — strictly zero distance, coordinates, secret ID, or secret name.
   */
  public updateOnFootHud(data: OnFootHudData | null): void {
    if (data !== null && data.pureFlowDisabled !== undefined) {
      this.setPureFlow(data.pureFlowDisabled);
    }
    const tel = data?.telemetry;
    const effectiveMode: VehicleMode = tel?.mode ?? data?.mode ?? 'aircraft';
    const show = data !== null && effectiveMode === 'on_foot';

    if (!show || !data) {
      const wasVisible = this.onFootHudVisible;
      this.setOnFootStripVisible(false);
      if (wasVisible && !this.lastSpeederVis) {
        this.setSpeederModeActive(false);
      }
      return;
    }

    if (this.lastSpeederVis) {
      this.lastSpeederVis = false;
      this.speederStripEl.hidden = true;
      this.speederStripEl.style.display = 'none';
      this.resetSpeederTrickBannerDom();
      this.lastSpeederTransitionVis = null;
      this.clearHiddenSpeederStripDom();
    }
    this.setSpeederModeActive(true);
    this.setOnFootStripVisible(true);
    this.updateRouteGuide(data);

    // 1. Mode & view tag (1P / 3P) + surface material badge + active tool badge
    if (data.wrongModeHint !== undefined) {
      this.setWrongModeHint(data.wrongModeHint, 'on_foot');
    }
    const isFp = data.firstPerson ?? tel?.firstPerson ?? data.cameraMode === 'first_person';
    const modeTagStr = isFp ? 'ON\u00a0FOOT // 1P' : 'ON\u00a0FOOT // 3P';
    if (modeTagStr !== this.lastOnFootModeTag) {
      this.lastOnFootModeTag = modeTagStr;
      this.onFootModeTagEl.textContent = modeTagStr;
    }

    const hydroSkipping = Boolean(data.hydroSkipping ?? tel?.hydroSkipping);
    const swimming = Boolean(data.swimming ?? tel?.swimming);
    const wading = Boolean(data.wading ?? tel?.wading);
    const isGrounded = data.grounded ?? tel?.grounded ?? true;
    const rawVerbForSurf = String(data.parkourVerb ?? tel?.parkourVerb ?? 'none');
    const isAirborneHigh =
      rawVerbForSurf === 'vine_swing' || (!isGrounded && (data.aglM ?? 0) > 1.5);
    const rawSurf: SurfaceMaterialKind = data.surfaceKind ?? tel?.surfaceKind ?? 'rock';
    const surfKey: SurfaceMaterialKind =
      rawSurf in SURFACE_BADGE_LABELS ? rawSurf : 'rock';
    const surfLabel = hydroSkipping
      ? 'HYDRO\u2011SKIP'
      : swimming
        ? 'SWIM'
        : wading
          ? 'WADE'
          : isAirborneHigh
            ? 'AIR'
            : SURFACE_BADGE_LABELS[surfKey];
    if (surfLabel !== this.lastOnFootSurface) {
      this.lastOnFootSurface = surfLabel;
      const surfCol =
        hydroSkipping || swimming || wading
          ? '#38e8f2'
          : isAirborneHigh
            ? '#a8d8ff'
            : SURFACE_BADGE_COLORS[surfKey];
      this.onFootSurfaceEl.textContent = surfLabel;
      this.onFootSurfaceEl.style.color = surfCol;
      this.onFootSurfaceEl.style.borderColor = surfCol;
    }

    const submersionRaw = data.submersionM ?? 0;
    const submersionM = Number.isFinite(submersionRaw) ? Math.max(0, submersionRaw) : 0;
    const showBreath = submersionM > 1.5;
    if (showBreath !== this.lastOnFootBreathVis) {
      this.lastOnFootBreathVis = showBreath;
      this.onFootBreathBarEl.hidden = !showBreath;
    }
    if (showBreath) {
      const rawBreath = data.breathPct ?? 100;
      const breathPct = Math.round(clamp(Number.isFinite(rawBreath) ? rawBreath : 100, 0, 100));
      if (breathPct !== this.lastOnFootBreathPct) {
        this.lastOnFootBreathPct = breathPct;
        this.onFootBreathPctEl.textContent = `${breathPct}%`;
        this.onFootBreathFillEl.style.width = `${breathPct}%`;
      }
      const isLow = breathPct <= 30;
      if (isLow !== this.lastOnFootBreathLow) {
        this.lastOnFootBreathLow = isLow;
        this.onFootBreathBarEl.classList.toggle('is-low', isLow);
      }
    }

    const activeTool: JourneymanToolKind = data.activeTool ?? tel?.activeTool ?? 'none';
    const toolLabel = ONFOOT_TOOL_LABELS[activeTool] ?? '';
    if (toolLabel !== this.lastOnFootToolLabel) {
      this.lastOnFootToolLabel = toolLabel;
      this.onFootToolBadgeEl.hidden = toolLabel.length === 0;
      this.onFootToolBadgeEl.textContent = toolLabel;
    }

    const rawCraftDist = data.parkedCraftDistM;
    const showCraftDist =
      typeof rawCraftDist === 'number' &&
      Number.isFinite(rawCraftDist) &&
      rawCraftDist >= 0 &&
      rawCraftDist < 25;
    if (showCraftDist !== this.lastOnFootCraftDistVis) {
      this.lastOnFootCraftDistVis = showCraftDist;
      this.onFootCraftDistEl.hidden = !showCraftDist;
    }
    if (showCraftDist) {
      const craftDistText = `CRAFT ${rawCraftDist.toFixed(1)}M`;
      if (craftDistText !== this.lastOnFootCraftDistText) {
        this.lastOnFootCraftDistText = craftDistText;
        this.onFootCraftDistEl.textContent = craftDistText;
      }
    }

    // 2. Runner's Flow speed (never let flowSpeed=0 shadow live speedMps!), flow bar & chain multiplier badge
    const flowSpdRaw = data.flowSpeed ?? tel?.flowSpeed ?? 0;
    const trueSpdRaw = data.speedMps ?? data.speedMs ?? tel?.speedMps ?? 0;
    const safeFlowSpd = Number.isFinite(flowSpdRaw) ? Math.max(0, flowSpdRaw) : 0;
    const safeTrueSpd = Number.isFinite(trueSpdRaw) ? Math.max(0, trueSpdRaw) : 0;
    const safeSpeed = Math.max(safeFlowSpd, safeTrueSpd);
    const speedStr = safeSpeed.toFixed(1);
    if (speedStr !== this.lastOnFootSpeedStr) {
      this.lastOnFootSpeedStr = speedStr;
      this.onFootSpeedEl.textContent = speedStr;
    }

    const rawChain = data.chainRank ?? tel?.chainRank ?? 0;
    const chainRank = Number.isFinite(rawChain) ? clamp(Math.floor(rawChain), 0, 5) : 0;
    if (chainRank !== this.lastOnFootChainRank) {
      this.lastOnFootChainRank = chainRank;
      const showChain = chainRank > 0;
      this.onFootChainEl.hidden = !showChain;
      if (showChain) {
        this.onFootChainEl.textContent = `×${chainRank}`;
        this.onFootChainEl.className =
          chainRank >= 4 ? 'onfoot-chain-badge chain-gold' : 'onfoot-chain-badge';
      }
    }

    const rawFlow = data.flowMeter ?? tel?.flowMeter ?? 0;
    const flowPct = Math.round(clamp(Number.isFinite(rawFlow) ? rawFlow : 0, 0, 1) * 100);
    if (flowPct !== this.lastOnFootFlowPct) {
      this.lastOnFootFlowPct = flowPct;
      this.onFootFlowFillEl.style.width = `${flowPct}%`;
      this.onFootFlowFillEl.style.background =
        flowPct >= 82 ? '#ffd166' : '#42ffd2';
    }

    // 3. Parkour verb flash pill (hidden when none)
    const rawVerb = String(data.parkourVerb ?? tel?.parkourVerb ?? 'none');
    const explicitLabel = (data.verbLabel ?? tel?.verbLabel ?? '').trim();
    const award = data.sequenceLabel && data.sequenceLabel !== 'KINETIC TRANSFER' && rawVerb !== 'stumble'
      ? (data.sequenceTiming ? data.sequenceTiming + '  ·  ' : '') + data.sequenceLabel : '';
    const verbText =
      award || explicitLabel ||
      (rawVerb !== 'none' ? ONFOOT_VERB_FALLBACK_LABELS[rawVerb] ?? '' : '');
    const showVerb = verbText.length > 0 && (!!award || rawVerb !== 'none');
    if (showVerb !== this.lastOnFootVerbVis) {
      this.lastOnFootVerbVis = showVerb;
      this.onFootVerbFlashEl.hidden = !showVerb;
    }
    if (showVerb) {
      const normalizedVerbText = verbText.toUpperCase().replace(/-/g, '\u2011');
      if (normalizedVerbText !== this.lastOnFootVerbText) {
        this.lastOnFootVerbText = normalizedVerbText;
        this.onFootVerbFlashEl.textContent = normalizedVerbText;
      }
      const verbTone = award ? 'tone-gold' : resolveOnFootVerbTone(rawVerb);
      if (verbTone !== this.lastOnFootVerbTone) {
        this.lastOnFootVerbTone = verbTone;
        this.onFootVerbFlashEl.className = verbTone
          ? `onfoot-verb-flash ${verbTone}`
          : 'onfoot-verb-flash';
      }
    }

    // 4a. Active handheld tool readout pill (strictly separated from [E] interact pill)
    const toolPromptClean = sanitizeInteractPrompt(data.toolPrompt ?? '');
    const showToolPrompt = toolPromptClean.length > 0;
    if (showToolPrompt !== this.lastOnFootToolPromptVis) {
      this.lastOnFootToolPromptVis = showToolPrompt;
      this.onFootToolPromptEl.hidden = !showToolPrompt;
    }
    if (showToolPrompt && toolPromptClean !== this.lastOnFootToolPromptText) {
      this.lastOnFootToolPromptText = toolPromptClean;
      this.onFootToolPromptEl.textContent = toolPromptClean;
    } else if (!showToolPrompt && (this.lastOnFootToolPromptText !== '' || this.onFootToolPromptEl.textContent !== '')) {
      this.lastOnFootToolPromptText = '';
      this.onFootToolPromptEl.textContent = '';
    }

    // 4b. Contextual [E] interact prompt (supports non-[E] hazard warnings, missing-tool hints & ACTION · LABEL (XX%) hold progress)
    const rawHold = data.interactHoldProgress ?? 0;
    const holdProg = Number.isFinite(rawHold) ? clamp(rawHold, 0, 1) : 0;
    const isHazard = data.interactCategory === 'hazard';
    const missingTool = !isHazard && Boolean(data.interactRequiredToolMissing);
    const missingHint = (data.interactRequiredToolHint ?? '').trim();
    const verbClean = (data.interactActionVerb ?? '').trim().toUpperCase();
    const labelClean = (data.interactLabel ?? '').trim().toUpperCase();
    const basePromptClean = sanitizeInteractPrompt(data.interactPrompt ?? tel?.interactPrompt ?? '');
    let promptClean = '';
    let showKeycapE = true;
    if (isHazard) {
      const pct = Math.round(holdProg * 100);
      const hazardTitle =
        !labelClean || labelClean.includes('ICE') || basePromptClean.toUpperCase().includes('ICE')
          ? 'THIN ICE'
          : labelClean;
      promptClean = `${hazardTitle} \u00b7 FRACTURE ${pct}%`;
      showKeycapE = false;
    } else if (missingTool) {
      const hintText = missingHint || basePromptClean || 'EQUIP TOOL';
      promptClean =
        labelClean && !hintText.toUpperCase().includes(labelClean)
          ? `${hintText} \u00b7 ${labelClean}`
          : hintText;
      showKeycapE = false;
    } else if (holdProg > 0 && holdProg < 1) {
      const pct = Math.round(holdProg * 100);
      if (verbClean && labelClean) {
        promptClean = `${verbClean} \u00b7 ${labelClean} (${pct}%)`;
      } else if (basePromptClean) {
        promptClean = basePromptClean.includes('%')
          ? basePromptClean
          : `${basePromptClean} (${pct}%)`;
      }
    } else if (verbClean && labelClean) {
      promptClean = `${verbClean} \u00b7 ${labelClean}`;
    } else {
      promptClean = basePromptClean;
    }

    const showPrompt = promptClean.length > 0;
    if (showPrompt !== this.lastOnFootInteractVis) {
      this.lastOnFootInteractVis = showPrompt;
      this.onFootInteractEl.hidden = !showPrompt;
    }
    if (showPrompt) {
      if (showKeycapE !== this.lastOnFootInteractKeyVis) {
        this.lastOnFootInteractKeyVis = showKeycapE;
        this.onFootInteractKeyEl.hidden = !showKeycapE;
      }
      const nextTone: '' | 'warn' | 'hazard' = isHazard ? 'hazard' : missingTool ? 'warn' : '';
      if (nextTone !== this.lastOnFootInteractTone) {
        this.lastOnFootInteractTone = nextTone;
        if (nextTone === 'hazard') {
          this.onFootInteractEl.style.borderColor = 'rgba(255,190,68,0.88)';
          this.onFootInteractEl.style.background = 'rgba(42,26,4,0.72)';
          this.onFootInteractEl.style.color = '#ffe59e';
        } else if (nextTone === 'warn') {
          this.onFootInteractEl.style.borderColor = 'rgba(255,209,102,0.82)';
          this.onFootInteractEl.style.background = '';
          this.onFootInteractEl.style.color = '#ffe59e';
        } else {
          this.onFootInteractEl.style.borderColor = 'rgba(66,255,210,0.54)';
          this.onFootInteractEl.style.background = '';
          this.onFootInteractEl.style.color = '#ecfffa';
        }
      }
      if (promptClean !== this.lastOnFootInteractText) {
        this.lastOnFootInteractText = promptClean;
        this.onFootInteractTextEl.textContent = promptClean;
      }
    } else if (this.lastOnFootInteractText !== '') {
      this.lastOnFootInteractText = '';
      this.onFootInteractTextEl.textContent = '';
    }

    // 5. Stamina & thermal heat/frost slim bars
    const rawStamina = data.stamina ?? tel?.stamina ?? 1;
    const staminaPct = Math.round(clamp(Number.isFinite(rawStamina) ? rawStamina : 1, 0, 1) * 100);
    if (staminaPct !== this.lastOnFootStaminaPct) {
      this.lastOnFootStaminaPct = staminaPct;
      this.onFootStaminaPctEl.textContent = `${staminaPct}%`;
      this.onFootStaminaFillEl.style.width = `${staminaPct}%`;
    }
    const staminaColor =
      staminaPct <= 24 ? '#ff5b78' : staminaPct <= 50 ? '#ffca58' : '#38f8b0';
    if (staminaColor !== this.lastOnFootStaminaColor) {
      this.lastOnFootStaminaColor = staminaColor;
      this.onFootStaminaFillEl.style.background = staminaColor;
    }

    const heatVal = clamp(
      Number.isFinite(data.heatLoad ?? tel?.heatLoad ?? 0) ? (data.heatLoad ?? tel?.heatLoad ?? 0) : 0,
      0,
      1
    );
    const frostVal = clamp(
      Number.isFinite(data.frostLoad ?? tel?.frostLoad ?? 0)
        ? (data.frostLoad ?? tel?.frostLoad ?? 0)
        : 0,
      0,
      1
    );
    const isHeat = heatVal >= frostVal && heatVal >= 0.04;
    const isFrost = frostVal > heatVal && frostVal >= 0.04;
    const thermalLabel = isHeat ? 'HEAT' : isFrost ? 'FROST' : 'TEMP';
    const thermalPct = Math.round((isHeat ? heatVal : isFrost ? frostVal : 0) * 100);
    const thermalColor = isHeat
      ? heatVal >= 0.72
        ? '#ff4b72'
        : '#ff9642'
      : isFrost
        ? '#7ee6ff'
        : 'rgba(154,232,255,0.45)';
    if (thermalLabel !== this.lastOnFootThermalLabel) {
      this.lastOnFootThermalLabel = thermalLabel;
      this.onFootThermalLabelEl.textContent = thermalLabel;
    }
    if (thermalPct !== this.lastOnFootThermalPct) {
      this.lastOnFootThermalPct = thermalPct;
      this.onFootThermalPctEl.textContent = `${thermalPct}%`;
      this.onFootThermalFillEl.style.width = `${thermalPct}%`;
    }
    if (thermalColor !== this.lastOnFootThermalColor) {
      this.lastOnFootThermalColor = thermalColor;
      this.onFootThermalFillEl.style.background = thermalColor;
    }

    // 6. Passive Harmonic Resonance Scanner cone (strictly bearing cone + pulse bar — ZERO distance/coords!)
    const scanObj = data.scanner;
    const scanActive = scanObj ? Boolean(scanObj.active) : Boolean(data.scannerActive);
    const rawCone = scanObj ? scanObj.bearingCone : (data.scannerBearingCone ?? 'NONE');
    const cone: ScannerBearingCone =
      scanActive && VALID_SCANNER_CONES.has(rawCone) ? (rawCone as ScannerBearingCone) : 'NONE';
    const rawStrength = scanObj ? scanObj.signalStrength : (data.scannerSignalStrength ?? 0);
    const strength =
      scanActive && cone !== 'NONE' && Number.isFinite(rawStrength)
        ? clamp(rawStrength, 0, 1)
        : 0;
    const strong = cone !== 'NONE' && strength >= 0.72;
    const passivePct = Math.round(strength * 100);
    const rawPulseAlpha =
      typeof data.scannerPulseAlpha === 'number' && Number.isFinite(data.scannerPulseAlpha)
        ? clamp(data.scannerPulseAlpha, 0, 1)
        : 0;
    const activeSweep = rawPulseAlpha > 0.01;
    const sweepPct = activeSweep ? Math.max(24, Math.round(rawPulseAlpha * 100)) : 0;
    const scanPct = Math.max(passivePct, sweepPct);
    const pulsing = (scanActive && cone !== 'NONE' && passivePct > 4) || activeSweep;
    const rawPulseHz = scanObj ? scanObj.pulseRateHz : (data.scannerPulseRateHz ?? 0);
    const safePulseHz = Number.isFinite(rawPulseHz) && rawPulseHz > 0 ? clamp(rawPulseHz, 0.4, 3.6) : 1.1;
    const durStr = activeSweep
      ? '0.45s'
      : `${clamp(1 / safePulseHz, 0.28, 1.5).toFixed(2)}s`;
    const fillColor = strong ? '#ffd166' : activeSweep ? '#52f7ff' : '#42ffd2';
    const fillShadow =
      activeSweep && !strong
        ? `0 0 ${Math.round(4 + rawPulseAlpha * 8)}px rgba(82,247,255,${(0.35 + rawPulseAlpha * 0.55).toFixed(2)})`
        : '';

    if (cone !== this.lastOnFootScanCone || strong !== this.lastOnFootScanStrong) {
      this.lastOnFootScanCone = cone;
      this.lastOnFootScanStrong = strong;
      this.onFootScannerLabelEl.textContent = cone;
      this.onFootScannerLabelEl.className =
        cone === 'NONE'
          ? 'onfoot-scan-cone'
          : strong
            ? 'onfoot-scan-cone strong'
            : 'onfoot-scan-cone active';
      this.setScanArcState(this.scanArcAheadEl, cone === 'AHEAD', strong);
      this.setScanArcState(this.scanArcRightEl, cone === 'RIGHT', strong);
      this.setScanArcState(this.scanArcBehindEl, cone === 'BEHIND', strong);
      this.setScanArcState(this.scanArcLeftEl, cone === 'LEFT', strong);
    }

    if (scanPct !== this.lastOnFootScanPct) {
      this.lastOnFootScanPct = scanPct;
      this.onFootScannerPulseFillEl.style.width = `${scanPct}%`;
    }
    if (fillColor !== this.lastOnFootScanColor) {
      this.lastOnFootScanColor = fillColor;
      this.onFootScannerPulseFillEl.style.background = fillColor;
    }
    if (fillShadow !== this.lastOnFootScanShadow) {
      this.lastOnFootScanShadow = fillShadow;
      this.onFootScannerPulseFillEl.style.boxShadow = fillShadow;
    }
    if (pulsing !== this.lastOnFootScanPulsing) {
      this.lastOnFootScanPulsing = pulsing;
      this.onFootScannerPulseFillEl.className = pulsing
        ? 'onfoot-scan-pulse-fill pulsing'
        : 'onfoot-scan-pulse-fill';
    }
    if (pulsing && durStr !== this.lastOnFootScanDur) {
      this.lastOnFootScanDur = durStr;
      this.onFootScannerPulseFillEl.style.animationDuration = durStr;
    }

    // 7. Subtle 1P rangefinder optical reticle (with .locked class when locked)
    const showRf = isFp && Boolean(data.rangefinderActive ?? activeTool === 'rangefinder');
    const rfLocked = showRf && Boolean(data.rangefinderLocked);
    if (showRf !== this.lastRangefinderVis) {
      this.lastRangefinderVis = showRf;
      this.rangefinderReticleEl.hidden = !showRf;
    }
    if (showRf) {
      if (rfLocked !== this.lastRangefinderLocked) {
        this.lastRangefinderLocked = rfLocked;
        this.rangefinderReticleEl.className = rfLocked
          ? 'hud-rangefinder-reticle hud-hideable locked'
          : 'hud-rangefinder-reticle hud-hideable';
      }
      const rfDist = data.rangefinderDistM;
      const rfLabelClean = (data.rangefinderLabel ?? '').trim().toUpperCase();
      const rfText = rfLocked
        ? rfDist !== undefined && Number.isFinite(rfDist)
          ? rfLabelClean
            ? `${Math.round(rfDist)}M \u00b7 ${rfLabelClean}`
            : `${Math.round(rfDist)}M`
          : rfLabelClean || 'LOCK'
        : '';
      if (rfText !== this.lastRangefinderText) {
        this.lastRangefinderText = rfText;
        this.rangefinderLabelEl.textContent = rfText;
      }
    }
  }

  /**
   * Update aircraft-only Space / Reentry HUD cues explicitly from `sim.getSpaceDynamicsTelemetry()`.
   * Passing `null` clears any external override so `hud.update()` falls back to automatic sim polling.
   */
  public updateSpaceDynamicsHud(data: SpaceDynamicsHudData | null): void {
    if (data === null) {
      this.spaceHudExternalOverride = false;
      this.hideSpaceCuesDom();
      return;
    }
    this.spaceHudExternalOverride = true;
    if (data.pureFlowDisabled !== undefined) {
      this.setPureFlow(data.pureFlowDisabled);
    }
    const mode: VehicleMode = data.mode ?? 'aircraft';
    const tel = data.telemetry;
    const isChorus = Boolean(data.isChorus ?? tel?.gatedByChorus);
    const dt = Number.isFinite(data.dt) ? clamp(data.dt!, 0, 0.25) : 1 / 60;

    this.applySpaceDynamicsDom(
      mode,
      dt,
      isChorus,
      data.machNumber ?? tel?.machNumber ?? 0,
      Boolean(data.machBoomActive ?? tel?.machBoomActive),
      Boolean(data.sonicBoomCrossedThisTick ?? tel?.sonicBoomCrossedThisTick),
      data.maxQLoad ?? tel?.maxQ.normalizedLoad ?? 0,
      Boolean(data.maxQOverstressed ?? tel?.maxQ.overstressed),
      data.entryCorridor ?? '',
      data.reentryHeatFactor ?? 0,
      data.velY ?? 0,
      data.karmanFraction ?? 0,
      Boolean(
        data.reentryActive ||
          (tel && (tel.reentryForces.dragSurgeAccel > 0.5 || tel.reentryForces.skipLiftAccel > 0.5))
      ),
      Boolean(data.vhfBlackoutActive ?? tel?.vhfBlackout.blackoutActive),
      data.cloudPunchEvent ?? tel?.cloudPunch.lastEvent ?? 'NONE',
      Boolean(data.cloudPunchedOutThisTick ?? tel?.cloudPunch.punchedOutThisTick),
      Boolean(data.cloudPunchedInThisTick ?? tel?.cloudPunch.punchedInThisTick),
      data.cloudWhiteoutBloom ?? tel?.cloudPunch.whiteoutBloom ?? 0,
      data.cloudBreakoutImpulse ?? tel?.cloudPunch.breakoutImpulse ?? 0,
      data.speedMs ?? 0
    );
  }

  private hideSpaceCuesDom(): void {
    this.vhfBlackoutActive = false;
    this.machBoomFlashTimer = 0;
    this.cloudPunchTimer = 0;
    if (this.lastSpaceCuesVis) {
      this.lastSpaceCuesVis = false;
      this.spaceCuesEl.hidden = true;
    }
    if (this.lastMachVis) {
      this.lastMachVis = false;
      this.machFlashEl.hidden = true;
    }
    if (this.lastMaxQVis) {
      this.lastMaxQVis = false;
      this.maxQTickEl.hidden = true;
    }
    if (this.lastCorridorVis) {
      this.lastCorridorVis = false;
      this.corridorBadgeEl.hidden = true;
    }
    if (this.lastVhfBlackoutVis) {
      this.lastVhfBlackoutVis = false;
      this.vhfBlackoutEl.hidden = true;
    }
    if (this.lastCloudPunchVis) {
      this.lastCloudPunchVis = false;
      this.cloudPunchEl.hidden = true;
    }
  }

  private applySpaceDynamicsDom(
    mode: VehicleMode,
    dt: number,
    isChorus: boolean,
    machNumber: number,
    machBoomActive: boolean,
    sonicBoomCrossedThisTick: boolean,
    maxQLoad: number,
    maxQOverstressed: boolean,
    entryCorridor: 'OPTIMAL' | 'STEEP' | 'SHALLOW' | '',
    reentryHeatFactor: number,
    velY: number,
    karmanFraction: number,
    reentryActive: boolean,
    rawVhfBlackout: boolean,
    cloudPunchEvent: 'NONE' | 'ENTER_BASE' | 'EXIT_TOP' | 'EXIT_BASE' | 'ENTER_TOP',
    cloudPunchedOutThisTick: boolean,
    cloudPunchedInThisTick: boolean,
    cloudWhiteoutBloom: number,
    cloudBreakoutImpulse: number,
    speed = 0
  ): void {
    if (mode !== 'aircraft') {
      this.hideSpaceCuesDom();
      return;
    }

    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 1 / 60;
    if (sonicBoomCrossedThisTick) {
      this.machBoomFlashTimer = 1.8;
    } else if (this.machBoomFlashTimer > 0) {
      this.machBoomFlashTimer = Math.max(0, this.machBoomFlashTimer - safeDt);
    }

    if (cloudPunchedOutThisTick || cloudPunchedInThisTick) {
      const nextLabel = resolveCloudPunchLabel(cloudPunchEvent);
      if (nextLabel) {
        this.cloudPunchActiveLabel = nextLabel;
        this.cloudPunchTimer = 1.45;
      }
    } else if (this.cloudPunchTimer > 0) {
      this.cloudPunchTimer = Math.max(0, this.cloudPunchTimer - safeDt);
    }

    // 1. MACH 1.0+ flash (suppressed in vacuum above Kármán)
    const safeMach = Number.isFinite(machNumber) ? Math.max(0, machNumber) : 0;
    const showMach =
      karmanFraction < 1.0 &&
      (machBoomActive || safeMach >= 1.0 || this.machBoomFlashTimer > 0.02);
    const machFlashOn = this.machBoomFlashTimer > 0.1;
    if (showMach !== this.lastMachVis) {
      this.lastMachVis = showMach;
      this.machFlashEl.hidden = !showMach;
    }
    if (showMach && machFlashOn !== this.lastMachFlashOn) {
      this.lastMachFlashOn = machFlashOn;
      this.machFlashEl.className = machFlashOn
        ? 'space-pill space-pill--mach boom-flash'
        : 'space-pill space-pill--mach';
    }

    // 2. MAX-Q pressure tick (0..1.5 normalized scale; structural ref tick sits at 1.0 / 1.5 = 66.7%)
    const safeMaxQ = Number.isFinite(maxQLoad) ? clamp(maxQLoad, 0, 1.5) : 0;
    const showMaxQ = safeMaxQ >= 0.45;
    if (showMaxQ !== this.lastMaxQVis) {
      this.lastMaxQVis = showMaxQ;
      this.maxQTickEl.hidden = !showMaxQ;
    }
    if (showMaxQ) {
      const pct = Math.round(clamp(safeMaxQ / 1.5, 0, 1) * 100);
      const qDisplayPct = Math.round(safeMaxQ * 100);
      const qLabel = `MAX-Q ${qDisplayPct}%`;
      if (qLabel !== this.lastMaxQLabel) {
        this.lastMaxQLabel = qLabel;
        this.maxQLabelEl.textContent = qLabel;
      }
      if (pct !== this.lastMaxQPct) {
        this.lastMaxQPct = pct;
        this.maxQFillEl.style.width = `${pct}%`;
      }
      const isCrit = maxQOverstressed || safeMaxQ > 1.0;
      const isWarn = !isCrit && safeMaxQ >= 0.78;
      const warnClass = isCrit
        ? 'space-pill space-pill--maxq warn-crimson'
        : isWarn
          ? 'space-pill space-pill--maxq warn-amber'
          : 'space-pill space-pill--maxq';
      if (warnClass !== this.lastMaxQWarnClass) {
        this.lastMaxQWarnClass = warnClass;
        this.maxQTickEl.className = warnClass;
      }
      const fillColor = isCrit ? '#ff4b72' : isWarn ? '#ffca58' : '#42ffd2';
      if (fillColor !== this.lastMaxQColor) {
        this.lastMaxQColor = fillColor;
        this.maxQFillEl.style.background = fillColor;
      }
    }

    // 3. OPTIMAL / STEEP / SHALLOW reentry corridor indicator
    const safeHeat = Number.isFinite(reentryHeatFactor) ? clamp(reentryHeatFactor, 0, 1) : 0;
    const inReentryRegime = isInReentryCorridorRegime(
      karmanFraction,
      safeHeat,
      reentryActive,
      velY,
      speed
    );
    const showCorridor =
      inReentryRegime &&
      (entryCorridor === 'OPTIMAL' || entryCorridor === 'STEEP' || entryCorridor === 'SHALLOW');
    if (showCorridor !== this.lastCorridorVis) {
      this.lastCorridorVis = showCorridor;
      this.corridorBadgeEl.hidden = !showCorridor;
    }
    if (showCorridor) {
      const text =
        entryCorridor === 'STEEP'
          ? '▼ STEEP'
          : entryCorridor === 'SHALLOW'
            ? '▲ SHALLOW'
            : 'OPTIMAL';
      const cls =
        entryCorridor === 'STEEP'
          ? safeHeat > 0.3
            ? 'space-pill space-pill--corridor corr-steep-hot'
            : 'space-pill space-pill--corridor corr-steep'
          : entryCorridor === 'SHALLOW'
            ? 'space-pill space-pill--corridor corr-shallow'
            : 'space-pill space-pill--corridor';
      if (text !== this.lastCorridorText) {
        this.lastCorridorText = text;
        this.corridorBadgeEl.textContent = text;
      }
      if (cls !== this.lastCorridorClass) {
        this.lastCorridorClass = cls;
        this.corridorBadgeEl.className = cls;
      }
    }

    // 4. VHF // PLASMA BLACKOUT amber-crimson warning pill (STRICTLY hidden when isChorus!)
    const showVhfBlackout = !isChorus && rawVhfBlackout;
    this.vhfBlackoutActive = showVhfBlackout;
    if (showVhfBlackout !== this.lastVhfBlackoutVis) {
      this.lastVhfBlackoutVis = showVhfBlackout;
      this.vhfBlackoutEl.hidden = !showVhfBlackout;
    }

    // 5. Subtle cloud punch-through cue (NO white blob overlay!)
    const punchPeak = Math.max(
      this.cloudPunchTimer > 0.02 ? clamp(this.cloudPunchTimer / 1.45, 0, 1) : 0,
      Number.isFinite(cloudWhiteoutBloom) ? clamp(cloudWhiteoutBloom, 0, 1) : 0,
      Number.isFinite(cloudBreakoutImpulse) ? clamp(cloudBreakoutImpulse, 0, 1) : 0
    );
    const fallbackLabel =
      this.cloudPunchActiveLabel || resolveCloudPunchLabel(cloudPunchEvent) || 'CLOUD BREAKOUT';
    const showCloudPunch = punchPeak > 0.1 && fallbackLabel.length > 0;
    if (showCloudPunch !== this.lastCloudPunchVis) {
      this.lastCloudPunchVis = showCloudPunch;
      this.cloudPunchEl.hidden = !showCloudPunch;
    }
    if (showCloudPunch) {
      if (fallbackLabel !== this.lastCloudPunchText) {
        this.lastCloudPunchText = fallbackLabel;
        this.cloudPunchEl.textContent = fallbackLabel;
      }
      const opStr = clamp(0.28 + punchPeak * 0.68, 0.25, 0.96).toFixed(2);
      if (opStr !== this.lastCloudPunchOpacity) {
        this.lastCloudPunchOpacity = opStr;
        this.cloudPunchEl.style.opacity = opStr;
      }
    }

    const anySpaceCue = showMach || showMaxQ || showCorridor || showVhfBlackout || showCloudPunch;
    if (anySpaceCue !== this.lastSpaceCuesVis) {
      this.lastSpaceCuesVis = anySpaceCue;
      this.spaceCuesEl.hidden = !anySpaceCue;
    }
  }

  public update(
    sim: FluidSimEngine,
    renderer: WorldRenderer,
    signals: SimSignals,
    dossier: PlayerDossier,
    jev: JevTelemetrySnapshot,
    dt: number,
    invertPitch = false
  ): void {
    const player = sim.getPlayer();
    if (!player) return;

    const panel = instruments(signals, player);
    const { flight, wet, air, stalled, blackout: glocActive, seat: gVal, near: terrainWarn } = panel;
    // Pure Flow HUD-off mode (V key or Finale exam)
    const pureFlow = Boolean(sim.encounter.hudDisabledPureFlow);
    this.setPureFlow(pureFlow);
    this.root.classList.toggle('crew-flight', !!player.flight?.chorus);

    // Subtle peripheral stall-margin / soar visor edge tint (never dims or boxes the scenery)
    const danger = air ? clamp((0.5 - player.aero.stallMargin) / 0.5, 0, 1) : 0;
    const soarGlow = clamp(player.aero.soarBoostPulse, 0, 1);
    const vignetteShadow =
      danger > 0.12
        ? `inset 0 0 ${Math.round(70 + danger * 95)}px rgba(255, 62, 130, ${(danger * 0.36).toFixed(2)})`
        : soarGlow > 0.12
          ? `inset 0 0 80px rgba(255, 209, 102, ${(soarGlow * 0.24).toFixed(2)})`
          : 'none';
    if (vignetteShadow !== this.lastVignetteShadow) {
      this.lastVignetteShadow = vignetteShadow;
      this.vignetteEl.style.boxShadow = vignetteShadow;
    }

    // Update Canopy Glass Pitch Ladder, Boresight, FPM, and Integrated Circular Harmony/Lock Arcs
    this.updateCanopyGlass(renderer, player, signals, dt, air, !!player.flight?.chorus);

    // Left Optical Rail: Pitot-Lagged IAS (or ORB true speed in exosphere/vacuum, WTR in water), Mach, Persistent Throttle Quadrant, Laminar Boost Bar, AoA, Trim, Law & Gravity
    const iasMs = player.aero.indicatedAirspeedMs ?? player.aero.airspeed;
    const through = panel.throughWater;
    const rho = player.flowSample?.density ?? 1.225;
    const isExpedition = Boolean(player.flight?.expedition);
    const isOrbitalSpeed =
      through === null && isExpedition && (player.aero.atmosphereLayer === 'EXOSPHERE' || rho < 0.02);
    const speedLabel = through !== null ? 'WTR' : isOrbitalSpeed ? 'ORB' : 'IAS';
    if (speedLabel !== this.lastSpeedLabel) {
      this.lastSpeedLabel = speedLabel;
      this.speedLabelEl.textContent = speedLabel;
    }
    const displaySpeedMs = isOrbitalSpeed
      ? Math.hypot(player.vel.x, player.vel.y, player.vel.z)
      : iasMs;
    const speed = through === null ? String(Math.round(displaySpeedMs * 1.94384)) : through.toFixed(1);
    if (speed !== this.lastSpeed) this.speedEl.textContent = this.lastSpeed = speed;
    const pitotIced = !isOrbitalSpeed && !wet && (player.aero.pitotIcingFactor ?? 0) > 0.25;
    if (pitotIced !== this.lastPitotIced) {
      this.lastPitotIced = pitotIced;
      this.speedEl.classList.toggle('warn-amber', pitotIced);
    }
    if (panel.tooFast !== this.lastSpeedTooFast) {
      this.lastSpeedTooFast = panel.tooFast;
      this.speedEl.classList.toggle('warn-crimson', panel.tooFast);
    }

    const aboveKarmanVac =
      through === null && (isOrbitalSpeed || (player.aero.karmanFraction ?? 0) >= 1.0);
    const mach = player.aero.machNumber ?? iasMs / 340.3;
    const info =
      through !== null
        ? panel.couplingLimit === null
          ? 'M/S'
          : 'TOW <' + panel.couplingLimit + ' M/S'
        : aboveKarmanVac
          ? 'M — · VAC'
          : 'M ' + clamp(Number.isFinite(mach) ? mach : 0, 0, 9.99).toFixed(2);
    if (info !== this.lastSpeedInfo) this.machEl.textContent = this.lastSpeedInfo = info;

    const thrSpool = clamp(player.controls.throttle ?? 0, 0, 1);
    const thrLever = clamp(player.controls.throttleLever ?? player.aero.throttleLever ?? thrSpool, 0, 1);
    const detentTag =
      player.aero.throttleDetent ??
      (thrLever < 0.06 ? 'IDLE' : thrLever > 0.92 ? 'MAX' : thrLever > 0.72 ? 'MIL' : 'CRUISE');
    const isGliding = thrLever < 0.04 && thrSpool < 0.06;
    const thrLeverPct = Math.round(thrLever * 100);
    const thrChipStr = isGliding ? 'IDLE GLIDE' : `${detentTag} ${thrLeverPct}%`;
    if (thrChipStr !== this.lastThrChip) {
      this.lastThrChip = thrChipStr;
      this.thrustChipEl.textContent = thrChipStr;
    }
    if (isGliding !== this.lastThrGlide) {
      this.lastThrGlide = isGliding;
      this.thrustChipEl.classList.toggle('glide', isGliding);
    }
    const thrOverdrive = !isGliding && thrLever > 0.85;
    if (thrOverdrive !== this.lastThrOverdrive) {
      this.lastThrOverdrive = thrOverdrive;
      this.thrustChipEl.classList.toggle('overdrive', thrOverdrive);
    }

    const thrSpoolQ = Math.round(thrSpool * 200); // 0.5% resolution
    if (thrSpoolQ !== this.lastThrSpoolQ) {
      this.lastThrSpoolQ = thrSpoolQ;
      this.thrSpoolEl.style.width = `${(thrSpoolQ * 0.5).toFixed(1)}%`;
    }
    const thrMaxPow = thrSpool > 0.85;
    if (thrMaxPow !== this.lastThrMaxPow) {
      this.lastThrMaxPow = thrMaxPow;
      this.thrSpoolEl.classList.toggle('max-power', thrMaxPow);
    }

    const thrLeverQ = Math.round(thrLever * 200);
    if (thrLeverQ !== this.lastThrLeverQ) {
      this.lastThrLeverQ = thrLeverQ;
      this.thrLeverEl.style.left = `${(thrLeverQ * 0.5).toFixed(1)}%`;
    }

    // Laminar Boost Capacitor Bar & Apex Whip-Carve Readiness
    const boostCharge = clamp(signals.playerBoostCharge ?? player.aero.boostCharge ?? 1, 0, 1);
    const boostActive = Boolean(player.aero.boostActive);
    const boostOverheated = Boolean(player.aero.boostOverheated);
    const whipPrimed = panel.releaseReady;
    const whipPulse = clamp(player.aero.whipCarvePulse ?? 0, 0, 1);
    const harvestRate = clamp(player.aero.boostHarvestRate ?? 0, 0, 1);
    const boostPct = Math.round(boostCharge * 100);
    if (boostPct !== this.lastBoostPct) {
      this.lastBoostPct = boostPct;
      this.boostFillEl.style.width = `${boostPct}%`;
    }
    if (boostOverheated !== this.lastBoostOverheat) {
      this.lastBoostOverheat = boostOverheated;
      this.boostFillEl.classList.toggle('overheat', boostOverheated);
    }
    const boostBurning = boostActive && !boostOverheated;
    if (boostBurning !== this.lastBoostBurning) {
      this.lastBoostBurning = boostBurning;
      this.boostFillEl.classList.toggle('burning', boostBurning);
    }
    const boostWhipReady = (whipPrimed || whipPulse > 0.2) && !boostOverheated;
    if (boostWhipReady !== this.lastBoostWhipReady) {
      this.lastBoostWhipReady = boostWhipReady;
      this.boostFillEl.classList.toggle('whip-ready', boostWhipReady);
    }
    const boostHarvest = harvestRate > 0.25 && !boostActive && !boostOverheated;
    if (boostHarvest !== this.lastBoostHarvest) {
      this.lastBoostHarvest = boostHarvest;
      this.boostFillEl.classList.toggle('harvesting', boostHarvest);
    }
    const boostChipStr = boostOverheated
      ? 'COOLING'
      : whipPulse > 0.25
        ? 'APEX WHIP!'
        : whipPrimed
          ? 'WHIP RDY'
          : boostActive
            ? `BURN ${boostPct}%`
            : `${boostPct}%`;
    if (boostChipStr !== this.lastBoostChip) {
      this.lastBoostChip = boostChipStr;
      this.boostChipEl.textContent = boostChipStr;
    }
    if (boostOverheated !== this.lastBoostWarnCrimson) {
      this.lastBoostWarnCrimson = boostOverheated;
      this.boostChipEl.classList.toggle('warn-crimson', boostOverheated);
    }
    const boostWarnAmber = !boostOverheated && (boostActive || whipPrimed || whipPulse > 0.2);
    if (boostWarnAmber !== this.lastBoostWarnAmber) {
      this.lastBoostWarnAmber = boostWarnAmber;
      this.boostChipEl.classList.toggle('warn-amber', boostWarnAmber);
    }

    const aoa10 = Math.round(((player.aero.alpha * 180) / Math.PI) * 10);
    if (aoa10 !== this.lastAoa10) {
      this.lastAoa10 = aoa10;
      const aoaVal = aoa10 / 10;
      this.aoaEl.textContent = `${aoaVal >= 0 ? '+' : ''}${aoaVal.toFixed(1)}°`;
    }
    if (stalled !== this.lastAoaStalled) {
      this.lastAoaStalled = stalled;
      this.aoaEl.classList.toggle('warn-crimson', stalled);
    }

    const trimPct = Math.round((player.controls.trimPitch ?? 0) * 100);
    if (trimPct !== this.lastTrimPct) {
      this.lastTrimPct = trimPct;
      this.trimValEl.textContent = `${trimPct > 0 ? '+' : ''}${trimPct}%`;
      const trimLeft = clamp(50 + (player.controls.trimPitch ?? 0) * 46, 4, 96);
      this.trimPipEl.style.left = `${trimLeft.toFixed(1)}%`;
    }
    const trimActive = player.controls.trimRateDir !== 0;
    if (trimActive !== this.lastTrimActive) {
      this.lastTrimActive = trimActive;
      this.trimPipEl.classList.toggle('active-trim', trimActive);
    }
    const trimFocus = signals.tutorialFocus === 'trim';
    if (trimFocus !== this.lastTrimFocus) {
      this.lastTrimFocus = trimFocus;
      this.trimTrackEl.classList.toggle('focus-pulse', trimFocus);
    }

    const lawMode =
      player.controls.flightLaw ?? (player.controls.governorActive ? 'SAS' : 'DIRECT');
    const lawShort = lawMode === 'TRIM_HOLD' ? 'HLD' : lawMode === 'SAS' ? 'SAS' : 'DIR';
    const antiIceTag = player.controls.antiIceEnabled ? '·ICE' : '';
    const tierTag = CRAFT_SPECS[player.tier].hudTag;
    const sasStr =
      player.tier === 'sol_drifter'
        ? `${lawShort}${antiIceTag}`
        : lawMode === 'DIRECT'
          ? `${player.tier === 'velvet_saucer' ? 'COANDĂ' : tierTag}${antiIceTag}`
          : `${tierTag}·${lawShort}${antiIceTag}`;
    if (sasStr !== this.lastSasChip) {
      this.lastSasChip = sasStr;
      this.sasChipEl.textContent = sasStr;
    }
    const sasRaw = lawMode === 'DIRECT';
    if (sasRaw !== this.lastSasRaw) {
      this.lastSasRaw = sasRaw;
      this.sasChipEl.classList.toggle('raw', sasRaw);
    }

    const localG =
      signals.playerLocalG ??
      player.aero.localG ??
      (sim.encounter.surfaceGravity ?? 9.80665) / 9.80665;
    const gravPull = signals.playerGravityPull ?? player.aero.gravityWellPull ?? 0;
    const slingshotPulse = signals.playerSlingshotPulse ?? player.aero.slingshotPulse ?? 0;
    const oberthWindowAmt = signals.playerOberthWindow ?? player.aero.oberthWindowFactor ?? 0;
    const oberthMultVal = signals.playerOberthMultiplier ?? player.aero.oberthMultiplier ?? 1;
    const tidalSaddleAmt = signals.playerTidalSaddle ?? player.aero.tidalSaddleFactor ?? 0;
    const slingshotChainVal = signals.playerSlingshotChain ?? player.aero.slingshotChain ?? 0;

    const gravChipStr =
      oberthMultVal > 1.12
        ? `OB ×${oberthMultVal.toFixed(1)}`
        : tidalSaddleAmt > 0.28
          ? '0G SDL'
          : `${localG.toFixed(2)}G`;
    if (gravChipStr !== this.lastGravChip) {
      this.lastGravChip = gravChipStr;
      this.gravChipEl.textContent = gravChipStr;
    }
    const isWellPull = gravPull > 0.15 || slingshotPulse > 0.2 || oberthMultVal > 1.12;
    if (isWellPull !== this.lastGravPull) {
      this.lastGravPull = isWellPull;
      this.gravChipEl.classList.toggle('well-pull', isWellPull);
    }
    const isSaddleGlow = tidalSaddleAmt > 0.28;
    if (isSaddleGlow !== this.lastGravSaddle) {
      this.lastGravSaddle = isSaddleGlow;
      this.gravChipEl.classList.toggle('saddle-glow', isSaddleGlow);
    }

    // Right Optical Rail: ALT, AGL, Two-Stage High-G & Perfusion Bar, AGSM Stamina, FLOW & Apex Chain
    const altM = Math.round(wet ? panel.depth : player.pos.y);
    if (altM !== this.lastAltM || wet !== this.lastWet) {
      this.lastAltM = altM;
      this.altitudeLabelEl.textContent = wet ? 'DEPTH M' : 'ALT';
      this.altEl.textContent = String(altM);
    }
    const aglVal = panel.clearance === null ? -1 : Math.round(panel.clearance);
    const groundEffectAmt = air ? signals.playerGroundEffect ?? player.aero.groundEffectFactor ?? 0 : 0;
    const inGroundEffect = air && ((aglVal >= 12 && aglVal <= 42) || groundEffectAmt > 0.18);
    if (aglVal !== this.lastAglM || wet !== this.lastWet) {
      this.lastAglM = aglVal;
      this.aglEl.textContent = (wet ? 'BED ' : 'AGL ') + (aglVal < 0 ? '—' : aglVal + 'M');
    }
    this.lastWet = wet;
    const aglGroundEff = (inGroundEffect || panel.lowBed) && !terrainWarn;
    if (aglGroundEff !== this.lastAglGroundEff) {
      this.lastAglGroundEff = aglGroundEff;
      this.aglEl.classList.toggle('ground-effect', aglGroundEff);
    }
    if (terrainWarn !== this.lastAglTerrainWarn) {
      this.lastAglTerrainWarn = terrainWarn;
      this.aglEl.classList.toggle('terrain-warn', terrainWarn);
    }
    const showSupport = Boolean(flight);
    if (this.supportEl.hidden === showSupport) {
      this.supportEl.hidden = !showSupport;
    }
    if (flight) {
      const reserve = panel.reserve === null ? '—' : Math.round(panel.reserve * 100) + '%';
      const text = panel.rating + 'G • RSV ' + reserve;
      if (this.supportEl.textContent !== text) this.supportEl.textContent = text;
    }

    const glocRecovering = Boolean(player.aero.glocRecovering);
    const perfusion = clamp(player.aero.cerebralPerfusion ?? 1, 0, 1);
    const greyoutAmt = clamp(signals.playerGreyout ?? player.aero.greyoutFactor ?? 0, 0, 1);
    const agsmActive = Boolean(player.aero.agsmActive);
    const rawStamina = player.aero.pilotStamina;
    const stamina =
      typeof rawStamina === 'number' && Number.isFinite(rawStamina) ? clamp(rawStamina, 0, 1) : 1;
    const rawHrBpm = player.aero.pilotHeartRateBpm;
    const hrBpm =
      typeof rawHrBpm === 'number' && Number.isFinite(rawHrBpm)
        ? Math.round(clamp(rawHrBpm, 58, 195))
        : 72;
    const overG = gVal > 7.5 || gVal < -2.6 || glocActive;
    // Sanitize near-zero so a crisp "0.0" never carries a stray minus sign
    const dispG = Math.abs(gVal) < 0.05 ? 0 : gVal;
    const g10 = Math.round(dispG * 10);
    if (g10 !== this.lastG10) {
      this.lastG10 = g10;
      const gOut = g10 === 0 ? 0 : g10 / 10;
      this.gLoadEl.textContent = gOut.toFixed(1);
    }
    const genuineNegG = gVal < -2.6;
    const ultraHighG = gVal > 7.5 || glocActive;
    const adrenalineG = !ultraHighG && !genuineNegG && gVal >= 3.2;
    const crimsonG = genuineNegG || ultraHighG;
    if (adrenalineG !== this.lastGAmber) {
      this.lastGAmber = adrenalineG;
      this.gLoadEl.classList.toggle('warn-amber', adrenalineG);
    }
    if (crimsonG !== this.lastGCrimson) {
      this.lastGCrimson = crimsonG;
      this.gLoadEl.classList.toggle('warn-crimson', crimsonG);
    }

    const gZoneStr = glocActive
      ? 'G-LOC'
      : glocRecovering
        ? 'ALOC'
        : ultraHighG
          ? 'ULTRA'
          : genuineNegG
            ? 'NEG-G'
            : adrenalineG
              ? 'RUSH'
              : '';
    if (gZoneStr !== this.lastGZone) {
      this.lastGZone = gZoneStr;
      this.gZoneEl.textContent = gZoneStr;
    }
    const gZoneGold = (adrenalineG || glocRecovering) && !crimsonG;
    if (gZoneGold !== this.lastGZoneGold) {
      this.lastGZoneGold = gZoneGold;
      this.gZoneEl.classList.toggle('zone-gold', gZoneGold);
    }
    if (crimsonG !== this.lastGZoneCrimson) {
      this.lastGZoneCrimson = crimsonG;
      this.gZoneEl.classList.toggle('zone-crimson', crimsonG);
    }

    const perfPct = Math.round(perfusion * 100);
    if (perfPct !== this.lastPerfPct) {
      this.lastPerfPct = perfPct;
      this.perfFillEl.style.width = `${perfPct}%`;
    }
    const perfRush = adrenalineG && perfusion > 0.78;
    if (perfRush !== this.lastPerfRush) {
      this.lastPerfRush = perfRush;
      this.perfFillEl.classList.toggle('perf-rush', perfRush);
    }
    const perfAmber = perfusion <= 0.78 && perfusion > 0.38;
    if (perfAmber !== this.lastPerfAmber) {
      this.lastPerfAmber = perfAmber;
      this.perfFillEl.classList.toggle('perf-amber', perfAmber);
    }
    const perfCrimson = perfusion <= 0.38 || glocActive;
    if (perfCrimson !== this.lastPerfCrimson) {
      this.lastPerfCrimson = perfCrimson;
      this.perfFillEl.classList.toggle('perf-crimson', perfCrimson);
    }

    // Subtle AGSM / Stamina + HR readout & motorSteadiness tremble cue when bracing, fatigued, or recovering from G-LOC
    const rawMotorSteadiness = player.aero.motorSteadiness;
    const motorSteadiness =
      typeof rawMotorSteadiness === 'number' && Number.isFinite(rawMotorSteadiness)
        ? clamp(rawMotorSteadiness, 0, 1)
        : 1;
    const showAgsm = agsmActive || stamina < 0.92 || glocRecovering || motorSteadiness < 0.92;
    if (showAgsm !== this.lastAgsmVis) {
      this.lastAgsmVis = showAgsm;
      this.agsmRowEl.hidden = !showAgsm;
      this.agsmTrackEl.hidden = !showAgsm;
      if (!showAgsm && this.lastAgsmTremor !== '') {
        this.lastAgsmTremor = '';
        this.agsmRowEl.style.transform = '';
      }
    }
    if (showAgsm) {
      const agsmPct = Math.round(stamina * 100);
      const steadinessPct = Math.round(motorSteadiness * 100);
      const trembling = glocRecovering || motorSteadiness < 0.85;
      const agsmLabel = glocRecovering ? 'ALOC' : trembling ? 'TRMR' : agsmActive ? 'AGSM' : 'STM';
      const displayPct = trembling ? steadinessPct : agsmPct;
      const agsmVal =
        agsmActive || glocRecovering || trembling
          ? `${displayPct}% · ${hrBpm}BPM`
          : `${agsmPct}%`;
      const agsmColor =
        stamina <= 0.25 || motorSteadiness < 0.45
          ? '#ff5ca8'
          : trembling || agsmActive
            ? '#ffd166'
            : '#38f8b0';
      if (agsmLabel !== this.lastAgsmLabel) {
        this.lastAgsmLabel = agsmLabel;
        this.agsmLabelEl.textContent = agsmLabel;
      }
      if (agsmVal !== this.lastAgsmVal) {
        this.lastAgsmVal = agsmVal;
        this.agsmValEl.textContent = agsmVal;
      }
      if (displayPct !== this.lastAgsmPct) {
        this.lastAgsmPct = displayPct;
        this.agsmFillEl.style.width = `${displayPct}%`;
      }
      if (agsmColor !== this.lastAgsmColor) {
        this.lastAgsmColor = agsmColor;
        this.agsmFillEl.style.background = agsmColor;
        this.agsmValEl.style.color = agsmColor;
      }
      let tremorStr = '';
      if (trembling && motorSteadiness < 0.94 && !pureFlow) {
        const amp = (1 - motorSteadiness) * 1.4;
        const tx = Math.round(Math.sin(signals.simTime * 47.0) * amp * 5) / 5;
        const ty = Math.round(Math.cos(signals.simTime * 59.0) * amp * 3.5) / 5;
        tremorStr = `translate3d(${tx}px,${ty}px,0)`;
      }
      if (tremorStr !== this.lastAgsmTremor) {
        this.lastAgsmTremor = tremorStr;
        this.agsmRowEl.style.transform = tremorStr;
      }
    }

    const flowPct = Math.round(player.aero.laminarFlowScore * 100);
    if (flowPct !== this.lastFlowPct) {
      this.lastFlowPct = flowPct;
      this.flowEl.textContent = `${flowPct}%`;
    }
    const isFullFlow = Boolean(signals.playerFullFlow);
    if (isFullFlow !== this.lastFullFlow) {
      this.lastFullFlow = isFullFlow;
      this.flowEl.classList.toggle('full-flow', isFullFlow);
    }

    const momentumChain = player.aero.momentumChain ?? 0;
    const chainText =
      slingshotChainVal > 1
        ? `BINARY ×${slingshotChainVal}`
        : momentumChain > 0
          ? `FLOW ×${momentumChain}`
          : '';
    if (chainText !== this.lastChainText) {
      this.lastChainText = chainText;
      if (chainText) {
        this.chainChipEl.hidden = false;
        this.chainChipEl.textContent = chainText;
        this.chainChipEl.className =
          slingshotChainVal > 1 ? 'tape-chain-chip chain-gold' : 'tape-chain-chip chain-cyan';
      } else {
        this.chainChipEl.hidden = true;
      }
    }

    // Compact Apex Kinetic Chain badge (x1..x5 + golden PERFECT timing-grade glint + decaying bar + label)
    const rawTimingGrade = player.aero.timingGrade ?? '';
    const timingGrade: '' | 'CLEAN' | 'PERFECT' =
      rawTimingGrade === 'PERFECT' || rawTimingGrade === 'CLEAN' ? rawTimingGrade : '';
    const safeHudDt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 1 / 60;
    if (timingGrade === 'PERFECT' && this.prevTimingGrade !== 'PERFECT') {
      this.apexPerfectFlash = 1.0;
    } else {
      this.apexPerfectFlash = Math.max(0, this.apexPerfectFlash - safeHudDt * 1.15);
    }
    this.prevTimingGrade = timingGrade;

    const rawChainRank = player.aero.flowChainRank ?? flight?.flowChain ?? 0;
    const chainRank =
      typeof rawChainRank === 'number' && Number.isFinite(rawChainRank)
        ? clamp(Math.floor(rawChainRank), 0, 5)
        : 0;
    const showApexChain = !pureFlow && chainRank > 0;
    if (showApexChain !== this.lastApexVis) {
      this.lastApexVis = showApexChain;
      this.apexChainEl.style.display = showApexChain ? 'flex' : 'none';
    }
    if (showApexChain) {
      const rankText = `×${chainRank}`;
      if (rankText !== this.lastApexRankText) {
        this.lastApexRankText = rankText;
        this.apexRankEl.textContent = rankText;
      }
      const isPerfect = timingGrade === 'PERFECT' || this.apexPerfectFlash > 0.1;
      const gradeText = isPerfect ? 'PERFECT' : timingGrade === 'CLEAN' ? 'CLEAN' : '';
      const showGrade = gradeText !== '';
      if (showGrade !== this.lastApexGradeVis) {
        this.lastApexGradeVis = showGrade;
        this.apexGradeEl.style.display = showGrade ? 'inline-block' : 'none';
      }
      if (showGrade && gradeText !== this.lastApexGradeText) {
        this.lastApexGradeText = gradeText;
        this.apexGradeEl.textContent = gradeText;
      }
      if (showGrade) {
        const gradeColor = isPerfect ? '#fff6cc' : '#38f8b0';
        if (gradeColor !== this.lastApexGradeColor) {
          this.lastApexGradeColor = gradeColor;
          this.apexGradeEl.style.color = gradeColor;
          this.apexGradeEl.style.borderColor = isPerfect
            ? 'rgba(255,209,102,0.85)'
            : 'rgba(56,248,176,0.55)';
          this.apexGradeEl.style.background = isPerfect
            ? 'rgba(255,209,102,0.24)'
            : 'rgba(56,248,176,0.12)';
        }
      }
      const flashOn = this.apexPerfectFlash > 0.3;
      if (flashOn !== this.lastApexFlashOn) {
        this.lastApexFlashOn = flashOn;
        this.apexGradeEl.style.boxShadow = flashOn
          ? '0 0 12px rgba(255,209,102,0.92), inset 0 0 6px rgba(255,244,194,0.55)'
          : 'none';
        this.apexBarEl.style.boxShadow = flashOn
          ? '0 0 11px rgba(255,220,120,0.98)'
          : '0 0 6px rgba(255,209,102,0.85)';
      }

      const sequence = player.aero.lastSkillSequence ?? flight?.flowSequenceLabel ?? '';
      const seqLabel = sequence === 'KINETIC TRANSFER' && signals.simTime < this.ridgeCueUntil
        ? this.ridgeCue : sequence;
      if (seqLabel !== this.lastApexLabelText) {
        this.lastApexLabelText = seqLabel;
        this.apexLabelEl.textContent = seqLabel;
      }
      const rawTimer = player.aero.flowChainTimer;
      const barFrac =
        typeof rawTimer === 'number' && Number.isFinite(rawTimer)
          ? clamp(rawTimer / 7.5, 0, 1)
          : 1;
      const barPct = Math.round(barFrac * 100);
      if (barPct !== this.lastApexBarPct) {
        this.lastApexBarPct = barPct;
        this.apexBarEl.style.width = `${barPct}%`;
      }
      const apexColor =
        isPerfect ||
        seqLabel.includes('ORBITAL') ||
        seqLabel.includes('GRAVITY') ||
        chainRank >= 5
          ? '#ffd166'
          : seqLabel.includes('HYDRO') || seqLabel.includes('SKIM')
            ? '#38f8b0'
            : seqLabel.includes('WHIP')
              ? '#ffaa44'
              : '#00f5ff';
      if (apexColor !== this.lastApexColor) {
        this.lastApexColor = apexColor;
        this.apexRankEl.style.color = apexColor;
        this.apexLabelEl.style.color = apexColor;
        this.apexBarEl.style.background = apexColor;
      }
    }

    // Top-Left Visor Optical Heading & World Climate Micro-Line (strictly clear of Mirror & Whiskey Compass!)
    // Tracks the pilot's live look-azimuth computed in updateCanopyGlass() from renderer.camera.matrixWorld
    const hdgStr = this.liveLookHdgStr;

    const simWithWorld = sim as FluidSimEngine & {
      gravity?: { system?: { planetName?: string } };
      terrain?: { config?: { biome?: string } };
      climate?: { config?: { id?: string; seaLevelTempC?: number } };
    };
    const rawPlanetName =
      sim.encounter.planetName ?? simWithWorld.gravity?.system?.planetName ?? 'AURELIA-79';
    if (rawPlanetName !== this.lastRawPlanetName) {
      this.lastRawPlanetName = rawPlanetName;
      this.cachedCleanPlanetName = rawPlanetName.split('//')[0].trim().toUpperCase();
    }
    const cleanPlanetName = this.cachedCleanPlanetName;
    const biomeId =
      sim.encounter.terrainBiome ?? simWithWorld.terrain?.config?.biome ?? 'aurelia_mesa';
    const climateId =
      signals.climateId ?? player.aero.climateId ?? simWithWorld.climate?.config?.id ?? '';
    const climateLabel =
      CLIMATE_HUD_TAG[climateId] ??
      BIOME_HUD_SHORT[biomeId] ??
      biomeId.replace('_', ' ').toUpperCase();
    const rawReentry = player.aero.reentryHeatFactor ?? flight?.reentryHeat;
    const reentryHeat =
      typeof rawReentry === 'number' && Number.isFinite(rawReentry) ? clamp(rawReentry, 0, 1) : 0;
    const rawTempC =
      signals.tempC ?? player.aero.tempC ?? simWithWorld.climate?.config?.seaLevelTempC ?? 8;
    const tempVal = Math.round(Number.isFinite(rawTempC) ? rawTempC : 8);
    const oatStr = isOrbitalSpeed
      ? 'VAC'
      : reentryHeat > 0.15
        ? `SKIN ${Math.round(tempVal + reentryHeat * 1420)}°C`
        : `${tempVal >= 0 ? '+' : ''}${tempVal}°C`;

    // Zero-GC single-pass calibration & rival counts (shared by Top-Left Meta and DirectiveDirector!)
    const calRings = sim.encounter.calibrationRings;
    let nextGateIdx = -1;
    let doneCount = 0;
    let nextGateKind = '';
    let nextGateLabel = '';
    for (let i = 0; i < calRings.length; i++) {
      if (calRings[i].passed) {
        doneCount++;
      } else if (nextGateIdx === -1) {
        nextGateIdx = i;
        nextGateKind = calRings[i].kind ?? '';
        nextGateLabel = calRings[i].label;
      }
    }
    const enemiesList = sim.getEnemies();
    let aliveRivalCount = 0;
    for (let i = 0; i < enemiesList.length; i++) {
      if (!enemiesList[i].decohered) aliveRivalCount++;
    }

    const planetChipStr = `HDG ${hdgStr}° • ${cleanPlanetName} • ${oatStr} • ${localG.toFixed(2)}G`;
    if (planetChipStr !== this.lastPlanetChip) {
      this.lastPlanetChip = planetChipStr;
      this.planetChipEl.textContent = planetChipStr;
    }

    const route = routeLabel(flight);
    let objStr: string;
    let metaStr = '';
    if (flight?.chorus) {
      const crew = crewTitle(flight.chorus, flight.world, route);
      if (!this.submersionStripEl.hidden) this.submersionStripEl.hidden = true;
      objStr = crew.title;
      metaStr = crew.detail;
    } else if (sim.encounter.encounterId === 'calibration') {
      const stepNum = Math.min(calRings.length, doneCount + (nextGateIdx >= 0 ? 1 : 0));
      const actTag = `ACT 00 ${stepNum}/${calRings.length}`;
      const objLabel =
        nextGateIdx >= 0
          ? nextGateLabel
              .replace(/^GATE\s*\d+\s*\/\/\s*/i, '')
              .trim()
              .replace(/\s+&\s+/g, '\u00a0&\u00a0')
              .replace(/-/g, '\u2011')
          : 'CALIBRATION COMPLETE';
      objStr = (objLabel ? `${actTag} • ${objLabel}` : actTag).replace(/-/g, '\u2011');

      if (this.submersionStripEl.hidden) this.submersionStripEl.hidden = false;
      const pipKey = `${doneCount}:${nextGateIdx}:${calRings.length}`;
      if (this.submersionPipsEl.dataset.key !== pipKey) {
        this.submersionPipsEl.dataset.key = pipKey;
        let pipHtml = '';
        for (let i = 0; i < calRings.length; i++) {
          const cls = calRings[i].passed ? 'done' : i === nextGateIdx ? 'active' : '';
          pipHtml += `<span class="sub-pip ${cls}"></span>`;
        }
        this.submersionPipsEl.innerHTML = pipHtml;
      }
      if (!this.submersionCueEl.hidden) this.submersionCueEl.hidden = true;
    } else {
      if (!this.submersionStripEl.hidden) this.submersionStripEl.hidden = true;
      const safeTitle = sim.encounter.title.replace(/-/g, '\u2011');
      objStr =
        aliveRivalCount > 0
          ? `${safeTitle} •\u00a0${aliveRivalCount}\u00a0RIVAL${aliveRivalCount > 1 ? 'S' : ''}`
          : `${safeTitle} •\u00a0CLEAR`;
    }
    if (objStr !== this.lastObjectiveText) {
      this.lastObjectiveText = objStr;
      this.objectiveEl.textContent = objStr;
    }

    if (!flight?.chorus) {
      const routeShownInBanner = Boolean(flight && flight.transit > 0);
      if (flight) {
        const chartStr = `${flight.chart.qualifications.length}/3 QUALIFIED • ${flight.chart.discoveries.length}/${FLIGHT_WORLDS.length} CHARTED`;
        metaStr = route && !routeShownInBanner ? `${chartStr} • ${route}` : chartStr;
      } else {
        metaStr = `${climateLabel} • HON ${Math.round(sim.encounter.honorScore)} • RD ${dossier.readabilityPct}%`;
      }
    }
    if (metaStr !== this.lastMissionMetaText) {
      this.lastMissionMetaText = metaStr;
      this.missionMetaEl.textContent = metaStr;
    }

    // Compact Karman Breakout / Atmosphere Layer / Entry Corridor / ΔV / Target World telemetry pill
    const rawKarman = player.aero.karmanFraction;
    const karmanFrac =
      typeof rawKarman === 'number' && Number.isFinite(rawKarman) ? Math.max(0, rawKarman) : 0;
    const rawMaxQ = player.aero.maxQFactor ?? flight?.maxQFactor;
    const maxQVal =
      typeof rawMaxQ === 'number' && Number.isFinite(rawMaxQ) ? clamp(rawMaxQ, 0, 1) : 0;
    const atmoLayer = player.aero.atmosphereLayer;
    const atmoShort =
      atmoLayer === 'EXOSPHERE'
        ? isExpedition ? 'EXOSPHERE' : ''
        : atmoLayer === 'MESOSPHERE'
          ? 'MESO'
          : atmoLayer === 'STRATOSPHERE'
            ? 'STRATO'
            : atmoLayer === 'TROPOSPHERE'
              ? 'TROPO'
              : '';
    const entryCorridor = player.aero.entryCorridor;
    const rawDeltaV = player.aero.breakoutDeltaVMs;
    const breakoutDv =
      typeof rawDeltaV === 'number' && Number.isFinite(rawDeltaV) && rawDeltaV > 0
        ? Math.round(rawDeltaV)
        : 0;
    const targetWorld = flight?.expedition ? (flight.targetWorld ?? flight.destination) : null;
    const targetWorldLabel = targetWorld ? WORLD_SHORT_TAG[targetWorld] : '';
    const routeShownInMeta = Boolean(flight && route);
    const showTargetInOrbitalPill = Boolean(targetWorldLabel) && !routeShownInMeta;
    // Aircraft-only Space / Reentry HUD cues run FIRST so #hud-orbital-pill deduplicates MAX-Q / corridor on the same frame.
    const spaceTel =
      typeof sim.getSpaceDynamicsTelemetry === 'function'
        ? sim.getSpaceDynamicsTelemetry()
        : null;
    const reentryActive = Boolean(
      spaceTel &&
        (spaceTel.reentryForces.dragSurgeAccel > 0.5 ||
          spaceTel.reentryForces.skipLiftAccel > 0.5)
    );
    const playerSpeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    // Keep upper visor alerts/radio/hero banners clear of the rear-view mirror bezel under boost/supercruise FOV surge
    const boostLevelVal = clamp(
      signals.playerBoostLevel ?? player.aero.boostLevel ?? (boostActive ? 1 : 0),
      0,
      1
    );
    const karmanSurge = smoothstep(0.65, 1.08, karmanFrac);
    const apexKineticBoost = clamp(
      (chainRank / 5) * 2.6 + whipPulse * 2.2 + karmanSurge * 1.8,
      0,
      7.0
    );
    const soarFovSurge = Math.min(
      14.5,
      clamp(player.aero.soarBoostPulse ?? 0, 0, 1) * 3.6 +
        clamp(slingshotPulse, 0, 1) * 4.4 +
        boostLevelVal * 7.2 +
        whipPulse * 3.2 +
        apexKineticBoost
    );
    const expectedCockpitFov = clamp(
      84 + clamp(((player.aero.airspeed ?? 0) - 50) / 110, 0, 1) * 10.0 + soarFovSurge,
      84,
      106
    );
    const liveCamFovRaw = (renderer.camera as { fov?: number } | undefined)?.fov;
    const liveCamFov =
      typeof liveCamFovRaw === 'number' && Number.isFinite(liveCamFovRaw) ? liveCamFovRaw : 0;
    const nonAtmoBonus =
      atmoLayer === 'STRATOSPHERE' ||
      atmoLayer === 'MESOSPHERE' ||
      atmoLayer === 'EXOSPHERE' ||
      karmanFrac >= 0.35
        ? 4.0
        : 0;
    const effectiveMach = karmanFrac >= 1.0 ? 0 : (spaceTel?.machNumber ?? mach);
    const machBonus = effectiveMach >= 0.78 ? clamp((effectiveMach - 0.78) / 0.28, 0, 1) * 5.0 : 0;
    const lowGLiftBonus = gVal < 0.8 ? clamp((0.8 - gVal) / 1.2, 0, 1) * 2.2 : 0;
    const effectiveMirrorFov =
      Math.max(expectedCockpitFov, liveCamFov) + nonAtmoBonus + machBonus + lowGLiftBonus;
    const mirrorFovT = clamp((effectiveMirrorFov - 89) / (102 - 89), 0, 1);
    const mirrorClearPct = 31.0 + mirrorFovT * (38.2 - 31.0);
    this.setAlertTopPct(mirrorClearPct);
    if (!this.spaceHudExternalOverride) {
      const isChorusFlight = Boolean(flight?.chorus) || Boolean(spaceTel?.gatedByChorus);
      const currentMode: VehicleMode =
        typeof sim.getVehicleMode === 'function' ? sim.getVehicleMode() : 'aircraft';
      this.applySpaceDynamicsDom(
        currentMode,
        safeHudDt,
        isChorusFlight,
        karmanFrac >= 1.0 ? 0 : (spaceTel?.machNumber ?? mach),
        Boolean(spaceTel?.machBoomActive),
        Boolean(spaceTel?.sonicBoomCrossedThisTick),
        spaceTel?.maxQ.normalizedLoad ?? maxQVal,
        Boolean(spaceTel?.maxQ.overstressed),
        entryCorridor === 'OPTIMAL' || entryCorridor === 'STEEP' || entryCorridor === 'SHALLOW'
          ? entryCorridor
          : '',
        reentryHeat,
        player.vel.y,
        karmanFrac,
        reentryActive,
        Boolean(spaceTel?.vhfBlackout.blackoutActive),
        spaceTel?.cloudPunch.lastEvent ?? 'NONE',
        Boolean(spaceTel?.cloudPunch.punchedOutThisTick),
        Boolean(spaceTel?.cloudPunch.punchedInThisTick),
        spaceTel?.cloudPunch.whiteoutBloom ?? 0,
        spaceTel?.cloudPunch.breakoutImpulse ?? 0,
        playerSpeed
      );
    }

    let baseStr = '';
    if (isExpedition && karmanFrac >= 1.0) {
      baseStr = 'ORBITAL BREAKOUT';
    } else if (isExpedition && karmanFrac > 0.35) {
      baseStr = `KÁRMÁN ${Math.round(clamp(karmanFrac, 0, 1) * 100)}%`;
    }
    if (atmoShort) {
      baseStr = baseStr ? `${baseStr} • ${atmoShort}` : atmoShort;
    }
    if (reentryHeat > 0.08) {
      const heatPct = Math.round(reentryHeat * 100);
      baseStr = baseStr ? `${baseStr} • HEAT ${heatPct}%` : `RE-ENTRY ${heatPct}%`;
    } else if (maxQVal > 0.55 && !this.lastMaxQVis) {
      const maxQPct = Math.round(maxQVal * 100);
      baseStr = baseStr ? `${baseStr} • MAX-Q ${maxQPct}%` : `MAX-Q ${maxQPct}%`;
    }

    const showCorridor =
      Boolean(entryCorridor) &&
      !this.lastCorridorVis &&
      isInReentryCorridorRegime(
        karmanFrac,
        reentryHeat,
        reentryActive,
        player.vel.y,
        playerSpeed
      );
    const corrStr =
      showCorridor && entryCorridor
        ? baseStr
          ? ` • ${entryCorridor}`
          : entryCorridor
        : '';

    let tailText = '';
    if (isExpedition && breakoutDv > 0 && (karmanFrac > 0.25 || Boolean(targetWorldLabel))) {
      tailText = `ΔV ${breakoutDv}M/S`;
    }
    if (showTargetInOrbitalPill) {
      tailText = tailText ? `${tailText} • → ${targetWorldLabel}` : `→ ${targetWorldLabel}`;
    }
    const tailStr = tailText ? (baseStr || corrStr ? ` • ${tailText}` : tailText) : '';

    const wantsOrbitalPill =
      (isExpedition && karmanFrac > 0.35) ||
      reentryHeat > 0.08 ||
      Boolean(targetWorldLabel) ||
      (isExpedition && breakoutDv > 0 && karmanFrac > 0.25) ||
      (atmoShort !== '' && atmoShort !== 'TROPO') ||
      (reentryHeat > 0.05 && Boolean(entryCorridor));
    const showOrbitalPill = wantsOrbitalPill && Boolean(baseStr || corrStr || tailStr);
    if (showOrbitalPill !== this.lastOrbitalVis) {
      this.lastOrbitalVis = showOrbitalPill;
      this.orbitalPillEl.hidden = !showOrbitalPill;
    }
    if (showOrbitalPill) {
      const corrColor =
        entryCorridor === 'STEEP'
          ? reentryHeat > 0.3
            ? '#ffb0c2'
            : '#ffaa44'
          : entryCorridor === 'SHALLOW'
            ? '#ffbe4d'
            : '#38f8b0';

      if (baseStr !== this.lastOrbitalBase) {
        this.lastOrbitalBase = baseStr;
        this.orbitalBaseEl.textContent = baseStr;
      }
      if (corrStr !== this.lastOrbitalCorridor) {
        this.lastOrbitalCorridor = corrStr;
        this.orbitalCorridorEl.textContent = corrStr;
      }
      if (showCorridor && corrColor !== this.lastOrbitalCorridorColor) {
        this.lastOrbitalCorridorColor = corrColor;
        this.orbitalCorridorEl.style.color = corrColor;
      }
      if (tailStr !== this.lastOrbitalTail) {
        this.lastOrbitalTail = tailStr;
        this.orbitalTailEl.textContent = tailStr;
      }
      const steepHot = entryCorridor === 'STEEP' && reentryHeat > 0.32;
      const orbitalColor = steepHot
        ? '#ffb0c2'
        : reentryHeat > 0.32
          ? '#ff7a45'
          : karmanFrac >= 0.95
            ? '#ffd166'
            : '#38f8b0';
      if (orbitalColor !== this.lastOrbitalColor) {
        this.lastOrbitalColor = orbitalColor;
        this.orbitalPillEl.style.color = orbitalColor;
        this.orbitalPillEl.style.textShadow = steepHot
          ? '0 1px 2px rgba(0, 0, 0, 0.96), 0 0 6px rgba(0, 0, 0, 0.88), 0 0 10px rgba(255, 77, 109, 0.52)'
          : reentryHeat > 0.32
            ? '0 1px 2px rgba(0, 0, 0, 0.96), 0 0 6px rgba(0, 0, 0, 0.85), 0 0 10px rgba(255, 122, 69, 0.45)'
            : 'var(--hmd-shadow-amber)';
      }
    }

    // Minimal pure optical JEV LIVE micro-tag when live server is active
    const showJev = Boolean(jev.configured && jev.mode === 'live_jev');
    if (showJev !== this.lastJevVis) {
      this.lastJevVis = showJev;
      this.jevBadgeEl.hidden = !showJev;
    }
    if (showJev) {
      const jevStr = jev.lastLatencyMs > 0 ? `JEV LIVE ${jev.lastLatencyMs}MS` : 'JEV LIVE';
      if (jevStr !== this.lastJevText) {
        this.lastJevText = jevStr;
        this.jevBadgeEl.textContent = jevStr;
      }
    }

    // Collimated Helmet Visor Hazard Warning Optics & Whisper-Crisp Single-Line Atmospheric Cues
    const ridgeLiftAmt =
      signals.playerRidgeLift ?? player.aero.ridgeLift ?? player.flowSample.ridgeLift ?? 0;
    const venturiAmt =
      signals.playerVenturiBoost ?? player.aero.venturiBoost ?? player.flowSample.venturiBoost ?? 0;
    const waterfallProx = signals.waterfallProximity ?? player.aero.waterfallProximity ?? 0;
    const seaSprayAmt = signals.seaSprayOnGlass ?? player.aero.seaSprayOnGlass ?? 0;
    const inCloudAmt = signals.inCloudFactor ?? player.aero.inCloudFactor ?? 0;
    const frostAmt = signals.frostOnGlass ?? player.aero.frostOnGlass ?? 0;
    const icingAmt = signals.icingFactor ?? player.aero.icingFactor ?? 0;
    const dustAmt = signals.dustOnGlass ?? player.aero.dustOnGlass ?? 0;
    const overWater = Boolean(signals.overWater ?? player.aero.overWater);

    let hazardKind = '';
    let hazardPrimary = '';
    let hazardSub = '';
    if (glocActive) {
      hazardKind = 'hazard-overg';
      hazardPrimary = '⚡ G-LOC BLACKOUT';
      hazardSub = 'CONTROLS LIMP — STAND BY';
    } else if (terrainWarn) {
      hazardKind = 'hazard-terrain';
      hazardPrimary = '▲ PULL UP ▲';
      hazardSub = panel.hazard + ' • ' + aglVal + 'M';
    } else if (stalled) {
      hazardKind = 'hazard-stall';
      hazardPrimary = '⚠ STALL';
      const stroke = stallStroke(panel);
      hazardSub = stallAction(player.aero.alpha, invertPitch) + (stroke ? ' · ' + stroke : '');
    } else if (overG) {
      hazardKind = 'hazard-overg';
      hazardPrimary = panel.hazard;
      hazardSub =
        gVal < 0
          ? `${gVal.toFixed(1)}G SEAT • ${recoveryAction(panel).split(' · ').pop()}`
          : agsmActive
            ? `${gVal.toFixed(1)}G SEAT • AGSM BRACED — EASE PULL`
            : stamina > 0.15
              ? `${gVal.toFixed(1)}G SEAT • HOLD [U] AGSM / RELAX PULL`
              : `${gVal.toFixed(1)}G SEAT • AGSM FATIGUED — RELAX PULL`;
    } else if (panel.hazard === 'ICE') {
      hazardKind = 'hazard-icing';
      hazardPrimary = '❄ AIRFRAME ICE';
      hazardSub = 'PRESS [I] ANTI-ICE // DESCEND';
    }

    // Auto-sync encounter seed if notifyEncounterLoaded wasn't called yet (preserve bespoke Expedition world briefs!)
    const resolvedEncounterId =
      sim.encounter.encounterId === 'expedition' && player.flight?.world
        ? player.flight.world
        : sim.encounter.encounterId;
    const isExpeditionSeed = sim.encounter.title === 'Expedition' || isExpedition;
    if (
      resolvedEncounterId !== this.lastEncounterId ||
      isExpeditionSeed !== this.lastEncounterIsExpedition
    ) {
      const simGrav = sim as FluidSimEngine & { gravity?: { bodies?: OrbitingBodyRuntime[] } };
      this.notifyEncounterLoaded({
        encounterId: resolvedEncounterId,
        title: sim.encounter.title,
        planetName: rawPlanetName,
        hasOrbitingMoons: (simGrav.gravity?.bodies?.length ?? 0) > 0,
        rivalCount: enemiesList.length,
        calibrationGateCount: calRings.length,
        isExpedition: isExpeditionSeed,
      });
    }

    // Feed zero-GC DirectiveFrameInput into Attention-Tiered DirectiveDirector
    const dIn = this.directiveInput;
    dIn.simTime = signals.simTime;
    dIn.encounterId = resolvedEncounterId;
    dIn.activeHazard = Boolean(hazardKind);
    dIn.terrainHazard = terrainWarn;
    dIn.overGHazard = overG;
    dIn.calibrationGateIndex = nextGateIdx;
    dIn.calibrationGateTotal = calRings.length;
    dIn.calibrationGateKind = nextGateKind;
    dIn.calibrationGateLabel = nextGateLabel;
    dIn.calibrationComplete = calRings.length > 0 && nextGateIdx === -1;
    dIn.aliveRivals = aliveRivalCount;
    dIn.initialRivals = this.initialRivalCount;
    dIn.throttleLever = thrLever;
    dIn.recentThrottleDetent = Boolean(signals.recentThrottleDetent);
    dIn.boostOverheated = boostOverheated;
    dIn.whipWindowSec = panel.windowSec;
    dIn.recentWhipCarve = Boolean(signals.recentWhipCarve);
    dIn.gLoad = gVal;
    dIn.greyoutLevel = greyoutAmt;
    dIn.cerebralPerfusion = perfusion;
    dIn.glocActive = glocActive;
    dIn.alocRecovery = glocRecovering ? 0.8 : 0;
    dIn.recentGlocWakeUp = Boolean(signals.recentGlocWakeUp);
    dIn.isStalled = stalled;
    dIn.alpha = player.aero.alpha;
    if (dIn.invertPitch !== invertPitch) this.lastInsId = '';
    dIn.invertPitch = invertPitch;
    dIn.localG = localG;
    dIn.oberthWindow = oberthWindowAmt;
    dIn.oberthMultiplier = oberthMultVal;
    dIn.tidalSaddle = tidalSaddleAmt;
    dIn.slingshotChain = slingshotChainVal;
    dIn.recentSlingshot = Boolean(signals.recentSlingshot);
    dIn.dominantBodyName = player.aero.dominantBodyName ?? '';
    dIn.groundEffect = groundEffectAmt;
    dIn.soarBoostPulse = player.aero.soarBoostPulse;
    dIn.leewardRotor = player.aero.rotorTurbulence ?? player.flowSample.rotorTurbulence ?? 0;
    dIn.icingFactor = air ? icingAmt : 0;
    dIn.antiIceEnabled = Boolean(player.controls.antiIceEnabled);
    dIn.agl = aglVal;
    dIn.agsmActive = agsmActive;
    dIn.pilotStamina = stamina;
    dIn.reentryHeatFactor = reentryHeat;
    dIn.karmanFraction = karmanFrac;
    dIn.maxQFactor = maxQVal;
    dIn.targetWorldLabel = targetWorldLabel;
    dIn.flowChainRank = chainRank;
    dIn.lastSkillSequence = player.aero.lastSkillSequence ?? flight?.flowSequenceLabel ?? '';
    dIn.timingGrade = timingGrade;
    dIn.atmosphereLayer = atmoLayer;
    dIn.entryCorridor = entryCorridor;
    dIn.breakoutDeltaVMs = breakoutDv;
    dIn.motorSteadiness = motorSteadiness;
    dIn.isExpedition = isExpedition;

    const dirSnap = this.director.update(dIn, dt);
    const dirView = dirSnap.directive;

    // When Emergency Post-G-LOC Recovery HERO is active, suppress redundant stall/icing vector (hard hazards already override!)
    if (
      dirView.visible &&
      dirView.stage === 'hero' &&
      dirView.category === 'EMERGENCY RECOVERY' &&
      (hazardKind === 'hazard-stall' || hazardKind === 'hazard-icing')
    ) {
      hazardKind = '';
      hazardPrimary = '';
      hazardSub = '';
    }

    const timing = crewWarning(flight) || timedAction(panel);
    const guidance = timing || chorusGuidance(flight) || flight?.cue.trim() || (flight?.medium === 'breaching' ? 'BREACH • STEADY THE NOSE'
      : mediumReport(panel));
    if (hazardKind || panel.recovering || (timing && !escapePlot(flight, timing) &&
        !maneuverReply(flight, timing, sim.simTime))) {
      this.bearingSource = undefined;
    }
    const bearing = this.formationBearing(sim);
    const caption = this.radio.advance(dt, flight);
    const priority = this.radio.requested || this.radio.transmitting;
    const channel = helmetChannel(dirSnap, hazardKind, guidance, bearing || caption,
      pureFlow, !!bearing || priority, !!timing);
    this.hoverAvailable = channel === 'ambient' || (channel === 'directive' && dirView.stage === 'docked');
    const glassOnly = channel === 'off' && priority && !timing && !hazardKind && !panel.hazard && !panel.recovering;
    const vhfBlocked = this.vhfBlackoutActive && !flight?.chorus;
    this.receiving = !vhfBlocked && (channel === 'radio' || !!bearing || (glassOnly && this.radio.transmitting));
    if (this.receiving) {
      const recovery = stalled ? stallAction(player.aero.alpha, invertPitch) : 'STEADY PITCH';
      const text = bearing || 'VHF 243 • ' + pitchText(caption, invertPitch).replace('{recover}', recovery);
      this.radioCaptionFromCockpit = true;
      if (this.radioTextEl.textContent !== text) {
        this.lastRadioText = text;
        this.radioTextEl.textContent = text;
      }
    } else if (caption && !glassOnly) {
      // A hazard or plasma blackout cancels the transmission rather than resuming half a message.
      this.radio.clear();
      this.radioCaptionFromCockpit = false;
      this.lastRadioText = '';
      this.lastRadioIsCameraToast = false;
    } else if (!caption && this.lastRadioIsCameraToast) {
      this.lastRadioIsCameraToast = false;
    }
    this.radioEl.classList.toggle('visible', !vhfBlocked && channel === 'radio');
    const showDirective = channel === 'directive' &&
      !(this.worldEntrySuppressed && dirView.category === 'WORLD ENTRY') &&
      (!flight?.chorus || dirView.category === 'EMERGENCY RECOVERY');
    const showInsight = channel === 'insight';

    // Single dirty-checked write for Tier 0 Hazard Vector (tracks primary & sub independently so ULTRA-G -> G-LOC updates cleanly!)
    if (hazardKind !== this.lastHazardKind) {
      this.lastHazardKind = hazardKind;
      this.hazardVectorEl.className = `hud-hazard-vector ${hazardKind} ${
        hazardKind ? 'visible' : ''
      }`.trim();
    }
    const nextHazardPrimary = hazardKind ? hazardPrimary : '';
    const nextHazardSub = hazardKind ? hazardSub : '';
    if (nextHazardPrimary !== this.lastHazardPrimary) {
      this.lastHazardPrimary = nextHazardPrimary;
      this.hazardPrimaryEl.textContent = nextHazardPrimary;
    }
    if (nextHazardSub !== this.lastHazardSub) {
      this.lastHazardSub = nextHazardSub;
      this.hazardSubEl.textContent = nextHazardSub;
    }

    if (
      dirView.stage !== this.lastDirStage ||
      dirView.tone !== this.lastDirTone ||
      dirView.category !== this.lastDirCat ||
      showDirective !== this.lastDirVis ||
      dirView.suppressedByHazard !== this.lastDirSuppressed
    ) {
      this.lastDirStage = dirView.stage;
      this.lastDirTone = dirView.tone;
      this.lastDirVis = showDirective;
      this.lastDirSuppressed = dirView.suppressedByHazard;
      this.directiveBannerEl.className = `hud-directive-banner hud-hideable stage-${dirView.stage} tone-${dirView.tone} ${
        showDirective ? 'visible' : ''
      } ${dirView.suppressedByHazard ? 'suppressed' : ''} ${dirView.category === 'WORLD ENTRY' ? 'entry-note' : ''}`.trim();
    }
    if (
      dirView.category !== this.lastDirCat ||
      dirView.headline !== this.lastDirHeadline ||
      dirView.body !== this.lastDirBody ||
      dirView.keyHint !== this.lastDirKeys ||
      dirView.dockLabel !== this.lastDirDock
    ) {
      this.lastDirCat = dirView.category;
      this.lastDirHeadline = dirView.headline;
      this.lastDirBody = dirView.body;
      this.lastDirKeys = dirView.keyHint;
      this.lastDirDock = dirView.dockLabel;
      this.directiveCatEl.textContent = dirView.category;
      this.directiveHeadlineEl.textContent = dirView.headline;
      this.directiveBodyEl.textContent = dirView.body;
      this.directiveKeysEl.textContent = dirView.keyHint;
      this.directiveDockTextEl.textContent = dirView.dockLabel;
    }
    if (dirView.stage === 'hero') {
      const dirProgQ = Math.round(clamp(dirView.progress, 0, 1) * 200);
      if (dirProgQ !== this.lastDirProgQ) {
        this.lastDirProgQ = dirProgQ;
        this.directiveProgressEl.style.transform = `scaleX(${(dirProgQ / 200).toFixed(3)})`;
      }
    }

    const insView = dirSnap.insight;
    if (showInsight !== this.lastInsVis || insView.tone !== this.lastInsTone) {
      this.lastInsVis = showInsight;
      this.lastInsTone = insView.tone;
      this.insightEl.className = `hud-pilot-insight hud-hideable tone-${insView.tone} ${
        showInsight ? 'visible' : ''
      }`.trim();
    }
    if (showInsight && insView.id !== this.lastInsId) {
      this.lastInsId = insView.id;
      this.insightCatEl.textContent = `INSIGHT // ${insView.category}`;
      this.insightHeadlineEl.textContent = insView.headline;
      this.insightBodyEl.textContent = insView.body;
      this.insightKeysEl.textContent = insView.keyHint;
    }
    if (showInsight) {
      const insProgQ = Math.round(clamp(insView.progress, 0, 1) * 200);
      if (insProgQ !== this.lastInsProgQ) {
        this.lastInsProgQ = insProgQ;
        this.insightProgressEl.style.transform = `scaleX(${(insProgQ / 200).toFixed(3)})`;
      }
    }

    const boostFull = boostCharge >= 0.94;
    const heroDirectiveShowing = showDirective && this.hasCenteredDirective();

    let cueText = '';
    let cueTone = '';
    if (channel === 'guidance') {
      cueText = flight?.chorus?.glide.crosswind && air && !panel.recovering && !panel.hazard
        ? crosswindVisor(guidance, window.innerWidth, flight) : guidance;
      cueTone = cueText === guidance ? 'cue-cyan' : 'cue-work';
    } else if (channel === 'ambient') {
      if (reentryHeat > 0.24) {
        cueText = 'HMD // RE-ENTRY PLASMA — EASE DIVE';
        cueTone = 'cue-amber';
      } else if (isExpedition && karmanFrac >= 0.92 && !targetWorldLabel) {
        cueText = 'HMD // KÁRMÁN BREAKOUT — ALIGN PLANET BEACON';
        cueTone = 'cue-gold';
      } else if (isExpedition && targetWorldLabel && karmanFrac > 0.58) {
        cueText = `HMD // ALIGN → ${targetWorldLabel}`;
        cueTone = 'cue-cyan';
      } else if (!flight?.chorus && slingshotPulse > 0.2) {
        cueText =
          slingshotChainVal > 1
            ? boostFull
              ? `HMD // BINARY SLINGSHOT CHAIN ×${slingshotChainVal} (+100% BOOST)`
              : `HMD // BINARY SLINGSHOT CHAIN ×${slingshotChainVal}`
            : oberthMultVal > 1.08
              ? `HMD // OBERTH SLINGSHOT ×${oberthMultVal.toFixed(1)} BURN`
              : 'HMD // ORBITAL SLINGSHOT +OBERTH';
        cueTone = 'cue-gold';
      } else if (tidalSaddleAmt > 0.28) {
        cueText = `HMD // TIDAL 0G SADDLE (${localG.toFixed(2)}G) — MICRO-G HARVEST`;
        cueTone = 'cue-cyan';
      } else if (!flight?.chorus && oberthWindowAmt > 0.22) {
        cueText =
          oberthMultVal > 1.08
            ? `HMD // OBERTH PERIAPSIS ×${oberthMultVal.toFixed(1)} BURN`
            : 'HMD // OBERTH WINDOW — FIRE [CTRL/RMB] BOOST';
        cueTone = 'cue-gold';
      } else if (player.aero.soarBoostPulse > 0.35) {
        cueText = 'HMD // SHEAR SURGE +FLOW';
        cueTone = 'cue-gold';
      } else if (waterfallProx > 0.22) {
        cueText = 'HMD // WATERFALL MIST SHEAR';
        cueTone = 'cue-cyan';
      } else if (seaSprayAmt > 0.08 || (overWater && inGroundEffect)) {
        cueText = 'HMD // SEA SPRAY SKIM';
        cueTone = 'cue-cyan';
      } else if (inGroundEffect) {
        cueText = 'HMD // GROUND EFFECT -42% DRAG';
        cueTone = 'cue-gold';
      } else if (inCloudAmt > 0.24) {
        cueText = 'HMD // CUMULUS IFR LAYER';
        cueTone = 'cue-ice';
      } else if (frostAmt > 0.2) {
        cueText = 'HMD // ALPINE CANOPY FROST';
        cueTone = 'cue-ice';
      } else if (dustAmt > 0.28) {
        cueText = 'HMD // DESERT THERMAL VORTEX';
        cueTone = 'cue-amber';
      } else if (ridgeLiftAmt > 1.8) {
        cueText = 'HMD // RIDGE LIFT +UPWASH';
        cueTone = 'cue-gold';
      } else if (venturiAmt > 0.18) {
        cueText = resolveVenturiCue(climateId, biomeId);
        cueTone = 'cue-cyan';
      }
    }

    if (cueText !== this.lastCueText || cueTone !== this.lastCueTone) {
      this.lastCueText = cueText;
      this.lastCueTone = cueTone;
      this.phenomenonCueEl.className = `hud-phenomenon-cue ${cueTone} ${
        cueText ? 'visible' : ''
      }`.trim();
      if (cueText) {
        this.phenomenonCueEl.textContent = cueText;
      }
    }
    this.alertStackActive = Boolean(hazardKind || cueText || heroDirectiveShowing);

    // Update 3D->2D Projected Pure Optical Vector Cueing Brackets (zero-GC pooled slots)
    this.renderTargetMarkers(sim, renderer, player, !!flight?.chorus);
  }

  private updateCanopyGlass(
    renderer: WorldRenderer,
    player: {
      pos: { x: number; y: number; z: number };
      vel: { x: number; y: number; z: number };
      quat: { x: number; y: number; z: number; w: number };
      harmony: number;
      maxHarmony: number;
      lockProgress: number;
      flowSample: { velocity: { x: number; y: number; z: number } };
      aero: { airspeed: number; isStalled: boolean; stallMargin: number; soarBoostPulse: number };
    },
    signals: SimSignals,
    dt: number,
    air: boolean,
    crew: boolean,
  ): void {
    const domEl = renderer.renderer?.domElement;
    const w = (domEl && domEl.clientWidth > 0 ? domEl.clientWidth : window.innerWidth) || 1280;
    const h = (domEl && domEl.clientHeight > 0 ? domEl.clientHeight : window.innerHeight) || 800;
    const cx = w * 0.5;
    const cy = h * 0.5;

    // 1. Extract live 3D camera world basis (camRight, camUp, camFwd) & perspective focal length (zero allocations!)
    const cam = renderer.camera;
    cam.updateMatrixWorld?.();
    const me = cam.matrixWorld.elements;

    let camRightX = me[0];
    let camRightY = me[1];
    let camRightZ = me[2];
    const rLen = Math.hypot(camRightX, camRightY, camRightZ) || 1;
    camRightX /= rLen;
    camRightY /= rLen;
    camRightZ /= rLen;

    let camUpX = me[4];
    let camUpY = me[5];
    let camUpZ = me[6];
    const uLen = Math.hypot(camUpX, camUpY, camUpZ) || 1;
    camUpX /= uLen;
    camUpY /= uLen;
    camUpZ /= uLen;

    let camFwdX = -me[8];
    let camFwdY = -me[9];
    let camFwdZ = -me[10];
    const fLen = Math.hypot(camFwdX, camFwdY, camFwdZ) || 1;
    camFwdX /= fLen;
    camFwdY /= fLen;
    camFwdZ /= fLen;

    const fovRad = (clamp(cam.fov || 84, 30, 145) * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad * 0.5);
    const focalPx = (h * 0.5) / Math.max(1e-4, tanHalfFov);

    // 2. Compute aircraft world body axes, nose azimuth horizFwd = normalize(vec3(noseWorld.x, 0, noseWorld.z)),
    //    and live camera look-azimuth heading readout (HDG)
    const axes = bodyAxes(player.quat);
    let hx = axes.forward.x;
    let hz = axes.forward.z;
    let hLen = Math.hypot(hx, hz);
    if (hLen < 1e-4) {
      hx = -axes.up.x;
      hz = -axes.up.z;
      hLen = Math.hypot(hx, hz);
    }
    if (hLen > 1e-6) {
      hx /= hLen;
      hz /= hLen;
    } else {
      hx = 0;
      hz = -1;
    }

    const rawNoseHdg = (Math.atan2(hx, -hz) * 180) / Math.PI;
    const noseHdgDeg = ((Math.round(rawNoseHdg) % 360) + 360) % 360;
    this.liveNoseHdgStr = String(noseHdgDeg).padStart(3, '0');

    const camHorizLen = Math.hypot(camFwdX, camFwdZ);
    const rawLookHdg =
      camHorizLen > 1e-4 ? (Math.atan2(camFwdX, -camFwdZ) * 180) / Math.PI : rawNoseHdg;
    const lookHdgDeg = ((Math.round(rawLookHdg) % 360) + 360) % 360;
    this.liveLookHdgStr = String(lookHdgDeg).padStart(3, '0');

    let hdgDiff = Math.abs(lookHdgDeg - noseHdgDeg) % 360;
    if (hdgDiff > 180) hdgDiff = 360 - hdgDiff;
    this.liveHeadLookOffsetDeg = hdgDiff;

    const visorHdgText =
      this.liveHeadLookOffsetDeg >= 4
        ? `HDG ${this.liveLookHdgStr}° (NOSE ${this.liveNoseHdgStr}°)`
        : `HDG ${this.liveLookHdgStr}°`;
    if (this.visorHdgEl && this.lastVisorHdgText !== visorHdgText) {
      this.lastVisorHdgText = visorHdgText;
      this.visorHdgEl.textContent = visorHdgText;
    }

    // 3. Update canopy clip aperture strictly clear of Overhead Rear-View Mirror / Whiskey Compass,
    //    Side Optical Rails, and Cockpit Glareshield (shifts smoothly both up and down with craft-local head pitch)
    const headPitchDelta = camFwdX * axes.up.x + camFwdY * axes.up.y + camFwdZ * axes.up.z;
    const headPitchShift = headPitchDelta * focalPx * 0.65;
    const baseTopY = pitchLadderTop(w, h, crew);
    const alertBandActive = this.isAlertStackVisible() || this.hasCenteredDirective();
    const alertClipY = Math.round(h * ((this.lastAlertTopPct + 6.8) / 100));
    const topY = alertBandActive ? Math.max(baseTopY, Math.round(h * 0.345), alertClipY) : baseTopY;
    const levelGlareshieldY = Math.min(h * 0.585, cy + Math.min(96, h * 0.145));
    const botY = clamp(levelGlareshieldY + headPitchShift, topY, h - 48);
    const clipH = Math.max(0, botY - topY);
    // Fade and hide HUD pitch ladder/reticle and maneuver cues when pitched down toward CRT MFD / chest gauge
    const pitchDownVis = clamp((headPitchDelta + 0.3) / 0.12, 0, 1);
    const showVisorPitchSym = pitchDownVis > 0.01;
    const pitchDownVisQ = Math.round(pitchDownVis * 100);
    if (pitchDownVisQ !== this.lastPitchDownVisQ) {
      this.lastPitchDownVisQ = pitchDownVisQ;
      this.phenomenonCueEl.style.opacity =
        pitchDownVisQ <= 1 ? '0' : pitchDownVisQ >= 99 ? '' : (pitchDownVis * 0.95).toFixed(2);
    }

    if (this.ladderClipRectEl) {
      const sideMargin = Math.max(158, Math.min(200, w * 0.165));
      const clipW = Math.max(260, w - sideMargin * 2);
      this.ladderClipRectEl.setAttribute('x', (cx - clipW * 0.5).toFixed(0));
      this.ladderClipRectEl.setAttribute('y', topY.toFixed(0));
      this.ladderClipRectEl.setAttribute('width', clipW.toFixed(0));
      this.ladderClipRectEl.setAttribute('height', clipH.toFixed(0));
    }

    // 4. Position integrated circular Harmony + Lock reticle centered on helmet visor optical axis
    this.reticleGroupEl.setAttribute('transform', `translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`);
    if (!showVisorPitchSym) {
      this.reticleGroupEl.style.display = 'none';
      this.reticleGroupEl.setAttribute('opacity', '0');
    } else {
      this.reticleGroupEl.style.display = '';
      this.reticleGroupEl.setAttribute('opacity', pitchDownVis.toFixed(2));
    }

    // Update Harmony circular optical arc (port side)
    const harmonyFrac = clamp(player.harmony / Math.max(1, player.maxHarmony), 0, 1);
    const harmonyOffset = RETICLE_ARC_LEN * (1 - harmonyFrac);
    this.harmonyArcEl.setAttribute('stroke-dashoffset', harmonyOffset.toFixed(2));
    const harmonyColor =
      harmonyFrac < 0.28 ? '#ff4b72' : harmonyFrac < 0.55 ? '#ffbe4d' : '#42ffd2';
    this.harmonyArcEl.setAttribute('stroke', harmonyColor);

    // Update Resonance Lock / Beat optical arc (starboard side)
    const lockFrac = signals.playerResonanceLocking
      ? clamp(Math.max(0.12, player.lockProgress), 0, 1)
      : signals.isDownbeatWindow
      ? clamp(0.28 + (1 - signals.beatPhase) * 0.45, 0.2, 0.85)
      : 0.08;
    const lockOffset = RETICLE_ARC_LEN * (1 - lockFrac);
    this.lockArcEl.setAttribute('stroke-dashoffset', lockOffset.toFixed(2));
    const lockColor = signals.playerResonanceLocking
      ? '#ffd166'
      : signals.isDownbeatWindow
      ? '#ffe082'
      : 'rgba(66, 255, 210, 0.36)';
    this.lockArcEl.setAttribute('stroke', lockColor);

    // Beat-sync cardinal ticks scale gently on downbeat window
    const beatScale = 1 + (1 - signals.beatPhase) * 0.12;
    this.beatTicksEl.setAttribute('transform', `scale(${beatScale.toFixed(3)})`);
    const tickColor = signals.playerResonanceLocking
      ? '#ffd166'
      : signals.isDownbeatWindow
      ? '#ffd166'
      : air && player.aero.isStalled
      ? '#ff4b86'
      : 'rgba(66, 255, 210, 0.65)';
    this.beatTicksEl.setAttribute('stroke', tickColor);

    // 5. True 3D World-Collimated Pitch Ladder & Horizon Line
    //    Project horizFwd = (hx, 0, hz) and each pitch rung (+20, +10, -10, -20 deg along aircraft vertical pitch plane)
    //    through the live camera world basis (camRight, camUp, camFwd) + exact perspective tan(fov/2)!
    const horizDotCam = hx * camFwdX + hz * camFwdZ;
    if (horizDotCam < 0.15 || !showVisorPitchSym || clipH <= 8) {
      // Hide pitch ladder cleanly when nose azimuth rotates behind camera or head pitches down to CRT
      if (this.ladderVisible) {
        this.ladderVisible = false;
        this.ladderGroupEl.style.display = 'none';
        this.ladderGroupEl.setAttribute('opacity', '0');
      }
    } else {
      if (!this.ladderVisible) {
        this.ladderVisible = true;
        this.ladderGroupEl.style.display = '';
      }
      const horizOpacity = horizDotCam < 0.27 ? clamp((horizDotCam - 0.15) / 0.12, 0.2, 1) : 1;
      const ladderOpacity = horizOpacity * pitchDownVis;
      this.ladderGroupEl.setAttribute('opacity', ladderOpacity.toFixed(2));

      // Project 0-deg horizon point in aircraft nose azimuth through live camera basis
      const vx0 = hx * camRightX + hz * camRightZ;
      const vy0 = hx * camUpX + hz * camUpZ;
      const vz0 = Math.max(0.15, horizDotCam);
      const hxScreen = cx + (vx0 / vz0) * focalPx;
      const hyScreen = cy - (vy0 / vz0) * focalPx;

      // Exact bank angle of world up vector (0, 1, 0) projected onto camera image plane:
      // atan2(dot(worldUp, camRight), dot(worldUp, camUp)) = atan2(camRightY, camUpY)
      const bankRad = Math.atan2(camRightY, camUpY);
      const bankDeg = (bankRad * 180) / Math.PI;
      const cosB = Math.cos(bankRad);
      const sinB = Math.sin(bankRad);

      this.ladderGroupEl.setAttribute(
        'transform',
        `translate(${hxScreen.toFixed(1)}, ${hyScreen.toFixed(1)}) rotate(${bankDeg.toFixed(2)})`
      );

      // Project each pitch rung (+20, +10, -10, -20 deg) along the aircraft's vertical pitch plane:
      // dir(theta) = cos(theta) * horizFwd + sin(theta) * worldUp
      for (let i = 0; i < this.pitchRungs.length; i++) {
        const rung = this.pitchRungs[i];
        const rvx = rung.cosP * vx0 + rung.sinP * camRightY;
        const rvy = rung.cosP * vy0 + rung.sinP * camUpY;
        const rvz = rung.cosP * horizDotCam + rung.sinP * camFwdY;

        if (rvz <= 0.12) {
          if (rung.visible) {
            rung.visible = false;
            rung.el.style.display = 'none';
          }
          continue;
        }

        if (!rung.visible) {
          rung.visible = true;
          rung.el.style.display = '';
        }

        const rxScreen = cx + (rvx / rvz) * focalPx;
        const ryScreen = cy - (rvy / rvz) * focalPx;
        const dxScreen = rxScreen - hxScreen;
        const dyScreen = ryScreen - hyScreen;
        const localX = dxScreen * cosB + dyScreen * sinB;
        const localY = -dxScreen * sinB + dyScreen * cosB;
        rung.el.setAttribute('transform', `translate(${localX.toFixed(1)}, ${localY.toFixed(1)})`);
      }
    }

    // 6. Nose boresight watermark (-v-) at exact 3D-collimated aircraft forward axis
    const bvx =
      axes.forward.x * camRightX + axes.forward.y * camRightY + axes.forward.z * camRightZ;
    const bvy = axes.forward.x * camUpX + axes.forward.y * camUpY + axes.forward.z * camUpZ;
    const bvz = axes.forward.x * camFwdX + axes.forward.y * camFwdY + axes.forward.z * camFwdZ;

    let bx = cx;
    let by = cy;
    if (bvz > 0.15) {
      bx = cx + (bvx / bvz) * focalPx;
      by = cy - (bvy / bvz) * focalPx;
    }
    if (bvz > 0.15 && showVisorPitchSym && by <= botY + 4) {
      if (!this.boresightVisible) {
        this.boresightVisible = true;
        this.boresightEl.style.display = '';
      }
      this.boresightEl.setAttribute('opacity', pitchDownVis.toFixed(2));
      this.boresightEl.setAttribute('transform', `translate(${bx.toFixed(1)}, ${by.toFixed(1)})`);
    } else if (this.boresightVisible) {
      this.boresightVisible = false;
      this.boresightEl.style.display = 'none';
      this.boresightEl.setAttribute('opacity', '0');
    }

    // 7. In orbit prograde follows inertial drift. In atmosphere it
    // follows the air mass so wind correction remains visible.
    const orbital = !air && player.pos.y >= SPACE_ALTITUDE;
    const vRel = orbital ? player.vel : vSub(player.vel, player.flowSample.velocity);
    const vRelLen = vLen(vRel);
    let rawOffsetX = 0;
    let rawOffsetY = 0;
    const glassHalfW = Math.min(260, w * 0.29);
    const glassMinY = Math.max(188, cy - Math.min(205, h * 0.27));
    const glassMaxY = Math.max(glassMinY, Math.min(cy + Math.min(102, h * 0.155), botY)); // Strictly above cockpit CRT & glareshield
    let offAxis = false;
    let aft = false;
    this.fpmEl.style.display = orbital && vRelLen < 0.1 ? 'none' : '';
    if (orbital ? vRelLen >= 0.1 : vRelLen > 4) {
      const vUnit = vNorm(vRel);
      const fvx = vUnit.x * camRightX + vUnit.y * camRightY + vUnit.z * camRightZ;
      const fvy = vUnit.x * camUpX + vUnit.y * camUpY + vUnit.z * camUpZ;
      const fvz = vUnit.x * camFwdX + vUnit.y * camFwdY + vUnit.z * camFwdZ;
      const p = projectVelocity(fvx, fvy, fvz, focalPx, glassHalfW, cy - glassMinY, glassMaxY - cy);
      rawOffsetX = cx + p.x - bx;
      rawOffsetY = cy + p.y - by;
      offAxis = p.edge;
      aft = fvz < 0;
    }

    const safeDt = clamp(dt, 0.001, 0.05);
    // Do not interpolate a reciprocal direction through the boresight.
    const smoothAlpha = !offAxis && this.fpmInitialized ? 1 - Math.exp(-safeDt / 0.022) : 1;
    this.fpmInitialized = !offAxis;
    this.smoothFpmOffsetX += (rawOffsetX - this.smoothFpmOffsetX) * smoothAlpha;
    this.smoothFpmOffsetY += (rawOffsetY - this.smoothFpmOffsetY) * smoothAlpha;

    if (!showVisorPitchSym || clipH <= 8) {
      this.fpmEl.style.display = 'none';
      this.fpmEl.setAttribute('opacity', '0');
      this.aoaTetherEl.setAttribute('opacity', '0');
      return;
    }
    const targetFx = bx + this.smoothFpmOffsetX;
    const targetFy = by + this.smoothFpmOffsetY;
    const fx = clamp(targetFx, cx - glassHalfW, cx + glassHalfW);
    const fy = clamp(targetFy, glassMinY, glassMaxY);
    const isClamped = offAxis || Math.abs(fx - targetFx) > 1.5 || Math.abs(fy - targetFy) > 1.5;

    this.fpmEl.style.display = '';
    this.fpmEl.setAttribute('opacity', pitchDownVis.toFixed(2));
    this.fpmEl.setAttribute('transform', `translate(${fx.toFixed(1)}, ${fy.toFixed(1)})`);
    this.fpmEl.classList.toggle('clamped', isClamped);
    this.aftEl.style.display = aft ? '' : 'none';
    this.aftEl.setAttribute('y', fy > cy ? '-21' : '23');

    const fpmColor =
      player.aero.soarBoostPulse > 0.25
        ? '#ffd166'
        : air && (player.aero.isStalled || player.aero.stallMargin < 0.35)
        ? '#ff4b86'
        : '#42ffd2';
    this.fpmEl.setAttribute('stroke', fpmColor);
    this.fpmEl.classList.toggle('focus-pulse', signals.tutorialFocus === 'fpm');

    const sepDist = Math.hypot(fx - bx, fy - by);
    if (sepDist > 11 && this.boresightVisible) {
      this.aoaTetherEl.setAttribute('x1', bx.toFixed(1));
      this.aoaTetherEl.setAttribute('y1', by.toFixed(1));
      this.aoaTetherEl.setAttribute('x2', fx.toFixed(1));
      this.aoaTetherEl.setAttribute('y2', fy.toFixed(1));
      this.aoaTetherEl.setAttribute('stroke', fpmColor);
      this.aoaTetherEl.setAttribute(
        'opacity',
        (clamp((sepDist - 11) / 36, 0.16, 0.52) * pitchDownVis).toFixed(2)
      );
    } else {
      this.aoaTetherEl.setAttribute('opacity', '0');
    }
  }

  private isAlertStackVisible(): boolean {
    return (
      this.alertStackActive ||
      this.hazardVectorEl.classList.contains('visible') ||
      this.phenomenonCueEl.classList.contains('visible')
    );
  }

  private getAlertFloorBaseY(h: number, heroActive: boolean): number {
    return heroActive
      ? Math.max(346, Math.round(h * ((this.lastAlertTopPct + 17.5) / 100)))
      : Math.max(258, Math.round(h * ((this.lastAlertTopPct + 5.5) / 100)));
  }

  private hasCenteredDirective(): boolean {
    return this.lastDirVis && this.lastDirStage === 'hero' && !this.lastDirSuppressed &&
      this.lastDirCat !== 'WORLD ENTRY';
  }

  private applyMarkerExclusionZones(
    m: { x: number; y: number; halfW: number; topExtent: number; botExtent: number },
    w: number,
    h: number,
    baseMirrorY: number
  ): void {
    const visorSidePad = Math.max(58, w * 0.052);
    const minEdgeX = Math.min(w * 0.24, visorSidePad + m.halfW + 10);
    const maxEdgeX = Math.max(w * 0.76, w - visorSidePad - m.halfW - 10);
    const minEdgeY = Math.max(56, Math.round(h * 0.076)) + m.topExtent;
    const maxEdgeY = Math.max(minEdgeY + 40, h - 108 - m.botExtent);

    m.x = clamp(m.x, minEdgeX, maxEdgeX);
    m.y = clamp(m.y, minEdgeY, maxEdgeY);

    // 1. Upper-center cockpit Rear-View Mirror & Whiskey Compass band (x in [26%..74%], push cleanly below y >= 188px)
    const mirrorLeft = w * 0.26;
    const mirrorRight = w * 0.74;
    const mirrorSafeY = baseMirrorY + Math.max(0, m.topExtent - 16);
    if (m.x + m.halfW * 0.55 > mirrorLeft && m.x - m.halfW * 0.55 < mirrorRight) {
      if (m.y < mirrorSafeY) {
        m.y = mirrorSafeY;
      }
    }

    // 2. Active .hud-alert-stack / Tier 1 HERO Directive Banner zero-collision exclusion band
    const heroActive = this.hasCenteredDirective();
    const alertActive = this.isAlertStackVisible() || heroActive;
    const alertLeft = heroActive ? w * 0.20 : w * 0.24;
    const alertRight = heroActive ? w * 0.80 : w * 0.76;
    const alertHalfW = heroActive ? m.halfW : m.halfW * 0.6;
    const alertSafeY =
      this.getAlertFloorBaseY(h, heroActive) +
      (heroActive ? m.topExtent : Math.max(0, m.topExtent - 14));
    if (alertActive && m.x + alertHalfW > alertLeft && m.x - alertHalfW < alertRight) {
      if (m.y < alertSafeY) {
        m.y = alertSafeY;
      }
    }

    // 3. Inset Top-Left optical micro-line & Top-Right corner micro-strip + Active Tier 2 Pilot Insight Rail guard
    const topLeftInsetY = Math.max(56, Math.round(h * 0.078));
    const entry = this.lastDirVis && this.lastDirStage === 'hero' && this.lastDirCat === 'WORLD ENTRY';
    const topLeftRight = entry
      ? Math.max(92, w * 0.086) + Math.min(360, w * 0.34) + 12
      : Math.min(440, Math.max(92, w * 0.086) + Math.min(318, w * 0.27) + 12);
    const topLeftBottom =
      topLeftInsetY + (entry ? 108 : 0) +
      (this.submersionStripEl.hidden ? 56 : 94) +
      (this.lastOrbitalVis ? 18 : 0) +
      (this.lastSpaceCuesVis ? 56 : 0);
    if (m.x - m.halfW * 0.65 < topLeftRight && m.y - m.topExtent < topLeftBottom) {
      m.y = Math.max(m.y, topLeftBottom + m.topExtent + 6);
    }
    const topRightPadX = Math.max(36, w * 0.032);
    const topRightLeft = this.lastInsVis
      ? w - topRightPadX - Math.min(286, w * 0.24) - 14
      : w - topRightPadX - 165;
    const topRightBottom = this.lastInsVis
      ? Math.max(106, Math.round(h * 0.135)) + 128
      : topLeftInsetY + (this.jevBadgeEl.hidden ? 30 : 52);
    if (m.x + m.halfW * 0.65 > topRightLeft && m.y - m.topExtent < topRightBottom) {
      m.y = Math.max(m.y, topRightBottom + m.topExtent + 6);
    }

    // 4. Inset Left IAS/Throttle/Boost optical rail & Right ALT/G/Perfusion optical rail in middle band [22%..72%]
    const midBandTop = h * 0.22;
    const midBandBot = h * 0.72;
    if (m.y + m.botExtent > midBandTop && m.y - m.topExtent < midBandBot) {
      const railOuterEdge = Math.max(54, w * 0.048) + 114;
      const leftSafeX = Math.min(w * 0.34, railOuterEdge + m.halfW);
      const rightSafeX = Math.max(w * 0.66, w - railOuterEdge - m.halfW);
      if (m.x < leftSafeX) {
        m.x = leftSafeX;
      } else if (m.x > rightSafeX) {
        m.x = rightSafeX;
      }
    }

    // 5. Canopy A-Pillar strut bands: keep full label width laterally clear of swept Tier 1/2/3 A-pillars
    //    Left strut band [14.5%..24.0%] & Right strut band [76.0%..85.5%] (zero-GC inline checks)
    const maxSafeHalf = Math.max(44, (w * 0.52 - 24) * 0.5);
    const pillarHalf = Math.min(m.halfW, maxSafeHalf);
    const inRailY = m.y + m.botExtent > midBandTop && m.y - m.topExtent < midBandBot;
    const leftBandL = w * 0.145;
    const leftBandR = w * 0.24;
    if (m.x + pillarHalf > leftBandL && m.x - pillarHalf < leftBandR) {
      const outCandidate = leftBandL - pillarHalf - 6;
      const canGoOut = !inRailY && m.x < leftBandL && outCandidate >= minEdgeX;
      m.x = clamp(canGoOut ? outCandidate : leftBandR + pillarHalf + 6, minEdgeX, maxEdgeX);
    }
    const rightBandL = w * 0.76;
    const rightBandR = w * 0.855;
    if (m.x + pillarHalf > rightBandL && m.x - pillarHalf < rightBandR) {
      const outCandidate = rightBandR + pillarHalf + 6;
      const canGoOut = !inRailY && m.x > rightBandR && outCandidate <= maxEdgeX;
      m.x = clamp(canGoOut ? outCandidate : rightBandL - pillarHalf - 6, minEdgeX, maxEdgeX);
    }

    // 6. Physical Cockpit Glareshield & Instrument Panel Exclusion (y <= 57% center, y <= 61% wings)
    const inCenterDashX = m.x > w * 0.16 && m.x < w * 0.84;
    const glareshieldMaxY = inCenterDashX
      ? Math.min(maxEdgeY, h * 0.57 - m.botExtent * 0.45)
      : Math.min(maxEdgeY, h * 0.61 - m.botExtent * 0.45);

    // Re-enforce Mirror & Active Alert Stack clearance after horizontal rail push
    if (m.x + m.halfW * 0.55 > mirrorLeft && m.x - m.halfW * 0.55 < mirrorRight && m.y < mirrorSafeY) {
      m.y = mirrorSafeY;
    }
    if (
      alertActive &&
      m.x + alertHalfW > alertLeft &&
      m.x - alertHalfW < alertRight &&
      (m.y < alertSafeY || alertSafeY > glareshieldMaxY)
    ) {
      if (alertSafeY <= glareshieldMaxY) {
        m.y = alertSafeY;
      } else {
        // Ultra-short viewport fallback: clear alert stack laterally
        const pushRight = m.x >= w * 0.5;
        m.x = clamp(
          pushRight ? alertRight + alertHalfW + 6 : alertLeft - alertHalfW - 6,
          minEdgeX,
          maxEdgeX
        );
      }
    }

    // 7. Center boresight crosshair & H/L harmony arcs exclusion zone (halfBoxW = 118, halfBoxH = 62)
    const cx = w * 0.5;
    const cy = h * 0.5;
    const boreHalfW = 118;
    const boreHalfH = 62;
    if (
      m.x + m.halfW > cx - boreHalfW &&
      m.x - m.halfW < cx + boreHalfW &&
      m.y + m.botExtent > cy - boreHalfH &&
      m.y - m.topExtent < cy + boreHalfH
    ) {
      const aboveY = cy - boreHalfH - m.botExtent - 4;
      const belowY = cy + boreHalfH + m.topExtent + 4;
      const minCenterY = Math.max(minEdgeY, alertActive ? alertSafeY : mirrorSafeY);
      const canGoAbove = aboveY >= minCenterY;
      const canGoBelow = belowY <= glareshieldMaxY;
      if (m.y < cy && canGoAbove) {
        m.y = aboveY;
      } else if (m.y >= cy && canGoBelow) {
        m.y = belowY;
      } else if (canGoAbove) {
        m.y = aboveY;
      } else if (canGoBelow) {
        m.y = belowY;
      } else {
        // Ultra-short viewport or active hero banner squeezing vertical space: push laterally clear of reticle
        const latLeft = cx - boreHalfW - m.halfW - 6;
        const latRight = cx + boreHalfW + m.halfW + 6;
        const leftClear = latLeft - pillarHalf >= leftBandR;
        const rightClear = latRight + pillarHalf <= rightBandL;
        const pickRight = m.x >= cx ? rightClear || !leftClear : !leftClear && rightClear;
        m.x = clamp(pickRight ? latRight : latLeft, minEdgeX, maxEdgeX);
      }
    }

    m.y = clamp(m.y, minEdgeY, Math.max(minEdgeY + 40, glareshieldMaxY));
  }

  private hideMarkerPoolFrom(startIdx: number): void {
    for (let i = startIdx; i < MARKER_POOL_SIZE; i++) {
      const slot = this.markerPool[i];
      if (slot.visible) {
        slot.visible = false;
        slot.rootEl.style.display = 'none';
      }
    }
  }

  private renderTargetMarkers(
    sim: FluidSimEngine,
    renderer: WorldRenderer,
    player: { id: string; pos: { x: number; y: number; z: number }; lockedTargetId: string | null; lockProgress: number },
    crew: boolean
  ): void {
    if (sim.encounter.hudDisabledPureFlow) {
      this.hideMarkerPoolFrom(0);
      return;
    }

    const domEl = renderer.renderer?.domElement;
    const w = (domEl && domEl.clientWidth > 0 ? domEl.clientWidth : window.innerWidth) || 1280;
    const h = (domEl && domEl.clientHeight > 0 ? domEl.clientHeight : window.innerHeight) || 800;
    const pad = 42;

    let count = 0;

    // 1. Rival optical vector diamond brackets
    const enemies = sim.getEnemies();
    for (let eIdx = 0; eIdx < enemies.length && count < MARKER_POOL_SIZE; eIdx++) {
      const enemy = enemies[eIdx];
      if (enemy.decohered) continue;
      const dist = Math.round(vLen(vSub(enemy.pos, player.pos)));
      const proj = renderer.projectWorldToScreen(enemy.pos);
      const isLocked = player.lockedTargetId === enemy.id;
      const onScreen =
        proj.inFront && proj.x > pad && proj.x < w - pad && proj.y > pad && proj.y < h - pad;

      let mx = proj.x;
      let my = proj.y;
      if (!onScreen) {
        let dx = proj.x - w * 0.5;
        let dy = proj.y - h * 0.5;
        if (!proj.inFront) {
          dx = -dx;
          dy = -dy;
        }
        const angle = Math.atan2(dy, dx);
        mx = clamp(w * 0.5 + Math.cos(angle) * (w * 0.42), pad, w - pad);
        my = clamp(h * 0.5 + Math.sin(angle) * (h * 0.4), pad, h - pad);
      }

      const hpPct = Math.round((enemy.harmony / enemy.maxHarmony) * 100);
      const enemyTitle = enemy.name.toUpperCase();
      const stallTag = enemy.aero.isStalled ? ' [STL]' : '';
      const secondaryText = `${dist}M • ${hpPct}%${stallTag}`;
      const maxLabelChars = Math.max(enemyTitle.length, secondaryText.length);
      const estHalfW = clamp(Math.max(54, maxLabelChars * 4.0 + 16), 54, 118);

      const d = this.markerDescriptors[count++];
      d.priority = isLocked ? 260 : 210;
      d.origY = my;
      d.origX = mx;
      d.x = mx;
      d.y = my;
      d.halfW = estHalfW;
      d.topExtent = 14;
      d.botExtent = 44;
      d.rootClass = `target-diamond${isLocked ? ' locked' : ''}${onScreen ? '' : ' offscreen'}`;
      d.shapeClass = 'diamond-box';
      d.shapeVisible = true;
      d.metaClass = 'diamond-meta';
      d.primaryClass = '';
      d.secondaryClass = '';
      d.secondaryVisible = true;
      d.primaryText = enemyTitle;
      d.secondaryText = secondaryText;
      d.scale = 1;
      d.opacity = 1;
    }

    // 2. Next calibration ring optical vector cue (Act 00 — ZERO opaque pill!)
    const ringsList = sim.encounter.calibrationRings;
    let nextRing: (typeof ringsList)[number] | undefined;
    for (let i = 0; i < ringsList.length; i++) {
      if (!ringsList[i].passed) {
        nextRing = ringsList[i];
        break;
      }
    }
    if (nextRing && count < MARKER_POOL_SIZE) {
      const dist = Math.round(vLen(vSub(nextRing.pos, player.pos)));
      const proj = renderer.projectWorldToScreen(nextRing.pos);
      const onScreen =
        proj.inFront && proj.x > pad && proj.x < w - pad && proj.y > pad && proj.y < h - pad;
      let mx = proj.x;
      let my = proj.y;
      if (!onScreen) {
        let dx = proj.x - w * 0.5;
        let dy = proj.y - h * 0.5;
        if (!proj.inFront) {
          dx = -dx;
          dy = -dy;
        }
        const angle = Math.atan2(dy, dx);
        mx = clamp(w * 0.5 + Math.cos(angle) * (w * 0.42), pad, w - pad);
        my = clamp(h * 0.5 + Math.sin(angle) * (h * 0.4), pad, h - pad);
      }
      const shortLabel = onScreen ? `⌜ ${dist}M ⌝` : `${nextRing.label.split('//')[0].trim()} • ${dist}M`;
      const estHalfW = clamp(Math.max(38, shortLabel.length * 3.8 + 12), 38, 92);

      const d = this.markerDescriptors[count++];
      d.priority = 300;
      d.origY = my;
      d.origX = mx;
      d.x = mx;
      d.y = my;
      d.halfW = estHalfW;
      d.topExtent = onScreen ? 48 : 14;
      d.botExtent = onScreen ? 14 : 34;
      d.rootClass = `target-diamond ring-marker ${onScreen ? 'ring-clean' : 'offscreen'}`;
      d.shapeClass = 'diamond-box';
      d.shapeVisible = !onScreen;
      d.metaClass = onScreen ? 'diamond-meta ring-top-tag' : 'diamond-meta';
      d.primaryClass = '';
      d.secondaryClass = '';
      d.secondaryVisible = false;
      d.primaryText = shortLabel;
      d.secondaryText = '';
      d.scale = 1;
      d.opacity = 1;
    }

    // 3. Orbiting Planetoid Gravity-Well Optical Cueing Brackets (ZERO dark boxes!)
    const gravBodies =
      (sim as FluidSimEngine & { gravity?: { bodies?: OrbitingBodyRuntime[] } }).gravity?.bodies ?? [];
    for (let bIdx = 0; bIdx < gravBodies.length && count < MARKER_POOL_SIZE; bIdx++) {
      const body = gravBodies[bIdx];
      const centerDist = vLen(vSub(body.pos, player.pos));
      const surfaceDist = Math.max(0, Math.round(centerDist - (body.radius ?? 0)));
      // The bracket reports this moon's contribution in percent of one
      // standard g. Never suggest an assist outside its Hill envelope.
      const bodyPull = bodyPullAtDistance(body, centerDist) / STANDARD_GRAVITY;
      const pullPct = Math.round(bodyPull * 100);
      const isNearby = surfaceDist < 950 || bodyPull > 0.08;

      const proj = renderer.projectWorldToScreen(body.pos);
      const onScreen =
        proj.inFront && proj.x > pad && proj.x < w - pad && proj.y > pad && proj.y < h - pad;
      if (!onScreen && !isNearby) continue;

      let mx = proj.x;
      let my = proj.y;
      if (!onScreen) {
        let dx = proj.x - w * 0.5;
        let dy = proj.y - h * 0.5;
        if (!proj.inFront) {
          dx = -dx;
          dy = -dy;
        }
        const angle = Math.atan2(dy, dx);
        mx = clamp(w * 0.5 + Math.cos(angle) * (w * 0.42), pad, w - pad);
        my = clamp(h * 0.5 + Math.sin(angle) * (h * 0.4), pad, h - pad);
      }

      const inPeriapsis =
        centerDist > (body.radius ?? 0) &&
        centerDist <= (body.periapsisShellRadius ?? body.radius * 2.2);
      const slingshotReady = !sim.getPlayer()?.flight?.chorus && (inPeriapsis || bodyPull > 0.22);
      const markerOpacity = slingshotReady
        ? 0.96
        : isNearby
        ? 0.88
        : surfaceDist > 1100
        ? 0.74
        : clamp(0.92 - ((surfaceDist - 950) / 150) * 0.18, 0.74, 0.92);
      const proximityScale = inPeriapsis ? 1.06 : slingshotReady ? 1.02 : isNearby ? 0.98 : 0.84;
      const markerScale = this.hasCenteredDirective()
        ? Math.min(.94, proximityScale) : proximityScale;
      const pullTag = isNearby && pullPct >= 2 ? ` • ${pullPct}%G` : '';
      const titleText = `${body.name.toUpperCase()} • ${surfaceDist}M${pullTag}`;
      const labelChars = Math.max(titleText.length, slingshotReady ? 24 : 0);
      const estHalfW = clamp(Math.max(76, labelChars * 4.0 + 18) * markerScale, 76, 126);

      const d = this.markerDescriptors[count++];
      const outDirX = mx >= w * 0.5 ? 1 : -1;
      const leaderOutX = onScreen ? outDirX * Math.round(14 * markerScale) : 0;
      const leaderUpY = Math.round(18 * markerScale);
      const adjMx = clamp(mx + leaderOutX, pad, w - pad);
      const adjMy = clamp(my - leaderUpY, pad, h - pad);
      d.priority = slingshotReady ? 175 : isNearby ? 130 : 85;
      d.origY = adjMy;
      d.origX = adjMx;
      d.x = adjMx;
      d.y = adjMy;
      d.halfW = estHalfW;
      d.topExtent = (slingshotReady ? 54 : 42) * markerScale;
      d.botExtent = 18 * markerScale;
      d.rootClass = `grav-well-marker${inPeriapsis ? ' in-periapsis' : ''}${
        slingshotReady ? ' slingshot-ready' : ''
      } ${isNearby ? 'nearby' : 'distant'}${onScreen ? '' : ' offscreen'}`;
      d.shapeClass = 'grav-well-ring';
      d.shapeVisible = true;
      d.metaClass = 'grav-well-meta';
      d.primaryClass = 'grav-well-title';
      d.secondaryClass = 'grav-well-cue';
      d.secondaryVisible = slingshotReady;
      d.primaryText = titleText;
      d.secondaryText = slingshotReady ? '▲ SLINGSHOT • FULL THR ▲' : '';
      d.scale = markerScale;
      d.opacity = markerOpacity;
    }

    // 4. Enforce zero-collision screen-space exclusion zones (Mirror/Compass, Optical Rails, Cockpit Glareshield)
    // Keep the top of the marker below the same strip as the ladder.
    // Reserve the space even when a bearing replaces a steering call.
    const baseMirrorY = pitchLadderTop(w, h, crew) + (crew ? 16 : 0);
    for (let i = 0; i < count; i++) {
      this.applyMarkerExclusionZones(this.markerDescriptors[i], w, h, baseMirrorY);
    }

    // 5. In-place insertion sort of active marker descriptors by priority desc, origY asc, origX asc (zero array alloc!)
    for (let i = 1; i < count; i++) {
      const cur = this.markerDescriptors[i];
      let j = i - 1;
      while (j >= 0) {
        const prev = this.markerDescriptors[j];
        const cmp =
          cur.priority - prev.priority || prev.origY - cur.origY || prev.origX - cur.origX;
        if (cmp <= 0) break;
        this.markerDescriptors[j + 1] = prev;
        j--;
      }
      this.markerDescriptors[j + 1] = cur;
    }

    // 6. Deterministic 2D AABB de-overlap pass (synced 1:1 with applyMarkerExclusionZones, zero-alloc!)
    const mirrorLeft = w * 0.26;
    const mirrorRight = w * 0.74;
    const heroActive = this.hasCenteredDirective();
    const alertActive = this.isAlertStackVisible() || heroActive;
    const alertLeft = heroActive ? w * 0.20 : w * 0.24;
    const alertRight = heroActive ? w * 0.80 : w * 0.76;
    const baseMinY = Math.max(56, Math.round(h * 0.076));
    const baseAlertY = this.getAlertFloorBaseY(h, heroActive);
    const padX = 12;
    const padY = 10;
    for (let pass = 0; pass < 10; pass++) {
      let moved = false;
      for (let i = 0; i < count; i++) {
        const a = this.markerDescriptors[i];
        for (let j = i + 1; j < count; j++) {
          const b = this.markerDescriptors[j];
          const horizThresh = a.halfW + b.halfW + padX;
          const dx = b.x - a.x;
          if (Math.abs(dx) >= horizThresh) continue;

          const dy = b.y - a.y;
          const sepDown = a.botExtent + b.topExtent + padY;
          const sepUp = b.botExtent + a.topExtent + padY;
          const reqVertSep = dy >= 0 ? sepDown : sepUp;
          if (Math.abs(dy) >= reqVertSep) continue;

          const maxEdgeY = Math.max(
            baseMinY + b.topExtent + 40,
            Math.min(h - 108 - b.botExtent, h * 0.57 - b.botExtent * 0.45)
          );
          const inMirrorX =
            b.x + b.halfW * 0.55 > mirrorLeft && b.x - b.halfW * 0.55 < mirrorRight;
          const bAlertHalfW = heroActive ? b.halfW : b.halfW * 0.6;
          const inAlertX =
            alertActive && b.x + bAlertHalfW > alertLeft && b.x - bAlertHalfW < alertRight;
          let floorY = baseMinY + b.topExtent;
          if (inMirrorX) {
            floorY = Math.max(floorY, baseMirrorY + Math.max(0, b.topExtent - 16));
          }
          if (inAlertX) {
            floorY = Math.max(
              floorY,
              baseAlertY + (heroActive ? b.topExtent : Math.max(0, b.topExtent - 14))
            );
          }

          const origBx = b.x;
          const origBy = b.y;
          let bestX = origBx;
          let bestY = origBy;
          let bestCost = Infinity;

          // Candidate 0: push down below `a`
          const downY = a.y + sepDown;
          if (downY <= maxEdgeY) {
            b.x = origBx;
            b.y = downY;
            this.applyMarkerExclusionZones(b, w, h, baseMirrorY);
            const clearY = Math.abs(b.y - a.y) >= (b.y >= a.y ? sepDown : sepUp);
            const clearX = Math.abs(b.x - a.x) >= horizThresh;
            if (clearX || clearY) {
              const cost = Math.hypot(b.x - b.origX, b.y - b.origY);
              if (cost < bestCost) {
                bestCost = cost;
                bestX = b.x;
                bestY = b.y;
              }
            }
          }

          // Candidate 1: push up above `a`
          const upY = a.y - sepUp;
          if (upY >= floorY) {
            b.x = origBx;
            b.y = upY;
            this.applyMarkerExclusionZones(b, w, h, baseMirrorY);
            const clearY = Math.abs(b.y - a.y) >= (b.y >= a.y ? sepDown : sepUp);
            const clearX = Math.abs(b.x - a.x) >= horizThresh;
            if (clearX || clearY) {
              const cost = Math.hypot(b.x - b.origX, b.y - b.origY) + (dy >= 0 ? 12 : 0);
              if (cost < bestCost) {
                bestCost = cost;
                bestX = b.x;
                bestY = b.y;
              }
            }
          }

          // Candidate 2: shift fully right past `a`
          b.x = a.x + horizThresh + 2;
          b.y = origBy;
          this.applyMarkerExclusionZones(b, w, h, baseMirrorY);
          if (
            Math.abs(b.x - a.x) >= horizThresh ||
            Math.abs(b.y - a.y) >= (b.y >= a.y ? sepDown : sepUp)
          ) {
            const cost = Math.hypot(b.x - b.origX, b.y - b.origY) + 8;
            if (cost < bestCost) {
              bestCost = cost;
              bestX = b.x;
              bestY = b.y;
            }
          }

          // Candidate 3: shift fully left past `a`
          b.x = a.x - horizThresh - 2;
          b.y = origBy;
          this.applyMarkerExclusionZones(b, w, h, baseMirrorY);
          if (
            Math.abs(b.x - a.x) >= horizThresh ||
            Math.abs(b.y - a.y) >= (b.y >= a.y ? sepDown : sepUp)
          ) {
            const cost = Math.hypot(b.x - b.origX, b.y - b.origY) + 8;
            if (cost < bestCost) {
              bestCost = cost;
              bestX = b.x;
              bestY = b.y;
            }
          }

          if (bestCost < Infinity) {
            b.x = bestX;
            b.y = bestY;
            moved ||= bestX !== origBx || bestY !== origBy;
          } else {
            // Absolute fallback when corner-clamped: stack below/above without re-clamping X onto `a`
            b.x = origBx;
            b.y = clamp(dy < 0 ? upY : downY, floorY, maxEdgeY);
            moved ||= b.y !== origBy;
          }
        }
      }
      if (!moved) break;
    }

    // A binary pair can share the same narrow opening between an entry card,
    // the centre sight and a canopy pillar. Keep both names and distances on
    // their actual side of the sight, with one slingshot cue per eligible body.
    for (let i = 0; i < count; i++) {
      const a = this.markerDescriptors[i];
      if (a.metaClass !== 'grav-well-meta' || !a.shapeVisible) continue;
      for (let j = i + 1; j < count; j++) {
        const b = this.markerDescriptors[j];
        if (b.metaClass !== 'grav-well-meta' || !b.shapeVisible ||
            Math.abs(a.x - b.x) >= a.halfW + b.halfW ||
            a.y - a.topExtent >= b.y + b.botExtent ||
            b.y - b.topExtent >= a.y + a.botExtent) continue;
        const floor = Math.max(baseMinY, baseMirrorY, alertActive ? baseAlertY : 0);
        const bottom = h * .58;
        const ah = a.secondaryVisible ? 30 : 18;
        const bh = b.secondaryVisible ? 30 : 18;
        const scale = clamp((bottom - floor - 3) / (ah + bh), .76, 1);
        a.scale = b.scale = scale;
        a.shapeVisible = b.shapeVisible = false;
        a.topExtent = a.botExtent = ah * scale * .5;
        b.topExtent = b.botExtent = bh * scale * .5;
        const height = (ah + bh) * scale + 3;
        const top = Math.max(floor, Math.min(bottom - height, a.y - height * .5));
        b.x = a.x;
        a.y = top + a.topExtent;
        b.y = top + height - b.botExtent;
        break;
      }
    }

    // 7. Commit active descriptors into pre-allocated 16-slot DOM pool (ZERO innerHTML or DOM creation!)
    for (let i = 0; i < count; i++) {
      const d = this.markerDescriptors[i];
      const slot = this.markerPool[i];

      if (!slot.visible) {
        slot.visible = true;
        slot.rootEl.style.display = '';
      }
      if (slot.rootClass !== d.rootClass) {
        slot.rootClass = d.rootClass;
        slot.rootEl.className = d.rootClass;
      }

      const transformStr =
        d.scale !== 1
          ? `translate3d(${d.x.toFixed(0)}px, ${d.y.toFixed(0)}px, 0) scale(${d.scale.toFixed(2)})`
          : `translate3d(${d.x.toFixed(0)}px, ${d.y.toFixed(0)}px, 0)`;
      if (slot.transformStr !== transformStr) {
        slot.transformStr = transformStr;
        slot.rootEl.style.transform = transformStr;
      }

      const opacityStr = d.opacity < 0.999 ? d.opacity.toFixed(2) : '';
      if (slot.opacityStr !== opacityStr) {
        slot.opacityStr = opacityStr;
        slot.rootEl.style.opacity = opacityStr;
      }

      if (slot.shapeVisible !== d.shapeVisible) {
        slot.shapeVisible = d.shapeVisible;
        slot.shapeEl.style.display = d.shapeVisible ? '' : 'none';
      }
      if (d.shapeVisible && slot.shapeClass !== d.shapeClass) {
        slot.shapeClass = d.shapeClass;
        slot.shapeEl.className = d.shapeClass;
      }

      if (slot.metaClass !== d.metaClass) {
        slot.metaClass = d.metaClass;
        slot.metaEl.className = d.metaClass;
      }
      const isGravWell = d.rootClass.startsWith('grav-well-marker');
      const stacked = isGravWell && !d.shapeVisible;
      const gwFlag = stacked ? 'pair' : isGravWell ? '1' : '';
      if (slot.metaEl.dataset.gw !== gwFlag) {
        slot.metaEl.dataset.gw = gwFlag;
        if (isGravWell) {
          slot.metaEl.style.top = stacked ? '50%' : '-8px';
          slot.metaEl.style.transform = stacked ? 'translate(-50%, -50%)' : 'translate(-50%, -100%)';
          slot.metaEl.style.background = 'rgba(4, 8, 14, 0.78)';
          slot.metaEl.style.borderColor = 'rgba(255, 202, 88, 0.42)';
          slot.metaEl.style.boxShadow =
            '0 2px 8px rgba(0, 0, 0, 0.72), 0 0 10px rgba(4, 8, 14, 0.65)';
          slot.metaEl.style.textShadow =
            '0 1px 2px rgba(0, 0, 0, 0.96), 0 0 6px rgba(0, 0, 0, 0.85)';
          slot.metaEl.style.backdropFilter = 'blur(3px)';
        } else {
          slot.metaEl.style.top = '';
          slot.metaEl.style.transform = '';
          slot.metaEl.style.background = '';
          slot.metaEl.style.borderColor = '';
          slot.metaEl.style.boxShadow = '';
          slot.metaEl.style.textShadow = '';
          slot.metaEl.style.backdropFilter = '';
        }
      }

      if (slot.primaryClass !== d.primaryClass) {
        slot.primaryClass = d.primaryClass;
        slot.primarySpan.className = d.primaryClass;
      }
      if (slot.primaryText !== d.primaryText) {
        slot.primaryText = d.primaryText;
        slot.primarySpan.textContent = d.primaryText;
      }

      if (slot.secondaryVisible !== d.secondaryVisible) {
        slot.secondaryVisible = d.secondaryVisible;
        slot.secondarySpan.style.display = d.secondaryVisible ? '' : 'none';
      }
      if (d.secondaryVisible) {
        if (slot.secondaryClass !== d.secondaryClass) {
          slot.secondaryClass = d.secondaryClass;
          slot.secondarySpan.className = d.secondaryClass;
        }
        if (slot.secondaryText !== d.secondaryText) {
          slot.secondaryText = d.secondaryText;
          slot.secondarySpan.textContent = d.secondaryText;
        }
      }
    }

    this.hideMarkerPoolFrom(count);
  }
}

export { FlightHud as HudOverlay };
