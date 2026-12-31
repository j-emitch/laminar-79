import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightHud } from '../src/render/hud';

const REPO_ROOT = path.resolve(__dirname, '..');

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly sync?: () => void) {}
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
    this.sync?.();
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
    this.sync?.();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this.sync?.();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  setFromString(v: string): void {
    this.set.clear();
    for (const tok of v.split(/\s+/)) if (tok) this.set.add(tok);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
}

class FakeElement {
  hidden = false;
  textContent = '';
  innerHTML = '';
  dataset: Record<string, string> = {};
  private _className = '';
  readonly classList: FakeClassList;
  readonly style: Record<string, unknown> = {
    display: '',
    color: '',
    background: '',
    borderColor: '',
    boxShadow: '',
    opacity: '',
    transform: '',
    width: '',
    setProperty(k: string, v: string) {
      this[k] = v;
    },
    removeProperty(k: string) {
      delete this[k];
    },
  };
  constructor(readonly tagName: string) {
    this.classList = new FakeClassList(() => {
      this._className = this.classList.toString();
    });
  }
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    this.classList.setFromString(v);
  }
  setAttribute(): void {}
  getAttribute(): string | null {
    return null;
  }
  appendChild<T>(child: T): T {
    return child;
  }
  append(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(_sel: string): FakeElement | null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
}

function createStubHudRoot() {
  const elements = new Map<string, FakeElement>();
  const makeEl = (tag = 'div'): FakeElement => {
    const el = new FakeElement(tag);
    el.querySelector = (sel: string): FakeElement => {
      let found = elements.get(sel);
      if (!found) {
        found = makeEl('div');
        elements.set(sel, found);
      }
      return found;
    };
    return el;
  };
  const root = makeEl('div');
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag),
  });
  return { root, elements };
}

interface MainTailArgs {
  nearest: {
    found: boolean;
    canInteract: boolean;
    distM: number;
    promptLabel: string;
    actionVerb: string;
    holdProgress?: number;
    progress?: number;
    requiredTool?: string;
    requiredToolMissing?: boolean;
    requiredToolHint?: string;
    item?: {
      category?: string;
      kind?: string;
      label?: string;
      interactRadius?: number;
      requiresTool?: string;
    } | null;
  };
  ofs: {
    waterHeight: number;
    swimming: boolean;
    wading: boolean;
    groundHeight: number;
    grounded: boolean;
    pos: { x: number; y: number; z: number };
    vel: { x: number; y: number; z: number };
    stamina: number;
    activeTool: string;
  };
  camY: number;
  dt: number;
  simTime: number;
  paused: boolean;
  visorTel?: Record<string, unknown>;
}

function extractMainOnFootTailFn(): (
  this: Record<string, unknown>,
  dt: number
) => void {
  const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
  const methodStart = mainSrc.indexOf('private updateOnFootFrame(');
  expect(methodStart).toBeGreaterThan(-1);
  const start = mainSrc.indexOf('const nearest = this.sim.getNearestInteractable();', methodStart);
  expect(start).toBeGreaterThan(methodStart);
  const endMarker = 'this.hud.updateOnFootHud?.(hudOut);';
  const end = mainSrc.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  const body = `function runOnFootTail(dt: number, ofs: any, visorTel: any, toolOut: any): void {\n${mainSrc.slice(start, end + endMarker.length)}\n}`;
  const transpiled = ts.transpileModule(body, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function('getRequiredToolHint', `${transpiled}\nreturn runOnFootTail;`)(
    (tool: string) => (tool === 'none' ? '' : `[EQUIP ${tool.toUpperCase()}]`)
  ) as (this: Record<string, unknown>, dt: number) => void;
}

function runMainTail(
  fn: (this: Record<string, unknown>, dt: number, ofs: unknown, visorTel: unknown, toolOut: unknown) => void,
  state: Record<string, unknown>,
  args: MainTailArgs
) {
  const sim = state.sim as Record<string, unknown>;
  sim.simTime = args.simTime;
  sim.getNearestInteractable = () => args.nearest;
  state.paused = args.paused;
  (state.onFootCamPosScratch as { y: number }).y = args.camY;
  const visorTel = {
    speedMps: 0,
    flowMeter: 0,
    flowSpeed: 0,
    chainRank: 'C',
    chainTimer: 0,
    parkourVerb: 'none',
    verbLabel: '',
    stamina: args.ofs.stamina,
    heatLoad: 0,
    frostLoad: 0,
    surfaceKind: 'ice',
    wading: args.ofs.wading,
    swimming: args.ofs.swimming,
    hydroSkipping: false,
    wallRunSide: 0,
    activeTool: args.ofs.activeTool,
    ...(args.visorTel ?? {}),
  };
  const toolOut = {
    activePrompt: '',
    scannerPulseAlpha: 0,
    rangefinderHasLock: false,
    rangefinderDistM: 0,
    rangefinderTargetLabel: '',
  };
  fn.call(state, args.dt, args.ofs, visorTel, toolOut);
  return state.onFootHudScratch as Record<string, unknown>;
}

function makeMainTailState(hud: FlightHud) {
  return {
    sim: {
      simTime: 0,
      encounter: { hudDisabledPureFlow: false },
      getNearestInteractable: () => ({ found: false, canInteract: false, distM: Infinity }),
      canMantleThinIce: () => false,
      getScannerOutput: () => null,
      getWrongModeHint: () => '',
      getParkedCraftPos: () => ({ x: 999, y: 0, z: 999 }),
    },
    audio: {
      playCockpitFoley: vi.fn(),
    },
    transmitRadioBark: vi.fn(),
    hud,
    paused: false,
    onFootBreathHoldSec: 0,
    lastLowO2WarnTime: -10,
    onFootCamPosScratch: { x: 0, y: 0, z: 0 },
    onFootHudScratch: {} as Record<string, unknown>,
    nonAircraftCameraMode: 'chase',
    onFootFirstPerson: false,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Round 20 HUD & Main D9/D3 fixes', () => {
  it('[P2][D9] keeps colliding markers at or below heroBottom in renderTargetMarkers step 6 and corner-clamped fallback', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const internal = hud as unknown as {
      lastAlertTopPct: number;
      lastDirVis: boolean;
      lastDirStage: string;
      lastDirSuppressed: boolean;
      markerDescriptors: Array<{
        x: number;
        y: number;
        halfW: number;
        topExtent: number;
        botExtent: number;
      }>;
      markerPool: Array<{
        visible: boolean;
        rootEl: FakeElement;
        transformStr: string;
      }>;
      isAlertStackVisible: () => boolean;
      renderTargetMarkers: (
        sim: unknown,
        renderer: unknown,
        player: unknown,
        crew: boolean
      ) => void;
    };

    internal.isAlertStackVisible = () => false;
    internal.lastDirVis = true;
    internal.lastDirStage = 'hero';
    internal.lastDirSuppressed = false;
    internal.lastAlertTopPct = 31.0;

    // Two identical-position markers inside hero X band [256..1024] and clear of center boresight [522..758]
    const b1 = {
      name: 'CASTOR',
      pos: { x: 100, y: 0, z: 500 },
      radius: 120,
      surfaceGravity: 0.4,
      mu: 1000,
      periapsisShellRadius: 240,
      hillRadius: 2000,
    };
    const b2 = {
      name: 'POLLUX',
      pos: { x: 101, y: 0, z: 500 },
      radius: 120,
      surfaceGravity: 0.4,
      mu: 1000,
      periapsisShellRadius: 240,
      hillRadius: 2000,
    };
    const sim = {
      encounter: { hudDisabledPureFlow: false, calibrationRings: [] },
      getEnemies: () => [],
      getPlayer: () => ({ flight: { chorus: false } }),
      gravity: { bodies: [b1, b2] },
    };
    const renderer = {
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: (p: { x: number }) => ({
        inFront: true,
        x: p.x === 100 ? 420 : 422,
        y: 260,
      }),
    };
    const player = {
      id: 'p1',
      pos: { x: 0, y: 0, z: 0 },
      lockedTargetId: null,
      lockProgress: 0,
    };

    internal.renderTargetMarkers(sim, renderer, player, false);

    const heroBottom = Math.max(346, Math.round(720 * ((31.0 + 17.5) / 100)));
    expect(heroBottom).toBe(349);
    const alertLeft = 1280 * 0.2;
    const alertRight = 1280 * 0.8;

    for (let i = 0; i < 2; i++) {
      const d = internal.markerDescriptors[i];
      const inHeroX = d.x + d.halfW > alertLeft && d.x - d.halfW < alertRight;
      if (inHeroX) {
        expect(d.y - d.topExtent).toBeGreaterThanOrEqual(heroBottom);
      }
      expect(internal.markerPool[i].visible).toBe(true);
    }
    const clearPair = () => {
      const [a, b] = internal.markerDescriptors;
      expect(
        Math.abs(a.x - b.x) >= a.halfW + b.halfW ||
        a.y - a.topExtent >= b.y + b.botExtent ||
        b.y - b.topExtent >= a.y + a.botExtent
      ).toBe(true);
    };
    clearPair();
    // Also exercise a shared bearing on the right with a two-line close-pass cue.
    b2.periapsisShellRadius = 640;
    renderer.projectWorldToScreen = () => ({ inFront: true, x: 884, y: 360 });
    internal.renderTargetMarkers(sim, renderer, player, false);
    clearPair();
    for (let i = 0; i < 2; i++) {
      const d = internal.markerDescriptors[i];
      expect(internal.markerPool[i].visible).toBe(true);
      expect(d.y - d.topExtent).toBeGreaterThanOrEqual(heroBottom);
      expect(d.x).toBeGreaterThan(640);
    }

    // Verify source uses unified getAlertFloorBaseY and clamps the corner-clamped fallback to [floorY, maxEdgeY]
    const hudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/hud.ts'), 'utf8');
    expect(hudSrc).toContain('Math.max(346, Math.round(h * ((this.lastAlertTopPct + 17.5) / 100)))');
    expect(hudSrc).toContain('Math.max(258, Math.round(h * ((this.lastAlertTopPct + 5.5) / 100)))');
    expect(hudSrc).not.toContain('Math.max(286,');
    expect(hudSrc).not.toContain('Math.max(242,');
    expect(hudSrc).toContain('b.y = clamp(dy < 0 ? upY : downY, floorY, maxEdgeY);');
  });

  it('[P2][D3] gates thin-ice hazard pill to patch contact or active fracture and hides [E] keycap', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const runTail = extractMainOnFootTailFn() as (
      this: Record<string, unknown>,
      dt: number,
      ofs: unknown,
      visorTel: unknown,
      toolOut: unknown
    ) => void;
    const state = makeMainTailState(hud);
    const interactEl = elements.get('#hud-onfoot-interact')!;
    const interactKeyEl = elements.get('#hud-onfoot-interact-key')!;
    const interactTextEl = elements.get('#hud-onfoot-interact-text')!;
    interactEl.hidden = true;

    const baseOfs = {
      waterHeight: -1000,
      swimming: false,
      wading: false,
      groundHeight: 0,
      grounded: true,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      stamina: 1,
      activeTool: 'none',
    };

    // Off-patch (8.9m..14m) with 0% fracture: must NOT flash THIN ICE · FRACTURE 0%
    for (const distM of [8.9, 11.2, 14.0]) {
      const hudOut = runMainTail(runTail, state, {
        nearest: {
          found: true,
          canInteract: false,
          distM,
          promptLabel: 'THIN ICE',
          actionVerb: '',
          holdProgress: 0,
          progress: 0,
          item: { category: 'hazard', label: 'Thin Ice Patch', interactRadius: 8.5 },
        },
        ofs: baseOfs,
        camY: 1.6,
        dt: 0.016,
        simTime: 1,
        paused: false,
      });
      expect(hudOut.interactCategory).toBeUndefined();
      expect(hudOut.interactPrompt).toBe('');
      expect(interactEl.hidden).toBe(true);
      expect(interactTextEl.textContent).toBe('');
    }

    // Default interactRadius fallback (8.5 + 0.34 = 8.84): 8.85 hidden, 8.84 shown
    runMainTail(runTail, state, {
      nearest: {
        found: true,
        canInteract: false,
        distM: 8.85,
        promptLabel: 'THIN ICE',
        actionVerb: '',
        holdProgress: 0,
        item: { category: 'hazard', label: 'Thin Ice Patch' },
      },
      ofs: baseOfs,
      camY: 1.6,
      dt: 0.016,
      simTime: 2,
      paused: false,
    });
    expect(interactEl.hidden).toBe(true);

    // Stepping on patch with active fracture shows THIN ICE · FRACTURE 19% with [E] keycap hidden
    const onPatchOut = runMainTail(runTail, state, {
      nearest: {
        found: true,
        canInteract: false,
        distM: 5.2,
        promptLabel: 'THIN ICE',
        actionVerb: '',
        holdProgress: 0.19,
        progress: 0.19,
        item: { category: 'hazard', label: 'Thin Ice Patch', interactRadius: 8.5 },
      },
      ofs: baseOfs,
      camY: 1.6,
      dt: 0.016,
      simTime: 3,
      paused: false,
    });
    expect(onPatchOut.interactCategory).toBe('hazard');
    expect(interactEl.hidden).toBe(false);
    expect(interactKeyEl.hidden).toBe(true);
    expect(interactTextEl.textContent).toBe('THIN ICE · FRACTURE 19%');

    // Active fracture (>0) keeps pill visible even just outside patch radius
    runMainTail(runTail, state, {
      nearest: {
        found: true,
        canInteract: false,
        distM: 9.4,
        promptLabel: 'THIN ICE',
        actionVerb: '',
        holdProgress: 0.19,
        item: { category: 'hazard', label: 'Thin Ice Patch', interactRadius: 8.5 },
      },
      ofs: baseOfs,
      camY: 1.6,
      dt: 0.016,
      simTime: 4,
      paused: false,
    });
    expect(interactEl.hidden).toBe(false);
    expect(interactKeyEl.hidden).toBe(true);
    expect(interactTextEl.textContent).toBe('THIN ICE · FRACTURE 19%');

    // The sheet overhead bears no load from a swimmer. Offer the action
    // only after reaching the outside edge in a valid climb position.
    for (const atRim of [false, true]) {
      state.sim.canMantleThinIce = () => atRim;
      const out = runMainTail(runTail, state, {
        nearest: {
          found: true, canInteract: false, distM: atRim ? 9.5 : 3,
          promptLabel: 'THIN ICE', actionVerb: '', holdProgress: 0,
          item: { kind: 'thin_ice_patch', category: 'hazard', label: 'Thin Ice Patch', interactRadius: 8.5 },
        },
        ofs: { ...baseOfs, waterHeight: 20, swimming: true, grounded: false, pos: { x: 0, y: atRim ? 19 : 16, z: 0 } },
        camY: atRim ? 21 : 17,
        dt: .016, simTime: atRim ? 6 : 5, paused: false,
      });
      expect(out.interactCategory).toBeUndefined();
      expect(interactEl.hidden).toBe(true);
      expect(out.toolPrompt).toBe(atRim ? 'W + SPACE  MANTLE ICE   ·   C  DIVE' : '');
    }
  });

  it('[P2][D3] applies stamina drain, buoyant ascent assist, and >=2.5s throttled warning only at 0% O2 underwater', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const runTail = extractMainOnFootTailFn() as (
      this: Record<string, unknown>,
      dt: number,
      ofs: unknown,
      visorTel: unknown,
      toolOut: unknown
    ) => void;
    const state = makeMainTailState(hud);
    const barkSpy = state.transmitRadioBark as ReturnType<typeof vi.fn>;
    const foleySpy = (state.audio as { playCockpitFoley: ReturnType<typeof vi.fn> }).playCockpitFoley;

    const ofs = {
      waterHeight: 10,
      swimming: true,
      wading: false,
      groundHeight: 0,
      grounded: false,
      pos: { x: 0, y: 6, z: 0 },
      vel: { x: 0, y: -0.6, z: 0 },
      stamina: 1.0,
      activeTool: 'none',
    };
    const noInteract = {
      found: false,
      canInteract: false,
      distM: Infinity,
      promptLabel: '',
      actionVerb: '',
      item: null,
    };

    // O2 > 0%: zero stamina drain, zero buoyant lift, zero warning cue
    state.onFootBreathHoldSec = 50;
    runMainTail(runTail, state, {
      nearest: noInteract,
      ofs,
      camY: 7.5, // depth = 2.5m > 1.5m
      dt: 0.5,
      simTime: 10.0,
      paused: false,
    });
    expect(state.onFootBreathHoldSec).toBeCloseTo(50.5, 6);
    expect(ofs.stamina).toBe(1.0);
    expect(ofs.vel.y).toBe(-0.6);
    expect(barkSpy).not.toHaveBeenCalled();
    expect(foleySpy).not.toHaveBeenCalled();

    // Reach 0% O2 underwater: drains stamina (dt*0.25), lifts vel.y to 1.8, emits warning cue
    state.onFootBreathHoldSec = 59.9;
    const depletedOut = runMainTail(runTail, state, {
      nearest: noInteract,
      ofs,
      camY: 7.5,
      dt: 0.2,
      simTime: 11.0,
      paused: false,
    });
    expect(state.onFootBreathHoldSec).toBe(60);
    expect(ofs.stamina).toBeCloseTo(0.95, 6);
    expect(depletedOut.stamina).toBeCloseTo(0.95, 6);
    expect(ofs.vel.y).toBe(1.8);
    expect(barkSpy).toHaveBeenCalledTimes(1);
    expect(foleySpy).toHaveBeenCalledTimes(1);
    expect(foleySpy).toHaveBeenCalledWith('cwp_chime');

    // Within 2.5s cooldown: drains stamina and preserves faster ascent, does NOT repeat warning
    ofs.vel.y = 2.4;
    runMainTail(runTail, state, {
      nearest: noInteract,
      ofs,
      camY: 7.5,
      dt: 1.0,
      simTime: 13.4, // +2.4s < 2.5s
      paused: false,
    });
    expect(ofs.stamina).toBeCloseTo(0.7, 6);
    expect(ofs.vel.y).toBe(2.4);
    expect(barkSpy).toHaveBeenCalledTimes(1);
    expect(foleySpy).toHaveBeenCalledTimes(1);

    // Paused tick: no drain, no lift, no warning
    ofs.vel.y = -0.3;
    runMainTail(runTail, state, {
      nearest: noInteract,
      ofs,
      camY: 7.5,
      dt: 1.0,
      simTime: 15.0,
      paused: true,
    });
    expect(ofs.stamina).toBeCloseTo(0.7, 6);
    expect(ofs.vel.y).toBe(-0.3);
    expect(barkSpy).toHaveBeenCalledTimes(1);

    // Unpaused after >= 2.5s cooldown: emits second warning and clamps stamina >= 0
    ofs.stamina = 0.05;
    runMainTail(runTail, state, {
      nearest: noInteract,
      ofs,
      camY: 7.5,
      dt: 1.0,
      simTime: 13.5, // +2.5s >= 2.5s
      paused: false,
    });
    expect(ofs.stamina).toBe(0);
    expect(ofs.vel.y).toBe(1.8);
    expect(barkSpy).toHaveBeenCalledTimes(2);
    expect(foleySpy).toHaveBeenCalledTimes(2);

    // Surfacing (pilot head depth <= 1.5m) resets breath hold and warning cooldown
    runMainTail(runTail, state, {
      nearest: noInteract,
      ofs: { ...ofs, pos: { ...ofs.pos, y: 7.05 } }, // pilotHeadY = 8.6, depth = 1.4m <= 1.5m
      camY: 8.6,
      dt: 0.1,
      simTime: 14.0,
      paused: false,
    });
    expect(state.onFootBreathHoldSec).toBe(0);
    expect(state.lastLowO2WarnTime).toBe(-10);
  });

  it('[P2][D9] keeps idle on-foot [F3] toggle quiet while [6] retains CAMERA // toast', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).not.toContain('JOURNEYMAN CAM //');
    expect(mainSrc).toContain('CAMERA // ${label} ([6] CYCLE · [F3] 1P/3P)');
  });
});
