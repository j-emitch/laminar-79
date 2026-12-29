import type { FlightWorld } from '../flightMastery';
import { TerrainField, getTerrainPreset, type TerrainBiomeId } from '../terrain';
import { SURFACE_PHYSICS_TABLE } from './surfacePhysicsData';
import {
  resolveCoursePiece,
  type ParkourPieceDef,
  type ResolvedParkourPiece,
} from './parkourTypes';
import { getSecretApproachPiecesA } from './parkourCoursesA';

export interface ParkourVec3 {
  x: number;
  y: number;
  z: number;
}

export type ParkourWaypointAction =
  | 'run'
  | 'jump'
  | 'vault'
  | 'wall_run'
  | 'wall_climb'
  | 'wall_kick'
  | 'ledge_grab'
  | 'slide'
  | 'drop'
  | 'roll'
  | 'springboard'
  | 'vine_swing'
  | 'thermal_vent'
  | 'hydro_skip';

export interface ParkourWaypoint {
  x: number;
  y: number;
  z: number;
  radius?: number;
  action?: ParkourWaypointAction;
  pieceId?: string;
  wallSide?: -1 | 1;
}

export interface ParkourCourse {
  id: string;
  name: string;
  world: FlightWorld;
  biome: TerrainBiomeId;
  gravityMs2: number;
  startPos: ParkourVec3;
  startYaw: number;
  finishPos: ParkourVec3;
  finishRadius: number;
  lengthM: number;
  pieces: ResolvedParkourPiece[];
  waypoints: ParkourWaypoint[];
  heightAt?: (x: number, z: number) => number;
  waterHeightAt?: (x: number, z: number) => number;
  signatureFeatures?: string[];
  pureFlowAccentHex?: string;
  hydroSkipLengthM?: number;
  snowDropHeightM?: number;
  wallRunBonusMult?: number;
  slideTargetSpeedMs?: number;
  maxGapReachM?: number;
  /** Surface friction reference for biome slide ramps (e.g. ice 0.08, obsidian 0.18). */
  slideFriction?: number;
  /** Target release launch velocity for pendulum vine chains (m/s). */
  vineReleaseLaunchMs?: number;
  /** Target vertical updraft velocity for thermal vents (m/s). */
  thermalUpdraftVyMs?: number;
  /** Ordered distinct terrain biomes crossed by multi-biome marathon lines. */
  biomeSequence?: readonly TerrainBiomeId[];
}

export interface ParkourCourseDefB {
  id: string;
  name: string;
  world: Extract<FlightWorld, 'velvet_shear' | 'vulcan_caldera' | 'borealis_fjord' | 'free_flight'>;
  biome: TerrainBiomeId;
  gravityMs2: number;
  startXZ: readonly [number, number];
  startYaw: number;
  finishXZ: readonly [number, number];
  finishRadius: number;
  /** Optional start/finish piece IDs to snap spawn/finish Y to deckY rather than riverbed/water. */
  startPieceId?: string;
  finishPieceId?: string;
  pieceDefs: readonly ParkourPieceDef[];
  waypointDefs: readonly WaypointDef[];
  signatureFeatures: readonly string[];
  pureFlowAccentHex: string;
  wallRunBonusMult?: number;
  slideTargetSpeedMs?: number;
  slideFriction?: number;
  vineReleaseLaunchMs?: number;
  thermalUpdraftVyMs?: number;
  maxGapReachM?: number;
  biomeSequence?: readonly TerrainBiomeId[];
}

interface WaypointDef {
  x: number;
  z: number;
  radius?: number;
  action?: ParkourWaypointAction;
  pieceId?: string;
  wallSide?: -1 | 1;
  /** When set, snap waypoint Y to this piece's deckY (otherwise terrainY). */
  supportPieceId?: string;
  /** Optional vertical offset above support surface (m). */
  yOffset?: number;
}

/** Yaw aligning repo forward (-sin(yaw), -cos(yaw)) from A -> B. */
function yawFromTo(x0: number, z0: number, x1: number, z1: number): number {
  return Math.atan2(-(x1 - x0), -(z1 - z0));
}

function computePolylineLengthM(
  start: ParkourVec3,
  waypoints: readonly ParkourWaypoint[],
  finish: ParkourVec3,
): number {
  let total = 0;
  let px = start.x;
  let py = start.y;
  let pz = start.z;
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    total += Math.hypot(wp.x - px, wp.y - py, wp.z - pz);
    px = wp.x;
    py = wp.y;
    pz = wp.z;
  }
  total += Math.hypot(finish.x - px, finish.y - py, finish.z - pz);
  return total;
}

// ---------------------------------------------------------------------------
// 5. velvet_shear — Calypso-4 (calypso_canyon, 9.81 m/s², waterY = 24 m)
//    Karst-arch speed vaults, dual vine_anchor pendulum swing chain
//    (>= 11.5 m/s release launch), misty waterfall cat-leap line,
//    twilight bioluminescent Runner's Vision cues heading toward
//    calypso_karst_bridge_1 (-59, 24, -185).
// ---------------------------------------------------------------------------
const VELVET_SHEAR_PIECES: readonly ParkourPieceDef[] = [
  {
    id: 'vs_karst_start_pier',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -29,
    yaw: 0,
    width: 8.5,
    depth: 22,
    height: 1.0,
    elevationOffset: 1.0,
    cueColorHex: '#64dfdf',
    label: 'Bioluminescent Karst Entry Pier',
  },
  {
    id: 'vs_karst_vault_1',
    kind: 'vault_block',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -40,
    yaw: 0,
    width: 6.8,
    depth: 1.25,
    height: 2.05,
    cueColorHex: '#48bfe3',
    label: 'Karst Arch Speed Vault I',
  },
  {
    id: 'vs_karst_mid_pier_1',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -52.5,
    yaw: 0,
    width: 8.5,
    depth: 25,
    height: 1.0,
    elevationOffset: 1.0,
    cueColorHex: '#64dfdf',
    label: 'Emerald Delta Causeway',
  },
  {
    id: 'vs_karst_rail_1',
    kind: 'vault_rail',
    biomeTag: 'calypso_canyon',
    materialTag: 'metal',
    x: -38,
    z: -51.5,
    yaw: 0,
    width: 6.8,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 2.08,
    cueColorHex: '#72efdd',
    label: 'Spore-Lit Karst Rail Vault',
  },
  {
    id: 'vs_vine_launch_spring',
    kind: 'springboard',
    biomeTag: 'calypso_canyon',
    materialTag: 'metal',
    x: -38,
    z: -61,
    yaw: 0,
    width: 7.0,
    depth: 5.5,
    height: 1.22,
    springLaunchSpeed: 11.5,
    cueColorHex: '#48bfe3',
    label: 'Canopy Launch Springboard',
  },
  {
    id: 'vs_vine_takeoff_pier',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -75,
    yaw: 0,
    width: 9.0,
    depth: 12,
    height: 1.0,
    elevationOffset: 4.8,
    cueColorHex: '#64dfdf',
    label: 'High Karst Vine Perch',
  },
  {
    id: 'vs_vine_anchor_1',
    kind: 'vine_anchor',
    biomeTag: 'calypso_canyon',
    materialTag: 'organic',
    x: -38,
    z: -89.2,
    yaw: 0,
    width: 1.2,
    depth: 1.2,
    height: 0.45,
    elevationOffset: 10.9,
    ropeLength: 7.2,
    cueColorHex: '#3ddc84',
    label: 'Karst Canopy Vine Anchor I',
  },
  {
    id: 'vs_vine_catch_pier',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -98.5,
    yaw: 0,
    width: 9.5,
    depth: 14,
    height: 1.0,
    elevationOffset: 1.8,
    cueColorHex: '#64dfdf',
    label: 'Mist-Pool Stepping Slab',
  },
  {
    id: 'vs_vine_anchor_2',
    kind: 'vine_anchor',
    biomeTag: 'calypso_canyon',
    materialTag: 'organic',
    x: -38,
    z: -103.2,
    yaw: 0,
    width: 1.2,
    depth: 1.2,
    height: 0.45,
    elevationOffset: 10.6,
    ropeLength: 6.2,
    cueColorHex: '#3ddc84',
    label: 'Karst Canopy Vine Anchor II',
  },
  {
    id: 'vs_vine_landing_pier',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -117,
    yaw: 0,
    width: 10.0,
    depth: 24,
    height: 1.0,
    elevationOffset: 1.0,
    cueColorHex: '#72efdd',
    label: 'Twilight Spore Landing Pier',
  },
  {
    id: 'vs_waterfall_deck',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -138,
    yaw: 0,
    width: 10.5,
    depth: 24,
    height: 1.0,
    elevationOffset: 1.0,
    cueColorHex: '#48bfe3',
    label: 'Misty Waterfall Walkway',
  },
  {
    id: 'vs_waterfall_wall_l',
    kind: 'wall',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -42.2,
    z: -136,
    yaw: 0,
    width: 1.4,
    depth: 18,
    height: 5.2,
    cueColorHex: '#48bfe3',
    label: 'Misty Waterfall Karst Wall',
  },
  {
    id: 'vs_karst_vault_2',
    kind: 'vault_block',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -147,
    yaw: 0,
    width: 6.8,
    depth: 1.35,
    height: 2.08,
    cueColorHex: '#72efdd',
    label: 'Karst Arch Kong Vault',
  },
  {
    id: 'vs_catleap_pier_1',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -155,
    yaw: 0,
    width: 8.5,
    depth: 10,
    height: 1.0,
    elevationOffset: 1.2,
    cueColorHex: '#48bfe3',
    label: 'Waterfall Cat-Leap Lip I',
  },
  {
    id: 'vs_catleap_pier_2',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -167,
    yaw: 0,
    width: 8.5,
    depth: 10,
    height: 1.0,
    elevationOffset: 2.45,
    cueColorHex: '#64dfdf',
    label: 'Waterfall Cat-Leap Ledge II',
  },
  {
    id: 'vs_finish_pier',
    kind: 'ledge',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -38,
    z: -185,
    yaw: 0,
    width: 10.0,
    depth: 18,
    height: 1.0,
    elevationOffset: 1.0,
    cueColorHex: '#3ddc84',
    label: 'Emerald Span Finish Terrace',
  },
];

const VELVET_SHEAR_WAYPOINTS: readonly WaypointDef[] = [
  { x: -38, z: -21, action: 'run', supportPieceId: 'vs_karst_start_pier', radius: 3.0 },
  { x: -38, z: -38.5, action: 'vault', pieceId: 'vs_karst_vault_1', supportPieceId: 'vs_karst_start_pier', radius: 2.5 },
  { x: -38, z: -51.5, action: 'vault', pieceId: 'vs_karst_rail_1', supportPieceId: 'vs_karst_mid_pier_1', radius: 1.0 },
  { x: -38, z: -55.5, action: 'run', supportPieceId: 'vs_karst_mid_pier_1', radius: 2.8 },
  { x: -38, z: -61, action: 'springboard', pieceId: 'vs_vine_launch_spring', supportPieceId: 'vs_vine_launch_spring', radius: 3.0 },
  { x: -38, z: -81.2, action: 'vine_swing', pieceId: 'vs_vine_anchor_1', supportPieceId: 'vs_vine_takeoff_pier', radius: 3.2 },
  { x: -38, z: -98, action: 'run', supportPieceId: 'vs_vine_catch_pier', radius: 3.5 },
  { x: -38, z: -99.5, action: 'vine_swing', pieceId: 'vs_vine_anchor_2', supportPieceId: 'vs_vine_catch_pier', radius: 3.2 },
  { x: -38, z: -117, action: 'run', supportPieceId: 'vs_vine_landing_pier', radius: 3.5 },
  { x: -39.5, z: -135, action: 'wall_run', pieceId: 'vs_waterfall_wall_l', wallSide: -1, supportPieceId: 'vs_waterfall_deck', radius: 3.2 },
  { x: -38, z: -145.5, action: 'vault', pieceId: 'vs_karst_vault_2', supportPieceId: 'vs_waterfall_deck', radius: 2.5 },
  { x: -38, z: -159.5, action: 'jump', pieceId: 'vs_catleap_pier_2', supportPieceId: 'vs_catleap_pier_1', radius: 2.8 },
  { x: -38, z: -167, action: 'ledge_grab', pieceId: 'vs_catleap_pier_2', supportPieceId: 'vs_catleap_pier_2', radius: 3.0 },
  { x: -38, z: -171.5, action: 'jump', pieceId: 'vs_finish_pier', supportPieceId: 'vs_catleap_pier_2', radius: 2.8 },
  { x: -38, z: -188, action: 'run', supportPieceId: 'vs_finish_pier', radius: 6.5 },
];

// ---------------------------------------------------------------------------
// 6. vulcan_caldera — Vulcan-79 (obsidian_caldera, 10.98 m/s² / 1.12g)
//    Dry southern obsidian rim (h = 117.5 -> 113.3 m, gentle -3.2 m downhill).
//    Authored hexagonal hex_pillar leap cluster, thermal_vent updraft vaults
//    (vy >= +5.5 m/s), obsidian slide ramp (friction: 0.18), warm amber-rimmed
//    natural Runner's Vision edges.
// ---------------------------------------------------------------------------
const VULCAN_PIECES: readonly ParkourPieceDef[] = [
  {
    id: 'vc_basalt_vault_1',
    kind: 'vault_block',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 274,
    yaw: Math.PI,
    width: 6.0,
    depth: 1.2,
    height: 1.05,
    deckClearance: 0.1,
    cueColorHex: '#ff9e1b',
    label: 'Obsidian Rim Entry Vault',
  },
  {
    id: 'vc_hex_1',
    kind: 'hex_pillar',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 287,
    yaw: Math.PI,
    width: 3.8,
    depth: 3.8,
    height: 1.12,
    deckClearance: 0.2,
    cueColorHex: '#ffb703',
    label: 'Basalt Hex Pillar I',
  },
  {
    id: 'vc_hex_2',
    kind: 'hex_pillar',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -21.2,
    z: 294,
    yaw: Math.PI,
    width: 3.9,
    depth: 3.9,
    height: 1.65,
    deckClearance: 0.25,
    cueColorHex: '#ff9e1b',
    label: 'Basalt Hex Pillar II',
  },
  {
    id: 'vc_hex_3',
    kind: 'hex_pillar',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -26.4,
    z: 300.5,
    yaw: Math.PI,
    width: 3.9,
    depth: 3.9,
    height: 2.05,
    deckClearance: 0.25,
    cueColorHex: '#ffb703',
    label: 'Basalt Hex Pillar III',
  },
  {
    id: 'vc_hex_4',
    kind: 'hex_pillar',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -23.8,
    z: 307.5,
    yaw: Math.PI,
    width: 4.0,
    depth: 4.0,
    height: 1.6,
    deckClearance: 0.25,
    cueColorHex: '#ff9e1b',
    label: 'Basalt Hex Pillar IV',
  },
  {
    id: 'vc_thermal_vent_1',
    kind: 'thermal_vent',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 320,
    yaw: Math.PI,
    width: 5.8,
    depth: 5.8,
    height: 0.4,
    deckClearance: 0.15,
    updraftVy: 8.6,
    cueColorHex: '#ff7b00',
    label: 'Fumarole Thermal Vent I',
  },
  {
    id: 'vc_thermal_ledge_1',
    kind: 'ledge',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 332,
    yaw: Math.PI,
    width: 8.0,
    depth: 9.0,
    height: 0.65,
    elevationOffset: 2.15,
    cueColorHex: '#ffb703',
    label: 'Caldera Updraft Shelf',
  },
  {
    id: 'vc_thermal_vent_2',
    kind: 'thermal_vent',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 344,
    yaw: Math.PI,
    width: 5.8,
    depth: 5.8,
    height: 0.4,
    deckClearance: 0.15,
    updraftVy: 9.2,
    cueColorHex: '#ff7b00',
    label: 'Fumarole Thermal Vent II',
  },
  {
    id: 'vc_vault_rail_obsidian',
    kind: 'vault_rail',
    biomeTag: 'obsidian_caldera',
    materialTag: 'metal',
    x: -24,
    z: 358,
    yaw: Math.PI,
    width: 6.4,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 1.08,
    cueColorHex: '#ff9e1b',
    label: 'Scorched Rim Vault Rail',
  },
  {
    id: 'vc_obsidian_slide_arch',
    kind: 'ledge',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 376,
    yaw: Math.PI,
    width: 7.5,
    depth: 5.5,
    height: 0.65,
    elevationOffset: 1.92,
    cueColorHex: '#fb8500',
    label: 'Obsidian Slide Archway',
  },
  {
    id: 'vc_basalt_wall_run',
    kind: 'wall',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -20.5,
    z: 392,
    yaw: Math.PI,
    width: 1.4,
    depth: 18,
    height: 4.5,
    cueColorHex: '#ff9e1b',
    label: 'Columnar Basalt Wall-Run',
  },
  {
    id: 'vc_caldera_spring',
    kind: 'springboard',
    biomeTag: 'obsidian_caldera',
    materialTag: 'metal',
    x: -24,
    z: 406,
    yaw: Math.PI,
    width: 5.2,
    depth: 4.2,
    height: 0.5,
    deckClearance: 0.15,
    springLaunchSpeed: 12.2,
    cueColorHex: '#ff7b00',
    label: 'Basalt Thermal Springboard',
  },
  {
    id: 'vc_finish_ledge',
    kind: 'ledge',
    biomeTag: 'obsidian_caldera',
    materialTag: 'stone',
    x: -24,
    z: 422,
    yaw: Math.PI,
    width: 9.0,
    depth: 11.0,
    height: 0.6,
    elevationOffset: 1.6,
    cueColorHex: '#ffb703',
    label: 'Vulcan Rim Finish Ledge',
  },
];

const VULCAN_WAYPOINTS: readonly WaypointDef[] = [
  { x: -24, z: 260, action: 'run', radius: 3.0 },
  { x: -24, z: 272.4, action: 'vault', pieceId: 'vc_basalt_vault_1', radius: 2.5 },
  { x: -24, z: 284.5, action: 'vault', pieceId: 'vc_hex_1', radius: 2.5 },
  { x: -21.2, z: 294, action: 'jump', pieceId: 'vc_hex_2', supportPieceId: 'vc_hex_2', radius: 2.8 },
  { x: -26.4, z: 300.5, action: 'jump', pieceId: 'vc_hex_3', supportPieceId: 'vc_hex_3', radius: 2.8 },
  { x: -23.8, z: 307.5, action: 'jump', pieceId: 'vc_hex_4', supportPieceId: 'vc_hex_4', radius: 2.8 },
  { x: -24, z: 320, action: 'thermal_vent', pieceId: 'vc_thermal_vent_1', radius: 3.0 },
  { x: -24, z: 332, action: 'run', pieceId: 'vc_thermal_ledge_1', supportPieceId: 'vc_thermal_ledge_1', radius: 3.2 },
  { x: -24, z: 344, action: 'thermal_vent', pieceId: 'vc_thermal_vent_2', radius: 3.0 },
  { x: -24, z: 356.8, action: 'vault', pieceId: 'vc_vault_rail_obsidian', radius: 2.5 },
  { x: -24, z: 376, action: 'slide', pieceId: 'vc_obsidian_slide_arch', radius: 3.0 },
  { x: -22.2, z: 389, action: 'wall_run', pieceId: 'vc_basalt_wall_run', wallSide: -1, radius: 3.0 },
  { x: -24, z: 406, action: 'springboard', pieceId: 'vc_caldera_spring', radius: 3.0 },
  { x: -24, z: 422, action: 'run', pieceId: 'vc_finish_ledge', supportPieceId: 'vc_finish_ledge', radius: 6.5 },
];

// ---------------------------------------------------------------------------
// 7. borealis_fjord — Borealis-9 (aurora_fjord, 9.22 m/s² / 0.94g, waterY = 20 m)
//    Tabular-iceberg ice_wall crampon runs (+25%), low-friction ice slide ramp
//    (friction: 0.08), vault rails & cat-leap finale heading beneath
//    borealis_ice_arch_1 (-41, 20, -320).
// ---------------------------------------------------------------------------
const BOREALIS_PIECES: readonly ParkourPieceDef[] = [
  {
    id: 'bf_berg_start',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -136,
    yaw: 0,
    width: 10.0,
    depth: 18,
    height: 1.2,
    elevationOffset: 1.2,
    cueColorHex: '#b8f2ff',
    label: 'Tabular Iceberg Entry Slab',
  },
  {
    id: 'bf_vault_rail_1',
    kind: 'vault_rail',
    biomeTag: 'aurora_fjord',
    materialTag: 'metal',
    x: -41,
    z: -146,
    yaw: 0,
    width: 7.2,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 2.28,
    cueColorHex: '#7ae7ff',
    label: 'Glacial Vault Rail I',
  },
  {
    id: 'bf_berg_2',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -162,
    yaw: 0,
    width: 10.0,
    depth: 26,
    height: 1.2,
    elevationOffset: 1.2,
    cueColorHex: '#b8f2ff',
    label: 'Tabular Iceberg Slab II',
  },
  {
    id: 'bf_ice_wall_run_l',
    kind: 'ice_wall',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -44.6,
    z: -163,
    yaw: 0,
    width: 1.6,
    depth: 22,
    height: 5.4,
    cueColorHex: '#7ae7ff',
    label: 'Blue-Ice Crampon Wall L (+25%)',
  },
  {
    id: 'bf_berg_3',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -192,
    yaw: 0,
    width: 10.0,
    depth: 28,
    height: 1.2,
    elevationOffset: 1.2,
    cueColorHex: '#b8f2ff',
    label: 'Tabular Iceberg Slab III',
  },
  {
    id: 'bf_ice_wall_run_r',
    kind: 'ice_wall',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -37.4,
    z: -192,
    yaw: 0,
    width: 1.6,
    depth: 22,
    height: 5.4,
    cueColorHex: '#38f8b0',
    label: 'Aurora Crampon Wall R (+25%)',
  },
  {
    id: 'bf_ice_slide_deck',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -222,
    yaw: 0,
    width: 9.5,
    depth: 28,
    height: 1.2,
    elevationOffset: 1.2,
    cueColorHex: '#8ad8ff',
    label: 'Low-Friction Ice Slide Ramp',
  },
  {
    id: 'bf_ice_slide_arch',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -222,
    yaw: 0,
    width: 9.5,
    depth: 6.0,
    height: 0.65,
    elevationOffset: 3.12,
    cueColorHex: '#7ae7ff',
    label: 'Glacial Arch Low-Clearance Gate',
  },
  {
    id: 'bf_vault_rail_2',
    kind: 'vault_rail',
    biomeTag: 'aurora_fjord',
    materialTag: 'metal',
    x: -41,
    z: -237,
    yaw: 0,
    width: 7.2,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 2.28,
    cueColorHex: '#38f8b0',
    label: 'Aurora Crest Vault Rail II',
  },
  {
    id: 'bf_berg_4',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -251,
    yaw: 0,
    width: 9.5,
    depth: 20,
    height: 1.2,
    elevationOffset: 1.2,
    cueColorHex: '#b8f2ff',
    label: 'Tabular Iceberg Slab IV',
  },
  {
    id: 'bf_ice_climb_wall',
    kind: 'ice_wall',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -249,
    yaw: 0,
    width: 8.6,
    depth: 1.8,
    height: 4.5, // deckY = 24.50 -> 3.30m climb above bf_berg_4 (21.20m)
    cueColorHex: '#7ae7ff',
    label: 'Glacial Step Climb Wall',
  },
  {
    id: 'bf_aurora_vault_block',
    kind: 'vault_block',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -260,
    yaw: 0,
    width: 7.2,
    depth: 1.25,
    height: 2.25,
    cueColorHex: '#7ae7ff',
    label: 'Glacier Lip Speed Vault',
  },
  {
    id: 'bf_catleap_berg_1',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -271,
    yaw: 0,
    width: 8.5,
    depth: 10,
    height: 1.2,
    elevationOffset: 2.0,
    cueColorHex: '#8ad8ff',
    label: 'Aurora Cat-Leap Iceberg I',
  },
  {
    id: 'bf_catleap_finale_berg',
    kind: 'ledge',
    biomeTag: 'aurora_fjord',
    materialTag: 'ice',
    x: -41,
    z: -288,
    yaw: 0,
    width: 10.0,
    depth: 16,
    height: 1.2,
    elevationOffset: 2.7,
    cueColorHex: '#38f8b0',
    label: 'Aurora Sky-Arch Cat-Leap Finale',
  },
];

const BOREALIS_WAYPOINTS: readonly WaypointDef[] = [
  { x: -41, z: -130, action: 'run', supportPieceId: 'bf_berg_start', radius: 3.0 },
  { x: -41, z: -144.8, action: 'vault', pieceId: 'bf_vault_rail_1', supportPieceId: 'bf_berg_start', radius: 2.5 },
  { x: -42.4, z: -158, action: 'wall_run', pieceId: 'bf_ice_wall_run_l', wallSide: -1, supportPieceId: 'bf_berg_2', radius: 3.0 },
  { x: -39.6, z: -187, action: 'wall_run', pieceId: 'bf_ice_wall_run_r', wallSide: 1, supportPieceId: 'bf_berg_3', radius: 3.0 },
  { x: -41, z: -222, action: 'slide', pieceId: 'bf_ice_slide_arch', supportPieceId: 'bf_ice_slide_deck', radius: 3.0 },
  { x: -41, z: -235.8, action: 'vault', pieceId: 'bf_vault_rail_2', supportPieceId: 'bf_ice_slide_deck', radius: 2.5 },
  { x: -41, z: -249, action: 'wall_climb', pieceId: 'bf_ice_climb_wall', supportPieceId: 'bf_ice_climb_wall', radius: 2.8 },
  { x: -41, z: -258.5, action: 'vault', pieceId: 'bf_aurora_vault_block', supportPieceId: 'bf_berg_4', radius: 2.5 },
  { x: -41, z: -265.5, action: 'jump', pieceId: 'bf_catleap_berg_1', supportPieceId: 'bf_berg_4', radius: 2.8 },
  { x: -41, z: -271, action: 'ledge_grab', pieceId: 'bf_catleap_berg_1', supportPieceId: 'bf_catleap_berg_1', radius: 3.0 },
  { x: -41, z: -275.5, action: 'jump', pieceId: 'bf_catleap_finale_berg', supportPieceId: 'bf_catleap_berg_1', radius: 2.8 },
  { x: -41, z: -292, action: 'run', supportPieceId: 'bf_catleap_finale_berg', radius: 6.5 },
];

// ---------------------------------------------------------------------------
// 8. free_flight — Gaia-79 (orrery_lab, 9.81 m/s², waterY = 26 m)
//    Unbroken >= 3-biome parkour marathon line (~256 m, 14 obstacles):
//    Alpine ice-wall/snow -> Tepui vine/karst -> Coral-shore vault finish!
// ---------------------------------------------------------------------------
const YAW_ALP_TO_TEP = yawFromTo(4, -138, -10, -72);
const YAW_TEP_STRAIGHT = yawFromTo(-10, -72, -6, 60);
const YAW_TEP_TO_CORAL = yawFromTo(-6, 60, 12, 114);

const FREE_FLIGHT_PIECES: readonly ParkourPieceDef[] = [
  // --- Leg 1: Alpine Glacial Cirque (aurelia_mesa dominant) ---
  {
    id: 'ff_alp_ice_wall',
    kind: 'ice_wall',
    biomeTag: 'aurelia_mesa',
    materialTag: 'ice',
    x: 6.2,
    z: -130,
    yaw: YAW_ALP_TO_TEP,
    width: 1.5,
    depth: 12,
    height: 4.5,
    cueColorHex: '#7ae7ff',
    label: 'Gaia Alpine Crampon Wall (+25%)',
  },
  {
    id: 'ff_alp_rail_1',
    kind: 'vault_rail',
    biomeTag: 'aurelia_mesa',
    materialTag: 'metal',
    x: 2.0,
    z: -122,
    yaw: YAW_ALP_TO_TEP,
    width: 6.5,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 1.08,
    cueColorHex: '#b8f2ff',
    label: 'Alpine Divide Rail Vault',
  },
  {
    id: 'ff_alp_snow_cushion',
    kind: 'snow_cushion',
    biomeTag: 'aurelia_mesa',
    materialTag: 'snow',
    x: 0.5,
    z: -115,
    yaw: YAW_ALP_TO_TEP,
    width: 6.8,
    depth: 6.8,
    height: 0.65,
    deckClearance: 0.15,
    cueColorHex: '#b8f2ff',
    label: 'Glacial Snow Cushion Drop',
  },

  // --- Leg 2: Tepui Jungle / Karst Delta (calypso_canyon dominant) ---
  {
    id: 'ff_tep_vault_block_1',
    kind: 'vault_block',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -7,
    z: -95,
    yaw: YAW_ALP_TO_TEP,
    width: 6.4,
    depth: 1.2,
    height: 1.05,
    deckClearance: 0.12,
    cueColorHex: '#3ddc84',
    label: 'Tepui Canopy Entry Vault',
  },
  {
    id: 'ff_tep_vine_1',
    kind: 'vine_anchor',
    biomeTag: 'calypso_canyon',
    materialTag: 'organic',
    x: -10,
    z: -72,
    yaw: YAW_TEP_STRAIGHT,
    width: 1.2,
    depth: 1.2,
    height: 0.45,
    elevationOffset: 7.4,
    ropeLength: 5.2,
    cueColorHex: '#3ddc84',
    label: 'Gaia Tepui Vine Anchor I',
  },
  {
    id: 'ff_tep_vine_2',
    kind: 'vine_anchor',
    biomeTag: 'calypso_canyon',
    materialTag: 'organic',
    x: -10,
    z: -48,
    yaw: YAW_TEP_STRAIGHT,
    width: 1.2,
    depth: 1.2,
    height: 0.45,
    elevationOffset: 7.4,
    ropeLength: 5.2,
    cueColorHex: '#72efdd',
    label: 'Gaia Tepui Vine Anchor II',
  },
  {
    id: 'ff_tep_karst_wall',
    kind: 'wall',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -12.6,
    z: -20,
    yaw: YAW_TEP_STRAIGHT,
    width: 1.5,
    depth: 16,
    height: 4.6,
    cueColorHex: '#64dfdf',
    label: 'Tepui Karst Wall-Run',
  },
  {
    id: 'ff_tep_vault_rail',
    kind: 'vault_rail',
    biomeTag: 'calypso_canyon',
    materialTag: 'metal',
    x: -8,
    z: 6,
    yaw: YAW_TEP_STRAIGHT,
    width: 6.5,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 1.08,
    cueColorHex: '#3ddc84',
    label: 'Rainforest Kong Rail',
  },
  {
    id: 'ff_tep_hex_step',
    kind: 'hex_pillar',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -6,
    z: 32,
    yaw: YAW_TEP_STRAIGHT,
    width: 4.0,
    depth: 4.0,
    height: 0.9,
    deckClearance: 0.15,
    cueColorHex: '#64dfdf',
    label: 'Karst Basalt Stepping Pillar',
  },
  {
    id: 'ff_tep_vault_block_2',
    kind: 'vault_block',
    biomeTag: 'calypso_canyon',
    materialTag: 'stone',
    x: -4,
    z: 60,
    yaw: YAW_TEP_TO_CORAL,
    width: 6.5,
    depth: 1.25,
    height: 1.08,
    deckClearance: 0.12,
    cueColorHex: '#48bfe3',
    label: 'Delta-Coast Transition Vault',
  },

  // --- Leg 3: Coral Atoll Shore Finish (saturnia_spires dominant) ---
  {
    id: 'ff_coral_spring',
    kind: 'springboard',
    biomeTag: 'saturnia_spires',
    materialTag: 'metal',
    x: 6,
    z: 88,
    yaw: YAW_TEP_TO_CORAL,
    width: 5.2,
    depth: 4.2,
    height: 0.5,
    deckClearance: 0.15,
    springLaunchSpeed: 10.6,
    cueColorHex: '#00e5ff',
    label: 'Coral Lagoon Approach Springboard',
  },
  {
    id: 'ff_coral_vault_block',
    kind: 'vault_block',
    biomeTag: 'saturnia_spires',
    materialTag: 'stone',
    x: 9,
    z: 99,
    yaw: YAW_TEP_TO_CORAL,
    width: 6.6,
    depth: 1.2,
    height: 1.08,
    deckClearance: 0.12,
    cueColorHex: '#ff5a26',
    label: 'Coral-Shore Speed Vault I',
  },
  {
    id: 'ff_coral_vault_rail',
    kind: 'vault_rail',
    biomeTag: 'saturnia_spires',
    materialTag: 'metal',
    x: 11,
    z: 107,
    yaw: YAW_TEP_TO_CORAL,
    width: 6.6,
    depth: 0.35,
    height: 0.16,
    elevationOffset: 1.08,
    cueColorHex: '#00e5ff',
    label: 'Atoll Breeze Vault Rail',
  },
  {
    id: 'ff_coral_finish_ledge',
    kind: 'ledge',
    biomeTag: 'saturnia_spires',
    materialTag: 'stone',
    x: 12,
    z: 115,
    yaw: YAW_TEP_TO_CORAL,
    width: 9.5,
    depth: 10.0,
    height: 0.6,
    elevationOffset: 1.4,
    cueColorHex: '#ffd166',
    label: 'Coral Atoll Vault Finish',
  },
];

const FREE_FLIGHT_WAYPOINTS: readonly WaypointDef[] = [
  { x: 4, z: -138, action: 'run', radius: 3.5 },
  { x: 4.0, z: -130, action: 'wall_run', pieceId: 'ff_alp_ice_wall', wallSide: 1, radius: 3.0 },
  { x: 2.0, z: -123.5, action: 'vault', pieceId: 'ff_alp_rail_1', radius: 2.8 },
  { x: 0.5, z: -115, action: 'drop', pieceId: 'ff_alp_snow_cushion', radius: 3.5 },
  { x: -7, z: -96.5, action: 'vault', pieceId: 'ff_tep_vault_block_1', radius: 2.8 },
  { x: -10, z: -76.5, action: 'vine_swing', pieceId: 'ff_tep_vine_1', radius: 3.4 },
  { x: -10, z: -52.5, action: 'vine_swing', pieceId: 'ff_tep_vine_2', radius: 3.4 },
  { x: -10.4, z: -22, action: 'wall_run', pieceId: 'ff_tep_karst_wall', wallSide: -1, radius: 3.0 },
  { x: -8, z: 4.5, action: 'vault', pieceId: 'ff_tep_vault_rail', radius: 2.8 },
  { x: -6, z: 30, action: 'vault', pieceId: 'ff_tep_hex_step', radius: 2.8 },
  { x: -4, z: 58.5, action: 'vault', pieceId: 'ff_tep_vault_block_2', radius: 2.8 },
  { x: 6, z: 88, action: 'springboard', pieceId: 'ff_coral_spring', radius: 3.0 },
  { x: 9, z: 97.5, action: 'vault', pieceId: 'ff_coral_vault_block', radius: 2.8 },
  { x: 11, z: 105.5, action: 'vault', pieceId: 'ff_coral_vault_rail', radius: 2.8 },
  { x: 12, z: 115, action: 'run', pieceId: 'ff_coral_finish_ledge', supportPieceId: 'ff_coral_finish_ledge', radius: 7.5 },
];

export const PARKOUR_COURSE_DEFS_B: Record<
  ParkourCourseDefB['world'],
  ParkourCourseDefB
> = {
  velvet_shear: {
    id: 'velvet_shear',
    name: 'Velvet Shear — Karst Canopy Flow',
    world: 'velvet_shear',
    biome: 'calypso_canyon',
    gravityMs2: 9.81,
    startXZ: [-38, -21],
    startYaw: 0,
    finishXZ: [-38, -188],
    finishRadius: 6.5,
    startPieceId: 'vs_karst_start_pier',
    finishPieceId: 'vs_finish_pier',
    pieceDefs: VELVET_SHEAR_PIECES,
    waypointDefs: VELVET_SHEAR_WAYPOINTS,
    signatureFeatures: [
      'karst_arch_speed_vaults',
      'vine_anchor_pendulum_chain',
      'misty_waterfall_cat_leap_line',
      'twilight_bioluminescent_cues',
    ],
    pureFlowAccentHex: '#3ddc84',
    vineReleaseLaunchMs: 11.5,
    maxGapReachM: 12.0,
  },
  vulcan_caldera: {
    id: 'vulcan_caldera',
    name: 'Vulcan Caldera — Basalt Thermal Run',
    world: 'vulcan_caldera',
    biome: 'obsidian_caldera',
    gravityMs2: 10.98,
    startXZ: [-24, 260],
    startYaw: Math.PI,
    finishXZ: [-24, 422],
    finishRadius: 6.5,
    finishPieceId: 'vc_finish_ledge',
    pieceDefs: VULCAN_PIECES,
    waypointDefs: VULCAN_WAYPOINTS,
    signatureFeatures: [
      'hex_pillar_leap_cluster',
      'thermal_vent_updraft_vaults',
      'obsidian_slide_ramp',
      'warm_amber_natural_cues',
    ],
    pureFlowAccentHex: '#ff9e1b',
    thermalUpdraftVyMs: 8.6,
    slideFriction: SURFACE_PHYSICS_TABLE.obsidian.friction,
    slideTargetSpeedMs: 11.5,
    maxGapReachM: 8.5,
  },
  borealis_fjord: {
    id: 'borealis_fjord',
    name: 'Borealis Fjord — Glacial Aurora Line',
    world: 'borealis_fjord',
    biome: 'aurora_fjord',
    gravityMs2: 9.22,
    startXZ: [-41, -130],
    startYaw: 0,
    finishXZ: [-41, -292],
    finishRadius: 6.5,
    startPieceId: 'bf_berg_start',
    finishPieceId: 'bf_catleap_finale_berg',
    pieceDefs: BOREALIS_PIECES,
    waypointDefs: BOREALIS_WAYPOINTS,
    signatureFeatures: [
      'tabular_iceberg_crampon_runs',
      'low_friction_ice_slide_ramp',
      'aurora_vault_rails',
      'cat_leap_finale',
    ],
    pureFlowAccentHex: '#7ae7ff',
    wallRunBonusMult: 1.25,
    slideFriction: SURFACE_PHYSICS_TABLE.ice.friction,
    slideTargetSpeedMs: 12.2,
    maxGapReachM: 10.5,
  },
  free_flight: {
    id: 'free_flight',
    name: 'Gaia Traverse — Three-Biome Marathon',
    world: 'free_flight',
    biome: 'orrery_lab',
    gravityMs2: 9.81,
    startXZ: [4, -138],
    startYaw: YAW_ALP_TO_TEP,
    finishXZ: [12, 115],
    finishRadius: 7.5,
    finishPieceId: 'ff_coral_finish_ledge',
    pieceDefs: FREE_FLIGHT_PIECES,
    waypointDefs: FREE_FLIGHT_WAYPOINTS,
    signatureFeatures: [
      'three_biome_marathon',
      'alpine_ice_wall_run',
      'tepui_vine_karst_chain',
      'coral_shore_vault_finish',
    ],
    pureFlowAccentHex: '#ffd166',
    wallRunBonusMult: 1.25,
    vineReleaseLaunchMs: 11.5,
    biomeSequence: ['aurelia_mesa', 'calypso_canyon', 'saturnia_spires'],
    maxGapReachM: 12.0,
  },
};

function resolveCourseFromDef(
  def: ParkourCourseDefB,
  terrainOverride?: TerrainField,
): ParkourCourse {
  const terrain = terrainOverride ?? new TerrainField(getTerrainPreset(def.biome));
  const heightAt = (x: number, z: number): number => terrain.heightAt(x, z);
  const waterHeightAt = (x: number, z: number): number => terrain.waterHeightAt(x, z);

  const pieces = def.pieceDefs.map((p) => resolveCoursePiece(p, heightAt, waterHeightAt));
  const pieceById = new Map<string, ResolvedParkourPiece>();
  for (let i = 0; i < pieces.length; i++) {
    pieceById.set(pieces[i].id, pieces[i]);
  }

  const startPiece = def.startPieceId ? pieceById.get(def.startPieceId) : undefined;
  const finishPiece = def.finishPieceId ? pieceById.get(def.finishPieceId) : undefined;

  const startPos: ParkourVec3 = {
    x: def.startXZ[0],
    y: startPiece ? startPiece.deckY : heightAt(def.startXZ[0], def.startXZ[1]),
    z: def.startXZ[1],
  };

  const finishPos: ParkourVec3 = {
    x: def.finishXZ[0],
    y: finishPiece ? finishPiece.deckY : heightAt(def.finishXZ[0], def.finishXZ[1]),
    z: def.finishXZ[1],
  };

  const waypoints: ParkourWaypoint[] = def.waypointDefs.map((wp) => {
    const support = wp.supportPieceId ? pieceById.get(wp.supportPieceId) : undefined;
    const baseY = support ? support.deckY : heightAt(wp.x, wp.z);
    return {
      x: wp.x,
      y: baseY + (wp.yOffset ?? 0),
      z: wp.z,
      ...(wp.radius !== undefined ? { radius: wp.radius } : {}),
      ...(wp.action !== undefined ? { action: wp.action } : {}),
      ...(wp.pieceId !== undefined ? { pieceId: wp.pieceId } : {}),
      ...(wp.wallSide !== undefined ? { wallSide: wp.wallSide } : {}),
    };
  });

  const lengthM = computePolylineLengthM(startPos, waypoints, finishPos);

  return {
    id: def.id,
    name: def.name,
    world: def.world,
    biome: def.biome,
    gravityMs2: def.gravityMs2,
    startPos,
    startYaw: def.startYaw,
    finishPos,
    finishRadius: def.finishRadius,
    lengthM,
    pieces,
    waypoints,
    heightAt,
    waterHeightAt,
    signatureFeatures: [...def.signatureFeatures],
    pureFlowAccentHex: def.pureFlowAccentHex,
    ...(def.wallRunBonusMult !== undefined ? { wallRunBonusMult: def.wallRunBonusMult } : {}),
    ...(def.slideTargetSpeedMs !== undefined ? { slideTargetSpeedMs: def.slideTargetSpeedMs } : {}),
    ...(def.slideFriction !== undefined ? { slideFriction: def.slideFriction } : {}),
    ...(def.vineReleaseLaunchMs !== undefined ? { vineReleaseLaunchMs: def.vineReleaseLaunchMs } : {}),
    ...(def.thermalUpdraftVyMs !== undefined ? { thermalUpdraftVyMs: def.thermalUpdraftVyMs } : {}),
    ...(def.maxGapReachM !== undefined ? { maxGapReachM: def.maxGapReachM } : {}),
    ...(def.biomeSequence !== undefined ? { biomeSequence: [...def.biomeSequence] } : {}),
  };
}

export function buildVelvetShearCourse(terrain?: TerrainField): ParkourCourse {
  return resolveCourseFromDef(PARKOUR_COURSE_DEFS_B.velvet_shear, terrain);
}

export function buildVulcanCalderaCourse(terrain?: TerrainField): ParkourCourse {
  return resolveCourseFromDef(PARKOUR_COURSE_DEFS_B.vulcan_caldera, terrain);
}

export function buildBorealisFjordCourse(terrain?: TerrainField): ParkourCourse {
  return resolveCourseFromDef(PARKOUR_COURSE_DEFS_B.borealis_fjord, terrain);
}

export function buildFreeFlightCourse(terrain?: TerrainField): ParkourCourse {
  return resolveCourseFromDef(PARKOUR_COURSE_DEFS_B.free_flight, terrain);
}

export function buildParkourCoursesB(): ParkourCourse[] {
  return [
    buildVelvetShearCourse(),
    buildVulcanCalderaCourse(),
    buildBorealisFjordCourse(),
    buildFreeFlightCourse(),
  ];
}

export const PARKOUR_COURSES_B: readonly ParkourCourse[] = buildParkourCoursesB();

export function getParkourCourseB(world: FlightWorld): ParkourCourse | undefined {
  for (let i = 0; i < PARKOUR_COURSES_B.length; i++) {
    if (PARKOUR_COURSES_B[i].world === world) return PARKOUR_COURSES_B[i];
  }
  return undefined;
}

/**
 * Authored mini-parkour secret approaches for worlds 5–8 Tier-3 `'parkour'` secrets.
 * Kept strictly separate from `PARKOUR_COURSES_B` so main timed courses, waypoints,
 * and Runnerbot benchmarks remain untouched.
 */
export const SECRET_APPROACH_DEFS_B: Readonly<Partial<Record<FlightWorld, readonly ParkourPieceDef[]>>> = {
  // Calypso-4 (`velvet_shear`) — flat karst plateau leading north-to-south onto `calypso_cenote_harp` (-560, 197, 680)
  velvet_shear: [
    {
      id: 'sec_calypso_harp_rail',
      kind: 'vault_rail',
      biomeTag: 'calypso_canyon',
      materialTag: 'metal',
      x: -560,
      z: 658,
      yaw: Math.PI,
      width: 5.0,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.05,
      cueColorHex: '#72efdd',
      label: 'Cenote Root Approach Rail',
    },
    {
      id: 'sec_calypso_harp_vine',
      kind: 'vine_anchor',
      biomeTag: 'calypso_canyon',
      materialTag: 'organic',
      x: -560,
      z: 666,
      yaw: Math.PI,
      width: 1.2,
      depth: 1.2,
      height: 0.45,
      elevationOffset: 7.4,
      ropeLength: 5.2,
      cueColorHex: '#3ddc84',
      label: 'Cenote Hanging Root Vine',
    },
    {
      id: 'sec_calypso_harp_ledge',
      kind: 'ledge',
      biomeTag: 'calypso_canyon',
      materialTag: 'stone',
      x: -560,
      z: 674,
      yaw: Math.PI,
      width: 5.6,
      depth: 6.0,
      height: 0.65,
      elevationOffset: 1.15,
      cueColorHex: '#64dfdf',
      label: 'Cenote Harp Bench Ledge',
    },
  ],
  // Borealis-9 (`borealis_fjord`) — east ice cliff approach leading onto `borealis_frost_orrery` (720, 228, -610)
  borealis_fjord: [
    {
      id: 'sec_borealis_orrery_rail',
      kind: 'vault_rail',
      biomeTag: 'aurora_fjord',
      materialTag: 'metal',
      x: 744,
      z: -610,
      yaw: Math.PI / 2,
      width: 4.8,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.08,
      cueColorHex: '#38f8b0',
      label: 'Orrery Cove Approach Rail',
    },
    {
      id: 'sec_borealis_orrery_ice_wall',
      kind: 'ice_wall',
      biomeTag: 'aurora_fjord',
      materialTag: 'ice',
      x: 736,
      z: -606.8,
      yaw: Math.PI / 2,
      width: 1.2,
      depth: 10.0,
      height: 4.8,
      cueColorHex: '#7ae7ff',
      label: 'Orrery Frost Crampon Wall',
    },
    {
      id: 'sec_borealis_orrery_ledge',
      kind: 'ledge',
      biomeTag: 'aurora_fjord',
      materialTag: 'ice',
      x: 727,
      z: -610,
      yaw: Math.PI / 2,
      width: 5.4,
      depth: 6.0,
      height: 0.7,
      elevationOffset: 1.1,
      cueColorHex: '#b8f2ff',
      label: 'Frost Orrery Landing Slab',
    },
  ],
};

/**
 * Resolve mini-parkour secret-approach pieces for worlds 5–8 (`velvet_shear`, `borealis_fjord`).
 */
export function getSecretApproachPiecesB(
  worldId: FlightWorld,
  terrain?: TerrainField,
): ResolvedParkourPiece[] {
  const defs = SECRET_APPROACH_DEFS_B[worldId];
  if (!defs || defs.length === 0) return [];
  const courseDef =
    worldId === 'velvet_shear' ||
    worldId === 'vulcan_caldera' ||
    worldId === 'borealis_fjord' ||
    worldId === 'free_flight'
      ? PARKOUR_COURSE_DEFS_B[worldId]
      : undefined;
  const tf = terrain ?? new TerrainField(getTerrainPreset(courseDef?.biome ?? defs[0].biomeTag));
  const heightAt = (x: number, z: number): number => {
    const h = tf.heightAt(x, z);
    return Number.isFinite(h) ? h : 0;
  };
  const waterHeightAt = (x: number, z: number): number => {
    const w = tf.waterHeightAt(x, z);
    return Number.isFinite(w) && w > -500 ? w : -999;
  };
  return defs.map((p) => resolveCoursePiece(p, heightAt, waterHeightAt));
}

/**
 * Unified 8-world lookup returning grounded mini-parkour approach pieces for any
 * world hosting a Tier-3 `'parkour'` secret (`calibration`, `roche_slingshot`,
 * `velvet_shear`, `borealis_fjord`), or `[]` otherwise.
 *
 * Kept separate from `PARKOUR_COURSES_A` / `PARKOUR_COURSES_B` so main timed courses
 * and Runnerbot benchmarks stay untouched; wire these into `engine.ts` physics pieces
 * and `parkourMeshes.ts` rendering.
 */
export function getSecretApproachPieces(
  worldId: FlightWorld,
  terrain?: TerrainField,
): ResolvedParkourPiece[] {
  const fromA = getSecretApproachPiecesA(worldId, terrain);
  if (fromA.length > 0) return fromA;
  return getSecretApproachPiecesB(worldId, terrain);
}
