import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { region } from '../src/campaign/expedition';
import {
  buildHyperRealTerrain,
  buildHyperRealWater,
  buildInstancedBiomeProps,
  buildVolumetricGodRays,
  buildWaterfallsAndMist,
} from '../src/render/environmentBuilders';
import { outerGrid } from '../src/render/outerTerrain';
import { sampleTerrainHorizonSunVis, WorldRenderer } from '../src/render/worldRenderer';
import { FluidSimEngine } from '../src/sim/engine';
import { smoothstep } from '../src/sim/math';
import { SWELL_GLSL, SWELLS } from '../src/sim/swell';

function evalBandFade(wavelength: number, meshDist: number): number {
  const nyqStart = Math.min(Math.max(320.0, wavelength * 7.0), 680.0);
  const nyqEnd = Math.min(Math.max(580.0, wavelength * 13.5), 1350.0);
  return 1.0 - smoothstep(nyqStart, nyqEnd, meshDist);
}

describe('Round 16 world/shadows/env fixes', () => {
  it('applies per-wavelength Nyquist anti-aliasing inside Pelagia Gerstner shader while preserving <= 320m parity', () => {
    const sim = new FluidSimEngine(1979);
    const enc = region('twin_mirrors');
    sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [] });
    const disposables: Array<{ dispose(): void }> = [];
    try {
      const water = buildHyperRealWater(sim.terrain, sim.climate.config, disposables)!;
      const mat = water.mesh.material as THREE.ShaderMaterial;
      expect(mat.vertexShader).toContain(SWELL_GLSL);
      expect(mat.vertexShader).toContain('float meshDist = length(p - uMeshCenterXZ);');
      expect(mat.vertexShader).toContain('float nyqStart = min(max(320.0, wavelength * 7.0), 680.0);');
      expect(mat.vertexShader).toContain('float nyqEnd = min(max(580.0, wavelength * 13.5), 1350.0);');
      expect(mat.vertexShader).toContain('float bandFade = 1.0 - smoothstep(nyqStart, nyqEnd, meshDist);');
      expect(mat.vertexShader).toContain('float a = (steepness / k) * ampScale * bandFade;');
      expect(mat.fragmentShader).toContain('float farSwellNormDamp = 1.0 - 0.78 * smoothstep(220.0, 900.0, distToCam);');
      expect(mat.vertexShader).not.toContain('#if defined(NUM_');
      expect(mat.fragmentShader).not.toContain('#if defined(NUM_');

      // Verify exact bandFade behavior across all 4 ocean swell wavelengths
      const expectedRanges: Record<number, [number, number]> = {
        24: [320, 580],
        42: [320, 580],
        74: [518, 999],
        122: [680, 1350],
      };
      for (const w of SWELLS) {
        const [start, end] = expectedRanges[w.length];
        expect(evalBandFade(w.length, 0)).toBe(1);
        expect(evalBandFade(w.length, 320)).toBe(1);
        expect(evalBandFade(w.length, start)).toBe(1);
        const mid = evalBandFade(w.length, (start + end) * 0.5);
        expect(mid).toBeCloseTo(0.5, 4);
        expect(evalBandFade(w.length, end)).toBe(0);
        expect(evalBandFade(w.length, end + 100)).toBe(0);
      }
    } finally {
      disposables.forEach((d) => d.dispose());
    }
  });

  it('tightens terrain AO, grounds hemiFill with realTimeSunShadow, softens waterfall/god-rays, and lifts conifer undersides', () => {
    const sim = new FluidSimEngine(1979);
    const enc = region('roche_slingshot');
    sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [] });
    const disposables: Array<{ dispose(): void }> = [];
    try {
      const land = buildHyperRealTerrain(sim.terrain, sim.climate.config, disposables);
      const landMat = land.mesh.material as THREE.ShaderMaterial;
      expect(landMat.fragmentShader).toContain('float realTimeHemiShadow = mix(0.82, 1.0, realTimeSunShadow);');
      expect(landMat.fragmentShader).toContain('(0.38 + 0.62 * combinedAO) * realTimeHemiShadow');
      expect(landMat.fragmentShader).not.toContain('#if defined(NUM_');

      const godRays = buildVolumetricGodRays(sim.climate.config, undefined, disposables);
      expect(godRays).not.toBeNull();
      const rayMat = godRays!.mesh.material as THREE.ShaderMaterial;
      expect(rayMat.fragmentShader).toContain(
        'float fresnelFade = pow(max(ndotv, 0.0001), 3.6) * smoothstep(0.0, 0.42, ndotv);'
      );
      expect(rayMat.fragmentShader).not.toContain('#if defined(NUM_');

      const waterfalls = sim.terrain.placeWaterfallsForBiome();
      expect(waterfalls.length).toBeGreaterThan(0);
      const wfHandle = buildWaterfallsAndMist(waterfalls, sim.terrain, sim.climate.config, disposables)!;
      const shaders: string[] = [];
      wfHandle.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
          shaders.push(obj.material.fragmentShader);
          expect(obj.material.fragmentShader).not.toContain('#if defined(NUM_');
        }
      });
      expect(shaders.some((s) => s.includes('specCol = mix(vec3(specLuma), specCol, 0.72);'))).toBe(true);
      expect(shaders.some((s) => s.includes('edgeFbm') && s.includes('edgeAlphaMod'))).toBe(true);

      // Conifer shader underside lift on alpine biome
      const alpSim = new FluidSimEngine(1979);
      const alpEnc = region('calibration');
      alpSim.initWorld({ ...alpEnc, expedition: true, encounterId: alpEnc.id, spawns: [] });
      const props = buildInstancedBiomeProps(alpSim.terrain, alpSim.climate.config, [], disposables);
      expect(props).not.toBeNull();
      const pineMat = props!.meshes[0].material as THREE.ShaderMaterial;
      expect(pineMat.fragmentShader).toContain('max(rawUnderCrown, 0.34)');
      expect(pineMat.fragmentShader).toContain('float foliageWrap = mix(0.48, 0.36, uIsDeciduous);');
      expect(pineMat.fragmentShader).toContain('float foliageHemiFloor = vPart > 0.75 ? mix(0.56, 0.44, uIsDeciduous) : 0.44;');
      expect(pineMat.fragmentShader).toContain('float foliageSssGain = mix(0.68, 0.52, uIsDeciduous);');
      expect(pineMat.fragmentShader).not.toContain('#if defined(NUM_');
    } finally {
      disposables.forEach((d) => d.dispose());
    }
  });

  it('samples horizon sun visibility accurately across flat, blocked, grazing, and Vulcan caldera terrain', () => {
    const sunDir = { x: 0.6, y: 0.35, z: -0.71 };
    const flat = { heightAt: () => 100 };
    expect(sampleTerrainHorizonSunVis(flat, 0, 100, 0, sunDir)).toBe(1);

    // Tall ridge blocking the sun at ~210m
    const wall = {
      heightAt: (x: number, z: number) => (x > 60 && z < -60 ? 320 : 100),
    };
    expect(sampleTerrainHorizonSunVis(wall, 0, 100, 0, sunDir)).toBeCloseTo(0, 4);

    // Grazing ridge rising slightly above sun ray at 210m
    const horiz = Math.hypot(sunDir.x, sunDir.z);
    const sunSlope = sunDir.y / horiz;
    const grazing = {
      heightAt: (x: number, z: number) => {
        const d = Math.hypot(x, z);
        if (d > 190 && d < 230) {
          return 100 + sunSlope * d + 0.045 * d;
        }
        return 100;
      },
    };
    const grazeVis = sampleTerrainHorizonSunVis(grazing, 0, 100, 0, sunDir);
    expect(grazeVis).toBeGreaterThan(0.1);
    expect(grazeVis).toBeLessThan(0.9);

    // Below-horizon sun clamps to 0
    expect(sampleTerrainHorizonSunVis(flat, 0, 100, 0, { x: 1, y: -0.1, z: 0 })).toBe(0);

    // Real Vulcan terrain: deep caldera floor vs high sunlit rim
    const sim = new FluidSimEngine(1979);
    const enc = region('vulcan_caldera');
    sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [] });
    const calderaVis = sampleTerrainHorizonSunVis(
      sim.terrain,
      -31.5,
      114.08,
      320,
      sim.climate.config.sunDir
    );
    const highRimVis = sampleTerrainHorizonSunVis(
      sim.terrain,
      0,
      600,
      0,
      sim.climate.config.sunDir
    );
    expect(calderaVis).toBeGreaterThanOrEqual(0);
    expect(calderaVis).toBeLessThanOrEqual(1);
    expect(highRimVis).toBe(1);

    // Verify applyClimateAtmosphere resets exteriorSunVis & exteriorSunVisInitialized
    const wr = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
    wr.sunDir = new THREE.Vector3();
    wr.skyDome = { applyClimate: vi.fn() };
    wr.sunLight = new THREE.DirectionalLight();
    wr.hemiLight = new THREE.HemisphereLight();
    wr.fog = new THREE.FogExp2(0x000000, 0.001);
    wr.scratchColorA = new THREE.Color();
    wr.scratchColorB = new THREE.Color();
    wr.cockpitSunLightMode = 'cockpit';
    wr.cockpitSunLight = null;
    wr.exteriorSunVis = 0.25;
    wr.exteriorSunVisInitialized = true;
    (wr.applyClimateAtmosphere as Function).call(wr, sim.climate.config, false);
    expect(wr.exteriorSunVis).toBe(1.0);
    expect(wr.exteriorSunVisInitialized).toBe(false);
    expect((wr.sunLight as THREE.DirectionalLight).intensity).toBe(wr.sunLightBaseIntensity);
  });

  it('keeps outerTerrain sunVis and valleyAO active beyond row 4 instead of flattening to 1.0', () => {
    const checkWorlds = ['calibration', 'velvet_shear', 'borealis_fjord', 'vulcan_caldera'] as const;
    for (const worldId of checkWorlds) {
      const sim = new FluidSimEngine(1979);
      const enc = region(worldId);
      sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [] });
      const disposables: Array<{ dispose(): void }> = [];
      try {
        const land = buildHyperRealTerrain(sim.terrain, sim.climate.config, disposables);
        const outer = outerGrid(land.mesh.geometry, sim.terrain, false, sim.climate.config.sunDir);
        disposables.push(outer);
        const cols = Math.sqrt(land.mesh.geometry.getAttribute('position').count);
        const stride = 4 * (cols - 1);
        const afterRow4 = stride * 5;
        const detail = outer.getAttribute('aDetail');

        let minValleyAo = 1;
        let maxValleyAo = 0;
        for (let k = afterRow4; k < detail.count; k++) {
          const ao = detail.getZ(k);
          if (ao < minValleyAo) minValleyAo = ao;
          if (ao > maxValleyAo) maxValleyAo = ao;
        }
        expect(minValleyAo).toBeLessThan(0.90);
        expect(maxValleyAo - minValleyAo).toBeGreaterThan(0.15);

        if (worldId === 'calibration') {
          const outerLowSun = outerGrid(land.mesh.geometry, sim.terrain, false, {
            x: -0.6,
            y: 0.12,
            z: -0.79,
          });
          disposables.push(outerLowSun);
          const lowSv = outerLowSun.getAttribute('aSunVis');
          let minSunVis = 1;
          let maxSunVis = 0;
          for (let k = afterRow4; k < lowSv.count; k++) {
            const sv = lowSv.getX(k);
            if (sv < minSunVis) minSunVis = sv;
            if (sv > maxSunVis) maxSunVis = sv;
          }
          expect(minSunVis).toBeLessThan(0.30);
          expect(maxSunVis - minSunVis).toBeGreaterThan(0.50);
        }
      } finally {
        disposables.forEach((d) => d.dispose());
      }
    }
  });

  it('forwards near-sun shadow, contact occluders, and shadow tap count to worldInteractionsVisual, secretSitesVisual, and parkourMeshes', () => {
    const terrainHandle = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
      setShadowTapCount: vi.fn(),
      setCausticsChromatic: vi.fn(),
    };
    const waterHandle = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
      setShadowTapCount: vi.fn(),
      setCausticsChromatic: vi.fn(),
    };
    const biomePropsHandle = { setShadowTapCount: vi.fn() };
    const scenicLandmarks = { setShadowTapCount: vi.fn() };
    const worldInteractionsVisual = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
      setShadowTapCount: vi.fn(),
    };
    const secretSitesVisual = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
      setShadowTapCount: vi.fn(),
    };
    const parkourMeshes = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
      setShadowTapCount: vi.fn(),
    };
    const speederScene = {
      getParkourMeshes: () => parkourMeshes,
    };

    const wr = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
    wr.terrainHandle = terrainHandle;
    wr.waterHandle = waterHandle;
    wr.biomePropsHandle = biomePropsHandle;
    wr.scenicLandmarks = scenicLandmarks;
    wr.worldInteractionsVisual = worldInteractionsVisual;
    wr.secretSitesVisual = secretSitesVisual;
    wr.speederScene = speederScene;
    wr.cloudDeckHandle = null;
    wr.nearSunShadowStateOut = {
      shadowMap: null,
      shadowMatrix: new THREE.Matrix4(),
      enabled: false,
      center: { x: 0, y: 0, z: 0 },
      radiusM: 18,
    };
    wr.contactOccludersScratch = {
      leftBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      rightBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      craftHull: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      secondaryBody: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
    };

    const tex = new THREE.Texture();
    const mat = new THREE.Matrix4().makeTranslation(1, 2, 3);
    const center = { x: 4, y: 5, z: 6 };
    (wr.pushNearSunShadowTargets as Function).call(wr, tex, mat, true, center, 18.0);
    expect(worldInteractionsVisual.setNearSunShadow).toHaveBeenCalledWith(tex, mat, true, center, 18.0);
    expect(secretSitesVisual.setNearSunShadow).toHaveBeenCalledWith(tex, mat, true, center, 18.0);
    expect(parkourMeshes.setNearSunShadow).toHaveBeenCalledWith(tex, mat, true, center, 18.0);

    const mockSim = {
      getVehicleMode: () => 'on_foot',
      getOnFootState: () => ({ pos: { x: 10, y: 20, z: 30 }, yaw: 0, grounded: true, wading: false }),
    };
    (wr.updateContactOccludersForFrame as Function).call(wr, mockSim, { x: 10, y: 20, z: 30 }, 0);
    expect(worldInteractionsVisual.setContactOccluders).toHaveBeenCalledWith(wr.contactOccludersScratch);
    expect(secretSitesVisual.setContactOccluders).toHaveBeenCalledWith(wr.contactOccludersScratch);
    expect(parkourMeshes.setContactOccluders).toHaveBeenCalledWith(wr.contactOccludersScratch);

    (wr.applyQualityTierSettings as Function).call(wr, 'ULTRA');
    expect(worldInteractionsVisual.setShadowTapCount).toHaveBeenLastCalledWith(9);
    expect(secretSitesVisual.setShadowTapCount).toHaveBeenLastCalledWith(9);
    expect(parkourMeshes.setShadowTapCount).toHaveBeenLastCalledWith(9);

    (wr.applyQualityTierSettings as Function).call(wr, 'HIGH');
    expect(worldInteractionsVisual.setShadowTapCount).toHaveBeenLastCalledWith(5);
    expect(secretSitesVisual.setShadowTapCount).toHaveBeenLastCalledWith(5);
    expect(parkourMeshes.setShadowTapCount).toHaveBeenLastCalledWith(5);

    (wr.applyQualityTierSettings as Function).call(wr, 'BALANCED');
    expect(worldInteractionsVisual.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(secretSitesVisual.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(parkourMeshes.setShadowTapCount).toHaveBeenLastCalledWith(4);
    tex.dispose();
  });
});
