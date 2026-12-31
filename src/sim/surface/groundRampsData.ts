import { clamp, smoothstep, vec3, type Vec3 } from '../math';
import type { TerrainBiomeId } from '../terrain';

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

export interface CompiledRamp {
  def: GroundRampDef;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  halfL: number;
  halfW: number;
  boundR: number;
}

export interface RampEval {
  heightAdd: number;
  boostWeight: number;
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
      // Follow the dry end of the Motu runway. The landing pad ends at
      // z = -392. The kicker starts two metres later and feeds the berm.
      x: 437.5,
      z: -371,
      yaw: 0.05,
      length: 38,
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
      // Follow the shoulder west of both Tepui swings. The center of
      // the trail needs the full drop beneath each pendulum.
      x: -42,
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
      // Leave a runout beyond the coral finish before the cross-camber.
      z: 144,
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

export function getCompiledGroundRampsForBiome(biome: TerrainBiomeId): readonly CompiledRamp[] {
  return COMPILED_BY_BIOME[biome] ?? EMPTY_COMPILED;
}

/**
 * Exact analytic local height & boost weight for a ramp in local coordinates:
 * `localX` ∈ [-halfW, +halfW], `localZ` ∈ [-halfL, +halfL] (entry at -halfL, launch lip at +halfL).
 */
export function evaluateRampLocal(cr: CompiledRamp, localX: number, localZ: number, out: RampEval): void {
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
