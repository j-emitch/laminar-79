import './fieldAtlas.css';
import {
  SECRET_SITES,
  TIER1_LANDMARKS,
  TIER2_POIS,
  createEmptyScannerOutput,
  getSecretsForWorld,
  isSecretSiteId,
  toAntiSpoilerSecretCard,
  type HarmonicScannerOutput,
  type ScannerBearingCone,
  type SecretClaimMode,
  type Tier1LandmarkEntry,
  type Tier2PoiEntry,
  type WorldTellKind,
} from '../sim/discoveryAtlas';
import { FLIGHT_WORLDS, type FlightWorld } from '../sim/flightMastery';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WAVE_SAMPLES = 25;
const WAVE_WIDTH = 120;
const WAVE_HEIGHT = 24;
const WAVE_MID_Y = 12;

export const ATLAS_WORLD_LABELS: Readonly<Record<FlightWorld, string>> = Object.freeze({
  calibration: 'AURELIA-79',
  twin_mirrors: 'PELAGIA-54',
  roche_slingshot: 'ORION-79',
  grand_harmonic: 'SAHARA-PRIME',
  velvet_shear: 'CALYPSO-4',
  vulcan_caldera: 'VULCAN-79',
  borealis_fjord: 'BOREALIS-9',
  free_flight: 'GAIA-79',
});

export const TELL_KIND_LABELS: Readonly<Record<WorldTellKind, string>> = Object.freeze({
  sun_glint: 'SUN GLINT',
  vapor_plume: 'VAPOR PLUME',
  aurora_pillar: 'AURORA PILLAR',
  wildlife_line: 'WILDLIFE LINE',
  magma_glow: 'MAGMA GLOW',
  coral_beacon: 'CORAL BEACON',
});

export const CLAIM_MODE_LABELS: Readonly<Record<SecretClaimMode, string>> = Object.freeze({
  on_foot: 'ON FOOT',
  parkour: 'PARKOUR',
  submerged: 'SUBMERGED',
  low_pass: 'LOW PASS',
  hoverboard: 'HOVERBOARD',
  windsurf: 'WINDSURF',
});

export interface FieldAtlasState {
  activeWorldId: FlightWorld;
  discoveredSecrets?: Iterable<string> | ReadonlySet<string>;
  spottedPois?: Iterable<string> | ReadonlySet<string>;
  parkourBestMs?: Readonly<Record<string, number>>;
  scanner?: Readonly<HarmonicScannerOutput>;
  simTimeSec?: number;
  /** When `false` (Sortie mode), `outer_frontier` secret cards are badged `EXPEDITION ONLY`. Defaults to `true`. */
  extended?: boolean;
}

export interface FieldAtlasOptions {
  /** Optional separate mount element for the compact passive scanner readout. Defaults to `container`. */
  scannerContainer?: HTMLElement;
  /** Whether the compact passive scanner readout stays visible when the Atlas overlay is closed. Defaults to true. */
  scannerVisible?: boolean;
  /** EventTarget monitored for Escape / F2 / M dismissal while open. Defaults to `window`. */
  keyTarget?: EventTarget;
  onClose?: () => void;
  onSelectWorld?: (worldId: FlightWorld) => void;
}

export interface FieldAtlasController {
  update(state: FieldAtlasState): void;
  updateScanner(output: Readonly<HarmonicScannerOutput>, simTimeSec?: number): void;
  setScannerVisible(visible: boolean): void;
  selectWorld(worldId: FlightWorld): void;
  show(): void;
  hide(): void;
  toggle(): boolean;
  isVisible(): boolean;
  getSelectedWorld(): FlightWorld;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Readonly<Record<string, string>>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
  }
  return node;
}

function safeFinite(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function toValidSecretSet(input?: Iterable<string> | ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!input) return out;
  for (const id of input) {
    if (typeof id === 'string' && isSecretSiteId(id)) {
      out.add(id);
    }
  }
  return out;
}

function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key) || Object.prototype.hasOwnProperty.call(Object.prototype, key);
}

function toSafeIdSet(input?: Iterable<string> | ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!input) return out;
  for (const id of input) {
    if (typeof id === 'string' && id.length > 0 && id.length <= 64 && !isForbiddenKey(id)) {
      out.add(id);
    }
  }
  return out;
}

function sanitizeParkourMap(input?: Readonly<Record<string, number>>): Array<[string, number]> {
  if (!input || typeof input !== 'object') return [];
  const entries: Array<[string, number]> = [];
  for (const key of Object.keys(input)) {
    if (isForbiddenKey(key) || key.length === 0 || key.length > 64) continue;
    const ms = input[key];
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
      entries.push([key, ms]);
    }
  }
  return entries;
}

export function formatParkourTimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--.---';
  const totalMs = Math.round(ms);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const remMs = totalMs % 1000;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  const mmm = String(remMs).padStart(3, '0');
  return `${mm}:${ss}.${mmm}`;
}

/** Formats coordinates ONLY for Tier-1/2 landmarks or already-discovered Tier-3 secrets. */
export function formatSecretCoords(pos: Readonly<{ x: number; y: number; z: number }>): string {
  const x = Math.round(safeFinite(pos.x, 0));
  const y = Math.round(safeFinite(pos.y, 0));
  const z = Math.round(safeFinite(pos.z, 0));
  return `${x} / ${y}m / ${z}`;
}

export function getWorldAtlasProgress(
  worldId: FlightWorld,
  discoveredSet?: ReadonlySet<string>
): { discovered: number; total: number } {
  const secrets = getSecretsForWorld(worldId);
  let discovered = 0;
  if (discoveredSet) {
    for (let i = 0; i < secrets.length; i++) {
      if (discoveredSet.has(secrets[i].id)) discovered++;
    }
  }
  return { discovered, total: secrets.length };
}

export function getTotalAtlasProgress(
  discoveredSet?: ReadonlySet<string>
): { discovered: number; total: number } {
  let discovered = 0;
  if (discoveredSet) {
    for (let i = 0; i < SECRET_SITES.length; i++) {
      if (discoveredSet.has(SECRET_SITES[i].id)) discovered++;
    }
  }
  return { discovered, total: SECRET_SITES.length };
}

function formatPoiKind(kind: string): string {
  return kind.replace(/_/g, ' ').toUpperCase();
}

function formatCourseLabel(courseKey: string): string {
  if (Object.prototype.hasOwnProperty.call(ATLAS_WORLD_LABELS, courseKey)) {
    return `${ATLAS_WORLD_LABELS[courseKey as FlightWorld]} FLOW`;
  }
  return courseKey.replace(/[_:-]+/g, ' ').toUpperCase();
}

const PARKOUR_COURSE_TO_WORLD: Readonly<Record<string, FlightWorld>> = Object.freeze({
  aurelia_glacier_flow: 'calibration',
  pelagia_mirror_skip: 'twin_mirrors',
  orion_twilight_shear: 'roche_slingshot',
  sahara_playa_cascade: 'grand_harmonic',
  velvet_shear: 'velvet_shear',
  vulcan_caldera: 'vulcan_caldera',
  borealis_fjord: 'borealis_fjord',
  free_flight: 'free_flight',
});

function isCourseForWorld(courseKey: string, worldId: FlightWorld): boolean {
  if (Object.prototype.hasOwnProperty.call(PARKOUR_COURSE_TO_WORLD, courseKey)) {
    return PARKOUR_COURSE_TO_WORLD[courseKey] === worldId;
  }
  return courseKey === worldId || courseKey.startsWith(`${worldId}_`) || courseKey.startsWith(`${worldId}:`);
}

function createTellSilhouetteSvg(tellKind: WorldTellKind, className: string): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 28 28',
    class: className,
    'aria-hidden': 'true',
  });

  switch (tellKind) {
    case 'sun_glint': {
      svg.appendChild(
        svgEl('path', {
          d: 'M14 2.5L16.3 11.7L25.5 14L16.3 16.3L14 25.5L11.7 16.3L2.5 14L11.7 11.7Z',
          fill: 'currentColor',
          'fill-opacity': '0.28',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linejoin': 'round',
        })
      );
      svg.appendChild(svgEl('circle', { cx: '14', cy: '14', r: '2.4', fill: 'currentColor' }));
      svg.appendChild(
        svgEl('line', {
          x1: '5',
          y1: '21.5',
          x2: '23',
          y2: '6.5',
          stroke: 'currentColor',
          'stroke-width': '1',
          'stroke-opacity': '0.55',
        })
      );
      break;
    }
    case 'vapor_plume': {
      svg.appendChild(
        svgEl('path', {
          d: 'M10 23C8 19.5 11.5 17 10 13.5C8.5 10 12 7 14 4',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M16.5 23C14.5 20 18.5 17.5 17 14C15.8 11.2 19 8.5 20.5 6',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
          'stroke-opacity': '0.78',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M4 23.5H24',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linecap': 'round',
          'stroke-opacity': '0.7',
        })
      );
      break;
    }
    case 'aurora_pillar': {
      svg.appendChild(
        svgEl('path', {
          d: 'M6 23L9 6M14 23V3.5M22 23L19 7',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.8',
          'stroke-linecap': 'round',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M4 17C8 14 12 18 16 14C20 11 22 14 24 12',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.2',
          'stroke-opacity': '0.68',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M4 23.5H24',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        })
      );
      break;
    }
    case 'wildlife_line': {
      svg.appendChild(
        svgEl('path', {
          d: 'M4 17C7 13.5 9.5 13.5 11.5 16.5C13.5 13.5 16 13.5 19 17',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M11 10.5C13 8 15 8 16.5 10C18 8 20 8 22 10.5',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'stroke-opacity': '0.82',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M6 22C11 19 17 19 23 14',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.1',
          'stroke-dasharray': '2 2.5',
          'stroke-opacity': '0.58',
        })
      );
      break;
    }
    case 'magma_glow': {
      svg.appendChild(
        svgEl('path', {
          d: 'M5 23L10 13L14 17L18 9L23 23Z',
          fill: 'currentColor',
          'fill-opacity': '0.24',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linejoin': 'round',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M14 5L16.2 9.5L14 13L11.8 9.5Z',
          fill: 'currentColor',
          'fill-opacity': '0.85',
        })
      );
      svg.appendChild(
        svgEl('path', {
          d: 'M3 23.5H25',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        })
      );
      break;
    }
    case 'coral_beacon': {
      svg.appendChild(
        svgEl('circle', {
          cx: '14',
          cy: '16',
          r: '9',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.2',
          'stroke-opacity': '0.45',
          'stroke-dasharray': '3 2.5',
        })
      );
      svg.appendChild(
        svgEl('circle', {
          cx: '14',
          cy: '16',
          r: '5.5',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-opacity': '0.78',
        })
      );
      svg.appendChild(svgEl('circle', { cx: '14', cy: '16', r: '2.4', fill: 'currentColor' }));
      svg.appendChild(
        svgEl('path', {
          d: 'M4 8C7 6 10 10 14 8C18 6 21 10 24 8',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.3',
          'stroke-linecap': 'round',
          'stroke-opacity': '0.72',
        })
      );
      break;
    }
  }
  return svg;
}

interface ConeReticleRefs {
  svg: SVGSVGElement;
  sectors: Record<Exclude<ScannerBearingCone, 'NONE'>, SVGPathElement>;
}

function createConeReticle(): ConeReticleRefs {
  const svg = svgEl('svg', {
    viewBox: '0 0 44 44',
    class: 'fa-cone-svg',
    'aria-hidden': 'true',
  });
  svg.appendChild(svgEl('circle', { cx: '22', cy: '22', r: '20', class: 'fa-cone-ring' }));
  svg.appendChild(svgEl('line', { x1: '8', y1: '8', x2: '36', y2: '36', class: 'fa-cone-tick' }));
  svg.appendChild(svgEl('line', { x1: '36', y1: '8', x2: '8', y2: '36', class: 'fa-cone-tick' }));

  const sectors: Record<Exclude<ScannerBearingCone, 'NONE'>, SVGPathElement> = {
    AHEAD: svgEl('path', {
      d: 'M22 22 L10.7 10.7 A16 16 0 0 1 33.3 10.7 Z',
      class: 'fa-cone-sector',
      'data-cone': 'AHEAD',
    }),
    RIGHT: svgEl('path', {
      d: 'M22 22 L33.3 10.7 A16 16 0 0 1 33.3 33.3 Z',
      class: 'fa-cone-sector',
      'data-cone': 'RIGHT',
    }),
    BEHIND: svgEl('path', {
      d: 'M22 22 L33.3 33.3 A16 16 0 0 1 10.7 33.3 Z',
      class: 'fa-cone-sector',
      'data-cone': 'BEHIND',
    }),
    LEFT: svgEl('path', {
      d: 'M22 22 L10.7 33.3 A16 16 0 0 1 10.7 10.7 Z',
      class: 'fa-cone-sector',
      'data-cone': 'LEFT',
    }),
  };

  svg.append(sectors.AHEAD, sectors.RIGHT, sectors.BEHIND, sectors.LEFT);
  svg.appendChild(svgEl('polygon', { points: '22,18.5 25,24 22,22.5 19,24', class: 'fa-cone-core' }));
  return { svg, sectors };
}

function buildWaveformPoints(
  strength: number,
  pulseRateHz: number,
  timeSec: number,
  active: boolean
): string {
  const amp = active ? 2 + strength * 8.4 : 0.45;
  const freq = active ? 1.4 + clamp01(pulseRateHz / 6.5) * 3.6 : 1.0;
  const phase = timeSec * (active ? 2.4 + pulseRateHz * 1.65 : 0.8);
  let pts = '';
  for (let i = 0; i < WAVE_SAMPLES; i++) {
    const t = i / (WAVE_SAMPLES - 1);
    const x = t * WAVE_WIDTH;
    const envelope = active ? Math.sin(t * Math.PI) : 1;
    const harmonic = Math.sin(phase + t * Math.PI * 2 * freq);
    const y = WAVE_MID_Y - harmonic * amp * envelope;
    if (i > 0) pts += ' ';
    pts += `${x.toFixed(1)},${y.toFixed(1)}`;
  }
  return pts;
}

interface ScannerViewRefs {
  root: HTMLElement;
  cone: ConeReticleRefs;
  coneLabel: HTMLElement;
  pctText: HTMLElement;
  freqText: HTMLElement;
  pulseHzText: HTMLElement;
  pulseFill: HTMLElement;
  waveLine: SVGPolylineElement;
  tellBadge: HTMLElement;
  tellSlot: HTMLElement;
  tellText: HTMLElement;
  lastCone: ScannerBearingCone;
  lastPct: string;
  lastFreq: string;
  lastPulseHz: string;
  lastTell: WorldTellKind | null;
  lastActive: boolean;
  lastStrong: boolean;
  lastWavePoints: string;
  lastFillWidth: string;
  lastPulseDur: string;
}

function createScannerView(mode: 'hud' | 'atlas'): ScannerViewRefs {
  const root = el('div', mode === 'hud' ? 'fa-scanner-panel' : 'fa-atlas-scanner');
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  root.setAttribute('aria-label', 'Harmonic Resonance Scanner');

  const cone = createConeReticle();
  const coneLabel = el('span', mode === 'hud' ? 'fa-cone-label' : 'fa-atlas-scanner-state', 'NONE');
  const pctText = el('span', 'fa-scanner-pct', '0%');
  const freqText = el('span', 'fa-scanner-freq', 'STANDBY');
  const pulseHzText = el('span', 'fa-scanner-pulse-hz', '0.0 HZ');

  const waveSvg = svgEl('svg', {
    viewBox: `0 0 ${WAVE_WIDTH} ${WAVE_HEIGHT}`,
    class: 'fa-wave-svg',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  waveSvg.appendChild(
    svgEl('line', {
      x1: '0',
      y1: String(WAVE_MID_Y),
      x2: String(WAVE_WIDTH),
      y2: String(WAVE_MID_Y),
      class: 'fa-wave-axis',
    })
  );
  const initialPts = buildWaveformPoints(0, 0, 0, false);
  const waveLine = svgEl('polyline', { points: initialPts, class: 'fa-wave-line' });
  waveSvg.appendChild(waveLine);

  const pulseTrack = el('div', 'fa-pulse-track');
  const pulseFill = el('div', 'fa-pulse-fill');
  pulseTrack.appendChild(pulseFill);

  const tellBadge = el('span', 'fa-scanner-tell-badge');
  const tellSlot = el('span', 'fa-scanner-tell-icon-slot');
  const tellText = el('span', 'fa-scanner-tell-text', 'NO RESONANCE');
  tellBadge.append(tellSlot, tellText);

  if (mode === 'hud') {
    const head = el('div', 'fa-scanner-head');
    const kicker = el('span', 'fa-scanner-kicker');
    kicker.append(el('span', 'fa-scanner-dot'), document.createTextNode('RESONANCE'));
    head.append(kicker, freqText);

    const body = el('div', 'fa-scanner-body');
    const readout = el('div', 'fa-scanner-readout');
    const coneRow = el('div', 'fa-scanner-cone-row');
    coneRow.append(coneLabel, pctText);
    readout.append(coneRow, waveSvg, pulseTrack);
    body.append(cone.svg, readout);

    const tellRow = el('div', 'fa-scanner-tell-row');
    tellRow.append(tellBadge, pulseHzText);
    root.append(head, body, tellRow);
  } else {
    const left = el('div', 'fa-atlas-scanner-left');
    const meta = el('div', 'fa-atlas-scanner-meta');
    meta.append(el('span', 'fa-atlas-scanner-title', 'PASSIVE HARMONIC SCANNER'), coneLabel);
    left.append(cone.svg, meta);

    const waveCol = el('div', 'fa-atlas-scanner-wave');
    waveCol.append(waveSvg, pulseTrack);

    const right = el('div', 'fa-atlas-scanner-right');
    right.append(tellBadge, pctText, freqText, pulseHzText);
    root.append(left, waveCol, right);
  }

  return {
    root,
    cone,
    coneLabel,
    pctText,
    freqText,
    pulseHzText,
    pulseFill,
    waveLine,
    tellBadge,
    tellSlot,
    tellText,
    lastCone: 'NONE',
    lastPct: '0%',
    lastFreq: 'STANDBY',
    lastPulseHz: '0.0 HZ',
    lastTell: null,
    lastActive: false,
    lastStrong: false,
    lastWavePoints: initialPts,
    lastFillWidth: '0%',
    lastPulseDur: '2.2s',
  };
}

function updateScannerView(
  view: ScannerViewRefs,
  output: Readonly<HarmonicScannerOutput>,
  simTimeSec: number
): void {
  const active = Boolean(output.active && safeFinite(output.signalStrength, 0) > 0);
  const strength = active ? clamp01(output.signalStrength) : 0;
  const strong = active && strength >= 0.45;
  const cone: ScannerBearingCone = active ? output.bearingCone : 'NONE';
  const pulseHz = active ? Math.max(0, safeFinite(output.pulseRateHz, 0)) : 0;
  const freqHz = active ? Math.max(0, Math.round(safeFinite(output.resonanceFreqHz, 0))) : 0;
  const tellKind: WorldTellKind | null = active && output.tellKind ? output.tellKind : null;

  if (view.lastActive !== active) {
    view.lastActive = active;
    view.root.classList.toggle('is-active', active);
  }
  if (view.lastStrong !== strong) {
    view.lastStrong = strong;
    view.root.classList.toggle('is-strong', strong);
  }

  if (view.lastCone !== cone) {
    view.lastCone = cone;
    view.coneLabel.textContent = cone;
    view.root.dataset.bearingCone = cone;
    view.cone.sectors.AHEAD.classList.toggle('is-active', cone === 'AHEAD');
    view.cone.sectors.RIGHT.classList.toggle('is-active', cone === 'RIGHT');
    view.cone.sectors.BEHIND.classList.toggle('is-active', cone === 'BEHIND');
    view.cone.sectors.LEFT.classList.toggle('is-active', cone === 'LEFT');
  }

  const pctStr = `${Math.round(strength * 100)}%`;
  if (view.lastPct !== pctStr) {
    view.lastPct = pctStr;
    view.pctText.textContent = pctStr;
  }

  const freqStr = active && freqHz > 0 ? `${freqHz} HZ` : 'STANDBY';
  if (view.lastFreq !== freqStr) {
    view.lastFreq = freqStr;
    view.freqText.textContent = freqStr;
  }

  const pulseHzStr = `${pulseHz.toFixed(1)} HZ`;
  if (view.lastPulseHz !== pulseHzStr) {
    view.lastPulseHz = pulseHzStr;
    view.pulseHzText.textContent = pulseHzStr;
  }

  const fillWidth = `${(strength * 100).toFixed(1)}%`;
  if (view.lastFillWidth !== fillWidth) {
    view.lastFillWidth = fillWidth;
    view.pulseFill.style.width = fillWidth;
  }

  const pulseDur = active && pulseHz > 0.05 ? `${Math.max(0.18, 1 / pulseHz).toFixed(2)}s` : '2.2s';
  if (view.lastPulseDur !== pulseDur) {
    view.lastPulseDur = pulseDur;
    view.root.style.setProperty('--fa-pulse-dur', pulseDur);
  }

  const nextPts = buildWaveformPoints(strength, pulseHz, simTimeSec, active);
  if (view.lastWavePoints !== nextPts) {
    view.lastWavePoints = nextPts;
    view.waveLine.setAttribute('points', nextPts);
  }

  if (view.lastTell !== tellKind) {
    view.lastTell = tellKind;
    view.tellSlot.replaceChildren();
    if (tellKind) {
      view.tellSlot.appendChild(createTellSilhouetteSvg(tellKind, 'fa-scanner-tell-icon'));
      view.tellText.textContent = TELL_KIND_LABELS[tellKind];
      view.tellBadge.classList.add('is-locked');
    } else {
      view.tellText.textContent = active ? 'LOCKING SIGNAL' : 'NO RESONANCE';
      view.tellBadge.classList.remove('is-locked');
    }
  } else if (!tellKind) {
    const desired = active ? 'LOCKING SIGNAL' : 'NO RESONANCE';
    if (view.tellText.textContent !== desired) {
      view.tellText.textContent = desired;
    }
  }
}

export function createFieldAtlas(
  container: HTMLElement,
  options: FieldAtlasOptions = {}
): FieldAtlasController {
  const scannerHost = options.scannerContainer ?? container;
  const keyTarget: EventTarget | undefined =
    options.keyTarget ?? (typeof window !== 'undefined' ? window : undefined);

  let visible = false;
  let scannerVisible = options.scannerVisible ?? true;
  let destroyed = false;
  let activeWorldId: FlightWorld = 'calibration';
  let discoveredSet = new Set<string>();
  let spottedPoisSet = new Set<string>();
  let parkourEntries: Array<[string, number]> = [];
  let scannerState: HarmonicScannerOutput = createEmptyScannerOutput();
  let lastSimTimeSec = 0;
  let extendedTerrain = true;

  // --- Compact passive Harmonic Resonance Scanner HUD ---
  const scannerHudWrap = el('aside', 'fa-scanner-hud');
  scannerHudWrap.setAttribute('aria-label', 'Harmonic Resonance Scanner Readout');
  scannerHudWrap.hidden = !scannerVisible;
  const hudScannerView = createScannerView('hud');
  scannerHudWrap.appendChild(hudScannerView.root);
  scannerHost.appendChild(scannerHudWrap);

  // --- Full Field Atlas Overlay ---
  const overlay = el('div', 'fa-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Journeyman Field Atlas');
  overlay.hidden = true;

  const dialog = el('div', 'fa-dialog');

  // Header
  const header = el('header', 'fa-header');
  const titleGroup = el('div', 'fa-title-group');
  titleGroup.append(el('span', 'fa-eyebrow', 'LAMINAR // 79 · CARTOGRAPHIC LOG'));
  const title = el('h2', 'fa-title');
  title.append(document.createTextNode('FIELD ATLAS '));
  title.append(el('span', 'fa-title-sep', '//'));
  title.append(document.createTextNode(' JOURNEYMAN'));
  titleGroup.appendChild(title);

  const progressCluster = el('div', 'fa-progress-cluster');
  const worldProgressPill = el('div', 'fa-stat-pill is-gold');
  const worldProgressLabel = el('span', 'fa-stat-label', 'WORLD SECRETS');
  const worldProgressVal = el('span', 'fa-stat-value', '0/0');
  worldProgressPill.append(worldProgressLabel, worldProgressVal);

  const totalProgressPill = el('div', 'fa-stat-pill');
  const totalProgressVal = el('span', 'fa-stat-value', '0/16');
  totalProgressPill.append(el('span', 'fa-stat-label', 'ALL WORLDS'), totalProgressVal);
  progressCluster.append(worldProgressPill, totalProgressPill);

  const closeBtn = el('button', 'fa-close-btn');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Field Atlas');
  closeBtn.append(document.createTextNode('CLOSE '), el('span', 'fa-keycap', 'ESC'));
  header.append(titleGroup, progressCluster, closeBtn);

  // 8-World Tabs
  const worldTabs = el('div', 'fa-world-tabs');
  worldTabs.setAttribute('role', 'tablist');
  worldTabs.setAttribute('aria-label', 'World Atlas Selector');

  const tabButtons = new Map<
    FlightWorld,
    { btn: HTMLButtonElement; ratio: HTMLElement; pips: HTMLElement[] }
  >();

  for (const worldId of FLIGHT_WORLDS) {
    const btn = el('button', 'fa-world-tab');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.dataset.worldId = worldId;

    const name = el('span', 'fa-world-tab-name', ATLAS_WORLD_LABELS[worldId]);
    const meta = el('span', 'fa-world-tab-meta');
    const ratio = el('span', 'fa-world-tab-ratio', '0/2');
    const pipsWrap = el('span', 'fa-world-pips');
    const secrets = getSecretsForWorld(worldId);
    const pips: HTMLElement[] = [];
    for (let i = 0; i < secrets.length; i++) {
      const pip = el('span', 'fa-world-pip');
      pips.push(pip);
      pipsWrap.appendChild(pip);
    }
    meta.append(ratio, pipsWrap);
    btn.append(name, meta);

    btn.addEventListener('click', () => {
      if (destroyed) return;
      selectWorldInternal(worldId, true);
    });

    worldTabs.appendChild(btn);
    tabButtons.set(worldId, { btn, ratio, pips });
  }

  // Inline Scanner inside Atlas
  const atlasScannerView = createScannerView('atlas');

  // Main 2-column content grid
  const content = el('div', 'fa-content');
  const leftCol = el('div', 'fa-col');
  const rightCol = el('div', 'fa-col');

  // Tier-1 section
  const t1Section = el('section', 'fa-section');
  t1Section.setAttribute('aria-label', 'Tier-1 Macro Landmarks');
  const t1Head = el('div', 'fa-section-head');
  const t1Count = el('span', 'fa-section-count', '0');
  t1Head.append(el('h3', 'fa-section-title', 'TIER 1 // MACRO LANDMARKS'), t1Count);
  const t1List = el('div', 'fa-list');
  t1Section.append(t1Head, t1List);

  // Tier-2 section
  const t2Section = el('section', 'fa-section');
  t2Section.setAttribute('aria-label', 'Tier-2 Walkable Points of Interest');
  const t2Head = el('div', 'fa-section-head');
  const t2Count = el('span', 'fa-section-count', '0');
  t2Head.append(el('h3', 'fa-section-title', 'TIER 2 // WALKABLE POIS'), t2Count);
  const t2List = el('div', 'fa-list');
  t2Section.append(t2Head, t2List);

  leftCol.append(t1Section, t2Section);

  // Tier-3 secrets section (anti-spoiler)
  const t3Section = el('section', 'fa-section fa-section-secrets');
  t3Section.setAttribute('aria-label', 'Tier-3 Hidden Signals');
  const t3Head = el('div', 'fa-section-head');
  const t3Count = el('span', 'fa-section-count', '0/0');
  t3Head.append(el('h3', 'fa-section-title', 'TIER 3 // HIDDEN SIGNALS'), t3Count);
  const t3List = el('div', 'fa-list');
  t3Section.append(t3Head, t3List);

  // Parkour Personal Bests section
  const pkSection = el('section', 'fa-section');
  pkSection.setAttribute('aria-label', 'Parkour Flow Best Times');
  const pkHead = el('div', 'fa-section-head');
  const pkCount = el('span', 'fa-section-count', '0');
  pkHead.append(el('h3', 'fa-section-title', 'PARKOUR FLOW // BEST TIMES'), pkCount);
  const pkList = el('div', 'fa-parkour-grid');
  pkSection.append(pkHead, pkList);

  rightCol.append(t3Section, pkSection);
  content.append(leftCol, rightCol);

  // Footer
  const footer = el('footer', 'fa-footer');
  footer.append(
    el('span', 'fa-footer-left', 'UNDISCOVERED SIGNALS SHOW CLUE & WORLD TELL ONLY'),
    el('span', 'fa-footer-right', 'CLOSE: ESC · F2 · M')
  );

  dialog.append(header, worldTabs, atlasScannerView.root, content, footer);
  overlay.appendChild(dialog);
  container.appendChild(overlay);

  // Group Tier-1 and Tier-2 entries by world once
  const t1ByWorld = new Map<FlightWorld, Tier1LandmarkEntry[]>();
  const t2ByWorld = new Map<FlightWorld, Tier2PoiEntry[]>();
  for (const w of FLIGHT_WORLDS) {
    t1ByWorld.set(w, []);
    t2ByWorld.set(w, []);
  }
  for (const entry of TIER1_LANDMARKS) t1ByWorld.get(entry.worldId)?.push(entry);
  for (const entry of TIER2_POIS) t2ByWorld.get(entry.worldId)?.push(entry);

  function renderWorldLists(): void {
    // Tabs & progress summary
    const totalProg = getTotalAtlasProgress(discoveredSet);
    totalProgressVal.textContent = `${totalProg.discovered}/${totalProg.total}`;

    const activeProg = getWorldAtlasProgress(activeWorldId, discoveredSet);
    worldProgressLabel.textContent = `${ATLAS_WORLD_LABELS[activeWorldId]} SECRETS`;
    worldProgressVal.textContent = `${activeProg.discovered}/${activeProg.total}`;

    for (const worldId of FLIGHT_WORLDS) {
      const ref = tabButtons.get(worldId);
      if (!ref) continue;
      const isSelected = worldId === activeWorldId;
      const prog = getWorldAtlasProgress(worldId, discoveredSet);
      ref.btn.classList.toggle('is-active', isSelected);
      ref.btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      ref.ratio.textContent = `${prog.discovered}/${prog.total}`;
      for (let i = 0; i < ref.pips.length; i++) {
        ref.pips[i].classList.toggle('is-found', i < prog.discovered);
      }
    }

    // Tier-1 Landmarks
    const landmarks = t1ByWorld.get(activeWorldId) ?? [];
    t1Count.textContent = `${landmarks.length} CHARTED`;
    const t1Frag = document.createDocumentFragment();
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      const card = el('article', 'fa-entry-card');
      card.dataset.tier = '1';
      card.dataset.entryId = lm.id;

      const main = el('div', 'fa-entry-main');
      main.append(el('div', 'fa-entry-name', lm.name), el('div', 'fa-entry-sub', lm.regionLabel));

      const right = el('div', 'fa-entry-right');
      right.append(
        el('span', 'fa-tag', lm.landmarkTag),
        el('span', 'fa-coords', formatSecretCoords(lm.pos))
      );

      card.append(main, right);
      t1Frag.appendChild(card);
    }
    t1List.replaceChildren(t1Frag);

    // Tier-2 Walkable POIs
    const pois = t2ByWorld.get(activeWorldId) ?? [];
    let spottedHere = 0;
    const t2Frag = document.createDocumentFragment();
    for (let i = 0; i < pois.length; i++) {
      const poi = pois[i];
      const spotted = spottedPoisSet.has(poi.id);
      if (spotted) spottedHere++;

      const card = el('article', 'fa-entry-card');
      card.dataset.tier = '2';
      card.dataset.entryId = poi.id;
      card.dataset.spotted = spotted ? 'true' : 'false';

      const main = el('div', 'fa-entry-main');
      main.append(
        el('div', 'fa-entry-name', poi.name),
        el('div', 'fa-entry-sub', `${poi.regionLabel} · ${formatPoiKind(poi.poiKind)}`)
      );

      const right = el('div', 'fa-entry-right');
      right.append(
        el('span', spotted ? 'fa-tag is-cyan' : 'fa-tag is-muted', spotted ? 'SPOTTED' : 'OPEN'),
        el('span', 'fa-coords', formatSecretCoords(poi.pos))
      );

      card.append(main, right);
      t2Frag.appendChild(card);
    }
    t2Count.textContent = `${spottedHere}/${pois.length} SPOTTED`;
    t2List.replaceChildren(t2Frag);

    // Tier-3 Secrets (STRICT ANTI-SPOILER via toAntiSpoilerSecretCard)
    const secrets = getSecretsForWorld(activeWorldId);
    t3Count.textContent = `${activeProg.discovered}/${activeProg.total} DISCOVERED`;
    const t3Frag = document.createDocumentFragment();

    for (let i = 0; i < secrets.length; i++) {
      const cardData = toAntiSpoilerSecretCard(secrets[i], discoveredSet);
      const card = el(
        'article',
        cardData.discovered ? 'fa-secret-card is-discovered' : 'fa-secret-card is-undiscovered'
      );
      card.dataset.tier = '3';
      card.dataset.discovered = cardData.discovered ? 'true' : 'false';
      card.dataset.tell = cardData.tellKind;

      const tellFrame = el('div', 'fa-tell-frame');
      tellFrame.appendChild(createTellSilhouetteSvg(cardData.tellKind, 'fa-tell-svg'));

      const body = el('div', 'fa-secret-body');
      const head = el('div', 'fa-secret-head');

      const isExpeditionLocked = !extendedTerrain && cardData.band === 'outer_frontier';
      if (isExpeditionLocked) {
        card.dataset.expeditionOnly = 'true';
      }

      if (cardData.discovered) {
        // Discovered secret: reveal full name, region, band, claim mode, and verified coords.
        card.dataset.secretId = cardData.id;
        head.append(
          el('span', 'fa-secret-title', cardData.name),
          el('span', 'fa-tag', 'DISCOVERED')
        );
        const clue = el('p', 'fa-secret-clue', cardData.clue);
        const claimModesText =
          cardData.altClaimModes && cardData.altClaimModes.length > 0
            ? [cardData.claimMode, ...cardData.altClaimModes]
                .filter((mode, idx, arr) => arr.indexOf(mode) === idx)
                .map((mode) => CLAIM_MODE_LABELS[mode])
                .join(' / ')
            : CLAIM_MODE_LABELS[cardData.claimMode];
        const meta = el('div', 'fa-secret-tell-meta');
        meta.append(
          el('span', 'fa-tag is-cyan', TELL_KIND_LABELS[cardData.tellKind]),
          el('span', 'fa-tag is-muted', cardData.band === 'outer_frontier' ? 'OUTER FRONTIER' : 'INNER / MID'),
          el('span', 'fa-tag is-muted', claimModesText),
          el('span', 'fa-coords', `${cardData.regionLabel} · ${formatSecretCoords(cardData.pos)}`)
        );
        if (isExpeditionLocked) {
          meta.append(el('span', 'fa-tag is-muted', 'EXPEDITION ONLY'));
        }
        body.append(head, clue, meta);
      } else {
        // Undiscovered secret: STRICTLY no secret id, name, coordinates, distance, radius, or frequency!
        card.dataset.slot = String(i);
        head.append(
          el('span', 'fa-secret-title', cardData.hintTitle),
          el('span', 'fa-tag is-gold', 'UNDISCOVERED')
        );
        const clue = el('p', 'fa-secret-clue', cardData.clue);
        const meta = el('div', 'fa-secret-tell-meta');
        meta.append(el('span', 'fa-tag is-gold', TELL_KIND_LABELS[cardData.tellKind]));
        if (isExpeditionLocked) {
          meta.append(el('span', 'fa-tag is-muted', 'EXPEDITION ONLY'));
        }
        body.append(head, clue, meta);
      }

      card.append(tellFrame, body);
      t3Frag.appendChild(card);
    }
    t3List.replaceChildren(t3Frag);

    // Parkour Flow Best Times
    const sortedCourses = [...parkourEntries].sort(([a], [b]) => {
      const aMatch = isCourseForWorld(a, activeWorldId) ? 0 : 1;
      const bMatch = isCourseForWorld(b, activeWorldId) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.localeCompare(b);
    });
    pkCount.textContent = `${sortedCourses.length} RECORDED`;
    if (sortedCourses.length === 0) {
      pkList.replaceChildren(el('p', 'fa-empty', 'NO RECORDED RUN'));
    } else {
      const pkFrag = document.createDocumentFragment();
      for (let i = 0; i < sortedCourses.length; i++) {
        const [courseKey, ms] = sortedCourses[i];
        const row = el(
          'div',
          isCourseForWorld(courseKey, activeWorldId)
            ? 'fa-parkour-row is-current-world'
            : 'fa-parkour-row'
        );
        row.dataset.courseId = courseKey;
        row.append(
          el('span', 'fa-parkour-course', formatCourseLabel(courseKey)),
          el('span', 'fa-parkour-time', formatParkourTimeMs(ms))
        );
        pkFrag.appendChild(row);
      }
      pkList.replaceChildren(pkFrag);
    }
  }

  function syncScannerVisibility(): void {
    scannerHudWrap.hidden = !scannerVisible || visible;
  }

  function selectWorldInternal(worldId: FlightWorld, notify: boolean): void {
    if (!FLIGHT_WORLDS.includes(worldId)) return;
    activeWorldId = worldId;
    renderWorldLists();
    if (notify) options.onSelectWorld?.(worldId);
  }

  function closeFromUser(): void {
    if (!visible) return;
    hide();
    options.onClose?.();
  }

  const onCloseClick = (): void => {
    if (destroyed) return;
    closeFromUser();
  };

  const onBackdropClick = (ev: Event): void => {
    if (destroyed || !visible) return;
    if (ev.target === overlay) closeFromUser();
  };

  const onKeyDown = (ev: Event): void => {
    if (destroyed || !visible) return;
    const ke = ev as KeyboardEvent;
    const target = ke.target as HTMLElement | null;
    const tag = target && typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    const key = ke.key;
    const isCloseKey =
      key === 'Escape' ||
      (key === 'F2' && !ke.metaKey && !ke.ctrlKey && !ke.altKey) ||
      ((key === 'm' || key === 'M') && !ke.metaKey && !ke.ctrlKey && !ke.altKey && !isEditable);

    if (isCloseKey) {
      ke.preventDefault();
      ke.stopPropagation();
      closeFromUser();
    }
  };

  closeBtn.addEventListener('click', onCloseClick);
  overlay.addEventListener('click', onBackdropClick);
  keyTarget?.addEventListener('keydown', onKeyDown);

  function show(): void {
    if (destroyed) return;
    visible = true;
    overlay.hidden = false;
    overlay.classList.add('is-visible');
    syncScannerVisibility();
    updateScannerView(atlasScannerView, scannerState, lastSimTimeSec);
    closeBtn.focus();
  }

  function hide(): void {
    if (destroyed) return;
    visible = false;
    overlay.classList.remove('is-visible');
    overlay.hidden = true;
    syncScannerVisibility();
  }

  function toggle(): boolean {
    if (visible) hide();
    else show();
    return visible;
  }

  function updateScanner(output: Readonly<HarmonicScannerOutput>, simTimeSec = lastSimTimeSec): void {
    if (destroyed) return;
    scannerState.active = Boolean(output.active);
    scannerState.signalStrength = safeFinite(output.signalStrength, 0);
    scannerState.bearingCone = output.bearingCone;
    scannerState.pulseRateHz = safeFinite(output.pulseRateHz, 0);
    scannerState.resonanceFreqHz = safeFinite(output.resonanceFreqHz, 0);
    scannerState.tellKind = output.tellKind;
    lastSimTimeSec = safeFinite(simTimeSec, lastSimTimeSec);

    if (!scannerHudWrap.hidden) {
      updateScannerView(hudScannerView, scannerState, lastSimTimeSec);
    }
    if (visible) {
      updateScannerView(atlasScannerView, scannerState, lastSimTimeSec);
    }
  }

  function update(state: FieldAtlasState): void {
    if (destroyed) return;
    if (FLIGHT_WORLDS.includes(state.activeWorldId)) {
      activeWorldId = state.activeWorldId;
    }
    discoveredSet = toValidSecretSet(state.discoveredSecrets);
    spottedPoisSet = toSafeIdSet(state.spottedPois);
    parkourEntries = sanitizeParkourMap(state.parkourBestMs);
    if (state.extended !== undefined) {
      extendedTerrain = Boolean(state.extended);
    }
    if (state.simTimeSec !== undefined) {
      lastSimTimeSec = safeFinite(state.simTimeSec, lastSimTimeSec);
    }
    renderWorldLists();
    if (state.scanner) {
      updateScanner(state.scanner, lastSimTimeSec);
    }
  }

  function setScannerVisible(nextVisible: boolean): void {
    if (destroyed) return;
    scannerVisible = Boolean(nextVisible);
    syncScannerVisibility();
    if (!scannerHudWrap.hidden) {
      updateScannerView(hudScannerView, scannerState, lastSimTimeSec);
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    closeBtn.removeEventListener('click', onCloseClick);
    overlay.removeEventListener('click', onBackdropClick);
    keyTarget?.removeEventListener('keydown', onKeyDown);
    overlay.remove();
    scannerHudWrap.remove();
  }

  // Initial render
  renderWorldLists();
  updateScannerView(hudScannerView, scannerState, 0);
  updateScannerView(atlasScannerView, scannerState, 0);

  return {
    update,
    updateScanner,
    setScannerVisible,
    selectWorld: (worldId: FlightWorld) => selectWorldInternal(worldId, false),
    show,
    hide,
    toggle,
    isVisible: () => visible,
    getSelectedWorld: () => activeWorldId,
    destroy,
  };
}
