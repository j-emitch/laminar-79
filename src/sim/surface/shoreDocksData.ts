import type { ClimateConfig } from '../climate';
import { assertNever } from '../craftSpecs';
import { clamp, type Vec3 } from '../math';
import type { TerrainBiomeId, TerrainField } from '../terrain';

/**
 * Retro-1979 landing dock / pad typology across all planetary biomes.
 */
export type LandingDockKind =
  | 'aircraft_pad'
  | 'hydro_dock'
  | 'beach_apron'
  | 'ice_shelf_ramp';

/**
 * Grounded world landing pad or amphibious shoreline dock definition.
 *
 * Orientation convention (matching Three.js `Object3D.rotation.y = yawRad`):
 * - Local `+Z` points from land end toward water end (when `hasRampToWater` is true).
 * - Local `-Z` is the land/approach end.
 * - `pos` is the world center of the flat deck surface (`pos.y === deckY`).
 */
export interface LandingDockDef {
  id: string;
  name: string;
  kind: LandingDockKind;
  pos: Vec3;
  yawRad: number;
  lengthM: number;
  widthM: number;
  deckY: number;
  hasRampToWater: boolean;
  accentColorHex: string;
}

export interface DockSurfaceSample {
  onDock: boolean;
  deckY: number;
  normal: Vec3;
  dockId: string;
}

export interface DockRampProfile {
  halfLen: number;
  halfWid: number;
  landRampM: number;
  waterRampM: number;
  flatStartZ: number;
  flatEndZ: number;
  flatLen: number;
  landDropM: number;
  waterDropM: number;
}

interface ShoreRaySeed {
  id: string;
  name: string;
  kind: LandingDockKind;
  /** Starting coordinate on dry shore (world X, Z). */
  originX: number;
  originZ: number;
  /** Approximate outward direction pointing from dry land toward open water. */
  dirX: number;
  dirZ: number;
  lengthM: number;
  widthM: number;
  accentColorHex: string;
  backTargetAboveWaterM?: number;
  /** Flat-terrain fallback coordinate when terrain relief is zero (e.g. legacy tests). */
  flatFallbackX: number;
  flatFallbackZ: number;
}

interface FixedAnchorSeed {
  id: string;
  name: string;
  kind: LandingDockKind;
  x: number;
  z: number;
  yawRad: number;
  lengthM: number;
  widthM: number;
  hasRampToWater: boolean;
  accentColorHex: string;
  /** When false, snaps pad deck slightly above flat dry ground around (x, z). */
  overWater: boolean;
}

type DockSeed = ({ mode: 'shore_ray' } & ShoreRaySeed) | ({ mode: 'anchor' } & FixedAnchorSeed);

// Retro-1979 restrained sub-bloom palette (linear luminance well below 0.94 UnrealBloomPass threshold).
const ACCENT_AMBER = '#d9922b';
const ACCENT_EMERALD = '#28b882';
const ACCENT_CYAN = '#24b6c9';

const LAND_RAMP_DROP_WATER_DOCK = 0.55;
const PAD_RAMP_DROP_DRY = 0.5;
const WATER_TIP_SUBMERGE_M = 0.08;
const MAX_SEARCH_DIST_M = 240;

function deckClearanceAboveWater(kind: LandingDockKind): number {
  switch (kind) {
    case 'aircraft_pad':
      return 0.95;
    case 'ice_shelf_ramp':
      return 0.9;
    case 'hydro_dock':
      return 0.85;
    case 'beach_apron':
      return 0.8;
    default:
      assertNever(kind, 'LandingDockKind');
  }
}

const scratchDockProfile: DockRampProfile = {
  halfLen: 0,
  halfWid: 0,
  landRampM: 0,
  waterRampM: 0,
  flatStartZ: 0,
  flatEndZ: 0,
  flatLen: 0,
  landDropM: 0,
  waterDropM: 0,
};

/**
 * Pure deterministic ramp profile derived solely from `LandingDockDef`,
 * writing in-place into `out` to guarantee zero allocations and exact parity
 * between `sampleDockSurface` and `buildShoreDocksGroup`.
 */
function fillDockRampProfile(dock: LandingDockDef, out: DockRampProfile): DockRampProfile {
  const halfLen = Math.max(2, dock.lengthM * 0.5);
  const halfWid = Math.max(2, dock.widthM * 0.5);
  const clearance = deckClearanceAboveWater(dock.kind);

  const waterRampM = dock.hasRampToWater
    ? clamp(dock.lengthM * 0.22, 6, 11)
    : clamp(dock.lengthM * 0.14, 4, 7.5);
  const landRampM = dock.hasRampToWater
    ? clamp(dock.lengthM * 0.16, 5, 8.5)
    : waterRampM;

  const safeWaterRamp = Math.min(waterRampM, halfLen * 0.45);
  const safeLandRamp = Math.min(landRampM, halfLen * 0.45);
  const flatStartZ = -halfLen + safeLandRamp;
  const flatEndZ = halfLen - safeWaterRamp;

  const waterDropM = dock.hasRampToWater ? clearance + WATER_TIP_SUBMERGE_M : PAD_RAMP_DROP_DRY;
  const landDropM = dock.hasRampToWater ? LAND_RAMP_DROP_WATER_DOCK : PAD_RAMP_DROP_DRY;

  out.halfLen = halfLen;
  out.halfWid = halfWid;
  out.landRampM = safeLandRamp;
  out.waterRampM = safeWaterRamp;
  out.flatStartZ = flatStartZ;
  out.flatEndZ = flatEndZ;
  out.flatLen = Math.max(0.5, flatEndZ - flatStartZ);
  out.landDropM = landDropM;
  out.waterDropM = waterDropM;
  return out;
}

export function getDockRampProfile(dock: LandingDockDef): DockRampProfile {
  return fillDockRampProfile(dock, {
    halfLen: 0,
    halfWid: 0,
    landRampM: 0,
    waterRampM: 0,
    flatStartZ: 0,
    flatEndZ: 0,
    flatLen: 0,
    landDropM: 0,
    waterDropM: 0,
  });
}

/**
 * Curated per-biome dock seeds verified against TerrainField landmarks,
 * waterfalls, spawn sightlines, and Act 00 calibration rings.
 */
function getBiomeDockSeeds(biome: TerrainBiomeId): readonly DockSeed[] {
  switch (biome) {
    case 'aurelia_mesa':
      // Used by `calibration` (Act 00).
      // All docks lie along calm low alpine tarn shores far below spawn & gates.
      return [
        {
          mode: 'shore_ray',
          id: 'aurelia_west_pad',
          name: 'Aurelia Tarn Flight Deck',
          kind: 'aircraft_pad',
          originX: -255,
          originZ: 60,
          dirX: 0.98,
          dirZ: 0.18,
          lengthM: 48,
          widthM: 26,
          accentColorHex: ACCENT_AMBER,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -140,
          flatFallbackZ: 60,
        },
        {
          mode: 'shore_ray',
          id: 'aurelia_east_dock',
          name: 'Cirque East Hydro-Pier',
          kind: 'hydro_dock',
          originX: 200,
          originZ: 420,
          dirX: -1.0,
          dirZ: 0.01,
          lengthM: 44,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 140,
          flatFallbackZ: 220,
        },
        {
          mode: 'shore_ray',
          id: 'aurelia_south_apron',
          name: 'Glacial Meadow Apron',
          kind: 'beach_apron',
          originX: -140,
          originZ: 360,
          dirX: 0.89,
          dirZ: -0.46,
          lengthM: 44,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -85,
          flatFallbackZ: 260,
        },
      ];

    case 'calypso_canyon':
      // Calypso-4 flooded delta (`velvet_shear`): open water landing deck + two clean banks.
      return [
        {
          mode: 'anchor',
          id: 'calypso_delta_pad',
          name: 'Delta Outpost Flight Deck',
          kind: 'aircraft_pad',
          x: 100,
          z: 290,
          yawRad: 0.15,
          lengthM: 52,
          widthM: 28,
          hasRampToWater: true,
          accentColorHex: ACCENT_AMBER,
          overWater: true,
        },
        {
          mode: 'shore_ray',
          id: 'calypso_west_dock',
          name: 'Tepui West Hydro-Launch',
          kind: 'hydro_dock',
          originX: -75,
          originZ: 220,
          dirX: 0.99,
          dirZ: 0.12,
          lengthM: 42,
          widthM: 16,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -95,
          flatFallbackZ: 210,
        },
        {
          mode: 'shore_ray',
          id: 'calypso_north_dock',
          name: 'Canopy Bend Launch Pier',
          kind: 'hydro_dock',
          originX: -70,
          originZ: 60,
          dirX: 0.99,
          dirZ: 0.1,
          lengthM: 42,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -90,
          flatFallbackZ: 60,
        },
      ];

    case 'saturnia_spires':
      // Pelagia-54 coral atoll (`twin_mirrors`): flat motu airstrip + two lagoon ramps.
      return [
        {
          mode: 'anchor',
          id: 'pelagia_motu_pad',
          name: 'Coral Motu Airstrip',
          kind: 'aircraft_pad',
          x: 435,
          z: -420,
          yawRad: 0.05,
          lengthM: 56,
          widthM: 28,
          hasRampToWater: false,
          accentColorHex: ACCENT_AMBER,
          overWater: false,
        },
        {
          mode: 'shore_ray',
          id: 'pelagia_lagoon_dock',
          name: 'Atoll North Hydro-Pier',
          kind: 'hydro_dock',
          originX: 410,
          originZ: -360,
          dirX: -0.98,
          dirZ: 0.18,
          lengthM: 44,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 160,
          flatFallbackZ: -260,
        },
        {
          mode: 'shore_ray',
          id: 'pelagia_motu_apron',
          name: 'Bora South Beach Apron',
          kind: 'beach_apron',
          originX: 360,
          originZ: -100,
          dirX: -0.82,
          dirZ: 0.57,
          lengthM: 42,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 150,
          flatFallbackZ: -40,
        },
      ];

    case 'hyperion_trench':
      // Sahara-Prime (`grand_harmonic`): mirror salt playa pad + dual oasis shoreline piers.
      return [
        {
          mode: 'anchor',
          id: 'sahara_playa_pad',
          name: 'Mirror Playa Runway Pad',
          kind: 'aircraft_pad',
          x: 410,
          z: -140,
          yawRad: -0.1,
          lengthM: 60,
          widthM: 30,
          hasRampToWater: false,
          accentColorHex: ACCENT_AMBER,
          overWater: false,
        },
        {
          mode: 'shore_ray',
          id: 'sahara_oasis_north_dock',
          name: 'Artesian Oasis North Pier',
          kind: 'hydro_dock',
          originX: 18,
          originZ: -580,
          dirX: -0.47,
          dirZ: 0.88,
          lengthM: 44,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -80,
          flatFallbackZ: -280,
        },
        {
          mode: 'shore_ray',
          id: 'sahara_oasis_south_apron',
          name: 'Oasis South Dune Apron',
          kind: 'beach_apron',
          originX: -40,
          originZ: -280,
          dirX: -0.36,
          dirZ: -0.93,
          lengthM: 40,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -90,
          flatFallbackZ: -120,
        },
      ];

    case 'orrery_lab':
      // Gaia-79 Grand Traverse (`free_flight`): east salt-playa pad + south coral atoll docks.
      return [
        {
          mode: 'anchor',
          id: 'gaia_playa_pad',
          name: 'Grand Traverse Playa Pad',
          kind: 'aircraft_pad',
          x: 520,
          z: -135,
          yawRad: 0.0,
          lengthM: 60,
          widthM: 30,
          hasRampToWater: false,
          accentColorHex: ACCENT_AMBER,
          overWater: false,
        },
        {
          mode: 'shore_ray',
          id: 'gaia_atoll_west_dock',
          name: 'Atoll West Hydro-Pier',
          kind: 'hydro_dock',
          originX: -170,
          originZ: 390,
          dirX: 0.11,
          dirZ: 0.99,
          lengthM: 44,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: -140,
          flatFallbackZ: 240,
        },
        {
          mode: 'shore_ray',
          id: 'gaia_atoll_east_apron',
          name: 'Coral Crescent Beach Apron',
          kind: 'beach_apron',
          originX: 220,
          originZ: 420,
          dirX: 0.0,
          dirZ: 1.0,
          lengthM: 44,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 160,
          flatFallbackZ: 260,
        },
      ];

    case 'obsidian_caldera':
      // Vulcan-79 (`vulcan_caldera`): crater lake moat pad + dual central-island gentle docks.
      return [
        {
          mode: 'anchor',
          id: 'vulcan_caldera_pad',
          name: 'Moat Hydro-Pad Station',
          kind: 'aircraft_pad',
          x: 185,
          z: -340,
          yawRad: 0.4,
          lengthM: 52,
          widthM: 28,
          hasRampToWater: true,
          accentColorHex: ACCENT_AMBER,
          overWater: true,
        },
        {
          mode: 'shore_ray',
          id: 'vulcan_south_dock',
          name: 'Basalt Isle South Pier',
          kind: 'hydro_dock',
          originX: 60,
          originZ: -415,
          dirX: 0.5,
          dirZ: 0.87,
          lengthM: 42,
          widthM: 16,
          accentColorHex: ACCENT_AMBER,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 90,
          flatFallbackZ: -200,
        },
        {
          mode: 'shore_ray',
          id: 'vulcan_north_dock',
          name: 'Obsidian North Launch',
          kind: 'hydro_dock',
          originX: 45,
          originZ: -525,
          dirX: 0.43,
          dirZ: -0.9,
          lengthM: 42,
          widthM: 16,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.45,
          flatFallbackX: 65,
          flatFallbackZ: -560,
        },
      ];

    case 'aurora_fjord':
      // Borealis-9 (`borealis_fjord`): shore-anchored flight deck + twin ice-shelf launch ramps.
      return [
        {
          mode: 'shore_ray',
          id: 'borealis_east_pad',
          name: 'Fjord Station Flight Deck',
          kind: 'aircraft_pad',
          originX: 290,
          originZ: 195,
          dirX: -0.99,
          dirZ: 0.12,
          lengthM: 50,
          widthM: 26,
          accentColorHex: ACCENT_AMBER,
          backTargetAboveWaterM: 0.55,
          flatFallbackX: 160,
          flatFallbackZ: 190,
        },
        {
          mode: 'shore_ray',
          id: 'borealis_east_ramp',
          name: 'Aurora East Ice-Shelf Ramp',
          kind: 'ice_shelf_ramp',
          originX: 265,
          originZ: 70,
          dirX: -0.96,
          dirZ: 0.29,
          lengthM: 46,
          widthM: 18,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.55,
          flatFallbackX: 160,
          flatFallbackZ: 60,
        },
        {
          mode: 'shore_ray',
          id: 'borealis_west_ramp',
          name: 'Glacier West Ice-Shelf Ramp',
          kind: 'ice_shelf_ramp',
          originX: -245,
          originZ: 100,
          dirX: 1.0,
          dirZ: -0.02,
          lengthM: 46,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.55,
          flatFallbackX: -160,
          flatFallbackZ: 100,
        },
      ];

    case 'orion_ridge':
      // Orion-79 (`roche_slingshot`): sapphire glacial crater tarn pads & hydro-pier clear of binary saddle.
      return [
        {
          mode: 'shore_ray',
          id: 'orion_west_pad',
          name: 'Castor Ridge Flight Deck',
          kind: 'aircraft_pad',
          originX: -320,
          originZ: 120,
          dirX: 0.99,
          dirZ: 0.14,
          lengthM: 48,
          widthM: 26,
          accentColorHex: ACCENT_CYAN,
          backTargetAboveWaterM: 0.5,
          flatFallbackX: -195,
          flatFallbackZ: 120,
        },
        {
          mode: 'shore_ray',
          id: 'orion_east_dock',
          name: 'Pollux Slate Hydro-Pier',
          kind: 'hydro_dock',
          originX: 300,
          originZ: 340,
          dirX: -0.98,
          dirZ: -0.18,
          lengthM: 44,
          widthM: 16,
          accentColorHex: ACCENT_AMBER,
          backTargetAboveWaterM: 0.5,
          flatFallbackX: 175,
          flatFallbackZ: 320,
        },
        {
          mode: 'shore_ray',
          id: 'orion_south_ramp',
          name: 'Roche Ice-Shelf Apron',
          kind: 'ice_shelf_ramp',
          originX: -245,
          originZ: 460,
          dirX: 0.95,
          dirZ: -0.32,
          lengthM: 46,
          widthM: 18,
          accentColorHex: ACCENT_EMERALD,
          backTargetAboveWaterM: 0.5,
          flatFallbackX: -145,
          flatFallbackZ: 420,
        },
      ];

    default:
      assertNever(biome, 'TerrainBiomeId');
  }
}

/** Approximate location for staging nearby scenery before the shoreline is sampled. */
export function getPrimaryDockOrigin(biome: TerrainBiomeId): { x: number; z: number } | undefined {
  const seed = getBiomeDockSeeds(biome)[0];
  if (!seed) return;
  return seed.mode === 'anchor'
    ? { x: seed.x, z: seed.z }
    : { x: seed.originX, z: seed.originZ };
}

/** Fixed pads have a known footprint before any shoreline raycasts. */
export function getFixedDockFootprint(biome: TerrainBiomeId) {
  const seed = getBiomeDockSeeds(biome)[0];
  if (seed?.mode !== 'anchor') return;
  const { x, z, widthM, lengthM, yawRad } = seed;
  return { x, z, widthM, lengthM, yawRad };
}

function resolveWaterLevelAt(terrain: TerrainField, climate: ClimateConfig, x: number, z: number): number {
  const tw = terrain.waterHeightAt(x, z);
  if (tw > -900) return tw;
  if (climate.waterLevel > -900) return climate.waterLevel;
  return -999;
}

/**
 * Sample average ground height across a dry pad footprint so `aircraft_pad`
 * rests solidly grounded with minimal corner gap.
 */
function samplePadGroundElevation(
  terrain: TerrainField,
  cx: number,
  cz: number,
  yawRad: number,
  lengthM: number,
  widthM: number
): number {
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const hl = lengthM * 0.42;
  const hw = widthM * 0.42;
  const offsets: ReadonlyArray<[number, number]> = [
    [0, 0],
    [-hw, -hl],
    [hw, -hl],
    [-hw, hl],
    [hw, hl],
    [0, -hl],
    [0, hl],
  ];
  let sum = 0;
  let maxH = -Infinity;
  for (let i = 0; i < offsets.length; i++) {
    const [lx, lz] = offsets[i];
    const wx = cx + lx * cosY + lz * sinY;
    const wz = cz - lx * sinY + lz * cosY;
    const h = terrain.heightAt(wx, wz);
    sum += h;
    if (h > maxH) maxH = h;
  }
  const avg = sum / offsets.length;
  // Ensure deck stays slightly clear of minor terrain ripples while keeping ramps seated.
  return Math.max(avg, maxH - 0.35);
}

/**
 * Compute grounded, accessible shoreline docks and aircraft landing pads for any
 * planetary biome (covering all 7 biomes / 8 worlds exhaustively).
 */
export function getWorldLandingDocks(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig
): LandingDockDef[] {
  const seeds = getBiomeDockSeeds(biome);
  const isFlatField = terrain.config.maxRelief <= 0.001;
  const docks: LandingDockDef[] = [];

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];

    if (seed.mode === 'anchor') {
      const waterY = resolveWaterLevelAt(terrain, climate, seed.x, seed.z);
      const deckY =
        seed.overWater && waterY > -900
          ? waterY + deckClearanceAboveWater(seed.kind)
          : samplePadGroundElevation(terrain, seed.x, seed.z, seed.yawRad, seed.lengthM, seed.widthM) +
            PAD_RAMP_DROP_DRY;

      docks.push({
        id: seed.id,
        name: seed.name,
        kind: seed.kind,
        pos: { x: seed.x, y: deckY, z: seed.z },
        yawRad: seed.yawRad,
        lengthM: seed.lengthM,
        widthM: seed.widthM,
        deckY,
        hasRampToWater: seed.hasRampToWater && waterY > -900,
        accentColorHex: seed.accentColorHex,
      });
      continue;
    }

    // Shoreline ray refinement: walk from dry shore outward toward water to seat
    // the `-Z` land ramp tip right on the shore toe while the `+Z` end reaches open water.
    const rawLen = Math.hypot(seed.dirX, seed.dirZ);
    const ndx = rawLen > 1e-6 ? seed.dirX / rawLen : 0;
    const ndz = rawLen > 1e-6 ? seed.dirZ / rawLen : 1;
    const yawRad = Math.atan2(ndx, ndz);
    const waterY = resolveWaterLevelAt(terrain, climate, seed.originX, seed.originZ);

    if (isFlatField || waterY <= -900) {
      const deckY =
        terrain.heightAt(seed.flatFallbackX, seed.flatFallbackZ) + PAD_RAMP_DROP_DRY;
      docks.push({
        id: seed.id,
        name: seed.name,
        kind: seed.kind,
        pos: { x: seed.flatFallbackX, y: deckY, z: seed.flatFallbackZ },
        yawRad,
        lengthM: seed.lengthM,
        widthM: seed.widthM,
        deckY,
        hasRampToWater: false,
        accentColorHex: seed.accentColorHex,
      });
      continue;
    }

    const backTarget = seed.backTargetAboveWaterM ?? 0.45;
    let shoreT = 0;
    let foundShore = false;
    for (let t = 0; t <= MAX_SEARCH_DIST_M; t += 1) {
      const sx = seed.originX + ndx * t;
      const sz = seed.originZ + ndz * t;
      if (terrain.heightAt(sx, sz) <= waterY + backTarget) {
        shoreT = Math.max(0, t - 0.5);
        foundShore = true;
        break;
      }
    }

    // Push dock center half a deck length waterward from the shore toe so cliffs never pierce the deck.
    const anchorT = foundShore ? shoreT + seed.lengthM * 0.5 : seed.lengthM * 0.5;
    const cx = seed.originX + ndx * anchorT;
    const cz = seed.originZ + ndz * anchorT;
    const deckY = waterY + deckClearanceAboveWater(seed.kind);

    docks.push({
      id: seed.id,
      name: seed.name,
      kind: seed.kind,
      pos: { x: cx, y: deckY, z: cz },
      yawRad,
      lengthM: seed.lengthM,
      widthM: seed.widthM,
      deckY,
      hasRampToWater: true,
      accentColorHex: seed.accentColorHex,
    });
  }

  return docks;
}

/**
 * Exact rotated OBB surface query across all landing docks and sloped end ramps.
 * Returns the highest valid dock surface beneath world `(x, z)`, or `null` if outside all docks.
 * Zero-GC when `out` is supplied (mutates and returns `out` on hit; resets `out.onDock = false` and returns `null` on miss).
 */
export function sampleDockSurface(
  docks: readonly LandingDockDef[],
  x: number,
  z: number,
  out?: DockSurfaceSample
): DockSurfaceSample | null {
  if (!Number.isFinite(x) || !Number.isFinite(z) || docks.length === 0) {
    if (out !== undefined) {
      out.onDock = false;
      out.deckY = 0;
      out.normal.x = 0;
      out.normal.y = 1;
      out.normal.z = 0;
      out.dockId = '';
    }
    return null;
  }

  let found = false;
  let bestDeckY = -Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;
  let bestDockId = '';

  for (let i = 0; i < docks.length; i++) {
    const dock = docks[i];
    const profile = fillDockRampProfile(dock, scratchDockProfile);
    const cosY = Math.cos(dock.yawRad);
    const sinY = Math.sin(dock.yawRad);

    const dx = x - dock.pos.x;
    const dz = z - dock.pos.z;
    // Inverse of Three.js rotation.y = yawRad.
    const lx = dx * cosY - dz * sinY;
    const lz = dx * sinY + dz * cosY;

    if (Math.abs(lx) > profile.halfWid || Math.abs(lz) > profile.halfLen) {
      continue;
    }

    let deckY = dock.deckY;
    let nyLocal = 1;
    let nzLocal = 0;

    if (lz < profile.flatStartZ && profile.landRampM > 1e-4) {
      // Land-facing ramp (-Z end): slopes upward as lz increases toward flatStartZ.
      const t = clamp((lz + profile.halfLen) / profile.landRampM, 0, 1);
      deckY = dock.deckY - profile.landDropM * (1 - t);
      const slopeZ = profile.landDropM / profile.landRampM;
      const invLen = 1 / Math.hypot(1, slopeZ);
      nyLocal = invLen;
      nzLocal = -slopeZ * invLen;
    } else if (lz > profile.flatEndZ && profile.waterRampM > 1e-4) {
      // Water-facing ramp (+Z end): slopes downward as lz increases toward +halfLen.
      const t = clamp((lz - profile.flatEndZ) / profile.waterRampM, 0, 1);
      deckY = dock.deckY - profile.waterDropM * t;
      const slopeZ = -profile.waterDropM / profile.waterRampM;
      const invLen = 1 / Math.hypot(1, slopeZ);
      nyLocal = invLen;
      nzLocal = -slopeZ * invLen;
    }

    // Rotate local normal (0, nyLocal, nzLocal) back to world space by yawRad.
    const nx = nzLocal * sinY;
    const nz = nzLocal * cosY;

    if (!found || deckY > bestDeckY) {
      found = true;
      bestDeckY = deckY;
      bestNx = nx;
      bestNy = nyLocal;
      bestNz = nz;
      bestDockId = dock.id;
    }
  }

  if (!found) {
    if (out !== undefined) {
      out.onDock = false;
      out.deckY = 0;
      out.normal.x = 0;
      out.normal.y = 1;
      out.normal.z = 0;
      out.dockId = '';
    }
    return null;
  }

  if (out !== undefined) {
    out.onDock = true;
    out.deckY = bestDeckY;
    out.normal.x = bestNx;
    out.normal.y = bestNy;
    out.normal.z = bestNz;
    out.dockId = bestDockId;
    return out;
  }

  return {
    onDock: true,
    deckY: bestDeckY,
    normal: { x: bestNx, y: bestNy, z: bestNz },
    dockId: bestDockId,
  };
}
