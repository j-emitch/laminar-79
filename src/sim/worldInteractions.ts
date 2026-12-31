import type { FlightWorld } from './flightMastery';
import { clamp, type Vec3 } from './math';
import type { JourneymanToolKind } from './vehicleMode';

export type HeightQueryFn = (x: number, z: number) => number;

export type InteractableKind =
  | 'crampon_anchor'
  | 'ice_core_beacon'
  | 'alpine_windsock'
  | 'recorder_buoy'
  | 'sea_stack_hold'
  | 'tidal_bell'
  | 'gravity_monolith'
  | 'tether_pylon'
  | 'solar_relay'
  | 'oasis_well'
  | 'karst_vine_anchor'
  | 'visor_wipe_station'
  | 'biolum_flora'
  | 'geothermal_vent'
  | 'thermal_shelter'
  | 'basalt_grapple_post'
  | 'thin_ice_patch'
  | 'aurora_beacon_tuner'
  | 'ice_cavern_scan'
  | 'biome_cairn'
  | 'field_repair_beacon'
  | 'weather_relay_mount';

export type InteractableCategory =
  | 'interact'
  | 'grapple'
  | 'hazard'
  | 'shelter'
  | 'scan'
  | 'repair';

export type IceFractureState = 'intact' | 'warning' | 'cracking' | 'ruptured';

export interface WorldInteractable {
  id: string;
  worldId: FlightWorld;
  kind: InteractableKind;
  category: InteractableCategory;
  label: string;
  actionVerb: string;
  pos: Vec3;
  anchorPos: Vec3;
  groundHeight: number;
  waterHeight: number;
  submerged: boolean;
  interactRadius: number;
  grappleable: boolean;
  grappleRangeM: number;
  requiredDurationSec: number;
  progress: number;
  completed: boolean;
  active: boolean;
  fractureState: IceFractureState;
  fractureLoad: number;
  stressTimer: number;
  /** Retain the rupture centre and the stroke impulse transferred to the loose ice. */
  ice?: { x: number; z: number; ruptureAgeSec: number; wakeX: number; wakeZ: number };
  cooldownSec: number;
  colorHex: number;
  metaValue: number;
  requiresTool: JourneymanToolKind;
}

export interface WorldInteractableRegistry {
  worldId: FlightWorld;
  items: WorldInteractable[];
  grappleAnchors: WorldInteractable[];
  thinIcePatches: WorldInteractable[];
}

export interface NearestInteractableResult {
  found: boolean;
  item: WorldInteractable | null;
  index: number;
  distM: number;
  promptLabel: string;
  actionVerb: string;
  progress: number;
  holdProgress: number;
  completed: boolean;
  canInteract: boolean;
  requiredTool: JourneymanToolKind;
  requiredToolMissing: boolean;
  requiredToolHint: string;
  fractureState: IceFractureState;
}

export interface InteractableStepResult {
  completed: boolean;
  requiredTool: JourneymanToolKind;
  requiredToolMissing: boolean;
  requiredToolHint: string;
  actionVerb: string;
  holdProgress: number;
}

export interface NearestGrappleAnchorResult {
  found: boolean;
  anchor: WorldInteractable | null;
  index: number;
  distM: number;
  aimScore: number;
  anchorPos: Vec3;
}

interface InteractableSeed {
  id: string;
  kind: InteractableKind;
  category: InteractableCategory;
  label: string;
  actionVerb: string;
  x: number;
  z: number;
  anchorOffsetY: number;
  interactRadius: number;
  grappleable?: boolean;
  grappleRangeM?: number;
  requiredDurationSec?: number;
  allowSubmerged?: boolean;
  floatOnWater?: boolean;
  colorHex: number;
  metaValue?: number;
  requiresTool?: JourneymanToolKind;
}

const DEFAULT_MAX_QUERY_RANGE_M = 14;
const DEFAULT_MIN_AIM_DOT = 0.35;
const DRY_WATER_SENTINEL = -900;

function safeHeight(fn: HeightQueryFn, x: number, z: number, fallback: number): number {
  const value = fn(x, z);
  return Number.isFinite(value) ? value : fallback;
}

function defaultWaterHeight(): number {
  return -999;
}

function isRepeatableKind(kind: InteractableKind): boolean {
  return (
    kind === 'visor_wipe_station' ||
    kind === 'tidal_bell' ||
    kind === 'thermal_shelter' ||
    kind === 'oasis_well' ||
    kind === 'field_repair_beacon'
  );
}

function cooldownForKind(kind: InteractableKind): number {
  switch (kind) {
    case 'visor_wipe_station':
      return 1.5;
    case 'tidal_bell':
      return 3.0;
    case 'oasis_well':
      return 2.0;
    case 'thermal_shelter':
      return 0.5;
    case 'field_repair_beacon':
      return 1.0;
    default:
      return 0;
  }
}

function makeItem(
  worldId: FlightWorld,
  seed: InteractableSeed,
  terrainHeightAt: HeightQueryFn,
  waterHeightAt: HeightQueryFn
): WorldInteractable {
  const groundHeight = safeHeight(terrainHeightAt, seed.x, seed.z, 0);
  const waterHeight = safeHeight(waterHeightAt, seed.x, seed.z, -999);
  const hasWater = waterHeight > DRY_WATER_SENTINEL && waterHeight > groundHeight + 0.15;

  let baseY = groundHeight;
  let submerged = false;

  if (seed.allowSubmerged && hasWater) {
    const depth = waterHeight - groundHeight;
    baseY = groundHeight + Math.min(1.5, depth * 0.25);
    submerged = true;
  } else if (seed.floatOnWater && hasWater) {
    baseY = waterHeight;
    submerged = false;
  }

  const anchorOffsetY = seed.anchorOffsetY;
  const grappleable = seed.grappleable ?? false;

  return {
    id: seed.id,
    worldId,
    kind: seed.kind,
    category: seed.category,
    label: seed.label,
    actionVerb: seed.actionVerb,
    pos: { x: seed.x, y: baseY, z: seed.z },
    anchorPos: { x: seed.x, y: baseY + anchorOffsetY, z: seed.z },
    groundHeight,
    waterHeight,
    submerged,
    interactRadius: seed.interactRadius,
    grappleable,
    grappleRangeM: grappleable ? (seed.grappleRangeM ?? 42) : 0,
    requiredDurationSec: seed.requiredDurationSec ?? 0,
    progress: 0,
    completed: false,
    active: true,
    fractureState: 'intact',
    fractureLoad: 0,
    stressTimer: 0,
    ice: seed.kind === 'thin_ice_patch' ? { x: seed.x, z: seed.z, ruptureAgeSec: 0, wakeX: 0, wakeZ: 0 } : undefined,
    cooldownSec: 0,
    colorHex: seed.colorHex,
    metaValue: seed.metaValue ?? 0,
    requiresTool: seed.requiresTool ?? 'none',
  };
}

function seedsForWorld(worldId: FlightWorld): readonly InteractableSeed[] {
  switch (worldId) {
    case 'calibration':
      return [
        {
          id: 'aurelia_crampon_ridge_w',
          kind: 'crampon_anchor',
          category: 'grapple',
          label: 'Glacier Piton Anchor',
          actionVerb: 'ANCHOR',
          x: -210,
          z: 94,
          anchorOffsetY: 2.8,
          interactRadius: 4.5,
          grappleable: true,
          grappleRangeM: 40,
          colorHex: 0xff6b35,
          requiresTool: 'grapple',
        },
        {
          id: 'aurelia_crampon_ridge_e',
          kind: 'crampon_anchor',
          category: 'grapple',
          label: 'Cirque Ice Piton',
          actionVerb: 'ANCHOR',
          x: 216,
          z: 74,
          anchorOffsetY: 3.1,
          interactRadius: 4.5,
          grappleable: true,
          grappleRangeM: 42,
          colorHex: 0xff6b35,
          requiresTool: 'grapple',
        },
        {
          id: 'aurelia_crampon_high_n',
          kind: 'crampon_anchor',
          category: 'grapple',
          label: 'Upper Serac Anchor',
          actionVerb: 'ANCHOR',
          x: 226,
          z: 34,
          anchorOffsetY: 3.4,
          interactRadius: 4.5,
          grappleable: true,
          grappleRangeM: 44,
          colorHex: 0xff6b35,
          requiresTool: 'grapple',
        },
        {
          id: 'aurelia_ice_core_beacon',
          kind: 'ice_core_beacon',
          category: 'scan',
          label: 'Ice-Core Telemetry Beacon',
          actionVerb: 'SAMPLE',
          x: 399,
          z: -225,
          anchorOffsetY: 1.9,
          interactRadius: 5.5,
          requiredDurationSec: 2.2,
          colorHex: 0x5ce1e6,
          metaValue: 79.4,
          requiresTool: 'scanner',
        },
        {
          id: 'aurelia_windsock_alpha',
          kind: 'alpine_windsock',
          category: 'interact',
          label: 'Alpine Katabatic Windsock',
          actionVerb: 'READ WIND',
          x: 406,
          z: -216,
          anchorOffsetY: 3.6,
          interactRadius: 6.0,
          grappleable: true,
          grappleRangeM: 32,
          colorHex: 0xff9f1c,
          metaValue: 0.42,
        },
      ];

    case 'twin_mirrors':
      return [
        {
          id: 'pelagia_buoy_channel',
          kind: 'recorder_buoy',
          category: 'scan',
          label: 'Sunken Recorder Buoy I',
          actionVerb: 'SALVAGE',
          x: -28,
          z: 86,
          anchorOffsetY: 1.2,
          interactRadius: 6.5,
          requiredDurationSec: 2.4,
          allowSubmerged: true,
          colorHex: 0x48cae4,
          metaValue: 11.4,
          requiresTool: 'scanner',
        },
        {
          id: 'pelagia_buoy_lagoon',
          kind: 'recorder_buoy',
          category: 'scan',
          label: 'Sunken Recorder Buoy II',
          actionVerb: 'SALVAGE',
          x: 54,
          z: 192,
          anchorOffsetY: 1.2,
          interactRadius: 6.5,
          requiredDurationSec: 2.6,
          allowSubmerged: true,
          colorHex: 0x48cae4,
          metaValue: 18.2,
          requiresTool: 'scanner',
        },
        {
          id: 'pelagia_sea_stack_hold_w',
          kind: 'sea_stack_hold',
          category: 'grapple',
          label: 'Basalt Sea-Stack Hold',
          actionVerb: 'GRAPPLE',
          x: -201,
          z: -333,
          anchorOffsetY: 3.2,
          interactRadius: 5.0,
          grappleable: true,
          grappleRangeM: 45,
          colorHex: 0x90e0ef,
          requiresTool: 'grapple',
        },
        {
          id: 'pelagia_sea_stack_hold_e',
          kind: 'sea_stack_hold',
          category: 'grapple',
          label: 'Reef Spire Handhold',
          actionVerb: 'GRAPPLE',
          x: 299,
          z: -73,
          anchorOffsetY: 3.6,
          interactRadius: 5.0,
          grappleable: true,
          grappleRangeM: 45,
          colorHex: 0x90e0ef,
          requiresTool: 'grapple',
        },
        {
          id: 'pelagia_tidal_bell',
          kind: 'tidal_bell',
          category: 'interact',
          label: 'Tidal Resonance Bell',
          actionVerb: 'RING',
          x: 0,
          z: -188,
          anchorOffsetY: 2.8,
          interactRadius: 6.5,
          floatOnWater: true,
          colorHex: 0xffd166,
          metaValue: 261.63,
        },
      ];

    case 'roche_slingshot':
      return [
        {
          id: 'orion_gravity_monolith_n',
          kind: 'gravity_monolith',
          category: 'scan',
          label: 'Roche Gravity Monolith',
          actionVerb: 'ATTUNE',
          // Just before the east wall, in scanner reach from the vault runout.
          x: 305,
          z: -76,
          anchorOffsetY: 4.5,
          interactRadius: 7.5,
          requiredDurationSec: 2.5,
          colorHex: 0x9b5de5,
          metaValue: 0.68,
          requiresTool: 'scanner',
        },
        {
          id: 'orion_gravity_monolith_s',
          kind: 'gravity_monolith',
          category: 'scan',
          label: 'Castor Phase Monolith',
          actionVerb: 'ATTUNE',
          x: -273,
          z: 139,
          anchorOffsetY: 4.5,
          interactRadius: 7.5,
          requiredDurationSec: 2.5,
          colorHex: 0x7209b7,
          metaValue: 0.68,
          requiresTool: 'scanner',
        },
        {
          id: 'orion_tether_pylon_w',
          kind: 'tether_pylon',
          category: 'grapple',
          label: 'Low-G Tether Pylon W',
          actionVerb: 'TETHER',
          x: 308,
          z: -40,
          anchorOffsetY: 4.2,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 52,
          colorHex: 0x4cc9f0,
          requiresTool: 'grapple',
        },
        {
          id: 'orion_tether_pylon_e',
          kind: 'tether_pylon',
          category: 'grapple',
          label: 'Low-G Tether Pylon E',
          actionVerb: 'TETHER',
          x: 328,
          z: -12,
          anchorOffsetY: 4.2,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 52,
          colorHex: 0x4cc9f0,
          requiresTool: 'grapple',
        },
        {
          id: 'orion_tether_pylon_apex',
          kind: 'tether_pylon',
          category: 'grapple',
          label: 'Saddle Crest Tether Pylon',
          actionVerb: 'TETHER',
          x: 308,
          z: 24,
          anchorOffsetY: 4.8,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 54,
          colorHex: 0x4cc9f0,
          requiresTool: 'grapple',
        },
      ];

    case 'grand_harmonic':
      return [
        {
          id: 'sahara_solar_relay_1',
          kind: 'solar_relay',
          category: 'interact',
          label: 'Buried Solar Relay I',
          actionVerb: 'EXCAVATE',
          x: 132,
          z: -120,
          anchorOffsetY: 2.2,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 38,
          requiredDurationSec: 3.0,
          colorHex: 0xf4a261,
          metaValue: 1,
        },
        {
          id: 'sahara_solar_relay_2',
          kind: 'solar_relay',
          category: 'interact',
          label: 'Buried Solar Relay II',
          actionVerb: 'EXCAVATE',
          x: 274,
          z: -214,
          anchorOffsetY: 2.2,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 38,
          requiredDurationSec: 3.2,
          colorHex: 0xf4a261,
          metaValue: 2,
        },
        {
          id: 'sahara_solar_relay_3',
          kind: 'solar_relay',
          category: 'interact',
          label: 'Playa Margin Solar Mast',
          actionVerb: 'BRUSH SAND',
          x: -103,
          z: -231,
          anchorOffsetY: 3.0,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 40,
          requiredDurationSec: 2.8,
          colorHex: 0xe76f51,
          metaValue: 3,
        },
        {
          id: 'sahara_mirage_oasis_well',
          kind: 'oasis_well',
          category: 'shelter',
          label: 'Mirage Oasis Well',
          actionVerb: 'COOL VISOR',
          x: 52,
          z: -416,
          anchorOffsetY: 1.4,
          interactRadius: 7.0,
          colorHex: 0x2a9d8f,
          metaValue: -18,
        },
      ];

    case 'velvet_shear':
      return [
        {
          id: 'calypso_vine_anchor_1',
          kind: 'karst_vine_anchor',
          category: 'grapple',
          label: 'Karst Canopy Vine Anchor',
          actionVerb: 'SWING',
          x: -79,
          z: 2,
          anchorOffsetY: 5.8,
          interactRadius: 5.0,
          grappleable: true,
          grappleRangeM: 44,
          colorHex: 0x52b788,
          requiresTool: 'grapple',
        },
        {
          id: 'calypso_vine_anchor_2',
          kind: 'karst_vine_anchor',
          category: 'grapple',
          label: 'Tepui Ledge Vine Anchor',
          actionVerb: 'SWING',
          x: 89,
          z: -219,
          anchorOffsetY: 6.2,
          interactRadius: 5.0,
          grappleable: true,
          grappleRangeM: 44,
          colorHex: 0x52b788,
          requiresTool: 'grapple',
        },
        {
          id: 'calypso_visor_wipe_station',
          kind: 'visor_wipe_station',
          category: 'interact',
          label: 'Waterfall Mist Wipe Station',
          actionVerb: 'WIPE VISOR',
          x: 18,
          z: -204,
          anchorOffsetY: 1.6,
          interactRadius: 6.5,
          colorHex: 0x48bfe3,
        },
        {
          id: 'calypso_biolum_flora_1',
          kind: 'biolum_flora',
          category: 'scan',
          label: 'Bioluminescent Canopy Orchid',
          actionVerb: 'SCAN',
          x: 110,
          z: -156,
          anchorOffsetY: 1.1,
          interactRadius: 5.0,
          requiredDurationSec: 1.8,
          colorHex: 0x64dfdf,
          metaValue: 1.35,
          requiresTool: 'scanner',
        },
        {
          id: 'calypso_biolum_flora_2',
          kind: 'biolum_flora',
          category: 'scan',
          label: 'Emerald Mist Spore Cluster',
          actionVerb: 'SCAN',
          x: -80,
          z: -231,
          anchorOffsetY: 1.0,
          interactRadius: 5.0,
          requiredDurationSec: 1.8,
          colorHex: 0x72efdd,
          metaValue: 2.1,
          requiresTool: 'scanner',
        },
      ];

    case 'vulcan_caldera':
      return [
        {
          id: 'vulcan_core_sample_vent',
          kind: 'geothermal_vent',
          category: 'scan',
          label: 'Geothermal Core Sample Vent',
          actionVerb: 'EXTRACT CORE',
          x: 4,
          z: -374,
          anchorOffsetY: 1.8,
          interactRadius: 6.0,
          requiredDurationSec: 3.0,
          colorHex: 0xff5400,
          metaValue: 412,
          requiresTool: 'scanner',
        },
        {
          id: 'vulcan_thermal_shelter',
          kind: 'thermal_shelter',
          category: 'shelter',
          label: 'Basalt Thermal Shelter',
          actionVerb: 'SHELTER',
          x: -240,
          z: 80,
          anchorOffsetY: 2.4,
          interactRadius: 7.5,
          colorHex: 0xffb703,
          metaValue: -24,
        },
        {
          id: 'vulcan_basalt_post_w',
          kind: 'basalt_grapple_post',
          category: 'grapple',
          label: 'Hex-Basalt Grapple Post W',
          actionVerb: 'GRAPPLE',
          x: -35,
          z: 290,
          anchorOffsetY: 3.2,
          interactRadius: 4.8,
          grappleable: true,
          grappleRangeM: 42,
          colorHex: 0xfb8500,
          requiresTool: 'grapple',
        },
        {
          id: 'vulcan_basalt_post_e',
          kind: 'basalt_grapple_post',
          category: 'grapple',
          label: 'Hex-Basalt Grapple Post E',
          actionVerb: 'GRAPPLE',
          x: 4,
          z: 288,
          anchorOffsetY: 3.4,
          interactRadius: 4.8,
          grappleable: true,
          grappleRangeM: 42,
          colorHex: 0xfb8500,
          requiresTool: 'grapple',
        },
      ];

    case 'borealis_fjord':
      return [
        {
          id: 'borealis_thin_ice_1',
          kind: 'thin_ice_patch',
          category: 'hazard',
          label: 'Thin-Ice Fracture Zone I',
          actionVerb: '',
          x: -14,
          z: -102,
          anchorOffsetY: 0.1,
          interactRadius: 8.5,
          floatOnWater: true,
          colorHex: 0xa8dadc,
          metaValue: 0.08,
        },
        {
          id: 'borealis_thin_ice_2',
          kind: 'thin_ice_patch',
          category: 'hazard',
          label: 'Thin-Ice Fracture Zone II',
          actionVerb: '',
          x: 26,
          z: -214,
          anchorOffsetY: 0.1,
          interactRadius: 9.0,
          floatOnWater: true,
          colorHex: 0x89c2d9,
          metaValue: 0.06,
        },
        {
          id: 'borealis_aurora_tuner',
          kind: 'aurora_beacon_tuner',
          category: 'interact',
          label: 'Aurora Beacon Tuner',
          actionVerb: 'TUNE',
          x: -112,
          z: -86,
          anchorOffsetY: 3.0,
          interactRadius: 6.0,
          grappleable: true,
          grappleRangeM: 40,
          requiredDurationSec: 2.6,
          colorHex: 0x38f8b0,
          metaValue: 557.7,
        },
        {
          id: 'borealis_ice_cavern_scan',
          kind: 'ice_cavern_scan',
          category: 'scan',
          label: 'Ice Cavern Resonance Wall',
          actionVerb: 'SCAN',
          x: 118,
          z: -135,
          anchorOffsetY: 2.6,
          interactRadius: 6.5,
          grappleable: true,
          grappleRangeM: 38,
          requiredDurationSec: 2.4,
          colorHex: 0x8ad8ff,
          requiresTool: 'scanner',
        },
        {
          id: 'borealis_ice_piton_n',
          kind: 'crampon_anchor',
          category: 'grapple',
          label: 'Fjord Rim Ice Anchor',
          actionVerb: 'ANCHOR',
          x: -140,
          z: -99,
          anchorOffsetY: 3.2,
          interactRadius: 4.5,
          grappleable: true,
          grappleRangeM: 42,
          colorHex: 0x80ffdb,
          requiresTool: 'grapple',
        },
      ];

    case 'free_flight':
      return [
        {
          id: 'gaia_cairn_alpine',
          kind: 'biome_cairn',
          category: 'interact',
          label: 'Alpine Divide Cairn',
          actionVerb: 'LOG CAIRN',
          x: 15,
          z: -165,
          anchorOffsetY: 1.8,
          interactRadius: 6.0,
          colorHex: 0xcbe8f6,
          metaValue: 1,
        },
        {
          id: 'gaia_cairn_delta',
          kind: 'biome_cairn',
          category: 'interact',
          label: 'Tepui-Coast Cairn',
          actionVerb: 'LOG CAIRN',
          x: -238,
          z: -60,
          anchorOffsetY: 1.8,
          interactRadius: 6.0,
          colorHex: 0x52b788,
          metaValue: 2,
        },
        {
          id: 'gaia_cairn_atoll',
          kind: 'biome_cairn',
          category: 'interact',
          label: 'Coral Atoll Cairn',
          actionVerb: 'LOG CAIRN',
          x: -103,
          z: 209,
          anchorOffsetY: 1.8,
          interactRadius: 6.0,
          colorHex: 0x48cae4,
          metaValue: 3,
        },
        {
          id: 'gaia_field_repair_beacon',
          kind: 'field_repair_beacon',
          category: 'repair',
          label: 'Field-Repair & Re-Trim Beacon',
          actionVerb: 'REPAIR / RE-TRIM',
          x: 24,
          z: -48,
          anchorOffsetY: 2.5,
          interactRadius: 7.5,
          requiredDurationSec: 2.0,
          colorHex: 0xffd166,
          requiresTool: 'repair',
        },
        {
          id: 'gaia_weather_relay_n',
          kind: 'weather_relay_mount',
          category: 'grapple',
          label: 'Ridge Weather Relay Mount',
          actionVerb: 'GRAPPLE',
          x: 76,
          z: -172,
          anchorOffsetY: 4.0,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 46,
          colorHex: 0xf4a261,
          requiresTool: 'grapple',
        },
        {
          id: 'gaia_weather_relay_e',
          kind: 'weather_relay_mount',
          category: 'grapple',
          label: 'Erg Weather Relay Mount',
          actionVerb: 'GRAPPLE',
          x: 204,
          z: -88,
          anchorOffsetY: 4.0,
          interactRadius: 5.5,
          grappleable: true,
          grappleRangeM: 46,
          colorHex: 0xf4a261,
          requiresTool: 'grapple',
        },
      ];
  }
}

/**
 * Deterministically builds grounded interactables and grapple anchors for any
 * of the 8 FlightWorlds using the world's terrain and water height samplers.
 */
export function buildWorldInteractables(
  worldId: FlightWorld,
  terrainHeightAt: HeightQueryFn,
  waterHeightAt: HeightQueryFn = defaultWaterHeight
): WorldInteractableRegistry {
  const seeds = seedsForWorld(worldId);
  const items: WorldInteractable[] = [];
  const grappleAnchors: WorldInteractable[] = [];
  const thinIcePatches: WorldInteractable[] = [];

  for (let i = 0; i < seeds.length; i++) {
    const item = makeItem(worldId, seeds[i], terrainHeightAt, waterHeightAt);
    items.push(item);
    if (item.grappleable) grappleAnchors.push(item);
    if (item.kind === 'thin_ice_patch') thinIcePatches.push(item);
  }

  return { worldId, items, grappleAnchors, thinIcePatches };
}

/** Human-readable equip key hint for interactables that require a Journeyman tool. */
export function getRequiredToolHint(tool: JourneymanToolKind): string {
  switch (tool) {
    case 'scanner':
      return '[1] EQUIP SCANNER';
    case 'rangefinder':
      return '[2] EQUIP RANGEFINDER';
    case 'grapple':
      return '[3] EQUIP GRAPPLE';
    case 'repair':
      return '[G] EQUIP REPAIR';
    case 'none':
    default:
      return '';
  }
}

/**
 * Formats an unambiguous HUD interaction prompt including tool-equip hints or
 * timed hold progress percentage so `[E]` never silently fails.
 */
export function getInteractablePromptText(res: Readonly<NearestInteractableResult>): string {
  if (!res.found) return '';
  if (res.item?.category === 'hazard') {
    const pct = Math.round(clamp(res.holdProgress, 0, 1) * 100);
    return pct > 0 && pct < 100
      ? `THIN ICE · FRACTURE ${pct}%`
      : res.promptLabel;
  }
  if (res.requiredToolMissing && res.requiredToolHint) {
    return `${res.requiredToolHint} · ${res.promptLabel}`;
  }
  const pct = Math.round(clamp(res.holdProgress, 0, 1) * 100);
  if (pct > 0 && pct < 100) {
    return res.actionVerb
      ? `${res.actionVerb} · ${res.promptLabel} (${pct}%)`
      : `${res.promptLabel} (${pct}%)`;
  }
  return res.actionVerb ? `${res.actionVerb} · ${res.promptLabel}` : res.promptLabel;
}

/** Zero-GC out-param factory for nearest interactable queries. */
export function createNearestInteractableResult(): NearestInteractableResult {
  return {
    found: false,
    item: null,
    index: -1,
    distM: Infinity,
    promptLabel: '',
    actionVerb: '',
    progress: 0,
    holdProgress: 0,
    completed: false,
    canInteract: false,
    requiredTool: 'none',
    requiredToolMissing: false,
    requiredToolHint: '',
    fractureState: 'intact',
  };
}

/** Zero-GC out-param factory for detailed interactable step results. */
export function createInteractableStepResult(): InteractableStepResult {
  return {
    completed: false,
    requiredTool: 'none',
    requiredToolMissing: false,
    requiredToolHint: '',
    actionVerb: '',
    holdProgress: 0,
  };
}

/** Zero-GC out-param factory for nearest grapple anchor queries. */
export function createNearestGrappleAnchorResult(): NearestGrappleAnchorResult {
  return {
    found: false,
    anchor: null,
    index: -1,
    distM: Infinity,
    aimScore: -1,
    anchorPos: { x: 0, y: 0, z: 0 },
  };
}

/**
 * Zero-GC proximity query writing the nearest interactable into `out`.
 * Prefers actionable in-radius items over merely visible nearby items.
 * Excludes `category === 'hazard'` from `[E]` actionability.
 * When `activeTool` is provided, populates `requiredToolMissing` and
 * `requiredToolHint` so callers can auto-equip or display an equip hint
 * instead of silently failing `[E]` presses.
 */
export function findNearestInteractable(
  out: NearestInteractableResult,
  registry: WorldInteractableRegistry,
  pos: Vec3,
  maxRangeM = DEFAULT_MAX_QUERY_RANGE_M,
  includeCompleted = false,
  activeTool?: JourneymanToolKind
): NearestInteractableResult {
  const items = registry.items;
  let bestActionIdx = -1;
  let bestActionDist = Infinity;
  let bestAnyIdx = -1;
  let bestAnyDist = Infinity;

  const px = pos.x;
  const py = pos.y;
  const pz = pos.z;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item.active) continue;
    const repeatable = isRepeatableKind(item.kind);
    if (item.completed && !includeCompleted && !repeatable) continue;

    const dx = item.pos.x - px;
    const dz = item.pos.z - pz;
    const dyRaw = item.pos.y - py;
    // Allow horizontal surface-swimming interaction with submerged tethered props
    // (e.g. Pelagia recorder buoys) while keeping item.submerged/pos.y seabed-anchored.
    const surfaceSwimReachable =
      item.submerged &&
      item.waterHeight > DRY_WATER_SENTINEL &&
      item.waterHeight - item.pos.y <= 4.5 &&
      py >= item.pos.y - 2.0 &&
      py <= item.waterHeight + 2.5;
    const dy = surfaceSwimReachable ? 0 : dyRaw;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > maxRangeM * maxRangeM) continue;

    const dist = Math.sqrt(distSq);
    const isHazard = item.category === 'hazard';
    const canAct =
      !isHazard &&
      dist <= item.interactRadius &&
      item.cooldownSec <= 0 &&
      (!item.completed || repeatable);

    if (canAct && dist < bestActionDist) {
      bestActionDist = dist;
      bestActionIdx = i;
    }
    if (dist < bestAnyDist) {
      bestAnyDist = dist;
      bestAnyIdx = i;
    }
  }

  const chosenIdx = bestActionIdx >= 0 ? bestActionIdx : bestAnyIdx;
  if (chosenIdx < 0) {
    out.found = false;
    out.item = null;
    out.index = -1;
    out.distM = Infinity;
    out.promptLabel = '';
    out.actionVerb = '';
    out.progress = 0;
    out.holdProgress = 0;
    out.completed = false;
    out.canInteract = false;
    out.requiredTool = 'none';
    out.requiredToolMissing = false;
    out.requiredToolHint = '';
    out.fractureState = 'intact';
    return out;
  }

  const chosen = items[chosenIdx];
  const chosenDist = bestActionIdx >= 0 ? bestActionDist : bestAnyDist;
  const repeatable = isRepeatableKind(chosen.kind);
  const isChosenHazard = chosen.category === 'hazard';
  const requiredToolMissing =
    !isChosenHazard &&
    activeTool !== undefined &&
    chosen.requiresTool !== 'none' &&
    activeTool !== chosen.requiresTool;

  out.found = true;
  out.item = chosen;
  out.index = chosenIdx;
  out.distM = chosenDist;
  out.promptLabel = chosen.label;
  out.actionVerb = isChosenHazard ? '' : chosen.actionVerb;
  out.progress = chosen.progress;
  out.holdProgress = chosen.progress;
  out.completed = chosen.completed;
  out.canInteract =
    !isChosenHazard &&
    chosenDist <= chosen.interactRadius &&
    chosen.cooldownSec <= 0 &&
    (!chosen.completed || repeatable);
  out.requiredTool = chosen.requiresTool;
  out.requiredToolMissing = requiredToolMissing;
  out.requiredToolHint = requiredToolMissing ? getRequiredToolHint(chosen.requiresTool) : '';
  out.fractureState = chosen.fractureState;
  return out;
}

/**
 * Zero-GC directional grapple anchor query writing the best anchor into `out`.
 * When `aimDir` is omitted, chooses the closest grapple anchor within range.
 */
export function findNearestGrappleAnchor(
  out: NearestGrappleAnchorResult,
  registry: WorldInteractableRegistry,
  pos: Vec3,
  aimDir?: Vec3 | null,
  maxRangeOverrideM?: number,
  minAimDot = DEFAULT_MIN_AIM_DOT
): NearestGrappleAnchorResult {
  const anchors = registry.grappleAnchors;
  let bestIdx = -1;
  let bestScore = -Infinity;
  let bestDist = Infinity;

  const px = pos.x;
  const py = pos.y;
  const pz = pos.z;

  let ax = 0;
  let ay = 0;
  let az = 0;
  let useAim = false;
  if (aimDir) {
    const aimLen = Math.sqrt(aimDir.x * aimDir.x + aimDir.y * aimDir.y + aimDir.z * aimDir.z);
    if (aimLen > 1e-6) {
      ax = aimDir.x / aimLen;
      ay = aimDir.y / aimLen;
      az = aimDir.z / aimLen;
      useAim = true;
    }
  }

  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    if (!anchor.active || !anchor.grappleable) continue;
    const rangeM =
      maxRangeOverrideM !== undefined
        ? Math.min(anchor.grappleRangeM, maxRangeOverrideM)
        : anchor.grappleRangeM;

    const dx = anchor.anchorPos.x - px;
    const dy = anchor.anchorPos.y - py;
    const dz = anchor.anchorPos.z - pz;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq > rangeM * rangeM || distSq < 0.25) continue;

    const dist = Math.sqrt(distSq);
    const invDist = 1 / dist;
    let aimDot = 1;
    if (useAim) {
      aimDot = (dx * ax + dy * ay + dz * az) * invDist;
      if (aimDot < minAimDot) continue;
    }

    const score = useAim ? aimDot * 0.7 + (1 - dist / Math.max(1, rangeM)) * 0.3 : 1 - dist / Math.max(1, rangeM);
    if (score > bestScore) {
      bestScore = score;
      bestDist = dist;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) {
    out.found = false;
    out.anchor = null;
    out.index = -1;
    out.distM = Infinity;
    out.aimScore = -1;
    out.anchorPos.x = 0;
    out.anchorPos.y = 0;
    out.anchorPos.z = 0;
    return out;
  }

  const chosen = anchors[bestIdx];
  out.found = true;
  out.anchor = chosen;
  out.index = bestIdx;
  out.distM = bestDist;
  out.aimScore = bestScore;
  out.anchorPos.x = chosen.anchorPos.x;
  out.anchorPos.y = chosen.anchorPos.y;
  out.anchorPos.z = chosen.anchorPos.z;
  return out;
}

/**
 * Advances an interactable's hold-progress / completion / cooldown in place.
 * Returns `true` only on the tick when the interaction finishes.
 */
export function stepInteractableAction(
  item: WorldInteractable,
  dt: number,
  isInteracting: boolean,
  activeTool?: JourneymanToolKind
): boolean {
  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
  if (item.cooldownSec > 0) {
    item.cooldownSec = Math.max(0, item.cooldownSec - safeDt);
  }
  if (!item.active || item.cooldownSec > 0 || item.category === 'hazard') return false;

  const repeatable = isRepeatableKind(item.kind);
  if (item.completed && !repeatable) return false;

  const toolOk =
    activeTool === undefined ||
    item.requiresTool === 'none' ||
    activeTool === item.requiresTool;

  if (!isInteracting || !toolOk) {
    if (!item.completed && item.requiredDurationSec > 0 && item.progress > 0) {
      item.progress = Math.max(0, item.progress - safeDt * 0.35);
    }
    return false;
  }

  if (item.requiredDurationSec <= 0) {
    item.progress = 1;
    item.completed = !repeatable;
    item.cooldownSec = cooldownForKind(item.kind);
    return true;
  }

  item.progress = clamp(item.progress + safeDt / item.requiredDurationSec, 0, 1);
  if (item.progress >= 1) {
    if (repeatable) {
      item.progress = 0;
      item.cooldownSec = cooldownForKind(item.kind);
    } else {
      item.completed = true;
    }
    return true;
  }
  return false;
}

/**
 * Zero-GC detailed wrapper over `stepInteractableAction` exposing missing-tool
 * state, equip hint, `actionVerb`, and live `holdProgress` (`0..1`).
 */
export function stepInteractableActionDetailed(
  out: InteractableStepResult,
  item: WorldInteractable,
  dt: number,
  isInteracting: boolean,
  activeTool?: JourneymanToolKind
): InteractableStepResult {
  const requiredToolMissing =
    activeTool !== undefined &&
    item.requiresTool !== 'none' &&
    activeTool !== item.requiresTool;
  const completed = stepInteractableAction(item, dt, isInteracting, activeTool);
  out.completed = completed;
  out.requiredTool = item.requiresTool;
  out.requiredToolMissing = requiredToolMissing;
  out.requiredToolHint = requiredToolMissing ? getRequiredToolHint(item.requiresTool) : '';
  out.actionVerb = item.actionVerb;
  out.holdProgress = completed ? 1 : item.progress;
  return out;
}

/** The undeformed top clears the maximum fjord wave crest by two centimetres. */
export const THIN_ICE_FREEBOARD = 0.14;
export const THIN_ICE_SEGMENTS = 48;
export const THIN_ICE_SKIRT_DEPTH = .55;
export const THIN_ICE_SKIRT_FLARE = .96 / .90;
export const THIN_ICE_FLEX_FALLOFF = 1.21;

/** Both the rim mesh and boot queries follow the same scalloped edge. */
export function thinIceRadius(p: WorldInteractable, angle: number): number {
  const phase = p.pos.z * .07 + p.pos.x * .23;
  return p.interactRadius * (1 + .085 * Math.sin(3 * angle + phase)
    + .055 * Math.cos(5 * angle - phase * 1.5) + .03 * Math.sin(7 * angle + phase * .65));
}

/** Distance from the centre to the actual chord between two rim vertices. */
export function thinIceEdgeRadius(p: WorldInteractable, angle: number): number {
  const stride = 2 * Math.PI / THIN_ICE_SEGMENTS;
  const start = (Math.floor(angle / stride - .5) + .5) * stride;
  const a = thinIceRadius(p, start), b = thinIceRadius(p, start + stride);
  return a * b * Math.sin(stride) / (a * Math.sin(angle - start) + b * Math.sin(start + stride - angle));
}

export function onThinIce(p: WorldInteractable, x: number, z: number, reach: number): boolean {
  const dx = x - p.pos.x, dz = z - p.pos.z;
  const distance = Math.hypot(dx, dz) - reach;
  if (distance < p.interactRadius * .82) return true;
  if (distance > p.interactRadius * 1.17) return false;
  return distance <= thinIceEdgeRadius(p, Math.atan2(dz, dx));
}

/** Yield under the boots during the last part of the load cycle. The
 * acceleration ramps the feet through the waterline before separation. */
export function thinIceDeflection(load: number): number {
  const t = clamp((load - .68) / .32, 0, 1);
  return .68 * t * t;
}

export function thinIceSurfaceY(p: WorldInteractable): number {
  return p.pos.y + THIN_ICE_FREEBOARD - thinIceDeflection(p.fractureLoad);
}

/** Finer cells at the centre bend more locally than the wide outer slabs. */
export function thinIceFlexRadius(p: WorldInteractable): number {
  return p.ice ? Math.min(2.44, 1 + .9 * Math.hypot(p.ice.x - p.pos.x, p.ice.z - p.pos.z)) : 1;
}

/** Integrate the swimmer's drag over the first strokes in the opening.
 * The deeper the swimmer or the farther from the break, the less of the
 * impulse reaches the surface. Store a bounded displacement in metres. */
function advanceBrokenIce(patch: WorldInteractable, playerPos: Vec3, dt: number, swimVelocity?: Vec3) {
  const ice = patch.ice;
  if (!ice) return;
  ice.ruptureAgeSec = Math.min(8, ice.ruptureAgeSec + dt);
  if (!swimVelocity || ice.ruptureAgeSec >= 2.5) return;
  const dx = playerPos.x - ice.x, dz = playerPos.z - ice.z;
  const local = Math.max(0, 1 - (dx * dx + dz * dz) / 9);
  const surface = clamp((playerPos.y - patch.pos.y + 2.4) / 1.4, 0, 1);
  if (!local || !surface) return;
  const speed = Math.hypot(swimVelocity.x, swimVelocity.z);
  if (speed < .001 || !Number.isFinite(speed)) return;
  const flow = Math.min(speed, 3);
  const impulse = .22 * dt * local * surface * flow * flow / speed;
  const x = ice.wakeX + swimVelocity.x * impulse;
  const z = ice.wakeZ + swimVelocity.z * impulse;
  const scale = .72 / Math.max(.72, Math.hypot(x, z));
  ice.wakeX = x * scale;
  ice.wakeZ = z * scale;
}

/**
 * Zero-GC Borealis thin-ice fracture state updater.
 * Returns the thin-ice patch currently supporting `playerPos`, or `null`.
 */
export function stepThinIcePatches(
  registry: WorldInteractableRegistry,
  playerPos: Vec3,
  playerFootRadiusM: number,
  dt: number,
  heavyLoad = false,
  bearingWeight = true,
  swimVelocity?: Vec3
): WorldInteractable | null {
  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
  const patches = registry.thinIcePatches;
  let steppedOn: WorldInteractable | null = null;

  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i];
    if (!patch.active) continue;

    if (patch.fractureState === 'ruptured') {
      advanceBrokenIce(patch, playerPos, safeDt, swimVelocity);
      if (Math.abs(playerPos.y - patch.pos.y) <= 2.2 &&
          onThinIce(patch, playerPos.x, playerPos.z, playerFootRadiusM)) steppedOn = patch;
      continue;
    }
    const inside = bearingWeight && Math.abs(playerPos.y - thinIceSurfaceY(patch)) < .65 &&
      onThinIce(patch, playerPos.x, playerPos.z, Math.max(0, playerFootRadiusM));

    if (inside) {
      steppedOn = patch;
      if (patch.ice) {
        patch.ice.x = playerPos.x;
        patch.ice.z = playerPos.z;
      }
      patch.stressTimer += safeDt;
      const loadRate = heavyLoad ? 0.85 : 0.55;
      patch.fractureLoad = clamp(patch.fractureLoad + safeDt * loadRate, 0, 1);
      patch.progress = patch.fractureLoad;
      if (patch.fractureLoad >= 1) {
        patch.fractureState = 'ruptured';
        patch.completed = true;
      } else if (patch.fractureLoad >= 0.45) {
        patch.fractureState = 'cracking';
      } else {
        patch.fractureState = 'warning';
      }
    } else {
      patch.fractureLoad = Math.max(0, patch.fractureLoad - safeDt * 0.25);
      patch.progress = patch.fractureLoad;
      patch.stressTimer = Math.max(0, patch.stressTimer - safeDt * 0.4);
      if (patch.fractureLoad <= 0.01) {
        patch.fractureState = 'intact';
      } else if (patch.fractureLoad < 0.35 && patch.fractureState === 'cracking') {
        patch.fractureState = 'warning';
      }
    }
  }

  return steppedOn;
}

/** Resets mutable runtime fields across all interactables without reallocating. */
export function resetWorldInteractables(registry: WorldInteractableRegistry): void {
  const items = registry.items;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    item.progress = 0;
    item.completed = false;
    item.active = true;
    item.fractureState = 'intact';
    item.fractureLoad = 0;
    item.stressTimer = 0;
    if (item.ice) {
      item.ice.x = item.pos.x;
      item.ice.z = item.pos.z;
      item.ice.ruptureAgeSec = 0;
      item.ice.wakeX = item.ice.wakeZ = 0;
    }
    item.cooldownSec = 0;
  }
}
