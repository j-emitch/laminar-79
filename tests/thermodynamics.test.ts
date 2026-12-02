import { describe, expect, it } from 'vitest';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import {
  classifySurfaceWakeKind,
  computeDewpointC,
  computeIsentropicCooledTempC,
  createAeroThermoState,
  stepAeroThermodynamics,
  SURFACE_WAKE_MAX_AGL_M,
  type AeroThermoInput,
} from '../src/sim/thermodynamics';
import type { AircraftState } from '../src/sim/types';

function makeThermoInput(overrides: Partial<AeroThermoInput> = {}): AeroThermoInput {
  return {
    tier: 'sol_drifter',
    tempC: 24,
    humidity: 0.85,
    rho: 1.19,
    airspeed: 88,
    dynamicPressure: 0.5 * 1.19 * 88 * 88,
    cl: 1.15,
    prandtlGlauertFactor: 1.04,
    separationX: 0.96,
    liftTotalN: 34_000,
    wingspanM: 10.2,
    throttle: 0.65,
    aglM: 180,
    overWater: false,
    climateId: 'tropical_jungle',
    biome: 'calypso_canyon',
    dt: 1 / 120,
    ...overrides,
  };
}

describe('Item 2 — Dewpoint Wing/LEX Vapor Condensation & Ground-Effect Downwash Surface Wakes', () => {
  it('1. Magnus-Tetens dewpoint matches standard psychrometric benchmarks across climates', () => {
    // 100% RH -> dewpoint equals ambient temperature
    expect(computeDewpointC(20, 1.0)).toBeCloseTo(20, 2);
    // 20°C @ 50% RH -> standard psychrometric table: 9.26°C
    expect(computeDewpointC(20, 0.5)).toBeCloseTo(9.26, 1);
    // Calypso humid jungle: 30°C @ 88% RH -> ~27.76°C (narrow 2.2°C dewpoint spread)
    const tdCalypso = computeDewpointC(30, 0.88);
    expect(tdCalypso).toBeGreaterThan(27.4);
    expect(tdCalypso).toBeLessThan(28.1);
    // Sahara-Prime arid desert: 42°C @ 18% RH -> ~12.64°C (huge 29.4°C spread)
    const tdSahara = computeDewpointC(42, 0.18);
    expect(tdSahara).toBeGreaterThan(12.2);
    expect(tdSahara).toBeLessThan(13.1);
    // Always Td <= T
    expect(computeDewpointC(-8, 0.95)).toBeLessThanOrEqual(-8);
  });

  it('2. Isentropic adiabatic suction cooling drops temperature monotonically with Cp and q', () => {
    const t0 = computeIsentropicCooledTempC(20, 101_325, 0, -1.5);
    expect(t0).toBeCloseTo(20, 4);

    // Exact analytic check: (91325 / 101325)^(2/7) * 293.15 - 273.15 = 11.42°C
    const tExact = computeIsentropicCooledTempC(20, 101_325, 5_000, -2.0);
    const expected = 293.15 * Math.pow(91_325 / 101_325, 2 / 7) - 273.15;
    expect(tExact).toBeCloseTo(expected, 4);

    // Higher dynamic pressure cools further
    const tLowQ = computeIsentropicCooledTempC(20, 101_325, 2_000, -1.8);
    const tHighQ = computeIsentropicCooledTempC(20, 101_325, 6_000, -1.8);
    expect(tHighQ).toBeLessThan(tLowQ);
  });

  it('3. Humid Calypso/Pelagia high-G pull triggers strong vapor cones while dry Sahara air stays clear', () => {
    // Humid tropical high-CL pull
    const humidState = createAeroThermoState();
    const humidInput = makeThermoInput({
      tempC: 28,
      humidity: 0.88,
      airspeed: 92,
      dynamicPressure: 0.5 * 1.18 * 92 * 92,
      cl: 1.25,
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(humidState, humidInput);
    }
    expect(humidState.suctionTempC).toBeLessThan(humidState.dewpointC);
    expect(humidState.condensationIntensity).toBeGreaterThan(0.65);
    expect(humidState.tipVortexCondensation).toBeGreaterThan(0.8);

    // Calm 1-G level cruise in Calypso stays free of spurious vapor cones
    const cruiseState = createAeroThermoState();
    const cruiseInput = makeThermoInput({
      tempC: 28,
      humidity: 0.82,
      airspeed: 66,
      dynamicPressure: 0.5 * 1.18 * 66 * 66,
      cl: 0.28,
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(cruiseState, cruiseInput);
    }
    expect(cruiseState.condensationIntensity).toBeLessThan(0.08);

    // Identical high-CL pull in arid Sahara-Prime desert (42°C, 18% RH) produces ZERO condensation
    const desertState = createAeroThermoState();
    const desertInput = makeThermoInput({
      tempC: 42,
      humidity: 0.18,
      rho: 1.12,
      airspeed: 92,
      dynamicPressure: 0.5 * 1.12 * 92 * 92,
      cl: 1.25,
      climateId: 'arid_desert',
      biome: 'hyperion_trench',
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(desertState, desertInput);
    }
    expect(desertState.suctionTempC).toBeGreaterThan(desertState.dewpointC);
    expect(desertState.condensationIntensity).toBeLessThan(0.02);
    expect(desertState.tipVortexCondensation).toBeLessThan(0.02);
  });

  it('4. Ground-effect downwash surface wakes scale with AGL, classify media accurately, and support T2 hover', () => {
    // Exact medium classification including canonical biome pairings & Grand Traverse blended biomes
    expect(classifySurfaceWakeKind(true, 'open_ocean', 'saturnia_spires', 22)).toBe('water');
    expect(classifySurfaceWakeKind(false, 'alpine_mountains', 'aurelia_mesa', -4)).toBe('snow');
    expect(classifySurfaceWakeKind(false, 'arid_desert', 'hyperion_trench', 42)).toBe('sand');
    expect(classifySurfaceWakeKind(false, 'tropical_jungle', 'calypso_canyon', 29)).toBe('foliage');
    // Explicit climateId overrides mismatched biome ID cleanly
    expect(classifySurfaceWakeKind(false, 'alpine_mountains', 'saturnia_spires', 4)).toBe('snow');
    expect(classifySurfaceWakeKind(false, 'tropical_jungle', 'saturnia_spires', 26)).toBe('foliage');
    expect(
      classifySurfaceWakeKind(false, 'grand_traverse', 'orrery_lab', 25, {
        alpine: 0.1,
        jungle: 0.1,
        desert: 0.75,
        ocean: 0.05,
      })
    ).toBe('sand');
    expect(
      classifySurfaceWakeKind(false, 'grand_traverse', 'orrery_lab', 10, {
        alpine: 0.7,
        jungle: 0.15,
        desert: 0.1,
        ocean: 0.05,
      })
    ).toBe('snow');

    // Low water skim (5 m AGL) kicks up strong water spray rooster-tail wake
    const lowWater = createAeroThermoState();
    const lowWaterIn = makeThermoInput({
      aglM: 5.5,
      overWater: true,
      airspeed: 78,
      liftTotalN: 12_500,
      cl: 0.55,
      climateId: 'open_ocean',
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(lowWater, lowWaterIn);
    }
    expect(lowWater.surfaceWakeKind).toBe('water');
    expect(lowWater.surfaceWakeIntensity).toBeGreaterThan(0.45);
    expect(lowWater.downwashSpeedMs).toBeGreaterThan(4.5);

    // High altitude (> 35 m AGL) cleanly disables surface wake
    const highState = createAeroThermoState();
    const highIn = makeThermoInput({
      aglM: SURFACE_WAKE_MAX_AGL_M + 8,
      overWater: true,
      airspeed: 78,
      liftTotalN: 12_500,
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(highState, highIn);
    }
    expect(highState.surfaceWakeIntensity).toBe(0);
    expect(highState.surfaceWakeKind).toBe('none');

    // Tier 2 Velvet Saucer slow hover cushion kicks up sand/water wake even at V = 5 m/s!
    const saucerHover = createAeroThermoState();
    const saucerIn = makeThermoInput({
      tier: 'velvet_saucer',
      airspeed: 5,
      dynamicPressure: 15,
      liftTotalN: 10_600,
      throttle: 0.75,
      aglM: 5.0,
      overWater: false,
      climateId: 'arid_desert',
      biome: 'hyperion_trench',
      tempC: 41,
    });
    for (let i = 0; i < 60; i++) {
      stepAeroThermodynamics(saucerHover, saucerIn);
    }
    expect(saucerHover.surfaceWakeKind).toBe('sand');
    expect(saucerHover.surfaceWakeIntensity).toBeGreaterThan(0.45);
  });

  it('5. Engine integration populates frame-0 & 120Hz thermo telemetry and computes true water-surface AGL', () => {
    const sim = new FluidSimEngine(4242);
    sim.initWorld({
      encounterId: 'pelagia_skim_test',
      title: 'Pelagia Skim',
      subtitle: 'Surface Wake Test',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      terrainConfig: {
        biome: 'saturnia_spires',
        seed: 79,
        baseAltitude: -18,
        maxRelief: 0,
        canyonDepth: 0,
        ridgeSharpness: 1,
        safeCorridorWidth: 500,
        safeCorridorCenterX: 0,
        plateauTerracing: 0,
        waterLevel: 12,
        climateId: 'open_ocean',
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
          // 5.5 m above the 12 m ocean surface (even though seabed is 30 m deeper!)
          pos: vec3(0, 17.5, 0),
          vel: vec3(0, 0, -76),
        },
      ],
    });

    const p0 = sim.getPlayer() as AircraftState;
    expect(Number.isFinite(p0.aero.dewpointC)).toBe(true);
    expect(p0.aero.surfaceWakeKind).toBe('water');
    expect(p0.aero.surfaceWakeIntensity).toBeGreaterThan(0.2);

    const keys = { player: createEmptyRawKeys() };
    for (let i = 0; i < 30; i++) {
      sim.step(keys, 1 / 120);
    }
    const p1 = sim.getPlayer() as AircraftState;
    expect(Number.isFinite(p1.aero.condensationIntensity)).toBe(true);
    expect(p1.aero.surfaceWakeKind).toBe('water');
    expect(p1.aero.surfaceWakeIntensity).toBeGreaterThan(0.2);

    // Negative check: 40 m true AGL above the SAME 30 m-deep ocean (pos.y = 52 m > waterLevel + 35 m)
    // MUST produce zero surface wake (verifies waterDepth is NOT double-subtracted!)
    sim.initWorld({
      encounterId: 'pelagia_high_agl_test',
      title: 'Pelagia High AGL',
      subtitle: 'No Phantom Wake',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      terrainConfig: {
        biome: 'saturnia_spires',
        seed: 79,
        baseAltitude: -18,
        maxRelief: 0,
        canyonDepth: 0,
        ridgeSharpness: 1,
        safeCorridorWidth: 500,
        safeCorridorCenterX: 0,
        plateauTerracing: 0,
        waterLevel: 12,
        climateId: 'open_ocean',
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
          pos: vec3(0, 52, 0),
          vel: vec3(0, 0, -76),
          autoTrim: true,
        },
      ],
    });
    const high0 = sim.getPlayer() as AircraftState;
    expect(high0.aero.agl).toBeCloseTo(40, 1);
    expect(high0.aero.surfaceWakeIntensity).toBe(0);
    expect(high0.aero.surfaceWakeKind).toBe('none');
    for (let i = 0; i < 30; i++) {
      sim.step(keys, 1 / 120);
    }
    const high1 = sim.getPlayer() as AircraftState;
    expect(high1.aero.surfaceWakeIntensity).toBe(0);
    expect(high1.aero.surfaceWakeKind).toBe('none');
  });

  it('6. Strictly zero-GC in-place mutation and full NaN/Infinity resilience', () => {
    const state = createAeroThermoState();
    const out = stepAeroThermodynamics(state, makeThermoInput());
    expect(out).toBe(state);

    // Corrupt both state and inputs with NaN / Infinity
    state.condensationIntensity = Number.NaN;
    state.tipVortexCondensation = Number.POSITIVE_INFINITY;
    state.surfaceWakeIntensity = Number.NaN;
    const recovered = stepAeroThermodynamics(
      state,
      makeThermoInput({
        tempC: Number.NaN,
        humidity: Number.NaN,
        rho: Number.NEGATIVE_INFINITY,
        airspeed: Number.NaN,
        dynamicPressure: Number.NaN,
        cl: Number.NaN,
        prandtlGlauertFactor: Number.NaN,
        separationX: Number.NaN,
        liftTotalN: Number.NaN,
        wingspanM: Number.NaN,
        throttle: Number.NaN,
        aglM: Number.NaN,
        dt: Number.NaN,
      })
    );
    expect(recovered).toBe(state);
    expect(Number.isFinite(recovered.dewpointC)).toBe(true);
    expect(Number.isFinite(recovered.suctionTempC)).toBe(true);
    expect(Number.isFinite(recovered.condensationIntensity)).toBe(true);
    expect(Number.isFinite(recovered.tipVortexCondensation)).toBe(true);
    expect(Number.isFinite(recovered.downwashSpeedMs)).toBe(true);
    expect(Number.isFinite(recovered.surfaceWakeIntensity)).toBe(true);
    expect(Number.isFinite(recovered.surfaceWakeRadiusM)).toBe(true);
  });
});
