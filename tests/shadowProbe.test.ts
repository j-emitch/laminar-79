import { describe, expect, it } from 'vitest';
import { getClimatePreset } from '../src/sim/climate';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import {
  applyLightingPresetToClimate,
  createSolarOcclusionSample,
  formatLightingPresetLabel,
  nextLightingPreset,
  sampleSolarOcclusion,
} from '../src/sim/shadowProbe';
import { TerrainField } from '../src/sim/terrain';
import type { AircraftState, ScenicLandmarkDef } from '../src/sim/types';

describe('Item 5 — Solar Cliff/Arch Occlusion Probe, Desert Heat-Haze Shimmer & Time-of-Day Presets', () => {
  it('1. Time-of-day presets shift solar elevation monotonically (High Noon > Golden Hour > Alpenglow) while preserving azimuth', () => {
    expect(nextLightingPreset('golden_hour')).toBe('high_noon');
    expect(nextLightingPreset('high_noon')).toBe('alpenglow');
    expect(nextLightingPreset('alpenglow')).toBe('golden_hour');
    expect(formatLightingPresetLabel('high_noon')).toBe('HIGH NOON');
    expect(formatLightingPresetLabel('alpenglow')).toBe('ALPENGLOW');

    const base = getClimatePreset('alpine_mountains');
    const noon = applyLightingPresetToClimate(base, 'high_noon');
    const golden = applyLightingPresetToClimate(base, 'golden_hour');
    const alpen = applyLightingPresetToClimate(base, 'alpenglow');

    expect(noon.sunDir.y).toBeGreaterThan(golden.sunDir.y + 0.3);
    expect(golden.sunDir.y).toBeGreaterThan(alpen.sunDir.y + 0.15);
    expect(alpen.sunDir.y).toBeGreaterThan(0.12);
    // Horizontal azimuth direction preserved
    const baseAz = Math.atan2(base.sunDir.x, base.sunDir.z);
    expect(Math.atan2(noon.sunDir.x, noon.sunDir.z)).toBeCloseTo(baseAz, 4);
    expect(Math.atan2(alpen.sunDir.x, alpen.sunDir.z)).toBeCloseTo(baseAz, 4);
  });

  it('2. Terrain solar occlusion ray-probe detects shadowed alpine canyons (< 0.25) vs open sunlit sky (> 0.9)', () => {
    const terrain = new TerrainField({
      biome: 'aurelia_mesa',
      seed: 1979,
      baseAltitude: 10,
      maxRelief: 260,
      canyonDepth: 0.72,
      ridgeSharpness: 2.0,
      safeCorridorWidth: 160,
      safeCorridorCenterX: 0,
      plateauTerracing: 0.15,
      climateId: 'alpine_mountains',
    });

    // Low grazing sun from +X (Alpenglow elevation ~10°)
    const lowSun = vec3(0.985, 0.174, 0);
    const out = createSolarOcclusionSample();

    // High open sunlit sky above all peaks -> full direct sunlight
    const open = sampleSolarOcclusion(out, vec3(0, 520, 0), lowSun, 4, 480, 0, terrain);
    expect(open).toBe(out); // strictly zero-GC
    expect(open.directSunlight).toBeGreaterThan(0.95);
    expect(open.terrainShadow).toBe(0);
    expect(open.shadeOatDropC).toBe(0);

    // Find a valley point lying west (-X) of a much taller ridge to the east (+X)
    let foundShadowed = false;
    for (let x = -700; x <= 500 && !foundShadowed; x += 45) {
      for (let z = -700; z <= 700 && !foundShadowed; z += 45) {
        const hHere = terrain.heightAt(x, z);
        const hEast = terrain.heightAt(x + 170, z);
        if (hEast - hHere > 95) {
          sampleSolarOcclusion(out, vec3(x, hHere + 18, z), lowSun, 4, 18, 0, terrain);
          if (out.directSunlight < 0.25) {
            expect(out.terrainShadow).toBeGreaterThan(0.8);
            expect(out.shadeOatDropC).toBeLessThan(-1.8);
            foundShadowed = true;
          }
        }
      }
    }
    expect(foundShadowed).toBe(true);
  });

  it('3. Scenic arch landmark casts a crisp cockpit shadow directly underneath the crown and clears above it', () => {
    const arch: ScenicLandmarkDef = {
      id: 'test_ice_arch',
      kind: 'ice_arch',
      pos: vec3(0, 20, 0),
      yaw: 0,
      span: 84,
      height: 76,
    };
    const out = createSolarOcclusionSample();
    const sunOverhead = vec3(0, 1, 0);

    // Directly underneath the arch crown (y = 45 < crown ~ 80..110) -> strong landmark shadow!
    sampleSolarOcclusion(out, vec3(0, 45, 0), sunOverhead, 0, 25, 0, undefined, [arch]);
    expect(out.landmarkShadow).toBeGreaterThan(0.8);
    expect(out.directSunlight).toBeLessThan(0.22);

    // Above the arch crown (y = 135) -> pure unobstructed sunlight!
    sampleSolarOcclusion(out, vec3(0, 135, 0), sunOverhead, 0, 115, 0, undefined, [arch]);
    expect(out.landmarkShadow).toBe(0);
    expect(out.directSunlight).toBeGreaterThan(0.95);

    // Rotated arch (yaw = +PI/2 -> Three.js +X local span maps to world -Z/+Z!)
    // Point at (0, 45, -35) lies along the rotated span -> occluded; point at (35, 45, 0) lies perpendicular -> clear!
    const rotatedArch: ScenicLandmarkDef = {
      id: 'rotated_arch',
      kind: 'desert_arch',
      pos: vec3(0, 20, 0),
      yaw: Math.PI / 2,
      span: 90,
      height: 76,
    };
    sampleSolarOcclusion(out, vec3(0, 45, -32), sunOverhead, 36, 25, 0, undefined, [rotatedArch]);
    expect(out.landmarkShadow).toBeGreaterThan(0.5);
    sampleSolarOcclusion(out, vec3(35, 45, 0), sunOverhead, 36, 25, 0, undefined, [rotatedArch]);
    expect(out.landmarkShadow).toBeLessThan(0.05);

    // Non-arch cylindrical landmark (observatory / spire): sun coming from +X casts shadow on -X leeward side
    const spire: ScenicLandmarkDef = {
      id: 'test_spire',
      kind: 'observatory_dome',
      pos: vec3(80, 10, 0),
      yaw: 0,
      span: 60,
      height: 90,
    };
    sampleSolarOcclusion(out, vec3(0, 40, 0), vec3(0.96, 0.28, 0), 15, 30, 0, undefined, [spire]);
    expect(out.landmarkShadow).toBeGreaterThan(0.7);
    expect(out.directSunlight).toBeLessThan(0.35);
    // Sunlit side (+X of spire) stays fully clear
    sampleSolarOcclusion(out, vec3(150, 40, 0), vec3(0.96, 0.28, 0), 15, 30, 0, undefined, [spire]);
    expect(out.landmarkShadow).toBe(0);
  });

  it('4. Sahara-Prime heat-haze shimmer activates over hot sunlit low-AGL desert floor and vanishes in cold or shaded air', () => {
    const out = createSolarOcclusionSample();
    const sun = vec3(0, 0.78, -0.62);

    // Hot sunlit desert skim (+42°C, 22 m AGL) -> strong heat shimmer
    sampleSolarOcclusion(out, vec3(0, 30, 0), sun, 42, 22, 0);
    expect(out.heatShimmer).toBeGreaterThan(0.75);

    // Cold Alpine skim (-4°C, 22 m AGL) -> zero heat shimmer
    sampleSolarOcclusion(out, vec3(0, 30, 0), sun, -4, 22, 0);
    expect(out.heatShimmer).toBe(0);

    // High altitude above Sahara (+42°C, 160 m AGL) -> zero surface heat shimmer
    sampleSolarOcclusion(out, vec3(0, 170, 0), sun, 42, 160, 0);
    expect(out.heatShimmer).toBe(0);

    // Inside deep arch shadow (+42°C, 22 m AGL, occluded sun) -> heat shimmer suppressed!
    const arch: ScenicLandmarkDef = {
      id: 'desert_arch',
      kind: 'desert_arch',
      pos: vec3(0, 10, 0),
      yaw: 0,
      span: 90,
      height: 70,
    };
    sampleSolarOcclusion(out, vec3(0, 30, 0), vec3(0, 1, 0), 42, 20, 0, undefined, [arch]);
    expect(out.heatShimmer).toBe(0);
  });

  it('5. Engine integration populates directSunlight & heatShimmer on frame-0 and supports live setLightingPreset', () => {
    const sim = new FluidSimEngine(505);
    sim.initWorld({
      encounterId: 'sahara_lighting_test',
      title: 'Sahara',
      subtitle: 'Lighting & Shimmer',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      terrainConfig: {
        biome: 'hyperion_trench',
        seed: 79,
        baseAltitude: 10,
        maxRelief: 0,
        canyonDepth: 0,
        ridgeSharpness: 1,
        safeCorridorWidth: 500,
        safeCorridorCenterX: 0,
        plateauTerracing: 0,
        climateId: 'arid_desert',
      },
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: true,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: vec3(0, 32, 0),
          vel: vec3(0, 0, -75),
        },
      ],
    });
    const p = sim.getPlayer() as AircraftState;
    expect(p.aero.directSunlight).toBeGreaterThan(0.9);
    expect(p.aero.heatShimmer).toBeGreaterThan(0.5);

    sim.setLightingPreset('alpenglow');
    expect(sim.lightingPreset).toBe('alpenglow');
    expect(sim.climate.config.sunDir.y).toBeLessThan(0.22);

    sim.setLightingPreset('high_noon');
    expect(sim.climate.config.sunDir.y).toBeGreaterThan(0.7);

    // Verify vertical sunDir fallback when base climate has zero horizontal component (0, 1, 0)
    const verticalBase = { ...getClimatePreset('arid_desert'), sunDir: vec3(0, 1, 0) };
    const alpenVert = applyLightingPresetToClimate(verticalBase, 'alpenglow');
    expect(alpenVert.sunDir.y).toBeCloseTo(0.175, 2);
    expect(Math.hypot(alpenVert.sunDir.x, alpenVert.sunDir.z)).toBeGreaterThan(0.9);

    // Verify radiative shade OAT cooling & immediate setLightingPreset refresh under an arch!
    // Place the arch crown squarely on the High Noon sun ray from player (0, 32, 0)
    const noonSun = sim.climate.config.sunDir;
    const tRay = (78 - 32) / noonSun.y;
    const archLm: ScenicLandmarkDef = {
      id: 'pause_arch',
      kind: 'desert_arch',
      pos: vec3(noonSun.x * tRay, 10, noonSun.z * tRay),
      yaw: 0,
      span: 90,
      height: 70,
    };
    const tempUnshaded = p.aero.tempC ?? 40;
    sim.landmarks.push(archLm);
    // Under high_noon, ray hits the arch crown -> immediate shade & cooler radiative OAT!
    sim.setLightingPreset('high_noon');
    expect(p.aero.directSunlight).toBeLessThan(0.25);
    expect(p.aero.tempC ?? 40).toBeLessThan(tempUnshaded - 1.5);
    // Switching to alpenglow drops the solar ray cleanly beneath the arch crown -> sunlight returns!
    sim.setLightingPreset('alpenglow');
    expect(p.aero.directSunlight).toBeGreaterThan(0.85);
  });

  it('6. Strictly zero-GC and full NaN / Infinity resilience', () => {
    const out = createSolarOcclusionSample();
    const res = sampleSolarOcclusion(
      out,
      vec3(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      vec3(Number.NaN, Number.NaN, Number.NaN),
      Number.NaN,
      Number.NaN,
      Number.NaN
    );
    expect(res).toBe(out);
    expect(Number.isFinite(res.directSunlight)).toBe(true);
    expect(Number.isFinite(res.terrainShadow)).toBe(true);
    expect(Number.isFinite(res.landmarkShadow)).toBe(true);
    expect(Number.isFinite(res.shadeOatDropC)).toBe(true);
    expect(Number.isFinite(res.heatShimmer)).toBe(true);
  });
});
