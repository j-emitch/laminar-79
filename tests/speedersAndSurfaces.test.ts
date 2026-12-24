import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { getClimatePreset, type ClimateConfig } from '../src/sim/climate';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { REGION_RADIUS } from '../src/sim/passage';
import { surfaceAt } from '../src/sim/swell';
import {
  getClimateIdForBiome,
  getTerrainPreset,
  TerrainField,
  type TerrainBiomeId,
} from '../src/sim/terrain';
import {
  ALL_SURFACE_MATERIALS,
  createEmptySpeederControl,
  createEmptySurfaceSample,
  type HoverboardState,
  type SpeederControlInput,
  type SurfaceMaterialKind,
  type SurfaceMaterialSample,
  type WindsurfState,
} from '../src/sim/vehicleMode';
import {
  createHoverboardState,
  stepHoverboardDynamics,
} from '../src/speeders/hoverboardDynamics';
import {
  createWindsurfState,
  stepWindsurfDynamics,
} from '../src/speeders/windsurfDynamics';
import {
  getGroundRampsForBiome,
  sampleGroundRamp,
  type GroundRampDef,
} from '../src/surface/groundRamps';
import {
  getWorldLandingDocks,
  sampleDockSurface,
  type LandingDockDef,
} from '../src/surface/shoreDocks';
import {
  createSpeederPropRuntime,
  getSpeederPropsForBiome,
  type SpeederPropDef,
  type SpeederPropKind,
} from '../src/surface/speederProps';
import { sampleSurfaceMaterial } from '../src/surface/surfacePhysics';
import {
  createEmptyWaterSample,
  getWaterWaveProfile,
  sampleWaterSurface,
} from '../src/surface/waterWaves';

const ALL_BIOMES: readonly TerrainBiomeId[] = [
  'aurelia_mesa',
  'calypso_canyon',
  'saturnia_spires',
  'hyperion_trench',
  'orrery_lab',
  'obsidian_caldera',
  'aurora_fjord',
  'orion_ridge',
] as const;

const NON_WATER_MATERIALS: readonly SurfaceMaterialKind[] = ALL_SURFACE_MATERIALS.filter(
  (m) => m !== 'water'
);

const DT = 1 / 120;

const BASE_UPGRADES = {
  governorStripped: false,
  harmonicCapacitor: false,
  counterRotatingRotor: false,
  vortexSculptor: false,
  laminarBoundaryPump: false,
};

interface BiomeEnv {
  biome: TerrainBiomeId;
  terrain: TerrainField;
  climate: ClimateConfig;
  docks: LandingDockDef[];
}

function buildBiomeEnv(biome: TerrainBiomeId): BiomeEnv {
  const terrain = new TerrainField(getTerrainPreset(biome));
  const climate = getClimatePreset(getClimateIdForBiome(biome));
  const docks = getWorldLandingDocks(biome, terrain, climate);
  return { biome, terrain, climate, docks };
}

const BIOME_ENVS: Record<TerrainBiomeId, BiomeEnv> = {
  aurelia_mesa: buildBiomeEnv('aurelia_mesa'),
  calypso_canyon: buildBiomeEnv('calypso_canyon'),
  saturnia_spires: buildBiomeEnv('saturnia_spires'),
  hyperion_trench: buildBiomeEnv('hyperion_trench'),
  orrery_lab: buildBiomeEnv('orrery_lab'),
  obsidian_caldera: buildBiomeEnv('obsidian_caldera'),
  aurora_fjord: buildBiomeEnv('aurora_fjord'),
  orion_ridge: buildBiomeEnv('orion_ridge'),
};

function makeControl(overrides: Partial<SpeederControlInput> = {}): SpeederControlInput {
  return { ...createEmptySpeederControl(), ...overrides };
}

function makeFlatDockAt(x: number, z: number, deckY: number, sizeM = 1400): LandingDockDef {
  return {
    id: 'test_wide_dock',
    name: 'Wide Alloy Test Deck',
    kind: 'aircraft_pad',
    pos: { x, y: deckY, z },
    yawRad: 0,
    lengthM: sizeM,
    widthM: sizeM,
    deckY,
    hasRampToWater: false,
    accentColorHex: '#d9922b',
  };
}

function assertFiniteVec3(v: { x: number; y: number; z: number }, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z`).toBe(true);
}

function assertUnitUpNormal(n: { x: number; y: number; z: number }, label: string): void {
  assertFiniteVec3(n, label);
  const len = Math.hypot(n.x, n.y, n.z);
  expect(len, `${label} length`).toBeCloseTo(1, 3);
  expect(n.y, `${label}.y`).toBeGreaterThan(0);
}

function assertFiniteHoverboard(state: HoverboardState, label: string): void {
  assertFiniteVec3(state.pos, `${label}.pos`);
  assertFiniteVec3(state.vel, `${label}.vel`);
  const nums: Array<[string, number]> = [
    ['yaw', state.yaw],
    ['pitch', state.pitch],
    ['roll', state.roll],
    ['hoverHeightM', state.hoverHeightM],
    ['airtimeSec', state.airtimeSec],
    ['carveAngle', state.carveAngle],
    ['charge', state.charge],
    ['trickCombo', state.trickCombo],
    ['trickTimer', state.trickTimer],
    ['shoreBlend', state.shoreBlend],
    ['boostLevel', state.boostLevel],
    ['boostCharge', state.boostCharge],
    ['jumpCooldown', state.jumpCooldown],
    ['sprayIntensity', state.sprayIntensity],
  ];
  for (const [k, v] of nums) {
    expect(Number.isFinite(v), `${label}.${k}=${v}`).toBe(true);
  }
}

function assertFiniteWindsurf(state: WindsurfState, label: string): void {
  assertFiniteVec3(state.pos, `${label}.pos`);
  assertFiniteVec3(state.vel, `${label}.vel`);
  const nums: Array<[string, number]> = [
    ['headingRad', state.headingRad],
    ['heelRad', state.heelRad],
    ['pitchRad', state.pitchRad],
    ['sailAngleRad', state.sailAngleRad],
    ['apparentWindSpeed', state.apparentWindSpeed],
    ['apparentWindAngleRad', state.apparentWindAngleRad],
    ['foilHeightM', state.foilHeightM],
    ['foilDeploy', state.foilDeploy],
    ['landSkateDeploy', state.landSkateDeploy],
    ['waveSlope', state.waveSlope],
    ['airtimeSec', state.airtimeSec],
    ['jibeTimer', state.jibeTimer],
    ['trickCombo', state.trickCombo],
    ['trickTimer', state.trickTimer],
    ['shoreBlend', state.shoreBlend],
    ['boostCharge', state.boostCharge],
    ['boostLevel', state.boostLevel],
    ['sprayIntensity', state.sprayIntensity],
  ];
  for (const [k, v] of nums) {
    expect(Number.isFinite(v), `${label}.${k}=${v}`).toBe(true);
  }
}

function findBiomeMaterialAnchor(
  material: SurfaceMaterialKind
): { env: BiomeEnv; docks: readonly LandingDockDef[]; x: number; z: number; sample: SurfaceMaterialSample } {
  if (material === 'dock') {
    const baseEnv = BIOME_ENVS.aurelia_mesa;
    const baseH = baseEnv.terrain.heightAt(0, 0);
    const wideDock = makeFlatDockAt(0, 0, Math.max(baseH, baseEnv.climate.waterLevel) + 250, 1400);
    const docks = [wideDock];
    const sample = sampleSurfaceMaterial(
      baseEnv.biome,
      baseEnv.terrain,
      baseEnv.climate,
      docks,
      0,
      0,
      0
    );
    expect(sample.kind).toBe('dock');
    return { env: baseEnv, docks, x: 0, z: 0, sample };
  }

  // Preferred biomes where each surface material is expansive and representative.
  const preferredBiomes: Record<SurfaceMaterialKind, readonly TerrainBiomeId[]> = {
    water: ['saturnia_spires', 'aurelia_mesa'],
    snow: ['aurelia_mesa', 'aurora_fjord'],
    ice: ['aurora_fjord', 'aurelia_mesa'],
    sand: ['hyperion_trench', 'saturnia_spires'],
    obsidian: ['obsidian_caldera'],
    salt: ['hyperion_trench', 'orrery_lab'],
    grass: ['calypso_canyon', 'aurelia_mesa', 'orrery_lab'],
    rock: ['aurelia_mesa', 'calypso_canyon', 'obsidian_caldera'],
    dock: ['aurelia_mesa'],
  };

  for (const biome of preferredBiomes[material]) {
    const env = BIOME_ENVS[biome];
    // For water, pick deep open ocean/lake far from shore.
    let best: { x: number; z: number; score: number; sample: SurfaceMaterialSample } | null = null;
    for (let z = -1200; z <= 1200; z += 50) {
      for (let x = -1200; x <= 1200; x += 50) {
        const s = sampleSurfaceMaterial(env.biome, env.terrain, env.climate, env.docks, x, z, 0);
        if (s.kind !== material || s.isRamp) continue;
        if (material === 'water' && s.waterHeight - s.groundHeight < 4.0) continue;

        // Score by how many cardinal neighbors at 35 m share the exact same material.
        let score = s.normal.y;
        const offsets = [
          [35, 0],
          [-35, 0],
          [0, 35],
          [0, -35],
          [0, -70],
        ];
        for (const [ox, oz] of offsets) {
          const ns = sampleSurfaceMaterial(
            env.biome,
            env.terrain,
            env.climate,
            env.docks,
            x + ox,
            z + oz,
            0
          );
          if (ns.kind === material && !ns.isRamp) score += 1;
        }
        if (material === 'water') {
          score += Math.min(2, (s.waterHeight - s.groundHeight) / 20);
        }
        if (best === null || score > best.score) {
          best = { x, z, score, sample: s };
        }
      }
    }
    if (best !== null) {
      return { env, docks: env.docks, x: best.x, z: best.z, sample: best.sample };
    }
  }

  throw new Error(`Could not find terrain anchor for surface material: ${material}`);
}

const MATERIAL_ANCHORS: Record<
  SurfaceMaterialKind,
  { env: BiomeEnv; docks: readonly LandingDockDef[]; x: number; z: number; sample: SurfaceMaterialSample }
> = {
  water: findBiomeMaterialAnchor('water'),
  snow: findBiomeMaterialAnchor('snow'),
  ice: findBiomeMaterialAnchor('ice'),
  sand: findBiomeMaterialAnchor('sand'),
  obsidian: findBiomeMaterialAnchor('obsidian'),
  salt: findBiomeMaterialAnchor('salt'),
  grass: findBiomeMaterialAnchor('grass'),
  rock: findBiomeMaterialAnchor('rock'),
  dock: findBiomeMaterialAnchor('dock'),
};

function spawnEngineForEncounter(encounterId = 'calibration'): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === encounterId);
  if (!enc) throw new Error(`Missing encounter: ${encounterId}`);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'player_1',
        name: 'Test Pilot',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: { ...BASE_UPGRADES },
        pos: { ...enc.playerSpawnPos },
        vel: { ...enc.playerSpawnVel },
        autoTrim: true,
      },
    ],
  });
  return sim;
}

/**
 * Find a clear west-to-east transect on aurelia_mesa that crosses:
 * dry land -> shoreline -> tarn water -> shoreline -> dry land,
 * staying clear of landing docks so the natural shore transition is exercised.
 */
function findAureliaShoreCrossing(): { z: number; startX: number; waterX: number; endX: number } {
  const env = BIOME_ENVS.aurelia_mesa;
  for (const z of [-20, -40, 260, 280, 180, 200, -100, 100]) {
    let phase: 'land1' | 'water' | 'land2' = 'land1';
    let startX = -320;
    let waterX = 0;
    let endX = 320;
    let waterSamples = 0;
    let land1Samples = 0;
    let land2Samples = 0;
    let hitsDock = false;

    for (let x = -340; x <= 340; x += 5) {
      const s = sampleSurfaceMaterial(env.biome, env.terrain, env.climate, env.docks, x, z, 0);
      if (s.kind === 'dock') {
        hitsDock = true;
        break;
      }
      if (phase === 'land1') {
        if (!s.isOverWater && s.shoreTransitionBlend < 0.08) {
          startX = x;
          land1Samples++;
        } else if (land1Samples >= 3 && s.isOverWater && s.shoreTransitionBlend > 0.85) {
          phase = 'water';
          waterX = x;
          waterSamples = 1;
        }
      } else if (phase === 'water') {
        if (s.isOverWater && s.shoreTransitionBlend > 0.85) {
          waterSamples++;
        } else if (waterSamples >= 6 && !s.isOverWater && s.shoreTransitionBlend < 0.08) {
          phase = 'land2';
          endX = x;
          land2Samples = 1;
        }
      } else {
        if (!s.isOverWater && s.shoreTransitionBlend < 0.08) {
          land2Samples++;
        }
      }
    }

    if (!hitsDock && land1Samples >= 3 && waterSamples >= 10 && land2Samples >= 3) {
      // Back up slightly onto dry west bank so vehicle has room to build speed before shore.
      const safeStartX = Math.max(-320, startX - 35);
      return { z, startX: safeStartX, waterX, endX };
    }
  }
  throw new Error('Could not find clean land->water->land crossing on aurelia_mesa');
}

describe('Hoverboard dynamics across all 9 SurfaceMaterialKind values', () => {
  for (const material of ALL_SURFACE_MATERIALS) {
    it(`glides cleanly on ${material} with finite state, zero sinking, forward speed, and boost acceleration`, () => {
      const anchor = MATERIAL_ANCHORS[material];
      const surfBuf = createEmptySurfaceSample();
      const ctx = {
        biome: anchor.env.biome,
        terrain: anchor.env.terrain,
        climate: anchor.env.climate,
        docks: anchor.docks,
        surfOut: surfBuf,
      };

      const startY = anchor.sample.effectiveSurfaceY + 0.85;
      const cruise = createHoverboardState({ x: anchor.x, y: startY, z: anchor.z }, 0);
      const boosted = createHoverboardState({ x: anchor.x, y: startY, z: anchor.z }, 0);
      const cruiseInput = makeControl({ forward: true, boost: false });
      const boostInput = makeControl({ forward: true, boost: true });

      let minHoverM = Infinity;
      let cruiseSpeedAtBoostCheck = 0;
      let boostSpeedAtBoostCheck = 0;
      let sawTargetMaterial = false;
      let simTime = 0;

      for (let tick = 0; tick < 180; tick++) {
        stepHoverboardDynamics(cruise, cruiseInput, ctx, DT, simTime);
        assertFiniteHoverboard(cruise, `hoverboard(${material}) cruise tick ${tick}`);
        expect(cruise.hoverHeightM, `${material} hoverHeightM`).toBeGreaterThan(0);
        expect(
          cruise.pos.y,
          `${material} pos.y >= effectiveSurfaceY`
        ).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);
        minHoverM = Math.min(minHoverM, cruise.hoverHeightM);
        if (cruise.surfaceKind === material) sawTargetMaterial = true;

        stepHoverboardDynamics(boosted, boostInput, ctx, DT, simTime);
        assertFiniteHoverboard(boosted, `hoverboard(${material}) boost tick ${tick}`);
        expect(boosted.hoverHeightM, `${material} boost hoverHeightM`).toBeGreaterThan(0);
        expect(
          boosted.pos.y,
          `${material} boost pos.y >= effectiveSurfaceY`
        ).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);

        if (tick === 119) {
          cruiseSpeedAtBoostCheck = Math.hypot(cruise.vel.x, cruise.vel.z);
          boostSpeedAtBoostCheck = Math.hypot(boosted.vel.x, boosted.vel.z);
        }
        simTime += DT;
      }

      expect(sawTargetMaterial).toBe(true);
      expect(minHoverM).toBeGreaterThan(0.11);
      expect(cruiseSpeedAtBoostCheck).toBeGreaterThan(15);
      expect(boostSpeedAtBoostCheck).toBeGreaterThan(cruiseSpeedAtBoostCheck + 4);
      expect(boosted.boostLevel).toBeGreaterThan(0.5);
      expect(boosted.boostCharge).toBeLessThan(1.0);
    });
  }

  it('also operates safely on real biome landing docks returned by getWorldLandingDocks', () => {
    const env = BIOME_ENVS.aurelia_mesa;
    const dock = env.docks[0];
    const surfBuf = createEmptySurfaceSample();
    const ctx = {
      biome: env.biome,
      terrain: env.terrain,
      climate: env.climate,
      docks: env.docks,
      surfOut: surfBuf,
    };
    const hb = createHoverboardState({ x: dock.pos.x, y: dock.deckY + 0.85, z: dock.pos.z }, dock.yawRad);
    const input = makeControl({ forward: true });

    let sawDock = false;
    for (let i = 0; i < 60; i++) {
      stepHoverboardDynamics(hb, input, ctx, DT, i * DT);
      assertFiniteHoverboard(hb, `real dock tick ${i}`);
      expect(hb.hoverHeightM).toBeGreaterThan(0);
      expect(hb.pos.y).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);
      if (hb.surfaceKind === 'dock') sawDock = true;
    }
    expect(sawDock).toBe(true);
    expect(Math.hypot(hb.vel.x, hb.vel.z)).toBeGreaterThan(8);
  });
});

describe('Windsurf Hydro-Sail dynamics across all 9 SurfaceMaterialKind values', () => {
  it('deploys hydrofoil on deep open water above lift-off speed and significantly cuts drag', () => {
    const anchor = MATERIAL_ANCHORS.water;
    const surfBuf = createEmptySurfaceSample();
    const waterBuf = createEmptyWaterSample();
    const ctx = {
      biome: anchor.env.biome,
      terrain: anchor.env.terrain,
      climate: anchor.env.climate,
      docks: anchor.docks,
      surfOut: surfBuf,
      waterOut: waterBuf,
    };

    // Choose a broad-reach heading perpendicular to prevailing biome wind.
    const profile = getWaterWaveProfile(anchor.env.biome);
    const reachHeading = Math.atan2(-profile.windDirZ, profile.windDirX) + Math.PI * 0.5;

    const ws = createWindsurfState(
      { x: anchor.x, y: anchor.sample.effectiveSurfaceY + 0.2, z: anchor.z },
      reachHeading
    );
    const input = makeControl({ forward: true, jumpOrSheet: true, boost: true });

    let simTime = 0;
    let reachedFoiling = false;
    for (let tick = 0; tick < 360; tick++) {
      stepWindsurfDynamics(ws, input, ctx, DT, simTime);
      assertFiniteWindsurf(ws, `windsurf water tick ${tick}`);
      expect(ws.pos.y).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);
      if (ws.foiling) reachedFoiling = true;
      simTime += DT;
    }

    const speed = Math.hypot(ws.vel.x, ws.vel.z);
    expect(ws.isOverWater).toBe(true);
    expect(ws.foilDeploy).toBeGreaterThan(0.95);
    expect(ws.landSkateDeploy).toBeLessThan(0.05);
    expect(reachedFoiling).toBe(true);
    expect(ws.foiling).toBe(true);
    expect(ws.foilHeightM).toBeGreaterThan(0.5);
    expect(speed).toBeGreaterThan(20);

    // Verify foiling reduces hydrodynamic drag compared to shallow displacement hull
    // using real TerrainField configs with feathered sails (`back: true`) at the same speed.
    const shallowTerrain = new TerrainField({
      biome: 'saturnia_spires',
      seed: 3177,
      baseAltitude: 41.7,
      maxRelief: 0,
      canyonDepth: 0,
      ridgeSharpness: 1,
      safeCorridorWidth: 200,
      safeCorridorCenterX: 0,
      plateauTerracing: 0,
      waterLevel: 42.0,
      climateId: 'open_ocean',
    });
    const deepTerrain = new TerrainField({
      biome: 'saturnia_spires',
      seed: 3177,
      baseAltitude: 10.0,
      maxRelief: 0,
      canyonDepth: 0,
      ridgeSharpness: 1,
      safeCorridorWidth: 200,
      safeCorridorCenterX: 0,
      plateauTerracing: 0,
      waterLevel: 42.0,
      climateId: 'open_ocean',
    });
    const oceanClimate = getClimatePreset('open_ocean');
    const foilState = createWindsurfState({ x: 0, y: 42.2, z: 0 }, 0);
    const dispState = createWindsurfState({ x: 0, y: 42.2, z: 0 }, 0);
    foilState.vel = { x: 0, y: 0, z: -26 };
    dispState.vel = { x: 0, y: 0, z: -26 };
    const deepCtx = { biome: 'saturnia_spires' as const, terrain: deepTerrain, climate: oceanClimate, docks: [] };
    const shallowCtx = { biome: 'saturnia_spires' as const, terrain: shallowTerrain, climate: oceanClimate, docks: [] };
    const featherInput = makeControl({ back: true });

    // Warm up until foil height settles above wave chop on deep water while staying retracted in shallows.
    for (let i = 0; i < 60; i++) {
      foilState.vel.x = 0;
      foilState.vel.z = -26;
      dispState.vel.x = 0;
      dispState.vel.z = -26;
      stepWindsurfDynamics(foilState, featherInput, deepCtx, DT, i * DT);
      stepWindsurfDynamics(dispState, featherInput, shallowCtx, DT, i * DT);
    }
    expect(foilState.foiling).toBe(true);
    expect(foilState.foilHeightM).toBeGreaterThan(0.7);
    expect(dispState.foiling).toBe(false);

    // Measure coast-down speed loss over 0.25 s under identical conditions (feathered sail).
    const coastInput = makeControl({ back: true });
    for (let i = 60; i < 90; i++) {
      stepWindsurfDynamics(foilState, coastInput, deepCtx, DT, i * DT);
      stepWindsurfDynamics(dispState, coastInput, shallowCtx, DT, i * DT);
    }
    const foilEndSpeed = Math.hypot(foilState.vel.x, foilState.vel.z);
    const dispEndSpeed = Math.hypot(dispState.vel.x, dispState.vel.z);
    expect(foilEndSpeed).toBeGreaterThan(dispEndSpeed + 0.4);
  });

  for (const material of NON_WATER_MATERIALS) {
    it(`retracts hydrofoil and deploys land skates on ${material} with finite non-sinking state`, () => {
      const anchor = MATERIAL_ANCHORS[material];
      const waterAnchor = MATERIAL_ANCHORS.water;
      const surfBuf = createEmptySurfaceSample();

      const ws = createWindsurfState(
        { x: waterAnchor.x, y: waterAnchor.sample.effectiveSurfaceY + 0.2, z: waterAnchor.z },
        0
      );
      // Prime aux state over deep water so foilDeploy starts at 1.0 and must dynamically retract.
      stepWindsurfDynamics(
        ws,
        makeControl({ forward: true }),
        {
          biome: waterAnchor.env.biome,
          terrain: waterAnchor.env.terrain,
          climate: waterAnchor.env.climate,
          docks: waterAnchor.docks,
          surfOut: surfBuf,
        },
        DT,
        0
      );
      expect(ws.foilDeploy).toBeCloseTo(1, 3);
      expect(ws.landSkateDeploy).toBeCloseTo(0, 3);

      // Move onto the land/dock surface and run 1.5 s (time constant 1/9.5 s -> e^-14.25 ≈ 0).
      ws.pos.x = anchor.x;
      ws.pos.y = anchor.sample.effectiveSurfaceY + 0.25;
      ws.pos.z = anchor.z;
      ws.vel.x = 0;
      ws.vel.y = 0;
      ws.vel.z = 0;
      const ctx = {
        biome: anchor.env.biome,
        terrain: anchor.env.terrain,
        climate: anchor.env.climate,
        docks: anchor.docks,
        surfOut: surfBuf,
      };
      const input = makeControl({ forward: true, jumpOrSheet: true });
      let sawTargetMaterial = false;

      for (let tick = 1; tick <= 180; tick++) {
        stepWindsurfDynamics(ws, input, ctx, DT, tick * DT);
        assertFiniteWindsurf(ws, `windsurf(${material}) tick ${tick}`);
        expect(ws.pos.y).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);
        if (ws.surfaceKind === material) sawTargetMaterial = true;
      }

      expect(sawTargetMaterial).toBe(true);
      expect(ws.isOverWater).toBe(false);
      expect(ws.foiling).toBe(false);
      expect(ws.foilHeightM).toBe(0);
      expect(ws.foilDeploy).toBeLessThan(0.01);
      expect(ws.landSkateDeploy).toBeGreaterThan(0.99);
      expect(Math.hypot(ws.vel.x, ws.vel.z)).toBeGreaterThan(10);
    });
  }
});

describe('Continuous amphibious land -> shore -> water -> land crossings on aurelia_mesa', () => {
  const crossing = findAureliaShoreCrossing();
  const env = BIOME_ENVS.aurelia_mesa;

  it('Hoverboard crosses dry land -> shore -> water -> dry land without stalling, sinking, or clipping', () => {
    const surfBuf = createEmptySurfaceSample();
    const ctx = {
      biome: env.biome,
      terrain: env.terrain,
      climate: env.climate,
      docks: env.docks,
      surfOut: surfBuf,
    };
    const startSurf = sampleSurfaceMaterial(
      env.biome,
      env.terrain,
      env.climate,
      env.docks,
      crossing.startX,
      crossing.z,
      0
    );
    // yaw = -PI/2 points local -Z forward along +X.
    const hb = createHoverboardState(
      { x: crossing.startX, y: startSurf.effectiveSurfaceY + 0.85, z: crossing.z },
      -Math.PI / 2
    );
    const input = makeControl({ forward: true });

    let phase: 'land1' | 'water' | 'land2' = 'land1';
    let sawShoreBlendMid = false;
    let sawWater = false;
    let sawLand2 = false;
    let shoreTrickCount = 0;
    let minSpeedAfterLaunch = Infinity;

    for (let tick = 0; tick < 2400; tick++) {
      stepHoverboardDynamics(hb, input, ctx, DT, tick * DT);
      assertFiniteHoverboard(hb, `hb crossing tick ${tick}`);
      expect(hb.hoverHeightM).toBeGreaterThan(0);
      expect(hb.pos.y).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);

      const speed = Math.hypot(hb.vel.x, hb.vel.z);
      if (tick > 60) {
        minSpeedAfterLaunch = Math.min(minSpeedAfterLaunch, speed);
      }
      if (hb.shoreBlend > 0.05 && hb.shoreBlend < 0.95) {
        sawShoreBlendMid = true;
      }
      if (hb.trickTriggeredThisTick && hb.trickLabel === 'SHORE CROSS') {
        shoreTrickCount++;
      }

      if (phase === 'land1' && hb.isOverWater && hb.shoreBlend > 0.85) {
        phase = 'water';
        sawWater = true;
      } else if (phase === 'water' && !hb.isOverWater && hb.shoreBlend < 0.15) {
        phase = 'land2';
        sawLand2 = true;
        break;
      }
    }

    expect(sawWater).toBe(true);
    expect(sawShoreBlendMid).toBe(true);
    expect(sawLand2).toBe(true);
    expect(minSpeedAfterLaunch).toBeGreaterThan(6);
    expect(shoreTrickCount).toBeGreaterThanOrEqual(2);
  });

  it('Windsurf crosses dry land -> shore -> water -> dry land with smooth foil/skate transitions and trick triggers', () => {
    const surfBuf = createEmptySurfaceSample();
    const ctx = {
      biome: env.biome,
      terrain: env.terrain,
      climate: env.climate,
      docks: env.docks,
      surfOut: surfBuf,
    };
    const startSurf = sampleSurfaceMaterial(
      env.biome,
      env.terrain,
      env.climate,
      env.docks,
      crossing.startX,
      crossing.z,
      0
    );
    const ws = createWindsurfState(
      { x: crossing.startX, y: startSurf.effectiveSurfaceY + 0.2, z: crossing.z },
      -Math.PI / 2
    );
    const input = makeControl({ forward: true, jumpOrSheet: true, boost: false });

    let phase: 'land1' | 'water' | 'land2' = 'land1';
    let sawShoreBlendMid = false;
    let sawWater = false;
    let sawLand2 = false;
    let maxFoilOverWater = 0;
    let shoreTrickCount = 0;
    let minSpeedAfterLaunch = Infinity;
    let launched = false;
    let postLandTicks = 0;

    for (let tick = 0; tick < 3000; tick++) {
      stepWindsurfDynamics(ws, input, ctx, DT, tick * DT);
      assertFiniteWindsurf(ws, `ws crossing tick ${tick}`);
      expect(ws.pos.y).toBeGreaterThanOrEqual(surfBuf.effectiveSurfaceY - 1e-6);

      const speed = Math.hypot(ws.vel.x, ws.vel.z);
      if (!launched && speed >= 8) {
        launched = true;
      }
      if (launched) {
        minSpeedAfterLaunch = Math.min(minSpeedAfterLaunch, speed);
      }
      if (ws.shoreBlend > 0.05 && ws.shoreBlend < 0.95) {
        sawShoreBlendMid = true;
      }
      if (ws.trickTriggeredThisTick && ws.trickLabel === 'SHORE TRANSITION') {
        shoreTrickCount++;
      }

      if (phase === 'land1' && ws.isOverWater && ws.shoreBlend > 0.85) {
        phase = 'water';
        sawWater = true;
      } else if (phase === 'water') {
        maxFoilOverWater = Math.max(maxFoilOverWater, ws.foilDeploy);
        if (!ws.isOverWater && ws.shoreBlend < 0.15) {
          phase = 'land2';
          sawLand2 = true;
        }
      } else if (phase === 'land2') {
        postLandTicks++;
        if (postLandTicks >= 90) break;
      }
    }

    expect(launched).toBe(true);
    expect(sawWater).toBe(true);
    expect(sawShoreBlendMid).toBe(true);
    expect(sawLand2).toBe(true);
    expect(maxFoilOverWater).toBeGreaterThan(0.8);
    expect(ws.foilDeploy).toBeLessThan(0.05);
    expect(ws.landSkateDeploy).toBeGreaterThan(0.95);
    expect(minSpeedAfterLaunch).toBeGreaterThan(6);
    expect(shoreTrickCount).toBeGreaterThanOrEqual(2);
  });
});

describe('Physical environment modules across all 8 biomes', () => {
  it('getGroundRampsForBiome & sampleGroundRamp return non-empty, finite, aligned ramps with boost & clearance', () => {
    for (const biome of ALL_BIOMES) {
      const ramps: readonly GroundRampDef[] = getGroundRampsForBiome(biome);
      expect(ramps.length, `${biome} ramps non-empty`).toBeGreaterThan(0);

      const ids = new Set<string>();
      for (const r of ramps) {
        expect(ids.has(r.id), `duplicate ramp id ${r.id}`).toBe(false);
        ids.add(r.id);
        expect(r.biome).toBe(biome);
        expect(Number.isFinite(r.x) && Number.isFinite(r.z) && Number.isFinite(r.yaw)).toBe(true);
        expect(r.length).toBeGreaterThan(0);
        expect(r.width).toBeGreaterThan(0);
        expect(r.height).toBeGreaterThan(0);
        expect(r.rampBoost).toBeGreaterThan(0);

        // Probe interior boost zone in local coordinates rotated back to world space.
        const fx = Math.sin(r.yaw);
        const fz = Math.cos(r.yaw);
        const rx = Math.cos(r.yaw);
        const rz = -Math.sin(r.yaw);
        const localZ = r.kind === 'table' ? 0 : r.kind === 'halfpipe' || r.kind === 'berm' ? 0 : r.length * 0.22;
        const localX = r.kind === 'halfpipe' ? r.width * 0.28 : r.kind === 'berm' ? r.width * 0.19 : 0;
        const wx = r.x + rx * localX + fx * localZ;
        const wz = r.z + rz * localX + fz * localZ;

        const s = sampleGroundRamp(biome, wx, wz);
        expect(s.isRamp, `${r.id} interior isRamp`).toBe(true);
        expect(s.id, `${r.id} id`).toBe(r.id);
        expect(s.heightAdd, `${r.id} clearance`).toBeGreaterThan(0.2);
        expect(s.rampBoost, `${r.id} rampBoost`).toBeGreaterThan(0);
        assertUnitUpNormal(s.normal, `${r.id} normal`);
      }

      // Far outside and NaN safety checks
      const far = sampleGroundRamp(biome, 50_000, 50_000);
      expect(far.isRamp).toBe(false);
      expect(far.heightAdd).toBe(0);
      expect(far.rampBoost).toBe(0);

      const nanSample = sampleGroundRamp(biome, Number.NaN, Number.POSITIVE_INFINITY);
      expect(nanSample.isRamp).toBe(false);
      expect(Number.isFinite(nanSample.heightAdd)).toBe(true);
      assertUnitUpNormal(nanSample.normal, `${biome} nan ramp normal`);
    }
  });

  it('sampleWaterSurface produces finite Gerstner waves, unit normals, and non-zero wind even on dry datums', () => {
    const out = createEmptyWaterSample();
    for (const biome of ALL_BIOMES) {
      const profile = getWaterWaveProfile(biome);
      expect(profile.biome).toBe(biome);
      expect(profile.components.length).toBeGreaterThan(0);
      const steepSum = profile.components.reduce((acc, c) => acc + c.steepness, 0);
      expect(steepSum, `${biome} steepness sum <= 0.52`).toBeLessThanOrEqual(0.52);

      for (const baseY of [BIOME_ENVS[biome].climate.waterLevel, -999]) {
        const res = sampleWaterSurface(biome, baseY, 125.5, -88.25, 3.7, { x: 0, y: 0, z: 0 }, out);
        expect(res).toBe(out);
        expect(Number.isFinite(res.waterY)).toBe(true);
        assertUnitUpNormal(res.normal, `${biome} water normal`);
        assertFiniteVec3(res.orbitalVel, `${biome} orbitalVel`);
        assertFiniteVec3(res.windVec, `${biome} windVec`);
        expect(res.waveSlope).toBeGreaterThanOrEqual(0);
        expect(res.crestFactor).toBeGreaterThanOrEqual(0);
        expect(res.crestFactor).toBeLessThanOrEqual(1);
        expect(res.sprayIntensity).toBeGreaterThanOrEqual(0);
        expect(res.sprayIntensity).toBeLessThanOrEqual(1);
        expect(res.chopFactor).toBeGreaterThanOrEqual(0);
        expect(res.chopFactor).toBeLessThanOrEqual(1);

        // Guaranteed non-zero sailing wind even with zero baseWind and dry water datum.
        const windSpeed = Math.hypot(res.windVec.x, res.windVec.z);
        expect(windSpeed, `${biome} non-zero sailing wind`).toBeGreaterThanOrEqual(profile.minWindSpeed - 1e-4);
      }

      // Waves evolve cleanly over time and recover from NaN inputs.
      const t0 = sampleWaterSurface(biome, 20, 42, -17, 0);
      const t1 = sampleWaterSurface(biome, 20, 42, -17, 2.5);
      expect(Math.abs(t1.waterY - t0.waterY)).toBeGreaterThan(1e-4);

      const nanWater = sampleWaterSurface(biome, Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
      expect(Number.isFinite(nanWater.waterY)).toBe(true);
      assertUnitUpNormal(nanWater.normal, `${biome} nan water normal`);
      expect(Math.hypot(nanWater.windVec.x, nanWater.windVec.z)).toBeGreaterThan(0);
    }
  });

  it('sampleWaterSurface matches swell.ts surfaceAt on Pelagia and Gaia ocean swells', () => {
    const out = createEmptyWaterSample();
    const cases: Array<{ biome: 'saturnia_spires' | 'orrery_lab'; points: Array<[number, number]> }> = [
      { biome: 'saturnia_spires', points: [[600, -400], [0, -300]] },
      { biome: 'orrery_lab', points: [[350, 900], [-420, 1200]] },
    ];
    for (const { biome, points } of cases) {
      const terrain = BIOME_ENVS[biome].terrain;
      for (const [x, z] of points) {
        const baseY = terrain.waterHeightAt(x, z);
        for (const t of [0, 1.8, 4.2]) {
          const sea = surfaceAt(terrain, x, z, t);
          const ws = sampleWaterSurface(biome, baseY, x, z, t, undefined, out, terrain);
          expect(ws).toBe(out);
          expect(Math.abs(ws.waterY - sea.height)).toBeLessThan(1e-4);
          expect(Math.abs(ws.normal.x - sea.normal.x)).toBeLessThan(1e-4);
          expect(Math.abs(ws.normal.y - sea.normal.y)).toBeLessThan(1e-4);
          expect(Math.abs(ws.normal.z - sea.normal.z)).toBeLessThan(1e-4);
          expect(Math.abs(ws.orbitalVel.x - sea.velocity.x)).toBeLessThan(1e-4);
          expect(Math.abs(ws.orbitalVel.y - sea.velocity.y)).toBeLessThan(1e-4);
          expect(Math.abs(ws.orbitalVel.z - sea.velocity.z)).toBeLessThan(1e-4);
          assertUnitUpNormal(ws.normal, `${biome} (${x},${z}) t=${t} swell normal`);
        }
      }
    }
  });

  it('getWorldLandingDocks returns 3 grounded docks per biome with finite sampleDockSurface queries', () => {
    for (const biome of ALL_BIOMES) {
      const { docks } = BIOME_ENVS[biome];
      expect(docks.length, `${biome} dock count`).toBe(3);

      const ids = new Set<string>();
      for (const d of docks) {
        expect(ids.has(d.id), `duplicate dock id ${d.id}`).toBe(false);
        ids.add(d.id);
        assertFiniteVec3(d.pos, `${d.id}.pos`);
        expect(Number.isFinite(d.yawRad)).toBe(true);
        expect(Number.isFinite(d.deckY)).toBe(true);
        expect(d.lengthM).toBeGreaterThan(0);
        expect(d.widthM).toBeGreaterThan(0);

        // Exact center hits flat deck at deckY with upward unit normal.
        const centerHit = sampleDockSurface(docks, d.pos.x, d.pos.z);
        expect(centerHit, `${d.id} center hit`).not.toBeNull();
        expect(centerHit!.onDock).toBe(true);
        expect(centerHit!.dockId).toBe(d.id);
        expect(centerHit!.deckY).toBeCloseTo(d.deckY, 4);
        assertUnitUpNormal(centerHit!.normal, `${d.id} center normal`);

        // End ramps (+Z waterward and -Z landward) slope smoothly below deckY.
        const sinY = Math.sin(d.yawRad);
        const cosY = Math.cos(d.yawRad);
        const endDist = d.lengthM * 0.48;
        const posEnd = sampleDockSurface(docks, d.pos.x + sinY * endDist, d.pos.z + cosY * endDist);
        const negEnd = sampleDockSurface(docks, d.pos.x - sinY * endDist, d.pos.z - cosY * endDist);
        expect(posEnd).not.toBeNull();
        expect(negEnd).not.toBeNull();
        expect(posEnd!.deckY).toBeLessThan(d.deckY);
        expect(negEnd!.deckY).toBeLessThan(d.deckY);
        assertUnitUpNormal(posEnd!.normal, `${d.id} +Z ramp normal`);
        assertUnitUpNormal(negEnd!.normal, `${d.id} -Z ramp normal`);
      }

      expect(sampleDockSurface(docks, 99_999, 99_999)).toBeNull();
      expect(sampleDockSurface(docks, Number.NaN, 0)).toBeNull();
    }
  });

  it('getSpeederPropsForBiome & createSpeederPropRuntime populate props across all 7 biomes with cooldowns', () => {
    for (const biome of ALL_BIOMES) {
      const env = BIOME_ENVS[biome];
      const props = getSpeederPropsForBiome(biome, env.terrain, env.climate);
      expect(props.length, `${biome} props non-empty`).toBeGreaterThan(0);

      const ids = new Set<string>();
      for (const p of props) {
        expect(ids.has(p.id), `duplicate prop id ${p.id}`).toBe(false);
        ids.add(p.id);
        assertFiniteVec3(p.pos, `${p.id}.pos`);
        expect(Number.isFinite(p.yawRad)).toBe(true);
        expect(p.lengthM).toBeGreaterThan(0);
        expect(p.radiusM).toBeGreaterThan(0);
        expect(p.cooldownSec).toBeGreaterThan(0);
      }

      // Exercise runtime trigger + cooldown + post-cooldown re-trigger + resetCooldowns on one prop of each kind present.
      const runtime = createSpeederPropRuntime(props);
      const seenKinds = new Set<SpeederPropKind>();
      for (const p of props) {
        if (seenKinds.has(p.kind)) continue;
        seenKinds.add(p.kind);

        const fx = Math.sin(p.yawRad);
        const fz = Math.cos(p.yawRad);
        const prevPos = { x: p.pos.x - fx * 6, y: p.pos.y + 0.8, z: p.pos.z - fz * 6 };
        const nextPos = { x: p.pos.x + fx * 6, y: p.pos.y + 0.8, z: p.pos.z + fz * 6 };

        // Stationary / sub-threshold speed must not trigger.
        expect(runtime.checkTrigger(nextPos, prevPos, 0.2, 10)).toBeNull();

        // First valid crossing triggers immediately.
        const firstHit = runtime.checkTrigger(nextPos, prevPos, 20, 10);
        expect(firstHit, `${biome} ${p.id} first hit`).not.toBeNull();
        expect(firstHit!.id).toBe(p.id);
        expect(firstHit!.kind).toBe(p.kind);
        expect(firstHit!.boostGrant).toBeGreaterThan(0);

        // Must NOT re-trigger every tick while inside cooldown window.
        expect(runtime.checkTrigger(nextPos, prevPos, 20, 10 + 0.016)).toBeNull();
        expect(runtime.checkTrigger(nextPos, prevPos, 20, 10 + p.cooldownSec * 0.5)).toBeNull();

        // Re-triggers once cooldown expires.
        const afterCooldown = runtime.checkTrigger(nextPos, prevPos, 20, 10 + p.cooldownSec + 0.05);
        expect(afterCooldown, `${biome} ${p.id} post-cooldown hit`).not.toBeNull();
        expect(afterCooldown!.id).toBe(p.id);

        // resetCooldowns immediately unlocks re-triggering.
        runtime.resetCooldowns();
        const afterReset = runtime.checkTrigger(nextPos, prevPos, 20, 10 + p.cooldownSec + 0.06);
        expect(afterReset?.id).toBe(p.id);
      }
      expect(seenKinds.size, `${biome} prop kind variety`).toBeGreaterThanOrEqual(3);
    }
  });

  it('sampleSurfaceMaterial guarantees continuous effectiveSurfaceY and reaches all 9 material kinds', () => {
    const reachedMaterials = new Set<SurfaceMaterialKind>();
    const out = createEmptySurfaceSample();

    for (const biome of ALL_BIOMES) {
      const env = BIOME_ENVS[biome];
      let prevEffY: number | null = null;
      let prevNormalY = 1;
      let prevX = -150;
      const z = 40;
      for (let x = -150; x <= 150; x += 2) {
        const s = sampleSurfaceMaterial(env.biome, env.terrain, env.climate, env.docks, x, z, 1.25, out);
        expect(s).toBe(out);
        expect(Number.isFinite(s.effectiveSurfaceY)).toBe(true);
        expect(Number.isFinite(s.groundHeight)).toBe(true);
        expect(Number.isFinite(s.tempC)).toBe(true);
        const expectedEffY = s.waterHeight > -900 ? Math.max(s.groundHeight, s.waterHeight) : s.groundHeight;
        expect(s.effectiveSurfaceY).toBeCloseTo(expectedEffY, 5);
        expect(s.effectiveSurfaceY).toBeGreaterThanOrEqual(s.groundHeight - 1e-6);
        if (s.waterHeight > -900) {
          expect(s.effectiveSurfaceY).toBeGreaterThanOrEqual(s.waterHeight - 1e-6);
        }
        assertUnitUpNormal(s.normal, `${biome} surf normal (${x},${z})`);
        expect(s.shoreTransitionBlend).toBeGreaterThanOrEqual(0);
        expect(s.shoreTransitionBlend).toBeLessThanOrEqual(1);
        if (prevEffY !== null && s.kind !== 'dock') {
          const stepDx = x - prevX;
          const deriv = Math.abs(s.effectiveSurfaceY - prevEffY) / stepDx;
          // Bound finite-difference delta by actual local analytic slope (sheer tepui cliffs in calypso_canyon reach ny ~ 0.04).
          const minNy = Math.max(0.02, Math.min(s.normal.y, prevNormalY));
          const maxAnalyticSlope = Math.sqrt(Math.max(0, 1 - minNy * minNy)) / minNy;
          expect(deriv, `${biome} continuity at (${x},${z})`).toBeLessThanOrEqual(Math.max(4, maxAnalyticSlope * 1.5));
        }
        prevEffY = s.kind === 'dock' ? null : s.effectiveSurfaceY;
        prevNormalY = s.normal.y;
        prevX = x;
        reachedMaterials.add(s.kind);
      }

      // Dock center check
      const d0 = env.docks[0];
      const dockSample = sampleSurfaceMaterial(env.biome, env.terrain, env.climate, env.docks, d0.pos.x, d0.pos.z, 0);
      reachedMaterials.add(dockSample.kind);

      // NaN safety
      const nanSurf = sampleSurfaceMaterial(
        env.biome,
        env.terrain,
        env.climate,
        env.docks,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NaN
      );
      expect(Number.isFinite(nanSurf.effectiveSurfaceY)).toBe(true);
      assertUnitUpNormal(nanSurf.normal, `${biome} nan surf normal`);
    }

    // Also include the verified material anchors across all 7 biomes.
    for (const mat of ALL_SURFACE_MATERIALS) {
      reachedMaterials.add(MATERIAL_ANCHORS[mat].sample.kind);
    }
    for (const mat of ALL_SURFACE_MATERIALS) {
      expect(reachedMaterials.has(mat), `material ${mat} reachable`).toBe(true);
    }
  });
});

describe('FluidSimEngine amphibious speeder integration', () => {
  it('deploys hoverboard & windsurf, keeps parked aircraft undamaged, and ignores stepSpeeder in aircraft mode', () => {
    const sim = spawnEngineForEncounter('calibration');
    const player = sim.getPlayer()!;
    expect(sim.getVehicleMode()).toBe('aircraft');

    // stepSpeeder is a no-op while in aircraft mode.
    const noopRes = sim.stepSpeeder(makeControl({ forward: true }), DT);
    expect(noopRes.propHits).toBe(0);
    expect(noopRes.lastPropKind).toBeNull();

    const parkPos = { x: -120, y: 110, z: 220 };
    const parkYaw = 0.6;
    sim.parkPlayerCraftAt(parkPos, parkYaw, false);
    sim.deploySpeeder('hoverboard', { x: -100, y: 0, z: 220 }, 0);

    expect(sim.getVehicleMode()).toBe('hoverboard');
    expect(sim.getHoverboardState().active).toBe(true);
    expect(sim.getWindsurfState().active).toBe(false);

    const startHbZ = sim.getHoverboardState().pos.z;
    const hbInput = makeControl({ forward: true, boost: true });
    const emptyKeys = { [player.id]: createEmptyRawKeys() };

    for (let i = 0; i < 120; i++) {
      sim.step(emptyKeys);
      sim.stepSpeeder(hbInput, DT);
    }

    expect(sim.getHoverboardState().pos.z).toBeLessThan(startHbZ - 10);
    assertFiniteHoverboard(sim.getHoverboardState(), 'engine hoverboard');
    expect(player.pos.x).toBeCloseTo(parkPos.x, 5);
    expect(player.pos.y).toBeCloseTo(parkPos.y, 5);
    expect(player.pos.z).toBeCloseTo(parkPos.z, 5);
    expect(Math.hypot(player.vel.x, player.vel.y, player.vel.z)).toBe(0);
    expect(Math.hypot(player.omega.x, player.omega.y, player.omega.z)).toBe(0);
    expect(player.harmony).toBe(player.maxHarmony);
    expect(player.decohered).toBe(false);
    expect(player.aero.terrainProximityWarn).toBe(false);
    expect(player.aero.glocActive).toBe(false);

    // Switch to windsurf over water while keeping aircraft parked floating on water.
    const waterAnchor = MATERIAL_ANCHORS.water;
    const wsSim = spawnEngineForEncounter('twin_mirrors');
    const wsPlayer = wsSim.getPlayer()!;
    const waterParkPos = { x: waterAnchor.x + 20, y: waterAnchor.sample.effectiveSurfaceY + 1.0, z: waterAnchor.z };
    wsSim.parkPlayerCraftAt(waterParkPos, -0.4, true);
    wsSim.deploySpeeder('windsurf', { x: waterAnchor.x, y: 0, z: waterAnchor.z }, 0);

    expect(wsSim.getVehicleMode()).toBe('windsurf');
    expect(wsSim.getWindsurfState().active).toBe(true);
    expect(wsSim.getHoverboardState().active).toBe(false);

    const startWsPos = { ...wsSim.getWindsurfState().pos };
    for (let i = 0; i < 120; i++) {
      wsSim.step({ [wsPlayer.id]: createEmptyRawKeys() });
      wsSim.stepSpeeder(makeControl({ forward: true, jumpOrSheet: true }), DT);
    }
    const wsEnd = wsSim.getWindsurfState();
    assertFiniteWindsurf(wsEnd, 'engine windsurf');
    expect(Math.hypot(wsEnd.pos.x - startWsPos.x, wsEnd.pos.z - startWsPos.z)).toBeGreaterThan(8);
    expect(wsPlayer.harmony).toBe(wsPlayer.maxHarmony);
    expect(wsPlayer.decohered).toBe(false);
    expect(wsPlayer.pos.x).toBeCloseTo(waterParkPos.x, 5);
    expect(wsPlayer.pos.y).toBeCloseTo(waterParkPos.y, 5);
    expect(wsPlayer.pos.z).toBeCloseTo(waterParkPos.z, 5);
    expect(Math.hypot(wsPlayer.vel.x, wsPlayer.vel.y, wsPlayer.vel.z)).toBe(0);
    expect(wsPlayer.aero.terrainProximityWarn).toBe(false);
    expect(wsPlayer.aero.glocActive).toBe(false);
  });

  it('feeds speeder course prop hits into counters, boostCharge, and skillSequences', () => {
    const sim = spawnEngineForEncounter('calibration');
    const player = sim.getPlayer()!;
    const props = sim.getSpeederPropRuntime().props;
    const gate: SpeederPropDef | undefined = props.find((p) => p.kind === 'boost_gate');
    const rail: SpeederPropDef | undefined = props.find((p) => p.kind === 'skim_rail');
    expect(gate).toBeDefined();
    expect(rail).toBeDefined();

    // Place hoverboard just behind the boost gate aimed directly through its plane.
    const gFx = Math.sin(gate!.yawRad);
    const gFz = Math.cos(gate!.yawRad);
    const approachYaw = Math.atan2(-gFx, -gFz); // forward (-sin, -cos) == (+gFx, +gFz)
    sim.deploySpeeder('hoverboard', { x: gate!.pos.x - gFx * 1.2, y: 0, z: gate!.pos.z - gFz * 1.2 }, approachYaw);
    const hb = sim.getHoverboardState();
    hb.vel.x = gFx * 40;
    hb.vel.z = gFz * 40;
    hb.boostCharge = 0.2;

    let gateHitSeen = false;
    for (let i = 0; i < 20; i++) {
      const res = sim.stepSpeeder(makeControl({ forward: true }), DT);
      if (res.propHits > 0) {
        gateHitSeen = true;
        expect(res.lastPropKind).toBe('boost_gate');
        break;
      }
    }
    expect(gateHitSeen).toBe(true);
    expect(sim.getSpeederPropHitCount()).toBe(1);
    expect(sim.getLastSpeederPropHit()?.id).toBe(gate!.id);
    expect(hb.boostCharge).toBeGreaterThan(0.5);

    const seqAfterGate = sim.getSkillSequenceState(player.id);
    expect(seqAfterGate).toBeDefined();
    expect(seqAfterGate!.chainRank).toBeGreaterThanOrEqual(1);
    expect(seqAfterGate!.lastSequence).toBe('APEX THREAD');
    expect(seqAfterGate!.timingGrade).toBe('PERFECT');
    expect(seqAfterGate!.triggeredThisTick).toBe(true);
    expect(player.aero.flowChainRank).toBe(seqAfterGate!.chainRank);
    expect(player.aero.lastSkillSequence).toBe('APEX THREAD');

    // Cross a skim_rail on windsurf and verify counter increments + sequence switches.
    const rFx = Math.sin(rail!.yawRad);
    const rFz = Math.cos(rail!.yawRad);
    const railYaw = Math.atan2(-rFx, -rFz);
    sim.deploySpeeder('windsurf', { x: rail!.pos.x - rFx * 1.2, y: 0, z: rail!.pos.z - rFz * 1.2 }, railYaw);
    const ws = sim.getWindsurfState();
    ws.vel.x = rFx * 40;
    ws.vel.z = rFz * 40;

    let railHitSeen = false;
    for (let i = 0; i < 25; i++) {
      const res = sim.stepSpeeder(makeControl({ forward: true, jumpOrSheet: true }), DT);
      if (res.propHits > 0) {
        railHitSeen = true;
        expect(res.lastPropKind).toBe('skim_rail');
        break;
      }
    }
    expect(railHitSeen).toBe(true);
    expect(sim.getSpeederPropHitCount()).toBe(2);
    expect(sim.getLastSpeederPropHit()?.id).toBe(rail!.id);
    const seqAfterRail = sim.getSkillSequenceState(player.id)!;
    expect(seqAfterRail.lastSequence).toBe('HYDRO-SKIM SLINGSHOT');
  });

  it('guards both speeders against NaN/Infinity corruption, bad dt, and REGION_RADIUS escape', () => {
    const sim = spawnEngineForEncounter('calibration');
    const env = BIOME_ENVS.aurelia_mesa;
    const hbCtx = { biome: env.biome, terrain: env.terrain, climate: env.climate, docks: env.docks };
    const wsCtx = { biome: env.biome, terrain: env.terrain, climate: env.climate, docks: env.docks };

    // 1. Corrupt hoverboard state with NaN / Infinity and recover via engine.stepSpeeder.
    sim.deploySpeeder('hoverboard', { x: 0, y: 0, z: 0 }, 0);
    const hb = sim.getHoverboardState();
    hb.pos.x = Number.NaN;
    hb.pos.y = Number.POSITIVE_INFINITY;
    hb.pos.z = Number.NEGATIVE_INFINITY;
    hb.vel.x = Number.NaN;
    hb.vel.y = Number.POSITIVE_INFINITY;
    hb.vel.z = Number.NaN;
    hb.yaw = Number.NaN;
    hb.pitch = Number.NaN;
    hb.roll = Number.NaN;
    hb.hoverHeightM = Number.NaN;
    hb.boostCharge = Number.NaN;
    sim.stepSpeeder(makeControl({ forward: true }), Number.NaN);
    sim.stepSpeeder(makeControl({ forward: true }), -0.5);
    sim.stepSpeeder(makeControl({ forward: true }), DT);
    assertFiniteHoverboard(hb, 'recovered hoverboard');

    // 2. Corrupt windsurf state with NaN / Infinity and recover via engine.stepSpeeder.
    sim.deploySpeeder('windsurf', { x: 0, y: 0, z: 0 }, 0);
    const ws = sim.getWindsurfState();
    ws.pos.x = Number.NaN;
    ws.pos.y = Number.NEGATIVE_INFINITY;
    ws.pos.z = Number.NaN;
    ws.vel.x = Number.POSITIVE_INFINITY;
    ws.vel.y = Number.NaN;
    ws.vel.z = Number.NaN;
    ws.headingRad = Number.NaN;
    ws.heelRad = Number.NaN;
    ws.pitchRad = Number.NaN;
    ws.sailAngleRad = Number.NaN;
    ws.foilDeploy = Number.NaN;
    ws.landSkateDeploy = Number.NaN;
    ws.boostCharge = Number.NaN;
    sim.stepSpeeder(makeControl({ forward: true }), Number.NaN);
    sim.stepSpeeder(makeControl({ forward: true }), 0);
    sim.stepSpeeder(makeControl({ forward: true }), DT);
    assertFiniteWindsurf(ws, 'recovered windsurf');

    // 3. REGION_RADIUS hard containment for both Hoverboard and Windsurf.
    const edgeHb = createHoverboardState({ x: REGION_RADIUS + 800, y: 400, z: 0 }, -Math.PI / 2);
    edgeHb.vel.x = 500;
    edgeHb.vel.z = 0;
    stepHoverboardDynamics(edgeHb, makeControl({ forward: true, boost: true }), hbCtx, DT, 1);
    expect(Math.hypot(edgeHb.pos.x, edgeHb.pos.z)).toBeLessThanOrEqual(REGION_RADIUS);
    expect(edgeHb.vel.x).toBeLessThanOrEqual(0);
    assertFiniteHoverboard(edgeHb, 'edge hoverboard');

    const edgeWs = createWindsurfState({ x: 0, y: 400, z: REGION_RADIUS + 800 }, Math.PI);
    edgeWs.vel.x = 0;
    edgeWs.vel.z = 500;
    stepWindsurfDynamics(edgeWs, makeControl({ forward: true, boost: true }), wsCtx, DT, 1);
    expect(Math.hypot(edgeWs.pos.x, edgeWs.pos.z)).toBeLessThanOrEqual(REGION_RADIUS);
    expect(edgeWs.vel.z).toBeLessThanOrEqual(0);
    assertFiniteWindsurf(edgeWs, 'edge windsurf');
  });
});
