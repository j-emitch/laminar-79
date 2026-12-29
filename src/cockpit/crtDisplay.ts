import { bodyPullAtDistance, STANDARD_GRAVITY } from '../sim/gravity';
import { CHORUS } from '../sim/chorus';
import { greenWake, wakePhase } from './wakeSignal';
import {
  checkingTail,
  closingState,
  chorusGuidance,
  crewWarning,
  escapePlot,
  maneuverReply,
  drawFormation,
  hasContact,
} from './formationScope';
import {
  atmosphereLayerLabel,
  breakoutDeltaVMs,
  clearanceWarning,
  entryCorridorLabel,
  instruments,
  recoveryAction,
  timedAction,
  worldShortLabel,
  type Instruments,
} from './flightInstruments';
import { LoadScope } from './loadScope';
import * as THREE from 'three';
import type { FlightWorld } from '../sim/flightMastery';
import { bodyAxes, clamp, type Vec3 } from '../sim/math';
import { getOrbitalDestinations, type OrbitalDestinationBearing } from '../sim/passage';
import type {
  AircraftState,
  CalibrationRing,
  OrbitingBodyRuntime,
  ScenicLandmarkDef,
  ScenicLandmarkKind,
  SimSignals,
  ThermalColumnDef,
  WaterfallDef,
} from '../sim/types';

export type CrtDisplayMode = 'aero' | 'nav' | 'orbit';

export interface CrtTacticalContext {
  landmarks: readonly ScenicLandmarkDef[];
  /** Optional long-flight outer basin landmarks/POIs (>1600m) for edge-clamped tactical vectors. */
  outerLandmarks?: readonly ScenicLandmarkDef[];
  /** Optional waterfalls plotted as aqua cascade markers on 2:NAV radar. */
  waterfalls?: readonly WaterfallDef[];
  thermals: readonly ThermalColumnDef[];
  rings: readonly CalibrationRing[];
  rivals: readonly AircraftState[];
  orbitingBodies: readonly OrbitingBodyRuntime[];
  windVec: Vec3;
  report?: readonly string[];
  bearing?: string;
  story?: string;
  surfaceGravity?: number;
  planetName?: string;
  /** Remaining seconds of active CWP / CRT Built-In Test (BITE) flash */
  biteTestRemaining?: number;
  /** Hands-free 68% cruise throttle latch engaged via 3D cockpit throttle click */
  cruiseThrottleActive?: boolean;
  /** High-lift split flap / airbrake latch engaged via 3D cockpit flap lever click */
  flapLatchActive?: boolean;
}

export interface CrtDisplaySystem {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  update(
    craft: AircraftState,
    beatPhase: number,
    dt: number,
    signals?: SimSignals,
    radioRxActive?: boolean
  ): void;
  getMode?: () => CrtDisplayMode;
  setMode?: (mode: CrtDisplayMode) => void;
  cycleMode?: () => CrtDisplayMode;
  setTacticalContext?: (ctx: CrtTacticalContext) => void;
}

interface LissajousSample {
  alphaDeg: number;
  cl: number;
  sepX: number;
  soar: number;
}

const CRT_W = 512;
const CRT_H = 320;
const MAX_HISTORY = 110;

function wingSepColor(v: number): string {
  return v < 0.45 ? '#ff3ea5' : v < 0.74 ? '#ffd166' : '#00f5ff';
}

// Top mode bar. Maps have 22px of headroom and the load scope has 29px.
const HEADER_X = 12;
const HEADER_Y = 0;
const HEADER_W = 488;

// Main Pane Layout (512x320) — bottom border at y = 296 (24px clear of lower CRT chrome bezel lip)
const SCOPE_X = 12;
const SCOPE_Y = 23;
const SCOPE_W = 284;
const SCOPE_H = 273; // y = 23..296

const SCOPE_PLOT_X = SCOPE_X + 20;
const SCOPE_PLOT_Y = SCOPE_Y + 18; // y = 41
const SCOPE_PLOT_W = SCOPE_W - 26;
const SCOPE_PLOT_H = 168; // y = 41..209

const RADAR_STRIP_X = SCOPE_X + 8;
const RADAR_STRIP_Y = SCOPE_Y + 190; // y = 213
const RADAR_STRIP_W = SCOPE_W - 16;
const RADAR_STRIP_H = 62; // y = 213..275

const RIGHT_X = 304;
const RIGHT_Y = 23;
const RIGHT_W = 196;
const RIGHT_H = 273; // y = 23..296

const RIGHT_DIV1_Y = RIGHT_Y + 129; // y = 152
const RIGHT_DIV2_Y = RIGHT_Y + 194; // y = 217

const EMPTY_PROFILE: readonly number[] = [];
const MODE_ORDER: readonly CrtDisplayMode[] = ['aero', 'nav', 'orbit'];

// Module-level singleton CRT tactical state so main.ts can switch CRT mode & stream live world data
// without modifying cockpitBuilder.ts or worldRenderer.ts!
let globalCrtMode: CrtDisplayMode = 'aero';
let globalCrtModeSeq = 0;
let polarSelected = false;

export function showingPolar(): boolean {
  return globalCrtMode === 'aero' && polarSelected;
}
let globalCrtTacticalContext: CrtTacticalContext | null = null;

export function getGlobalCrtMode(): CrtDisplayMode {
  return globalCrtMode;
}

export function setGlobalCrtMode(mode: CrtDisplayMode): CrtDisplayMode {
  polarSelected = mode === 'aero' && globalCrtMode === 'aero' && !polarSelected;
  globalCrtMode = mode;
  globalCrtModeSeq += 1;
  return globalCrtMode;
}

export function cycleGlobalCrtMode(): CrtDisplayMode {
  const idx = MODE_ORDER.indexOf(globalCrtMode);
  const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
  polarSelected = false;
  globalCrtMode = next;
  globalCrtModeSeq += 1;
  return next;
}

export function setGlobalCrtTacticalContext(ctx: CrtTacticalContext | null): void {
  globalCrtTacticalContext = ctx;
}

function evalRefPolarCl(deg: number): number {
  const rad = (deg * Math.PI) / 180;
  const x0 = 1 / (1 + Math.exp(18 * (Math.abs(rad) - 0.265)));
  const blend = ((1 + Math.sqrt(x0)) ** 2 - 1) / 3;
  const clAtt = 0.18 + 5.1 * Math.sin(rad) * Math.max(0.25, Math.abs(Math.cos(rad)));
  const clSep = 0.98 * Math.sin(2 * rad);
  return clamp(clSep + (clAtt - clSep) * blend, -1.6, 2.35);
}

function formatBearing3(deg: number): string {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  if (norm < 10) return `00${norm}`;
  if (norm < 100) return `0${norm}`;
  return String(norm);
}

function landmarkShortTag(kind: ScenicLandmarkKind): string {
  switch (kind) {
    case 'ice_arch':
    case 'karst_bridge':
    case 'sea_arch':
    case 'desert_arch':
      return 'ARCH';
    case 'observatory_dome':
      return 'OBS';
    case 'ocean_rig':
      return 'RIG';
    case 'solar_array':
      return 'SOL';
    case 'volcano_vent':
      return 'VENT';
    default:
      return 'LMK';
  }
}

const ORBIT_RING_FRACS = [0.33, 0.66] as const;

function formatRangeCompact(distM: number): string {
  if (distM >= 1000) return `${(distM / 1000).toFixed(1)}K`;
  return `${Math.round(distM)}M`;
}

function hexNumToCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

function inferWorldFromPlanetName(name?: string): FlightWorld {
  if (!name) return 'calibration';
  const u = name.toUpperCase();
  if (u.includes('PELAG')) return 'twin_mirrors';
  if (u.includes('ORION') || u.includes('ROCHE')) return 'roche_slingshot';
  if (u.includes('SAHARA') || u.includes('HARMON')) return 'grand_harmonic';
  if (u.includes('CALYPS') || u.includes('VELVET')) return 'velvet_shear';
  if (u.includes('VULC')) return 'vulcan_caldera';
  if (u.includes('BOREAL')) return 'borealis_fjord';
  if (u.includes('GAIA') || u.includes('FREE')) return 'free_flight';
  return 'calibration';
}

function drawPoiVectorSymbol(
  ctx: CanvasRenderingContext2D,
  tag: string,
  px: number,
  py: number,
  isOuter: boolean
): void {
  const s = isOuter ? 0.8 : 1.0;
  ctx.lineWidth = isOuter ? 1.15 : 1.45;
  if (tag === 'FALL') {
    ctx.strokeStyle = isOuter ? 'rgba(72, 202, 228, 0.78)' : '#48cae4';
    ctx.fillStyle = '#9ef3ff';
    ctx.beginPath();
    ctx.moveTo(px - 3.6 * s, py - 3.4 * s);
    ctx.lineTo(px + 3.6 * s, py - 3.4 * s);
    ctx.moveTo(px - 2.4 * s, py - 2.8 * s);
    ctx.lineTo(px - 2.4 * s, py + 3.6 * s);
    ctx.moveTo(px, py - 2.8 * s);
    ctx.lineTo(px, py + 4.2 * s);
    ctx.moveTo(px + 2.4 * s, py - 2.8 * s);
    ctx.lineTo(px + 2.4 * s, py + 3.6 * s);
    ctx.stroke();
    return;
  }
  ctx.strokeStyle = isOuter ? 'rgba(255, 209, 102, 0.74)' : '#ffd166';
  ctx.fillStyle = isOuter ? 'rgba(255, 209, 102, 0.74)' : '#ffd166';
  if (tag === 'ARCH') {
    ctx.beginPath();
    ctx.arc(px, py + 1.4 * s, 4.4 * s, Math.PI, 0);
    ctx.moveTo(px - 5.4 * s, py + 1.6 * s);
    ctx.lineTo(px - 3.4 * s, py + 1.6 * s);
    ctx.moveTo(px + 3.4 * s, py + 1.6 * s);
    ctx.lineTo(px + 5.4 * s, py + 1.6 * s);
    ctx.stroke();
  } else if (tag === 'VENT') {
    ctx.beginPath();
    ctx.moveTo(px - 4.3 * s, py + 3.3 * s);
    ctx.lineTo(px - 1.3 * s, py - 3.8 * s);
    ctx.lineTo(px + 1.3 * s, py - 3.8 * s);
    ctx.lineTo(px + 4.3 * s, py + 3.3 * s);
    ctx.closePath();
    ctx.stroke();
    if (!isOuter) {
      ctx.fillStyle = '#ff6a28';
      ctx.fillRect(px - 1.1, py - 5.4, 2.2, 2.0);
    }
  } else if (tag === 'OBS') {
    ctx.beginPath();
    ctx.arc(px, py + 1.0 * s, 3.8 * s, Math.PI, 0);
    ctx.lineTo(px - 3.8 * s, py + 1.0 * s);
    ctx.moveTo(px - 4.4 * s, py + 2.6 * s);
    ctx.lineTo(px + 4.4 * s, py + 2.6 * s);
    ctx.moveTo(px + 0.8 * s, py - 1.2 * s);
    ctx.lineTo(px + 3.8 * s, py - 4.0 * s);
    ctx.stroke();
  } else if (tag === 'RIG') {
    ctx.beginPath();
    ctx.moveTo(px - 4.2 * s, py - 0.6 * s);
    ctx.lineTo(px + 4.2 * s, py - 0.6 * s);
    ctx.lineTo(px + 2.8 * s, py - 2.8 * s);
    ctx.lineTo(px - 2.8 * s, py - 2.8 * s);
    ctx.closePath();
    ctx.moveTo(px - 2.6 * s, py - 0.6 * s);
    ctx.lineTo(px - 3.8 * s, py + 3.8 * s);
    ctx.moveTo(px + 2.6 * s, py - 0.6 * s);
    ctx.lineTo(px + 3.8 * s, py + 3.8 * s);
    ctx.moveTo(px, py - 2.8 * s);
    ctx.lineTo(px, py - 5.2 * s);
    ctx.stroke();
    if (!isOuter) {
      ctx.fillStyle = '#ff5890';
      ctx.fillRect(px - 1, py - 6, 2, 2);
    }
  } else if (tag === 'SOL') {
    ctx.beginPath();
    ctx.moveTo(px - 4.6 * s, py - 2.2 * s);
    ctx.lineTo(px + 2.6 * s, py - 3.4 * s);
    ctx.lineTo(px + 4.6 * s, py + 2.2 * s);
    ctx.lineTo(px - 2.6 * s, py + 3.4 * s);
    ctx.closePath();
    ctx.moveTo(px - 1.0 * s, py - 2.8 * s);
    ctx.lineTo(px + 1.0 * s, py + 2.8 * s);
    ctx.moveTo(px - 3.6 * s, py + 0.6 * s);
    ctx.lineTo(px + 3.6 * s, py - 0.6 * s);
    ctx.stroke();
  } else {
    ctx.strokeRect(px - 3.2 * s, py - 3.2 * s, 6.4 * s, 6.4 * s);
  }
}

/**
 * 70s Retro-CRT 3-Mode Interactive Tactical Cockpit MFD (512x320 CanvasTexture):
 * - Mode keys, page cycle hint and live radio / equipment status
 * - MODE 1 (AERO): Real-time Goman-Khrabrov CL-alpha hysteresis scope with green L/D MAX glide diamond
 *   (+4.5°), cyan CLIMB carrot (+8.5°), live icing-degraded stall knee, and Forward Terrain Radar with
 *   4.0-second velocity-projected terrain-clearance trajectory line.
 * - MODE 2 (NAV RADAR): 360° heading-up Doppler Lift, Landmark & Rival Scope (800m / 1600m rings)
 *   showing emerald thermal/volcano updraft plumes, gold scenic arches/landmarks, cyan active gate
 *   steering vector, magenta rival targets with velocity leaders, and bottom vector readout.
 * - MODE 3 (ORBIT): Gravitational Potential & Oberth Periapsis Slingshot Planner plotting orbiting
 *   moons/planetoids, dotted periapsis slingshot corridors, optimal prograde behind-body tangent heading,
 *   dominant gravity vector, and predicted ΔV gain meter.
 * - Right Pane (all modes): Tier-specific telemetry, ALT/AGL, STALL MARGIN, dE/dt, THR/GLIDE/CRUISE,
 *   Slip/Shear wind compass, LOC-G, 4 phenomenon status pills, and FLOW/Es footer.
 * Zero per-frame heap allocations.
 */
export class CockpitCrtDisplay implements CrtDisplaySystem {
  public readonly canvas: HTMLCanvasElement;
  public readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly aeroBackdropCanvas: HTMLCanvasElement;
  private readonly radarBackdropCanvas: HTMLCanvasElement;
  private readonly scanlineCanvas: HTMLCanvasElement;

  // Fixed ring buffer — zero per-frame object allocations
  private readonly history: LissajousSample[];
  private historyHead = 0;
  private historyCount = 0;

  // Peak-hold memory for T2 8-sector Coanda EQ
  private readonly eqPeaks = new Float32Array(8);
  private readonly loads = new LoadScope();
  private accumDraw = 0;
  private lastReadings?: ReturnType<typeof instruments>;
  private lastRecovery?: string;
  private lastCue?: string;
  private lastTransmission?: string;
  private lastPrediction?: string;
  private lastClosing?: ReturnType<typeof closingState>;
  private lastWake?: ReturnType<typeof wakePhase>;
  private lastTail = false;
  private lastGreen = false;
  private lastPower = 0;
  private lastTiming?: string;
  private lastCarve?: string;
  private lastMedium?: string;
  private lastRadio = false;
  private lastReport?: readonly string[];
  private simTimeClock = 0;
  private modeOverride: CrtDisplayMode | null = null;
  private lastSeenGlobalModeSeq = globalCrtModeSeq;
  private localTacticalCtx: CrtTacticalContext | null = null;
  private cachedAstroWorld: FlightWorld | null = null;
  private cachedAstroDests: readonly OrbitalDestinationBearing[] = [];
  private readonly cachedAstroColors: string[] = ['', '', '', '', '', '', ''];
  private readonly cachedAstroShort: string[] = ['', '', '', '', '', '', ''];
  private peakG = 1;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CRT_W;
    this.canvas.height = CRT_H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable for CRT display');
    this.ctx = ctx;

    this.history = new Array<LissajousSample>(MAX_HISTORY);
    for (let i = 0; i < MAX_HISTORY; i++) {
      this.history[i] = { alphaDeg: 0, cl: 0, sepX: 1, soar: 0 };
    }

    this.aeroBackdropCanvas = this.buildStaticBackdrop(true);
    this.radarBackdropCanvas = this.buildStaticBackdrop(false);
    this.scanlineCanvas = this.buildScanlineOverlay();

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
  }

  public getMode(): CrtDisplayMode {
    if (this.lastSeenGlobalModeSeq !== globalCrtModeSeq) {
      this.modeOverride = null;
      this.lastSeenGlobalModeSeq = globalCrtModeSeq;
    }
    return this.modeOverride ?? globalCrtMode;
  }

  public setMode(mode: CrtDisplayMode): void {
    this.modeOverride = mode;
    globalCrtMode = mode;
    globalCrtModeSeq += 1;
    this.lastSeenGlobalModeSeq = globalCrtModeSeq;
    this.accumDraw = 1;
  }

  public cycleMode(): CrtDisplayMode {
    const next = cycleGlobalCrtMode();
    this.modeOverride = null;
    this.lastSeenGlobalModeSeq = globalCrtModeSeq;
    this.accumDraw = 1;
    return next;
  }

  public setTacticalContext(ctx: CrtTacticalContext): void {
    this.localTacticalCtx = ctx;
    globalCrtTacticalContext = ctx;
  }

  private buildStaticBackdrop(withAeroScope: boolean): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = CRT_W;
    c.height = CRT_H;
    const g = c.getContext('2d');
    if (!g) return c;

    // Deep dark CRT phosphor glass base
    g.fillStyle = '#040710';
    g.fillRect(0, 0, CRT_W, CRT_H);

    // Subtle phosphor tube vignette
    const vignette = g.createRadialGradient(
      CRT_W * 0.48,
      CRT_H * 0.48,
      24,
      CRT_W * 0.5,
      CRT_H * 0.5,
      CRT_W * 0.62
    );
    vignette.addColorStop(0, 'rgba(0, 245, 255, 0.085)');
    vignette.addColorStop(0.65, 'rgba(12, 16, 36, 0.14)');
    vignette.addColorStop(1, 'rgba(0, 0, 0, 0.58)');
    g.fillStyle = vignette;
    g.fillRect(0, 0, CRT_W, CRT_H);

    // Subtle full-screen micro phosphor grid (16px cells)
    g.strokeStyle = 'rgba(0, 245, 255, 0.042)';
    g.lineWidth = 1;
    g.beginPath();
    for (let gx = 16; gx < CRT_W; gx += 16) {
      g.moveTo(gx + 0.5, 0);
      g.lineTo(gx + 0.5, CRT_H);
    }
    for (let gy = 16; gy < CRT_H; gy += 16) {
      g.moveTo(0, gy + 0.5);
      g.lineTo(CRT_W, gy + 0.5);
    }
    g.stroke();

    if (withAeroScope) {
      // --- Static Left CL-α Scope Frame, Stall Zone Shading & Reference Polar ---
      const plotX = SCOPE_PLOT_X;
      const plotY = SCOPE_PLOT_Y;
      const plotW = SCOPE_PLOT_W;
      const plotH = SCOPE_PLOT_H;
      const cx = plotX + plotW * 0.5;
      const cy = plotY + plotH * 0.63;
      const stallHalfW = (15.2 / 32) * (plotW * 0.47);

      // Attached laminar zone (-15.2..+15.2 deg): subtle cyan phosphor tint
      g.fillStyle = 'rgba(0, 245, 255, 0.05)';
      g.fillRect(cx - stallHalfW, plotY, stallHalfW * 2, plotH);

      // Post-stall separated zones (< -15.2 deg and > +15.2 deg): magenta gradient wash
      const rightStallGrad = g.createLinearGradient(cx + stallHalfW, 0, plotX + plotW, 0);
      rightStallGrad.addColorStop(0, 'rgba(255, 62, 165, 0.09)');
      rightStallGrad.addColorStop(1, 'rgba(255, 62, 165, 0.24)');
      g.fillStyle = rightStallGrad;
      g.fillRect(cx + stallHalfW, plotY, plotX + plotW - (cx + stallHalfW), plotH);

      const leftStallGrad = g.createLinearGradient(cx - stallHalfW, 0, plotX, 0);
      leftStallGrad.addColorStop(0, 'rgba(255, 62, 165, 0.09)');
      leftStallGrad.addColorStop(1, 'rgba(255, 62, 165, 0.24)');
      g.fillStyle = leftStallGrad;
      g.fillRect(plotX, plotY, cx - stallHalfW - plotX, plotH);

      // Scope graticule subdivisions & central axes
      g.strokeStyle = 'rgba(0, 245, 255, 0.11)';
      g.lineWidth = 1;
      g.beginPath();
      for (let deg = -24; deg <= 24; deg += 8) {
        const gx = cx + (deg / 32) * (plotW * 0.47);
        g.moveTo(gx, plotY);
        g.lineTo(gx, plotY + plotH);
      }
      for (let clTick = -1.0; clTick <= 2.0; clTick += 0.5) {
        const gy = cy - (clTick / 2.4) * (plotH * 0.54);
        if (gy >= plotY && gy <= plotY + plotH) {
          g.moveTo(plotX, gy);
          g.lineTo(plotX + plotW, gy);
        }
      }
      g.stroke();

      // Main zero axes (CL=0, alpha=0)
      g.strokeStyle = 'rgba(0, 245, 255, 0.34)';
      g.lineWidth = 1.25;
      g.beginPath();
      g.moveTo(plotX, cy);
      g.lineTo(plotX + plotW, cy);
      g.moveTo(cx, plotY);
      g.lineTo(cx, plotY + plotH);
      g.stroke();

      // Static reference airfoil polar ghost curve (shows dynamic lift overshoot above static curve!)
      g.save();
      g.setLineDash([3, 3]);
      g.strokeStyle = 'rgba(0, 245, 255, 0.30)';
      g.lineWidth = 1.3;
      g.beginPath();
      for (let deg = -30; deg <= 30; deg += 2) {
        const clRef = evalRefPolarCl(deg);
        const px = cx + (deg / 32) * (plotW * 0.47);
        const py = cy - (clRef / 2.4) * (plotH * 0.54);
        if (deg === -30) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
      g.restore();

      // Critical +/- 15.2 deg nominal stall boundary dashed lines
      g.save();
      g.setLineDash([5, 4]);
      g.strokeStyle = 'rgba(255, 62, 165, 0.62)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(cx + stallHalfW, plotY + 2);
      g.lineTo(cx + stallHalfW, plotY + plotH - 2);
      g.moveTo(cx - stallHalfW, plotY + 2);
      g.lineTo(cx - stallHalfW, plotY + plotH - 2);
      g.stroke();
      g.restore();

      // Small static zone labels
      g.font = '8.5px ui-monospace, SFMono-Regular, monospace';
      g.fillStyle = 'rgba(255, 62, 165, 0.78)';
      g.fillText('+15°', cx + stallHalfW + 3, plotY + 10);
      g.fillText('-15°', cx - stallHalfW - 25, plotY + 10);
      g.fillStyle = 'rgba(0, 245, 255, 0.55)';
      g.fillText('CL', cx + 4, plotY + 10);
      g.fillText('α', plotX + plotW - 10, cy - 4);

      // Left pane title for Mode 1
      g.fillStyle = '#00f5ff';
      g.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
      g.fillText('CL-α POLAR', SCOPE_X + 8, SCOPE_Y + 13);
    }

    // Outer panel bezels
    g.strokeStyle = 'rgba(0, 245, 255, 0.42)';
    g.lineWidth = 1.5;
    g.strokeRect(SCOPE_X, SCOPE_Y, SCOPE_W, SCOPE_H);

    g.strokeStyle = 'rgba(255, 209, 102, 0.42)';
    g.lineWidth = 1.5;
    g.strokeRect(RIGHT_X, RIGHT_Y, RIGHT_W, RIGHT_H);

    // Divider lines in right panel above Slip/Wind compass & above Terrain/Gravity telemetry footer
    g.strokeStyle = 'rgba(0, 245, 255, 0.24)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(RIGHT_X + 8, RIGHT_DIV1_Y);
    g.lineTo(RIGHT_X + RIGHT_W - 8, RIGHT_DIV1_Y);
    g.moveTo(RIGHT_X + 8, RIGHT_DIV2_Y);
    g.lineTo(RIGHT_X + RIGHT_W - 8, RIGHT_DIV2_Y);
    g.stroke();

    return c;
  }

  private buildScanlineOverlay(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = CRT_W;
    c.height = CRT_H;
    const g = c.getContext('2d');
    if (!g) return c;

    g.fillStyle = 'rgba(0, 0, 0, 0.2)';
    for (let y = 0; y < CRT_H; y += 3) {
      g.fillRect(0, y, CRT_W, 1);
    }

    // Subtle glass corner darkening for authentic curved 1979 CRT tube feel
    const corner = g.createRadialGradient(
      CRT_W * 0.5,
      CRT_H * 0.5,
      CRT_H * 0.42,
      CRT_W * 0.5,
      CRT_H * 0.5,
      CRT_W * 0.62
    );
    corner.addColorStop(0, 'rgba(0, 0, 0, 0)');
    corner.addColorStop(1, 'rgba(2, 3, 9, 0.42)');
    g.fillStyle = corner;
    g.fillRect(0, 0, CRT_W, CRT_H);
    return c;
  }

  public update(
    craft: AircraftState,
    beatPhase: number,
    dt: number,
    signals?: SimSignals,
    radioRxActive = false
  ): void {
    const safeDt = clamp(dt, 0.001, 0.05);
    this.simTimeClock += safeDt;

    // Push latest sample into fixed-size ring buffer without allocating
    const alphaDeg = (craft.aero.alpha * 180) / Math.PI;
    const slot = this.history[this.historyHead];
    slot.alphaDeg = clamp(alphaDeg, -32, 32);
    slot.cl = clamp(craft.aero.cl, -1.6, 2.4);
    slot.sepX = craft.aero.separationX;
    slot.soar = craft.aero.soarBoostPulse;
    this.historyHead = (this.historyHead + 1) % MAX_HISTORY;
    if (this.historyCount < MAX_HISTORY) this.historyCount++;

    // Decay T2 EQ peak-hold bars smoothly
    for (let i = 0; i < 8; i++) {
      const val = clamp(craft.aero.coandaSectors[i] ?? 1, 0, 1);
      if (val >= this.eqPeaks[i]) {
        this.eqPeaks[i] = val;
      } else {
        this.eqPeaks[i] = Math.max(val, this.eqPeaks[i] - safeDt * 0.48);
      }
    }

    // Track resettable scalar peak |G| for T1 panel indicator
    const absG = Math.abs(craft.aero.gLoad ?? 1);
    if (absG >= this.peakG) {
      this.peakG = absG;
    } else if (craft.controls.trimResetPulse) {
      this.peakG = Math.max(1, absG);
    } else {
      this.peakG = Math.max(1, this.peakG - safeDt * 0.12);
    }

    const tactical = globalCrtTacticalContext ?? this.localTacticalCtx;
    const data = signals && instruments(signals, craft);
    if (signals && data) {
      const region = data.flight?.world ?? tactical?.planetName ?? '';
      const hit = signals.hitBurstPos;
      const impact = hit && Math.hypot(hit.x - craft.pos.x, hit.y - craft.pos.y, hit.z - craft.pos.z) < 2;
      const { controls, omega } = craft;
      const steady = !controls.boostRequested && Math.hypot(omega.x, omega.y, omega.z) < 0.4 &&
        Math.max(Math.abs(controls.pitch), Math.abs(controls.roll), Math.abs(controls.yaw)) < 0.35;
      this.loads.update(data, signals, region + craft.tier,
        craft.decohered || !!craft.aero.glocRecovering || !!impact, steady);
    }

    // Never hold an expired instruction on glass for the rest of a 30 Hz
    // refresh interval. FlightState mutates in place, so compare the values.
    const recovery = data && (recoveryAction(data) || crewWarning(data.flight));
    const timing = data && timedAction(data);
    const flight = data?.flight;
    // A dated bearing is never a substitute for a live formation track.
    const report = !recovery && !timing && !hasContact(flight?.chorus) ? tactical?.report : undefined;
    const showPlot = !recovery || escapePlot(flight, recovery);
    const receiving = !timing || (signals && maneuverReply(flight, timing, signals.simTime));
    const bearing = showPlot && receiving && hasContact(flight?.chorus) ? tactical?.bearing : '';
    const story = !recovery && !timing && !bearing && flight?.chorus ? tactical?.story : '';
    // The radio occupies its own row above the action. A steady plot
    // must not hide a broken five-second hold or the next trim pulse.
    const transmission = bearing || story;
    const cue = chorusGuidance(flight) || flight?.cue;
    const prediction = bearing && flight?.chorus?.orbitReport ?
      (flight.chorus.orbitPlot ?? '') + flight.chorus.orbitReport : undefined;
    // Snapshot mutable crew values. An opening/closing reversal or
    // the start or loss of a real wake hold must reach the tube on the
    // same frame as the mirror, even between ordinary 30 Hz sweeps.
    const contact = hasContact(flight?.chorus) ? flight.chorus : undefined;
    const closure = contact && closingState(contact.closing);
    const phase = contact && wakePhase(contact);
    const green = !!contact && greenWake(contact);
    const power = contact?.wakePower ?? 0;
    const checking = !!signals && checkingTail(flight, signals.simTime);
    const changed = checking !== this.lastTail || closure !== this.lastClosing ||
      phase !== this.lastWake || green !== this.lastGreen ||
      Math.abs(power - this.lastPower) > 0.2 || (power > 1.1) !== (this.lastPower > 1.1) ||
      (power < -1) !== (this.lastPower < -1) ||
      report !== this.lastReport || timing !== this.lastTiming || recovery !== this.lastRecovery ||
      prediction !== this.lastPrediction || transmission !== this.lastTransmission ||
      cue !== this.lastCue || flight?.carve !== this.lastCarve || flight?.medium !== this.lastMedium ||
      radioRxActive !== this.lastRadio;
    const modeChanged = this.lastSeenGlobalModeSeq !== globalCrtModeSeq;
    // VHF briefly takes over any page, including the alternate polar.
    // Keep the actual selection, then restore it without another keystroke.
    const selected = this.getMode();
    const activeMode = bearing || story ? 'aero' : selected;
    const polar = !bearing && !story && showingPolar() && data?.air;
    const distress = data && (data.overload || data.blackout || data.recovering);
    this.accumDraw += safeDt;
    // Compare with the last painted sample, not the last physics tick.
    // A swift pull can change load and perfusion between 30 Hz sweeps
    // even when the recovery command itself is unchanged.
    const prev = this.lastReadings;
    const live = data && (distress || (activeMode === 'aero' && !polar)) && (!prev ||
      prev.run !== data.run || prev.flight !== data.flight ||
      Math.abs(data.seat - prev.seat) >= 0.1 || Math.abs(data.hull - prev.hull) >= 0.1 ||
      Math.round(data.perfusion * 100) !== Math.round(prev.perfusion * 100) ||
      Math.round(data.redout * 100) !== Math.round(prev.redout * 100) ||
      Math.round((data.reserve ?? 0) * 100) !== Math.round((prev.reserve ?? 0) * 100) ||
      (data.overload && (data.seat !== prev.seat || data.hull !== prev.hull)));
    if (!live && !changed && !modeChanged && this.accumDraw < 0.032) return;
    this.lastClosing = closure;
    this.lastWake = phase;
    this.lastGreen = green;
    this.lastTail = checking;
    this.lastPower = power;
    this.lastReadings = data;
    this.lastRecovery = recovery;
    this.lastCue = cue;
    this.lastTransmission = transmission;
    this.lastPrediction = prediction;
    this.lastTiming = timing;
    this.lastCarve = flight?.carve;
    this.lastMedium = flight?.medium;
    this.lastRadio = radioRxActive;
    this.lastReport = report;
    this.accumDraw = 0;

    const ctx = this.ctx;
    ctx.drawImage(
      activeMode === 'aero' ? this.aeroBackdropCanvas : this.radarBackdropCanvas,
      0,
      0
    );

    const loadPage = !!data && (!!report || (activeMode === 'aero' && !polar));
    const radio = !!report || !!bearing || (radioRxActive && !recovery && !timing);
    // Use the spare mode tab for a live U check. Leave both full-size
    // load numbers, the peak and the plot in place while the pilot looks up.
    const tailTab = checking && !!contact && !data?.wet && !radio && !recovery &&
      (!timing || timing === contact.pilotCue) &&
      !data?.hazard && !data?.recovering && !(tactical?.biteTestRemaining ?? 0);
    this.drawModeHeaderBar(ctx, activeMode, radio, tactical, beatPhase, loadPage, !!polar, tailTab, craft);
    const terrainWarn = data?.near ?? clearanceWarning(craft.flight,
      !!craft.aero.terrainProximityWarn || (craft.aero.agl ?? Infinity) < 12, craft);

    // In water or transit never paint an air-only stall polar or terrain projection.
    if (signals && data && loadPage) {
      this.loads.draw(ctx, data, signals.simTime, report, bearing, story, tailTab);
    } else if (activeMode === 'aero') {
      this.drawClimateHeaderStrip(ctx, craft, signals);
      this.drawLissajousScope(ctx, craft, signals);
      this.drawForwardTerrainProfile(ctx, craft, beatPhase, terrainWarn);
    } else if (activeMode === 'nav') {
      this.drawDopplerNavRadar(ctx, craft, tactical, beatPhase);
    } else {
      this.drawOrbitGravPlanner(ctx, craft, tactical, beatPhase);
    }

    if (report && data) {
      ctx.drawImage(this.scanlineCanvas, 0, 0);
      this.texture.needsUpdate = true;
      return;
    }
    // A scaled copy of the full scope makes depth and bed indistinguishable
    // at cockpit distance. Give each a full-width dial beside the map.
    const waterPanel = data?.wet && activeMode !== 'aero';
    if (waterPanel) {
      const x = RIGHT_X + RIGHT_W / 2;
      const value = (m: number | null) => m === null ? '—' : Math.round(m) + 'm';
      ctx.save();
      ctx.fillStyle = '#03131b';
      ctx.fillRect(RIGHT_X, RIGHT_Y, RIGHT_W, RIGHT_H);
      ctx.textAlign = 'center';
      ctx.font = 'bold 31px monospace';
      ctx.fillStyle = '#f1ffff';
      ctx.fillText('DEPTH', x, 57);
      ctx.fillText('BED', x, 150);
      ctx.font = 'bold 52px monospace';
      ctx.fillStyle = '#54ffeb';
      ctx.fillText(value(data.depth), x, 108, RIGHT_W - 8);
      ctx.fillStyle = data.near ? '#ff5890' : data.lowBed ? '#ffcf65' : '#54ffeb';
      ctx.fillText(value(data.clearance), x, 201, RIGHT_W - 8);
      if (data.throughWater !== null) {
        ctx.font = 'bold 29px monospace';
        ctx.fillStyle = data.tooFast ? '#ff5890' : '#54ffeb';
        ctx.fillText(data.throughWater.toFixed(1) + ' M/S', x, 230, RIGHT_W - 8);
      }
      ctx.font = 'bold 31px monospace';
      ctx.fillStyle = data.reserve !== null && data.reserve < 0.2 ? '#ff5890' : '#f1ffff';
      ctx.fillText(data.reserve === null ? 'RSV —' : 'RSV ' + Math.round(100 * data.reserve) + '%', x, 262, RIGHT_W - 8);
      ctx.restore();
    } else if (activeMode !== 'aero' && hasContact(flight?.chorus)) {
      drawFormation(ctx, flight.chorus, flight.world === 'roche_slingshot', true);
    } else if (signals && data && activeMode !== 'aero' && !data.air) {
      this.drawCompactSpaceLoadPanel(ctx, craft, data, signals.simTime);
    } else if (activeMode !== 'aero' || !data || polar) {
      this.drawRightPanel(ctx, craft, beatPhase, tactical, terrainWarn);
      this.drawSlipAndWindVector(ctx, craft, beatPhase);
    }

    // A single luminous strip on the physical glass, even on the nav,
    // orbit and polar pages. Keep the canopy sightline clear in Pure Flow.
    const mapOrPolar = activeMode !== 'aero' || polar;
    if (mapOrPolar && distress && signals) {
      // Temporarily replace the page shortcuts. Preserve the radar,
      // bearing and depth scales, with the urgent action in its own row.
      this.loads.drawPeakHeader(ctx, data, signals.simTime, polar ? 'POLAR' : activeMode.toUpperCase());
    }
    const strip = recovery || timing || (mapOrPolar && (chorusGuidance(flight) || flight?.cue.trim())) ||
      (waterPanel && flight?.medium.toUpperCase());
    if (strip && data) {
      ctx.save();
      const release = data.releaseReady || timing === 'PULL UP AT VENT';
      ctx.fillStyle = recovery ? '#480e22' : release ? '#08413a' : '#45300b';
      ctx.fillRect(4, 269, CRT_W - 8, 47);
      ctx.fillStyle = recovery ? '#ff6891' : release ? '#58ffae' : '#ffcf65';
      if (release && data.windowSec > 0) {
        // The propulsion window counts down in simulation time.
        ctx.fillRect(11, 309, (CRT_W - 22) * clamp(data.windowSec / 0.45, 0, 1), 7);
      }
      ctx.fillRect(4, 269, 7, 47);
      ctx.fillRect(CRT_W - 11, 269, 7, 47);
      ctx.textAlign = 'center';
      ctx.font = 'bold 37px monospace';
      ctx.fillStyle = '#fff2dd';
      ctx.fillText(strip, CRT_W / 2, 303, CRT_W - 36);
      ctx.restore();
    }
    ctx.drawImage(this.scanlineCanvas, 0, 0);
    this.texture.needsUpdate = true;
  }

  /**
   * Native 196×273 right-pane orbital/load readout for Space + NAV/ORBIT modes
   * (zero non-uniform scaling; keeps core readouts clear of the bottom alert strip at y=269).
   */
  private drawCompactSpaceLoadPanel(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    data: Instruments,
    simTime: number
  ): void {
    const x0 = RIGHT_X + 8;
    const w = RIGHT_W - 16;
    const xMid = RIGHT_X + RIGHT_W * 0.5;
    const xRight = RIGHT_X + RIGHT_W - 8;
    const gold = '#ffcf65';
    const cyan = '#54ffeb';
    const white = '#f1ffff';
    const red = '#ff5890';
    const emerald = '#58ffae';

    ctx.save();
    ctx.fillStyle = '#03131b';
    ctx.fillRect(RIGHT_X, RIGHT_Y, RIGHT_W, RIGHT_H);
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.32)';
    ctx.lineWidth = 1;
    ctx.strokeRect(RIGHT_X + 0.5, RIGHT_Y + 0.5, RIGHT_W - 1, RIGHT_H - 1);

    // Row 1: Atmospheric layer & Karman %
    const layerTag = data.atmosphereLayer === 'EXOSPHERE' ? 'EXO' : data.atmosphereLayer;
    const karmPct = Math.round(clamp(data.karmanFraction ?? 0, 0, 1.5) * 100);
    ctx.font = 'bold 12px monospace';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9eefff';
    ctx.fillText(`LAYER ${layerTag}`, x0, 41, w * 0.54);
    ctx.textAlign = 'right';
    ctx.fillStyle = karmPct >= 95 ? gold : cyan;
    ctx.fillText(`KARM ${karmPct}%`, xRight, 41, w * 0.46);

    ctx.fillStyle = 'rgba(0, 245, 255, 0.22)';
    ctx.fillRect(x0, 47, w, 1);

    // Row 2: Crisp twin HULL g / SEAT g numerical readouts
    ctx.textAlign = 'left';
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = gold;
    ctx.fillText('HULL g', x0, 62, w * 0.48);
    ctx.font = 'bold 21px monospace';
    ctx.fillText(data.hull.toFixed(1), x0, 82, w * 0.48);

    ctx.textAlign = 'right';
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = data.overload ? red : cyan;
    ctx.fillText('SEAT g', xRight, 62, w * 0.48);
    ctx.font = 'bold 21px monospace';
    ctx.fillText(data.seat.toFixed(1), xRight, 82, w * 0.48);

    // Row 3: Live 6-second G-trace sparkline (1:1 aspect, zero allocations)
    const gx = x0;
    const gy = 90;
    const gw = w;
    const gh = 64;
    const gSpan = 6;
    const gMapY = (g: number) => gy + gh * 0.5 - clamp(g, -16, 16) * ((gh * 0.46) / 16);

    ctx.fillStyle = '#041a24';
    ctx.fillRect(gx, gy, gw, gh);
    // Safe physiological band (-2.6g .. +7.5g)
    const ySafeTop = gMapY(7.5);
    const ySafeBot = gMapY(-2.6);
    ctx.fillStyle = data.agsmActive ? 'rgba(88, 255, 174, 0.11)' : 'rgba(84, 255, 235, 0.06)';
    ctx.fillRect(gx, ySafeTop, gw, ySafeBot - ySafeTop);

    ctx.fillStyle = '#183c49';
    ctx.fillRect(gx, gMapY(8), gw, 1);
    ctx.fillRect(gx, gMapY(-8), gw, 1);
    ctx.fillStyle = '#377078';
    ctx.fillRect(gx, gMapY(0), gw, 1);
    ctx.strokeStyle =
      data.motorSteadiness < 0.92
        ? data.motorSteadiness < 0.65
          ? red
          : '#ff9f1c'
        : 'rgba(84, 255, 235, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(gx + 0.5, gy + 0.5, gw - 1, gh - 1);

    const live = this.loads.live;
    const bufSize = live.time.length;
    const drawTrace = (values: Float64Array, color: string, lineWidth: number) => {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      let started = false;
      for (let j = live.count; j > 0; j--) {
        const idx = (live.head + bufSize - j) % bufSize;
        const frac = (live.time[idx] - (simTime - gSpan)) / gSpan;
        if (frac < 0 || frac > 1) continue;
        const px = gx + frac * gw;
        const py = gMapY(values[idx]);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      if (started) ctx.stroke();
    };
    drawTrace(live.hull, gold, 2.2);
    drawTrace(live.seat, data.overload ? red : cyan, 1.5);
    if (live.count > 0) {
      const tipIdx = (live.head + bufSize - 1) % bufSize;
      const tipFrac = clamp((live.time[tipIdx] - (simTime - gSpan)) / gSpan, 0, 1);
      const tipX = gx + tipFrac * gw;
      ctx.fillStyle = '#fff2c2';
      ctx.beginPath();
      ctx.arc(tipX, gMapY(live.hull[tipIdx]), 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = data.overload ? '#ff9bb8' : '#d6ffff';
      ctx.beginPath();
      ctx.arc(tipX, gMapY(live.seat[tipIdx]), 1.9, 0, Math.PI * 2);
      ctx.fill();
    }

    // Row 4: G-suit reserve bar (RSV %)
    const rsvColor = data.reserve !== null && data.reserve < 0.2 ? red : cyan;
    ctx.font = 'bold 13px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = white;
    ctx.fillText('RSV', x0, 174, 42);
    ctx.textAlign = 'right';
    ctx.fillStyle = rsvColor;
    ctx.fillText(data.reserve === null ? '—' : `${Math.round(data.reserve * 100)}%`, xRight, 174, w - 46);
    ctx.fillStyle = '#1f404c';
    ctx.fillRect(x0, 180, w, 7);
    if (data.reserve !== null) {
      ctx.fillStyle = rsvColor;
      ctx.fillRect(x0, 180, w * clamp(data.reserve, 0, 1), 7);
    }

    // Row 5: CHAIN & FLOW readouts
    const chain = Math.min(10, Math.round(data.flight?.flowChain ?? craft.aero.flowChainRank ?? 0));
    const flowPct = Math.round(clamp(craft.aero.laminarFlowScore ?? 0, 0, 1) * 100);
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = chain >= 1 ? gold : '#7fb4c4';
    ctx.fillText(chain >= 1 ? `CHAIN x${chain}` : 'CHAIN —', x0, 207, w * 0.5);
    ctx.textAlign = 'right';
    ctx.fillStyle = flowPct >= 75 ? emerald : cyan;
    ctx.fillText(`FLOW ${flowPct}%`, xRight, 207, w * 0.5);

    // Row 6: Reentry heat bar or AGSM / steady / altitude context
    ctx.fillStyle = 'rgba(0, 245, 255, 0.2)';
    ctx.fillRect(x0, 216, w, 1);
    const heat = clamp(data.reentryHeat ?? 0, 0, 1);
    if (heat > 0.08) {
      const heatCol = heat > 0.65 ? red : heat > 0.35 ? '#ff9f1c' : gold;
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = heatCol;
      ctx.fillText(`HEAT ${Math.round(heat * 100)}%`, x0, 234, w);
      ctx.fillStyle = 'rgba(255, 88, 144, 0.2)';
      ctx.fillRect(x0, 239, w, 5);
      ctx.fillStyle = heatCol;
      ctx.fillRect(x0, 239, w * heat, 5);
    } else if (data.agsmActive) {
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = emerald;
      ctx.fillText('AGSM BRACE ACTIVE', xMid, 236, w);
    } else {
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#9eefff';
      ctx.fillText(`CRADLE ${data.rating === null ? '—' : data.rating + 'g'}`, x0, 236, w * 0.58);
      ctx.textAlign = 'right';
      ctx.fillStyle = data.motorSteadiness < 0.92 ? '#ff9f1c' : '#9eefff';
      ctx.fillText(`${Math.round(data.motorSteadiness * 100)}%`, xRight, 236, w * 0.42);
    }

    // Row 7: Entry corridor / carve stage (safely above y=269 alert strip)
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    const reentryHeatPanel = clamp(
      craft.aero.reentryHeatFactor ?? craft.flight?.reentryHeat ?? 0,
      0,
      1
    );
    const karmanMPanel = craft.flight?.karmanAltitudeM ?? 1200;
    const karmanFracPanel = clamp(
      data.karmanFraction ??
        craft.aero.karmanFraction ??
        craft.pos.y / Math.max(200, karmanMPanel),
      0,
      1.5
    );
    const speedPanel = Math.hypot(craft.vel.x, craft.vel.y, craft.vel.z);
    const showCorridorPanel =
      Boolean(data.entryCorridor) &&
      !(karmanFracPanel >= 1.02 && reentryHeatPanel <= 0.05) &&
      (reentryHeatPanel > 0.05 ||
        (craft.vel.y < -4 &&
          karmanFracPanel >= 0.48 &&
          karmanFracPanel < 1.02 &&
          speedPanel >= 80));
    const stageTag =
      data.timingGrade ||
      (showCorridorPanel && data.entryCorridor ? data.entryCorridor : data.carve.toUpperCase());
    ctx.fillStyle = data.timingGrade === 'PERFECT' ? gold : data.timingGrade === 'CLEAN' ? emerald : '#b8e8f2';
    ctx.fillText(stageTag, xMid, 258, w);

    ctx.restore();
  }

  /** Keep the keys in the same places through mode changes. A solid
   * inverted tab remains legible even with saturation turned down. */
  private drawModeHeaderBar(
    ctx: CanvasRenderingContext2D,
    mode: CrtDisplayMode,
    radioRxActive: boolean,
    tactical: CrtTacticalContext | null,
    beatPhase: number,
    loadPage: boolean,
    polar: boolean,
    tailTab: boolean,
    craft?: AircraftState
  ): void {
    const height = 21;
    ctx.save();
    ctx.fillStyle = '#071520';
    ctx.fillRect(HEADER_X, HEADER_Y, HEADER_W, height);
    ctx.textAlign = 'center';
    ctx.font = loadPage ? 'bold 19px monospace' : 'bold 18px monospace';
    const tab = (x: number, w: number, text: string, active: boolean, tint: string) => {
      if (active) {
        ctx.fillStyle = tint;
        ctx.fillRect(x, HEADER_Y, w, height);
      }
      ctx.fillStyle = active ? '#00111d' : '#bef5ff';
      ctx.fillText(text, x + w / 2, 17, w - 8);
    };
    // Clear the two projecting brow bolts at the left edge of Sol's glass,
    // with 7px inter-tab gutters so tabs remain distinct at 720p.
    tab(63, 96, polar ? '1 POLAR' : '1 AERO', mode === 'aero', '#5af4ff');
    tab(166, 82, '2 NAV', mode === 'nav', '#42ffd2');
    tab(255, 110, '3 ORBIT', mode === 'orbit', '#ffd166');
    const flowChain = Math.min(
      10,
      Math.max(0, Math.round(craft?.aero.flowChainRank ?? craft?.flight?.flowChain ?? 0))
    );
    const isPerfect = (craft?.aero.timingGrade ?? '') === 'PERFECT';
    const isGold = isPerfect || flowChain >= 4;
    const test = (tactical?.biteTestRemaining ?? 0) > 0;
    const rightLabel = test
      ? 'BITE 10CH'
      : radioRxActive
        ? 'VHF 243'
        : tailTab
          ? 'TAIL LIVE'
          : isPerfect
            ? flowChain >= 1
              ? `x${flowChain}★PERF`
              : '★PERF'
            : flowChain >= 1
              ? `CHAIN x${flowChain}`
              : 'TAB/CLK';
    const rightActive = test || radioRxActive || tailTab || flowChain >= 1 || isPerfect;
    const rightTint = tailTab
      ? '#80bdff'
      : test && beatPhase < 0.5
        ? '#42ffd2'
        : isGold && !radioRxActive
          ? '#ffd166'
          : flowChain >= 1 && !radioRxActive
            ? '#38f8b0'
            : '#ffbf59';
    tab(372, 126, rightLabel, rightActive, rightTint);
    ctx.restore();
  }

  /**
   * Live atmospheric OAT temperature (°C), Relative Humidity (%), and active weather micro-badge
   * cleanly seated in the top-right header of the CL-α scope.
   */
  private drawClimateHeaderStrip(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    signals?: SimSignals
  ): void {
    const tempC = craft.aero.tempC ?? signals?.tempC ?? 8;
    const humidity = clamp(craft.aero.humidity ?? signals?.humidity ?? 0.55, 0, 1);
    const icing = clamp(craft.aero.icingFactor ?? signals?.icingFactor ?? 0, 0, 1);
    const frost = craft.aero.frostOnGlass ?? signals?.frostOnGlass ?? 0;
    const rain = craft.aero.rainOnGlass ?? signals?.rainOnGlass ?? 0;
    const inCloud = craft.aero.inCloudFactor ?? signals?.inCloudFactor ?? 0;
    const spray = craft.aero.seaSprayOnGlass ?? signals?.seaSprayOnGlass ?? 0;
    const mist = craft.aero.mistOnGlass ?? signals?.mistOnGlass ?? 0;
    const dust = craft.aero.dustOnGlass ?? signals?.dustOnGlass ?? 0;

    let wxTag = 'CLR';
    let wxColor = 'rgba(130, 224, 245, 0.78)';
    let wxBg = 'rgba(0, 245, 255, 0.08)';
    let wxBorder = 'rgba(0, 245, 255, 0.28)';

    const iceWarning = icing > 0.08 || frost > 0.15;

    if (iceWarning) {
      wxTag = 'ICE';
      wxColor = '#ffe08a';
      wxBg = 'rgba(255, 174, 32, 0.28)';
      wxBorder = '#ffba24';
    } else if (frost > 0.06) {
      wxTag = 'FRST';
      wxColor = '#d6f7ff';
      wxBg = 'rgba(130, 225, 255, 0.22)';
      wxBorder = '#9ef3ff';
    } else if (rain > 0.14) {
      wxTag = 'RAIN';
      wxColor = '#8ef6ff';
      wxBg = 'rgba(0, 215, 255, 0.22)';
      wxBorder = '#00f5ff';
    } else if (inCloud > 0.18) {
      wxTag = 'CLD';
      wxColor = '#e6f4ff';
      wxBg = 'rgba(190, 225, 255, 0.2)';
      wxBorder = '#a8d8ff';
    } else if (spray > 0.08) {
      wxTag = 'SPRY';
      wxColor = '#7efce8';
      wxBg = 'rgba(0, 240, 210, 0.22)';
      wxBorder = '#36f5d8';
    } else if (mist > 0.2) {
      wxTag = 'MIST';
      wxColor = '#a6f9ff';
      wxBg = 'rgba(0, 235, 245, 0.18)';
      wxBorder = '#5ceeff';
    } else if (dust > 0.14) {
      wxTag = 'DUST';
      wxColor = '#ffe29c';
      wxBg = 'rgba(255, 196, 86, 0.24)';
      wxBorder = '#ffd166';
    }

    const badgeW = 33;
    const badgeH = 11.5;
    const badgeX = SCOPE_X + SCOPE_W - badgeW - 6;
    const badgeY = SCOPE_Y + 3.5;
    ctx.fillStyle = wxBg;
    ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
    ctx.strokeStyle = wxBorder;
    ctx.lineWidth = iceWarning ? 1.3 : 1;
    ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1);

    ctx.font = 'bold 7.8px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = wxColor;
    ctx.textAlign = 'center';
    ctx.fillText(wxTag, badgeX + badgeW * 0.5, badgeY + 8.6);

    const tempRound = Math.round(tempC);
    const tempSign = tempRound >= 0 ? '+' : '';
    const humPct = Math.round(humidity * 100);
    const oatColor =
      iceWarning ? '#ffd166' : tempC <= -1 ? '#b8f2ff' : tempC >= 32 ? '#ffd166' : '#9eefff';

    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(158, 239, 255, 0.85)';
    ctx.fillText(`HUM ${humPct}%`, badgeX - 6, SCOPE_Y + 12.6);

    ctx.fillStyle = oatColor;
    ctx.fillText(`OAT ${tempSign}${tempRound}°C`, badgeX - 56, SCOPE_Y + 12.6);
    ctx.textAlign = 'left';

    // Amber wing-icing drag penalty & accretion severity micro-indicator inside lower-left scope corner
    if (iceWarning) {
      const severity = clamp(Math.max(icing, frost * 0.72), 0.08, 1);
      const dragPenaltyPct = Math.max(1, Math.round(severity * 18));
      const boxX = SCOPE_PLOT_X + 5;
      const boxY = SCOPE_PLOT_Y + SCOPE_PLOT_H - 17;
      const boxW = 122;
      const boxH = 14;

      ctx.fillStyle = 'rgba(38, 24, 6, 0.86)';
      ctx.fillRect(boxX, boxY, boxW, boxH);
      ctx.strokeStyle = '#ffba24';
      ctx.lineWidth = 1.1;
      ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);

      ctx.font = 'bold 7.8px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#ffe08a';
      ctx.fillText(`ICE +${dragPenaltyPct}% CD`, boxX + 5, boxY + 9.6);

      const barX = boxX + 75;
      const barY = boxY + 4;
      const barW = 41;
      const barH = 6;
      ctx.fillStyle = 'rgba(255, 190, 50, 0.18)';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = severity > 0.55 ? '#ff9f1c' : '#ffd166';
      ctx.fillRect(barX, barY, barW * severity, barH);
    }
  }

  /**
   * MODE 1 (AERO): Real-time CL-α Goman-Khrabrov Hysteresis Scope with:
   * - Green L/D MAX optimal glide diamond (α ≈ +4.5°) on the lift curve
   * - Cyan CLIMB carrot (α ≈ +8.5°) on the lift curve
   * - Live icing-degraded stall knee (α_stall) shifting inward dynamically with wing icing
   * - Live trim vertical rail + α-axis trim caret
   */
  private drawLissajousScope(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    signals?: SimSignals
  ): void {
    const plotX = SCOPE_PLOT_X;
    const plotY = SCOPE_PLOT_Y;
    const plotW = SCOPE_PLOT_W;
    const plotH = SCOPE_PLOT_H;
    const cx = plotX + plotW * 0.5;
    const cy = plotY + plotH * 0.63;

    const trimPitch = clamp(craft.controls.trimPitch ?? 0, -1, 1);
    const trimDir = craft.controls.trimRateDir ?? 0;
    const liveAlphaDeg = (craft.aero.alpha * 180) / Math.PI;
    const icing = clamp(craft.aero.icingFactor ?? signals?.icingFactor ?? 0, 0, 1);

    // --- Live Icing-Degraded Stall Knee (α_stall shifts inward from 15.2° when wing icing builds!) ---
    const liveStallDeg = 15.2 * (1 - 0.28 * icing);
    if (icing > 0.04) {
      const iceStallHalfW = (liveStallDeg / 32) * (plotW * 0.47);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = icing > 0.35 ? '#ff9f1c' : '#ffd166';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + iceStallHalfW, plotY + 2);
      ctx.lineTo(cx + iceStallHalfW, plotY + plotH - 2);
      ctx.moveTo(cx - iceStallHalfW, plotY + 2);
      ctx.lineTo(cx - iceStallHalfW, plotY + plotH - 2);
      ctx.stroke();
      ctx.restore();

      ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#ffe08a';
      ctx.fillText(`αs ${liveStallDeg.toFixed(1)}°`, cx + iceStallHalfW - 34, plotY + 20);
    }

    // --- Green L/D MAX Optimal Glide Diamond (α ≈ +4.5°) plotted directly on the lift curve ---
    const ldAlphaDeg = 4.5;
    const ldCl = evalRefPolarCl(ldAlphaDeg);
    const ldX = cx + (ldAlphaDeg / 32) * (plotW * 0.47);
    const ldY = cy - (ldCl / 2.4) * (plotH * 0.54);
    const onLdSweetSpot = Math.abs(liveAlphaDeg - ldAlphaDeg) < 1.6 && !craft.aero.isStalled;

    if (onLdSweetSpot) {
      ctx.fillStyle = 'rgba(66, 255, 210, 0.22)';
      ctx.beginPath();
      ctx.arc(ldX, ldY, 9.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = '#42ffd2';
    ctx.fillStyle = onLdSweetSpot ? '#42ffd2' : 'rgba(66, 255, 210, 0.32)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(ldX, ldY - 5.2);
    ctx.lineTo(ldX + 5.2, ldY);
    ctx.lineTo(ldX, ldY + 5.2);
    ctx.lineTo(ldX - 5.2, ldY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#42ffd2';
    ctx.fillText('L/D', ldX - 24, ldY - 5);

    // --- Cyan CLIMB Carrot (α ≈ +8.5°) plotted directly on the lift curve ---
    const climbAlphaDeg = 8.5;
    const climbCl = evalRefPolarCl(climbAlphaDeg);
    const clbX = cx + (climbAlphaDeg / 32) * (plotW * 0.47);
    const clbY = cy - (climbCl / 2.4) * (plotH * 0.54);
    const onClimbSweetSpot = Math.abs(liveAlphaDeg - climbAlphaDeg) < 1.6 && !craft.aero.isStalled;

    ctx.strokeStyle = '#00f5ff';
    ctx.fillStyle = onClimbSweetSpot ? '#00f5ff' : 'rgba(0, 245, 255, 0.34)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(clbX, clbY - 5.8);
    ctx.lineTo(clbX + 4.8, clbY + 3.4);
    ctx.lineTo(clbX, clbY + 1.1);
    ctx.lineTo(clbX - 4.8, clbY + 3.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#7ef9ff';
    ctx.fillText('CLB', clbX + 6, clbY - 2);

    // --- Split Port / Starboard Wing Attachment Bar (live asymmetric stall & wing-drop monitor!) ---
    const leftSep = clamp(craft.aero.leftWingSepX ?? craft.aero.separationX ?? 1, 0, 1);
    const rightSep = clamp(craft.aero.rightWingSepX ?? craft.aero.separationX ?? 1, 0, 1);
    const wingAsym = Math.abs(leftSep - rightSep);
    const lrBoxW = 104;
    const lrBoxH = 14;
    const lrBoxX = plotX + plotW - lrBoxW - 4;
    const lrBoxY = plotY + plotH - lrBoxH - 3;
    ctx.fillStyle = 'rgba(4, 14, 24, 0.82)';
    ctx.fillRect(lrBoxX, lrBoxY, lrBoxW, lrBoxH);
    ctx.strokeStyle =
      Math.min(leftSep, rightSep) < 0.45
        ? '#ff3ea5'
        : wingAsym > 0.12
          ? '#ffd166'
          : 'rgba(0, 245, 255, 0.36)';
    ctx.lineWidth = 1;
    ctx.strokeRect(lrBoxX + 0.5, lrBoxY + 0.5, lrBoxW - 1, lrBoxH - 1);

    const segW = 34;
    const segH = 5.5;
    const segY = lrBoxY + 4.2;
    ctx.font = 'bold 7.4px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = wingSepColor(leftSep);
    ctx.fillText('L', lrBoxX + 3.5, lrBoxY + 9.8);
    ctx.fillStyle = 'rgba(0, 245, 255, 0.14)';
    ctx.fillRect(lrBoxX + 11, segY, segW, segH);
    ctx.fillStyle = wingSepColor(leftSep);
    ctx.fillRect(lrBoxX + 11 + segW * (1 - leftSep), segY, segW * leftSep, segH);

    // Center fuselage separator tick
    ctx.fillStyle = 'rgba(210, 245, 255, 0.72)';
    ctx.fillRect(lrBoxX + 49.5, lrBoxY + 2.5, 1.5, lrBoxH - 5);

    ctx.fillStyle = 'rgba(0, 245, 255, 0.14)';
    ctx.fillRect(lrBoxX + 55, segY, segW, segH);
    ctx.fillStyle = wingSepColor(rightSep);
    ctx.fillRect(lrBoxX + 55, segY, segW * rightSep, segH);
    ctx.fillStyle = wingSepColor(rightSep);
    ctx.fillText('R', lrBoxX + 93, lrBoxY + 9.8);

    // Highlight asymmetric wing-drop alert tag directly above the L/R bar when one wing stalls first
    if (wingAsym > 0.14 && Math.min(leftSep, rightSep) < 0.65) {
      const asymTag = leftSep < rightSep ? 'L-WING DROP' : 'R-WING DROP';
      ctx.font = 'bold 7.4px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#ff3ea5';
      ctx.textAlign = 'right';
      ctx.fillText(asymTag, lrBoxX + lrBoxW - 2, lrBoxY - 3);
      ctx.textAlign = 'left';
    }

    // Leeward mountain-wave rotor turbulence / sink indicator (upper-right at plotY + 31,
    // cleanly below both static +15° at plotY + 10 and live icing αs at plotY + 20!)
    const rotorTurb = clamp(craft.aero.rotorTurbulence ?? 0, 0, 1);
    const leeSink = Math.max(0, craft.aero.leeSink ?? 0);
    if (rotorTurb > 0.25 || leeSink > 3.2) {
      const leeLabel =
        rotorTurb > 0.35
          ? `LEE ROTOR -${Math.round(leeSink)}M/S`
          : `LEE SINK -${Math.round(leeSink)}M/S`;
      ctx.font = 'bold 7.2px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = rotorTurb > 0.55 ? '#ff7a3d' : '#ffd166';
      ctx.textAlign = 'right';
      ctx.fillText(leeLabel, plotX + plotW - 5, plotY + 31);
      ctx.textAlign = 'left';
    }

    // Dewpoint vapor condensation & ground-effect surface wake readout (bottom-left of scope,
    // shifted cleanly above the ICE +XX% CD warning box whenever icing/frost is active!)
    const condInt = clamp(craft.aero.condensationIntensity ?? 0, 0, 1);
    const wakeInt = clamp(craft.aero.surfaceWakeIntensity ?? 0, 0, 1);
    const wakeKind = craft.aero.surfaceWakeKind ?? 'none';
    if (condInt > 0.15 || (wakeInt > 0.15 && wakeKind !== 'none')) {
      const frost = craft.aero.frostOnGlass ?? signals?.frostOnGlass ?? 0;
      const iceWarning = icing > 0.08 || frost > 0.15;
      ctx.font = 'bold 7.2px ui-monospace, SFMono-Regular, monospace';
      let tagY = iceWarning ? plotY + plotH - 22 : plotY + plotH - 5;
      if (wakeInt > 0.15 && wakeKind !== 'none') {
        const wakeTag =
          wakeKind === 'water'
            ? 'WAKE SPRAY'
            : wakeKind === 'snow'
              ? 'WAKE SNOW'
              : wakeKind === 'sand'
                ? 'WAKE SAND'
                : 'WAKE MIST';
        ctx.fillStyle = wakeKind === 'sand' ? '#ffd166' : '#7ef9ff';
        ctx.fillText(wakeTag, plotX + 18, tagY);
        tagY -= 10;
      }
      if (condInt > 0.15) {
        const dpVal = Math.round(craft.aero.dewpointC ?? 10);
        ctx.fillStyle = '#d8f6ff';
        ctx.fillText(`VAPOR DP ${dpVal >= 0 ? '+' : ''}${dpVal}°`, plotX + 18, tagY);
      }
    }

    // --- Live Trim Vertical Rail (left edge of scope) ---
    const railX = SCOPE_X + 8;
    const railTop = plotY + 10;
    const railH = plotH - 20;
    const railMidY = railTop + railH * 0.5;

    ctx.fillStyle = 'rgba(255, 209, 102, 0.14)';
    ctx.fillRect(railX - 2, railTop, 4, railH);
    ctx.fillStyle = 'rgba(0, 245, 255, 0.65)';
    ctx.fillRect(railX - 5, railMidY - 0.5, 10, 1.5);

    const trimY = railMidY - trimPitch * (railH * 0.46);
    ctx.fillStyle = trimDir !== 0 ? '#ffe599' : '#ffd166';
    const barMinY = Math.min(railMidY, trimY);
    ctx.fillRect(railX - 2, barMinY, 4, Math.abs(trimY - railMidY));

    ctx.beginPath();
    ctx.moveTo(railX + 9, trimY);
    ctx.lineTo(railX + 3, trimY - 3.8);
    ctx.lineTo(railX + 3, trimY + 3.8);
    ctx.closePath();
    ctx.fill();

    // --- Live Trim Tick along horizontal alpha axis + active trim guide line ---
    const trimAlphaDeg = trimPitch * 12;
    const trimAxisX = cx + (trimAlphaDeg / 32) * (plotW * 0.47);
    if (trimDir !== 0) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.42)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(railX + 9, trimY);
      ctx.lineTo(trimAxisX, trimY);
      ctx.lineTo(trimAxisX, cy);
      ctx.stroke();
      ctx.restore();
    }
    ctx.fillStyle = trimDir !== 0 ? '#ffe599' : '#ffd166';
    ctx.beginPath();
    ctx.moveTo(trimAxisX, cy - 2);
    ctx.lineTo(trimAxisX - 4.8, cy - 8.5);
    ctx.lineTo(trimAxisX + 4.8, cy - 8.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(trimAxisX - 0.75, cy - 2, 1.5, 6);

    // --- Goman-Khrabrov Hysteresis Phosphor Loop ---
    if (this.historyCount > 1) {
      const startIdx = this.historyCount < MAX_HISTORY ? 0 : this.historyHead;

      let prevIdx = startIdx;
      for (let step = 1; step < this.historyCount; step++) {
        const curIdx = (startIdx + step) % MAX_HISTORY;
        const p0 = this.history[prevIdx];
        const p1 = this.history[curIdx];
        prevIdx = curIdx;

        const ageFrac = step / this.historyCount;
        const x0 = cx + (p0.alphaDeg / 32) * (plotW * 0.47);
        const y0 = cy - (p0.cl / 2.4) * (plotH * 0.54);
        const x1 = cx + (p1.alphaDeg / 32) * (plotW * 0.47);
        const y1 = cy - (p1.cl / 2.4) * (plotH * 0.54);

        const isAttached = p1.sepX > 0.65;
        const isSoar = isAttached && p1.soar > 0.25;
        const alphaCore = 0.14 + ageFrac * 0.86;

        if (ageFrac > 0.45) {
          ctx.strokeStyle = isSoar
            ? `rgba(255, 209, 102, ${ageFrac * 0.24})`
            : isAttached
              ? `rgba(0, 245, 255, ${ageFrac * 0.24})`
              : `rgba(255, 62, 165, ${ageFrac * 0.28})`;
          ctx.lineWidth = 4.4 + ageFrac * 2.0;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }

        ctx.strokeStyle = isSoar
          ? `rgba(255, 209, 102, ${alphaCore})`
          : isAttached
            ? `rgba(0, 245, 255, ${alphaCore})`
            : `rgba(255, 62, 165, ${alphaCore})`;
        ctx.lineWidth = 1.4 + ageFrac * 1.7;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // Live electron beam dot + fine crosshair
      const lastIdx = (this.historyHead - 1 + MAX_HISTORY) % MAX_HISTORY;
      const last = this.history[lastIdx];
      const lx = cx + (last.alphaDeg / 32) * (plotW * 0.47);
      const ly = cy - (last.cl / 2.4) * (plotH * 0.54);
      const beamColor = last.sepX > 0.65 ? '#00f5ff' : '#ff3ea5';

      ctx.strokeStyle = last.sepX > 0.65 ? 'rgba(0, 245, 255, 0.55)' : 'rgba(255, 62, 165, 0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(lx, ly, 7.2, 0, Math.PI * 2);
      ctx.moveTo(lx - 10.5, ly);
      ctx.lineTo(lx - 5, ly);
      ctx.moveTo(lx + 5, ly);
      ctx.lineTo(lx + 10.5, ly);
      ctx.moveTo(lx, ly - 10.5);
      ctx.lineTo(lx, ly - 5);
      ctx.moveTo(lx, ly + 5);
      ctx.lineTo(lx, ly + 10.5);
      ctx.stroke();

      ctx.fillStyle = last.sepX > 0.65 ? (onLdSweetSpot ? '#8cffea' : '#ccfaff') : beamColor;
      ctx.beginPath();
      ctx.arc(lx, ly, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bottom numeric telemetry strip inside scope
    const aDeg = liveAlphaDeg.toFixed(1);
    const trmPct = Math.round(trimPitch * 100);
    const trmStr = `${trmPct >= 0 ? '+' : ''}${trmPct}%`;
    ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = craft.aero.isStalled ? '#ff3ea5' : onLdSweetSpot ? '#42ffd2' : '#9eefff';
    ctx.fillText(
      `α:${aDeg}°  CL:${craft.aero.cl.toFixed(2)}  X:${Math.round(craft.aero.separationX * 100)}%`,
      SCOPE_X + 9,
      SCOPE_Y + SCOPE_H - 6
    );
    ctx.fillStyle = trimDir !== 0 ? '#ffe599' : '#ffd166';
    ctx.textAlign = 'right';
    ctx.fillText(`TRM:${trmStr}`, SCOPE_X + SCOPE_W - 9, SCOPE_Y + SCOPE_H - 6);
    ctx.textAlign = 'left';
  }

  /**
   * 1979 Vector Forward-Looking Terrain Elevation Profile strip + 4.0-Second Velocity-Projected
   * Trajectory Vector showing immediately whether the current flight path clears the terrain crest ahead!
   */
  private drawForwardTerrainProfile(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    beatPhase: number,
    terrainWarnFlag: boolean
  ): void {
    const stripX = RADAR_STRIP_X;
    const stripY = RADAR_STRIP_Y;
    const stripW = RADAR_STRIP_W;
    const stripH = RADAR_STRIP_H;

    const headerH = 11;
    const axisBandH = 10;
    const topCeilY = stripY + headerH + 2;
    const floorBottomY = stripY + stripH - axisBandH;
    const datumY = topCeilY + 12;
    const plotLeft = stripX + 12;
    const plotSpanW = stripW - 18;

    ctx.fillStyle = 'rgba(2, 8, 19, 0.88)';
    ctx.fillRect(stripX, stripY, stripW, stripH);

    ctx.fillStyle = 'rgba(0, 245, 255, 0.08)';
    ctx.fillRect(stripX + 1, stripY + 1, stripW - 2, headerH);

    ctx.strokeStyle = 'rgba(0, 245, 255, 0.36)';
    ctx.lineWidth = 1;
    ctx.strokeRect(stripX, stripY, stripW, stripH);

    ctx.strokeStyle = 'rgba(0, 245, 255, 0.22)';
    ctx.beginPath();
    ctx.moveTo(stripX + 1, stripY + headerH + 0.5);
    ctx.lineTo(stripX + stripW - 1, stripY + headerH + 0.5);
    ctx.moveTo(plotLeft, floorBottomY + 0.5);
    ctx.lineTo(plotLeft + plotSpanW, floorBottomY + 0.5);
    ctx.stroke();

    // Vertical range gridlines & crisp numeric range ticks (200..800m across 35..840m sweep)
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = 1; t <= 4; t++) {
      const rangeM = t * 200;
      const frac = clamp((rangeM - 35) / 805, 0, 1);
      const tx = Math.round(plotLeft + frac * plotSpanW) + 0.5;
      ctx.moveTo(tx, topCeilY);
      ctx.lineTo(tx, floorBottomY + 2.5);
    }
    ctx.stroke();

    ctx.font = 'bold 7.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = 'rgba(136, 234, 248, 0.78)';
    ctx.textAlign = 'center';
    for (let t = 1; t <= 4; t++) {
      const rangeM = t * 200;
      const frac = clamp((rangeM - 35) / 805, 0, 1);
      const tx = plotLeft + frac * plotSpanW;
      const label = t === 4 ? '800m' : `${rangeM}`;
      ctx.fillText(label, t === 4 ? tx - 4 : tx, stripY + stripH - 2);
    }
    ctx.textAlign = 'left';

    // Craft altitude datum line (0m relative elevation)
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.62)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(plotLeft, datumY);
    ctx.lineTo(plotLeft + plotSpanW, datumY);
    ctx.stroke();
    ctx.restore();

    // Crisp craft nose reference chevron on left edge of datum line
    ctx.fillStyle = '#5cfaff';
    ctx.beginPath();
    ctx.moveTo(stripX + 10.5, datumY);
    ctx.lineTo(stripX + 3, datumY - 3.4);
    ctx.lineTo(stripX + 4.8, datumY);
    ctx.lineTo(stripX + 3, datumY + 3.4);
    ctx.closePath();
    ctx.fill();

    const profile = craft.aero.forwardTerrainProfile ?? EMPTY_PROFILE;
    const hasProfile = profile.length >= 2;
    const fallbackRel = -Math.max(0, craft.aero.agl ?? craft.pos.y);
    const count = hasProfile ? profile.length : 16;

    let minRel = Infinity;
    let maxRel = -Infinity;
    let maxAbs = 0;
    let peakIdx = 0;
    for (let i = 0; i < count; i++) {
      const v = hasProfile ? (profile[i] ?? fallbackRel) : fallbackRel;
      if (v < minRel) minRel = v;
      if (v > maxRel) {
        maxRel = v;
        peakIdx = i;
      }
      const av = Math.abs(v);
      if (av > maxAbs) maxAbs = av;
    }
    if (!Number.isFinite(minRel)) {
      minRel = fallbackRel;
      maxRel = fallbackRel;
      maxAbs = Math.abs(fallbackRel);
    }

    const span = Math.max(90, maxAbs * 1.15);
    const reliefSpan = Math.max(18, maxRel - minRel);
    const scanPhase = (craft.pos.z * 0.018 + craft.pos.x * 0.012) % (Math.PI * 2);
    const flatPlateau = !craft.aero.overWater && maxRel - minRel < 14;
    const invCountMinus1 = 1 / Math.max(1, count - 1);
    const proximityWeight = clamp(1 - -maxRel / 140, 0.25, 0.85);
    const upCap = Math.min(95, span * 0.65);

    // 1. Fill mountain silhouette below profile
    ctx.fillStyle = 'rgba(0, 238, 210, 0.26)';
    ctx.beginPath();
    ctx.moveTo(plotLeft, floorBottomY);
    for (let i = 0; i < count; i++) {
      const frac = i * invCountMinus1;
      const raw = hasProfile ? (profile[i] ?? fallbackRel) : fallbackRel;
      const relH = flatPlateau
        ? raw +
          Math.sin(frac * Math.PI * 2.6 + scanPhase) * 6.5 +
          Math.cos(frac * Math.PI * 5.2 - scanPhase * 0.7) * 3.2
        : raw;
      const px = plotLeft + frac * plotSpanW;
      const py = this.mapRadarElevToY(
        relH,
        datumY,
        topCeilY,
        floorBottomY,
        span,
        upCap,
        maxRel,
        reliefSpan,
        proximityWeight
      );
      ctx.lineTo(px, py);
    }
    ctx.lineTo(plotLeft + plotSpanW, floorBottomY);
    ctx.closePath();
    ctx.fill();

    // 2a. Soft phosphor halo along ridge silhouette
    ctx.strokeStyle = 'rgba(0, 245, 212, 0.3)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const frac = i * invCountMinus1;
      const raw = hasProfile ? (profile[i] ?? fallbackRel) : fallbackRel;
      const relH = flatPlateau
        ? raw +
          Math.sin(frac * Math.PI * 2.6 + scanPhase) * 6.5 +
          Math.cos(frac * Math.PI * 5.2 - scanPhase * 0.7) * 3.2
        : raw;
      const px = plotLeft + frac * plotSpanW;
      const py = this.mapRadarElevToY(
        relH,
        datumY,
        topCeilY,
        floorBottomY,
        span,
        upCap,
        maxRel,
        reliefSpan,
        proximityWeight
      );
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 2b. Primary high-contrast emerald-cyan vector ridge trace
    ctx.strokeStyle = '#3effe4';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const frac = i * invCountMinus1;
      const raw = hasProfile ? (profile[i] ?? fallbackRel) : fallbackRel;
      const relH = flatPlateau
        ? raw +
          Math.sin(frac * Math.PI * 2.6 + scanPhase) * 6.5 +
          Math.cos(frac * Math.PI * 5.2 - scanPhase * 0.7) * 3.2
        : raw;
      const px = plotLeft + frac * plotSpanW;
      const py = this.mapRadarElevToY(
        relH,
        datumY,
        topCeilY,
        floorBottomY,
        span,
        upCap,
        maxRel,
        reliefSpan,
        proximityWeight
      );
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 3. Highlight ridge peaks within 30m of craft altitude in gold & above nose in hot-magenta
    const warnThreshY = this.mapRadarElevToY(
      -30,
      datumY,
      topCeilY,
      floorBottomY,
      span,
      upCap,
      maxRel,
      reliefSpan,
      proximityWeight
    );
    for (let i = 1; i < count; i++) {
      const f0 = (i - 1) * invCountMinus1;
      const f1 = i * invCountMinus1;
      const r0 = hasProfile ? (profile[i - 1] ?? fallbackRel) : fallbackRel;
      const r1 = hasProfile ? (profile[i] ?? fallbackRel) : fallbackRel;
      const h0 = flatPlateau
        ? r0 +
          Math.sin(f0 * Math.PI * 2.6 + scanPhase) * 6.5 +
          Math.cos(f0 * Math.PI * 5.2 - scanPhase * 0.7) * 3.2
        : r0;
      const h1 = flatPlateau
        ? r1 +
          Math.sin(f1 * Math.PI * 2.6 + scanPhase) * 6.5 +
          Math.cos(f1 * Math.PI * 5.2 - scanPhase * 0.7) * 3.2
        : r1;
      if (h0 > -30 || h1 > -30) {
        const x0 = plotLeft + f0 * plotSpanW;
        const y0 = this.mapRadarElevToY(
          h0,
          datumY,
          topCeilY,
          floorBottomY,
          span,
          upCap,
          maxRel,
          reliefSpan,
          proximityWeight
        );
        const x1 = plotLeft + f1 * plotSpanW;
        const y1 = this.mapRadarElevToY(
          h1,
          datumY,
          topCeilY,
          floorBottomY,
          span,
          upCap,
          maxRel,
          reliefSpan,
          proximityWeight
        );
        const aboveNose = h0 > 0 || h1 > 0 || terrainWarnFlag;

        ctx.fillStyle = aboveNose
          ? 'rgba(255, 62, 165, 0.36)'
          : 'rgba(255, 209, 102, 0.3)';
        ctx.beginPath();
        ctx.moveTo(x0, Math.min(floorBottomY, warnThreshY));
        ctx.lineTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1, Math.min(floorBottomY, warnThreshY));
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = aboveNose ? '#ff3ea5' : '#ffd166';
        ctx.lineWidth = aboveNose ? 2.2 : 1.9;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }

    // 4. Peak-crest diamond pip
    const peakFrac = peakIdx * invCountMinus1;
    const peakX = plotLeft + peakFrac * plotSpanW;
    const peakY = this.mapRadarElevToY(
      maxRel,
      datumY,
      topCeilY,
      floorBottomY,
      span,
      upCap,
      maxRel,
      reliefSpan,
      proximityWeight
    );
    ctx.fillStyle = maxRel > 0 ? '#ff3ea5' : maxRel > -30 ? '#ffd166' : '#7ef9ff';
    ctx.beginPath();
    ctx.moveTo(peakX, peakY - 2.6);
    ctx.lineTo(peakX + 2.6, peakY);
    ctx.lineTo(peakX, peakY + 2.6);
    ctx.lineTo(peakX - 2.6, peakY);
    ctx.closePath();
    ctx.fill();

    // Airborne radar samples the surface. A straight-line projection into that
    // surface cannot predict a seabed strike during a cleared dive or breach.
    if (!terrainWarnFlag && craft.aero.overWater && (craft.aero.agl ?? Infinity) < 12 && craft.aero.waterDepth != null) {
      ctx.font = 'bold 8.3px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#42ffd2';
      ctx.fillText('WATERLINE', stripX + 6, stripY + 9);
      ctx.textAlign = 'right';
      ctx.fillText(`COLUMN ${Math.round(craft.aero.waterDepth)}M`, stripX + stripW - 6, stripY + 9);
      ctx.textAlign = 'left';
      return;
    }

    // 5. 4.0-Second Velocity-Projected Trajectory Line (clears or impacts terrain crest!)
    const vHoriz = Math.max(18, Math.hypot(craft.vel.x, craft.vel.z));
    const vy = craft.vel.y;
    const maxSampleDist = 840;
    const projHoriz4s = Math.min(maxSampleDist, vHoriz * 4.0);
    const tEnd = projHoriz4s / vHoriz;
    let minPathClearance = Infinity;
    let impactT = -1;
    const trajSteps = 8;

    for (let s = 1; s <= trajSteps; s++) {
      const t = (tEnd * s) / trajSteps;
      const distM = vHoriz * t;
      const pathRelY = vy * t;
      // Interpolate forwardTerrainProfile at distM (sample i is at (i+1)*35m)
      const fIdx = clamp(distM / 35 - 1, 0, count - 1);
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(count - 1, i0 + 1);
      const fracI = fIdx - i0;
      const t0 = hasProfile ? (profile[i0] ?? fallbackRel) : fallbackRel;
      const t1 = hasProfile ? (profile[i1] ?? fallbackRel) : fallbackRel;
      const terrainRelAtDist = t0 + (t1 - t0) * fracI;
      const clr = pathRelY - terrainRelAtDist;
      if (clr < minPathClearance) {
        minPathClearance = clr;
      }
      if (impactT < 0 && clr < 10) {
        impactT = t;
      }
    }

    const pathConflict = impactT >= 0 || minPathClearance < 10;
    const pathTight = !pathConflict && minPathClearance < 28;
    const trajColor = pathConflict
      ? beatPhase < 0.5
        ? '#ff3ea5'
        : '#ffd166'
      : pathTight
        ? '#ffd166'
        : '#42ffd2';

    const endDistFrac = clamp((projHoriz4s - 35) / 805, 0.08, 1);
    const endX = plotLeft + endDistFrac * plotSpanW;
    const endRelY = vy * tEnd;
    const endY = this.mapRadarElevToY(
      endRelY,
      datumY,
      topCeilY,
      floorBottomY,
      span,
      upCap,
      maxRel,
      reliefSpan,
      proximityWeight
    );

    ctx.save();
    ctx.strokeStyle = trajColor;
    ctx.lineWidth = pathConflict ? 2.1 : 1.75;
    ctx.beginPath();
    ctx.moveTo(plotLeft, datumY);
    for (let s = 1; s <= trajSteps; s++) {
      const t = (tEnd * s) / trajSteps;
      const d = vHoriz * t;
      const fx = clamp((d - 35) / 805, 0, 1);
      const px = plotLeft + fx * plotSpanW;
      const py = this.mapRadarElevToY(
        vy * t,
        datumY,
        topCeilY,
        floorBottomY,
        span,
        upCap,
        maxRel,
        reliefSpan,
        proximityWeight
      );
      ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 4s Trajectory Endpoint Pip (or X impact marker)
    if (pathConflict) {
      const impDist = clamp((vHoriz * Math.max(0.4, impactT) - 35) / 805, 0.05, 1);
      const ix = plotLeft + impDist * plotSpanW;
      const iy = this.mapRadarElevToY(
        vy * Math.max(0.4, impactT),
        datumY,
        topCeilY,
        floorBottomY,
        span,
        upCap,
        maxRel,
        reliefSpan,
        proximityWeight
      );
      ctx.strokeStyle = '#ff3ea5';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(ix - 3.5, iy - 3.5);
      ctx.lineTo(ix + 3.5, iy + 3.5);
      ctx.moveTo(ix + 3.5, iy - 3.5);
      ctx.lineTo(ix - 3.5, iy + 3.5);
      ctx.stroke();
    } else {
      ctx.fillStyle = trajColor;
      ctx.beginPath();
      ctx.arc(endX, endY, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = 'bold 7px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('4s', Math.min(plotLeft + plotSpanW - 12, endX + 3), Math.max(topCeilY + 7, endY - 2));
    }
    ctx.restore();

    // Header micro-labels inside radar strip
    ctx.font = 'bold 8.3px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#7ef9ff';
    ctx.fillText('FWD TERRAIN • 4s PATH', stripX + 6, stripY + 9);

    ctx.textAlign = 'right';
    if (terrainWarnFlag || pathConflict) {
      ctx.fillStyle = beatPhase < 0.5 ? '#ff3ea5' : '#ffd166';
      ctx.fillText(pathConflict ? '4s PULL UP!' : 'TERRAIN PULL UP', stripX + stripW - 6, stripY + 9);
    } else {
      const domName = craft.aero.dominantBodyName;
      if (domName && (craft.aero.gravityWellPull ?? 0) > 0.12) {
        ctx.fillStyle = '#ffd166';
        ctx.fillText(`WELL:${domName.toUpperCase().slice(0, 9)}`, stripX + stripW - 6, stripY + 9);
      } else {
        const minClr = Math.round(minPathClearance);
        ctx.fillStyle = pathTight ? '#ffd166' : '#42ffd2';
        ctx.fillText(`4s CLR ${minClr >= 0 ? '+' : ''}${minClr}M`, stripX + stripW - 6, stripY + 9);
      }
    }
    ctx.textAlign = 'left';
  }

  /**
   * MODE 2 (NAV RADAR): 360° Heading-Up Rotating Phosphor Doppler Lift, Landmark & Rival Scope
   * (800M / 1600M rings) + Nearest Lift / Landmark Digital Vector Readout.
   */
  private drawDopplerNavRadar(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    tactical: CrtTacticalContext | null,
    beatPhase: number
  ): void {
    const axes = bodyAxes(craft.quat);
    const fLen = Math.hypot(axes.forward.x, axes.forward.z);
    const hx = fLen > 1e-4 ? axes.forward.x / fLen : 0;
    const hz = fLen > 1e-4 ? axes.forward.z / fLen : -1;
    // Starboard right unit vector in XZ plane (clockwise 90° from forward looking down +Y)
    const rxAxis = -hz;
    const rzAxis = hx;
    const hdgRad = Math.atan2(hx, -hz); // 0 = North (-Z), +PI/2 = East (+X)
    const hdgDeg = ((hdgRad * 180) / Math.PI + 360) % 360;

    // At 720p, one projected pixel spans about three texture pixels.
    // Put the range key and current heading alongside the plot, keeping
    // bearing readouts off the blips and clear of the emergency strip.
    ctx.font = 'bold 27px monospace';
    ctx.fillStyle = '#42ffd2';
    ctx.fillText('1.6k', SCOPE_X + 3, SCOPE_Y + 25);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#e2ffff';
    ctx.fillText(formatBearing3(hdgDeg) + '°', SCOPE_X + SCOPE_W - 3, SCOPE_Y + 25);
    ctx.textAlign = 'left';

    const cx = SCOPE_X + SCOPE_W * 0.5;
    const cy = SCOPE_Y + 83;
    const radarR = 70;
    const maxRangeM = 1600;

    // Deep radar dish fill
    ctx.fillStyle = 'rgba(2, 12, 22, 0.9)';
    ctx.beginPath();
    ctx.arc(cx, cy, radarR, 0, Math.PI * 2);
    ctx.fill();

    // Rotating phosphor Doppler sweep wedge
    const sweepAng = (this.simTimeClock * 1.65) % (Math.PI * 2);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radarR, 0, Math.PI * 2);
    ctx.clip();

    for (let s = 0; s < 5; s++) {
      const a0 = sweepAng - s * 0.085;
      const a1 = a0 - 0.085;
      ctx.fillStyle = `rgba(66, 255, 210, ${(0.085 - s * 0.015).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radarR, a1, a0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(66, 255, 210, 0.58)';
    ctx.lineWidth = 2.25;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweepAng) * radarR, cy + Math.sin(sweepAng) * radarR);
    ctx.stroke();

    // Crosshairs & 800M / 1600M range rings
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - radarR, cy);
    ctx.lineTo(cx + radarR, cy);
    ctx.moveTo(cx, cy - radarR);
    ctx.lineTo(cx, cy + radarR);
    ctx.stroke();

    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(66, 255, 210, 0.34)';
    ctx.beginPath();
    ctx.arc(cx, cy, radarR * 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Track nearest lift & landmark & active target for bottom digital vector readout
    let bestLiftUpdraft = 0;
    let bestLiftDist = Infinity;
    let bestLiftBrg = 0;

    let bestPoiDist = Infinity;
    let bestPoiBrg = 0;
    let bestPoiTag = 'POI';

    // 1. Plot Thermal & Volcano Updraft Plumes (pulsing emerald-green lift circles +m/s)
    const thermals = tactical?.thermals;
    const pulseWave = 0.5 + 0.5 * Math.sin(beatPhase * Math.PI * 2);
    if (thermals) {
      for (let i = 0; i < thermals.length; i++) {
        const th = thermals[i];
        const dx = th.x - craft.pos.x;
        const dz = th.z - craft.pos.z;
        const dist = Math.hypot(dx, dz);
        const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;

        if (
          dist < 1900 &&
          (bestLiftDist === Infinity ||
            th.peakUpdraft / Math.max(120, dist) > bestLiftUpdraft / Math.max(120, bestLiftDist))
        ) {
          bestLiftUpdraft = th.peakUpdraft;
          bestLiftDist = dist;
          bestLiftBrg = brg;
        }

        if (dist > maxRangeM + th.radius) continue;
        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        const px = cx + (rightD / maxRangeM) * radarR;
        const py = cy - (fwdD / maxRangeM) * radarR;
        const radPx = clamp((th.radius / maxRangeM) * radarR, 5.5, 16);

        ctx.fillStyle = `rgba(66, 255, 210, ${(0.16 + pulseWave * 0.14).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px, py, radPx * (0.92 + pulseWave * 0.18), 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#42ffd2';
        ctx.lineWidth = 2.25;
        ctx.beginPath();
        ctx.arc(px, py, radPx, 0, Math.PI * 2);
        ctx.stroke();

        // A filled center separates lift from a solid airframe diamond.
        ctx.fillStyle = '#9dffea';
        ctx.fillRect(px - 2, py - 2, 4, 4);
      }
    }

    // 2. Plot Inner & Outer Long-Flight Landmarks/POIs + Waterfalls (distinct crisp vector icons)
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? tactical?.landmarks : tactical?.outerLandmarks;
      if (!list || (pass === 1 && list === tactical?.landmarks)) continue;
      for (let i = 0; i < list.length; i++) {
        const lm = list[i];
        const dx = lm.pos.x - craft.pos.x;
        const dz = lm.pos.z - craft.pos.z;
        const dist = Math.hypot(dx, dz);
        const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        const tag = landmarkShortTag(lm.kind);

        if (dist < bestPoiDist) {
          bestPoiDist = dist;
          bestPoiBrg = brg;
          bestPoiTag = tag;
        }

        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        const isOuter = dist > maxRangeM;
        if (dist > 6400) continue;

        let px = cx + (rightD / maxRangeM) * radarR;
        let py = cy - (fwdD / maxRangeM) * radarR;
        if (isOuter) {
          const ox = rightD;
          const oy = -fwdD;
          const oLen = Math.hypot(ox, oy);
          if (oLen < 1e-4) continue;
          const rimR = radarR - 7.5;
          px = cx + (ox / oLen) * rimR;
          py = cy + (oy / oLen) * rimR;
        }

        drawPoiVectorSymbol(ctx, tag, px, py, isOuter);
        if (!isOuter) {
          ctx.font = 'bold 7.2px ui-monospace, SFMono-Regular, monospace';
          ctx.fillStyle = '#ffe599';
          ctx.fillText(tag, px + 5.8, py + 2.5);
        }
      }
    }

    // Optional waterfalls plotted as crisp aqua cascade vector symbols
    const waterfalls = tactical?.waterfalls;
    if (waterfalls) {
      for (let i = 0; i < waterfalls.length; i++) {
        const wf = waterfalls[i];
        const dx = wf.topPos.x - craft.pos.x;
        const dz = wf.topPos.z - craft.pos.z;
        const dist = Math.hypot(dx, dz);
        const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        if (dist < bestPoiDist) {
          bestPoiDist = dist;
          bestPoiBrg = brg;
          bestPoiTag = 'FALL';
        }
        if (dist > 6400) continue;

        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        const isOuter = dist > maxRangeM;
        let px = cx + (rightD / maxRangeM) * radarR;
        let py = cy - (fwdD / maxRangeM) * radarR;
        if (isOuter) {
          const ox = rightD;
          const oy = -fwdD;
          const oLen = Math.hypot(ox, oy);
          if (oLen < 1e-4) continue;
          const rimR = radarR - 7.5;
          px = cx + (ox / oLen) * rimR;
          py = cy + (oy / oLen) * rimR;
        }
        drawPoiVectorSymbol(ctx, 'FALL', px, py, isOuter);
        if (!isOuter) {
          ctx.font = 'bold 7.0px ui-monospace, SFMono-Regular, monospace';
          ctx.fillStyle = '#8ef6ff';
          ctx.fillText('FALL', px + 5.8, py + 2.5);
        }
      }
    }

    // 3. Plot Active Calibration Gate / Waypoint (cyan chevron + dotted course-steering line)
    let activeGateDist = Infinity;
    let activeGateBrg = 0;
    const rings = tactical?.rings;
    if (rings) {
      let activeRing: CalibrationRing | null = null;
      for (let i = 0; i < rings.length; i++) {
        if (!rings[i].passed) {
          activeRing = rings[i];
          break;
        }
      }
      if (activeRing) {
        const dx = activeRing.pos.x - craft.pos.x;
        const dz = activeRing.pos.z - craft.pos.z;
        const dist = Math.hypot(dx, dz);
        activeGateDist = dist;
        activeGateBrg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;

        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        let gx = (rightD / maxRangeM) * radarR;
        let gy = -(fwdD / maxRangeM) * radarR;
        const gRad = Math.hypot(gx, gy);
        const clampedEdge = gRad > radarR - 7;
        if (clampedEdge && gRad > 1e-4) {
          const s = (radarR - 7) / gRad;
          gx *= s;
          gy *= s;
        }
        const px = cx + gx;
        const py = cy + gy;

        // Dotted course-steering line from center aircraft icon
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(0, 245, 255, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.restore();

        // Cyan waypoint chevron
        const ang = Math.atan2(gy, gx);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang + Math.PI * 0.5);
        ctx.strokeStyle = '#00f5ff';
        ctx.fillStyle = clampedEdge ? '#00f5ff' : 'rgba(0, 245, 255, 0.35)';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(0, -5.5);
        ctx.lineTo(4.8, 4.2);
        ctx.lineTo(0, 1.8);
        ctx.lineTo(-4.8, 4.2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // 4. Plot Rival Craft (magenta diamond targets with velocity leader lines)
    let nearestRivalDist = Infinity;
    let nearestRivalBrg = 0;
    const rivals = tactical?.rivals;
    if (rivals) {
      for (let i = 0; i < rivals.length; i++) {
        const rv = rivals[i];
        if (rv.decohered) continue;
        const dx = rv.pos.x - craft.pos.x;
        const dz = rv.pos.z - craft.pos.z;
        const dist = Math.hypot(dx, dz);
        const brg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        if (rv.id !== CHORUS && dist < nearestRivalDist) {
          nearestRivalDist = dist;
          nearestRivalBrg = brg;
        }

        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        let gx = (rightD / maxRangeM) * radarR;
        let gy = -(fwdD / maxRangeM) * radarR;
        const gRad = Math.hypot(gx, gy);
        if (gRad > radarR - 7 && gRad > 1e-4) {
          const s = (radarR - 7) / gRad;
          gx *= s;
          gy *= s;
        }
        const px = cx + gx;
        const py = cy + gy;

        // Rival velocity leader line projected into heading-up scope
        const vFwd = rv.vel.x * hx + rv.vel.z * hz;
        const vRight = rv.vel.x * rxAxis + rv.vel.z * rzAxis;
        const vMag = Math.hypot(vFwd, vRight);
        if (vMag > 5) {
          const leadLen = clamp(vMag / 8, 5, 16);
          ctx.strokeStyle = 'rgba(255, 62, 165, 0.85)';
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + (vRight / vMag) * leadLen, py - (vFwd / vMag) * leadLen);
          ctx.stroke();
        }

        // Friendly navigation tracks use the same cyan as the formation scale.
        ctx.fillStyle = rv.id === CHORUS ? '#54ffeb' : '#ff3ea5';
        ctx.strokeStyle = rv.id === CHORUS ? '#f1ffff' : '#ffd1ea';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(px, py - 4.6);
        ctx.lineTo(px + 4.6, py);
        ctx.lineTo(px, py + 4.6);
        ctx.lineTo(px - 4.6, py);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore(); // End radar circle clip

    // Crisp Outer Scope Ring + Rotating N / E / S / W Compass Rim Letters
    ctx.strokeStyle = 'rgba(66, 255, 210, 0.64)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radarR, 0, Math.PI * 2);
    ctx.stroke();

    // Lubber triangle at 12 o'clock (craft nose heading)
    ctx.fillStyle = '#00f5ff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - radarR - 1);
    ctx.lineTo(cx - 4, cy - radarR - 7);
    ctx.lineTo(cx + 4, cy - radarR - 7);
    ctx.closePath();
    ctx.fill();

    // Rotating cardinal letters around the outer rim (heading-up!)
    ctx.font = 'bold 22px monospace';
    ctx.textAlign = 'center';
    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const cardDeg = cIdx * 90;
      const relRad = ((cardDeg - hdgDeg) * Math.PI) / 180;
      const lx = cx + Math.sin(relRad) * (radarR + 11);
      const ly = cy - Math.cos(relRad) * (radarR + 11) + 7;
      const ch = cIdx === 0 ? 'N' : cIdx === 1 ? 'E' : cIdx === 2 ? 'S' : 'W';
      ctx.fillStyle = cIdx === 0 ? '#ffd166' : '#9eefff';
      ctx.fillText(ch, lx, ly);
    }
    ctx.textAlign = 'left';

    // Center Aircraft Vector Silhouette (heading up)
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6.5);
    ctx.lineTo(cx, cy + 5.5);
    ctx.moveTo(cx - 6.5, cy + 0.5);
    ctx.lineTo(cx + 6.5, cy + 0.5);
    ctx.moveTo(cx - 3, cy + 4.8);
    ctx.lineTo(cx + 3, cy + 4.8);
    ctx.stroke();

    // One line per vector. Keep all three above y=269, including on
    // approach and during overload. Lift speed is the column peak.
    const x = SCOPE_X + 4;
    const w = SCOPE_W - 8;
    const vector = (bearing: number, distance: number) =>
      formatBearing3(bearing) + '° ' + Math.round(distance) + 'm';
    ctx.font = 'bold 27px monospace';
    ctx.fillStyle = '#42ffd2';
    if (bestLiftDist < Infinity) {
      ctx.fillText('+' + Math.round(bestLiftUpdraft) + 'm/s ' + vector(bestLiftBrg, bestLiftDist), x, 212, w);
    } else {
      const ridge = craft.aero.ridgeLift ?? 0;
      if (ridge <= 0.8) ctx.fillStyle = '#9eefff';
      ctx.fillText(ridge > 0.8 ? 'RIDGE +' + ridge.toFixed(1) + 'm/s' : 'SCAN FOR LIFT', x, 212, w);
    }

    ctx.fillStyle = bestPoiTag === 'FALL' ? '#48cae4' : '#ffd166';
    ctx.fillText(
      bestPoiDist < Infinity ? bestPoiTag + ' ' + vector(bestPoiBrg, bestPoiDist) : 'OPEN SKY',
      x,
      238,
      w
    );

    if (nearestRivalDist < Infinity) {
      ctx.fillStyle = '#ff78ba';
      ctx.fillText('RVL ' + vector(nearestRivalBrg, nearestRivalDist), x, 264, w);
    } else if (activeGateDist < Infinity) {
      ctx.fillStyle = '#00f5ff';
      ctx.fillText('WPT ' + vector(activeGateBrg, activeGateDist), x, 264, w);
    } else {
      ctx.fillStyle = '#9eefff';
      ctx.fillText('RINGS 800/1600m', x, 264, w);
    }
  }

  /**
   * MODE 3 (ORBIT): Live Gravitational Potential & Oberth Periapsis Slingshot Planner
   * - Dominant planetary gravity vector (g m/s²)
   * - Orbiting moons/planetoids + dotted Oberth Periapsis Slingshot Corridor Ring
   * - Optimal behind-velocity tangent heading + live Slingshot Alignment & Predicted ΔV Gain Meter
   */
  private drawOrbitGravPlanner(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    tactical: CrtTacticalContext | null,
    beatPhase: number
  ): void {
    const axes = bodyAxes(craft.quat);
    const fLen = Math.hypot(axes.forward.x, axes.forward.z);
    const hx = fLen > 1e-4 ? axes.forward.x / fLen : 0;
    const hz = fLen > 1e-4 ? axes.forward.z / fLen : -1;
    const rxAxis = -hz;
    const rzAxis = hx;

    const hdgRad = Math.atan2(hx, -hz);
    const localG = craft.aero.localG ?? 1.0;
    const localGMs2 = localG * 9.80665;
    const planetLabel = (tactical?.planetName ?? 'PLANET').toUpperCase().slice(0, 12);

    const crew = craft.flight?.chorus;
    if (!crew) {
      ctx.font = 'bold 9.2px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#ffd166';
      ctx.fillText('8-WORLD ASTRO & OBERTH', SCOPE_X + 8, SCOPE_Y + 13);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#ffe599';
      ctx.fillText(`${planetLabel} ${localGMs2.toFixed(1)}m/s²`, SCOPE_X + SCOPE_W - 8, SCOPE_Y + 13);
      ctx.textAlign = 'left';
    }

    const cx = SCOPE_X + SCOPE_W * 0.5;
    const cy = crew ? 122 : SCOPE_Y + 104;
    const scopeR = crew ? 65 : 50;
    const compassR = crew ? scopeR : 67;

    // Deep orbital scope well
    ctx.fillStyle = 'rgba(8, 6, 18, 0.94)';
    ctx.beginPath();
    ctx.arc(cx, cy, compassR + 5, 0, Math.PI * 2);
    ctx.fill();

    // Find nearest / dominant orbiting planetoid
    const bodies = tactical?.orbitingBodies;
    let domBody: OrbitingBodyRuntime | null = null;
    let domDist = Infinity;
    if (bodies && bodies.length > 0) {
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        const d = Math.hypot(b.pos.x - craft.pos.x, b.pos.y - craft.pos.y, b.pos.z - craft.pos.z);
        if (d < domDist) {
          domDist = d;
          domBody = b;
        }
      }
    }

    const scopeRangeM = domBody
      ? clamp(Math.max(1200, (domDist + domBody.periapsisShellRadius) * 1.18), 1200, 3200)
      : 1600;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
    ctx.clip();

    // Concentric gravitational potential grid rings
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.14)';
    ctx.lineWidth = 1;
    for (let ri = 0; ri < ORBIT_RING_FRACS.length; ri++) {
      ctx.beginPath();
      ctx.arc(cx, cy, scopeR * ORBIT_RING_FRACS[ri], 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - scopeR, cy);
    ctx.lineTo(cx + scopeR, cy);
    ctx.moveTo(cx, cy - scopeR);
    ctx.lineTo(cx, cy + scopeR);
    ctx.stroke();

    // Range scale label
    ctx.font = 'bold 6.8px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = 'rgba(255, 224, 148, 0.62)';
    if (!crew) ctx.fillText(`${Math.round(scopeRangeM)}M`, cx + 3, cy - scopeR + 10);

    let predDeltaV = 0;
    let optTangentHdg = 0;
    let hasTangentSolution = false;
    let inCorridor = false;
    let alignScore = 0;

    if (bodies && bodies.length > 0) {
      const craftSpeed = Math.max(25, Math.hypot(craft.vel.x, craft.vel.y, craft.vel.z));
      const pulse = 0.5 + 0.5 * Math.sin(beatPhase * Math.PI * 2);

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        const dx = b.pos.x - craft.pos.x;
        const dy = b.pos.y - craft.pos.y;
        const dz = b.pos.z - craft.pos.z;
        const dist3D = Math.hypot(dx, dy, dz);
        const fwdD = dx * hx + dz * hz;
        const rightD = dx * rxAxis + dz * rzAxis;
        const bx = cx + (rightD / scopeRangeM) * scopeR;
        const by = cy - (fwdD / scopeRangeM) * scopeR;

        const bodyPx = clamp((b.radius / scopeRangeM) * scopeR, 5, 18);
        const shellPx = clamp((b.periapsisShellRadius / scopeRangeM) * scopeR, bodyPx + 6, 40);

        // Soft gravitational potential well glow
        const wellGrad = ctx.createRadialGradient(bx, by, bodyPx * 0.5, bx, by, shellPx * 1.35);
        wellGrad.addColorStop(0, 'rgba(255, 209, 102, 0.32)');
        wellGrad.addColorStop(0.6, 'rgba(255, 209, 102, 0.12)');
        wellGrad.addColorStop(1, 'rgba(255, 209, 102, 0)');
        ctx.fillStyle = wellGrad;
        ctx.beginPath();
        ctx.arc(bx, by, shellPx * 1.35, 0, Math.PI * 2);
        ctx.fill();

        // Dotted Oberth Periapsis Slingshot Corridor Ring!
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle =
          b === domBody
            ? `rgba(255, 209, 102, ${(0.72 + pulse * 0.25).toFixed(2)})`
            : 'rgba(255, 209, 102, 0.48)';
        ctx.lineWidth = b === domBody ? 1.6 : 1.1;
        ctx.beginPath();
        ctx.arc(bx, by, shellPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Solid moon/planetoid sphere
        ctx.fillStyle = b === domBody ? '#ffd166' : '#c8a85e';
        ctx.beginPath();
        ctx.arc(bx, by, bodyPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff3c4';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Orbital velocity vector arrow on moon
        const bVelMag = Math.hypot(b.vel.x, b.vel.z);
        if (bVelMag > 1) {
          const vFwd = b.vel.x * hx + b.vel.z * hz;
          const vRight = b.vel.x * rxAxis + b.vel.z * rzAxis;
          const vLen2 = Math.max(1e-4, Math.hypot(vFwd, vRight));
          const vx = (vRight / vLen2) * (shellPx + 9);
          const vy = -(vFwd / vLen2) * (shellPx + 9);
          ctx.strokeStyle = 'rgba(0, 245, 255, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + vx, by + vy);
          ctx.stroke();
        }

        // Body name tag
        ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = '#ffe599';
        ctx.textAlign = 'center';
        if (!crew) ctx.fillText(b.name.toUpperCase().slice(0, 10), bx, by - shellPx - 3);
        ctx.textAlign = 'left';

        // Compute optimal Oberth periapsis tangent aiming point for dominant body:
        // Optimal gravity assist passes BEHIND the body's orbital velocity vector at r_target ≈ 0.5*(R + shellR)!
        if (b === domBody) {
          const targetR = b.radius + (b.periapsisShellRadius - b.radius) * 0.45;
          inCorridor = dist3D > b.radius * 0.92 && dist3D <= b.periapsisShellRadius;

          // Tangent offset vector in XZ pointing behind body orbital motion (or perpendicular if body slow)
          let offX = 0;
          let offZ = 0;
          const xzDist = Math.max(1, Math.hypot(dx, dz));
          if (bVelMag > 2) {
            offX = (-b.vel.x / bVelMag) * targetR;
            offZ = (-b.vel.z / bVelMag) * targetR;
          } else {
            offX = (-dz / xzDist) * targetR;
            offZ = (dx / xzDist) * targetR;
          }
          const aimX = dx + offX;
          const aimZ = dz + offZ;
          optTangentHdg = ((Math.atan2(aimX, -aimZ) * 180) / Math.PI + 360) % 360;
          hasTangentSolution = true;

          // Draw optimal slingshot entry tangent line on scope
          const aimFwd = aimX * hx + aimZ * hz;
          const aimRight = aimX * rxAxis + aimZ * rzAxis;
          const tx = cx + (aimRight / scopeRangeM) * scopeR;
          const ty = cy - (aimFwd / scopeRangeM) * scopeR;

          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = '#42ffd2';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.restore();

          ctx.fillStyle = '#42ffd2';
          ctx.beginPath();
          ctx.arc(tx, ty, 3, 0, Math.PI * 2);
          ctx.fill();

          // Heading alignment to optimal tangent (0..1)
          const aimLen = Math.max(1, Math.hypot(aimX, aimZ));
          const cosAlign = (hx * aimX + hz * aimZ) / aimLen;
          alignScore = clamp((cosAlign - 0.3) / 0.7, 0, 1);

          // Real Oberth potential + gravity-assist ΔV estimate (m/s)
          const eps = Math.max(1, b.softeningRadius, b.radius * 1.15);
          const rEval = Math.min(dist3D, targetR);
          const gWell = Math.min(
            18,
            (rEval * b.mu) / Math.pow(rEval * rEval + eps * eps, 1.5)
          );
          const deltaPhi = gWell * Math.max(b.radius, rEval);
          const oberthDv = Math.sqrt(craftSpeed * craftSpeed + 2 * deltaPhi) - craftSpeed;
          const assistBonus = bVelMag * 0.28;
          predDeltaV = clamp(oberthDv + assistBonus, 4, 65);
        }
      }
    } else if (!crew) {
      // No orbiting moons in this encounter: show planetary gravitational field lines & horizon vector
      ctx.font = 'bold 8.4px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = 'rgba(255, 224, 148, 0.84)';
      ctx.textAlign = 'center';
      ctx.fillText('UNIFORM PLANETARY WELL', cx, cy - 34);
      ctx.fillStyle = 'rgba(158, 239, 255, 0.78)';
      ctx.fillText(`g(h) = ${localGMs2.toFixed(2)} m/s²`, cx, cy + 44);
      ctx.textAlign = 'left';
    }

    // Dominant Gravity Vector arrow from craft center (projected in body/heading frame)
    const domDir = craft.aero.dominantBodyDir;
    const gravPull = clamp(craft.aero.gravityWellPull ?? 0, 0, 1);
    if (domDir && gravPull > 0.03) {
      const gFwd = domDir.x * hx + domDir.z * hz;
      const gRight = domDir.x * rxAxis + domDir.z * rzAxis;
      const gLen = Math.hypot(gFwd, gRight);
      if (gLen > 0.05) {
        const lenPx = 14 + gravPull * 28;
        const gx = cx + (gRight / gLen) * lenPx;
        const gy = cy - (gFwd / gLen) * lenPx;
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(gx, gy);
        ctx.stroke();
      }
    }

    ctx.restore(); // End orbital scope clip

    // Outer Gold Inner-Well Ring
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.45)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
    ctx.stroke();

    // --- 360° 8-World Astrogation Compass Ring (exact getOrbitalDestinations(world) bearings!) ---
    const currentWorld: FlightWorld =
      craft.flight?.world ?? inferWorldFromPlanetName(tactical?.planetName);
    if (this.cachedAstroWorld !== currentWorld) {
      this.cachedAstroWorld = currentWorld;
      const dests = getOrbitalDestinations(currentWorld);
      this.cachedAstroDests = dests;
      for (let i = 0; i < dests.length && i < 7; i++) {
        this.cachedAstroColors[i] = hexNumToCss(dests[i].colorHex);
        this.cachedAstroShort[i] = worldShortLabel(dests[i].world);
      }
    }

    // Outer compass track & heading-up 15° tick marks
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.34)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(cx, cy, compassR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(158, 239, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = 0; t < 24; t++) {
      const tickWorldRad = (t * Math.PI) / 12;
      const rel = tickWorldRad - hdgRad;
      const isMajor = t % 3 === 0;
      const rIn = isMajor ? compassR - 4.5 : compassR - 2.4;
      const sA = Math.sin(rel);
      const cA = Math.cos(rel);
      ctx.moveTo(cx + sA * rIn, cy - cA * rIn);
      ctx.lineTo(cx + sA * compassR, cy - cA * compassR);
    }
    ctx.stroke();

    // Lubber chevron at 12 o'clock (craft nose)
    ctx.fillStyle = '#00f5ff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - compassR + 1.5);
    ctx.lineTo(cx - 3.6, cy - compassR - 4.5);
    ctx.lineTo(cx + 3.6, cy - compassR - 4.5);
    ctx.closePath();
    ctx.fill();

    if (crew) {
      // Reserve the last 47 pixels for the live escape or rendezvous.
      // At cockpit distance the old fine print fell under that strip.
      // Show actual attraction from the named moon, including Hill taper,
      // and keep its geometric tangent distinct from our own heading.
      ctx.save();
      ctx.textAlign = 'left';
      ctx.font = 'bold 28px monospace';
      const pair = (left: string, right: string, y: number) => {
        ctx.fillStyle = '#ffdb83';
        ctx.fillText(left, 18, y, 131);
        ctx.fillStyle = '#86fff2';
        ctx.fillText(right, 161, y, 130);
      };
      pair(domBody ? domBody.name.toUpperCase() : planetLabel, (scopeRangeM / 1000).toFixed(1) + 'km', 51);
      if (domBody) {
        const gap = Math.max(0, Math.round(domDist - domBody.radius));
        const pull = bodyPullAtDistance(domBody, domDist) / STANDARD_GRAVITY;
        pair('CLR ' + gap + 'm', 'PULL ' + pull.toFixed(2) + 'g', 212);
        pair('TAN ' + formatBearing3(optTangentHdg) + '°', 'ALN ' + Math.round(alignScore * 100) + '%', 238);
      } else {
        pair('ALT ' + Math.round(craft.pos.y) + 'm', 'SINGLE', 212);
        pair('NO MOON', 'IN SCOPE', 238);
      }
      pair(fLen > 1e-4 ? 'HDG ' + formatBearing3(Math.atan2(hx, -hz) * 180 / Math.PI) + '°' : 'VERTICAL',
        'NET ' + localG.toFixed(2) + 'g', 264);
      ctx.restore();
      return;
    }

    // Plot all 7 orbital destination planets at exact bearings
    const lockedTarget = craft.flight?.targetWorld ?? craft.flight?.destination ?? null;
    const astroPulse = 0.5 + 0.5 * Math.sin(beatPhase * Math.PI * 2);
    let lockedColor = '#38f8b0';
    let lockedBearingDeg = -1;
    let lockedLabel = '';

    const dests = this.cachedAstroDests;
    for (let i = 0; i < dests.length; i++) {
      const d = dests[i];
      const relRad = d.bearingRad - hdgRad;
      const sA = Math.sin(relRad);
      const cA = Math.cos(relRad);
      const px = cx + sA * compassR;
      const py = cy - cA * compassR;
      const pCol = this.cachedAstroColors[i] || '#9eefff';
      const fullLabel = this.cachedAstroShort[i] || d.label.toUpperCase();
      const isLocked = d.world === lockedTarget;

      if (isLocked) {
        lockedColor = pCol;
        lockedBearingDeg = ((d.bearingRad * 180) / Math.PI + 360) % 360;
        lockedLabel = fullLabel;

        // Dotted steering vector from craft center to locked planet
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = pCol;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.restore();

        // Pulsing lock reticle around target planet
        const retR = 7.4 + astroPulse * 2.8;
        ctx.strokeStyle = astroPulse > 0.5 ? '#ffffff' : pCol;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(px, py, retR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px - retR - 2.5, py);
        ctx.lineTo(px - retR + 1.5, py);
        ctx.moveTo(px + retR - 1.5, py);
        ctx.lineTo(px + retR + 2.5, py);
        ctx.moveTo(px, py - retR - 2.5);
        ctx.lineTo(px, py - retR + 1.5);
        ctx.moveTo(px, py + retR - 1.5);
        ctx.lineTo(px, py + retR + 2.5);
        ctx.stroke();
      }

      // Planetary color disc (+ tilted ring ellipse if planet has rings!)
      const pR = isLocked ? 4.8 : d.isCircuitNorth || d.isCircuitSouth ? 3.8 : 3.2;
      if (d.hasRings) {
        ctx.strokeStyle = pCol;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.ellipse(px, py, pR * 1.65, pR * 0.55, -0.35, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = pCol;
      ctx.beginPath();
      ctx.arc(px, py, pR, 0, Math.PI * 2);
      ctx.fill();
      if (isLocked || d.isCircuitNorth || d.isCircuitSouth) {
        ctx.strokeStyle = isLocked ? '#ffffff' : '#ffe599';
        ctx.lineWidth = isLocked ? 1.1 : 0.7;
        ctx.stroke();
      }

      // Planet short tag cleanly spaced outside compass rim
      const tagR = compassR + (isLocked ? 14.5 : 13);
      const tx = clamp(cx + sA * tagR, SCOPE_X + 20, SCOPE_X + SCOPE_W - 20);
      const ty = clamp(cy - cA * tagR + 2.5, SCOPE_Y + 25, SCOPE_Y + 186);
      ctx.font = isLocked
        ? 'bold 7.6px ui-monospace, SFMono-Regular, monospace'
        : 'bold 6.5px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = isLocked ? '#ffffff' : pCol;
      const chipText = isLocked
        ? fullLabel
        : d.isCircuitNorth
          ? `${fullLabel.slice(0, 3)}·N`
          : d.isCircuitSouth
            ? `${fullLabel.slice(0, 3)}·S`
            : fullLabel.slice(0, 3);
      ctx.fillText(chipText, tx, ty);
      ctx.textAlign = 'left';
    }

    // Center craft icon
    ctx.fillStyle = '#00f5ff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5.2);
    ctx.lineTo(cx + 4.2, cy + 4.2);
    ctx.lineTo(cx, cy + 1.8);
    ctx.lineTo(cx - 4.2, cy + 4.2);
    ctx.closePath();
    ctx.fill();

    // --- Bottom 8-World Astrogation, Karman, Max-Q, Stratum, Corridor, ΔV & Re-Entry Panel ---
    const pX = SCOPE_X + 7;
    const pY = SCOPE_Y + 190;
    const pW = SCOPE_W - 14;
    const pH = 77;

    ctx.fillStyle = 'rgba(10, 8, 22, 0.94)';
    ctx.fillRect(pX, pY, pW, pH);
    ctx.strokeStyle = lockedTarget ? lockedColor : 'rgba(255, 209, 102, 0.42)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pX + 0.5, pY + 0.5, pW - 1, pH - 1);

    const slingPulse = craft.aero.slingshotPulse ?? 0;
    const tidalSaddle = craft.aero.tidalSaddleFactor ?? 0;
    const oberthMult = craft.aero.oberthMultiplier ?? 1;
    const slingChain = craft.aero.slingshotChain ?? 0;
    const binaryTidal = craft.aero.binaryTidalStrength ?? 0;
    const circSpeed = craft.aero.dominantBodyCircularSpeed ?? 0;
    const boostFull = (craft.aero.boostCharge ?? 0) >= 0.94;

    const karmanM = craft.flight?.karmanAltitudeM ?? 1200;
    const karmanFrac = clamp(
      craft.aero.karmanFraction ?? craft.pos.y / Math.max(200, karmanM),
      0,
      1.5
    );
    const karmanPct = Math.round(clamp(karmanFrac, 0, 1) * 100);
    const maxQ = clamp(craft.aero.maxQFactor ?? craft.flight?.maxQFactor ?? 0, 0, 1);
    const reentryHeat = clamp(craft.aero.reentryHeatFactor ?? craft.flight?.reentryHeat ?? 0, 0, 1);
    const speed = Math.hypot(craft.vel.x, craft.vel.y, craft.vel.z);
    const showCorridor =
      !(karmanFrac >= 1.02 && reentryHeat <= 0.05) &&
      (reentryHeat > 0.05 ||
        (craft.vel.y < -4 && karmanFrac >= 0.48 && karmanFrac < 1.02 && speed >= 80));
    const layerTag = atmosphereLayerLabel(craft, karmanM);
    const corridorTag = showCorridor ? entryCorridorLabel(craft) : '';
    const dvMs = Math.round(breakoutDeltaVMs(craft, karmanM));
    const targetName = lockedTarget ? lockedLabel || worldShortLabel(lockedTarget) : null;

    // Row 1: Locked planet color chip + bearing deg + breakout/Oberth status
    ctx.font = 'bold 8.3px ui-monospace, SFMono-Regular, monospace';
    if (targetName) {
      ctx.fillStyle = lockedColor;
      ctx.fillRect(pX + 6, pY + 5.5, 7, 7);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.7;
      ctx.strokeRect(pX + 6, pY + 5.5, 7, 7);
      const brkPct = Math.round(
        clamp(craft.flight?.breakoutProgress ?? craft.flight?.transit ?? 0, 0, 1) * 100
      );
      const brgStr = lockedBearingDeg >= 0 ? ` ${formatBearing3(lockedBearingDeg)}°` : '';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`TGT ${targetName}${brgStr} · BRK ${brkPct}%`, pX + 17, pY + 12.2, 168);
    } else {
      const statusLine =
        slingPulse > 0.2
          ? slingChain > 1
            ? boostFull
              ? `BINARY ×${slingChain}! (+100%)`
              : `BINARY SLING ×${slingChain}!`
            : `OBERTH ×${oberthMult.toFixed(1)} BURN!`
          : tidalSaddle > 0.25
            ? `TIDAL 0G (${Math.round(tidalSaddle * 100)}%)`
            : inCorridor
              ? `OBERTH ×${oberthMult.toFixed(1)} [BOOST]`
              : domBody && alignScore > 0.72
                ? 'OBERTH: TANGENT LOCK'
                : domBody
                  ? 'OBERTH: APPROACH WELL'
                  : 'ASTRO: FREE ORBIT';
      ctx.fillStyle =
        slingPulse > 0.2 || inCorridor
          ? '#ffd166'
          : tidalSaddle > 0.25
            ? '#c77dff'
            : alignScore > 0.72
              ? '#42ffd2'
              : '#9eefff';
      ctx.fillText(statusLine, pX + 6, pY + 12.2, 168);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = predDeltaV > 0 ? '#42ffd2' : '#ffd166';
    ctx.fillText(
      predDeltaV > 0 ? `SLING +${Math.round(predDeltaV)}` : `ΔV ${dvMs}m/s`,
      pX + pW - 6,
      pY + 12.2
    );
    ctx.textAlign = 'left';

    // Row 2: Karman %, Max-Q %, atmosphereLayer (TROPO/STRATO/MESO/EXOSPHERE), entryCorridor
    const corrColor =
      corridorTag === 'OPTIMAL' ? '#42ffd2' : corridorTag === 'STEEP' ? '#ff5890' : '#ffd166';
    ctx.font = 'bold 7.9px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = karmanPct >= 95 ? '#ffd166' : '#9eefff';
    ctx.fillText(`KARM ${karmanPct}%`, pX + 6, pY + 26.2, 50);
    ctx.fillStyle = maxQ > 0.78 ? '#ff5890' : maxQ > 0.5 ? '#ffd166' : '#9eefff';
    ctx.fillText(`MAX-Q ${Math.round(maxQ * 100)}%`, pX + 62, pY + 26.2, 58);
    ctx.fillStyle = layerTag === 'EXOSPHERE' ? '#ffd166' : '#d8ffff';
    ctx.fillText(layerTag, pX + 126, pY + 26.2, 68);
    if (corridorTag) {
      ctx.textAlign = 'right';
      ctx.fillStyle = corrColor;
      ctx.fillText(corridorTag, pX + pW - 6, pY + 26.2, 62);
      ctx.textAlign = 'left';
    }

    // Row 3: Re-Entry Thermal Bar + breakoutDeltaVMs readout
    const heatPct = Math.round(reentryHeat * 100);
    ctx.font = 'bold 7.9px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = reentryHeat > 0.65 ? '#ff5890' : reentryHeat > 0.25 ? '#ff9f1c' : '#9eefff';
    ctx.fillText(`HEAT ${heatPct}%`, pX + 6, pY + 40.5);

    const hBarX = pX + 58;
    const hBarY = pY + 34.2;
    const hBarW = pW - 126;
    const hBarH = 7;
    ctx.fillStyle = 'rgba(255, 110, 60, 0.14)';
    ctx.fillRect(hBarX, hBarY, hBarW, hBarH);
    const hFillW = hBarW * reentryHeat;
    if (hFillW > 0.5) {
      ctx.fillStyle =
        reentryHeat > 0.72 ? '#ff3b30' : reentryHeat > 0.42 ? '#ff9f1c' : '#ffd166';
      ctx.fillRect(hBarX, hBarY, hFillW, hBarH);
      // Hot leading edge glint
      ctx.fillStyle = '#fff0b8';
      ctx.fillRect(hBarX + Math.max(0, hFillW - 2), hBarY, 2, hBarH);
    }
    ctx.strokeStyle = 'rgba(255, 160, 80, 0.35)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(hBarX, hBarY, hBarW, hBarH);

    ctx.textAlign = 'right';
    ctx.fillStyle = dvMs <= 1 ? '#38f8b0' : '#ffe599';
    ctx.fillText(`ΔV ${dvMs}m/s`, pX + pW - 6, pY + 40.5);
    ctx.textAlign = 'left';

    // Row 4: Oberth Pull % bar & Alignment %
    const pullPct = Math.round(gravPull * 100);
    ctx.font = 'bold 7.9px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#ffd166';
    ctx.fillText(`PULL ${pullPct}%`, pX + 6, pY + 54.5);

    const barX = pX + 58;
    const barY = pY + 48.2;
    const barW = pW - 114;
    const barH = 7;
    ctx.fillStyle = 'rgba(255, 209, 102, 0.14)';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = inCorridor || slingPulse > 0.2 ? '#42ffd2' : '#ffd166';
    ctx.fillRect(barX, barY, barW * clamp(Math.max(gravPull, alignScore * 0.65), 0, 1), barH);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#9eefff';
    ctx.fillText(`ALN ${Math.round(alignScore * 100)}%`, pX + pW - 6, pY + 54.5);
    ctx.textAlign = 'left';

    // Row 5: Optimal Tangent HDG / Vc / Tidal OR Altitude & Gravity footer
    ctx.font = '7.8px ui-monospace, SFMono-Regular, monospace';
    if (domBody && hasTangentSolution) {
      const vcTag = circSpeed > 1 ? ` Vc${Math.round(circSpeed)}` : '';
      const tidalTag =
        binaryTidal > 0.25 ? ` TID ${Math.round(binaryTidal * 100)}%` : '';
      ctx.fillStyle = '#42ffd2';
      ctx.fillText(
        `OPT ${formatBearing3(optTangentHdg)}°${vcTag}${tidalTag}`,
        pX + 6,
        pY + 69.2,
        152
      );
      ctx.textAlign = 'right';
      ctx.fillStyle = '#ffe599';
      ctx.fillText(`${domBody.name.toUpperCase()} · g=${localG.toFixed(2)}`, pX + pW - 6, pY + 69.2, 108);
      ctx.textAlign = 'left';
    } else {
      ctx.fillStyle = 'rgba(158, 239, 255, 0.82)';
      ctx.fillText(`ALT ${Math.round(craft.pos.y)}M / ${Math.round(karmanM)}M`, pX + 6, pY + 69.2, 160);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255, 224, 148, 0.82)';
      ctx.fillText(`g=${localG.toFixed(2)} (${localGMs2.toFixed(1)}m/s²)`, pX + pW - 6, pY + 69.2, 108);
      ctx.textAlign = 'left';
    }
  }

  private mapRadarElevToY(
    relMeters: number,
    datumY: number,
    topCeilY: number,
    floorBottomY: number,
    span: number,
    upCap: number,
    maxRel: number,
    reliefSpan: number,
    proximityWeight: number
  ): number {
    if (relMeters >= 0) {
      const upFrac = clamp(relMeters / upCap, 0, 1);
      return datumY - upFrac * (datumY - topCeilY);
    }
    const globalFrac = clamp(-relMeters / span, 0, 1);
    const localNorm = clamp((maxRel - relMeters) / (reliefSpan * 1.25), 0, 1);
    const combinedDepth =
      0.14 + (globalFrac * proximityWeight + localNorm * (1 - proximityWeight)) * 0.76;
    return datumY + clamp(combinedDepth, 0.08, 0.94) * (floorBottomY - datumY);
  }

  private drawRightPanel(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    beatPhase: number,
    tactical: CrtTacticalContext | null,
    terrainWarn: boolean
  ): void {
    const x = RIGHT_X;
    const y = RIGHT_Y;
    const w = RIGHT_W;
    const thr = clamp(craft.controls.throttle, 0, 1);
    const isGliding = thr < 0.04;
    const cruiseLatch = Boolean(tactical?.cruiseThrottleActive);
    const flapLatch = Boolean(tactical?.flapLatchActive);

    ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';

    const machNum = craft.aero.machNumber ?? craft.aero.airspeed / 340.3;
    const iasKt = Math.round((craft.aero.indicatedAirspeedMs ?? craft.aero.airspeed) * 1.94384);
    const tasKt = Math.round((craft.aero.trueAirspeedMs ?? craft.aero.airspeed) * 1.94384);
    const pitotIce = clamp(craft.aero.pitotIcingFactor ?? 0, 0, 1);
    const antiIceOn = Boolean(craft.controls.antiIceEnabled);
    const lawMode = craft.controls.flightLaw ?? (craft.controls.governorActive ? 'SAS' : 'DIRECT');
    const lawShort = lawMode === 'TRIM_HOLD' ? 'HLD' : lawMode === 'SAS' ? 'SAS' : 'DIR';
    const lawColor =
      lawMode === 'TRIM_HOLD' ? '#ffd166' : lawMode === 'SAS' ? '#00f5ff' : '#ff3ea5';

    const timingGrade = craft.aero.timingGrade ?? '';
    const isPerfect = timingGrade === 'PERFECT';
    const isClean = timingGrade === 'CLEAN';
    const gradePulse = beatPhase < 0.5;
    const pumpOn = Boolean(craft.aero.suctionPumpActive ?? craft.upgrades.laminarBoundaryPump);
    const suction = clamp(
      craft.aero.boundaryLayerSuction ?? (craft.upgrades.laminarBoundaryPump ? 0.85 : 0),
      0,
      1
    );

    if (craft.tier === 'velvet_saucer') {
      ctx.fillStyle = '#ff3ea5';
      ctx.fillText('8-SECTOR COANDĂ EQ', x + 9, y + 13, 126);
      ctx.font = 'bold 8.5px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = isPerfect ? (gradePulse ? '#fff3b0' : '#ffd166') : '#9eefff';
      ctx.textAlign = 'right';
      ctx.fillText(isPerfect ? '★PERF' : `M${machNum.toFixed(2)}`, x + w - 9, y + 13);
      ctx.textAlign = 'left';
      ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';

      const barW = 15;
      const gap = 6;
      const baseBottom = y + 86;
      const maxBarH = 64;
      const sigBoost = (craft.controls.signature ?? 0) > 0.25;

      for (let i = 0; i < 8; i++) {
        const val = clamp(craft.aero.coandaSectors[i] ?? 1, 0, 1);
        const bx = x + 15 + i * (barW + gap);
        const segments = Math.round(val * 9);
        for (let s = 0; s < 9; s++) {
          const sy = baseBottom - (s + 1) * 7.0;
          if (s < segments) {
            ctx.fillStyle =
              val > 0.72
                ? sigBoost || s >= 7
                  ? '#ffd166'
                  : '#00f5ff'
                : '#ff3ea5';
          } else {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
          }
          ctx.fillRect(bx, sy, barW, 5.0);
        }
        const peakY = baseBottom - clamp(this.eqPeaks[i], 0.05, 1) * maxBarH;
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(bx, peakY - 2, barW, 2);
      }

      // Compact holonomic Q/E lateral drift bar + BLC status
      const drift = clamp(craft.controls.yaw ?? 0, -1, 1);
      const driftMid = x + w * 0.5;
      ctx.fillStyle = 'rgba(0, 245, 255, 0.14)';
      ctx.fillRect(x + 15, y + 90, w - 30, 3.5);
      ctx.fillStyle = Math.abs(drift) > 0.12 ? '#42ffd2' : '#00f5ff';
      const dSpan = drift * ((w - 30) * 0.5);
      if (dSpan >= 0) ctx.fillRect(driftMid, y + 90, dSpan, 3.5);
      else ctx.fillRect(driftMid + dSpan, y + 90, -dSpan, 3.5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(driftMid - 0.5, y + 89, 1, 5.5);

      ctx.font = 'bold 8.2px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = craft.upgrades.counterRotatingRotor ? '#00f5ff' : '#ffd166';
      ctx.fillText(
        craft.upgrades.counterRotatingRotor ? 'ROTOR:SYNC' : 'ROTOR:PREC',
        x + 9,
        y + 105
      );
      if (pumpOn || isClean) {
        ctx.fillStyle = isClean ? '#42ffd2' : '#38f8b0';
        ctx.textAlign = 'center';
        ctx.fillText(isClean ? 'CLEAN' : `BLC ${Math.round(suction * 100)}%`, x + w * 0.56, y + 105);
      }
      ctx.fillStyle = '#ffd166';
      ctx.textAlign = 'right';
      ctx.fillText(`G ${(craft.aero.gLoad ?? 1).toFixed(1)}`, x + w - 9, y + 105);
      ctx.textAlign = 'left';

      if (isGliding) {
        const glideTag =
          pitotIce > 0.25
            ? 'GLIDE • PITOT ICE!'
            : antiIceOn
              ? `GLIDE • DE-ICE · ${lawShort}`
              : `GLIDE • LAW:${lawShort}`;
        this.drawGlideBanner(
          ctx,
          x + 9,
          y + 109,
          w - 18,
          15,
          beatPhase,
          glideTag,
          pitotIce > 0.25 ? '#ff9f1c' : undefined
        );
      } else {
        ctx.font = 'bold 9px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = pitotIce > 0.25 ? '#ff9f1c' : antiIceOn ? '#42ffd2' : lawColor;
        const leftTag =
          pitotIce > 0.25
            ? 'PITOT ICE!'
            : antiIceOn
              ? `DE-ICE • ${lawShort}`
              : cruiseLatch
                ? `CRS • ${lawShort}`
                : `LAW:${lawShort} I${iasKt}`;
        ctx.fillText(leftTag, x + 9, y + 121);
        ctx.fillStyle = thr > 0.85 || cruiseLatch ? '#ffd166' : '#00f5ff';
        ctx.textAlign = 'right';
        ctx.fillText(`THR ${Math.round(thr * 100)}%`, x + w - 9, y + 121);
        ctx.textAlign = 'left';
      }
    } else if (craft.tier === 'stardust') {
      ctx.fillStyle = '#ffd166';
      ctx.fillText('MHD PLASMA SHEATH', x + 9, y + 13, 126);
      ctx.font = 'bold 8.5px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = isPerfect ? (gradePulse ? '#fff3b0' : '#ffd166') : '#9eefff';
      ctx.textAlign = 'right';
      ctx.fillText(isPerfect ? '★PERF' : `M${machNum.toFixed(2)}`, x + w - 9, y + 13);
      ctx.textAlign = 'left';
      ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';

      const rx = x + w * 0.5;
      const ry = y + 57;
      const pulse = 1 + (1 - beatPhase) * 0.06;

      ctx.strokeStyle = 'rgba(0, 245, 255, 0.14)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(rx, ry, 33, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 209, 102, 0.14)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 21, 0, Math.PI * 2);
      ctx.stroke();

      const sepX = clamp(craft.aero.separationX, 0, 1);
      const flowScore = clamp(craft.aero.laminarFlowScore, 0, 1);
      ctx.strokeStyle = sepX > 0.62 ? '#00f5ff' : '#ff3ea5';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(rx, ry, 33 * pulse, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * sepX);
      ctx.stroke();

      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 21, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * flowScore);
      ctx.stroke();

      const sig = clamp(craft.controls.signature ?? 0, 0, 1);
      ctx.strokeStyle = sig > 0.15 ? '#fff3b0' : 'rgba(0, 245, 255, 0.65)';
      ctx.lineWidth = sig > 0.15 ? 2.4 : 1.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 10 + sig * 6, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#c8f8ff';
      ctx.font = 'bold 9px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(sepX * 100)}%`, rx, ry + 3);
      ctx.textAlign = 'left';

      const dragCutPct = Math.round(clamp(0.45 * sepX + 0.3 * flowScore, 0, 0.75) * 100);
      ctx.fillStyle = '#ffd166';
      ctx.font = 'bold 8.4px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(`IND-DRAG -${dragCutPct}%`, x + 9, y + 104);
      if (pumpOn || isClean) {
        ctx.fillStyle = isClean ? '#42ffd2' : '#38f8b0';
        ctx.textAlign = 'center';
        ctx.fillText(isClean ? 'CLEAN' : 'BLC', x + w * 0.62, y + 104);
      }
      ctx.fillStyle = '#ffd166';
      ctx.textAlign = 'right';
      ctx.fillText(`G:${(craft.aero.gLoad ?? 1).toFixed(1)}`, x + w - 9, y + 104);
      ctx.textAlign = 'left';

      if (isGliding) {
        const glideTag =
          pitotIce > 0.25
            ? 'GLIDE • PITOT ICE!'
            : antiIceOn
              ? `GLIDE • DE-ICE · ${lawShort}`
              : `GLIDE • LAW:${lawShort}`;
        this.drawGlideBanner(
          ctx,
          x + 9,
          y + 109,
          w - 18,
          15,
          beatPhase,
          glideTag,
          pitotIce > 0.25 ? '#ff9f1c' : undefined
        );
      } else {
        ctx.font = 'bold 9px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = pitotIce > 0.25 ? '#ff9f1c' : antiIceOn ? '#42ffd2' : lawColor;
        const leftTag =
          pitotIce > 0.25
            ? 'PITOT ICE!'
            : antiIceOn
              ? `DE-ICE • ${lawShort}`
              : cruiseLatch
                ? `CRS • ${lawShort}`
                : `LAW:${lawShort} I${iasKt}`;
        ctx.fillText(leftTag, x + 9, y + 121);
        ctx.fillStyle = thr > 0.85 || cruiseLatch ? '#ffd166' : '#00f5ff';
        ctx.textAlign = 'right';
        ctx.fillText(`THR ${Math.round(thr * 100)}%`, x + w - 9, y + 121);
        ctx.textAlign = 'left';
      }
    } else if (craft.tier === 'chronos_dart') {
      ctx.fillStyle = '#38f8b0';
      ctx.fillText('CHRONOS-X WAVERIDER', x + 9, y + 13, 128);
      if (isPerfect) {
        // Gleaming gold PERFECT timing flash badge in upper-right header
        ctx.fillStyle = gradePulse ? 'rgba(255, 209, 102, 0.36)' : 'rgba(255, 190, 48, 0.22)';
        ctx.fillRect(x + w - 55, y + 2, 47, 13);
        ctx.strokeStyle = gradePulse ? '#fff5be' : '#ffd166';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x + w - 54.5, y + 2.5, 46, 12);
        ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = '#fff9d6';
        ctx.textAlign = 'center';
        ctx.fillText('PERFECT', x + w - 31.5, y + 11.4);
        ctx.textAlign = 'left';
      } else {
        ctx.font = 'bold 8.5px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = machNum >= 1.0 ? '#ffd166' : '#00f5ff';
        ctx.textAlign = 'right';
        ctx.fillText(`M${machNum.toFixed(2)}`, x + w - 9, y + 13);
        ctx.textAlign = 'left';
      }

      const cxW = x + 64;
      const cyW = y + 48;
      const shock = clamp(
        craft.aero.shockCompression ??
          (machNum > 0.58 ? (machNum - 0.52) * 1.35 : craft.controls.signature ?? 0),
        0,
        1
      );
      const foil = clamp(
        craft.aero.hydrofoilTrim ?? (craft.aero.overWater ? craft.controls.signature ?? 0 : 0),
        0,
        1
      );
      const aoaDeg = Math.round((craft.aero.alpha * 180) / Math.PI);

      // True oblique Mach shock-cone angle: narrows sharply as M rises (asin(1/M) past M1)
      const coneHalfRad =
        machNum > 1.01
          ? clamp(Math.asin(1 / machNum), 0.34, 1.18)
          : clamp(1.18 - (machNum / 1.01) * 0.24, 0.94, 1.18);
      const coneDeg = Math.round((coneHalfRad * 180) / Math.PI);

      // Bow shock-compression arc background + live glow arc
      ctx.strokeStyle = 'rgba(56, 248, 176, 0.16)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(cxW, cyW + 8, 34, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      ctx.strokeStyle = shock > 0.72 ? '#ffd166' : shock > 0.35 ? '#38f8b0' : '#00f5ff';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(cxW, cyW + 8, 34, Math.PI * 1.15, Math.PI * (1.15 + 0.7 * shock));
      ctx.stroke();

      // Dynamic sweeping oblique Mach shock-cone rays from dart nose (cyW - 22)
      const noseY = cyW - 22;
      const rayLen = 46;
      const sinC = Math.sin(coneHalfRad);
      const cosC = Math.cos(coneHalfRad);
      // Outer faint Mach cone halo
      ctx.strokeStyle =
        shock > 0.55 ? 'rgba(56, 248, 176, 0.32)' : 'rgba(0, 245, 255, 0.24)';
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      ctx.moveTo(cxW - sinC * rayLen, noseY + cosC * rayLen);
      ctx.lineTo(cxW, noseY);
      ctx.lineTo(cxW + sinC * rayLen, noseY + cosC * rayLen);
      ctx.stroke();

      // Crisp primary shock-cone edges
      ctx.strokeStyle = machNum >= 1.0 ? '#ffd166' : '#38f8b0';
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(cxW - sinC * rayLen, noseY + cosC * rayLen);
      ctx.lineTo(cxW, noseY);
      ctx.lineTo(cxW + sinC * rayLen, noseY + cosC * rayLen);
      ctx.stroke();

      // Traveling compression pulse tick sliding down the Mach cone edges
      const pulseFrac = ((this.simTimeClock * (1.1 + machNum * 0.9)) % 1) * 0.85 + 0.1;
      const tX = sinC * rayLen * pulseFrac;
      const tY = cosC * rayLen * pulseFrac;
      ctx.fillStyle = '#fff5c4';
      ctx.fillRect(cxW - tX - 1.5, noseY + tY - 1.5, 3, 3);
      ctx.fillRect(cxW + tX - 1.5, noseY + tY - 1.5, 3, 3);

      // Sleek forward-swept Waverider delta silhouette inside the cone
      ctx.fillStyle = '#183e36';
      ctx.strokeStyle = '#38f8b0';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(cxW, noseY + 2);
      ctx.lineTo(cxW + 13, noseY + 26);
      ctx.lineTo(cxW, noseY + 21);
      ctx.lineTo(cxW - 13, noseY + 26);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Right-side Mach angle, AoA, and G numeric stack
      const infoX = x + 122;
      ctx.font = 'bold 8.4px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = machNum >= 1.0 ? '#ffd166' : '#38f8b0';
      ctx.fillText(`μ ${coneDeg}°`, infoX, y + 32);
      ctx.fillStyle = '#9eefff';
      ctx.fillText(`M ${machNum.toFixed(2)}`, infoX, y + 44);
      ctx.fillStyle = '#d8fff2';
      ctx.fillText(`α ${aoaDeg >= 0 ? '+' : ''}${aoaDeg}°`, infoX, y + 56);
      ctx.fillStyle = '#ffd166';
      ctx.fillText(`G ${(craft.aero.gLoad ?? 1).toFixed(1)}`, infoX, y + 68);
      if (isClean) {
        ctx.fillStyle = '#42ffd2';
        ctx.fillText('CLEAN', infoX, y + 79);
      }

      // 1) Shock-Compression Cushion Bar
      ctx.font = 'bold 7.9px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = shock > 0.65 ? '#ffd166' : '#38f8b0';
      ctx.fillText(`SHK ${Math.round(shock * 100)}%`, x + 9, y + 83);
      ctx.fillStyle = 'rgba(56, 248, 176, 0.14)';
      ctx.fillRect(x + 62, y + 76.5, w - 71, 6);
      ctx.fillStyle = shock > 0.72 ? '#ffd166' : shock > 0.35 ? '#38f8b0' : '#00f5ff';
      ctx.fillRect(x + 62, y + 76.5, (w - 71) * shock, 6);

      // 2) Hydrofoil Trim Indicator (shifts emerald -> aqua over water!)
      const overWater = Boolean(craft.aero.overWater);
      const foilColor = overWater ? '#38f5ff' : '#38f8b0';
      ctx.fillStyle = foilColor;
      ctx.fillText(overWater ? `FOIL* ${Math.round(foil * 100)}%` : `FOIL ${Math.round(foil * 100)}%`, x + 9, y + 95);
      ctx.fillStyle = overWater ? 'rgba(56, 245, 255, 0.16)' : 'rgba(56, 248, 176, 0.14)';
      ctx.fillRect(x + 62, y + 88.5, w - 89, 6);
      ctx.fillStyle = foilColor;
      ctx.fillRect(x + 62, y + 88.5, (w - 89) * foil, 6);
      ctx.textAlign = 'right';
      ctx.fillStyle = overWater ? '#38f5ff' : 'rgba(158, 239, 255, 0.5)';
      ctx.fillText(overWater ? 'WTR' : 'AIR', x + w - 9, y + 95);
      ctx.textAlign = 'left';

      // 3) 4-LED Boundary-Layer Suction Manifold (suctionPumpActive + boundaryLayerSuction)
      ctx.fillStyle = pumpOn ? '#38f8b0' : 'rgba(158, 239, 255, 0.65)';
      ctx.fillText(pumpOn ? `BLC ON ${Math.round(suction * 100)}%` : 'BLC STBY', x + 9, y + 106.5);
      const ledStartX = x + 76;
      const litLeds = pumpOn ? Math.max(1, Math.round(suction * 4)) : 0;
      for (let li = 0; li < 4; li++) {
        ctx.fillStyle = li < litLeds ? (li === 3 ? '#ffd166' : '#38f8b0') : 'rgba(120, 175, 195, 0.25)';
        ctx.fillRect(ledStartX + li * 9, y + 100.5, 6.5, 5.5);
      }
      ctx.fillStyle = 'rgba(56, 248, 176, 0.15)';
      ctx.fillRect(x + 115, y + 100.5, w - 124, 5.5);
      ctx.fillStyle = pumpOn ? '#38f8b0' : 'rgba(120, 175, 195, 0.4)';
      ctx.fillRect(x + 115, y + 100.5, (w - 124) * suction, 5.5);

      if (isGliding) {
        const glideTag =
          pitotIce > 0.25
            ? 'GLIDE • PITOT ICE!'
            : antiIceOn
              ? `GLIDE • DE-ICE · ${lawShort}`
              : `GLIDE • LAW:${lawShort}`;
        this.drawGlideBanner(
          ctx,
          x + 9,
          y + 109.5,
          w - 18,
          14.5,
          beatPhase,
          glideTag,
          pitotIce > 0.25 ? '#ff9f1c' : '#38f8b0'
        );
      } else {
        ctx.font = 'bold 9px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = pitotIce > 0.25 ? '#ff9f1c' : antiIceOn ? '#42ffd2' : lawColor;
        const leftTag =
          pitotIce > 0.25
            ? 'PITOT ICE!'
            : antiIceOn
              ? `DE-ICE • ${lawShort}`
              : cruiseLatch
                ? `CRS • ${lawShort}`
                : `LAW:${lawShort} I${iasKt}`;
        ctx.fillText(leftTag, x + 9, y + 121.5);
        ctx.fillStyle = thr > 0.85 || cruiseLatch ? '#ffd166' : '#38f8b0';
        ctx.textAlign = 'right';
        ctx.fillText(`THR ${Math.round(thr * 100)}%`, x + w - 9, y + 121.5);
        ctx.textAlign = 'left';
      }
    } else {
      ctx.fillStyle = '#ffd166';
      ctx.fillText('MK-I SOL-DRIFTER', x + 9, y + 13);
      if (isPerfect) {
        ctx.font = 'bold 7.8px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = gradePulse ? '#fff5be' : '#ffd166';
        ctx.textAlign = 'right';
        ctx.fillText('★PERFECT', x + w - 8, y + 13);
        ctx.textAlign = 'left';
      } else if (flapLatch || (craft.controls.signature ?? 0) > 0.35) {
        ctx.font = 'bold 8px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = '#42ffd2';
        ctx.textAlign = 'right';
        ctx.fillText('FLAP ON', x + w - 8, y + 13);
        ctx.textAlign = 'left';
      }

      const peakTag =
        this.peakG > 1.8
          ? `${(craft.aero.gLoad ?? 1).toFixed(1)}G/${this.peakG.toFixed(0)}P`
          : `${(craft.aero.gLoad ?? 1).toFixed(1)}G`;
      this.drawSegmentedBar(
        ctx,
        x + 9,
        y + 28,
        w - 18,
        8.5,
        clamp(iasKt / 300, 0, 1),
        pitotIce > 0.25 ? '#ff9f1c' : iasKt < 58 ? '#ff3ea5' : iasKt > 215 ? '#ffd166' : '#00f5ff',
        pitotIce > 0.25 ? `PITOT ICE ${iasKt}K` : `IAS ${iasKt}•T${tasKt} M${machNum.toFixed(2)}`,
        peakTag
      );

      this.drawSegmentedBar(
        ctx,
        x + 9,
        y + 52,
        w - 18,
        8.5,
        craft.aero.stallMargin,
        craft.aero.stallMargin > 0.45 ? '#00f5ff' : '#ff3ea5',
        `STALL MARGIN`,
        `${Math.round(craft.aero.stallMargin * 100)}%`
      );

      const eRate = craft.aero.energyRate ?? 0;
      this.drawBipolarBar(
        ctx,
        x + 9,
        y + 76,
        w - 18,
        8.5,
        clamp(eRate / 32, -1, 1),
        eRate >= 2 ? '#ffd166' : eRate < -6 ? '#ff3ea5' : '#00f5ff',
        `dE/dt`,
        `${eRate >= 0 ? '+' : ''}${eRate.toFixed(0)} m/s`
      );

      // 3-Mode Flight Law + Bleed-Air Anti-Ice + BLC/SAS authority strip
      const sasAuth = clamp(craft.controls.sasAuthority ?? 0, 0, 1);

      ctx.fillStyle = lawColor;
      ctx.fillRect(x + 9, y + 92, 7.5, 7.5);
      ctx.fillStyle = '#dce8f8';
      ctx.font = '8.5px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(`LAW:${lawShort}`, x + 19, y + 99);

      if (pitotIce > 0.25) {
        ctx.fillStyle = '#ff9f1c';
        ctx.fillText('PITOT!', x + 68, y + 99);
      } else if (antiIceOn) {
        ctx.fillStyle = '#42ffd2';
        ctx.fillText('ICE:ON', x + 68, y + 99);
      } else if (pumpOn) {
        ctx.fillStyle = '#38f8b0';
        ctx.fillText(`BLC:${Math.round(suction * 100)}`, x + 68, y + 99);
      } else {
        ctx.fillStyle = sasAuth > 0.08 ? '#00f5ff' : 'rgba(0, 245, 255, 0.35)';
        ctx.fillText(isClean ? 'CLEAN' : 'SAS', x + 76, y + 99);
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(x + 114, y + 92, 72, 7.5);
      ctx.fillStyle = sasAuth > 0.7 ? '#ffd166' : lawColor;
      ctx.fillRect(x + 114, y + 92, 72 * sasAuth, 7.5);

      // Zero-Thrust Glide Indicator OR Cruise Latch OR Live Thrust Bar
      if (isGliding) {
        this.drawGlideBanner(ctx, x + 9, y + 107, w - 18, 16, beatPhase);
      } else {
        const thrPct = Math.round(thr * 100);
        const thrColor = cruiseLatch ? '#42ffd2' : thr > 0.85 ? '#ffd166' : '#00f5ff';
        ctx.font = 'bold 9.2px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = thrColor;
        ctx.fillText(cruiseLatch ? `CRS ${thrPct}%` : `THR ${thrPct}%`, x + 9, y + 119);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.fillRect(x + 68, y + 111, w - 77, 9);
        ctx.fillStyle = thrColor;
        ctx.fillRect(x + 68, y + 111, (w - 77) * thr, 9);
      }
    }

    // --- Unified Planetary Altitude (ALT / AGL) & Gravity Telemetry Strip + 4 Phenomenon Status Pills ---
    const altMeters = Math.max(0, Math.round(craft.pos.y));
    const aglMeters = Math.max(0, Math.round(craft.aero.agl ?? craft.pos.y));
    const localG = craft.aero.localG ?? 1.0;
    const gndEff = craft.aero.groundEffectFactor ?? 0;
    const ridgeLift = craft.aero.ridgeLift ?? 0;
    const venturiBoost = craft.aero.venturiBoost ?? 0;
    const slingshotPulse = craft.aero.slingshotPulse ?? 0;
    const gravPull = craft.aero.gravityWellPull ?? 0;

    ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = terrainWarn
      ? '#ff3ea5'
      : gndEff > 0.25
        ? '#ffd166'
        : '#00f5ff';
    ctx.fillText(`ALT ${altMeters} • AGL ${aglMeters}`, x + 8, RIGHT_DIV2_Y + 14);

    ctx.fillStyle =
      slingshotPulse > 0.2 || gravPull > 0.15 || Math.abs(localG - 1.0) > 0.08
        ? '#ffd166'
        : '#9eefff';
    ctx.textAlign = 'right';
    ctx.fillText(`${localG.toFixed(2)}g`, x + w - 8, RIGHT_DIV2_Y + 14);
    ctx.textAlign = 'left';

    // 4 Glowing Micro-Status Pills: GND EFF | RIDGE | VENTURI | SLINGSHOT
    const pillY = RIGHT_DIV2_Y + 23;
    const pillH = 17;
    this.drawMicroStatusPill(ctx, x + 7, pillY, 44, pillH, 'GND EFF', gndEff > 0.25, '#ffd166');
    this.drawMicroStatusPill(ctx, x + 54, pillY, 38, pillH, 'RIDGE', ridgeLift > 0.8, '#00f5ff');
    this.drawMicroStatusPill(ctx, x + 95, pillY, 45, pillH, 'VENTURI', venturiBoost > 0.18, '#00f5d4');
    this.drawMicroStatusPill(
      ctx,
      x + 143,
      pillY,
      46,
      pillH,
      'SLINGSHOT',
      slingshotPulse > 0.2 || gravPull > 0.32,
      '#ffd166'
    );

    // Shared Flow, ISA Density Altitude & Specific Energy Footer (well inside panel border y = 296!)
    const daMeters = Math.round(craft.aero.densityAltitudeM ?? craft.pos.y);
    ctx.font = 'bold 9.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = craft.aero.laminarFlowScore > 0.72 ? '#00f5ff' : '#ffd166';
    ctx.fillText(`FLOW ${Math.round(craft.aero.laminarFlowScore * 100)}%`, x + 9, RIGHT_Y + RIGHT_H - 12);
    ctx.fillStyle = daMeters > 800 ? '#ffd166' : '#9eefff';
    ctx.textAlign = 'center';
    ctx.fillText(`DA ${daMeters >= 0 ? '+' : ''}${daMeters}m`, x + w * 0.52, RIGHT_Y + RIGHT_H - 12);
    ctx.fillStyle = '#ffd166';
    ctx.textAlign = 'right';
    ctx.fillText(`Es ${Math.round(craft.aero.specificEnergy)}m`, x + w - 9, RIGHT_Y + RIGHT_H - 12);
    ctx.textAlign = 'left';
  }

  private drawGlideBanner(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    pw: number,
    ph: number,
    beatPhase: number,
    label = 'GLIDE (0% THRUST)',
    accentHex?: string
  ): void {
    const pulse = 0.5 + 0.5 * Math.cos(beatPhase * Math.PI * 2);
    ctx.fillStyle = accentHex
      ? `rgba(255, 159, 28, ${(0.14 + pulse * 0.1).toFixed(2)})`
      : `rgba(0, 245, 255, ${(0.1 + pulse * 0.08).toFixed(2)})`;
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = accentHex
      ? `rgba(255, 159, 28, ${(0.65 + pulse * 0.3).toFixed(2)})`
      : `rgba(0, 245, 255, ${(0.55 + pulse * 0.3).toFixed(2)})`;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

    ctx.font = 'bold 9.2px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = accentHex ?? '#8efaff';
    ctx.textAlign = 'center';
    ctx.fillText(label, px + pw * 0.5, py + ph - 4.2);
    ctx.textAlign = 'left';
  }

  private drawMicroStatusPill(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    pw: number,
    ph: number,
    label: string,
    active: boolean,
    colorHex: string
  ): void {
    ctx.fillStyle = active
      ? colorHex === '#ffd166'
        ? 'rgba(255, 209, 102, 0.32)'
        : colorHex === '#00f5d4'
          ? 'rgba(0, 245, 212, 0.28)'
          : 'rgba(0, 245, 255, 0.28)'
      : 'rgba(5, 16, 32, 0.82)';
    ctx.fillRect(px, py, pw, ph);

    ctx.strokeStyle = active ? colorHex : 'rgba(0, 245, 255, 0.32)';
    ctx.lineWidth = active ? 1.5 : 1.0;
    ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

    if (active) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fillRect(px + 2, py + 1.5, pw - 4, 1.5);
    }

    ctx.font = 'bold 7.6px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = active ? (colorHex === '#ffd166' ? '#fff3c4' : '#d8ffff') : 'rgba(176, 228, 255, 0.62)';
    ctx.textAlign = 'center';
    ctx.fillText(label, px + pw * 0.5, py + 11.4);
    ctx.textAlign = 'left';
  }

  /**
   * Mini Slip (beta) + Body-Frame Ambient/Shear Wind Vector Arrow compass.
   */
  private drawSlipAndWindVector(
    ctx: CanvasRenderingContext2D,
    craft: AircraftState,
    beatPhase: number
  ): void {
    const cx = RIGHT_X + 38;
    const cy = RIGHT_DIV1_Y + 32;
    const r = 21;

    ctx.strokeStyle = 'rgba(0, 245, 255, 0.38)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(0, 245, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // Nose marker at 12 o'clock
    ctx.fillStyle = 'rgba(0, 245, 255, 0.78)';
    ctx.beginPath();
    ctx.moveTo(cx, cy - r - 3.2);
    ctx.lineTo(cx - 3, cy - r + 2);
    ctx.lineTo(cx + 3, cy - r + 2);
    ctx.closePath();
    ctx.fill();

    // Inline conjugate quaternion rotation: v_body = q^-1 * flowVel * q
    const fv = craft.flowSample?.velocity;
    let bx = 0;
    let bz = 0;
    let windSpeed = 0;
    if (fv) {
      const vx = fv.x;
      const vy = fv.y;
      const vz = fv.z;
      windSpeed = Math.hypot(vx, vy, vz);
      const qx = -craft.quat.x;
      const qy = -craft.quat.y;
      const qz = -craft.quat.z;
      const qw = craft.quat.w;
      const tx = 2 * (qy * vz - qz * vy);
      const ty = 2 * (qz * vx - qx * vz);
      const tz = 2 * (qx * vy - qy * vx);
      bx = vx + qw * tx + (qy * tz - qz * ty);
      bz = vz + qw * tz + (qx * ty - qy * tx);
    }

    const shearDeltaU = craft.flowSample?.shearDeltaU ?? 0;
    const shearProx = craft.flowSample?.shearProximity ?? 0;

    // Gold Wind / Shear Vector Arrow
    const horizWind = Math.hypot(bx, bz);
    if (horizWind > 0.4) {
      const scale = clamp(horizWind / 28, 0.25, 1.0) * (r - 4);
      const nx = bx / horizWind;
      const ny = bz / horizWind;
      const wx = cx + nx * scale;
      const wy = cy + ny * scale;
      const bright = shearProx > 0.25 || shearDeltaU > 6 ? 0.95 : 0.78;
      ctx.strokeStyle = `rgba(255, 209, 102, ${bright})`;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(wx, wy);
      ctx.stroke();

      const ang = Math.atan2(wy - cy, wx - cx);
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx - Math.cos(ang - 0.5) * 5.2, wy - Math.sin(ang - 0.5) * 5.2);
      ctx.lineTo(wx - Math.cos(ang + 0.5) * 5.2, wy - Math.sin(ang + 0.5) * 5.2);
      ctx.closePath();
      ctx.fill();
    }

    // Cyan/Magenta Sideslip (beta) Vector Arrow
    const beta = craft.aero.beta ?? 0;
    const betaClamped = clamp(beta, -0.6, 0.6);
    const slipLen = r - 3.5;
    const sx = cx + Math.sin(betaClamped * 1.8) * slipLen;
    const sy = cy - Math.cos(betaClamped * 1.8) * slipLen;
    const slipHigh = Math.abs(beta) > 0.14;
    ctx.strokeStyle = slipHigh ? '#ff3ea5' : '#00f5ff';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(sx, sy);
    ctx.stroke();

    ctx.fillStyle = slipHigh ? '#ff3ea5' : '#00f5ff';
    ctx.beginPath();
    ctx.arc(sx, sy, 2.4, 0, Math.PI * 2);
    ctx.fill();

    // Right-side Slip / Shear numeric telemetry
    const tx = RIGHT_X + 74;
    ctx.font = 'bold 8.8px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#00f5ff';
    ctx.fillText('SLIP / SHEAR', tx, RIGHT_DIV1_Y + 13);

    const betaDeg = (beta * 180) / Math.PI;
    ctx.font = '9.8px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = slipHigh ? '#ff3ea5' : '#9eefff';
    ctx.fillText(`β ${betaDeg >= 0 ? '+' : ''}${betaDeg.toFixed(1)}°`, tx, RIGHT_DIV1_Y + 26);

    ctx.fillStyle = shearDeltaU > 4 ? '#ffd166' : '#9eefff';
    ctx.fillText(`ΔU ${shearDeltaU.toFixed(0)}m/s`, tx, RIGHT_DIV1_Y + 39);

    const thermal = craft.flowSample?.thermalUpdraft ?? 0;
    const upwash = craft.flowSample?.wakeUpwash ?? 0;
    const ridge = craft.aero.ridgeLift ?? 0;
    if (thermal > 1.8 || upwash > 1.2 || ridge > 1.2) {
      const pulseHex = beatPhase < 0.35 ? '#ffe599' : '#ffd166';
      ctx.fillStyle = pulseHex;
      const tag =
        ridge >= thermal && ridge >= upwash
          ? `RDG +${ridge.toFixed(0)}`
          : thermal >= upwash
            ? `THM +${thermal.toFixed(0)}`
            : `UPW +${upwash.toFixed(0)}`;
      ctx.fillText(tag, tx, RIGHT_DIV1_Y + 52);
    } else {
      ctx.fillStyle = 'rgba(158, 239, 255, 0.74)';
      ctx.fillText(`WND ${windSpeed.toFixed(0)}m/s`, tx, RIGHT_DIV1_Y + 52);
    }
  }

  private drawSegmentedBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    frac: number,
    color: string,
    leftLabel: string,
    rightLabel: string
  ): void {
    const segs = 14;
    const gap = 2;
    const segW = (w - gap * (segs - 1)) / segs;
    const lit = Math.round(clamp(frac, 0, 1) * segs);
    for (let i = 0; i < segs; i++) {
      ctx.fillStyle = i < lit ? color : 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(x + i * (segW + gap), y, segW, h);
    }
    ctx.font = '9.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#dce8f8';
    ctx.fillText(leftLabel, x, y - 3.5);
    ctx.fillStyle = color;
    ctx.textAlign = 'right';
    ctx.fillText(rightLabel, x + w, y - 3.5);
    ctx.textAlign = 'left';
  }

  private drawBipolarBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    signedFrac: number,
    color: string,
    leftLabel: string,
    rightLabel: string
  ): void {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(x, y, w, h);
    const mid = x + w * 0.5;
    const span = clamp(signedFrac, -1, 1) * (w * 0.5);
    ctx.fillStyle = color;
    if (span >= 0) {
      ctx.fillRect(mid, y, span, h);
    } else {
      ctx.fillRect(mid + span, y, -span, h);
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.fillRect(mid - 0.75, y - 1, 1.5, h + 2);

    ctx.font = '9.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#dce8f8';
    ctx.fillText(leftLabel, x, y - 3.5);
    ctx.fillStyle = color;
    ctx.textAlign = 'right';
    ctx.fillText(rightLabel, x + w, y - 3.5);
    ctx.textAlign = 'left';
  }
}
