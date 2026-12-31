import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { computeSolDrifterKeyframes, createSolDrifterMount } from '../src/boarding/mountSolDrifter';
import { computeStardustKeyframes, createStardustMount } from '../src/boarding/mountStardust';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import { instruments } from '../src/cockpit/flightInstruments';
import { LoadScope } from '../src/cockpit/loadScope';
import { RadioCaption } from '../src/hud/helmetChannel';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  createCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import { FlightHud, isInReentryCorridorRegime } from '../src/render/hud';
import { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel } from '../src/sim/aero';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { smoothstep, vec3, type Vec3 } from '../src/sim/math';
import { resolveThrottleDetentLabel } from '../src/sim/propulsion';
import { RegionTerrain } from '../src/sim/regionTerrain';
import {
  createSkillSequenceState,
  resetSkillSequenceState,
  stepSkillSequences,
  type SkillSequenceInput,
  type SkillSequenceState,
} from '../src/sim/skillSequences';
import type { CraftTierId, FlowSample } from '../src/sim/types';
import {
  createEmptyBoardingState,
  createEmptySpeederControl,
  type BoardingTransitionState,
} from '../src/sim/vehicleMode';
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

function makeFlowSample(density: number, terrainAgl = 250): FlowSample {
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

function createSimForTier(
  tier: CraftTierId,
  encounterId = 'calibration',
  options?: {
    expedition?: boolean;
    pos?: Vec3;
    vel?: Vec3;
    laminarBoundaryPump?: boolean;
  }
) {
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

interface TextDrawRecord {
  text: string;
  x: number;
  y: number;
  font: string;
  fillStyle: string;
}

interface RectDrawRecord {
  x: number;
  y: number;
  w: number;
  h: number;
  fillStyle: string;
}

function createRecordingCanvas2DContext() {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  const textDraws: TextDrawRecord[] = [];
  const rectDraws: RectDrawRecord[] = [];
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
    fillText: vi.fn((text: string, x: number, y: number) => {
      textDraws.push({
        text: String(text),
        x,
        y,
        font: String(ctx.font),
        fillStyle: String(ctx.fillStyle),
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

function makeWorldRendererShadowRig() {
  const noop = () => {};
  const emptyUniforms = { uTime: { value: 0 }, uHeat: { value: 0 } };
  const sunLight = new THREE.DirectionalLight(0xffffff, 2.0);
  sunLight.position.set(100, 200, 300);
  sunLight.updateMatrixWorld();
  sunLight.target.updateMatrixWorld();
  sunLight.shadow.map = null;

  const cockpitSunLight = new THREE.DirectionalLight(0xffffff, 1.5);
  cockpitSunLight.position.set(2, 4, 3);
  cockpitSunLight.castShadow = true;
  cockpitSunLight.shadow.map = null;

  const mirrorRT = { tag: 'mirrorRT' };
  const shadowScratchRT = { tag: 'shadowScratchRT' };
  const targetLog: Array<{ tag: string }> = [];
  let currentTarget: { tag: string } | null = null;
  let populateShadowsOnNextRender = false;
  const sunShadowMapObj = { texture: new THREE.Texture() } as unknown as THREE.WebGLRenderTarget;
  const cockpitShadowMapObj = { texture: new THREE.Texture() } as unknown as THREE.WebGLRenderTarget;

  const rendererRender = vi.fn(() => {
    if (currentTarget) targetLog.push(currentTarget);
    if (populateShadowsOnNextRender) {
      if (sunLight.shadow.map === null) sunLight.shadow.map = sunShadowMapObj;
      if (cockpitSunLight.shadow.map === null) cockpitSunLight.shadow.map = cockpitShadowMapObj;
    }
  });
  const composerRender = vi.fn(() => {
    if (populateShadowsOnNextRender && sunLight.shadow.map === null) {
      sunLight.shadow.map = sunShadowMapObj;
    }
  });

  const frameGovernor = {
    shadowRefreshEveryNFrames: 2,
    recordFrame: () => false,
    getPerfSnapshot: noop,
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
    biomePropsHandle: null,
    bloomPass: { strength: 0.24 },
    camera: new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000),
    cloudDeckHandle: null,
    cockpitShadowForceRefresh: true,
    cockpitShadowLayerCam: new THREE.PerspectiveCamera(),
    cockpitSunLight,
    cockpitVisible: true,
    composer: { render: composerRender },
    depths: null,
    discInnerGeo: null,
    discInnerMats: [],
    discMats: [],
    discTorusGeo: null,
    discTrailMats: [],
    discVisualPool: [],
    discVisuals: new Map(),
    dynamicGroup: new THREE.Group(),
    extCamActive: false,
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
    frameGovernor,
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
    mirrorHasRendered: false,
    mirrorOuterVisScratch: [],
    mirrorPropVisScratch: [],
    mirrorRT,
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
    regions: { prepareTarget: vi.fn() },
    renderer: {
      shadowMap: { needsUpdate: false },
      info: { reset: vi.fn() },
      getPixelRatio: () => 1,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      getRenderTarget: () => currentTarget,
      setRenderTarget: vi.fn((rt: { tag: string } | null) => {
        currentTarget = rt;
      }),
      render: rendererRender,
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
    shadowForceRefresh: true,
    shadowFrameCounter: 0,
    shadowScratchRT,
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

  return {
    mockSelf,
    sunLight,
    cockpitSunLight,
    frameGovernor,
    targetLog,
    setPopulateShadows: (v: boolean) => {
      populateShadowsOnNextRender = v;
    },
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

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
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
  focus(): void {}
  blur(): void {}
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
    const handlers = [...(this.listeners.get('click') ?? [])];
    for (const fn of handlers) {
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
      owned: false,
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

function emptyKeyframes(craftTier: CraftTierId): BoardingTransitionState {
  return createEmptyBoardingState(craftTier);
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('Round 10 regressions', () => {
  it('1. WorldRenderer shadow/mirror stagger prevents stacking mirrorRT with initial/cockpit shadow passes', () => {
    const { mockSelf, sunLight, cockpitSunLight, frameGovernor, targetLog, setPopulateShadows } =
      makeWorldRendererShadowRig();
    const { sim, signals } = createSimForTier('sol_drifter', 'calibration', {
      expedition: false,
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -90),
    });
    sim.encounter.calibrationRings = [];
    (sim as unknown as { survey: object }).survey = {};

    // Frame 0: both shadow maps are null -> needsInitialShadow blocks mirrorRT while cockpit shadow initializes
    setPopulateShadows(true);
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(targetLog.map((t) => t.tag)).toEqual(['shadowScratchRT']);
    expect(sunLight.shadow.map).not.toBeNull();
    expect(cockpitSunLight.shadow.map).not.toBeNull();
    expect(mockSelf.mirrorHasRendered).toBe(false);
    expect(mockSelf.cockpitShadowForceRefresh).toBe(false);

    // Frame 1: shadow maps exist, mirrorHasRendered is false -> mirrorRT runs alone
    targetLog.length = 0;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(targetLog.map((t) => t.tag)).toEqual(['mirrorRT']);
    expect(mockSelf.mirrorHasRendered).toBe(true);

    // Frame 2: forced cockpit shadow refresh on a mirror-due frame staggers off ranMirrorThisFrame
    targetLog.length = 0;
    frameGovernor.shadowRefreshEveryNFrames = 1;
    mockSelf.shadowForceRefresh = true;
    mockSelf.cockpitShadowForceRefresh = true;
    mockSelf.mirrorFrameCounter = 0;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(targetLog.map((t) => t.tag)).toEqual(['mirrorRT']);
    expect(mockSelf.cockpitShadowForceRefresh).toBe(true);

    // Frame 3: mirror is off-cadence -> deferred cockpit shadow refresh executes cleanly and clears flag
    targetLog.length = 0;
    WorldRenderer.prototype.render.call(mockSelf, sim, signals, 1, FIXED_DT);
    expect(targetLog.map((t) => t.tag)).toEqual(['shadowScratchRT']);
    expect(mockSelf.cockpitShadowForceRefresh).toBe(false);

    // configureCockpitShadowLayer re-arms cockpitShadowForceRefresh whenever replacing cockpitSunLight
    const nextCockpit = new THREE.Group();
    const nextLight = new THREE.DirectionalLight(0xffffff, 1.0);
    nextLight.castShadow = true;
    nextCockpit.add(nextLight);
    (
      WorldRenderer.prototype as unknown as {
        configureCockpitShadowLayer: (c: { root: THREE.Group }) => void;
      }
    ).configureCockpitShadowLayer.call(mockSelf, { root: nextCockpit });
    expect(mockSelf.cockpitSunLight).toBe(nextLight);
    expect(mockSelf.cockpitShadowForceRefresh).toBe(true);
  });

  it('2. Unified raw-rho aeroGate, Coanda vacuum attachment decay, and throttle detent threshold', () => {
    const flow = new FlowField();

    // 2a. Raw-rho aeroGate = smoothstep(0.005, 0.04, rho) across CoandaRadialAero, PlasmaSheathAero, WaveriderAero
    for (const tier of ['velvet_saucer', 'stardust', 'chronos_dart'] as const) {
      const sampleTorqueX = (rho: number) => {
        const { craft } = createSimForTier(tier, 'calibration', {
          pos: vec3(0, 260, 0),
          vel: vec3(0, 0, 0),
        });
        craft.vel = vec3(0, 0, 0);
        craft.omega = tier === 'velvet_saucer' ? vec3(1, 0, 0) : vec3(0, 0, 0);
        craft.controls.throttle = 0;
        craft.controls.pitch = tier === 'velvet_saucer' ? 0 : 0.6;
        craft.controls.roll = 0;
        craft.controls.yaw = 0;
        craft.controls.trimPitch = 0;
        craft.controls.signature = 0;
        craft.aero.tempC = 15;
        const model = createAeroModel(tier);
        return model.computeWrench(craft, flow, makeFlowSample(rho), FIXED_DT, 1.0, 0, true).torqueBody.x;
      };

      const tSub = sampleTorqueX(0.004);
      const tMid = sampleTorqueX(0.0225);
      const tFull = sampleTorqueX(0.05);
      expect(tSub, `${tier} torque at rho=0.004`).toBeCloseTo(0, 8);
      expect(Math.abs(tFull), `${tier} torque at rho=0.05`).toBeGreaterThan(100);
      expect(tMid / tFull, `${tier} aeroGate ratio at rho=0.0225`).toBeCloseTo(
        smoothstep(0.005, 0.04, 0.0225),
        4
      );
    }

    // 2b. CoandaRadialAero _coandaAttachment & coandaSectors decay toward 0 in vacuum and stay > 0.1 in air
    const { craft: vacSaucer } = createSimForTier('velvet_saucer', 'calibration', {
      expedition: true,
      pos: vec3(0, 2200, 0),
      vel: vec3(0, 0, -40),
    });
    const vacAero = createAeroModel('velvet_saucer');
    vacSaucer._coandaAttachment.fill(1.0);
    vacSaucer.controls.throttle = 0.5;
    vacSaucer.controls.signature = 0;
    let lastVacRes = vacAero.computeWrench(vacSaucer, flow, makeFlowSample(0), 0.05, 1.0, 0, false);
    for (let i = 0; i < 60; i++) {
      lastVacRes = vacAero.computeWrench(vacSaucer, flow, makeFlowSample(0), 0.05, 1.0 + i * 0.05, 0, false);
    }
    expect(vacSaucer._coandaAttachment.every((v) => v < 0.02)).toBe(true);
    expect(lastVacRes.coandaSectors!.every((v) => v < 0.02)).toBe(true);

    const { craft: airSaucer } = createSimForTier('velvet_saucer', 'calibration', {
      pos: vec3(0, 260, 0),
      vel: vec3(0, 0, -40),
    });
    const airAero = createAeroModel('velvet_saucer');
    airSaucer._coandaAttachment.fill(1.0);
    airSaucer.controls.throttle = 0.5;
    airSaucer.controls.signature = 0;
    let lastAirRes = airAero.computeWrench(airSaucer, flow, makeFlowSample(1.225), 0.05, 1.0, 0, false);
    for (let i = 0; i < 30; i++) {
      lastAirRes = airAero.computeWrench(
        airSaucer,
        flow,
        makeFlowSample(1.225),
        0.05,
        1.0 + i * 0.05,
        0,
        false
      );
    }
    expect(airSaucer._coandaAttachment.every((v) => v > 0.1)).toBe(true);
    expect(lastAirRes.coandaSectors!.every((v) => v > 0.1)).toBe(true);

    // 2c. Lowered IDLE detent threshold (0.03)
    expect(resolveThrottleDetentLabel(0.02)).toBe('IDLE');
    expect(resolveThrottleDetentLabel(0.03)).toBe('CRUISE');
    expect(resolveThrottleDetentLabel(0.07)).toBe('CRUISE');
  });

  it('3. Sortie reentry gating on Pelagia-54, lastThreadIsArch boolean flag, and speeder timingGradeTimer >= 4.0', () => {
    // 3a. Steep Pelagia-54 (twin_mirrors) dive: Sortie keeps reentryHeatFactor === 0, Expedition heats > 0
    const pelagiaSortie = createSimForTier('chronos_dart', 'twin_mirrors', {
      expedition: false,
      pos: vec3(0, 880, -400),
      vel: vec3(0, -58, -195),
    });
    const pelagiaExp = createSimForTier('chronos_dart', 'twin_mirrors', {
      expedition: true,
      pos: vec3(0, 880, -400),
      vel: vec3(0, -58, -195),
    });
    const sortieSeqMap = (
      pelagiaSortie.sim as unknown as { skillSequences: Map<string, SkillSequenceState> }
    ).skillSequences;
    let maxSortieHeat = 0;
    let maxExpHeat = 0;
    for (let i = 0; i < 20; i++) {
      pelagiaSortie.sim.step({}, FIXED_DT);
      pelagiaExp.sim.step({}, FIXED_DT);
      maxSortieHeat = Math.max(maxSortieHeat, pelagiaSortie.craft.aero.reentryHeatFactor ?? 0);
      maxExpHeat = Math.max(maxExpHeat, pelagiaExp.craft.aero.reentryHeatFactor ?? 0);
      expect(sortieSeqMap.get(pelagiaSortie.craft.id)?.orbitalApexArmed ?? false).toBe(false);
    }
    expect(maxSortieHeat).toBe(0);
    expect(maxExpHeat).toBeGreaterThan(0.15);

    // 3b. SkillSequenceState.lastThreadIsArch explicit boolean flag (never substring-dependent)
    const seq = createSkillSequenceState();
    expect(seq.lastThreadIsArch).toBe(false);
    const baseSeqIn: SkillSequenceInput = {
      dt: FIXED_DT,
      simTime: 2.0,
      airspeed: 110,
      agl: 120,
      overWater: false,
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
      nearArchOrGap: true,
      threadId: 'vault_opening_01', // deliberately omits 'arch'/'bridge' substring
      inPeriapsisSlingshot: false,
      inWaterfallMist: false,
      inThermalPlume: false,
      karmanFraction: 0.2,
      reentryHeatFactor: 0,
      verticalSpeed: 0,
      signature: 0,
    };
    stepSkillSequences(seq, baseSeqIn);
    expect(seq.lastSequence).toBe('APEX THREAD');
    expect(seq.lastThreadIsArch).toBe(true);

    // Non-arch thread whose id happens to include 'bridge' must STILL set lastThreadIsArch = false
    stepSkillSequences(seq, {
      ...baseSeqIn,
      simTime: 3.0,
      nearArchOrGap: false,
      inWaterfallMist: true,
      threadId: 'bridge_waterfall_mist',
    });
    expect(seq.lastSequence).toBe('APEX THREAD');
    expect(seq.lastThreadIsArch).toBe(false);

    seq.lastThreadIsArch = true;
    resetSkillSequenceState(seq);
    expect(seq.lastThreadIsArch).toBe(false);

    // 3c. Speeder timingGradeTimer >= 4.0 after real CARVE SLINGSHOT trick trigger
    const { sim: spSim, craft: spPlayer } = createSimForTier('sol_drifter', 'calibration', {
      expedition: false,
    });
    spSim.setVehicleMode('hoverboard');
    const hb = spSim.getHoverboardState();
    spSim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    hb.grounded = true;
    hb.charge = 0.95;
    hb.carveAngle = 0.31;
    hb.vel = vec3(0, 0, -28);
    hb.yaw = 0;
    const spSeqMap = (spSim as unknown as { skillSequences: Map<string, SkillSequenceState> }).skillSequences;
    spSim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(hb.trickLabel).toBe('CARVE SLINGSHOT');
    const spSeq = spSeqMap.get(spPlayer.id);
    expect(spSeq).toBeDefined();
    expect(spSeq!.timingGrade).toBe('PERFECT');
    expect(spSeq!.timingGradeTimer).toBeGreaterThanOrEqual(4.0);
    expect(spSeq!.timingGradeTimer).toBeCloseTo(4.2, 1);
  });

  it('4. LoadScope Sortie gating hides KARM/KRM, clears at y=29 below CRT header y=0..21, and draws strip at y=38 (17px bold, heat bar y=29..34)', () => {
    const { craft, signals } = createSimForTier('sol_drifter', 'calibration', { expedition: true });
    const baseInst = instruments(signals, craft);
    const scope = new LoadScope();

    const drawWith = (opts: {
      flight?: typeof baseInst.flight;
      reentryHeat?: number;
      karmanFraction?: number;
    }) => {
      const rec = createRecordingCanvas2DContext();
      scope.draw(
        rec.ctx as unknown as CanvasRenderingContext2D,
        {
          ...baseInst,
          flight: opts.flight,
          air: true,
          reentryHeat: opts.reentryHeat ?? 0,
          karmanFraction: opts.karmanFraction ?? 0.65,
          atmosphereLayer: 'STRATO',
        },
        1.5
      );
      return rec;
    };

    // Sortie (expedition: false) hides KARM and KRM
    const sortieRec = drawWith({
      flight: { ...baseInst.flight!, expedition: false, karmanAltitudeM: 1200, flowChain: 0, reentryHeat: 0 },
      reentryHeat: 0,
      karmanFraction: 0.65,
    });
    expect(sortieRec.textDraws.some((d) => d.text.startsWith('KARM '))).toBe(false);
    expect(sortieRec.textDraws.some((d) => d.text.startsWith('KRM '))).toBe(false);
    expect(sortieRec.rectDraws[0]).toMatchObject({ x: 0, y: 29, w: 512, h: 291 });

    // Expedition (expedition: true) shows KARM and KRM at y = 38 in 17px bold #b8f6ff
    const expKarmRec = drawWith({
      flight: { ...baseInst.flight!, expedition: true, karmanAltitudeM: 1200, flowChain: 0, reentryHeat: 0 },
      reentryHeat: 0,
      karmanFraction: 0.65,
    });
    const karmDraw = expKarmRec.textDraws.find((d) => d.text === 'KARM 1200m');
    const krmDraw = expKarmRec.textDraws.find((d) => d.text.startsWith('KRM 65%'));
    expect(karmDraw).toBeDefined();
    expect(karmDraw!.y).toBe(38);
    expect(karmDraw!.font).toBe('bold 17px monospace');
    expect(karmDraw!.fillStyle).toBe('#b8f6ff');
    expect(krmDraw).toBeDefined();
    expect(krmDraw!.y).toBe(38);
    expect(krmDraw!.font).toBe('bold 17px monospace');
    expect(krmDraw!.fillStyle).toBe('#b8f6ff');

    // Heat bar draws at y = 29..34 (cleanly below CRT header y=0..21 and above HULL/SEAT y=60)
    const heatRec = drawWith({
      flight: { ...baseInst.flight!, expedition: true, karmanAltitudeM: 1200, flowChain: 0, reentryHeat: 0.8 },
      reentryHeat: 0.8,
      karmanFraction: 0.65,
    });
    const heatLabel = heatRec.textDraws.find((d) => d.text === 'HEAT 80%');
    expect(heatLabel).toBeDefined();
    expect(heatLabel!.y).toBe(38);
    expect(heatLabel!.font).toBe('bold 17px monospace');
    expect(heatLabel!.fillStyle).toBe('#ff94b4');
    const heatBarRects = heatRec.rectDraws.filter((r) => r.x === 114 && r.h === 5);
    expect(heatBarRects.length).toBe(2);
    for (const r of heatBarRects) {
      expect(r.y).toBe(29);
      expect(r.y + r.h).toBe(34);
    }
    const hullLabel = heatRec.textDraws.find((d) => d.text.startsWith('HULL '));
    expect(hullLabel).toBeDefined();
    expect(hullLabel!.y).toBe(60);

    // Undefined flight keeps KRM visible (flight?.expedition !== false)
    const undefFlightRec = drawWith({ flight: undefined, reentryHeat: 0, karmanFraction: 0.65 });
    expect(undefFlightRec.textDraws.some((d) => d.text.startsWith('KRM 65%'))).toBe(true);

    // Real CockpitCrtDisplay header stays within y = 3..22 so LoadScope clear (y=23) never clips it
    const crtRec = createRecordingCanvas2DContext();
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 512,
        height: 320,
        style: {},
        getContext: () => crtRec.ctx,
      }),
    });
    const crt = new CockpitCrtDisplay();
    crt.setMode('aero');
    crt.update(craft, 0.5, 0.05, signals);
    const tabDraw = crtRec.textDraws.find((d) => d.text.includes('1 AERO'));
    expect(tabDraw).toBeDefined();
    expect(tabDraw!.y).toBeGreaterThanOrEqual(3);
    expect(tabDraw!.y).toBeLessThanOrEqual(29);
    crt.texture.dispose();
  });

  it('5. Worlds: aurelia_mesa craggy northWall > 220m with X variation (outer arches untouched) & Pelagia-54 ocean palette', () => {
    const aureliaEnc = getEncounterById('calibration');
    const aureliaTerrain = new RegionTerrain(aureliaEnc.terrainConfig);
    aureliaTerrain.extended = true;

    const northCenter = aureliaTerrain.heightAt(0, -3100);
    expect(northCenter).toBeGreaterThan(190);

    let minCrest = Infinity;
    let maxCrest = -Infinity;
    for (let x = -1200; x <= 1200; x += 150) {
      const h = aureliaTerrain.heightAt(x, -3100);
      minCrest = Math.min(minCrest, h);
      maxCrest = Math.max(maxCrest, h);
    }
    expect(maxCrest).toBeGreaterThan(220);
    expect(aureliaTerrain.heightAt(-300, -3100)).toBeGreaterThan(220);
    expect(aureliaTerrain.heightAt(900, -3100)).toBeGreaterThan(220);
    expect(maxCrest - minCrest).toBeGreaterThan(40);

    const lms = aureliaTerrain.placeLandmarksForBiome();
    const archN = lms.find((l) => l.id === 'aurelia_ice_arch_outer_n');
    const archNw = lms.find((l) => l.id === 'aurelia_ice_arch_outer_nw');
    expect(archN).toBeDefined();
    expect(archNw).toBeDefined();
    expect(aureliaTerrain.heightAt(archN!.pos.x, archN!.pos.z)).toBeLessThan(30);
    expect(aureliaTerrain.heightAt(archNw!.pos.x, archNw!.pos.z)).toBeLessThan(35);

    const pelagia = region('twin_mirrors');
    expect(pelagia.climateConfig.waterDeepHex).toBe('#032356');
    expect(pelagia.climateConfig.waterShallowHex).toBe('#14e2d8');
    expect(pelagia.climateConfig.hazeDensity).toBeLessThan(0.0001);
  });

  it('6. Landing reset from vulcan_caldera resets to calibration & keeps cockpit/strip hidden while Hangar is open; standalone Lab Unlock refreshes ARIA', async () => {
    // 6a. Standalone syncCraftSelection() via #ls-lab-unlock-btn updates craft aria-label
    const fakeDoc = new FakeDocument();
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 0,
    });
    vi.stubGlobal('Node', FakeNode);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('HTMLSelectElement', class {});
    vi.stubGlobal('HTMLDialogElement', FakeElement);

    const mount = fakeDoc.createElement('div');
    fakeDoc.body.appendChild(mount);
    const onToggleLabUnlock = vi.fn();
    const ui = createLandingScreen(mount as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectWorld: vi.fn(),
      onSelectMode: vi.fn(),
      onSelectCraft: vi.fn(),
      onToggleLabUnlock,
      onOpenHangar: vi.fn(),
    });
    ui.update(makeLandingState());
    ui.show();

    const velvetBtn = mount.querySelector('button[data-craft-id="velvet_saucer"]')!;
    expect(velvetBtn.getAttribute('aria-label')).toContain('locked');

    const labBtn = fakeDoc.getElementById('ls-lab-unlock-btn')!;
    labBtn.click();
    expect(onToggleLabUnlock).toHaveBeenCalledWith(true);
    expect(velvetBtn.getAttribute('aria-label')).not.toContain('locked');
    expect(velvetBtn.getAttribute('aria-label')).toBe('Tier 2 VEL-II MK-II VELVET');

    labBtn.click();
    expect(onToggleLabUnlock).toHaveBeenCalledWith(false);
    expect(velvetBtn.getAttribute('aria-label')).toContain('locked');
    ui.destroy();

    // 6b. #btn-reset-dossier from vulcan_caldera resets activeWorldId -> calibration & hides cockpit/strip while Hangar is open
    vi.resetModules();
    const appDoc = new FakeDocument();
    const makeAppEl = (id: string, tag = 'div') => {
      const el = appDoc.createElement(tag);
      el.id = id;
      appDoc.body.appendChild(el);
      return el;
    };
    for (const id of [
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
    ]) {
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
    const panelControls = appDoc.getElementById('panel-controls')!;
    const resetBtn = appDoc.createElement('button');
    resetBtn.id = 'btn-reset-dossier';
    panelControls.appendChild(resetBtn);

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
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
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
    let landingVisible = true;
    const landingStates: LandingScreenState[] = [];
    const cockpitVisHistory: boolean[] = [];
    const noop = () => {};

    vi.doMock('../src/render/worldRenderer', () => ({
      WorldRenderer: class MockWorldRenderer {
        camera = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
        renderer = { domElement: appDoc.createElement('canvas') };
        getExternalMountRoot = () => new THREE.Group();
        setCockpitTier = noop;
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
        setParkedCraftVisual: noop,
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
    const cbs = capturedCbs as LandingScreenCallbacks | null;
    expect(cbs).not.toBeNull();
    cbs!.onSelectWorld?.('vulcan_caldera');
    expect(landingStates.at(-1)!.dossier.activeWorldId).toBe('vulcan_caldera');

    // Open Hangar so renderDialogUI() binds #btn-reset-dossier, then simulate landingScreen.isVisible() === false
    appDoc.getElementById('open-hangar-btn')!.click();
    expect(dialog.open).toBe(true);
    landingVisible = false;
    cockpitVisHistory.length = 0;

    resetBtn.click();
    expect(landingStates.at(-1)!.dossier.activeWorldId).toBe('calibration');
    expect(cockpitVisHistory.length).toBeGreaterThan(0);
    expect(cockpitVisHistory.at(-1)).toBe(false);
    expect(appDoc.getElementById('corner-micro-strip')!.hidden).toBe(true);
  });

  it('7. mountSolDrifter & mountStardust Stage-2 exterior cameras preserve C1 seam continuity and clear foreground wing spars/tips', () => {
    const checkSeam = (
      label: CraftTierId,
      evalKf: (
        src: BoardingTransitionState,
        p: number,
        out: BoardingTransitionState
      ) => void,
      uJoin: number
    ) => {
      const src = makeMountSrc(label, 'dismount', false);
      const eps = 1e-4;
      const outM2 = emptyKeyframes(label);
      const outM1 = emptyKeyframes(label);
      const outJ = emptyKeyframes(label);
      const outP1 = emptyKeyframes(label);
      const outP2 = emptyKeyframes(label);
      evalKf(src, uJoin - 2 * eps, outM2);
      evalKf(src, uJoin - eps, outM1);
      evalKf(src, uJoin, outJ);
      evalKf(src, uJoin + eps, outP1);
      evalKf(src, uJoin + 2 * eps, outP2);

      // Position continuity at seam
      expect(
        Math.hypot(
          outP1.cameraPos.x - outM1.cameraPos.x,
          outP1.cameraPos.y - outM1.cameraPos.y,
          outP1.cameraPos.z - outM1.cameraPos.z
        ),
        `${label} pos jump`
      ).toBeLessThan(0.01);

      // One-sided velocities via 2nd-order finite differences
      const vLeft = {
        x: (3 * outJ.cameraPos.x - 4 * outM1.cameraPos.x + outM2.cameraPos.x) / (2 * eps),
        y: (3 * outJ.cameraPos.y - 4 * outM1.cameraPos.y + outM2.cameraPos.y) / (2 * eps),
        z: (3 * outJ.cameraPos.z - 4 * outM1.cameraPos.z + outM2.cameraPos.z) / (2 * eps),
      };
      const vRight = {
        x: (-3 * outJ.cameraPos.x + 4 * outP1.cameraPos.x - outP2.cameraPos.x) / (2 * eps),
        y: (-3 * outJ.cameraPos.y + 4 * outP1.cameraPos.y - outP2.cameraPos.y) / (2 * eps),
        z: (-3 * outJ.cameraPos.z + 4 * outP1.cameraPos.z - outP2.cameraPos.z) / (2 * eps),
      };
      const vNorm = Math.hypot(vLeft.x, vLeft.y, vLeft.z);
      const vDiff = Math.hypot(vRight.x - vLeft.x, vRight.y - vLeft.y, vRight.z - vLeft.z);
      expect(vNorm, `${label} seam speed > 0`).toBeGreaterThan(0.5);
      expect(vDiff / vNorm, `${label} C1 velocity discontinuity`).toBeLessThan(0.005);
      return outJ;
    };

    // Sol-Drifter: seam u=0.25, Stage-2 exterior end u=1.0
    checkSeam('sol_drifter', computeSolDrifterKeyframes, 0.25);
    const solEnd = emptyKeyframes('sol_drifter');
    computeSolDrifterKeyframes(makeMountSrc('sol_drifter', 'dismount', false), 1.0, solEnd);
    expect(solEnd.cameraPos.x).toBeCloseTo(-4.45, 3);
    expect(solEnd.cameraPos.y).toBeCloseTo(2.65, 3);
    expect(solEnd.cameraPos.z).toBeCloseTo(2.55, 3);

    const solMount = createSolDrifterMount();
    solMount.visual.group.updateMatrixWorld(true);
    const solWings = solMount.visual.group.getObjectByName('sol_drifter_wings');
    expect(solWings).toBeDefined();
    const solWingBox = new THREE.Box3().setFromObject(solWings!);
    const solEndPt = new THREE.Vector3(solEnd.cameraPos.x, solEnd.cameraPos.y, solEnd.cameraPos.z);
    expect(solEndPt.y - solWingBox.max.y, 'sol_drifter cam elevated above wings').toBeGreaterThan(0.8);
    expect(solWingBox.distanceToPoint(solEndPt), 'sol_drifter cam clears wing box').toBeGreaterThan(1.0);
    solMount.visual.dispose();

    // Stardust: seam u=0.20, Stage-2 exterior end u=1.0
    checkSeam('stardust', computeStardustKeyframes, 0.2);
    const starEnd = emptyKeyframes('stardust');
    computeStardustKeyframes(makeMountSrc('stardust', 'dismount', false), 1.0, starEnd);
    expect(starEnd.cameraPos.x).toBeCloseTo(-6.65, 3);
    expect(starEnd.cameraPos.y).toBeCloseTo(2.85, 3);
    expect(starEnd.cameraPos.z).toBeCloseTo(1.95, 3);

    const starMount = createStardustMount();
    starMount.visual.group.updateMatrixWorld(true);
    const starHullBox = new THREE.Box3().setFromObject(starMount.visual.group);
    const starEndPt = new THREE.Vector3(starEnd.cameraPos.x, starEnd.cameraPos.y, starEnd.cameraPos.z);
    expect(starEndPt.x, 'stardust cam outboard past port wingtip').toBeLessThan(starHullBox.min.x - 1.0);
    expect(starEndPt.y, 'stardust cam elevated well above wing height').toBeGreaterThan(2.5);
    starMount.visual.dispose();
  });

  it('8. All 4 tiers opaque 1P exterior wings preserve craft-weather-pbr-v1 after static PBR consolidation', () => {
    const mkCtx = () => {
      const grad = () => ({ addColorStop() {} });
      return new Proxy(
        {
          createLinearGradient: grad,
          createRadialGradient: grad,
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
          measureText: (t: string) => ({ width: String(t).length * 6 }),
          getLineDash: () => [],
        },
        { get: (t, k) => Reflect.get(t, k) ?? (() => {}) }
      );
    };
    vi.stubGlobal('document', {
      createElement: () => ({ width: 512, height: 320, style: {}, getContext: mkCtx }),
    });

    const tiers: CraftTierId[] = ['sol_drifter', 'velvet_saucer', 'stardust', 'chronos_dart'];
    for (const tier of tiers) {
      const weathering = createCraftWeatheringUniforms();
      const cockpit = buildCockpitForTier(tier, weathering);
      cockpit.root.updateMatrixWorld(true);

      let exteriorWingMeshes = 0;
      const missing: string[] = [];
      const box = new THREE.Box3();

      cockpit.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || (obj as THREE.InstancedMesh).isInstancedMesh) return;
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (!(mat instanceof THREE.MeshStandardMaterial)) return;
        if (mat.transparent || mat.emissiveMap || mat.emissive.getHex() !== 0) return;

        box.setFromObject(mesh);
        const maxAbsX = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
        if (maxAbsX <= 1.2) return;

        exteriorWingMeshes++;
        const cacheKey =
          typeof mat.customProgramCacheKey === 'function'
            ? String(mat.customProgramCacheKey() ?? '')
            : '';
        if (!cacheKey.includes(CRAFT_WEATHERING_CACHE_KEY)) {
          missing.push(
            `${tier} boxX=[${box.min.x.toFixed(2)},${box.max.x.toFixed(2)}] col=${mat.color.getHexString()} key=${cacheKey}`
          );
        }
      });

      expect(exteriorWingMeshes, `${tier} should have opaque 1P exterior wing meshes`).toBeGreaterThanOrEqual(2);
      expect(missing, `${tier} exterior wings missing ${CRAFT_WEATHERING_CACHE_KEY}`).toEqual([]);

      cockpit.crt.texture.dispose();
      cockpit.pilotRig.dispose();
    }
  });

  it('9. isInReentryCorridorRegime strictly blocks vacuum OPTIMAL leaks in both corridor badge and orbital pill', () => {
    // Cold vacuum above Kármán line must strictly return false even while descending or flagged active.
    expect(isInReentryCorridorRegime(1.02, 0.0, false, -80, 420)).toBe(false);
    expect(isInReentryCorridorRegime(1.18, 0.05, true, -140, 500)).toBe(false);
    expect(isInReentryCorridorRegime(1.45, 0.02, true, -12, 260)).toBe(false);

    // Genuine reentry heat or atmospheric descent inside [0.48, 1.02) returns true.
    expect(isInReentryCorridorRegime(1.05, 0.12, false, -40, 320)).toBe(true);
    expect(isInReentryCorridorRegime(0.82, 0.0, false, -18, 140)).toBe(true);
    expect(isInReentryCorridorRegime(0.82, 0.0, true, 0, 20)).toBe(true);

    // Non-reentry sub-Kármán or slow descent stays suppressed; non-finite inputs fail closed.
    expect(isInReentryCorridorRegime(0.82, 0.0, false, -2, 180)).toBe(false);
    expect(isInReentryCorridorRegime(0.82, 0.0, false, -20, 65)).toBe(false);
    expect(isInReentryCorridorRegime(0.35, 0.0, false, -30, 160)).toBe(false);
    expect(isInReentryCorridorRegime(Number.NaN, Number.NaN, false, -50, 200)).toBe(false);
  });

  it('10. FlightHud.clearTransientCameraToast dismisses camera toasts while preserving gameplay toasts', () => {
    const radioTextEl = new FakeElement('div');
    const radioEl = new FakeElement('div');
    const hud = Object.create(FlightHud.prototype) as FlightHud & Record<string, unknown>;
    Object.assign(hud, {
      bearingSource: undefined,
      radio: new RadioCaption(),
      receiving: false,
      radioCaptionFromCockpit: false,
      lastRadioText: '',
      lastRadioIsCameraToast: false,
      vhfBlackoutActive: false,
      lastPureFlow: false,
      radioTextEl,
      radioEl,
      setPureFlow(v: boolean) {
        this.lastPureFlow = v;
      },
    });

    // Camera toasts must be dismissed immediately after being shown.
    const camToasts = [
      'CAMERA // CHASE ([6] CYCLE · [F3] 1P/3P)',
      'JOURNEYMAN CAM // 1ST-PERSON VISOR (F3 / \\ TOGGLE)',
      'SPEEDER CAM // 1ST-PERSON VISOR (F3 / \\ TOGGLE)',
    ];
    for (const msg of camToasts) {
      hud.showRadioBark(msg, 2.2, false);
      hud.advanceRadioOverlay(0.016, false, false);
      expect(radioEl.classList.contains('visible'), msg).toBe(true);
      expect(radioTextEl.textContent, msg).toContain(msg.split(' //')[0]);
      hud.clearTransientCameraToast();
      expect(radioEl.classList.contains('visible'), `${msg} hidden`).toBe(false);
      expect(radioTextEl.textContent, `${msg} cleared`).toBe('');
      hud.advanceRadioOverlay(0.016, false, false);
      expect(radioTextEl.textContent, `${msg} stays cleared`).toBe('');
    }

    // Gameplay / priority toasts must NEVER be cleared by clearTransientCameraToast().
    const gameplayToasts = [
      'FIELD ATLAS // SECRET DISCOVERED (AURELIA GLACIER CHIME)',
      'THIN ICE // RUPTURE — COLD WATER IMMERSION',
      'VHF // PLASMA BLACKOUT',
      'VELVET-01 // HOLD THAT LINE, ROOKIE',
    ];
    for (const msg of gameplayToasts) {
      hud.showRadioBark(msg, 4.0, false);
      hud.advanceRadioOverlay(0.016, false, false);
      expect(radioEl.classList.contains('visible'), msg).toBe(true);
      hud.clearTransientCameraToast();
      expect(radioEl.classList.contains('visible'), `${msg} preserved`).toBe(true);
      expect(radioTextEl.textContent, `${msg} text preserved`).toBe(msg);
    }

    // A transient camera toast arriving while a requested report is active must not clobber it.
    hud.showRequestedReport('VECTOR // 045° 12KM', 5.0, true);
    hud.showRadioBark('CAMERA // ORBIT ([6] CYCLE · [F3] 1P/3P)', 2.2, false);
    hud.advanceRadioOverlay(0.016, false, false);
    hud.clearTransientCameraToast();
    expect(radioEl.classList.contains('visible')).toBe(true);
    expect(radioTextEl.textContent).toContain('VECTOR // 045° 12KM');
  });

  it('11. FlightHud.updateOnFootHud shows AIR during vine_swing and gates .hud-breath-bar at submersionM > 1.5', () => {
    const onFootStripEl = new FakeElement('div');
    const onFootVerbFlashEl = new FakeElement('div');
    const onFootInteractEl = new FakeElement('div');
    const onFootInteractKeyEl = new FakeElement('span');
    const onFootInteractTextEl = new FakeElement('span');
    const onFootToolPromptEl = new FakeElement('div');
    const onFootBreathBarEl = new FakeElement('div');
    onFootBreathBarEl.hidden = true;
    const onFootBreathFillEl = new FakeElement('div');
    const onFootBreathPctEl = new FakeElement('span');
    const onFootModeTagEl = new FakeElement('span');
    const onFootSurfaceEl = new FakeElement('span');
    const onFootToolBadgeEl = new FakeElement('span');
    const onFootCraftDistEl = new FakeElement('span');
    onFootCraftDistEl.hidden = true;
    const onFootSpeedEl = new FakeElement('span');
    const onFootChainEl = new FakeElement('span');
    const onFootFlowFillEl = new FakeElement('div');
    const onFootStaminaPctEl = new FakeElement('span');
    const onFootStaminaFillEl = new FakeElement('div');
    const onFootThermalLabelEl = new FakeElement('span');
    const onFootThermalPctEl = new FakeElement('span');
    const onFootThermalFillEl = new FakeElement('div');
    const onFootScannerLabelEl = new FakeElement('span');
    const onFootScannerPulseFillEl = new FakeElement('div');
    const scanArcAheadEl = new FakeElement('path');
    const scanArcRightEl = new FakeElement('path');
    const scanArcBehindEl = new FakeElement('path');
    const scanArcLeftEl = new FakeElement('path');
    const rangefinderReticleEl = new FakeElement('div');
    const rangefinderLabelEl = new FakeElement('span');

    const hud = Object.create(FlightHud.prototype) as FlightHud & Record<string, unknown>;
    Object.assign(hud, {
      raceEl: new FakeElement('div'),
      onFootStripEl,
      onFootVerbFlashEl,
      onFootInteractEl,
      onFootInteractKeyEl,
      onFootInteractTextEl,
      onFootToolPromptEl,
      onFootBreathBarEl,
      onFootBreathFillEl,
      onFootBreathPctEl,
      onFootModeTagEl,
      onFootSurfaceEl,
      onFootToolBadgeEl,
      onFootCraftDistEl,
      onFootSpeedEl,
      onFootChainEl,
      onFootFlowFillEl,
      onFootStaminaPctEl,
      onFootStaminaFillEl,
      onFootThermalLabelEl,
      onFootThermalPctEl,
      onFootThermalFillEl,
      onFootScannerLabelEl,
      onFootScannerPulseFillEl,
      scanArcAheadEl,
      scanArcRightEl,
      scanArcBehindEl,
      scanArcLeftEl,
      rangefinderReticleEl,
      rangefinderLabelEl,
      onFootHudVisible: false,
      lastSpeederVis: false,
      lastOnFootVis: false,
      lastOnFootVerbVis: false,
      lastOnFootVerbText: '',
      lastOnFootVerbTone: '',
      lastOnFootInteractVis: false,
      lastOnFootInteractKeyVis: true,
      lastOnFootInteractTone: '',
      lastOnFootInteractText: '',
      lastOnFootToolPromptVis: false,
      lastOnFootToolPromptText: '',
      lastOnFootBreathVis: false,
      lastOnFootBreathPct: -1,
      lastOnFootBreathLow: false,
      lastOnFootModeTag: '',
      lastOnFootSurface: '',
      lastOnFootToolLabel: '',
      lastOnFootCraftDistVis: false,
      lastOnFootCraftDistText: '',
      lastOnFootSpeedStr: '',
      lastOnFootChainRank: -1,
      lastOnFootFlowPct: -1,
      lastOnFootStaminaPct: -1,
      lastOnFootStaminaColor: '',
      lastOnFootThermalLabel: '',
      lastOnFootThermalPct: -1,
      lastOnFootThermalColor: '',
      lastOnFootScanCone: '',
      lastOnFootScanStrong: false,
      lastOnFootScanPulsePct: -1,
      lastRangefinderVis: false,
      lastRangefinderLabel: '',
      lastRangefinderLocked: false,
      setSpeederModeActive: vi.fn(),
      setWrongModeHint: vi.fn(),
      setPureFlow: vi.fn(),
      setScanArcState: vi.fn(),
    });

    // vine_swing must display AIR even when aglM <= 1.5 and breath bar stays hidden <= 1.5m submerged.
    hud.updateOnFootHud({
      mode: 'on_foot',
      grounded: false,
      aglM: 0.9,
      parkourVerb: 'vine_swing',
      surfaceKind: 'grass',
      submersionM: 1.5,
      breathPct: 80,
    });
    expect(onFootSurfaceEl.textContent).toBe('AIR');
    expect(onFootSurfaceEl.style.color).toBe('#a8d8ff');
    expect(onFootBreathBarEl.hidden).toBe(true);

    // Deep dive (> 1.5m) shows O2 bar and applies is-low warning at <= 30%.
    hud.updateOnFootHud({
      mode: 'on_foot',
      grounded: false,
      swimming: true,
      aglM: 0,
      surfaceKind: 'water',
      submersionM: 2.6,
      breathPct: 72,
    });
    expect(onFootBreathBarEl.hidden).toBe(false);
    expect(onFootBreathPctEl.textContent).toBe('72%');
    expect(onFootBreathFillEl.style.width).toBe('72%');
    expect(onFootBreathBarEl.classList.contains('is-low')).toBe(false);

    hud.updateOnFootHud({
      mode: 'on_foot',
      grounded: false,
      swimming: true,
      aglM: 0,
      surfaceKind: 'water',
      submersionM: 3.1,
      breathPct: 28,
    });
    expect(onFootBreathPctEl.textContent).toBe('28%');
    expect(onFootBreathBarEl.classList.contains('is-low')).toBe(true);

    // Exiting on-foot mode hides .hud-breath-bar.
    hud.updateOnFootHud(null);
    expect(onFootBreathBarEl.hidden).toBe(true);
  });

  it('12. Wave 9B main.ts integration wires audio isolation, hot-swaps, cues, POI rangefinder lock, telemetry, and zero-GC loop', () => {
    const mainSrc = readFileSync('src/main.ts', 'utf8');

    // Aircraft mode zeros jAudio wind/flow/reentry double-stacking while keeping space/scanner cues.
    expect(mainSrc).toContain('jAudio.speedMs = 0;');
    expect(mainSrc).toContain('jAudio.flowFactor = 0;');
    expect(mainSrc).toContain('jAudio.reentryHeatFactor = heatFactor;');
    expect(mainSrc).toContain('jAudio.suppressReentryRoar = true;');
    expect(mainSrc).toContain('jAudio.inVacuum = karmanFrac >= 0.96;');
    expect(mainSrc).toContain('jAudio.isVhfBlackout = vhfBlackoutActive;');

    // 12/12 speeder hot-swap options + unified skill sequence chimes & haptics.
    expect(mainSrc).toContain('this.sim.deploySpeeder(completedMode, this.speederTargetPosScratch, this.speederTargetYaw, hs);');
    expect(mainSrc).toContain('this.pollUnifiedSkillSequenceAudio();');
    for (const h of ['kinetic_transfer', 'wall_kick', 'speeder_trick', 'whip_carve', 'touchdown']) {
      expect(mainSrc).toContain(`triggerHapticPulse('${h}')`);
    }

    // Raised 1P idle stance includes repair/grapple/rangefinder.
    expect(mainSrc).toContain("ofs.activeTool === 'repair'");
    expect(mainSrc).toContain("ofs.activeTool === 'grapple'");
    expect(mainSrc).toContain("ofs.activeTool === 'rangefinder'");

    // Wading ripple stamp uses live wave-surface waterHeight and flat up normal; bespoke interactable cues mapped.
    expect(mainSrc).toContain('Math.max(ofs.waterHeight, liveWaterY)');
    expect(mainSrc).toContain('fp.y = stampY;');
    expect(mainSrc).toContain('fp.ny = isWaterStamp ? 1 : ofs.lastSurfaceNormal.y;');
    for (const cue of ['gravity_monolith', 'aurora_beacon_tuner', 'biolum_flora', 'ice_core_beacon']) {
      expect(mainSrc).toContain(`triggerInteractableCue?.('${cue}')`);
    }

    // Rangefinder POI spotting, wave-trough dock deploy, craft tier sync, and telemetry fields.
    expect(mainSrc).toContain('toolOut.rangefinderHasLock && toolOut.rangefinderTargetLabel');
    expect(mainSrc).toContain('app.sim.findSupportingParkourPieceAt(footX, footHintY, footZ, 2.0, 2.0)');
    expect(mainSrc).toContain('app.sim.getSupportDeckTopY()');
    expect(mainSrc).toContain('app.sim.setPlayerCraftTier(tier);');
    expect(mainSrc).toContain('getCraftHalfSpan()');
    expect(mainSrc).toContain('wetBootSteps: isOnFoot ? ofs.wetBootSteps : 0,');
    expect(mainSrc).not.toContain('Math.max(rendererRcsCount, jAudioTel?.rcsPuffCount ?? 0)');

    // Zero-GC 120 Hz loop & AbortController listener cleanup.
    expect(mainSrc).toContain('this.eventsAbort.abort();');
    expect(mainSrc).toContain('requestAnimationFrame(this.boundLoop)');
    expect(mainSrc).not.toContain('requestAnimationFrame((t) => this.loop(t))');
    expect(mainSrc).toContain('private readonly inputsScratch: Record<string, RawKeyState> = {};');
    expect(mainSrc).toContain('computeAiVirtualKeys(aiParams)');
    expect(mainSrc).not.toContain('enemies.forEach((enemy, idx) =>');

    // No #if defined(NUM_*_LIGHTS) regressions in owned files.
    expect(mainSrc).not.toMatch(/#if defined\(NUM_.*_LIGHTS\)/);
  });

  it('13. [P2-20b/P2-19c] compacts .onfoot-hints to 1 desktop line and updates parkedCraftDistM zero-churn', () => {
    const hudSrc = readFileSync('src/render/hud.ts', 'utf8');
    const cssSrc = readFileSync('src/style.css', 'utf8');

    // [P2-20b] Compact 1-line hints without duplicate [F2] ATLAS; wrap cleanly only <= 680px.
    expect(hudSrc).toContain(
      'id="hud-onfoot-hints">[7/O] CRAFT · [E] USE · [F] GRAPPLE · [C] SLIDE · [Q] 180° · [R] SCAN · [1-3/G/X] TOOL · [6/F3] CAM</div>'
    );
    expect(cssSrc).toMatch(/\.onfoot-hints\s*\{[^}]*white-space:\s*nowrap;/);
    expect(cssSrc).toMatch(
      /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.onfoot-hints\s*\{[^}]*white-space:\s*normal;/
    );

    // [P2-19c] parkedCraftDistM chip gating (< 25m finite non-negative) & zero DOM churn.
    let hiddenWrites = 0;
    let textWrites = 0;
    let hiddenVal = true;
    let textVal = '';
    const onFootCraftDistEl = {
      get hidden() {
        return hiddenVal;
      },
      set hidden(v: boolean) {
        hiddenWrites++;
        hiddenVal = v;
      },
      get textContent() {
        return textVal;
      },
      set textContent(v: string) {
        textWrites++;
        textVal = v;
      },
    };
    const hud = Object.create(FlightHud.prototype) as FlightHud & Record<string, unknown>;
    Object.assign(hud, {
      raceEl: new FakeElement('div'),
      onFootStripEl: new FakeElement('div'),
      onFootVerbFlashEl: new FakeElement('div'),
      onFootInteractEl: new FakeElement('div'),
      onFootInteractKeyEl: new FakeElement('span'),
      onFootInteractTextEl: new FakeElement('span'),
      onFootToolPromptEl: new FakeElement('div'),
      onFootBreathBarEl: new FakeElement('div'),
      onFootBreathFillEl: new FakeElement('div'),
      onFootBreathPctEl: new FakeElement('span'),
      onFootModeTagEl: new FakeElement('span'),
      onFootSurfaceEl: new FakeElement('span'),
      onFootToolBadgeEl: new FakeElement('span'),
      onFootCraftDistEl,
      onFootSpeedEl: new FakeElement('span'),
      onFootChainEl: new FakeElement('span'),
      onFootFlowFillEl: new FakeElement('div'),
      onFootStaminaPctEl: new FakeElement('span'),
      onFootStaminaFillEl: new FakeElement('div'),
      onFootThermalLabelEl: new FakeElement('span'),
      onFootThermalPctEl: new FakeElement('span'),
      onFootThermalFillEl: new FakeElement('div'),
      onFootScannerLabelEl: new FakeElement('span'),
      onFootScannerPulseFillEl: new FakeElement('div'),
      scanArcAheadEl: new FakeElement('path'),
      scanArcRightEl: new FakeElement('path'),
      scanArcBehindEl: new FakeElement('path'),
      scanArcLeftEl: new FakeElement('path'),
      rangefinderReticleEl: new FakeElement('div'),
      rangefinderLabelEl: new FakeElement('span'),
      onFootHudVisible: false,
      lastSpeederVis: false,
      lastOnFootVis: false,
      lastOnFootVerbVis: false,
      lastOnFootVerbText: '',
      lastOnFootVerbTone: '',
      lastOnFootInteractVis: false,
      lastOnFootInteractKeyVis: true,
      lastOnFootInteractTone: '',
      lastOnFootInteractText: '',
      lastOnFootToolPromptVis: false,
      lastOnFootToolPromptText: '',
      lastOnFootBreathVis: false,
      lastOnFootBreathPct: -1,
      lastOnFootBreathLow: false,
      lastOnFootModeTag: '',
      lastOnFootSurface: '',
      lastOnFootToolLabel: '',
      lastOnFootCraftDistVis: false,
      lastOnFootCraftDistText: '',
      lastOnFootSpeedStr: '',
      lastOnFootChainRank: -1,
      lastOnFootFlowPct: -1,
      lastOnFootStaminaPct: -1,
      lastOnFootStaminaColor: '',
      lastOnFootThermalLabel: '',
      lastOnFootThermalPct: -1,
      lastOnFootThermalColor: '',
      lastOnFootScanCone: '',
      lastOnFootScanStrong: false,
      lastOnFootScanPct: -1,
      lastRangefinderVis: false,
      lastRangefinderLabel: '',
      lastRangefinderLocked: false,
      setSpeederModeActive: vi.fn(),
      setWrongModeHint: vi.fn(),
      setPureFlow: vi.fn(),
      setScanArcState: vi.fn(),
    });

    // Absent, non-finite, negative, or >= 25 stay hidden with zero writes.
    hud.updateOnFootHud({ mode: 'on_foot' });
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 25 });
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 42.3 });
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: Number.NaN });
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: Number.POSITIVE_INFINITY });
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: -1 });
    expect(onFootCraftDistEl.hidden).toBe(true);
    expect(hiddenWrites).toBe(0);
    expect(textWrites).toBe(0);

    // Finite < 25 shows `CRAFT 8.6M`; unchanged rounded value produces zero extra writes.
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 8.6 });
    expect(onFootCraftDistEl.hidden).toBe(false);
    expect(onFootCraftDistEl.textContent).toBe('CRAFT 8.6M');
    expect(hiddenWrites).toBe(1);
    expect(textWrites).toBe(1);

    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 8.62 });
    expect(hiddenWrites).toBe(1);
    expect(textWrites).toBe(1);

    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 24.9 });
    expect(onFootCraftDistEl.textContent).toBe('CRAFT 24.9M');
    expect(hiddenWrites).toBe(1);
    expect(textWrites).toBe(2);

    // Moving >= 25 hides chip without touching textContent.
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 25.0 });
    expect(onFootCraftDistEl.hidden).toBe(true);
    expect(hiddenWrites).toBe(2);
    expect(textWrites).toBe(2);

    // Exiting on-foot mode hides chip when it was visible.
    hud.updateOnFootHud({ mode: 'on_foot', parkedCraftDistM: 8.6 });
    expect(onFootCraftDistEl.hidden).toBe(false);
    hud.updateOnFootHud(null);
    expect(onFootCraftDistEl.hidden).toBe(true);
  });
});
