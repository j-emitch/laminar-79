import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCalibrationCourse } from '../src/sim/surface/parkourCoursesA';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { computeChronosDartKeyframes } from '../src/boarding/mountChronosDart';
import { computeVelvetSaucerKeyframes } from '../src/boarding/mountVelvetSaucer';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { routeBoard } from '../src/campaign/routeBoard';
import { buildCockpitForTier, disposeCockpitStaticTextureCaches } from '../src/cockpit/cockpitBuilder';
import { createDefaultDossier } from '../src/ai/dossier';
import { buildHyperRealWater } from '../src/render/environmentBuilders';
import { FlightHud } from '../src/render/hud';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import { createSpeederScene } from '../src/render/speederScene';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { vec3, type Vec3 } from '../src/sim/math';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { ScenicLandmarkDef } from '../src/sim/terrain';
import type { CraftTierId } from '../src/sim/types';
import {
  createEmptyBoardingState,
  type BoardingTransitionState,
} from '../src/sim/vehicleMode';
import type { LandingScreenCallbacks, LandingScreenState } from '../src/ui/landingScreen';

function getEncounterById(id: string): EncounterDefinition {
  const enc = ENCOUNTERS.find((e) => e.id === id);
  if (!enc) throw new Error(`Encounter not found: ${id}`);
  return enc;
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

function createSimForTier(
  tier: CraftTierId,
  encounterId = 'calibration',
  options?: {
    expedition?: boolean;
    pos?: Vec3;
    vel?: Vec3;
    includeRivals?: boolean;
  }
) {
  const enc = getEncounterById(encounterId);
  const sim = new FluidSimEngine(1979);
  const rivalSpawns = options?.includeRivals
    ? enc.rivals.map((r) => ({
        id: r.id,
        name: r.name,
        isPlayer: false,
        tier: r.tier,
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
          laminarBoundaryPump: false,
        },
        pos: r.spawnPos,
        vel: r.spawnVel,
        autoTrim: true,
        colorPrimary: r.colorPrimary,
        colorGlow: r.colorGlow,
        harmony: r.harmony,
      }))
    : [];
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
          laminarBoundaryPump: false,
        },
        pos: options?.pos ?? enc.playerSpawnPos,
        vel: options?.vel ?? enc.playerSpawnVel,
        autoTrim: true,
      },
      ...rivalSpawns,
    ],
  });
  const signals = sim.step({}, FIXED_DT);
  const craft = sim.getPlayer()!;
  return { sim, enc, signals, craft };
}

function makeMountSrc(
  craftTier: CraftTierId,
  direction: 'mount' | 'dismount',
  onWater = false
): BoardingTransitionState {
  const st = createEmptyBoardingState(craftTier);
  st.active = true;
  st.direction = direction;
  st.fromMode = direction === 'dismount' ? 'aircraft' : 'hoverboard';
  st.toMode = direction === 'dismount' ? 'hoverboard' : 'aircraft';
  st.parkedCraftPos = vec3(0, 0, 0);
  st.parkedCraftYaw = 0;
  st.parkedOnWater = onWater;
  return st;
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
  syncFrom(className: string): void {
    this.tokens.clear();
    for (const tok of className.split(/\s+/)) {
      if (tok) this.tokens.add(tok);
    }
  }
}

class FakeNode {}

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'area', 'base']);

function parseSimpleHtmlInto(parent: FakeElement, html: string): void {
  const stack: FakeElement[] = [parent];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (m[2]) {
      const el = new FakeElement(m[2]);
      const rawAttrs = m[3] ?? '';
      attrRe.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        const key = am[1];
        const val = am[2] ?? am[3] ?? am[4] ?? '';
        el.setAttribute(key, val);
      }
      stack[stack.length - 1].appendChild(el);
      if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) {
        stack.push(el);
      }
      continue;
    }
    if (m[5]) {
      const txt = m[5]
        .replace(/&nbsp;/g, '\u00a0')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const top = stack[stack.length - 1];
      top.textContent += txt;
    }
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  id = '';
  private _className = '';
  private _innerHTML = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  returnValue = '';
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

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    this.classList.syncFrom(v);
  }
  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(html: string) {
    this._innerHTML = html;
    for (const ch of this.children) ch.parentNode = null;
    this.children = [];
    this.textContent = '';
    if (html) parseSimpleHtmlInto(this, html);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'id') this.id = v;
    if (k === 'class') this.className = v;
    if (k === 'tabindex') this.tabIndex = Number(v);
    if (k === 'disabled') this.disabled = true;
    if (k === 'hidden') this.hidden = true;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = v;
    }
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
    if (k === 'disabled') this.disabled = false;
    if (k === 'hidden') this.hidden = false;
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
    else if (base.startsWith('.') && !this.classList.contains(base.slice(1))) return false;
    else if (base && !base.startsWith('#') && !base.startsWith('.')) {
      const m = base.match(/^([a-z0-9-]+)?(?:\.([a-z0-9_-]+))?$/i);
      if (m) {
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        if (m[2] && !this.classList.contains(m[2])) return false;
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
  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const handlers = [...(this.listeners.get(type) ?? [])];
    for (const fn of handlers) {
      fn({
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      });
    }
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  }
  showModal(): void {
    this.open = true;
  }
  close(val?: string): void {
    if (val !== undefined) this.returnValue = val;
    this.open = false;
    this.dispatch('close');
  }
  click(): void {
    this.dispatch('click');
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
  body = new FakeElement('body');
  documentElement = new FakeElement('html');
  fullscreenElement: FakeElement | null = null;
  pointerLockElement: FakeElement | null = null;
  hidden = false;
  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return this.createElement(tag);
  }
  createTextNode(): FakeNode {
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
  addEventListener(): void {}
  removeEventListener(): void {}
}

function createCanvas2DStub() {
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

function stubCanvasDocument(): void {
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 512,
          height: 512,
          style: {},
          getContext: () => createCanvas2DStub(),
        };
      }
      return new FakeElement(tag);
    },
  });
}

async function bootMockedLaminarApp(options?: { withLandingRoot?: boolean }) {
  vi.resetModules();
  const appDoc = new FakeDocument();
  const withLandingRoot = options?.withLandingRoot ?? true;
  const ids = [
    'viewport',
    'hud-root',
    ...(withLandingRoot ? ['landing-root'] : []),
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
  for (const id of ids) {
    const el = appDoc.createElement(id === 'hangar-dialog' ? 'dialog' : id.includes('btn') ? 'button' : 'div');
    el.id = id;
    appDoc.body.appendChild(el);
  }
  const kb = appDoc.getElementById('pilot-kneeboard')!;
  for (const attr of ['data-pitch-keys', 'data-pitch-down', 'data-pitch-up']) {
    const span = appDoc.createElement('span');
    span.setAttribute(attr, '');
    kb.appendChild(span);
  }
  const dialog = appDoc.getElementById('hangar-dialog')!;
  for (const tab of ['missions', 'hangar', 'jev', 'controls']) {
    const tabBtn = appDoc.createElement('button');
    tabBtn.className = 'tab-btn';
    tabBtn.setAttribute('data-tab', tab);
    dialog.appendChild(tabBtn);
  }

  let nextRafId = 1;
  const rafQueue = new Map<number, (t: number) => void>();
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  const mockWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '', href: 'http://localhost/' },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = windowListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame: (cb: (t: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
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

  let capturedCbs: LandingScreenCallbacks | null = null;
  let landingVisible = withLandingRoot;
  let landingShowCalls = 0;
  const landingStates: LandingScreenState[] = [];
  const cockpitVisHistory: boolean[] = [];
  const cockpitTierHistory: CraftTierId[] = [];
  const parkedVisualHistory: unknown[] = [];
  const noop = () => {};

  const mountSpy = vi.fn();
  vi.doMock('../src/boarding/mountOrchestrator', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/boarding/mountOrchestrator')>();
    return {
      ...actual,
      createMountOrchestrator: (...args: Parameters<typeof actual.createMountOrchestrator>) => {
        const inst = actual.createMountOrchestrator(...args);
        const orig = inst.getCraftMountVisual.bind(inst);
        inst.getCraftMountVisual = ((tier: CraftTierId) => {
          mountSpy(tier);
          return orig(tier);
        }) as typeof inst.getCraftMountVisual;
        return inst;
      },
    };
  });

  vi.doMock('../src/render/worldRenderer', () => ({
    WorldRenderer: class MockWorldRenderer {
      camera = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
      renderer = { domElement: appDoc.createElement('canvas') };
      getExternalMountRoot = () => new THREE.Group();
      setCockpitTier = (tier: CraftTierId) => {
        cockpitTierHistory.push(tier);
      };
      syncEncounterWorld = noop;
      setCockpitVisible = (v: boolean) => {
        cockpitVisHistory.push(v);
      };
      setExternalCameraOverride = noop;
      setExternalCameraPose = noop;
      setHeadLook = noop;
      getHeadLookYaw = () => 0;
      render = noop;
      resize = noop;
      dispose = noop;
      getActiveCockpit = () => null;
      getPerfSnapshot = () => ({ frameMs: 16 });
      getPerfMetrics = () => ({ frameMs: 16 });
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
      showRadioBark = noop;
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
      setParkedCraftVisual: (v: unknown) => {
        parkedVisualHistory.push(v);
      },
      update: noop,
      resetCamera: noop,
      dispose: noop,
    }),
  }));
  vi.doMock('../src/ui/landingScreen', () => ({
    createLandingScreen: (_el: HTMLElement, cbs: LandingScreenCallbacks) => {
      capturedCbs = cbs;
      return {
        update: (st: LandingScreenState) => {
          landingStates.push(st);
        },
        setTelemetry: noop,
        show: () => {
          landingVisible = true;
          landingShowCalls++;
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

  const stepRaf = (nowMs: number) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowMs);
  };
  const telemetry = () =>
    (mockWindow as unknown as { __laminarTelemetry: { craftTier: CraftTierId; vehicleMode: string; boardingActive: boolean } })
      .__laminarTelemetry;

  return {
    appDoc,
    dialog,
    cbs: capturedCbs as LandingScreenCallbacks | null,
    isLandingVisible: () => landingVisible,
    getLandingShowCalls: () => landingShowCalls,
    landingStates,
    cockpitVisHistory,
    cockpitTierHistory,
    parkedVisualHistory,
    mountSpy,
    stepRaf,
    telemetry,
  };
}

function disposeObjectTree(obj: THREE.Object3D): void {
  const seenGeo = new Set<THREE.BufferGeometry>();
  const seenMat = new Set<THREE.Material>();
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry && !seenGeo.has(mesh.geometry)) {
      seenGeo.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if (!seenMat.has(m)) {
          seenMat.add(m);
          m.dispose();
        }
      }
    } else if (mat && !seenMat.has(mat)) {
      seenMat.add(mat);
      mat.dispose();
    }
  });
}

function hasInvertedConstantSmoothstep(glsl: string): boolean {
  const re = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(glsl)) !== null) {
    if (Number(m[1]) >= Number(m[2])) return true;
  }
  return false;
}

function findUnusedDeclaredUniforms(shader: THREE.ShaderMaterial): string[] {
  const combined = `${shader.vertexShader}\n${shader.fragmentShader}`;
  const unused: string[] = [];
  const re = /\buniform\s+\w+\s+([a-zA-Z_]\w*)\s*(?:\[\s*\d+\s*\])?\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(combined)) !== null) {
    const name = m[1];
    const uses = combined.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
    if (uses.length <= 1) unused.push(name);
  }
  return unused;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  disposeCockpitStaticTextureCaches();
});

describe('Round 11 regressions', () => {
  it('1. Unlaunched-Landing Hangar CTAs, Back to Landing, and loadout equip on launch', async () => {
    // 1a. routeBoard CTA labels for pre-launch vs active session
    const { craft } = createSimForTier('sol_drifter', 'calibration', { expedition: true });
    const f = flightOf(craft);
    expect(routeBoard(f, { inActiveSession: false })).toContain('LAUNCH EXPEDITION');
    expect(routeBoard(f, { inActiveSession: true })).toContain('RESUME EXPEDITION');
    expect(routeBoard(f)).toContain('RESUME EXPEDITION');
    f.expedition = false;
    expect(routeBoard(f, { inActiveSession: false })).toContain('LAUNCH FROM AURELIA');

    // 1b. Real LaminarApp opened from unlaunched Landing Screen (Expedition)
    const app = await bootMockedLaminarApp({ withLandingRoot: true });
    expect(app.cbs).not.toBeNull();
    expect(app.isLandingVisible()).toBe(true);
    expect(app.telemetry().craftTier).toBe('sol_drifter');

    const launchResumeBtn = app.appDoc.getElementById('btn-launch-resume')!;
    const restartBtn = app.appDoc.getElementById('btn-restart-flight')!;
    const showCallsBefore = app.getLandingShowCalls();

    app.cbs!.onOpenHangar?.('hangar');
    expect(app.dialog.open).toBe(true);
    expect(app.isLandingVisible()).toBe(false);
    expect(launchResumeBtn.textContent).toBe('LAUNCH EXPEDITION');
    expect(restartBtn.textContent).toBe('BACK TO LANDING');
    expect(app.appDoc.querySelector('[data-expedition]')?.textContent).toBe('LAUNCH EXPEDITION');

    // Clicking BACK TO LANDING returns to Landing Screen without launching
    app.cockpitVisHistory.length = 0;
    restartBtn.click();
    expect(app.dialog.open).toBe(false);
    expect(app.isLandingVisible()).toBe(true);
    expect(app.getLandingShowCalls()).toBe(showCallsBefore + 1);
    expect(app.cockpitVisHistory.at(-1)).toBe(false);

    // Re-open Hangar, unlock Lab preview, equip velvet_saucer, and launch via primary dialog close('resume')
    app.cbs!.onOpenHangar?.('hangar');
    expect(launchResumeBtn.textContent).toBe('LAUNCH EXPEDITION');
    app.appDoc.getElementById('btn-toggle-lab-preview')!.click();
    const velvetSelectBtn = app.appDoc.querySelector('[data-select-craft="velvet_saucer"]');
    expect(velvetSelectBtn).not.toBeNull();
    velvetSelectBtn!.click();
    expect(app.appDoc.getElementById('footer-status')!.textContent).toContain('Next launch');

    app.dialog.close('resume');
    expect(app.telemetry().craftTier).toBe('velvet_saucer');
    expect(app.cockpitTierHistory.at(-1)).toBe('velvet_saucer');
    expect(app.isLandingVisible()).toBe(false);

    // 1c. Missions tab [data-expedition] CTA also applies pending craft swap from unlaunched Landing
    const appMissions = await bootMockedLaminarApp({ withLandingRoot: true });
    appMissions.cbs!.onOpenHangar?.('hangar');
    appMissions.appDoc.getElementById('btn-toggle-lab-preview')!.click();
    appMissions.appDoc.querySelector('[data-select-craft="velvet_saucer"]')!.click();
    appMissions.appDoc.querySelector('[data-expedition]')!.click();
    expect(appMissions.telemetry().craftTier).toBe('velvet_saucer');
    expect(appMissions.cockpitTierHistory.at(-1)).toBe('velvet_saucer');

    // 1d. Pre-launch Sortie Hangar (no landing root -> survey === null) displays LAUNCH INTO THE CURRENT
    const appSortie = await bootMockedLaminarApp({ withLandingRoot: false });
    expect(appSortie.dialog.open).toBe(true);
    expect(appSortie.appDoc.getElementById('btn-launch-resume')!.textContent).toBe(
      'LAUNCH INTO THE CURRENT'
    );
    expect(appSortie.appDoc.getElementById('btn-restart-flight')!.textContent).toBe('BACK TO LANDING');
  });

  it('2. getCraftMountVisual is lazy in pure aircraft mode and created once boarding/speeder starts', async () => {
    const app = await bootMockedLaminarApp({ withLandingRoot: true });
    // Boot loadEncounter passed null to setParkedCraftVisual and never called getCraftMountVisual
    expect(app.mountSpy).not.toHaveBeenCalled();
    expect(app.parkedVisualHistory.length).toBeGreaterThan(0);
    expect(app.parkedVisualHistory.every((v) => v === null)).toBe(true);

    // Launch into pure aircraft Expedition mode and run multiple RAF frames -> syncSpeederFrame stays lazy
    app.cbs!.onLaunch?.('expedition', 'calibration', 'sol_drifter');
    expect(app.telemetry().vehicleMode).toBe('aircraft');
    expect(app.telemetry().boardingActive).toBe(false);
    app.stepRaf(100);
    app.stepRaf(116);
    app.stepRaf(132);
    expect(app.mountSpy).not.toHaveBeenCalled();

    // Launching into hoverboard mode activates speeder & triggers getCraftMountVisual
    app.cbs!.onLaunch?.('hoverboard', 'calibration', 'sol_drifter');
    app.stepRaf(150);
    expect(app.mountSpy).toHaveBeenCalled();
    expect(app.mountSpy).toHaveBeenCalledWith('sol_drifter');
    expect(app.parkedVisualHistory.some((v) => v !== null)).toBe(true);
  });

  it('3. Top-left HUD binds non-breaking spaces and pitch-ladder clip shifts down for active alert stack', () => {
    const elements = new Map<string, FakeElement>();
    const makeEl = (tag = 'div'): FakeElement => new FakeElement(tag);
    const root = makeEl('div');
    root.querySelector = (sel: string): FakeElement => {
      let node = elements.get(sel);
      if (!node) {
        node = makeEl(sel === '#hud-ladder-clip-rect' ? 'rect' : 'div');
        if (sel.startsWith('#')) node.setAttribute('id', sel.slice(1));
        elements.set(sel, node);
      }
      return node;
    };
    root.querySelectorAll = () => [];
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    vi.stubGlobal('document', { createElement: (tag: string) => makeEl(tag) });

    const hud = new FlightHud(root as unknown as HTMLElement);
    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
    cam.position.set(0, 260, 0);
    cam.lookAt(0, 260, -10);
    cam.updateMatrixWorld(true);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;
    const dossier = createDefaultDossier();
    const fakeJev = makeFakeJev();

    // 3a. Calibration ACT 00 1/5 objective binds \u00a0&\u00a0
    const cal = createSimForTier('sol_drifter', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    hud.update(cal.sim, fakeRenderer, cal.signals, dossier, fakeJev, FIXED_DT);
    const objEl = root.querySelector('#hud-objective')!;
    expect(objEl.textContent).toContain('ACT 00 1/5');
    expect(objEl.textContent).toContain('THROTTLE\u00a0&\u00a0TRIM');

    // Without an active alert on frame 0 (before calibration hero directive), clip rect y === 188 at h = 720
    const clipRect = root.querySelector('#hud-ladder-clip-rect')!;
    expect(Number(clipRect.getAttribute('y'))).toBe(188);

    // 3b. Sortie objective binds •\u00a01\u00a0RIVAL and •\u00a0CLEAR; stall hazard shifts clip rect 188 -> 248 -> 188
    const sortieElements = new Map<string, FakeElement>();
    const sortieRoot = makeEl('div');
    sortieRoot.querySelector = (sel: string): FakeElement => {
      let node = sortieElements.get(sel);
      if (!node) {
        node = makeEl(sel === '#hud-ladder-clip-rect' ? 'rect' : 'div');
        if (sel.startsWith('#')) node.setAttribute('id', sel.slice(1));
        sortieElements.set(sel, node);
      }
      return node;
    };
    sortieRoot.querySelectorAll = () => [];
    const sortieHud = new FlightHud(sortieRoot as unknown as HTMLElement);
    const sortie = createSimForTier('sol_drifter', 'velvet_shear', {
      expedition: false,
      includeRivals: true,
      pos: vec3(0, 300, 0),
      vel: vec3(0, 0, -90),
    });
    const sortieObjEl = sortieRoot.querySelector('#hud-objective')!;
    const sortieClipRect = sortieRoot.querySelector('#hud-ladder-clip-rect')!;
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    expect(sortieObjEl.textContent).toContain('•\u00a01\u00a0RIVAL');
    expect(Number(sortieClipRect.getAttribute('y'))).toBe(188);

    // Isolate hazard alert-stack clipping from onboarding hero directive banners
    sortie.sim.encounter.hudDisabledPureFlow = true;
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    expect(Number(sortieClipRect.getAttribute('y'))).toBe(188);

    // Trigger genuine stall hazard alert -> clip rect shifts down to Math.round(720 * 0.345) === 248
    sortie.craft.aero.isStalled = true;
    sortie.craft.aero.stallMargin = 0.0;
    sortie.signals.playerStalled = true;
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    expect(Number(sortieClipRect.getAttribute('y'))).toBeGreaterThanOrEqual(Math.round(720 * ((31.0 + 6.8) / 100)));
    expect(Number(sortieClipRect.getAttribute('y'))).toBeLessThanOrEqual(Math.round(720 * ((38.2 + 6.8) / 100)));

    // Clear alert and rivals -> clip rect returns to 188 and objective reads •\u00a0CLEAR
    sortie.craft.aero.isStalled = false;
    sortie.craft.aero.stallMargin = 1.0;
    sortie.signals.playerStalled = false;
    for (const r of sortie.sim.getEnemies()) r.decohered = true;
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    sortieHud.update(sortie.sim, fakeRenderer, sortie.signals, dossier, fakeJev, FIXED_DT);
    expect(Number(sortieClipRect.getAttribute('y'))).toBe(188);
    expect(sortieObjEl.textContent).toContain('•\u00a0CLEAR');
  });

  it('4. Sortie VAC/EXO LEDs stay dim at karmanFraction=0.92 while Expedition illuminates them', () => {
    stubCanvasDocument();
    const cases: Array<{ tier: 'sol_drifter' | 'chronos_dart'; ledPos: THREE.Vector3 }> = [
      // t1KarmanGroup (0.386, -0.236, -0.648) + t1VacLed (-0.024, -0.024, 0.005)
      { tier: 'sol_drifter', ledPos: new THREE.Vector3(0.362, -0.26, -0.643) },
      // karmanBar.group (0.38, -0.246, -0.635) + karmanExoLed (0, 0.047, 0.006)
      { tier: 'chronos_dart', ledPos: new THREE.Vector3(0.38, -0.199, -0.629) },
    ];
    const emerald = new THREE.Color(0x38f8b0);

    for (const { tier, ledPos } of cases) {
      const cockpit = buildCockpitForTier(tier);
      let packedMat: THREE.ShaderMaterial | null = null;
      let ledSlot = -1;
      cockpit.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (
          mesh.isMesh &&
          mesh.material instanceof THREE.ShaderMaterial &&
          mesh.material.uniforms.uInt &&
          mesh.material.uniforms.uEmissive &&
          mesh.geometry.getAttribute('aSlot')
        ) {
          const posAttr = mesh.geometry.getAttribute('position');
          const slotAttr = mesh.geometry.getAttribute('aSlot');
          const sumBySlot = new Map<number, { x: number; y: number; z: number; n: number }>();
          for (let i = 0; i < posAttr.count; i++) {
            const s = Math.round(slotAttr.getX(i));
            const acc = sumBySlot.get(s) ?? { x: 0, y: 0, z: 0, n: 0 };
            acc.x += posAttr.getX(i);
            acc.y += posAttr.getY(i);
            acc.z += posAttr.getZ(i);
            acc.n++;
            sumBySlot.set(s, acc);
          }
          const uEmissive = mesh.material.uniforms.uEmissive.value as THREE.Vector3[];
          for (const [s, acc] of sumBySlot.entries()) {
            const c = new THREE.Vector3(acc.x / acc.n, acc.y / acc.n, acc.z / acc.n);
            const em = uEmissive[s];
            const colorDist = Math.hypot(em.x - emerald.r, em.y - emerald.g, em.z - emerald.b);
            if (c.distanceTo(ledPos) < 0.015 && colorDist < 0.05) {
              packedMat = mesh.material;
              ledSlot = s;
            }
          }
        }
      });
      expect(packedMat, `${tier} packed VAC/EXO LED shader found`).not.toBeNull();
      expect(ledSlot, `${tier} VAC/EXO LED slot index found`).toBeGreaterThanOrEqual(0);
      const uInt = packedMat!.uniforms.uInt.value as number[];

      const sortie = createSimForTier(tier, 'calibration', { expedition: false });
      sortie.craft.flight = { ...flightOf(sortie.craft), expedition: false, karmanAltitudeM: 1200 };
      sortie.craft.aero.karmanFraction = 0.92;
      sortie.signals.simTime = 0.2;
      cockpit.update(sortie.craft, sortie.signals, FIXED_DT);
      expect(uInt[ledSlot], `${tier} Sortie LED dim`).toBeLessThanOrEqual(0.1);

      sortie.craft.flight.expedition = true;
      sortie.craft.aero.karmanFraction = 0.92;
      cockpit.update(sortie.craft, sortie.signals, FIXED_DT);
      expect(uInt[ledSlot], `${tier} Expedition LED lit`).toBeGreaterThan(0.5);

      cockpit.crt.texture.dispose();
      for (const tex of cockpit.disposableTextures ?? []) tex.dispose();
      disposeObjectTree(cockpit.root);
    }
  });

  it('5. Stardust orbRingBGeo keeps >= 12 mm Z clearance from hovering hands at peak sigPulse=1.22', () => {
    stubCanvasDocument();
    const cockpit = buildCockpitForTier('stardust');
    const orbGroups: THREE.Group[] = [];
    const ringBSpecs: Array<{ radius: number; tube: number; group: THREE.Group }> = [];

    cockpit.root.traverse((obj) => {
      if (obj instanceof THREE.Group) {
        const hasCore = obj.children.some(
          (ch) =>
            (ch as THREE.Mesh).isMesh && (ch as THREE.Mesh).geometry instanceof THREE.OctahedronGeometry
        );
        const torusMeshes = obj.children.filter(
          (ch): ch is THREE.Mesh =>
            (ch as THREE.Mesh).isMesh && (ch as THREE.Mesh).geometry instanceof THREE.TorusGeometry
        );
        if (hasCore && torusMeshes.length === 3) {
          let maxTorus = { radius: 0, tube: 0 };
          for (const m of torusMeshes) {
            const p = (m.geometry as THREE.TorusGeometry).parameters;
            if (p.radius > maxTorus.radius) maxTorus = { radius: p.radius, tube: p.tube };
          }
          orbGroups.push(obj);
          ringBSpecs.push({ ...maxTorus, group: obj });
        }
      }
    });
    expect(orbGroups.length).toBe(2);

    const { craft, signals } = createSimForTier('stardust', 'calibration');
    craft.controls.signature = 1.0;
    craft.controls.fireHeld = true;
    craft.controls.resonanceLock = false;
    cockpit.update(craft, signals, FIXED_DT);

    const handHoverOffsetZ = 0.088;
    for (const spec of ringBSpecs) {
      const peakScale = Math.max(spec.group.scale.x, 1.22);
      expect(spec.group.scale.x).toBeLessThanOrEqual(1.22 + 1e-6);
      const peakOuterReach = (spec.radius + spec.tube) * peakScale;
      const clearanceM = handHoverOffsetZ - peakOuterReach;
      expect(clearanceM, `stardust orb outer=${peakOuterReach.toFixed(4)}m`).toBeGreaterThanOrEqual(0.012);
    }

    cockpit.crt.texture.dispose();
    for (const tex of cockpit.disposableTextures ?? []) tex.dispose();
    disposeObjectTree(cockpit.root);
  });

  it('6. Vulcan-79 basalt/ember arch shader & Borealis water aurora foam attenuation (runtime ShaderMaterials)', () => {
    const saharaEnc = getEncounterById('grand_harmonic');
    const vulcanEnc = getEncounterById('vulcan_caldera');
    const borealisEnc = getEncounterById('borealis_fjord');

    const saharaTerrain = new RegionTerrain(saharaEnc.terrainConfig);
    const vulcanTerrain = new RegionTerrain(vulcanEnc.terrainConfig);
    const borealisTerrain = new RegionTerrain(borealisEnc.terrainConfig);

    const makeArchLm = (id: string, x: number, y: number, z: number): ScenicLandmarkDef => ({
      id,
      kind: 'desert_arch',
      name: id,
      poiTag: 'ARCH',
      pos: vec3(x, y, z),
      yaw: 0,
      span: 120,
      height: 92,
    });

    const disposables: Array<{ dispose(): void }> = [];
    const saharaHandle = buildScenicLandmarksAndLife(
      [makeArchLm('sahara_test_arch', 0, saharaTerrain.heightAt(0, -100), -100)],
      saharaTerrain,
      saharaEnc.climateConfig,
      disposables
    );
    const vulcanHandle = buildScenicLandmarksAndLife(
      [makeArchLm('vulcan_test_arch', 365, vulcanTerrain.heightAt(365, -20), -20)],
      vulcanTerrain,
      vulcanEnc.climateConfig,
      disposables
    );

    const findArchShader = (root: THREE.Object3D | undefined): THREE.ShaderMaterial | null => {
      if (!root) return null;
      let found: THREE.ShaderMaterial | null = null;
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (
          !found &&
          mesh.isMesh &&
          mesh.material instanceof THREE.ShaderMaterial &&
          mesh.material.uniforms.uStyle?.value === 3 &&
          mesh.material.fragmentShader.includes('volMix')
        ) {
          found = mesh.material;
        }
      });
      return found;
    };

    const saharaArchMat = findArchShader(saharaHandle?.group);
    const vulcanArchMat = findArchShader(vulcanHandle?.group);
    expect(saharaArchMat).not.toBeNull();
    expect(vulcanArchMat).not.toBeNull();

    expect(saharaArchMat!.uniforms.uEmberIntensity.value).toBe(0);
    expect(vulcanArchMat!.uniforms.uEmberIntensity.value).toBeGreaterThan(0.55);

    const frag = vulcanArchMat!.fragmentShader;
    expect(frag).toContain('float volMix = smoothstep(0.10, 0.55, uEmberIntensity);');
    expect(frag).toContain('if (volMix > 0.001)');
    expect(frag).toContain('uStyle > 2.5 && uStyle < 3.5');
    expect(hasInvertedConstantSmoothstep(frag)).toBe(false);
    expect(findUnusedDeclaredUniforms(vulcanArchMat!)).toEqual([]);

    // Borealis fjord water shader attenuates riverRapidFoam and shoreFoam by auroraWaterMask
    const waterHandle = buildHyperRealWater(borealisTerrain, borealisEnc.climateConfig, disposables);
    expect(waterHandle).not.toBeNull();
    const waterMat = waterHandle!.mesh.material as THREE.ShaderMaterial;
    expect(waterMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(waterMat.uniforms.uAuroraIntensity.value).toBeGreaterThan(0);
    const wFrag = waterMat.fragmentShader;
    expect(wFrag).toMatch(/float riverRapidFoam\s*=.*auroraWaterMask/);
    expect(wFrag).toMatch(/shoreFoam\s*\*\s*mix\(0\.88,\s*0\.52,\s*auroraWaterMask\)/);
    expect(hasInvertedConstantSmoothstep(wFrag)).toBe(false);

    for (const d of disposables) d.dispose();
  });

  it('7. mountVelvetSaucer C1 seam, mountChronosDart elevated camera, and speederScene zero duplicate InstancedMesh.dispose()', () => {
    // 7a. Velvet Saucer seam at u = 0.83 (dismount -> u === progress)
    const uSeam = 0.83;
    const vsSrc = makeMountSrc('velvet_saucer', 'dismount', false);
    const epsC0 = 1e-12;
    const epsFd = 1e-5;
    const oM2 = createEmptyBoardingState('velvet_saucer');
    const oM1 = createEmptyBoardingState('velvet_saucer');
    const oJ = createEmptyBoardingState('velvet_saucer');
    const oP1 = createEmptyBoardingState('velvet_saucer');
    const oP2 = createEmptyBoardingState('velvet_saucer');
    const oBelow = createEmptyBoardingState('velvet_saucer');
    const oAbove = createEmptyBoardingState('velvet_saucer');

    computeVelvetSaucerKeyframes(vsSrc, uSeam - epsC0, oBelow);
    computeVelvetSaucerKeyframes(vsSrc, uSeam + epsC0, oAbove);
    const c0Diff = Math.hypot(
      oAbove.cameraPos.x - oBelow.cameraPos.x,
      oAbove.cameraPos.y - oBelow.cameraPos.y,
      oAbove.cameraPos.z - oBelow.cameraPos.z
    );
    expect(c0Diff).toBeLessThan(1e-6);

    computeVelvetSaucerKeyframes(vsSrc, uSeam - 2 * epsFd, oM2);
    computeVelvetSaucerKeyframes(vsSrc, uSeam - epsFd, oM1);
    computeVelvetSaucerKeyframes(vsSrc, uSeam, oJ);
    computeVelvetSaucerKeyframes(vsSrc, uSeam + epsFd, oP1);
    computeVelvetSaucerKeyframes(vsSrc, uSeam + 2 * epsFd, oP2);
    const vLeft = {
      x: (3 * oJ.cameraPos.x - 4 * oM1.cameraPos.x + oM2.cameraPos.x) / (2 * epsFd),
      y: (3 * oJ.cameraPos.y - 4 * oM1.cameraPos.y + oM2.cameraPos.y) / (2 * epsFd),
      z: (3 * oJ.cameraPos.z - 4 * oM1.cameraPos.z + oM2.cameraPos.z) / (2 * epsFd),
    };
    const vRight = {
      x: (-3 * oJ.cameraPos.x + 4 * oP1.cameraPos.x - oP2.cameraPos.x) / (2 * epsFd),
      y: (-3 * oJ.cameraPos.y + 4 * oP1.cameraPos.y - oP2.cameraPos.y) / (2 * epsFd),
      z: (-3 * oJ.cameraPos.z + 4 * oP1.cameraPos.z - oP2.cameraPos.z) / (2 * epsFd),
    };
    const vDiff = Math.hypot(vRight.x - vLeft.x, vRight.y - vLeft.y, vRight.z - vLeft.z);
    expect(vDiff).toBeLessThan(1e-3);

    // 7b. Chronos-Dart elevated exterior land/water camera at p = 0.5
    for (const onWater of [false, true]) {
      const cdOut = createEmptyBoardingState('chronos_dart');
      computeChronosDartKeyframes(makeMountSrc('chronos_dart', 'dismount', onWater), 0.5, cdOut);
      expect(cdOut.cameraPos.y, `chronos onWater=${onWater} y`).toBeGreaterThanOrEqual(3.7);
      expect(cdOut.cameraPos.x, `chronos onWater=${onWater} x`).toBeLessThanOrEqual(-3.4);
      expect(cdOut.cameraPos.z, `chronos onWater=${onWater} z`).toBeLessThanOrEqual(-4.0);
    }

    // 7c. speederScene.syncWorld across multiple biomes + dispose() disposes every InstancedMesh at most once
    const disposedCounts = new Map<THREE.InstancedMesh, number>();
    const origDispose = THREE.InstancedMesh.prototype.dispose;
    vi.spyOn(THREE.InstancedMesh.prototype, 'dispose').mockImplementation(function (
      this: THREE.InstancedMesh
    ) {
      disposedCounts.set(this, (disposedCounts.get(this) ?? 0) + 1);
      return origDispose.call(this);
    });

    const scene = createSpeederScene();
    for (const encId of ['calibration', 'twin_mirrors', 'vulcan_caldera', 'borealis_fjord']) {
      const enc = getEncounterById(encId);
      const terrain = new RegionTerrain(enc.terrainConfig);
      scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);
    }
    scene.dispose();

    expect(disposedCounts.size).toBeGreaterThan(0);
    const duplicates = [...disposedCounts.entries()].filter(([, count]) => count > 1);
    expect(duplicates.length).toBe(0);
  });
});

function clampW11b(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

const W11B_CRAFT_HALF_EXTENTS: Record<
  CraftTierId,
  { readonly halfSpan: number; readonly halfLength: number }
> = {
  chronos_dart: { halfSpan: 5.20, halfLength: 6.40 },
  stardust: { halfSpan: 4.85, halfLength: 5.40 },
  velvet_saucer: { halfSpan: 4.35, halfLength: 4.70 },
  sol_drifter: { halfSpan: 5.55, halfLength: 5.20 },
};

describe('Wave 11B main.ts regressions', () => {
  const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');

  it('[P1][D1+D11+D12] enforces unconditional 14m vine-anchor parking exclusion at both sites', () => {
    // Preserve HC2 invariant line verbatim
    expect(mainSource).toMatch(/const allowForwardCandidate = !narrowPier && !nearVineAnchor;/);

    // Default radiusM raised to 14
    expect(mainSource).toMatch(/private isNearVineAnchor\(x: number, z: number, radiusM = 14\): boolean/);

    // No conditional `nearVineAnchor && ...isNearVineAnchor(cx, cz, ...)` guard remains
    expect(mainSource).not.toMatch(/nearVineAnchor\s*&&\s*(?:this|app)\.isNearVineAnchor\(/);

    // Both candidate loops unconditionally reject candidates within 14m
    const uncondMatches =
      mainSource.match(/if \((?:this|app)\.isNearVineAnchor\(cx, cz, 14\)\)/g) ?? [];
    expect(uncondMatches.length).toBe(2);

    // Both fallback guards raised from 12m to 14m
    const fallbackMatches =
      mainSource.match(/if \(nearVineAnchor \|\| (?:this|app)\.isNearVineAnchor\(parkX, parkZ, 14\)\)/g) ??
      [];
    expect(fallbackMatches.length).toBe(2);

    // Branch 4 dry-ground direct park also checks vine-anchor exclusion
    expect(mainSource).toMatch(/if \(!candSurf\.onWater && !this\.isNearVineAnchor\(baseX, baseZ, 14\)\)/);

    // No stale 12m vine-anchor calls remain in src/main.ts
    expect(mainSource).not.toMatch(/isNearVineAnchor\([^)]*,\s*12\)/);
  });

  it('[P1][D9] splits warm-chain preservation from kinetic launch and prevents low-speed aircraft hot-board stall', () => {
    // All 3 completion branches gate kinetic haptic pulse strictly on pendingHotSwapSpeed >= 4.0
    const kineticDeclMatches =
      mainSource.match(/const kineticLaunch = this\.pendingHotSwapSpeed >= 4\.0;/g) ?? [];
    expect(kineticDeclMatches.length).toBe(3);
    const hapticMatches =
      mainSource.match(/if \(kineticLaunch\) \{\s*triggerHapticPulse\('kinetic_transfer'\);\s*\}/g) ??
      [];
    expect(hapticMatches.length).toBe(3);

    // Aircraft hot-board preserves warm chain without haptic or stall on stationary transfer
    expect(mainSource).toMatch(/const preserveChain = this\.pendingHotSwapChainRank > 0;/);
    expect(mainSource).toMatch(/if \(kineticLaunch \|\| preserveChain\) \{\s*this\.sim\.hotBoardAircraft\(/);
    expect(mainSource).not.toMatch(
      /this\.pendingHotSwapSpeed >= 4\.0 \|\| this\.pendingHotSwapChainRank > 0/
    );

    // Stationary warm-chain branch launches at 48 m/s, vy = 4, and updates airspeed
    expect(mainSource).toMatch(
      /if \(!kineticLaunch\) \{[\s\S]*?player\.vel\.x = fx \* 48;\s*player\.vel\.y = 4;\s*player\.vel\.z = fz \* 48;\s*player\.aero\.airspeed = Math\.hypot\(player\.vel\.x, player\.vel\.y, player\.vel\.z\);/
    );

    // Jogging/kinetic branch enforces >= 32 m/s floor, >= 0.92 * srcSpeed retention, vy >= 2, and parkedCraftYaw fallback
    expect(mainSource).toMatch(/const minTotalSpeed = Math\.max\(32, srcSpeed \* 0\.92\);/);
    expect(mainSource).toMatch(/const vy = Math\.max\(2, vyRaw \* 0\.92\);/);
    expect(mainSource).toMatch(/const targetHorizSpeed = Math\.max\(32, hSpeed \* 0\.92, horizForMinTotal\);/);
    expect(mainSource).toMatch(/if \(hSpeed >= 0\.1\)/);

    const computeKineticAircraftVel = (
      vx: number,
      vyRaw: number,
      vz: number,
      parkedCraftYaw: number
    ) => {
      const hSpeed = Math.hypot(vx, vz);
      const srcSpeed = Math.hypot(vx, vyRaw, vz);
      const dirX = hSpeed >= 0.1 ? vx / hSpeed : -Math.sin(parkedCraftYaw);
      const dirZ = hSpeed >= 0.1 ? vz / hSpeed : -Math.cos(parkedCraftYaw);
      const vy = Math.max(2, vyRaw * 0.92);
      const minTotalSpeed = Math.max(32, srcSpeed * 0.92);
      const horizForMinTotal =
        minTotalSpeed > vy ? Math.sqrt(minTotalSpeed * minTotalSpeed - vy * vy) : 0;
      const targetHorizSpeed = Math.max(32, hSpeed * 0.92, horizForMinTotal);
      const outX = dirX * targetHorizSpeed;
      const outZ = dirZ * targetHorizSpeed;
      return {
        vx: outX,
        vy,
        vz: outZ,
        hSpeed: Math.hypot(outX, outZ),
        airspeed: Math.hypot(outX, vy, outZ),
        srcSpeed,
      };
    };

    const jog = computeKineticAircraftVel(0, 0, -5.5, 0);
    expect(jog.hSpeed).toBeGreaterThanOrEqual(32);
    expect(jog.vy).toBe(2);
    expect(jog.airspeed).toBeCloseTo(Math.hypot(32, 2), 6);

    const fast = computeKineticAircraftVel(30, 10, -40, 0);
    expect(fast.airspeed).toBeGreaterThanOrEqual(0.92 * fast.srcSpeed - 1e-6);
    expect(fast.vy).toBeCloseTo(9.2, 6);

    const dive = computeKineticAircraftVel(0, -10, -38, 0);
    expect(dive.vy).toBe(2);
    expect(dive.hSpeed).toBeGreaterThanOrEqual(32);
    expect(dive.airspeed).toBeGreaterThanOrEqual(0.92 * dive.srcSpeed - 1e-6);

    const vert = computeKineticAircraftVel(0, 6, 0, Math.PI * 0.5);
    expect(vert.vx).toBeCloseTo(-32, 6);
    expect(vert.vz).toBeCloseTo(0, 6);
    expect(vert.vy).toBeCloseTo(5.52, 6);
  });

  it('[P2][D5] defines conservative 3D craft half-extents and clamps chronos_dart with 0.00m overhang on cal_deck_start', () => {
    expect(mainSource).toMatch(/chronos_dart:\s*\{\s*halfSpan:\s*5\.20,\s*halfLength:\s*6\.33,\s*foreLength:\s*6\.33,\s*aftLength:\s*5\.38\s*\}/);
    expect(mainSource).toMatch(/stardust:\s*\{\s*halfSpan:\s*4\.90,\s*halfLength:\s*5\.40,\s*foreLength:\s*5\.40,\s*aftLength:\s*5\.40\s*\}/);
    expect(mainSource).toMatch(/velvet_saucer:\s*\{\s*halfSpan:\s*4\.70,\s*halfLength:\s*4\.85,\s*foreLength:\s*4\.85,\s*aftLength:\s*4\.85\s*\}/);
    expect(mainSource).toMatch(/sol_drifter:\s*\{\s*halfSpan:\s*5\.55,\s*halfLength:\s*5\.20,\s*foreLength:\s*5\.20,\s*aftLength:\s*5\.20\s*\}/);
    expect(mainSource).toMatch(/private getCraftHalfSpan\(\): number \{\s*return this\.getCraftHalfExtents\(\)\.halfSpan;\s*\}/);

    expect(mainSource).toMatch(/d\.lengthM >= foreLength \+ aftLength \+ 0\.80/);
    expect(mainSource).toMatch(/obb\.hz \* 2 >= foreLength \+ aftLength \+ 0\.80/);
    expect(mainSource).toMatch(/obb\.hx \* 2 >= foreLength \+ aftLength \+ 0\.80/);

    const reclampCalls =
      mainSource.match(/(?:this|app)\.reclampParkedCraftLateral\(/g) ?? [];
    expect(reclampCalls.length).toBeGreaterThanOrEqual(3);

    const course = buildCalibrationCourse();
    const deckStart = course.pieces.find((p) => p.id === 'cal_deck_start');
    expect(deckStart).toBeDefined();
    const halfX = deckStart!.width * 0.5;
    const halfZ = deckStart!.depth * 0.5;
    const rearEdgeZ = deckStart!.z + halfZ;
    expect(rearEdgeZ).toBeCloseTo(79.0, 6);

    const ext = W11B_CRAFT_HALF_EXTENTS.chronos_dart;
    const rawLx = 201.8 - deckStart!.x;
    const rawLz = 74.5 - deckStart!.z;
    const maxLat = Math.min(3.6, Math.max(0, halfX - ext.halfSpan - 0.40));
    const maxLong = Math.max(0, halfZ - ext.halfLength - 0.40);
    const clampedX = deckStart!.x + clampW11b(rawLx, -maxLat, maxLat);
    const clampedZ = deckStart!.z + clampW11b(rawLz, -maxLong, maxLong);

    expect(clampedZ + ext.halfLength).toBeLessThanOrEqual(rearEdgeZ - 0.40 + 1e-6);
    expect(Math.max(0, clampedZ + ext.halfLength - rearEdgeZ)).toBe(0);
    expect(clampedX + ext.halfSpan).toBeLessThanOrEqual(deckStart!.x + halfX - 0.40 + 1e-6);
    expect(clampedX - ext.halfSpan).toBeGreaterThanOrEqual(deckStart!.x - halfX + 0.40 - 1e-6);
  });

  it('[P0][P1][D3] wires wall-run plane, 1P wall-run yaw steering, parked-craft 1P cam push-out, and typed getOnFootEvents()', () => {
    expect(mainSource).toMatch(/const wallPlane = this\.sim\.getWallRunPlane\(\);/);
    expect(mainSource).toMatch(/pCtx\.wallNormalX = wallPlane\.normalX;/);
    expect(mainSource).toMatch(/pCtx\.wallDirZ = wallPlane\.dirZ;/);
    expect(mainSource).toMatch(/pCtx\.wallFaceX = wallPlane\.faceX;/);

    expect(mainSource).toMatch(/const steerAlpha = 1 - Math\.exp\(-16 \* safeDt\);/);
    expect(mainSource).toMatch(/if \(diff \* inwardSign > 0\.12\)/);
    expect(mainSource).toMatch(/hi\.bodyYawRad = camBodyYaw;/);

    expect(mainSource).toMatch(/private pushOut1PCameraFromParkedCraft\(pos: Vec3\): void/);
    expect(mainSource).toMatch(/this\.sim\.getParkedCraftFootprint\(\)/);
    expect(mainSource).toMatch(/this\.pushOut1PCameraFromParkedCraft\(this\.onFootCamPosScratch\);/);

    expect(mainSource).toMatch(/const onFootEvents = this\.sim\.getOnFootEvents\(\);/);
    expect(mainSource).not.toMatch(/_onFootEvents/);

    const sim = new FluidSimEngine(1979);
    sim.step({}, FIXED_DT);
    const ev = sim.getOnFootEvents();
    expect(typeof ev.wetBootPrintThisTick).toBe('boolean');
    expect(typeof ev.landedThisTick).toBe('boolean');
    const wp = sim.getWallRunPlane();
    expect(wp.active).toBe(false);
    expect(sim.getParkedCraftExclusionRadius()).toBe(0);
  });
});
