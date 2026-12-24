import * as fs from 'node:fs';
import * as path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import {
  computeChronosDartKeyframes,
  createChronosDartMount,
} from '../src/boarding/mountChronosDart';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import { EmbodiedPilotRig } from '../src/cockpit/ikHands';
import {
  buildClimateWeatherParticles,
  buildHyperRealTerrain,
  buildHyperRealWater,
  buildInstancedBiomeProps,
  buildVolumetricCloudDeck,
  buildVolumetricGodRays,
  buildWaterfallsAndMist,
  createAtmosphericSkyDome,
} from '../src/render/environmentBuilders';
import { expeditionSky } from '../src/render/expeditionSky';
import { FlightHud, type SpeederHudData } from '../src/render/hud';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { WorldRenderer } from '../src/render/worldRenderer';
import { createAeroModel } from '../src/sim/aero';
import { createAeroelasticWingState, stepAeroelasticWings } from '../src/sim/aeroelastic';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { clamp, vec3, type Quat, type Vec3 } from '../src/sim/math';
import { spawnHarmonicDisc, stepHarmonicDiscs } from '../src/sim/projectiles';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { ScenicLandmarkKind } from '../src/sim/terrain';
import type { AircraftState, CraftTierId, FlowSample, SimSignals } from '../src/sim/types';
import {
  createEmptyBoardingState,
  createEmptySpeederControl,
  type BoardingTransitionState,
} from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';
import { createWindsurfVisual } from '../src/speeders/windsurfModel';
import { getGroundRampsForBiome } from '../src/surface/groundRamps';
import { buildWaveCrestSpraySystem } from '../src/surface/waterWaves';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

// ============================================================================
// Shared Headless Helpers
// ============================================================================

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

function disposeAll(items: Array<{ dispose(): void }>): void {
  const seen = new Set<{ dispose(): void }>();
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      item.dispose();
    }
  }
}

function createMockCanvas2DContext(fillTextLog?: string[]) {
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
    fillText: vi.fn((text: string) => {
      if (fillTextLog) fillTextLog.push(String(text));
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
}

function stubCanvasDocument(fillTextLog?: string[]) {
  const ctx = createMockCanvas2DContext(fillTextLog);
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

class StubClassList {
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

interface StubHudEl {
  tagName: string;
  innerHTML: string;
  textContent: string;
  className: string;
  hidden: boolean;
  dataset: Record<string, string>;
  classList: StubClassList;
  style: Record<string, string> & {
    setProperty(k: string, v: string): void;
    removeProperty(k: string): void;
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
    const style = styleObj as unknown as StubHudEl['style'];
    const el: StubHudEl = {
      tagName: tag.toUpperCase(),
      innerHTML: '',
      textContent: '',
      className: '',
      hidden: false,
      dataset: {},
      classList: new StubClassList(),
      style,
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

function collectStaticCanvasTextureUuids(
  root: THREE.Object3D,
  excludeTex?: THREE.Texture | null
): Set<string> {
  const uuids = new Set<string>();
  const addTex = (tex: unknown) => {
    if (tex instanceof THREE.CanvasTexture && tex !== excludeTex) {
      uuids.add(tex.uuid);
    }
  };
  root.traverse((obj) => {
    const rawMat = (obj as { material?: unknown }).material;
    const mats = Array.isArray(rawMat) ? rawMat : rawMat ? [rawMat] : [];
    for (const m of mats) {
      if (m instanceof THREE.ShaderMaterial) {
        for (const u of Object.values(m.uniforms)) {
          addTex(u?.value);
        }
      } else if (m instanceof THREE.Material) {
        const rec = m as unknown as Record<string, unknown>;
        for (const key of ['map', 'emissiveMap', 'roughnessMap', 'bumpMap', 'normalMap', 'metalnessMap', 'alphaMap']) {
          addTex(rec[key]);
        }
      }
    }
  });
  return uuids;
}

function disposeCockpitLikeRenderer(cockpit: ReturnType<typeof buildCockpitForTier>): void {
  const fakeRenderer = { cockpitSunLight: null as THREE.DirectionalLight | null };
  (WorldRenderer.prototype as unknown as {
    disposeCockpit(c: ReturnType<typeof buildCockpitForTier>): void;
  }).disposeCockpit.call(fakeRenderer, cockpit);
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

function findInvertedSmoothsteps(src: string, label: string): string[] {
  const out: string[] = [];
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const re = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    if (Number(m[1]) >= Number(m[2])) {
      out.push(`${label}: smoothstep(${m[1]}, ${m[2]}, ...)`);
    }
  }
  return out;
}

function countDrawables(root: THREE.Object3D): {
  regularMeshes: number;
  instancedMeshes: number;
  total: number;
  shadowCasters: number;
} {
  let regularMeshes = 0;
  let instancedMeshes = 0;
  let shadowCasters = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      instancedMeshes += 1;
      if (obj.castShadow) shadowCasters += 1;
    } else if (obj instanceof THREE.Mesh) {
      regularMeshes += 1;
      if (obj.castShadow) shadowCasters += 1;
    }
  });
  return {
    regularMeshes,
    instancedMeshes,
    total: regularMeshes + instancedMeshes,
    shadowCasters,
  };
}

function createBaseSpeederHudData(overrides: Partial<SpeederHudData> = {}): SpeederHudData {
  return {
    mode: 'hoverboard',
    speedMs: 18,
    surfaceKind: 'water',
    clearanceM: 0.72,
    boostCharge: 0.8,
    boostLevel: 0,
    carveAngleRad: 0,
    cameraMode: 'chase',
    transitionActive: false,
    transitionLabel: '',
    transitionProgress: 0,
    ...overrides,
  };
}

function makeFlowSample(overrides: Partial<FlowSample> = {}): FlowSample {
  return {
    velocity: vec3(0, 0, 0),
    density: 1.225,
    turbulence: 0,
    shearProximity: 0,
    shearDeltaU: 0,
    thermalUpdraft: 0,
    wakeUpwash: 0,
    wakeCoreHazard: 0,
    wakeOwnerId: null,
    terrainAgl: 500,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ============================================================================
// 1. R9 Blocking — Real disposeCockpit() Light Disposal
// ============================================================================

describe('R9 real disposeCockpit() light disposal', () => {
  it('runs sunBounceLight.dispose(), shadow.dispose(), and shadow.map.dispose() once per switch across all 4 tiers', () => {
    stubCanvasDocument();
    const realDisposeCockpit = (WorldRenderer.prototype as unknown as {
      disposeCockpit(cockpit: ReturnType<typeof buildCockpitForTier>): void;
    }).disposeCockpit;
    expect(typeof realDisposeCockpit).toBe('function');

    for (const tier of CRAFT_TIER_IDS) {
      const cockpit = buildCockpitForTier(tier);
      const shadowLights: THREE.DirectionalLight[] = [];
      cockpit.root.traverse((obj) => {
        if (obj instanceof THREE.DirectionalLight && obj.castShadow) {
          shadowLights.push(obj);
        }
      });
      expect(shadowLights.length, `${tier} must own shadow-casting sunBounceLight`).toBeGreaterThanOrEqual(1);

      const sunBounceLight = shadowLights[0];
      const mockMapDispose = vi.fn();
      sunBounceLight.shadow.map = { dispose: mockMapDispose } as unknown as THREE.WebGLRenderTarget;

      const lightDisposeSpy = vi.spyOn(sunBounceLight, 'dispose');
      const shadowDisposeSpy = vi.spyOn(sunBounceLight.shadow, 'dispose');

      const fakeRenderer = { cockpitSunLight: sunBounceLight as THREE.DirectionalLight | null };
      realDisposeCockpit.call(fakeRenderer, cockpit);

      expect(lightDisposeSpy, `${tier} sunBounceLight.dispose`).toHaveBeenCalledTimes(1);
      expect(shadowDisposeSpy, `${tier} shadow.dispose`).toHaveBeenCalledTimes(1);
      expect(mockMapDispose, `${tier} shadow.map.dispose`).toHaveBeenCalledTimes(1);
      expect(fakeRenderer.cockpitSunLight, `${tier} clears cockpitSunLight`).toBeNull();
    }
  });
});

// ============================================================================
// 2. R9 Cockpit Drawables, Shadow Casters, PilotRig, CWP & Static Tex Cache
// ============================================================================

describe('R9 cockpit drawable, shadow, pilot, CWP & static CanvasTexture budgets', () => {
  it('enforces <= 145 drawables, <= 24 shadow casters, <= 36 EmbodiedPilotRig drawables, CWP >= 0.08, and 0 pass-2 static CanvasTexture delta across all 4 tiers', () => {
    stubCanvasDocument();

    // Standalone EmbodiedPilotRig drawable budget check
    const standaloneRig = new EmbodiedPilotRig();
    const standaloneStats = countDrawables(standaloneRig.group);
    expect(standaloneStats.total, 'standalone EmbodiedPilotRig drawables').toBeLessThanOrEqual(36);
    standaloneRig.dispose();

    for (const tier of CRAFT_TIER_IDS) {
      // Pass 1: warm static CanvasTexture caches and capture baseline static CanvasTexture UUIDs
      const pass1 = buildCockpitForTier(tier);
      const pass1StaticTex = collectStaticCanvasTextureUuids(pass1.root, pass1.crt.texture);
      expect(pass1StaticTex.size, `${tier} pass-1 static CanvasTextures`).toBeGreaterThan(0);
      disposeCockpitLikeRenderer(pass1);

      // Pass 2: verify steady-state static CanvasTexture cache reuse + budgets
      const pass2 = buildCockpitForTier(tier);
      const pass2Stats = countDrawables(pass2.root);
      expect(pass2Stats.total, `${tier} total drawables`).toBeLessThanOrEqual(145);
      expect(pass2Stats.shadowCasters, `${tier} shadow casters`).toBeLessThanOrEqual(24);

      const pilotStats = countDrawables(pass2.pilotRig.group);
      expect(pilotStats.total, `${tier} pilotRig drawables`).toBeLessThanOrEqual(36);

      // Verify zero new static CanvasTextures created on pass 2
      const pass2StaticTex = collectStaticCanvasTextureUuids(pass2.root, pass2.crt.texture);
      const newStaticTex = [...pass2StaticTex].filter((uuid) => !pass1StaticTex.has(uuid));
      expect(newStaticTex.length, `${tier} pass-2 static CanvasTexture delta`).toBe(0);

      // Verify inactive CWP legend floor >= 0.08 (both initial shader uLevels and after inactive update)
      const { signals, craft } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 320, 0),
        vel: vec3(0, 0, -45),
      });
      craft.aero.icingFactor = 0;
      craft.aero.frostOnGlass = 0;
      craft.aero.pitotIcingFactor = 0;
      craft.aero.soarBoostPulse = 0;
      craft.aero.groundEffectFactor = 0;
      craft.aero.seaSprayOnGlass = 0;
      craft.aero.venturiBoost = 0;
      craft.aero.ridgeLift = 0;
      craft.aero.slingshotPulse = 0;
      craft.aero.gravityWellPull = 0;
      const calmSignals: SimSignals = {
        ...signals,
        icingFactor: 0,
        frostOnGlass: 0,
        playerSoarPulse: 0,
        playerGroundEffect: 0,
        seaSprayOnGlass: 0,
        playerVenturiBoost: 0,
        playerRidgeLift: 0,
        playerSlingshotPulse: 0,
        playerGravityPull: 0,
        recentSlingshot: false,
      };
      pass2.update(craft, calmSignals, 0.016);

      let foundCwpLevels = false;
      pass2.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.ShaderMaterial && Array.isArray(m.uniforms.uLevels?.value)) {
            foundCwpLevels = true;
            const levels = m.uniforms.uLevels.value as number[];
            expect(levels.length, `${tier} CWP uLevels count`).toBeGreaterThanOrEqual(8);
            for (let i = 0; i < levels.length; i++) {
              expect(levels[i], `${tier} inactive CWP uLevels[${i}]`).toBeGreaterThanOrEqual(0.08);
            }
          }
        }
      });
      expect(foundCwpLevels, `${tier} CWP shader uLevels found`).toBe(true);

      disposeCockpitLikeRenderer(pass2);
    }
  });
});

// ============================================================================
// 3. R3 70-POI RegionTerrain(extended = true) & Overlap Invariants
// ============================================================================

describe('R3 70-POI RegionTerrain(extended = true) & overlap invariants', () => {
  it('verifies all 70 POIs, ocean rigs >= 8m deep & 0 burial, 5 outer POIs < 6m burial, and >= 90m Gaia/Sahara separations', () => {
    const DRY_KINDS = new Set<ScenicLandmarkKind>([
      'observatory_dome',
      'solar_array',
      'volcano_vent',
    ]);
    const FIXED_OUTER_IDS = new Set([
      'borealis_observatory_outer_e',
      'vulcan_outer_solar_e',
      'aurelia_solar_outer_w',
      'vulcan_outer_vent_nw',
      'calypso_volcano_vent_outer_w',
    ]);

    let totalPois = 0;
    let oceanRigCount = 0;
    const outerSeen = new Set<string>();
    let gaiaSolar: Vec3 | null = null;
    let gaiaArch: Vec3 | null = null;
    let saharaSolar: Vec3 | null = null;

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
          expect(dryM, `${world}/${poi.id} dryM`).toBeGreaterThan(0);
        }

        if (poi.kind === 'ocean_rig') {
          oceanRigCount += 1;
          const depth = wl - hRT;
          const burial = Math.max(0, hRT - poi.pos.y);
          expect(depth, `${world}/${poi.id} ocean rig depth`).toBeGreaterThanOrEqual(8);
          expect(burial, `${world}/${poi.id} ocean rig burial`).toBe(0);
        }

        if (FIXED_OUTER_IDS.has(poi.id)) {
          outerSeen.add(poi.id);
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
          expect(maxRise, `${world}/${poi.id} burial`).toBeLessThan(6.0);
        }

        if (poi.id === 'gaia_solar_array_east') gaiaSolar = poi.pos;
        if (poi.id === 'gaia_desert_arch_east') gaiaArch = poi.pos;
        if (poi.id === 'sahara_solar_array_1') saharaSolar = poi.pos;
      }
    }

    expect(totalPois).toBe(70);
    expect(oceanRigCount).toBeGreaterThan(0);
    expect(outerSeen.size).toBe(5);

    expect(gaiaSolar).not.toBeNull();
    expect(gaiaArch).not.toBeNull();
    const gaiaSep = Math.hypot(gaiaSolar!.x - gaiaArch!.x, gaiaSolar!.z - gaiaArch!.z);
    expect(gaiaSep, 'gaia_solar_array_east / gaia_desert_arch_east separation').toBeGreaterThanOrEqual(90);

    const saharaPlaya = getGroundRampsForBiome('hyperion_trench').find(
      (r) => r.id === 'sahara_table_playa_s'
    );
    expect(saharaPlaya).toBeDefined();
    expect(saharaSolar).not.toBeNull();
    const saharaSep = Math.hypot(
      saharaPlaya!.x - saharaSolar!.x,
      saharaPlaya!.z - saharaSolar!.z
    );
    expect(saharaSep, 'sahara_table_playa_s / sahara_solar_array_1 separation').toBeGreaterThanOrEqual(90);
  });
});

// ============================================================================
// 4. R3/R9 Orion Snowline, Ocean Nyquist Attenuation & GLSL Hygiene
// ============================================================================

describe('R3/R9 Orion snowline, ocean Nyquist attenuation & GLSL hygiene', () => {
  it('gates polarSnowShift by uTwilightSlateFactor, attenuates ocean Gerstner waves by uMeshCenterXZ, and wires scenicLandmarks twilight/magma/ember haze', () => {
    const sampleWorlds = [
      'roche_slingshot',
      'borealis_fjord',
      'twin_mirrors',
      'vulcan_caldera',
    ] as const;

    let checkedTwilightLandmarks = 0;
    let checkedNonTwilightLandmarks = 0;
    let checkedMagma = 0;
    let checkedEmber = 0;

    for (const world of sampleWorlds) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const disposables: Array<{ dispose(): void }> = [];

      const tHandle = buildHyperRealTerrain(terrain, enc.climateConfig, disposables);
      const expectedTwilight = enc.terrainConfig.biome === 'orion_ridge' ? 1.0 : 0.0;
      expect(tHandle.uniforms.uTwilightSlateFactor.value, `${world} terrain uTwilightSlateFactor`).toBe(
        expectedTwilight
      );
      expect(tHandle.uniforms.uMeshCenterXZ.value, `${world} terrain uMeshCenterXZ`).toBeInstanceOf(
        THREE.Vector2
      );
      tHandle.uniforms.uMeshCenterXZ.value.set(123, -456);
      expect(tHandle.uniforms.uMeshCenterXZ.value.x).toBe(123);
      expect(tHandle.uniforms.uMeshCenterXZ.value.y).toBe(-456);

      const tMat = tHandle.mesh.material as THREE.ShaderMaterial;
      expect(tMat.fragmentShader, `${world} terrain gates polarSnowShift`).toContain('polarSnowShift');
      expect(tMat.fragmentShader, `${world} terrain uses uTwilightSlateFactor`).toContain(
        'uTwilightSlateFactor'
      );
      expect(tMat.fragmentShader, `${world} terrain computes baseSnowLine`).toContain('baseSnowLine');
      expect(findDeadGlslUniforms(tMat), `${world} terrain dead uniforms`).toEqual([]);
      expect(findInvertedSmoothsteps(tMat.fragmentShader, `${world}:terrain:frag`)).toEqual([]);

      const wHandle = buildHyperRealWater(terrain, enc.climateConfig, disposables);
      if (wHandle) {
        const wMat = wHandle.mesh.material as THREE.ShaderMaterial;
        expect(wMat.uniforms.uMeshCenterXZ.value, `${world} water uMeshCenterXZ`).toBeInstanceOf(
          THREE.Vector2
        );
        expect(wMat.vertexShader, `${world} water attenuates waves by uMeshCenterXZ`).toContain(
          'uMeshCenterXZ'
        );
        expect(wMat.vertexShader, `${world} water computes meshDist attenuation`).toContain('meshDist');
        expect(findDeadGlslUniforms(wMat), `${world} water dead uniforms`).toEqual([]);
        expect(findInvertedSmoothsteps(wMat.vertexShader, `${world}:water:vert`)).toEqual([]);
      }

      const landmarks = terrain.placeLandmarksForBiome();
      const lmHandle = buildScenicLandmarksAndLife(
        landmarks,
        terrain,
        enc.climateConfig,
        disposables
      );
      if (lmHandle) {
        lmHandle.group.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh)) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!(mat instanceof THREE.ShaderMaterial)) continue;
            if ('uTwilightIce' in mat.uniforms) {
              expect(
                mat.uniforms.uTwilightIce.value,
                `${world} landmark uTwilightIce`
              ).toBe(expectedTwilight);
              expect(mat.fragmentShader).toContain('uTwilightIce');
              if (expectedTwilight === 1.0) checkedTwilightLandmarks += 1;
              else checkedNonTwilightLandmarks += 1;
            }
            if ('uEmberBoost' in mat.uniforms) {
              checkedMagma += 1;
              expect(mat.fragmentShader).toContain('applyLandmarkAerialHaze(');
              expect(findDeadGlslUniforms(mat), `${world} magma dead uniforms`).toEqual([]);
            }
            if ('uThroatR' in mat.uniforms && 'uBaseY' in mat.uniforms) {
              checkedEmber += 1;
              expect(mat.uniforms.uHazeDensity).toBeDefined();
              expect(mat.uniforms.uValleyBaseY).toBeDefined();
              expect(mat.uniforms.uDustFactor).toBeDefined();
              expect(mat.fragmentShader).toContain('hazeVis');
              expect(findDeadGlslUniforms(mat), `${world} ember dead uniforms`).toEqual([]);
            }
          }
        });
      }

      disposeAll(disposables);
    }

    expect(checkedTwilightLandmarks, 'orion_ridge uTwilightIce materials').toBeGreaterThan(0);
    expect(checkedNonTwilightLandmarks, 'non-twilight uTwilightIce materials').toBeGreaterThan(0);
    expect(checkedMagma, 'vulcan_caldera magma shaders').toBeGreaterThan(0);
    expect(checkedEmber, 'vulcan_caldera ember shaders').toBeGreaterThan(0);
  }, 20_000);

  it('has 0 dead GLSL uniforms and 0 inverted GLSL smoothstep literals across environmentBuilders, scenicLandmarks, worldRenderer, and expeditionSky', () => {
    const inverted: string[] = [];
    const checkedMats = new Set<THREE.ShaderMaterial>();

    const auditObject = (obj: THREE.Object3D, label: string) => {
      obj.traverse((child) => {
        if (
          !(
            child instanceof THREE.Mesh ||
            child instanceof THREE.Points ||
            child instanceof THREE.Line
          )
        ) {
          return;
        }
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const mat of mats) {
          if (mat instanceof THREE.ShaderMaterial && !checkedMats.has(mat)) {
            checkedMats.add(mat);
            expect(findDeadGlslUniforms(mat), `${label} dead uniforms`).toEqual([]);
            inverted.push(...findInvertedSmoothsteps(mat.vertexShader, `${label}:vert`));
            inverted.push(...findInvertedSmoothsteps(mat.fragmentShader, `${label}:frag`));
          }
        }
      });
    };

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const disposables: Array<{ dispose(): void }> = [];
      const skyDome = createAtmosphericSkyDome(enc.climateConfig);
      auditObject(skyDome.mesh, `skyDome:${world}`);
      skyDome.mesh.geometry.dispose();
      (skyDome.mesh.material as THREE.Material).dispose();

      const tHandle = buildHyperRealTerrain(terrain, enc.climateConfig, disposables);
      auditObject(tHandle.mesh, `terrain:${world}`);
      const wHandle = buildHyperRealWater(terrain, enc.climateConfig, disposables);
      if (wHandle) {
        const wMat = wHandle.mesh.material as THREE.ShaderMaterial;
        expect(wMat.uniforms.uMeshCenterXZ, `${world} water uMeshCenterXZ`).toBeDefined();
        auditObject(wHandle.mesh, `water:${world}`);
      }
      const wfHandle = buildWaterfallsAndMist(
        terrain.placeWaterfallsForBiome(),
        terrain,
        enc.climateConfig,
        disposables
      );
      if (wfHandle) auditObject(wfHandle.group, `waterfalls:${world}`);
      const propsHandle = buildInstancedBiomeProps(
        terrain,
        enc.climateConfig,
        enc.calibrationRings ?? [],
        disposables
      );
      if (propsHandle) {
        for (const m of propsHandle.meshes) auditObject(m, `biomeProps:${world}`);
      }
      const raysHandle = buildVolumetricGodRays(enc.climateConfig, terrain, disposables);
      if (raysHandle) auditObject(raysHandle.mesh, `godRays:${world}`);
      const cloudHandle = buildVolumetricCloudDeck(enc.climateConfig, 1979, disposables);
      if (cloudHandle) {
        auditObject(cloudHandle.mesh, `cloudDeck:${world}`);
        if (cloudHandle.strataMeshes) {
          for (const sm of cloudHandle.strataMeshes) auditObject(sm, `cloudStrata:${world}`);
        }
        if (cloudHandle.godRaysMesh) auditObject(cloudHandle.godRaysMesh, `cloudGodRays:${world}`);
      }
      const weatherHandle = buildClimateWeatherParticles(enc.climateConfig, disposables);
      auditObject(weatherHandle.mesh, `weather:${world}`);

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

    expect(checkedMats.size).toBeGreaterThan(40);
    expect(inverted).toEqual([]);
  }, 20_000);
});

// ============================================================================
// 5. R5 Windsurf Mid-Jibe Deadband & Spray Veil
// ============================================================================

describe('R5 windsurf mid-jibe deadband & spray veil regressions', () => {
  it('holds getSailSide() through the ±0.06 deadband sweep (-0.5 -> +0.04 -> 0 -> -0.04 -> +0.5) with 0 sail impalement and < 0.05m boom grip', () => {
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
    const sailCenter = new THREE.Vector3();
    const pelvisW = new THREE.Vector3();
    const headW = new THREE.Vector3();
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

    // Inspect windsurfVisual.getSailSide() directly via a standalone WindsurfVisual instance
    const wsVis = createWindsurfVisual();
    const sweepVisAngles = [-0.5, 0.04, 0, -0.04, 0.5];
    const visSides: Array<-1 | 1> = [];
    let visT = 0;
    for (const ang of sweepVisAngles) {
      ws.sailAngleRad = ang;
      for (let i = 0; i < 30; i++) {
        visT += 0.05;
        wsVis.update(ws, 0.05, visT);
      }
      visSides.push(wsVis.getSailSide());
    }
    expect(visSides[0], 'initial -0.5 sailSide').toBe(-1);
    expect(visSides[1], '+0.04 stays locked inside deadband').toBe(visSides[0]);
    expect(visSides[2], '0 stays locked inside deadband').toBe(visSides[0]);
    expect(visSides[3], '-0.04 stays locked inside deadband').toBe(visSides[0]);
    expect(visSides[4], '+0.5 flips cleanly').toBe(1);
    wsVis.dispose();

    // Full SpeederScene sweep verifying pelvis & head strictly windward and settled hand->boom < 0.05m
    const boardPivot = scene.root.getObjectByName('windsurf-board-pivot')!;
    const boomAnchor = scene.root.getObjectByName('windsurf-boom-anchor')!;
    const sailMesh = scene.root.getObjectByName('windsurf-mylar-sail')!;
    const pelvis = scene.root.getObjectByName('pilot3d_pelvis')!;
    const head = scene.root.getObjectByName('pilot3d_head')!;
    const handL = scene.root.getObjectByName('pilot3d_hand_l')!;
    const handR = scene.root.getObjectByName('pilot3d_hand_r')!;
    expect(boardPivot).toBeDefined();
    expect(boomAnchor).toBeDefined();
    expect(sailMesh).toBeDefined();
    expect(pelvis).toBeDefined();
    expect(head).toBeDefined();
    expect(handL).toBeDefined();
    expect(handR).toBeDefined();

    const stages = [
      { angle: -0.5, settled: true },
      { angle: 0.04, settled: false },
      { angle: 0, settled: false },
      { angle: -0.04, settled: false },
      { angle: 0.5, settled: true },
    ];
    let simTime = 0;
    for (const stage of stages) {
      ws.sailAngleRad = stage.angle;
      const steps = stage.settled ? 35 : 15;
      for (let i = 0; i < steps; i++) {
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

        scene.root.updateMatrixWorld(true);
        new THREE.Box3().setFromObject(sailMesh).getCenter(sailCenter);
        boardPivot.worldToLocal(sailCenter);
        pelvis.getWorldPosition(pelvisW);
        boardPivot.worldToLocal(pelvisW);
        head.getWorldPosition(headW);
        boardPivot.worldToLocal(headW);

        // Never impale or straddle the sail plane during the sweep
        expect(
          pelvisW.x * headW.x,
          `angle=${stage.angle} step=${i} pelvis & head same windward side`
        ).toBeGreaterThan(0);

        if (stage.settled) {
          // Strictly windward: opposite X side to sail at settled checkpoints
          expect(
            pelvisW.x * sailCenter.x,
            `angle=${stage.angle} step=${i} pelvis windward`
          ).toBeLessThan(0);
          expect(
            headW.x * sailCenter.x,
            `angle=${stage.angle} step=${i} head windward`
          ).toBeLessThan(0);
        } else {
          // Inside ±0.06 deadband: pilot remains locked on +X windward side with clear margin from sail plane
          expect(pelvisW.x, `angle=${stage.angle} step=${i} pelvis locked +X`).toBeGreaterThan(0.15);
          expect(headW.x, `angle=${stage.angle} step=${i} head locked +X`).toBeGreaterThan(0.15);
          expect(
            pelvisW.x - sailCenter.x,
            `angle=${stage.angle} step=${i} pelvis sail clearance`
          ).toBeGreaterThan(0.12);
          expect(
            headW.x - sailCenter.x,
            `angle=${stage.angle} step=${i} head sail clearance`
          ).toBeGreaterThan(0.12);
        }
      }

      if (stage.settled) {
        boomFore.set(0, 0, -0.18);
        boomAft.set(0, 0, 0.18);
        boomAnchor.localToWorld(boomFore);
        boomAnchor.localToWorld(boomAft);
        handL.getWorldPosition(handLW);
        handR.getWorldPosition(handRW);
        expect(distToSegment(handLW, boomFore, boomAft), `angle=${stage.angle} handL->boom`).toBeLessThan(0.05);
        expect(distToSegment(handRW, boomFore, boomAft), `angle=${stage.angle} handR->boom`).toBeLessThan(0.05);
      }
    }

    scene.dispose();
  });

  it('caps waterWaves spray max scale <= 0.35 m and windsurfModel foil spray vy <= 0.85', () => {
    const spray = buildWaveCrestSpraySystem(64);
    for (let i = 0; i < 64; i++) {
      spray.emit(vec3(i * 0.1, 0, 0), vec3(2, 8, 30), 1.0, 0x99f2ff);
    }

    let maxScale = 0;
    const m = new THREE.Matrix4();
    const cx = new THREE.Vector3();
    const cy = new THREE.Vector3();
    const cz = new THREE.Vector3();
    for (let f = 1; f <= 25; f++) {
      spray.update(0.05, f * 0.05);
      for (let i = 0; i < spray.mesh.count; i++) {
        spray.mesh.getMatrixAt(i, m);
        m.extractBasis(cx, cy, cz);
        maxScale = Math.max(maxScale, cx.length(), cy.length(), cz.length());
      }
    }
    expect(spray.mesh.count).toBe(0); // expired cleanly by t = 1.25s (maxAge <= 1.26s)
    expect(maxScale).toBeGreaterThan(0.05);
    expect(maxScale).toBeLessThanOrEqual(0.35 + 1e-6);
    spray.dispose();

    // Runtime check on windsurfModel foil spray vertical velocity vy <= 0.85
    const wsVis = createWindsurfVisual();
    const plume = wsVis.group.getObjectByName('windsurf-spray-plume') as THREE.Points;
    expect(plume).toBeDefined();
    const posAttr = plume.geometry.getAttribute('position') as THREE.BufferAttribute;
    const alphaAttr = plume.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const prevY = new Float32Array(posAttr.count);
    const prevActive = new Uint8Array(posAttr.count);

    const ws = createWindsurfState(vec3(0, 0, 0), 0);
    ws.isOverWater = true;
    ws.foiling = true;
    ws.foilHeightM = 0.7;
    ws.foilDeploy = 1;
    ws.landSkateDeploy = 0;
    ws.vel = vec3(0, 0, -30);
    ws.sprayIntensity = 1;
    ws.airtimeSec = 0;
    ws.active = true;

    const dt = 0.01;
    let measured = 0;
    let maxVy = -Infinity;
    for (let step = 0; step < 40; step++) {
      wsVis.update(ws, dt, step * dt);
      for (let i = 0; i < posAttr.count; i++) {
        const isActive = alphaAttr.getX(i) > 0.001;
        const yNow = posAttr.getY(i);
        if (isActive && prevActive[i]) {
          // Recover initial pre-step vertical velocity of newly/recently active particles
          const vyObserved = (yNow - prevY[i]) / dt + 4.8 * dt;
          if (vyObserved > -2) {
            maxVy = Math.max(maxVy, vyObserved);
            measured += 1;
          }
        }
        prevActive[i] = isActive ? 1 : 0;
        prevY[i] = yNow;
      }
    }
    expect(measured).toBeGreaterThan(20);
    expect(maxVy).toBeLessThanOrEqual(0.85 + 1e-4);
    wsVis.dispose();
  });
});

// ============================================================================
// 6. R6 Pure Flow Speeder HUD, PERFECT Badge, Audio & Chain Escalation
// ============================================================================

describe('R6 Pure Flow speeder HUD, PERFECT badge, headless audio & chain escalation', () => {
  it('toggles .pure-flow-hud-off via setPureFlow and updateSpeederHud, and displays PERFECT badge', () => {
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);

    hud.setPureFlow(true);
    expect(root.classList.contains('pure-flow-hud-off')).toBe(true);
    hud.setPureFlow(false);
    expect(root.classList.contains('pure-flow-hud-off')).toBe(false);

    hud.updateSpeederHud(createBaseSpeederHudData({ pureFlowDisabled: true }));
    expect(root.classList.contains('pure-flow-hud-off')).toBe(true);
    hud.updateSpeederHud(createBaseSpeederHudData({ pureFlowDisabled: false }));
    expect(root.classList.contains('pure-flow-hud-off')).toBe(false);

    // PERFECT badge visible in gold when timingGrade === 'PERFECT'
    hud.updateSpeederHud(
      createBaseSpeederHudData({
        trickLabel: 'CARVE SLINGSHOT',
        trickCombo: 2,
        trickTimer: 1.8,
        timingGrade: 'PERFECT',
      })
    );
    const gradeEl = elements.get('#hud-speeder-trick-grade')!;
    const bannerEl = elements.get('#hud-speeder-trick-banner')!;
    expect(bannerEl.style.display).toBe('flex');
    expect(gradeEl.style.display).toBe('inline-block');
    expect(gradeEl.textContent).toBe('PERFECT');
    expect(gradeEl.style.borderColor).toContain('255,209,102');

    // CLEAN shows cyan badge (display !== 'none')
    hud.updateSpeederHud(
      createBaseSpeederHudData({
        trickLabel: 'CARVE SLINGSHOT',
        trickCombo: 2,
        trickTimer: 1.5,
        timingGrade: 'CLEAN',
      })
    );
    expect(gradeEl.style.display).not.toBe('none');
    expect(gradeEl.textContent).toBe('CLEAN');
    expect(gradeEl.style.borderColor).toContain('56,232,242');

    // Idle/hidden clears grade textContent and hides badge/banner
    hud.updateSpeederHud(
      createBaseSpeederHudData({
        trickLabel: '',
        trickCombo: 0,
        trickTimer: 0,
        timingGrade: '',
      })
    );
    expect(bannerEl.style.display).toBe('none');
    expect(gradeEl.style.display).toBe('none');
    expect(gradeEl.textContent).toBe('');
  });

  it('executes DiscoSynthAudio.playSpeederTrick(2, true) safely headless without throwing', () => {
    const synth = new DiscoSynthAudio();
    expect(() => synth.playSpeederTrick(2, true)).not.toThrow();
    expect(() => synth.playSpeederTrick(5, false)).not.toThrow();
  });

  it('escalates aircraft-to-speeder chainRank 3 -> 4 -> 5 on distinct manual speeder tricks', () => {
    const { sim, craft } = createSimForTier('sol_drifter', 'twin_mirrors');
    const baseSeq = sim.getSkillSequenceState(craft.id);
    expect(baseSeq).toBeDefined();
    sim.restoreSkillSequenceState(craft.id, {
      ...baseSeq!,
      chainRank: 3,
      chainTimer: 4.5,
    });
    expect(sim.getSkillSequenceState(craft.id)?.chainRank).toBe(3);

    sim.setVehicleMode('windsurf');
    const ws = sim.getWindsurfState();
    const wl = sim.climate.config.waterLevel;
    // Open deep water clear of props so both triggers are pure manual tricks (hit === null)
    ws.pos = vec3(-220, wl + 0.72, -120);
    ws.vel = vec3(0, 0, -28);
    ws.isOverWater = true;
    ws.foiling = true;
    ws.foilHeightM = 0.72;
    ws.sailAngleRad = 0.55;
    ws.apparentWindSpeed = 24;
    ws.airtimeSec = 0;

    // Distinct manual trick #1: FOIL JIBE (jibe across zero -> chainRank 3 -> 4)
    const jibeInput = createEmptySpeederControl();
    jibeInput.forward = true;
    jibeInput.right = true;
    let firstFired = false;
    for (let i = 0; i < 40 && !firstFired; i++) {
      if (i === 5) ws.sailAngleRad = -0.55;
      sim.stepSpeeder(jibeInput, 0.05);
      firstFired = ws.trickTriggeredThisTick;
    }
    expect(firstFired, 'first manual windsurf trick fired').toBe(true);
    expect(ws.trickLabel).toBe('FOIL JIBE');
    expect(sim.getSkillSequenceState(craft.id)?.chainRank).toBe(4);

    // Distinct manual trick #2: RAMP AIR off real ground ramp (chainRank 4 -> 5)
    const enc = getEncounterById('twin_mirrors');
    const ramp = getGroundRampsForBiome(enc.terrainConfig.biome)[0];
    expect(ramp).toBeDefined();
    const fx = -Math.sin(ramp.yaw);
    const fz = -Math.cos(ramp.yaw);
    ws.trickTriggeredThisTick = false;
    ws.pos = vec3(
      ramp.x + fx * (-ramp.length * 0.2),
      sim.terrain.heightAt(ramp.x, ramp.z) + 2,
      ramp.z + fz * (-ramp.length * 0.2)
    );
    ws.headingRad = ramp.yaw;
    ws.vel = vec3(fx * 28, 0, fz * 28);
    const rampInput = createEmptySpeederControl();
    rampInput.forward = true;
    let secondFired = false;
    for (let i = 0; i < 120; i++) {
      ws.vel.x = fx * 28;
      ws.vel.z = fz * 28;
      sim.stepSpeeder(rampInput, 0.02);
      if (ws.trickTriggeredThisTick && ws.trickLabel === 'RAMP AIR') {
        secondFired = true;
        break;
      }
    }
    expect(secondFired, 'second distinct manual windsurf trick fired').toBe(true);
    expect(ws.trickLabel).toBe('RAMP AIR');
    expect(sim.getSkillSequenceState(craft.id)?.chainRank).toBe(5);
  });
});

// ============================================================================
// 7. R1/R2/R4/R7/R8 Regressions
// ============================================================================

describe('R1/R2/R4/R7/R8 vacuum physics, drag continuity, CRT/HUD optics, HTML/CSS & Chronos camera', () => {
  it('yields exact 0 aeroelastic flutter in vacuum (q = 0 and q = 0.5 Pa)', () => {
    for (const tier of CRAFT_TIER_IDS) {
      for (const qPa of [0, 0.5]) {
        const state = createAeroelasticWingState();
        stepAeroelasticWings(state, tier, 0, 0, 0, 0, qPa, 1.5, 1 / 120, 2.3);
        expect(state.flutterLeftRad, `${tier} q=${qPa} flutterLeft`).toBe(0);
        expect(state.flutterRightRad, `${tier} q=${qPa} flutterRight`).toBe(0);
      }
    }
  });

  it('yields exact 0 disc entrainmentAcc in vacuum (flow.density === 0)', () => {
    const field = new FlowField();
    vi.spyOn(field, 'sample').mockReturnValue(
      makeFlowSample({
        velocity: vec3(120, 40, -90),
        density: 0,
        turbulence: 1.0,
        shearProximity: 1.0,
      })
    );

    const { craft } = createSimForTier('sol_drifter', 'calibration');
    const disc = spawnHarmonicDisc(craft, false);
    const v0 = { ...disc.vel };
    const dt = 0.05;
    stepHarmonicDiscs([disc], [], field, dt, 1.0);
    // With density = 0 and no gravity field, only constant -2.2 m/s^2 vertical drop applies (zero X/Z wind entrainment!)
    expect(disc.vel.x - v0.x).toBe(0);
    expect(disc.vel.z - v0.z).toBe(0);
    expect(disc.vel.y - v0.y).toBeCloseTo(-2.2 * dt, 10);
  });

  it('yields exact 0 wake roll torque in vacuum for T2, T3, and T4', () => {
    for (const tier of ['velvet_saucer', 'stardust', 'chronos_dart'] as const) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 1800, 0),
        vel: vec3(0, 0, -140),
        quat: { x: 0, y: 0, z: 0, w: 1 },
      });
      craft.omega = vec3(0, 0, 0);
      craft.controls.pitch = 0;
      craft.controls.roll = 0;
      craft.controls.yaw = 0;
      craft.controls.throttle = 0;
      craft.controls.signature = 0;

      const field = new FlowField();
      vi.spyOn(field, 'sample').mockImplementation((p: Vec3) =>
        makeFlowSample({
          velocity: vec3(0, p.x > 0 ? 18 : -18, 0), // strong starboard-vs-port asymmetric wake
          density: 0,
          terrainAgl: 1800,
        })
      );

      const model = createAeroModel(tier);
      const centerFlow = field.sample(craft.pos, 1.0, craft.id);
      const res = model.computeWrench(craft, field, centerFlow, FIXED_DT, 1.0, 0);
      expect(Math.abs(res.torqueBody.z), `${tier} vacuum wake roll torque`).toBe(0);
    }
  });

  it('maintains smooth C1 ground-effect drag continuity around 1.4 * wingspan across all 4 tiers', () => {
    for (const tier of CRAFT_TIER_IDS) {
      const { craft } = createSimForTier(tier, 'calibration', {
        pos: vec3(0, 50, 0),
        vel: vec3(0, 0, -65),
        quat: { x: 0, y: 0, z: 0, w: 1 },
      });
      craft.omega = vec3(0, 0, 0);
      craft.controls.pitch = 0;
      craft.controls.roll = 0;
      craft.controls.yaw = 0;
      craft.controls.throttle = 0;
      craft.controls.signature = 0;

      const model = createAeroModel(tier);
      const sampleAtAgl = (agl: number) => {
        const field = new FlowField();
        const flowSample = makeFlowSample({ terrainAgl: agl });
        vi.spyOn(field, 'sample').mockReturnValue(flowSample);
        const res = model.computeWrench(craft, field, flowSample, FIXED_DT, 1.0, 0);
        const geFactor = craft.aero.groundEffectFactor ?? 0;
        vi.restoreAllMocks();
        return { res, geFactor };
      };

      const b = craft.wingspan;
      const below = sampleAtAgl(1.399 * b);
      const above = sampleAtAgl(1.401 * b);
      const relDragJump =
        Math.abs(below.res.dragTotal - above.res.dragTotal) /
        Math.max(1, Math.abs(above.res.dragTotal));
      expect(relDragJump, `${tier} drag continuity across 1.4b`).toBeLessThan(0.01);
      expect(
        Math.abs(below.res.effectiveCd - above.res.effectiveCd),
        `${tier} effectiveCd continuity across 1.4b`
      ).toBeLessThan(0.005);
      expect(
        Math.abs(below.geFactor - above.geFactor),
        `${tier} groundEffectFactor continuity`
      ).toBeLessThan(0.02);
    }
  });

  it('suppresses CRT entryCorridor when vel.y >= -4 && reentryHeat <= 0.06 and shows it on descent or heat', () => {
    const fillTextLog: string[] = [];
    stubCanvasDocument(fillTextLog);
    const crt = new CockpitCrtDisplay();
    const corridorWords = ['SHALLOW', 'STEEP', 'OPTIMAL'];
    const hasCorridor = () =>
      fillTextLog.some((txt) => corridorWords.some((w) => txt.includes(w)));

    const runCase = (mode: 'nav' | 'orbit', velY: number, reentryHeat: number) => {
      fillTextLog.length = 0;
      const { signals, craft } = createSimForTier('chronos_dart', 'calibration', {
        pos: vec3(0, 1450, 0),
        vel: vec3(0, velY, -120),
      });
      craft.pos.y = 1450;
      craft.vel.y = velY;
      craft.aero.entryCorridor = 'SHALLOW';
      craft.aero.reentryHeatFactor = reentryHeat;
      const flight = flightOf(craft);
      flight.expedition = true;
      flight.world = 'calibration';
      flight.medium = 'air';
      flight.reentryHeat = reentryHeat;
      const spaceSignals: SimSignals = {
        ...signals,
        flight: { ...flight, medium: 'air', transit: 0.25 },
      };
      crt.setMode(mode);
      crt.update(craft, 0.5, 0.1, spaceSignals, false);
      return hasCorridor();
    };

    // Suppressed when climbing/level and cool
    expect(runCase('orbit', 0, 0.02), 'orbit level+cool suppresses corridor').toBe(false);
    expect(runCase('nav', -3.5, 0.05), 'nav gentle sink+cool suppresses corridor').toBe(false);

    // Shown on descent (vel.y < -4) or elevated reentry heat (> 0.06)
    expect(runCase('orbit', -12, 0.0), 'orbit descent shows corridor').toBe(true);
    expect(runCase('orbit', 0, 0.15), 'orbit heat shows corridor').toBe(true);
    expect(runCase('nav', -12, 0.0), 'nav descent shows corridor').toBe(true);
    expect(runCase('nav', 0, 0.15), 'nav heat shows corridor').toBe(true);
  });

  it('renders HUD Exosphere oatStr === VAC, index.html READ: tooltip, and style.css corner-micro-strip rules', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals, craft } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, 1450, 0),
      vel: vec3(0, 0, -180),
    });
    craft.aero.atmosphereLayer = 'EXOSPHERE';
    if (craft.flowSample) craft.flowSample.density = 0;
    const exoSignals: SimSignals = { ...signals, tempC: -65 };
    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
    cam.position.set(0, 1450, 0);
    cam.updateMatrixWorld(true);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;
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
    hud.update(sim, fakeRenderer, exoSignals, createDefaultDossier(), fakeJev, 1 / 60);

    const planetChip = elements.get('#hud-planet-chip')!.textContent;
    expect(planetChip).toContain('• VAC •');
    expect(planetChip).not.toContain('°C');

    // Parse #ui-readability element & .corner-micro-strip CSS rules structurally
    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const spanTags = [...indexHtml.matchAll(/<([a-z0-9]+)\b([^>]*)>([^<]*)<\/\1>/gi)].map((m) => {
      const attrs: Record<string, string> = {};
      for (const am of m[2].matchAll(/([a-zA-Z0-9:-]+)="([^"]*)"/g)) attrs[am[1]] = am[2];
      return { tag: m[1].toLowerCase(), attrs, text: m[3].trim() };
    });
    const readBadge = spanTags.find((el) => el.attrs.id === 'ui-readability');
    expect(readBadge, '#ui-readability element must exist in index.html').toBeDefined();
    expect(readBadge!.attrs.title ?? '').toContain('JEV Cortex Readability');
    expect(readBadge!.text.startsWith('READ:')).toBe(true);

    const styleCss = fs.readFileSync(path.join(REPO_ROOT, 'src/style.css'), 'utf8');
    const cssRules = [...styleCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]+)\}/g)].map(
      (m) => ({
        selectors: m[1].split(',').map((s) => s.trim()),
        decls: Object.fromEntries(
          m[2]
            .split(';')
            .map((d) => d.trim())
            .filter(Boolean)
            .map((d) => {
              const idx = d.indexOf(':');
              return idx > 0
                ? [d.slice(0, idx).trim().toLowerCase(), d.slice(idx + 1).trim()]
                : ['', ''];
            })
            .filter(([k]) => k.length > 0)
        ) as Record<string, string>,
      })
    );
    const hiddenRule = cssRules.find((r) => r.selectors.includes('.corner-micro-strip[hidden]'));
    expect(hiddenRule, '.corner-micro-strip[hidden] rule').toBeDefined();
    expect(hiddenRule!.decls.display).toBe('none');
    const contrastRule = cssRules.find((r) => r.selectors.includes('.corner-micro-strip--contrast'));
    expect(contrastRule, '.corner-micro-strip--contrast rule').toBeDefined();
    expect(contrastRule!.decls.background).toMatch(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0?\.\d+\s*\)$/);
  });

  it('maintains mountChronosDart raised camera margin >= 0.35 m across land & water', () => {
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
          mount.visual.setParkedPose(vec3(0, 0, 0), 0, out.canopyOpen, out.rampDeploy, onWater);
          mount.visual.group.updateMatrixWorld(true);
          camV.set(out.cameraPos.x, out.cameraPos.y, out.cameraPos.z);
          for (const mesh of canopyMeshes) {
            box.setFromObject(mesh);
            minMargin = Math.min(minMargin, box.distanceToPoint(camV));
          }
        }
      }
    }

    expect(minMargin).toBeGreaterThanOrEqual(0.35);
    mount.visual.dispose();
  });

  it('clears stale HUD hazard text on recovery and batches calibration gates safely without mutating shared geometries', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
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

    const glocSignals: SimSignals = { ...signals, playerGlocActive: true };
    craft.aero.glocActive = true;
    hud.update(sim, fakeRenderer, glocSignals, createDefaultDossier(), fakeJev, 1 / 60);
    const primaryEl = elements.get('#hud-hazard-primary')!;
    const subEl = elements.get('#hud-hazard-sub')!;
    expect(primaryEl.textContent.length).toBeGreaterThan(0);
    expect(subEl.textContent.length).toBeGreaterThan(0);

    const safeSignals: SimSignals = { ...signals, playerGlocActive: false };
    craft.aero.glocActive = false;
    hud.update(sim, fakeRenderer, safeSignals, createDefaultDossier(), fakeJev, 1 / 60);
    expect(primaryEl.textContent).toBe('');
    expect(subEl.textContent).toBe('');

    const sharedGeos = {
      gateOuterChromeGeo: new THREE.TorusGeometry(1.012, 0.0036, 6, 18, Math.PI * 0.24),
      gatePrimaryPrismGeo: new THREE.TorusGeometry(1.0, 0.0048, 6, 18, Math.PI * 0.24),
      gateInnerRingGeo: new THREE.TorusGeometry(1.045, 0.0042, 6, 12, Math.PI * 0.14),
      gateWingTabGeo: new THREE.BoxGeometry(1.0, 1.0, 1.0),
      gateMirrorBallGeo: new THREE.SphereGeometry(0.18, 18, 12),
      gateMirrorOrbitGeo: new THREE.TorusGeometry(0.3, 0.009, 8, 32),
    };
    const sharedGeoSet = new Set<THREE.BufferGeometry>(Object.values(sharedGeos));
    const vertCountsBefore = new Map<THREE.BufferGeometry, number>();
    for (const g of sharedGeoSet) {
      vertCountsBefore.set(g, g.getAttribute('position').count);
    }
    const encounterDisposables: Array<{ dispose(): void }> = [];
    const fakeThis = {
      ...sharedGeos,
      scratchVecA: new THREE.Vector3(),
      scratchVecB: new THREE.Vector3(),
      worldUp: new THREE.Vector3(0, 1, 0),
      zAxis: new THREE.Vector3(0, 0, 1),
      scratchMat4: new THREE.Matrix4(),
      scratchQuatA: new THREE.Quaternion(),
      encounterDisposables,
    };

    const createGate = (
      WorldRenderer.prototype as unknown as {
        createCalibrationGateVisual(ring: {
          id: string;
          pos: Vec3;
          normal: Vec3;
          radius: number;
          passed: boolean;
          requiresDiscHit?: boolean;
          label: string;
          kind?: 'entry' | 'bank' | 'soar' | 'ridge' | 'disc';
          bankAngle?: number;
        }): { root: THREE.Group };
      }
    ).createCalibrationGateVisual;

    for (const kind of ['bank', 'disc'] as const) {
      const gate = createGate.call(fakeThis, {
        id: `test-${kind}`,
        pos: vec3(0, 120, -200),
        normal: vec3(0, 0, 1),
        radius: 18,
        passed: false,
        requiresDiscHit: kind === 'disc',
        label: kind.toUpperCase(),
        kind,
        bankAngle: kind === 'bank' ? 0.35 : 0,
      });
      let meshCount = 0;
      gate.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshCount += 1;
      });
      expect(meshCount, `${kind} gate batched mesh count`).toBeGreaterThan(0);
      expect(meshCount, `${kind} gate compact mesh count`).toBeLessThan(16);
    }

    const mergedGeos = encounterDisposables.filter(
      (d): d is THREE.BufferGeometry => d instanceof THREE.BufferGeometry
    );
    expect(mergedGeos.length).toBeGreaterThan(0);
    for (const g of mergedGeos) {
      expect(sharedGeoSet.has(g), 'shared gate geometry must not be pushed as disposable').toBe(
        false
      );
    }
    disposeAll(encounterDisposables);
    for (const g of sharedGeoSet) {
      expect(g.getAttribute('position').count).toBe(vertCountsBefore.get(g));
      g.dispose();
    }
  });
});
