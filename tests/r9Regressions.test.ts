import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { createMountOrchestrator, type MountStartContext } from '../src/boarding/mountOrchestrator';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import { disposeIkHandStaticCaches } from '../src/cockpit/ikHands';
import { disposeCockpitPbrMaps } from '../src/cockpit/pbrTextures';
import { DirectiveDirector, type DirectiveFrameInput } from '../src/hud/directiveDirector';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { ArrivalViews } from '../src/render/arrivalViews';
import { FlightHud } from '../src/render/hud';
import { RegionPreparation } from '../src/render/regionPreparation';
import { sampleRegion, type RegionRequest, type RegionScenery } from '../src/render/regionScenery';
import { createSpeederScene, type SpeederScene } from '../src/render/speederScene';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel } from '../src/sim/aero';
import { computeSpeedOfSound } from '../src/sim/aeroelastic';
import { ClimateField } from '../src/sim/climate';
import { CRAFT_SPECS, CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { smoothstep, vec3, type Vec3 } from '../src/sim/math';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { applyLightingPresetToClimate } from '../src/sim/shadowProbe';
import type {
  AircraftState,
  CraftTierId,
  FlowSample,
  SimSignals,
  TerrainBiomeId,
} from '../src/sim/types';
import { createEmptySurfaceSample, type VehicleMode } from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';
import { buildGroundRampsMesh, getGroundRampsForBiome } from '../src/surface/groundRamps';
import { getWorldLandingDocks } from '../src/surface/shoreDocks';
import { sampleSurfaceMaterial } from '../src/surface/surfacePhysics';
import { createEmptyWaterSample, sampleWaterSurface } from '../src/surface/waterWaves';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenCallbacks,
  type LandingScreenState,
  type LandingWorldCard,
} from '../src/ui/landingScreen';

function getEncounterById(id: string): EncounterDefinition {
  const enc = ENCOUNTERS.find((e) => e.id === id);
  if (!enc) throw new Error(`Encounter not found: ${id}`);
  return enc;
}

function getEncounterByBiome(biome: TerrainBiomeId): EncounterDefinition {
  const enc = ENCOUNTERS.find((e) => e.terrainConfig.biome === biome);
  if (!enc) throw new Error(`Encounter not found for biome: ${biome}`);
  return enc;
}

function createSimForTier(
  tier: CraftTierId,
  encounterId = 'calibration',
  options?: {
    expedition?: boolean;
    pos?: Vec3;
    vel?: Vec3;
    laminarBoundaryPump?: boolean;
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
          laminarBoundaryPump: options?.laminarBoundaryPump ?? false,
        },
        pos: options?.pos ?? enc.playerSpawnPos,
        vel: options?.vel ?? enc.playerSpawnVel,
        autoTrim: true,
      },
    ],
  });
  const signals = sim.step({}, FIXED_DT);
  const craft = sim.getPlayer()!;
  return { sim, enc, signals, craft };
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

function createRecordingCanvas2DContext() {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  const textDraws: Array<{ text: string; fillStyle: string; strokeStyle: string }> = [];
  const rectDraws: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
  const ctx = {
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
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      rectDraws.push({ x, y, w, h, fillStyle: String(ctx.fillStyle) });
    }),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn((text: string) => {
      textDraws.push({
        text: String(text),
        fillStyle: String(ctx.fillStyle),
        strokeStyle: String(ctx.strokeStyle),
      });
    }),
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
    transform: vi.fn<CanvasRenderingContext2D['transform']>(),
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
  return { ctx, textDraws, rectDraws };
}

function stubCanvasDocument() {
  const rec = createRecordingCanvas2DContext();
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 512,
      height: 320,
      style: {},
      getContext: () => rec.ctx,
    }),
  });
  return rec;
}

function createMockAudioContextClass() {
  const makeParam = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const makeNode = (extra: Record<string, unknown> = {}) => ({
    connect: vi.fn(function (this: unknown, dest: unknown) {
      return dest;
    }),
    disconnect: vi.fn(),
    ...extra,
  });

  return class MockAudioContext {
    currentTime = 10;
    sampleRate = 48000;
    state: AudioContextState = 'running';
    destination = makeNode();
    resume = vi.fn(async () => {
      this.state = 'running';
    });
    close = vi.fn(async () => {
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
      return makeNode({
        buffer: null,
        loop: false,
        playbackRate: makeParam(),
        start: vi.fn(),
        stop: vi.fn(),
      });
    }
    createOscillator() {
      return makeNode({
        type: 'sine',
        frequency: makeParam(),
        detune: makeParam(),
        start: vi.fn(),
        stop: vi.fn(),
      });
    }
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
  code: string;
  repeat: boolean;
  target: FakeElement | null;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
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
  innerHTML = '';
  hidden = false;
  disabled = false;
  open = false;
  tabIndex = 0;
  type = '';
  value = '';
  clientWidth = 1280;
  clientHeight = 720;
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
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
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
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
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
    const attrMatches = [...trimmed.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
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
        if (expected === undefined) {
          if (!(camel in this.dataset)) return false;
        } else if (this.dataset[camel] !== expected) {
          return false;
        }
      } else if (expected === undefined) {
        if (!this.hasAttribute(key)) return false;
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
  blur(): void {
    if (this.ownerDoc.activeElement === this) this.ownerDoc.activeElement = null;
  }
  scrollIntoView(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  }
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
  }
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
  documentElement: FakeElement;
  fullscreenElement: FakeElement | null = null;
  pointerLockElement: FakeElement | null = null;
  hidden = false;
  private readonly captureListeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly bubbleListeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor() {
    this.body = new FakeElement('body', this);
    this.documentElement = new FakeElement('html', this);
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
    const walk = (el: FakeElement): FakeElement | null => {
      for (const ch of el.children) {
        if (ch.id === id) return ch;
        const found = walk(ch);
        if (found) return found;
      }
      return null;
    };
    return walk(this.body);
  }
  querySelector(sel: string): FakeElement | null {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel: string): FakeElement[] {
    return this.body.querySelectorAll(sel);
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
  dispatchKeyDown(key: string, target: FakeElement, code = key): FakeKeyEvent {
    const ev: FakeKeyEvent = {
      key,
      code,
      repeat: false,
      target,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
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

interface StubHudEl {
  tagName: string;
  innerHTML: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  dataset: Record<string, string>;
  style: Record<string, unknown>;
  attrs: Map<string, string>;
  classList: FakeClassList;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  querySelector(sel: string): StubHudEl | null;
  querySelectorAll(): StubHudEl[];
  appendChild(ch: unknown): unknown;
  addEventListener(): void;
  removeEventListener(): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

function createStubHudRoot(): { root: StubHudEl; elements: Map<string, StubHudEl> } {
  const elements = new Map<string, StubHudEl>();
  const makeEl = (tag = 'div'): StubHudEl => {
    const attrs = new Map<string, string>();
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
      hidden: false,
      disabled: false,
      dataset: {},
      style: styleObj,
      attrs,
      classList: new FakeClassList(),
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      querySelector(sel: string) {
        let child = elements.get(sel);
        if (!child) {
          child = makeEl();
          if (sel === '#hud-orbital-pill') child.hidden = true;
          elements.set(sel, child);
        }
        return child;
      },
      querySelectorAll() {
        return [];
      },
      appendChild(ch: unknown) {
        return ch;
      },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
      },
    };
    return el;
  };
  return { root: makeEl(), elements };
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
      owned: true,
      selected: false,
    },
    {
      id: 'chronos_dart',
      tierNumber: 4,
      codeName: 'CHR-IV',
      title: 'MK-IV CHRONOS',
      tagline: 'HYPER',
      accentColor: '#32d49a',
      owned: true,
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

interface BoxObb {
  name: string;
  invMatrix: THREE.Matrix4;
  half: THREE.Vector3;
}

interface TorusObstacle {
  name: string;
  invMatrix: THREE.Matrix4;
  majorR: number;
  tubeR: number;
}

function pointToAabbSignedDist(p: THREE.Vector3, b: THREE.Box3): number {
  const dx = Math.max(b.min.x - p.x, 0, p.x - b.max.x);
  const dy = Math.max(b.min.y - p.y, 0, p.y - b.max.y);
  const dz = Math.max(b.min.z - p.z, 0, p.z - b.max.z);
  if (dx === 0 && dy === 0 && dz === 0) {
    const inside = Math.min(
      p.x - b.min.x,
      b.max.x - p.x,
      p.y - b.min.y,
      b.max.y - p.y,
      p.z - b.min.z,
      b.max.z - p.z
    );
    return -inside;
  }
  return Math.hypot(dx, dy, dz);
}

function pointToObbSignedDist(p: THREE.Vector3, obb: BoxObb, tmp: THREE.Vector3): number {
  tmp.copy(p).applyMatrix4(obb.invMatrix);
  const dx = Math.max(-obb.half.x - tmp.x, 0, tmp.x - obb.half.x);
  const dy = Math.max(-obb.half.y - tmp.y, 0, tmp.y - obb.half.y);
  const dz = Math.max(-obb.half.z - tmp.z, 0, tmp.z - obb.half.z);
  if (dx === 0 && dy === 0 && dz === 0) {
    const inside = Math.min(
      tmp.x + obb.half.x,
      obb.half.x - tmp.x,
      tmp.y + obb.half.y,
      obb.half.y - tmp.y,
      tmp.z + obb.half.z,
      obb.half.z - tmp.z
    );
    return -inside;
  }
  return Math.hypot(dx, dy, dz);
}

function pointToTorusSignedDist(p: THREE.Vector3, torus: TorusObstacle, tmp: THREE.Vector3): number {
  tmp.copy(p).applyMatrix4(torus.invMatrix);
  const radial = Math.hypot(tmp.x, tmp.y) - torus.majorR;
  return Math.hypot(radial, tmp.z) - torus.tubeR;
}

function boxCenterSize(
  name: string,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number
): { name: string; box: THREE.Box3 } {
  return {
    name,
    box: new THREE.Box3(
      new THREE.Vector3(cx - sx * 0.5, cy - sy * 0.5, cz - sz * 0.5),
      new THREE.Vector3(cx + sx * 0.5, cy + sy * 0.5, cz + sz * 0.5)
    ),
  };
}

class TestWorker {
  static all: TestWorker[] = [];
  requests: RegionRequest[] = [];
  terminate = vi.fn();
  onmessage?: (event: { data: RegionScenery }) => void;
  onerror?: () => void;
  constructor() {
    TestWorker.all.push(this);
  }
  postMessage(request: RegionRequest) {
    this.requests.push(request);
  }
}

function deliverWorker(worker: TestWorker, index: number): RegionScenery {
  const transfer: Transferable[] = [];
  const result = sampleRegion(worker.requests[index], transfer);
  const data = structuredClone(result, { transfer });
  worker.onmessage?.({ data });
  return data;
}

async function bootHarnessApp(opts?: {
  onStartTransition?: (toMode: VehicleMode, ctx: MountStartContext) => void;
}) {
  vi.resetModules();
  const appDoc = new FakeDocument();
  const makeAppEl = (id: string, tag = 'div') => {
    const el = appDoc.createElement(tag);
    el.id = id;
    appDoc.body.appendChild(el);
    return el;
  };
  const requiredIds = [
    'viewport',
    'hud-root',
    'landing-root',
    'hangar-dialog',
    'debrief-banner',
    'corner-micro-strip',
    'open-hangar-btn',
    'toggle-kneeboard-btn',
    'close-kneeboard-btn',
    'pilot-kneeboard',
    'kneeboard-craft-tag',
    'btn-launch-resume',
    'btn-restart-flight',
    'footer-status',
    'ui-xp',
    'ui-credits',
    'ui-readability',
    'panel-missions',
    'panel-hangar',
    'panel-jev',
    'panel-controls',
  ];
  for (const id of requiredIds) {
    makeAppEl(id, id === 'hangar-dialog' ? 'dialog' : id.includes('btn') ? 'button' : 'div');
  }
  const kb = appDoc.getElementById('pilot-kneeboard')!;
  for (const attr of ['data-pitch-keys', 'data-pitch-down', 'data-pitch-up']) {
    const span = appDoc.createElement('span');
    span.setAttribute(attr, '');
    kb.appendChild(span);
  }
  const dialog = appDoc.getElementById('hangar-dialog')!;
  const mockTab = appDoc.createElement('button');
  mockTab.setAttribute('data-tab', 'missions');
  dialog.appendChild(mockTab);

  // Preserve real #btn-reset-dossier element when panel-jev.innerHTML is assigned
  const panelJev = appDoc.getElementById('panel-jev')!;
  const resetBtn = appDoc.createElement('button');
  resetBtn.id = 'btn-reset-dossier';
  panelJev.appendChild(resetBtn);

  const origCreateEl = appDoc.createElement.bind(appDoc);
  appDoc.createElement = (tag: string) => {
    const el = origCreateEl(tag);
    const origQS = el.querySelector.bind(el);
    el.querySelector = (sel: string) => origQS(sel) ?? origCreateEl('span');
    return el;
  };

  let capturedLandingCbs: LandingScreenCallbacks | null = null;
  let landingVisible = true;
  let lastSim: FluidSimEngine | null = null;
  const triggerArchThread = vi.fn();
  const radioBarks: string[] = [];
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  const rafQueue: Array<(t: number) => void> = [];

  const mockWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '', href: 'http://localhost/' },
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      const list = windowListeners.get(t) ?? [];
      list.push(fn);
      windowListeners.set(t, list);
    },
    removeEventListener: () => {},
    requestAnimationFrame: (cb: (t: number) => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  };
  vi.stubGlobal('document', appDoc);
  vi.stubGlobal('window', mockWindow);
  vi.stubGlobal('localStorage', mockWindow.localStorage);
  vi.stubGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame);
  vi.stubGlobal('Node', FakeNode);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('HTMLSelectElement', class {});
  vi.stubGlobal('HTMLDialogElement', FakeElement);

  const noop = () => {};
  const actualOrchestrator = await vi.importActual<typeof import('../src/boarding/mountOrchestrator')>(
    '../src/boarding/mountOrchestrator'
  );
  vi.doMock('../src/boarding/mountOrchestrator', () => ({
    ...actualOrchestrator,
    createMountOrchestrator: (initialMode?: VehicleMode) => {
      const real = actualOrchestrator.createMountOrchestrator(initialMode);
      const origStart = real.startTransition.bind(real);
      real.startTransition = (toMode: VehicleMode, ctx: MountStartContext) => {
        opts?.onStartTransition?.(toMode, {
          ...ctx,
          craftPos: { ...ctx.craftPos },
          targetPos: { ...ctx.targetPos },
          windDirXZ: ctx.windDirXZ ? { ...ctx.windDirXZ } : undefined,
        });
        return origStart(toMode, ctx);
      };
      return real;
    },
  }));

  vi.doMock('../src/render/worldRenderer', () => ({
    WorldRenderer: class MockWorldRenderer {
      camera = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
      renderer = { domElement: appDoc.createElement('canvas') };
      getExternalMountRoot = () => new THREE.Group();
      setCockpitTier = noop;
      syncEncounterWorld = (sim: FluidSimEngine) => {
        lastSim = sim;
      };
      setCockpitVisible = noop;
      setExternalCameraOverride = noop;
      setExternalCameraPose = noop;
      setHeadLook = noop;
      getHeadLookYaw = () => 0;
      render = noop;
      resize = noop;
      dispose = noop;
      getActiveCockpit = () => null;
      getPerfSnapshot = () => ({ frameMs: 16 });
      raycastCockpit = () => null;
    },
  }));
  vi.doMock('../src/render/hud', () => ({
    FlightHud: class MockFlightHud {
      update = noop;
      updateSpeederHud = noop;
      setSpeederModeActive = noop;
      setPureFlow = noop;
      notifyEncounterLoaded = noop;
      showRadioBark = (text: string) => {
        radioBarks.push(text);
      };
      showRequestedReport = noop;
      isRadioRxActive = () => false;
      cockpitReport = () => null;
      canShowHover = () => false;
      clearRadio = noop;
      dispose = noop;
    },
  }));
  vi.doMock('../src/audio/discoSynth', () => ({
    DiscoSynthAudio: class MockDiscoSynthAudio {
      unlock = noop;
      setPaused = noop;
      setMusicEnabled = noop;
      setMuted = noop;
      isMusicEnabled = () => false;
      isMuted = () => false;
      setAircraftAudioActive = noop;
      setSpeederAudio = noop;
      playMountFoley = noop;
      playPropHit = noop;
      playSpeederTrick = noop;
      playGateAdvance = noop;
      setPlayerThrottle = noop;
      triggerArchThread = triggerArchThread;
      triggerHeadsetRadioSquelch = noop;
      triggerAutoTrimLock = noop;
      triggerKarmanBreakout = noop;
      triggerSkillSequence = noop;
      update = noop;
      playRadioSquelch = noop;
      dispose = noop;
    },
  }));
  vi.doMock('../src/render/speederScene', () => ({
    createSpeederScene: () => ({
      root: new THREE.Group(),
      syncWorld: noop,
      setParkedCraftVisual: noop,
      update: noop,
      resetCamera: noop,
      dispose: noop,
    }),
  }));
  vi.doMock('../src/ui/landingScreen', () => ({
    createLandingScreen: (_el: HTMLElement, cbs: LandingScreenCallbacks) => {
      capturedLandingCbs = cbs;
      return {
        update: noop,
        setTelemetry: noop,
        show: () => {
          landingVisible = true;
        },
        hide: () => {
          landingVisible = false;
        },
        isVisible: () => landingVisible,
        destroy: noop,
      };
    },
  }));
  vi.doMock('../src/ai/jevClient', () => ({
    JevCortexClient: class MockJevClient {
      telemetry = makeFakeJev();
      checkServerStatus = async () => {};
      resetForEncounter = noop;
      getPolicy = () => null;
      tick = noop;
      getSnapshot = () => this.telemetry;
      requestTacticalAdvisory = async () => null;
    },
  }));

  await import('../src/main');
  const dispatchWinKey = (code: string, key = code) => {
    const ev = {
      code,
      key,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: appDoc.body,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    for (const fn of windowListeners.get('keydown') ?? []) fn(ev);
  };
  let tMs = 100;
  const pumpFrames = (count: number, stepMs = 20) => {
    for (let i = 0; i < count; i++) {
      const cb = rafQueue.shift();
      if (!cb) break;
      tMs += stepMs;
      cb(tMs);
    }
  };
  return {
    appDoc,
    getLandingCbs: () => capturedLandingCbs!,
    getLastSim: () => lastSim!,
    triggerArchThread,
    radioBarks,
    dispatchWinKey,
    pumpFrames,
    resetBtn,
  };
}

function findSpeederChildGroups(scene: SpeederScene): {
  windsurfGroup: THREE.Group | null;
  pilotGroup: THREE.Group | null;
  pilotAnchor: THREE.Object3D | null;
} {
  let windsurfGroup: THREE.Group | null = null;
  let pilotGroup: THREE.Group | null = null;
  let pilotAnchor: THREE.Object3D | null = null;
  for (const child of scene.root.children) {
    if (!(child instanceof THREE.Group)) continue;
    if (child.name === 'windsurf-speeder') {
      windsurfGroup = child;
      child.traverse((o) => {
        if (o.name === 'windsurf-pilot-anchor') {
          pilotAnchor = o;
        }
      });
    } else if (
      child.name !== 'speeder_biome_env' &&
      child.name !== 'hoverboard_root' &&
      child.children.length > 0 &&
      !pilotGroup
    ) {
      pilotGroup = child;
    }
  }
  return { windsurfGroup, pilotGroup, pilotAnchor };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('Round 9 regressions', () => {
  it('1. Windsurf mount alignment (sailSide, windward cam, leeward sail, 0 lateral offset), boot deck height, and hoverboard->aircraft elevation parity', async () => {
    const startEvents: Array<{ toMode: VehicleMode; ctx: MountStartContext }> = [];
    const app = await bootHarnessApp({
      onStartTransition: (toMode, ctx) => startEvents.push({ toMode, ctx }),
    });

    // Launch hoverboard on twin_mirrors (ocean world)
    app.getLandingCbs().onLaunch('hoverboard', 'twin_mirrors', 'sol_drifter');
    const sim = app.getLastSim();
    expect(sim.getVehicleMode()).toBe('hoverboard');
    const hb = sim.getHoverboardState();
    const docks = getWorldLandingDocks(sim.terrain.config.biome, sim.terrain, sim.climate.config);
    const surfScratch = createEmptySurfaceSample();
    const expectedSurf = sampleSurfaceMaterial(
      sim.terrain.config.biome,
      sim.terrain,
      sim.climate.config,
      docks,
      hb.pos.x,
      hb.pos.z,
      sim.simTime,
      surfScratch
    );
    const waterDatum = sim.terrain.waterHeightAt(hb.pos.x, hb.pos.z);
    const expectedWind = sampleWaterSurface(
      sim.terrain.config.biome,
      Number.isFinite(waterDatum) && waterDatum > -900 ? waterDatum : sim.climate.config.waterLevel,
      hb.pos.x,
      hb.pos.z,
      sim.simTime,
      undefined,
      createEmptyWaterSample(),
      sim.terrain
    ).windVec;

    // 1a. hoverboard -> windsurf passes live sampleWaterSurface wind & surf.effectiveSurfaceY
    startEvents.length = 0;
    app.dispatchWinKey('Digit5', '5');
    expect(startEvents.length).toBe(1);
    const hbToWs = startEvents[0];
    expect(hbToWs.toMode).toBe('windsurf');
    expect(hbToWs.ctx.targetPos.y).toBeCloseTo(expectedSurf.effectiveSurfaceY, 4);
    expect(hbToWs.ctx.windDirXZ).toBeDefined();
    expect(hbToWs.ctx.windDirXZ!.x).toBeCloseTo(expectedWind.x, 4);
    expect(hbToWs.ctx.windDirXZ!.z).toBeCloseTo(expectedWind.z, 4);

    // 1b. hoverboard -> aircraft uses surf.effectiveSurfaceY (does NOT double-add LAND_HOVER_CLEARANCE_M)
    app.getLandingCbs().onLaunch('hoverboard', 'calibration', 'sol_drifter');
    const calSim = app.getLastSim();
    const calHb = calSim.getHoverboardState();
    calHb.isOverWater = false;
    calHb.hoverHeightM = 1.45;
    calHb.pos.y =
      sampleSurfaceMaterial(
        calSim.terrain.config.biome,
        calSim.terrain,
        calSim.climate.config,
        getWorldLandingDocks(calSim.terrain.config.biome, calSim.terrain, calSim.climate.config),
        calHb.pos.x,
        calHb.pos.z,
        calSim.simTime
      ).effectiveSurfaceY + 1.45;
    const calSurf = sampleSurfaceMaterial(
      calSim.terrain.config.biome,
      calSim.terrain,
      calSim.climate.config,
      getWorldLandingDocks(calSim.terrain.config.biome, calSim.terrain, calSim.climate.config),
      calHb.pos.x,
      calHb.pos.z,
      calSim.simTime
    );
    startEvents.length = 0;
    app.dispatchWinKey('KeyO', 'o');
    expect(startEvents.length).toBe(1);
    expect(startEvents[0].toMode).toBe('aircraft');
    expect(startEvents[0].ctx.targetPos.y).toBeCloseTo(calSurf.effectiveSurfaceY, 4);
    expect(calHb.pos.y - startEvents[0].ctx.targetPos.y).toBeCloseTo(1.45, 3);

    // 1c. Integrated sampleWaterSurface -> MountOrchestrator -> windsurfMount -> speederScene
    //     Verify BOTH sailSide = +1 and -1, camera windward / sail leeward / 0 lateral offset,
    //     and pilot boot height <= 0.12 m from wsDeckTopY (wsScratch.pos.y + 0.095)
    //     for both hoverboard -> windsurf AND aircraft -> windsurf.
    stubCanvasDocument();
    const oceanEnc = getEncounterById('twin_mirrors');
    const oceanTerrain = new RegionTerrain(oceanEnc.terrainConfig);
    const wsSample = createEmptyWaterSample();
    const probeX = -400;
    const probeZ = -1200;
    sampleWaterSurface(
      oceanEnc.terrainConfig.biome,
      oceanEnc.climateConfig.waterLevel,
      probeX,
      probeZ,
      1.0,
      undefined,
      wsSample,
      oceanTerrain
    );
    const windVec = wsSample.windVec;
    const baseYaw = Math.atan2(-windVec.z, windVec.x); // wind arrives from starboard (+1)
    const cases: Array<{ from: 'hoverboard' | 'aircraft'; yaw: number; expectedSide: 1 | -1 }> = [
      { from: 'hoverboard', yaw: baseYaw, expectedSide: 1 },
      { from: 'hoverboard', yaw: baseYaw + Math.PI, expectedSide: -1 },
      { from: 'aircraft', yaw: baseYaw, expectedSide: 1 },
      { from: 'aircraft', yaw: baseYaw + Math.PI, expectedSide: -1 },
    ];
    const anchorWorld = new THREE.Vector3();
    const pilotWorld = new THREE.Vector3();
    const camOut = {
      active: false,
      pos: vec3(0, 0, 0),
      lookAt: vec3(0, 0, 0),
      fovDeg: 64,
    };
    const hbState = createHoverboardState(vec3(probeX, wsSample.waterY, probeZ), 0);
    const wsState = createWindsurfState(vec3(probeX, wsSample.waterY, probeZ), 0);

      for (const tc of cases) {
        const scene = createSpeederScene();
        try {
          scene.syncWorld(oceanEnc.terrainConfig.biome, oceanTerrain, oceanEnc.climateConfig, []);
          const { windsurfGroup, pilotGroup, pilotAnchor } = findSpeederChildGroups(scene);
          expect(windsurfGroup).not.toBeNull();
          expect(pilotGroup).not.toBeNull();
          expect(pilotAnchor).not.toBeNull();

          const orch = createMountOrchestrator(tc.from);
          orch.startTransition('windsurf', {
            craftTier: 'sol_drifter',
            craftPos: vec3(probeX + 4, wsSample.waterY + 1.1, probeZ + 6),
            craftYaw: tc.yaw,
            targetPos: vec3(probeX, wsSample.waterY, probeZ),
            targetYaw: tc.yaw,
            onWater: true,
            windDirXZ: { x: windVec.x, y: 0, z: windVec.z },
          });

          let steps = 0;
          while (orch.state.progress < 0.88 && steps < 120) {
            orch.step(0.02, 1.0 + steps * 0.02);
            steps += 1;
          }
          expect(orch.state.progress).toBeGreaterThanOrEqual(0.65);
          expect(orch.state.sailSide, `${tc.from} yaw=${tc.yaw.toFixed(2)} sailSide`).toBe(tc.expectedSide);

          hbState.active = false;
          wsState.active = false;
          for (let f = 0; f < 10; f++) {
            scene.update(
              {
                mode: 'boarding',
                transition: orch.state,
                parkedCraftPos: orch.state.parkedCraftPos,
                parkedCraftYaw: orch.state.parkedCraftYaw,
                parkedOnWater: true,
                hoverboard: hbState,
                windsurf: wsState,
                hoverDeployAlpha: orch.hoverDeployAlpha,
                windsurfRigRaiseAlpha: orch.windsurfRigRaiseAlpha,
                magFlashPulse: 0,
                tierAccentHex: CRAFT_SPECS.sol_drifter.accentColorHex,
                biome: oceanEnc.terrainConfig.biome,
                terrain: oceanTerrain,
                climate: oceanEnc.climateConfig,
                docks: [],
                cameraMode: 'chase',
                dt: 0.05,
                simTime: 1.0 + f * 0.05,
                agsmActive: false,
              },
              camOut
            );
          }
          scene.root.updateMatrixWorld(true);

          // Verify sailSide matches pilotAnchor lateral sign on windsurfGroup
          const activeSailSide = orch.state.sailSide!;
          const anchorObj = pilotAnchor!;
          expect(Math.sign(anchorObj.position.x)).toBe(activeSailSide);

          // Verify 0 lateral offset between pilot boots and windsurf pilotAnchor
          anchorObj.getWorldPosition(anchorWorld);
          pilotGroup!.getWorldPosition(pilotWorld);
          const lateralDist = Math.hypot(pilotWorld.x - anchorWorld.x, pilotWorld.z - anchorWorld.z);
          expect(lateralDist, `${tc.from} side=${tc.expectedSide} lateral offset`).toBeLessThan(0.02);

          // Verify pilot boots stand within <= 0.12 m of live board deck (wsScratch.pos.y + 0.095)
          const liveDeckTopY = windsurfGroup!.position.y + 0.095;
          expect(
            Math.abs(pilotWorld.y - liveDeckTopY),
            `${tc.from} side=${tc.expectedSide} boot-to-deck height`
          ).toBeLessThanOrEqual(0.12);

          // Verify camera sits on the windward (sailSide) side while sail swings leeward (-0.35 * sailSide)
          const cosY = Math.cos(orch.state.pilotYaw);
          const sinY = Math.sin(orch.state.pilotYaw);
          const camRelRight =
            (orch.state.cameraPos.x - windsurfGroup!.position.x) * cosY +
            (orch.state.cameraPos.z - windsurfGroup!.position.z) * -sinY;
          expect(camRelRight * activeSailSide, `${tc.from} camera windward`).toBeGreaterThan(0);

          let mastRotY: number | null = null;
          windsurfGroup!.traverse((o) => {
            if (o.name === 'windsurf-boom-anchor' && o.parent) mastRotY = o.parent.rotation.y;
          });
          expect(mastRotY).not.toBeNull();
          expect(mastRotY! * activeSailSide, `${tc.from} sail leeward`).toBeLessThan(0);
          orch.dispose();
        } finally {
          scene.dispose();
        }
      }
  });

  it('2. Salt-playa ramp palette uses live saltPlayaMaskAt (alabaster salt vs warm desert sand)', () => {
    stubCanvasDocument();
    const disposables: Array<{ dispose(): void }> = [];
    const sampleRampAvgColor = (
      biome: TerrainBiomeId,
      rampId: string
    ): { mask: number; color: THREE.Color } => {
      const enc = getEncounterByBiome(biome);
      const terrain = new RegionTerrain(enc.terrainConfig);
      const ramps = getGroundRampsForBiome(biome);
      const target = ramps.find((r) => r.id === rampId);
      if (!target) throw new Error(`Missing ramp ${rampId} in ${biome}`);
      const mask = terrain.saltPlayaMaskAt(target.x, target.z);
      const grp = buildGroundRampsMesh(biome, terrain, enc.climateConfig, disposables);
      const surfMesh = grp.getObjectByName(`ground_ramps_surface_${biome}`) as THREE.Mesh;
      expect(surfMesh).toBeInstanceOf(THREE.Mesh);
      const posAttr = surfMesh.geometry.getAttribute('position');
      const colAttr = surfMesh.geometry.getAttribute('color');
      const fx = Math.sin(target.yaw);
      const fz = Math.cos(target.yaw);
      const rx = fz;
      const rz = -fx;
      const halfW = target.width * 0.5 + 2.0;
      const halfL = target.length * 0.5 + 2.0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let i = 0; i < posAttr.count; i++) {
        const dx = posAttr.getX(i) - target.x;
        const dz = posAttr.getZ(i) - target.z;
        const lx = dx * rx + dz * rz;
        const lz = dx * fx + dz * fz;
        if (Math.abs(lx) <= halfW && Math.abs(lz) <= halfL) {
          rSum += colAttr.getX(i);
          gSum += colAttr.getY(i);
          bSum += colAttr.getZ(i);
          count += 1;
        }
      }
      expect(count, `${rampId} matched vertices`).toBeGreaterThan(100);
      return {
        mask,
        color: new THREE.Color(rSum / count, gSum / count, bSum / count),
      };
    };

    try {
      const gaiaPlaya = sampleRampAvgColor('orrery_lab', 'gaia_desert_playa_table');
      const saharaPlaya = sampleRampAvgColor('hyperion_trench', 'sahara_kicker_playa_e');
      const saharaSand = sampleRampAvgColor('hyperion_trench', 'sahara_table_outer_e');

      expect(gaiaPlaya.mask).toBeGreaterThan(0.45);
      expect(saharaPlaya.mask).toBeGreaterThan(0.45);
      expect(saharaSand.mask).toBeLessThanOrEqual(0.45);

      const hsl = { h: 0, s: 0, l: 0 };
      gaiaPlaya.color.getHSL(hsl);
      const gaiaLum = gaiaPlaya.color.r * 0.2126 + gaiaPlaya.color.g * 0.7152 + gaiaPlaya.color.b * 0.0722;
      const gaiaSat = hsl.s;

      saharaPlaya.color.getHSL(hsl);
      const saharaPlayaLum =
        saharaPlaya.color.r * 0.2126 + saharaPlaya.color.g * 0.7152 + saharaPlaya.color.b * 0.0722;
      const saharaPlayaSat = hsl.s;

      saharaSand.color.getHSL(hsl);
      const saharaSandLum =
        saharaSand.color.r * 0.2126 + saharaSand.color.g * 0.7152 + saharaSand.color.b * 0.0722;
      const saharaSandSat = hsl.s;

      // Alabaster salt ramps: pale (high luminance) and low saturation (near-neutral warm white)
      expect(gaiaLum).toBeGreaterThan(0.45);
      expect(gaiaSat).toBeLessThan(0.28);
      expect(saharaPlayaLum).toBeGreaterThan(0.45);
      expect(saharaPlayaSat).toBeLessThan(0.28);

      // Desert sand ramp: warmer & more saturated (and darker) than the salt-playa ramps
      expect(saharaSand.color.r).toBeGreaterThan(saharaSand.color.b * 1.4);
      expect(saharaSandSat).toBeGreaterThan(saharaPlayaSat + 0.1);
      expect(saharaPlayaLum).toBeGreaterThan(saharaSandLum + 0.1);
    } finally {
      for (const d of disposables) d.dispose();
    }
  });

  it('3. Exhaustive 4-tier both-arms EmbodiedPilotRig envelope sweep across controls, throttle & trim', () => {
    stubCanvasDocument();
    const tierBoxes: Record<CraftTierId, Array<{ name: string; box: THREE.Box3 }>> = {
      sol_drifter: [
        boxCenterSize('throttleTrack', -0.326, -0.312, -0.455, 0.092, 0.044, 0.255),
        boxCenterSize('throttleRailL', -0.348, -0.288, -0.455, 0.008, 0.009, 0.228),
        boxCenterSize('throttleRailR', -0.304, -0.288, -0.455, 0.008, 0.009, 0.228),
        boxCenterSize('trimHousing', -0.228, -0.314, -0.462, 0.056, 0.064, 0.145),
      ],
      velvet_saucer: [
        boxCenterSize('t2TrimBase', -0.195, -0.312, -0.49, 0.038, 0.042, 0.095),
      ],
      stardust: [],
      chronos_dart: [
        boxCenterSize('thrConsole', -0.318, -0.312, -0.46, 0.078, 0.044, 0.244),
        boxCenterSize('trimPod', -0.224, -0.318, -0.48, 0.044, 0.042, 0.114),
      ],
    };

    const instMat = new THREE.Matrix4();
    const vTmp = new THREE.Vector3();
    const localTmp = new THREE.Vector3();
    const foreWorldPts: THREE.Vector3[] = [];
    for (let i = 0; i < 17 * 20; i++) foreWorldPts.push(new THREE.Vector3());

    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      cockpit.root.updateMatrixWorld(true);

      // Build exact left/right side console deck OBBs (merged statically by cockpitBuilder)
      const makeConsoleObb = (side: -1 | 1): BoxObb => {
        const consoleX =
          side === 1
            ? tier === 'sol_drifter'
              ? 0.624
              : 0.59
            : tier === 'sol_drifter'
              ? 0.674
              : tier === 'chronos_dart'
                ? 0.664
                : tier === 'stardust'
                  ? 0.59
                  : 0.58;
        const consoleY =
          side === -1 && (tier === 'sol_drifter' || tier === 'chronos_dart') ? -0.385 : -0.345;
        const grp = new THREE.Group();
        grp.position.set(side * consoleX, consoleY, -0.43);
        grp.rotation.set(0.06, -side * 0.14, side * 0.44);
        grp.updateMatrixWorld(true);
        return {
          name: side === -1 ? 'portConsoleDeck' : 'stbdConsoleDeck',
          invMatrix: grp.matrixWorld.clone().invert(),
          half: new THREE.Vector3(0.074, 0.022, 0.2125),
        };
      };
      const leftConsoles: BoxObb[] = [makeConsoleObb(-1)];
      const rightConsoles: BoxObb[] = [makeConsoleObb(1)];

      // Extract real Stardust left/right gyro well rings directly from cockpit.root
      const leftWells: TorusObstacle[] = [];
      const rightWells: TorusObstacle[] = [];
      if (tier === 'stardust') {
        cockpit.root.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh) || !(obj.geometry instanceof THREE.TorusGeometry)) return;
          const { radius, tube } = obj.geometry.parameters;
          if (
            (Math.abs(radius - 0.092) < 1e-4 && Math.abs(tube - 0.0058) < 1e-4) ||
            (Math.abs(radius - 0.072) < 1e-4 && Math.abs(tube - 0.0046) < 1e-4) ||
            (Math.abs(radius - 0.05) < 1e-4 && Math.abs(tube - 0.0038) < 1e-4)
          ) {
            const wp = new THREE.Vector3();
            obj.getWorldPosition(wp);
            const tObs: TorusObstacle = {
              name: `wellRing(${radius.toFixed(3)})`,
              invMatrix: obj.matrixWorld.clone().invert(),
              majorR: radius,
              tubeR: tube,
            };
            if (wp.x < 0) leftWells.push(tObs);
            else rightWells.push(tObs);
          }
        });
        expect(leftWells.length).toBe(3);
        expect(rightWells.length).toBe(3);
      }

      const rigAny = cockpit.pilotRig as unknown as {
        forearmInst: THREE.InstancedMesh;
        leftArm: { handGroup: THREE.Group };
        rightArm: { handGroup: THREE.Group };
      };
      const { enc, signals, craft } = createSimForTier(tier, 'calibration');

      const sampleArmPts = (slot: number, handGroup: THREE.Group) => {
        rigAny.forearmInst.getMatrixAt(slot, instMat);
        instMat.premultiply(rigAny.forearmInst.matrixWorld);
        let idx = 0;
        for (let ia = 0; ia <= 16; ia++) {
          const t = ia / 16;
          const yLocal = -0.5 + t;
          const rad = 0.043 + (0.034 - 0.043) * t;
          for (let ir = 0; ir < 20; ir++) {
            const ang = (ir / 20) * Math.PI * 2;
            foreWorldPts[idx++].set(Math.cos(ang) * rad, yLocal, Math.sin(ang) * rad).applyMatrix4(instMat);
          }
        }
        const handPts: THREE.Vector3[] = [];
        const cuffPts: THREE.Vector3[] = [];
        handGroup.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const isCuff =
            (obj.geometry instanceof THREE.CylinderGeometry &&
              Math.abs(obj.geometry.parameters.radiusTop - 0.0445) < 1e-4) ||
            (obj.geometry instanceof THREE.TorusGeometry &&
              (Math.abs(obj.geometry.parameters.radius - 0.0408) < 1e-4 ||
                Math.abs(obj.geometry.parameters.radius - 0.0445) < 1e-4));
          const posAttr = obj.geometry.getAttribute('position');
          if (!posAttr) return;
          const stride = Math.max(1, Math.floor(posAttr.count / 24));
          for (let i = 0; i < posAttr.count; i += stride) {
            const p = new THREE.Vector3(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(
              obj.matrixWorld
            );
            handPts.push(p);
            if (isCuff) cuffPts.push(p);
          }
        });
        return { foreWorldPts, handPts, cuffPts };
      };

      let maxElbowLY = -Infinity;
      let minLHw = Infinity;
      let minLCons = Infinity;
      let minLWell = Infinity;
      let minRWell = Infinity;
      let minRCons = Infinity;
      let minRCuff = Infinity;
      let worstLabel = '';
      let prevTrimDir = -1;

      const throttleCases: ReadonlyArray<{ thr: number; boost: number }> = [
        { thr: 0, boost: 0 },
        { thr: 0.5, boost: 0 },
        { thr: 1.0, boost: 0 },
        { thr: 1.0, boost: 1.0 },
      ];
      for (const tc of throttleCases) {
        const thr = tc.thr;
        const boost = tc.boost;
        for (const trimDir of [0, 1]) {
          const steps = trimDir !== prevTrimDir ? 40 : 8;
          prevTrimDir = trimDir;
          for (const pitch of [-1, 0, 1]) {
            for (const roll of [-1, 0, 1]) {
              for (const yaw of [-1, 0, 1]) {
                craft.controls.throttle = thr;
                craft.controls.throttleLever = thr;
                craft.controls.trimRateDir = trimDir;
                craft.controls.pitch = pitch;
                craft.controls.roll = roll;
                craft.controls.yaw = yaw;
                craft.aero.boostLevel = boost;
                const warmSteps = pitch === -1 && roll === -1 && yaw === -1 ? steps : 8;
                for (let s = 0; s < warmSteps; s++) {
                  cockpit.update(craft, signals, 0.05, enc.climateConfig);
                }
                cockpit.root.updateMatrixWorld(true);

                // Left elbow position (slot 0 bottom)
                rigAny.forearmInst.getMatrixAt(0, instMat);
                instMat.premultiply(rigAny.forearmInst.matrixWorld);
                vTmp.set(0, -0.5, 0).applyMatrix4(instMat);
                if (vTmp.y > maxElbowLY) maxElbowLY = vTmp.y;

                const left = sampleArmPts(0, rigAny.leftArm.handGroup);
                const poseTag = `t=${thr},b=${boost},tr=${trimDir},p=${pitch},r=${roll},y=${yaw}`;

                for (const pt of left.foreWorldPts) {
                  for (const b of tierBoxes[tier]) {
                    const d = pointToAabbSignedDist(pt, b.box);
                    if (d < minLHw) {
                      minLHw = d;
                      worstLabel = `${tier} L_hw ${b.name} @ ${poseTag}`;
                    }
                  }
                  for (const c of leftConsoles) {
                    const d = pointToObbSignedDist(pt, c, localTmp);
                    if (d < minLCons) minLCons = d;
                  }
                  for (const w of leftWells) {
                    const d = pointToTorusSignedDist(pt, w, localTmp);
                    if (d < minLWell) minLWell = d;
                  }
                }
                for (const pt of left.handPts) {
                  for (const b of tierBoxes[tier]) {
                    const d = pointToAabbSignedDist(pt, b.box);
                    if (d < minLHw) {
                      minLHw = d;
                      worstLabel = `${tier} L_hw(hand) ${b.name} @ ${poseTag}`;
                    }
                  }
                  for (const c of leftConsoles) {
                    const d = pointToObbSignedDist(pt, c, localTmp);
                    if (d < minLCons) minLCons = d;
                  }
                  for (const w of leftWells) {
                    const d = pointToTorusSignedDist(pt, w, localTmp);
                    if (d < minLWell) minLWell = d;
                  }
                }

                const right = sampleArmPts(1, rigAny.rightArm.handGroup);
                if (tier === 'stardust') {
                  for (const pt of right.foreWorldPts) {
                    for (const w of rightWells) {
                      const d = pointToTorusSignedDist(pt, w, localTmp);
                      if (d < minRWell) minRWell = d;
                    }
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCons) minRCons = d;
                    }
                  }
                  for (const pt of right.handPts) {
                    for (const w of rightWells) {
                      const d = pointToTorusSignedDist(pt, w, localTmp);
                      if (d < minRWell) minRWell = d;
                    }
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCons) minRCons = d;
                    }
                  }
                }
                if (tier === 'velvet_saucer') {
                  for (const pt of right.foreWorldPts) {
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCons) minRCons = d;
                    }
                  }
                  for (const pt of right.handPts) {
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCons) minRCons = d;
                    }
                  }
                }
                if (tier === 'sol_drifter' || tier === 'chronos_dart') {
                  for (const pt of right.foreWorldPts) {
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCons) minRCons = d;
                    }
                  }
                  for (const pt of right.cuffPts) {
                    for (const c of rightConsoles) {
                      const d = pointToObbSignedDist(pt, c, localTmp);
                      if (d < minRCuff) minRCuff = d;
                    }
                  }
                }
              }
            }
          }
        }
      }

      expect(maxElbowLY, `${tier} left elbow Y`).toBeLessThanOrEqual(-0.34);
      if (tierBoxes[tier].length > 0) {
        expect(minLHw, `${tier} L_hw (${worstLabel})`).toBeGreaterThanOrEqual(0.0025);
      }
      expect(minLCons, `${tier} L_cons`).toBeGreaterThanOrEqual(0.0025);
      if (tier === 'stardust') {
        expect(minLWell, 'stardust L_well').toBeGreaterThanOrEqual(0.0035);
        expect(minRWell, 'stardust R_well').toBeGreaterThanOrEqual(0.0035);
        expect(minRCons, 'stardust R_cons').toBeGreaterThanOrEqual(0.0035);
      }
      if (tier === 'velvet_saucer') {
        expect(minRCons, 'velvet_saucer R_cons').toBeGreaterThanOrEqual(0.0035);
      }
      if (tier === 'sol_drifter' || tier === 'chronos_dart') {
        expect(minRCons, `${tier} R_cons`).toBeGreaterThanOrEqual(0.0035);
        expect(minRCuff, `${tier} R_cuff`).toBeGreaterThanOrEqual(0.01);
      }

      disposeObjectTree(cockpit.root);
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }
    disposeIkHandStaticCaches();
    disposeCockpitPbrMaps();
  }, 30_000);

  it('4. Real RegionPreparation + ArrivalViews lighting-switch re-staging & Sortie orbital gating', () => {
    // 4a. Real RegionPreparation + ArrivalViews switching golden_hour -> high_noon
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    TestWorker.all = [];
    vi.stubGlobal('Worker', TestWorker);

    const targets: THREE.WebGLRenderTarget[] = [];
    const views = new ArrivalViews(() => {
      const rt = new THREE.WebGLRenderTarget(1, 1);
      targets.push(rt);
      return rt;
    });
    const prep = new RegionPreparation((req, scene) => views.stage(req, scene));
    const resources: Array<{ dispose(): void }> = [];

    const makeReq = (world: FlightWorld, preset: 'golden_hour' | 'high_noon'): RegionRequest => {
      const { terrainConfig, climateConfig } = region(world);
      const climate = new ClimateField(applyLightingPresetToClimate(climateConfig, preset)).config;
      return { world, terrain: terrainConfig, climate };
    };

    try {
      const calGolden = makeReq('calibration', 'golden_hour');
      prep.enter(calGolden, 'golden_hour');
      const w0 = TestWorker.all[0];
      expect(w0.requests.length).toBe(2);
      // Deliver first adjacent world (ready) while leaving second adjacent world pending
      const readyScene = deliverWorker(w0, 0);
      vi.runAllTimers();

      // Switch to high_noon -> ready world re-staged & pending world request updated
      const calNoon = makeReq('calibration', 'high_noon');
      prep.enter(calNoon, 'high_noon');
      vi.runAllTimers();

      // Deliver previously pending world (index 1) after switching to high_noon
      const pendingScene = deliverWorker(w0, 1);
      vi.runAllTimers();

      const readyNoonClimate = makeReq(w0.requests[0].world, 'high_noon').climate;
      const readyAdopted = views.enter(readyScene, readyNoonClimate, resources);
      expect(readyAdopted).toBeDefined();

      // Test prepareTarget golden_hour -> deliver -> prepareTarget high_noon re-stages ready target
      const targetViews = new ArrivalViews(() => {
        const rt = new THREE.WebGLRenderTarget(1, 1);
        targets.push(rt);
        return rt;
      });
      const targetPrep = new RegionPreparation((req, scene) => targetViews.stage(req, scene));
      targetPrep.prepareTarget('twin_mirrors', 'golden_hour');
      const targetWorker = TestWorker.all[TestWorker.all.length - 1];
      const targetScene = deliverWorker(targetWorker, targetWorker.requests.length - 1);
      vi.runAllTimers();
      targetPrep.prepareTarget('twin_mirrors', 'high_noon');
      vi.runAllTimers();
      const targetNoonClimate = makeReq('twin_mirrors', 'high_noon').climate;
      const targetAdopted = targetViews.enter(targetScene, targetNoonClimate, resources);
      expect(targetAdopted).toBeDefined();
      targetPrep.dispose();
      targetViews.dispose();

      // Also verify a previously pending adjacent world is staged with high_noon climate
      expect(pendingScene).toBeDefined();
      const pendingViews = new ArrivalViews(() => {
        const rt = new THREE.WebGLRenderTarget(1, 1);
        targets.push(rt);
        return rt;
      });
      const pendingPrep = new RegionPreparation((req, scene) => pendingViews.stage(req, scene));
      pendingPrep.enter(calGolden, 'golden_hour');
      const w2 = TestWorker.all[TestWorker.all.length - 1];
      pendingPrep.enter(calNoon, 'high_noon');
      const pendingRelitScene = deliverWorker(w2, 1);
      vi.runAllTimers();
      const pendingNoonClimate = makeReq(w2.requests[1].world, 'high_noon').climate;
      const pendingAdopted = pendingViews.enter(pendingRelitScene, pendingNoonClimate, resources);
      expect(pendingAdopted).toBeDefined();
      pendingPrep.dispose();
      pendingViews.dispose();
    } finally {
      prep.dispose();
      views.dispose();
      for (const r of resources) r.dispose();
      for (const rt of targets) rt.dispose();
      vi.useRealTimers();
    }

    // 4b. DirectiveDirector Sortie vs Expedition karman_breakout_climb & borealis_fjord brief
    const makeDirInput = (overrides: Partial<DirectiveFrameInput>): DirectiveFrameInput => ({
      simTime: 2.0,
      encounterId: 'calibration',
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
      throttleLever: 0.7,
      recentThrottleDetent: false,
      boostOverheated: false,
      whipWindowSec: 0,
      recentWhipCarve: false,
      gLoad: 1.0,
      greyoutLevel: 0,
      cerebralPerfusion: 1.0,
      glocActive: false,
      alocRecovery: 0,
      recentGlocWakeUp: false,
      isStalled: false,
      localG: 1.0,
      oberthWindow: 0,
      oberthMultiplier: 1.0,
      tidalSaddle: 0,
      slingshotChain: 0,
      recentSlingshot: false,
      dominantBodyName: 'Aurelia',
      groundEffect: 0,
      soarBoostPulse: 0,
      leewardRotor: 0,
      icingFactor: 0,
      antiIceEnabled: false,
      agl: 600,
      karmanFraction: 0.85,
      reentryHeatFactor: 0,
      isExpedition: false,
      ...overrides,
    });

    const sortieDir = new DirectiveDirector();
    sortieDir.resetForEncounter({
      encounterId: 'calibration',
      title: 'Calibration',
      planetName: 'Aurelia',
      hasOrbitingMoons: false,
      rivalCount: 0,
      calibrationGateCount: 0,
      isExpedition: false,
    });
    const sortieSnap = sortieDir.update(makeDirInput({ isExpedition: false, karmanFraction: 0.85 }), 0.1);
    expect(sortieSnap.insight?.id).not.toBe('karman_breakout_climb');

    const expDir = new DirectiveDirector();
    expDir.resetForEncounter({
      encounterId: 'calibration',
      title: 'Calibration',
      planetName: 'Aurelia',
      hasOrbitingMoons: false,
      rivalCount: 0,
      calibrationGateCount: 0,
      isExpedition: true,
    });
    // Advance past arrival brief cooldown
    let sawKarman = false;
    for (let i = 0; i < 60; i++) {
      const snap = expDir.update(
        makeDirInput({ simTime: 2.0 + i * 0.5, isExpedition: true, karmanFraction: 0.85 }),
        0.5
      );
      if (snap.insight?.id === 'karman_breakout_climb') {
        sawKarman = true;
        break;
      }
    }
    expect(sawKarman).toBe(true);

    // borealis_fjord Sortie brief omits orbital breakout
    const borealisDir = new DirectiveDirector();
    borealisDir.resetForEncounter({
      encounterId: 'borealis_fjord',
      title: 'Borealis Fjord',
      planetName: 'Borealis-9',
      hasOrbitingMoons: false,
      rivalCount: 1,
      calibrationGateCount: 0,
      isExpedition: false,
    });
    const borealisSnap = borealisDir.update(
      makeDirInput({ encounterId: 'borealis_fjord', isExpedition: false, karmanFraction: 0.1 }),
      0.1
    );
    const briefText = `${borealisSnap.directive?.headline ?? ''} ${borealisSnap.directive?.body ?? ''}`;
    expect(briefText.toLowerCase()).not.toContain('orbital breakout');

    // 4c. Sortie HUD hides TROPO • ΔV and KÁRMÁN %, Expedition displays them
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    vi.stubGlobal('document', { createElement: () => createStubHudRoot().root });
    const { root: sortieRoot, elements: sortieEls } = createStubHudRoot();
    const sortieHud = new FlightHud(sortieRoot as unknown as HTMLElement);
    const { sim: sSim, signals: sSig, craft: sCraft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: false,
      pos: vec3(0, 750, 0),
      vel: vec3(0, 10, -110),
    });
    sCraft.aero.karmanFraction = 0.65;
    sCraft.aero.breakoutDeltaVMs = 126;
    sCraft.aero.atmosphereLayer = 'TROPOSPHERE';
    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
    cam.updateMatrixWorld(true);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;

    sortieHud.update(sSim, fakeRenderer, sSig, createDefaultDossier(), makeFakeJev(), 1 / 60);
    expect(sortieEls.get('#hud-orbital-pill')!.hidden).toBe(true);
    expect(sortieEls.get('#hud-orbital-base')!.textContent).not.toContain('KÁRMÁN');
    expect(sortieEls.get('#hud-orbital-tail')!.textContent).not.toContain('ΔV');

    const { root: expRoot, elements: expEls } = createStubHudRoot();
    const expHud = new FlightHud(expRoot as unknown as HTMLElement);
    const { sim: eSim, signals: eSig, craft: eCraft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 750, 0),
      vel: vec3(0, 10, -110),
    });
    eCraft.aero.karmanFraction = 0.65;
    eCraft.aero.breakoutDeltaVMs = 126;
    eCraft.aero.atmosphereLayer = 'TROPOSPHERE';
    expHud.update(eSim, fakeRenderer, eSig, createDefaultDossier(), makeFakeJev(), 1 / 60);
    expect(expEls.get('#hud-orbital-pill')!.hidden).toBe(false);
    expect(expEls.get('#hud-orbital-base')!.textContent).toContain('KÁRMÁN 65%');
    expect(expEls.get('#hud-orbital-tail')!.textContent).toContain('ΔV 126M/S');
  }, 30_000);

  it('5. R1 & R2 checks: frame-0 raw rho machNumber, 4-model thin-air BLC gate, CRT BLC STBY, CWP/CRT VENTURI > 0.18 parity, and discoSynth non-air silence', async () => {
    // 5a. Frame-0 machNumber uses raw rho (smoothstep(0.005, 0.04, rho))
    const calEnc = getEncounterById('calibration');
    const climate = new ClimateField(calEnc.climateConfig);
    const { computeWorldAtmosphereProfile, spaceBlendForWorld, thinClimate } =
      await import('../src/sim/passage');
    const atmoProfile = computeWorldAtmosphereProfile(
      calEnc.planetarySystem ?? {
        seaLevelDensity: 1.225,
        surfaceGravity: 9.80665,
        scaleHeightM: 8500,
      }
    );
    let mesoAlt = 1160;
    let expectedRawRho = 0;
    for (let y = 1000; y <= 1300; y += 5) {
      const s = climate.sample(vec3(0, y, 0), y, false, 0);
      const sp = spaceBlendForWorld(y, atmoProfile);
      if (sp > 0) thinClimate(s, sp);
      if (s.airDensityKgM3 > 0.01 && s.airDensityKgM3 < 0.03) {
        mesoAlt = y;
        expectedRawRho = s.airDensityKgM3;
        break;
      }
    }
    const initSim = new FluidSimEngine(1979);
    initSim.initWorld({
      ...calEnc,
      encounterId: calEnc.id,
      expedition: true,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
            laminarBoundaryPump: false,
          },
          pos: vec3(0, mesoAlt, 0),
          vel: vec3(0, 0, -140),
          autoTrim: false,
        },
      ],
    });
    const initPlayer = initSim.getPlayer()!;
    expect(expectedRawRho).toBeGreaterThan(0.005);
    expect(expectedRawRho).toBeLessThan(0.04);
    const expectedMach =
      (140 / Math.max(100, computeSpeedOfSound(initPlayer.aero.tempC ?? 15))) *
      smoothstep(0.005, 0.04, expectedRawRho);
    expect(expectedMach).toBeGreaterThan(0.02);
    expect(initPlayer.aero.machNumber).toBeCloseTo(expectedMach, 4);

    // 5b. Thin-air aeroGate BLC fade across all 4 AeroModels (rho = 0.002 / 0.0225 / 1.225)
    const flow = new FlowField();
    for (const tier of CRAFT_TIER_IDS) {
      const deltas: number[] = [];
      for (const rho of [0.002, 0.0225, 1.225]) {
        const sample = makeFlowSample(rho, 250);
        const aeroOff = createAeroModel(tier);
        const aeroOn = createAeroModel(tier);
        const { craft: cOff } = createSimForTier(tier, 'calibration', {
          pos: vec3(0, 260, 0),
          vel: vec3(0, 0, -100),
          laminarBoundaryPump: false,
        });
        cOff.controls.trimPitch = 0;
        cOff.controls.pitch = 0.1;
        cOff.controls.throttle = 0.5;
        cOff.aero.tempC = 15;
        const cOn = structuredClone(cOff);
        cOn.upgrades.laminarBoundaryPump = true;
        const wOff = aeroOff.computeWrench(cOff, flow, sample, FIXED_DT, 1.0, 0, true);
        const wOn = aeroOn.computeWrench(cOn, flow, sample, FIXED_DT, 1.0, 0, true);
        deltas.push(wOn.effectiveCd - wOff.effectiveCd);
      }
      expect(deltas[0], `${tier} deltaCd at rho=0.002`).toBeCloseTo(0, 8);
      expect(Math.abs(deltas[1]), `${tier} deltaCd partial at rho=0.0225`).toBeGreaterThan(0);
      expect(Math.abs(deltas[1]), `${tier} deltaCd partial < full`).toBeLessThan(Math.abs(deltas[2]));
      expect(Math.abs(deltas[2]), `${tier} deltaCd full at rho=1.225`).toBeGreaterThan(0);
    }

    // 5c. CRT BLC STBY in vacuum (suctionPumpActive === false, laminarBoundaryPump === true)
    const { textDraws, rectDraws } = stubCanvasDocument();
    const crt = new CockpitCrtDisplay();
    crt.setMode('aero');
    const { craft: vacDart } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -140),
      laminarBoundaryPump: true,
    });
    expect(vacDart.upgrades.laminarBoundaryPump).toBe(true);
    expect(vacDart.aero.suctionPumpActive).toBe(false);
    textDraws.length = 0;
    rectDraws.length = 0;
    crt.update(vacDart, 0.25, 0.05);
    expect(textDraws.some((d) => d.text === 'BLC STBY')).toBe(true);
    expect(textDraws.some((d) => d.text.startsWith('BLC ON'))).toBe(false);
    const blcLedRects = rectDraws.filter((r) => Math.abs(r.w - 6.5) < 0.01 && Math.abs(r.h - 5.5) < 0.01);
    expect(blcLedRects.length).toBe(4);
    expect(blcLedRects.every((r) => r.fillStyle === 'rgba(120, 175, 195, 0.25)')).toBe(true);

    // 5d. CWP & CRT VENTURI > 0.18 parity (0.17 OFF / 0.19 ON)
    crt.setMode('nav');
    const cockpit = buildCockpitForTier('sol_drifter');
    let cwpMat: THREE.ShaderMaterial | null = null;
    cockpit.root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        obj.material instanceof THREE.ShaderMaterial &&
        obj.material.uniforms?.uLevels
      ) {
        cwpMat = obj.material;
      }
    });
    expect(cwpMat).not.toBeNull();
    const { enc, signals: airSig, craft: airCraft } = createSimForTier('sol_drifter', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });

    // 0.17 -> OFF on both CRT and CWP (index 7 = venturi)
    airCraft.aero.venturiBoost = 0.17;
    airSig.playerVenturiBoost = 0.17;
    textDraws.length = 0;
    crt.update(airCraft, 0.4, 0.05, airSig);
    const crtOff = textDraws.filter((d) => d.text === 'VENTURI');
    expect(crtOff.length).toBe(1);
    expect(crtOff[0].strokeStyle).toBe('rgba(0, 245, 255, 0.32)');
    for (let i = 0; i < 10; i++) cockpit.update(airCraft, airSig, 0.05, enc.climateConfig);
    const cwpOffLevel = (cwpMat!.uniforms.uLevels.value as number[])[7];
    expect(cwpOffLevel).toBeLessThan(0.15);

    // 0.19 -> ON on both CRT and CWP
    airCraft.aero.venturiBoost = 0.19;
    airSig.playerVenturiBoost = 0.19;
    textDraws.length = 0;
    crt.update(airCraft, 0.5, 0.05, airSig);
    const crtOn = textDraws.filter((d) => d.text === 'VENTURI');
    expect(crtOn.length).toBe(1);
    expect(crtOn[0].strokeStyle).toBe('#00f5d4');
    for (let i = 0; i < 12; i++) cockpit.update(airCraft, airSig, 0.05, enc.climateConfig);
    const cwpOnLevel = (cwpMat!.uniforms.uLevels.value as number[])[7];
    expect(cwpOnLevel).toBeGreaterThan(0.6);

    disposeObjectTree(cockpit.root);
    cockpit.crt.texture.dispose();
    cockpit.pilotRig.dispose();
    crt.texture.dispose();
    disposeIkHandStaticCaches();
    disposeCockpitPbrMaps();

    // 5e. discoSynth explicit panel.air === false silence (0.0001) on all 6 atmospheric gains
    vi.stubGlobal('window', { AudioContext: createMockAudioContextClass() });
    const audio = new DiscoSynthAudio();
    audio.unlock();
    const audioPriv = audio as unknown as Record<
      string,
      { gain: { setTargetAtTime: ReturnType<typeof vi.fn> } }
    >;
    const gainKeys = [
      'wakeGain',
      'venturiGain',
      'ridgeHowlToneGain',
      'calderaGain',
      'waterfallGain',
      'biomeTexGain',
    ] as const;

    const { signals: drySig, craft: dryCraft } = createSimForTier('sol_drifter', 'vulcan_caldera', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -140),
    });
    // Populate all atmospheric triggers while placing craft in vacuum (panel.air === false)
    drySig.playerInWake = 0.9;
    drySig.playerBuffet = 0.8;
    drySig.playerVenturiBoost = 0.8;
    drySig.playerRidgeLift = 3.0;
    drySig.waterfallProximity = 0.9;
    drySig.overWater = true;
    drySig.playerAgl = 15;
    drySig.dustOnGlass = 0.8;
    dryCraft.aero.overWater = true;
    dryCraft.flowSample = makeFlowSample(0.001, 15);
    for (const k of gainKeys) audioPriv[k].gain.setTargetAtTime.mockClear();
    audio.update(drySig, { craft: dryCraft, volcanoProximity: 0.9 });
    for (const k of gainKeys) {
      expect(audioPriv[k].gain.setTargetAtTime, `${k} called in vacuum`).toHaveBeenCalled();
      expect(
        audioPriv[k].gain.setTargetAtTime.mock.calls.at(-1)![0],
        `${k} silent when panel.air === false`
      ).toBeCloseTo(0.0001, 6);
    }

    // Contrast in dense air (panel.air === true)
    const { signals: airDsSig, craft: airDsCraft } = createSimForTier('sol_drifter', 'vulcan_caldera', {
      expedition: true,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -140),
    });
    airDsSig.playerInWake = 0.9;
    airDsSig.playerBuffet = 0.8;
    airDsSig.playerVenturiBoost = 0.8;
    airDsSig.playerRidgeLift = 3.0;
    airDsSig.waterfallProximity = 0.9;
    airDsSig.overWater = true;
    airDsSig.playerAgl = 15;
    airDsSig.dustOnGlass = 0.8;
    airDsCraft.aero.overWater = true;
    airDsCraft.flowSample = makeFlowSample(1.225, 15);
    for (const k of gainKeys) audioPriv[k].gain.setTargetAtTime.mockClear();
    audio.update(airDsSig, { craft: airDsCraft, volcanoProximity: 0.9 });
    for (const k of gainKeys) {
      expect(
        audioPriv[k].gain.setTargetAtTime.mock.calls.at(-1)![0],
        `${k} audible when panel.air === true`
      ).toBeGreaterThan(0.01);
    }
    audio.dispose();
  });

  it('6. R3 & R6 checks: aurelia north wall, 48/70 Sortie POI bounds, vulcan LOS, aeroVisuals vacuum streak gate, re-board control resets, and nearArchThread gating', async () => {
    // 6a. aurelia_mesa distant north wall while outer arches stay on low glacial floor
    const aureliaEnc = getEncounterById('calibration');
    const aureliaTerrain = new RegionTerrain(aureliaEnc.terrainConfig);
    aureliaTerrain.extended = true;
    const northWallH = aureliaTerrain.heightAt(0, -3100);
    expect(northWallH).toBeGreaterThan(90);
    const lms = aureliaTerrain.placeLandmarksForBiome();
    const archN = lms.find((l) => l.id === 'aurelia_ice_arch_outer_n');
    const archNw = lms.find((l) => l.id === 'aurelia_ice_arch_outer_nw');
    expect(archN).toBeDefined();
    expect(archNw).toBeDefined();
    expect(aureliaTerrain.heightAt(archN!.pos.x, archN!.pos.z)).toBeLessThan(30);
    expect(aureliaTerrain.heightAt(archNw!.pos.x, archNw!.pos.z)).toBeLessThan(35);

    // 6b. All 48 Sortie POIs satisfy max(|x|, |z+250|) <= 1650; Expedition retains all 70 POIs
    let sortieTotal = 0;
    let expeditionTotal = 0;
    for (const world of FLIGHT_WORLDS) {
      const sEnc = getEncounterById(world);
      const sTerrain = new RegionTerrain(sEnc.terrainConfig);
      sTerrain.extended = false;
      const sLms = sTerrain.placeLandmarksForBiome();
      expect(sLms.length, `${world} sortie POI count`).toBeGreaterThanOrEqual(5);
      for (const lm of sLms) {
        expect(
          Math.max(Math.abs(lm.pos.x), Math.abs(lm.pos.z + 250)),
          `${world}/${lm.id} within 1650m`
        ).toBeLessThanOrEqual(1650);
      }
      sortieTotal += sLms.length;

      const eTerrain = new RegionTerrain(region(world).terrainConfig);
      eTerrain.extended = true;
      expeditionTotal += eTerrain.placeLandmarksForBiome().length;
    }
    expect(sortieTotal).toBe(48);
    expect(expeditionTotal).toBe(70);

    // 6c. vulcan_caldera spawn (0, 435, 225) clears southern rim & unobstructed ray LOS to crater lake & vent base
    const vulcanEnc = getEncounterById('vulcan_caldera');
    expect(vulcanEnc.playerSpawnPos).toEqual(vec3(0, 435, 225));
    const vulcanTerrain = new RegionTerrain(vulcanEnc.terrainConfig);
    expect(vulcanEnc.playerSpawnPos.y).toBeGreaterThan(vulcanTerrain.heightAt(0, 60) + 100);
    const checkRayClear = (
      from: Vec3,
      to: Vec3,
      label: string,
      maxZStop = to.z
    ) => {
      for (let i = 1; i <= 200; i++) {
        const t = i / 200;
        const x = from.x + (to.x - from.x) * t;
        const y = from.y + (to.y - from.y) * t;
        const z = from.z + (to.z - from.z) * t;
        if (z < maxZStop) break;
        const h = vulcanTerrain.heightAt(x, z);
        expect(y, `${label} ray at z=${z.toFixed(1)}`).toBeGreaterThan(h);
      }
    };
    // Exclude central island cone z <= -340 for lake surface target at (10, 16, -460)
    checkRayClear(vulcanEnc.playerSpawnPos, vec3(10, 16, -460), 'crater lake', -340);
    checkRayClear(vulcanEnc.playerSpawnPos, vec3(10, 40, -460), 'vent base', -450);

    // 6d. aeroVisuals hides kineticStreaksGroup in vacuum, shows in dense air
    const aeroVis = new AeroVisualsSystem();
    const { sim: avSim, craft: avCraft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -160),
    });
    const sunDir = { x: 0.4, y: 0.8, z: 0.3 };
    const sunColor = new THREE.Color(0xffffff);
    avCraft.flowSample = makeFlowSample(0.002, 2200);
    avCraft.aero.airspeed = 160;
    avCraft.aero.machNumber = 0;
    avCraft.aero.whipCarvePulse = 1.0;
    avCraft.aero.flowChainRank = 5;
    avCraft.aero.timingGrade = 'PERFECT';
    avCraft.aero.reentryHeatFactor = 0;
    for (let i = 0; i < 6; i++) {
      aeroVis.update(avCraft, avCraft.pos, avCraft.quat, 0, sunDir, sunColor, FIXED_DT, {
        reentryHeatFactor: 0,
        timingGrade: 'PERFECT',
      });
    }
    expect(aeroVis.kineticStreaksGroup.visible).toBe(false);

    // Contrast in dense air
    avCraft.flowSample = makeFlowSample(1.225, 220);
    avCraft.aero.airspeed = 160;
    for (let i = 0; i < 12; i++) {
      aeroVis.update(avCraft, avCraft.pos, avCraft.quat, 0, sunDir, sunColor, 0.05, {
        reentryHeatFactor: 0,
      });
    }
    expect(aeroVis.kineticStreaksGroup.visible).toBe(true);
    aeroVis.dispose();

    // 6e. completeVehicleTransition resets _rawPitch/_rawRoll/_rawYaw/roll/yaw/trimWheelAngle
    const app = await bootHarnessApp();
    app.getLandingCbs().onLaunch('hoverboard', 'calibration', 'sol_drifter');
    const p = app.getLastSim().getPlayer()!;
    p.controls._rawPitch = 0.6;
    p.controls._rawRoll = -0.5;
    p.controls._rawYaw = 0.4;
    p.controls.roll = -0.45;
    p.controls.yaw = 0.35;
    p.controls.trimWheelAngle = 3.2;
    app.dispatchWinKey('KeyO', 'o');
    app.pumpFrames(120, 50);
    expect(app.getLastSim().getVehicleMode()).toBe('aircraft');
    const reboarded = app.getLastSim().getPlayer()!;
    expect(reboarded.controls._rawPitch).toBe(0);
    expect(reboarded.controls._rawRoll).toBe(0);
    expect(reboarded.controls._rawYaw).toBe(0);
    expect(reboarded.controls.roll).toBe(0);
    expect(reboarded.controls.yaw).toBe(0);
    expect(reboarded.controls.trimWheelAngle).toBe(0);

    // 6f. triggerArchThread only fires when a real FluidSimEngine trajectory threads an arch landmark
    app.getLandingCbs().onLaunch('sortie', 'calibration', 'sol_drifter');
    const flightSim = app.getLastSim();
    const flightPlayer = flightSim.getPlayer()!;
    const archLm = flightSim.landmarks.find(
      (l) =>
        l.kind === 'ice_arch' ||
        l.kind === 'karst_bridge' ||
        l.kind === 'sea_arch' ||
        l.kind === 'desert_arch'
    );
    expect(archLm).toBeDefined();
    app.triggerArchThread.mockClear();

    // Non-arch flight (even if a non-arch APEX THREAD is active via thermal plume) never calls triggerArchThread
    const origThermal = flightSim.flowField.thermals[0];
    if (origThermal) {
      const thY = (origThermal.baseY + origThermal.topY) * 0.5;
      flightPlayer.pos = vec3(origThermal.x, thY, origThermal.z + 10);
      flightPlayer.prevPos = vec3(origThermal.x, thY, origThermal.z + 10);
      flightPlayer.vel = vec3(0, 0, -90);
      flightPlayer.quat = { x: 0, y: 0, z: 0, w: 1 };
    } else {
      flightPlayer.pos = vec3(0, 520, 0);
      flightPlayer.prevPos = vec3(0, 520, 0);
      flightPlayer.vel = vec3(0, 0, -90);
      flightPlayer.quat = { x: 0, y: 0, z: 0, w: 1 };
    }
    app.pumpFrames(4, 50);
    expect(flightPlayer.aero.nearArchThread).toBe(false);
    expect(app.triggerArchThread).toHaveBeenCalledTimes(0);

    // Real trajectory flying straight through the arch landmark aperture at > 65 m/s
    const startZ = archLm!.pos.z + Math.min(18, archLm!.span * 0.6);
    const passY = archLm!.pos.y + archLm!.height * 0.5;
    flightPlayer.pos = vec3(archLm!.pos.x, passY, startZ);
    flightPlayer.prevPos = vec3(archLm!.pos.x, passY, startZ);
    flightPlayer.vel = vec3(0, 0, -95);
    flightPlayer.quat = { x: 0, y: 0, z: 0, w: 1 };
    app.pumpFrames(6, 50);
    expect(flightPlayer.aero.lastSkillSequence).toBe('APEX THREAD');
    expect(app.triggerArchThread).toHaveBeenCalledTimes(1);
  });

  it('7. R7 checks: #ui-readability live aria-label, worldStrip horizontal keyboard arrows (no double fire), and #btn-reset-dossier keeps Expedition showcase', async () => {
    // 7a. worldStrip aria-orientation="horizontal" + single onSelectWorld call per arrow/Home/End key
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
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectWorld,
      onSelectMode: vi.fn(),
      onSelectCraft: vi.fn(),
      onToggleLabUnlock: vi.fn(),
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState());
    ui.show();

    const worldStrip = mount.querySelector('.ls-world-strip')!;
    expect(worldStrip.getAttribute('aria-orientation')).toBe('horizontal');
    const worldBtns = mount.querySelectorAll('button[data-world-id]');
    worldBtns[0].focus();

    for (const [key, expectedWorld] of [
      ['ArrowRight', FLIGHT_WORLDS[1]],
      ['ArrowDown', FLIGHT_WORLDS[2]],
      ['ArrowLeft', FLIGHT_WORLDS[1]],
      ['ArrowUp', FLIGHT_WORLDS[0]],
      ['End', FLIGHT_WORLDS[FLIGHT_WORLDS.length - 1]],
      ['Home', FLIGHT_WORLDS[0]],
    ] as const) {
      onSelectWorld.mockClear();
      fakeDoc.dispatchKeyDown(key, fakeDoc.activeElement!);
      expect(onSelectWorld, `${key} calls onSelectWorld once`).toHaveBeenCalledTimes(1);
      expect(onSelectWorld, `${key} target world`).toHaveBeenCalledWith(expectedWorld);
      expect(fakeDoc.activeElement?.dataset.worldId).toBe(expectedWorld);
    }
    ui.destroy();

    // 7b. #ui-readability live aria-label with '%' & #btn-reset-dossier keeps Expedition showcase
    const app = await bootHarnessApp();
    app.appDoc.getElementById('open-hangar-btn')!.click();
    const readabilityEl = app.appDoc.getElementById('ui-readability')!;
    expect(readabilityEl.textContent).toMatch(/READ:\s*\d+%/);
    const initialAria = readabilityEl.getAttribute('aria-label') ?? '';
    expect(initialAria).toContain(readabilityEl.textContent);
    expect(initialAria).toContain('%');

    // Resetting dossier while still on landing keeps Expedition showcase (0 calibration rings)
    app.resetBtn.click();
    const simAfterReset = app.getLastSim();
    expect(simAfterReset.getPlayer()!.flight!.expedition).toBe(true);
    expect(simAfterReset.encounter.calibrationRings.length).toBe(0);
    const afterAria = readabilityEl.getAttribute('aria-label') ?? '';
    expect(afterAria).toContain(readabilityEl.textContent);
    expect(afterAria).toContain('%');
  });
});
