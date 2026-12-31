import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { FlightHud } from '../src/render/hud';
import {
  buildWorldInteractionsVisual,
  THIN_ICE_FRAG,
} from '../src/render/worldInteractionsVisual';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import type { SimSignals } from '../src/sim/types';
import {
  buildWorldInteractables,
  type WorldInteractableRegistry,
} from '../src/sim/worldInteractions';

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

function createStubHudRoot(): { root: StubHudEl; elements: Map<string, StubHudEl> } {
  const elements = new Map<string, StubHudEl>();
  const makeEl = (tag = 'div'): StubHudEl => {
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
          found = makeEl('div');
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

  const root = makeEl('div');
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag),
  });
  return { root, elements };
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R17 HUD clip/clearance, Mach vapor collar, kinetic streaks & near-shadow fade', () => {
  it('syncs #hud-ladder-clip-rect topY and baseAlertY to dynamic --hud-alert-top for alerts and stage-hero', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals } = createCalibrationSim();
    const craft = sim.getPlayer()!;
    const dossier = createDefaultDossier();
    const clipRect = elements.get('#hud-ladder-clip-rect')!;

    const internal = hud as unknown as {
      lastAlertTopPct: number;
      lastDirVis: boolean;
      lastDirStage: string;
      lastDirCat: string;
      lastDirSuppressed: boolean;
      isAlertStackVisible: () => boolean;
    };

    // Inactive alert band stays at base pitchLadderTop (188px at 720p)
    internal.isAlertStackVisible = () => false;
    internal.lastDirVis = false;
    hud.update(sim, makeFakeRenderer(86), signals, dossier, FAKE_JEV, FIXED_DT);
    expect(Number(clipRect.getAttribute('y'))).toBe(188);

    // Active alert at cruise clips strictly below (lastAlertTopPct + 6.8)%
    internal.isAlertStackVisible = () => true;
    hud.update(sim, makeFakeRenderer(86), signals, dossier, FAKE_JEV, FIXED_DT);
    expect(internal.lastAlertTopPct).toBeGreaterThanOrEqual(31.0);
    expect(Number(clipRect.getAttribute('y'))).toBe(
      Math.round(720 * ((internal.lastAlertTopPct + 6.8) / 100))
    );

    // Boost / Mach shifts --hud-alert-top to 38.2% -> clip rect moves to 45.0% (324px at 720p)
    craft.aero.airspeed = 310;
    craft.aero.boostLevel = 1.0;
    craft.aero.boostActive = true;
    craft.aero.machNumber = 1.02;
    craft.aero.karmanFraction = 0.85;
    hud.update(
      sim,
      makeFakeRenderer(98),
      { ...signals, playerBoostLevel: 1.0, playerLocalG: 0.4 },
      dossier,
      FAKE_JEV,
      FIXED_DT
    );
    hud.update(
      sim,
      makeFakeRenderer(98),
      { ...signals, playerBoostLevel: 1.0, playerLocalG: 0.4 },
      dossier,
      FAKE_JEV,
      FIXED_DT
    );
    expect(internal.lastAlertTopPct).toBe(38.2);
    expect(Number(clipRect.getAttribute('y'))).toBe(Math.round(720 * ((38.2 + 6.8) / 100)));

    // A left-aligned arrival card leaves the central ladder visible.
    internal.isAlertStackVisible = () => false;
    internal.lastDirVis = true;
    internal.lastDirStage = 'hero';
    internal.lastDirCat = 'WORLD ENTRY';
    internal.lastDirSuppressed = false;
    hud.update(sim, makeFakeRenderer(98), signals, dossier, FAKE_JEV, FIXED_DT);
    expect(Number(clipRect.getAttribute('y'))).toBe(188);

    // A centered hero banner alone still keeps the clip below alertClipY.
    internal.lastDirVis = true;
    internal.lastDirStage = 'hero';
    internal.lastDirCat = 'HAZARD';
    internal.lastDirSuppressed = false;
    hud.update(
      sim,
      makeFakeRenderer(98),
      { ...signals, playerBoostLevel: 1.0, playerLocalG: 0.4 },
      dossier,
      FAKE_JEV,
      FIXED_DT
    );
    expect(Number(clipRect.getAttribute('y'))).toBe(Math.round(720 * ((38.2 + 6.8) / 100)));

    const hudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/hud.ts'), 'utf8');
    expect(hudSrc).toContain('Math.max(346, Math.round(h * ((this.lastAlertTopPct + 17.5) / 100)))');
    expect(hudSrc).toContain('Math.max(258, Math.round(h * ((this.lastAlertTopPct + 5.5) / 100)))');
  });

  it('keeps the board sightline clear on both sides of a transfer and restores chase instruments', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const strip = elements.get('#hud-speeder-strip')!;
    const data = {
      cameraMode: 'first_person', surfaceKind: 'water', speedMs: 30,
      clearanceM: 1, boostCharge: 0.9, boostLevel: 0,
    } as const;
    hud.updateSpeederHud({ ...data, mode: 'hoverboard' });
    expect(strip.classList.contains('visor-split')).toBe(true);
    hud.updateSpeederHud({ ...data, mode: 'boarding', transitionActive: true });
    expect(strip.classList.contains('visor-split')).toBe(false);
    hud.updateSpeederHud({ ...data, mode: 'windsurf' });
    expect(strip.classList.contains('visor-split')).toBe(true);
    hud.updateSpeederHud({ ...data, mode: 'windsurf', cameraMode: 'chase' });
    expect(strip.classList.contains('visor-split')).toBe(false);
  });

  it('clears hidden speederCamEl and speederSurfaceEl text and resets caches on hide and on-foot switch', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);

    hud.updateSpeederHud({
      mode: 'hoverboard',
      cameraMode: 'chase',
      speedMs: 24,
      surfaceKind: 'water',
      clearanceM: 1.2,
      boostCharge: 0.8,
      boostLevel: 0.2,
    });
    expect(elements.get('#hud-speeder-cam')!.textContent).toBe('CAM: CHASE');
    expect(elements.get('#hud-speeder-surface')!.textContent).toBe('WATER');

    // Direct hide via updateSpeederHud(null)
    hud.updateSpeederHud(null);
    expect(elements.get('#hud-speeder-cam')!.textContent).toBe('');
    expect(elements.get('#hud-speeder-surface')!.textContent).toBe('');
    expect(elements.get('#hud-speeder-hint')!.textContent).toBe('');

    // Re-entering with identical cam/surface repopulates because caches were reset
    hud.updateSpeederHud({
      mode: 'hoverboard',
      cameraMode: 'chase',
      speedMs: 24,
      surfaceKind: 'water',
      clearanceM: 1.2,
      boostCharge: 0.8,
      boostLevel: 0.2,
    });
    expect(elements.get('#hud-speeder-cam')!.textContent).toBe('CAM: CHASE');
    expect(elements.get('#hud-speeder-surface')!.textContent).toBe('WATER');

    // Switching straight to on-foot also clears hidden cam/surface/hint DOM + caches
    hud.updateOnFootHud({
      mode: 'on_foot',
      speedMps: 5,
      surfaceKind: 'rock',
      activeTool: 'none',
    });
    expect(elements.get('#hud-speeder-cam')!.textContent).toBe('');
    expect(elements.get('#hud-speeder-surface')!.textContent).toBe('');
    expect(elements.get('#hud-speeder-hint')!.textContent).toBe('');
  });

  it('shifts corner strip & hud-top-right to right: max(36px, 3.2%) and boosts side rail contrast', () => {
    const css = fs
      .readFileSync(path.join(REPO_ROOT, 'src/style.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const hudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/hud.ts'), 'utf8');

    const cornerRule = css.match(/^\.corner-micro-strip\s*\{([^}]*)\}/m);
    const topRightRule = css.match(/^\.hud-top-right\s*\{([^}]*)\}/m);
    expect(cornerRule?.[1]).toContain('right: max(36px, 3.2%);');
    expect(topRightRule?.[1]).toContain('right: max(36px, 3.2%);');
    expect(hudSrc).toContain('const topRightPadX = Math.max(36, w * 0.032);');

    const leftTape = [...css.matchAll(/^\.hud-left-tape\s*\{([^}]*)\}/gm)].map((m) => m[1]).join('\n');
    const rightTape = [...css.matchAll(/^\.hud-right-tape\s*\{([^}]*)\}/gm)].map((m) => m[1]).join('\n');
    expect(leftTape).toContain('border-right: 1.25px solid rgba(104, 255, 228, 0.74) !important;');
    expect(rightTape).toContain('border-left: 1.25px solid rgba(104, 255, 228, 0.74) !important;');

    const trimTrack = css.match(/^\.tape-trim-track\s*\{([^}]*)\}/m);
    expect(trimTrack?.[1]).toContain('rgba(104, 255, 228, 0.62)');
    expect(trimTrack?.[1]).toContain('rgba(0, 0, 0, 0.82)');
  });

  it('brightens Mach vapor collar shadowCore to luminous white-cyan while preserving NormalBlending and alpha cap', () => {
    const aero = new AeroVisualsSystem();
    try {
      let coneMat: THREE.ShaderMaterial | null = null;
      aero.machConeGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh)) {
          coneMat = obj.material as THREE.ShaderMaterial;
        }
      });
      expect(coneMat).not.toBeNull();
      expect(coneMat!.blending).toBe(THREE.NormalBlending);
      expect(coneMat!.fragmentShader).toContain(
        'vec3 shadowCore = mix(vec3(0.62, 0.86, 0.98), uSunTint * 0.92, 0.10);'
      );
      expect(coneMat!.fragmentShader).toContain(
        'vec3 shockLip = mix(vec3(0.88, 0.98, 1.0), uShockTint, 0.48 + 0.20 * lipCore + 0.14 * lipRimEdge);'
      );
      expect(coneMat!.fragmentShader).toContain('clamp(alpha, 0.0, 0.72)');
      expect(coneMat!.fragmentShader).not.toMatch(/#if\s+defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);
    } finally {
      aero.dispose();
    }
  });

  it('calls syncVisorAndStreaksVisibility after aeroVisuals.update when outside aircraft mode', () => {
    const wrSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/worldRenderer.ts'), 'utf8');
    const callIdx = wrSrc.indexOf('this.aeroVisuals.update(');
    expect(callIdx).toBeGreaterThan(-1);
    const tail = wrSrc.slice(callIdx, callIdx + 420);
    expect(tail).toContain('if (!inAircraftAeroMode)');
    expect(tail).toContain('this.syncVisorAndStreaksVisibility();');
  });

  it('forwards uNearShadowCenter/uNearShadowRadius and applies smooth border fades in worldInteractionsVisual', () => {
    expect(THIN_ICE_FRAG).toContain('uniform vec3 uNearShadowCenter;');
    expect(THIN_ICE_FRAG).toContain('uniform float uNearShadowRadius;');
    expect(THIN_ICE_FRAG).toContain('1.0 - smoothstep(0.82, 0.995, maxEdge)');
    expect(THIN_ICE_FRAG).toContain('1.0 - smoothstep(rad * 0.78, rad, distXZ)');
    expect(THIN_ICE_FRAG).not.toMatch(/#if\s+defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);

    const reg = buildWorldInteractables(
      'borealis_fjord',
      () => -8,
      () => 0
    );
    const patch = reg.thinIcePatches[0];
    const solid = reg.items.find((it) => it.kind !== 'thin_ice_patch')!;
    const registry: WorldInteractableRegistry = {
      worldId: 'borealis_fjord',
      items: [patch, solid],
      grappleAnchors: [patch, solid].filter((it) => it.grappleable),
      thinIcePatches: [patch],
    };
    const handle = buildWorldInteractionsVisual(registry, {
      castShadow: true,
      receiveShadow: true,
      enableReflections: false,
    });
    try {
      expect(handle.thinIceMaterial).not.toBeNull();
      const iceUniforms = handle.thinIceMaterial!.uniforms;
      expect(iceUniforms.uNearShadowRadius.value).toBe(0.0);

      const solidMat = handle.solidMesh!.material as THREE.MeshStandardMaterial;
      const stub = {
        uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms) as Record<
          string,
          { value: unknown }
        >,
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        defines: {},
      };
      solidMat.onBeforeCompile(
        stub as unknown as THREE.WebGLProgramParametersWithUniforms,
        {} as THREE.WebGLRenderer
      );
      expect(stub.fragmentShader).toContain('uniform vec3 uNearShadowCenter;');
      expect(stub.fragmentShader).toContain('uniform float uNearShadowRadius;');
      expect(stub.fragmentShader).toContain('1.0 - smoothstep(0.82, 0.995, maxEdge)');
      expect(stub.fragmentShader).toContain('1.0 - smoothstep(rad * 0.78, rad, distXZ)');
      expect(stub.fragmentShader).not.toMatch(/#if\s+defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);

      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
      const mat = new THREE.Matrix4().identity();
      // Numeric tap-count signature leaves radius 0 (no origin culling)
      handle.setNearSunShadow(tex, mat, true, 7);
      expect(iceUniforms.uShadowTapCount.value).toBe(7);
      expect(iceUniforms.uNearShadowRadius.value).toBe(0.0);

      // Object center + radiusM signature populates both center and radius uniforms
      handle.setNearSunShadow(tex, mat, true, { x: 12, y: 3, z: -8 }, 24);
      expect((iceUniforms.uNearShadowCenter.value as THREE.Vector3).toArray()).toEqual([12, 3, -8]);
      expect(iceUniforms.uNearShadowRadius.value).toBe(24);
      expect((stub.uniforms.uNearShadowCenter.value as THREE.Vector3).toArray()).toEqual([12, 3, -8]);
      expect(stub.uniforms.uNearShadowRadius.value).toBe(24);

      tex.dispose();
    } finally {
      handle.dispose();
    }
  });
});
