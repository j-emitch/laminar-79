import { assertNever } from '../craftSpecs';
import { smoothstep, type Vec3 } from '../math';
import type { ClimateConfig } from '../climate';
import type { BiomeWeights, TerrainBiomeId, TerrainField } from '../terrain';
import {
  createEmptySurfaceSample,
  type SurfaceMaterialKind,
  type SurfaceMaterialSample,
} from '../vehicleMode';
import { sampleGroundRamp, type GroundRampSample } from './groundRampsData';
import { sampleDockSurface, type DockSurfaceSample, type LandingDockDef } from './shoreDocksData';
import {
  TERRAIN_CENTER_X,
  TERRAIN_CENTER_Z,
  TERRAIN_SPAN,
  radialClusterCoord,
} from '../swell';
import {
  createEmptyWaterSample,
  sampleWaterSurface,
  type WaterSurfaceSample,
} from './waterWavesData';

export interface SurfacePhysicsProperties {
  friction: number;
  carveGrip: number;
  hoverStiffness: number;
  restitution: number;
  dragCoeff: number;
  wakeKind: SurfaceMaterialSample['wakeKind'];
}

/**
 * Physically tuned all-surface contact feel across all 9 amphibious materials.
 * Both Hoverboard and Windsurf read these parameters continuously without
 * hard mode switches when crossing shoreline, ramps, or launch docks.
 */
export const SURFACE_PHYSICS_TABLE: Record<
  SurfaceMaterialKind,
  SurfacePhysicsProperties
> = {
  ice: {
    friction: 0.08, // Ultra-low friction: crisp skating slide & highest carving glide
    carveGrip: 0.92, // Razor-edged skate bite on high-G turns
    hoverStiffness: 1.18,
    restitution: 0.14,
    dragCoeff: 0.011,
    wakeKind: 'snow',
  },
  salt: {
    friction: 0.10, // Hyper-velocity flat Bonneville mirror
    carveGrip: 0.74, // Smooth wide sweeping high-speed carves
    hoverStiffness: 1.24,
    restitution: 0.16,
    dragCoeff: 0.008, // Minimal drag for top-speed salt-flat runs
    wakeKind: 'sand',
  },
  obsidian: {
    friction: 0.18, // Glassy fast volcanic slab with crisp thermal edge
    carveGrip: 0.88,
    hoverStiffness: 1.22,
    restitution: 0.19,
    dragCoeff: 0.013,
    wakeKind: 'none',
  },
  snow: {
    friction: 0.22, // Smooth plush carving grip
    carveGrip: 0.86,
    hoverStiffness: 0.92,
    restitution: 0.22,
    dragCoeff: 0.016,
    wakeKind: 'snow',
  },
  dock: {
    friction: 0.34, // Solid brushed-alloy high-grip launch deck
    carveGrip: 0.98,
    hoverStiffness: 1.32,
    restitution: 0.12,
    dragCoeff: 0.014,
    wakeKind: 'none',
  },
  water: {
    friction: 0.16, // Fluid hydrodynamic glide with wave cushion
    carveGrip: 0.80,
    hoverStiffness: 0.78,
    restitution: 0.30,
    dragCoeff: 0.015,
    wakeKind: 'water',
  },
  grass: {
    friction: 0.38, // Balanced natural meadow grip
    carveGrip: 0.76,
    hoverStiffness: 0.95,
    restitution: 0.20,
    dragCoeff: 0.022,
    wakeKind: 'foliage',
  },
  rock: {
    friction: 0.44, // Firm weathered granite/basalt traction
    carveGrip: 0.84,
    hoverStiffness: 1.15,
    restitution: 0.17,
    dragCoeff: 0.024,
    wakeKind: 'none',
  },
  sand: {
    friction: 0.48, // Soft dune drag & playful loose drift
    carveGrip: 0.68,
    hoverStiffness: 0.82,
    restitution: 0.34, // Cushioned launch bounce off dune lips
    dragCoeff: 0.032,
    wakeKind: 'sand',
  },
};

const NO_WATER_DATUM = -999;
const WATER_SURFACE_HYSTERESIS_M = 0.15;
const SHORE_BLEND_HALF_DEPTH_M = 4.0;
const DOCK_ELEVATION_EPS_M = 0.02;

// Module-level reusable scratch structs for zero-GC sampling.
const _rampScratch: GroundRampSample = {
  heightAdd: 0,
  normal: { x: 0, y: 1, z: 0 },
  isRamp: false,
  rampBoost: 0,
  id: '',
};
const _waterScratch: WaterSurfaceSample = createEmptyWaterSample();
const _dockScratch: DockSurfaceSample = {
  onDock: false,
  deckY: 0,
  normal: { x: 0, y: 1, z: 0 },
  dockId: '',
};
const _biomeWeightsScratch: BiomeWeights = {
  alpine: 0,
  jungle: 0,
  desert: 0,
  ocean: 0,
};
const _normalScratch: Vec3 = { x: 0, y: 1, z: 0 };

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function writeUnitNormal(nx: number, ny: number, nz: number, out: Vec3): void {
  const sx = Number.isFinite(nx) ? nx : 0;
  const sy = Number.isFinite(ny) ? ny : 1;
  const sz = Number.isFinite(nz) ? nz : 0;
  const len = Math.hypot(sx, sy, sz);
  if (len > 1e-6 && Number.isFinite(len)) {
    const inv = 1 / len;
    out.x = sx * inv;
    out.y = sy * inv;
    out.z = sz * inv;
  } else {
    out.x = 0;
    out.y = 1;
    out.z = 0;
  }
}

function combineTerrainAndRampNormal(
  tnX: number,
  tnY: number,
  tnZ: number,
  rnX: number,
  rnY: number,
  rnZ: number,
  out: Vec3
): void {
  const safeTnY = Math.max(0.15, finiteOr(tnY, 1));
  const safeRnY = Math.max(0.15, finiteOr(rnY, 1));
  const dhdx =
    -finiteOr(tnX, 0) / safeTnY + -finiteOr(rnX, 0) / safeRnY;
  const dhdz =
    -finiteOr(tnZ, 0) / safeTnY + -finiteOr(rnZ, 0) / safeRnY;
  writeUnitNormal(-dhdx, 1, -dhdz, out);
}

function classifyLandMaterial(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig,
  x: number,
  z: number,
  surfaceY: number,
  normalY: number,
  baseWaterY: number,
  tempC: number
): SurfaceMaterialKind {
  const safeNy = finiteOr(normalY, 1);
  const saltMask = finiteOr(terrain.saltPlayaMaskAt(x, z), 0);
  if (saltMask > 0.45 && safeNy >= 0.88) {
    return 'salt';
  }

  const hasWater = baseWaterY > -900;
  const aboveWater = hasWater ? surfaceY - baseWaterY : 999;
  const seaLevelTempC = finiteOr(climate.seaLevelTempC, 15);
  const tempSnowShift = 1 - smoothstep(-4, 4, seaLevelTempC);

  switch (biome) {
    case 'aurelia_mesa': {
      if (tempSnowShift > 0.5) {
        if (aboveWater <= 6 || (aboveWater <= 44 && safeNy >= 0.88 && tempC <= -12)) {
          return 'ice';
        }
        return safeNy >= 0.62 ? 'snow' : 'rock';
      }
      if (surfaceY >= 220 && safeNy >= 0.68 && tempC <= 0) {
        return 'ice';
      }
      if (surfaceY >= 138 && safeNy >= 0.62) {
        return 'snow';
      }
      if (surfaceY < 118 && safeNy >= 0.78 && aboveWater > 4.5) {
        return 'grass';
      }
      return 'rock';
    }

    case 'aurora_fjord': {
      // Frozen fjord waterline ice shelf & flat-topped tabular iceberg skating decks
      if (aboveWater >= -0.5 && aboveWater <= 5.5 && safeNy >= 0.55) {
        return 'ice';
      }
      if (aboveWater > 18 && aboveWater <= 42 && safeNy >= 0.84) {
        return 'ice';
      }
      if (safeNy >= 0.58) {
        return 'snow';
      }
      return 'rock';
    }

    case 'orion_ridge': {
      // Fractured twilight slate/quartz ridges & sapphire glacial crater shoreline ice (no alpine meadow grass)
      if (aboveWater >= -0.5 && aboveWater <= 3.5 && safeNy >= 0.72) {
        return 'ice';
      }
      if (surfaceY >= 205 && safeNy >= 0.66) {
        return 'ice';
      }
      if (surfaceY >= 122 && safeNy >= 0.58) {
        return 'snow';
      }
      return 'rock';
    }

    case 'calypso_canyon':
      return safeNy >= 0.75 && aboveWater > 1.0 ? 'grass' : 'rock';

    case 'saturnia_spires': {
      if (aboveWater <= 14 && safeNy >= 0.74) {
        return 'sand';
      }
      const refSeaY = hasWater ? baseWaterY : 42;
      if (aboveWater > 14 && safeNy >= 0.76 && surfaceY < refSeaY + 120) {
        return 'grass';
      }
      return 'rock';
    }

    case 'hyperion_trench':
      return safeNy >= 0.70 && surfaceY < 145 ? 'sand' : 'rock';

    case 'obsidian_caldera':
      return safeNy >= 0.68 ? 'obsidian' : 'rock';

    case 'orrery_lab': {
      const weights = terrain.biomeWeightsAt(x, z, _biomeWeightsScratch);
      const wAlpine = finiteOr(weights.alpine, 0);
      const wJungle = finiteOr(weights.jungle, 0);
      const wDesert = finiteOr(weights.desert, 0);
      const wOcean = finiteOr(weights.ocean, 0);

      if (wAlpine >= wJungle && wAlpine >= wDesert && wAlpine >= wOcean) {
        if (tempSnowShift > 0.5 && safeNy >= 0.60) {
          return aboveWater <= 6 ? 'ice' : 'snow';
        }
        if (surfaceY >= 195 && safeNy >= 0.68) {
          return 'ice';
        }
        if (surfaceY >= 136 && safeNy >= 0.62) {
          return 'snow';
        }
        if (safeNy >= 0.76 && aboveWater > 3) {
          return 'grass';
        }
        return 'rock';
      }

      if (wJungle >= wDesert && wJungle >= wOcean) {
        return safeNy >= 0.74 && aboveWater > 1.0 ? 'grass' : 'rock';
      }

      if (wDesert >= wOcean) {
        return safeNy >= 0.70 && surfaceY < 130 ? 'sand' : 'rock';
      }

      if (aboveWater <= 12 && safeNy >= 0.74) {
        return 'sand';
      }
      return safeNy >= 0.76 ? 'grass' : 'rock';
    }

    default:
      assertNever(biome, 'TerrainBiomeId');
  }
}

const INNER_GRID_SEGMENTS = 256; // matches src/render/environmentBuilders.ts TERRAIN_SEGMENTS = 256
const INNER_GRID_COLS = INNER_GRID_SEGMENTS + 1;
const INNER_GRID_HALF_SPAN = TERRAIN_SPAN * 0.5;
const _innerGridAxisX = new Float64Array(INNER_GRID_COLS);
const _innerGridAxisZ = new Float64Array(INNER_GRID_COLS);
for (let g = 0; g < INNER_GRID_COLS; g++) {
  const u = (g / INNER_GRID_SEGMENTS) * 2 - 1;
  const clustered = radialClusterCoord(u) * INNER_GRID_HALF_SPAN;
  _innerGridAxisX[g] = TERRAIN_CENTER_X + clustered;
  _innerGridAxisZ[g] = TERRAIN_CENTER_Z + clustered;
}

function findInnerGridCell(axis: Float64Array, v: number): number {
  let lo = 0;
  let hi = INNER_GRID_SEGMENTS;
  while (hi > lo + 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] > v) hi = mid;
    else lo = mid;
  }
  return lo < 0 ? 0 : lo >= INNER_GRID_SEGMENTS ? INNER_GRID_SEGMENTS - 1 : lo;
}

// A board normally takes dozens of physics steps to cross one cell.
// reset() replaces the config even if the terrain instance is reused.
const rideCell = {
  config: null as TerrainField['config'] | null,
  sample: null as TerrainField['heightAt'] | null,
  extended: false, gx: -1, gz: -1, a: 0, b: 0, c: 0, d: 0,
};

/** The analytic surface can fall below a triangle crossing a steep bank.
 * Preserve launch ramps, dock tops, breakers and the ride clearance. */
export function speederFloorY(terrain: TerrainField, x: number, z: number, surfaceY: number): number {
  return Math.max(surfaceY, sampleRenderedInnerGridHeight(terrain, x, z, true));
}

/** Support under an individual boot, including the sloped ends of landing pads.
 * The grid alone only represents bare ground. Test each boot independently so
 * they can straddle the seam between a dock, a jump and the terrain. */
export function sampleFootingHeight(
  terrain: TerrainField, docks: readonly LandingDockDef[], x: number, z: number
): number {
  const ramp = sampleGroundRamp(terrain.config.biome, x, z, _rampScratch);
  const dock = sampleDockSurface(docks, x, z, _dockScratch);
  if (ramp.isRamp || dock) {
    const top = terrain.heightAt(x, z) + ramp.heightAdd;
    if (dock && dock.deckY >= top - DOCK_ELEVATION_EPS_M) return Math.max(dock.deckY, top);
    if (ramp.isRamp) return top;
  }
  return sampleRenderedInnerGridHeight(terrain, x, z, true);
}

/**
 * Pure-TS, zero-GC exact triangle height query matching the rendered 256x256
 * radial-clustered inner terrain mesh (`environmentBuilders.ts:1065-1194`).
 * Falls back cleanly to `terrain.heightAt(x, z)` outside the inner grid span
 * or for non-finite coordinates.
 */
export function sampleRenderedInnerGridHeight(
  terrain: TerrainField,
  x: number,
  z: number,
  cacheCell = false
): number {
  const fallback = finiteOr(terrain.config.baseAltitude, 0);
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return fallback;
  }
  if (
    x < _innerGridAxisX[0] ||
    x > _innerGridAxisX[INNER_GRID_SEGMENTS] ||
    z < _innerGridAxisZ[0] ||
    z > _innerGridAxisZ[INNER_GRID_SEGMENTS]
  ) {
    return finiteOr(terrain.heightAt(x, z), fallback);
  }
  const gx = findInnerGridCell(_innerGridAxisX, x);
  const gz = findInnerGridCell(_innerGridAxisZ, z);
  const x0 = _innerGridAxisX[gx];
  const x1 = _innerGridAxisX[gx + 1];
  const z0 = _innerGridAxisZ[gz];
  const z1 = _innerGridAxisZ[gz + 1];
  const dx = x1 - x0;
  const dz = z1 - z0;
  const u = dx > 1e-9 ? (x - x0) / dx : 0;
  const v = dz > 1e-9 ? (z - z0) / dz : 0;

  // Triangle winding matches environmentBuilders.ts:1187-1192:
  // tri 1: (a, c, b) for u + v <= 1; tri 2: (b, c, d) for u + v > 1.
  if (cacheCell) {
    const r = rideCell;
    if (r.gx !== gx || r.gz !== gz || r.config !== terrain.config ||
        r.extended !== terrain.extended || r.sample !== terrain.heightAt) {
      r.config = terrain.config;
      r.extended = terrain.extended;
      r.sample = terrain.heightAt;
      r.gx = gx;
      r.gz = gz;
      r.a = finiteOr(terrain.heightAt(x0, z0), fallback);
      r.b = finiteOr(terrain.heightAt(x1, z0), fallback);
      r.c = finiteOr(terrain.heightAt(x0, z1), fallback);
      r.d = finiteOr(terrain.heightAt(x1, z1), fallback);
    }
    return u + v <= 1
      ? r.a + u * (r.b - r.a) + v * (r.c - r.a)
      : r.d + (1 - u) * (r.c - r.d) + (1 - v) * (r.b - r.d);
  }
  const hb = finiteOr(terrain.heightAt(x1, z0), fallback);
  const hc = finiteOr(terrain.heightAt(x0, z1), fallback);
  if (u + v <= 1) {
    const ha = finiteOr(terrain.heightAt(x0, z0), fallback);
    return ha + u * (hb - ha) + v * (hc - ha);
  }
  const hd = finiteOr(terrain.heightAt(x1, z1), fallback);
  return hd + (1 - u) * (hc - hd) + (1 - v) * (hb - hd);
}

/**
 * Sample the unified amphibious surface height, material physics, normal,
 * shoreline transition blend, and ambient lapsed temperature at `(x, z)`.
 *
 * Zero-GC when `out` is supplied. Guarantees continuous monotonic
 * `effectiveSurfaceY = Math.max(groundPlusRampAndDock, waterY)` so neither
 * the Hoverboard nor the Windsurf sinks, teleports, or snags at shorelines.
 */
export function sampleSurfaceMaterial(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig,
  docks: readonly LandingDockDef[],
  x: number,
  z: number,
  simTime: number,
  out?: SurfaceMaterialSample
): SurfaceMaterialSample {
  const target = out ?? createEmptySurfaceSample();

  const safeX = finiteOr(x, 0);
  const safeZ = finiteOr(z, 0);
  const safeTime = finiteOr(simTime, 0);
  const fallbackGroundY = finiteOr(terrain.config.baseAltitude, 0);

  // 1. Base terrain elevation & normal
  const terrainHeight = finiteOr(terrain.heightAt(safeX, safeZ), fallbackGroundY);
  const terrainNormal = terrain.normalAt(safeX, safeZ, _normalScratch);
  const tnX = finiteOr(terrainNormal.x, 0);
  const tnY = finiteOr(terrainNormal.y, 1);
  const tnZ = finiteOr(terrainNormal.z, 0);

  // 2. Analytic ground carve ramps / kickers / halfpipes
  const ramp = sampleGroundRamp(biome, safeX, safeZ, _rampScratch);
  const isRamp = Boolean(ramp.isRamp);
  const rampHeightAdd = isRamp ? finiteOr(ramp.heightAdd, 0) : 0;
  const groundWithRamp = terrainHeight + rampHeightAdd;

  // 3. Elevated landing pads, hydro-docks & ice-shelf ramps
  const dockHit =
    docks.length > 0 ? sampleDockSurface(docks, safeX, safeZ, _dockScratch) : null;
  const hasDock =
    dockHit !== null &&
    dockHit.onDock &&
    Number.isFinite(dockHit.deckY) &&
    dockHit.deckY >= groundWithRamp - DOCK_ELEVATION_EPS_M;
  const groundPlusRampAndDock = hasDock
    ? Math.max(groundWithRamp, dockHit.deckY)
    : groundWithRamp;

  // 4. Water elevation (terrain datum preferred, climate datum fallback)
  const terrainWaterDatum = terrain.waterHeightAt(safeX, safeZ);
  const climateWaterDatum = climate.waterLevel;
  const baseWaterY =
    Number.isFinite(terrainWaterDatum) && terrainWaterDatum > -900
      ? terrainWaterDatum
      : Number.isFinite(climateWaterDatum) && climateWaterDatum > -900
        ? climateWaterDatum
        : NO_WATER_DATUM;
  const hasWater = baseWaterY > -900;

  let waterY = NO_WATER_DATUM;
  if (hasWater) {
    const waveSample = sampleWaterSurface(
      biome,
      baseWaterY,
      safeX,
      safeZ,
      safeTime,
      undefined,
      _waterScratch,
      terrain
    );
    waterY = finiteOr(waveSample.waterY, baseWaterY);
  }

  // 5. Monotonic continuous amphibious contact surface & smooth shoreline blend
  const effectiveSurfaceY = hasWater
    ? Math.max(groundPlusRampAndDock, waterY)
    : groundPlusRampAndDock;
  const waterDepth = hasWater ? waterY - groundPlusRampAndDock : NO_WATER_DATUM;
  const isOverWater =
    hasWater && waterY > groundPlusRampAndDock - WATER_SURFACE_HYSTERESIS_M;
  const shoreTransitionBlend = hasWater
    ? smoothstep(-SHORE_BLEND_HALF_DEPTH_M, SHORE_BLEND_HALF_DEPTH_M, waterDepth)
    : 0;

  // 6. Exact ambient temperature lapse at effective surface altitude
  const seaLevelTempC = finiteOr(climate.seaLevelTempC, 15);
  const lapseRate = finiteOr(climate.lapseRateCPerKm, 6.5);
  const rawTempC =
    seaLevelTempC - (Math.max(0, effectiveSurfaceY) * lapseRate) / 1000;
  const tempC = finiteOr(rawTempC, seaLevelTempC);

  // 7. Surface material kind & matching analytic unit normal
  let kind: SurfaceMaterialKind;
  if (hasWater && waterY >= groundPlusRampAndDock) {
    kind = 'water';
    writeUnitNormal(
      _waterScratch.normal.x,
      _waterScratch.normal.y,
      _waterScratch.normal.z,
      target.normal
    );
  } else if (hasDock && dockHit !== null) {
    kind = 'dock';
    writeUnitNormal(
      dockHit.normal.x,
      dockHit.normal.y,
      dockHit.normal.z,
      target.normal
    );
  } else {
    if (isRamp) {
      combineTerrainAndRampNormal(
        tnX,
        tnY,
        tnZ,
        ramp.normal.x,
        ramp.normal.y,
        ramp.normal.z,
        target.normal
      );
    } else {
      writeUnitNormal(tnX, tnY, tnZ, target.normal);
    }
    kind = classifyLandMaterial(
      biome,
      terrain,
      climate,
      safeX,
      safeZ,
      groundPlusRampAndDock,
      target.normal.y,
      baseWaterY,
      tempC
    );
  }

  // 8. Populate physical contact parameters directly from lookup table
  const props = SURFACE_PHYSICS_TABLE[kind];
  target.kind = kind;
  target.friction = finiteOr(props.friction, 0.44);
  target.carveGrip = finiteOr(props.carveGrip, 0.8);
  target.hoverStiffness = finiteOr(props.hoverStiffness, 1.0);
  target.restitution = finiteOr(props.restitution, 0.17);
  target.dragCoeff = finiteOr(props.dragCoeff, 0.02);
  target.wakeKind = props.wakeKind;
  target.tempC = tempC;
  target.groundHeight = finiteOr(groundPlusRampAndDock, fallbackGroundY);
  target.waterHeight = finiteOr(waterY, NO_WATER_DATUM);
  target.effectiveSurfaceY = finiteOr(effectiveSurfaceY, fallbackGroundY);
  target.isOverWater = isOverWater;
  target.shoreTransitionBlend = finiteOr(shoreTransitionBlend, 0);
  target.isRamp = kind !== 'water' && !hasDock && isRamp;
  target.rampBoost =
    target.isRamp ? Math.max(0, finiteOr(ramp.rampBoost, 0)) : 0;
  target.rampId =
    target.isRamp && typeof ramp.id === 'string' ? ramp.id : '';

  return target;
}
