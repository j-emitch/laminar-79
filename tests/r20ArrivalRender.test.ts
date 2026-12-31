import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createSolDrifterMount } from '../src/boarding/mountSolDrifter';
import { region } from '../src/campaign/expedition';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import { buildArrivalViewAsync } from '../src/render/arrivalViews';
import { SALT_PAN_GLSL } from '../src/render/aridMaterials';
import { CRAFT_WEATHERING_CACHE_KEY } from '../src/render/crafts/craftWeathering';
import { createLivingEcosystems } from '../src/render/livingEcosystems';
import { sampleRegion } from '../src/render/regionScenery';
import {
  buildScenicLandmarksAndLife,
  buildScenicLandmarksSteps,
} from '../src/render/scenicLandmarks';
import { buildSecretSitesVisual } from '../src/render/secretSitesVisual';
import { createSpeederScene } from '../src/render/speederScene';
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

function trackInstancedDisposes(root: THREE.Object3D): Map<THREE.InstancedMesh, ReturnType<typeof vi.spyOn>> {
  const spies = new Map<THREE.InstancedMesh, ReturnType<typeof vi.spyOn>>();
  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh && !spies.has(obj)) {
      spies.set(obj, vi.spyOn(obj, 'dispose'));
    }
  });
  return spies;
}

describe('Round 20 D6/D4/D5/D7 arrival & render fixes', () => {
  it('buildScenicLandmarksSteps matches sync build counts and respects mesh/caster/dispose invariants across all 8 worlds', () => {
    for (const world of ALL_WORLDS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [] });
      const terrain = new RegionTerrain(sim.terrain.config);
      terrain.extended = true;
      const landmarks = terrain.placeLandmarksForBiome();

      const stepRes: Array<{ dispose(): void }> = [];
      const gen = buildScenicLandmarksSteps(landmarks, terrain, sim.climate.config, stepRes);
      const stages: string[] = [];
      let stepHandle: ReturnType<typeof buildScenicLandmarksAndLife> = null;
      while (true) {
        const s = gen.next();
        if (s.done) {
          stepHandle = s.value;
          break;
        }
        stages.push(s.value);
      }
      expect(stages.some((s) => s.startsWith('landmark:'))).toBe(true);
      expect(stages).toContain('wildlife:birds');
      expect(stages).toContain('wildlife:spindrift');
      expect(stages.some((s) => s.startsWith('merge:'))).toBe(true);
      expect(stepHandle).not.toBeNull();

      const syncRes: Array<{ dispose(): void }> = [];
      const syncHandle = buildScenicLandmarksAndLife(landmarks, terrain, sim.climate.config, syncRes);
      expect(syncHandle).not.toBeNull();

      const stepCounts = countSceneDrawables(stepHandle!.group);
      const syncCounts = countSceneDrawables(syncHandle!.group);
      expect(stepCounts.meshes + stepCounts.instancedMeshes).toBe(
        syncCounts.meshes + syncCounts.instancedMeshes
      );
      expect(stepCounts.meshes + stepCounts.instancedMeshes).toBeLessThanOrEqual(95);

      let casters = 0;
      stepHandle!.group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.castShadow) casters++;
      });
      expect(casters).toBeLessThanOrEqual(45);

      const stepSpies = trackInstancedDisposes(stepHandle!.group);
      for (const d of stepRes) d.dispose();
      for (const spy of stepSpies.values()) {
        expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
      }
      for (const d of syncRes) d.dispose();
    }
  }, 30_000);

  it('buildArrivalViewAsync yields water and depths separately, reports monotonic dynamic progress, and cleans up cleanly on abort', async () => {
    const reflect = () => new THREE.WebGLRenderTarget(1, 1);

    for (const world of ['calibration', 'twin_mirrors', 'free_flight'] as const) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [] });
      const request = { world, terrain: sim.terrain.config, climate: sim.climate.config } as const;
      const data = sampleRegion(request, []);

      const progressLog: Array<{ done: number; total: number; stage: string }> = [];
      const handle = await buildArrivalViewAsync(reflect, request, data, {
        yieldFn: () => Promise.resolve(),
        onProgress: (done, total, stage) => progressLog.push({ done, total, stage }),
      });

      const waterIdx = progressLog.findIndex((p) => p.stage === 'water');
      const depthsInitIdx = progressLog.findIndex((p) => p.stage === 'depths:init');
      const depthsIdx = progressLog.findIndex((p) => p.stage === 'depths');
      expect(waterIdx).toBeGreaterThan(-1);
      expect(depthsInitIdx).toBe(waterIdx + 1);
      expect(depthsIdx).toBeGreaterThan(depthsInitIdx);
      expect(progressLog.some((p) => p.stage === 'depths:fronds')).toBe(true);
      expect(progressLog[progressLog.length - 1].stage).toBe('reflections');
      expect(progressLog[progressLog.length - 1].done).toBe(progressLog[progressLog.length - 1].total);
      for (let i = 0; i < progressLog.length; i++) {
        expect(progressLog[i].done).toBe(i + 1);
        expect(progressLog[i].done).toBeLessThanOrEqual(progressLog[i].total);
      }

      handle.dispose();
      // Idempotent double dispose
      handle.dispose();

      // Abort mid-stream (especially mid ocean_rig on twin_mirrors) and verify clean AbortError
      const ac = new AbortController();
      let seen = 0;
      await expect(
        buildArrivalViewAsync(reflect, request, data, {
          signal: ac.signal,
          yieldFn: async () => {
            seen++;
            if (seen === 6) ac.abort();
          },
        })
      ).rejects.toMatchObject({ name: 'AbortError' });
    }
  }, 30_000);

  it('caps both the salt ridge and the final grain-modulated salt albedo at (0.94, 0.93, 0.90)', () => {
    const src = readFileSync(resolve('src/render/environmentBuilders.ts'), 'utf8');
    expect(src).toContain('${SALT_PAN_GLSL}');
    expect(src).toMatch(/\bsaltSurface\s*\(/);
    const ceiling = SALT_PAN_GLSL.match(/const\s+vec3\s+saltRidgeMax\s*=\s*vec3\(([^)]+)\)/);
    expect(ceiling?.[1].split(',').map(Number)).toEqual([0.94, 0.93, 0.90]);
    const shader = SALT_PAN_GLSL.replace(/\s+/g, '');
    expect(shader).toContain('salt=mix(salt,saltRidgeMax,rim*');
    expect(shader).toContain('albedo=mix(albedo,min(salt,saltRidgeMax),mask);');
    expect((src + SALT_PAN_GLSL).replace(/\s+/g, '')).not.toContain('vec3(0.95,0.94,0.91)');
  });

  it('SecretSitesVisualHandle.setSunDir updates normalized uSunDir, guards invalid inputs, and no-ops after dispose', () => {
    const terrain = new RegionTerrain(getTerrainPreset('aurelia_mesa'));
    terrain.extended = true;
    const handle = buildSecretSitesVisual('calibration', { terrain, extended: true });
    const uSunDir = handle.emissiveMaterial.uniforms.uSunDir.value as THREE.Vector3;

    handle.setSunDir({ x: 3, y: 4, z: 0 });
    expect(uSunDir.x).toBeCloseTo(0.6, 5);
    expect(uSunDir.y).toBeCloseTo(0.8, 5);
    expect(uSunDir.z).toBeCloseTo(0.0, 5);

    // Invalid / zero vectors must leave uSunDir untouched
    handle.setSunDir({ x: 0, y: 0, z: 0 });
    handle.setSunDir({ x: Number.NaN, y: 1, z: 0 });
    handle.setSunDir({ x: Number.POSITIVE_INFINITY, y: 0, z: 0 });
    expect(uSunDir.x).toBeCloseTo(0.6, 5);
    expect(uSunDir.y).toBeCloseTo(0.8, 5);

    handle.dispose();
    handle.setSunDir({ x: 0, y: 1, z: 0 });
    expect(uSunDir.x).toBeCloseTo(0.6, 5);
    expect(uSunDir.y).toBeCloseTo(0.8, 5);
  });

  it('LivingEcosystemsSystem.applyClimate and setSunDir update live uniforms zero-alloc and forward through speederScene', () => {
    const terrain = new RegionTerrain(getTerrainPreset('saturnia_spires'));
    const initialClimate = getClimatePreset('open_ocean');
    const nextClimate = getClimatePreset('volcanic_caldera');

    const eco = createLivingEcosystems({
      biome: 'saturnia_spires',
      terrain,
      climate: initialClimate,
    });
    const flockMat = eco.flockMesh!.material as THREE.ShaderMaterial;
    const refSunDir = flockMat.uniforms.uSunDir.value;
    const refSunColor = flockMat.uniforms.uSunColor.value;
    const refSkyZenith = flockMat.uniforms.uSkyZenith.value;
    const refSkyHorizon = flockMat.uniforms.uSkyHorizon.value;
    const refHazeColor = flockMat.uniforms.uHazeColor.value;

    eco.applyClimate(nextClimate);
    expect(flockMat.uniforms.uSunDir.value).toBe(refSunDir);
    expect(flockMat.uniforms.uSunColor.value).toBe(refSunColor);
    expect(flockMat.uniforms.uSkyZenith.value).toBe(refSkyZenith);
    expect(flockMat.uniforms.uSkyHorizon.value).toBe(refSkyHorizon);
    expect(flockMat.uniforms.uHazeColor.value).toBe(refHazeColor);
    expect(flockMat.uniforms.uHazeDensity.value).toBeCloseTo(nextClimate.hazeDensity ?? 0, 6);
    expect(flockMat.uniforms.uDustFactor.value).toBeCloseTo(nextClimate.dustIntensity, 6);

    const expectedSun = new THREE.Vector3(
      nextClimate.sunDir.x,
      nextClimate.sunDir.y,
      nextClimate.sunDir.z
    ).normalize();
    expect(refSunDir.x).toBeCloseTo(expectedSun.x, 5);
    expect(refSunDir.y).toBeCloseTo(expectedSun.y, 5);
    expect(refSunDir.z).toBeCloseTo(expectedSun.z, 5);

    // Zero vector ignored
    eco.setSunDir({ x: 0, y: 0, z: 0 });
    expect(refSunDir.x).toBeCloseTo(expectedSun.x, 5);
    eco.dispose();

    // Forward through SpeederScene
    const speeder = createSpeederScene();
    speeder.syncWorld('saturnia_spires', terrain, initialClimate, []);
    const sEco = speeder.getLivingEcosystems();
    expect(sEco).not.toBeNull();
    const sFlockMat = sEco!.flockMesh!.material as THREE.ShaderMaterial;
    speeder.applyClimate(nextClimate);
    expect(sFlockMat.uniforms.uDustFactor.value).toBeCloseTo(nextClimate.dustIntensity, 6);
    speeder.setSunDir({ x: 0, y: 5, z: 0 });
    expect((sFlockMat.uniforms.uSunDir.value as THREE.Vector3).y).toBeCloseTo(1, 5);
    speeder.dispose();
  });

  it('mountSolDrifter fixes roughness double-multiply and wires craft-weather-pbr-v1 without exceeding budgets', () => {
    const mount = createSolDrifterMount();
    const group = mount.visual.group;
    const exterior = group.getObjectByName('sol_drifter_exterior_root');
    expect(exterior).toBeDefined();
    const extCounts = countSceneDrawables(exterior!);
    expect(extCounts.meshes + extCounts.instancedMeshes).toBeLessThanOrEqual(32);

    let casters = 0;
    const weatheredKeys = new Set<string>();
    const texturedRoughnessValues: number[] = [];
    const seenMats = new Set<THREE.Material>();
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.castShadow) casters++;
      const mat = (obj as THREE.Mesh).material;
      const list = Array.isArray(mat) ? mat : mat ? [mat] : [];
      for (const m of list) {
        if (!m || seenMats.has(m)) continue;
        seenMats.add(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          if (m.customProgramCacheKey) weatheredKeys.add(m.customProgramCacheKey());
          if (m.roughnessMap) texturedRoughnessValues.push(m.roughness);
        }
      }
    });
    expect(casters).toBeLessThanOrEqual(6);
    expect(weatheredKeys.has(CRAFT_WEATHERING_CACHE_KEY)).toBe(true);
    for (const r of texturedRoughnessValues) {
      expect(r).toBeCloseTo(1.0, 5);
    }

    // Verify source explicitly fixes double-multiply when pbr maps are present in browser
    const src = readFileSync(resolve('src/boarding/mountSolDrifter.ts'), 'utf8');
    expect(src).toContain('roughness: pbr ? 1.0 : 0.45');
    expect(src).toContain('roughness: pbr ? 1.0 : 0.5');

    const instSpies = trackInstancedDisposes(group);
    mount.visual.dispose();
    mount.visual.dispose();
    for (const spy of instSpies.values()) {
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    }
  });
});
