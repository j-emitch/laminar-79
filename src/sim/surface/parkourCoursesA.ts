import type { FlightWorld } from '../flightMastery';
import { computeUnifiedJumpVelocity } from '../onFootLocomotion';
import { TerrainField, getTerrainPreset, type TerrainBiomeId } from '../terrain';
import {
  FOUNDATION_EMBED_DEPTH_M,
  resolveCoursePiece,
  type ParkourPieceDef,
  type ResolvedParkourPiece,
} from './parkourTypes';

/**
 * Pure-TS, zero-Three.js, zero-DOM authored Mirror's Edge Parkour Flow Courses
 * for worlds 1–4 (`calibration`, `twin_mirrors`, `roche_slingshot`, `grand_harmonic`).
 *
 * All pieces are grounded via `resolveCoursePiece()` against real `TerrainField` presets
 * (4-corner + center probing, deckY >= max(terrain, water), foundationBottomY <= min(terrain) - 3.0m)
 * inside the dense inner terrain grid (|x| < 1200, |z + 250| < 1200).
 */

export interface ParkourVec3 {
  x: number;
  y: number;
  z: number;
}

export type ParkourBotAction =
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
  /** Arrival trigger radius (m) for the runnerbot. */
  radius?: number;
  /** Advisory 2-button verb cue guiding the headless runnerbot (zero cheats). */
  action?: ParkourBotAction;
  /** Optional target piece ID associated with this waypoint. */
  pieceId?: string;
  /** Optional wall side (-1 left wall, +1 right wall) for grazing wall-run entry. */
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
  /** Optional branch from the same start to the same finish. */
  alternateWaypoints?: ParkourWaypoint[];
  /** Terrain elevation sampler matching the datum used to ground this course. */
  heightAt?: (x: number, z: number) => number;
  /** Water surface sampler matching the datum used to ground this course (-999 when dry). */
  waterHeightAt?: (x: number, z: number) => number;
  signatureFeatures?: string[];
  pureFlowAccentHex?: string;
  /** Measured contiguous shallow-water run length (m), when the course features hydro-skip. */
  hydroSkipLengthM?: number;
  /** Measured vertical drop onto snow_cushion (m), when featured. */
  snowDropHeightM?: number;
  /** Low-G or crampon wall-run multiplier featured on this world. */
  wallRunBonusMult?: number;
  /** Target power-slide speed (m/s) on steep downhill corridors. */
  slideTargetSpeedMs?: number;
  /** Maximum flat-ground sprint jump reach (m) under this world's gravity. */
  maxGapReachM?: number;
}

export type ParkourCourseWorldA =
  | 'calibration'
  | 'twin_mirrors'
  | 'roche_slingshot'
  | 'grand_harmonic';

export interface ParkourCourseDef {
  id: string;
  name: string;
  world: ParkourCourseWorldA;
  biome: TerrainBiomeId;
  gravityMs2: number;
  startXZ: readonly [number, number];
  startYaw: number;
  finishXZ: readonly [number, number];
  finishRadius: number;
  pieces: readonly ParkourPieceDef[];
  signatureFeatures: readonly string[];
  pureFlowAccentHex: string;
  wallRunBonusMult?: number;
  slideTargetSpeedMs?: number;
}

const SPRINT_BASE_SPEED = 8.8;

/**
 * Flat-ground sprint jump reach matching onFootLocomotion.ts computeUnifiedJumpVelocity(g)
 * and parkourEngine.ts computeJumpSpeed(g) (`5.0 * clamp((9.81 / g) ** 0.08, 0.9, 1.12)`).
 */
export function computeFlatSprintJumpReachM(gravityMs2: number): number {
  const g = Math.max(1.0, gravityMs2);
  const vj = computeUnifiedJumpVelocity(g);
  const airTime = (2 * vj) / g;
  return SPRINT_BASE_SPEED * airTime;
}

/** Measure waypoint polyline course length (m). */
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

function groundY(tf: TerrainField, x: number, z: number): number {
  const h = tf.heightAt(x, z);
  return Number.isFinite(h) ? h : 0;
}

function waterY(tf: TerrainField, x: number, z: number): number {
  const w = tf.waterHeightAt(x, z);
  return Number.isFinite(w) && w > -500 ? w : -999;
}

function resolvePiecesForCourse(
  defs: readonly ParkourPieceDef[],
  tf: TerrainField,
): { pieces: ResolvedParkourPiece[]; byId: Map<string, ResolvedParkourPiece> } {
  const hFn = (x: number, z: number) => groundY(tf, x, z);
  const wFn = (x: number, z: number) => waterY(tf, x, z);
  const pieces: ResolvedParkourPiece[] = [];
  const byId = new Map<string, ResolvedParkourPiece>();
  for (let i = 0; i < defs.length; i++) {
    const resolved = resolveCoursePiece(defs[i], hFn, wFn);
    pieces.push(resolved);
    byId.set(resolved.id, resolved);
  }
  return { pieces, byId };
}

function wpOnTerrain(
  tf: TerrainField,
  x: number,
  z: number,
  action: ParkourBotAction,
  radius = 2.6,
  pieceId?: string,
  wallSide?: -1 | 1,
): ParkourWaypoint {
  return {
    x,
    y: groundY(tf, x, z),
    z,
    radius,
    action,
    ...(pieceId ? { pieceId } : {}),
    ...(wallSide !== undefined ? { wallSide } : {}),
  };
}

function wpOnPiece(
  piece: ResolvedParkourPiece,
  action: ParkourBotAction,
  offsetZ = 0,
  offsetX = 0,
  radius = 2.8,
  wallSide?: -1 | 1,
): ParkourWaypoint {
  return {
    x: piece.x + offsetX,
    y: piece.deckY,
    z: piece.z + offsetZ,
    radius,
    action,
    pieceId: piece.id,
    ...(wallSide !== undefined ? { wallSide } : {}),
  };
}

function wpAtY(
  x: number,
  y: number,
  z: number,
  action: ParkourBotAction,
  radius = 2.6,
  pieceId?: string,
  wallSide?: -1 | 1,
): ParkourWaypoint {
  return {
    x,
    y,
    z,
    radius,
    action,
    ...(pieceId ? { pieceId } : {}),
    ...(wallSide !== undefined ? { wallSide } : {}),
  };
}

// ---------------------------------------------------------------------------
// Raw authored course definitions (Worlds 1–4)
// ---------------------------------------------------------------------------

/**
 * 1. Aurelia-79 (`calibration`, 9.81 m/s²):
 * Glacier pier parkour line running just off the east alpine tarn shore (x = 200, z = +76 -> -84,
 * waterY = 18.0m -> zero cross-slope on flat architectural decks anchored solidly to the tarn bed!).
 * Signatures: Glacier crampon wall-runs (`ice_wall`), vault rails, alpine cat-leap, exact 5.5m `snow_cushion` drop.
 */
const CALIBRATION_DEF: ParkourCourseDef = {
  id: 'aurelia_glacier_flow',
  name: 'Glacier Flow Line',
  world: 'calibration',
  biome: 'aurelia_mesa',
  gravityMs2: 9.81,
  startXZ: [200, 74],
  startYaw: 0,
  finishXZ: [200, -100],
  finishRadius: 6.5,
  pureFlowAccentHex: '#7ae7ff',
  wallRunBonusMult: 1.25,
  signatureFeatures: [
    'glacier_ice_wall_run',
    'vault_rails',
    'alpine_cat_leap',
    'snow_cushion_5_5m_drop',
  ],
  pieces: [
    // Continuous level glacier-deck runway piers (deckY = 18.60m, anchored to tarn bed min - 3.0m)
    {
      id: 'cal_deck_start',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: 66,
      yaw: 0,
      width: 13.0,
      depth: 26.0,
      height: 0.55,
      elevationOffset: 0.6,
      materialTag: 'concrete',
      cueColorHex: '#b8f2ff',
      label: 'Tarn Pier Start Deck',
    },
    {
      id: 'cal_vault_rail_1',
      kind: 'vault_rail',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: 56,
      yaw: 0,
      width: 5.0,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.68, // 1.08m above deckY = 18.60
      materialTag: 'metal',
      cueColorHex: '#ff5a26',
      label: 'Tarn Overlook Vault Rail',
    },
    {
      id: 'cal_deck_mid_a',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: 34,
      yaw: 0,
      width: 6.0,
      depth: 38.0,
      height: 0.55,
      elevationOffset: 0.6,
      materialTag: 'concrete',
      cueColorHex: '#b8f2ff',
      label: 'East Ice-Wall Runway Deck',
    },
    {
      id: 'cal_ice_wall_east',
      kind: 'ice_wall',
      biomeTag: 'aurelia_mesa',
      x: 202.4,
      z: 36,
      yaw: 0,
      width: 1.0,
      depth: 14.0,
      height: 5.2,
      materialTag: 'ice',
      cueColorHex: '#7ae7ff',
      label: 'East Glacier Crampon Wall',
    },
    {
      id: 'cal_vault_block_1',
      kind: 'vault_block',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: 18,
      yaw: 0,
      width: 4.8,
      depth: 1.3,
      height: 1.08,
      elevationOffset: 0.6, // deckY = 19.68 (1.08m above deckY = 18.60)
      materialTag: 'concrete',
      cueColorHex: '#ff3b1f',
      label: 'Cirque Barrier Kong-Vault',
    },
    {
      id: 'cal_cat_leap_ledge',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: 3,
      yaw: 0,
      width: 6.0,
      depth: 16.0,
      height: 0.55,
      elevationOffset: 1.9, // deckY = 19.90 (+1.3m cat-leap above 18.60 across 4.0m gap)
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'Alpine Cat-Leap Terrace',
    },
    {
      id: 'cal_springboard_drop',
      kind: 'springboard',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: -10.5,
      yaw: 0,
      width: 5.6,
      depth: 6.0,
      height: 0.25,
      deckClearance: 0.2,
      elevationOffset: 0.6, // deckY = 18.85, easy hop from cat-leap
      springLaunchSpeed: 12.2,
      materialTag: 'metal',
      cueColorHex: '#00e5ff',
      label: 'Glacier Kicker Launch',
    },
    {
      id: 'cal_drop_platform',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: -23,
      yaw: 0,
      width: 7.4,
      depth: 11.0,
      height: 0.55,
      elevationOffset: 6.3, // deckY = 24.30 -> exact 5.50m drop to snow_cushion deckY = 18.80!
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'High Serac 5.5m Drop Ledge',
    },
    {
      id: 'cal_deck_finish',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: -68,
      yaw: 0,
      width: 6.8,
      depth: 82.0,
      height: 0.55,
      elevationOffset: 0.6, // deckY = 18.60, extends north beneath drop & climb-wall roll zone (-27..-109)
      materialTag: 'concrete',
      cueColorHex: '#b8f2ff',
      label: 'North Tarn Finish Pier',
    },
    {
      id: 'cal_snow_cushion_1',
      kind: 'snow_cushion',
      biomeTag: 'aurelia_mesa',
      x: 200,
      // Land a full-speed 5.5 m drop on the powder crown. The skirt
      // tapers down onto the pier before the next crampon wall.
      z: -40.5,
      yaw: 0,
      width: 8.0,
      depth: 18.0,
      height: 0.8,
      elevationOffset: 0.0, // deckY = 18.80 (drop = 24.30 - 18.80 = 5.50m!)
      materialTag: 'snow',
      cueColorHex: '#b8f2ff',
      label: 'Deep Powder 5.5m Drop Cushion',
    },
    {
      id: 'cal_ice_wall_west',
      kind: 'ice_wall',
      biomeTag: 'aurelia_mesa',
      x: 197.6,
      z: -56,
      yaw: 0,
      width: 1.0,
      depth: 12.0,
      height: 5.2,
      materialTag: 'ice',
      cueColorHex: '#7ae7ff',
      label: 'West Glacier Crampon Wall',
    },
    {
      id: 'cal_vault_rail_2',
      kind: 'vault_rail',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: -72,
      yaw: 0,
      width: 5.0,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.68, // 1.08m above deckY = 18.60
      materialTag: 'metal',
      cueColorHex: '#ff5a26',
      label: 'Tarn Finish Vault Rail',
    },
    {
      id: 'cal_climb_wall',
      kind: 'ice_wall',
      biomeTag: 'aurelia_mesa',
      x: 200,
      z: -79,
      yaw: 0,
      width: 6.0,
      depth: 1.6,
      height: 3.8, // deckY = 21.80 -> 3.20m vertical climb above cal_deck_finish (<= 3.6m at 1g)
      materialTag: 'ice',
      cueColorHex: '#7ae7ff',
      label: 'North Tarn Climb Wall',
    },
  ],
};

/**
 * 2. Pelagia-54 (`twin_mirrors`, 5.60 m/s² / 0.57g):
 * Starts along the shallow turquoise coral lagoon shelf (x = 378, z = -296..-334, depth 0.63..1.31m -> >= 36m hydro-skip!),
 * springs cleanly up from the reef springboard onto the flat Bora-Bora coral motu crescent (x = 398, z = -360..-478, h ~ 50..51m),
 * then chains 0.57g super-leap gaps (10.0m lip-to-lip!) and a wet sea-stack chimney wall-kick corridor.
 */
const TWIN_MIRRORS_DEF: ParkourCourseDef = {
  id: 'pelagia_mirror_skip',
  name: 'Lagoon Mirror Skip',
  world: 'twin_mirrors',
  biome: 'saturnia_spires',
  gravityMs2: 5.6,
  startXZ: [378, -296],
  startYaw: 0,
  finishXZ: [398, -474],
  finishRadius: 7.5,
  pureFlowAccentHex: '#48cae4',
  wallRunBonusMult: 1.48,
  signatureFeatures: [
    'shallow_lagoon_hydro_skip',
    'low_g_0_57g_super_leaps',
    'wet_sea_stack_chimney_pair',
    'coral_motu_springboard_climb',
  ],
  pieces: [
    {
      id: 'tm_seastack_wall_1',
      kind: 'wall',
      biomeTag: 'saturnia_spires',
      x: 375.4,
      z: -312,
      yaw: 0,
      width: 1.0,
      depth: 14.0,
      height: 5.0,
      materialTag: 'stone',
      cueColorHex: '#48cae4',
      label: 'Lagoon Sea-Stack Guide Wall',
    },
    {
      id: 'tm_lagoon_springboard',
      kind: 'springboard',
      biomeTag: 'saturnia_spires',
      x: 375.5,
      z: -336,
      yaw: 0,
      width: 5.0,
      depth: 8.4,
      height: 0.25,
      deckClearance: 0.2,
      elevationOffset: 0.0, // all 4 corners strictly < waterY=42 -> deckY = 42.25 (1.5m above lagoon bed!)
      springLaunchSpeed: 11.5,
      materialTag: 'metal',
      cueColorHex: '#00e5ff',
      label: 'Lagoon Reef Launch Pad',
    },
    {
      id: 'tm_motu_landing_ledge',
      kind: 'ledge',
      biomeTag: 'saturnia_spires',
      x: 395,
      z: -361,
      yaw: 0,
      width: 16.0,
      depth: 16.0,
      height: 0.35,
      elevationOffset: 0.25, // centered on low-G lagoon spring arc so runner lines up cleanly for super-leaps & chimney
      materialTag: 'stone',
      cueColorHex: '#ffd166',
      label: 'Coral Motu Entry Deck',
    },
    {
      id: 'tm_super_ledge_1',
      kind: 'ledge',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -382.5,
      yaw: 0,
      width: 10.0,
      depth: 7.0,
      height: 0.45,
      elevationOffset: 0.85, // 10.0m lip-to-lip super-leap from tm_motu_landing_ledge! (reach=15.49m)
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'Super-Leap Coral Terrace A',
    },
    {
      id: 'tm_super_ledge_2',
      kind: 'ledge',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -399.5,
      yaw: 0,
      width: 10.0,
      depth: 7.0,
      height: 0.45,
      elevationOffset: 0.85, // 10.0m lip-to-lip super-leap!
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'Super-Leap Coral Terrace B',
    },
    {
      id: 'tm_prekick_deck',
      kind: 'ledge',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -413.5,
      yaw: 0,
      width: 6.0,
      depth: 22.0,
      height: 0.35,
      elevationOffset: 0.1,
      materialTag: 'stone',
      cueColorHex: '#48cae4',
      label: 'Coral Chimney Approach Deck',
    },
    {
      id: 'tm_prekick_wall',
      kind: 'wall',
      biomeTag: 'saturnia_spires',
      x: 396.15,
      z: -406.5,
      yaw: 0,
      width: 1.0,
      depth: 6.5,
      height: 6.2,
      materialTag: 'stone',
      cueColorHex: '#48cae4',
      label: 'Coral Chimney Approach Wall',
    },
    {
      id: 'tm_seastack_chimney',
      kind: 'chimney_pair',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -420,
      yaw: 0,
      width: 4.0,
      depth: 16.0,
      height: 6.2,
      chimneyGap: 2.3,
      wallThickness: 0.85,
      materialTag: 'stone',
      cueColorHex: '#ff4d6d',
      label: 'Wet Sea-Stack Chimney Kicks',
    },
    {
      id: 'tm_super_rail',
      kind: 'vault_rail',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -432,
      yaw: 0,
      width: 4.6,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.05,
      materialTag: 'metal',
      cueColorHex: '#ff5a26',
      label: 'Atoll Ridge Vault Rail',
    },
    {
      id: 'tm_super_block_finish',
      kind: 'vault_block',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -443,
      yaw: 0,
      width: 4.4,
      depth: 1.3,
      height: 1.08,
      materialTag: 'stone',
      cueColorHex: '#ff3b1f',
      label: 'Motu Crest Kong Block',
    },
    {
      id: 'tm_springboard_finale',
      kind: 'springboard',
      biomeTag: 'saturnia_spires',
      x: 398,
      z: -453,
      yaw: 0,
      width: 5.2,
      depth: 9.0,
      height: 0.25,
      deckClearance: 0.2,
      springLaunchSpeed: 11.8,
      materialTag: 'metal',
      cueColorHex: '#00e5ff',
      label: 'Lagoon Overlook Spring Launch',
    },
  ],
};

/**
 * 3. Orion-79 (`roche_slingshot`, 6.67 m/s² / 0.68g):
 * Flattest dry twilight slate terrace overlooking the sapphire glacial crater tarn
 * (x = 300, z = -40..-224, h = 27.9..29.3m, cross-slope over 2.8m only 0.38..0.58m!).
 * Signatures: extended +35% low-G wall-run chains, tight double-vault arcs, bioluminescent twilight cues.
 */
const ROCHE_SLINGSHOT_DEF: ParkourCourseDef = {
  id: 'orion_twilight_shear',
  name: 'Twilight Shear Line',
  world: 'roche_slingshot',
  biome: 'orion_ridge',
  gravityMs2: 6.67,
  startXZ: [300, -40],
  startYaw: 0,
  finishXZ: [300, -224],
  finishRadius: 6.5,
  pureFlowAccentHex: '#c77dff',
  wallRunBonusMult: 1.35,
  signatureFeatures: [
    'extended_low_g_35pct_wall_runs',
    'double_vault_arcs',
    'bioluminescent_twilight_cues',
  ],
  pieces: [
    {
      id: 'orion_double_vault_1',
      kind: 'vault_rail',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -56,
      yaw: 0,
      width: 2.6,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.0,
      materialTag: 'metal',
      cueColorHex: '#7ef9ff',
      label: 'Twilight Double-Vault Rail A',
    },
    {
      id: 'orion_double_vault_2',
      kind: 'vault_block',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -66,
      yaw: 0,
      width: 2.6,
      depth: 1.2,
      height: 0.96,
      materialTag: 'stone',
      cueColorHex: '#c77dff',
      label: 'Twilight Double-Vault Block B',
    },
    {
      id: 'orion_wallrun_east',
      kind: 'wall',
      biomeTag: 'orion_ridge',
      x: 302.5,
      z: -88,
      yaw: 0,
      width: 1.0,
      depth: 20.0,
      height: 5.0,
      materialTag: 'stone',
      cueColorHex: '#5ce1e6',
      label: 'East Quartz Low-G Wall-Run',
    },
    {
      id: 'orion_wallrun_west',
      kind: 'wall',
      biomeTag: 'orion_ridge',
      x: 297.5,
      z: -114,
      yaw: 0,
      width: 1.0,
      depth: 20.0,
      height: 5.0,
      materialTag: 'stone',
      cueColorHex: '#c77dff',
      label: 'West Slate Low-G Wall-Run',
    },
    {
      id: 'orion_spring_arc',
      kind: 'springboard',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -136,
      yaw: 0,
      width: 3.4,
      depth: 6.4,
      height: 0.25,
      deckClearance: 0.2,
      springLaunchSpeed: 11.6,
      materialTag: 'metal',
      cueColorHex: '#7ef9ff',
      label: 'Sapphire Tarn Spring Arc',
    },
    {
      id: 'orion_cat_ledge',
      kind: 'ledge',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -159,
      yaw: 0,
      width: 6.4,
      depth: 14.0,
      height: 0.45,
      elevationOffset: 1.35,
      materialTag: 'stone',
      cueColorHex: '#b388ff',
      label: 'Pollux Twilight Terrace',
    },
    {
      id: 'orion_double_vault_3',
      kind: 'vault_rail',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -178,
      yaw: 0,
      width: 2.6,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.0,
      materialTag: 'metal',
      cueColorHex: '#7ef9ff',
      label: 'Quartz Double-Vault Rail C',
    },
    {
      id: 'orion_double_vault_4',
      kind: 'vault_block',
      biomeTag: 'orion_ridge',
      x: 300,
      z: -188,
      yaw: 0,
      width: 2.6,
      depth: 1.2,
      height: 0.96,
      materialTag: 'stone',
      cueColorHex: '#5ce1e6',
      label: 'Quartz Double-Vault Block D',
    },
    {
      id: 'orion_wallrun_finale',
      kind: 'ice_wall',
      biomeTag: 'orion_ridge',
      x: 302.5,
      z: -206,
      yaw: 0,
      width: 1.0,
      depth: 16.0,
      height: 4.8,
      materialTag: 'ice',
      cueColorHex: '#7ae7ff',
      label: 'Roche Frost-Quartz Finale Wall',
    },
  ],
};

/**
 * 4. Sahara-Prime (`grand_harmonic`, 12.60 m/s² / 1.28g):
 * Plunges straight off the 28.7° erg dune crest (x = 340, z = +10, h = 55.3m) into a power-slide corridor
 * across the steep dune face onto the dead-flat Bonneville mirror salt playa (z = -80..-202, h = 20.5m).
 * Signatures: high-G punchy ledges (gaps <= 4.5m << 7.96m reach), sandstone chimney_pair wall-kicks,
 * steep dune-crest power-slide corridor (>= 14 m/s target), springboard ramps.
 */
const GRAND_HARMONIC_DEF: ParkourCourseDef = {
  id: 'sahara_playa_cascade',
  name: 'Playa Dune Cascade',
  world: 'grand_harmonic',
  biome: 'hyperion_trench',
  gravityMs2: 12.6,
  startXZ: [340, 10],
  startYaw: 0,
  finishXZ: [340, -216],
  finishRadius: 6.5,
  pureFlowAccentHex: '#ff9e1b',
  slideTargetSpeedMs: 14.5,
  signatureFeatures: [
    'high_g_1_28g_punchy_ledges',
    'sandstone_chimney_pair_kicks',
    'steep_dune_power_slide_corridor',
    'playa_springboard_ramps',
  ],
  pieces: [
    {
      id: 'gh_dune_guide_wall',
      kind: 'wall',
      biomeTag: 'hyperion_trench',
      x: 344.2,
      z: -34,
      yaw: 0,
      width: 1.0,
      depth: 8.0,
      height: 4.0,
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'Dune Slide Windbreak Wall',
    },
    {
      id: 'gh_spring_playa_1',
      kind: 'springboard',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -84,
      yaw: 0,
      width: 5.6,
      depth: 8.0,
      height: 0.25,
      deckClearance: 0.2,
      springLaunchSpeed: 12.8,
      materialTag: 'metal',
      cueColorHex: '#ff9e1b',
      label: 'Playa Transition Springboard',
    },
    {
      id: 'gh_punch_ledge_1',
      kind: 'ledge',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -101,
      yaw: 0,
      width: 6.4,
      depth: 9.0,
      height: 0.45,
      elevationOffset: 1.15,
      materialTag: 'stone',
      cueColorHex: '#ffd166',
      label: 'High-G Punch Ledge A',
    },
    {
      id: 'gh_punch_ledge_2',
      kind: 'ledge',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -114.5,
      yaw: 0,
      width: 6.4,
      depth: 9.0,
      height: 0.45,
      elevationOffset: 1.15, // 4.5m punchy lip-to-lip gap (<< 7.96m high-G reach)
      materialTag: 'stone',
      cueColorHex: '#ffd166',
      label: 'High-G Punch Ledge B',
    },
    {
      id: 'gh_sandstone_chimney',
      kind: 'chimney_pair',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -129,
      yaw: 0,
      width: 4.2,
      depth: 12.0,
      height: 6.2,
      chimneyGap: 2.4,
      wallThickness: 0.85,
      materialTag: 'stone',
      cueColorHex: '#ff6b35',
      label: 'Sandstone Chimney Wall-Kicks',
    },
    {
      id: 'gh_vault_rail_1',
      kind: 'vault_rail',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -144,
      yaw: 0,
      width: 5.0,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.05,
      materialTag: 'metal',
      cueColorHex: '#ff5a26',
      label: 'Salt Pan Speed-Vault Rail',
    },
    {
      id: 'gh_vault_block_1',
      kind: 'vault_block',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -156,
      yaw: 0,
      width: 4.8,
      depth: 1.3,
      height: 1.08,
      materialTag: 'stone',
      cueColorHex: '#ff3b1f',
      label: 'Playa Helios Kong Block',
    },
    {
      id: 'gh_spring_playa_2',
      kind: 'springboard',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -167,
      yaw: 0,
      width: 5.6,
      depth: 10.0,
      height: 0.25,
      deckClearance: 0.2,
      springLaunchSpeed: 13.0,
      materialTag: 'metal',
      cueColorHex: '#00e5ff',
      label: 'Final Playa Spring Launch',
    },
    {
      id: 'gh_punch_ledge_3',
      kind: 'ledge',
      biomeTag: 'hyperion_trench',
      x: 340,
      z: -187,
      yaw: 0,
      width: 6.6,
      depth: 10.0,
      height: 0.45,
      elevationOffset: 1.25,
      materialTag: 'stone',
      cueColorHex: '#ffd166',
      label: 'Helios Finish Terrace',
    },
    {
      id: 'gh_playa_wallrun',
      kind: 'wall',
      biomeTag: 'hyperion_trench',
      x: 343.0,
      z: -202.0,
      yaw: 0,
      width: 1.0,
      depth: 16.0,
      height: 5.0,
      materialTag: 'stone',
      cueColorHex: '#ff9e1b',
      label: 'Playa Sandstone Wall-Run',
    },
  ],
};

export const PARKOUR_COURSE_DEFS_A: readonly ParkourCourseDef[] = [
  CALIBRATION_DEF,
  TWIN_MIRRORS_DEF,
  ROCHE_SLINGSHOT_DEF,
  GRAND_HARMONIC_DEF,
];

function makeTerrainField(biome: TerrainBiomeId, override?: TerrainField): TerrainField {
  return override ?? new TerrainField(getTerrainPreset(biome));
}

function measureShallowHydroSkipM(
  tf: TerrainField,
  x: number,
  zStart: number,
  zEnd: number,
): number {
  const step = zEnd >= zStart ? 1 : -1;
  let cur = 0;
  let best = 0;
  for (let z = zStart; step > 0 ? z <= zEnd : z >= zEnd; z += step) {
    const d = waterY(tf, x, z) - groundY(tf, x, z);
    if (d >= 0.05 && d <= 2.2) {
      cur += 1;
      if (cur > best) best = cur;
    } else {
      cur = 0;
    }
  }
  return best;
}

function finalizeCourseBase(
  def: ParkourCourseDef,
  tf: TerrainField,
  pieces: ResolvedParkourPiece[],
  waypoints: ParkourWaypoint[],
  startYOverride?: number,
  finishYOverride?: number,
  extra?: Partial<
    Pick<ParkourCourse, 'hydroSkipLengthM' | 'snowDropHeightM'>
  >,
): ParkourCourse {
  const sx = def.startXZ[0];
  const sz = def.startXZ[1];
  const fx = def.finishXZ[0];
  const fz = def.finishXZ[1];
  const startPos: ParkourVec3 = { x: sx, y: startYOverride ?? groundY(tf, sx, sz), z: sz };
  const finishPos: ParkourVec3 = { x: fx, y: finishYOverride ?? groundY(tf, fx, fz), z: fz };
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
    heightAt: (x: number, z: number) => groundY(tf, x, z),
    waterHeightAt: (x: number, z: number) => waterY(tf, x, z),
    signatureFeatures: [...def.signatureFeatures],
    pureFlowAccentHex: def.pureFlowAccentHex,
    maxGapReachM: computeFlatSprintJumpReachM(def.gravityMs2),
    ...(def.wallRunBonusMult !== undefined ? { wallRunBonusMult: def.wallRunBonusMult } : {}),
    ...(def.slideTargetSpeedMs !== undefined ? { slideTargetSpeedMs: def.slideTargetSpeedMs } : {}),
    ...(extra ?? {}),
  };
}

export function buildCalibrationCourse(terrain?: TerrainField): ParkourCourse {
  const tf = makeTerrainField(CALIBRATION_DEF.biome, terrain);
  const { pieces, byId } = resolvePiecesForCourse(CALIBRATION_DEF.pieces, tf);

  const deckStart = byId.get('cal_deck_start')!;
  const rail1 = byId.get('cal_vault_rail_1')!;
  const deckMid = byId.get('cal_deck_mid_a')!;
  const iceE = byId.get('cal_ice_wall_east')!;
  const block1 = byId.get('cal_vault_block_1')!;
  const catLedge = byId.get('cal_cat_leap_ledge')!;
  const spring1 = byId.get('cal_springboard_drop')!;
  const dropLedge = byId.get('cal_drop_platform')!;
  const snowPad = byId.get('cal_snow_cushion_1')!;
  const deckFin = byId.get('cal_deck_finish')!;
  const iceW = byId.get('cal_ice_wall_west')!;
  const rail2 = byId.get('cal_vault_rail_2')!;
  const climbWall = byId.get('cal_climb_wall')!;

  const waypoints: ParkourWaypoint[] = [
    wpAtY(200, deckStart.deckY, 62, 'run', 2.6, deckStart.id),
    wpAtY(200, rail1.deckY, 56, 'vault', 2.8, rail1.id),
    wpAtY(200, deckMid.deckY, 45, 'run', 2.6, deckMid.id),
    wpAtY(201.4, deckMid.deckY, 37, 'wall_run', 2.8, iceE.id, 1),
    wpAtY(200, deckMid.deckY, 24, 'run', 2.8, deckMid.id),
    wpAtY(200, block1.deckY, 18, 'vault', 2.8, block1.id),
    wpAtY(200, deckMid.deckY, 11.5, 'jump', 2.6, deckMid.id),
    wpOnPiece(catLedge, 'ledge_grab', 0, 0, 3.2),
    wpOnPiece(spring1, 'springboard', 0, 0, 2.8),
    wpOnPiece(dropLedge, 'run', 0, 0, 4.4),
    wpOnPiece(snowPad, 'drop', 0, 0, 5.2),
    wpAtY(199.6, deckFin.deckY, -48, 'run', 2.8, deckFin.id),
    wpAtY(198.6, deckFin.deckY, -55, 'wall_run', 2.8, iceW.id, -1),
    wpAtY(200, deckFin.deckY, -66, 'run', 2.8, deckFin.id),
    wpAtY(200, rail2.deckY, -72, 'vault', 2.8, rail2.id),
    wpAtY(200, climbWall.deckY, -79, 'wall_climb', 2.6, climbWall.id),
    wpAtY(200, deckFin.deckY, -90, 'roll', 3.4, deckFin.id),
  ];

  const snowDropHeightM = Math.max(0, dropLedge.deckY - snowPad.deckY);
  return finalizeCourseBase(
    CALIBRATION_DEF,
    tf,
    pieces,
    waypoints,
    deckStart.deckY,
    deckFin.deckY,
    { snowDropHeightM },
  );
}

export function buildTwinMirrorsCourse(terrain?: TerrainField): ParkourCourse {
  const tf = makeTerrainField(TWIN_MIRRORS_DEF.biome, terrain);
  const { pieces, byId } = resolvePiecesForCourse(TWIN_MIRRORS_DEF.pieces, tf);

  const spring = byId.get('tm_lagoon_springboard')!;
  const motuEntry = byId.get('tm_motu_landing_ledge')!;
  const super1 = byId.get('tm_super_ledge_1')!;
  const super2 = byId.get('tm_super_ledge_2')!;
  const prekick = byId.get('tm_prekick_wall')!;
  const chimney = byId.get('tm_seastack_chimney')!;
  const rail = byId.get('tm_super_rail')!;
  const block = byId.get('tm_super_block_finish')!;
  const springEnd = byId.get('tm_springboard_finale')!;

  const waypoints: ParkourWaypoint[] = [
    wpOnTerrain(tf, 378, -304, 'hydro_skip', 3.0),
    wpOnTerrain(tf, 378, -316, 'hydro_skip', 3.0),
    wpOnTerrain(tf, 376.6, -325, 'jump', 1.8, spring.id),
    wpOnPiece(spring, 'springboard', 0, 0, 2.8),
    wpOnPiece(motuEntry, 'run', 0, 0, 7.5),
    wpOnPiece(motuEntry, 'jump', -6.8, 0, 2.0),
    wpOnPiece(super1, 'ledge_grab', 0, 0, 2.0),
    wpOnPiece(super1, 'jump', -2.8, 0, 2.0),
    wpOnPiece(super2, 'ledge_grab', 0, 0, 2.0),
    wpOnTerrain(tf, 397.4, -406.5, 'wall_run', 2.8, prekick.id, 1),
    wpOnTerrain(tf, 398, -418, 'wall_kick', 3.0, chimney.id),
    wpOnTerrain(tf, 398, -428, 'run', 2.8),
    wpOnTerrain(tf, 398, rail.z, 'vault', 2.8, rail.id),
    wpOnTerrain(tf, 398, -438, 'run', 2.6),
    wpOnTerrain(tf, 398, block.z, 'vault', 2.8, block.id),
    wpOnPiece(springEnd, 'springboard', 0, 0, 2.8),
  ];

  const hydroSkipLengthM = measureShallowHydroSkipM(tf, 378, -296, -340);
  return finalizeCourseBase(
    TWIN_MIRRORS_DEF,
    tf,
    pieces,
    waypoints,
    undefined,
    undefined,
    { hydroSkipLengthM },
  );
}

export function buildRocheSlingshotCourse(terrain?: TerrainField): ParkourCourse {
  const tf = makeTerrainField(ROCHE_SLINGSHOT_DEF.biome, terrain);
  const { pieces, byId } = resolvePiecesForCourse(ROCHE_SLINGSHOT_DEF.pieces, tf);

  const dv1 = byId.get('orion_double_vault_1')!;
  const dv2 = byId.get('orion_double_vault_2')!;
  const wallE = byId.get('orion_wallrun_east')!;
  const wallW = byId.get('orion_wallrun_west')!;
  const spring = byId.get('orion_spring_arc')!;
  const ledge = byId.get('orion_cat_ledge')!;
  const dv3 = byId.get('orion_double_vault_3')!;
  const dv4 = byId.get('orion_double_vault_4')!;
  const wallF = byId.get('orion_wallrun_finale')!;

  const waypoints: ParkourWaypoint[] = [
    wpOnTerrain(tf, 300, -49, 'run', 2.6),
    wpOnTerrain(tf, 300, -56, 'vault', 2.8, dv1.id),
    wpOnTerrain(tf, 300, -66, 'vault', 2.8, dv2.id),
    wpOnTerrain(tf, 300.6, -77, 'run', 2.6),
    wpOnTerrain(tf, 301.5, -85, 'wall_run', 2.8, wallE.id, 1),
    wpOnTerrain(tf, 300, -102, 'run', 2.8),
    wpOnTerrain(tf, 298.5, -111, 'wall_run', 2.8, wallW.id, -1),
    wpOnTerrain(tf, 300, -128, 'run', 2.8),
    wpOnPiece(spring, 'springboard', 0, 0, 2.8),
    wpOnPiece(ledge, 'ledge_grab', 0, 0, 5.2),
    wpOnTerrain(tf, 300, -172, 'run', 2.8),
    wpOnTerrain(tf, 300, -178, 'vault', 2.8, dv3.id),
    wpOnTerrain(tf, 300, -188, 'vault', 2.8, dv4.id),
    wpOnTerrain(tf, 300.5, -196, 'run', 2.6),
    wpOnTerrain(tf, 301.5, -204, 'wall_run', 2.8, wallF.id, 1),
  ];

  return finalizeCourseBase(ROCHE_SLINGSHOT_DEF, tf, pieces, waypoints);
}

export function buildGrandHarmonicCourse(terrain?: TerrainField): ParkourCourse {
  const tf = makeTerrainField(GRAND_HARMONIC_DEF.biome, terrain);
  const { pieces, byId } = resolvePiecesForCourse(GRAND_HARMONIC_DEF.pieces, tf);

  const spring1 = byId.get('gh_spring_playa_1')!;
  const ledge1 = byId.get('gh_punch_ledge_1')!;
  const ledge2 = byId.get('gh_punch_ledge_2')!;
  const chimney = byId.get('gh_sandstone_chimney')!;
  const rail1 = byId.get('gh_vault_rail_1')!;
  const block1 = byId.get('gh_vault_block_1')!;
  const spring2 = byId.get('gh_spring_playa_2')!;
  const ledge3 = byId.get('gh_punch_ledge_3')!;
  const playaWall = byId.get('gh_playa_wallrun')!;

  const waypoints: ParkourWaypoint[] = [
    wpOnTerrain(tf, 340, -6, 'slide', 3.2),
    wpOnTerrain(tf, 340, -34, 'slide', 3.4),
    wpOnTerrain(tf, 340, -62, 'slide', 3.4),
    wpOnTerrain(tf, 340, -76, 'jump', 1.8, spring1.id),
    wpOnPiece(spring1, 'springboard', 0, 0, 2.8),
    wpOnPiece(ledge1, 'run', 0, 0, 4.8),
    wpOnPiece(ledge1, 'jump', -3.8, 0, 2.8),
    wpOnPiece(ledge2, 'run', 0, 0, 4.8),
    wpOnTerrain(tf, 340, -121, 'run', 2.8),
    wpOnTerrain(tf, 340, -129, 'wall_kick', 3.0, chimney.id),
    wpOnTerrain(tf, 340, -138, 'run', 2.6),
    wpOnTerrain(tf, 340, -144, 'vault', 2.8, rail1.id),
    wpOnTerrain(tf, 340, -150, 'run', 2.6),
    wpOnTerrain(tf, 340, -156, 'vault', 2.8, block1.id),
    wpOnPiece(spring2, 'springboard', 0, 0, 2.8),
    wpOnPiece(ledge3, 'run', 0, 0, 5.2),
    wpOnTerrain(tf, 342.0, -199.0, 'wall_run', 2.8, playaWall.id, 1),
  ];

  return finalizeCourseBase(GRAND_HARMONIC_DEF, tf, pieces, waypoints);
}

/**
 * Build all four authored courses for worlds 1–4 against real `TerrainField` presets
 * (or optional injected terrain instances).
 */
export function buildParkourCoursesA(
  customTerrains?: Partial<Record<ParkourCourseWorldA, TerrainField>>,
): ParkourCourse[] {
  return [
    buildCalibrationCourse(customTerrains?.calibration),
    buildTwinMirrorsCourse(customTerrains?.twin_mirrors),
    buildRocheSlingshotCourse(customTerrains?.roche_slingshot),
    buildGrandHarmonicCourse(customTerrains?.grand_harmonic),
  ];
}

/** Pre-resolved canonical parkour courses for worlds 1–4. */
export const PARKOUR_COURSES_A: readonly ParkourCourse[] = buildParkourCoursesA();

export function getParkourCourseA(world: FlightWorld): ParkourCourse | undefined {
  for (let i = 0; i < PARKOUR_COURSES_A.length; i++) {
    if (PARKOUR_COURSES_A[i].world === world) return PARKOUR_COURSES_A[i];
  }
  return undefined;
}

/**
 * Authored mini-parkour secret approaches for worlds 1–4 Tier-3 `'parkour'` secrets.
 * Kept strictly separate from `PARKOUR_COURSES_A` so main timed courses, waypoints,
 * and Runnerbot benchmarks remain untouched.
 */
export const SECRET_APPROACH_DEFS_A: Readonly<Partial<Record<FlightWorld, readonly ParkourPieceDef[]>>> = {
  // Aurelia-79 (`calibration`) — leads east-to-west onto `aurelia_glacier_chime` (-740, 141, -1020)
  calibration: [
    {
      id: 'sec_cal_chime_approach_deck',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      materialTag: 'stone',
      x: -716.5,
      z: -1020,
      yaw: Math.PI / 2,
      width: 5.2,
      depth: 12.0,
      height: 0.55,
      elevationOffset: 0.05, // deckY = 140.80m (+0.60m clear above flat 140.20m crown pad across x=-711..-722)
      cueColorHex: '#b8f2ff',
      label: 'Cirque Chime Takeoff Deck',
    },
    {
      id: 'sec_cal_chime_rail',
      kind: 'vault_rail',
      biomeTag: 'aurelia_mesa',
      materialTag: 'metal',
      x: -718,
      z: -1020,
      yaw: Math.PI / 2,
      width: 4.4,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.65, // 1.05m above sec_cal_chime_approach_deck (140.80m)
      cueColorHex: '#ff5a26',
      label: 'Cirque Chime Approach Rail',
    },
    {
      id: 'sec_cal_chime_ice_wall',
      kind: 'ice_wall',
      biomeTag: 'aurelia_mesa',
      materialTag: 'ice',
      x: -725.5,
      z: -1017.2,
      yaw: Math.PI / 2,
      width: 1.1,
      depth: 10.0,
      height: 4.6,
      cueColorHex: '#7ae7ff',
      label: 'Cirque Chime Crampon Wall',
    },
    {
      id: 'sec_cal_chime_ledge',
      kind: 'ledge',
      biomeTag: 'aurelia_mesa',
      materialTag: 'stone',
      x: -734,
      z: -1020,
      yaw: Math.PI / 2,
      width: 5.0,
      depth: 6.0,
      height: 0.55,
      elevationOffset: 1.2,
      cueColorHex: '#b8f2ff',
      label: 'Glacier Chime Perch Ledge',
    },
  ],
  // Orion-79 (`roche_slingshot`) — hugs the diagonal contour ridge into `orion_perigee_prism` (780, 176, -960)
  roche_slingshot: [
    {
      id: 'sec_orion_prism_rail',
      kind: 'vault_rail',
      biomeTag: 'orion_ridge',
      materialTag: 'metal',
      x: 794,
      z: -946,
      yaw: Math.PI / 4,
      width: 3.6,
      depth: 0.35,
      height: 0.16,
      elevationOffset: 1.0,
      cueColorHex: '#5ce1e6',
      label: 'Perigee Approach Vault Rail',
    },
    {
      id: 'sec_orion_prism_wall',
      kind: 'wall',
      biomeTag: 'orion_ridge',
      materialTag: 'stone',
      x: 787.2,
      z: -948.2,
      yaw: Math.PI / 4,
      width: 1.0,
      depth: 8.0,
      height: 4.5,
      cueColorHex: '#c77dff',
      label: 'Perigee Slate Wall-Run',
    },
    {
      id: 'sec_orion_prism_ledge',
      kind: 'ledge',
      biomeTag: 'orion_ridge',
      materialTag: 'stone',
      x: 784.5,
      z: -955.5,
      yaw: Math.PI / 4,
      width: 4.0,
      depth: 4.5,
      height: 0.5,
      elevationOffset: 1.45, // extra clearance above concave ridge chord seam
      cueColorHex: '#7ef9ff',
      label: 'Perigee Prism Overlook Ledge',
    },
  ],
};

/**
 * Resolve mini-parkour secret-approach pieces for worlds 1–4 (`calibration`, `roche_slingshot`).
 * For unified 8-world lookup, call `getSecretApproachPieces(worldId, terrain)` from `parkourCoursesB.ts`.
 */
export function getSecretApproachPiecesA(
  worldId: FlightWorld,
  terrain?: TerrainField,
): ResolvedParkourPiece[] {
  const defs = SECRET_APPROACH_DEFS_A[worldId];
  if (!defs || defs.length === 0) return [];
  const courseDef = PARKOUR_COURSE_DEFS_A.find((c) => c.world === worldId);
  const tf = makeTerrainField(courseDef?.biome ?? defs[0].biomeTag, terrain);
  return resolvePiecesForCourse(defs, tf).pieces;
}

/** Shared foundation depth constant re-exported for validation callers. */
export { FOUNDATION_EMBED_DEPTH_M };
