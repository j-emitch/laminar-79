import { crewTitle } from '../hud/crewTitle';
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
import type { FlightState } from '../sim/flightMastery';
import type { FluidSimEngine } from '../sim/engine';
import { bodyAxes, clamp, vLen, vNorm, vSub } from '../sim/math';
import type { OrbitingBodyRuntime, SimSignals } from '../sim/types';
import type { WorldRenderer } from './worldRenderer';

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
  orrery_lab: 'TRAVERSE',
};

const CLIMATE_HUD_TAG: Record<string, string> = {
  alpine_mountains: 'ALPINE',
  tropical_jungle: 'RAINFOREST',
  open_ocean: 'OCEAN',
  arid_desert: 'DESERT',
  grand_traverse: 'TRAVERSE',
};

// Biome-aware Venturi HMD cue phrasing (keyed by climate id; terrain biomes resolve via their climate tag)
const VENTURI_CUE_BY_CLIMATE: Record<string, string> = {
  tropical_jungle: 'HMD // KARST VENTURI SURGE',
  alpine_mountains: 'HMD // ALPINE VENTURI SURGE',
  open_ocean: 'HMD // ARCH VENTURI SURGE',
  arid_desert: 'HMD // ERG VENTURI SURGE',
};
const VENTURI_CUE_BY_TAG: Record<string, string> = {
  RAINFOREST: VENTURI_CUE_BY_CLIMATE.tropical_jungle,
  ALPINE: VENTURI_CUE_BY_CLIMATE.alpine_mountains,
  OCEAN: VENTURI_CUE_BY_CLIMATE.open_ocean,
  DESERT: VENTURI_CUE_BY_CLIMATE.arid_desert,
};
const VENTURI_CUE_FALLBACK = 'HMD // RIDGE VENTURI SURGE';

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
  private readonly speedEl: HTMLElement;
  private readonly speedLabel: HTMLElement;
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
  private initialRivalCount = 0;
  private lastDirStage = '';
  private lastDirTone = '';
  private lastDirVis = false;
  private lastDirSuppressed = false;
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
  private lastSpeed = '';
  private lastSpeedInfo = '';
  private lastThrSpoolQ = -1;
  private lastThrLeverQ = -1;
  private lastThrChip = '';
  private lastBoostPct = -1;
  private lastBoostChip = '';
  private lastAoa10 = -9999;
  private lastTrimPct = -9999;
  private lastSasChip = '';
  private lastGravChip = '';
  private lastAltM = -99999;
  private lastAglM = -99999;
  private lastG10 = -9999;
  private lastGZone = '';
  private lastPerfPct = -1;
  private lastFlowPct = -1;
  private lastChainText = '';
  private lastHazardKind = '';
  private lastHazardPrimary = '';
  private lastHazardSub = '';
  private lastCueText = '';
  private lastCueTone = '';

  private readonly radio = new RadioCaption();
  private receiving = false;
  private hoverAvailable = false;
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

  constructor(root: HTMLElement) {
    this.root = root;
    // Port arc (Harmony): bottom-left (235°) to top-left (125°) — wait: in SVG +Y is down!
    // Left side spans from 125° (lower-left) clockwise to 235° (upper-left)
    const harmonyPath = polarArcPath(RETICLE_ARC_R, 125, 235);
    // Starboard arc (Lock / Beat): bottom-right (55°) counter-clockwise to top-right (-55°)
    const lockPath = polarArcPath(RETICLE_ARC_R, 55, -55);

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
      </div>

      <!-- Top-Right Pure Optical JEV LIVE Micro-Tag (only when configured) -->
      <div class="hud-top-right hud-hideable">
        <div class="jev-badge" id="hud-jev-badge" hidden></div>
      </div>

      <!-- Left Optical Visor Rail (Pure Fighter-Jet Vector Bracket + Persistent Throttle & Boost Bar) -->
      <div class="hud-left-tape hud-hideable">
        <div class="optical-row">
          <span id="hud-speed-label" class="tape-label">IAS</span>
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

      <!-- Right Optical Visor Rail (Altitude, Two-Stage High-G & Perfusion Bar, Flow Momentum Chain) -->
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
        <div class="optical-row optical-compact">
          <span class="tape-mini-val" id="hud-flow">72%</span>
          <span class="tape-label">FLOW</span>
        </div>
        <div class="tape-chain-chip" id="hud-chain-chip" hidden></div>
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
    `;

    this.vignetteEl = root.querySelector('#hud-vignette')!;
    this.targetMarkersEl = root.querySelector('#hud-targets')!;
    this.canopySvgEl = root.querySelector('#hud-canopy-svg')!;
    this.ladderGroupEl = root.querySelector('#hud-ladder-group')!;
    this.reticleGroupEl = root.querySelector('#hud-reticle-group')!;
    this.beatTicksEl = root.querySelector('#hud-beat-ticks')!;
    this.harmonyArcEl = root.querySelector('#hud-harmony-arc')!;
    this.lockArcEl = root.querySelector('#hud-lock-arc')!;
    this.boresightEl = root.querySelector('#hud-boresight')!;
    this.fpmEl = root.querySelector('#hud-fpm')!;
    this.aftEl = root.querySelector('#hud-fpm-aft')!;
    this.aoaTetherEl = root.querySelector('#hud-aoa-tether')!;
    this.speedEl = root.querySelector('#hud-speed')!;
    this.speedLabel = root.querySelector('#hud-speed-label')!;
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
    this.initialRivalCount = seed.rivalCount;
    this.lastDirStage = '';
    this.lastDirTone = '';
    this.lastDirVis = false;
    this.lastDirSuppressed = false;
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
  }

  public transmissionLine(flight?: Readonly<FlightState>) {
    return this.radio.transmissionLine(flight);
  }

  public showRadioBark(text: string, durationSec = 5.2, squelch = true, source?: Readonly<FlightState>): void {
    if (source && !this.bearingSource && isTransmission(source.chorus, text)) {
      this.radio.transmit(source, text, durationSec);
      return;
    }
    this.radio.tune(instructorTemplate(text), durationSec, squelch);
  }

  public showRequestedReport(text: string, durationSec: number, squelch = true, source?: Readonly<FlightState>): void {
    this.radio.tune(text, durationSec, squelch, true, source);
  }

  public canShowHover(): boolean {
    return this.hoverAvailable;
  }

  public cockpitReport(flight?: Readonly<FlightState>) {
    return this.radio.cockpitReport(flight);
  }

  public isRadioRxActive(): boolean {
    return this.receiving && (this.radio.squelch || !!this.bearingSource);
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
    this.root.classList.toggle('pure-flow-hud-off', sim.encounter.hudDisabledPureFlow);
    this.root.classList.toggle('crew-flight', !!player.flight?.chorus);

    // Subtle peripheral stall-margin / soar visor edge tint (never dims or boxes the scenery)
    const danger = air ? clamp((0.5 - player.aero.stallMargin) / 0.5, 0, 1) : 0;
    const soarGlow = clamp(player.aero.soarBoostPulse, 0, 1);
    if (danger > 0.12) {
      this.vignetteEl.style.boxShadow = `inset 0 0 ${Math.round(70 + danger * 95)}px rgba(255, 62, 130, ${(
        danger * 0.36
      ).toFixed(2)})`;
    } else if (soarGlow > 0.12) {
      this.vignetteEl.style.boxShadow = `inset 0 0 80px rgba(255, 209, 102, ${(soarGlow * 0.24).toFixed(2)})`;
    } else {
      this.vignetteEl.style.boxShadow = 'none';
    }

    // Update Canopy Glass Pitch Ladder, Boresight, FPM, and Integrated Circular Harmony/Lock Arcs
    this.updateCanopyGlass(renderer, player, signals, dt, air, !!player.flight?.chorus);

    // Left Optical Rail: Pitot-Lagged IAS, Mach, Persistent Throttle Quadrant, Laminar Boost Bar, AoA, Trim, Law & Gravity
    const iasMs = player.aero.indicatedAirspeedMs ?? player.aero.airspeed;
    const pitotIced = (player.aero.pitotIcingFactor ?? 0) > 0.25;
    const through = panel.throughWater;
    const label = through === null ? 'IAS' : 'WTR';
    if (this.speedLabel.textContent !== label) this.speedLabel.textContent = label;
    const speed = through === null ? String(Math.round(iasMs * 1.94384)) : through.toFixed(1);
    if (speed !== this.lastSpeed) this.speedEl.textContent = this.lastSpeed = speed;
    this.speedEl.classList.toggle('warn-amber', !wet && pitotIced);
    this.speedEl.classList.toggle('warn-crimson', panel.tooFast);

    const mach = player.aero.machNumber ?? iasMs / 340.3;
    const info = through === null ? 'M ' + clamp(Number.isFinite(mach) ? mach : 0, 0, 9.99).toFixed(2)
      : panel.couplingLimit === null ? 'M/S' : 'TOW <' + panel.couplingLimit + ' M/S';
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
    this.thrustChipEl.classList.toggle('glide', isGliding);
    this.thrustChipEl.classList.toggle('overdrive', !isGliding && thrLever > 0.85);

    const thrSpoolQ = Math.round(thrSpool * 200); // 0.5% resolution
    if (thrSpoolQ !== this.lastThrSpoolQ) {
      this.lastThrSpoolQ = thrSpoolQ;
      this.thrSpoolEl.style.width = `${(thrSpoolQ * 0.5).toFixed(1)}%`;
    }
    this.thrSpoolEl.classList.toggle('max-power', thrSpool > 0.85);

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
    this.boostFillEl.classList.toggle('overheat', boostOverheated);
    this.boostFillEl.classList.toggle('burning', boostActive && !boostOverheated);
    this.boostFillEl.classList.toggle('whip-ready', (whipPrimed || whipPulse > 0.2) && !boostOverheated);
    this.boostFillEl.classList.toggle('harvesting', harvestRate > 0.25 && !boostActive && !boostOverheated);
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
    this.boostChipEl.classList.toggle('warn-crimson', boostOverheated);
    this.boostChipEl.classList.toggle(
      'warn-amber',
      !boostOverheated && (boostActive || whipPrimed || whipPulse > 0.2)
    );

    const aoa10 = Math.round(((player.aero.alpha * 180) / Math.PI) * 10);
    if (aoa10 !== this.lastAoa10) {
      this.lastAoa10 = aoa10;
      const aoaVal = aoa10 / 10;
      this.aoaEl.textContent = `${aoaVal >= 0 ? '+' : ''}${aoaVal.toFixed(1)}°`;
    }
    this.aoaEl.classList.toggle('warn-crimson', stalled);

    const trimPct = Math.round((player.controls.trimPitch ?? 0) * 100);
    if (trimPct !== this.lastTrimPct) {
      this.lastTrimPct = trimPct;
      this.trimValEl.textContent = `${trimPct > 0 ? '+' : ''}${trimPct}%`;
      const trimLeft = clamp(50 + (player.controls.trimPitch ?? 0) * 46, 4, 96);
      this.trimPipEl.style.left = `${trimLeft.toFixed(1)}%`;
    }
    this.trimPipEl.classList.toggle('active-trim', player.controls.trimRateDir !== 0);
    this.trimTrackEl.classList.toggle('focus-pulse', signals.tutorialFocus === 'trim');

    const lawMode =
      player.controls.flightLaw ?? (player.controls.governorActive ? 'SAS' : 'DIRECT');
    const lawShort = lawMode === 'TRIM_HOLD' ? 'HLD' : lawMode === 'SAS' ? 'SAS' : 'DIR';
    const antiIceTag = player.controls.antiIceEnabled ? '·ICE' : '';
    const sasStr =
      player.tier === 'sol_drifter'
        ? `${lawShort}${antiIceTag}`
        : player.tier === 'velvet_saucer'
          ? lawMode === 'DIRECT'
            ? `COANDĂ${antiIceTag}`
            : `CND·${lawShort}${antiIceTag}`
          : lawMode === 'DIRECT'
            ? `MHD${antiIceTag}`
            : `MHD·${lawShort}${antiIceTag}`;
    if (sasStr !== this.lastSasChip) {
      this.lastSasChip = sasStr;
      this.sasChipEl.textContent = sasStr;
    }
    this.sasChipEl.classList.toggle('raw', lawMode === 'DIRECT');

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
    this.gravChipEl.classList.toggle(
      'well-pull',
      gravPull > 0.15 || slingshotPulse > 0.2 || oberthMultVal > 1.12
    );
    this.gravChipEl.classList.toggle('saddle-glow', tidalSaddleAmt > 0.28);

    // Right Optical Rail: ALT, AGL, Two-Stage High-G & Perfusion Bar, FLOW & Momentum/Binary Chain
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
    this.aglEl.classList.toggle('ground-effect', (inGroundEffect || panel.lowBed) && !terrainWarn);
    this.aglEl.classList.toggle('terrain-warn', terrainWarn);
    this.supportEl.hidden = !flight;
    if (flight) {
      const reserve = panel.reserve === null ? '—' : Math.round(panel.reserve * 100) + '%';
      const text = panel.rating + 'G • RSV ' + reserve;
      if (this.supportEl.textContent !== text) this.supportEl.textContent = text;
    }

    const glocRecovering = Boolean(player.aero.glocRecovering);
    const perfusion = clamp(player.aero.cerebralPerfusion ?? 1, 0, 1);
    const greyoutAmt = clamp(signals.playerGreyout ?? player.aero.greyoutFactor ?? 0, 0, 1);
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
    this.gLoadEl.classList.toggle('warn-amber', adrenalineG);
    this.gLoadEl.classList.toggle('warn-crimson', crimsonG);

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
    this.gZoneEl.classList.toggle('zone-gold', (adrenalineG || glocRecovering) && !crimsonG);
    this.gZoneEl.classList.toggle('zone-crimson', crimsonG);

    const perfPct = Math.round(perfusion * 100);
    if (perfPct !== this.lastPerfPct) {
      this.lastPerfPct = perfPct;
      this.perfFillEl.style.width = `${perfPct}%`;
    }
    this.perfFillEl.classList.toggle('perf-rush', adrenalineG && perfusion > 0.78);
    this.perfFillEl.classList.toggle('perf-amber', perfusion <= 0.78 && perfusion > 0.38);
    this.perfFillEl.classList.toggle('perf-crimson', perfusion <= 0.38 || glocActive);

    const flowPct = Math.round(player.aero.laminarFlowScore * 100);
    if (flowPct !== this.lastFlowPct) {
      this.lastFlowPct = flowPct;
      this.flowEl.textContent = `${flowPct}%`;
    }
    this.flowEl.classList.toggle('full-flow', Boolean(signals.playerFullFlow));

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
    const cleanPlanetName = rawPlanetName.split('//')[0].trim().toUpperCase();
    const biomeId =
      sim.encounter.terrainBiome ?? simWithWorld.terrain?.config?.biome ?? 'aurelia_mesa';
    const climateId =
      signals.climateId ?? player.aero.climateId ?? simWithWorld.climate?.config?.id ?? '';
    const climateLabel =
      CLIMATE_HUD_TAG[climateId] ??
      BIOME_HUD_SHORT[biomeId] ??
      biomeId.replace('_', ' ').toUpperCase();
    const rawTempC =
      signals.tempC ?? player.aero.tempC ?? simWithWorld.climate?.config?.seaLevelTempC ?? 8;
    const tempVal = Math.round(Number.isFinite(rawTempC) ? rawTempC : 8);
    const oatStr = `${tempVal >= 0 ? '+' : ''}${tempVal}°C`;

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

    const route = routeLabel(flight);
    if (flight?.chorus) {
      const crew = crewTitle(flight.chorus, flight.world, route);
      this.submersionStripEl.hidden = true;
      this.planetChipEl.textContent = `HDG ${hdgStr}° • ${cleanPlanetName} • ${oatStr} • ${localG.toFixed(2)}G`;
      this.objectiveEl.textContent = crew.title;
      this.missionMetaEl.textContent = crew.detail;
    } else if (sim.encounter.encounterId === 'calibration') {
      const stepNum = Math.min(calRings.length, doneCount + (nextGateIdx >= 0 ? 1 : 0));
      this.planetChipEl.textContent = `HDG ${hdgStr}° • ${cleanPlanetName} • ${oatStr} • ${localG.toFixed(2)}G`;
      const actTag = `ACT 00 ${stepNum}/${calRings.length}`;
      const objLabel =
        nextGateIdx >= 0
          ? nextGateLabel.replace(/^GATE\s*\d+\s*\/\/\s*/i, '').trim()
          : 'CALIBRATION COMPLETE';
      this.objectiveEl.textContent = objLabel ? `${actTag} • ${objLabel}` : actTag;
      this.missionMetaEl.textContent = `${climateLabel} • HON ${Math.round(sim.encounter.honorScore)} • RD ${dossier.readabilityPct}%`;

      this.submersionStripEl.hidden = false;
      const pipKey = `${doneCount}:${nextGateIdx}:${calRings.length}`;
      if (this.submersionPipsEl.dataset.key !== pipKey) {
        this.submersionPipsEl.dataset.key = pipKey;
        this.submersionPipsEl.innerHTML = calRings
          .map(
            (r, i) =>
              `<span class="sub-pip ${r.passed ? 'done' : i === nextGateIdx ? 'active' : ''}"></span>`
          )
          .join('');
      }
      this.submersionCueEl.hidden = true;
    } else {
      this.submersionStripEl.hidden = true;
      this.planetChipEl.textContent = `HDG ${hdgStr}° • ${cleanPlanetName} • ${oatStr} • ${localG.toFixed(2)}G`;
      this.objectiveEl.textContent =
        aliveRivalCount > 0
          ? `${sim.encounter.title} • ${aliveRivalCount} RIVAL${aliveRivalCount > 1 ? 'S' : ''}`
          : `${sim.encounter.title} • CLEAR`;
      this.missionMetaEl.textContent = `${climateLabel} • HON ${Math.round(sim.encounter.honorScore)} • RD ${dossier.readabilityPct}%`;
    }

    if (flight && !flight.chorus) {
      this.missionMetaEl.textContent = [flight.chart.qualifications.length + '/3 QUALIFIED',
        flight.chart.discoveries.length + '/6 CHARTED', route].filter(Boolean).join(' • ');
    }

    // Minimal pure optical JEV LIVE micro-tag when live server is active
    if (jev.configured && jev.mode === 'live_jev') {
      this.jevBadgeEl.hidden = false;
      const latencyTag = jev.lastLatencyMs > 0 ? ` ${jev.lastLatencyMs}MS` : '';
      this.jevBadgeEl.textContent = `JEV LIVE${latencyTag}`;
    } else {
      this.jevBadgeEl.hidden = true;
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
      hazardSub = gVal.toFixed(1) + 'G SEAT • ' + recoveryAction(panel).split(' · ').pop();
    } else if (panel.hazard === 'ICE') {
      hazardKind = 'hazard-icing';
      hazardPrimary = '❄ AIRFRAME ICE';
      hazardSub = 'PRESS [I] ANTI-ICE // DESCEND';
    }

    // Auto-sync encounter seed if notifyEncounterLoaded wasn't called yet
    if (sim.encounter.encounterId !== this.lastEncounterId) {
      const simGrav = sim as FluidSimEngine & { gravity?: { bodies?: OrbitingBodyRuntime[] } };
      this.notifyEncounterLoaded({
        encounterId: sim.encounter.encounterId,
        title: sim.encounter.title,
        planetName: rawPlanetName,
        hasOrbitingMoons: (simGrav.gravity?.bodies?.length ?? 0) > 0,
        rivalCount: enemiesList.length,
        calibrationGateCount: calRings.length,
      });
    }

    // Feed zero-GC DirectiveFrameInput into Attention-Tiered DirectiveDirector
    const dIn = this.directiveInput;
    dIn.simTime = signals.simTime;
    dIn.encounterId = sim.encounter.encounterId;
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
      sim.encounter.hudDisabledPureFlow, !!bearing || priority, !!timing);
    this.hoverAvailable = channel === 'ambient' || (channel === 'directive' && dirView.stage === 'docked');
    const glassOnly = channel === 'off' && priority && !timing && !hazardKind && !panel.hazard && !panel.recovering;
    this.receiving = channel === 'radio' || !!bearing || (glassOnly && this.radio.transmitting);
    if (this.receiving) {
      const recovery = stalled ? stallAction(player.aero.alpha, invertPitch) : 'STEADY PITCH';
      const text = bearing || 'VHF 243 • ' + pitchText(caption, invertPitch).replace('{recover}', recovery);
      if (this.radioTextEl.textContent !== text) this.radioTextEl.textContent = text;
    } else if (caption && !glassOnly) {
      // A hazard cancels the transmission rather than resuming half a message.
      this.radio.clear();
    }
    this.radioEl.classList.toggle('visible', channel === 'radio');
    const showDirective = channel === 'directive' &&
      (!flight?.chorus || dirView.category === 'EMERGENCY RECOVERY');
    const showInsight = channel === 'insight';

    // Single dirty-checked write for Tier 0 Hazard Vector (tracks primary & sub independently so ULTRA-G -> G-LOC updates cleanly!)
    if (hazardKind !== this.lastHazardKind) {
      this.lastHazardKind = hazardKind;
      this.hazardVectorEl.className = `hud-hazard-vector ${hazardKind} ${
        hazardKind ? 'visible' : ''
      }`.trim();
    }
    if (hazardKind && hazardPrimary !== this.lastHazardPrimary) {
      this.lastHazardPrimary = hazardPrimary;
      this.hazardPrimaryEl.textContent = hazardPrimary;
    }
    if (hazardKind && hazardSub !== this.lastHazardSub) {
      this.lastHazardSub = hazardSub;
      this.hazardSubEl.textContent = hazardSub;
    }

    if (
      dirView.stage !== this.lastDirStage ||
      dirView.tone !== this.lastDirTone ||
      showDirective !== this.lastDirVis ||
      dirView.suppressedByHazard !== this.lastDirSuppressed
    ) {
      this.lastDirStage = dirView.stage;
      this.lastDirTone = dirView.tone;
      this.lastDirVis = showDirective;
      this.lastDirSuppressed = dirView.suppressedByHazard;
      this.directiveBannerEl.className = `hud-directive-banner hud-hideable stage-${dirView.stage} tone-${dirView.tone} ${
        showDirective ? 'visible' : ''
      } ${dirView.suppressedByHazard ? 'suppressed' : ''}`.trim();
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
    const heroDirectiveShowing = showDirective && dirView.stage === 'hero';

    let cueText = '';
    let cueTone = '';
    if (channel === 'guidance') {
      cueText = flight?.chorus?.glide.crosswind && air && !panel.recovering && !panel.hazard
        ? crosswindVisor(guidance, window.innerWidth, flight) : guidance;
      cueTone = cueText === guidance ? 'cue-cyan' : 'cue-work';
    } else if (channel === 'ambient') {
      if (!flight?.chorus && slingshotPulse > 0.2) {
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
    //    Side Optical Rails, and Cockpit Glareshield (shifts lower boundary cleanly when looking up)
    if (this.ladderClipRectEl) {
      const sideMargin = Math.max(158, Math.min(200, w * 0.165));
      const clipW = Math.max(260, w - sideMargin * 2);
      const topY = pitchLadderTop(w, h, crew);
      // When pitching head up (camFwdY > axes.forward.y), cockpit glareshield drops lower on screen
      const headPitchUpBoost = Math.max(0, camFwdY - axes.forward.y) * focalPx * 0.65;
      const levelGlareshieldY = Math.min(h * 0.585, cy + Math.min(96, h * 0.145));
      const botY = Math.min(h - 48, levelGlareshieldY + headPitchUpBoost);
      const clipH = Math.max(96, botY - topY);
      this.ladderClipRectEl.setAttribute('x', (cx - clipW * 0.5).toFixed(0));
      this.ladderClipRectEl.setAttribute('y', topY.toFixed(0));
      this.ladderClipRectEl.setAttribute('width', clipW.toFixed(0));
      this.ladderClipRectEl.setAttribute('height', clipH.toFixed(0));
    }

    // 4. Position integrated circular Harmony + Lock reticle centered on helmet visor optical axis
    this.reticleGroupEl.setAttribute('transform', `translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`);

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
    if (horizDotCam < 0.15) {
      // Hide pitch ladder cleanly when aircraft nose azimuth rotates behind the head-look camera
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
      const ladderOpacity = horizDotCam < 0.27 ? clamp((horizDotCam - 0.15) / 0.12, 0.2, 1) : 1;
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
      if (!this.boresightVisible) {
        this.boresightVisible = true;
        this.boresightEl.style.display = '';
      }
      this.boresightEl.setAttribute('transform', `translate(${bx.toFixed(1)}, ${by.toFixed(1)})`);
    } else if (this.boresightVisible) {
      this.boresightVisible = false;
      this.boresightEl.style.display = 'none';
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
    const glassMaxY = cy + Math.min(102, h * 0.155);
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

    const targetFx = bx + this.smoothFpmOffsetX;
    const targetFy = by + this.smoothFpmOffsetY;
    const fx = clamp(targetFx, cx - glassHalfW, cx + glassHalfW);
    const fy = clamp(targetFy, glassMinY, glassMaxY);
    const isClamped = offAxis || Math.abs(fx - targetFx) > 1.5 || Math.abs(fy - targetFy) > 1.5;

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
      this.aoaTetherEl.setAttribute('opacity', clamp((sepDist - 11) / 36, 0.16, 0.52).toFixed(2));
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
    const heroActive = this.lastDirVis && this.lastDirStage === 'hero' && !this.lastDirSuppressed;
    const alertActive = this.isAlertStackVisible() || heroActive;
    const alertLeft = w * 0.24;
    const alertRight = w * 0.76;
    const alertSafeY =
      (heroActive ? Math.max(286, Math.round(h * 0.375)) : Math.max(242, Math.round(h * 0.305))) +
      Math.max(0, m.topExtent - 14);
    if (alertActive && m.x + m.halfW * 0.6 > alertLeft && m.x - m.halfW * 0.6 < alertRight) {
      if (m.y < alertSafeY) {
        m.y = alertSafeY;
      }
    }

    // 3. Inset Top-Left optical micro-line & Top-Right corner micro-strip + Active Tier 2 Pilot Insight Rail guard
    const topLeftInsetY = Math.max(56, Math.round(h * 0.078));
    const topLeftRight = Math.min(440, Math.max(92, w * 0.086) + Math.min(318, w * 0.27) + 12);
    const topLeftBottom = topLeftInsetY + (this.submersionStripEl.hidden ? 56 : 94);
    if (m.x - m.halfW * 0.65 < topLeftRight && m.y - m.topExtent < topLeftBottom) {
      m.y = Math.max(m.y, topLeftBottom + m.topExtent + 6);
    }
    const topRightPadX = Math.max(92, w * 0.086);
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
    //    Left strut band [14.5%..24.0%] & Right strut band [76.0%..85.5%]
    const pillarBands: Array<[number, number]> = [
      [w * 0.145, w * 0.24],
      [w * 0.76, w * 0.855],
    ];
    // Factor in each marker label's full half-width (capped safely so left/right bands never overlap on narrow screens)
    const maxSafeHalf = Math.max(44, (w * 0.52 - 24) * 0.5);
    const pillarHalf = Math.min(m.halfW, maxSafeHalf);
    for (const [bandL, bandR] of pillarBands) {
      if (m.x + pillarHalf > bandL && m.x - pillarHalf < bandR) {
        const isLeftPillar = (bandL + bandR) * 0.5 < w * 0.5;
        // Prefer nudging inboard into the clear forward windscreen (or outboard only if already clear of side rails)
        const inRailY = m.y + m.botExtent > midBandTop && m.y - m.topExtent < midBandBot;
        if (isLeftPillar) {
          const outCandidate = bandL - pillarHalf - 6;
          const canGoOut = !inRailY && m.x < bandL && outCandidate >= minEdgeX;
          m.x = clamp(canGoOut ? outCandidate : bandR + pillarHalf + 6, minEdgeX, maxEdgeX);
        } else {
          const outCandidate = bandR + pillarHalf + 6;
          const canGoOut = !inRailY && m.x > bandR && outCandidate <= maxEdgeX;
          m.x = clamp(canGoOut ? outCandidate : bandL - pillarHalf - 6, minEdgeX, maxEdgeX);
        }
      }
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
    if (alertActive && m.x + m.halfW * 0.6 > alertLeft && m.x - m.halfW * 0.6 < alertRight && m.y < alertSafeY) {
      if (alertSafeY <= glareshieldMaxY) {
        m.y = alertSafeY;
      } else {
        // Ultra-short viewport fallback: clear alert stack laterally
        const pushRight = m.x >= w * 0.5;
        m.x = clamp(
          pushRight ? alertRight + m.halfW * 0.6 + 6 : alertLeft - m.halfW * 0.6 - 6,
          minEdgeX,
          maxEdgeX
        );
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
      const estHalfW = clamp(Math.max(54, enemyTitle.length * 3.9 + 14), 54, 88);

      const d = this.markerDescriptors[count++];
      d.priority = isLocked ? 260 : 210;
      d.origY = my;
      d.origX = mx;
      d.x = mx;
      d.y = my;
      d.halfW = estHalfW;
      d.topExtent = 14;
      d.botExtent = 38;
      d.rootClass = `target-diamond${isLocked ? ' locked' : ''}${onScreen ? '' : ' offscreen'}`;
      d.shapeClass = 'diamond-box';
      d.shapeVisible = true;
      d.metaClass = 'diamond-meta';
      d.primaryClass = '';
      d.secondaryClass = '';
      d.secondaryVisible = true;
      d.primaryText = enemyTitle;
      d.secondaryText = `${dist}M • ${hpPct}%${stallTag}`;
      d.scale = 1;
      d.opacity = 1;
    }

    // 2. Next calibration ring optical vector cue (Act 00 — ZERO opaque pill!)
    const nextRing = sim.encounter.calibrationRings.find((r) => !r.passed);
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
        ? 0.42
        : clamp(0.88 - ((surfaceDist - 950) / 150) * 0.46, 0.42, 0.88);
      const markerScale = inPeriapsis ? 1.06 : slingshotReady ? 1.02 : isNearby ? 0.98 : 0.84;
      const pullTag = isNearby && pullPct >= 2 ? ` • ${pullPct}%G` : '';
      const titleText = `${body.name.toUpperCase()} • ${surfaceDist}M${pullTag}`;
      const labelChars = Math.max(titleText.length, slingshotReady ? 24 : 0);
      const estHalfW = clamp(Math.max(76, labelChars * 3.6 + 12), 76, 118);

      const d = this.markerDescriptors[count++];
      d.priority = slingshotReady ? 175 : isNearby ? 130 : 85;
      d.origY = my;
      d.origX = mx;
      d.x = mx;
      d.y = my;
      d.halfW = estHalfW;
      d.topExtent = 18;
      d.botExtent = slingshotReady ? 66 : 48;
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

    // 6. Deterministic vertical de-overlap pass (synced 1:1 with applyMarkerExclusionZones!)
    const mirrorLeft = w * 0.26;
    const mirrorRight = w * 0.74;
    const heroActive = this.lastDirVis && this.lastDirStage === 'hero' && !this.lastDirSuppressed;
    const alertActive = this.isAlertStackVisible() || heroActive;
    const alertLeft = w * 0.24;
    const alertRight = w * 0.76;
    const baseMinY = Math.max(56, Math.round(h * 0.076));
    const baseAlertY = heroActive ? Math.max(286, Math.round(h * 0.375)) : Math.max(242, Math.round(h * 0.305));
    for (let pass = 0; pass < 6; pass++) {
      let moved = false;
      for (let i = 0; i < count; i++) {
        const a = this.markerDescriptors[i];
        for (let j = i + 1; j < count; j++) {
          const b = this.markerDescriptors[j];
          const horizThresh = Math.max(142, a.halfW + b.halfW + 16);
          if (Math.abs(a.x - b.x) >= horizThresh) continue;

          const minVertSep = Math.max(36, Math.min(86, a.botExtent + b.topExtent + 12));
          const dy = b.y - a.y;
          if (Math.abs(dy) >= minVertSep) continue;

          const maxEdgeY = Math.max(
            baseMinY + b.topExtent + 40,
            Math.min(h - 108 - b.botExtent, h * 0.57 - b.botExtent * 0.45)
          );
          const inMirrorX =
            b.x + b.halfW * 0.55 > mirrorLeft && b.x - b.halfW * 0.55 < mirrorRight;
          const inAlertX =
            alertActive && b.x + b.halfW * 0.6 > alertLeft && b.x - b.halfW * 0.6 < alertRight;
          let floorY = baseMinY + b.topExtent;
          if (inMirrorX) {
            floorY = Math.max(floorY, baseMirrorY + Math.max(0, b.topExtent - 16));
          }
          if (inAlertX) {
            floorY = Math.max(floorY, baseAlertY + Math.max(0, b.topExtent - 14));
          }
          const downY = a.y + minVertSep;
          const upY = a.y - minVertSep;

          if (dy < 0 && upY >= floorY) {
            b.y = upY;
          } else if (downY <= maxEdgeY) {
            b.y = downY;
          } else if (upY >= floorY) {
            b.y = upY;
          } else {
            b.x += b.x >= a.x ? 26 : -26;
          }
          this.applyMarkerExclusionZones(b, w, h, baseMirrorY);
          moved = true;
        }
      }
      if (!moved) break;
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
