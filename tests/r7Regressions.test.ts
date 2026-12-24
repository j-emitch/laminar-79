import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { createChronosDartMount } from '../src/boarding/mountChronosDart';
import { createSolDrifterMount } from '../src/boarding/mountSolDrifter';
import { createStardustMount } from '../src/boarding/mountStardust';
import { createVelvetSaucerMount } from '../src/boarding/mountVelvetSaucer';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { routeAction } from '../src/cockpit/flightInstruments';
import { disposeIkHandStaticCaches, EmbodiedPilotRig } from '../src/cockpit/ikHands';
import {
  createEngravedPlacardTexture,
  disposeCockpitPbrMaps,
  getCockpitPbrMaps,
} from '../src/cockpit/pbrTextures';
import { DirectiveDirector } from '../src/hud/directiveDirector';
import {
  buildHyperRealTerrain,
  disposeEnvironmentStaticCaches,
} from '../src/render/environmentBuilders';
import { FlightHud } from '../src/render/hud';
import { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel, PlasmaSheathAero } from '../src/sim/aero';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { vec3, type Quat, type Vec3 } from '../src/sim/math';
import { getOrbitalDestinations } from '../src/sim/passage';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { AircraftState, CraftTierId, FlowSample, SimSignals } from '../src/sim/types';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';
import { createHoverboardState, stepHoverboardDynamics } from '../src/speeders/hoverboardDynamics';
import { createHoverboardVisual } from '../src/speeders/hoverboardModel';
import { createWindsurfState, stepWindsurfDynamics } from '../src/speeders/windsurfDynamics';
import { createWindsurfVisual } from '../src/speeders/windsurfModel';
import { buildShoreDocksGroup, getWorldLandingDocks } from '../src/surface/shoreDocks';
import { createEmptyWaterSample, sampleWaterSurface } from '../src/surface/waterWaves';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenState,
  type LandingWorldCard,
} from '../src/ui/landingScreen';

function getEncounterById(id: string): EncounterDefinition {
  const enc = ENCOUNTERS.find((e) => e.id === id);
  if (!enc) throw new Error(`Encounter not found: ${id}`);
  return enc;
}

function quatFromEulerYXZ(rx: number, ry: number, rz: number): Quat {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

function createSimForTier(
  tier: CraftTierId,
  encounterId = 'calibration',
  options?: {
    expedition?: boolean;
    pos?: Vec3;
    vel?: Vec3;
    quat?: Quat;
  }
): { sim: FluidSimEngine; enc: EncounterDefinition; signals: SimSignals; craft: AircraftState } {
  const enc = getEncounterById(encounterId);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc,
    encounterId: enc.id,
    expedition: options?.expedition ?? false,
    spawns: [
      {
        id: 'player',
        name: 'Pilot',
        isPlayer: true,
        tier,
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: options?.pos ?? enc.playerSpawnPos,
        vel: options?.vel ?? enc.playerSpawnVel,
        quat: options?.quat,
        autoTrim: true,
      },
    ],
  });
  const signals = sim.step({}, FIXED_DT);
  const craft = sim.getPlayer()!;
  return { sim, enc, signals, craft };
}

function createMockCanvas2DContext() {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: vi.fn(makeGradient),
    createRadialGradient: vi.fn(makeGradient),
    createPattern: vi.fn(() => null),
    setLineDash: vi.fn(),
    getLineDash: vi.fn(() => []),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    setTransform: vi.fn(),
    resetTransform: vi.fn(),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: (w: number, h: number) => ({
      width: Math.max(1, w),
      height: Math.max(1, h),
      data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: Math.max(1, w),
      height: Math.max(1, h),
      data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
    }),
  };
}

function stubCanvasDocument() {
  const ctx = createMockCanvas2DContext();
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 512,
      height: 320,
      style: {},
      getContext: () => ctx,
    }),
  });
  return ctx;
}

interface StubHudEl {
  tagName: string;
  innerHTML: string;
  textContent: string;
  className: string;
  hidden: boolean;
  dataset: Record<string, string>;
  style: Record<string, string> & {
    setProperty(k: string, v: string): void;
    removeProperty(k: string): void;
  };
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
    toggle(name: string, force?: boolean): boolean;
    contains(name: string): boolean;
  };
  children: StubHudEl[];
  appendChild<T extends StubHudEl>(child: T): T;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  querySelector(sel: string): StubHudEl;
  querySelectorAll(sel: string): StubHudEl[];
}

function createStubHudRoot(): { root: StubHudEl; elements: Map<string, StubHudEl> } {
  const elements = new Map<string, StubHudEl>();
  const makeEl = (tag = 'div'): StubHudEl => {
    const attrs = new Map<string, string>();
    const tokens = new Set<string>();
    const styleObj: Record<string, unknown> = {
      display: '',
      color: '',
      background: '',
      borderColor: '',
      boxShadow: '',
      opacity: '',
      width: '',
      left: '',
      transform: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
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
      style: styleObj as unknown as StubHudEl['style'],
      classList: {
        add: (...names: string[]) => names.forEach((n) => n && tokens.add(n)),
        remove: (...names: string[]) => names.forEach((n) => tokens.delete(n)),
        toggle: (name: string, force?: boolean) => {
          const next = force !== undefined ? force : !tokens.has(name);
          if (next) tokens.add(name);
          else tokens.delete(name);
          return next;
        },
        contains: (name: string) => tokens.has(name),
      },
      children: [],
      appendChild<T extends StubHudEl>(child: T): T {
        el.children.push(child);
        return child;
      },
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => {
        attrs.delete(k);
      },
      querySelector: (sel: string) => {
        let found = elements.get(sel);
        if (!found) {
          found = makeEl();
          elements.set(sel, found);
        }
        return found;
      },
      querySelectorAll: () => [],
    };
    return el;
  };
  return { root: makeEl(), elements };
}

function makeFakeJev(): JevTelemetrySnapshot {
  return {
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
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    return next;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

interface FakeKeyEvent {
  key: string;
  target: FakeElement | null;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeNode {}

class FakeElement extends FakeNode {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  classList = new FakeClassList();
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  style: Record<string, unknown> = {
    setProperty(k: string, v: string) {
      this[k] = v;
    },
    removeProperty(k: string) {
      delete this[k];
    },
  };
  private readonly ownerDoc: FakeDocument;

  constructor(tag: string, ownerDoc: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  get classSelectorTokens(): string[] {
    return this.className.split(/\s+/).filter(Boolean);
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'id') this.id = v;
    if (k === 'tabindex') this.tabIndex = Number(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  appendChild<T extends FakeNode>(node: T): T {
    if (node instanceof FakeDocumentFragment) {
      for (const ch of node.children) {
        ch.parentNode = this;
        this.children.push(ch);
      }
      node.children = [];
    } else if (node instanceof FakeElement) {
      node.parentNode = this;
      this.children.push(node);
    }
    return node;
  }
  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') this.appendChild(n);
    }
  }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    for (const ch of this.children) ch.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }
  contains(node: FakeNode | null): boolean {
    let cur: FakeNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur instanceof FakeElement ? cur.parentNode : null;
    }
    return false;
  }
  matches(sel: string): boolean {
    const trimmed = sel.trim();
    const attrMatches = [...trimmed.matchAll(/\[([^\]=]+)="([^"]*)"\]/g)];
    const base = trimmed.replace(/\[[^\]]*\]/g, '');
    if (base.startsWith('#') && this.id !== base.slice(1)) return false;
    else if (base.startsWith('.') && !this.classSelectorTokens.includes(base.slice(1))) return false;
    else if (base && !base.startsWith('#') && !base.startsWith('.')) {
      const m = base.match(/^([a-z0-9-]+)?(?:\.([a-z0-9_-]+))?$/i);
      if (m) {
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        if (m[2] && !this.classSelectorTokens.includes(m[2])) return false;
      }
    }
    for (const am of attrMatches) {
      const key = am[1];
      const expected = am[2];
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        if (this.dataset[camel] !== expected) return false;
      } else if (this.getAttribute(key) !== expected) {
        return false;
      }
    }
    return true;
  }
  closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(sel: string): FakeElement | null {
    for (const ch of this.children) {
      if (ch.matches(sel)) return ch;
      const found = ch.querySelector(sel);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const ch of this.children) {
      if (ch.matches(sel)) out.push(ch);
      out.push(...ch.querySelectorAll(sel));
    }
    return out;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    this.ownerDoc.activeElement = this;
  }
  scrollIntoView(): void {}
  click(): void {
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ target: this, currentTarget: this, preventDefault: () => {}, stopPropagation: () => {} });
    }
  }
}

class FakeDocumentFragment extends FakeNode {
  children: FakeElement[] = [];
  appendChild<T extends FakeNode>(node: T): T {
    if (node instanceof FakeElement) this.children.push(node);
    return node;
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  body: FakeElement;
  private readonly captureListeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly bubbleListeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor() {
    this.body = new FakeElement('body', this);
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return this.createElement(tag);
  }
  createTextNode(_text: string): FakeNode {
    return new FakeNode();
  }
  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment();
  }
  getElementById(id: string): FakeElement | null {
    return this.body.querySelector(`#${id}`);
  }
  addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void {
    const map = capture ? this.captureListeners : this.bubbleListeners;
    const list = map.get(type) ?? [];
    list.push(fn);
    map.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void {
    const map = capture ? this.captureListeners : this.bubbleListeners;
    const list = map.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchKeyDown(key: string, target: FakeElement): FakeKeyEvent {
    const ev: FakeKeyEvent = {
      key,
      target,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        ev.propagationStopped = true;
      },
    };
    for (const fn of this.captureListeners.get('keydown') ?? []) {
      fn(ev);
      if (ev.propagationStopped) return ev;
    }
    let cur: FakeElement | null = target;
    while (cur && !ev.propagationStopped) {
      for (const fn of cur.listeners.get('keydown') ?? []) {
        fn(ev);
        if (ev.propagationStopped) return ev;
      }
      cur = cur.parentNode;
    }
    if (!ev.propagationStopped) {
      for (const fn of this.bubbleListeners.get('keydown') ?? []) {
        fn(ev);
        if (ev.propagationStopped) return ev;
      }
    }
    return ev;
  }
}

function makeLandingState(overrides?: Partial<LandingScreenState>): LandingScreenState {
  const worlds: LandingWorldCard[] = FLIGHT_WORLDS.map((w) => ({
    id: w,
    name: w.toUpperCase(),
    biomeTag: 'ALPINE',
    gravityG: 1.0,
    tempC: 15,
    karmanAltitudeM: 1200,
    charted: false,
    accentColor: '#42ffd2',
  }));
  const crafts: LandingCraftCard[] = [
    {
      id: 'sol_drifter',
      tierNumber: 1,
      codeName: 'SOL-I',
      title: 'MK-I SOL-DRIFTER',
      tagline: 'TRAINER',
      accentColor: '#42ffd2',
      owned: true,
      selected: true,
    },
    {
      id: 'velvet_saucer',
      tierNumber: 2,
      codeName: 'VEL-II',
      title: 'MK-II VELVET',
      tagline: 'COANDA',
      accentColor: '#ff5ca8',
      owned: true,
      selected: false,
    },
    {
      id: 'stardust',
      tierNumber: 3,
      codeName: 'STR-III',
      title: 'MK-III STARDUST',
      tagline: 'PLASMA',
      accentColor: '#ffd166',
      owned: false,
      selected: false,
    },
    {
      id: 'chronos_dart',
      tierNumber: 4,
      codeName: 'CHR-IV',
      title: 'MK-IV CHRONOS',
      tagline: 'HYPER',
      accentColor: '#32d49a',
      owned: false,
      selected: false,
    },
  ];
  return {
    worlds,
    crafts,
    dossier: {
      xp: 0,
      credits: 200,
      discoveredCount: 0,
      totalWorlds: FLIGHT_WORLDS.length,
      cradleRatingG: 1.0,
      peakMach: 0,
      peakG: 1.0,
      bestFlowChain: 0,
      labUnlockActive: false,
      activeWorldId: 'calibration',
      activeCraftId: 'sol_drifter',
      activeMode: 'expedition' as LandingMode,
    },
    ...overrides,
  };
}

function disposeObjectTree(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.InstancedMesh ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Line
    ) {
      geos.add(obj.geometry);
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) mats.add(m);
    }
  });
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
}

function makeFlowSample(density: number, terrainAgl: number): FlowSample {
  return {
    velocity: vec3(0, 0, 0),
    density,
    turbulence: 0,
    shearProximity: 0,
    shearDeltaU: 0,
    thermalUpdraft: 0,
    wakeUpwash: 0,
    wakeCoreHazard: 0,
    wakeOwnerId: null,
    terrainAgl,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Round 7 regressions', () => {
  it('1. PlasmaSheathAero: trim solvers preserve sculptCooldown and vacuum ring trigger applies 0 N', () => {
    const { sim, craft } = createSimForTier('stardust', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    const aero = new PlasmaSheathAero();
    const aeroState = aero as unknown as { sculptCooldown: number };
    aeroState.sculptCooldown = 0.75;
    craft.controls.signature = 1;
    craft.controls.throttle = 0;
    sim.solveLevelTrim(craft, aero);
    expect(aeroState.sculptCooldown).toBe(0.75);

    // Direct isTrial=true call leaves sculptCooldown=0 unchanged even in dense air
    const flow = new FlowField();
    const denseSample = makeFlowSample(1.225, 260);
    aeroState.sculptCooldown = 0;
    const trialW = aero.computeWrench(craft, flow, denseSample, FIXED_DT, 1.0, 0, true);
    expect(trialW.sculptRingTriggered).toBe(false);
    expect(aeroState.sculptCooldown).toBe(0);

    // In-flight trim path leaves sculptCooldown untouched across sim.step
    const makeKeys = (over?: Partial<import('../src/sim/types').RawKeyState>): import('../src/sim/types').RawKeyState => ({
      pitchUp: false,
      pitchDown: false,
      rollLeft: false,
      rollRight: false,
      yawLeft: false,
      yawRight: false,
      throttleUp: false,
      throttleDown: false,
      signature: false,
      resonanceLock: false,
      fireDisc: false,
      ...over,
    });
    const { sim: simTrim, craft: trimCraft } = createSimForTier('stardust', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    const modelsMap = (simTrim as unknown as { aeroModels: Map<string, { sculptCooldown: number }> })
      .aeroModels;
    const engineAero = modelsMap.get(trimCraft.id)!;
    engineAero.sculptCooldown = 1.1;
    trimCraft.controls.signature = 0;
    simTrim.step({ [trimCraft.id]: makeKeys({ trimUp: true }) }, FIXED_DT);
    // Decremented by exactly one real physics dt (not extra trial evaluations)
    expect(engineAero.sculptCooldown).toBeCloseTo(1.1 - FIXED_DT, 5);

    // Vacuum: rho=0, throttle=0, signature=1 => 0 N ring reaction impulse & sculptRingTriggered === false
    const vacSample = makeFlowSample(0, 2000);
    const vacAero = new PlasmaSheathAero();
    const vacAeroState = vacAero as unknown as { sculptCooldown: number };
    vacAeroState.sculptCooldown = 0;
    craft.controls.throttle = 0;
    craft.controls.signature = 1;
    craft.controls.yaw = 0;
    const vacW = vacAero.computeWrench(craft, flow, vacSample, FIXED_DT, 2.0, 0, false);
    expect(vacW.sculptRingTriggered).toBe(false);
    expect(vacW.poweredWorld.z).toBeCloseTo(0, 6);
    expect(vacAeroState.sculptCooldown).toBe(0);

    // Contrast in dense air: triggers sculpted ring & applies -6500 N impulse along craft forward
    const airAero = new PlasmaSheathAero();
    const airAeroState = airAero as unknown as { sculptCooldown: number };
    airAeroState.sculptCooldown = 0;
    craft.quat = { x: 0, y: 0, z: 0, w: 1 };
    const airW = airAero.computeWrench(craft, flow, denseSample, FIXED_DT, 2.0, 0, false);
    expect(airW.sculptRingTriggered).toBe(true);
    expect(airW.poweredWorld.z).toBeLessThan(-6000);
    expect(airAeroState.sculptCooldown).toBeGreaterThan(0);
  });

  it('2. shockCompression === 0 in Exosphere vacuum (rho = 0) when signature = 1 on chronos_dart', () => {
    const makeKeys = (over?: Partial<import('../src/sim/types').RawKeyState>): import('../src/sim/types').RawKeyState => ({
      pitchUp: false,
      pitchDown: false,
      rollLeft: false,
      rollRight: false,
      yawLeft: false,
      yawRight: false,
      throttleUp: false,
      throttleDown: false,
      signature: false,
      resonanceLock: false,
      fireDisc: false,
      ...over,
    });
    const { sim: vacSim, craft: vacCraft } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -160),
    });
    vacCraft.controls.signature = 1;
    vacSim.step({ [vacCraft.id]: makeKeys({ signature: true }) }, FIXED_DT);
    expect(vacCraft.flowSample?.density ?? 0).toBeLessThanOrEqual(0.005);
    expect(vacCraft.aero.shockCompression).toBe(0);

    const { sim: airSim, craft: airCraft } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -160),
    });
    airCraft.controls.signature = 1;
    airSim.step({ [airCraft.id]: makeKeys({ signature: true }) }, FIXED_DT);
    expect(airCraft.flowSample?.density ?? 0).toBeGreaterThan(0.04);
    expect(airCraft.aero.shockCompression).toBeCloseTo(1, 3);
  });

  it('3. routeAction() reports E/W abort for N/S bearings and off-axis abort for E/W or diagonal bearings', () => {
    let sawNs = 0;
    let sawOffAxis = 0;
    for (const world of FLIGHT_WORLDS) {
      const dests = getOrbitalDestinations(world);
      for (const dest of dests) {
        const { craft } = createSimForTier('sol_drifter', world, { expedition: true });
        const flight = flightOf(craft);
        flight.world = world;
        flight.destination = dest.world;
        flight.targetWorld = dest.world;
        flight.transit = 0.5;
        const msg = routeAction(flight);
        if (Math.abs(Math.sin(dest.bearingRad)) < 0.5) {
          sawNs += 1;
          expect(msg, `${world}->${dest.world}`).toBe('HOLD COURSE • E/W TO ABORT');
        } else {
          sawOffAxis += 1;
          expect(msg, `${world}->${dest.world}`).toBe('HOLD COURSE • TURN OFF-AXIS TO ABORT');
        }

        flight.transit = 0.99;
        expect(routeAction(flight)).toBe('LOWER NOSE TO CROSS');
        flight.transit = 1.0;
        expect(routeAction(flight)).toBe('CROSSING');
      }
    }
    expect(sawNs).toBeGreaterThan(0);
    expect(sawOffAxis).toBeGreaterThan(0);
  });

  it('4. windsurfDynamics accelerates downhill faster than uphill on both land slopes and water swells', () => {
    // Land slope test: find a steep sloped terrain sample with clear normal tilt
    const landEnc = getEncounterById('calibration');
    const landTerrain = new RegionTerrain(landEnc.terrainConfig);
    const calmLandClimate = { ...landEnc.climateConfig, windSpeed: 0 };
    let slopeX = 0;
    let slopeZ = 0;
    let bestTilt = 0;
    let bestNx = 0;
    let bestNz = 0;
    for (let x = -400; x <= 400; x += 25) {
      for (let z = -400; z <= 400; z += 25) {
        const h = landTerrain.heightAt(x, z);
        if (h <= landEnc.climateConfig.waterLevel + 4) continue;
        const nOut = landTerrain.normalAt(x, z);
        const tilt = Math.hypot(nOut.x, nOut.z);
        if (tilt > bestTilt && tilt < 0.55) {
          bestTilt = tilt;
          bestNx = nOut.x;
          bestNz = nOut.z;
          slopeX = x;
          slopeZ = z;
        }
      }
    }
    expect(bestTilt).toBeGreaterThan(0.12);
    const landY = landTerrain.heightAt(slopeX, slopeZ);
    // Forward direction in windsurfDynamics is (-sin(heading), -cos(heading))
    const downhillHeading = Math.atan2(-bestNx, -bestNz);
    const uphillHeading = downhillHeading + Math.PI;
    const stepLand = (headingRad: number) => {
      const ws = createWindsurfState(vec3(slopeX, landY + 0.05, slopeZ), headingRad);
      const fx = -Math.sin(headingRad);
      const fz = -Math.cos(headingRad);
      ws.vel = vec3(fx * 12, 0, fz * 12);
      ws.isOverWater = false;
      ws.active = true;
      stepWindsurfDynamics(
        ws,
        createEmptySpeederControl(),
        {
          biome: landEnc.terrainConfig.biome,
          terrain: landTerrain,
          climate: calmLandClimate,
          docks: [],
          gravityY: landEnc.planetarySystem.surfaceGravity,
        },
        0.02,
        1.0
      );
      return ws.vel.x * fx + ws.vel.z * fz;
    };
    const landDown = stepLand(downhillHeading);
    const landUp = stepLand(uphillHeading);
    expect(landDown, 'land downhill vFwd > uphill vFwd').toBeGreaterThan(landUp);

    // Water swell test: find a steep open-ocean wave face in twin_mirrors
    const oceanEnc = getEncounterById('twin_mirrors');
    const oceanTerrain = new RegionTerrain(oceanEnc.terrainConfig);
    const calmOceanClimate = { ...oceanEnc.climateConfig, windSpeed: 0 };
    const wsSample = createEmptyWaterSample();
    let wx = -400;
    let wz = -1200;
    let bestWaveTilt = 0;
    let wNx = 0;
    let wNz = 0;
    for (let t = 0.2; t <= 4.0; t += 0.2) {
      for (let ox = -500; ox <= -200; ox += 40) {
        sampleWaterSurface(
          oceanEnc.terrainConfig.biome,
          oceanEnc.climateConfig.waterLevel,
          ox,
          -1200,
          t,
          undefined,
          wsSample,
          oceanTerrain
        );
        const tilt = Math.hypot(wsSample.normal.x, wsSample.normal.z);
        if (wsSample.waterY > oceanTerrain.heightAt(ox, -1200) + 5 && tilt > bestWaveTilt) {
          bestWaveTilt = tilt;
          wNx = wsSample.normal.x;
          wNz = wsSample.normal.z;
          wx = ox;
          wz = -1200;
          if (bestWaveTilt > 0.04) break;
        }
      }
      if (bestWaveTilt > 0.04) break;
    }
    expect(bestWaveTilt).toBeGreaterThan(0.02);
    // Find the exact wave time yielding that slope
    let waveTime = 0.2;
    for (let t = 0.2; t <= 4.0; t += 0.2) {
      sampleWaterSurface(
        oceanEnc.terrainConfig.biome,
        oceanEnc.climateConfig.waterLevel,
        wx,
        wz,
        t,
        undefined,
        wsSample,
        oceanTerrain
      );
      if (Math.abs(wsSample.normal.x - wNx) < 1e-6 && Math.abs(wsSample.normal.z - wNz) < 1e-6) {
        waveTime = t;
        break;
      }
    }
    const waveDownHeading = Math.atan2(-wNx, -wNz);
    const waveUpHeading = waveDownHeading + Math.PI;
    const stepWater = (headingRad: number) => {
      const ws = createWindsurfState(vec3(wx, wsSample.waterY, wz), headingRad);
      const fx = -Math.sin(headingRad);
      const fz = -Math.cos(headingRad);
      ws.vel = vec3(fx * 6, 0, fz * 6);
      ws.isOverWater = true;
      ws.foiling = false;
      ws.active = true;
      stepWindsurfDynamics(
        ws,
        createEmptySpeederControl(),
        {
          biome: oceanEnc.terrainConfig.biome,
          terrain: oceanTerrain,
          climate: calmOceanClimate,
          docks: [],
          gravityY: oceanEnc.planetarySystem.surfaceGravity,
        },
        0.02,
        waveTime
      );
      return ws.vel.x * fx + ws.vel.z * fz;
    };
    const waterDown = stepWater(waveDownHeading);
    const waterUp = stepWater(waveUpHeading);
    expect(waterDown, 'water swell downhill vFwd > uphill vFwd').toBeGreaterThan(waterUp);
  });

  it('5. transparent speeder/mount meshes render after water (renderOrder > 1) and shoreDocks padDecalMat is opaque', () => {
    stubCanvasDocument();
    const assertTransparentRenderOrder = (root: THREE.Object3D, label: string) => {
      let checked = 0;
      root.traverse((obj) => {
        if (
          !(
            obj instanceof THREE.Mesh ||
            obj instanceof THREE.InstancedMesh ||
            obj instanceof THREE.Points ||
            obj instanceof THREE.Line
          )
        ) {
          return;
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m.transparent) {
            checked += 1;
            expect(obj.renderOrder, `${label}:${obj.name || obj.type} renderOrder`).toBeGreaterThan(1);
          }
        }
      });
      expect(checked, `${label} must contain transparent meshes to audit`).toBeGreaterThan(0);
    };

    const ws = createWindsurfVisual();
    assertTransparentRenderOrder(ws.group, 'windsurfModel');
    ws.dispose();

    const hb = createHoverboardVisual();
    assertTransparentRenderOrder(hb.group, 'hoverboardModel');
    hb.dispose();

    const mounts = [
      { label: 'mountVelvetSaucer', m: createVelvetSaucerMount() },
      { label: 'mountChronosDart', m: createChronosDartMount() },
      { label: 'mountStardust', m: createStardustMount() },
      { label: 'mountSolDrifter', m: createSolDrifterMount() },
    ];
    for (const entry of mounts) {
      assertTransparentRenderOrder(entry.m.visual.group, entry.label);
      entry.m.visual.dispose();
    }

    const enc = getEncounterById('calibration');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const docks = getWorldLandingDocks(enc.terrainConfig.biome, terrain, enc.climateConfig);
    const dockDisposables: Array<{ dispose(): void }> = [];
    const dockGroup = buildShoreDocksGroup(docks, enc.climateConfig, dockDisposables);
    const padMesh = dockGroup.getObjectByName('shore_dock_pad_markings') as THREE.InstancedMesh | undefined;
    expect(padMesh).toBeDefined();
    expect((padMesh!.material as THREE.MeshStandardMaterial).transparent).toBe(false);
    for (const d of dockDisposables) d.dispose();
  });

  it('6. all 70 POIs across 8 worlds satisfy ocean_rig depth >= 8m, dry observatory rise < 3m, solar span < 8m', () => {
    let totalPois = 0;
    let rigCount = 0;
    let obsCount = 0;
    let solarCount = 0;

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const wl = enc.climateConfig.waterLevel;
      const pois = terrain.placeLandmarksForBiome();
      totalPois += pois.length;

      for (const poi of pois) {
        const centerY = terrain.heightAt(poi.pos.x, poi.pos.z);
        if (poi.kind === 'ocean_rig') {
          rigCount += 1;
          let maxH = -Infinity;
          for (const rad of [0, 12, 24, 35]) {
            const count = rad === 0 ? 1 : 16;
            for (let i = 0; i < count; i++) {
              const ang = (i / count) * Math.PI * 2;
              maxH = Math.max(maxH, terrain.heightAt(poi.pos.x + Math.cos(ang) * rad, poi.pos.z + Math.sin(ang) * rad));
            }
          }
          expect(wl - maxH, `${world}/${poi.id} ocean_rig min depth (r<=35m)`).toBeGreaterThanOrEqual(8.0);
        } else if (poi.kind === 'observatory_dome') {
          obsCount += 1;
          let maxH = -Infinity;
          for (const rad of [0, 10, 20, 30]) {
            const count = rad === 0 ? 1 : 16;
            for (let i = 0; i < count; i++) {
              const ang = (i / count) * Math.PI * 2;
              maxH = Math.max(maxH, terrain.heightAt(poi.pos.x + Math.cos(ang) * rad, poi.pos.z + Math.sin(ang) * rad));
            }
          }
          expect(maxH - centerY, `${world}/${poi.id} observatory maxH-centerY (r<=30m)`).toBeLessThan(3.0);
        } else if (poi.kind === 'solar_array') {
          solarCount += 1;
          let minH = Infinity;
          let maxH = -Infinity;
          for (const rad of [0, 20, 45, 70]) {
            const count = rad === 0 ? 1 : 20;
            for (let i = 0; i < count; i++) {
              const ang = (i / count) * Math.PI * 2;
              const h = terrain.heightAt(poi.pos.x + Math.cos(ang) * rad, poi.pos.z + Math.sin(ang) * rad);
              minH = Math.min(minH, h);
              maxH = Math.max(maxH, h);
            }
          }
          expect(maxH - minH, `${world}/${poi.id} solar_array span (r<=70m)`).toBeLessThan(8.0);
        }
      }
    }

    expect(totalPois).toBe(70);
    expect(rigCount).toBe(7);
    expect(obsCount).toBe(16);
    expect(solarCount).toBe(12);
  });

  it('7. all 4 cockpits preserve PBR maps (<= 145 drawables) and sol_drifter/chronos_dart keep >5mm starboard cuff/hand clearance at pitch=1, roll=1', () => {
    stubCanvasDocument();
    const minPbr: Record<CraftTierId, { pbr: number; rough: number; bump: number }> = {
      sol_drifter: { pbr: 55, rough: 35, bump: 40 },
      velvet_saucer: { pbr: 45, rough: 30, bump: 35 },
      stardust: { pbr: 50, rough: 35, bump: 38 },
      chronos_dart: { pbr: 60, rough: 28, bump: 42 },
    };

    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      let drawables = 0;
      let pbrMeshes = 0;
      let roughMeshes = 0;
      let bumpMeshes = 0;
      cockpit.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
          drawables += 1;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              if (m.map || m.roughnessMap || m.bumpMap || m.normalMap) pbrMeshes += 1;
              if (m.roughnessMap) roughMeshes += 1;
              if (m.bumpMap) bumpMeshes += 1;
            }
          }
        }
      });
      expect(drawables, `${tier} drawables`).toBeLessThanOrEqual(145);
      expect(pbrMeshes, `${tier} pbrMeshes`).toBeGreaterThanOrEqual(minPbr[tier].pbr);
      expect(roughMeshes, `${tier} roughMeshes`).toBeGreaterThanOrEqual(minPbr[tier].rough);
      expect(bumpMeshes, `${tier} bumpMeshes`).toBeGreaterThanOrEqual(minPbr[tier].bump);

      if (tier === 'sol_drifter' || tier === 'chronos_dart') {
        const { enc, signals, craft } = createSimForTier(tier, 'calibration');
        craft.controls.pitch = 1;
        craft.controls.roll = 1;
        for (let i = 0; i < 40; i++) {
          cockpit.update(craft, signals, 0.05, enc.climateConfig);
        }
        cockpit.root.updateMatrixWorld(true);

        // Locate starboard console inboard lip bounding box from the real built cockpit mesh.
        // Starboard consoleGroup sits at (+consoleX, -0.345, -0.43) with rotation (0.06, -0.14, 0.44).
        const consoleX = tier === 'sol_drifter' ? 0.624 : 0.59;
        const leftConsoleX = tier === 'sol_drifter' ? 0.674 : 0.664;
        // Verify the built merged walnutVeneer mesh reflects both starboard and port consoleX shifts outboard
        let sawShiftedWalnut = false;
        cockpit.root.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mat = obj.material;
          if (
            mat instanceof THREE.MeshStandardMaterial &&
            mat.map &&
            obj.geometry.getAttribute('position')
          ) {
            const box = new THREE.Box3().setFromObject(obj);
            if (
              box.min.x < -(leftConsoleX - 0.06) &&
              box.max.x > consoleX - 0.06 &&
              box.min.y > -0.46 &&
              box.max.y < -0.26 &&
              box.max.z < -0.15 &&
              box.min.z > -0.72
            ) {
              sawShiftedWalnut = true;
            }
          }
        });
        expect(sawShiftedWalnut, `${tier} built side console meshes shifted outboard`).toBe(true);

        const consoleGroupMat = new THREE.Matrix4().compose(
          new THREE.Vector3(consoleX, -0.345, -0.43),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0.06, -0.14, 0.44)),
          new THREE.Vector3(1, 1, 1)
        );
        const consoleInv = consoleGroupMat.clone().invert();
        const partBoxes = [
          new THREE.Box3(new THREE.Vector3(-0.074, -0.022, -0.2125), new THREE.Vector3(0.074, 0.022, 0.2125)), // deck
          new THREE.Box3(new THREE.Vector3(-0.074, 0.017, -0.204), new THREE.Vector3(-0.056, 0.029, 0.204)), // walnutStrip
          new THREE.Box3(new THREE.Vector3(-0.078, 0.017, -0.206), new THREE.Vector3(-0.072, 0.031, 0.206)), // innerLip
        ];
        const rigAny = cockpit.pilotRig as unknown as {
          rightArm?: { handGroup: THREE.Group };
        };
        expect(rigAny.rightArm?.handGroup, `${tier} rightArm.handGroup`).toBeDefined();
        const rightGroup = rigAny.rightArm!.handGroup;
        rightGroup.updateMatrixWorld(true);
        const vTmp = new THREE.Vector3();
        let checkedRightMeshes = 0;
        let minClearance = Infinity;
        rightGroup.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const posAttr = obj.geometry.getAttribute('position');
          if (!posAttr) return;
          checkedRightMeshes += 1;
          for (let i = 0; i < posAttr.count; i++) {
            vTmp.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
            vTmp.applyMatrix4(obj.matrixWorld).applyMatrix4(consoleInv);
            for (const b of partBoxes) {
              const dx = Math.max(b.min.x - vTmp.x, 0, vTmp.x - b.max.x);
              const dy = Math.max(b.min.y - vTmp.y, 0, vTmp.y - b.max.y);
              const dz = Math.max(b.min.z - vTmp.z, 0, vTmp.z - b.max.z);
              const inside = dx === 0 && dy === 0 && dz === 0;
              minClearance = Math.min(minClearance, inside ? -0.01 : Math.hypot(dx, dy, dz));
            }
          }
        });
        expect(checkedRightMeshes, `${tier} right handGroup meshes`).toBeGreaterThanOrEqual(2);
        expect(minClearance, `${tier} starboard cuff/hand clearance at pitch=1, roll=1`).toBeGreaterThan(0.005);
      }

      disposeObjectTree(cockpit.root);
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }
    disposeIkHandStaticCaches();
  });

  it('8. disposeCockpitPbrMaps(), disposeEnvironmentStaticCaches(), and DiscoSynthAudio.dispose() clean up and rebuild cleanly', () => {
    stubCanvasDocument();
    // 8a. Cockpit PBR maps dispose & rebuild with fresh UUIDs
    const lib1 = getCockpitPbrMaps();
    const placard1 = createEngravedPlacardTexture({
      title: 'R7',
      subtext: 'TEST',
      width: 128,
      height: 64,
    });
    const uniqueTex1 = new Set<THREE.Texture>();
    const collect = (v: unknown) => {
      if (!v || typeof v !== 'object') return;
      if (v instanceof THREE.Texture) {
        uniqueTex1.add(v);
        return;
      }
      if (v instanceof Map) {
        for (const entry of v.values()) collect(entry);
        return;
      }
      for (const entry of Object.values(v as Record<string, unknown>)) collect(entry);
    };
    collect(lib1);
    uniqueTex1.add(placard1);
    expect(uniqueTex1.size).toBeGreaterThanOrEqual(60);
    const spies = [...uniqueTex1].map((t) => vi.spyOn(t, 'dispose'));
    disposeCockpitPbrMaps();
    for (const s of spies) expect(s).toHaveBeenCalledTimes(1);
    const lib2 = getCockpitPbrMaps();
    expect(lib2.stitchedLeather.map.uuid).not.toBe(lib1.stitchedLeather.map.uuid);
    disposeCockpitPbrMaps();

    // 8b. Environment static cache dispose & rebuild with fresh UUID
    const enc = getEncounterById('calibration');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const disp1: Array<{ dispose(): void }> = [];
    const t1 = buildHyperRealTerrain(terrain, enc.climateConfig, disp1);
    t1.setSunShadow?.(null, new THREE.Matrix4(), false);
    const dummy1 = t1.uniforms.uSunShadowMap.value as THREE.Texture;
    const dummySpy = vi.spyOn(dummy1, 'dispose');
    disposeEnvironmentStaticCaches();
    expect(dummySpy).toHaveBeenCalledTimes(1);
    for (const d of disp1) d.dispose();

    const disp2: Array<{ dispose(): void }> = [];
    const t2 = buildHyperRealTerrain(terrain, enc.climateConfig, disp2);
    t2.setSunShadow?.(null, new THREE.Matrix4(), false);
    const dummy2 = t2.uniforms.uSunShadowMap.value as THREE.Texture;
    expect(dummy2.uuid).not.toBe(dummy1.uuid);
    for (const d of disp2) d.dispose();
    disposeEnvironmentStaticCaches();

    // 8c. DiscoSynthAudio.dispose() stops all scheduled sources, disconnects all nodes, closes ctx, and rebuilds
    const createdSources: Array<{ stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
    const createdNodes: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
    let closedCount = 0;

    const makeParam = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    });
    const makeNode = (extra: Record<string, unknown> = {}) => {
      const node = {
        connect: vi.fn(function (this: unknown, dest: unknown) {
          return dest;
        }),
        disconnect: vi.fn(),
        ...extra,
      };
      createdNodes.push(node);
      return node;
    };

    class MockAudioContext {
      currentTime = 0;
      sampleRate = 48000;
      state: AudioContextState = 'running';
      destination = makeNode();
      resume = vi.fn(async () => {
        this.state = 'running';
      });
      close = vi.fn(async () => {
        closedCount += 1;
        this.state = 'closed';
      });
      createGain() {
        return makeNode({ gain: makeParam() });
      }
      createBiquadFilter() {
        return makeNode({
          type: 'lowpass',
          frequency: makeParam(),
          Q: makeParam(),
          gain: makeParam(),
        });
      }
      createDynamicsCompressor() {
        return makeNode({
          threshold: makeParam(),
          knee: makeParam(),
          ratio: makeParam(),
          attack: makeParam(),
          release: makeParam(),
        });
      }
      createConvolver() {
        return makeNode({ buffer: null, normalize: true });
      }
      createStereoPanner() {
        return makeNode({ pan: makeParam() });
      }
      createBuffer(_channels: number, length: number) {
        const chData = new Float32Array(length);
        return { getChannelData: () => chData, length, sampleRate: 48000, duration: length / 48000 };
      }
      createBufferSource() {
        const stop = vi.fn();
        const disconnect = vi.fn();
        const src = {
          connect: vi.fn(function (this: unknown, dest: unknown) {
            return dest;
          }),
          disconnect,
          buffer: null,
          loop: false,
          playbackRate: makeParam(),
          start: vi.fn(),
          stop,
        };
        createdNodes.push(src);
        createdSources.push({ stop, disconnect });
        return src;
      }
      createOscillator() {
        const stop = vi.fn();
        const disconnect = vi.fn();
        const osc = {
          connect: vi.fn(function (this: unknown, dest: unknown) {
            return dest;
          }),
          disconnect,
          type: 'sine',
          frequency: makeParam(),
          detune: makeParam(),
          start: vi.fn(),
          stop,
        };
        createdNodes.push(osc);
        createdSources.push({ stop, disconnect });
        return osc;
      }
    }

    vi.stubGlobal('window', { AudioContext: MockAudioContext });
    const audio = new DiscoSynthAudio();
    audio.unlock();
    const firstSourceCount = createdSources.length;
    expect(firstSourceCount).toBeGreaterThan(20);
    audio.dispose();
    expect(closedCount).toBe(1);
    for (const s of createdSources) {
      expect(s.stop).toHaveBeenCalled();
      expect(s.disconnect).toHaveBeenCalled();
    }
    for (const n of createdNodes) {
      if (n !== createdNodes[0]) expect(n.disconnect).toHaveBeenCalled();
    }

    // Re-unlock rebuilds fresh sources cleanly
    audio.unlock();
    expect(createdSources.length).toBeGreaterThan(firstSourceCount);
    audio.dispose();
    expect(closedCount).toBe(2);
  });

  it('9. Landing radiogroup isolation, Expedition arrival briefs, HUD TRMR/ALOC motorSteadiness %, and hoverboard hb.roll', () => {
    // 9a. Landing WAI-ARIA radiogroup arrow isolation
    const fakeDoc = new FakeDocument();
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: fakeDoc.addEventListener.bind(fakeDoc),
      removeEventListener: fakeDoc.removeEventListener.bind(fakeDoc),
      requestAnimationFrame: () => 0,
    });
    vi.stubGlobal('Node', FakeNode);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLDialogElement', class {});

    const mount = fakeDoc.createElement('div');
    fakeDoc.body.appendChild(mount);
    const onSelectWorld = vi.fn();
    const onSelectMode = vi.fn();
    const onSelectCraft = vi.fn();
    const onOpenHangar = vi.fn();
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectWorld,
      onSelectMode,
      onSelectCraft,
      onToggleLabUnlock: vi.fn(),
      onOpenHangar,
    });
    ui.update(makeLandingState());
    ui.show();

    const modeStrip = mount.querySelector('.ls-mode-strip')!;
    const modeBtn = modeStrip.querySelectorAll('button')[0];
    modeBtn.focus();
    fakeDoc.dispatchKeyDown('ArrowRight', modeBtn);
    expect(onSelectMode).toHaveBeenCalledTimes(1);
    expect(onSelectWorld).not.toHaveBeenCalled();

    const craftStrip = mount.querySelector('.ls-craft-strip')!;
    const craftBtns = craftStrip.querySelectorAll('button');
    expect(craftBtns.length).toBe(4);
    craftBtns[0].focus();
    fakeDoc.dispatchKeyDown('ArrowRight', craftBtns[0]);
    expect(onSelectCraft).toHaveBeenCalledWith('velvet_saucer');
    expect(onSelectWorld).not.toHaveBeenCalled();
    // Arrowing onto locked craft moves focus without popping Hangar
    fakeDoc.dispatchKeyDown('ArrowRight', fakeDoc.activeElement!);
    expect(fakeDoc.activeElement).toBe(craftBtns[2]);
    expect(onOpenHangar).not.toHaveBeenCalled();
    expect(onSelectWorld).not.toHaveBeenCalled();

    // World strip ArrowRight cycles world AND moves focus to newly selected card
    const firstWorldBtn = mount.querySelector('button[data-world-id="calibration"]')!;
    firstWorldBtn.focus();
    fakeDoc.dispatchKeyDown('ArrowRight', firstWorldBtn);
    expect(onSelectWorld).toHaveBeenCalledTimes(1);
    expect(fakeDoc.activeElement?.dataset.worldId).toBe(onSelectWorld.mock.calls[0][0]);
    ui.destroy();

    // 9b. EXPEDITION_ARRIVAL_BRIEFS via DirectiveDirector across all 8 worlds
    const director = new DirectiveDirector();
    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      director.resetForEncounter({
        encounterId: world,
        title: 'Expedition',
        planetName: enc.title,
        hasOrbitingMoons: true,
        rivalCount: 0,
        calibrationGateCount: 0,
        isExpedition: true,
      });
      const d = director.getSnapshot().directive;
      const combined = `${d.headline} ${d.body} ${d.keyHint} ${d.dockLabel}`;
      expect(combined, `${world} expedition brief`).not.toMatch(/\bskylab\b/i);
      expect(combined, `${world} expedition brief`).not.toMatch(/golden rings/i);
      expect(combined, `${world} expedition brief`).not.toMatch(/\brival\b/i);
    }

    // 9c. HUD TRMR/ALOC displays motorSteadiness % (not stamina %), and hoverboard HUD renders physical hb.roll
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    vi.stubGlobal('document', { createElement: () => createStubHudRoot().root });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals, craft } = createSimForTier('sol_drifter', 'calibration');
    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
    cam.updateMatrixWorld(true);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;

    craft.aero.glocRecovering = false;
    craft.aero.agsmActive = false;
    craft.aero.motorSteadiness = 0.62;
    craft.aero.pilotStamina = 0.91;
    hud.update(sim, fakeRenderer, signals, createDefaultDossier(), makeFakeJev(), 1 / 60);
    expect(elements.get('#hud-agsm-label')!.textContent).toBe('TRMR');
    expect(elements.get('#hud-agsm-val')!.textContent.startsWith('62%')).toBe(true);
    expect(elements.get('#hud-agsm-fill')!.style.width).toBe('62%');

    craft.aero.glocRecovering = true;
    craft.aero.motorSteadiness = 0.41;
    craft.aero.pilotStamina = 0.88;
    hud.update(sim, fakeRenderer, signals, createDefaultDossier(), makeFakeJev(), 1 / 60);
    expect(elements.get('#hud-agsm-label')!.textContent).toBe('ALOC');
    expect(elements.get('#hud-agsm-val')!.textContent.startsWith('41%')).toBe(true);
    expect(elements.get('#hud-agsm-fill')!.style.width).toBe('41%');

    const enc = getEncounterById('grand_harmonic');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const hb = createHoverboardState(vec3(0, terrain.heightAt(0, 0) + 0.85, 0), 0);
    hb.vel = vec3(0, 0, -24);
    const ctrl = createEmptySpeederControl();
    ctrl.forward = true;
    ctrl.right = true;
    for (let i = 0; i < 20; i++) {
      stepHoverboardDynamics(
        hb,
        ctrl,
        {
          biome: enc.terrainConfig.biome,
          terrain,
          climate: enc.climateConfig,
          docks: [],
          gravityY: enc.planetarySystem.surfaceGravity,
        },
        0.02,
        i * 0.02
      );
    }
    expect(Math.abs(hb.roll)).toBeGreaterThan(0.05);
    hud.updateSpeederHud({
      mode: 'hoverboard',
      speedMs: 24,
      surfaceKind: hb.surfaceKind,
      clearanceM: hb.hoverHeightM,
      boostCharge: hb.boostCharge,
      boostLevel: hb.boostLevel,
      carveAngleRad: hb.roll,
      foiling: false,
      trickLabel: '',
      trickCombo: 0,
      trickTimer: 0,
      pureFlowDisabled: false,
      cameraMode: 'chase',
    });
    const expectedDeg = Math.round((hb.roll * 180) / Math.PI);
    expect(elements.get('#hud-speeder-trim-meta')!.textContent).toBe(
      `${expectedDeg > 0 ? '+' : ''}${expectedDeg}°`
    );
  });

  it('10. WorldRenderer.render keeps sunLight transform & shadow matrices frozen on deferred mirror-stagger frames', () => {
    const { sim, signals, craft } = createSimForTier('sol_drifter', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    const sunLight = new THREE.DirectionalLight(0xffffff, 2.0);
    sunLight.position.set(100, 200, 300);
    sunLight.target.position.set(10, 20, 30);
    sunLight.updateMatrixWorld();
    sunLight.target.updateMatrixWorld();
    const existingShadowTex = new THREE.Texture();
    sunLight.shadow.map = { texture: existingShadowTex } as unknown as THREE.WebGLRenderTarget;
    sunLight.shadow.updateMatrices(sunLight);

    interface ShadowCallRecord {
      tex: THREE.Texture | null;
      matrix: number[];
      enabled: boolean;
    }
    const makeShadowSpy = () => {
      const calls: ShadowCallRecord[] = [];
      const setSunShadow = vi.fn(
        (tex: THREE.Texture | null, matrix: THREE.Matrix4, enabled: boolean) => {
          calls.push({ tex, matrix: [...matrix.elements], enabled });
        }
      );
      return { calls, setSunShadow };
    };
    const terrainSpy = makeShadowSpy();
    const waterSpy = makeShadowSpy();
    const biomePropsSpy = makeShadowSpy();
    const scenicSpy = makeShadowSpy();
    const allSpies = [
      { name: 'terrainHandle', spy: terrainSpy },
      { name: 'waterHandle', spy: waterSpy },
      { name: 'biomePropsHandle', spy: biomePropsSpy },
      { name: 'scenicLandmarks', spy: scenicSpy },
    ];

    let capturedInsideComposer: {
      counts: Record<string, number>;
      latestMatrices: Record<string, number[] | null>;
      latestTextures: Record<string, THREE.Texture | null>;
      latestEnabled: Record<string, boolean | null>;
      sunMatrixAtRender: number[];
    } | null = null;

    const noop = () => {};
    const emptyUniforms = { uTime: { value: 0 }, uHeat: { value: 0 } };
    const rendererStub = {
      shadowMap: { needsUpdate: false },
      info: { reset: vi.fn() },
      getPixelRatio: () => 1,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
    };
    const mockSelf = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
    Object.assign(mockSelf, {
      lastPerfNowMs: -1,
      viewportWidth: 1280,
      viewportHeight: 720,
      scratchPlayerPos: new THREE.Vector3(),
      scratchPlayerQuat: new THREE.Quaternion(),
      activeClimate: getEncounterById('calibration').climateConfig,
      activeCockpit: { root: new THREE.Group(), update: noop },
      activeDiscIds: new Set<string>(),
      aeroVisualHints: {},
      aeroVisuals: { update: noop },
      ambientWindProbePos: new THREE.Vector3(),
      ambientWindScratch: { x: 0, y: 0, z: 0 },
      biomePropsHandle: {
        meshes: [],
        update: noop,
        setSunShadow: biomePropsSpy.setSunShadow,
      },
      bloomPass: { strength: 0.24 },
      camera: new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000),
      cloudDeckHandle: null,
      cockpitShadowLayerCam: new THREE.PerspectiveCamera(),
      cockpitSunLight: null,
      cockpitVisible: true,
      composer: {
        render: vi.fn(() => {
          const counts: Record<string, number> = {};
          const latestMatrices: Record<string, number[] | null> = {};
          const latestTextures: Record<string, THREE.Texture | null> = {};
          const latestEnabled: Record<string, boolean | null> = {};
          for (const { name, spy } of allSpies) {
            counts[name] = spy.calls.length;
            const last = spy.calls.length > 0 ? spy.calls[spy.calls.length - 1] : null;
            latestMatrices[name] = last ? last.matrix : null;
            latestTextures[name] = last ? last.tex : null;
            latestEnabled[name] = last ? last.enabled : null;
          }
          capturedInsideComposer = {
            counts,
            latestMatrices,
            latestTextures,
            latestEnabled,
            sunMatrixAtRender: [...sunLight.shadow.matrix.elements],
          };
        }),
      },
      depths: null,
      discInnerGeo: null,
      discInnerMats: [],
      discMats: [],
      discTorusGeo: null,
      discTrailMats: [],
      discVisualPool: [],
      discVisuals: new Map(),
      dynamicGroup: new THREE.Group(),
      extCamActive: true,
      extCamFovDeg: 75,
      extCamHasFov: false,
      extCamLookAt: new THREE.Vector3(0, 260, -10),
      extCamPos: new THREE.Vector3(0, 260, 0),
      extFocusExplicit: false,
      extFocusExplicitAgl: 0,
      extFocusExplicitOverWater: false,
      extFocusExplicitPos: new THREE.Vector3(),
      extFocusExplicitVel: new THREE.Vector3(),
      extFocusVel: new THREE.Vector3(),
      extFocusVelScratch: new THREE.Vector3(),
      frameGovernor: { shadowRefreshEveryNFrames: 1 },
      gateVisuals: new Map(),
      hasPrevExtLookAt: false,
      headInput: {},
      headState: {},
      helmetEnvHints: {},
      helmetVisor: null,
      horizonPlanetVisual: null,
      lastBurstSimTime: 0,
      lastMeasuredDvLongG: 0,
      lastPreparedTargetWorld: null,
      lastRenderedSunShadowMatrix: new THREE.Matrix4(),
      lastScrapeBurstTime: 0,
      lastSlingshotBurstTime: 0,
      lastWaterSplashTime: 0,
      leadInRings: [{ group: { visible: false } }, { group: { visible: false } }],
      lerpVec3Into: (out: THREE.Vector3, _a: Vec3, b: Vec3) => out.set(b.x, b.y, b.z),
      lockBeamLine: { geometry: new THREE.BufferGeometry() },
      lockBeamMat: { opacity: 0, color: new THREE.Color() },
      mirrorCamera: new THREE.PerspectiveCamera(),
      mirrorFrameCounter: 0,
      mirrorHasRendered: true,
      mirrorOuterVisScratch: [],
      mirrorPropVisScratch: [],
      mirrorRT: {},
      orbitingPlanetVisuals: [],
      outerTerrainMeshes: [],
      passageSky: null,
      perfSnapshot: { frameMs: 0 },
      perfectTimingFovPunch: 0,
      playerAnchor: new THREE.Group(),
      prevExtLookAt: new THREE.Vector3(),
      prevHeadSimTime: 0,
      prevHeadVelValid: false,
      prevHeadVelX: 0,
      prevHeadVelY: 0,
      prevHeadVelZ: 0,
      prevTimingGrade: '',
      probeLines: new THREE.Group(),
      radioRxActive: false,
      reentryBowGroup: new THREE.Group(),
      reentryBowLight: { intensity: 0 },
      reentryBowMat: { uniforms: emptyUniforms },
      regions: { prepareTarget: noop },
      renderer: rendererStub,
      ridgeWispUniforms: null,
      rivalVisuals: new Map(),
      scene: new THREE.Scene(),
      scenicLandmarks: {
        group: new THREE.Group(),
        update: noop,
        setSunShadow: scenicSpy.setSunShadow,
      },
      scratchCamFwd: new THREE.Vector3(),
      scratchCamWorldPos: new THREE.Vector3(),
      scratchColorA: new THREE.Color(),
      scratchColorB: new THREE.Color(),
      scratchEntityPos: new THREE.Vector3(),
      scratchEntityQuat: new THREE.Quaternion(),
      scratchFocusPos: new THREE.Vector3(),
      scratchLightRight: new THREE.Vector3(),
      scratchLightUp: new THREE.Vector3(),
      scratchMat4: new THREE.Matrix4(),
      scratchQuatA: new THREE.Quaternion(),
      scratchQuatB: new THREE.Quaternion(),
      scratchShadowTarget: new THREE.Vector3(),
      scratchVecA: new THREE.Vector3(),
      scratchVecB: new THREE.Vector3(),
      shadowDummyMat: new THREE.MeshBasicMaterial(),
      shadowForceRefresh: false,
      shadowFrameCounter: 0,
      shadowScratchRT: {},
      shearMeshes: [],
      skyDome: { update: noop, mesh: { visible: true } },
      skyPhenomena: { update: noop, root: { visible: true } },
      skylabGroup: null,
      slerpQuatInto: (out: THREE.Quaternion, _a: Quat, b: Quat) => out.set(b.x, b.y, b.z, b.w),
      smoothLongAccelG: 0,
      spawnHitBurst: noop,
      starPoints: null,
      sunDir: new THREE.Vector3(0.4, 0.8, 0.3).normalize(),
      sunLight,
      surveyVisual: null,
      targetGlanceYaw: 0,
      targetHeadLookPitch: 0,
      targetHeadLookYaw: 0,
      terrainHandle: {
        mesh: new THREE.Mesh(),
        uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() } },
        update: noop,
        setSunShadow: terrainSpy.setSunShadow,
      },
      thermalDiamondUniforms: null,
      thermalVisuals: [],
      tidalSaddleGroup: null,
      tidalSaddleHasPos: false,
      tidalSaddleProbe: new THREE.Vector3(),
      tidalSaddleRingMat: null,
      tidalSaddleVisOpacity: 0,
      updateHitBursts: noop,
      updateLocalProbeStreamlines: noop,
      updateVortexVisuals: noop,
      updateWingtipCondensation: noop,
      waterHandle: {
        mesh: new THREE.Mesh(),
        uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() } },
        update: noop,
        setSunShadow: waterSpy.setSunShadow,
      },
      waterfallHandle: null,
      weatherParticlesHandle: null,
      worldGroup: new THREE.Group(),
      worldUp: new THREE.Vector3(0, 1, 0),
      xAxis: new THREE.Vector3(1, 0, 0),
      zAxis: new THREE.Vector3(0, 0, 1),
    });

    (mockSelf.frameGovernor as Record<string, unknown>).recordFrame = () => false;
    (mockSelf.frameGovernor as Record<string, unknown>).getPerfSnapshot = noop;

    const beforePos = sunLight.position.clone();
    const beforeTarget = sunLight.target.position.clone();
    const beforeShadowMat = sunLight.shadow.matrix.clone();

    // Frame 1: mirror runs (mirrorFrameCounter === 0), so sun shadow is DEFERRED -> sunLight stays untouched
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.shadowForceRefresh).toBe(true);
    expect(sunLight.shadow.needsUpdate).toBe(false);
    expect(sunLight.position.distanceTo(beforePos)).toBe(0);
    expect(sunLight.target.position.distanceTo(beforeTarget)).toBe(0);
    expect(sunLight.shadow.matrix.elements).toEqual(beforeShadowMat.elements);
    expect(capturedInsideComposer).not.toBeNull();
    const frame1Mat = [...(mockSelf.lastRenderedSunShadowMatrix as THREE.Matrix4).elements];
    for (const { name, spy } of allSpies) {
      // Line 4662 binds previous lastRenderedSunShadowMatrix once per frame; deferred frame skips line 5537 sync
      expect(capturedInsideComposer!.counts[name], `frame 1 deferred ${name}`).toBe(1);
      expect(capturedInsideComposer!.latestMatrices[name], `frame 1 baseline ${name}`).toEqual(
        frame1Mat
      );
      expect(spy.setSunShadow, `frame 1 no post-render sync ${name}`).toHaveBeenCalledTimes(1);
    }

    // Frame 2: active refresh frame with existing shadow.map -> custom shaders MUST receive NEW matrix BEFORE composer.render()
    craft.pos.x += 120;
    (mockSelf.extCamPos as THREE.Vector3).x += 120;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.shadowForceRefresh).toBe(false);
    expect(sunLight.shadow.needsUpdate).toBe(true);
    expect(sunLight.position.distanceTo(beforePos)).toBeGreaterThan(10);
    expect((mockSelf.lastRenderedSunShadowMatrix as THREE.Matrix4).elements).toEqual(
      sunLight.shadow.matrix.elements
    );
    expect(capturedInsideComposer!.sunMatrixAtRender).not.toEqual([...beforeShadowMat.elements]);
    for (const { name, spy } of allSpies) {
      // Line 4662 + line 5537 active pre-composer sync = 2 new calls (total 3)
      expect(capturedInsideComposer!.counts[name], `frame 2 pre-composer ${name}`).toBe(3);
      expect(capturedInsideComposer!.latestTextures[name], `frame 2 tex ${name}`).toBe(
        existingShadowTex
      );
      expect(capturedInsideComposer!.latestEnabled[name], `frame 2 enabled ${name}`).toBe(true);
      expect(capturedInsideComposer!.latestMatrices[name], `frame 2 new matrix ${name}`).toEqual(
        capturedInsideComposer!.sunMatrixAtRender
      );
      expect(capturedInsideComposer!.latestMatrices[name], `frame 2 not stale ${name}`).not.toEqual([
        ...beforeShadowMat.elements,
      ]);
      // No redundant extra setSunShadow post-composer when shadow.map texture is unchanged
      expect(spy.setSunShadow, `frame 2 no post-render duplicate ${name}`).toHaveBeenCalledTimes(3);
    }

    // Frame 3: mirror runs again after craft moved -> sunLight & custom shaders stay locked to Frame 2's matrix
    const frame2Pos = sunLight.position.clone();
    const frame2Target = sunLight.target.position.clone();
    const frame2ShadowMat = sunLight.shadow.matrix.clone();
    craft.pos.x += 250;
    (mockSelf.extCamPos as THREE.Vector3).x += 250;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.shadowForceRefresh).toBe(true);
    expect(sunLight.shadow.needsUpdate).toBe(false);
    expect(sunLight.position.distanceTo(frame2Pos)).toBe(0);
    expect(sunLight.target.position.distanceTo(frame2Target)).toBe(0);
    expect(sunLight.shadow.matrix.elements).toEqual(frame2ShadowMat.elements);
    for (const { name, spy } of allSpies) {
      expect(capturedInsideComposer!.counts[name], `frame 3 deferred ${name}`).toBe(4);
      expect(capturedInsideComposer!.latestMatrices[name], `frame 3 locked matrix ${name}`).toEqual(
        [...frame2ShadowMat.elements]
      );
      expect(spy.setSunShadow, `frame 3 no extra call ${name}`).toHaveBeenCalledTimes(4);
    }

    // Frame 4: second active refresh -> custom shaders receive Frame 4's NEW matrix (not stale Frame 2 matrix) inside composer.render()
    craft.pos.x += 180;
    (mockSelf.extCamPos as THREE.Vector3).x += 180;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.shadowForceRefresh).toBe(false);
    expect(sunLight.shadow.needsUpdate).toBe(true);
    expect(capturedInsideComposer!.sunMatrixAtRender).not.toEqual([...frame2ShadowMat.elements]);
    for (const { name, spy } of allSpies) {
      expect(capturedInsideComposer!.counts[name], `frame 4 pre-composer ${name}`).toBe(6);
      expect(capturedInsideComposer!.latestMatrices[name], `frame 4 new matrix ${name}`).toEqual(
        capturedInsideComposer!.sunMatrixAtRender
      );
      expect(capturedInsideComposer!.latestMatrices[name], `frame 4 not stale ${name}`).not.toEqual([
        ...frame2ShadowMat.elements,
      ]);
      expect(spy.setSunShadow, `frame 4 no post-render duplicate ${name}`).toHaveBeenCalledTimes(6);
    }
  });
});
