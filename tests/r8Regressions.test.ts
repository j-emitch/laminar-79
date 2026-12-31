import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import { disposeIkHandStaticCaches } from '../src/cockpit/ikHands';
import { disposeCockpitPbrMaps, getCockpitPbrMaps } from '../src/cockpit/pbrTextures';
import { region } from '../src/campaign/expedition';
import { createSpeederScene } from '../src/render/speederScene';
import { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel, PlasmaSheathAero } from '../src/sim/aero';
import { CRAFT_SPECS, CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { vec3, type Vec3 } from '../src/sim/math';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { TerrainField, type BiomeWeights } from '../src/sim/terrain';
import type { AircraftState, CraftTierId, FlowSample, SimSignals } from '../src/sim/types';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';
import {
  getWorldLandingDocks,
  sampleDockSurface,
  type DockSurfaceSample,
} from '../src/surface/shoreDocks';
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

function createRecordingCanvas2DContext() {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  const textDraws: Array<{ text: string; fillStyle: string; strokeStyle: string }> = [];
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
    fillRect: vi.fn(),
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
  return { ctx, textDraws };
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

function createMockAudioContextClass() {
  const makeParam = () => {
    const fn = vi.fn();
    return {
      value: 0,
      setValueAtTime: vi.fn(),
      setTargetAtTime: fn,
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    };
  };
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
    return this.body.querySelector(`#${id}`);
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

interface AabbDef {
  name: string;
  box: THREE.Box3;
}

function boxCenterSize(
  name: string,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number
): AabbDef {
  return {
    name,
    box: new THREE.Box3(
      new THREE.Vector3(cx - sx * 0.5, cy - sy * 0.5, cz - sz * 0.5),
      new THREE.Vector3(cx + sx * 0.5, cy + sy * 0.5, cz + sz * 0.5)
    ),
  };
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

function pointToHorizontalTorusSignedDist(
  p: THREE.Vector3,
  cx: number,
  cy: number,
  cz: number,
  majorR: number,
  tubeR: number
): number {
  const rx = p.x - cx;
  const rz = p.z - cz;
  const radial = Math.hypot(rx, rz) - majorR;
  return Math.hypot(radial, p.y - cy) - tubeR;
}

function makeWorldRendererMockForTargetPrep() {
  const noop = () => {};
  const emptyUniforms = { uTime: { value: 0 }, uHeat: { value: 0 } };
  const sunLight = new THREE.DirectionalLight(0xffffff, 2.0);
  sunLight.position.set(100, 200, 300);
  sunLight.updateMatrixWorld();
  sunLight.target.updateMatrixWorld();
  sunLight.shadow.map = { texture: new THREE.Texture() } as unknown as THREE.WebGLRenderTarget;
  sunLight.shadow.updateMatrices(sunLight);

  const prepareTarget = vi.fn();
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
    biomePropsHandle: null,
    bloomPass: { strength: 0.24 },
    camera: new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000),
    cloudDeckHandle: null,
    cockpitShadowLayerCam: new THREE.PerspectiveCamera(),
    cockpitSunLight: null,
    cockpitVisible: true,
    composer: { render: vi.fn() },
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
    frameGovernor: {
      shadowRefreshEveryNFrames: 1,
      recordFrame: () => false,
      getPerfSnapshot: noop,
    },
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
    lastPreparedTargetPreset: null,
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
    regions: { prepareTarget },
    renderer: {
      shadowMap: { needsUpdate: false },
      info: { reset: vi.fn() },
      getPixelRatio: () => 1,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
    },
    ridgeWispUniforms: null,
    rivalVisuals: new Map(),
    scene: new THREE.Scene(),
    scenicLandmarks: null,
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
    slerpQuatInto: (out: THREE.Quaternion, _a: unknown, b: { x: number; y: number; z: number; w: number }) =>
      out.set(b.x, b.y, b.z, b.w),
    smoothLongAccelG: 0,
    spawnHitBurst: noop,
    starPoints: null,
    sunDir: new THREE.Vector3(0.4, 0.8, 0.3).normalize(),
    sunLight,
    surveyVisual: null,
    targetGlanceYaw: 0,
    targetHeadLookPitch: 0,
    targetHeadLookYaw: 0,
    terrainHandle: null,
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
    waterHandle: null,
    waterfallHandle: null,
    weatherParticlesHandle: null,
    worldGroup: new THREE.Group(),
    worldUp: new THREE.Vector3(0, 1, 0),
    xAxis: new THREE.Vector3(1, 0, 0),
    zAxis: new THREE.Vector3(0, 0, 1),
  });
  return { mockSelf, prepareTarget };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('Round 8 regressions', () => {
  it('1. Vacuum trim reset, pure isTrial isolation across all 4 AeroModels, and density-gated suction pump', () => {
    // 1a. solveInFlightTrim in vacuum resets trimPitch & clears _holdEngaged
    const { sim: vacSim, craft: vacCraft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -160),
    });
    expect(vacCraft.flowSample.density).toBeLessThanOrEqual(0.005);
    vacCraft.controls.trimPitch = 0.28;
    vacCraft.controls.trimWheelAngle = 2.5;
    vacCraft.controls._holdEngaged = true;
    const vacAero = createAeroModel(vacCraft.tier);
    (
      vacSim as unknown as {
        solveInFlightTrim(c: AircraftState, a: unknown): void;
      }
    ).solveInFlightTrim(vacCraft, vacAero);
    expect(vacCraft.controls.trimPitch).toBe(0);
    expect(vacCraft.controls._holdEngaged).toBe(false);
    expect(vacCraft.controls.trimWheelAngle).toBeLessThan(2.5);

    // 1b. isTrial = true leaves ALL 4 AeroModel craft states & controls latch fields unmutated
    const flow = new FlowField();
    const denseSample = makeFlowSample(1.225, 220);
    for (const tier of CRAFT_TIER_IDS) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 260, 0),
        vel: vec3(0, 0, -120),
      });
      const aero = createAeroModel(tier);
      // Warm up once with non-trial call to initialize optional aeroelastic/strip structures
      aero.computeWrench(craft, flow, denseSample, FIXED_DT, 1.0, 0, false);

      const snapshotCraft = (c: AircraftState) => ({
        _prevAlpha: c._prevAlpha,
        _gkSeparationX: c._gkSeparationX,
        _wagnerClLag: c._wagnerClLag,
        _coandaAttachment: c._coandaAttachment ? [...c._coandaAttachment] : undefined,
        _stripSeparationX: c._stripSeparationX ? [...c._stripSeparationX] : undefined,
        _stripPrevAlpha: c._stripPrevAlpha ? [...c._stripPrevAlpha] : undefined,
        _tailDownwashRad: c._tailDownwashRad,
        _aeroelastic: c._aeroelastic ? structuredClone(c._aeroelastic) : undefined,
        hasHoldEngaged: Object.prototype.hasOwnProperty.call(c.controls, '_holdEngaged'),
        _holdEngaged: c.controls._holdEngaged,
        hasHoldPitchRad: Object.prototype.hasOwnProperty.call(c.controls, '_holdPitchRad'),
        _holdPitchRad: c.controls._holdPitchRad,
        hasHoldBankRad: Object.prototype.hasOwnProperty.call(c.controls, '_holdBankRad'),
        _holdBankRad: c.controls._holdBankRad,
        sasAuthority: c.controls.sasAuthority,
      });

      // Variant A: active stick + pre-seeded latches
      craft.controls.flightLaw = 'TRIM_HOLD';
      craft.controls.pitch = 0.4;
      craft.controls.roll = -0.3;
      craft.controls.signature = 1;
      craft.controls._holdEngaged = false;
      craft.controls._holdPitchRad = 0.14;
      craft.controls._holdBankRad = -0.09;
      craft.controls.sasAuthority = 0.77;
      craft._prevAlpha = 0.11;
      craft._gkSeparationX = 0.58;
      craft._wagnerClLag = 0.16;
      craft._coandaAttachment = [0.73, 0.77, 0.69, 0.81, 0.66, 0.74, 0.79, 0.71];
      craft._tailDownwashRad = 0.04;
      if (aero instanceof PlasmaSheathAero) {
        (aero as unknown as { sculptCooldown: number }).sculptCooldown = 0;
      }

      const beforeA = snapshotCraft(craft);
      aero.computeWrench(craft, flow, denseSample, FIXED_DT, 2.5, 0.08, true);
      expect(snapshotCraft(craft), `${tier} isTrial variant A`).toEqual(beforeA);
      if (aero instanceof PlasmaSheathAero) {
        expect((aero as unknown as { sculptCooldown: number }).sculptCooldown).toBe(0);
      }

      // Variant B: neutral stick with TRIM_HOLD latch properties deleted (tests property-absence restoration)
      craft.controls.pitch = 0;
      craft.controls.roll = 0;
      craft.controls.yaw = 0;
      delete craft.controls._holdEngaged;
      delete craft.controls._holdPitchRad;
      delete craft.controls._holdBankRad;
      const beforeB = snapshotCraft(craft);
      aero.computeWrench(craft, flow, denseSample, FIXED_DT, 3.0, 0.05, true);
      expect(snapshotCraft(craft), `${tier} isTrial variant B`).toEqual(beforeB);
    }

    // 1c. suctionPumpActive === false & boundaryLayerSuction === 0 in vacuum (contrast in dense air)
    const { craft: pumpVac } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -120),
      laminarBoundaryPump: true,
    });
    expect(pumpVac.aero.suctionPumpActive).toBe(false);
    expect(pumpVac.aero.boundaryLayerSuction).toBe(0);

    const { craft: pumpAir } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
      laminarBoundaryPump: true,
    });
    expect(pumpAir.aero.suctionPumpActive).toBe(true);
    expect(pumpAir.aero.boundaryLayerSuction).toBeGreaterThan(0.9);
  });

  it('2. crtDisplay VENTURI pill threshold (0.35 on / 0.05 off) & discoSynth Chronos vacuum waveriderGain === 0.0001', () => {
    // 2a. crtDisplay VENTURI micro-status pill
    const { textDraws } = stubCanvasDocument();
    const crt = new CockpitCrtDisplay();
    crt.setMode('nav');
    const { signals, craft } = createSimForTier('sol_drifter', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });

    textDraws.length = 0;
    craft.aero.venturiBoost = 0.05;
    crt.update(craft, 0.25, 0.05, signals);
    const venturiOff = textDraws.filter((d) => d.text === 'VENTURI');
    expect(venturiOff.length).toBe(1);
    expect(venturiOff[0].strokeStyle).toBe('rgba(0, 245, 255, 0.32)');
    expect(venturiOff[0].fillStyle).toBe('rgba(176, 228, 255, 0.62)');

    textDraws.length = 0;
    craft.aero.venturiBoost = 0.35;
    crt.update(craft, 0.3, 0.05, signals);
    const venturiOn = textDraws.filter((d) => d.text === 'VENTURI');
    expect(venturiOn.length).toBe(1);
    expect(venturiOn[0].strokeStyle).toBe('#00f5d4');
    expect(venturiOn[0].fillStyle).toBe('#d8ffff');
    crt.texture.dispose();

    // 2b. discoSynth Chronos in vacuum targets waveriderGain = 0.0001 even with Space (signature = 1) held
    vi.stubGlobal('window', { AudioContext: createMockAudioContextClass() });
    const audio = new DiscoSynthAudio();
    audio.unlock();
    const wavGain = (
      audio as unknown as {
        waveriderGain: { gain: { setTargetAtTime: ReturnType<typeof vi.fn> } };
      }
    ).waveriderGain;
    expect(wavGain).toBeDefined();

    const { signals: vacSig, craft: vacChronos } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -180),
    });
    vacChronos.controls.signature = 1;
    vacChronos.aero.shockCompression = 0;
    vacChronos.aero.hydrofoilTrim = 0;
    vacChronos.aero.machNumber = 0;
    vacChronos.aero.overWater = false;
    vacSig.overWater = false;
    wavGain.gain.setTargetAtTime.mockClear();
    audio.update(vacSig, { craft: vacChronos });
    expect(wavGain.gain.setTargetAtTime).toHaveBeenCalled();
    expect(wavGain.gain.setTargetAtTime.mock.calls.at(-1)![0]).toBeCloseTo(0.0001, 6);

    // Contrast in dense air with shockCompression = 1
    const { signals: airSig, craft: airChronos } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -180),
    });
    airChronos.controls.signature = 1;
    airChronos.aero.shockCompression = 1;
    airChronos.aero.hydrofoilTrim = 0;
    airChronos.aero.overWater = false;
    airSig.overWater = false;
    wavGain.gain.setTargetAtTime.mockClear();
    audio.update(airSig, { craft: airChronos });
    expect(wavGain.gain.setTargetAtTime.mock.calls.at(-1)![0]).toBeGreaterThan(0.05);
    audio.dispose();
  });

  it('3. Sortie filters off-mesh POIs with level obs/solar pads; Expedition retains all 70 POIs', () => {
    let sortieTotal = 0;
    let sortieObs = 0;
    let sortieSolar = 0;
    let expeditionTotal = 0;

    for (const world of FLIGHT_WORLDS) {
      const sortieEnc = getEncounterById(world);
      const sortieSim = new FluidSimEngine(1979);
      sortieSim.initWorld({
        ...sortieEnc,
        encounterId: sortieEnc.id,
        expedition: false,
        spawns: [],
      });
      expect(sortieSim.terrain.extended, `${world} sortie extended=false`).toBe(false);
      sortieTotal += sortieSim.landmarks.length;

      for (const lm of sortieSim.landmarks) {
        expect(Math.abs(lm.pos.x), `${world}/${lm.id} |x|<=1820`).toBeLessThanOrEqual(1820);
        expect(lm.pos.z, `${world}/${lm.id} z>=-2070`).toBeGreaterThanOrEqual(-2070);
        expect(lm.pos.z, `${world}/${lm.id} z<=1570`).toBeLessThanOrEqual(1570);

        if (lm.kind === 'observatory_dome') {
          sortieObs += 1;
          let minH = Infinity;
          let maxH = -Infinity;
          for (const rad of [0, 10, 20, 30]) {
            const count = rad === 0 ? 1 : 16;
            for (let i = 0; i < count; i++) {
              const ang = (i / count) * Math.PI * 2;
              const h = sortieSim.terrain.heightAt(
                lm.pos.x + Math.cos(ang) * rad,
                lm.pos.z + Math.sin(ang) * rad
              );
              minH = Math.min(minH, h);
              maxH = Math.max(maxH, h);
            }
          }
          expect(maxH - minH, `${world}/${lm.id} sortie observatory span`).toBeLessThan(4.5);
        } else if (lm.kind === 'solar_array') {
          sortieSolar += 1;
          let minH = Infinity;
          let maxH = -Infinity;
          for (const rad of [0, 20, 45, 70]) {
            const count = rad === 0 ? 1 : 20;
            for (let i = 0; i < count; i++) {
              const ang = (i / count) * Math.PI * 2;
              const h = sortieSim.terrain.heightAt(
                lm.pos.x + Math.cos(ang) * rad,
                lm.pos.z + Math.sin(ang) * rad
              );
              minH = Math.min(minH, h);
              maxH = Math.max(maxH, h);
            }
          }
          expect(maxH - minH, `${world}/${lm.id} sortie solar_array span`).toBeLessThan(6.0);
        }
      }

      const expEnc = region(world);
      const expSim = new FluidSimEngine(1979);
      expSim.initWorld({
        ...expEnc,
        encounterId: world,
        expedition: true,
        spawns: [],
      });
      expect(expSim.terrain.extended, `${world} expedition extended=true`).toBe(true);
      expeditionTotal += expSim.landmarks.length;
    }

    expect(sortieTotal).toBeLessThan(70);
    expect(sortieTotal).toBeGreaterThan(40);
    expect(sortieObs).toBeGreaterThan(0);
    expect(sortieSolar).toBeGreaterThan(0);
    expect(expeditionTotal).toBe(70);
  });

  it('4. worldRenderer keys target preparation on separate lastPreparedTargetWorld and lastPreparedTargetPreset fields', () => {
    const { mockSelf, prepareTarget } = makeWorldRendererMockForTargetPrep();
    const { sim, signals, craft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    sim.encounter.calibrationRings = [];
    (sim as unknown as { survey: object }).survey = {};
    const f = flightOf(craft);
    f.world = 'calibration';
    f.targetWorld = 'twin_mirrors';
    f.destination = 'twin_mirrors';
    sim.lightingPreset = 'golden_hour';

    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.lastPreparedTargetWorld).toBe('twin_mirrors');
    expect(mockSelf.lastPreparedTargetPreset).toBe('golden_hour');
    expect(prepareTarget).toHaveBeenCalledTimes(1);
    expect(prepareTarget).toHaveBeenLastCalledWith('twin_mirrors', 'golden_hour');

    // Same target & same lighting preset -> cached, no duplicate call
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(prepareTarget).toHaveBeenCalledTimes(1);

    // Changing lighting preset -> re-stages with new preset scalar
    sim.lightingPreset = 'high_noon';
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(mockSelf.lastPreparedTargetWorld).toBe('twin_mirrors');
    expect(mockSelf.lastPreparedTargetPreset).toBe('high_noon');
    expect(prepareTarget).toHaveBeenCalledTimes(2);
    expect(prepareTarget).toHaveBeenLastCalledWith('twin_mirrors', 'high_noon');
  });

  it('5. EmbodiedPilotRig left forearm/cuff/hand maintain >= +2mm clearance at thr=0/0.5/1.0 & trimReach=1.0 across all 4 tiers, <=36 drawables, <=4 casters, preserved PBR UUIDs', () => {
    stubCanvasDocument();
    const pbrLib = getCockpitPbrMaps();
    const validPbrUuids = new Set<string>();
    const collectTex = (v: unknown) => {
      if (!v || typeof v !== 'object') return;
      if (v instanceof THREE.Texture) {
        validPbrUuids.add(v.uuid);
        return;
      }
      if (v instanceof Map) {
        for (const e of v.values()) collectTex(e);
        return;
      }
      for (const e of Object.values(v as Record<string, unknown>)) collectTex(e);
    };
    collectTex(pbrLib);

    const tierBoxes: Record<CraftTierId, AabbDef[]> = {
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

    const stardustRings = [
      { name: 'wellOuterRing', cy: -0.352 + 0.018, majorR: 0.092, tubeR: 0.0058 },
      { name: 'wellMidRing', cy: -0.352 + 0.028, majorR: 0.072, tubeR: 0.0046 },
      { name: 'wellInnerRing', cy: -0.352 + 0.036, majorR: 0.05, tubeR: 0.0038 },
    ];

    const instMat = new THREE.Matrix4();
    const vTmp = new THREE.Vector3();
    const foreWorldPts: THREE.Vector3[] = [];
    for (let i = 0; i < 21 * 24; i++) foreWorldPts.push(new THREE.Vector3());

    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      const rigGroup = cockpit.pilotRig.group;
      let drawables = 0;
      let casters = 0;
      let pbrRefsMatched = 0;
      let vertexColorStandardMats = 0;
      const nonIntegerRoughMetal: Array<{ r: number; m: number }> = [];

      rigGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
          drawables += 1;
          if (obj.castShadow) casters += 1;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              for (const tex of [m.map, m.roughnessMap, m.bumpMap, m.normalMap]) {
                if (tex && validPbrUuids.has(tex.uuid)) {
                  pbrRefsMatched += 1;
                }
              }
              if (m.vertexColors) {
                vertexColorStandardMats += 1;
                expect(Number.isFinite(m.roughness)).toBe(true);
                expect(Number.isFinite(m.metalness)).toBe(true);
                nonIntegerRoughMetal.push({ r: m.roughness, m: m.metalness });
              }
            }
          }
        }
      });

      expect(drawables, `${tier} pilotRig drawables`).toBeLessThanOrEqual(36);
      expect(casters, `${tier} pilotRig casters`).toBeLessThanOrEqual(4);
      expect(pbrRefsMatched, `${tier} pilotRig preserved PBR UUIDs`).toBeGreaterThanOrEqual(15);
      expect(vertexColorStandardMats, `${tier} merged vertex-color mats`).toBeGreaterThan(0);
      // Confirm averaged roughness/metalness values produced fractional bucket averages (not integer snaps)
      expect(
        nonIntegerRoughMetal.some(
          ({ r, m }) => Math.abs(r - Math.round(r * 20) / 20) > 1e-3 || Math.abs(m - Math.round(m * 20) / 20) > 1e-3
        ),
        `${tier} pilotRig averaged roughness/metalness`
      ).toBe(true);

      const rigAny = cockpit.pilotRig as unknown as {
        forearmInst: THREE.InstancedMesh;
        leftArm: { handGroup: THREE.Group };
      };
      expect(rigAny.forearmInst).toBeInstanceOf(THREE.InstancedMesh);
      expect(rigAny.leftArm?.handGroup).toBeInstanceOf(THREE.Group);

      const poses = [
        { label: 'thr0', thr: 0, trimDir: 0 },
        { label: 'thr0.5', thr: 0.5, trimDir: 0 },
        { label: 'thr1.0', thr: 1.0, trimDir: 0 },
        { label: 'trim1', thr: 0.5, trimDir: 1 },
      ];

      for (const pose of poses) {
        const { enc, signals, craft } = createSimForTier(tier, 'calibration');
        craft.controls.throttle = pose.thr;
        craft.controls.throttleLever = pose.thr;
        craft.controls.trimRateDir = pose.trimDir;
        craft.controls.pitch = 0;
        craft.controls.roll = 0;
        craft.controls.yaw = 0;
        craft.aero.boostLevel = 0;
        for (let i = 0; i < 40; i++) {
          cockpit.update(craft, signals, 0.05, enc.climateConfig);
        }
        cockpit.root.updateMatrixWorld(true);

        // Sample left forearm cylinder (slot 0: radiusTop=0.034, radiusBottom=0.043, height=1)
        rigAny.forearmInst.getMatrixAt(0, instMat);
        instMat.premultiply(rigAny.forearmInst.matrixWorld);
        let idx = 0;
        for (let ia = 0; ia <= 20; ia++) {
          const t = ia / 20;
          const yLocal = -0.5 + t;
          const rad = 0.043 + (0.034 - 0.043) * t;
          for (let ir = 0; ir < 24; ir++) {
            const ang = (ir / 24) * Math.PI * 2;
            foreWorldPts[idx++].set(Math.cos(ang) * rad, yLocal, Math.sin(ang) * rad).applyMatrix4(instMat);
          }
        }

        let minClr = Infinity;
        let worstObstacle = '';
        const testPt = (pt: THREE.Vector3) => {
          for (const aabb of tierBoxes[tier]) {
            const d = pointToAabbSignedDist(pt, aabb.box);
            if (d < minClr) {
              minClr = d;
              worstObstacle = aabb.name;
            }
          }
          if (tier === 'stardust') {
            for (const r of stardustRings) {
              const d = pointToHorizontalTorusSignedDist(pt, -0.28, r.cy, -0.46, r.majorR, r.tubeR);
              if (d < minClr) {
                minClr = d;
                worstObstacle = r.name;
              }
            }
          }
        };

        for (let i = 0; i < foreWorldPts.length; i++) {
          testPt(foreWorldPts[i]);
        }

        rigAny.leftArm.handGroup.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const posAttr = obj.geometry.getAttribute('position');
          if (!posAttr) return;
          for (let i = 0; i < posAttr.count; i++) {
            vTmp.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(obj.matrixWorld);
            testPt(vTmp);
          }
        });

        expect(
          minClr,
          `${tier} ${pose.label} left forearm/cuff/hand vs ${worstObstacle}`
        ).toBeGreaterThanOrEqual(0.002);
      }

      disposeObjectTree(cockpit.root);
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }
    disposeIkHandStaticCaches();
    disposeCockpitPbrMaps();
  });

  it('6. Landing worldStrip roving tabIndex, Home/End, modeStrip/craftStrip ArrowUp/ArrowDown, AND LaminarApp Sortie/Speeder/re-board contracts', async () => {
    // 6a. Landing screen WAI-ARIA navigation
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
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectWorld,
      onSelectMode,
      onSelectCraft,
      onToggleLabUnlock: vi.fn(),
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState());
    ui.show();

    const worldBtns = mount.querySelectorAll('button[data-world-id]');
    expect(worldBtns.length).toBe(8);
    expect(worldBtns.filter((b) => b.tabIndex === 0).length).toBe(1);
    expect(worldBtns.filter((b) => b.tabIndex === -1).length).toBe(7);

    // Home/End jumps inside worldStrip
    worldBtns[0].focus();
    fakeDoc.dispatchKeyDown('End', worldBtns[0]);
    const lastWorldId = FLIGHT_WORLDS[FLIGHT_WORLDS.length - 1];
    expect(onSelectWorld).toHaveBeenLastCalledWith(lastWorldId);
    expect(fakeDoc.activeElement?.dataset.worldId).toBe(lastWorldId);
    expect(worldBtns.filter((b) => b.tabIndex === 0).length).toBe(1);
    expect(worldBtns.filter((b) => b.tabIndex === -1).length).toBe(7);
    expect(worldBtns[worldBtns.length - 1].tabIndex).toBe(0);

    fakeDoc.dispatchKeyDown('Home', fakeDoc.activeElement!);
    expect(onSelectWorld).toHaveBeenLastCalledWith(FLIGHT_WORLDS[0]);
    expect(fakeDoc.activeElement?.dataset.worldId).toBe(FLIGHT_WORLDS[0]);
    expect(worldBtns[0].tabIndex).toBe(0);

    // ArrowDown / ArrowUp on modeStrip
    onSelectWorld.mockClear();
    const modeBtns = mount.querySelector('.ls-mode-strip')!.querySelectorAll('button');
    modeBtns[0].focus();
    fakeDoc.dispatchKeyDown('ArrowDown', modeBtns[0]);
    expect(onSelectMode).toHaveBeenCalledTimes(1);
    const modeAfterDown = onSelectMode.mock.calls[0][0];
    expect(modeAfterDown).not.toBe('expedition');
    fakeDoc.dispatchKeyDown('ArrowUp', fakeDoc.activeElement!);
    expect(onSelectMode).toHaveBeenLastCalledWith('expedition');
    expect(onSelectWorld).not.toHaveBeenCalled();

    // ArrowDown / ArrowUp on craftStrip
    const craftBtns = mount.querySelector('.ls-craft-strip')!.querySelectorAll('button');
    craftBtns[0].focus();
    fakeDoc.dispatchKeyDown('ArrowDown', craftBtns[0]);
    expect(onSelectCraft).toHaveBeenLastCalledWith('velvet_saucer');
    fakeDoc.dispatchKeyDown('ArrowUp', fakeDoc.activeElement!);
    expect(onSelectCraft).toHaveBeenLastCalledWith('sol_drifter');
    expect(onSelectWorld).not.toHaveBeenCalled();
    ui.destroy();

    // 6b. Real LaminarApp verification via isolated dynamic import (zero readFileSync!):
    // - Hoverboard/Windsurf launch enters Expedition free-ride (expedition === true, 0 rivals, 0 rings)
    // - cycleTargetWorld ([/]) does NOT mutate targetWorld in Sortie mode
    // - completeVehicleTransition -> 'aircraft' resets stale trimPitch = 0 & clears _holdEngaged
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

    let capturedLandingCbs: LandingScreenCallbacks | null = null;
    let landingVisible = true;
    let lastSim: FluidSimEngine | null = null;
    const radioBarks: string[] = [];
    const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
    const rafQueue: Array<(t: number) => void> = [];

    const origCreateEl = appDoc.createElement.bind(appDoc);
    appDoc.createElement = (tag: string) => {
      const el = origCreateEl(tag);
      const origQS = el.querySelector.bind(el);
      el.querySelector = (sel: string) => origQS(sel) ?? origCreateEl('span');
      return el;
    };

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
        triggerArchThread = noop;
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
        telemetry = {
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
        checkServerStatus = async () => {};
        resetForEncounter = noop;
        getPolicy = () => null;
        tick = noop;
        getSnapshot = () => this.telemetry;
        requestTacticalAdvisory = async () => null;
      },
    }));

    await import('../src/main');
    expect(capturedLandingCbs).not.toBeNull();
    expect(lastSim).not.toBeNull();
    // Landing showcase defaults to Expedition region (0 calibration rings)
    expect(lastSim!.getPlayer()!.flight!.expedition).toBe(true);
    expect(lastSim!.encounter.calibrationRings.length).toBe(0);

    // Hoverboard launch enters Expedition free-ride with 0 rivals and 0 rings
    capturedLandingCbs!.onLaunch('hoverboard', 'calibration', 'sol_drifter');
    expect(lastSim!.getPlayer()!.flight!.expedition).toBe(true);
    expect(lastSim!.aircraft.length).toBe(1);
    expect(lastSim!.encounter.calibrationRings.length).toBe(0);
    expect(lastSim!.getVehicleMode()).toBe('hoverboard');

    // Windsurf launch enters Expedition free-ride with 0 rivals and 0 rings
    capturedLandingCbs!.onLaunch('windsurf', 'twin_mirrors', 'sol_drifter');
    expect(lastSim!.getPlayer()!.flight!.expedition).toBe(true);
    expect(lastSim!.aircraft.length).toBe(1);
    expect(lastSim!.encounter.calibrationRings.length).toBe(0);
    expect(lastSim!.getVehicleMode()).toBe('windsurf');

    // Test completeVehicleTransition -> 'aircraft' resets stale trimPitch = 0 & clears _holdEngaged
    const playerOnSpeeder = lastSim!.getPlayer()!;
    playerOnSpeeder.controls.trimPitch = 0.35;
    playerOnSpeeder.controls.pitch = 0.42;
    playerOnSpeeder.controls._holdEngaged = true;
    playerOnSpeeder.controls._holdPitchRad = 0.25;
    playerOnSpeeder.controls._holdBankRad = 0.18;
    radioBarks.length = 0;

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

    dispatchWinKey('KeyO', 'o');
    let tMs = 100;
    for (let i = 0; i < 120 && lastSim!.getVehicleMode() !== 'aircraft'; i++) {
      const cb = rafQueue.shift();
      if (!cb) break;
      tMs += 50;
      cb(tMs);
    }
    expect(lastSim!.getVehicleMode()).toBe('aircraft');
    const reboarded = lastSim!.getPlayer()!;
    expect(reboarded.controls.trimPitch).toBe(0);
    expect(reboarded.controls.pitch).toBe(0);
    expect(reboarded.controls._holdEngaged).toBe(false);
    expect(reboarded.controls._holdPitchRad).toBe(0);
    expect(reboarded.controls._holdBankRad).toBe(0);
    expect(radioBarks.some((b) => b.includes('SAFE CLIMB TRIM'))).toBe(true);

    // Sortie launch disables Expedition, and cycleTargetWorld ([/]) must NOT mutate targetWorld
    capturedLandingCbs!.onLaunch('sortie', 'calibration', 'sol_drifter');
    const sortiePlayer = lastSim!.getPlayer()!;
    expect(flightOf(sortiePlayer).expedition).toBe(false);
    const initialTarget = flightOf(sortiePlayer).targetWorld;
    radioBarks.length = 0;
    dispatchWinKey('BracketRight', ']');
    dispatchWinKey('BracketLeft', '[');
    expect(flightOf(sortiePlayer).targetWorld).toBe(initialTarget);
    expect(radioBarks.some((b) => b.includes('ORBITAL TRANSIT REQUIRES EXPEDITION MODE'))).toBe(true);
  });

  it('7. Zero-GC scratch buffers (sampleDockSurface, normalAt, biomeWeightsAt) and hoverboard waterline spray (waterY + 0.06)', () => {
    // 7a. sampleDockSurface returns exact scratch reference on hit, null + onDock=false on miss
    const calEnc = getEncounterById('calibration');
    const calTerrain = new RegionTerrain(calEnc.terrainConfig);
    const docks = getWorldLandingDocks(calEnc.terrainConfig.biome, calTerrain, calEnc.climateConfig);
    expect(docks.length).toBeGreaterThan(0);
    const dockScratch: DockSurfaceSample = {
      onDock: false,
      deckY: 0,
      normal: vec3(0, 1, 0),
      dockId: '',
    };
    const hitRes = sampleDockSurface(docks, docks[0].pos.x, docks[0].pos.z, dockScratch);
    expect(hitRes).toBe(dockScratch);
    expect(dockScratch.onDock).toBe(true);
    expect(dockScratch.dockId).toBe(docks[0].id);

    const missRes = sampleDockSurface(docks, 99999, 99999, dockScratch);
    expect(missRes).toBeNull();
    expect(dockScratch.onDock).toBe(false);

    // 7b. TerrainField.normalAt(..., scratch) & biomeWeightsAt(..., scratch) return exact scratch reference
    const gaiaEnc = getEncounterById('grand_harmonic');
    const gaiaField = new TerrainField(gaiaEnc.terrainConfig);
    const nScratch = vec3(0, 0, 0);
    const nRef = gaiaField.normalAt(120, -240, nScratch);
    expect(nRef).toBe(nScratch);
    const nFresh = gaiaField.normalAt(120, -240);
    expect(nScratch).toEqual(nFresh);

    const bScratch: BiomeWeights = { alpine: 0, jungle: 0, desert: 0, ocean: 0 };
    const bRef = gaiaField.biomeWeightsAt(120, -240, bScratch);
    expect(bRef).toBe(bScratch);
    const bFresh = gaiaField.biomeWeightsAt(120, -240);
    expect(bScratch).toEqual(bFresh);
    expect(bScratch.alpine + bScratch.jungle + bScratch.desert + bScratch.ocean).toBeCloseTo(1, 6);

    // 7c. Hoverboard water spray spawns at waterline (waterY + 0.06), not mid-air (activePos.y - 0.40)
    stubCanvasDocument();
    const oceanEnc = getEncounterById('twin_mirrors');
    const oceanTerrain = new RegionTerrain(oceanEnc.terrainConfig);
    const scene = createSpeederScene();
    try {
      scene.syncWorld(oceanEnc.terrainConfig.biome, oceanTerrain, oceanEnc.climateConfig, []);
      let sprayMesh: THREE.InstancedMesh | null = null;
      scene.root.traverse((obj) => {
        if (
          obj instanceof THREE.InstancedMesh &&
          obj.geometry instanceof THREE.SphereGeometry &&
          obj.material instanceof THREE.ShaderMaterial &&
          obj.material.uniforms?.uSunDirWorld
        ) {
          sprayMesh = obj;
        }
      });
      expect(sprayMesh).not.toBeNull();

      const wsSample = createEmptyWaterSample();
      sampleWaterSurface(
        oceanEnc.terrainConfig.biome,
        oceanEnc.climateConfig.waterLevel,
        -400,
        -1200,
        1.0,
        undefined,
        wsSample,
        oceanTerrain
      );
      const waterY = wsSample.waterY;
      const hb = createHoverboardState(vec3(-400, waterY + 1.8, -1200), 0);
      hb.vel = vec3(0, 0, -20);
      hb.isOverWater = true;
      hb.hoverHeightM = 1.8;
      hb.airtimeSec = 0;
      hb.sprayIntensity = 1.0;

      const ws = createWindsurfState(vec3(0, 0, 0), 0);
      const camOut = {
        active: false,
        pos: vec3(0, 0, 0),
        lookAt: vec3(0, 0, 0),
        fovDeg: 64,
      };
      scene.update(
        {
          mode: 'hoverboard',
          transition: {
            active: false,
            direction: 'dismount',
            fromMode: 'aircraft',
            toMode: 'hoverboard',
            craftTier: 'sol_drifter',
            progress: 1,
            durationSec: 1,
            cameraPos: vec3(0, 0, 0),
            cameraLookAt: vec3(0, 0, 0),
            canopyOpen: 0,
            rampDeploy: 0,
            pilotWorldPos: vec3(-400, waterY + 1.8, -1200),
            pilotYaw: 0,
            pilotPose: 'hoverboard_stance',
            parkedCraftPos: vec3(0, 0, 0),
            parkedCraftYaw: 0,
            parkedOnWater: false,
          },
          parkedCraftPos: vec3(0, 0, 0),
          parkedCraftYaw: 0,
          parkedOnWater: false,
          hoverboard: hb,
          windsurf: ws,
          hoverDeployAlpha: 1,
          windsurfRigRaiseAlpha: 0,
          magFlashPulse: 0,
          tierAccentHex: CRAFT_SPECS.sol_drifter.accentColorHex,
          biome: oceanEnc.terrainConfig.biome,
          terrain: oceanTerrain,
          climate: oceanEnc.climateConfig,
          docks: [],
          cameraMode: 'chase',
          dt: 0.05,
          simTime: 1.0,
          agsmActive: false,
        },
        camOut
      );

      expect(sprayMesh!.count).toBeGreaterThan(0);
      const matArr = sprayMesh!.instanceMatrix.array as Float32Array;
      for (let i = 0; i < sprayMesh!.count; i++) {
        const puffY = matArr[i * 16 + 13];
        // Emitted at live waterY + 0.06 (plus up to ~0.06m advection during the 0.05s step), never near activePos.y - 0.40 = waterY + 1.4
        expect(Math.abs(puffY - (waterY + 0.06))).toBeLessThan(0.25);
        expect(puffY).toBeLessThan(waterY + 0.4);
      }
    } finally {
      scene.dispose();
    }
  });
});
