import * as THREE from 'three';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import { assertNever } from '../sim/craftSpecs';
import { clamp, type Vec3 } from '../sim/math';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';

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

interface DockRampProfile {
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

interface WindSockHandle {
  pivot: THREE.Object3D;
  hoopMesh: THREE.Mesh;
  tailPivot: THREE.Object3D;
  phaseOffset: number;
  manualUpdated: boolean;
  lastAutoMs: number;
}

interface ShoreDocksUserData {
  docks: readonly LandingDockDef[];
  windSocks: WindSockHandle[];
  updateDocks: (elapsedSec: number, windX?: number, windZ?: number) => void;
  update: (elapsedSec: number, windX?: number, windZ?: number) => void;
}

// Retro-1979 restrained sub-bloom palette (linear luminance well below 0.94 UnrealBloomPass threshold).
const ACCENT_AMBER = '#d9922b';
const ACCENT_EMERALD = '#28b882';
const ACCENT_CYAN = '#24b6c9';

const DECK_SLAB_THICKNESS = 0.72;
const CURB_WIDTH = 0.56;
const CURB_HEIGHT = 0.16;
const PILING_RADIUS = 0.48;
const PILING_COLLAR_HEIGHT = 0.34;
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

function getDockRampProfile(dock: LandingDockDef): DockRampProfile {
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

/**
 * Unit solid ramp wedge spanning x in [-0.5, 0.5], z in [0, 1].
 * Top surface slopes linearly from y = 0 at z = 0 down to y = -1 at z = 1,
 * matching `sampleDockSurface` precisely when scaled by `(widthM, dropM, rampM)`.
 * Solid apron walls extend down to `y = -skirtRatio` so edges never appear paper-thin.
 */
function createUnitRampWedgeGeometry(skirtRatio = 1.65): THREE.BufferGeometry {
  const b = -skirtRatio;
  const positions = new Float32Array([
    // Top sloped face (normal +Y/+Z)
    -0.5, 0, 0,  -0.5, -1, 1,   0.5, -1, 1,
    -0.5, 0, 0,   0.5, -1, 1,   0.5, 0, 0,
    // Bottom face (normal -Y)
    -0.5, b, 0,   0.5, b, 0,    0.5, b, 1,
    -0.5, b, 0,   0.5, b, 1,   -0.5, b, 1,
    // Back face at z=0 (normal -Z)
    -0.5, 0, 0,   0.5, 0, 0,    0.5, b, 0,
    -0.5, 0, 0,   0.5, b, 0,   -0.5, b, 0,
    // Tip face at z=1 (normal +Z)
    -0.5, -1, 1, -0.5, b, 1,    0.5, b, 1,
    -0.5, -1, 1,  0.5, b, 1,    0.5, -1, 1,
    // Left flank at x=-0.5 (normal -X)
    -0.5, 0, 0,  -0.5, b, 0,   -0.5, b, 1,
    -0.5, 0, 0,  -0.5, b, 1,   -0.5, -1, 1,
    // Right flank at x=+0.5 (normal +X)
     0.5, 0, 0,   0.5, -1, 1,   0.5, b, 1,
     0.5, 0, 0,   0.5, b, 1,    0.5, b, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,  0, 1,  1, 1,  0, 0,  1, 1,  1, 0,
    0, 0,  1, 0,  1, 1,  0, 0,  1, 1,  0, 1,
    0, 1,  1, 1,  1, 0,  0, 1,  1, 0,  0, 0,
    0, 1,  0, 0,  1, 0,  0, 1,  1, 0,  1, 1,
    0, 1,  0, 0,  1, 0,  0, 1,  1, 0,  1, 1,
    0, 1,  1, 1,  1, 0,  0, 1,  1, 0,  0, 0,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Striped retro-1979 aviation wind-sock open-ended tapered fabric tube along `+Z`.
 * Collar opens at `z = 0` (`r = 0.34m`), tapering to `r = 0.14m` at `z = length`.
 */
function createStripedWindSockGeometry(
  length: number,
  rStart: number,
  rEnd: number,
  radialSegments = 10,
  bandCount = 5
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rEnd, rStart, length, radialSegments, bandCount, true);
  // Align cylinder +Y axis to +Z with collar at origin so yaw rotation points downwind.
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, 0, length * 0.5);

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const orange = new THREE.Color('#cf5b24');
  const cream = new THREE.Color('#c8beb0');

  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    const bandIdx = Math.min(bandCount - 1, Math.max(0, Math.floor((z / length) * bandCount)));
    const c = bandIdx % 2 === 0 ? orange : cream;
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createBrushedAlloyDeckTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#8b96a0';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle brushed-aluminum streaks
  for (let y = 0; y < 256; y += 2) {
    const shade = 132 + ((y * 37) % 14) - 7;
    ctx.fillStyle = `rgb(${shade}, ${shade + 8}, ${shade + 15})`;
    ctx.fillRect(0, y, 256, 1);
  }

  // Modular bolted deck-plate grid seams
  ctx.strokeStyle = 'rgba(42, 49, 58, 0.42)';
  ctx.lineWidth = 2;
  for (let p = 0; p < 256; p += 64) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(256, p);
    ctx.stroke();
  }

  // Subtle corner rivets
  ctx.fillStyle = 'rgba(54, 62, 72, 0.55)';
  for (let y = 8; y < 256; y += 64) {
    for (let x = 8; x < 256; x += 64) {
      ctx.fillRect(x, y, 2, 2);
      ctx.fillRect(x + 48, y, 2, 2);
      ctx.fillRect(x, y + 48, 2, 2);
      ctx.fillRect(x + 48, y + 48, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function createPadMarkingTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 256);

  // Outer hazard-orange ring (sub-bloom)
  ctx.strokeStyle = '#c86a26';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(128, 128, 108, 0, Math.PI * 2);
  ctx.stroke();

  // Inner weathered warm-cream circle
  ctx.strokeStyle = '#cfc7b6';
  ctx.lineWidth = 5;
  ctx.setLineDash([20, 12]);
  ctx.beginPath();
  ctx.arc(128, 128, 86, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp retro-1979 "H" landing stencil
  ctx.fillStyle = '#d4cbb8';
  ctx.fillRect(88, 76, 18, 104);
  ctx.fillRect(150, 76, 18, 104);
  ctx.fillRect(102, 118, 52, 20);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function clampSubBloomColor(hex: string): THREE.Color {
  const col = new THREE.Color(hex);
  const maxLinear = Math.max(col.r, col.g, col.b);
  if (maxLinear > 0.72) {
    col.multiplyScalar(0.72 / maxLinear);
  }
  return col;
}

function applyWindSockPose(
  sock: WindSockHandle,
  elapsedSec: number,
  windX: number,
  windZ: number
): void {
  const speed = Math.hypot(windX, windZ);
  const baseYaw = speed > 1e-4 ? Math.atan2(windX, windZ) : Math.atan2(CLOUD_WIND_VX, CLOUD_WIND_VZ);
  // Subtle crosswind eddy sway around the true downwind bearing.
  const gustYaw =
    Math.sin(elapsedSec * 1.15 + sock.phaseOffset) * 0.1 +
    Math.sin(elapsedSec * 2.45 + sock.phaseOffset * 1.7) * 0.04;
  // Wind speed governs inflation droop (calm air droops downward, breezy stays crisp & horizontal).
  const inflation = clamp(speed / 9.0, 0.28, 1.0);
  const droopRad = (1 - inflation) * 0.72 + Math.sin(elapsedSec * 3.1 + sock.phaseOffset) * 0.05;
  const tailFlutterX =
    Math.sin(elapsedSec * 6.2 + sock.phaseOffset) * (0.09 + 0.06 * inflation) +
    (1 - inflation) * 0.28;
  const tailFlutterY =
    Math.cos(elapsedSec * 4.9 + sock.phaseOffset * 1.3) * (0.08 + 0.05 * inflation);

  sock.pivot.rotation.y = baseYaw + gustYaw;
  sock.hoopMesh.rotation.x = droopRad;
  sock.tailPivot.rotation.x = tailFlutterX;
  sock.tailPivot.rotation.y = tailFlutterY;
}

/**
 * Explicitly advance all animated wind-sock posts in a dock group.
 * Defaults to the world cloud-drift vector `(CLOUD_WIND_VX, CLOUD_WIND_VZ)`.
 */
export function updateShoreDocks(
  group: THREE.Group,
  elapsedSec: number,
  windX = CLOUD_WIND_VX,
  windZ = CLOUD_WIND_VZ
): void {
  const data = group.userData as Partial<ShoreDocksUserData> | undefined;
  const windSocks = data?.windSocks;
  if (!windSocks) return;

  for (let i = 0; i < windSocks.length; i++) {
    const sock = windSocks[i];
    sock.manualUpdated = true;
    applyWindSockPose(sock, elapsedSec, windX, windZ);
  }
}

/**
 * Build instanced, low-draw-call retro-1979 brushed-alloy piers, ramps, pilings,
 * sub-bloom guide strip LEDs, tie-down bollards, and live wind-sock posts for all docks.
 */
export function buildShoreDocksGroup(
  docks: readonly LandingDockDef[],
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): THREE.Group {
  const root = new THREE.Group();
  root.name = 'shore_docks';

  const windSocks: WindSockHandle[] = [];
  const updateFn = (elapsedSec: number, windX = CLOUD_WIND_VX, windZ = CLOUD_WIND_VZ): void => {
    updateShoreDocks(root, elapsedSec, windX, windZ);
  };
  const userData: ShoreDocksUserData = {
    docks,
    windSocks,
    updateDocks: updateFn,
    update: updateFn,
  };
  root.userData = userData;

  if (docks.length === 0) {
    return root;
  }

  // Precompute transform counts for single-pass InstancedMesh allocation.
  const deckCount = docks.length;
  const rampCount = docks.length * 2;
  const padCount = docks.filter((d) => d.kind === 'aircraft_pad').length;
  let pilingCount = 0;
  let curbCount = 0;
  let bollardCount = 0;
  let ledCount = 0;

  const profiles = docks.map(getDockRampProfile);
  for (let i = 0; i < docks.length; i++) {
    const p = profiles[i];
    const dock = docks[i];
    const spanRows = Math.max(2, Math.floor(p.flatLen / 11) + 1);
    // Side pairs along flat deck + extra mid-deck stiffening row for wide aircraft pads.
    pilingCount += spanRows * (dock.widthM >= 24 ? 3 : 2);
    // Two long side curbs + two recessed edge girders.
    curbCount += 2;
    const bollardRows = Math.max(2, Math.floor(p.flatLen / 12) + 1);
    bollardCount += bollardRows * 2;
    // Left & right guide strip LEDs along flat deck + ramp edge markers + centerline lead-in ticks.
    const edgeLedRows = Math.max(4, Math.floor(p.flatLen / 4.2));
    ledCount += edgeLedRows * 2 + 4 + (dock.kind === 'aircraft_pad' ? 4 : 3);
  }

  // --- Shared Geometries (pushed into disposables once) ---
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const rampWedgeGeo = createUnitRampWedgeGeometry(1.65);
  const pilingGeo = new THREE.CylinderGeometry(PILING_RADIUS, PILING_RADIUS * 1.12, 1, 10);
  const collarGeo = new THREE.CylinderGeometry(PILING_RADIUS * 1.48, PILING_RADIUS * 1.32, PILING_COLLAR_HEIGHT, 10);
  const bollardPostGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.78, 8);
  const bollardCapGeo = new THREE.CylinderGeometry(0.32, 0.24, 0.14, 8);
  const ledStripGeo = new THREE.BoxGeometry(0.26, 0.06, 1.55);
  const padDecalGeo = new THREE.PlaneGeometry(1, 1);
  padDecalGeo.rotateX(-Math.PI * 0.5);
  const mastGeo = new THREE.CylinderGeometry(0.08, 0.13, 6.4, 8);
  const sockFrontGeo = createStripedWindSockGeometry(1.7, 0.34, 0.24, 10, 3);
  const sockTailGeo = createStripedWindSockGeometry(1.5, 0.24, 0.12, 10, 2);
  const sockCollarGeo = new THREE.TorusGeometry(0.34, 0.035, 6, 12);

  disposables.push(
    unitBoxGeo,
    rampWedgeGeo,
    pilingGeo,
    collarGeo,
    bollardPostGeo,
    bollardCapGeo,
    ledStripGeo,
    padDecalGeo,
    mastGeo,
    sockFrontGeo,
    sockTailGeo,
    sockCollarGeo
  );

  // --- Shared Materials (strictly sub-bloom, pushed into disposables once) ---
  const deckTex = createBrushedAlloyDeckTexture(disposables);
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x9aa4ad,
    ...(deckTex ? { map: deckTex } : {}),
    roughness: 0.46,
    metalness: 0.68,
  });

  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x2f3740,
    roughness: 0.62,
    metalness: 0.58,
  });

  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xb87b22,
    roughness: 0.48,
    metalness: 0.35,
  });

  // Instance-colored unlit strips clamped to <= 0.72 linear so bloom pass (threshold 0.94) never blows out.
  const ledMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: true,
  });

  const windSockMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  const padTex = createPadMarkingTexture(disposables);
  const padDecalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    ...(padTex ? { map: padTex } : {}),
    transparent: false,
    alphaTest: padTex ? 0.15 : 0,
    roughness: 0.78,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  disposables.push(deckMat, steelMat, hazardMat, ledMat, windSockMat, padDecalMat);

  // --- Instanced Meshes ---
  const deckMesh = new THREE.InstancedMesh(unitBoxGeo, deckMat, deckCount);
  deckMesh.name = 'shore_dock_decks';
  deckMesh.receiveShadow = true;
  deckMesh.castShadow = true;

  const rampMesh = new THREE.InstancedMesh(rampWedgeGeo, deckMat, rampCount);
  rampMesh.name = 'shore_dock_ramps';
  rampMesh.receiveShadow = true;
  rampMesh.castShadow = true;

  const pilingMesh = new THREE.InstancedMesh(pilingGeo, steelMat, pilingCount);
  pilingMesh.name = 'shore_dock_pilings';
  pilingMesh.receiveShadow = true;
  pilingMesh.castShadow = true;

  const collarMesh = new THREE.InstancedMesh(collarGeo, steelMat, pilingCount);
  collarMesh.name = 'shore_dock_collars';
  collarMesh.receiveShadow = true;

  const curbMesh = new THREE.InstancedMesh(unitBoxGeo, steelMat, curbCount);
  curbMesh.name = 'shore_dock_curbs';
  curbMesh.receiveShadow = true;
  curbMesh.castShadow = true;

  const bollardPostMesh = new THREE.InstancedMesh(bollardPostGeo, steelMat, bollardCount);
  bollardPostMesh.name = 'shore_dock_bollard_posts';
  bollardPostMesh.castShadow = true;
  bollardPostMesh.receiveShadow = true;

  const bollardCapMesh = new THREE.InstancedMesh(bollardCapGeo, hazardMat, bollardCount);
  bollardCapMesh.name = 'shore_dock_bollard_caps';
  bollardCapMesh.castShadow = true;

  const ledMesh = new THREE.InstancedMesh(ledStripGeo, ledMat, ledCount);
  ledMesh.name = 'shore_dock_guide_leds';

  const mastMesh = new THREE.InstancedMesh(mastGeo, steelMat, docks.length);
  mastMesh.name = 'shore_dock_windsock_masts';
  mastMesh.castShadow = true;

  const padDecalMesh =
    padCount > 0 ? new THREE.InstancedMesh(padDecalGeo, padDecalMat, padCount) : null;
  if (padDecalMesh) {
    padDecalMesh.name = 'shore_dock_pad_markings';
    padDecalMesh.receiveShadow = true;
    padDecalMesh.visible = Boolean(padTex);
    disposables.push(padDecalMesh);
  }
  disposables.push(
    deckMesh,
    rampMesh,
    pilingMesh,
    collarMesh,
    curbMesh,
    bollardPostMesh,
    bollardCapMesh,
    ledMesh,
    mastMesh
  );

  root.add(
    deckMesh,
    rampMesh,
    pilingMesh,
    collarMesh,
    curbMesh,
    bollardPostMesh,
    bollardCapMesh,
    ledMesh,
    mastMesh
  );
  if (padDecalMesh) {
    root.add(padDecalMesh);
  }

  // Scratch math objects reused across all docks (zero per-item GC churn).
  const dummy = new THREE.Matrix4();
  const posTmp = new THREE.Vector3();
  const scaleTmp = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const rampFlipQuat = new THREE.Quaternion().setFromAxisAngle(upAxis, Math.PI);
  const dockQuat = new THREE.Quaternion();
  const rampQuat = new THREE.Quaternion();
  const tiltedQuat = new THREE.Quaternion();
  const tiltAxis = new THREE.Vector3(1, 0, 0);

  let rampIdx = 0;
  let pilingIdx = 0;
  let curbIdx = 0;
  let bollardIdx = 0;
  let ledIdx = 0;
  let padIdx = 0;

  const localToWorld = (
    dock: LandingDockDef,
    cosY: number,
    sinY: number,
    lx: number,
    ly: number,
    lz: number
  ): void => {
    posTmp.set(
      dock.pos.x + lx * cosY + lz * sinY,
      ly,
      dock.pos.z - lx * sinY + lz * cosY
    );
  };

  for (let i = 0; i < docks.length; i++) {
    const dock = docks[i];
    const p = profiles[i];
    const cosY = Math.cos(dock.yawRad);
    const sinY = Math.sin(dock.yawRad);
    dockQuat.setFromAxisAngle(upAxis, dock.yawRad);
    const accent = clampSubBloomColor(dock.accentColorHex);
    const flatCenterZ = 0.5 * (p.flatStartZ + p.flatEndZ);

    // 1. Flat main deck slab (top surface strictly at dock.deckY).
    localToWorld(dock, cosY, sinY, 0, dock.deckY - DECK_SLAB_THICKNESS * 0.5, flatCenterZ);
    scaleTmp.set(dock.widthM, DECK_SLAB_THICKNESS, p.flatLen);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    deckMesh.setMatrixAt(i, dummy);

    // 2. Sloped transition ramps at +Z (water/far) and -Z (land/approach) ends.
    // +Z ramp: origin at flatEndZ, slopes downward toward +halfLen.
    localToWorld(dock, cosY, sinY, 0, dock.deckY, p.flatEndZ);
    scaleTmp.set(dock.widthM, p.waterDropM, p.waterRampM);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    rampMesh.setMatrixAt(rampIdx++, dummy);

    // -Z ramp: origin at flatStartZ, rotated 180° around Y so it slopes downward toward -halfLen.
    localToWorld(dock, cosY, sinY, 0, dock.deckY, p.flatStartZ);
    rampQuat.multiplyQuaternions(dockQuat, rampFlipQuat);
    scaleTmp.set(dock.widthM, p.landDropM, p.landRampM);
    dummy.compose(posTmp, rampQuat, scaleTmp);
    rampMesh.setMatrixAt(rampIdx++, dummy);

    // 3. Low brushed-steel side curbs / rub-rails along both deck flanks.
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(
        dock,
        cosY,
        sinY,
        s * (p.halfWid - CURB_WIDTH * 0.5),
        dock.deckY + CURB_HEIGHT * 0.5,
        flatCenterZ
      );
      scaleTmp.set(CURB_WIDTH, CURB_HEIGHT, p.flatLen);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      curbMesh.setMatrixAt(curbIdx++, dummy);
    }

    // 4. Support pilings extending deep into lakebed/fjord floor or dry ground.
    const pilingBottomY =
      climate.waterLevel > -900
        ? Math.min(climate.waterLevel - 26, dock.deckY - 28)
        : dock.deckY - 14;
    const pilingTopY = dock.deckY - DECK_SLAB_THICKNESS * 0.5;
    const pilingHeight = Math.max(4, pilingTopY - pilingBottomY);
    const pilingCenterY = pilingBottomY + pilingHeight * 0.5;
    const collarY = dock.deckY - DECK_SLAB_THICKNESS - PILING_COLLAR_HEIGHT * 0.5;

    const spanRows = Math.max(2, Math.floor(p.flatLen / 11) + 1);
    const xCols: number[] =
      dock.widthM >= 24
        ? [-(p.halfWid - 1.6), 0, p.halfWid - 1.6]
        : [-(p.halfWid - 1.4), p.halfWid - 1.4];

    for (let r = 0; r < spanRows; r++) {
      const t = spanRows === 1 ? 0.5 : r / (spanRows - 1);
      const lz = p.flatStartZ + 1.2 + t * Math.max(0.5, p.flatLen - 2.4);
      for (let c = 0; c < xCols.length; c++) {
        localToWorld(dock, cosY, sinY, xCols[c], pilingCenterY, lz);
        scaleTmp.set(1, pilingHeight, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        pilingMesh.setMatrixAt(pilingIdx, dummy);

        localToWorld(dock, cosY, sinY, xCols[c], collarY, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        collarMesh.setMatrixAt(pilingIdx, dummy);
        pilingIdx++;
      }
    }

    // 5. Tie-down mooring bollards along deck perimeter curbs.
    const bollardRows = Math.max(2, Math.floor(p.flatLen / 12) + 1);
    for (let r = 0; r < bollardRows; r++) {
      const t = bollardRows === 1 ? 0.5 : r / (bollardRows - 1);
      const lz = p.flatStartZ + 2.0 + t * Math.max(0.5, p.flatLen - 4.0);
      for (let s = -1; s <= 1; s += 2) {
        const lx = s * (p.halfWid - 0.52);
        localToWorld(dock, cosY, sinY, lx, dock.deckY + CURB_HEIGHT + 0.36, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        bollardPostMesh.setMatrixAt(bollardIdx, dummy);

        localToWorld(dock, cosY, sinY, lx, dock.deckY + CURB_HEIGHT + 0.78, lz);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        bollardCapMesh.setMatrixAt(bollardIdx, dummy);
        bollardIdx++;
      }
    }

    // 6. Recessed non-blooming landing guide strip LEDs (flanks + ramp guides + centerline).
    const edgeLedRows = Math.max(4, Math.floor(p.flatLen / 4.2));
    for (let r = 0; r < edgeLedRows; r++) {
      const t = (r + 0.5) / edgeLedRows;
      const lz = p.flatStartZ + t * p.flatLen;
      for (let s = -1; s <= 1; s += 2) {
        localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), dock.deckY + 0.032, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        ledMesh.setMatrixAt(ledIdx, dummy);
        ledMesh.setColorAt(ledIdx, accent);
        ledIdx++;
      }
    }

    // Sloped ramp edge LED markers tilted exactly along the ramp plane.
    const waterTiltAngle = Math.atan2(p.waterDropM, p.waterRampM);
    tiltedQuat.setFromAxisAngle(tiltAxis, waterTiltAngle);
    rampQuat.multiplyQuaternions(dockQuat, tiltedQuat);
    const wMidZ = p.flatEndZ + p.waterRampM * 0.5;
    const wMidY = dock.deckY - p.waterDropM * 0.5 + 0.035;
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), wMidY, wMidZ);
      scaleTmp.set(1.0, 1.0, Math.min(2.2, p.waterRampM * 0.42));
      dummy.compose(posTmp, rampQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    const landTiltAngle = -Math.atan2(p.landDropM, p.landRampM);
    tiltedQuat.setFromAxisAngle(tiltAxis, landTiltAngle);
    rampQuat.multiplyQuaternions(dockQuat, tiltedQuat);
    const lMidZ = p.flatStartZ - p.landRampM * 0.5;
    const lMidY = dock.deckY - p.landDropM * 0.5 + 0.035;
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), lMidY, lMidZ);
      scaleTmp.set(1.0, 1.0, Math.min(2.0, p.landRampM * 0.4));
      dummy.compose(posTmp, rampQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    // Centerline approach guide strips.
    const centerCount = dock.kind === 'aircraft_pad' ? 4 : 3;
    for (let k = 0; k < centerCount; k++) {
      const t = (k + 0.5) / centerCount;
      const lz = p.flatStartZ + t * p.flatLen;
      localToWorld(dock, cosY, sinY, 0, dock.deckY + 0.03, lz);
      scaleTmp.set(1.6, 1, 0.72);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    // 7. Aircraft pad landing circle decal.
    if (dock.kind === 'aircraft_pad' && padDecalMesh) {
      const decalSize = Math.min(dock.widthM, p.flatLen) * 0.78;
      localToWorld(dock, cosY, sinY, 0, dock.deckY + 0.025, flatCenterZ);
      scaleTmp.set(decalSize, 1, decalSize);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      padDecalMesh.setMatrixAt(padIdx++, dummy);
    }

    // 8. Live animated retro-1979 wind-sock post at the water-facing flank corner.
    const sockLx = p.halfWid - 1.05;
    const sockLz = p.flatEndZ - 1.8;
    const sockWx = dock.pos.x + sockLx * cosY + sockLz * sinY;
    const sockWz = dock.pos.z - sockLx * sinY + sockLz * cosY;

    posTmp.set(sockWx, dock.deckY + 3.2, sockWz);
    scaleTmp.set(1, 1, 1);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    mastMesh.setMatrixAt(i, dummy);

    const sockPivot = new THREE.Group();
    sockPivot.name = `windsock_${dock.id}`;
    sockPivot.position.set(sockWx, dock.deckY + 6.32, sockWz);

    const hoopMesh = new THREE.Mesh(sockFrontGeo, windSockMat);
    hoopMesh.castShadow = true;

    const collarRing = new THREE.Mesh(sockCollarGeo, steelMat);
    collarRing.rotation.x = 0;
    hoopMesh.add(collarRing);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0, 1.7);
    const tailMesh = new THREE.Mesh(sockTailGeo, windSockMat);
    tailMesh.castShadow = true;
    tailPivot.add(tailMesh);
    hoopMesh.add(tailPivot);

    sockPivot.add(hoopMesh);
    root.add(sockPivot);

    const handle: WindSockHandle = {
      pivot: sockPivot,
      hoopMesh,
      tailPivot,
      phaseOffset: i * 1.9 + dock.pos.x * 0.013,
      manualUpdated: false,
      lastAutoMs: -1,
    };
    applyWindSockPose(handle, 0, CLOUD_WIND_VX, CLOUD_WIND_VZ);

    // Fallback self-animation when host render loop does not explicitly call `updateShoreDocks`.
    hoopMesh.onBeforeRender = () => {
      if (handle.manualUpdated || typeof performance === 'undefined') return;
      const nowMs = performance.now();
      if (Math.abs(nowMs - handle.lastAutoMs) < 8) return;
      handle.lastAutoMs = nowMs;
      applyWindSockPose(handle, nowMs * 0.001, CLOUD_WIND_VX, CLOUD_WIND_VZ);
    };

    windSocks.push(handle);
  }

  deckMesh.instanceMatrix.needsUpdate = true;
  rampMesh.instanceMatrix.needsUpdate = true;
  pilingMesh.instanceMatrix.needsUpdate = true;
  collarMesh.instanceMatrix.needsUpdate = true;
  curbMesh.instanceMatrix.needsUpdate = true;
  bollardPostMesh.instanceMatrix.needsUpdate = true;
  bollardCapMesh.instanceMatrix.needsUpdate = true;
  ledMesh.instanceMatrix.needsUpdate = true;
  if (ledMesh.instanceColor) ledMesh.instanceColor.needsUpdate = true;
  mastMesh.instanceMatrix.needsUpdate = true;
  if (padDecalMesh) padDecalMesh.instanceMatrix.needsUpdate = true;

  return root;
}
