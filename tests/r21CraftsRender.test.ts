import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createChronosDartMount } from '../src/boarding/mountChronosDart';
import { createSolDrifterMount } from '../src/boarding/mountSolDrifter';
import { createVelvetSaucerMount } from '../src/boarding/mountVelvetSaucer';
import { region } from '../src/campaign/expedition';
import { disposeCockpitPbrMaps } from '../src/cockpit/pbrTextures';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import { CRAFT_WEATHERING_CACHE_KEY } from '../src/render/crafts/craftWeathering';
import { buildScenicLandmarksSteps } from '../src/render/scenicLandmarks';
import { buildSecretSitesVisual } from '../src/render/secretSitesVisual';
import { getClimatePreset } from '../src/sim/climate';
import { FluidSimEngine } from '../src/sim/engine';
import type { FlightWorld } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { getTerrainPreset } from '../src/sim/terrain';

const ALL_WORLDS: readonly FlightWorld[] = [
  'calibration',
  'twin_mirrors',
  'roche_slingshot',
  'grand_harmonic',
  'velvet_shear',
  'vulcan_caldera',
  'borealis_fjord',
  'free_flight',
];

function installStubCanvasDocument(): () => void {
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const makeGradient = () => ({ addColorStop: () => undefined });
  const makeCtx = () => {
    const base: Record<string, unknown> = {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '12px monospace',
      textAlign: 'left',
      textBaseline: 'top',
      globalAlpha: 1,
      createLinearGradient: makeGradient,
      createRadialGradient: makeGradient,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      measureText: (txt: string) => ({ width: txt.length * 7 }),
    };
    return new Proxy(base, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => undefined;
      },
      set(target, prop, val) {
        target[prop as string] = val;
        return true;
      },
    });
  };
  const stubDoc = {
    createElement(tag: string) {
      if (tag === 'canvas') {
        const ctx = makeCtx();
        return {
          width: 256,
          height: 256,
          style: {},
          getContext: (kind: string) => (kind === '2d' ? ctx : null),
        };
      }
      return {};
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: stubDoc,
    configurable: true,
    writable: true,
  });
  return () => {
    disposeCockpitPbrMaps();
    if (prevDocument) {
      Object.defineProperty(globalThis, 'document', prevDocument);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
  };
}

function collectUniqueMaterials(root: THREE.Object3D): THREE.Material[] {
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    const raw = (obj as { material?: THREE.Material | THREE.Material[] }).material;
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const m of list) {
      if (m) seen.add(m);
    }
  });
  return [...seen];
}

function collectCacheKeys(mats: readonly THREE.Material[]): Set<string> {
  const keys = new Set<string>();
  for (const m of mats) {
    if (m instanceof THREE.MeshStandardMaterial && m.customProgramCacheKey) {
      keys.add(m.customProgramCacheKey());
    }
  }
  return keys;
}

describe('Round 21 crafts, snow/cloud clamp, scenic abort, secret climate & Mach rim', () => {
  it('(a) createSolDrifterMount retains >= 3 normalMaps with roughness === 1.0 on every textured material under 2D canvas', () => {
    const restore = installStubCanvasDocument();
    try {
      const mount = createSolDrifterMount();
      const group = mount.visual.group;
      const ext = group.getObjectByName('sol_drifter_exterior_root');
      expect(ext).toBeDefined();
      const extCounts = countSceneDrawables(ext!);
      expect(extCounts.meshes + extCounts.instancedMeshes).toBeLessThanOrEqual(32);

      const mats = collectUniqueMaterials(group);
      let normalMapCount = 0;
      let texturedCount = 0;
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          if (m.normalMap) normalMapCount++;
          if (m.map || m.roughnessMap || m.normalMap) {
            texturedCount++;
            expect(m.roughness).toBe(1.0);
          }
        }
      }
      expect(normalMapCount).toBeGreaterThanOrEqual(3);
      expect(texturedCount).toBeGreaterThanOrEqual(4);
      expect(collectCacheKeys(mats).has(CRAFT_WEATHERING_CACHE_KEY)).toBe(true);

      // Idempotent double-dispose releases solTex cleanly without error
      mount.visual.dispose();
      mount.visual.dispose();
    } finally {
      restore();
    }
  });

  it('(a2) createSolDrifterMount retains all 3 solTex DataTexture normalMaps in bare Node (no 2D canvas)', () => {
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    if (prevDocument) {
      delete (globalThis as { document?: unknown }).document;
    }
    try {
      const mount = createSolDrifterMount();
      const group = mount.visual.group;
      const mats = collectUniqueMaterials(group);
      let normalMapCount = 0;
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial && m.normalMap) {
          expect(m.normalMap).toBeInstanceOf(THREE.DataTexture);
          expect(m.roughness).toBe(1.0);
          normalMapCount++;
        }
      }
      expect(normalMapCount).toBe(3);

      mount.visual.dispose();
      mount.visual.dispose();
    } finally {
      if (prevDocument) {
        Object.defineProperty(globalThis, 'document', prevDocument);
      }
    }
  });

  it('(b) mountChronosDart and mountVelvetSaucer hardware share craft-weather-pbr-v1 cache key', () => {
    const chronos = createChronosDartMount();
    const chronosMats = collectUniqueMaterials(chronos.visual.group);
    const chronosKeys = collectCacheKeys(chronosMats);
    expect(chronosKeys.has(CRAFT_WEATHERING_CACHE_KEY)).toBe(true);

    const expectedChronosColors = [0x203531, 0x5c706b, 0x26b482, 0x141b19];
    for (const hex of expectedChronosColors) {
      const found = chronosMats.find(
        (m) =>
          m instanceof THREE.MeshStandardMaterial &&
          m.color.getHex() === hex &&
          m.customProgramCacheKey?.().includes(CRAFT_WEATHERING_CACHE_KEY)
      );
      expect(found, `Chronos hardware material 0x${hex.toString(16)} should carry ${CRAFT_WEATHERING_CACHE_KEY}`).toBeDefined();
    }
    chronos.visual.dispose();
    chronos.visual.dispose();

    const velvet = createVelvetSaucerMount();
    const velvetMats = collectUniqueMaterials(velvet.visual.group);
    const velvetKeys = collectCacheKeys(velvetMats);
    expect(velvetKeys.has(CRAFT_WEATHERING_CACHE_KEY)).toBe(true);

    const expectedVelvetColors = [0xa292d4, 0x5c4284];
    for (const hex of expectedVelvetColors) {
      const found = velvetMats.find(
        (m) =>
          m instanceof THREE.MeshStandardMaterial &&
          m.color.getHex() === hex &&
          m.customProgramCacheKey?.().includes(CRAFT_WEATHERING_CACHE_KEY)
      );
      expect(found, `Velvet iris material 0x${hex.toString(16)} should carry ${CRAFT_WEATHERING_CACHE_KEY}`).toBeDefined();
    }
    velvet.visual.dispose();
    velvet.visual.dispose();
  });

  it('(c) aborting buildScenicLandmarksSteps right after merge:static_subtree disposes each BufferGeometry <= 1 time', () => {
    const disposeCounts = new Map<THREE.BufferGeometry, number>();
    const origDispose = THREE.BufferGeometry.prototype.dispose;
    const protoSpy = vi
      .spyOn(THREE.BufferGeometry.prototype, 'dispose')
      .mockImplementation(function (this: THREE.BufferGeometry) {
        disposeCounts.set(this, (disposeCounts.get(this) ?? 0) + 1);
        return origDispose.call(this);
      });

    try {
      let testedStaticYield = 0;
      for (const world of ALL_WORLDS) {
        disposeCounts.clear();
        const sim = new FluidSimEngine(1979);
        sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [] });
        const terrain = new RegionTerrain(sim.terrain.config);
        terrain.extended = true;
        const landmarks = terrain.placeLandmarksForBiome();

        const disposables: Array<{ dispose(): void }> = [];
        const gen = buildScenicLandmarksSteps(landmarks, terrain, sim.climate.config, disposables);
        while (true) {
          const step = gen.next();
          if (step.done) break;
          if (step.value === 'merge:static_subtree') {
            testedStaticYield++;
            gen.return?.(null);
            break;
          }
        }
        for (const d of disposables) {
          d.dispose();
        }
        for (const [, count] of disposeCounts) {
          expect(count).toBeLessThanOrEqual(1);
        }
      }
      expect(testedStaticYield).toBeGreaterThan(0);
    } finally {
      protoSpy.mockRestore();
    }
  }, 30_000);

  it('(d) SecretSitesVisualHandle.applyClimate updates shared uniforms in-place with zero error and no-ops after dispose', () => {
    const terrain = new RegionTerrain(getTerrainPreset('aurelia_mesa'));
    terrain.extended = true;
    const handle = buildSecretSitesVisual('calibration', { terrain, extended: true });
    const u = handle.emissiveMaterial.uniforms;
    const refSunDir = u.uSunDir.value as THREE.Vector3;
    const refSunColor = u.uSunColor.value as THREE.Color;
    const refHazeColor = u.uHazeColor.value as THREE.Color;
    const refSkyHorizon = u.uSkyHorizon.value as THREE.Color;

    const climate = getClimatePreset('volcanic_caldera');
    handle.applyClimate(climate);

    expect(u.uSunDir.value).toBe(refSunDir);
    expect(u.uSunColor.value).toBe(refSunColor);
    expect(u.uHazeColor.value).toBe(refHazeColor);
    expect(u.uSkyHorizon.value).toBe(refSkyHorizon);
    expect(refSunColor.getHex()).toBe(new THREE.Color(climate.sunColorHex).getHex());
    expect(refHazeColor.getHex()).toBe(new THREE.Color(climate.hazeColorHex).getHex());
    expect(refSkyHorizon.getHex()).toBe(new THREE.Color(climate.skyHorizonHex).getHex());
    expect(u.uDustFactor.value).toBeCloseTo(climate.dustIntensity, 6);
    expect(u.uHazeDensity.value).toBeCloseTo(
      climate.hazeDensity ?? 0.00018 + climate.baseHumidity * 0.0001 + climate.dustIntensity * 0.00014,
      6
    );
    expect(handle.volumetricMaterial.uniforms.uHazeDensity.value).toBeCloseTo(
      u.uHazeDensity.value,
      6
    );

    const expectedSun = new THREE.Vector3(
      climate.sunDir.x,
      climate.sunDir.y,
      climate.sunDir.z
    ).normalize();
    expect(refSunDir.x).toBeCloseTo(expectedSun.x, 5);
    expect(refSunDir.y).toBeCloseTo(expectedSun.y, 5);
    expect(refSunDir.z).toBeCloseTo(expectedSun.z, 5);

    const prevSunHex = refSunColor.getHex();
    handle.dispose();
    handle.applyClimate(getClimatePreset('polar_aurora'));
    expect(refSunColor.getHex()).toBe(prevSunHex);
  });

  it('(e) snow/ice-cap/cloud RGB literals in environmentBuilders.ts stay <= 0.94', () => {
    const src = readFileSync(resolve('src/render/environmentBuilders.ts'), 'utf8');
    const lines = src.split(/\r?\n/);
    const checkLineMax = (expectedSubstring: string, start = 0) => {
      const lineNo = lines.findIndex((line, i) => i >= start && line.includes(expectedSubstring)) + 1;
      expect(lineNo, `missing ${expectedSubstring}`).toBeGreaterThan(0);
      const line = lines[lineNo - 1] ?? '';
      expect(line, `line ${lineNo} should contain ${expectedSubstring}`).toContain(expectedSubstring);
      const vecMatches = [...line.matchAll(/vec3\(([^)]+)\)/g)];
      expect(vecMatches.length).toBeGreaterThan(0);
      for (const m of vecMatches) {
        const nums = m[1].split(',').map((s) => Number.parseFloat(s.trim()));
        for (const n of nums) {
          expect(n, `line ${lineNo} component ${n} should be <= 0.94`).toBeLessThanOrEqual(0.94);
        }
      }
    };
    checkLineMax('vec3 snowCrestWhite =');
    checkLineMax('vec3 iceSnowCap =');
    checkLineMax('bergCol = mix(bergCol,');
    const clouds = lines.findIndex(line => line.includes('export function buildVolumetricCloudDeck('));
    expect(clouds).toBeGreaterThan(0);
    checkLineMax('col = min(col, vec3(0.94))', clouds);
    checkLineMax('cirrusCol = min', clouds);
  });

  it('(f) LENTICULAR_FRAG and CUMULUS_CAP_FRAG in skyPhenomena.ts clamp output RGB <= 0.94', () => {
    const src = readFileSync(resolve('src/render/skyPhenomena.ts'), 'utf8');
    const lenticularMatch = src.match(/const LENTICULAR_FRAG = \/\* glsl \*\/ `([\s\S]*?)`;/);
    const cumulusMatch = src.match(/const CUMULUS_CAP_FRAG = \/\* glsl \*\/ `([\s\S]*?)`;/);
    expect(lenticularMatch).not.toBeNull();
    expect(cumulusMatch).not.toBeNull();
    const lenticularFrag = lenticularMatch![1];
    const cumulusFrag = cumulusMatch![1];
    expect(lenticularFrag).toContain('col = min(col, vec3(0.94));');
    expect(lenticularFrag).not.toContain('vec3(0.95');
    expect(lenticularFrag).not.toContain('uSunColor * 1.08');
    expect(cumulusFrag).toContain('litCol = min(litCol, vec3(0.94));');
    expect(cumulusFrag).not.toContain('vec3(0.95');
    expect(cumulusFrag).not.toContain('uSunColor * 1.04');
  });
});
