import { describe, expect, it } from 'vitest';
import {
  buildLenticularCloudAnchors,
  buildLivingThermalCues,
  computeWaterfallWindDeflection,
  createOrographicWaveResult,
  evalOrographicWave,
} from '../src/sim/atmosphereDynamics';
import { getClimatePreset } from '../src/sim/climate';
import { FlowField } from '../src/sim/flowField';
import { vec3 } from '../src/sim/math';
import { TerrainField } from '../src/sim/terrain';
import type { ThermalColumnDef } from '../src/sim/types';

describe('Item 3 — Leeward Mountain-Wave Rotors, Lenticular Cap Clouds, Wind-Bent Waterfalls & Living Thermals', () => {
  it('1. Orographic wave produces laminar windward ridge lift and contrasting leeward mountain-wave sink + rotor turbulence', () => {
    const out = createOrographicWaveResult();

    // Wind blowing UPHILL (+X wind into +X positive slope): pure laminar ridge lift, zero lee sink/rotor
    const windward = evalOrographicWave(out, 14, 0, 0.75, 0, 45, 0.85, 100, 0, 1.0);
    expect(windward).toBe(out); // strictly zero-GC in-place mutation
    expect(windward.ridgeLift).toBeGreaterThan(5.0);
    expect(windward.velY).toBeGreaterThan(5.0);
    expect(windward.leeSink).toBe(0);
    expect(windward.rotorTurbulence).toBe(0);

    // Wind blowing DOWNHILL (+X wind over -X leeward slope): strong mountain-wave sink + trapped hydraulic rotor!
    const leeward = evalOrographicWave(out, 14, 0, -0.75, 0, 65, 0.85, 100, 0, 1.0);
    expect(leeward).toBe(out);
    const leeSinkLow = leeward.leeSink;
    const rotorLow = leeward.rotorTurbulence;
    expect(leeward.ridgeLift).toBe(0);
    expect(leeSinkLow).toBeGreaterThan(3.5);
    expect(rotorLow).toBeGreaterThan(0.35);

    // High altitude (380 m AGL) decays surface rotor turbulence & leeward sink cleanly
    const highLee = evalOrographicWave(out, 14, 0, -0.75, 0, 380, 0.85, 100, 0, 1.0);
    expect(highLee.leeSink).toBeLessThan(leeSinkLow * 0.4);
    expect(highLee.rotorTurbulence).toBeLessThan(rotorLow * 0.25);

    // Continuity check across slopeDot = -0.5 threshold (zero step jump!)
    evalOrographicWave(out, 10, 0, -0.051, 0, 50, 0.5, 0, 0, 1.0);
    expect(out.leeSink).toBeLessThan(0.05);
  });

  it('2. FlowField.sample integrates leeSink & rotorTurbulence cleanly against real TerrainField slopes', () => {
    const terrain = new TerrainField({
      biome: 'aurelia_mesa',
      seed: 1979,
      baseAltitude: 10,
      maxRelief: 240,
      canyonDepth: 0.65,
      ridgeSharpness: 1.8,
      safeCorridorWidth: 180,
      safeCorridorCenterX: 0,
      plateauTerracing: 0.2,
      climateId: 'alpine_mountains',
    });

    const field = new FlowField();
    // Strong uniform eastward (+X) crosswind via a deep shear layer
    field.reset(
      [
        {
          id: 'alpine_wind',
          altitude: 800,
          thickness: 60,
          upperWind: vec3(16, 0, 0),
          lowerWind: vec3(16, 0, 0),
          radius: 3000,
          centerX: 0,
          centerZ: 0,
          phaseOffset: 0,
        },
      ],
      []
    );

    // Scan terrain to locate one clear windward face (dh/dx > 0.35) and one clear leeward face (dh/dx < -0.35)
    let windwardPos: { x: number; y: number; z: number } | null = null;
    let leewardPos: { x: number; y: number; z: number } | null = null;
    for (let x = -700; x <= 700 && (!windwardPos || !leewardPos); x += 40) {
      for (let z = -700; z <= 700 && (!windwardPos || !leewardPos); z += 40) {
        const ts = terrain.sample(vec3(x, 300, z));
        if (ts.overWater) continue;
        if (!windwardPos && ts.slopeGradX > 0.45) {
          windwardPos = vec3(x, ts.height + 55, z);
        }
        if (!leewardPos && ts.slopeGradX < -0.45) {
          leewardPos = vec3(x, ts.height + 55, z);
        }
      }
    }

    expect(windwardPos).not.toBeNull();
    expect(leewardPos).not.toBeNull();

    const sWindward = field.sample(windwardPos!, 2.0, undefined, terrain);
    const sLeeward = field.sample(leewardPos!, 2.0, undefined, terrain);

    expect(sWindward.ridgeLift ?? 0).toBeGreaterThan(2.5);
    expect(sWindward.leeSink ?? 0).toBe(0);
    expect(sLeeward.leeSink ?? 0).toBeGreaterThan(1.8);
    expect(sLeeward.rotorTurbulence ?? 0).toBeGreaterThan(0.2);
    expect(sLeeward.turbulence).toBeGreaterThan(sWindward.turbulence);
  });

  it('3. Wind-bent waterfall deflection scales with sqrt(H/g) & wind speed and never bends water backward into cliff', () => {
    const out = vec3(0, 0, 0);
    const facingEast = vec3(1, 0, 0);

    // Crosswind (+Z) bends waterfall smoothly downwind (+Z)
    const d1 = computeWaterfallWindDeflection(out, 0, 12, facingEast, 100, 9.80665);
    expect(d1).toBe(out);
    expect(d1.z).toBeGreaterThan(10);
    expect(Math.abs(d1.x)).toBeLessThan(0.01);

    // Taller drop (or lower gravity like Saturnia) increases fall time t_f = sqrt(2H/g) -> greater deflection
    const outLowG = vec3(0, 0, 0);
    computeWaterfallWindDeflection(outLowG, 0, 12, facingEast, 100, 5.6);
    expect(outLowG.z).toBeGreaterThan(d1.z);

    // Strong headwind blowing directly INTO the cliff (-X when cliff faces +X) is clamped so water never clips rock!
    const intoCliff = vec3(0, 0, 0);
    computeWaterfallWindDeflection(intoCliff, -28, 6, facingEast, 110, 9.80665);
    expect(intoCliff.x).toBeGreaterThanOrEqual(-0.61);
    expect(intoCliff.z).toBeGreaterThan(4);
  });

  it('4. Deterministic lenticular cap cloud anchors find alpine mountain ridges and stay empty over flat ocean', () => {
    const alpineTerrain = new TerrainField({
      biome: 'aurelia_mesa',
      seed: 1979,
      baseAltitude: 10,
      maxRelief: 250,
      canyonDepth: 0.6,
      ridgeSharpness: 1.9,
      safeCorridorWidth: 180,
      safeCorridorCenterX: 0,
      plateauTerracing: 0.15,
      climateId: 'alpine_mountains',
    });
    const alpineClimate = getClimatePreset('alpine_mountains');
    const wind = vec3(10, 0, 4);

    const anchors = buildLenticularCloudAnchors(alpineTerrain, alpineClimate, wind);
    expect(anchors.length).toBeGreaterThanOrEqual(2);
    for (const lc of anchors) {
      const groundH = alpineTerrain.heightAt(lc.x, lc.z);
      // Every lenticular cloud sits cleanly above local terrain & elongated across wind
      expect(lc.y).toBeGreaterThan(groundH + 20);
      expect(lc.radiusX).toBeGreaterThan(lc.radiusZ);
    }

    // Open ocean climate returns zero mountain lenticular clouds
    const oceanClimate = getClimatePreset('open_ocean');
    expect(buildLenticularCloudAnchors(alpineTerrain, oceanClimate, wind).length).toBe(0);
  });

  it('5. Living sky thermal cues align 1-to-1 with real FlowField thermals and adapt accurately per climate', () => {
    const thermals: ThermalColumnDef[] = [
      { id: 'th_1', x: 220, z: -420, baseY: 35, topY: 310, radius: 75, peakUpdraft: 10 },
      { id: 'th_2', x: -340, z: -780, baseY: 40, topY: 340, radius: 90, peakUpdraft: 12 },
    ];

    const desertCues = buildLivingThermalCues(thermals, getClimatePreset('arid_desert'));
    expect(desertCues.length).toBe(2);
    expect(desertCues[0].x).toBe(220);
    expect(desertCues[0].z).toBe(-420);
    expect(desertCues[0].hasDustWhorl).toBe(true);
    expect(desertCues[0].hasCumulusCap).toBe(false);
    expect(desertCues[0].birdKind).toBe('kestrel');

    const jungleCues = buildLivingThermalCues(thermals, getClimatePreset('tropical_jungle'));
    expect(jungleCues[0].hasDustWhorl).toBe(false);
    expect(jungleCues[0].hasCumulusCap).toBe(true);
    expect(jungleCues[0].birdKind).toBe('macaw');

    const oceanCues = buildLivingThermalCues(thermals, getClimatePreset('open_ocean'));
    expect(oceanCues[0].birdKind).toBe('seabird');
  });

  it('6. Full NaN / Infinity resilience across atmospheric dynamics helpers', () => {
    const wOut = createOrographicWaveResult();
    evalOrographicWave(
      wOut,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN
    );
    expect(Number.isFinite(wOut.ridgeLift)).toBe(true);
    expect(Number.isFinite(wOut.leeSink)).toBe(true);
    expect(Number.isFinite(wOut.rotorTurbulence)).toBe(true);
    expect(Number.isFinite(wOut.velY)).toBe(true);

    const wfOut = vec3(0, 0, 0);
    computeWaterfallWindDeflection(
      wfOut,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      vec3(Number.NaN, 0, Number.NaN),
      Number.NaN,
      Number.NaN
    );
    expect(Number.isFinite(wfOut.x)).toBe(true);
    expect(Number.isFinite(wfOut.y)).toBe(true);
    expect(Number.isFinite(wfOut.z)).toBe(true);
  });
});
