import * as fs from 'node:fs';
import * as path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import {
  computeChronosDartKeyframes,
  createChronosDartMount,
} from '../src/boarding/mountChronosDart';
import { createStardustMount } from '../src/boarding/mountStardust';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { transfer } from '../src/campaign/expedition';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { EmbodiedPilotRig } from '../src/cockpit/ikHands';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import {
  buildHyperRealTerrain,
  buildHyperRealWater,
} from '../src/render/environmentBuilders';
import { expeditionSky } from '../src/render/expeditionSky';
import { FlightHud } from '../src/render/hud';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel } from '../src/sim/aero';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { bodyAxes, clamp, vec3, type Quat, type Vec3 } from '../src/sim/math';
import {
  computeWorldAtmosphereProfile,
  getOrbitalDestinations,
  Passage,
} from '../src/sim/passage';
import { spawnHarmonicDisc } from '../src/sim/projectiles';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { ScenicLandmarkKind } from '../src/sim/terrain';
import type { AircraftState, CraftTierId, SimSignals } from '../src/sim/types';
import {
  createEmptyBoardingState,
  createEmptySpeederControl,
  type BoardingTransitionState,
} from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createHoverboardVisual } from '../src/speeders/hoverboardModel';
import { createWindsurfState, stepWindsurfDynamics } from '../src/speeders/windsurfDynamics';
import { getGroundRampsForBiome } from '../src/surface/groundRamps';
import { buildShoreDocksGroup, getWorldLandingDocks } from '../src/surface/shoreDocks';
import { buildSpeederPropsGroup, getSpeederPropsForBiome } from '../src/surface/speederProps';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenState,
  type LandingWorldCard,
} from '../src/ui/landingScreen';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

// ============================================================================
// Shared Headless Helpers
// ============================================================================

function quatFromEulerYXZ(rx: number, ry: number, rz: number): Quat {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

function quatFromHeadingAndPitch(bearingRad: number, noseY: number): Quat {
  // Forward in world frame for bearing b is (sin(b), 0, -cos(b)) scaled by sqrt(1 - noseY^2).
  const safeNy = clamp(noseY, -0.99, 0.99);
  const horiz = Math.sqrt(Math.max(0, 1 - safeNy * safeNy));
  const fx = Math.sin(bearingRad) * horiz;
  const fz = -Math.cos(bearingRad) * horiz;
  const fwd = new THREE.Vector3(fx, safeNy, fz).normalize();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(fwd, worldUp).normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
  const basis = new THREE.Matrix4().makeBasis(right, up, fwd.clone().negate());
  const q = new THREE.Quaternion().setFromRotationMatrix(basis);
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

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
    quat?: Quat;
    harmonicCapacitor?: boolean;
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
          harmonicCapacitor: options?.harmonicCapacitor ?? false,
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

function disposeAll(items: Array<{ dispose(): void }>): void {
  const seen = new Set<{ dispose(): void }>();
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      item.dispose();
    }
  }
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

function extractDeclaredGlslUniforms(src: string): string[] {
  const out: string[] = [];
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const re = /\buniform\s+(?:highp|mediump|lowp\s+)?\w+\s+([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.trim().replace(/\s*\[[^\]]*\]\s*$/, '');
      if (/^[A-Za-z_]\w*$/.test(name)) out.push(name);
    }
  }
  return out;
}

function findDeadGlslUniforms(mat: THREE.ShaderMaterial): string[] {
  const dead: string[] = [];
  const stripComments = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const vert = stripComments(mat.vertexShader);
  const frag = stripComments(mat.fragmentShader);
  const usedNames = new Set([
    ...extractDeclaredGlslUniforms(vert),
    ...extractDeclaredGlslUniforms(frag),
  ]);
  const stripUniformStmts = (s: string) =>
    s.replace(/\buniform\s+(?:highp|mediump|lowp\s+)?\w+\s+[^;]+;/g, '');
  const bodyWithoutDecls = `${stripUniformStmts(vert)}\n${stripUniformStmts(frag)}`;
  for (const name of Object.keys(mat.uniforms)) {
    if (!usedNames.has(name)) {
      dead.push(name);
      continue;
    }
    const refRe = new RegExp(`\\b${name}\\b`);
    if (!refRe.test(bodyWithoutDecls)) {
      dead.push(name);
    }
  }
  return dead;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (entry.isFile() && /\.(ts|tsx|glsl)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// ============================================================================
// Minimal DOM Stub with Browser-Faithful Focus Loss on replaceChildren()
// ============================================================================

type FakeListener = (ev: FakeEvent) => void;

interface FakeEvent {
  type: string;
  key: string;
  target: FakeNode | null;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function makeFakeEvent(type: string, opts: { key?: string; target?: FakeNode | null } = {}): FakeEvent {
  const ev: FakeEvent = {
    type,
    key: opts.key ?? '',
    target: opts.target ?? null,
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      /* noop */
    },
  };
  return ev;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  const tagMatch = selector.match(/^[a-zA-Z0-9_-]+/);
  const classMatches = [...selector.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  const idMatch = selector.match(/#([a-zA-Z0-9_-]+)/);
  if (tagMatch && el.tagName !== tagMatch[0].toUpperCase()) return false;
  if (idMatch && el.id !== idMatch[1]) return false;
  for (const cls of classMatches) {
    if (!el.classList.contains(cls)) return false;
  }
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(selector)) !== null) {
    const val = el.getAttribute(m[1]);
    if (val === null) return false;
    if (m[2] !== undefined && val !== m[2]) return false;
  }
  return true;
}

class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue = '';
  constructor(value = '') {
    this.nodeValue = value;
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child instanceof FakeElement && child.tagName === '#FRAGMENT') {
      const items = [...child.childNodes];
      child.childNodes = [];
      for (const item of items) this.appendChild(item);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force !== undefined ? force : !this.set.has(token);
    if (shouldAdd) this.set.add(token);
    else this.set.delete(token);
    return shouldAdd;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  setFromString(val: string): void {
    this.set.clear();
    for (const t of val.split(/\s+/)) if (t) this.set.add(t);
  }
  toString(): string {
    return [...this.set].join(' ');
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  id = '';
  type = '';
  tabIndex = 0;
  disabled = false;
  hidden = false;
  classList = new FakeClassList();
  attrs = new Map<string, string>();
  style: Record<string, unknown> & { setProperty(k: string, v: string): void; removeProperty(k: string): void } = {
    setProperty: () => undefined,
    removeProperty: () => undefined,
  };
  dataset: Record<string, string>;
  listeners = new Map<string, FakeListener[]>();
  scrollIntoView = vi.fn();
  replaceChildrenCount = 0;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy(
      {},
      {
        get: (_target, prop: string) => {
          const attr = `data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
          return this.attrs.get(attr);
        },
        set: (_target, prop: string, value: string) => {
          const attr = `data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
          this.attrs.set(attr, String(value));
          return true;
        },
      }
    );
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    this.classList.setFromString(val);
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof FakeElement ? c.textContent : c.nodeValue))
      .join('');
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(new FakeNode(val));
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.classList.setFromString(str);
    if (name === 'type') this.type = str;
    if (name === 'tabindex') this.tabIndex = Number(str);
  }
  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'type') return this.type || null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? new FakeNode(n) : n);
    }
  }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    this.replaceChildrenCount += 1;
    // Match real browser behavior: detaching the focused descendant drops activeElement to body.
    const doc = (
      globalThis as unknown as { document?: { activeElement: FakeElement | null; body: FakeElement } }
    ).document;
    if (doc && doc.activeElement && this.contains(doc.activeElement)) {
      doc.activeElement = doc.body;
    }
    this.childNodes = [];
    this.append(...nodes);
  }
  contains(node: FakeNode | null): boolean {
    let cur: FakeNode | null = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur instanceof FakeElement && matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  addEventListener(type: string, fn: FakeListener): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: FakeListener): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  focus(): void {
    const doc = (globalThis as { document?: { activeElement: FakeElement | null } }).document;
    if (doc) doc.activeElement = this;
  }
  click(): void {
    if (this.disabled) return;
    const ev = makeFakeEvent('click', { target: this });
    for (const fn of [...(this.listeners.get('click') ?? [])]) fn(ev);
  }
  showModal(): void {
    this.setAttribute('open', '');
  }
  close(): void {
    this.removeAttribute('open');
  }
}

function installFocusFaithfulDom() {
  const docListeners = new Map<string, FakeListener[]>();
  const winListeners = new Map<string, FakeListener[]>();
  const body = new FakeElement('body');
  const fakeDoc = {
    body,
    activeElement: body as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#fragment'),
    createTextNode: (t: string) => new FakeNode(t),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    addEventListener: (type: string, fn: FakeListener) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: FakeListener) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchKeyDown: (key: string, target?: FakeElement | null): FakeEvent => {
      const ev = makeFakeEvent('keydown', { key, target: target ?? body });
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
      for (const fn of [...(docListeners.get('keydown') ?? [])]) fn(ev);
      return ev;
    },
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (type: string, fn: FakeListener) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: FakeListener) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    requestAnimationFrame: (fn: () => void) => {
      fn();
      return 0;
    },
    cancelAnimationFrame: vi.fn(),
  };
  vi.stubGlobal('document', fakeDoc);
  vi.stubGlobal('window', fakeWin);
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLButtonElement', FakeElement);
  vi.stubGlobal('HTMLDialogElement', class FakeDialogElement extends FakeElement {});
  vi.stubGlobal('HTMLInputElement', class FakeInputElement extends FakeElement {});
  vi.stubGlobal('HTMLTextAreaElement', class FakeTextAreaElement extends FakeElement {});
  vi.stubGlobal('HTMLSelectElement', class FakeSelectElement extends FakeElement {});
  return { fakeDoc, fakeWin, body };
}

function makeLandingState(
  overrides: {
    activeWorldId?: FlightWorld;
    activeCraftTier?: CraftTierId;
    activeMode?: LandingMode;
    labUnlock?: boolean;
  } = {}
): LandingScreenState {
  const activeWorldId = overrides.activeWorldId ?? 'calibration';
  const activeCraftTier = overrides.activeCraftTier ?? 'sol_drifter';
  const activeMode = overrides.activeMode ?? 'expedition';
  const labUnlock = overrides.labUnlock ?? false;

  const worlds: LandingWorldCard[] = FLIGHT_WORLDS.map((w, i) => {
    const enc = getEncounterById(w);
    return {
      id: w,
      name: enc.title,
      biomeTag: enc.terrainConfig.biome,
      gravityG: enc.planetarySystem.surfaceGravity / 9.80665,
      tempC: enc.climateConfig.seaLevelTempC,
      karmanAltitudeM: 1200,
      charted: i === 0,
      accentColor: '#42ffd2',
    };
  });
  const crafts: LandingCraftCard[] = CRAFT_TIER_IDS.map((tier, i) => ({
    id: tier,
    tierNumber: (i + 1) as 1 | 2 | 3 | 4,
    codeName: `T${i + 1}`,
    title: tier.toUpperCase(),
    tagline: `Craft ${i + 1}`,
    accentColor: '#42ffd2',
    owned: i <= 1,
    selected: tier === activeCraftTier,
  }));
  return {
    worlds,
    crafts,
    dossier: {
      xp: 1250,
      credits: 400,
      discoveredCount: 1,
      totalWorlds: FLIGHT_WORLDS.length,
      cradleRatingG: 7.5,
      peakMach: 0.72,
      peakG: 6.4,
      bestFlowChain: 4,
      labUnlockActive: labUnlock,
      activeWorldId,
      activeCraftId: activeCraftTier,
      activeMode,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ============================================================================
// R1 — Aero: Vacuum Buffet/Mach, T2 PG-Scaled effectiveCl, Single-Place Icing, Capacitor Spin
// ============================================================================

describe('R1 Aero regressions', () => {
  it('yields zero buffet torque and machNumber === 0 in hard vacuum (rho=0) across all 4 tiers', () => {
    const flow = new FlowField();
    const sample = flow.sample(vec3(0, 1600, 0), 0);
    sample.density = 0;
    sample.velocity = vec3(0, 0, 0);
    sample.turbulence = 1.0;

    for (const tier of CRAFT_TIER_IDS) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 1600, 0),
        vel: vec3(0, -140, -180),
        quat: quatFromEulerYXZ(0.5, 0, 0), // high AoA where stall buffet would fire if qBody wasn't gated
      });
      craft.omega = vec3(0, 0, 0);
      craft._propulsion = undefined;
      craft.controls = { ...craft.controls, pitch: 0, roll: 0, yaw: 0, throttle: 0 };
      const model = createAeroModel(tier);
      const wrench = model.computeWrench(craft, flow, sample, FIXED_DT, 1.0, 0);
      expect(wrench.machNumber, `${tier} machNumber in vacuum`).toBe(0);
      expect(
        {
          x: wrench.torqueBody.x || 0,
          y: wrench.torqueBody.y || 0,
          z: wrench.torqueBody.z || 0,
        },
        `${tier} torqueBody in vacuum`
      ).toEqual({ x: 0, y: 0, z: 0 });
    }
  });

  it('T2 velvet_saucer effectiveCl matches PG-scaled aeroLift / (q * wingArea)', () => {
    const flow = new FlowField();
    const sample = flow.sample(vec3(0, 260, 0), 0);
    sample.density = 1.225;
    sample.velocity = vec3(0, 0, 0);
    sample.turbulence = 0;

    // Transonic flight at ~288 m/s (Mach ~0.85 at 15C) with noticeable AoA
    const { craft } = createSimForTier('velvet_saucer', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, -32, -286),
      quat: quatFromEulerYXZ(0.08, 0, 0),
    });
    craft.aero.tempC = 15;
    craft.controls = { ...craft.controls, throttle: 0, pitch: 0, roll: 0, yaw: 0 };
    const model = createAeroModel('velvet_saucer');
    const wrench = model.computeWrench(craft, flow, sample, FIXED_DT, 0.5, 0);

    expect(wrench.machNumber).toBeGreaterThan(0.75);
    expect(wrench.prandtlGlauertFactor).toBeGreaterThan(1.0);

    const axes = bodyAxes(craft.quat);
    const vRelBody = vec3(
      craft.vel.x * axes.right.x + craft.vel.y * axes.right.y + craft.vel.z * axes.right.z,
      craft.vel.x * axes.up.x + craft.vel.y * axes.up.y + craft.vel.z * axes.up.z,
      -(craft.vel.x * axes.forward.x + craft.vel.y * axes.forward.y + craft.vel.z * axes.forward.z)
    );
    const airspeed = Math.hypot(vRelBody.x, vRelBody.y, vRelBody.z);
    const qBody = 0.5 * sample.density * airspeed * airspeed;
    const derivedCl = wrench.liftTotal / (qBody * craft.wingArea);
    expect(Math.abs(wrench.effectiveCl - derivedCl)).toBeLessThan(1e-12);
  });

  it('applies uniform single-place (1 - 0.12 * icingFactor) stallMargin penalty across all 4 tiers', () => {
    const flow = new FlowField();
    const sample = flow.sample(vec3(0, 260, 0), 0);
    sample.density = 1.225;
    sample.velocity = vec3(0, 0, 0);
    sample.turbulence = 0;

    for (const tier of CRAFT_TIER_IDS) {
      const { craft: clean } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 260, 0),
        vel: vec3(0, 0, -90),
        quat: quatFromEulerYXZ(0.02, 0, 0),
      });
      const { craft: iced } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 260, 0),
        vel: vec3(0, 0, -90),
        quat: quatFromEulerYXZ(0.02, 0, 0),
      });
      clean._icingFactor = 0;
      clean.aero.icingFactor = 0;
      iced._icingFactor = 1;
      iced.aero.icingFactor = 1;

      const wClean = createAeroModel(tier).computeWrench(clean, flow, sample, FIXED_DT, 1.0, 0);
      const wIced = createAeroModel(tier).computeWrench(iced, flow, sample, FIXED_DT, 1.0, 0);
      const ratio = wIced.stallMargin / wClean.stallMargin;
      // Single-place 0.88x factor (allowing small extra alpha/sepX shift for icing on stall angle)
      expect(ratio, `${tier} icing stallMargin ratio`).toBeGreaterThanOrEqual(0.84);
      expect(ratio, `${tier} icing stallMargin ratio`).toBeLessThanOrEqual(0.92);
      // Verify FluidSimEngine.step() passes through computeWrench().stallMargin once (no second 0.88x factor)
      const runStepped = (ice: number) => {
        const { sim, craft } = createSimForTier(tier, 'borealis_fjord', {
          pos: vec3(0, 260, 0),
          vel: vec3(0, 0, -90),
          quat: quatFromEulerYXZ(0.02, 0, 0),
        });
        craft._icingFactor = ice;
        craft.aero.icingFactor = ice;
        sim.step({}, FIXED_DT);
        return {
          stallMargin: craft.aero.stallMargin,
          cd: craft.aero.cd,
          icingFactor: craft.aero.icingFactor,
        };
      };
      const stepClean = runStepped(0);
      const stepIced = runStepped(1);
      expect(stepIced.icingFactor, `${tier} stepped icingFactor active`).toBeGreaterThan(0.95);
      expect(stepIced.cd, `${tier} stepped icing increases drag`).toBeGreaterThan(stepClean.cd);
      const stepRatio = stepIced.stallMargin / stepClean.stallMargin;
      expect(stepRatio, `${tier} stepped icing stallMargin ratio`).toBeGreaterThanOrEqual(0.84);
      expect(stepRatio, `${tier} stepped icing stallMargin ratio`).toBeLessThanOrEqual(0.92);
      expect(Math.abs(stepRatio - ratio), `${tier} step vs wrench stallMargin ratio parity`).toBeLessThan(0.03);
    }
  });

  it('harmonicCapacitor amplifies projectile spinRate by exact 1.25x', () => {
    for (const overdrive of [false, true]) {
      const { craft: baseCraft } = createSimForTier('sol_drifter', 'calibration', {
        harmonicCapacitor: false,
      });
      const { craft: capCraft } = createSimForTier('sol_drifter', 'calibration', {
        harmonicCapacitor: true,
      });
      baseCraft.controls.roll = 0.6;
      capCraft.controls.roll = 0.6;

      const baseDisc = spawnHarmonicDisc(baseCraft, overdrive);
      const capDisc = spawnHarmonicDisc(capCraft, overdrive);
      expect(capDisc.spinRate / baseDisc.spinRate).toBeCloseTo(1.25, 10);
    }
  });
});

// ============================================================================
// R2 — Cockpit Interior Matte Materials
// ============================================================================

describe('R2 Cockpit Interior matte material regressions', () => {
  it('interior CWP/dial/CRT/T4 matte materials omit brushedAluminum.roughnessMap and stay roughness >= 0.80, envMapIntensity <= 0.25', () => {
    stubCanvasDocument();
    // Verify actual runtime MeshStandardMaterials across all 4 built cockpits for matte interior colors
    const targetHexes = new Set([
      0x0f1c1a, // CWP chronos housing
      0x1e1a30, // crtBezelMat
      0xa4aebc, // crtTrimMat
      0x090b10, // darkRecessMat / cavityMat
      0xc29c4c, // goldTrimMat
      0xaab4c4, // gravitometer matte chromeMat
      0x1b1f2c, // T1 dialHoodMat
      0x1e222a, // T2 eqHousingMat
    ]);
    const chronosSignatureHexes = new Set([0x0d1e1b, 0x5c726d, 0x38e8a8]);
    const seenChronosSig = new Set<number>();
    const seenHexes = new Set<number>();
    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      let checked = 0;
      let checkedChronosMatte = 0;
      const geos = new Set<THREE.BufferGeometry>();
      const matsToDispose = new Set<THREE.Material>();
      cockpit.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        geos.add(obj.geometry);
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          matsToDispose.add(mat);
          if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
          const hex = mat.color.getHex();
          if (tier === 'chronos_dart' && chronosSignatureHexes.has(hex)) {
            seenChronosSig.add(hex);
            expect(mat.roughnessMap, `chronos signature 0x${mat.color.getHexString()} roughnessMap`).toBeNull();
          }
          if (!targetHexes.has(hex)) continue;
          // Canopy bow brushedAlloyMat shares chronos_dart shellColorHex 0x0f1c1a
          // with matte CWP housingMat; skip only its exact brushed-alloy signature.
          if (
            hex === 0x0f1c1a &&
            Math.abs(mat.metalness - 0.68) < 1e-4 &&
            Math.abs(mat.bumpScale - 0.0045) < 1e-5
          ) {
            continue;
          }
          checked += 1;
          seenHexes.add(hex);
          if (tier === 'chronos_dart' && hex === 0x0f1c1a) checkedChronosMatte += 1;
          expect(mat.roughnessMap, `${tier} matte 0x${mat.color.getHexString()} roughnessMap`).toBeNull();
          expect(mat.roughness, `${tier} matte 0x${mat.color.getHexString()} roughness`).toBeGreaterThanOrEqual(0.8);
          expect(mat.envMapIntensity, `${tier} matte 0x${mat.color.getHexString()} envMapIntensity`).toBeLessThanOrEqual(0.25);
        }
      });
      expect(checked, `${tier} should expose built matte interior materials`).toBeGreaterThan(0);
      if (tier === 'chronos_dart') {
        expect(checkedChronosMatte, 'chronos_dart must verify matte CWP 0x0f1c1a meshes').toBeGreaterThan(0);
      }
      for (const g of geos) g.dispose();
      for (const m of matsToDispose) m.dispose();
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }
    expect(seenHexes.size, 'all target matte interior hexes should be verified at runtime').toBe(
      targetHexes.size
    );
    expect(seenChronosSig.size, 'all chronos_dart signature finishes should be verified at runtime').toBe(
      chronosSignatureHexes.size
    );
  });
});

// ============================================================================
// R3 — 8-World RegionTerrain(extended = true) POIs & orion_ridge Twilight Slate
// ============================================================================

describe('R3 8-World RegionTerrain(extended = true) POIs & shader regressions', () => {
  it('validates all 70 POIs across all 8 worlds: 0 dry underwater, 0 ocean rigs on land, and <6m crown rise on fixed sites', () => {
    const DRY_KINDS = new Set<ScenicLandmarkKind>(['observatory_dome', 'solar_array', 'volcano_vent']);
    const CROWN_CHECK_IDS = new Set([
      'borealis_observatory_1',
      'orion_observatory_e',
      'calypso_observatory_outer_e',
      'orion_solar_w',
    ]);

    let totalPois = 0;
    let dryUnder = 0;
    let rigDry = 0;
    const crownSeen = new Set<string>();

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const wl = enc.climateConfig.waterLevel;
      const pois = terrain.placeLandmarksForBiome();
      totalPois += pois.length;

      for (const poi of pois) {
        const hRT = terrain.heightAt(poi.pos.x, poi.pos.z);
        if (DRY_KINDS.has(poi.kind) && wl > -900) {
          const dryM = hRT - wl;
          if (dryM <= 0) dryUnder += 1;
          expect(dryM, `${world}/${poi.id} dryM`).toBeGreaterThan(0);
        }
        if (poi.kind === 'ocean_rig') {
          const depth = wl - hRT;
          if (depth <= 0) rigDry += 1;
          expect(depth, `${world}/${poi.id} ocean rig depth`).toBeGreaterThan(0);
        }
        if (CROWN_CHECK_IDS.has(poi.id)) {
          crownSeen.add(poi.id);
          const rBase = poi.kind === 'solar_array' ? 16 : poi.span * 0.56;
          let maxRise = -Infinity;
          for (const rad of [rBase * 0.5, rBase]) {
            for (let i = 0; i < 16; i++) {
              const ang = (i / 16) * Math.PI * 2;
              const sampleH = terrain.heightAt(
                poi.pos.x + Math.cos(ang) * rad,
                poi.pos.z + Math.sin(ang) * rad
              );
              maxRise = Math.max(maxRise, sampleH - hRT);
            }
          }
          expect(maxRise, `${world}/${poi.id} uphill terrain rise`).toBeLessThan(6.0);
        }
      }
    }

    expect(totalPois).toBe(70);
    expect(dryUnder).toBe(0);
    expect(rigDry).toBe(0);
    expect(crownSeen.size).toBe(4);
  });

  it('sets uTwilightSlateFactor === 1.0 strictly on orion_ridge and 0.0 on all other worlds', () => {
    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const disposables: Array<{ dispose(): void }> = [];
      const handle = buildHyperRealTerrain(terrain, enc.climateConfig, disposables);
      const expected = enc.terrainConfig.biome === 'orion_ridge' ? 1.0 : 0.0;
      expect(handle.uniforms.uTwilightSlateFactor.value, `${world} (${enc.terrainConfig.biome})`).toBe(
        expected
      );
      disposeAll(disposables);
    }
  }, 20_000);
});

// ============================================================================
// R4 — Breakout Circuit Release, Pitch Cutoff & Non-Circuit Arrival Bearing
// ============================================================================

describe('R4 Breakout & Arrival regressions', () => {
  it('North->NE (0.72), North->NW (-0.72), and South->SE (2.38) release N/S circuit hold and lock exact target world', () => {
    const dests = getOrbitalDestinations('calibration');
    const findByBearing = (b: number) =>
      dests.find((d) => Math.abs(Math.atan2(Math.sin(d.bearingRad - b), Math.cos(d.bearingRad - b))) < 0.05)!;

    const neTarget = findByBearing(0.72);
    const nwTarget = findByBearing(-0.72);
    const seTarget = findByBearing(2.38);
    expect(neTarget).toBeDefined();
    expect(nwTarget).toBeDefined();
    expect(seTarget).toBeDefined();

    const cases = [
      { initialBearing: 0, expectedInitial: adjacentWorld('calibration', 1), turnBearing: 0.72, expectedFinal: neTarget.world, label: 'N->NE' },
      { initialBearing: 0, expectedInitial: adjacentWorld('calibration', 1), turnBearing: -0.72, expectedFinal: nwTarget.world, label: 'N->NW' },
      { initialBearing: Math.PI, expectedInitial: adjacentWorld('calibration', -1), turnBearing: 2.38, expectedFinal: seTarget.world, label: 'S->SE' },
    ];

    for (const c of cases) {
      const enc = getEncounterById('calibration');
      const profile = computeWorldAtmosphereProfile(enc.planetarySystem);
      const alt = profile.karmanAltitudeM + 100;
      const { craft } = createSimForTier('sol_drifter', 'calibration', {
        expedition: true,
        pos: vec3(0, alt, 0),
        vel: vec3(Math.sin(c.initialBearing) * 180, 0, -Math.cos(c.initialBearing) * 180),
        quat: quatFromHeadingAndPitch(c.initialBearing, 0),
      });
      const passage = new Passage(false);
      const f = flightOf(craft);

      // Step 1: Acquire N or S circuit lock
      for (let i = 0; i < 40; i++) {
        craft.prevPos = { ...craft.pos };
        craft.pos.x += Math.sin(c.initialBearing) * 1.5;
        craft.pos.z += -Math.cos(c.initialBearing) * 1.5;
        craft.omega = vec3(0, 0, 0);
        passage.step(craft, profile);
      }
      expect(f.destination, `${c.label} initial circuit lock`).toBe(c.expectedInitial);

      // Step 2: Turn onto non-circuit bearing and dwell level
      craft.quat = quatFromHeadingAndPitch(c.turnBearing, 0);
      craft.omega = vec3(0, 0, 0);
      for (let i = 0; i < 90; i++) {
        craft.prevPos = { ...craft.pos };
        craft.pos.x += Math.sin(c.turnBearing) * 1.5;
        craft.pos.z += -Math.cos(c.turnBearing) * 1.5;
        passage.step(craft, profile);
      }
      expect(f.destination, `${c.label} released N/S and locked target`).toBe(c.expectedFinal);
    }
  });

  it('holds/locks non-circuit world cleanly at -0.15 nose-down pitch', () => {
    const enc = getEncounterById('calibration');
    const profile = computeWorldAtmosphereProfile(enc.planetarySystem);
    const dests = getOrbitalDestinations('calibration');
    const neTarget = dests[2];
    const alt = profile.karmanAltitudeM + 100;

    const { craft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, alt, 0),
      vel: vec3(Math.sin(neTarget.bearingRad) * 180, -25, -Math.cos(neTarget.bearingRad) * 180),
      quat: quatFromHeadingAndPitch(neTarget.bearingRad, -0.15),
    });
    const passage = new Passage(false);
    const f = flightOf(craft);

    for (let i = 0; i < 90; i++) {
      craft.prevPos = { ...craft.pos };
      craft.pos.x += Math.sin(neTarget.bearingRad) * 1.5;
      craft.pos.z += -Math.cos(neTarget.bearingRad) * 1.5;
      craft.omega = vec3(0, 0, 0);
      passage.step(craft, profile);
    }
    expect(f.destination).toBe(neTarget.world);
    expect(f.transit).toBeGreaterThan(0);
  });

  it('East transfer sets arrivalBearingRad = Math.PI/2 and expeditionSky orients arrival disc along (sin(b), -0.30, -cos(b))', () => {
    const enc = getEncounterById('calibration');
    const profile = computeWorldAtmosphereProfile(enc.planetarySystem);
    const alt = profile.karmanAltitudeM + 120;
    const { sim, craft } = createSimForTier('sol_drifter', 'calibration', {
      expedition: true,
      pos: vec3(0, alt, 0),
      vel: vec3(200, -15, 0),
      quat: quatFromHeadingAndPitch(Math.PI / 2, -0.05),
    });
    const f = flightOf(craft);
    f.destination = getOrbitalDestinations('calibration')[2].world;
    f.transit = 1;
    f.breakoutProgress = 1;

    const nextEnc = transfer(sim);
    expect(nextEnc).not.toBeNull();
    expect(sim.passage.inbound).toBe(true);
    expect(sim.passage.arrivalBearingRad).toBeCloseTo(Math.PI / 2, 6);

    const sky = expeditionSky(sim);
    const mat = sky.mesh.material as THREE.ShaderMaterial;
    const destProfile = computeWorldAtmosphereProfile(sim.gravity.system);
    sky.update(vec3(0, destProfile.karmanAltitudeM + 80, 0), destProfile.breakoutStartM);

    const expectedAxis = new THREE.Vector3(Math.sin(Math.PI / 2), -0.3, -Math.cos(Math.PI / 2)).normalize();
    expect(mat.uniforms.uArrivalBearingActive.value).toBe(1);
    expect(mat.uniforms.uArrivalAxis.value.distanceTo(expectedAxis)).toBeLessThan(1e-6);

    // Fallback when arrivalBearingRad is cleared/non-finite
    sim.passage.arrivalBearingRad = undefined;
    sky.update(vec3(0, destProfile.karmanAltitudeM + 80, 0), destProfile.breakoutStartM);
    expect(mat.uniforms.uArrivalBearingActive.value).toBe(0);

    // breakoutStartM affects uBlend directly
    const midY = (destProfile.breakoutStartM + 60 + destProfile.karmanAltitudeM) * 0.5;
    const blendA = sky.update(vec3(0, midY, 0), destProfile.breakoutStartM);
    const blendB = sky.update(vec3(0, midY, 0), destProfile.karmanAltitudeM - 80);
    expect(blendA).toBeGreaterThan(blendB);

    sky.mesh.geometry.dispose();
    mat.dispose();
  });
});

// ============================================================================
// R5 — Windsurf Boom Grip IK, Headless EmbodiedPilotRig & Local HUD Pitch
// ============================================================================

describe('R5 Pilot, Boom Grip & Local HUD Pitch regressions', () => {
  it('keeps windsurf pilot windward with both hands within 0.08 m of wishbone boom rail across [-1.1..1.1]', () => {
    const enc = getEncounterById('calibration');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const scene = createSpeederScene();
    scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);

    const ws = createWindsurfState(vec3(0, 20, 0), 0);
    ws.isOverWater = true;
    ws.foiling = true;
    ws.foilHeightM = 0.72;
    ws.foilDeploy = 1;
    ws.apparentWindSpeed = 24;
    ws.active = true;

    const hb = createHoverboardState(vec3(0, 20, 0), 0);
    const camOut: SpeederSceneCameraOut = {
      active: false,
      pos: vec3(0, 0, 0),
      lookAt: vec3(0, 0, 0),
      fovDeg: 64,
    };

    const boomFore = new THREE.Vector3();
    const boomAft = new THREE.Vector3();
    const boomMid = new THREE.Vector3();
    const pelvisW = new THREE.Vector3();
    const handLW = new THREE.Vector3();
    const handRW = new THREE.Vector3();
    const seg = new THREE.Vector3();
    const pt = new THREE.Vector3();
    const proj = new THREE.Vector3();

    const distToSegment = (p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number => {
      seg.subVectors(b, a);
      const lenSq = seg.lengthSq();
      const t = lenSq > 1e-8 ? clamp(pt.subVectors(p, a).dot(seg) / lenSq, 0, 1) : 0;
      return proj.copy(a).addScaledVector(seg, t).distanceTo(p);
    };

    const angles = [-1.1, -0.5, -0.1, 0.1, 0.5, 1.1];
    let simTime = 0;
    for (const sailAngleRad of angles) {
      ws.sailAngleRad = sailAngleRad;
      // Settle sail & rig smoothing across 30 frames (1.5 s) before checking grip distance
      for (let i = 0; i < 30; i++) {
        simTime += 0.05;
        scene.update(
          {
            mode: 'windsurf',
            transition: createEmptyBoardingState(),
            hoverboard: hb,
            windsurf: ws,
            hoverDeployAlpha: 0,
            windsurfRigRaiseAlpha: 1,
            tierAccentHex: 0x42ffd2,
            biome: enc.terrainConfig.biome,
            terrain,
            climate: enc.climateConfig,
            docks: [],
            cameraMode: 'chase',
            dt: 0.05,
            simTime,
          },
          camOut
        );
      }

      scene.root.updateMatrixWorld(true);
      const boardPivot = scene.root.getObjectByName('windsurf-board-pivot')!;
      const boomAnchor = scene.root.getObjectByName('windsurf-boom-anchor')!;
      const pelvis = scene.root.getObjectByName('pilot3d_pelvis')!;
      const handL = scene.root.getObjectByName('pilot3d_hand_l')!;
      const handR = scene.root.getObjectByName('pilot3d_hand_r')!;
      expect(boardPivot).toBeDefined();
      expect(boomAnchor).toBeDefined();
      expect(pelvis).toBeDefined();
      expect(handL).toBeDefined();
      expect(handR).toBeDefined();

      const sailMesh = scene.root.getObjectByName('windsurf-mylar-sail')!;
      expect(sailMesh).toBeDefined();
      boomFore.set(0, 0, -0.18);
      boomAft.set(0, 0, 0.18);
      boomAnchor.localToWorld(boomFore);
      boomAnchor.localToWorld(boomAft);
      new THREE.Box3().setFromObject(sailMesh).getCenter(boomMid);
      boardPivot.worldToLocal(boomMid);

      pelvis.getWorldPosition(pelvisW);
      boardPivot.worldToLocal(pelvisW);

      // Strictly windward: pelvis lies on opposite X side to sail
      expect(pelvisW.x * boomMid.x, `sailAngleRad=${sailAngleRad} windward check`).toBeLessThan(0);

      handL.getWorldPosition(handLW);
      handR.getWorldPosition(handRW);
      const dL = distToSegment(handLW, boomFore, boomAft);
      const dR = distToSegment(handRW, boomFore, boomAft);
      expect(dL, `sailAngleRad=${sailAngleRad} handL->boom`).toBeLessThan(0.08);
      expect(dR, `sailAngleRad=${sailAngleRad} handR->boom`).toBeLessThan(0.08);
    }

    scene.dispose();
  });

  it('constructs EmbodiedPilotRig cleanly in headless Node with no document', () => {
    vi.stubGlobal('document', undefined);
    const rig = new EmbodiedPilotRig();
    expect(rig.group).toBeDefined();
    expect(rig.group.children.length).toBeGreaterThan(0);
    rig.dispose();
  });

  it('computes craft-local headPitchDelta via dot(camFwd, axes.up) across -60° dive and inverted flight in live FlightHud.update()', () => {
    const makeEl = (tag = 'div'): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const tokens = new Set<string>();
      const style: Record<string, unknown> = {
        display: '',
        opacity: '',
        setProperty(k: string, v: string) {
          style[k] = v;
        },
        removeProperty(k: string) {
          delete style[k];
        },
      };
      return {
        tagName: tag.toUpperCase(),
        innerHTML: '',
        textContent: '',
        className: '',
        hidden: false,
        dataset: {},
        style,
        children: [] as unknown[],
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
        appendChild: (c: unknown) => c,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
        querySelector: () => makeEl(),
        querySelectorAll: () => [],
      };
    };
    const elements = new Map<string, Record<string, unknown>>();
    const root = makeEl();
    root.querySelector = (sel: string) => {
      let node = elements.get(sel);
      if (!node) {
        node = makeEl();
        elements.set(sel, node);
      }
      return node;
    };
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    vi.stubGlobal('document', { createElement: (tag: string) => makeEl(tag) });

    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals, craft } = createSimForTier('sol_drifter', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;
    const dossier = createDefaultDossier();
    const fakeJev: JevTelemetrySnapshot = {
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

    const runHud = (craftQuat: Quat, headPitchRad: number) => {
      craft.quat = craftQuat;
      const axes = bodyAxes(craftQuat);
      // Place camera looking along craft forward pitched by headPitchRad around craft +X
      const c = Math.cos(headPitchRad);
      const s = Math.sin(headPitchRad);
      const fwd = new THREE.Vector3(
        axes.forward.x * c + axes.up.x * s,
        axes.forward.y * c + axes.up.y * s,
        axes.forward.z * c + axes.up.z * s
      ).normalize();
      const up = new THREE.Vector3(axes.up.x, axes.up.y, axes.up.z);
      cam.position.set(craft.pos.x, craft.pos.y, craft.pos.z);
      cam.up.copy(up);
      cam.lookAt(craft.pos.x + fwd.x * 10, craft.pos.y + fwd.y * 10, craft.pos.z + fwd.z * 10);
      cam.updateMatrixWorld(true);
      hud.update(sim, fakeRenderer, signals, dossier, fakeJev, 1 / 60);
      const reticle = elements.get('#hud-reticle-group')!;
      const clipRect = elements.get('#hud-ladder-clip-rect')!;
      const phenomenon = elements.get('#hud-phenomenon-cue')!;
      return {
        reticleDisplay: (reticle.style as Record<string, string>).display,
        reticleOpacity: Number((reticle.getAttribute as (k: string) => string)('opacity')),
        phenomenonOpacity: (phenomenon.style as Record<string, string>).opacity,
        clipHeight: Number((clipRect.getAttribute as (k: string) => string)('height')),
      };
    };

    const deg = (d: number) => (d * Math.PI) / 180;
    const orientations = [
      { label: 'level', q: quatFromEulerYXZ(0, 0, 0) },
      { label: 'dive_-60', q: quatFromEulerYXZ(deg(-60), 0, 0) },
      { label: 'inverted_180', q: quatFromEulerYXZ(0, 0, deg(180)) },
      { label: 'inverted_dive', q: quatFromEulerYXZ(deg(-60), 0, deg(180)) },
    ];

    for (const o of orientations) {
      const straight = runHud(o.q, 0);
      expect(straight.reticleDisplay, `${o.label} straight reticle display`).toBe('');
      expect(straight.reticleOpacity, `${o.label} straight reticle opacity`).toBeCloseTo(1, 2);
      expect(straight.phenomenonOpacity, `${o.label} straight cue opacity`).toBe('');

      const down = runHud(o.q, deg(-25));
      expect(down.reticleDisplay, `${o.label} down reticle display`).toBe('none');
      expect(down.reticleOpacity, `${o.label} down reticle opacity`).toBe(0);
      expect(down.phenomenonOpacity, `${o.label} down cue opacity`).toBe('0');
      expect(down.clipHeight, `${o.label} canopy clip aperture shrinks looking down`).toBeLessThan(
        straight.clipHeight
      );
    }
  });
});

// ============================================================================
// R6 — Manual Hoverboard & Windsurf Skill Sequences Emit PERFECT
// ============================================================================

describe('R6 Skill Sequences regressions', () => {
  it('emits PERFECT for manual hoverboard CARVE SLINGSHOT (prevCharge >= 0.92) and CLEAN below threshold', () => {
    const run = (charge: number) => {
      const { sim, craft } = createSimForTier('sol_drifter', 'grand_harmonic');
      sim.setVehicleMode('hoverboard');
      // Place on open desert flat far from any prop trigger so hit === null (pure manual trick)
      const gy = sim.terrain.heightAt(1200, 1200);
      const hb = sim.getHoverboardState();
      hb.pos = vec3(1200, gy + 0.85, 1200);
      hb.vel = vec3(0, 0, -24);
      hb.hoverHeightM = 0.85;
      hb.grounded = true;
      hb.charge = charge;
      hb.carveAngle = 0.72;

      const input = createEmptySpeederControl();
      input.forward = true;
      let fired = false;
      for (let i = 0; i < 6 && !fired; i++) {
        sim.stepSpeeder(input, 0.05);
        fired = hb.trickTriggeredThisTick;
      }

      const seq = sim.getSkillSequenceState(craft.id);
      expect(fired).toBe(true);
      expect(hb.trickLabel).toBe('CARVE SLINGSHOT');
      expect(seq?.triggeredThisTick).toBe(true);
      return seq?.timingGrade;
    };

    expect(run(0.95)).toBe('PERFECT');
    expect(run(0.80)).toBe('CLEAN');
  });

  it('emits PERFECT for windsurf high-speed FOIL JIBE (>= 26 m/s) and CLEAN below 26 m/s via real stepSpeeder', () => {
    const runJibe = (speed: number) => {
      const { sim, craft } = createSimForTier('sol_drifter', 'twin_mirrors');
      sim.setVehicleMode('windsurf');
      const wy = sim.climate.config.waterLevel;
      const ws = sim.getWindsurfState();
      ws.pos = vec3(-400, wy + 0.72, -1200);
      ws.headingRad = 0;
      ws.vel = vec3(0, 0, -speed);
      ws.isOverWater = true;
      ws.foiling = true;
      ws.foilDeploy = 1;
      ws.foilHeightM = 0.72;

      const input = createEmptySpeederControl();
      input.forward = true;
      input.left = true;
      input.trick = true;
      let grade = '';
      for (let i = 0; i < 20; i++) {
        ws.pos.x = -400;
        ws.pos.z = -1200;
        const h = Math.hypot(ws.vel.x, ws.vel.z) || 1;
        ws.vel.x = (ws.vel.x / h) * speed;
        ws.vel.z = (ws.vel.z / h) * speed;
        sim.stepSpeeder(input, 0.05);
        if (ws.trickTriggeredThisTick && ws.trickLabel === 'FOIL JIBE') {
          grade = sim.getSkillSequenceState(craft.id)?.timingGrade ?? '';
          break;
        }
      }
      return grade;
    };

    expect(runJibe(28)).toBe('PERFECT');
    expect(runJibe(18)).toBe('CLEAN');
  });

  it('emits PERFECT for windsurf high-speed RAMP AIR (>= 26 m/s) and CLEAN below 26 m/s via real stepSpeeder', () => {
    const runRampAir = (speed: number) => {
      const { sim, enc, craft } = createSimForTier('sol_drifter', 'calibration');
      sim.setVehicleMode('windsurf');
      const r = getGroundRampsForBiome(enc.terrainConfig.biome)[0];
      const fx = -Math.sin(r.yaw);
      const fz = -Math.cos(r.yaw);
      const ws = sim.getWindsurfState();
      ws.pos = vec3(
        r.x + fx * (-r.length * 0.2),
        sim.terrain.heightAt(r.x, r.z) + 2,
        r.z + fz * (-r.length * 0.2)
      );
      ws.headingRad = r.yaw;
      ws.vel = vec3(fx * speed, 0, fz * speed);

      const input = createEmptySpeederControl();
      input.forward = true;
      let grade = '';
      for (let i = 0; i < 120; i++) {
        ws.vel.x = fx * speed;
        ws.vel.z = fz * speed;
        sim.stepSpeeder(input, 0.02);
        if (ws.trickTriggeredThisTick && ws.trickLabel === 'RAMP AIR') {
          grade = sim.getSkillSequenceState(craft.id)?.timingGrade ?? '';
          break;
        }
      }
      return grade;
    };

    expect(runRampAir(28)).toBe('PERFECT');
    expect(runRampAir(18)).toBe('CLEAN');
  });
});

// ============================================================================
// R7 — Landing Focus Preservation & Accessibility
// ============================================================================

describe('R7 Landing Focus & Accessibility regressions', () => {
  it('Tab + Enter on world card and craft button retains exact DOM button node as document.activeElement (no replaceChildren drop)', () => {
    const { fakeDoc, body } = installFocusFaithfulDom();
    const mount = new FakeElement('div');
    body.appendChild(mount);

    let activeWorld: FlightWorld = 'calibration';
    let activeCraft: CraftTierId = 'sol_drifter';
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectWorld: (w) => {
        activeWorld = w;
        ui.update(makeLandingState({ activeWorldId: activeWorld, activeCraftTier: activeCraft }));
      },
      onSelectCraft: (c) => {
        activeCraft = c;
        ui.update(makeLandingState({ activeWorldId: activeWorld, activeCraftTier: activeCraft }));
      },
      onToggleLabUnlock: vi.fn(),
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState({ activeWorldId: activeWorld, activeCraftTier: activeCraft }));
    ui.show();

    const worldStrip = mount.querySelector('.ls-world-strip')!;
    const craftStrip = mount.querySelector('.ls-craft-strip')!;
    expect(worldStrip).not.toBeNull();
    expect(craftStrip).not.toBeNull();

    // Focus a world card, press Enter -> click -> state update MUST keep exact same node focused
    const targetWorld = mount.querySelector('button[data-world-id="vulcan_caldera"]')!;
    expect(targetWorld).not.toBeNull();
    const rcWorldBefore = worldStrip.replaceChildrenCount;
    targetWorld.focus();
    const evW = fakeDoc.dispatchKeyDown('Enter', targetWorld);
    expect(evW.defaultPrevented).toBe(false);
    targetWorld.click();
    expect(worldStrip.replaceChildrenCount).toBe(rcWorldBefore);
    expect(mount.querySelector('button[data-world-id="vulcan_caldera"]')).toBe(targetWorld);
    expect(fakeDoc.activeElement).toBe(targetWorld);

    // Focus a craft button, press Enter -> click -> state update MUST keep exact same node focused
    const targetCraft = mount.querySelector('button[data-craft-id="velvet_saucer"]')!;
    expect(targetCraft).not.toBeNull();
    const rcCraftBefore = craftStrip.replaceChildrenCount;
    targetCraft.focus();
    const evC = fakeDoc.dispatchKeyDown('Enter', targetCraft);
    expect(evC.defaultPrevented).toBe(false);
    targetCraft.click();
    expect(craftStrip.replaceChildrenCount).toBe(rcCraftBefore);
    expect(mount.querySelector('button[data-craft-id="velvet_saucer"]')).toBe(targetCraft);
    expect(fakeDoc.activeElement).toBe(targetCraft);

    ui.destroy();
  });

  it('includes :focus-visible & prefers-reduced-motion rules in src/style.css and STOW [F1 / ESC] + ARIA tablist/tab in index.html', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const focusRuleMatch = css.match(/([^{}@]*:focus-visible[^{}@]*)\{([^{}]+)\}/);
    expect(focusRuleMatch, ':focus-visible rule block must exist').not.toBeNull();
    expect(focusRuleMatch![2], ':focus-visible must set visible outline').toMatch(/outline\s*:\s*(?!none\b)[^;]+/i);

    const mediaStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(mediaStart, 'prefers-reduced-motion media block must exist').toBeGreaterThanOrEqual(0);
    const openIdx = css.indexOf('{', mediaStart);
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < css.length; i++) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    expect(closeIdx).toBeGreaterThan(openIdx);
    const reducedMotionBody = css.slice(openIdx + 1, closeIdx);
    expect(reducedMotionBody).toMatch(/animation\s*:\s*none\b/i);
    expect(reducedMotionBody).toMatch(/transition\s*:\s*none\b/i);

    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const parseAttrs = (raw: string): Record<string, string> => {
      const attrs: Record<string, string> = {};
      for (const m of raw.matchAll(/([a-zA-Z0-9:-]+)="([^"]*)"/g)) attrs[m[1]] = m[2];
      return attrs;
    };
    const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)].map((m) => ({
      attrs: parseAttrs(m[1]),
      text: m[2].replace(/<[^>]+>/g, '').trim(),
    }));
    const stowBtn = buttons.find((b) => b.attrs.id === 'close-kneeboard-btn');
    expect(stowBtn, '#close-kneeboard-btn must exist').toBeDefined();
    expect(stowBtn!.text).toBe('STOW [F1 / ESC]');

    const tablistMatch = html.match(/<nav\b([^>]*\brole="tablist"[^>]*)>([\s\S]*?)<\/nav>/i);
    expect(tablistMatch, 'ARIA role="tablist" nav must exist').not.toBeNull();
    const tabs = [...tablistMatch![2].matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)]
      .map((m) => ({ attrs: parseAttrs(m[1]), text: m[2].trim() }))
      .filter((b) => b.attrs.role === 'tab');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    for (const tab of tabs) {
      expect(tab.attrs['aria-selected']).toMatch(/^(true|false)$/);
      expect(tab.attrs['aria-controls']).toBeTruthy();
    }
    expect(tabs.filter((t) => t.attrs['aria-selected'] === 'true')).toHaveLength(1);
  });
});

// ============================================================================
// R8 — Windsurf Clearance, Dock/Prop InstancedMesh Disposal & Chronos Dart Camera
// ============================================================================

describe('R8 Speeders & Disposal regressions', () => {
  it('WindsurfState.clearanceM is initialized to 0 and becomes > 0 on land and in air', () => {
    const enc = getEncounterById('grand_harmonic'); // dry desert ergs (waterLevel = 14)
    const terrain = new RegionTerrain(enc.terrainConfig);
    const groundY = terrain.heightAt(0, 0);

    // Land check
    const wsLand = createWindsurfState(vec3(0, groundY + 0.1, 0), 0);
    expect(wsLand.clearanceM).toBe(0);
    const input = createEmptySpeederControl();
    input.forward = true;
    for (let i = 0; i < 40; i++) {
      stepWindsurfDynamics(
        wsLand,
        input,
        {
          biome: enc.terrainConfig.biome,
          terrain,
          climate: enc.climateConfig,
          docks: [],
          gravityY: enc.planetarySystem.surfaceGravity,
        },
        0.05,
        i * 0.05
      );
    }
    expect(wsLand.isOverWater).toBe(false);
    expect(wsLand.clearanceM).toBeGreaterThan(0);

    // Air check
    const wsAir = createWindsurfState(vec3(0, groundY + 120, 0), 0);
    stepWindsurfDynamics(
      wsAir,
      createEmptySpeederControl(),
      {
        biome: enc.terrainConfig.biome,
        terrain,
        climate: enc.climateConfig,
        docks: [],
        gravityY: enc.planetarySystem.surfaceGravity,
      },
      0.05,
      0
    );
    expect(wsAir.clearanceM).toBeGreaterThan(100);
  });

  it('shoreDocks and speederProps register every InstancedMesh in disposables across all 8 worlds', () => {
    let totalDockInst = 0;
    let totalPropInst = 0;
    let unregDock = 0;
    let unregProp = 0;

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      const docks = getWorldLandingDocks(enc.terrainConfig.biome, terrain, enc.climateConfig);
      const dockDisposables: Array<{ dispose(): void }> = [];
      const dockGroup = buildShoreDocksGroup(docks, enc.climateConfig, dockDisposables);
      const dockSet = new Set<unknown>(dockDisposables);
      dockGroup.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          totalDockInst += 1;
          if (!dockSet.has(obj)) unregDock += 1;
        }
      });
      disposeAll(dockDisposables);

      const props = getSpeederPropsForBiome(enc.terrainConfig.biome, terrain, enc.climateConfig);
      const propDisposables: Array<{ dispose(): void }> = [];
      const { group: propGroup } = buildSpeederPropsGroup(props, enc.climateConfig, propDisposables);
      const propSet = new Set<unknown>(propDisposables);
      propGroup.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          totalPropInst += 1;
          if (!propSet.has(obj)) unregProp += 1;
        }
      });
      disposeAll(propDisposables);
    }

    expect(totalDockInst).toBeGreaterThan(0);
    expect(totalPropInst).toBeGreaterThan(0);
    expect(unregDock).toBe(0);
    expect(unregProp).toBe(0);
  });

  it('mountChronosDart raises mid-mount camera and maintains >= 0.35 m canopy margin across land & water', () => {
    const mount = createChronosDartMount();
    const canopyMeshes: THREE.Mesh[] = [];
    mount.visual.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        if (cur.name === 'chronos_canopy_rail') {
          canopyMeshes.push(obj);
          break;
        }
        cur = cur.parent;
      }
    });
    expect(canopyMeshes.length).toBeGreaterThan(0);

    const out = createEmptyBoardingState();
    const box = new THREE.Box3();
    const camV = new THREE.Vector3();
    let maxLandY = -Infinity;
    let maxWaterY = -Infinity;
    let minMargin = Infinity;

    for (const onWater of [false, true]) {
      for (const phase of ['mount', 'dismount'] as const) {
        const src: BoardingTransitionState = {
          ...createEmptyBoardingState(),
          active: true,
          direction: phase,
          fromMode: phase === 'mount' ? 'hoverboard' : 'aircraft',
          toMode: phase === 'mount' ? 'aircraft' : 'hoverboard',
          craftTier: 'chronos_dart',
          parkedCraftPos: vec3(0, 0, 0),
          parkedCraftYaw: 0,
          parkedOnWater: onWater,
        };
        for (let i = 1; i <= 19; i++) {
          const p = i * 0.05;
          computeChronosDartKeyframes(src, p, out);
          if (onWater) maxWaterY = Math.max(maxWaterY, out.cameraPos.y);
          else maxLandY = Math.max(maxLandY, out.cameraPos.y);

          mount.visual.setParkedPose(vec3(0, 0, 0), 0, out.canopyOpen, out.rampDeploy, onWater);
          mount.visual.group.updateMatrixWorld(true);
          camV.set(out.cameraPos.x, out.cameraPos.y, out.cameraPos.z);
          for (const mesh of canopyMeshes) {
            box.setFromObject(mesh);
            const dist = box.distanceToPoint(camV);
            minMargin = Math.min(minMargin, dist);
          }
        }
      }
    }

    expect(maxLandY).toBeGreaterThanOrEqual(3.6);
    expect(maxWaterY).toBeGreaterThanOrEqual(4.0);
    expect(minMargin).toBeGreaterThanOrEqual(0.35);
    mount.visual.dispose();
  });
});

// ============================================================================
// R9 — Disposal Idempotency, Batching Budgets, Shader Audit & Single Helper
// ============================================================================

describe('R9 Disposal & Batching regressions', () => {
  it('AeroVisualsSystem.dispose() calls wakeMesh.dispose() idempotently exactly once', () => {
    const aero = new AeroVisualsSystem() as unknown as {
      wakeMesh: THREE.InstancedMesh;
      wakeGeo: THREE.BufferGeometry;
      wakeMat: THREE.Material;
      dispose(): void;
    };
    const wakeMeshSpy = vi.spyOn(aero.wakeMesh, 'dispose');
    const wakeGeoSpy = vi.spyOn(aero.wakeGeo, 'dispose');
    const wakeMatSpy = vi.spyOn(aero.wakeMat, 'dispose');

    aero.dispose();
    aero.dispose();
    expect(wakeMeshSpy).toHaveBeenCalledTimes(1);
    expect(wakeGeoSpy).toHaveBeenCalledTimes(1);
    expect(wakeMatSpy).toHaveBeenCalledTimes(1);
  });

  it('WorldRenderer.dispose() disposes bloomPass, hitBurstMesh, and all constructor shared geos/mats idempotently', () => {
    const makeSpy = () => ({ dispose: vi.fn() });
    const sharedGeoNames = [
      'planetSphereGeo', 'planetHaloGeo', 'periapsisShellGeo', 'ridgeWispBaseGeo',
      'thermalCylGeo', 'thermalDiamondBaseGeo', 'gateOuterChromeGeo', 'gatePrimaryPrismGeo',
      'gateInnerRingGeo', 'gateWingTabGeo', 'gateMirrorBallGeo', 'gateMirrorOrbitGeo',
      'gateLeadInGeo', 'gateLeadInPipGeo', 'rivalPlumeGeo', 'rivalRimLightGeo',
      'rivalStrobeGeo', 'rivalSaucerUpperGeo', 'rivalSaucerLowerGeo', 'rivalSaucerDomeGeo',
      'rivalSaucerCollarGeo', 'rivalSaucerBumperGeo', 'rivalSaucerRimTrimGeo',
      'rivalSaucerIntakeGeo', 'rivalStardustCoreGeo', 'rivalStardustWingGeo',
      'rivalStardustOuterRingGeo', 'rivalStardustInnerRingGeo', 'rivalDrifterFuseGeo',
      'rivalDrifterCanopyGeo', 'rivalDrifterWingGeo', 'rivalDrifterPanelGeo',
      'rivalDrifterLeadEdgeGeo', 'rivalDrifterTailGeo', 'rivalDrifterNacelleGeo',
      'rivalChronosFuseGeo', 'rivalChronosTailConeGeo', 'rivalChronosWingGeo',
      'rivalChronosCanardGeo', 'rivalChronosLeBarGeo', 'rivalChronosFinGeo',
      'rivalChronosIntakeGeo', 'rivalChronosNozzleGeo', 'discTorusGeo', 'discInnerGeo',
    ];
    const sharedGeoSpies = Object.fromEntries(sharedGeoNames.map((n) => [n, makeSpy()]));
    const rivalChromeMat = makeSpy();
    const rivalIridescentMat = makeSpy();
    const discMats = { gold: makeSpy(), cyan: makeSpy(), uv: makeSpy() };
    const discInnerMats = { gold: makeSpy(), cyan: makeSpy(), uv: makeSpy() };
    const bloomPass = makeSpy();
    const outputPass = makeSpy();
    const hitBurstGeo = sharedGeoSpies.thermalDiamondBaseGeo; // intentionally shared to test Set dedupe
    const hitBurstMat = makeSpy();
    const hitBurstMesh = { dispose: vi.fn(), geometry: hitBurstGeo, material: hitBurstMat };
    const ringGeo = makeSpy();
    const ringMat = makeSpy();
    const lockBeamGeo = makeSpy();
    const lockBeamMat = makeSpy();
    const condensationMat = makeSpy();
    const leftRibbonGeo = makeSpy();
    const rightRibbonGeo = makeSpy();
    const leadInMat = makeSpy();
    const leadInGroup = new THREE.Group();
    const leadInMesh = new THREE.Mesh(new THREE.BufferGeometry());
    const leadInGeoDispose = vi.spyOn(leadInMesh.geometry, 'dispose');
    leadInGroup.add(leadInMesh);
    const pylonGeo = makeSpy();
    const pylonMat = makeSpy();
    const shadowScratchRT = makeSpy();
    const shadowDummyMat = makeSpy();

    const fakeRenderer: Record<string, unknown> = {
      disposed: false,
      regions: makeSpy(),
      arrivals: makeSpy(),
      disposeEncounterResources: vi.fn(),
      discVisuals: new Map(),
      envMapCache: { disposeAll: vi.fn() },
      envRenderTarget: null,
      scene: { environment: null },
      playerAnchor: { remove: vi.fn() },
      activeCockpit: { root: {} },
      disposeCockpit: vi.fn(),
      helmetVisor: null,
      aeroVisuals: makeSpy(),
      reentryBowGroup: { traverse: vi.fn() },
      reentryBowMat: makeSpy(),
      skyDome: makeSpy(),
      starPoints: null,
      flatFloorGrid: null,
      vortexGeo: makeSpy(),
      vortexLineSegments: { material: makeSpy() },
      probeGeo: makeSpy(),
      probeLines: { material: makeSpy() },
      lockBeamLine: { geometry: lockBeamGeo },
      lockBeamMat,
      resonanceRingPool: [{ geometry: ringGeo, material: ringMat }],
      hitBurstMesh,
      hitBurstSlots: [{ ringMesh: { geometry: makeSpy() }, ringMat: makeSpy() }],
      condensationMat,
      leftRibbon: { geo: leftRibbonGeo },
      rightRibbon: { geo: rightRibbonGeo },
      leadInRings: [{ group: leadInGroup, mat: leadInMat }],
      perimeterPylons: [{ mesh: { geometry: pylonGeo, material: pylonMat } }],
      sunLight: makeSpy(),
      skyPhenomena: makeSpy(),
      mirrorRT: makeSpy(),
      shadowScratchRT,
      shadowDummyMat,
      bloomPass,
      composer: { passes: [bloomPass, outputPass], dispose: vi.fn() },
      renderer: makeSpy(),
      ...sharedGeoSpies,
      rivalChromeMat,
      rivalIridescentMat,
      discMats,
      discInnerMats,
    };

    WorldRenderer.prototype.dispose.call(fakeRenderer);
    WorldRenderer.prototype.dispose.call(fakeRenderer);

    expect(bloomPass.dispose).toHaveBeenCalledTimes(1);
    expect(outputPass.dispose).toHaveBeenCalledTimes(1);
    expect(shadowScratchRT.dispose).toHaveBeenCalledTimes(1);
    expect(shadowDummyMat.dispose).toHaveBeenCalledTimes(1);
    expect(hitBurstMesh.dispose).toHaveBeenCalledTimes(1);
    expect(hitBurstMat.dispose).toHaveBeenCalledTimes(1);
    expect(ringGeo.dispose).toHaveBeenCalledTimes(1);
    expect(ringMat.dispose).toHaveBeenCalledTimes(1);
    expect(lockBeamGeo.dispose).toHaveBeenCalledTimes(1);
    expect(lockBeamMat.dispose).toHaveBeenCalledTimes(1);
    expect(condensationMat.dispose).toHaveBeenCalledTimes(1);
    expect(leftRibbonGeo.dispose).toHaveBeenCalledTimes(1);
    expect(rightRibbonGeo.dispose).toHaveBeenCalledTimes(1);
    expect(leadInGeoDispose).toHaveBeenCalledTimes(1);
    expect(leadInMat.dispose).toHaveBeenCalledTimes(1);
    expect(pylonGeo.dispose).toHaveBeenCalledTimes(1);
    expect(pylonMat.dispose).toHaveBeenCalledTimes(1);
    expect(rivalChromeMat.dispose).toHaveBeenCalledTimes(1);
    expect(rivalIridescentMat.dispose).toHaveBeenCalledTimes(1);
    for (const m of Object.values(discMats)) expect(m.dispose).toHaveBeenCalledTimes(1);
    for (const m of Object.values(discInnerMats)) expect(m.dispose).toHaveBeenCalledTimes(1);
    for (const [name, spy] of Object.entries(sharedGeoSpies)) {
      expect(spy.dispose, name).toHaveBeenCalledTimes(1);
    }
  });

  it('meets batching budgets: cockpit <= 220 meshes/tier, mountStardust < 45, hoverboard < 25', () => {
    stubCanvasDocument();
    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      let meshCount = 0;
      cockpit.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshCount += 1;
      });
      expect(meshCount, `${tier} cockpit meshes`).toBeLessThanOrEqual(220);
      const geos = new Set<THREE.BufferGeometry>();
      const mats = new Set<THREE.Material>();
      cockpit.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          geos.add(obj.geometry);
          const list = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of list) mats.add(m);
        }
      });
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }

    const stardust = createStardustMount();
    let stardustMeshes = 0;
    stardust.visual.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) stardustMeshes += 1;
    });
    expect(stardustMeshes).toBeLessThan(45);
    stardust.visual.dispose();

    const hoverboard = createHoverboardVisual();
    let hoverMeshes = 0;
    hoverboard.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) hoverMeshes += 1;
    });
    expect(hoverMeshes).toBeLessThan(25);
    hoverboard.dispose();
  });

  it('has 0 dead GLSL uniforms, 0 inverted GLSL smoothstep literals, and only 1 batchStaticSubtree definition in src/', () => {
    const invertedSmoothsteps: string[] = [];
    const smoothstepRe = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    const scanGlslSmoothsteps = (src: string, label: string) => {
      smoothstepRe.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = smoothstepRe.exec(src)) !== null) {
        const edge0 = Number(sm[1]);
        const edge1 = Number(sm[2]);
        if (edge0 >= edge1) {
          invertedSmoothsteps.push(`${label}: smoothstep(${sm[1]}, ${sm[2]}, ...)`);
        }
      }
    };

    // 1. Live ShaderMaterial dead uniform & smoothstep audit across terrain, water, landmarks, sky, aeroVisuals & hoverboard
    const checkedMats = new Set<THREE.ShaderMaterial>();
    const auditObject = (obj: THREE.Object3D, label: string) => {
      obj.traverse((child) => {
        if (!(child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.Line)) return;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const mat of mats) {
          if (mat instanceof THREE.ShaderMaterial && !checkedMats.has(mat)) {
            checkedMats.add(mat);
            expect(findDeadGlslUniforms(mat), `${label} dead uniforms`).toEqual([]);
            scanGlslSmoothsteps(mat.vertexShader, `${label}:vert`);
            scanGlslSmoothsteps(mat.fragmentShader, `${label}:frag`);
          }
        }
      });
    };

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const disposables: Array<{ dispose(): void }> = [];
      const tHandle = buildHyperRealTerrain(terrain, enc.climateConfig, disposables);
      auditObject(tHandle.mesh, `terrain:${world}`);
      const wHandle = buildHyperRealWater(terrain, enc.climateConfig, disposables);
      if (wHandle) auditObject(wHandle.mesh, `water:${world}`);
      const landmarks = terrain.placeLandmarksForBiome();
      const lmHandle = buildScenicLandmarksAndLife(
        landmarks,
        terrain,
        enc.climateConfig,
        disposables
      );
      if (lmHandle) auditObject(lmHandle.group, `landmarks:${world}`);
      disposeAll(disposables);
    }

    const { sim } = createSimForTier('sol_drifter', 'calibration', { expedition: true });
    const sky = expeditionSky(sim);
    auditObject(sky.mesh, 'expeditionSky');
    sky.mesh.geometry.dispose();
    (sky.mesh.material as THREE.Material).dispose();

    const aero = new AeroVisualsSystem();
    auditObject(aero.craftVaporGroup, 'aeroVisuals:vapor');
    auditObject(aero.surfaceWakeGroup, 'aeroVisuals:wake');
    auditObject(aero.kineticStreaksGroup, 'aeroVisuals:streaks');
    aero.dispose();

    const hb = createHoverboardVisual();
    auditObject(hb.group, 'hoverboard');
    hb.dispose();

    expect(checkedMats.size).toBeGreaterThan(20);

    // 2. Scan all src/ /* glsl */ shader blocks for inverted smoothstep(a, b, ...) literals (a >= b)
    //    and confirm exactly 1 `function batchStaticSubtree` definition exists in src/.
    const files = collectSourceFiles(path.join(REPO_ROOT, 'src'));
    const batchDefs: string[] = [];
    const batchRe = /\bfunction\s+batchStaticSubtree\b/g;
    const glslBlockRe = /\/\*\s*glsl\s*\*\/\s*`([\s\S]*?)`/g;

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(REPO_ROOT, file);
      if (batchRe.test(content)) {
        batchDefs.push(rel);
      }
      batchRe.lastIndex = 0;

      glslBlockRe.lastIndex = 0;
      let gm: RegExpExecArray | null;
      while ((gm = glslBlockRe.exec(content)) !== null) {
        scanGlslSmoothsteps(gm[1], rel);
      }
    }

    expect(invertedSmoothsteps).toEqual([]);
    expect(batchDefs).toEqual(['src/perf/geometryOptimizer.ts']);
  }, 20000);
});
