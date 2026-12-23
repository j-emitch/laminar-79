import * as THREE from 'three';
import type { ClimateConfig } from '../sim/climate';
import { clamp, lerp, smoothstep, vec3, type Vec3 } from '../sim/math';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';

export type GroundRampKind = 'kicker' | 'halfpipe' | 'berm' | 'table' | 'rim_lip' | 'ice_jump';

export interface GroundRampDef {
  id: string;
  biome: TerrainBiomeId;
  kind: GroundRampKind;
  /** World X center (m) */
  x: number;
  /** World Z center (m) */
  z: number;
  /**
   * Orientation yaw (radians, Three.js Y-up right-handed rotation).
   * Local +Z (entry -length/2 → launch lip +length/2) maps to world (sin(yaw), 0, cos(yaw)).
   * Local +X (lateral) maps to world (cos(yaw), 0, -sin(yaw)).
   */
  yaw: number;
  /** Total footprint length along local forward axis (m) */
  length: number;
  /** Total footprint width along local lateral axis (m) */
  width: number;
  /** Peak added elevation above base terrain (m) */
  height: number;
  /** Launch boost hint [0..1.5] for speeder takeoff impulse & trick scoring */
  rampBoost: number;
  /** Optional readable feature label */
  label?: string;
  /** Optional subtle surface magma/mineral fissure strip (used on volcanic basalt wedges) */
  hasFissureStrip?: boolean;
  /** Optional quadrant accent override (used by multi-biome `orrery_lab` cross-ramps) */
  accentBiome?: 'alpine' | 'jungle' | 'desert' | 'ocean';
}

export interface GroundRampSample {
  /** Exact height added above `terrain.heightAt(x, z)` at (x, z) (m) */
  heightAdd: number;
  /** Unit upward normal of the ramp heightfield in world space (0, 1, 0 when off ramp) */
  normal: Vec3;
  /** True when inside an active playable ramp surface (`heightAdd > 0.02`) */
  isRamp: boolean;
  /** Launch boost factor at this exact sample point (0 outside active ramp deck) */
  rampBoost: number;
  /** Identifier of the active ramp, or '' when outside all ramps */
  id: string;
}

interface CompiledRamp {
  def: GroundRampDef;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  halfL: number;
  halfW: number;
  boundR: number;
}

interface RampEval {
  heightAdd: number;
  boostWeight: number;
}

interface BiomeRampPalette {
  baseHex: string;
  deckHex: string;
  crestHex: string;
  skirtHex: string;
  troughHex: string;
  trimHex: string;
  roughness: number;
  metalness: number;
  trimRoughness: number;
  trimMetalness: number;
  fissureEmissiveHex?: string;
  fissureEmissiveIntensity?: number;
}

const RAW_RAMPS_BY_BIOME: Record<TerrainBiomeId, readonly GroundRampDef[]> = {
  // Aurelia-79 (world: calibration) — alpine snow halfpipes & glacier kicker wedges
  aurelia_mesa: [
    {
      id: 'aurelia_kicker_spawn_w',
      biome: 'aurelia_mesa',
      kind: 'kicker',
      x: -330,
      z: 195,
      yaw: 0.38,
      length: 54,
      width: 22,
      height: 8.5,
      rampBoost: 0.72,
      label: 'West Moraine Kicker',
    },
    {
      id: 'aurelia_halfpipe_spawn_e',
      biome: 'aurelia_mesa',
      kind: 'halfpipe',
      x: 55,
      z: 1420,
      yaw: 1.39,
      length: 92,
      width: 44,
      height: 7.5,
      rampBoost: 0.52,
      label: 'East Tarn Snow Pipe',
    },
    {
      id: 'aurelia_kicker_south_e',
      biome: 'aurelia_mesa',
      kind: 'kicker',
      x: 410,
      z: 395,
      yaw: -2.42,
      length: 52,
      width: 22,
      height: 8.0,
      rampBoost: 0.68,
      label: 'South Glacier Wedge',
    },
    {
      id: 'aurelia_berm_south_w',
      biome: 'aurelia_mesa',
      kind: 'berm',
      x: -680,
      z: -50,
      yaw: 0.82,
      length: 76,
      width: 34,
      height: 7.0,
      rampBoost: 0.44,
      label: 'Moraine Sweep Berm',
    },
    {
      id: 'aurelia_ice_jump_cirque_e',
      biome: 'aurelia_mesa',
      kind: 'ice_jump',
      x: 615,
      z: -1170,
      yaw: -1.85,
      length: 58,
      width: 24,
      height: 9.5,
      rampBoost: 0.84,
      label: 'Cirque Glacier Jump',
    },
    {
      id: 'aurelia_halfpipe_cirque_w',
      biome: 'aurelia_mesa',
      kind: 'halfpipe',
      x: 510,
      z: -1765,
      yaw: 0.64,
      length: 96,
      width: 46,
      height: 8.0,
      rampBoost: 0.55,
      label: 'West Couloir Halfpipe',
    },
    {
      id: 'aurelia_kicker_outer_n',
      biome: 'aurelia_mesa',
      kind: 'kicker',
      x: -330,
      z: -1415,
      yaw: 2.72,
      length: 62,
      width: 26,
      height: 10.0,
      rampBoost: 0.82,
      label: 'North Pass Kicker',
    },
    {
      id: 'aurelia_table_outer_sw',
      biome: 'aurelia_mesa',
      kind: 'table',
      x: -435,
      z: 965,
      yaw: 1.57,
      length: 84,
      width: 30,
      height: 6.5,
      rampBoost: 0.58,
      label: 'Timberline Glacier Table',
    },
    {
      id: 'aurelia_ice_jump_outer_se',
      biome: 'aurelia_mesa',
      kind: 'ice_jump',
      x: 440,
      z: 720,
      yaw: -2.18,
      length: 64,
      width: 26,
      height: 9.5,
      rampBoost: 0.86,
      label: 'Perigee Shelf Jump',
    },
  ],

  // Calypso-4 (world: velvet_shear) — mossy karst stone launch ramps
  calypso_canyon: [
    {
      id: 'calypso_kicker_spawn_w',
      biome: 'calypso_canyon',
      kind: 'kicker',
      x: -155,
      z: -15,
      yaw: 1.05,
      length: 54,
      width: 24,
      height: 8.5,
      rampBoost: 0.74,
      label: 'West Karst Launch',
    },
    {
      id: 'calypso_kicker_spawn_e',
      biome: 'calypso_canyon',
      kind: 'kicker',
      x: 420,
      z: 400,
      yaw: -2.02,
      length: 56,
      width: 24,
      height: 8.0,
      rampBoost: 0.7,
      label: 'Emerald Bank Wedge',
    },
    {
      id: 'calypso_halfpipe_south_w',
      biome: 'calypso_canyon',
      kind: 'halfpipe',
      x: -420,
      z: 400,
      yaw: 0.34,
      length: 92,
      width: 44,
      height: 7.5,
      rampBoost: 0.5,
      label: 'Moss Karst Channel',
    },
    {
      id: 'calypso_berm_mid_w',
      biome: 'calypso_canyon',
      kind: 'berm',
      x: -450,
      z: 90,
      yaw: 0.15,
      length: 78,
      width: 34,
      height: 7.0,
      rampBoost: 0.45,
      label: 'Venturi Rim Berm',
    },
    {
      id: 'calypso_table_tepui_w',
      biome: 'calypso_canyon',
      kind: 'table',
      x: -700,
      z: 200,
      yaw: -0.42,
      length: 82,
      width: 30,
      height: 6.5,
      rampBoost: 0.56,
      label: 'Tepui Terrace Table',
    },
    {
      id: 'calypso_kicker_outer_se',
      biome: 'calypso_canyon',
      kind: 'kicker',
      x: 660,
      z: 655,
      yaw: -2.55,
      length: 60,
      width: 26,
      height: 9.0,
      rampBoost: 0.78,
      label: 'Canopy Rim Kicker',
    },
    {
      id: 'calypso_kicker_outer_nw',
      biome: 'calypso_canyon',
      kind: 'kicker',
      x: -700,
      z: 600,
      yaw: 0.85,
      length: 58,
      width: 24,
      height: 9.0,
      rampBoost: 0.76,
      label: 'Monsoon Ledge Ramp',
    },
    {
      id: 'calypso_halfpipe_outer_e',
      biome: 'calypso_canyon',
      kind: 'halfpipe',
      x: 685,
      z: 55,
      yaw: -0.22,
      length: 98,
      width: 46,
      height: 8.0,
      rampBoost: 0.54,
      label: 'Outer Limestone Pipe',
    },
  ],

  // Pelagia-54 (world: twin_mirrors) — coastal sandstone berms & beach kickers along the coral motu crescent
  saturnia_spires: [
    {
      id: 'pelagia_kicker_motu_s',
      biome: 'saturnia_spires',
      kind: 'kicker',
      x: 335,
      z: -95,
      yaw: -2.28,
      length: 48,
      width: 20,
      height: 6.5,
      rampBoost: 0.72,
      label: 'South Motu Beach Kicker',
    },
    {
      id: 'pelagia_berm_motu_se',
      biome: 'saturnia_spires',
      kind: 'berm',
      x: 441,
      z: -322,
      yaw: -0.18,
      length: 62,
      width: 24,
      height: 6.0,
      rampBoost: 0.48,
      label: 'Coral Crescent Berm',
    },
    {
      id: 'pelagia_kicker_motu_e',
      biome: 'saturnia_spires',
      kind: 'kicker',
      x: 428,
      z: -410,
      yaw: -1.62,
      length: 50,
      width: 22,
      height: 7.0,
      rampBoost: 0.78,
      label: 'Lagoon Spit Kicker',
    },
    {
      id: 'pelagia_table_motu_ne',
      biome: 'saturnia_spires',
      kind: 'table',
      x: 420,
      z: -475,
      yaw: 0.14,
      length: 56,
      width: 24,
      height: 5.0,
      rampBoost: 0.56,
      label: 'Sandbar Skim Table',
    },
    {
      id: 'pelagia_berm_motu_n',
      biome: 'saturnia_spires',
      kind: 'berm',
      x: 325,
      z: -670,
      yaw: -0.82,
      length: 66,
      width: 28,
      height: 6.0,
      rampBoost: 0.48,
      label: 'North Reef Sandstone Berm',
    },
    {
      id: 'pelagia_kicker_motu_nnw',
      biome: 'saturnia_spires',
      kind: 'kicker',
      x: 244,
      z: -742,
      yaw: -2.42,
      length: 48,
      width: 20,
      height: 6.8,
      rampBoost: 0.76,
      label: 'Windward Motu Kicker',
    },
    {
      id: 'pelagia_kicker_west_cliff',
      biome: 'saturnia_spires',
      kind: 'kicker',
      x: -435,
      z: -350,
      yaw: 1.48,
      length: 50,
      width: 20,
      height: 8.5,
      rampBoost: 0.82,
      label: 'West Barrier Cliff Wedge',
    },
    {
      id: 'pelagia_halfpipe_nw_ridge',
      biome: 'saturnia_spires',
      kind: 'halfpipe',
      x: -270,
      z: -690,
      yaw: 1.28,
      length: 84,
      width: 38,
      height: 7.0,
      rampBoost: 0.52,
      label: 'Caldera Headland Pipe',
    },
  ],

  // Sahara-Prime (world: grand_harmonic) — sweeping desert dune kickers & Bonneville salt-playa launch tables
  hyperion_trench: [
    {
      id: 'sahara_kicker_spawn_w',
      biome: 'hyperion_trench',
      kind: 'kicker',
      x: -330,
      z: 125,
      yaw: 2.65,
      length: 58,
      width: 26,
      height: 8.5,
      rampBoost: 0.74,
      label: 'Erg Approach Kicker',
    },
    {
      id: 'sahara_berm_spawn_e',
      biome: 'hyperion_trench',
      kind: 'berm',
      x: 405,
      z: 230,
      yaw: 0.06,
      length: 84,
      width: 36,
      height: 7.5,
      rampBoost: 0.48,
      label: 'Dune Crest Sweep Berm',
    },
    {
      id: 'sahara_halfpipe_spawn_sw',
      biome: 'hyperion_trench',
      kind: 'halfpipe',
      x: -470,
      z: 195,
      yaw: -0.58,
      length: 102,
      width: 48,
      height: 8.0,
      rampBoost: 0.54,
      label: 'Star-Dune Carve Bowl',
    },
    {
      id: 'sahara_table_playa_s',
      biome: 'hyperion_trench',
      kind: 'table',
      x: 475,
      z: -225,
      yaw: 0.08,
      length: 96,
      width: 32,
      height: 5.5,
      rampBoost: 0.68,
      label: 'Bonneville South Table',
    },
    {
      id: 'sahara_table_playa_n',
      biome: 'hyperion_trench',
      kind: 'table',
      x: 370,
      z: -330,
      yaw: 1.39,
      length: 98,
      width: 34,
      height: 6.0,
      rampBoost: 0.72,
      label: 'Bonneville North Table',
    },
    {
      id: 'sahara_kicker_playa_e',
      biome: 'hyperion_trench',
      kind: 'kicker',
      x: 300,
      z: -120,
      yaw: 1.52,
      length: 58,
      width: 24,
      height: 7.5,
      rampBoost: 0.82,
      label: 'Salt-Crust Launch Wedge',
    },
    {
      id: 'sahara_kicker_spawn_far_s',
      biome: 'hyperion_trench',
      kind: 'kicker',
      x: 195,
      z: 545,
      yaw: -2.85,
      length: 62,
      width: 28,
      height: 9.0,
      rampBoost: 0.76,
      label: 'Great Erg Lip',
    },
    {
      id: 'sahara_berm_outer_w',
      biome: 'hyperion_trench',
      kind: 'berm',
      x: -715,
      z: 510,
      yaw: -0.28,
      length: 92,
      width: 38,
      height: 8.5,
      rampBoost: 0.5,
      label: 'Sirocco Dune Berm',
    },
    {
      id: 'sahara_kicker_outer_n',
      biome: 'hyperion_trench',
      kind: 'kicker',
      x: 160,
      z: -995,
      yaw: 3.02,
      length: 68,
      width: 28,
      height: 10.0,
      rampBoost: 0.84,
      label: 'North Erg Mega-Kicker',
    },
    {
      id: 'sahara_table_outer_e',
      biome: 'hyperion_trench',
      kind: 'table',
      x: 720,
      z: 475,
      yaw: -0.22,
      length: 92,
      width: 32,
      height: 6.5,
      rampBoost: 0.64,
      label: 'Sun-Pan Relay Table',
    },
  ],

  // Gaia-79 Grand Traverse (world: free_flight) — multi-biome cross-ramps linking alpine/jungle/desert/coast
  orrery_lab: [
    {
      id: 'gaia_cross_north_alpine',
      biome: 'orrery_lab',
      kind: 'ice_jump',
      x: -10,
      z: -60,
      yaw: Math.PI,
      length: 56,
      width: 24,
      height: 7.5,
      rampBoost: 0.76,
      label: 'Alpine North Cross-Jump',
      accentBiome: 'alpine',
    },
    {
      id: 'gaia_cross_west_jungle',
      biome: 'orrery_lab',
      kind: 'kicker',
      x: 20,
      z: 125,
      yaw: -1.58,
      length: 54,
      width: 24,
      height: 7.5,
      rampBoost: 0.72,
      label: 'Jungle West Cross-Ramp',
      accentBiome: 'jungle',
    },
    {
      id: 'gaia_cross_east_desert',
      biome: 'orrery_lab',
      kind: 'berm',
      x: 195,
      z: 300,
      yaw: 0.48,
      length: 76,
      width: 34,
      height: 6.5,
      rampBoost: 0.48,
      label: 'Desert East Cross-Berm',
      accentBiome: 'desert',
    },
    {
      id: 'gaia_cross_south_coast',
      biome: 'orrery_lab',
      kind: 'kicker',
      x: 145,
      z: 390,
      yaw: -0.18,
      length: 50,
      width: 22,
      height: 6.5,
      rampBoost: 0.7,
      label: 'Atoll South Cross-Kicker',
      accentBiome: 'ocean',
    },
    {
      id: 'gaia_desert_playa_table',
      biome: 'orrery_lab',
      kind: 'table',
      x: 560,
      z: -180,
      yaw: 0.14,
      length: 92,
      width: 32,
      height: 5.5,
      rampBoost: 0.68,
      label: 'East Playa Speed Table',
      accentBiome: 'desert',
    },
    {
      id: 'gaia_jungle_karst_pipe',
      biome: 'orrery_lab',
      kind: 'halfpipe',
      x: -505,
      z: -85,
      yaw: 0.25,
      length: 94,
      width: 44,
      height: 7.5,
      rampBoost: 0.54,
      label: 'West Tepui Halfpipe',
      accentBiome: 'jungle',
    },
    {
      id: 'gaia_coast_sandbar_berm',
      biome: 'orrery_lab',
      kind: 'berm',
      x: 530,
      z: 345,
      yaw: -0.58,
      length: 76,
      width: 32,
      height: 6.0,
      rampBoost: 0.48,
      label: 'Coastline Drift Berm',
      accentBiome: 'ocean',
    },
    {
      id: 'gaia_alpine_outer_pipe',
      biome: 'orrery_lab',
      kind: 'halfpipe',
      x: -330,
      z: 20,
      yaw: 0.4,
      length: 88,
      width: 42,
      height: 7.0,
      rampBoost: 0.52,
      label: 'West Delta Carve Pipe',
      accentBiome: 'jungle',
    },
    {
      id: 'gaia_desert_outer_kicker',
      biome: 'orrery_lab',
      kind: 'kicker',
      x: 300,
      z: 370,
      yaw: -1.95,
      length: 58,
      width: 24,
      height: 8.0,
      rampBoost: 0.78,
      label: 'Red-Erg Overlook Wedge',
      accentBiome: 'desert',
    },
  ],

  // Vulcan-79 (world: vulcan_caldera) — fractured basalt jump wedges & caldera rim lips with subtle glowing fissure strip
  obsidian_caldera: [
    {
      id: 'vulcan_kicker_spawn_c',
      biome: 'obsidian_caldera',
      kind: 'kicker',
      x: 0,
      z: 400,
      yaw: Math.PI,
      length: 56,
      width: 24,
      height: 8.5,
      rampBoost: 0.78,
      label: 'Obsidian Gate Wedge',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_s',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: -85,
      z: 335,
      yaw: 3.14,
      length: 62,
      width: 26,
      height: 10.5,
      rampBoost: 0.96,
      label: 'South Caldera Rim Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_se',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: 260,
      z: -85,
      yaw: -2.08,
      length: 58,
      width: 24,
      height: 10.0,
      rampBoost: 0.94,
      label: 'East Rift Rim Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_ne',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: 755,
      z: -190,
      yaw: -1.96,
      length: 58,
      width: 24,
      height: 10.0,
      rampBoost: 0.95,
      label: 'Ashfall Crest Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_e',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: 685,
      z: -645,
      yaw: -1.57,
      length: 60,
      width: 24,
      height: 10.5,
      rampBoost: 0.98,
      label: 'Eastern Moat Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_n',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: -225,
      z: -1240,
      yaw: 0.0,
      length: 62,
      width: 26,
      height: 11.0,
      rampBoost: 1.0,
      label: 'North Crown Rim Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_rim_lip_w',
      biome: 'obsidian_caldera',
      kind: 'rim_lip',
      x: -645,
      z: -400,
      yaw: 1.57,
      length: 60,
      width: 24,
      height: 10.5,
      rampBoost: 0.96,
      label: 'West Basalt Lip',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_halfpipe_south_w',
      biome: 'obsidian_caldera',
      kind: 'halfpipe',
      x: -420,
      z: 600,
      yaw: 0.28,
      length: 96,
      width: 46,
      height: 8.5,
      rampBoost: 0.56,
      label: 'Basalt Trench Halfpipe',
      hasFissureStrip: true,
    },
    {
      id: 'vulcan_kicker_outer_se',
      biome: 'obsidian_caldera',
      kind: 'kicker',
      x: 405,
      z: 615,
      yaw: -1.62,
      length: 60,
      width: 26,
      height: 9.5,
      rampBoost: 0.84,
      label: 'Outer Shield Wedge',
      hasFissureStrip: true,
    },
  ],

  // Borealis-9 (world: borealis_fjord) — sculpted blue-white snow-drift kickers & ice-shelf jump ramps on tabular bergs
  aurora_fjord: [
    {
      id: 'borealis_ice_jump_berg_1',
      biome: 'aurora_fjord',
      kind: 'ice_jump',
      x: -135,
      z: -80,
      yaw: 1.85,
      length: 40,
      width: 18,
      height: 7.5,
      rampBoost: 0.86,
      label: 'South-West Berg Ice Jump',
    },
    {
      id: 'borealis_ice_jump_berg_2',
      biome: 'aurora_fjord',
      kind: 'ice_jump',
      x: 145,
      z: -145,
      yaw: -1.75,
      length: 44,
      width: 18,
      height: 8.0,
      rampBoost: 0.88,
      label: 'East Tabular Ice Shelf',
    },
    {
      id: 'borealis_kicker_berg_3',
      biome: 'aurora_fjord',
      kind: 'kicker',
      x: -155,
      z: -520,
      yaw: 1.52,
      length: 48,
      width: 20,
      height: 8.0,
      rampBoost: 0.84,
      label: 'Central Fjord Drift Kicker',
    },
    {
      id: 'borealis_ice_jump_berg_4',
      biome: 'aurora_fjord',
      kind: 'ice_jump',
      x: -145,
      z: -760,
      yaw: 1.65,
      length: 46,
      width: 20,
      height: 7.8,
      rampBoost: 0.84,
      label: 'Rig-Approach Ice Jump',
    },
    {
      id: 'borealis_halfpipe_shelf_e',
      biome: 'aurora_fjord',
      kind: 'halfpipe',
      x: 420,
      z: 0,
      yaw: -0.14,
      length: 92,
      width: 44,
      height: 7.5,
      rampBoost: 0.54,
      label: 'East Fjord Snow Pipe',
    },
    {
      id: 'borealis_berm_shelf_w',
      biome: 'aurora_fjord',
      kind: 'berm',
      x: -330,
      z: 55,
      yaw: 0.18,
      length: 78,
      width: 34,
      height: 7.0,
      rampBoost: 0.48,
      label: 'West Drift-Cliff Berm',
    },
    {
      id: 'borealis_ice_jump_outer_nw',
      biome: 'aurora_fjord',
      kind: 'ice_jump',
      x: -260,
      z: -1180,
      yaw: 1.38,
      length: 54,
      width: 22,
      height: 8.5,
      rampBoost: 0.9,
      label: 'North Bay Ice Shelf',
    },
    {
      id: 'borealis_table_outer_ne',
      biome: 'aurora_fjord',
      kind: 'table',
      x: 240,
      z: -1420,
      yaw: -0.22,
      length: 58,
      width: 24,
      height: 6.0,
      rampBoost: 0.64,
      label: 'Arctic Tabular Table',
    },
    {
      id: 'borealis_kicker_outer_se',
      biome: 'aurora_fjord',
      kind: 'kicker',
      x: 310,
      z: 760,
      yaw: -2.65,
      length: 54,
      width: 22,
      height: 7.8,
      rampBoost: 0.82,
      label: 'South Sea Drift Wedge',
    },
    {
      id: 'borealis_ice_jump_outer_sw',
      biome: 'aurora_fjord',
      kind: 'ice_jump',
      x: -340,
      z: 980,
      yaw: 2.38,
      length: 58,
      width: 24,
      height: 8.2,
      rampBoost: 0.86,
      label: 'Twilight Flank Ice Jump',
    },
  ],

  // Orion-79 (world: roche_slingshot) — twilight slate ridges & sapphire crater shore ramps
  orion_ridge: [
    {
      id: 'orion_kicker_spawn_w',
      biome: 'orion_ridge',
      kind: 'kicker',
      x: -260,
      z: 230,
      yaw: 0.25,
      length: 56,
      width: 22,
      height: 8.8,
      rampBoost: 0.78,
      label: 'Castor Ridge Kicker',
    },
    {
      id: 'orion_halfpipe_spawn_e',
      biome: 'orion_ridge',
      kind: 'halfpipe',
      x: 510,
      z: -330,
      yaw: -0.24,
      length: 90,
      width: 42,
      height: 7.4,
      rampBoost: 0.54,
      label: 'Pollux Slate Halfpipe',
    },
    {
      id: 'orion_berm_south_w',
      biome: 'orion_ridge',
      kind: 'berm',
      x: -155,
      z: 1455,
      yaw: 1.57,
      length: 78,
      width: 34,
      height: 7.2,
      rampBoost: 0.48,
      label: 'Twilight Shelf Berm',
    },
    {
      id: 'orion_kicker_south_e',
      biome: 'orion_ridge',
      kind: 'kicker',
      x: 510,
      z: 160,
      yaw: -0.71,
      length: 54,
      width: 22,
      height: 8.4,
      rampBoost: 0.72,
      label: 'Apogee Wedge',
    },
    {
      id: 'orion_ice_jump_nw',
      biome: 'orion_ridge',
      kind: 'ice_jump',
      x: -750,
      z: -610,
      yaw: 3.19,
      length: 60,
      width: 24,
      height: 9.6,
      rampBoost: 0.86,
      label: 'Quartz Spire Jump',
    },
    {
      id: 'orion_halfpipe_crater_e',
      biome: 'orion_ridge',
      kind: 'halfpipe',
      x: 545,
      z: -505,
      yaw: 0.45,
      length: 92,
      width: 44,
      height: 8.0,
      rampBoost: 0.58,
      label: 'Roche Couloir Pipe',
    },
    {
      id: 'orion_table_outer_sw',
      biome: 'orion_ridge',
      kind: 'table',
      x: -1135,
      z: 895,
      yaw: 0.72,
      length: 84,
      width: 30,
      height: 6.8,
      rampBoost: 0.60,
      label: 'Binary Tether Table',
    },
    {
      id: 'orion_ice_jump_outer_n',
      biome: 'orion_ridge',
      kind: 'ice_jump',
      x: 370,
      z: -1205,
      yaw: -1.54,
      length: 62,
      width: 26,
      height: 9.4,
      rampBoost: 0.85,
      label: 'Tidal Saddle Jump',
    },
  ],
};

function compileRamps(defs: readonly GroundRampDef[]): readonly CompiledRamp[] {
  return Object.freeze(
    defs.map((def) => {
      const safeLen = Math.max(4, Number.isFinite(def.length) ? def.length : 40);
      const safeWid = Math.max(4, Number.isFinite(def.width) ? def.width : 20);
      const yaw = Number.isFinite(def.yaw) ? def.yaw : 0;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const halfL = safeLen * 0.5;
      const halfW = safeWid * 0.5;
      return {
        def,
        fx,
        fz,
        rx,
        rz,
        halfL,
        halfW,
        boundR: Math.hypot(halfL, halfW) + 0.5,
      };
    })
  );
}

const COMPILED_BY_BIOME: Record<TerrainBiomeId, readonly CompiledRamp[]> = {
  aurelia_mesa: compileRamps(RAW_RAMPS_BY_BIOME.aurelia_mesa),
  calypso_canyon: compileRamps(RAW_RAMPS_BY_BIOME.calypso_canyon),
  saturnia_spires: compileRamps(RAW_RAMPS_BY_BIOME.saturnia_spires),
  hyperion_trench: compileRamps(RAW_RAMPS_BY_BIOME.hyperion_trench),
  orrery_lab: compileRamps(RAW_RAMPS_BY_BIOME.orrery_lab),
  obsidian_caldera: compileRamps(RAW_RAMPS_BY_BIOME.obsidian_caldera),
  aurora_fjord: compileRamps(RAW_RAMPS_BY_BIOME.aurora_fjord),
  orion_ridge: compileRamps(RAW_RAMPS_BY_BIOME.orion_ridge),
};

const EMPTY_RAMPS: readonly GroundRampDef[] = Object.freeze([]);
const EMPTY_COMPILED: readonly CompiledRamp[] = Object.freeze([]);

/**
 * Exhaustive lookup of all ground carve ramps & launch features configured for a biome.
 */
export function getGroundRampsForBiome(biome: TerrainBiomeId): readonly GroundRampDef[] {
  return RAW_RAMPS_BY_BIOME[biome] ?? EMPTY_RAMPS;
}

/**
 * Exact analytic local height & boost weight for a ramp in local coordinates:
 * `localX` ∈ [-halfW, +halfW], `localZ` ∈ [-halfL, +halfL] (entry at -halfL, launch lip at +halfL).
 */
function evaluateRampLocal(cr: CompiledRamp, localX: number, localZ: number, out: RampEval): void {
  const { def, halfL, halfW } = cr;
  const peakH = Number.isFinite(def.height) && def.height > 0 ? def.height : 0;
  if (peakH <= 0 || Math.abs(localX) >= halfW || Math.abs(localZ) >= halfL) {
    out.heightAdd = 0;
    out.boostWeight = 0;
    return;
  }

  // Normalized coordinates: t in [0, 1] (entry→launch), u in [-1, 1] (left→right), lat in [0, 1]
  const t = clamp((localZ + halfL) / (halfL * 2), 0, 1);
  const u = clamp(localX / halfW, -1, 1);
  const lat = Math.abs(u);

  let hNorm = 0;
  let boostW = 0;

  switch (def.kind) {
    case 'kicker': {
      // Smooth concave ski-jump ramp rising to lip at t=0.80, then beveled back-slope to 0 at t=1.0
      const side = 1 - smoothstep(0.66, 1.0, lat);
      const longProfile =
        t <= 0.8 ? Math.pow(t / 0.8, 1.85) : 1 - smoothstep(0.8, 1.0, t);
      hNorm = longProfile * side;
      if (t >= 0.4 && t <= 0.86 && lat <= 0.76) {
        boostW = smoothstep(0.4, 0.78, t) * (1 - smoothstep(0.78, 0.86, t)) * side;
      }
      break;
    }

    case 'ice_jump': {
      // Sleek elongated glacial ski-jump lip at t=0.84 with wide confidence-inspiring deck
      const side = 1 - smoothstep(0.74, 1.0, lat);
      const longProfile =
        t <= 0.84 ? Math.pow(t / 0.84, 1.65) : 1 - smoothstep(0.84, 1.0, t);
      hNorm = longProfile * side;
      if (t >= 0.35 && t <= 0.89 && lat <= 0.82) {
        boostW = smoothstep(0.35, 0.82, t) * (1 - smoothstep(0.82, 0.89, t)) * side;
      }
      break;
    }

    case 'rim_lip': {
      // Aggressive concave volcanic rim launch lip cresting steeply at t=0.86
      const side = 1 - smoothstep(0.6, 1.0, lat);
      const longProfile =
        t <= 0.86 ? Math.pow(t / 0.86, 2.25) : 1 - smoothstep(0.86, 1.0, t);
      hNorm = longProfile * side;
      if (t >= 0.48 && t <= 0.9 && lat <= 0.7) {
        boostW = smoothstep(0.48, 0.84, t) * (1 - smoothstep(0.84, 0.9, t)) * side;
      }
      break;
    }

    case 'halfpipe': {
      // Flat smooth central trough (lat <= 0.24), dual parabolic quarter-pipe walls to coping lip (0.78), outer bevel
      const envZ = smoothstep(0.0, 0.14, t) * (1 - smoothstep(0.86, 1.0, t));
      let wall = 0;
      if (lat > 0.24 && lat <= 0.78) {
        const w = (lat - 0.24) / 0.54;
        wall = w * w;
      } else if (lat > 0.78) {
        wall = 1 - smoothstep(0.78, 1.0, lat);
      }
      hNorm = wall * envZ;
      if (lat >= 0.32 && lat <= 0.86) {
        boostW = envZ * smoothstep(0.32, 0.76, lat) * (1 - smoothstep(0.76, 0.86, lat));
      }
      break;
    }

    case 'berm': {
      // Sweeping single-sided banked carve wall peaking at u=+0.42 with concave inner transition
      const envZ = smoothstep(0.0, 0.22, t) * (1 - smoothstep(0.78, 1.0, t));
      let bank = 0;
      if (u > -0.75 && u <= 0.42) {
        bank = Math.pow(clamp((u + 0.75) / 1.17, 0, 1), 1.65);
      } else if (u > 0.42) {
        bank = 1 - smoothstep(0.42, 1.0, u);
      }
      hNorm = bank * envZ;
      if (u >= -0.2 && u <= 0.58) {
        boostW = envZ * smoothstep(-0.2, 0.38, u) * (1 - smoothstep(0.38, 0.58, u));
      }
      break;
    }

    case 'table': {
      // Bonneville tabletop: smooth up-ramp [0..0.30], flat high-speed deck [0.30..0.70], smooth landing [0.70..1.0]
      const side = 1 - smoothstep(0.72, 1.0, lat);
      let longProfile = 1;
      if (t < 0.3) {
        longProfile = smoothstep(0.0, 0.3, t);
      } else if (t > 0.7) {
        longProfile = 1 - smoothstep(0.7, 1.0, t);
      }
      hNorm = longProfile * side;
      if (t >= 0.08 && t <= 0.78 && lat <= 0.78) {
        boostW =
          (t <= 0.32 ? smoothstep(0.08, 0.3, t) : 1 - smoothstep(0.68, 0.78, t)) * side;
      }
      break;
    }
  }

  const clampedH = Number.isFinite(hNorm) ? clamp(hNorm, 0, 1) * peakH : 0;
  out.heightAdd = clampedH;
  out.boostWeight = Number.isFinite(boostW) ? clamp(boostW, 0, 1) : 0;
}

// Reusable scratch struct for zero-GC normal differentiation inside `sampleGroundRamp`
const SCRATCH_EVAL: RampEval = { heightAdd: 0, boostWeight: 0 };

function createDefaultSample(out?: GroundRampSample): GroundRampSample {
  if (out) {
    out.heightAdd = 0;
    if (!out.normal) {
      out.normal = vec3(0, 1, 0);
    } else {
      out.normal.x = 0;
      out.normal.y = 1;
      out.normal.z = 0;
    }
    out.isRamp = false;
    out.rampBoost = 0;
    out.id = '';
    return out;
  }
  return {
    heightAdd: 0,
    normal: vec3(0, 1, 0),
    isRamp: false,
    rampBoost: 0,
    id: '',
  };
}

/**
 * Zero-GC analytic sampler for ground carve ramps & launch features at world `(x, z)`.
 * Pass a reusable `out` object in 60/120 Hz simulation loops to avoid allocations.
 */
export function sampleGroundRamp(
  biome: TerrainBiomeId,
  x: number,
  z: number,
  out?: GroundRampSample
): GroundRampSample {
  const result = createDefaultSample(out);
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return result;
  }

  const list = COMPILED_BY_BIOME[biome] ?? EMPTY_COMPILED;
  let bestRamp: CompiledRamp | null = null;
  let bestHeightAdd = 0;
  let bestBoostWeight = 0;
  let bestLocalX = 0;
  let bestLocalZ = 0;

  for (let i = 0; i < list.length; i++) {
    const cr = list[i];
    const dx = x - cr.def.x;
    const dz = z - cr.def.z;
    if (Math.abs(dx) >= cr.boundR || Math.abs(dz) >= cr.boundR) {
      continue;
    }
    if (dx * dx + dz * dz >= cr.boundR * cr.boundR) {
      continue;
    }

    const localX = dx * cr.rx + dz * cr.rz;
    const localZ = dx * cr.fx + dz * cr.fz;
    if (Math.abs(localX) >= cr.halfW || Math.abs(localZ) >= cr.halfL) {
      continue;
    }

    evaluateRampLocal(cr, localX, localZ, SCRATCH_EVAL);
    if (SCRATCH_EVAL.heightAdd > bestHeightAdd) {
      bestHeightAdd = SCRATCH_EVAL.heightAdd;
      bestBoostWeight = SCRATCH_EVAL.boostWeight;
      bestRamp = cr;
      bestLocalX = localX;
      bestLocalZ = localZ;
    }
  }

  if (!bestRamp || bestHeightAdd <= 0.0001) {
    return result;
  }

  // Central-difference gradient in local frame rotated back to world space
  const eps = Math.min(0.22, Math.min(bestRamp.halfL, bestRamp.halfW) * 0.015);
  const inv2Eps = 1 / (2 * eps);

  evaluateRampLocal(bestRamp, bestLocalX - eps, bestLocalZ, SCRATCH_EVAL);
  const hXm = SCRATCH_EVAL.heightAdd;
  evaluateRampLocal(bestRamp, bestLocalX + eps, bestLocalZ, SCRATCH_EVAL);
  const hXp = SCRATCH_EVAL.heightAdd;
  evaluateRampLocal(bestRamp, bestLocalX, bestLocalZ - eps, SCRATCH_EVAL);
  const hZm = SCRATCH_EVAL.heightAdd;
  evaluateRampLocal(bestRamp, bestLocalX, bestLocalZ + eps, SCRATCH_EVAL);
  const hZp = SCRATCH_EVAL.heightAdd;

  const dhdlX = (hXp - hXm) * inv2Eps;
  const dhdlZ = (hZp - hZm) * inv2Eps;

  const dhdx = dhdlX * bestRamp.rx + dhdlZ * bestRamp.fx;
  const dhdz = dhdlX * bestRamp.rz + dhdlZ * bestRamp.fz;

  const nx = -dhdx;
  const ny = 1;
  const nz = -dhdz;
  const nLen = Math.hypot(nx, ny, nz);

  if (nLen > 1e-8 && Number.isFinite(nLen)) {
    result.normal.x = nx / nLen;
    result.normal.y = ny / nLen;
    result.normal.z = nz / nLen;
  } else {
    result.normal.x = 0;
    result.normal.y = 1;
    result.normal.z = 0;
  }

  result.heightAdd = Number.isFinite(bestHeightAdd) ? bestHeightAdd : 0;
  result.isRamp = result.heightAdd > 0.02;
  const safeBoost = Number.isFinite(bestRamp.def.rampBoost) ? Math.max(0, bestRamp.def.rampBoost) : 0;
  result.rampBoost = result.isRamp ? safeBoost * bestBoostWeight : 0;
  result.id = bestRamp.def.id;
  return result;
}

const BIOME_PALETTES: Record<TerrainBiomeId, BiomeRampPalette> = {
  aurelia_mesa: {
    baseHex: '#c8d6e2',
    deckHex: '#dce8f2',
    crestHex: '#b4d2e8',
    skirtHex: '#596775',
    troughHex: '#a3bad0',
    trimHex: '#7cb8e0',
    roughness: 0.72,
    metalness: 0.04,
    trimRoughness: 0.46,
    trimMetalness: 0.06,
  },
  calypso_canyon: {
    baseHex: '#4f5d47',
    deckHex: '#636a5b',
    crestHex: '#7f8769',
    skirtHex: '#2e3a28',
    troughHex: '#3f4e37',
    trimHex: '#a59e7c',
    roughness: 0.82,
    metalness: 0.03,
    trimRoughness: 0.74,
    trimMetalness: 0.02,
  },
  saturnia_spires: {
    baseHex: '#c8ac82',
    deckHex: '#d8c098',
    crestHex: '#e3d3b4',
    skirtHex: '#8d7558',
    troughHex: '#b59870',
    trimHex: '#5da6a8',
    roughness: 0.78,
    metalness: 0.02,
    trimRoughness: 0.56,
    trimMetalness: 0.04,
  },
  hyperion_trench: {
    baseHex: '#bf8754',
    deckHex: '#cf9a64',
    crestHex: '#d9b180',
    skirtHex: '#8b5732',
    troughHex: '#a87042',
    trimHex: '#d8cbb4',
    roughness: 0.86,
    metalness: 0.02,
    trimRoughness: 0.68,
    trimMetalness: 0.02,
  },
  orrery_lab: {
    baseHex: '#8d969d',
    deckHex: '#adb5bc',
    crestHex: '#c6cfd6',
    skirtHex: '#4e565c',
    troughHex: '#727c84',
    trimHex: '#92b4c8',
    roughness: 0.72,
    metalness: 0.08,
    trimRoughness: 0.46,
    trimMetalness: 0.14,
  },
  obsidian_caldera: {
    baseHex: '#2a2b30',
    deckHex: '#38383f',
    crestHex: '#4a4545',
    skirtHex: '#1c1b20',
    troughHex: '#232227',
    trimHex: '#b54214',
    roughness: 0.64,
    metalness: 0.14,
    trimRoughness: 0.46,
    trimMetalness: 0.08,
    fissureEmissiveHex: '#d64c12',
    fissureEmissiveIntensity: 0.68, // Strictly below bloom threshold for zero blowout
  },
  aurora_fjord: {
    baseHex: '#b6cfe4',
    deckHex: '#d0e3f2',
    crestHex: '#8bc4e2',
    skirtHex: '#3d5e7a',
    troughHex: '#7aa6c8',
    trimHex: '#6cb2d8',
    roughness: 0.48,
    metalness: 0.08,
    trimRoughness: 0.46,
    trimMetalness: 0.12,
  },
  orion_ridge: {
    baseHex: '#3c4866',
    deckHex: '#5a6a8c',
    crestHex: '#b8c8e8',
    skirtHex: '#1f2840',
    troughHex: '#2f3a56',
    trimHex: '#7eb4ff',
    roughness: 0.54,
    metalness: 0.10,
    trimRoughness: 0.42,
    trimMetalness: 0.18,
  },
};

const QUADRANT_TINTS: Record<'alpine' | 'jungle' | 'desert' | 'ocean', { deck: string; skirt: string; trim: string }> = {
  alpine: { deck: '#cedde9', skirt: '#56697a', trim: '#82b9dc' },
  jungle: { deck: '#667558', skirt: '#313d2a', trim: '#9ca47e' },
  desert: { deck: '#cca06e', skirt: '#8a5934', trim: '#dcc8a8' },
  ocean: { deck: '#d4c39c', skirt: '#627c84', trim: '#5da6aa' },
};

interface GeometryBuilderArrays {
  positions: number[];
  normals: number[];
  colors: number[];
  uvs: number[];
  indices: number[];
}

function createArrays(): GeometryBuilderArrays {
  return {
    positions: [],
    normals: [],
    colors: [],
    uvs: [],
    indices: [],
  };
}

function finalizeGeometry(arr: GeometryBuilderArrays): THREE.BufferGeometry | null {
  if (arr.positions.length === 0 || arr.indices.length === 0) {
    return null;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(arr.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(arr.normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(arr.colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(arr.uvs, 2));
  geo.setIndex(arr.indices);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Deterministic subtle mineral grain noise in [-1, 1] for crisp natural surface variation */
function surfaceGrain(x: number, z: number): number {
  const s = Math.sin(x * 0.193 + z * 0.137) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

const RAMP_DETAIL_UV_SCALE = 0.08;

/**
 * Tileable procedural CanvasTexture pair (neutral fine mineral/sand/salt grain + bumpMap)
 * so ground ramps blend cleanly with textured terrain under raking sunlight.
 * Guarded for headless Node runs where `document` is undefined.
 */
function buildRampDetailTexture(
  disposables: Array<{ dispose(): void }>
): { map: THREE.CanvasTexture | null; bumpMap: THREE.CanvasTexture | null } {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return { map: null, bumpMap: null };
  }
  const size = 256;
  const cMap = document.createElement('canvas');
  const cBump = document.createElement('canvas');
  cMap.width = cBump.width = size;
  cMap.height = cBump.height = size;
  const mCtx = cMap.getContext('2d');
  const bCtx = cBump.getContext('2d');
  if (!mCtx || !bCtx) {
    return { map: null, bumpMap: null };
  }

  const mImg = mCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const mData = mImg.data;
  const bData = bImg.data;
  const invSize = 1 / size;
  const twoPi = Math.PI * 2;

  // Periodic trigonometric grain + wind-ripple strata keep edges 100% seamless under RepeatWrapping.
  let seed = 791979;
  const nextRand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const ripple =
      Math.sin(v * twoPi * 6) * 0.45 +
      Math.sin(v * twoPi * 14 + 1.1) * 0.25;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const strata =
        Math.sin((u * 2 + v * 6) * twoPi + ripple * 0.65) * 0.35 +
        Math.cos((u * 5 - v * 3) * twoPi) * 0.22 +
        Math.sin((u * 13 + v * 11) * twoPi) * 0.16;
      const fine = (nextRand() - 0.5) * 0.72;
      const coarse = Math.sin((u * 3 + v * 2) * twoPi) * Math.cos((u * 2 - v * 4) * twoPi) * 0.25;

      // Subtle near-white luminance modulation (218..255) preserves biome vertexColors faithfully.
      const shade = clamp(238 + (strata * 10 + coarse * 8 + fine * 14), 212, 255);
      const bump = clamp(128 + (strata * 28 + ripple * 16 + fine * 42 + coarse * 18), 40, 224);

      const idx = (y * size + x) * 4;
      const sv = Math.round(shade);
      const bv = Math.round(bump);
      mData[idx] = sv;
      mData[idx + 1] = sv;
      mData[idx + 2] = sv;
      mData[idx + 3] = 255;

      bData[idx] = bv;
      bData[idx + 1] = bv;
      bData[idx + 2] = bv;
      bData[idx + 3] = 255;
    }
  }

  mCtx.putImageData(mImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = new THREE.CanvasTexture(cMap);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = 2;
  bumpMap.needsUpdate = true;

  disposables.push(map, bumpMap);
  return { map, bumpMap };
}

function appendRampSurface(
  cr: CompiledRamp,
  terrain: TerrainField,
  palette: BiomeRampPalette,
  bounceColor: THREE.Color,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz, halfL, halfW } = cr;
  const segsX = def.kind === 'halfpipe' || def.kind === 'berm' ? 24 : 18;
  const segsZ = def.length >= 80 ? 32 : 24;
  const cols = segsX + 1;
  const rows = segsZ + 1;

  // Color setup — specialize desert salt-playa ramps (`table` and `*_playa_*`) to sun-bleached alabaster salt crust
  const isPlayaTable =
    def.biome === 'hyperion_trench' && (def.kind === 'table' || def.id.includes('_playa_'));
  const qTint = def.accentBiome ? QUADRANT_TINTS[def.accentBiome] : null;

  const baseColor = new THREE.Color(qTint ? qTint.deck : isPlayaTable ? '#d2cbbd' : palette.baseHex);
  const deckColor = new THREE.Color(qTint ? qTint.deck : isPlayaTable ? '#dfd8ca' : palette.deckHex);
  const crestColor = new THREE.Color(qTint ? qTint.trim : isPlayaTable ? '#e6e0d4' : palette.crestHex);
  const skirtColor = new THREE.Color(qTint ? qTint.skirt : isPlayaTable ? '#a49b8c' : palette.skirtHex);
  const troughColor = new THREE.Color(qTint ? qTint.skirt : isPlayaTable ? '#bdb5a6' : palette.troughHex);
  const tmpColor = new THREE.Color();

  // Gently blend ambient bounce tint (~9%) so ramps sit organically inside each world's climate light
  baseColor.lerp(bounceColor, 0.09);
  deckColor.lerp(bounceColor, 0.08);
  skirtColor.lerp(bounceColor, 0.12);
  troughColor.lerp(bounceColor, 0.09);

  const baseVertexOffset = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };
  const eps = Math.min(0.22, Math.min(halfL, halfW) * 0.015);
  const peakH = Math.max(0.01, def.height);

  // Store grid world coords/heights for the downward perimeter skirt apron
  const gridWx = new Float32Array(cols * rows);
  const gridWy = new Float32Array(cols * rows);
  const gridWz = new Float32Array(cols * rows);

  for (let iz = 0; iz < rows; iz++) {
    const vNorm = iz / segsZ;
    const localZ = lerp(-halfL, halfL, vNorm);
    for (let ix = 0; ix < cols; ix++) {
      const uNorm = ix / segsX;
      const localX = lerp(-halfW, halfW, uNorm);

      const wx = def.x + localX * rx + localZ * fx;
      const wz = def.z + localX * rz + localZ * fz;
      const groundY = terrain.heightAt(wx, wz);

      evaluateRampLocal(cr, localX, localZ, evalOut);
      const safeGroundY = Number.isFinite(groundY) ? groundY : 0;
      const wy = safeGroundY + evalOut.heightAdd;

      const idx = iz * cols + ix;
      gridWx[idx] = wx;
      gridWy[idx] = wy;
      gridWz[idx] = wz;

      // Exact combined terrain + ramp surface normal for seamless shading into surrounding ground
      const groundN = terrain.normalAt(wx, wz);
      evaluateRampLocal(cr, localX - eps, localZ, SCRATCH_EVAL);
      const hXm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX + eps, localZ, SCRATCH_EVAL);
      const hXp = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX, localZ - eps, SCRATCH_EVAL);
      const hZm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX, localZ + eps, SCRATCH_EVAL);
      const hZp = SCRATCH_EVAL.heightAdd;

      const dhdlX = (hXp - hXm) / (2 * eps);
      const dhdlZ = (hZp - hZm) / (2 * eps);
      const rDhDx = dhdlX * rx + dhdlZ * fx;
      const rDhDz = dhdlX * rz + dhdlZ * fz;

      // Reconstruct terrain gradient from terrain normal and add exact analytic ramp gradient
      const safeGy = Math.max(0.15, Number.isFinite(groundN.y) ? groundN.y : 1);
      const tDhDx = -groundN.x / safeGy;
      const tDhDz = -groundN.z / safeGy;
      const nx = -(tDhDx + rDhDx);
      const ny = 1;
      const nz = -(tDhDz + rDhDz);
      const nLen = Math.hypot(nx, ny, nz) || 1;

      target.positions.push(wx, wy, wz);
      target.normals.push(nx / nLen, ny / nLen, nz / nLen);
      target.uvs.push(wx * RAMP_DETAIL_UV_SCALE, wz * RAMP_DETAIL_UV_SCALE);

      // Rich procedural vertex shading: height crest, entry trough, skirt shadow, mineral grain
      const hFrac = clamp(evalOut.heightAdd / peakH, 0, 1);
      const lat = Math.abs(localX / halfW);
      const skirtBlend = smoothstep(0.68, 1.0, lat);
      const grain = surfaceGrain(wx, wz) * 0.03;

      tmpColor.copy(baseColor).lerp(deckColor, smoothstep(0.12, 0.72, hFrac));
      if (evalOut.boostWeight > 0.05) {
        tmpColor.lerp(crestColor, evalOut.boostWeight * 0.42);
      } else if (def.kind === 'halfpipe' && lat < 0.28) {
        tmpColor.lerp(troughColor, 0.45);
      }
      if (hFrac < 0.14 || skirtBlend > 0.01) {
        tmpColor.lerp(skirtColor, Math.max(skirtBlend * 0.65, (1 - smoothstep(0.0, 0.18, hFrac)) * 0.42));
      }
      tmpColor.offsetHSL(0, 0, grain);
      target.colors.push(
        clamp(tmpColor.r, 0, 1),
        clamp(tmpColor.g, 0, 1),
        clamp(tmpColor.b, 0, 1)
      );
    }
  }

  // Upward-facing winding (+Y normal): check determinant of (rx,rz) x (fx,fz) = -1, so wind accordingly
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = baseVertexOffset + iz * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // (c - a) is +forward (+Z local), (b - a) is +right (+X local); (+Z) x (+X) = +Y!
      target.indices.push(a, c, b);
      target.indices.push(b, c, d);
    }
  }

  // Grounding perimeter apron skirt (-2.4m downward strictly outside the active ramp surface)
  const skirtDepth = 2.4;
  const appendSkirtEdge = (edgeIndices: number[], outwardNx: number, outwardNz: number): void => {
    const startIdx = target.positions.length / 3;
    let edgeDist = 0;
    let prevWx = 0;
    let prevWz = 0;
    for (let i = 0; i < edgeIndices.length; i++) {
      const gIdx = edgeIndices[i];
      const wx = gridWx[gIdx];
      const wy = gridWy[gIdx];
      const wz = gridWz[gIdx];
      if (i > 0) {
        edgeDist += Math.hypot(wx - prevWx, wz - prevWz);
      }
      prevWx = wx;
      prevWz = wz;
      const uEdge = edgeDist * RAMP_DETAIL_UV_SCALE;
      target.positions.push(wx, wy, wz);
      target.normals.push(outwardNx, 0.15, outwardNz);
      target.uvs.push(uEdge, wy * RAMP_DETAIL_UV_SCALE);
      target.colors.push(skirtColor.r * 0.85, skirtColor.g * 0.85, skirtColor.b * 0.85);

      target.positions.push(wx, wy - skirtDepth, wz);
      target.normals.push(outwardNx, 0.15, outwardNz);
      target.uvs.push(uEdge, (wy - skirtDepth) * RAMP_DETAIL_UV_SCALE);
      target.colors.push(skirtColor.r * 0.62, skirtColor.g * 0.62, skirtColor.b * 0.62);
    }
    for (let i = 0; i < edgeIndices.length - 1; i++) {
      const top0 = startIdx + i * 2;
      const bot0 = top0 + 1;
      const top1 = top0 + 2;
      const bot1 = top0 + 3;
      target.indices.push(top0, top1, bot0);
      target.indices.push(top1, bot1, bot0);
    }
  };

  const southEdge: number[] = [];
  const northEdge: number[] = [];
  for (let ix = 0; ix < cols; ix++) {
    southEdge.push(ix);
    northEdge.push((rows - 1) * cols + (cols - 1 - ix));
  }
  const westEdge: number[] = [];
  const eastEdge: number[] = [];
  for (let iz = 0; iz < rows; iz++) {
    westEdge.push((rows - 1 - iz) * cols);
    eastEdge.push(iz * cols + (cols - 1));
  }
  appendSkirtEdge(southEdge, -fx, -fz);
  appendSkirtEdge(northEdge, fx, fz);
  appendSkirtEdge(westEdge, -rx, -rz);
  appendSkirtEdge(eastEdge, rx, rz);
}

/**
 * Append a thin flush ribbon strip (+liftY above exact surface) for launch affordance lines,
 * halfpipe coping rails, tabletop takeoff bands, or subtle glowing volcanic basalt fissures.
 */
function appendSurfaceRibbon(
  cr: CompiledRamp,
  terrain: TerrainField,
  localXCenter: number,
  localZStart: number,
  localZEnd: number,
  ribbonHalfWidth: number,
  segments: number,
  color: THREE.Color,
  liftY: number,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz } = cr;
  const startVert = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };
  const eps = Math.min(0.2, Math.min(cr.halfL, cr.halfW) * 0.015);

  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const lz = lerp(localZStart, localZEnd, f);
    for (let s = 0; s < 2; s++) {
      const lx = localXCenter + (s === 0 ? -ribbonHalfWidth : ribbonHalfWidth);
      const wx = def.x + lx * rx + lz * fx;
      const wz = def.z + lx * rz + lz * fz;
      const groundY = terrain.heightAt(wx, wz);
      evaluateRampLocal(cr, lx, lz, evalOut);
      const wy = (Number.isFinite(groundY) ? groundY : 0) + evalOut.heightAdd + liftY;

      const gn = terrain.normalAt(wx, wz);
      evaluateRampLocal(cr, lx, lz - eps, SCRATCH_EVAL);
      const hZm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, lx, lz + eps, SCRATCH_EVAL);
      const hZp = SCRATCH_EVAL.heightAdd;
      const dhdlZ = (hZp - hZm) / (2 * eps);
      const nx = gn.x - dhdlZ * fx;
      const ny = Math.max(0.25, gn.y);
      const nz = gn.z - dhdlZ * fz;
      const nLen = Math.hypot(nx, ny, nz) || 1;

      target.positions.push(wx, wy, wz);
      target.normals.push(nx / nLen, ny / nLen, nz / nLen);
      target.uvs.push(s, f);
      // Taper intensity gently at ribbon endpoints so strips never stop harshly
      const endFade = Math.sin(f * Math.PI);
      const brightness = 0.72 + 0.28 * Math.pow(Math.max(0, endFade), 0.35);
      target.colors.push(
        clamp(color.r * brightness, 0, 1),
        clamp(color.g * brightness, 0, 1),
        clamp(color.b * brightness, 0, 1)
      );
    }
  }

  for (let i = 0; i < segments; i++) {
    const a = startVert + i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    target.indices.push(a, c, b);
    target.indices.push(b, c, d);
  }
}

/**
 * Append a transverse launch-lip marker bar spanning across local X at a fixed local Z.
 */
function appendTransverseRibbon(
  cr: CompiledRamp,
  terrain: TerrainField,
  localZCenter: number,
  localXStart: number,
  localXEnd: number,
  ribbonHalfLength: number,
  segments: number,
  color: THREE.Color,
  liftY: number,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz } = cr;
  const startVert = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };

  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const lx = lerp(localXStart, localXEnd, f);
    for (let s = 0; s < 2; s++) {
      const lz = localZCenter + (s === 0 ? -ribbonHalfLength : ribbonHalfLength);
      const wx = def.x + lx * rx + lz * fx;
      const wz = def.z + lx * rz + lz * fz;
      const groundY = terrain.heightAt(wx, wz);
      evaluateRampLocal(cr, lx, lz, evalOut);
      const wy = (Number.isFinite(groundY) ? groundY : 0) + evalOut.heightAdd + liftY;
      target.positions.push(wx, wy, wz);
      target.normals.push(0, 1, 0);
      target.uvs.push(f, s);
      target.colors.push(color.r, color.g, color.b);
    }
  }

  for (let i = 0; i < segments; i++) {
    const a = startVert + i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    target.indices.push(a, b, c);
    target.indices.push(b, d, c);
  }
}

function appendRampTrim(
  cr: CompiledRamp,
  terrain: TerrainField,
  palette: BiomeRampPalette,
  target: GeometryBuilderArrays
): void {
  const { def, halfL, halfW } = cr;
  const qTint = def.accentBiome ? QUADRANT_TINTS[def.accentBiome] : null;
  const trimColor = new THREE.Color(qTint ? qTint.trim : palette.trimHex);
  const liftY = 0.08;

  switch (def.kind) {
    case 'kicker':
    case 'ice_jump':
    case 'rim_lip': {
      const lipT = def.kind === 'rim_lip' ? 0.85 : def.kind === 'ice_jump' ? 0.83 : 0.79;
      const lipZ = lerp(-halfL, halfL, lipT);
      const railOffset = halfW * 0.56;
      const railW = def.hasFissureStrip ? 0.55 : 0.42;
      // Subtle longitudinal edge guide lines / fissure channels
      appendSurfaceRibbon(cr, terrain, -railOffset, -halfL * 0.78, lipZ, railW, 14, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, railOffset, -halfL * 0.78, lipZ, railW, 14, trimColor, liftY, target);
      // Center fissure strip for volcanic basalt wedges & rim lips
      if (def.hasFissureStrip) {
        appendSurfaceRibbon(cr, terrain, 0, -halfL * 0.72, lipZ, 0.78, 16, trimColor, liftY + 0.02, target);
      }
      // Transverse lip bar framing takeoff crest
      appendTransverseRibbon(cr, terrain, lipZ, -railOffset, railOffset, 0.52, 10, trimColor, liftY + 0.02, target);
      break;
    }

    case 'halfpipe': {
      const copingX = halfW * 0.78;
      appendSurfaceRibbon(cr, terrain, -copingX, -halfL * 0.76, halfL * 0.76, 0.55, 18, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, copingX, -halfL * 0.76, halfL * 0.76, 0.55, 18, trimColor, liftY, target);
      if (def.hasFissureStrip) {
        appendSurfaceRibbon(cr, terrain, 0, -halfL * 0.7, halfL * 0.7, 0.65, 16, trimColor, liftY, target);
      }
      break;
    }

    case 'berm': {
      const crestX = halfW * 0.42;
      appendSurfaceRibbon(cr, terrain, crestX, -halfL * 0.68, halfL * 0.68, 0.52, 16, trimColor, liftY, target);
      break;
    }

    case 'table': {
      const deckW = halfW * 0.68;
      const startZ = lerp(-halfL, halfL, 0.3);
      const endZ = lerp(-halfL, halfL, 0.7);
      appendSurfaceRibbon(cr, terrain, -deckW, startZ, endZ, 0.45, 10, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, deckW, startZ, endZ, 0.45, 10, trimColor, liftY, target);
      appendTransverseRibbon(cr, terrain, startZ, -deckW, deckW, 0.48, 10, trimColor, liftY + 0.01, target);
      appendTransverseRibbon(cr, terrain, endZ, -deckW, deckW, 0.48, 10, trimColor, liftY + 0.01, target);
      break;
    }
  }
}

/**
 * Build batched 3D meshes for all ground carve ramps & launch features in `biome`.
 * Every interior vertex matches `terrain.heightAt(x, z) + sampleGroundRamp(biome, x, z).heightAdd`
 * with 1:1 analytic alignment. Renders in at most 2 draw calls per biome (surface + trim/fissure).
 */
export function buildGroundRampsMesh(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): THREE.Group {
  const group = new THREE.Group();
  group.name = `ground_ramps_${biome}`;

  const ramps = COMPILED_BY_BIOME[biome] ?? EMPTY_COMPILED;
  group.userData = { biome, rampCount: ramps.length };
  if (ramps.length === 0) {
    return group;
  }

  const palette = BIOME_PALETTES[biome];
  const bounceColor = new THREE.Color(climate?.groundBounceHex ?? palette.deckHex);

  const surfaceArrays = createArrays();
  const trimArrays = createArrays();

  for (let i = 0; i < ramps.length; i++) {
    const cr = ramps[i];
    appendRampSurface(cr, terrain, palette, bounceColor, surfaceArrays);
    appendRampTrim(cr, terrain, palette, trimArrays);
  }

  const surfaceGeo = finalizeGeometry(surfaceArrays);
  if (surfaceGeo) {
    const detailTex = buildRampDetailTexture(disposables);
    const surfaceMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      ...(detailTex.map ? { map: detailTex.map } : {}),
      ...(detailTex.bumpMap ? { bumpMap: detailTex.bumpMap, bumpScale: 0.14 } : {}),
      roughness: palette.roughness,
      metalness: palette.metalness,
      flatShading: false,
      side: THREE.FrontSide,
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.name = `ground_ramps_surface_${biome}`;
    surfaceMesh.castShadow = false;
    surfaceMesh.receiveShadow = true;
    group.add(surfaceMesh);
    disposables.push(surfaceGeo, surfaceMat);
  }

  const trimGeo = finalizeGeometry(trimArrays);
  if (trimGeo) {
    const hasEmissive = Boolean(palette.fissureEmissiveHex && (palette.fissureEmissiveIntensity ?? 0) > 0);
    const trimMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: palette.trimRoughness,
      metalness: palette.trimMetalness,
      emissive: hasEmissive ? new THREE.Color(palette.fissureEmissiveHex) : new THREE.Color('#000000'),
      emissiveIntensity: hasEmissive ? clamp(palette.fissureEmissiveIntensity ?? 0, 0, 0.85) : 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
    const trimMesh = new THREE.Mesh(trimGeo, trimMat);
    trimMesh.name = hasEmissive ? `ground_ramps_fissures_${biome}` : `ground_ramps_trim_${biome}`;
    trimMesh.castShadow = false;
    trimMesh.receiveShadow = !hasEmissive;
    group.add(trimMesh);
    disposables.push(trimGeo, trimMat);
  }

  return group;
}
