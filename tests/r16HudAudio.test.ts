import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { FlightHud, formatWrongModeHint } from '../src/render/hud';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import type { SimSignals } from '../src/sim/types';

const REPO_ROOT = path.resolve(__dirname, '..');

class StubClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

interface StubHudEl {
  tagName: string;
  innerHTML: string;
  textContent: string;
  className: string;
  hidden: boolean;
  dataset: Record<string, string>;
  classList: StubClassList;
  style: CSSStyleDeclaration & Record<string, unknown>;
  children: StubHudEl[];
  appendChild<T extends StubHudEl>(child: T): T;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  querySelector(sel: string): StubHudEl;
  querySelectorAll(sel: string): StubHudEl[];
}

function createStubHudRoot(): {
  root: StubHudEl;
  elements: Map<string, StubHudEl>;
  setPropertySpy: ReturnType<typeof vi.fn>;
} {
  const elements = new Map<string, StubHudEl>();
  const setPropertySpy = vi.fn();
  const makeEl = (tag = 'div', trackCssVars = false): StubHudEl => {
    const attrs = new Map<string, string>();
    const styleObj: Record<string, unknown> = {
      display: '',
      color: '',
      textShadow: '',
      background: '',
      borderColor: '',
      boxShadow: '',
      opacity: '',
      width: '',
      left: '',
      transform: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
        if (trackCssVars) setPropertySpy(k, v);
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    };
    const el: StubHudEl = {
      tagName: tag.toUpperCase(),
      innerHTML: '',
      textContent: '',
      className: '',
      hidden: false,
      dataset: {},
      classList: new StubClassList(),
      style: styleObj as unknown as StubHudEl['style'],
      children: [],
      appendChild<T extends StubHudEl>(child: T): T {
        el.children.push(child);
        return child;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      querySelector(sel: string): StubHudEl {
        let found = elements.get(sel);
        if (!found) {
          found = makeEl('div', false);
          elements.set(sel, found);
        }
        return found;
      },
      querySelectorAll(_sel: string): StubHudEl[] {
        return [];
      },
    };
    return el;
  };

  const root = makeEl('div', true);
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag, false),
  });
  return { root, elements, setPropertySpy };
}

function createFakeAudioNode(tag: string, connections: Array<{ from: string; to: unknown }>) {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  return {
    tag,
    type: 'sine',
    buffer: null as unknown,
    Q: param(),
    frequency: param(),
    detune: param(),
    gain: param(),
    pan: param(),
    onended: null as null | (() => void),
    connect: vi.fn((dest: unknown) => {
      connections.push({ from: tag, to: dest });
      return dest;
    }),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

function createFakeAudioContext() {
  const connections: Array<{ from: string; to: unknown }> = [];
  const ctx = {
    state: 'running',
    currentTime: 2.0,
    createBufferSource: vi.fn(() => createFakeAudioNode('bufferSource', connections)),
    createBiquadFilter: vi.fn(() => createFakeAudioNode('biquadFilter', connections)),
    createGain: vi.fn(() => createFakeAudioNode('gain', connections)),
    createOscillator: vi.fn(() => createFakeAudioNode('oscillator', connections)),
    createStereoPanner: vi.fn(() => createFakeAudioNode('stereoPanner', connections)),
  };
  return { ctx, connections };
}

function createCalibrationSim(): { sim: FluidSimEngine; signals: SimSignals } {
  const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc,
    encounterId: enc.id,
    expedition: true,
    spawns: [
      {
        id: 'player',
        name: 'Pilot',
        isPlayer: true,
        tier: 'chronos_dart',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: 0, y: 1450, z: 0 },
        vel: { x: 0, y: 0, z: -85 },
        autoTrim: true,
      },
    ],
  });
  return { sim, signals: sim.step({}, FIXED_DT) };
}

function makeFakeRenderer(fov = 86): WorldRenderer {
  const cam = new THREE.PerspectiveCamera(fov, 1280 / 720, 0.08, 6500);
  cam.position.set(0, 1450, 0);
  cam.updateMatrixWorld(true);
  return {
    camera: cam,
    renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
    projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
  } as unknown as WorldRenderer;
}

const FAKE_JEV: JevTelemetrySnapshot = {
  configured: false,
  mode: 'local_student_fallback',
  model: 'local',
  liveCalls: 0,
  studentGateSaved: 0,
  totalInputTokens: 0,
  estimatedCostUsd: 0,
  lastLatencyMs: 0,
  p95LatencyMs: 0,
  lastError: null,
  latestPolicy: null,
  lastWeatherDirective: '',
};

function relativeLuminance(hex: string): number {
  const h = hex.replace('#', '');
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = toLin(parseInt(h.slice(0, 2), 16));
  const g = toLin(parseInt(h.slice(2, 4), 16));
  const b = toLin(parseInt(h.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R16 mirror-clear HUD scaling, compound mode hints, contrast, toast dismissal & audio parity', () => {
  it('binds alert stack, solo/crew radio, and stage-hero to --hud-alert-top and brightens corr-steep-hot to #ffb0c2', () => {
    const css = fs
      .readFileSync(path.join(REPO_ROOT, 'src/style.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    expect(css).toContain('--hud-alert-top: 31.0%;');

    const baseAlert = css.match(/\.hud-alert-stack\s*\{([^}]*)\}/);
    expect(baseAlert?.[1]).toContain('top: var(--hud-alert-top, 31.0%);');

    const baseRadio = css.match(/(?<!\.crew-flight\s)\.hud-radio\s*\{([^}]*)\}/);
    expect(baseRadio?.[1]).toContain('top: var(--hud-alert-top, 31.0%);');
    expect(baseRadio?.[1]).not.toMatch(/\btop\s*:\s*28%/);

    const heroRule = css.match(/\.hud-directive-banner\.stage-hero\s*\{([^}]*)\}/);
    expect(heroRule?.[1]).toContain('top: var(--hud-alert-top, 31.0%);');

    const crewAlerts = [...css.matchAll(/\.crew-flight\s+\.hud-alert-stack\s*\{([^}]*)\}/g)];
    expect(crewAlerts.length).toBeGreaterThanOrEqual(2);
    for (const m of crewAlerts) {
      expect(m[1]).toContain('top: var(--hud-alert-top, 31.0%);');
    }

    const crewRadios = [...css.matchAll(/\.crew-flight\s+\.hud-radio\s*\{([^}]*)\}/g)];
    expect(crewRadios.length).toBeGreaterThanOrEqual(2);
    for (const m of crewRadios) {
      expect(m[1]).toContain('top: calc(var(--hud-alert-top, 31.0%) + 0.5%);');
    }

    const steepHot = css.match(/\.space-pill--corridor\.corr-steep-hot\s*\{([^}]*)\}/);
    expect(steepHot?.[1]).toContain('color: #ffb0c2;');

    const fgLum = relativeLuminance('#ffb0c2');
    // rgba(38, 8, 16, 0.72) composited over dark backdrop (#202020)
    const bgLum = 0.008;
    const contrast = (fgLum + 0.05) / (bgLum + 0.05);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });

  it('scales --hud-alert-top from 31.0% at cruise to 38.2% under boost/supercruise/Mach with zero thrash', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, setPropertySpy } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals } = createCalibrationSim();
    const craft = sim.getPlayer()!;
    const dossier = createDefaultDossier();

    // Cruise: FOV <= 89° stays at 31.0% with zero redundant setProperty writes
    craft.aero.airspeed = 85;
    craft.aero.boostLevel = 0;
    craft.aero.boostActive = false;
    craft.aero.soarBoostPulse = 0;
    craft.aero.slingshotPulse = 0;
    craft.aero.whipCarvePulse = 0;
    craft.aero.karmanFraction = 0.05;
    craft.aero.flowChainRank = 0;
    craft.aero.atmosphereLayer = 'TROPOSPHERE';
    craft.aero.machNumber = 0.25;
    const cruiseRenderer = makeFakeRenderer(86);
    const cruiseSignals = { ...signals, playerBoostLevel: 0, playerSlingshotPulse: 0, playerLocalG: 1.0 };

    hud.update(sim, cruiseRenderer, cruiseSignals, dossier, FAKE_JEV, FIXED_DT);
    hud.update(sim, cruiseRenderer, cruiseSignals, dossier, FAKE_JEV, FIXED_DT);
    expect(setPropertySpy).not.toHaveBeenCalled();

    // Full boost / supercruise: reaches 38.2% (>15px clear of Sol 36.0%, >35px clear of Chronos 32.4% at 720p)
    craft.aero.airspeed = 240;
    craft.aero.boostLevel = 1.0;
    craft.aero.boostActive = true;
    craft.aero.soarBoostPulse = 0.6;
    craft.aero.karmanFraction = 1.05;
    craft.aero.atmosphereLayer = 'EXOSPHERE';
    const superRenderer = makeFakeRenderer(104);
    const superSignals = { ...signals, playerBoostLevel: 1.0, playerLocalG: 0.0 };

    hud.update(sim, superRenderer, superSignals, dossier, FAKE_JEV, FIXED_DT);
    expect(setPropertySpy).toHaveBeenCalledTimes(1);
    expect(setPropertySpy).toHaveBeenLastCalledWith('--hud-alert-top', '38.2%');
    expect(720 * 0.382 - 720 * 0.36).toBeGreaterThan(15);
    expect(720 * 0.382 - 720 * 0.324).toBeGreaterThan(35);

    // Repeating identical supercruise frame does not re-write the CSS property
    hud.update(sim, superRenderer, superSignals, dossier, FAKE_JEV, FIXED_DT);
    expect(setPropertySpy).toHaveBeenCalledTimes(1);

    // Verify marker exclusion alertSafeY tracks lastAlertTopPct (38.2 + 5.5 = 43.7%;
    // hero 38.2 + 17.5 = 55.7% + full topExtent 14 = 415 > glareshield 393.3 -> lateral clearance past 0.80*w)
    const internal = hud as unknown as {
      lastAlertTopPct: number;
      lastDirVis: boolean;
      lastDirStage: string;
      lastDirCat: string;
      lastDirSuppressed: boolean;
      isAlertStackVisible: () => boolean;
      applyMarkerExclusionZones: (
        m: { x: number; y: number; halfW: number; topExtent: number; botExtent: number },
        w: number,
        h: number,
        baseMirrorY: number
      ) => void;
    };
    expect(internal.lastAlertTopPct).toBe(38.2);
    internal.isAlertStackVisible = () => true;
    internal.lastDirVis = false;
    const marker = { x: 640, y: 200, halfW: 54, topExtent: 14, botExtent: 38 };
    internal.applyMarkerExclusionZones(marker, 1280, 720, 188);
    expect(marker.y).toBe(Math.round(720 * ((38.2 + 5.5) / 100)));

    internal.lastDirVis = true;
    internal.lastDirStage = 'hero';
    internal.lastDirSuppressed = false;
    // The arrival card belongs to the upper-left instruments. A marker at
    // boresight must stay on its bearing as the card appears and recedes.
    internal.lastDirCat = 'WORLD ENTRY';
    const entryMarker = { x: 640, y: 200, halfW: 54, topExtent: 14, botExtent: 38 };
    internal.applyMarkerExclusionZones(entryMarker, 1280, 720, 188);
    expect(entryMarker).toEqual(marker);
    const behindCard = { ...entryMarker, x: 370, y: 110 };
    internal.applyMarkerExclusionZones(behindCard, 1280, 720, 188);
    expect(behindCard.y - behindCard.topExtent).toBeGreaterThanOrEqual(56 + 56 + 108);

    internal.lastDirCat = 'HAZARD';
    const heroMarker = { x: 640, y: 200, halfW: 54, topExtent: 14, botExtent: 38 };
    internal.applyMarkerExclusionZones(heroMarker, 1280, 720, 188);
    expect(heroMarker.y).toBeCloseTo(720 * 0.54625, 2);
    expect(heroMarker.x - heroMarker.halfW).toBeGreaterThanOrEqual(1280 * 0.80);

    // Leaving cockpit mode resets --hud-alert-top back to 31.0%
    hud.setSpeederModeActive(true);
    expect(setPropertySpy).toHaveBeenLastCalledWith('--hud-alert-top', '31.0%');
    expect(internal.lastAlertTopPct).toBe(31.0);

    // Mach cone cockpit also scales up to 38.2%
    hud.setSpeederModeActive(false);
    craft.aero.airspeed = 310;
    craft.aero.boostLevel = 0.5;
    craft.aero.karmanFraction = 0.25;
    craft.aero.atmosphereLayer = 'STRATOSPHERE';
    craft.aero.machNumber = 1.02;
    const machRenderer = makeFakeRenderer(97);
    const machSignals = { ...signals, playerBoostLevel: 0.5, playerLocalG: 1.0 };
    hud.update(sim, machRenderer, machSignals, dossier, FAKE_JEV, FIXED_DT);
    expect(internal.lastAlertTopPct).toBe(38.2);
    expect(root.style['--hud-alert-top']).toBe('38.2%');
  });

  it('maps compound slash-delimited wrongModeHint strings without raw slash fallback', () => {
    expect(formatWrongModeHint('hoverboard / windsurf')).toBe(
      'RESONANCE DETECTED · SWITCH TO HOVERBOARD [4] / WINDSURF [5]'
    );
    expect(formatWrongModeHint('hoverboard/windsurf', 'on_foot')).toBe(
      'RESONANCE DETECTED · SWITCH TO HOVERBOARD [4] / WINDSURF [5]'
    );
    expect(formatWrongModeHint('on_foot / hoverboard', 'aircraft')).toBe(
      'RESONANCE DETECTED · SWITCH TO ON FOOT [7] / HOVERBOARD [4]'
    );
    expect(formatWrongModeHint('hoverboard /', 'aircraft')).toBe(
      'RESONANCE DETECTED · SWITCH TO HOVERBOARD [4]'
    );
    expect(formatWrongModeHint('hoverboard / hoverboard', 'aircraft')).toBe(
      'RESONANCE DETECTED · SWITCH TO HOVERBOARD [4]'
    );
    expect(formatWrongModeHint('low_pass / submerged', 'aircraft')).toBe(
      'RESONANCE DETECTED · DESCEND FOR LOW PASS (<95M) / DIVE ON FOOT [7]'
    );
  });

  it('clears stale hidden DOM text on mode toggles and restores cleanly on re-entry', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);

    // Seed aircraft scanner label and leave aircraft mode
    hud.updateAircraftScanner(
      { active: true, bearingCone: 'AHEAD', signalStrength: 0.85, pulseRateHz: 2.0, resonanceFreqHz: 142.5, tellKind: null },
      true,
      false
    );
    expect(elements.get('#hud-aircraft-scanner-label')!.textContent).toBe('AHEAD');
    hud.setSpeederModeActive(true);
    expect(elements.get('#hud-aircraft-scanner-label')!.textContent).toBe('');

    // Re-enter aircraft scanner, then clear via Pure Flow
    hud.setSpeederModeActive(false);
    hud.updateAircraftScanner(
      { active: true, bearingCone: 'RIGHT', signalStrength: 0.6, pulseRateHz: 1.5, resonanceFreqHz: 142.5, tellKind: null },
      true,
      false
    );
    expect(elements.get('#hud-aircraft-scanner-label')!.textContent).toBe('RIGHT');
    hud.setPureFlow(true);
    expect(elements.get('#hud-aircraft-scanner-label')!.textContent).toBe('');
    hud.setPureFlow(false);

    // Enter speeder mode, then switch directly to on-foot -> speederHintEl cleared
    hud.updateSpeederHud({
      mode: 'hoverboard',
      speedMs: 24,
      surfaceKind: 'water',
      clearanceM: 1.2,
      boostCharge: 0.8,
      boostLevel: 0.2,
    });
    expect(elements.get('#hud-speeder-hint')!.textContent).toContain('[O] CRAFT');

    hud.updateOnFootHud({
      mode: 'on_foot',
      speedMps: 5,
      surfaceKind: 'snow',
      activeTool: 'scanner',
      toolPrompt: 'SCANNING AHEAD',
    });
    expect(elements.get('#hud-speeder-hint')!.textContent).toBe('');
    expect(elements.get('#hud-onfoot-surface')!.textContent).toBe('SNOW');
    expect(elements.get('#hud-onfoot-tool-prompt')!.textContent).toBe('SCANNING AHEAD');

    // Clearing toolPrompt clears stale hidden text
    hud.updateOnFootHud({
      mode: 'on_foot',
      speedMps: 5,
      surfaceKind: 'snow',
      activeTool: 'none',
      toolPrompt: '',
    });
    expect(elements.get('#hud-onfoot-tool-prompt')!.textContent).toBe('');

    // Re-seed toolPrompt and hide on-foot strip -> both surface and toolPrompt cleared
    hud.updateOnFootHud({
      mode: 'on_foot',
      speedMps: 4,
      surfaceKind: 'rock',
      activeTool: 'rangefinder',
      toolPrompt: 'LOCK 42M',
    });
    hud.updateOnFootHud(null);
    expect(elements.get('#hud-onfoot-tool-prompt')!.textContent).toBe('');
    expect(elements.get('#hud-onfoot-surface')!.textContent).toBe('');

    // Re-entering speeder mode restores speederHintEl properly
    hud.updateSpeederHud({
      mode: 'windsurf',
      speedMs: 18,
      surfaceKind: 'water',
      clearanceM: 0.4,
      boostCharge: 0.9,
      boostLevel: 0,
    });
    expect(elements.get('#hud-speeder-hint')!.textContent).toContain('[O] CRAFT');
  });

  it('dismisses transient camera toasts on tool equip/cycle/scanner/grapple actions in main.ts', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const selectIdx = mainSrc.indexOf("case 'select_tool':");
    const cycleIdx = mainSrc.indexOf("case 'cycle_tool':");
    const scannerIdx = mainSrc.indexOf("case 'toggle_scanner':");
    expect(selectIdx).toBeGreaterThan(-1);
    expect(cycleIdx).toBeGreaterThan(-1);
    expect(scannerIdx).toBeGreaterThan(-1);
    expect(mainSrc.slice(selectIdx, selectIdx + 240)).toContain('clearTransientCameraToast');
    expect(mainSrc.slice(cycleIdx, cycleIdx + 240)).toContain('clearTransientCameraToast');
    expect(mainSrc.slice(scannerIdx, scannerIdx + 280)).toContain('clearTransientCameraToast');

    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    hud.showRadioBark('CAMERA // CHASE ([6] CYCLE · [F3] 1P/3P)', 2.2, false);
    hud.advanceRadioOverlay(0.016, false, false);
    expect(elements.get('#hud-radio-text')!.textContent).toContain('CAMERA // CHASE');
    hud.clearTransientCameraToast();
    expect(elements.get('#hud-radio-text')!.textContent).toBe('');
  });

  it('routes triggerArchThread Doppler whoosh via cabinBus in aircraft and worldAmbienceBus when exterior', () => {
    const runCase = (aircraftActive: boolean, worldBusNull = false, cabinBusNull = false) => {
      const audio = new DiscoSynthAudio();
      const { ctx, connections } = createFakeAudioContext();
      const worldBus = worldBusNull ? null : { id: 'worldAmbienceBus' };
      const cabinBus = cabinBusNull ? null : { id: 'cabinBus' };
      const headsetBus = { id: 'headsetBus' };
      const masterGain = { id: 'masterGain' };
      const internal = audio as unknown as Record<string, unknown>;
      internal.initialized = true;
      internal.ctx = ctx;
      internal.muted = false;
      internal.paused = false;
      internal.aircraftAudioActive = aircraftActive;
      internal.worldAmbienceBus = worldBus;
      internal.cabinBus = cabinBus;
      internal.headsetBus = headsetBus;
      internal.masterGain = masterGain;
      internal.lastArchThreadTime = -1;
      internal.flapHydraulicBuf = {};
      audio.triggerArchThread();
      return { connections, worldBus, cabinBus, headsetBus, masterGain };
    };

    const ext = runCase(false);
    expect(ext.connections.some((c) => c.to === ext.worldBus)).toBe(true);
    expect(ext.connections.some((c) => c.to === ext.cabinBus)).toBe(false);
    expect(ext.connections.some((c) => c.to === ext.headsetBus)).toBe(true);

    const air = runCase(true);
    expect(air.connections.some((c) => c.to === air.cabinBus)).toBe(true);
    expect(air.connections.some((c) => c.to === air.worldBus)).toBe(false);
    expect(air.connections.some((c) => c.to === air.headsetBus)).toBe(true);

    const extFallback = runCase(false, true, false);
    expect(extFallback.connections.some((c) => c.to === extFallback.masterGain)).toBe(true);
    expect(extFallback.connections.some((c) => c.to === extFallback.cabinBus)).toBe(false);

    const airFallback = runCase(true, false, true);
    expect(airFallback.connections.some((c) => c.to === airFallback.masterGain)).toBe(true);
    expect(airFallback.connections.some((c) => c.to === airFallback.worldBus)).toBe(false);
  });
});
