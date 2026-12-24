import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeChronosDartKeyframes,
  createChronosDartMount,
} from '../src/boarding/mountChronosDart';
import { createMountOrchestrator } from '../src/boarding/mountOrchestrator';
import {
  computeSolDrifterKeyframes,
  createSolDrifterMount,
} from '../src/boarding/mountSolDrifter';
import { computeStardustKeyframes, createStardustMount } from '../src/boarding/mountStardust';
import {
  computeVelvetSaucerKeyframes,
  createVelvetSaucerMount,
} from '../src/boarding/mountVelvetSaucer';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import {
  buildCockpitForTier,
  getHotspotSpecsForTier,
  type CockpitHotspotBoxSpec,
} from '../src/cockpit/cockpitBuilder';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import {
  BASE_HEAD_Y,
  BASE_HEAD_Z,
  createPilotHeadState,
  stepPilotHeadKinematics,
} from '../src/cockpit/headKinematics';
import { EmbodiedPilotRig } from '../src/cockpit/ikHands';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import { createAeroModel } from '../src/sim/aero';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { currentAtTide, VULCAN_MOAT_VENT } from '../src/sim/depths';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { clamp, vec3, type Quat } from '../src/sim/math';
import {
  computeWorldAtmosphereProfile,
  getOrbitalDestinations,
  Passage,
} from '../src/sim/passage';
import {
  createPilotPhysiologyState,
  stepPilotPhysiology,
} from '../src/sim/pilotPhysiology';
import {
  createSkillSequenceState,
  stepSkillSequences,
  type SkillSequenceInput,
} from '../src/sim/skillSequences';
import { TerrainField } from '../src/sim/terrain';
import type { AircraftState, CraftTierId, SimSignals } from '../src/sim/types';
import {
  createEmptyBoardingState,
  createEmptySpeederControl,
  type BoardingTransitionState,
  type WindsurfState,
} from '../src/sim/vehicleMode';
import { createWindsurfVisual } from '../src/speeders/windsurfModel';
import { buildGroundRampsMesh, getGroundRampsForBiome } from '../src/surface/groundRamps';
import { buildSpeederPropsGroup, getSpeederPropsForBiome } from '../src/surface/speederProps';
import {
  getWaterWaveProfile,
  sampleWaterSurface,
  WATER_WAVE_DEPTH_ATTEN_M,
} from '../src/surface/waterWaves';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenState,
  type LandingWorldCard,
} from '../src/ui/landingScreen';

// ============================================================================
// Shared Headless Helpers
// ============================================================================

function quatFromEulerYXZ(rx: number, ry: number, rz: number): Quat {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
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
  overrides?: { pos?: { x: number; y: number; z: number }; vel?: { x: number; y: number; z: number } }
): { sim: FluidSimEngine; enc: EncounterDefinition; signals: SimSignals; craft: AircraftState } {
  const enc = getEncounterById(encounterId);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc,
    encounterId: enc.id,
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
        pos: overrides?.pos ?? enc.playerSpawnPos,
        vel: overrides?.vel ?? enc.playerSpawnVel,
        autoTrim: true,
      },
    ],
  });
  const signals = sim.step({}, FIXED_DT);
  const craft = sim.getPlayer()!;
  return { sim, enc, signals, craft };
}

function createMockCanvas2DContext(scaleLog?: Array<[number, number]>) {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  return {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowBlur: 0,
    shadowColor: '',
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
    scale: vi.fn((sx: number, sy: number) => {
      scaleLog?.push([sx, sy]);
    }),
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

function stubCanvasDocument(opts?: {
  scaleLog?: Array<[number, number]>;
  onCreateCanvas?: () => void;
}) {
  const ctx = createMockCanvas2DContext(opts?.scaleLog);
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag === 'canvas') opts?.onCreateCanvas?.();
      return {
        width: 512,
        height: 320,
        style: {},
        getContext: () => ctx,
      };
    },
  });
  return ctx;
}

function meshPointDistance(
  mesh: THREE.Mesh,
  worldPt: THREE.Vector3,
  scratch: {
    localPt: THREE.Vector3;
    a: THREE.Vector3;
    b: THREE.Vector3;
    c: THREE.Vector3;
    closest: THREE.Vector3;
    tri: THREE.Triangle;
  }
): number {
  const pos = mesh.geometry.attributes.position;
  if (!pos) return Infinity;
  scratch.localPt.copy(worldPt);
  mesh.worldToLocal(scratch.localPt);
  const idx = mesh.geometry.index;
  const count = idx ? idx.count : pos.count;
  let minDist = Infinity;
  for (let i = 0; i < count; i += 3) {
    const i0 = idx ? idx.getX(i) : i;
    const i1 = idx ? idx.getX(i + 1) : i + 1;
    const i2 = idx ? idx.getX(i + 2) : i + 2;
    scratch.a.fromBufferAttribute(pos, i0);
    scratch.b.fromBufferAttribute(pos, i1);
    scratch.c.fromBufferAttribute(pos, i2);
    scratch.tri.set(scratch.a, scratch.b, scratch.c);
    scratch.tri.closestPointToPoint(scratch.localPt, scratch.closest);
    const d = scratch.closest.distanceTo(scratch.localPt);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

function isDescendantOf(obj: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function buildHotspotTargetBox(spec: CockpitHotspotBoxSpec): {
  center: THREE.Vector3;
  box: THREE.Box3;
  quat: THREE.Quaternion;
} {
  const center = new THREE.Vector3(spec.center[0], spec.center[1], spec.center[2]);
  const half = new THREE.Vector3(spec.halfSize[0], spec.halfSize[1], spec.halfSize[2]);
  const euler = new THREE.Euler(spec.rotX ?? 0, spec.rotY ?? 0, spec.rotZ ?? 0, 'YXZ');
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const box = new THREE.Box3(half.clone().negate(), half.clone());
  return { center, box, quat };
}

function sampleHotspotFacePoints(spec: CockpitHotspotBoxSpec): THREE.Vector3[] {
  const { center, quat } = buildHotspotTargetBox(spec);
  const [hx, hy, hz] = spec.halfSize;
  const pts: THREE.Vector3[] = [];
  for (const sx of [-0.65, 0, 0.65]) {
    for (const sy of [-0.55, 0, 0.55]) {
      const local = new THREE.Vector3(sx * hx, sy * hy, hz);
      local.applyQuaternion(quat).add(center);
      pts.push(local);
    }
  }
  return pts;
}

function countBlockedRays(
  root: THREE.Object3D,
  eye: THREE.Vector3,
  targets: readonly THREE.Vector3[],
  opts: {
    ignoreMesh: (mesh: THREE.Mesh) => boolean;
    hitMargin?: number;
  }
): { blocked: number; total: number; blockers: string[] } {
  root.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  const dir = new THREE.Vector3();
  const candidates: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.visible && !opts.ignoreMesh(obj)) {
      candidates.push(obj);
    }
  });
  let blocked = 0;
  const blockers: string[] = [];
  const margin = opts.hitMargin ?? 0.014;
  for (const target of targets) {
    const dist = eye.distanceTo(target);
    dir.copy(target).sub(eye).normalize();
    raycaster.set(eye, dir);
    raycaster.near = 0.01;
    raycaster.far = Math.max(0.02, dist - margin);
    const hits = raycaster.intersectObjects(candidates, false);
    const solidHit = hits.find((h) => {
      if (!(h.object instanceof THREE.Mesh)) return false;
      const mat = Array.isArray(h.object.material) ? h.object.material[0] : h.object.material;
      if (!mat) return false;
      if (mat.transparent && mat.opacity < 0.35) return false;
      return true;
    });
    if (solidHit) {
      blocked++;
      blockers.push(
        `${solidHit.object.name || solidHit.object.type}@d=${solidHit.distance.toFixed(3)}`
      );
    }
  }
  return { blocked, total: targets.length, blockers };
}

function makeZeroFlowSample(density: number) {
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
  };
}

function createZeroFlowField(density: number): FlowField {
  const field = new FlowField();
  vi.spyOn(field, 'sample').mockReturnValue(makeZeroFlowSample(density));
  return field;
}

// Minimal Fake DOM for LandingScreen R7 tests
type FakeListener = (event: FakeEvent) => void;

interface FakeEvent {
  type: string;
  key?: string;
  target?: unknown;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function makeFakeEvent(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
  return {
    type,
    key: init.key,
    target: init.target,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
}

class FakeClassList {
  private readonly classes = new Set<string>();
  constructor(private readonly sync: () => void) {}
  setFromString(v: string): void {
    this.classes.clear();
    for (const tok of v.split(/\s+/)) if (tok) this.classes.add(tok);
  }
  toString(): string {
    return Array.from(this.classes).join(' ');
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.classes.add(t);
    this.sync();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.classes.delete(t);
    this.sync();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.classes.has(token) : force;
    if (next) this.classes.add(token);
    else this.classes.delete(token);
    this.sync();
    return next;
  }
  contains(token: string): boolean {
    return this.classes.has(token);
  }
}

class FakeNode {
  parentNode: FakeElement | null = null;
  nodeType = 3;
  private _text = '';
  constructor(text = '') {
    this._text = text;
  }
  get textContent(): string {
    return this._text;
  }
  set textContent(v: string) {
    this._text = v;
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
}

function selectorMatches(el: FakeElement, sel: string): boolean {
  const s = sel.trim();
  if (!s) return false;
  if (s.startsWith('.')) return el.classList.contains(s.slice(1));
  if (s.startsWith('#')) return el.id === s.slice(1);
  const attrMatch = s.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)="([^"]*)"\]$/i);
  if (attrMatch) {
    const [, tag, attr, val] = attrMatch;
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return el.getAttribute(attr) === val;
  }
  return el.tagName === s.toUpperCase();
}

class FakeElement extends FakeNode {
  override nodeType = 1;
  tagName: string;
  id = '';
  type = '';
  hidden = false;
  open = false;
  focused = false;
  dataset: Record<string, string> = {};
  style: Record<string, unknown> & { setProperty(k: string, v: string): void } = {
    setProperty(k: string, v: string) {
      this[k] = v;
    },
  };
  childNodes: FakeNode[] = [];
  private _attrs = new Map<string, string>();
  private _listeners = new Map<string, FakeListener[]>();
  readonly classList: FakeClassList;
  constructor(tag: string) {
    super('');
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(() => {
      this._attrs.set('class', this.classList.toString());
    });
  }
  get className(): string {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList.setFromString(v);
    this._attrs.set('class', this.classList.toString());
  }
  override get textContent(): string {
    if (this.childNodes.length === 0) return super.textContent;
    return this.childNodes.map((c) => c.textContent).join('');
  }
  override set textContent(v: string) {
    this.childNodes = [];
    super.textContent = v;
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this._attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.classList.setFromString(str);
    if (name === 'type') this.type = str;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel];
    }
    return this._attrs.get(name) ?? null;
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child instanceof FakeElement && child.tagName === '#FRAGMENT') {
      for (const fragChild of [...child.childNodes]) {
        this.appendChild(fragChild);
      }
      return child;
    }
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes: Array<FakeNode | string>): void {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? new FakeNode(n) : n);
    }
  }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    for (const old of this.childNodes) old.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: FakeListener): void {
    const arr = this._listeners.get(type) ?? [];
    arr.push(fn);
    this._listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: FakeListener): void {
    const arr = this._listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: FakeEvent): boolean {
    ev.target = ev.target ?? this;
    const arr = this._listeners.get(ev.type) ?? [];
    for (const fn of [...arr]) fn(ev);
    return !ev.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(makeFakeEvent('click', { target: this }));
  }
  focus(): void {
    this.focused = true;
  }
  scrollIntoView(): void {
    // no-op
  }
  closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selectorMatches(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const ch of node.childNodes) {
        if (ch instanceof FakeElement) {
          if (selectorMatches(ch, sel)) out.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function installFakeDom() {
  const docListeners = new Map<string, FakeListener[]>();
  const winListeners = new Map<string, FakeListener[]>();
  const body = new FakeElement('body');
  const fakeDoc = {
    body,
    activeElement: null as FakeElement | null,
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
      accentColor: '#00f5ff',
    };
  });
  const crafts: LandingCraftCard[] = CRAFT_TIER_IDS.map((tier, i) => ({
    id: tier,
    tierNumber: (i + 1) as 1 | 2 | 3 | 4,
    codeName: `T${i + 1}`,
    title: tier.toUpperCase(),
    tagline: `Craft ${i + 1}`,
    accentColor: '#00f5ff',
    owned: i === 0,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ============================================================================
// R1 — Aerodynamics
// ============================================================================

describe('R1 Aero regressions', () => {
  it('T3 stardust & T4 chronos_dart produce |poweredBody| === 0 at V=0, thr=0, boost=0, yaw=1', () => {
    for (const tier of ['stardust', 'chronos_dart'] as const) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: { x: 0, y: 200, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
      });
      craft.quat = quatFromEulerYXZ(0, 0, 0);
      craft.vel = vec3(0, 0, 0);
      craft.omega = vec3(0, 0, 0);
      craft.controls.throttle = 0;
      craft.controls.yaw = 1;
      craft.controls.pitch = 0;
      craft.controls.roll = 0;
      craft.controls.signature = 0;
      if (craft._propulsion) {
        craft._propulsion.boostLevel = 0;
        craft._propulsion.boostThrustFraction = 0;
        craft._propulsion.whipBonusThrustFraction = 0;
      }
      const centerFlow = makeZeroFlowSample(1.225);
      const field = createZeroFlowField(1.225);
      const model = createAeroModel(tier);
      const wrench = model.computeWrench(craft, field, centerFlow, FIXED_DT, 0);
      const poweredMag = Math.hypot(
        wrench.poweredWorld.x,
        wrench.poweredWorld.y,
        wrench.poweredWorld.z
      );
      expect(poweredMag, `${tier} |poweredWorld|`).toBe(0);
    }
  });

  it('T2/T3/T4 lateral damping is strictly === 0 N in vacuum (rho=0)', () => {
    for (const tier of ['velvet_saucer', 'stardust', 'chronos_dart'] as const) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: { x: 0, y: 1400, z: 0 },
        vel: { x: 42, y: 0, z: -60 },
      });
      craft.quat = quatFromEulerYXZ(0, 0, 0);
      craft.vel = vec3(42, 0, -60);
      craft.omega = vec3(0, 0, 0);
      craft.controls.throttle = 0;
      craft.controls.yaw = 0;
      craft.controls.pitch = 0;
      craft.controls.roll = 0;
      craft.controls.signature = 0;
      if (craft._propulsion) {
        craft._propulsion.boostLevel = 0;
        craft._propulsion.boostThrustFraction = 0;
        craft._propulsion.whipBonusThrustFraction = 0;
      }
      const centerFlow = makeZeroFlowSample(0);
      const field = createZeroFlowField(0);
      const model = createAeroModel(tier);
      const wrench = model.computeWrench(craft, field, centerFlow, FIXED_DT, 0);
      expect(wrench.forceWorld.x, `${tier} vacuum lateral forceWorld.x`).toBe(0);
    }
  });

  it('T2 effectiveCd matches polhamusCd + waveDrag and icing raises separation/detachment', () => {
    const setup = (icingFactor: number, airspeed: number) => {
      const { craft } = createSimForTier('velvet_saucer', 'calibration', {
        pos: { x: 0, y: 300, z: 0 },
        vel: { x: 0, y: 0, z: -airspeed },
      });
      craft.quat = quatFromEulerYXZ(0.14, 0, 0);
      craft.vel = vec3(0, 0, -airspeed);
      craft.omega = vec3(0, 0, 0);
      craft.controls.throttle = 0.25;
      craft.controls.yaw = 0;
      craft.controls.antiIceEnabled = false;
      craft.upgrades.laminarBoundaryPump = false;
      craft._icingFactor = icingFactor;
      if (craft.aero) {
        craft.aero.icingFactor = icingFactor;
        craft.aero.tempC = 15;
      }
      const centerFlow = makeZeroFlowSample(1.225);
      const field = createZeroFlowField(1.225);
      const model = createAeroModel('velvet_saucer');
      let wrench = model.computeWrench(craft, field, centerFlow, FIXED_DT, 0);
      for (let i = 1; i <= 90; i++) {
        wrench = model.computeWrench(craft, field, centerFlow, FIXED_DT, i * FIXED_DT);
      }
      return { craft, wrench };
    };

    const cleanSub = setup(0, 110);
    const qBody = 0.5 * 1.225 * 110 * 110;
    const cdFromDrag = cleanSub.wrench.dragTotal / (qBody * cleanSub.craft.wingArea);
    expect(Math.abs(cleanSub.wrench.effectiveCd - cdFromDrag)).toBeLessThan(1e-6);

    const transonic = setup(0, 230);
    expect(transonic.wrench.machNumber).toBeGreaterThan(0.55);
    const qTrans = 0.5 * 1.225 * 230 * 230;
    const cdTransFromDrag = transonic.wrench.dragTotal / (qTrans * transonic.craft.wingArea);
    expect(Math.abs(transonic.wrench.effectiveCd - cdTransFromDrag)).toBeLessThan(1e-6);
    expect(transonic.wrench.effectiveCd).toBeGreaterThan(cleanSub.wrench.effectiveCd);

    const iced = setup(1.0, 110);
    expect(iced.wrench.separationX).toBeLessThan(cleanSub.wrench.separationX);
  });
});

// ============================================================================
// R2 — Cockpit / CRT / Exterior Wing PBR
// ============================================================================

describe('R2 Cockpit & CRT regressions', () => {
  it('chronos_dart CWP pods and 243.00/121.50 VHF are unobstructed from cockpit eye', () => {
    stubCanvasDocument();
    const { enc, signals, craft } = createSimForTier('chronos_dart');
    const cockpit = buildCockpitForTier('chronos_dart');
    cockpit.update(craft, signals, FIXED_DT, enc.climateConfig);

    const eye = new THREE.Vector3(0, BASE_HEAD_Y, BASE_HEAD_Z);
    const specs = getHotspotSpecsForTier('chronos_dart');
    const checkedIds = ['cwp_left', 'cwp_right', 'vhf'] as const;

    for (const id of checkedIds) {
      const spec = specs.find((s) => s.id === id);
      expect(spec, `missing hotspot spec ${id}`).toBeDefined();
      const targetPts = sampleHotspotFacePoints(spec!);
      const { center, box, quat } = buildHotspotTargetBox(spec!);
      const invQuat = quat.clone().invert();
      const expandedBox = box.clone().expandByScalar(0.015);
      const localPt = new THREE.Vector3();

      const result = countBlockedRays(cockpit.root, eye, targetPts, {
        ignoreMesh: (mesh) => {
          const wp = mesh.getWorldPosition(new THREE.Vector3());
          localPt.copy(wp).sub(center).applyQuaternion(invQuat);
          return expandedBox.containsPoint(localPt);
        },
        hitMargin: 0.025,
      });
      expect(
        result.blocked,
        `chronos_dart ${id} blocked rays (${result.blockers.join(', ')})`
      ).toBe(0);
    }

    cockpit.pilotRig.dispose();
  });

  it('crtBrowLip and upper brow clear top CRT header bar ([1:AERO] [2:NAV RADAR] [3:ORBIT]) on ALL 4 tiers', () => {
    stubCanvasDocument();
    const eye = new THREE.Vector3(0, BASE_HEAD_Y, BASE_HEAD_Z);

    for (const tier of CRAFT_TIER_IDS) {
      const { enc, signals, craft } = createSimForTier(tier);
      const cockpit = buildCockpitForTier(tier);
      cockpit.update(craft, signals, FIXED_DT, enc.climateConfig);
      cockpit.root.updateMatrixWorld(true);

      let crtScreen: THREE.Mesh | null = null;
      cockpit.root.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh &&
          obj.geometry instanceof THREE.PlaneGeometry &&
          obj.material instanceof THREE.MeshBasicMaterial &&
          obj.material.map === cockpit.crt.texture
        ) {
          crtScreen = obj;
        }
      });
      expect(crtScreen, `${tier} crtScreen`).not.toBeNull();

      const screen = crtScreen!;
      const p = (screen.geometry as THREE.PlaneGeometry).parameters;
      const topPts: THREE.Vector3[] = [];
      const localHalfW = p.width * 0.5;
      const localHalfH = p.height * 0.5;
      for (const u of [-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9]) {
        for (const vFrac of [0.955, 0.92, 0.885]) {
          const local = new THREE.Vector3(
            u * localHalfW,
            localHalfH * (2 * vFrac - 1),
            0.002
          );
          screen.localToWorld(local);
          topPts.push(local);
        }
      }

      const result = countBlockedRays(cockpit.root, eye, topPts, {
        ignoreMesh: (mesh) => {
          if (mesh === screen || isDescendantOf(mesh, cockpit.pilotRig.group)) return true;
          const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
          return mat instanceof THREE.ShaderMaterial && mat.transparent;
        },
        hitMargin: 0.012,
      });
      expect(
        result.blocked,
        `${tier} top CRT header bar blocked (${result.blockers.join(', ')})`
      ).toBe(0);

      cockpit.pilotRig.dispose();
    }
  });

  it('Space + NAV/ORBIT right pane has zero non-uniform ctx.scale squash across all 4 tiers', () => {
    const scaleLog: Array<[number, number]> = [];
    stubCanvasDocument({ scaleLog });
    const crt = new CockpitCrtDisplay();

    for (const tier of CRAFT_TIER_IDS) {
      const { signals, craft } = createSimForTier(tier, 'calibration', {
        pos: { x: 0, y: 1450, z: 0 },
        vel: { x: 0, y: 0, z: -120 },
      });
      craft.pos.y = 1450;
      const flight = flightOf(craft);
      flight.expedition = true;
      flight.world = 'calibration';
      if (craft.flight) craft.flight.medium = 'air';

      const spaceSignals: SimSignals = {
        ...signals,
        flight: { ...flight, medium: 'air', transit: 0.25 },
      };

      const panelSpy = vi.spyOn(
        crt as unknown as { drawCompactSpaceLoadPanel: () => void },
        'drawCompactSpaceLoadPanel'
      );
      for (const mode of ['nav', 'orbit'] as const) {
        scaleLog.length = 0;
        panelSpy.mockClear();
        crt.setMode(mode);
        crt.update(craft, 0.5, 0.1, spaceSignals, false);
        expect(panelSpy, `${tier} Space+${mode} must render drawCompactSpaceLoadPanel`).toHaveBeenCalledTimes(1);
        const nonUniform = scaleLog.filter(([sx, sy]) => Math.abs(sx - sy) > 1e-4);
        expect(
          nonUniform,
          `${tier} Space+${mode} non-uniform ctx.scale calls`
        ).toHaveLength(0);
      }
      panelSpy.mockRestore();
    }
  });

  it('T1/T2/T3 exterior wing materials enforce roughness >= 0.78', () => {
    stubCanvasDocument();
    const expectedWingColors: Record<'sol_drifter' | 'velvet_saucer' | 'stardust', number[]> = {
      sol_drifter: [0x96a4b6, 0x262c3a, 0x9aa6b8],
      velvet_saucer: [0x8a7ba8, 0x4b2272, 0x1a1528],
      stardust: [0x201c34, 0xc8a452],
    };

    for (const tier of ['sol_drifter', 'velvet_saucer', 'stardust'] as const) {
      const cockpit = buildCockpitForTier(tier);
      cockpit.root.updateMatrixWorld(true);
      const found = new Map<number, number>();
      const wp = new THREE.Vector3();
      const box = new THREE.Box3();
      const size = new THREE.Vector3();
      cockpit.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.getWorldPosition(wp);
        box.setFromObject(obj);
        box.getSize(size);
        // Exterior wings/saucer rings either sit outside the tub (|x|>0.7, z<-0.9) or span >1.0 m
        const isExterior =
          Math.abs(wp.x) > 0.7 || wp.z < -0.9 || Math.max(size.x, size.z) > 1.0;
        if (!isExterior) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (mat instanceof THREE.MeshStandardMaterial) {
            const hex = mat.color.getHex();
            if (expectedWingColors[tier].includes(hex)) {
              found.set(hex, Math.min(found.get(hex) ?? Infinity, mat.roughness));
            }
          }
        }
      });
      for (const hex of expectedWingColors[tier]) {
        const roughness = found.get(hex);
        expect(roughness, `${tier} wing mat 0x${hex.toString(16)} missing`).toBeDefined();
        expect(
          roughness!,
          `${tier} wing mat 0x${hex.toString(16)} roughness >= 0.78`
        ).toBeGreaterThanOrEqual(0.78);
      }
      cockpit.pilotRig.dispose();
    }
  });
});

// ============================================================================
// R3 — 8 Distinct Worlds
// ============================================================================

describe('R3 8 distinct worlds regressions', () => {
  it('all 8 FLIGHT_WORLDS have unique biome IDs, climateIds, seeds, and 0 waterfall mismatches', () => {
    const biomes = new Set<string>();
    const climates = new Set<string>();
    const seeds = new Set<number>();
    let waterfallMismatches = 0;

    for (const worldId of FLIGHT_WORLDS) {
      const enc = getEncounterById(worldId);
      biomes.add(enc.terrainConfig.biome);
      climates.add(enc.climateConfig.id);
      seeds.add(enc.terrainConfig.seed);

      const terrain = new TerrainField(enc.terrainConfig);
      const expected = terrain.placeWaterfallsForBiome();
      const actual = enc.climateConfig.waterfalls;
      if (actual.length !== expected.length) {
        waterfallMismatches += Math.abs(actual.length - expected.length) + 1;
        continue;
      }
      for (let i = 0; i < expected.length; i++) {
        const a = actual[i];
        const e = expected[i];
        const posErr = Math.hypot(
          a.topPos.x - e.topPos.x,
          a.topPos.y - e.topPos.y,
          a.topPos.z - e.topPos.z
        );
        if (a.id !== e.id || posErr > 0.25 || Math.abs(a.dropHeight - e.dropHeight) > 0.25) {
          waterfallMismatches++;
        }
      }
    }

    expect(FLIGHT_WORLDS.length).toBe(8);
    expect(biomes.size).toBe(8);
    expect(climates.size).toBe(8);
    expect(seeds.size).toBe(8);
    expect(waterfallMismatches).toBe(0);
  });

  it('orion_ridge Gerstner CPU/GPU water wave parity is < 0.05 m', () => {
    const orionEnc = getEncounterById('roche_slingshot');
    expect(orionEnc.terrainConfig.biome).toBe('orion_ridge');
    const terrain = new TerrainField(orionEnc.terrainConfig);
    const waterY = orionEnc.terrainConfig.waterLevel ?? 24;
    const profile = getWaterWaveProfile('orion_ridge');

    const smooth01 = (e0: number, e1: number, x: number) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };

    let maxErr = 0;
    const times = [0, 1.35, 4.7, 12.2];
    for (const t of times) {
      for (let x0 = -120; x0 <= 120; x0 += 40) {
        for (let z0 = -560; z0 <= -280; z0 += 40) {
          const depth = waterY - terrain.heightAt(x0, z0);
          if (depth <= 0.5) continue;
          const depthAtten = smooth01(0, WATER_WAVE_DEPTH_ATTEN_M, depth);
          let dispX = 0;
          let dispY = 0;
          let dispZ = 0;
          for (const c of profile.components) {
            const a = c.amp * depthAtten;
            const f = c.k * (c.dirX * x0 + c.dirZ * z0) - c.omega * t + c.phaseOffset;
            dispX += c.dirX * (a * Math.cos(f));
            dispY += a * Math.sin(f);
            dispZ += c.dirZ * (a * Math.cos(f));
          }
          const wx = x0 + dispX;
          const wz = z0 + dispZ;
          const gpuY = waterY + dispY;
          const cpuSample = sampleWaterSurface('orion_ridge', waterY, wx, wz, t);
          maxErr = Math.max(maxErr, Math.abs(cpuSample.waterY - gpuY));
        }
      }
    }

    expect(maxErr).toBeLessThan(0.05);
  });

  it('Vulcan central vent is dry (>= 30 m) with curY === 0 and moat (r in [165, 310]) has depth >= 14 m and upwelling > 10 m/s', () => {
    const vulcanEnc = getEncounterById('vulcan_caldera');
    const terrain = new TerrainField(vulcanEnc.terrainConfig);
    const waterY = terrain.waterHeightAt(10, -460);

    const ventH = terrain.heightAt(10, -460);
    expect(ventH).toBeGreaterThanOrEqual(30);
    expect(currentAtTide('obsidian_caldera', vec3(10, ventH, -460), 0).y).toBe(0);

    let minDepth = Infinity;
    for (let deg = 0; deg < 360; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      for (const r of [185, 225, 265, 295]) {
        const mx = 10 + Math.cos(rad) * r;
        const mz = -460 + Math.sin(rad) * r;
        const depth = waterY - terrain.heightAt(mx, mz);
        minDepth = Math.min(minDepth, depth);
      }
    }
    expect(minDepth).toBeGreaterThanOrEqual(14);

    const hotspotCur = currentAtTide(
      'obsidian_caldera',
      vec3(VULCAN_MOAT_VENT.x, waterY - 8, VULCAN_MOAT_VENT.z),
      0
    );
    expect(hotspotCur.y).toBeGreaterThan(10);
  });

  it('East Cirque Dome foundation is anchored <= -30 m below landmark base Y', () => {
    const aureliaEnc = getEncounterById('calibration');
    const terrain = new TerrainField(aureliaEnc.terrainConfig);
    const domeDef = terrain.placeLandmarksForBiome().find((lm) => lm.name === 'East Cirque Dome');
    expect(domeDef).toBeDefined();

    const disposables: Array<{ dispose(): void }> = [];
    const handle = buildScenicLandmarksAndLife(
      [domeDef!],
      terrain,
      aureliaEnc.climateConfig,
      disposables
    );
    expect(handle).not.toBeNull();
    handle!.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(handle!.group);
    const minLocalY = box.min.y - domeDef!.pos.y;
    expect(minLocalY).toBeLessThanOrEqual(-30);

    for (const d of disposables) d.dispose();
  });
});

// ============================================================================
// R4 — Orbital Auto-Lock
// ============================================================================

describe('R4 Orbital auto-lock regressions', () => {
  it('all 7 getOrbitalDestinations("calibration") bearings lock onto exact intended world with targetWorld = null', () => {
    const dests = getOrbitalDestinations('calibration');
    expect(dests.length).toBe(7);
    const enc = getEncounterById('calibration');
    const profile = computeWorldAtmosphereProfile(enc.planetarySystem);

    for (const dest of dests) {
      const { craft } = createSimForTier('sol_drifter', 'calibration');
      const flight = flightOf(craft);
      flight.expedition = true;
      flight.world = 'calibration';
      flight.targetWorld = null;
      flight.destination = null;
      flight.transit = 0;

      const passage = new Passage(false);
      const yaw = -dest.bearingRad;
      craft.quat = quatFromEulerYXZ(0, yaw, 0);
      craft.omega = vec3(0, 0, 0);
      const dirX = Math.sin(dest.bearingRad);
      const dirZ = -Math.cos(dest.bearingRad);
      craft.pos = vec3(0, profile.karmanAltitudeM + 100, 0);
      craft.prevPos = vec3(0, profile.karmanAltitudeM + 100, 0);

      for (let tick = 0; tick < 90; tick++) {
        craft.prevPos = { ...craft.pos };
        craft.pos = vec3(
          craft.pos.x + dirX * 1.2,
          profile.karmanAltitudeM + 100,
          craft.pos.z + dirZ * 1.2
        );
        passage.step(craft, profile);
      }

      expect(
        flight.destination,
        `bearing ${dest.bearingRad.toFixed(3)} should lock ${dest.world}`
      ).toBe(dest.world);
      expect(flight.targetWorld).toBeNull();
    }
  });
});

// ============================================================================
// R5 — Physiology & Head Pitch
// ============================================================================

describe('R5 Physiology & head pitch regressions', () => {
  it('headKinematics lower pitch clamp is <= -0.5934 rad (-34°)', () => {
    const state = createPilotHeadState();
    for (let i = 0; i < 240; i++) {
      stepPilotHeadKinematics(state, {
        gLoad: 1,
        longAccelG: 0,
        bankRad: 0,
        rollCmd: 0,
        yawCmd: 0,
        alphaRad: 0,
        betaRad: 0,
        buffet: 0,
        rotorTurbulence: 0,
        targetGlanceYaw: 0,
        targetHeadLookYaw: 0,
        targetHeadLookPitch: -1.5,
        dt: FIXED_DT,
        simTime: i * FIXED_DT,
      });
    }
    expect(state.currentHeadLookPitch).toBeLessThanOrEqual(-0.5934);
  });

  it('pilotPhysiology sustained exosphere (1400 m) gives mild perfusion dip & strain without 1G blackout', () => {
    const state = createPilotPhysiologyState();
    for (let i = 0; i < 1200; i++) {
      stepPilotPhysiology(state, {
        dt: FIXED_DT,
        gLoad: 1.0,
        bankRad: 0,
        aglM: 1400,
        altitudeM: 1400,
        karmanAltitudeM: 1200,
        decohered: false,
        agsmBrace: false,
      });
    }
    expect(state.cerebralPerfusion).toBeLessThan(0.99);
    expect(state.cerebralPerfusion).toBeGreaterThan(0.8);
    expect(state.motorSteadiness).toBeLessThan(1.0);
    expect(state.glocActive).toBe(false);
    expect(state.blackoutFactor).toBe(0);
  });

  it('EmbodiedPilotRig.dispose() is idempotent', () => {
    stubCanvasDocument();
    const rig = new EmbodiedPilotRig();
    const geoDisposes: Array<ReturnType<typeof vi.spyOn>> = [];
    const matDisposes: Array<ReturnType<typeof vi.spyOn>> = [];
    rig.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geoDisposes.push(vi.spyOn(obj.geometry, 'dispose'));
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) matDisposes.push(vi.spyOn(m, 'dispose'));
      }
    });
    expect(() => rig.dispose()).not.toThrow();
    expect(() => rig.dispose()).not.toThrow();
    expect(geoDisposes.some((s) => s.mock.calls.length === 1)).toBe(true);
    expect(matDisposes.some((s) => s.mock.calls.length === 1)).toBe(true);
    for (const s of geoDisposes) expect(s.mock.calls.length).toBeLessThanOrEqual(1);
    for (const s of matDisposes) expect(s.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

// ============================================================================
// R6 — Skill Sequences
// ============================================================================

describe('R6 Skill sequence regressions', () => {
  it('unpowered glide (thr=0, boost=0) injects 0 J/kg thrust energy via speedPreserveImpulse and banks boostCharge instead', () => {
    const runGlide = (throttle: number) => {
      const { sim, craft } = createSimForTier('sol_drifter', 'calibration', {
        pos: { x: 0, y: 120, z: 0 },
        vel: { x: 0, y: 0, z: -100 },
      });
      craft.quat = quatFromEulerYXZ(0, 0, 0);
      craft.vel = vec3(0, 10, -100);
      craft.controls.throttle = throttle;
      craft.controls.pitch = 0.8;
      if (craft._propulsion) {
        craft._propulsion.boostCharge = 0.2;
        craft._propulsion.boostLevel = 0;
        craft._propulsion.boostThrustFraction = 0;
        craft._propulsion.whipBonusThrustFraction = 0;
        craft._propulsion.boostOverheated = false;
      }
      const boostBefore = craft._propulsion?.boostCharge ?? 0;
      const prevSeq = sim.getSkillSequenceState(craft.id)!;
      sim.restoreSkillSequenceState(craft.id, {
        ...prevSeq,
        skimAccumSec: 0.5,
        _skimCooldown: 0,
      });
      const surfaceY = Math.max(
        sim.terrain.heightAt(craft.pos.x, craft.pos.z),
        sim.terrain.waterHeightAt(craft.pos.x, craft.pos.z)
      );
      craft.pos.y = surfaceY + 6;
      sim.step(
        {
          [craft.id]: {
            pitchUp: true,
            pitchDown: false,
            rollLeft: false,
            rollRight: false,
            yawLeft: false,
            yawRight: false,
            throttleUp: throttle > 0,
            throttleDown: false,
            throttleCut: throttle === 0,
            throttleMode: 'persistent',
            boost: false,
            signature: false,
            resonanceLock: false,
            fireDisc: false,
          },
        },
        FIXED_DT
      );
      const seqAfter = sim.getSkillSequenceState(craft.id)!;
      return {
        thrustJ: craft.aero.energyBudget?.thrust ?? 0,
        boostDelta: (craft._propulsion?.boostCharge ?? 0) - boostBefore,
        crisp: seqAfter.crispnessBoost,
        triggered: seqAfter.triggeredThisTick,
        seqId: seqAfter.lastSequence,
      };
    };

    const unpowered = runGlide(0);
    const powered = runGlide(0.5);

    expect(unpowered.triggered).toBe(true);
    expect(unpowered.thrustJ).toBe(0);
    expect(unpowered.boostDelta).toBeGreaterThan(0);
    expect(unpowered.crisp).toBeGreaterThan(0);

    expect(powered.triggered).toBe(true);
    expect(powered.thrustJ).toBeGreaterThan(50);
  });

  it('stepSpeeder decays chainTimer and clears triggeredThisTick after idle', () => {
    const { sim, enc } = createSimForTier('sol_drifter', 'calibration');
    const props = getSpeederPropsForBiome(enc.terrainConfig.biome, sim.terrain, enc.climateConfig);
    const gate = props.find((p) => p.kind === 'boost_gate') ?? props[0];
    expect(gate).toBeDefined();

    sim.deploySpeeder('hoverboard');
    const hb = sim.getHoverboardState();
    hb.pos = { x: gate.pos.x, y: gate.pos.y + 1.2, z: gate.pos.z + 1.5 };
    hb.vel = { x: 0, y: 0, z: -28 };
    hb.yaw = 0;

    const inputFwd = { ...createEmptySpeederControl(), forward: true };
    const inputIdle = createEmptySpeederControl();

    let hitProp = false;
    for (let i = 0; i < 20; i++) {
      const res = sim.stepSpeeder(inputFwd, FIXED_DT);
      if (res.propHits > 0) {
        hitProp = true;
        break;
      }
    }
    expect(hitProp).toBe(true);
    const player = sim.getPlayer()!;
    const seqHit = sim.getSkillSequenceState(player.id)!;
    expect(seqHit.triggeredThisTick).toBe(true);
    expect(seqHit.chainTimer).toBeGreaterThan(0);
    expect(seqHit.chainRank).toBeGreaterThan(0);

    // Move clear of the boost gate and rest so cooldown expiry cannot re-trigger it during idle decay
    hb.pos.z -= 40;
    hb.vel = { x: 0, y: 0, z: 0 };
    sim.stepSpeeder(inputIdle, FIXED_DT);
    expect(sim.getSkillSequenceState(player.id)!.triggeredThisTick).toBe(false);

    for (let i = 0; i < 600; i++) {
      sim.stepSpeeder(inputIdle, FIXED_DT);
    }
    const seqIdle = sim.getSkillSequenceState(player.id)!;
    expect(seqIdle.chainTimer).toBe(0);
    expect(seqIdle.chainRank).toBe(0);
    expect(seqIdle.timingGrade).toBe('');
    expect(player.aero.flowChainTimer).toBe(0);
    expect(player.aero.flowChainRank).toBe(0);
    expect(player.aero.timingGrade).toBe('');
  });

  it('awards HYDRO-SKIM SLINGSHOT strictly over water vs GROUND-EFFECT SKIM over dry land', () => {
    const runSkim = (overWater: boolean) => {
      const state = createSkillSequenceState();
      const base: SkillSequenceInput = {
        dt: 0.1,
        simTime: 0,
        airspeed: 95,
        agl: 6,
        overWater,
        bankRad: 0,
        yawCmd: 0,
        rollCmd: 0,
        pitchCmd: 0,
        gLoad: 1.0,
        isStalled: false,
        decohered: false,
        glocActive: false,
        whipTriggeredThisTick: false,
        inShear: false,
        nearArchOrGap: false,
        inPeriapsisSlingshot: false,
        inWaterfallMist: false,
        inThermalPlume: false,
        karmanFraction: 0.1,
        reentryHeatFactor: 0,
        verticalSpeed: 0,
        signature: 0,
      };
      for (let i = 0; i < 5; i++) {
        stepSkillSequences(state, { ...base, simTime: i * 0.1 });
      }
      stepSkillSequences(state, {
        ...base,
        simTime: 0.6,
        pitchCmd: 0.7,
        verticalSpeed: 8.5,
      });
      return state.lastSequence;
    };

    expect(runSkim(true)).toBe('HYDRO-SKIM SLINGSHOT');
    expect(runSkim(false)).toBe('GROUND-EFFECT SKIM');
  });
});

// ============================================================================
// R7 — Landing UI
// ============================================================================

describe('R7 Landing UI regressions', () => {
  it('onSelectMode fires and persists across world, craft, and Lab Unlock updates', () => {
    const { body } = installFakeDom();
    const mount = new FakeElement('div');
    body.appendChild(mount);

    let selectedMode: LandingMode = 'expedition';
    let selectedWorld: FlightWorld = 'calibration';
    let selectedCraft: CraftTierId = 'sol_drifter';
    let labUnlock = false;
    const modeLog: LandingMode[] = [];

    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectMode: (mode) => {
        modeLog.push(mode);
        selectedMode = mode;
      },
      onSelectWorld: (w) => {
        selectedWorld = w;
        ui.update(
          makeLandingState({
            activeMode: selectedMode,
            activeWorldId: selectedWorld,
            activeCraftTier: selectedCraft,
            labUnlock,
          })
        );
      },
      onSelectCraft: (t) => {
        selectedCraft = t;
        ui.update(
          makeLandingState({
            activeMode: selectedMode,
            activeWorldId: selectedWorld,
            activeCraftTier: selectedCraft,
            labUnlock,
          })
        );
      },
      onToggleLabUnlock: (next) => {
        labUnlock = next;
        ui.update(
          makeLandingState({
            activeMode: selectedMode,
            activeWorldId: selectedWorld,
            activeCraftTier: selectedCraft,
            labUnlock,
          })
        );
      },
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState({ activeMode: selectedMode }));
    ui.show();

    const windsurfBtn = mount.querySelector('button[data-mode="windsurf"]')!;
    expect(windsurfBtn).not.toBeNull();
    windsurfBtn.click();
    expect(modeLog).toEqual(['windsurf']);
    expect(selectedMode).toBe('windsurf');

    const secondWorld = mount.querySelectorAll('.ls-world-card')[2];
    secondWorld.click();
    const labToggle = mount.querySelector('.ls-lab-toggle');
    if (labToggle) labToggle.click();
    const craftBtn = mount.querySelectorAll('.ls-craft-btn')[1];
    if (craftBtn) craftBtn.click();

    expect(selectedMode).toBe('windsurf');
    expect(windsurfBtn.getAttribute('aria-checked')).toBe('true');

    ui.destroy();
  });

  it('Tab to .ls-world-card + Enter selects the focused world instead of launching stale world', () => {
    const { fakeDoc, body } = installFakeDom();
    const mount = new FakeElement('div');
    body.appendChild(mount);

    const onSelectWorld = vi.fn();
    const onLaunch = vi.fn();
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch,
      onSelectWorld,
      onSelectCraft: vi.fn(),
      onToggleLabUnlock: vi.fn(),
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState({ activeWorldId: 'calibration' }));
    ui.show();

    const cards = mount.querySelectorAll('.ls-world-card');
    expect(cards.length).toBe(8);
    const vulcanCard = cards.find((c) => c.dataset.worldId === 'vulcan_caldera')!;
    expect(vulcanCard).toBeDefined();
    vulcanCard.focus();

    // Enter must NOT be intercepted/prevented so the browser activates the focused world button click
    const ev = fakeDoc.dispatchKeyDown('Enter', vulcanCard);
    expect(ev.defaultPrevented).toBe(false);
    expect(onLaunch).not.toHaveBeenCalled();
    vulcanCard.click();
    expect(onSelectWorld).toHaveBeenCalledWith('vulcan_caldera');

    ui.destroy();
  });
});

// ============================================================================
// R8 — Speeders, Mounts & Surface PBR
// ============================================================================

describe('R8 Speeders & mounts regressions', () => {
  it('Windsurf retracted mag-skates are hidden on water and deployed with minY >= 0 on land', () => {
    const ws = createWindsurfVisual();
    const port = ws.group.getObjectByName('windsurf-magskate-port')!;
    const stbd = ws.group.getObjectByName('windsurf-magskate-stbd')!;
    expect(port).toBeDefined();
    expect(stbd).toBeDefined();

    const baseState: WindsurfState = {
      pos: vec3(0, 20, 0),
      vel: vec3(0, 0, -18),
      headingRad: 0,
      heelRad: 0,
      pitchRad: 0,
      sailAngleRad: 0.4,
      apparentWindSpeed: 22,
      apparentWindAngleRad: 0.5,
      foiling: true,
      foilHeightM: 0.72,
      foilDeploy: 1,
      landSkateDeploy: 0,
      waveSlope: 0,
      airtimeSec: 0,
      jibing: false,
      jibeTimer: 0,
      trickCombo: 0,
      trickTimer: 0,
      trickLabel: '',
      trickTriggeredThisTick: false,
      surfaceKind: 'water',
      isOverWater: true,
      shoreBlend: 0,
      boostCharge: 1,
      boostLevel: 0,
      active: true,
      sprayIntensity: 0,
    };

    for (let i = 0; i < 60; i++) {
      ws.update(baseState, 0.05, i * 0.05);
    }
    expect(port.visible).toBe(false);
    expect(stbd.visible).toBe(false);

    const landState: WindsurfState = {
      ...baseState,
      isOverWater: false,
      foiling: false,
      foilDeploy: 0,
      foilHeightM: 0,
      landSkateDeploy: 1,
      surfaceKind: 'sand',
    };
    for (let i = 0; i < 60; i++) {
      ws.update(landState, 0.05, 3 + i * 0.05);
    }
    expect(port.visible).toBe(true);
    expect(stbd.visible).toBe(true);
    ws.group.updateMatrixWorld(true);
    const portMinY = new THREE.Box3().setFromObject(port).min.y - ws.boardPivot.position.y;
    const stbdMinY = new THREE.Box3().setFromObject(stbd).min.y - ws.boardPivot.position.y;
    expect(portMinY).toBeGreaterThanOrEqual(-1e-3);
    expect(stbdMinY).toBeGreaterThanOrEqual(-1e-3);

    ws.dispose();
  });

  it('all 4 craft mounts have 0 canopy-box collisions across p=0.05..0.95 (land & water, mount & dismount, margin >= 0.30 m)', () => {
    const configs: Array<{
      tier: CraftTierId;
      create: () => {
        visual: {
          group: THREE.Group;
          setParkedPose: (
            pos: { x: number; y: number; z: number },
            yaw: number,
            canopyOpen: number,
            rampDeploy: number,
            onWater: boolean
          ) => void;
          dispose: () => void;
        };
      };
      evalKf: (src: BoardingTransitionState, p: number, out: BoardingTransitionState) => void;
      canopyMeshFilter: (mesh: THREE.Mesh) => boolean;
    }> = [
      {
        tier: 'chronos_dart',
        create: createChronosDartMount,
        evalKf: computeChronosDartKeyframes,
        canopyMeshFilter: (m) => {
          let cur: THREE.Object3D | null = m;
          while (cur) {
            if (cur.name === 'chronos_canopy_rail') return true;
            cur = cur.parent;
          }
          return false;
        },
      },
      {
        tier: 'sol_drifter',
        create: createSolDrifterMount,
        evalKf: computeSolDrifterKeyframes,
        canopyMeshFilter: (m) => {
          let cur: THREE.Object3D | null = m;
          while (cur) {
            if (cur.name === 'sol_drifter_canopy_pivot') return true;
            cur = cur.parent;
          }
          return false;
        },
      },
      {
        tier: 'velvet_saucer',
        create: createVelvetSaucerMount,
        evalKf: computeVelvetSaucerKeyframes,
        canopyMeshFilter: (m) => {
          let cur: THREE.Object3D | null = m;
          while (cur) {
            if (cur.name.startsWith('velvet_saucer_iris_petal_')) return true;
            cur = cur.parent;
          }
          return false;
        },
      },
      {
        tier: 'stardust',
        create: createStardustMount,
        evalKf: computeStardustKeyframes,
        canopyMeshFilter: (m) => {
          let cur: THREE.Object3D | null = m;
          while (cur) {
            if (
              cur.name === 'stardust_gullwing_port' ||
              cur.name === 'stardust_gullwing_starboard'
            ) {
              return true;
            }
            cur = cur.parent;
          }
          return false;
        },
      },
    ];

    const scratch = {
      localPt: new THREE.Vector3(),
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
      c: new THREE.Vector3(),
      closest: new THREE.Vector3(),
      tri: new THREE.Triangle(),
    };
    const camPt = new THREE.Vector3();

    for (const cfg of configs) {
      const mount = cfg.create();
      const visual = mount.visual;
      const canopyMeshes: THREE.Mesh[] = [];
      visual.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && cfg.canopyMeshFilter(obj)) {
          canopyMeshes.push(obj);
        }
      });
      expect(canopyMeshes.length, `${cfg.tier} canopy meshes`).toBeGreaterThan(0);

      let minMargin = Infinity;
      let collisions = 0;

      for (const onWater of [false, true]) {
        for (const direction of ['mount', 'dismount'] as const) {
          const src = createEmptyBoardingState();
          const out = createEmptyBoardingState();
          src.active = true;
          src.direction = direction;
          src.fromMode = direction === 'mount' ? 'hoverboard' : 'aircraft';
          src.toMode = direction === 'mount' ? 'aircraft' : 'hoverboard';
          src.craftTier = cfg.tier;
          src.parkedCraftPos = vec3(0, 10, 0);
          src.parkedCraftYaw = 0;
          src.parkedOnWater = onWater;

          for (let step = 5; step <= 95; step += 2) {
            const p = step / 100;
            cfg.evalKf(src, p, out);
            visual.setParkedPose(
              out.parkedCraftPos,
              out.parkedCraftYaw,
              out.canopyOpen,
              out.rampDeploy,
              onWater
            );
            visual.group.updateMatrixWorld(true);
            camPt.set(out.cameraPos.x, out.cameraPos.y, out.cameraPos.z);

            for (const mesh of canopyMeshes) {
              const d = meshPointDistance(mesh, camPt, scratch);
              if (d <= 0.001) collisions++;
              minMargin = Math.min(minMargin, d);
            }
          }
        }
      }

      expect(collisions, `${cfg.tier} canopy collisions`).toBe(0);
      expect(minMargin, `${cfg.tier} min canopy margin`).toBeGreaterThanOrEqual(0.3);
      visual.dispose();
    }
  });

  it('MountOrchestrator <-> createSolDrifterMount() mid-transition snap is === 0.000 m', () => {
    const orch = createMountOrchestrator();
    const ctx = {
      craftTier: 'sol_drifter' as const,
      craftPos: vec3(12, 4, -30),
      craftYaw: 0.45,
      targetPos: vec3(9, 4, -29),
      targetYaw: 0.45,
      onWater: false,
    };

    orch.setActiveMode('aircraft');
    expect(orch.startTransition('hoverboard', ctx)).toBe(true);
    let elapsed = 0;
    for (let i = 0; i < 18; i++) {
      const dt = 1 / 60;
      elapsed += dt;
      orch.step(dt, elapsed);
    }
    const orchState = orch.state;
    const directOut = createEmptyBoardingState();
    const pCraft = clamp(elapsed / 0.62, 0, 1);
    const src = createEmptyBoardingState();
    src.active = true;
    src.direction = 'dismount';
    src.fromMode = 'aircraft';
    src.toMode = 'hoverboard';
    src.craftTier = 'sol_drifter';
    src.parkedCraftPos = { ...ctx.craftPos };
    src.parkedCraftYaw = ctx.craftYaw;
    src.parkedOnWater = false;
    computeSolDrifterKeyframes(src, pCraft, directOut);

    const visual = orch.getCraftMountVisual('sol_drifter');
    expect(visual).toBeDefined();
    expect(
      Math.hypot(
        orchState.pilotWorldPos.x - directOut.pilotWorldPos.x,
        orchState.pilotWorldPos.y - directOut.pilotWorldPos.y,
        orchState.pilotWorldPos.z - directOut.pilotWorldPos.z
      )
    ).toBeLessThan(1e-12);
    expect(
      Math.hypot(
        orchState.cameraPos.x - directOut.cameraPos.x,
        orchState.cameraPos.y - directOut.cameraPos.y,
        orchState.cameraPos.z - directOut.cameraPos.z
      )
    ).toBeLessThan(1e-12);
    expect(orchState.canopyOpen).toBeCloseTo(directOut.canopyOpen, 12);

    orch.dispose();
  });

  it('speederProps & groundRamps materials across all 8 biomes enforce roughness >= 0.42', () => {
    for (const worldId of FLIGHT_WORLDS) {
      const enc = getEncounterById(worldId);
      const biome = enc.terrainConfig.biome;
      const terrain = new TerrainField(enc.terrainConfig);
      const disposables: Array<{ dispose(): void }> = [];

      const props = getSpeederPropsForBiome(biome, terrain, enc.climateConfig);
      const propsGrp = buildSpeederPropsGroup(props, enc.climateConfig, disposables).group;
      const ramps = getGroundRampsForBiome(biome);
      expect(ramps.length, `${biome} ramps`).toBeGreaterThan(0);
      const rampsGrp = buildGroundRampsMesh(biome, terrain, enc.climateConfig, disposables);

      for (const [label, grp] of [
        ['speederProps', propsGrp],
        ['groundRamps', rampsGrp],
      ] as const) {
        grp.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (mat instanceof THREE.MeshStandardMaterial) {
              expect(
                mat.roughness,
                `${biome} ${label} roughness >= 0.42`
              ).toBeGreaterThanOrEqual(0.42);
            }
          }
        });
      }

      for (const d of disposables) d.dispose();
    }
  });
});

// ============================================================================
// R9 — Disposal & Perf Budgets
// ============================================================================

describe('R9 Disposal & perf regressions', () => {
  it('zero static CanvasTexture growth across buildCockpitForTier() cycles (sol -> velvet -> stardust -> chronos -> sol)', () => {
    let createdCanvases = 0;
    stubCanvasDocument({
      onCreateCanvas: () => {
        createdCanvases++;
      },
    });

    const cycle: CraftTierId[] = [
      'sol_drifter',
      'velvet_saucer',
      'stardust',
      'chronos_dart',
      'sol_drifter',
    ];

    const pass1StaticTex = new Set<THREE.Texture>();
    for (const tier of cycle) {
      const cockpit = buildCockpitForTier(tier);
      expect(cockpit.disposableTextures ?? []).toHaveLength(0);
      cockpit.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial && m.map instanceof THREE.CanvasTexture) {
            if (m.map !== cockpit.crt.texture) pass1StaticTex.add(m.map);
          }
        }
      });
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }

    createdCanvases = 0;
    const pass2NewStaticTex = new Set<THREE.Texture>();
    for (const tier of cycle) {
      const cockpit = buildCockpitForTier(tier);
      expect(cockpit.disposableTextures ?? []).toHaveLength(0);
      cockpit.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial && m.map instanceof THREE.CanvasTexture) {
            if (m.map !== cockpit.crt.texture && !pass1StaticTex.has(m.map)) {
              pass2NewStaticTex.add(m.map);
            }
          }
        }
      });
      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }

    expect(pass2NewStaticTex.size).toBe(0);
    expect(createdCanvases).toBe(cycle.length * 4);
  });

  it('mountVelvetSaucer.dispose() disposes all 4 InstancedMeshes idempotently', () => {
    const mount = createVelvetSaucerMount();
    const instMeshes: THREE.InstancedMesh[] = [];
    mount.visual.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) instMeshes.push(obj);
    });
    expect(instMeshes.length).toBe(4);
    const spies = instMeshes.map((m) => vi.spyOn(m, 'dispose'));

    mount.visual.dispose();
    mount.visual.dispose();
    for (const spy of spies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('saturnia_spires < 250 meshes, aurora_fjord < 150 meshes, and unregInsts === 0', () => {
    const cases: Array<{ worldId: FlightWorld; maxMeshes: number }> = [
      { worldId: 'twin_mirrors', maxMeshes: 250 },
      { worldId: 'borealis_fjord', maxMeshes: 150 },
    ];

    for (const tc of cases) {
      const enc = getEncounterById(tc.worldId);
      const terrain = new TerrainField(enc.terrainConfig);
      const disposables: Array<{ dispose(): void }> = [];
      const handle = buildScenicLandmarksAndLife(
        terrain.placeLandmarksForBiome(),
        terrain,
        enc.climateConfig,
        disposables
      );
      expect(handle).not.toBeNull();

      let meshCount = 0;
      const dispSet = new Set<object>(disposables);
      let unregInsts = 0;
      handle!.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshCount++;
        if (obj instanceof THREE.InstancedMesh && !dispSet.has(obj)) {
          unregInsts++;
        }
      });

      expect(meshCount, `${tc.worldId} mesh count`).toBeLessThan(tc.maxMeshes);
      expect(unregInsts, `${tc.worldId} unregistered InstancedMeshes`).toBe(0);

      for (const d of disposables) d.dispose();
    }
  });
});
